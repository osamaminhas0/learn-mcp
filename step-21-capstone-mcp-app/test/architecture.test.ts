import { beforeAll, describe, expect, it } from "vitest";
import { connect, rpc, uniqueEmail } from "./helpers";

// Step 17, rule R5 of ARCHITECTURE.md: no tool input names a company or a user.
// scripts/check-architecture.sh searches the source for these names, but a text
// search can miss a schema built in pieces. This test reads the schemas the server
// really advertises in tools/list, walking nested objects and arrays, so the rule
// holds for what a client sees, not only for how the code happens to be spelled.

const FORBIDDEN = /^(org|organization|company|tenant|user|owner|member)_?id$/i;

interface Schema {
  properties?: Record<string, Schema>;
  items?: Schema | Schema[];
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
}

/** Every property path in a JSON Schema, e.g. "lines[].productId". */
function propertyPaths(schema: Schema | undefined, prefix = ""): string[] {
  if (!schema || typeof schema !== "object") return [];
  const paths: string[] = [];
  for (const [key, child] of Object.entries(schema.properties ?? {})) {
    const path = prefix ? `${prefix}.${key}` : key;
    paths.push(path, ...propertyPaths(child, path));
  }
  const items = Array.isArray(schema.items) ? schema.items : schema.items ? [schema.items] : [];
  for (const item of items) paths.push(...propertyPaths(item, `${prefix}[]`));
  for (const branch of [...(schema.anyOf ?? []), ...(schema.oneOf ?? []), ...(schema.allOf ?? [])]) {
    paths.push(...propertyPaths(branch, prefix));
  }
  return paths;
}

let tools: { name: string; inputSchema: Schema }[];

beforeAll(async () => {
  const user = await connect({ email: uniqueEmail("architecture"), signUp: true });
  const reply = await rpc(user.token, "tools/list");
  tools = reply.result.tools;
});

describe("R5: no tool input names a company or a user", () => {
  it("lists tools to check", () => {
    expect(tools.length).toBeGreaterThan(10);
  });

  it("no input property, at any depth, is a company or user ID", () => {
    const offenders = tools.flatMap((tool) =>
      propertyPaths(tool.inputSchema)
        .filter((path) => FORBIDDEN.test(path.split(/[.[\]]+/).filter(Boolean).pop() ?? ""))
        .map((path) => `${tool.name}: ${path}`),
    );
    expect(offenders).toEqual([]);
  });

  it("the walker really finds nested names, so an empty result means something", () => {
    const planted: Schema = { properties: { lines: { items: { properties: { orgId: {} } } } } };
    expect(propertyPaths(planted)).toContain("lines[].orgId");
  });
});
