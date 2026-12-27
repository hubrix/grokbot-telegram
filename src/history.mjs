#!/usr/bin/env node
import { mkdir, readFile, appendFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { requireChatId } from "./chat-id.mjs";

const REQUIRED_FIELDS = [
  "update_id",
  "message_id",
  "chat_id",
  "date_unix",
  "local_time",
  "direction",
  "from",
  "text",
];

function historyPath(dir, chatId) {
  return join(dir, `${requireChatId(chatId)}.jsonl`);
}

function normalizeRecord(record) {
  if (!record || typeof record !== "object") {
    throw new Error("history record must be an object");
  }
  for (const field of REQUIRED_FIELDS) {
    if (record[field] === undefined || record[field] === null) {
      throw new Error(`history record missing ${field}`);
    }
  }
  if (record.direction !== "in" && record.direction !== "out") {
    throw new Error("direction must be in or out");
  }
  const out = {
    update_id: record.update_id,
    message_id: record.message_id,
    chat_id: record.chat_id,
    date_unix: record.date_unix,
    local_time: record.local_time,
    direction: record.direction,
    from: record.from,
    text: record.text,
  };
  if (record.reply_to_message_id !== undefined && record.reply_to_message_id !== null) {
    out.reply_to_message_id = record.reply_to_message_id;
  }
  return out;
}

async function readLines(file) {
  try {
    const raw = await readFile(file, "utf8");
    return raw
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  } catch (err) {
    if (err && err.code === "ENOENT") return [];
    throw err;
  }
}

export async function readHistory({ dir, chatId, lines = 50 }) {
  const file = historyPath(dir, chatId);
  const all = await readLines(file);
  const slice = all.slice(-Math.max(0, Number(lines) || 50));
  return slice.map((line) => JSON.parse(line));
}

export async function appendHistory({ dir, record }) {
  const normalized = normalizeRecord(record);
  requireChatId(normalized.chat_id);
  await mkdir(dir, { recursive: true });
  const file = historyPath(dir, normalized.chat_id);
  if (normalized.direction === "in") {
    const existing = await readLines(file);
    for (const line of existing) {
      try {
        const row = JSON.parse(line);
        if (row.direction === "in" && String(row.update_id) === String(normalized.update_id)) {
          return { appended: false, reason: "duplicate_update_id" };
        }
      } catch {
        // Skip a corrupt line rather than blocking later writes.
      }
    }
  }
  await appendFile(file, `${JSON.stringify(normalized)}\n`, "utf8");
  return { appended: true };
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        args[key] = true;
      } else {
        args[key] = next;
        i += 1;
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function main(argv) {
  const args = parseArgs(argv);
  const command = args._[0];
  const dir = args.dir || process.env.TELEGRAM_HISTORY_DIR || "./history";

  if (command === "read") {
    if (args["chat-id"] === undefined) {
      throw new Error("read requires --chat-id");
    }
    const rows = await readHistory({
      dir,
      chatId: args["chat-id"],
      lines: args.lines ? Number(args.lines) : 50,
    });
    process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
    return;
  }

  if (command === "append") {
    const raw = args.file
      ? await readFile(args.file, "utf8")
      : await readStdin();
    const record = JSON.parse(raw);
    const result = await appendHistory({ dir, record });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }

  throw new Error("usage: history.mjs read|append --dir DIR [--chat-id ID] [--lines 50]");
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  main(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  });
}
