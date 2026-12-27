import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../src/telegram.mjs", import.meta.url));

describe("telegram CLI input", () => {
  it("reads reply text from stdin rather than requiring --text", async () => {
    const result = spawnSync(
      process.execPath,
      [cli, "send-message", "--chat-id", "111111111"],
      {
        encoding: "utf8",
        input: 'He said "hello" and $(whoami)\n',
        env: { ...process.env, TELEGRAM_BOT_TOKEN: "" },
      }
    );
    assert.notEqual(result.status, 0);
    const combined = `${result.stdout}\n${result.stderr}`;
    assert.match(combined, /TELEGRAM_BOT_TOKEN/);
    assert.equal(combined.includes("--text"), false);
  });

  it("reads reply text from --text-file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tg-cli-"));
    const file = join(dir, "reply.txt");
    await writeFile(file, "Reply with quotes: \"ok\"\n", "utf8");
    const result = spawnSync(
      process.execPath,
      [cli, "send-message", "--chat-id", "111111111", "--text-file", file],
      {
        encoding: "utf8",
        env: { ...process.env, TELEGRAM_BOT_TOKEN: "" },
      }
    );
    assert.notEqual(result.status, 0);
    assert.match(`${result.stdout}\n${result.stderr}`, /TELEGRAM_BOT_TOKEN/);
  });

  it("rejects --text so quoted shell arguments are not the documented path", () => {
    const result = spawnSync(
      process.execPath,
      [cli, "send-message", "--chat-id", "111111111", "--text", 'say "hi"'],
      {
        encoding: "utf8",
        env: { ...process.env, TELEGRAM_BOT_TOKEN: "123456789:TESTTOKEN_do_not_leak" },
      }
    );
    assert.notEqual(result.status, 0);
    assert.match(`${result.stdout}\n${result.stderr}`, /text-file|stdin/);
  });

  it("rejects a chat id that is not a signed integer", () => {
    const result = spawnSync(
      process.execPath,
      [cli, "send-message", "--chat-id", "../escape"],
      {
        encoding: "utf8",
        input: "hello\n",
        env: { ...process.env, TELEGRAM_BOT_TOKEN: "000000000:TESTTOKEN_do_not_leak" },
      }
    );
    assert.notEqual(result.status, 0);
    assert.match(`${result.stdout}\n${result.stderr}`, /signed integer/i);
  });
});
