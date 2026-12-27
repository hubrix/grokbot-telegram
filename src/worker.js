// Cloudflare Worker: Telegram -> Grok Bot routine relay
// Secrets set on Worker:
//   ROUTINE_URL    = routine webhook URL
//   SIGNING_SECRET = shared HMAC secret registered via UpdateRoutine set_sender_secret
//   TG_SECRET      = secret token passed to Telegram setWebhook
// Optional Worker secrets or vars (allowlist is off unless BOTH are non-empty):
//   ALLOWED_USER_ID  = owner's Telegram user id
//   ALLOWED_CHAT_IDS = comma-separated chat ids (private chat and optional groups)

function allowlistEnabled(env) {
  const user = String(env.ALLOWED_USER_ID ?? "").trim();
  const chats = String(env.ALLOWED_CHAT_IDS ?? "").trim();
  return user.length > 0 || chats.length > 0;
}

function allowlistConfigured(env) {
  const user = String(env.ALLOWED_USER_ID ?? "").trim();
  const chats = String(env.ALLOWED_CHAT_IDS ?? "").trim();
  return user.length > 0 && chats.length > 0;
}

function parseAllowedChats(value) {
  return new Set(
    String(value)
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
  );
}

function extractMessage(update) {
  if (!update || typeof update !== "object") return null;
  return update.message || null;
}

function isEditedMessageUpdate(update) {
  return Boolean(update && typeof update === "object" && update.edited_message && !update.message);
}

function isAllowedUpdate(update, env) {
  if (!allowlistConfigured(env)) return false;
  const message = extractMessage(update);
  if (!message || !message.from || !message.chat) return false;
  if (message.from.is_bot) return false;
  if (String(message.from.id) !== String(env.ALLOWED_USER_ID).trim()) return false;
  return parseAllowedChats(env.ALLOWED_CHAT_IDS).has(String(message.chat.id));
}

async function secretsMatch(provided, expected) {
  if (typeof expected !== "string" || expected.length === 0) return false;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode("tg-secret-compare"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const [left, right] = await Promise.all([
    crypto.subtle.sign("HMAC", key, encoder.encode(provided == null ? "" : String(provided))),
    crypto.subtle.sign("HMAC", key, encoder.encode(expected)),
  ]);
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function signBody(secret, ts, body) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${ts}.${body}`)
  );
  return Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export default {
  async fetch(req, env) {
    if (req.method !== "POST") return new Response("ok");
    if (!(await secretsMatch(req.headers.get("X-Telegram-Bot-Api-Secret-Token"), env.TG_SECRET))) {
      return new Response("forbidden", { status: 403 });
    }
    const body = await req.text();

    let update = null;
    let parsed = false;
    try {
      update = JSON.parse(body);
      parsed = true;
    } catch {
      parsed = false;
    }

    if (parsed && isEditedMessageUpdate(update)) {
      return new Response("ignored", { status: 200 });
    }

    if (allowlistEnabled(env)) {
      if (!parsed || !isAllowedUpdate(update, env)) {
        return new Response("ignored", { status: 200 });
      }
    }

    if (!env.ROUTINE_URL || !env.SIGNING_SECRET) {
      return new Response("misconfigured", { status: 500 });
    }

    const ts = Math.floor(Date.now() / 1000).toString();
    const v1 = await signBody(env.SIGNING_SECRET, ts, body);
    const r = await fetch(env.ROUTINE_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Worker-Signature": `t=${ts},v1=${v1}`,
      },
      body,
    });
    return new Response("relayed " + r.status, { status: 200 });
  },
};
