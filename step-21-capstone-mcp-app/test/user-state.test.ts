import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { tenantObjectName } from "../src/tenant";
import { RATE_LIMIT, READ_RATE_LIMIT, userStateFor } from "../src/user-state";
import { callTool, connect, uniqueEmail } from "./helpers";

// The UserState Durable Object: the per-user rate limits (steps 11 and 16).

const stubFor = (orgId: string, userId: string) => userStateFor(env.USER_STATE, { orgId, userId });

describe("UserState naming", () => {
  it("is named from the company and the user, so the same user ID in two companies never shares an object", async () => {
    expect(tenantObjectName({ orgId: "orgA", userId: "same-user" })).toBe("org:orgA:user:same-user");
    const inA = stubFor("orgA", "same-user");
    const inB = stubFor("orgB", "same-user");
    expect(inA.id.toString()).not.toBe(inB.id.toString());

    // Filling A's window leaves B's untouched.
    const now = 5_000_000;
    for (let i = 0; i < RATE_LIMIT; i++) await inA.hit(now);
    expect((await inA.hit(now)).allowed).toBe(false);
    expect((await inB.hit(now)).allowed).toBe(true);
  });

  it("two users of one company are two objects too", () => {
    expect(stubFor("orgA", "u1").id.toString()).not.toBe(stubFor("orgA", "u2").id.toString());
  });
});

describe("rate limit", () => {
  it(`lets exactly ${RATE_LIMIT} of 30 truly simultaneous calls through`, async () => {
    const stub = stubFor("rate-org", "rate-user");
    const results = await Promise.all(Array.from({ length: 30 }, () => stub.hit()));
    expect(results.filter((r) => r.allowed)).toHaveLength(RATE_LIMIT);
    const refused = results.filter((r) => !r.allowed);
    expect(refused).toHaveLength(10);
    for (const r of refused) if (!r.allowed) expect(r.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("is a sliding window: calls older than a minute no longer count", async () => {
    const stub = stubFor("rate-org", "window-user");
    const start = 1_000_000;
    for (let i = 0; i < RATE_LIMIT; i++) expect((await stub.hit(start)).allowed).toBe(true);
    const full = await stub.hit(start + 30_000);
    expect(full).toEqual({ allowed: false, retryAfterSeconds: 30 });
    expect((await stub.hit(start + 60_001)).allowed).toBe(true);
  });

  it("counts reads and writes in separate windows", async () => {
    const stub = stubFor("rate-org", "split-user");
    const now = 2_000_000;
    for (let i = 0; i < RATE_LIMIT; i++) await stub.hit(now, "write");
    expect((await stub.hit(now, "write")).allowed).toBe(false);
    const read = await stub.hit(now, "read");
    expect(read).toEqual({ allowed: true, remaining: READ_RATE_LIMIT - 1 });
  });
});

describe("alarm", () => {
  it("deletes the windows after a quiet minute, so an idle user leaves nothing stored", async () => {
    const stub = stubFor("alarm-org", "alarm-user");
    await stub.hit();
    expect(await runInDurableObject(stub, (_o, state) => state.storage.get<number[]>("rate"))).toHaveLength(1);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await runInDurableObject(stub, (_o, state) => state.storage.list())).toEqual(new Map());
  });
});

describe("rate limit through the tools", () => {
  it("refuses the 21st write in a minute with a clear retry time; read-only tools still work", async () => {
    const sara = await connect({ email: uniqueEmail("rate"), name: "Rate Sara", signUp: true });
    const replies = await Promise.all(
      Array.from({ length: 25 }, (_, i) => callTool(sara.token, "invite_member", { email: `invitee-${i}@example.pk` }, i + 1)),
    );
    const refused = replies.filter((r) => /Rate limit reached/.test(r.result.content?.[0]?.text ?? ""));
    expect(replies.length - refused.length).toBe(RATE_LIMIT);
    expect(refused).toHaveLength(5);
    expect(refused[0].result.isError).toBe(true);
    expect(refused[0].result.content[0].text).toMatch(/Rate limit reached: at most 20 changes per user per minute\. Nothing was done\. Wait \d+ seconds/);
    expect(refused[0].result._meta.retryAfterSeconds).toBeGreaterThan(0);
    // Reading still works.
    const settings = await callTool(sara.token, "get_company_settings", {});
    expect(settings.result.isError).toBeFalsy();
  });
});
