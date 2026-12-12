import { describe, expect, it } from "vitest";
import cases from "../evals/cases.json";
import sheetFile from "../evals/MANUAL-PASS.md?raw";
import results from "../evals/RESULTS.md?raw";
import { connect, rpc, uniqueEmail } from "./helpers";

// The eval set's contract: the manual pass is only worth something if the sheet
// asks exactly the cases that are graded, and each case names a tool that exists.
// A renamed or removed tool fails here, before a pass is wasted on it.

// Git on Windows checks the sheet out with CRLF line ends; a prompt of several lines has LF.
const sheet = sheetFile.replaceAll("\r\n", "\n");

type Case = { id: string; role: string; prompt: string; expect: string; also?: string[] };
const all = (cases as { cases: Case[] }).cases;

describe("the eval set", () => {
  it("has 25 cases with unique IDs, from both roles", () => {
    expect(all).toHaveLength(25);
    expect(new Set(all.map((c) => c.id)).size).toBe(25);
    expect(all.filter((c) => c.role === "staff").length).toBeGreaterThanOrEqual(10);
    expect(all.filter((c) => c.role === "manager").length).toBeGreaterThanOrEqual(10);
  });

  it("the prompt sheet holds every prompt, and the results table every ID", () => {
    for (const c of all) {
      expect(sheet, c.id).toContain(c.prompt);
      expect(results, c.id).toContain(`| ${c.id} |`);
    }
  });

  it("every expected tool, and every alternative, is a tool the server lists", async () => {
    const manager = await connect({ email: uniqueEmail("evals"), name: "Evals", signUp: true });
    const names = new Set(((await rpc(manager.token, "tools/list")).result.tools as { name: string }[]).map((t) => t.name));
    for (const c of all) for (const tool of [c.expect, ...(c.also ?? [])]) expect(names.has(tool), `${c.id} names ${tool}`).toBe(true);
  });
});
