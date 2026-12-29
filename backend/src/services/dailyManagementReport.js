'use strict';

// The report is deliberately opt-in and never creates/updates/deletes business
// records. Reads use a consistent read-only PostgreSQL snapshot. Only aggregate
// business metrics are transmitted; no customer names, phone numbers, receipts,
// staff identifiers, or passwords are included.
const BRANCH_SQL = `
WITH branches AS (
  SELECT id, name FROM shops WHERE id = ANY($3::integer[]) AND LOWER(status) = 'active'
), sale_totals AS (
  SELECT shop_id,
    COUNT(DISTINCT COALESCE('invoice:' || NULLIF(invoice_no, ''), 'receipt:' || receipt_no)) FILTER (WHERE sale_date >= $1::date AND qty > 0) AS invoices,
    COALESCE(SUM(qty) FILTER (WHERE sale_date >= $1::date), 0) AS units,
    COALESCE(SUM(total) FILTER (WHERE sale_date >= $1::date), 0) AS sales,
    COALESCE(SUM(profit) FILTER (WHERE sale_date >= $1::date), 0) AS gross_margin,
    COUNT(*) FILTER(WHERE sale_date >= $1::date AND qty > 0 AND unit_cost <= 0) AS missing_cost_lines,
    COALESCE(SUM(total - credit_amount) FILTER (WHERE sale_date >= $1::date), 0) AS initial_collections,
    COALESCE(SUM(credit_amount) FILTER (WHERE sale_date >= $1::date), 0) AS new_credit,
    COALESCE(SUM(total) FILTER (WHERE sale_date < $1::date AND sale_date >= $1::date - 1), 0) AS previous_day_sales,
    COALESCE(SUM(total), 0) AS last_7_days_sales
  FROM sales WHERE shop_id = ANY($3::integer[]) AND sale_date >= $1::date - 6 AND sale_date < $1::date + 1 GROUP BY shop_id
), payments AS (
  SELECT shop_id, SUM(amount) AS debt_repayments FROM credit_payments
  WHERE shop_id = ANY($3::integer[]) AND paid_at >= $1::date AND paid_at < $1::date + 1 GROUP BY shop_id
), debts AS (
  SELECT shop_id, SUM(credit_balance) AS outstanding_debt,
    COUNT(*) FILTER (WHERE credit_balance > 0) AS debtor_count
  FROM customers WHERE shop_id = ANY($3::integer[]) GROUP BY shop_id
), expenses AS (
  SELECT shop_id, SUM(amount) AS expenses FROM expenditures WHERE shop_id = ANY($3::integer[]) AND expense_date = $1::date GROUP BY shop_id
), banked AS (
  SELECT shop_id, SUM(amount) AS deposits FROM deposits WHERE shop_id = ANY($3::integer[]) AND deposit_date = $1::date GROUP BY shop_id
), stock AS (
  SELECT shop_id, COUNT(*) AS sku_count, SUM(quantity) AS stock_units,
    SUM(quantity * cost_price) AS stock_cost_value,
    COUNT(*) FILTER (WHERE quantity <= 0) AS out_of_stock_skus,
    COUNT(*) FILTER (WHERE quantity > 0 AND quantity <= $2) AS low_stock_skus
  FROM products WHERE shop_id = ANY($3::integer[]) GROUP BY shop_id
)
SELECT b.name AS branch, COALESCE(s.invoices,0) AS invoices, COALESCE(s.units,0) AS units,
  COALESCE(s.sales,0) AS sales, COALESCE(s.gross_margin,0) AS gross_margin,
  COALESCE(s.missing_cost_lines,0) AS missing_cost_lines,
  COALESCE(s.initial_collections,0) AS initial_collections, COALESCE(s.new_credit,0) AS new_credit,
  COALESCE(p.debt_repayments,0) AS debt_repayments,
  COALESCE(d.outstanding_debt,0) AS outstanding_debt, COALESCE(d.debtor_count,0) AS debtor_count,
  COALESCE(e.expenses,0) AS expenses, COALESCE(k.deposits,0) AS deposits,
  COALESCE(t.sku_count,0) AS sku_count, COALESCE(t.stock_units,0) AS stock_units,
  COALESCE(t.stock_cost_value,0) AS stock_cost_value,
  COALESCE(t.out_of_stock_skus,0) AS out_of_stock_skus, COALESCE(t.low_stock_skus,0) AS low_stock_skus,
  COALESCE(s.previous_day_sales,0) AS previous_day_sales, COALESCE(s.last_7_days_sales,0) AS last_7_days_sales
FROM branches b
LEFT JOIN sale_totals s ON b.id IS NOT DISTINCT FROM s.shop_id
LEFT JOIN payments p ON b.id IS NOT DISTINCT FROM p.shop_id
LEFT JOIN debts d ON b.id IS NOT DISTINCT FROM d.shop_id
LEFT JOIN expenses e ON b.id IS NOT DISTINCT FROM e.shop_id
LEFT JOIN banked k ON b.id IS NOT DISTINCT FROM k.shop_id
LEFT JOIN stock t ON b.id IS NOT DISTINCT FROM t.shop_id
ORDER BY b.name`;

