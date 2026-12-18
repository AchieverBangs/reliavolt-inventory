# Reliavolt inventory system assessment

Reviewed: 3 October 2026. Scope: local application source, database schema, frontend workflows, automated tests, and deployment/backup configuration.

## Overall assessment

The application has a useful operational foundation, but its present controls are insufficient for treating its stock balances, historical profit, and commission settlements as authoritative without reconciliation. The most urgent problems concern transaction validation, reversal of sales, historical financial changes, and session security. These should take priority over visual improvements or new features.

This is an application assessment, not a physical stock audit. No live inventory export or production database was inspected. The products in `backend/schema.sql` are demo fixtures and must not be treated as your current stock. Actual stock value, shortages, slow movers, and realized margins cannot be established from this workspace alone.

## Evidence and verification

- Read the backend routes, authentication middleware, schema, startup code, main frontend workflows, documentation, and CI/backup workflows.
- Ran `npm.cmd test` in `backend`: all 6 existing tests passed. They test reset-link construction, health, 404 behavior, missing authentication, and missing login credentials. They do not exercise database accounting.
- Ran JavaScript syntax checks: 46 source/check files passed.
- Created and ran `node docs/assessment-checks.cjs`: the real Express routes were exercised with a mocked database. Confirmed negative sales are accepted, deletion issues no stock reversal, invalid calendar dates normalize into a different month, and protected requests do not recheck account status. A DOM stub confirmed raw HTML insertion in toast messages; browser script execution was not tested.
- Checked 396 local HTML references: 66 unresolved references, all in the root HTML copies. No unresolved references were found in the nested `Reliavolt-Inventory-Frontend` pages during this check.
- Confirmed `frontend/package.json` is invalid JSON: it contains literal backslash-n sequences instead of ordinary structural line breaks.
- No production writes, live database tests, browser usability tests, load tests, dependency vulnerability audit, or backup restore were performed. Findings below distinguish source-supported behavior from conditions that still need deployment verification.

The probe script deliberately asserts the current defects. It is evidence for this assessment, not a passing regression suite that proves the system is correct; update or replace those assertions when fixing the application.

## Priority findings

### 1. High — Negative sales increase stock and create negative revenue

Evidence: `backend/src/routes/sales.js:159–197`; numeric columns in `backend/schema.sql` lack positive/nonnegative checks.

The API checks whether quantity is present, but not whether it is a positive integer. A quantity of -2 passes the stock-availability comparison. The offline probe returned HTTP 201, calculated revenue of -40 for a unit price of 20, and recorded a balance increase from 10 to 12. The browser's quantity check does not protect the API. Product creation, updates, and import also lack consistent server-side nonnegative price, commission, and quantity validation.

Repair: validate types, finite numeric values, integer quantities, and allowed ranges at the API boundary; add database constraints. If fractional cable lengths are required, explicitly model units and precision rather than truncating them with `parseInt`.

### 2. High — Deleting a sale does not reverse its stock movement

Evidence: `backend/src/routes/sales.js:336–350`; `backend/schema.sql` stock movement foreign keys.

Deletion removes the sale without restoring the product quantity or recording a compensating movement. The original sale movement remains, with its sale reference cleared. Thus revenue and commission disappear, while the stock deduction remains. The source comment suggesting deletion and re-entry to correct quantity makes this particularly consequential: deleting a sale of 2 and entering a replacement sale of 3 deducts 5 units in total.

Repair: implement an atomic void/return operation that retains the original sale, restores applicable stock, records the reversal and reason, and adjusts reporting. Prevent duplicate reversal.

### 3. High — Routine product edits rewrite historical profit and commissions

Evidence: `backend/src/routes/products.js:322–377`.

Every product update recalculates the cost, profit, commission rate, and commission beneficiary on all historical sales of that product. This occurs even for ordinary edits. A new purchase cost can therefore change an already-issued report; a new commission owner can move past earnings to another employee. The behavior is intentional in the code, but it needs a separate, explicit correction workflow rather than being a side effect of editing a product.

