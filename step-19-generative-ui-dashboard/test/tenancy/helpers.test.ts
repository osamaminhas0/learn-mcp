import { describe, expect, it } from "vitest";
import { forTenant } from "../../src/db";
import { envelopeFor, parseEnvelope, roleFrom, tenantKey, tenantObjectName, type TenantContext } from "../../src/tenant";

// Unit tests for the tenant-scoped helpers every later step builds names with.

const ctx: TenantContext = { orgId: "orgA", userId: "userA", role: "member", tier: "shared", database: "HYPERDRIVE", requestId: "req-1", scopes: [] };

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
  it("treats owner and admin as admin, anything else as member", () => {
    expect(roleFrom("admin")).toBe("admin");
    expect(roleFrom("member,owner")).toBe("admin");
    expect(roleFrom("member")).toBe("member");
    expect(roleFrom("administrator")).toBe("member");
  });
});

describe("the tenant router's allow-list", () => {
  it("refuses a binding that isn't a tenant database", async () => {
    await expect(forTenant({ orgId: "orgA", tier: "dedicated", database: "AUTH_DB" }, async () => 1)).rejects.toThrow(/Unknown tenant database binding/);
    await expect(forTenant({ orgId: "orgA", tier: "dedicated", database: "toString" }, async () => 1)).rejects.toThrow(/Unknown tenant database binding/);
  });

  it("refuses a tier that doesn't match its binding", async () => {
    await expect(forTenant({ orgId: "orgA", tier: "dedicated", database: "HYPERDRIVE" }, async () => 1)).rejects.toThrow(/can't use binding/);
    await expect(forTenant({ orgId: "orgA", tier: "shared", database: "HYPERDRIVE_ENTERPRISE" }, async () => 1)).rejects.toThrow(/can't use binding/);
  });
});
