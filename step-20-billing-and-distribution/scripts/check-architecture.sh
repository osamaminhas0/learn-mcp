#!/usr/bin/env bash
# Architecture check (step 17). Enforces the boundaries in ARCHITECTURE.md by
# searching the source, and FAILS (exit 1) naming the rule, the file and the line
# when it finds something outside the files a rule allows. CI runs it on every
# push, next to the tests: tests prove the code works, this proves it is still
# shaped the way we decided. Run it with: npm run check:architecture
#
# It also fails, rather than passing quietly, when a folder it checks is missing
# or a search itself errors (grep exit status 2), so a broken check can't look green.
#
# WHAT IT CANNOT CATCH (a text search sees spelling, not meaning):
#   - aliases and indirection: `const g = globalThis["requ" + "ire"]`, re-exporting
#     pg's Client from an allowed file and using it elsewhere, or a variable that
#     holds "org:" built in pieces;
#   - SQL that is wrong but runs inside forTenant (row-level security is the wall for that);
#   - a tool input field named something new that still means "company" (`tenant`, `account`);
#     test/architecture.test.ts double-checks the real tools/list schemas for the known names;
#   - anything in scripts/ and test/, which run on a laptop or in CI, never in the Worker;
#   - lines that are comments are skipped, so code hidden after `//` on one line is not seen.
# A human review and the tests cover these. The check is a floor, not a proof.
set -uo pipefail

cd "$(dirname "$0")/.." || { echo "architecture check: cannot enter the step folder" >&2; exit 1; }

# Pipelines run in subshells, so failures are counted in a file, not a variable.
FAILS=$(mktemp)
trap 'rm -f "$FAILS"' EXIT

for dir in src widgets test; do
  if [ ! -d "$dir" ]; then
    echo "FAIL [setup] the folder '$dir' is missing, so the rules can't be checked." >&2
    exit 1
  fi
done

# grep wrapper: prints "file:line:text" matches, exits 1 on a grep ERROR (status 2).
search() {
  local pattern="$1"; shift
  local out status
  out=$(grep -rnE --include='*.ts' --include='*.tsx' "$pattern" "$@" 2>&1)
  status=$?
  if [ "$status" -ge 2 ]; then
    echo "FAIL [setup] the search for /$pattern/ failed: $out" >&2
    echo setup >> "$FAILS"
    return 0
  fi
  printf '%s' "$out"
}

# Drops comment lines ("// ..." or " * ...") from grep output.
code_only() {
  grep -vE '^[^:]+:[0-9]+:[[:space:]]*(//|\*|/\*)' || true
}

# report RULE ALLOWED_FILES_REGEX < matches: every match outside the allowed files is a failure.
report() {
  local rule="$1" allowed="$2" line file
  while IFS= read -r line; do
    [ -z "$line" ] && continue
    file="${line%%:*}"
    if [ -n "$allowed" ] && [[ "$file" =~ $allowed ]]; then continue; fi
    echo "FAIL [$rule] ${line%%:*}:$(echo "$line" | cut -d: -f2): $(echo "$line" | cut -d: -f3- | sed 's/^[[:space:]]*//' | cut -c1-140)"
    echo "$rule" >> "$FAILS"
  done
}

# Each rule below matches the numbered rule in ARCHITECTURE.md.

# R1. Only src/db.ts opens a database connection: pg is imported as a value only there.
#     Other files may use `import type { Client } from "pg"` (types vanish at build time).
search 'from[[:space:]]+["'"'"']pg["'"'"']|require\(["'"'"']pg["'"'"']\)' src widgets | code_only | grep -vE ':[[:space:]]*import[[:space:]]+type[[:space:]]' | report "R1 only db.ts imports the database driver" '^src/db\.ts$'
search 'new[[:space:]]+(pg\.)?Client\(' src widgets | code_only | report "R1 only db.ts opens a database connection" '^src/db\.ts$'

# R2. Only src/db.ts starts a transaction or sets the tenant (set_config).
search 'set_config\(|["'"'"'`](BEGIN|START TRANSACTION)' src widgets | code_only | report "R2 only db.ts opens a transaction or sets the tenant" '^src/db\.ts$'

# R3. Only src/tenant.ts builds "org:..." names (KV keys, Durable Object names), and
#     only src/user-state.ts turns a name into a Durable Object id.
search '["'"'"'`]org:' src | code_only | report "R3 only tenant.ts builds org: names" '^src/tenant\.ts$'
search '\.(idFromName|getByName|newUniqueId)\(' src | code_only | report "R3 only user-state.ts names Durable Objects" '^src/user-state\.ts$'

# R4. Each secret is read in one file, and no connection string is ever in the code.
search 'env\.BETTER_AUTH_SECRET' src widgets | code_only | report "R4 BETTER_AUTH_SECRET only in auth.ts" '^src/auth\.ts$'
search 'env\.CONFIRM_SECRET' src widgets | code_only | report "R4 CONFIRM_SECRET only in server.ts" '^src/server\.ts$'
search 'env.STRIPE_(SECRET_KEY|WEBHOOK_SECRET)' src widgets | code_only | report "R4 Stripe secrets only in stripe.ts" '^src/stripe.ts