Repair: preserve sale-time values. Provide an audited correction process with a date range, before/after preview, reason, and controls for already-settled periods.

### 4. High — Receipt and delivery numbers can collide

Evidence: `backend/src/routes/sales.js:190–191`; `backend/src/routes/deliveries.js:82–83`.

Numbers are derived from row counts. Two sales of different products can run concurrently, see the same count, and generate the same receipt number. A unique constraint prevents duplicate persistence, but one transaction fails. Deleting an older record can also make the next generated number collide with a retained record, repeatedly blocking new entries. Product row locks do not serialize sales of different products.

Repair: use a database sequence or an identity-derived display number. Also add a unique client request identifier so retrying after a lost response cannot record a sale twice. The sale submission code does not disable submission while the request is pending.

### 5. High — Disabled or demoted users retain issued access

Evidence: `backend/src/middleware/auth.js:3–17`; `backend/src/routes/auth.js`; `backend/src/routes/users.js`.

Protected routes trust role and shop values in a signed token without checking current user status or permissions. Deactivation, deletion, password reset, demotion, or shop reassignment does not invalidate the token. The default token lifetime is 8 hours, configurable by environment. `/auth/me` also falls back to token data for missing users or database errors.

Repair: check active account status and a session/token version, use current permissions, and revoke sessions when credentials or access change. Fail closed when account verification fails.

### 6. High — User-controlled text reaches HTML insertion

Evidence: `Reliavolt-Inventory-Frontend/js/app.js:104–115`; `js/inventory.js:218–228` and category dropdown construction.

`showToast` inserts its message through `innerHTML`; product names are interpolated into those messages. A stored product name can reach another user's toast when that product is updated or deleted. Category options are also assembled without escaping in the inventory page. Other table fields do use escaping, but coverage is inconsistent. Tokens are stored in browser local storage, increasing the impact of script injection.

Repair: create text nodes/use `textContent` for all user-supplied text, construct options through DOM APIs, and review every HTML/attribute interpolation. Check the static frontend's actual security headers; backend Helmet headers do not establish the frontend's policy. This assessment confirmed the unsafe insertion path, not execution in a deployed browser.

### 7. High — Shop transfers do not transfer inventory

Evidence: `backend/src/routes/deliveries.js:64–154`; `backend/schema.sql` delivery tables; frontend delivery type selector.

The UI supports “Shop Transfer,” but backend creation only stores delivery metadata and text line items. It does not decrement source stock, reserve stock, increment destination stock, or create stock movements. Marking it Delivered changes only the status. Delivery items have no product foreign key.

Repair: implement a transfer entity linked to product/stock identities, with explicit dispatch, receipt, and cancellation rules and atomic movements. Customer deliveries should link to sales so dispatch does not accidentally cause a second deduction.

### 8. High — Startup can silently reassign orphaned stock and customers

Evidence: `backend/server.js:15–17`; `backend/schema.sql:58,81`; `backend/src/routes/shops.js:64–76`.

The full schema executes at every startup. It assigns all products and customers whose shop is null to shop 1. Deleting a shop nulls those foreign keys, so a subsequent restart can move those records to Main Branch without an operational transfer. If shop 1 no longer exists, the reassignment can instead fail its foreign-key constraint and block startup. Historical sales are not similarly reassigned, leaving inconsistent branch reporting.

Repair: replace recurring data patches with versioned migrations, archive branches rather than deleting active history, and require explicit disposition of branch stock and customers.

### 9. High — Product deletion destroys stock history

Evidence: `backend/src/routes/products.js:386–393`; `backend/schema.sql:119`.

Deleting a product cascades to its stock movements and removes the product reference from historical sales. This destroys the detailed ledger even though sales retain a name snapshot. Product-based category reporting also loses those historical sales because it filters through currently existing products.

Repair: archive products; retain immutable product identity, movement history, and sale-time category information needed for historical reports.

### 10. High on fresh installations — Demo credentials are provisioned at startup

Evidence: the guarded seed block in `backend/schema.sql:335–354` and automatic schema execution.

