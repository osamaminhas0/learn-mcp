# Fault checks, 2026-12-11

Each row broke one rule in `src/`, ran only the test file that guards it, and restored the file. "caught" means that test file failed, as it should. Run with `npm run check:faults`.

| Fault | Rule it breaks | Change | Test file | Result |
| --- | --- | --- | --- | --- |
| F1 | Every database transaction sets the caller's company before any query (row-level security then filters by it) | `src/db.ts` | `test/tenancy/cross-tenant.test.ts` | caught: 5 test(s) failed |
| F2 | Only a manager can approve a purchase order (the role comes from the database) | `src/server.ts` | `test/inventory.test.ts` | caught: 1 test(s) failed |
| F3 | A purchase order is sent only if the approver is STILL a manager when the send step runs | `src/po-workflow.ts` | `test/po-workflow.test.ts` | caught: 1 test(s) failed |
| F4 | A price-list import stops when its manager is demoted mid-run | `src/imports.ts` | `test/imports.test.ts` | caught: 1 test(s) failed |
| F5 | A confirmation is bound to the user who asked, not only to the company | `src/confirm.ts` | `test/security.test.ts` | caught: 3 test(s) failed |
| F6 | Every KV key starts with the caller's company | `src/tenant.ts` | `test/tenancy/helpers.test.ts` | caught: 2 test(s) failed |

6 of 6 faults caught; every file restored byte for byte.
