import { beforeAll, describe, expect, it } from "vitest";
import { Browser, callTool, connect, db, mcpRequest, uniqueEmail, type Connection } from "../helpers";

// The tenant context: the company comes only from the verified token, and the
// membership and role are re-checked on every request.

async function addMember(userId: string, orgId: string, role: "admin" | "member") {
  await db()
    .prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString())
    .run();
}

describe("tenant context", () => {
  let admin: Connection; // admin of company A
  let worker: Connection; // signs up (own company), then joins A as a member

  beforeAll(async () => {
    admin = await connect({ email: uniqueEmail("ctx-admin"), name: "Ctx Admin", signUp: true });
    const own = await connect({ email: uniqueEmail("ctx-worker"), name: "Ctx Worker", signUp: true });
    await addMember(own.userId, admin.orgId, "member");
    // Belongs to two companies now, so the sign-in asks which one: pick A.
    worker = await connect({ email: own.email, browser: own.browser, pickOrgId: admin.orgId });
    expect(worker.orgId).toBe(admin.orgId);
  });

  it("staff get a 403-style refusal from every manager tool", async () => {
    for (const [tool, args] of [
      ["update_company_settings", { currency: "USD" }],
      ["invite_member", { email: "x@example.com" }],
      ["remove_member", { email: admin.email }],
      ["list_company_members", {}],
    ] as const) {
      const reply = await callTool(worker.token, tool, args);
      expect(reply.result.isError, tool).toBe(true);
      expect(reply.result.content[0].text, tool).toMatch(/^Forbidden \(403\)/);
    }
  });

  it("a tool argument naming another company is ignored: the call still runs as the token's company", async () => {
    const other = await connect({ email: uniqueEmail("ctx-other"), name: "Ctx Other", signUp: true });
    await callTool(other.token, "update_company_settings", { currency: "AED" });
    const reply = await callTool(admin.token, "get_company_settings", { org_id: other.orgId, user_id: other.userId });
    expect(reply.result.structuredContent.currency).not.toBe("AED");
  });

  it("no tool's input schema has a company or user field", async () => {
    const reply = await (await mcpRequest(admin.token, "tools/list")).text();
    const tools = JSON.parse(reply.trimStart().startsWith("{") ? reply : reply.split("\n").find((l) => l.startsWith("data: "))!.slice(6)).result.tools as {
      name: string;
      inputSchema: { properties?: Record<string, unknown> };
    }[];
    for (const t of tools) {
      const fields = Object.keys(t.inputSchema.properties ?? {});
      expect(fields.filter((f) => /org|company|tenant|user_?id/i.test(f)), t.name).toEqual([]);
    }
  });

  it("a person can't pick a company they don't belong to", async () => {
    const outsider = new Browser();
    await connect({ email: uniqueEmail("ctx-outsider"), name: "Outsider", signUp: true, browser: outsider });
    const response = await outsider.fetch("/api/auth/organization/set-active", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ organizationId: admin.orgId }),
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
  });

  it("list_my_companies names both companies and marks the token's one, and says to reconnect to switch", async () => {
    const reply = await callTool(worker.token, "list_my_companies", {});
    const companies = reply.result.structuredContent.companies as { name: string; current: boolean }[];
    expect(companies).toHaveLength(2);
    expect(companies.filter((c) => c.current)).toEqual([{ name: "Ctx Admin's company", role: "staff", current: true }]);
    expect(reply.result.content[0].text).toMatch(/connect the server again/);
  });

  it("a demoted manager loses the manager tools on the next call", async () => {
    const boss = await connect({ email: uniqueEmail("ctx-boss"), name: "Boss", signUp: true });
    expect((await callTool(boss.token, "update_company_settings", { reminder_after_days: 1 })).result.isError).toBeFalsy();
    await db().prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?").bind(boss.userId, boss.orgId).run();
    const reply = await callTool(boss.token, "update_company_settings", { reminder_after_days: 4 });
    expect(reply.result.content[0].text).toMatch(/^Forbidden \(403\)/);
  });

  it("remove_member: the removed person's very next call is refused, with the same token", async () => {
    expect((await callTool(worker.token, "get_company_settings", {})).result.isError).toBeFalsy();
    const removed = await callTool(admin.token, "remove_member", { email: worker.email });
    expect(removed.result.structuredContent).toEqual({ email: worker.email });
    const response = await mcpRequest(worker.token, "tools/call", { name: "get_company_settings", arguments: {} });
    expect(response.status).toBe(403);
    expect(await response.text()).toMatch(/no longer a member/);
    // Their refresh tokens for A are revoked, and their own company is untouched.
    const live = await db()
      .prepare("SELECT count(*) AS n FROM oauthRefreshToken WHERE userId = ? AND referenceId = ? AND revoked IS NULL")
      .bind(worker.userId, admin.orgId)
      .first<{ n: number }>();
    expect(live?.n).toBe(0);
    const own = await db().prepare("SELECT count(*) AS n FROM member WHERE userId = ?").bind(worker.userId).first<{ n: number }>();
    expect(own?.n).toBe(1);
  });

  it("remove_member refuses to remove yourself, so a company always keeps a manager", async () => {
    const self = await callTool(admin.token, "remove_member", { email: admin.email });
    expect(self.result.content[0].text).toMatch(/can't remove yourself/);
  });
});
