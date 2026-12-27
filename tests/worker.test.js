import { createHmac } from "node:crypto";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { afterEach, describe, it } from "node:test";
import worker from "../src/worker.js";

const TG_SECRET = "tg-secret-token";
const SIGNING_SECRET = "signing-secret-value";
const ROUTINE_URL = "https://routine.example.test/webhook";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function env(overrides = {}) {
  return {
    TG_SECRET,
    SIGNING_SECRET,
    ROUTINE_URL,
    ...overrides,
  };
}

function telegramUpdate(overrides = {}) {
  return {
    update_id: 1001,
    message: {
      message_id: 7,
      date: 1700000000,
      text: "hello",
      from: { id: 111111111, is_bot: false, first_name: "Owner" },
      chat: { id: 111111111, type: "private" },
      ...overrides.message,
    },
    ...overrides,
  };
}

function post(body, headers = {}) {
  return new Request("https://worker.example.test/", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Telegram-Bot-Api-Secret-Token": TG_SECRET,
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function expectedSignature(secret, ts, body) {
  return createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
}

describe("worker relay", () => {
  it("returns ok for non-POST requests without forwarding", async () => {
    let forwarded = false;
    globalThis.fetch = async () => {
      forwarded = true;
      return new Response("nope", { status: 500 });
    };

    const res = await worker.fetch(new Request("https://worker.example.test/"), env());
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "ok");
    assert.equal(forwarded, false);
  });

  it("rejects a missing or wrong Telegram secret token", async () => {
    let forwarded = false;
    globalThis.fetch = async () => {
      forwarded = true;
      return new Response("ok");
    };

    const missing = await worker.fetch(
      new Request("https://worker.example.test/", {
        method: "POST",
        body: JSON.stringify(telegramUpdate()),
      }),
      env()
    );
    assert.equal(missing.status, 403);

    const wrong = await worker.fetch(
      post(telegramUpdate(), { "X-Telegram-Bot-Api-Secret-Token": "nope" }),
      env()
    );
    assert.equal(wrong.status, 403);
    assert.equal(forwarded, false);
  });

  it("rejects requests when TG_SECRET is unset or empty", async () => {
    let forwarded = false;
    globalThis.fetch = async () => {
      forwarded = true;
      return new Response("ok");
    };

    const unset = await worker.fetch(post(telegramUpdate()), env({ TG_SECRET: undefined }));
    assert.equal(unset.status, 403);

    const empty = await worker.fetch(
      post(telegramUpdate(), { "X-Telegram-Bot-Api-Secret-Token": "" }),
      env({ TG_SECRET: "" })
    );
    assert.equal(empty.status, 403);
    assert.equal(forwarded, false);
  });

  it("compares the Telegram secret token in constant time", async () => {
    const src = await readFile(new URL("../src/worker.js", import.meta.url), "utf8");
    assert.equal(
      /X-Telegram-Bot-Api-Secret-Token["']\)\s*!==\s*env\.TG_SECRET/.test(src),
      false,
      "secret token must not be compared with !=="
    );
    assert.match(src, /timingSafeEqual|constantTimeEqual|secretsMatch/);
  });

  it("forwards the raw body with the proven HMAC signature scheme", async () => {
    const body = JSON.stringify(telegramUpdate());
    let captured;
    globalThis.fetch = async (url, init) => {
      captured = { url, init };
      return new Response("accepted", { status: 200 });
    };

    const before = Math.floor(Date.now() / 1000);
    const res = await worker.fetch(post(body), env());
    const after = Math.floor(Date.now() / 1000);

    assert.equal(res.status, 200);
    assert.equal(await res.text(), "relayed 200");
    assert.equal(captured.url, ROUTINE_URL);
    assert.equal(captured.init.method, "POST");
    assert.equal(captured.init.body, body);
    assert.equal(captured.init.headers["Content-Type"], "application/json");

    const header = captured.init.headers["X-Worker-Signature"];
    const match = /^t=(\d+),v1=([0-9a-f]+)$/.exec(header);
    assert.ok(match, `unexpected signature header: ${header}`);
    const ts = Number(match[1]);
    assert.ok(ts >= before && ts <= after);
    assert.equal(match[2], expectedSignature(SIGNING_SECRET, match[1], body));
  });

  it("still returns 200 to Telegram when the routine responds with an error", async () => {
    globalThis.fetch = async () => new Response("no", { status: 503 });
    const res = await worker.fetch(post(telegramUpdate()), env());
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "relayed 503");
  });

  it("ignores edited_message updates so edits do not wake the routine", async () => {
    let forwarded = false;
    globalThis.fetch = async () => {
      forwarded = true;
      return new Response("ok", { status: 200 });
    };

    const edited = {
      update_id: 1002,
      edited_message: {
        message_id: 7,
        date: 1700000000,
        edit_date: 1700000100,
        text: "hello edited",
        from: { id: 111111111, is_bot: false, first_name: "Owner" },
        chat: { id: 111111111, type: "private" },
      },
    };
    const res = await worker.fetch(post(edited), env());
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "ignored");
    assert.equal(forwarded, false);
  });
});

