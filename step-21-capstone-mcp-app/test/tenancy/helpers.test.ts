import { describe, expect, it } from "vitest";
import { envelopeFor, parseEnvelope, roleFrom, storedRole, tenantKey, tenantObjectName, type TenantContext } from "../../src/tenant";

// Unit tests for the tenant-scoped helpers every later step builds names with.

const ctx: TenantContext = { orgId: "orgA", userId: "userA", role: "staff", requestId: "req-1", scopes: [] };

describe("tenantKey", () => {
  it("starts every KV key with the company", () => {
    expect(tenantKey(ctx, "settings")).toBe("org:orgA:settings");
    expect(tenantKey(ctx, "rate", "2026-12-08")).toBe("org:orgA:rate:2026-12-08");
  });

  it("refuses a part that could smuggle in another company's prefix", () => {
    expect(() => tenantKey(ctx, "x:org:orgB:settings")).toThrow(/Bad key part/);
    expect(() => tenantKey(ctx, "")).toThrow(/Bad key part/);
    expect(() => tenantKey(ctx, "a b")).toThrow(/Bad key part/);
  });

  it("refuses a key with no company or no part", () => {
    expect(() => tenantKey({ orgId: "" }, "settings")).toThrow(/company/);
    expect(() => tenantKey(ctx)).toThrow(/at least one part/);
  });

  it("gives two companies different keys for the same thing", () => {
    expect(tenantKey({ orgId: "orgA" }, "settings")).not.toBe(tenantKey({ orgId: "orgB" }, "settings"));
  });
});

describe("tenantObjectName", () => {
  it("names a per-user object by company and user", () => {
    expect(tenantObjectName(ctx)).toBe("org:orgA:user:userA");
  });

  it("names a company-wide object by company only", () => {
    expect(tenantObjectName(ctx, { scope: "company" })).toBe("org:orgA");
  });

  it("refuses to name an object without a company", () => {
    expect(() => tenantObjectName({ orgId: "", userId: "u" })).toThrow(/company/);
    expect(() => tenantObjectName({ orgId: "o", userId: "" })).toThrow(/user/);
  });
});

describe("TenantEnvelope", () => {
  it("carries company, user and request, and nothing else", () => {
    expect(envelopeFor(ctx)).toEqual({ orgId: "orgA", userId: "userA", requestId: "req-1" });
  });

  it("parses only a complete envelope from untrusted input", () => {
    expect(parseEnvelope({ orgId: "o", userId: "u", requestId: "r", extra: 1 })).toEqual({ orgId: "o", userId: "u", requestId: "r" });
    expect(parseEnvelope({ orgId: "o", userId: "u" })).toBeNull();
    expect(parseEnvelope({ orgId: "", userId: "u", requestId: "r" })).toBeNull();
    expect(parseEnvelope("org:o")).toBeNull();
    expect(parseEnvelope(null)).toBeNull();
  });
});

describe("roles", () => {
  it("treats owner and admin as manager, anything else as staff", () => {
    expect(roleFrom("admin")).toBe("manager");
    expect(roleFrom("member,owner")).toBe("manager");
    expect(roleFrom("member")).toBe("staff");
    expect(roleFrom("administrator")).toBe("staff");
    expect(roleFrom("manager")).toBe("staff");
  });

  it("stores our roles as Better Auth's, and maps them back unchanged", () => {
    expect(storedRole("manager")).toBe("admin");
    expect(storedRole("staff")).toBe("member");
    for (const role of ["manager", "staff"] as const) expect(roleFrom(storedRole(role))).toBe(role);
  });
});
