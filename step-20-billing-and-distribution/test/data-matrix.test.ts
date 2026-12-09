import { beforeAll, describe, expect, it, vi } from "vitest";
import { embedForTests, loadFixture, sqlAs } from "./db";
import { callTool, connect, db, rpc, uniqueEmail, type Connection } from "./helpers";

// The data matrix (book lesson 19.12): act as ONE company against EVERY table and
// EVERY tool, and find nothing of another company's. Company A is a signed-in
// test user with the small fixture; company B is "demo", which has rows in every
// table, so every "sees nothing of B" check is meaningful.
//
// The table list is read from the catalog, not typed here: a table added later
// with an org_id column joins the matrix by itself, and fails it if it has no
// forced policy. Likewise every tool in tools/list must have a row below.

const B = "demo";

interface TenantTable {
  name: string; // schema-qualified, e.g. staging.flat_sales
  rls: boolean;
  forced: boolean;
  connectorReads: boolean;
  connectorWrites: boolean;
}

const superuser = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => sqlAs<T>("superuser", null, text, params);

async function tenantTables(): Promise<TenantTable[]> {
  return superuser<TenantTable>(
    `SELECT format('%I.%I', n.nspname, c.relname) AS name, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
            has_table_privilege('app_connector', c.oid, 'SELECT') AS "connectorReads",
            has_table_privilege('app_connector', c.oid, 'INSERT') AS "connectorWrites"
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped
      WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      ORDER BY 1`,
  );
}

/**
 * Tries to write one of B's rows while acting as A. Returns the error message,
 * or null if Postgres ACCEPTED it (a leak). The row is a real B row, read by the
 * superuser, so every column is valid; WITH CHECK runs before unique and foreign
 * key checks, so the only thing that can stop it is the policy.
 */
