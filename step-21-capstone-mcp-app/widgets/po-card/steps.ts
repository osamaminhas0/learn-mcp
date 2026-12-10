// The PO card's progress pills, from what really happened. A step is "done" only
// if the order's history has it: an order received without ever being sent must
// not show "Sent" as done (found in the step 21 screenshots, 2026-12-10).
// Plain TypeScript, so the Worker's tests can check it too.

export type Status = "pending_approval" | "approved" | "sent" | "received" | "cancelled";
export const STEPS: Status[] = ["pending_approval", "approved", "sent", "received"];

export function stepStates(status: Status, history: { status: Status }[]): { step: Status; done: boolean; current: boolean }[] {
  const happened = new Set(history.map((h) => h.status));
  return STEPS.map((step) => ({ step, done: happened.has(step), current: step === status }));
}
