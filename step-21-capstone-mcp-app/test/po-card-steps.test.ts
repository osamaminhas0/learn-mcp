import { describe, expect, it } from "vitest";
import { stepStates } from "../widgets/po-card/steps";

// The PO card's pills must show what happened, never what "should" have happened.
describe("PO card progress", () => {
  const done = (s: ReturnType<typeof stepStates>) => s.filter((x) => x.done).map((x) => x.step);

  it("marks only the steps in the history as done, with the status as current", () => {
    const s = stepStates("sent", [{ status: "pending_approval" }, { status: "approved" }, { status: "sent" }]);
    expect(done(s)).toEqual(["pending_approval", "approved", "sent"]);
    expect(s.find((x) => x.current)?.step).toBe("sent");
  });

  it("a step that never happened stays grey, even when a later one did (the old card showed Sent here)", () => {
    const s = stepStates("received", [{ status: "pending_approval" }, { status: "approved" }, { status: "received" }]);
    expect(done(s)).toEqual(["pending_approval", "approved", "received"]);
    expect(s.find((x) => x.step === "sent")?.done).toBe(false);
  });

  it("a cancelled order keeps the steps it reached and marks none as current", () => {
    const s = stepStates("cancelled", [{ status: "pending_approval" }, { status: "approved" }, { status: "cancelled" }]);
    expect(done(s)).toEqual(["pending_approval", "approved"]);
    expect(s.some((x) => x.current)).toBe(false);
  });
});
