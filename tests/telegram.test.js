import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  TELEGRAM_TEXT_LIMIT,
  redactSecrets,
  sendDocument,
  sendMessage,
  sendPhoto,
  splitTelegramText,
} from "../src/telegram.mjs";

const TOKEN = "123456789:TESTTOKEN_do_not_leak";
const originalFetch = globalThis.fetch;
const originalToken = process.env.TELEGRAM_BOT_TOKEN;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
  else process.env.TELEGRAM_BOT_TOKEN = originalToken;
});

describe("splitTelegramText", () => {
  it("returns a single chunk when under the limit", () => {
    assert.deepEqual(splitTelegramText("short"), ["short"]);
  });

  it("splits on the last newline before the 4096-character limit", () => {
    const first = "a".repeat(4000);
    const second = "b".repeat(200);
    const chunks = splitTelegramText(`${first}\n${second}`);
    assert.equal(chunks.length, 2);
    assert.equal(chunks[0], first);
    assert.equal(chunks[1], second);
    for (const chunk of chunks) {
      assert.ok(chunk.length <= TELEGRAM_TEXT_LIMIT);
    }
  });

  it("hard-splits when there is no newline", () => {
    const text = "x".repeat(TELEGRAM_TEXT_LIMIT + 10);
    const chunks = splitTelegramText(text);
    assert.equal(chunks.length, 2);
    assert.equal(chunks[0].length, TELEGRAM_TEXT_LIMIT);
    assert.equal(chunks[1], "x".repeat(10));
  });
});

describe("redactSecrets", () => {
  it("never leaves the bot token in error text", () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const leaked = `request to https://api.telegram.org/bot${TOKEN}/sendMessage failed`;
    const redacted = redactSecrets(leaked);
    assert.equal(redacted.includes(TOKEN), false);
    assert.match(redacted, /\[redacted\]/);
  });
});

describe("send helpers", () => {
  it("sends chat messages with the env token and splits long text", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      const payload = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          ok: true,
          result: { message_id: calls.length, chat: { id: payload.chat_id } },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const text = `${"a".repeat(4096)}\nsecond`;
    const result = await sendMessage({ chatId: 111111111, text });
    assert.equal(calls.length, 2);
    assert.equal(result.ok, true);
    assert.deepEqual(result.message_ids, [1, 2]);
    for (const call of calls) {
      assert.equal(call.url.includes(TOKEN), true);
      assert.equal(call.url.includes("/sendMessage"), true);
      const payload = JSON.parse(call.init.body);
      assert.equal(payload.chat_id, 111111111);
      assert.ok(payload.text.length <= TELEGRAM_TEXT_LIMIT);
    }
  });

  it("refuses to send when the token env var is missing", async () => {
    delete process.env.TELEGRAM_BOT_TOKEN;
    await assert.rejects(
      () => sendMessage({ chatId: 111111111, text: "hi" }),
      (err) => {
        assert.match(String(err.message), /TELEGRAM_BOT_TOKEN/);
        assert.equal(String(err.message).includes(TOKEN), false);
        return true;
      }
    );
  });

  it("redacts the token if Telegram or fetch throws", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    globalThis.fetch = async () => {
      throw new Error(`connect failed for bot${TOKEN}`);
    };
    await assert.rejects(
      () => sendMessage({ chatId: 111111111, text: "hi" }),
      (err) => {
        assert.equal(String(err.message).includes(TOKEN), false);
        assert.match(String(err.message), /\[redacted\]/);
        return true;
      }
    );
  });

  it("posts documents and photos as multipart form data", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: 9 } }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const doc = await sendDocument({
      chatId: 111111111,
      filename: "note.txt",
      bytes: Buffer.from("hello file"),
    });
    const photo = await sendPhoto({
      chatId: 111111111,
      filename: "pic.jpg",
      bytes: Buffer.from("fake-image"),
      caption: "look",
    });

    assert.equal(doc.message_id, 9);
    assert.equal(photo.message_id, 9);
    assert.match(calls[0].url, /\/sendDocument$/);
    assert.match(calls[1].url, /\/sendPhoto$/);
    assert.equal(calls[0].init.body instanceof FormData, true);
    assert.equal(calls[1].init.body instanceof FormData, true);
  });

  it("rejects chat ids that are not signed integers before calling Telegram", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    let called = false;
    globalThis.fetch = async () => {
      called = true;
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    await assert.rejects(
      () => sendMessage({ chatId: "../escape", text: "hi" }),
      /signed integer/i
    );
    await assert.rejects(
      () => sendDocument({ chatId: "/tmp/evil", filename: "note.txt", bytes: Buffer.from("x") }),
      /signed integer/i
    );
    await assert.rejects(
      () => sendPhoto({ chatId: "12.0", filename: "pic.jpg", bytes: Buffer.from("x") }),
      /signed integer/i
    );
    assert.equal(called, false);
  });
});
