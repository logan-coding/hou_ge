import { createHash } from "node:crypto";

export function sourceDeletionKey(chatId: string, messageId: string) {
  return createHash("sha256").update(JSON.stringify([chatId,messageId])).digest("hex");
}
