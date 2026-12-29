'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildReport, sendReport, startDailyManagementReport, BRANCH_SQL, PRODUCT_SQL, parseShopIds } = require('../src/services/dailyManagementReport');

test('aggregation uses a read-only snapshot and returns numeric fields', async () => {
  const calls = [];
  let released = false;
  const client = { release() { released = true; }, async query(sql, params) {
    calls.push([sql, params]);
    if (sql === BRANCH_SQL) return { rows: [{ branch:'Bo', sales:'123.45', debt_repayments:'12', invoices:'2', new_credit:'15', initial_collections:'108.45' }, {branch:'Freetown'}] };
    if (sql === PRODUCT_SQL) return { rows: [{ branch:'Bo', product:'Speaker', kind:'low_stock', quantity: '1', units_30d:'7' }] };
    return {};
  }};
  const result = await buildReport({ connect: async () => client }, '2026-12-28', 5, [7,9]);
  assert.equal(calls[0][0], 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.equal(calls.at(-1)[0], 'COMMIT');
  assert.deepEqual(calls[2][1], ['2026-12-28', 5, [7,9]]);
  assert.equal(result.branches[0].sales, 123.45);
  assert.equal(result.products[0].units_30d, 7);
  assert.equal(released, true);
});

test('disabled without an explicit recipient; no database access', () => {
  assert.equal(startDailyManagementReport(null, {}, {manual:true}), null);
  assert.equal(startDailyManagementReport(null, {RELIAVOLT_REPORT_TO:'a@b.test,c@d.test',RESEND_API_KEY:'x',RESEND_FROM:'x'}, {manual:true}), null);
});

test('scheduled report waits for configured hour, retries same snapshot, sends once', async () => {
  let time = new Date('2026-12-28T19:55:00Z'), builds=0, sends=0;
  const tick = startDailyManagementReport({}, {RELIAVOLT_REPORT_TO:'a@b.test',RESEND_FROM:'test',RESEND_API_KEY:'test',RELIAVOLT_REPORT_SHOP_IDS:'7,9'}, {
    manual: true, now: () => time, build: async (_,date,threshold,ids) => {assert.deepEqual(ids,[7,9]);builds++;return {date};},
    send: async () => {if (++sends === 1) throw new Error('temporary');}
  });
  await tick(); assert.equal(sends,0);
  time = new Date('2026-12-28T20:00:00Z');
  await tick(); await tick(); await tick();
  assert.equal(builds,1); assert.equal(sends,2);
  time = new Date('2026-12-29T20:00:00Z'); await tick(); assert.equal(sends,3); assert.equal(builds,2);
});

test('sent report uses explicit recipient and day-specific idempotency; HTML escaped', async () => {
  await sendReport({date:'2026-12-28',products:[{product:'<script>'}]},{to:'a@b.test',from:'test',apiKey:'test',fetchFn:async (url,opts)=>{
    assert.equal(url, 'https://api.resend.com/emails');
    assert.equal(opts.headers['Idempotency-Key'], 'reliavolt-management-2026-12-28');
    const payload=JSON.parse(opts.body);
    assert.equal(payload.to,'a@b.test'); assert.match(payload.html,/&lt;script&gt;/);
    assert.ok(!payload.html.includes('<script>'));
    return {ok:true};
  }});
});

test('two distinct explicit branch IDs are mandatory; missing IDs do not connect', async () => {
  for (const input of ['', '7', '7,7', '7,9,10', '7,NULL', '7,1e3', '-1,9', '7,2147483648']) assert.equal(parseShopIds(input), null);
  assert.deepEqual(parseShopIds(' 7, 9 '), [7,9]);
  assert.equal(startDailyManagementReport(null, {RELIAVOLT_REPORT_TO:'a@b.test',RESEND_API_KEY:'x',RESEND_FROM:'x'}, {manual:true}), null);
  await assert.rejects(() => buildReport({connect(){throw new Error('should not connect');}}, '2026-12-28'), /Two approved branch IDs/);
});

test('an invalid or inactive branch fails closed before building the product report', async () => {
  const calls = [];
  const client = { release(){}, async query(sql) {
    calls.push(sql);
    return {rows: sql === BRANCH_SQL ? [{branch:'Bo'}] : []};
  }};
  await assert.rejects(() => buildReport({connect:async()=>client}, '2026-12-28', 5, [7,9]), /missing or inactive/);
  assert.equal(calls.includes(PRODUCT_SQL), false);
  assert.equal(calls.at(-1), 'ROLLBACK');
});
