import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { BASE, callTool, connect, db, mcpRequest, rpc, uniqueEmail, type Connection } from "./helpers";

describe("protecting /mcp", () => {
  it("answers 401 with discovery info when there is no token", async () => {
    const response = await mcpRequest(null, "tools/list");
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      `resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
    );
  });

  it("answers 401 for a made-up token", async () => {
    const response = await mcpRequest("not.a.real-token", "tools/list");
    expect(response.status).toBe(401);
  });

  it("accepts only POST", async () => {
    const response = await exports.default.fetch(`${BASE}/mcp`);
    expect(response.status).toBe(405);
  });

  it("publishes the discovery documents MCP clients read first", async () => {
    const resource = await (await exports.default.fetch(`${BASE}/.well-known/oauth-protected-resource/mcp`)).json<{
      resource: string;
      authorization_servers: string[];
    }>();
    expect(resource.resource).toBe(`${BASE}/mcp`);
    expect(resource.authorization_servers).toEqual([`${BASE}/api/auth`]);

    const server = await (await exports.default.fetch(`${BASE}/.well-known/oauth-authorization-server/api/auth`)).json<{
      client_id_metadata_document_supported: boolean;
      code_challenge_methods_supported: string[];
      grant_types_supported: string[];
    }>();
    expect(server.client_id_metadata_document_supported).toBe(true);
    expect(server.code_challenge_methods_supported).toEqual(["S256"]);
    // Every token must stand for a person: no machine-only client_credentials grant.
    expect(server.grant_types_supported).not.toContain("client_credentials");
  });

  it("refuses the sign-in page without a signed authorize request", async () => {
    const response = await exports.default.fetch(`${BASE}/sign-in?client_id=evil&redirect_uri=https://evil.example`);
    expect(await response.text()).toContain("invalid or has expired");
  });
});

describe("tenant isolation", () => {
  // Ali signs up first and gets his own company, as its admin.
  // Sara signs up with her own company, is then added to Ali's company as a member,
  // and connects again choosing Ali's company. Bilal is in a different company.
  let ali: Connection;
  let sara: Connection;
  let bilal: Connection;
  let aliNoteId: string;

  beforeAll(async () => {
    ali = await connect({ email: uniqueEmail("ali"), name: "Ali", signUp: true });
    bilal = await connect({ email: uniqueEmail("bilal"), name: "Bilal", signUp: true });
    const saraOwn = await connect({ email: uniqueEmail("sara"), name: "Sara", signUp: true });

    await db()
      .prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
      .bind(crypto.randomUUID(), ali.orgId, saraOwn.userId, new Date().toISOString())
      .run();
    // Sara now belongs to two companies, so the sign-in flow asks her to choose.
    sara = await connect({ email: saraOwn.email, browser: saraOwn.browser, pickOrgId: ali.orgId });

    const created = await callTool(ali.token, "create_note", { title: "Ali's private note", body: "Only Ali may read this." });
    aliNoteId = created.result.structuredContent.id;
  });

  it("puts the chosen company in the token", () => {
    expect(sara.orgId).toBe(ali.orgId);
    expect(bilal.orgId).not.toBe(ali.orgId);
  });

  it("never shows one user's note to another user, in another company or the same one", async () => {
    for (const other of [bilal, sara]) {
      const read = await callTool(other.token, "get_note", { id: aliNoteId });
      expect(read.result.isError).toBe(true);

      const list = await callTool(other.token, "list_notes", {});
      expect(list.result.structuredContent.notes.map((n: { id: string }) => n.id)).not.toContain(aliNoteId);

      const resource = await rpc(other.token, "resources/read", { uri: `note://${aliNoteId}` });
      expect(resource.error).toBeDefined();

      const del = await callTool(other.token, "delete_note", { id: aliNoteId });
      expect(del.result.isError).toBe(true);
    }
    // ...and Ali still has it.
    const mine = await callTool(ali.token, "get_note", { id: aliNoteId });
    expect(mine.result.structuredContent.body).toBe("Only Ali may read this.");
  });

  it("lets an admin list their own company's members, and only theirs", async () => {
    const reply = await callTool(ali.token, "list_company_members", {});
    const emails = reply.result.structuredContent.members.map((m: { email: string }) => m.email);
    expect(emails).toEqual(expect.arrayContaining([ali.email, sara.email]));
    expect(emails).not.toContain(bilal.email);
  });

  it("refuses the admin tool to a member with a clear 403-style error", async () => {
    const reply = await callTool(sara.token, "list_company_members", {});
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("Forbidden (403)");
  });

  it("re-checks the role on every call, so a demoted admin loses the admin tool at once", async () => {
    const bilalAdmin = await callTool(bilal.token, "list_company_members", {});
    expect(bilalAdmin.result.isError).toBeFalsy();

    await db().prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?").bind(bilal.userId, bilal.orgId).run();
    const demoted = await callTool(bilal.token, "list_company_members", {});
    expect(demoted.result.isError).toBe(true);
  });

  it("re-checks membership on every call, so a removed user is refused with the same token", async () => {
    await db().prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(sara.userId, ali.orgId).run();
    const response = await mcpRequest(sara.token, "tools/list");
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("no longer a member");
  });
});
