#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { requireChatId } from "./chat-id.mjs";

export const TELEGRAM_TEXT_LIMIT = 4096;
const TOKEN_ENV = "TELEGRAM_BOT_TOKEN";

export function redactSecrets(value) {
  let text = String(value ?? "");
  const token = process.env[TOKEN_ENV];
  if (token) {
    text = text.split(token).join("[redacted]");
  }
  return text.replace(/bot\d+:[A-Za-z0-9_-]+/g, "bot[redacted]");
}

function requireToken() {
  const token = process.env[TOKEN_ENV];
  if (!token) {
    throw new Error(`${TOKEN_ENV} is not set`);
  }
  return token;
}

function apiUrl(method) {
  return `https://api.telegram.org/bot${requireToken()}/${method}`;
}

export function splitTelegramText(text, limit = TELEGRAM_TEXT_LIMIT) {
  const value = String(text ?? "");
  if (value.length <= limit) return [value];
  const chunks = [];
  let rest = value;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf("\n", limit);
    if (cut <= 0) cut = limit;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, "");
  }
  if (rest.length > 0) chunks.push(rest);
  return chunks;
}

async function parseTelegramResponse(response) {
  const raw = await response.text();
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(redactSecrets(`Telegram returned non-JSON (${response.status})`));
  }
  if (!response.ok || !data.ok) {
    const description = data.description || `HTTP ${response.status}`;
    throw new Error(redactSecrets(`Telegram API error: ${description}`));
  }
  return data.result;
}

async function telegramFetch(method, init) {
  try {
    const response = await fetch(apiUrl(method), init);
    return await parseTelegramResponse(response);
  } catch (err) {
    throw new Error(redactSecrets(err && err.message ? err.message : String(err)));
  }
}

export async function sendMessage({ chatId, text, replyToMessageId }) {
  requireChatId(chatId);
  const chunks = splitTelegramText(text);
  const messageIds = [];
  for (const chunk of chunks) {
    const payload = {
      chat_id: chatId,
      text: chunk,
    };
    if (replyToMessageId !== undefined && replyToMessageId !== null && messageIds.length === 0) {
      payload.reply_to_message_id = replyToMessageId;
    }
    const result = await telegramFetch("sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    messageIds.push(result.message_id);
  }
  return { ok: true, message_ids: messageIds, message_id: messageIds[messageIds.length - 1] };
}

async function sendFile({ method, field, chatId, filename, bytes, caption, replyToMessageId }) {
  requireChatId(chatId);
  const form = new FormData();
  form.set("chat_id", String(chatId));
  form.set(field, new Blob([bytes]), filename);
  if (caption) form.set("caption", caption);
  if (replyToMessageId !== undefined && replyToMessageId !== null) {
    form.set("reply_to_message_id", String(replyToMessageId));
  }
  const result = await telegramFetch(method, {
    method: "POST",
    body: form,
  });
  return { ok: true, message_id: result.message_id, message_ids: [result.message_id] };
}

export async function sendDocument({ chatId, filename, bytes, caption, replyToMessageId }) {
  return sendFile({
    method: "sendDocument",
    field: "document",
    chatId,
    filename,
    bytes,
    caption,
    replyToMessageId,
  });
}

export async function sendPhoto({ chatId, filename, bytes, caption, replyToMessageId }) {
  return sendFile({
    method: "sendPhoto",
    field: "photo",
    chatId,
    filename,
    bytes,
    caption,
    replyToMessageId,
  });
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

async function readTextInput(args) {
  if (args.text !== undefined) {
    throw new Error("pass reply text on stdin or with --text-file; do not use --text");
  }
  if (args["text-file"]) {
    return readFile(args["text-file"], "utf8");
  }
  if (process.stdin.isTTY) {
    throw new Error("send-message requires --text-file or stdin");
  }
  return readStdin();
}

async function readCaptionInput(args) {
  if (args.caption !== undefined) {
    throw new Error("pass captions with --caption-file; do not use --caption");
  }
  if (args["caption-file"]) {
    return readFile(args["caption-file"], "utf8");
  }
  return undefined;
}

async function main(argv) {
  const args = parseArgs(argv);
  const command = args._[0];
  const chatId = args["chat-id"];
  if (!chatId) throw new Error("missing --chat-id");
  requireChatId(chatId);
  const replyToMessageId = args["reply-to"] ? Number(args["reply-to"]) : undefined;

  if (command === "send-message") {
    const text = await readTextInput(args);
    const result = await sendMessage({
      chatId,
      text,
      replyToMessageId,
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }

  if (command === "send-document" || command === "send-photo") {
    if (!args.file) throw new Error(`${command} requires --file`);
    const bytes = await readFile(args.file);
    const filename = args.filename || basename(args.file);
    const sender = command === "send-photo" ? sendPhoto : sendDocument;
    const result = await sender({
      chatId,
      filename,
      bytes,
      caption: await readCaptionInput(args),
      replyToMessageId,
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }

  throw new Error(
    "usage: telegram.mjs send-message|send-document|send-photo --chat-id ID [--text-file PATH] [--caption-file PATH] [--file PATH]"
  );
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  main(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`${redactSecrets(err.message)}\n`);
    process.exit(1);
  });
}
