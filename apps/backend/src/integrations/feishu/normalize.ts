import { DateTime } from "luxon";
import { createHash } from "node:crypto";
import type { MessageEvent } from "@hou-ge/contracts";
type ObjectValue = Record<string, unknown>;
function object(value: unknown): ObjectValue {
  return value && typeof value === "object" ? value as ObjectValue : {};
}
function text(value: unknown): string {
  if (typeof value === "string") {
    try { return text(JSON.parse(value)); } catch { return value; }
  }
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join("\n");
  const row = object(value);
  if (row.tag === "at") return "";
  if (row.tag === "a") return `${row.text ?? ""} ${row.href ?? ""}`;
  if (typeof row.text === "string") return row.text;
  return Object.values(row).map(text).filter(Boolean).join("\n");
}
export function normalizeMessage(raw: unknown, fallbackChat = ""): MessageEvent {
  const envelope = object(raw);
  const payload = object(envelope.payload ?? envelope.data ?? raw);
  const event = object(typeof payload.event === "object" ? payload.event :
    typeof envelope.event === "object" ? envelope.event : payload);
  const m = object(event.message ?? event);
  const sender = object(event.sender ?? m.sender);
  if (["app", "bot"].includes(String(sender.sender_type ?? sender.type))) throw new Error("Ignored bot message");
  const chatId = String(m.chat_id ?? fallbackChat);
  const messageId = String(m.message_id ?? m.id ?? "");
  const senderValue = m.sender_id ?? sender.sender_id ?? sender.id;
  const senderId = typeof senderValue === "string" ? senderValue :
    String(object(senderValue).open_id ?? object(senderValue).user_id ?? "");
  const content = m.deleted===true ? "" : text(m.content ?? object(m.body).content ?? "");
  const time = String(m.create_time ?? m.timestamp ?? "");
  const number = Number(time);
  const date = /^\d+$/.test(time) ? new Date(number < 1e12 ? number * 1000 : number) : /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(time) ?
    DateTime.fromFormat(time,"yyyy-MM-dd HH:mm",{zone:"Asia/Shanghai"}).toJSDate() : new Date(time);
  if (!chatId.startsWith("oc_") || !messageId.startsWith("om_") ||
      !Number.isFinite(date.getTime())) throw new Error("Invalid Feishu message identifiers/time");
  const revision = String(m.update_time ?? "") + ":" + content;
  const update = m.update_time === undefined ? date :
    /^\d+$/.test(String(m.update_time)) ?
      new Date(Number(m.update_time) < 1e12 ? Number(m.update_time)*1000 : Number(m.update_time)) :
      new Date(String(m.update_time));
  if (!Number.isFinite(update.getTime())) throw new Error("Invalid Feishu revision time");
  const id = createHash("sha256").update(`${chatId}:${messageId}:${revision}`).digest("hex");
  return { id, chatId, messageId, senderId, content, createdAt: date.toISOString(),updatedAt:update.toISOString(),
    ...(m.__houGeMetadataVersion===1 ? {metadataVersion:1 as const} : {}) };
}
