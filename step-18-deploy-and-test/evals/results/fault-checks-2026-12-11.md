# Fault checks, 2026-12-11

Each row broke one rule in `src/`, ran only the test file that guards it, and restored the file. "caught" means that test file failed, as it should. Run with `npm run check:faults`.

| Fault | Rule it breaks | Change | Test file | Result |
| --- | --- | --- | --- | --- |
| F1 | Every database transaction sets the caller's company before any query (row-level security then filters by it) | `src/db.ts` | `test/tenancy/cross-tenant.test.ts` | caught: 5 test(s) failed |
| F2 | Only an admin can approve a sales report (the role comes from the database) | `src/server.ts` | `test/reports.test.ts` | caught: 1 test(s) failed |
| F3 | A report is published only if its approver is STILL an admin when the publish step runs | `src/reports.ts` | `test/reports.test.ts` | caught: 1 test(s) failed |
| F4 | A confirmation is bound to the user who asked, not only to the company | `src/confirm.ts` | `test/security.test.ts` | caught: 3 test(s) failed |
| F5 | Every KV key starts with the caller's company | `src/tenant.ts` | `test/tenancy/helpers.test.ts` | caught: 2 test(s) failed |

5 of 5 faults caught; every file restored byte for byte.
