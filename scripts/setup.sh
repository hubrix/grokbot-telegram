#!/usr/bin/env bash
# Generate Worker secrets, deploy the relay, and register the Telegram webhook.
# Secret values are written to files and never printed.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SECRETS_DIR="${SECRETS_DIR:-$ROOT/.secrets}"
WRANGLER="${WRANGLER:-npx --yes wrangler}"
GENERATE_ONLY=0
SKIP_DEPLOY=0
SKIP_WEBHOOK=0

usage() {
  cat <<'EOF'
Usage: scripts/setup.sh [--generate-only] [--skip-deploy] [--skip-webhook]

Environment:
  SECRETS_DIR            Directory for generated secret files (default: .secrets)
  CLOUDFLARE_API_TOKEN   Preferred Cloudflare auth on a Grok Bot computer
  TELEGRAM_BOT_TOKEN     Bot token from BotFather (required unless --generate-only)
  WORKER_URL             Public Worker URL (optional; parsed from wrangler deploy)
  ROUTINE_URL            Grok Bot routine webhook URL (required to set Worker secrets)

Optional gitignored allowlist files (upload as Worker secrets when both exist):
  $SECRETS_DIR/allowed_user_id
  $SECRETS_DIR/allowed_chat_ids

The Telegram bot token is read from the environment and is never echoed.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --generate-only) GENERATE_ONLY=1 ;;
    --skip-deploy) SKIP_DEPLOY=1 ;;
    --skip-webhook) SKIP_WEBHOOK=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 1 ;;
  esac
  shift
done

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "missing required command: $1" >&2
    exit 1
  }
}

generate_secret() {
  local file="$1"
  if [[ -f "$file" ]]; then
    return 0
  fi
  umask 077
  openssl rand -hex 32 | tr -d '\n' >"$file"
  chmod 600 "$file"
}

put_worker_secret() {
  local name="$1"
  local file="$2"
  # Pipe from a file so the value never appears on argv or in logs.
  tr -d '\n' <"$file" | $WRANGLER secret put "$name" >/dev/null
}

curl_config_escape() {
  local value="$1"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  printf '%s' "$value"
}

register_webhook() {
  local worker_url="$1"
  local secret_file="$2"
  if [[ -z "${TELEGRAM_BOT_TOKEN:-}" ]]; then
    echo "TELEGRAM_BOT_TOKEN is not set" >&2
    exit 1
  fi
  local secret
  secret="$(tr -d '\n' <"$secret_file")"
  local response
  # Feed curl a config on stdin so the bot token and secret_token never appear on argv.
  response="$(
    {
      printf 'request = "POST"\n'
      printf 'url = "https://api.telegram.org/bot%s/setWebhook"\n' "$(curl_config_escape "$TELEGRAM_BOT_TOKEN")"
      printf 'data-urlencode = "url=%s"\n' "$(curl_config_escape "$worker_url")"
      printf 'data-urlencode = "secret_token=%s"\n' "$(curl_config_escape "$secret")"
      printf 'data-urlencode = "allowed_updates=[\\"message\\"]"\n'
    } | curl -sS --config -
  )"
  if ! printf '%s' "$response" | grep -Eq '"ok"[[:space:]]*:[[:space:]]*true'; then
    echo "Telegram setWebhook failed" >&2
    # Description is safe; the token is not included in Telegram's JSON error body.
    printf '%s\n' "$response" | sed 's/[0-9]\{6,\}:[A-Za-z0-9_-]*/[redacted]/g' >&2
    exit 1
  fi
  echo "Telegram webhook registered"
}

need_cmd openssl
mkdir -p "$SECRETS_DIR"
chmod 700 "$SECRETS_DIR"

generate_secret "$SECRETS_DIR/tg_secret"
generate_secret "$SECRETS_DIR/signing_secret"
echo "Secrets are in $SECRETS_DIR (values not shown)"

if [[ "$GENERATE_ONLY" -eq 1 ]]; then
  exit 0
fi

need_cmd curl
if [[ -z "${CLOUDFLARE_API_TOKEN:-}" ]]; then
  echo "CLOUDFLARE_API_TOKEN is not set; Wrangler will use an existing login if one is present" >&2
fi
if [[ -z "${TELEGRAM_BOT_TOKEN:-}" ]]; then
  echo "TELEGRAM_BOT_TOKEN is not set" >&2
  exit 1
fi
if [[ -z "${ROUTINE_URL:-}" ]]; then
  echo "ROUTINE_URL is not set" >&2
  exit 1
fi

if [[ ! -f "$SECRETS_DIR/routine_url" ]]; then
  umask 077
  printf '%s\n' "$ROUTINE_URL" >"$SECRETS_DIR/routine_url"
  chmod 600 "$SECRETS_DIR/routine_url"
fi

cd "$ROOT"

if [[ "$SKIP_DEPLOY" -eq 0 ]]; then
  deploy_log="$(mktemp)"
  # shellcheck disable=SC2086
  $WRANGLER deploy | tee "$deploy_log"
  if [[ -z "${WORKER_URL:-}" ]]; then
    WORKER_URL="$(grep -Eo 'https://[A-Za-z0-9._-]+\.workers\.dev' "$deploy_log" | tail -n 1 || true)"
  fi
  rm -f "$deploy_log"
fi

if [[ -z "${WORKER_URL:-}" ]]; then
  echo "WORKER_URL is not set and could not be parsed from deploy output" >&2
  exit 1
fi

put_worker_secret ROUTINE_URL "$SECRETS_DIR/routine_url"
put_worker_secret SIGNING_SECRET "$SECRETS_DIR/signing_secret"
put_worker_secret TG_SECRET "$SECRETS_DIR/tg_secret"

if [[ -f "$SECRETS_DIR/allowed_user_id" || -f "$SECRETS_DIR/allowed_chat_ids" ]]; then
  if [[ ! -f "$SECRETS_DIR/allowed_user_id" || ! -f "$SECRETS_DIR/allowed_chat_ids" ]]; then
    echo "set both $SECRETS_DIR/allowed_user_id and $SECRETS_DIR/allowed_chat_ids, or neither" >&2
    exit 1
  fi
  put_worker_secret ALLOWED_USER_ID "$SECRETS_DIR/allowed_user_id"
  put_worker_secret ALLOWED_CHAT_IDS "$SECRETS_DIR/allowed_chat_ids"
  echo "Worker allowlist secrets updated (values not shown)"
fi

echo "Worker secrets updated (values not shown)"

if [[ "$SKIP_WEBHOOK" -eq 0 ]]; then
  register_webhook "$WORKER_URL" "$SECRETS_DIR/tg_secret"
fi

echo "Setup complete. Give the routine the signing secret from $SECRETS_DIR/signing_secret using secretFile; do not paste it into chat."
echo "After set_sender_secret, delete $SECRETS_DIR or keep it securely. Re-running setup after deleting those files generates new secrets that must be re-registered on the Worker, Telegram webhook, and routine."
