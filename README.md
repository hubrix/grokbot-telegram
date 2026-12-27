# grokbot-telegram

Connect a Telegram bot to a Grok Bot through a signed Cloudflare Worker relay.

This repository is a generic, shareable copy of a working setup. It contains code and documentation only. You deploy your own Worker, create your own Telegram bot, and save your own routine. Nothing here is tied to a specific account.

Hand this README to your Grok Bot and ask it to carry out the setup. Keep tokens and signing secrets out of chat: use the secure secret card, files with mode `600`, and Worker secrets.

## Architecture

```
Telegram  --webhook POST-->  Cloudflare Worker  --signed POST-->  Grok Bot routine
                                                                      |
                                                                      v
                                                         history JSONL on the Bot computer
                                                                      |
                                                                      v
                                                         Telegram Bot API sendMessage
                                                         / sendDocument / sendPhoto
```

1. You create a bot with BotFather. Telegram delivers updates to your Worker URL and includes `X-Telegram-Bot-Api-Secret-Token`.
2. The Worker rejects any request whose secret token does not match `TG_SECRET`, including when `TG_SECRET` is unset or empty. The comparison is constant-time. It ignores `edited_message` updates. It then forwards the **raw** body to `ROUTINE_URL` with:

   `X-Worker-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>" using SIGNING_SECRET>`

   That signing scheme is what the Grok Bot routine verifies. Do not change it.
3. The routine is a webhook-triggered Grok Bot routine, muted so its results stay out of the Grok Bot app chat. Replies go back to Telegram.
4. Each routine run starts fresh. Context lives in a per-chat JSONL history file. The helpers in `src/history.mjs` and `src/telegram.mjs` keep logging and sending consistent. Call them with absolute paths: a routine run does not necessarily start in the repo folder.
5. Only the owner's Telegram user id in explicitly allowed chats is handled. Everything else is ignored.

Optional Worker allowlist: put `ALLOWED_USER_ID` and `ALLOWED_CHAT_IDS` in gitignored files under `.secrets/` and let `scripts/setup.sh` upload them as Worker secrets. Do not write real ids into the committed `wrangler.toml`. The filter is **off** unless both values are set. The routine still enforces access even when the filter is on.

## What you need