New databases receive active users, including an Admin, with a fixture password hash documented as the default password. There is no startup-enforced password rotation. This does not establish that your deployed users still use those credentials.

Repair: keep demo seeding out of production startup and require explicit initial-admin provisioning. Verify deployed accounts separately.

## Other significant findings

| Priority | Finding and business effect | Evidence / recommended action |
|---|---|---|
| Medium | Product creation and initial stock history use separate commits. A ledger insert failure can leave a created product while the API returns failure; retrying can duplicate it. | `routes/products.js:176–190`. Put product and initial movement in one transaction. |
| Medium | Historical stock is reconstructed as current stock plus recorded sales, then labeled initial stock. That cannot recover unknown historical restocks, losses, returns, or transfers. | `schema.sql:188–228`. Label the reconstruction as an inferred opening balance, preserve its provenance, and reconcile against physical counts. |
| Medium | “Added / Sold / Remaining” omits negative adjustments. For example, add 10, sell 2, adjust down 1: remaining is 7, not 8, with no adjustment column explaining it. | `routes/products.js:82–108`; `js/reports.js` stock report. Include adjustment/transfer/return totals and an explicit reconciliation equation. |
| Medium | Commission confirmations overwrite the same amount even when the other party has already confirmed. Historical edits can change entitlement while a month remains marked paid. | `routes/commission.js:42–63,109–131`. Both parties should acknowledge the same immutable settlement version; later changes require a separate adjustment. |
| Medium | Dates such as February 31 are accepted and normalized to March; frontend weeks start Sunday while SQL commission weeks start Monday. | `routes/sales.js:19–30,74–75`; `js/app.js:82–88`. Validate calendar components and define one business timezone and week boundary. |
| Medium | Profit reports combine products by name, so distinct products or branch items with the same name merge. | `js/reports.js:95–106`. Group by stable product identity, with explicit cross-shop aggregation. |
| Medium | Manager/Stock Manager product creation forces cost to zero, while subsequent editing is Admin-only. Sales before cost entry show inflated gross profit. | `routes/products.js:161–166,322`. Mark cost as pending and expose incomplete-cost exceptions before trusting margin reports. |
| Medium | Import always inserts products; there is no SKU/unique product key, duplicate preview, or import idempotency. Re-uploading the same file duplicates stock. | `routes/products.js:200–317`; product schema. Introduce SKU per product/shop and an explicit insert/update/restock mode with preview. |
| Medium | Import numeric parsing can silently alter data: `parseFloat('1,200')` becomes 1 and `parseInt('2.5')` becomes 2. | `routes/products.js:264–283`. Reject ambiguous formats and report exact source rows and validation failures. |
| Medium | Any authenticated role can update delivery status within its shop; it is not limited to management or the assigned driver. Delivery Persons can also call product/customer/sales read APIs despite hidden navigation. | `routes/deliveries.js:130`; read routes and `js/app.js` navigation. Define and enforce an API permission matrix. |
| Medium | PostgreSQL connection acquisition occurs before `try` in transaction routes. Connection failures bypass the route's local error handling. | Sales/product/delivery transaction handlers. Acquire inside the protected error-handling path and release only acquired clients; test database outage behavior. |
| Medium | Root pages reference missing `css/`, `js/`, and `images/` folders; a second frontend scaffold is not buildable. Multiple copies make maintenance error-prone. | Offline asset check; `frontend/package.json`; setup docs. Make the nested static frontend the explicit canonical source and align hosting and docs. |
| Medium | Most data is fetched without server pagination; reports aggregate entire sales history in the browser. Current tests do not cover transactions, concurrency, roles, imports, or migrations. | List endpoints, report initialization, `backend/test/health.test.js`. Add bounded server queries and database-backed integration tests. |
| Medium | Activity logging is best-effort and descriptions generally omit structured before/after values. A successful mutation can have no activity entry. | `services/activityLog.js`. Commit critical audit records transactionally and retain immutable change details. |
| Medium | Database TLS explicitly disables certificate verification for `DATABASE_URL`. | `src/db/pool.js:6`. Validate the database certificate using the hosting provider's supported configuration. |
| Medium | Fresh demo products are inserted after shop assignment and history backfill, without shop IDs. They start unassigned and without ledger entries until a later schema run. | `schema.sql:58,188–228,356`. Correct migration/seed ordering and make bootstrap deterministic. |