async function tryWriteForB(role: "owner" | "connector", aOrg: string, table: string): Promise<string | null> {
  const [row] = await superuser<{ row: Record<string, unknown> }>(`SELECT to_jsonb(t) AS row FROM ${table} t WHERE org_id = $1 LIMIT 1`, [B]);
  try {
    await sqlAs(role, aOrg, `INSERT INTO ${table} OVERRIDING SYSTEM VALUE SELECT * FROM jsonb_populate_record(NULL::${table}, $1)`, [row.row], { rollback: true });
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

describe("data matrix: every table, as another company", () => {
  let a: Connection;
  let tables: TenantTable[];

  beforeAll(async () => {
    a = await connect({ email: uniqueEmail("matrix-a"), name: "Matrix A", signUp: true });
    await loadFixture(a.orgId);
    tables = await tenantTables();
  });

  it("finds every company table, and B has rows in each of them", async () => {
    expect(tables.map((t) => t.name)).toEqual(expect.arrayContaining(["public.orders", "public.order_items", "staging.flat_sales"]));
    expect(tables.length).toBeGreaterThanOrEqual(10);
    for (const t of tables) {
      const [b] = await superuser<{ n: number }>(`SELECT count(*)::int AS n FROM ${t.name} WHERE org_id = $1`, [B]);
      expect(b.n, `${t.name} has B rows to hide`).toBeGreaterThan(0);
    }
  });

  it("row-level security is enabled AND forced on every one", () => {
    for (const t of tables) expect({ table: t.name, rls: t.rls, forced: t.forced }).toEqual({ table: t.name, rls: true, forced: true });
  });

  it("with no company set, every table shows nothing (fails closed)", async () => {
    for (const t of tables) {
      const [owner] = await sqlAs<{ n: number }>("owner", null, `SELECT count(*)::int AS n FROM ${t.name}`);
      expect(owner.n, t.name).toBe(0);
      if (t.connectorReads) {
        const [conn] = await sqlAs<{ n: number }>("connector", null, `SELECT count(*)::int AS n FROM ${t.name}`);
        expect(conn.n, t.name).toBe(0);
      }
    }
  });

  it("acting as A, no table shows a single row of another company", async () => {
    for (const t of tables) {
      const roles = t.connectorReads ? (["owner", "connector"] as const) : (["owner"] as const);
      for (const role of roles) {
        const [other] = await sqlAs<{ n: number }>(role, a.orgId, `SELECT count(*)::int AS n FROM ${t.name} WHERE org_id <> $1`, [a.orgId]);
        expect(other.n, `${role} reading ${t.name}`).toBe(0);
      }
    }
    // One fresh connection per table and role: with step 20's billing tables this
    // can pass the 5-second default when the suite runs in parallel.
  }, 30_000);

  it("acting as A, no table accepts a row for B (WITH CHECK)", async () => {
    for (const t of tables) {
      const roles = t.connectorWrites ? (["owner", "connector"] as const) : (["owner"] as const);
      for (const role of roles) {
        const error = await tryWriteForB(role, a.orgId, t.name);
        expect(error, `${role} writing B's row into ${t.name}`).toMatch(/row-level security/);
      }
    }
    // One write per table and role, one after another: about 3 seconds alone, but more
    // than the default 5 under a full parallel run, where it failed on time, not on RLS.
  }, 30_000);

  it("acting as A, updates and deletes can't touch B's rows", async () => {
    for (const t of tables) {
      const updated = await sqlAs("owner", a.orgId, `UPDATE ${t.name} SET org_id = org_id WHERE org_id = $1 RETURNING 1`, [B], { rollback: true });
      const deleted = await sqlAs("owner", a.orgId, `DELETE FROM ${t.name} WHERE org_id = $1 RETURNING 1`, [B], { rollback: true });
      expect([updated.length, deleted.length], t.name).toEqual([0, 0]);
    }
    // One fresh connection per table and role: with step 20's billing tables this
    // can pass the 5-second default when the suite runs in parallel.
  }, 30_000);
});

describe("data matrix: every tool, as another company", () => {
  let a: Connection;
  /** Strings only B's data contains: customer names and emails, product names, order refs. */
  let markers: string[];
  /** Everything A's tool calls returned, as one string, checked at the end. */
  const seen: string[] = [];

  /**
   * A second member of A's company. Every write tool spends one of the caller's
   * 20 writes per minute (step 11), and the matrix makes more writes than that,
   * so the step 14 report tools run as this colleague: still company A.
   */
  let a2: Connection;
  /**
   * Step 16: a confirmed destructive call is two calls (ask, then confirm), so it
   * spends two writes. A second ADMIN of A's company makes the policy and audit
   * calls, so A's own 20 writes per minute still cover the rest.
   */
  let a3: Connection;

  const call = async (name: string, args: Record<string, unknown>, who?: Connection) => {
    const reply = await callTool((who ?? a).token, name, args);
    const text = JSON.stringify(reply);
    seen.push(text);
    return reply;
  };

  beforeAll(async () => {
    a = await connect({ email: uniqueEmail("matrix-a"), name: "Matrix A", signUp: true });
    await loadFixture(a.orgId);
    const colleague = await connect({ email: uniqueEmail("matrix-a2"), name: "Matrix A2", signUp: true });
    await db()
      .prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
      .bind(crypto.randomUUID(), a.orgId, colleague.userId, new Date().toISOString())
      .run();
    a2 = await connect({ email: colleague.email, pickOrgId: a.orgId });
    expect(a2.orgId).toBe(a.orgId);
    const admin2 = await connect({ email: uniqueEmail("matrix-a3"), name: "Matrix A3", signUp: true });
    await db()
      .prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'admin', ?)")
      .bind(crypto.randomUUID(), a.orgId, admin2.userId, new Date().toISOString())
      .run();
    a3 = await connect({ email: admin2.email, pickOrgId: a.orgId });
    expect(a3.orgId).toBe(a.orgId);
    // B's passages and product descriptions get vectors, so a search that lost
    // its company WOULD find them (an empty table proves nothing).
    await embedForTests(B);
    const rows = await superuser<{ m: string }>(
      `SELECT name AS m FROM customers WHERE org_id = $1 UNION SELECT email FROM customers WHERE org_id = $1
       UNION SELECT name FROM products WHERE org_id = $1 UNION SELECT order_ref FROM orders WHERE org_id = $1
       UNION SELECT content FROM policy_passages WHERE org_id = $1
       UNION SELECT event_id FROM event_outbox WHERE org_id = $1 UNION SELECT data->>'customer_name' FROM event_outbox WHERE org_id = $1 AND data ? 'customer_name'
       UNION SELECT actor FROM audit_log WHERE org_id = $1 UNION SELECT request_id FROM audit_log WHERE org_id = $1`,
      [B],
    );
    markers = rows.map((r) => r.m);
    expect(markers.length).toBeGreaterThan(20);
  });

  // One row per tool. Each call must give A's own answer (so a query that lost
  // its company shows up as an EMPTY answer) and nothing of B's.
  const QUESTIONS = [
    "monthly_revenue", "top_products", "best_customers", "revenue_by_category", "revenue_by_city",
    "average_order_value", "orders_per_customer", "sold_below_list_price", "slow_moving_products", "inactive_customers",
  ];
  const TOOLS: Record<string, () => Promise<void>> = {
    describe_schema: async () => {
      const reply = await call("describe_schema", {});
      const rows = Object.fromEntries(reply.result.structuredContent.tables.map((t: { name: string; rows: number }) => [t.name, t.rows]));
      // Exactly A's counts: a count over every company would be far bigger.
      expect(rows).toEqual({ customers: 2, categories: 2, products: 2, orders: 3, order_items: 4 });
    },
    answer_business_question: async () => {
      for (const question of QUESTIONS) {
        const reply = await call("answer_business_question", { question });
        expect(reply.result.structuredContent.rows.length, question).toBeGreaterThan(0);
      }
    },
    compare_designs: async () => {
      for (const comparison of ["customer_cities", "revenue_by_customer", "order_count", "products_by_category"]) {
        const reply = await call("compare_designs", { comparison });
        expect(reply.result.structuredContent.normalized.length, comparison).toBeGreaterThan(0);
      }
    },
    list_orders: async () => {
      const reply = await call("list_orders", { limit: 50 });
      expect(reply.result.structuredContent.matching).toEqual({ orders: 3, revenue: 530 });
    },
    get_sales_summary: async () => {
      for (const group_by of ["month", "product", "customer"]) {
        const reply = await call("get_sales_summary", { group_by, limit: 25 });
        expect(reply.result.structuredContent.total.revenue, group_by).toBe(530);
      }
    },
    show_sales_dashboard: async () => {
      // Step 19: every panel is A's own: A's 530 in revenue, and none of B's customers, cities or orders.
      const reply = await call("show_sales_dashboard", { period: "all_time", panels: ["kpis", "top_customers", "cities", "recent_orders"] });
      const d = reply.result.structuredContent as { panels: { kind: string; current?: { revenue: number }; rows?: { name: string }[]; orders?: { customer: string }[] }[] };
      expect(d.panels.find((p) => p.kind === "kpis")!.current!.revenue).toBe(530);
      const [bCustomer] = await superuser<{ name: string }>("SELECT name FROM customers WHERE org_id = $1 LIMIT 1", [B]);
      const shown = JSON.stringify(d.panels);
      expect(shown).not.toContain(bCustomer.name);
    },
    create_order: async () => {
      // B's customer and B's product must look exactly like ones that don't exist:
      // a different message would tell A that B's customer exists.
      const [bCustomer] = await superuser<{ email: string }>("SELECT email FROM customers WHERE org_id = $1 LIMIT 1", [B]);
      const viaB = await call("create_order", { customer_email: bCustomer.email, lines: [{ product: "Tea", quantity: 1 }] });
      const unknown = await call("create_order", { customer_email: "nobody-at-all@example.pk", lines: [{ product: "Tea", quantity: 1 }] });
      expect(viaB.result.isError).toBe(true);
      expect(viaB.result.content[0].text).toBe(unknown.result.content[0].text);

      const [bProduct] = await superuser<{ name: string }>("SELECT name FROM products WHERE org_id = $1 LIMIT 1", [B]);
      const productViaB = await callTool(a.token, "create_order", { customer_email: "asim@example.pk", lines: [{ product: bProduct.name, quantity: 1 }] });
      const productUnknown = await callTool(a.token, "create_order", { customer_email: "asim@example.pk", lines: [{ product: "No Such Thing", quantity: 1 }] });
      expect(productViaB.result.isError).toBe(true);
      expect(productViaB.result.content[0].text.replace(bProduct.name, "X")).toBe(productUnknown.result.content[0].text.replace("No Such Thing", "X"));
    },
    open_order_form: async () => {
      // The form offers exactly A's customers and products, and a prefill naming
      // B's customer or product is dropped, never echoed back.
      const [bCustomer] = await superuser<{ email: string }>("SELECT email FROM customers WHERE org_id = $1 LIMIT 1", [B]);
      const [bProduct] = await superuser<{ name: string }>("SELECT name FROM products WHERE org_id = $1 LIMIT 1", [B]);
      const reply = await call("open_order_form", { customer_email: bCustomer.email, lines: [{ product: bProduct.name, quantity: 1 }] });
      const form = reply.result.structuredContent;
      expect(form.customers.length).toBe(2);
      expect(form.products.length).toBe(2);
      expect(form.prefill).toEqual({ customer_email: null, lines: [] });
      // The same by customer name: B's customer name never matches into A's list.
      const [bByName] = await superuser<{ name: string }>("SELECT name FROM customers WHERE org_id = $1 LIMIT 1", [B]);
      const byName = await call("open_order_form", { customer: bByName.name });
      expect(byName.result.structuredContent.prefill.customer_email).toBeNull();
      expect(byName.result.content[0].text).not.toContain(bByName.name);
    },
    list_company_members: async () => {
      const reply = await call("list_company_members", {});
      // A and A's two colleagues; nobody from B.
      expect(reply.result.structuredContent.members.map((m: { email: string }) => m.email).sort()).toEqual([a.email, a2.email, a3.email].sort());
    },
    list_my_companies: async () => {
      const reply = await call("list_my_companies", {});
      expect(reply.result.structuredContent.companies).toEqual([{ name: "Matrix A's company", role: "admin", current: true }]);
    },
    get_company_settings: async () => {
      // B ("demo") has saved settings (threshold 250000); A must get its own defaults.
      const reply = await call("get_company_settings", {});
      expect(reply.result.structuredContent).toMatchObject({ saved: false, currency: "PKR", sales_threshold: 100000 });
    },
    update_company_settings: async () => {
      const reply = await call("update_company_settings", { currency: "USD" });
      expect(reply.result.structuredContent).toMatchObject({ saved: true, currency: "USD" });
      // B's newest settings are untouched.
      const [b] = await superuser<{ currency: string }>("SELECT currency FROM company_settings WHERE org_id = $1 ORDER BY version DESC LIMIT 1", [B]);
      expect(b.currency).toBe("PKR");
    },
    get_company_playbook: async () => {
      // B ("demo") has a saved playbook (migration 0009); A has none yet, and sees nothing of B's.
      const reply = await call("get_company_playbook", {});
      expect(reply.result.structuredContent).toMatchObject({ saved: false, product_terms: [], sign_off_steps: [] });
      expect(reply.result.content[0].text).not.toMatch(/demo/i);
    },
    update_company_playbook: async () => {
      const reply = await call("update_company_playbook", { monthly_sales_target: 500000, sign_off_steps: ["Matrix A: the owner approves big orders"] });
      expect(reply.result.structuredContent).toMatchObject({ saved: true, monthly_sales_target: 500000, sign_off_steps: ["Matrix A: the owner approves big orders"] });
      // B's newest playbook is untouched.
      const [b] = await superuser<{ target: string }>("SELECT monthly_sales_target AS target FROM company_playbook WHERE org_id = $1 ORDER BY version DESC LIMIT 1", [B]);
      expect(Number(b.target)).toBe(900000);
    },
    add_to_draft: async () => {
      // B's customer must look exactly like one that doesn't exist, and never be echoed back.
      const [bCustomer] = await superuser<{ email: string }>("SELECT email FROM customers WHERE org_id = $1 LIMIT 1", [B]);
      const viaB = await call("add_to_draft", { customer: bCustomer.email, product: "Tea", quantity: 1 });
      const unknown = await call("add_to_draft", { customer: "nobody-at-all@example.pk", product: "Tea", quantity: 1 });
      expect(viaB.result.isError).toBe(true);
      expect(viaB.result.content[0].text).toBe(unknown.result.content[0].text);
      // By name too: B's customer name gets the same answer as a name nobody has.
      const [bNamed] = await superuser<{ name: string }>("SELECT name FROM customers WHERE org_id = $1 ORDER BY name LIMIT 1", [B]);
      const byNameB = await call("add_to_draft", { customer: bNamed.name, product: "Tea", quantity: 1 });
      const byNameUnknown = await call("add_to_draft", { customer: "Zzz Nobody Traders", product: "Tea", quantity: 1 });
      expect(byNameB.result.isError).toBe(true);
      expect(byNameB.result.content[0].text).toBe(byNameUnknown.result.content[0].text);
      const reply = await call("add_to_draft", { product: "Tea", quantity: 1 });
      expect(reply.result.structuredContent).toMatchObject({ customer_email: null, lines: [{ product: "Tea", quantity: 1 }] });
    },
    view_draft: async () => {
      // A's draft lives in A's own object (org:<A>:user:<a>), the one add_to_draft wrote.
      const reply = await call("view_draft", {});
      expect(reply.result.structuredContent).toMatchObject({ customer_email: null, lines: [{ product: "Tea", quantity: 1 }] });
    },
    submit_draft: async () => {
      const reply = await call("submit_draft", {});
      expect(reply.result.isError).toBe(true);
      expect(reply.result.content[0].text).toMatch(/no customer yet/);
    },
    clear_draft: async () => {
      const reply = await call("clear_draft", {});
      expect(reply.result.structuredContent).toEqual({ cleared: true });
    },
    bulk_import_orders: async () => {
      // Only the header is checked in the call; rows naming B's customer fail later,
      // in the consumer, as "not found" (test/imports.test.ts).
      const reply = await call("bulk_import_orders", { csv: "customer_email,order_date,product,quantity\nasim@example.pk,2026-03-01,Tea,1" });
      expect(reply.result.structuredContent).toMatchObject({ rows: 1, batches: 1 });
    },
    get_import_status: async () => {
      // B's ("demo") import, by its exact ID, is "not found" for A.
      const reply = await call("get_import_status", { import_id: "00000000-0000-4000-8000-00000000d3e0" });
      expect(reply.result.isError).toBe(true);
      expect(reply.result.content[0].text).toMatch(/No import with that ID in your company/);
    },
    start_sales_report: async () => {
      // A's report reads only A's orders (the run carries A's envelope; test/reports.test.ts follows it to the end).
      const reply = await call("start_sales_report", { year: 2026 });
      expect(reply.result.structuredContent).toMatchObject({ year: 2026 });
    },
    get_report_status: async () => {
      // B's ("demo") published report, by its exact ID, is "not found" for A.
      const reply = await call("get_report_status", { report_id: "00000000-0000-4000-8000-00000000d4e0" });
      expect(reply.result.isError).toBe(true);
      expect(reply.result.content[0].text).toMatch(/No report with that ID in your company/);
    },
    approve_report: async () => {
      const reply = await call("approve_report", { report_id: "00000000-0000-4000-8000-00000000d4e0" });
      expect(reply.result.isError).toBe(true);
      expect(reply.result.content[0].text).toMatch(/No report with that ID in your company/);
    },
    generate_sales_report: async () => {
      // Step 14: A's task-based report covers only A's company (test/tasks.test.ts follows tasks to the end).
      const reply = await call("generate_sales_report", { from_month: "2026-01", to_month: "2026-02" }, a2);
      expect(reply.result.structuredContent).toMatchObject({ months: 2 });
    },
    confirm_report_size: async () => {
      // B's ("demo") 18-month report, by its exact ID, is "not found" for A.
      const reply = await call("confirm_report_size", { report_id: "00000000-0000-4000-8000-00000000d4e1", confirm: true }, a2);
      expect(reply.result.isError).toBe(true);
      expect(reply.result.content[0].text).toMatch(/No report with that ID in your company/);
    },
    cancel_sales_report: async () => {
      const reply = await call("cancel_sales_report", { report_id: "00000000-0000-4000-8000-00000000d4e1" }, a2);
      expect(reply.result.isError).toBe(true);
      expect(reply.result.content[0].text).toMatch(/No report with that ID in your company/);
    },
    list_recent_events: async () => {
      // Step 15: B ("demo") has an order.created and a sales.threshold_reached in the
      // outbox; A sees only its own events (none of B's IDs, names or totals).
      const reply = await call("list_recent_events", { limit: 50 }, a2);
      expect(reply.result.isError).toBeFalsy();
      const ids = (reply.result.structuredContent.events as { eventId: string }[]).map((e) => e.eventId);
      expect(ids).not.toContain("evt_order_DEMO-SECRET-1");
      expect(ids).not.toContain("evt_threshold_2026-03");
    },
    // Step 20: billing. A's plan and usage are A's alone; an upgrade link is
    // recorded against A, and nothing about B ("demo", which has its own checkout
    // and plan rows) is read or changed.
    get_my_plan: async () => {
      const reply = await call("get_my_plan", {});
      expect(reply.result.structuredContent).toMatchObject({ plan: "team", monthly_units: 15000 });
      expect(reply.result.structuredContent.used).toBeGreaterThan(0);
    },
    upgrade_plan: async () => {
      const [bBefore] = await superuser<{ n: number }>("SELECT count(*)::int AS n FROM billing_checkouts WHERE org_id = $1", [B]);
      const stripe = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
        Response.json({ id: "cs_test_matrixA000001", url: "https://checkout.stripe.com/c/pay/cs_test_matrixA000001", expires_at: Math.floor(Date.now() / 1000) + 1800 }),
      );
      try {
        const reply = await call("upgrade_plan", { plan: "pro" }, a3);
        expect(reply.result.structuredContent).toMatchObject({ kind: "checkout", plan: "pro" });
      } finally {
        stripe.mockRestore();
      }
      const rows = await superuser<{ org_id: string }>("SELECT org_id FROM billing_checkouts WHERE session_id = 'cs_test_matrixA000001'");
      expect(rows).toEqual([{ org_id: a.orgId }]);
      const [bAfter] = await superuser<{ n: number }>("SELECT count(*)::int AS n FROM billing_checkouts WHERE org_id = $1", [B]);
      expect(bAfter.n).toBe(bBefore.n);
    },
    invite_member: async () => {
      const email = uniqueEmail("invitee");
      const reply = await call("invite_member", { email });
      expect(reply.result.structuredContent.acceptUrl).toMatch(/\/accept-invitation\?id=/);
      const row = await db().prepare("SELECT organizationId FROM invitation WHERE email = ?").bind(email).first<{ organizationId: string }>();
      expect(row?.organizationId).toBe(a.orgId);
    },
    add_policy_document: async () => {
      const reply = await call("add_policy_document", { document_id: "returns", title: "A's returns", content: "1. Matrix A takes returns within 3 days.\n2. Matrix A never refunds cash." }, a3);
      expect(reply.result.structuredContent).toEqual({ document: "returns", title: "A's returns", version: 1, rules: 2 });
      // B also has a "returns" document, still on its own version 1.
      const [b] = await superuser<{ v: number }>("SELECT max(version)::int AS v FROM policy_documents WHERE org_id = $1 AND document_id = 'returns'", [B]);
      expect(b.v).toBe(1);
    },
    search_sales_policy: async () => {
      // A's own returns rule comes back (added above); B's returns rules never do.
      const reply = await call("search_sales_policy", { question: "within how many days does Matrix A take returns" });
      const passages = reply.result.structuredContent.passages as { text: string }[];
      expect(passages.length).toBeGreaterThan(0);
      for (const p of passages) expect(p.text).toMatch(/^Matrix A/);
    },
    list_audit_log: async () => {
      // A's admin sees A's audited calls (this matrix's own), never B's "demo-secret-user" row.
      const reply = await call("list_audit_log", { limit: 50 }, a3);
      expect(reply.result.isError).toBeFalsy();
      const entries = reply.result.structuredContent.entries as { who: string; tool: string }[];
      for (const e of entries) expect(e.who).not.toBe("demo-secret-user");
      expect(JSON.stringify(entries)).not.toContain("demo-secret");
    },
    find_products: async () => {
      // A's products have no descriptions yet, so A finds nothing, even though B has
      // a rice product with an embedded description that matches this well.
      const reply = await call("find_products", { description: "long grain basmati rice for biryani" });
      expect(reply.result.structuredContent.products).toEqual([]);
    },
    remove_member: async () => {
      // Someone in ANOTHER company must look exactly like someone who doesn't exist.
      const other = await connect({ email: uniqueEmail("other"), name: "Other", signUp: true });
      // Called as A's second admin (a3), who has made no writes: A's own earlier write
      // calls (doubled by confirmations) can fill the 20-per-minute window on a fast CI
      // runner, and two rate-limit replies a second apart differ only in "Wait 59/60 seconds".
      const viaOther = await call("remove_member", { email: other.email }, a3);
      const unknown = await call("remove_member", { email: "nobody-at-all@example.pk" }, a3);
      // A rate-limit refusal would make the two replies match for the wrong reason.
      expect(unknown.result.content[0].text).not.toMatch(/Rate limit/);
      expect(viaOther.result.isError).toBe(true);
      expect(viaOther.result.content[0].text.replace(other.email, "X")).toBe(unknown.result.content[0].text.replace("nobody-at-all@example.pk", "X"));
      // ...and they are still in their own company.
      const still = await db().prepare("SELECT count(*) AS n FROM member WHERE userId = ?").bind(other.userId).first<{ n: number }>();
      expect(still?.n).toBe(1);
    },
  };

  it("has a row for every tool the server lists", async () => {
    const reply = await rpc(a.token, "tools/list");
    expect(reply.result.tools.map((t: { name: string }) => t.name).sort()).toEqual(Object.keys(TOOLS).sort());
  });

  for (const [tool, run] of Object.entries(TOOLS)) {
    it(`${tool} gives A its own answer`, run);
  }

  it("no tool showed A any of B's customers, emails, products or order refs", () => {
    const all = seen.join("\n");
    expect(seen.length).toBeGreaterThan(15);
    expect(markers.filter((m) => all.includes(m))).toEqual([]);
  });

  it("nothing A tried left an order in the database", async () => {
    // The fixture's three orders, plus at most the one order A's own CSV row
    // (A's customer Asim, dated 2026-03-01) adds once the queue consumer has run.
    // Everything A tried with B's customers or products left nothing.
    const rows = await sqlAs<{ ref: string; d: string }>("owner", a.orgId, "SELECT order_ref AS ref, to_char(order_date, 'YYYY-MM-DD') AS d FROM orders WHERE org_id = $1", [a.orgId]);
    const extra = rows.filter((r) => !/^A-[123]$/.test(r.ref));
    expect(rows.length - extra.length).toBe(3);
    expect(extra.length).toBeLessThanOrEqual(1);
    for (const r of extra) expect(r.d).toBe("2026-03-01");
  });
});