- A Grok Bot that can create routines, store environment secrets, and run shell commands on its computer
- A Cloudflare account and API token stored as the environment secret `CLOUDFLARE_API_TOKEN` (preferred on a Grok Bot computer)
- [Wrangler](https://developers.cloudflare.com/workers/wrangler/) (`npx wrangler`)
- A Telegram account
- Node.js 18+ and `openssl` on the machine that runs setup and tests
- This repository cloned onto the Bot computer (or a machine the Bot can use)

## Find your Telegram ids

Collect ids **before** `setWebhook` whenever you can. After the webhook is live, `getUpdates` stops working. Disallowed chats are not written to history, and the Worker allowlist drops them, so those paths cannot reveal a new group id.

**Your user id**

1. In Telegram, open a chat with `@userinfobot` and send any message. It replies with your numeric user id.
2. Your private chat id with your own bot is usually the same number as your user id.

**A group's chat id, before the webhook is set**

1. Add your bot to the group.
2. Send a message in the group.
3. Call `getUpdates` once with `TELEGRAM_BOT_TOKEN` from the environment (do not echo the token) and read `message.chat.id`. Group and supergroup ids are negative (supergroups often look like `-100…`).

**A group's chat id, after the webhook is already live**

1. Temporarily remove the webhook (`deleteWebhook`) using the token from the environment.
2. Send a message in the group.
3. Call `getUpdates` and read `message.chat.id`.
4. Register the webhook again: `bash scripts/setup.sh --skip-deploy`.

Do not put real ids in this repository. Put them in the routine prompt, the local chats config, and optionally the gitignored allowlist files.

## BotFather privacy setting

Group privacy mode is **on** by default. With privacy on, the bot only sees commands, mentions, and replies to its own messages.

This integration needs to see ordinary group messages so it can notice `@all`, "everyone", and replies. In BotFather:

1. Send `/setprivacy`
2. Choose your bot
3. Choose **Disable**
4. Remove the bot from the group and add it again so the change takes effect

Telegram still does **not** deliver other bots' messages to bots. Two bots in one group cannot read each other.

## Setup

Replace every `YOUR_…` placeholder with your own values. Never paste the bot token or signing secrets into the Grok Bot chat.

### 1. Create the Telegram bot

1. In Telegram, open `@BotFather`, send `/newbot`, and follow the prompts.
2. Save the bot token with Grok Bot's secure secret card as the environment secret `TELEGRAM_BOT_TOKEN`. The value must not appear in chat, shell history, or a committed file.
3. Disable group privacy as described above if you will use groups.
4. Send `/start` to your new bot in a private chat so the private chat exists.
5. Collect the private chat id and any group chat ids **before** registering the webhook.

### 2. Store secrets and create the routine

Ask your Grok Bot to:

1. Confirm `TELEGRAM_BOT_TOKEN` and `CLOUDFLARE_API_TOKEN` are available as environment secrets and are never printed.
2. Create a routine with a **webhook** trigger.
3. **Mute** the routine so run results do not appear in the Grok Bot app chat.
4. Save the instruction from [`templates/routine-prompt.md`](templates/routine-prompt.md) after filling in:
   - `REPO_DIR` (absolute path to this clone)
   - `HISTORY_DIR` (absolute path)
   - `YOUR_TELEGRAM_USER_ID`
   - `YOUR_BOT_USERNAME`
   - `YOUR_PRIVATE_CHAT_ID`
   - `YOUR_GROUP_CHAT_ID` (omit the group line if you have no group)
5. Name every allowed chat id **in the routine prompt itself**, not only in `config/chats.example.json`. Sends to a chat that is not named in the prompt can be held for approval.
6. Read the routine with UpdateRoutine `get` and copy the webhook URL. That URL is `ROUTINE_URL`.

Copy [`config/chats.example.json`](config/chats.example.json) to a local file such as `config/chats.json` if you want a machine-readable list. `config/chats.json` is gitignored. Keep real ids out of git.

### 3. Generate secrets, deploy the Worker, register the webhook

On the Grok Bot computer, Cloudflare auth is normally the `CLOUDFLARE_API_TOKEN` environment secret. Wrangler reads that variable automatically. Interactive `wrangler login` is a fallback for a personal machine, not the primary path.

```bash
# CLOUDFLARE_API_TOKEN and TELEGRAM_BOT_TOKEN should already be in the environment.
# Do not echo them.
export ROUTINE_URL="https://YOUR_ROUTINE_WEBHOOK_HOST/…"
bash scripts/setup.sh
```

`scripts/setup.sh`:

- Creates `.secrets/tg_secret` and `.secrets/signing_secret` if they do not exist (`openssl rand -hex 32`, mode `600`)
- Does **not** print secret values
- Deploys the Worker with Wrangler
- Sets Worker secrets `ROUTINE_URL`, `SIGNING_SECRET`, and `TG_SECRET` by piping files into `wrangler secret put`
- If both `.secrets/allowed_user_id` and `.secrets/allowed_chat_ids` exist, uploads those as Worker secrets too
- Calls Telegram `setWebhook` with `secret_token` from `.secrets/tg_secret` and `allowed_updates=["message"]`, feeding the bot token and webhook secret to `curl` through a stdin config

Useful flags:

- `--generate-only` writes secret files and stops
- `--skip-deploy` if the Worker is already deployed
- `--skip-webhook` if you will register the webhook yourself

If Wrangler does not print a `*.workers.dev` URL, set `WORKER_URL` yourself and re-run with `--skip-deploy`.

To turn on the optional allowlist, write the ids to gitignored files, then run setup again:

```bash
umask 077
printf '%s' 'YOUR_TELEGRAM_USER_ID' > .secrets/allowed_user_id
printf '%s' 'YOUR_PRIVATE_CHAT_ID,YOUR_GROUP_CHAT_ID' > .secrets/allowed_chat_ids
bash scripts/setup.sh --skip-webhook
```

Leave those files absent to keep the filter off. If only one file is present, setup stops.

### 4. Register the signing secret on the routine

The routine must verify `X-Worker-Signature`. Ask your Grok Bot to call UpdateRoutine with action `set_sender_secret`:

- Pass the signing secret **in a file** (`secretFile` pointing at `.secrets/signing_secret`)
- Set `signatureHeader` to `X-Worker-Signature`

Do not paste the secret into chat. `set_sender_secret` replaces any previous sender secret on that routine, so give this webhook its own routine.

After `set_sender_secret` succeeds, delete the local `.secrets` files or keep that directory securely (mode `700`, files `600`, never committed). If you later delete `.secrets` and re-run setup, the script generates **new** secrets. Those new values must be registered again on the Worker, the Telegram webhook, and the routine (`set_sender_secret`).

### 5. Allow Telegram sends without a card every time

Auto-review may hold outbound Telegram API calls. Ask the Grok Bot to propose one Auto-review Allow rule that lists every allowed chat id, for example:

> Send Telegram messages and files to chats YOUR_PRIVATE_CHAT_ID and YOUR_GROUP_CHAT_ID using the Telegram Bot API

The owner confirms the proposed rule. One rule can cover every allowed chat. Keep the rule narrow. Anything outside Telegram still follows normal approval rules.

### 6. Smoke test

1. Send a private message to the bot. You should get a short reply in Telegram, and nothing in the Grok Bot app chat.
2. Confirm `HISTORY_DIR/<chat_id>.jsonl` has an `in` line and an `out` line.
3. Send the same update twice only if you are testing retries: the second run should see the `update_id` and stop.
4. Edit a message. The bot should not send a second reply.
5. In a group, confirm the bot stays quiet until you mention it, reply to it, say `@all`, or address everyone.
6. Message the bot from another Telegram account. It should stay silent.

## History format

Each chat has `HISTORY_DIR/<chat_id>.jsonl`. One JSON object per line:

| Field | Meaning |
| --- | --- |
| `update_id` | Telegram update id |
| `message_id` | Telegram message id |
| `chat_id` | Chat id |
| `date_unix` | Telegram `date` |
| `local_time` | Local timestamp string |
| `direction` | `in` or `out` |
| `from` | Sender label |
| `text` | Message text |
| `reply_to_message_id` | Present when the user replied to a message |

Read the last ~50 lines before answering. Append inbound messages unless that `update_id` is already logged. Append the reply with the `message_id` Telegram returns. Ignore `edited_message` updates. History files are named from the chat id; only signed-integer Telegram chat ids are accepted.

```bash
node REPO_DIR/src/history.mjs read --dir HISTORY_DIR --chat-id YOUR_PRIVATE_CHAT_ID --lines 50
echo '{"update_id":1,"message_id":2,"chat_id":YOUR_PRIVATE_CHAT_ID,"date_unix":1700000000,"local_time":"2023-11-14T22:13:20Z","direction":"in","from":"owner","text":"hello"}' \
  | node REPO_DIR/src/history.mjs append --dir HISTORY_DIR
```

Replace `REPO_DIR` and `HISTORY_DIR` with absolute paths.

## Sending replies

The token comes from `TELEGRAM_BOT_TOKEN`. Helpers split text over Telegram's 4096-character limit and strip the token from error messages. Chat ids must be signed integers.

Pass reply text and captions on stdin or from a file. Do not put them in a quoted `--text` or `--caption` shell argument.

```bash
node REPO_DIR/src/telegram.mjs send-message --chat-id YOUR_PRIVATE_CHAT_ID --text-file REPLY_FILE
node REPO_DIR/src/telegram.mjs send-document --chat-id YOUR_PRIVATE_CHAT_ID --file NOTE_FILE
node REPO_DIR/src/telegram.mjs send-photo --chat-id YOUR_PRIVATE_CHAT_ID --file PHOTO_FILE --caption-file CAPTION_FILE
```

Keep replies short.

## Tests

```bash
npm test
```

Tests cover Worker authentication and signing, ignored edits, the optional allowlist, history append/dedup/read, chat-id validation, send splitting, stdin/file input, token redaction, secret generation without printing values, and keeping setup secrets off process command lines.

## Troubleshooting

**Worker returns 403**  
Telegram's `X-Telegram-Bot-Api-Secret-Token` does not match Worker secret `TG_SECRET`. Re-run `scripts/setup.sh` so `setWebhook` and the Worker secret use the same file. Telegram `secret_token` may only contain `A–Z`, `a–z`, `0–9`, `_`, and `-`. If `.secrets` was deleted, setup generated new secrets that must be re-registered.

**Telegram delivers, but the routine never runs**  
Check that the routine is not paused, `ROUTINE_URL` is the current webhook URL from UpdateRoutine `get`, and `set_sender_secret` used `.secrets/signing_secret` with header `X-Worker-Signature`. A `200` from the Worker (`relayed 200`) means the Worker accepted the update and the routine endpoint returned 200; it does not mean the Bot finished.

**Routine runs, but Telegram stays silent**  
Confirm the sender user id and chat id are named in the routine prompt. Check group rules: in a group the bot answers only on mention, reply-to-bot, `@all`, or whole-group address. Confirm `TELEGRAM_BOT_TOKEN` is set. Ask the Grok Bot to propose the Auto-review Allow rule for the allowed chat ids, then confirm it.

**Bot replies twice after an edit**  
Edits should be ignored. Confirm the Worker is the version that drops `edited_message`, and that the routine prompt says to ignore edits.

**Bot does not see ordinary group messages**  
Privacy mode is still on, or the bot was not removed and re-added after `/setprivacy` → Disable. Bot admins receive all messages even with privacy on; do not rely on that if you want a consistent setup.

**`getUpdates` returns nothing**  
A webhook is set. Temporarily `deleteWebhook`, read `getUpdates`, then register the webhook again. Do not expect history files or the allowlist to reveal a chat that was never allowed.

**Routine usage is high**  
Turn on the Worker allowlist so strangers and other chats never wake the routine. Keep group replies limited to messages aimed at this bot.

**Approval card on every Telegram send**  
The chat id is missing from the routine prompt, or the owner has not confirmed the Auto-review Allow rule that lists the allowed chat ids.

**Errors mention the bot token**  
That is a bug in a local script or a raw `curl` URL. Use `src/telegram.mjs`, which redacts the token. Rotate the token in BotFather if it leaked.

**`setWebhook` failed**  
The Worker URL must be HTTPS on port 443, 80, 88, or 8443. Confirm `WORKER_URL` and that the Worker responds to `GET` with `ok`.

**Wrangler cannot authenticate**  
On a Grok Bot computer, set `CLOUDFLARE_API_TOKEN` as an environment secret. Interactive `wrangler login` is only a fallback.

## Security notes

- Treat the bot token, `TG_SECRET`, `SIGNING_SECRET`, Cloudflare API token, and routine webhook URL as secrets.
- `.gitignore` excludes `.secrets/`, env files, local chats config, and history JSONL.
- The Worker always answers Telegram with HTTP 200 after a valid secret check so Telegram does not retry forever. Invalid Telegram secrets get 403. The Worker also returns 403 when `TG_SECRET` is unset or empty.
- `scripts/setup.sh` feeds the bot token and webhook secret to `curl` through a stdin config, keeping those values off process command lines.
- History and send helpers accept only signed-integer chat ids, which keeps history filenames inside the history directory.
- The routine must ignore anyone who is not the owner, even if the Worker allowlist is off.
- After the routine has the sender secret, delete or lock down `.secrets`. Re-running setup after deletion creates new secrets that must be re-registered.

## License

Copyright (c) 2026 grokbot-telegram contributors.

This project is licensed under the GNU Affero General Public License v3.0 only (AGPL-3.0-only). See [LICENSE](LICENSE).