const PRODUCT_SQL = `
WITH sold AS (
  SELECT product_id, shop_id, SUM(qty) AS units_30d FROM sales
  WHERE shop_id = ANY($3::integer[]) AND sale_date >= $1::date - 29 AND sale_date < $1::date + 1 GROUP BY product_id, shop_id
), stats AS (
  SELECT sh.name AS branch, p.name AS product, p.quantity,
    COALESCE(s.units_30d,0) AS units_30d, p.id, p.shop_id
  FROM products p JOIN shops sh ON sh.id = p.shop_id AND sh.id = ANY($3::integer[]) AND LOWER(sh.status) = 'active'
  LEFT JOIN sold s ON s.product_id = p.id AND s.shop_id IS NOT DISTINCT FROM p.shop_id
), candidates AS (
  SELECT 'low_stock' AS kind, *, ROW_NUMBER() OVER (PARTITION BY shop_id ORDER BY quantity, units_30d DESC, id) AS rank
    FROM stats WHERE quantity <= $2
  UNION ALL
  SELECT 'fast_moving' AS kind, *, ROW_NUMBER() OVER (PARTITION BY shop_id ORDER BY units_30d DESC, id) AS rank
    FROM stats WHERE units_30d > 0
  UNION ALL
  SELECT 'slow_moving' AS kind, *, ROW_NUMBER() OVER (PARTITION BY shop_id ORDER BY units_30d, quantity DESC, id) AS rank
    FROM stats WHERE quantity > 0
)
SELECT kind, branch, product, quantity, units_30d FROM candidates WHERE rank <= 8 ORDER BY branch, kind, rank`;

function normalize(row) {
  return Object.fromEntries(Object.entries(row).map(([key, value]) =>
    [key, ['branch', 'kind', 'product'].includes(key) ? value : Number(value)]));
}

function parseShopIds(value) {
  // Explicitly authorize the two verified branch IDs. Never emit all shops or unassigned records.
  const parts = String(value || '').split(',').map(id => id.trim());
  if (parts.length !== 2 || parts.some(id => !/^[1-9]\d*$/.test(id))) return null;
  const ids = parts.map(Number);
  return ids.every(id => Number.isSafeInteger(id) && id <= 2147483647) && new Set(ids).size === 2 ? ids : null;
}