describe("optional allowlist", () => {
  it("forwards every authenticated update when the allowlist is unset", async () => {
    let forwarded = false;
    globalThis.fetch = async () => {
      forwarded = true;
      return new Response("ok", { status: 200 });
    };

    const stranger = telegramUpdate({
      message: {
        from: { id: 222222222, is_bot: false, first_name: "Stranger" },
        chat: { id: 222222222, type: "private" },
      },
    });
    const res = await worker.fetch(post(stranger), env());
    assert.equal(res.status, 200);
    assert.equal(forwarded, true);
  });

  it("drops strangers and disallowed chats without waking the routine", async () => {
    let forwarded = 0;
    globalThis.fetch = async () => {
      forwarded += 1;
      return new Response("ok", { status: 200 });
    };

    const allow = env({
      ALLOWED_USER_ID: "111111111",
      ALLOWED_CHAT_IDS: "111111111,-1001234567890",
    });

    const stranger = await worker.fetch(
      post(
        telegramUpdate({
          message: {
            from: { id: 222222222, is_bot: false, first_name: "Stranger" },
            chat: { id: 111111111, type: "private" },
          },
        })
      ),
      allow
    );
    assert.equal(stranger.status, 200);
    assert.equal(await stranger.text(), "ignored");

    const otherChat = await worker.fetch(
      post(
        telegramUpdate({
          message: {
            from: { id: 111111111, is_bot: false, first_name: "Owner" },
            chat: { id: -1009999999999, type: "supergroup" },
          },
        })
      ),
      allow
    );
    assert.equal(await otherChat.text(), "ignored");

    const bot = await worker.fetch(
      post(
        telegramUpdate({
          message: {
            from: { id: 111111111, is_bot: true, first_name: "OtherBot" },
            chat: { id: 111111111, type: "private" },
          },
        })
      ),
      allow
    );
    assert.equal(await bot.text(), "ignored");
    assert.equal(forwarded, 0);
  });

  it("forwards the owner in an allowed chat when the allowlist is set", async () => {
    let forwarded = false;
    globalThis.fetch = async () => {
      forwarded = true;
      return new Response("ok", { status: 200 });
    };

    const res = await worker.fetch(
      post(
        telegramUpdate({
          message: {
            from: { id: 111111111, is_bot: false, first_name: "Owner" },
            chat: { id: -1001234567890, type: "supergroup" },
            text: "@example_bot ping",
          },
        })
      ),
      env({
        ALLOWED_USER_ID: "111111111",
        ALLOWED_CHAT_IDS: "111111111, -1001234567890",
      })
    );
    assert.equal(await res.text(), "relayed 200");
    assert.equal(forwarded, true);
  });

  it("fails closed when only one allowlist variable is set", async () => {
    let forwarded = false;
    globalThis.fetch = async () => {
      forwarded = true;
      return new Response("ok", { status: 200 });
    };

    const res = await worker.fetch(
      post(telegramUpdate()),
      env({ ALLOWED_USER_ID: "111111111" })
    );
    assert.equal(await res.text(), "ignored");
    assert.equal(forwarded, false);
  });
});
