import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { appendHistory, readHistory } from "../src/history.mjs";

async function tempDir() {
  return mkdtemp(join(tmpdir(), "tg-history-"));
}

function inbound(overrides = {}) {
  return {
    update_id: 10,
    message_id: 20,
    chat_id: 111111111,
    date_unix: 1700000000,
    local_time: "2023-11-14T22:13:20Z",
    direction: "in",
    from: "owner",
    text: "hello",
    ...overrides,
  };
}

describe("history", () => {
  it("appends JSONL records and reads the last N lines", async () => {
    const dir = await tempDir();
    for (let i = 1; i <= 5; i += 1) {
      const result = await appendHistory({
        dir,
        record: inbound({ update_id: i, message_id: i, text: `m${i}` }),
      });
      assert.equal(result.appended, true);
    }

    const last = await readHistory({ dir, chatId: 111111111, lines: 3 });
    assert.equal(last.length, 3);
    assert.deepEqual(
      last.map((row) => row.text),
      ["m3", "m4", "m5"]
    );
  });

  it("skips an inbound update_id that is already logged", async () => {
    const dir = await tempDir();
    const first = await appendHistory({ dir, record: inbound() });
    const second = await appendHistory({
      dir,
      record: inbound({ text: "duplicate delivery" }),
    });
    assert.equal(first.appended, true);
    assert.equal(second.appended, false);
    assert.equal(second.reason, "duplicate_update_id");

    const rows = await readHistory({ dir, chatId: 111111111, lines: 50 });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].text, "hello");
  });

  it("appends an outbound reply even when it shares the inbound update_id", async () => {
    const dir = await tempDir();
    await appendHistory({ dir, record: inbound() });
    const out = await appendHistory({
      dir,
      record: inbound({
        direction: "out",
        from: "bot",
        text: "hi",
        message_id: 21,
      }),
    });
    assert.equal(out.appended, true);
    const rows = await readHistory({ dir, chatId: 111111111, lines: 50 });
    assert.equal(rows.length, 2);
    assert.equal(rows[1].direction, "out");
    assert.equal(rows[1].message_id, 21);
  });

  it("keeps an optional reply_to_message_id", async () => {
    const dir = await tempDir();
    await appendHistory({
      dir,
      record: inbound({ reply_to_message_id: 19, text: "quoting you" }),
    });
    const rows = await readHistory({ dir, chatId: 111111111, lines: 50 });
    assert.equal(rows[0].reply_to_message_id, 19);
  });

  it("writes one file per chat", async () => {
    const dir = await tempDir();
    await appendHistory({ dir, record: inbound({ chat_id: 111111111 }) });
    await appendHistory({
      dir,
      record: inbound({ chat_id: -1001234567890, update_id: 11, text: "group" }),
    });
    const privateRows = await readHistory({ dir, chatId: 111111111, lines: 50 });
    const groupRows = await readHistory({
      dir,
      chatId: -1001234567890,
      lines: 50,
    });
    assert.equal(privateRows.length, 1);
    assert.equal(groupRows[0].text, "group");
    const raw = await readFile(join(dir, "111111111.jsonl"), "utf8");
    assert.match(raw, /"direction":"in"/);
  });

  it("rejects chat ids that are not signed integers so paths cannot escape", async () => {
    const dir = await tempDir();
    const invalid = [
      "../escape",
      "/tmp/evil",
      "111111111/../../outside",
      "111111111.jsonl",
      "1e2",
      "12.0",
      "+111111111",
      "",
      "abc",
    ];

    for (const chatId of invalid) {
      await assert.rejects(
        () => readHistory({ dir, chatId, lines: 1 }),
        /signed integer/i
      );
      await assert.rejects(
        () => appendHistory({ dir, record: inbound({ chat_id: chatId }) }),
        /signed integer/i
      );
    }
  });
});
