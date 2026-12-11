import { beforeAll, describe, expect, it } from "vitest";
import dashboardSet from "../evals/dashboard-cases.json";
import evalSet from "../evals/tool-cases.json";
import { connect, rpc, uniqueEmail } from "./helpers";

// Step 17: keeps the eval set honest WITHOUT a model, so it runs in CI for free.
// If a tool is renamed, an enum value changes or a widget moves, this fails here
// instead of the paid eval run reporting a confusing miss. It also guarantees the
// live run (which really calls the server through the Claude API's MCP connector)
// only ever names read-only tools, so an eval can never change data.

interface EvalCase {
  id: string;
  persona: "manager" | "staff";
  prompt: string;
  tool: string;
  args: Record<string, unknown>;
  widget?: string;
  acceptable?: string[];
  live?: boolean;
}

interface ListedTool {
  name: string;
  inputSchema: { properties?: Record<string, { enum?: unknown[]; type?: string; pattern?: string }>; required?: string[] };
  annotations?: { readOnlyHint?: boolean };
  _meta?: { ui?: { resourceUri?: string } };
}

const cases = evalSet.cases as EvalCase[];
let tools: Map<string, ListedTool>;

beforeAll(async () => {
  const user = await connect({ email: uniqueEmail("eval-contract"), signUp: true });
  const reply = await rpc(user.token, "tools/list");
  tools = new Map((reply.result.tools as ListedTool[]).map((t) => [t.name, t]));
});

describe("the eval set matches the server's real tools", () => {
  it("has 33 cases (30 from step 17, 2 billing cases from step 20, 1 for step 18's test plan row 6) with unique ids, from both a manager and staff", () => {
    expect(cases).toHaveLength(33);
    expect(new Set(cases.map((c) => c.id)).size).toBe(33);
    expect(cases.some((c) => c.persona === "manager")).toBe(true);
    expect(cases.some((c) => c.persona === "staff")).toBe(true);
  });

  it.each(cases.map((c) => [c.id, c] as const))("%s names a real tool, real argument names and enum values", (_id, c) => {
    const tool = tools.get(c.tool);
    expect(tool, `${c.id}: no tool named ${c.tool}`).toBeDefined();
    for (const alt of c.acceptable ?? []) expect(tools.has(alt), `${c.id}: acceptable tool ${alt} does not exist`).toBe(true);
    const properties = tool!.inputSchema.properties ?? {};
    for (const [key, value] of Object.entries(c.args)) {
      expect(Object.keys(properties), `${c.id}: ${c.tool} has no argument ${key}`).toContain(key);
      const allowed = properties[key].enum;
      if (allowed) expect(allowed, `${c.id}: ${key}=${String(value)} is not one of ${c.tool}'s values`).toContain(value);
    }
  });

  it.each(cases.filter((c) => c.widget).map((c) => [c.id, c] as const))("%s expects the widget its tool really shows", (_id, c) => {
    expect(tools.get(c.tool)?._meta?.ui?.resourceUri).toBe(c.widget);
  });

  it("every tool with a widget is covered by at least one case", () => {
    const withWidget = [...tools.values()].filter((t) => t._meta?.ui?.resourceUri).map((t) => t.name);
    // Step 19: across both sets, since the dashboard tool is covered by the dashboard set.
    const covered = new Set([...cases, ...(dashboardSet.cases as EvalCase[])].filter((c) => c.widget).map((c) => c.tool));
    expect(withWidget.filter((name) => !covered.has(name))).toEqual([]);
  });

  it("the live run only ever names read-only tools, so an eval can't change data", () => {
    const live = cases.filter((c) => c.live);
    expect(live.length).toBeGreaterThanOrEqual(6);
    for (const c of live) {
      for (const name of [c.tool, ...(c.acceptable ?? [])]) {
        expect(tools.get(name)?.annotations?.readOnlyHint, `${c.id}: ${name} is not read-only`).toBe(true);
      }
    }
  });
});

// Step 19: the dashboard eval set (evals/dashboard-cases.json, `npm run evals -- --set dashboard`).

const dashboardCases = dashboardSet.cases as (EvalCase & { includes?: Record<string, unknown[]> })[];

describe("the dashboard eval set matches the server's real tools", () => {
  it("has 20 cases with unique ids, and some that should NOT build a dashboard", () => {
    expect(dashboardCases).toHaveLength(20);
    expect(new Set(dashboardCases.map((c) => c.id)).size).toBe(20);
    expect(dashboardCases.filter((c) => c.tool === "show_sales_dashboard").length).toBeGreaterThanOrEqual(14);
    expect(dashboardCases.filter((c) => c.tool !== "show_sales_dashboard").length).toBeGreaterThanOrEqual(3);
  });

  it.each(dashboardCases.map((c) => [c.id, c] as const))("%s names a real tool, arguments, enum values and panels", (_id, c) => {
    const tool = tools.get(c.tool);
    expect(tool, `${c.id}: no tool named ${c.tool}`).toBeDefined();
    for (const alt of c.acceptable ?? []) expect(tools.has(alt), `${c.id}: acceptable tool ${alt} does not exist`).toBe(true);
    const properties = tool!.inputSchema.properties ?? {};
    for (const [key, value] of Object.entries(c.args)) {
      expect(Object.keys(properties), `${c.id}: ${c.tool} has no argument ${key}`).toContain(key);
      const allowed = properties[key].enum;
      if (allowed) expect(allowed, `${c.id}: ${key}=${String(value)} is not one of ${c.tool}'s values`).toContain(value);
    }
    for (const [key, values] of Object.entries(c.includes ?? {})) {
      const items = (properties[key] as { items?: { enum?: unknown[] } } | undefined)?.items?.enum;
      expect(items, `${c.id}: ${c.tool}.${key} is not an array of named values`).toBeDefined();
      for (const v of values) expect(items, `${c.id}: ${String(v)} is not a ${key} value`).toContain(v);
      expect(values.length).toBeLessThanOrEqual(6);
    }
    if (c.widget) expect(tool!._meta?.ui?.resourceUri).toBe(c.widget);
  });

  it("the live dashboard cases only name read-only tools", () => {
    for (const c of dashboardCases.filter((c) => c.live)) {
      for (const name of [c.tool, ...(c.acceptable ?? [])]) expect(tools.get(name)?.annotations?.readOnlyHint, `${c.id}: ${name}`).toBe(true);
    }
  });
});
