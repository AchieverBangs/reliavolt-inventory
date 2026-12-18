// Offline assessment probes. Uses the real app with a mocked database; no network/database credentials.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const root = path.resolve(__dirname, '..');
const req = createRequire(path.join(root, 'backend/package.json'));
process.env.JWT_SECRET = 'offline-assessment-only';
const pool = req('./src/db/pool');
const request = req('supertest');
const jwt = req('jsonwebtoken');
let calls = [];
pool.query = async (sql, values = []) => {
  calls.push({ sql, values });
  if (sql.includes('SELECT * FROM products')) return { rows: [{ id: 1, name: 'Fixture', quantity: 10, shop_id: 1, selling_price: '20', cost_price: '10', commission: '1' }] };
  if (sql.includes('SELECT COUNT(*)')) return { rows: [{ count: '0' }] };
  if (sql.includes('INSERT INTO sales')) return { rows: [{ id: 1, receipt_no: values[0], qty: values[5], total: values[8], sale_date: values[15] }] };
  if (sql.includes('SELECT receipt_no')) return { rows: [{ receipt_no: 'RV-2001' }] };
  if (sql.includes('DELETE FROM sales')) return { rows: [], rowCount: 1 };
  return { rows: [], rowCount: 1 };
};
pool.connect = async () => ({ query: pool.query, release() {} });
const app = req('./src/app');
const token = jwt.sign({ id: 1, role: 'Admin', shopId: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
async function main() {
  let response = await request(app).post('/api/sales').set('Authorization', `Bearer ${token}`).send({ product_id: 1, qty: -2 });
  assert.equal(response.status, 201);
  assert.equal(response.body.total, -40);
  assert.equal(calls.find(c => c.sql.includes("VALUES ($1, 'sale'")).values[2], 12);
  console.log('CONFIRMED (mock DB): negative sale accepted; stock balance 10 -> 12, total -40.');
  calls = [];
  response = await request(app).delete('/api/sales/1').set('Authorization', `Bearer ${token}`);
  assert.equal(response.status, 200);
  assert(!calls.some(c => /UPDATE products|INSERT INTO stock_movements/.test(c.sql)));
  console.log('CONFIRMED (mock DB): sale deletion issues no stock reversal.');
  calls = [];
  response = await request(app).post('/api/sales').set('Authorization', `Bearer ${token}`).send({ product_id: 1, qty: 1, sale_date: '2025-02-31' });
  assert.equal(response.status, 201);
  assert.equal(new Date(response.body.sale_date).getMonth(), 2);
  console.log('CONFIRMED (mock DB): February 31 accepted and normalized into March.');
  calls = [];
  response = await request(app).get('/api/products').set('Authorization', `Bearer ${token}`);
  assert.equal(response.status, 200);
  assert(!calls.some(c => /FROM users/.test(c.sql)));
  console.log('CONFIRMED (mock DB): protected request does not check current user status/role.');
  const elements = [];
  const container = { appendChild(el) { elements.push(el); } };
  const context = { document: { addEventListener() {}, getElementById() { return container; }, createElement() { return {}; } }, setTimeout() {} };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(root, 'Reliavolt-Inventory-Frontend/js/app.js'), 'utf8'), context);
  context.showToast('<img src=x onerror="void(0)">');
  assert(elements[0].innerHTML.includes('<img src=x onerror='));
  console.log('CONFIRMED (DOM stub): toast message inserted as unescaped HTML; browser execution not tested.');
  let invalid = false;
  try { JSON.parse(fs.readFileSync(path.join(root, 'frontend/package.json'), 'utf8')); } catch { invalid = true; }
  assert(invalid);
  console.log('CONFIRMED: frontend/package.json is invalid JSON.');
  let checked = 0;
  const missing = [];
  for (const dir of [root, path.join(root, 'Reliavolt-Inventory-Frontend')]) {
    for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.html'))) {
      const html = fs.readFileSync(path.join(dir, file), 'utf8');
      for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
        const url = match[1].split(/[?#]/)[0];
        if (!url || /^(?:https?:|data:|mailto:|tel:|javascript:|\/)/.test(url)) continue;
        checked++;
        if (!fs.existsSync(path.resolve(dir, url))) missing.push(path.relative(root, path.join(dir, file)) + ' -> ' + url);
      }
    }
  }
  console.log(JSON.stringify({ localReferencesChecked: checked, missingReferences: missing }, null, 2));
  await pool.end();
}
main().catch(error => { console.error(error); process.exitCode = 1; });
