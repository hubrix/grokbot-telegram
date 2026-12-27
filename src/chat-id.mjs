const CHAT_ID_PATTERN = /^-?[0-9]+$/;

export function requireChatId(chatId) {
  if (typeof chatId === "number") {
    if (!Number.isSafeInteger(chatId)) {
      throw new Error("chat_id must be a signed integer");
    }
    return String(chatId);
  }
  const value = String(chatId ?? "");
  if (!CHAT_ID_PATTERN.test(value)) {
    throw new Error("chat_id must be a signed integer");
  }
  return value;
}
