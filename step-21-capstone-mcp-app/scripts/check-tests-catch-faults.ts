// npm run check:faults [-- --only F3]
//
// Do the tests really guard the rules they are named after? A test that still passes
// when the rule it protects is deleted proves nothing. This script breaks one rule at
// a time in src/ (a small, deliberate fault), runs only the test file that should
// notice, and expects it to FAIL. Then it puts the file back exactly as it was.
//
// Each fault is a rule that matters to a paying company: tenant isolation, roles,
// authority at run time, and confirmations bound to the user who asked.
//
// Needs the local test database (`npm run test:db`). Changes nothing outside src/, and
// restores every file even if a run crashes; it ends by checking that src/ is byte for
// byte what it was. Writes evals/results/fault-checks-<date>.md.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

interface Fault {
  id: string;
  rule: string;
  file: string;
  find: string;
  replace: string;
  test: string;
}

const FAULTS: Fault[] = [
  {
    id: "F1",
    rule: "Every database transaction sets the caller's company before any query (row-level security then filters by it)",
    file: "src/db.ts",
    find: `await client.query("SELECT set_config('app.tenant_id', $1, true)", [ctx.orgId]);`,
    replace: `await client.query("SELECT 1");`,
    test: "test/tenancy/cross-tenant.test.ts",
  },
  {
    id: "F2",
    rule: "Only a manager can approve a purchase order (the role comes from the database)",
    file: "src/server.ts",
    find: `if (ctx.role !== "manager") return forbidden("approve purchase orders");`,
    replace: `// fault F2: role check removed`,
    test: "test/inventory.test.ts",
  },
  {
    id: "F3",
    rule: "A purchase order is sent only if the approver is STILL a manager when the send step runs",
    file: "src/po-workflow.ts",
    find: `if (role !== "manager") {`,
    replace: `if (role === null) {`,
    test: "test/po-workflow.test.ts",
  },
  {
    id: "F4",
    rule: "A price-list import stops when its manager is demoted mid-run",
    file: "src/imports.ts",
    find: `else if (IMPORT_ROLE[imp.kind] === "manager" && role !== "manager")`,
    replace: `else if (false)`,
    test: "test/imports.test.ts",
  },
  {
    id: "F5",
    rule: "A confirmation is bound to the user who asked, not only to the company",
    file: "src/confirm.ts",
    find: "export const bindValue = (ctx: Pick<TenantContext, \"orgId\" | \"userId\">) => `stockroom-confirm\\0org:${ctx.orgId}\\0user:${ctx.userId}`;",
    replace: "export const bindValue = (ctx: Pick<TenantContext, \"orgId\" | \"userId\">) => `stockroom-confirm\\0org:${ctx.orgId}`;",
    test: "test/security.test.ts",
  },
  {
    id: "F6",
    rule: "Every KV key starts with the caller's company",
    file: "src/tenant.ts",
    find: `return ["org", ctx.orgId, ...parts].join(":");`,
    replace: `return ["org", "shared", ...parts].join(":");`,
    test: "test/tenancy/helpers.test.ts",
  },
];

const root = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url).href);
const argv = process.argv.slice(2);
const onlyAt = argv.indexOf("--only");
const only = onlyAt >= 0 ? new Set(argv[onlyAt + 1].split(",")) : null;
const faults = only ? FAULTS.filter((f) => only.has(f.id)) : FAULTS;

// Keep every original byte, so the files are restored exactly, whatever happens.
const originals = new Map<string, string>();
for (const f of faults) if (!originals.has(f.file)) originals.set(f.file, readFileSync(root(f.file), "utf8"));
const restoreAll = () => {
  for (const [file, text] of originals) writeFileSync(root(file), text);
};
process.on("SIGINT", () => {
  restoreAll();
  process.exit(130);
});

const npx = process.platform === "win32" ? "npx.cmd" : "npx";
const results: { fault: Fault; caught: boolean; detail: string }[] = [];
try {
  for (const fault of faults) {
    const text = originals.get(fault.file) as string;
    const hits = text.split(fault.find).length - 1;
    if (hits !== 1) throw new Error(`${fault.id}: expected the rule's code once in ${fault.file}, found it ${hits} times. Update the fault to match the code.`);
    writeFileSync(root(fault.file), text.replace(fault.find, () => fault.replace));
    process.stdout.write(`${fault.id} ${fault.rule}\n   broke ${fault.file}, running ${fault.test} ... `);
    const run = spawnSync(npx, ["vitest", "run", fault.test], { cwd: root("."), encoding: "utf8", shell: process.platform === "win32" });
    writeFileSync(root(fault.file), text); // restore before the next fault
    const out = `${run.stdout ?? ""}${run.stderr ?? ""}`;
    const failed = out.match(/Tests\s+(\d+) failed/)?.[1];
    const caught = run.status !== 0 && Boolean(failed);
    const detail = caught ? `${failed} test(s) failed` : run.status === 0 ? "every test still passed" : "the run failed without a test failing (setup?)";
    results.push({ fault, caught, detail });
    console.log(caught ? `caught (${detail})` : `NOT CAUGHT: ${detail}`);
  }
} finally {
  restoreAll();
}
for (const [file, text] of originals) {
  if (readFileSync(root(file), "utf8") !== text) throw new Error(`${file} was not restored exactly; restore it from git.`);
}

const today = new Date().toISOString().slice(0, 10);
const missed = results.filter((r) => !r.caught);
const table = [
  "| Fault | Rule it breaks | Change | Test file | Result |",
  "| --- | --- | --- | --- | --- |",
  ...results.map((r) => `| ${r.fault.id} | ${r.fault.rule} | \`${r.fault.file}\` | \`${r.fault.test}\` | ${r.caught ? "caught" : "**not caught**"}: ${r.detail} |`),
].join("\n");
mkdirSync(root("evals/results"), { recursive: true });
writeFileSync(
  root(`evals/results/fault-checks-${today}.md`),
  `# Fault checks, ${today}\n\nEach row broke one rule in \`src/\`, ran only the test file that guards it, and restored the file. "caught" means that test file failed, as it should. Run with \`npm run check:faults\`.\n\n${table}\n\n${results.length - missed.length} of ${results.length} faults caught; every file restored byte for byte.\n`,
);
console.log(`\n${results.length - missed.length} of ${results.length} faults caught. Written to evals/results/fault-checks-${today}.md. src/ is restored.`);
if (missed.length) process.exit(1);