# R5. No tool input names a company or a user: the company comes only from the token.
#     Scans each `inputSchema:` block (up to its outputSchema/annotations/_meta) for the IDs.
while IFS= read -r file; do
  awk -v f="$file" '
    /inputSchema:/ { inside = 1 }
    inside && /(outputSchema|annotations|_meta)[[:space:]]*:/ && !/inputSchema:/ { inside = 0 }
    inside && /(^|[^A-Za-z_])(orgId|userId|org_id|user_id|companyId|company_id|organizationId)[[:space:]]*:/ { print f ":" NR ":" $0 }
  ' "$file"
done < <(grep -rlE --include='*.ts' 'inputSchema' src) | code_only | report "R5 no tool input takes a company or user ID" ''

# R6. Widgets are browser code, outside the server: they import only React, the
#     MCP Apps SDK and their own shared folder. Never src/, pg or cloudflare:workers.
search '^[[:space:]]*import[[:space:]].*["'"'"'][^"'"'"']+["'"'"']' widgets \
  | grep -vE "from ['\"](react|react-dom|react-dom/client|@modelcontextprotocol/ext-apps|@modelcontextprotocol/ext-apps/[a-z]+|\./[^'\"]+|\.\./shared/[^'\"]+)['\"]" \
  | grep -vE "^[^:]+:[0-9]+:[[:space:]]*import[[:space:]]+['\"](\./|\.\./shared/)[^'\"]+['\"]" \
  | grep -vE "^[^:]+:[0-9]+:[[:space:]]*import[[:space:]]+type[[:space:]].*from[[:space:]]+['\"](react|@modelcontextprotocol/ext-apps)" \
  | report "R6 widgets import only React, the MCP Apps SDK and widgets/shared" ''

# R7. Logs are structured: every console call in src/ logs JSON.stringify({...}),
#     so Workers Logs can filter on its fields. (What goes IN them is R4 and the tests.)
search 'console\.(log|error|warn|info|debug)\(' src | code_only | grep -vE 'console\.(log|error|warn|info|debug)\(JSON\.stringify\(' | report "R7 logs are structured JSON" ''

failures=$(wc -l < "$FAILS" | tr -d ' ')
if [ "$failures" -gt 0 ]; then
  echo "" >&2
  echo "Architecture check FAILED: $failures crossing(s). See ARCHITECTURE.md. Fix the code, or change the rule in its own reviewed commit." >&2
  exit 1
fi
echo "Architecture check passed: rules R1 to R7 hold in src/ and widgets/."

search 'postgres(ql)?://' src widgets | report "R4 no connection string in the code" ''

# R5. No tool input names a company or a user: the company comes only from the token.
#     Scans each `inputSchema:` block (up to its outputSchema/annotations/_meta) for the IDs.
while IFS= read -r file; do
  awk -v f="$file" '
    /inputSchema:/ { inside = 1 }
    inside && /(outputSchema|annotations|_meta)[[:space:]]*:/ && !/inputSchema:/ { inside = 0 }
    inside && /(^|[^A-Za-z_])(orgId|userId|org_id|user_id|companyId|company_id|organizationId)[[:space:]]*:/ { print f ":" NR ":" $0 }
  ' "$file"
done < <(grep -rlE --include='*.ts' 'inputSchema' src) | code_only | report "R5 no tool input takes a company or user ID" ''

# R6. Widgets are browser code, outside the server: they import only React, the
#     MCP Apps SDK and their own shared folder. Never src/, pg or cloudflare:workers.
search '^[[:space:]]*import[[:space:]].*["'"'"'][^"'"'"']+["'"'"']' widgets \
  | grep -vE "from ['\"](react|react-dom|react-dom/client|@modelcontextprotocol/ext-apps|@modelcontextprotocol/ext-apps/[a-z]+|\./[^'\"]+|\.\./shared/[^'\"]+)['\"]" \
  | grep -vE "^[^:]+:[0-9]+:[[:space:]]*import[[:space:]]+['\"](\./|\.\./shared/)[^'\"]+['\"]" \
  | grep -vE "^[^:]+:[0-9]+:[[:space:]]*import[[:space:]]+type[[:space:]].*from[[:space:]]+['\"](react|@modelcontextprotocol/ext-apps)" \
  | report "R6 widgets import only React, the MCP Apps SDK and widgets/shared" ''

# R7. Logs are structured: every console call in src/ logs JSON.stringify({...}),
#     so Workers Logs can filter on its fields. (What goes IN them is R4 and the tests.)
search 'console\.(log|error|warn|info|debug)\(' src | code_only | grep -vE 'console\.(log|error|warn|info|debug)\(JSON\.stringify\(' | report "R7 logs are structured JSON" ''

failures=$(wc -l < "$FAILS" | tr -d ' ')
if [ "$failures" -gt 0 ]; then
  echo "" >&2
  echo "Architecture check FAILED: $failures crossing(s). See ARCHITECTURE.md. Fix the code, or change the rule in its own reviewed commit." >&2
  exit 1
fi
echo "Architecture check passed: rules R1 to R7 hold in src/ and widgets/."
