export type MessageEvent = {
  id: string;
  chatId: string;
  messageId: string;
  senderId: string;
  content: string;
  createdAt: string;
  updatedAt?: string;
  metadataVersion?: 1;
};
export type PrRef = { owner: string; repo: string; number: number };
export type WorkStatus =
  | "clarify" | "todo" | "doing" | "acceptance" | "verify" | "done" | "cancelled";
export type WorkSuggestion = {
  kind: "requirement" | "bug";
  title: string;
  itemId: string;
  assignedToMe: boolean;
  itemVersion: number;
  status: WorkStatus;
  progress: string;
  blocker: string;
  nextStep: string;
  dueAt: string;
  evidence: string;
};
export type Period = "daily" | "weekly" | "monthly";
export type PollHealth = {
  status: "starting" | "healthy" | "error";
  consecutiveFailures: number;
  lastSuccessAt?: string;
  lastError?: string;
  lastErrorAt?: string;
  recoveredAt?: string;
};