## Inventory-management capability assessment

Implemented foundations include branch-scoped products and sales, role-restricted mutations, server-side hiding of cost fields, stock movements, bulk import, customer history, delivery tracking, sales reports, and commissions. Sales creation uses a transaction and locks the product row, which is a useful safeguard against competing positive sales of the same item. SQL values are parameterized in the reviewed routes. Login throttling, password hashing, and generic login errors are present.

Operational gaps that limit a thorough business inventory assessment:

- A single low-stock threshold of 10 applies to all products; reorder suggestions target 50 units regardless of demand, lead time, value, or pack size. Those suggestions are not a purchasing forecast.
- No purchase orders, supplier records, receiving costs, or costing layers are modeled. Stock is added by product edits/import rather than a procurement and goods-received workflow.
- No explicit SKU/barcode system, unit-of-measure model, serial/lot tracking, or reserved/in-transit quantities appears in the schema. Fractional-length cable sales need a deliberate units decision.
- No complete customer return/refund, damaged-stock, write-off, or stocktake approval workflow was found.
- “Profit” is sales less recorded product cost. It excludes commission and operating expenses, so it should be labeled gross product profit rather than net business profit.
- A sale contains one product. There is no receipt-header/multiple-line-item model for a basket transaction.
- Replenishment planning needs sales velocity, supplier lead time, safety stock, and a forecast horizon. Slow-moving/dead stock analysis needs reliable transaction history and last-movement dates.
- Inventory filters share search state: changing category overwrites the text search rather than applying an independent exact category filter. Inventory cards remain totals for the loaded dataset rather than following the shop filter.
- Error handling sometimes replaces failed report data with empty arrays, which can make a loading failure look like no sales or no inventory. Display an explicit unavailable state.

## Backups and deployment

A daily GitHub Actions PostgreSQL dump workflow is configured with 14-day artifact retention. This is a useful starting point, but source configuration is not evidence that backups run, contain the intended database, or restore successfully. Review workflow run history and perform a restore to an isolated database. Establish recovery-time and recovery-point requirements and retention appropriate to the business.

The API health endpoint returns a static OK and does not verify database readiness. Add a separate readiness check. Startup currently combines schema changes, data repair, and seeding; move these into controlled migrations with recorded versions. Check the actual static-site path, frontend security headers, production origins, and environment configuration before deployment.

## Recommended repair sequence

1. **Protect stock and historical records:** reject invalid numeric inputs, add database constraints, replace sale deletion with reversals, use sequence-based numbers, preserve sale-time cost and commission, and archive products.
2. **Protect access and changes:** escape user content, revoke stale sessions, verify production seed credentials, enforce role permissions, and make critical ledger/audit writes atomic.
3. **Reconcile operations:** implement true branch transfers, lock commission settlements, replace startup data patches with migrations, and reconcile current quantities against movements and physical counts.
4. **Make reporting dependable:** align dates/weeks, show adjustments, distinguish gross profit, fix identity-based grouping, and flag missing costs.
5. **Improve maintainability and scale:** consolidate frontends/docs, add database integration and concurrency tests, verify restore procedures, then add procurement and demand-based replenishment.

## Data needed to assess the actual stock position

Use a consistent read-only export/snapshot containing products by branch (SKU, units, quantity, cost, selling price, reorder policy), all stock movements, sales and reversals, purchases/receipts and suppliers, transfers and their status, and recent physical counts. Include the date range, currency/unit convention, and costing method.

With that evidence, calculate inventory cost and selling value by branch/category; compare the movement ledger with current balances and physical counts; identify negative, duplicate, unassigned, and missing-cost stock; assess stockouts, aging, sell-through, and days of cover; and recommend purchase quantities based on demand and lead time. These figures should not be inferred from demo seed data.