async function buildReport(pool, date, lowStock = 5, shopIds) {
  if (!Array.isArray(shopIds) || !parseShopIds(shopIds.join(','))) throw new Error('Two approved branch IDs are required');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Invalid report date');
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query("SET LOCAL statement_timeout = '15s'");
    const branches = (await client.query(BRANCH_SQL, [date, lowStock, shopIds])).rows.map(normalize);
    if (branches.length !== shopIds.length) throw new Error('An approved branch is missing or inactive');
    const products = (await client.query(PRODUCT_SQL, [date, lowStock, shopIds])).rows.map(normalize);
    await client.query('COMMIT');
    return { date, low_stock_threshold: lowStock, branches, products };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { client.release(); }
}

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
}

function reportText(report) {
  return [
    'Reliavolt daily management snapshot: ' + report.date + ' (as of report generation, UTC).',
    'Sales booked include cash and credit goods recorded on the transaction date, even if debt is unpaid. This can differ from the Sales page, which excludes unpaid credit lines. Initial collections (payments received at sale) exclude the amount put on credit; add dated debt repayments for total recorded collections, not necessarily physical cash. Deposits are transfers, not new receipts or revenue. Gross margin is recorded item profit before operating expenses and commissions; missing costs make it unreliable. Stock and outstanding debt are current snapshots, not historical balances. Outstanding debt does not establish that an account is overdue. Since entries can be backdated, daily and 7-day trends are provisional until records are reconciled. Products show net units recorded in the past 30 days, not shipment sell-through.',
    JSON.stringify(report, null, 2)
  ].join('\n\n');
}

async function sendReport(report, { to, from, apiKey, fetchFn = fetch }) {
  const text = reportText(report);
  const response = await fetchFn('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json',
      'Idempotency-Key': 'reliavolt-management-' + report.date
    },
    body: JSON.stringify({
      from, to, subject: 'Reliavolt daily management report | ' + report.date,
      text, html: '<pre style="white-space:pre-wrap;font-family:system-ui">' + escapeHtml(text) + '</pre>'
    }),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) {
    // An existing different snapshot for this day must not lead to a duplicate.
    const body = await response.json().catch(() => ({}));
    if (response.status === 409 && body.name === 'invalid_idempotent_request') return;
    throw new Error('Report mail failed: HTTP ' + response.status);
  }
}

function startDailyManagementReport(pool, env = process.env, deps = {}) {
  const to = (env.RELIAVOLT_REPORT_TO || '').trim();
  if (!to) return null; // off by default
  const from = env.RESEND_FROM, apiKey = env.RESEND_API_KEY;
  if (!/^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(to) || !from || !apiKey) {
    console.warn('Reliavolt reporting disabled: incomplete mail settings');
    return null;
  }
  const shopIds = parseShopIds(env.RELIAVOLT_REPORT_SHOP_IDS);
  if (!shopIds) {
    console.warn('Reliavolt reporting disabled: two approved branch IDs are required');
    return null;
  }
  const hour = Number(env.RELIAVOLT_REPORT_HOUR_UTC || 20);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    console.warn('Reliavolt reporting disabled: invalid report hour');
    return null;
  }
  const now = deps.now || (() => new Date());
  const build = deps.build || buildReport;
  const send = deps.send || sendReport;
  let latest = null, running = false, pending = null;
  async function tick() {
    const time = now(), date = time.toISOString().slice(0,10);
    if (running || latest === date || time.getUTCHours() < hour) return;
    running = true;
    try {
      if (!pending || pending.date !== date) pending = await build(pool, date, 5, shopIds);
      await send(pending, { to, from, apiKey });
      latest = date; pending = null;
      console.info('Reliavolt management report accepted for ' + date);
    } catch (err) {
      // Do not log report contents, addresses, provider response bodies or credentials.
      console.warn('Reliavolt management report pending; will retry');
    } finally { running = false; }
  }
  if (deps.manual) return tick;
  const timer = setInterval(tick, 5 * 60 * 1000);
  timer.unref();
  void tick();
  return timer;
}

module.exports = { buildReport, reportText, sendReport, startDailyManagementReport, BRANCH_SQL, PRODUCT_SQL, parseShopIds };
