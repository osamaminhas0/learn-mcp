// npm run check:staging [-- --server https://...]
//
// The cross-tenant check against the DEPLOYED staging server, run by CI after every
// staging deploy and again right before the production job (the submission
// checklist: "the cross-tenant suite passes against staging before each production
// release"). The full suite (test/tenancy, test/data-matrix.test.ts) runs in CI on
// every push against a local Postgres; this script proves the same boundaries hold
// on the real staging Worker, with its real D1, KV, Hyperdrive, Neon branches and
// Durable Objects, over HTTP, exactly as Claude and ChatGPT reach it.
//
// It signs up two brand-new users, A and B. Each gets a company of their own, so
// the run needs no stored password and never touches another tester's data. Then:
//   1. A changes its company's settings, invites someone and starts an import.
//   2. B must see none of it: not the settings, the invitee, A's audit entries or
//      A's import (by its real ID), and A's confirmation token must not work for B.
//   3. Environments: A's staging token must be refused by PRODUCTION (another
//      issuer, audience and secret), and an unsigned request by both.
// Every check prints PASS or FAIL; any FAIL exits 1 and blocks the release.
import { randomBytes } from "node:crypto";
import { RemoteClient, replyText } from "./remote-client.ts";

const argv = process.argv.slice(2);
const option = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const STAGING = option("--server") ?? process.env.STAGING_URL ?? "https://learn-mcp-step-21-staging.osama-minhas-3.workers.dev";
const PRODUCTION = process.env.PRODUCTION_URL ?? "https://learn-mcp-step-21.osama-minhas-3.workers.dev";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? `\n      ${detail}` : ""}`);
  if (!ok) failures++;
}

// Fresh, unguessable test identities on a domain reserved for examples (RFC 2606),
// so no real mailbox is ever written to.
const run = randomBytes(4).toString("hex");
const user = (who: string) => ({ email: `isolation-${who}-${run}@stockroom-checks.example`, password: randomBytes(18).toString("base64url"), name: `Isolation ${who.toUpperCase()} ${run}`, signUp: true });
const a = new RemoteClient(STAGING);
const b = new RemoteClient(STAGING);
const userA = user("a");
const userB = user("b");
console.log(`Staging: ${STAGING}\nRun ${run}: two new users, each in a company of their own.\n`);
const tokenA = await a.signIn(userA, "Stockroom staging check");
// --self-test makes "B" secretly A: B's checks must then FAIL, which shows the
// checks can catch a leak instead of passing whatever the server returns.
const selfTest = argv.includes("--self-test");
const tokenB = selfTest ? tokenA : await b.signIn(userB, "Stockroom staging check");
if (selfTest) Object.assign(userB, userA);

// --- 1. A leaves traces in its own company --------------------------------
const days = 5 + Math.floor(Math.random() * 50);
const settingsA = await a.callToolConfirmed(tokenA, "update_company_settings", { reminder_after_days: days });
check("A can change its own settings", !settingsA.isError && settingsA.structuredContent?.reminder_after_days === days, replyText(settingsA));
const invitee = `invitee-${run}@stockroom-checks.example`;
const invite = await a.callTool(tokenA, "invite_member", { email: invitee });
check("A can invite someone to its own company", !invite.isError, replyText(invite));
// A new company has no products yet, so the import's one row fails; the import
// itself (its ID, its row and reason) is A's alone.
const started = await a.callTool(tokenA, "import_csv", { kind: "stock_count", csv: `sku,counted\nCHECK-${run.toUpperCase()},1` });
const importId = started.structuredContent?.import_id as string | undefined;
check("A can start an import", !started.isError && typeof importId === "string", replyText(started));
const pending = await a.callTool(tokenA, "update_company_settings", { currency: "USD" });
const tokenFromA = pending.structuredContent?.confirmation_token as string | undefined;
check("A's settings change asks for confirmation first", pending.structuredContent?.confirmation_required === true, replyText(pending));

// --- 2. B sees none of it ----------------------------------------------------
const companiesA = replyText(await a.callTool(tokenA, "list_my_companies"));
const companiesB = replyText(await b.callTool(tokenB, "list_my_companies"));
check("B's company list doesn't name A's company", !companiesB.includes(userA.name) && companiesA.includes(userA.name), companiesB);
const settingsB = await b.callTool(tokenB, "get_company_settings");
check("B doesn't see A's settings", settingsB.structuredContent?.reminder_after_days !== days, replyText(settingsB));
const membersB = replyText(await b.callTool(tokenB, "list_company_members"));
check("B's members don't include A or A's invitee", !membersB.includes(invitee) && !membersB.includes(userA.email), membersB);
const auditB = replyText(await b.callTool(tokenB, "list_audit_log", { limit: 50 }));
check("B's audit log has none of A's calls", !auditB.includes("update_company_settings") && !auditB.includes("invite_member") && !auditB.includes("import_csv") && !auditB.includes(userA.name), auditB);
if (importId) {
  const statusA = await a.callTool(tokenA, "get_import_status", { import_id: importId });
  const statusB = await b.callTool(tokenB, "get_import_status", { import_id: importId });
  check("A can read its own import", !statusA.isError, replyText(statusA));
  check("B can't read A's import by its real ID", statusB.isError === true && !replyText(statusB).includes(run.toUpperCase()), replyText(statusB));
}
if (tokenFromA) {
  const replay = await b.callTool(tokenB, "update_company_settings", { currency: "USD", confirmation_token: tokenFromA });
  const settingsAfter = await b.callTool(tokenB, "get_company_settings");
  check("A's confirmation token doesn't work for B", replay.isError === true && settingsAfter.structuredContent?.currency !== "USD", replyText(replay));
}
const posB = await b.callTool(tokenB, "list_purchase_orders", {});
check("B's new company has no purchase orders of anyone else", !posB.isError && JSON.stringify(posB.structuredContent ?? {}).includes('"orders":[]'), replyText(posB).slice(0, 300));
const stockB = await b.callTool(tokenB, "show_stock", {});
check("B's new company has no stock of anyone else", !stockB.isError && JSON.stringify(stockB.structuredContent ?? {}).includes('"products":[]'), replyText(stockB).slice(0, 300));

// --- 3. Environments don't share sign-ins ------------------------------------
const production = new RemoteClient(PRODUCTION);
const crossEnv = await production.mcp(tokenA, "tools/list");
check("Production refuses a staging token", crossEnv.status === 401, `HTTP ${crossEnv.status}`);
for (const server of [STAGING, PRODUCTION]) {
  const anonymous = await new RemoteClient(server).mcp(null, "tools/list");
  check(`${new URL(server).hostname.split(".")[0]} refuses a request without a token`, anonymous.status === 401, `HTTP ${anonymous.status}`);
}

if (selfTest) {
  // Only B's checks should fail; A's own checks and the environment checks still pass.
  const caught = failures >= 6;
  console.log(`\nSelf-test: ${failures} check(s) failed with B = A. ${caught ? "The checks catch a leak." : "Too few: some check isn't looking at the data."}`);
  process.exitCode = caught ? 0 : 1;
} else {
  console.log(`\n${failures ? `${failures} check(s) FAILED: do not release.` : "All checks passed: staging keeps companies and environments apart."}`);
  process.exitCode = failures ? 1 : 0;
}
