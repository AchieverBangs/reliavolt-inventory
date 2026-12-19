const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { commissionEarnings } = require('../src/services/commissionEarnings');
const { periodExpr } = require('../src/services/commissionPeriod');

test('repayments earn commission in their own periods, retroactively and without duplication',
    { skip: process.env.COMMISSION_DB_TEST !== '1' }, async () => {
    require('dotenv').config({ path: path.join(__dirname, '../.env') });
    const { Client } = require('pg');
    const host = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL).hostname : process.env.DB_HOST || 'localhost';
    assert.ok(['localhost', '127.0.0.1', '::1'].includes(host), 'Use local PostgreSQL only');
    const client = new Client(process.env.DATABASE_URL ? { connectionString: process.env.DATABASE_URL } : {
        host, port: Number(process.env.DB_PORT || 5432), database: process.env.DB_NAME || 'reliavolt_db',
        user: process.env.DB_USER || 'postgres', password: process.env.DB_PASSWORD, connectionTimeoutMillis: 3000
    });
    await client.connect();
    try {
        await client.query('BEGIN');
        await client.query(`CREATE TEMP TABLE sales (
            id INT, commission_user_id INT, commission_date TIMESTAMP,
            total NUMERIC, credit_amount NUMERIC, credit_amount_paid NUMERIC, commission NUMERIC,
            earned_commission NUMERIC(14,2) GENERATED ALWAYS AS
              (commission * LEAST(1, (total-credit_amount+credit_amount_paid)/NULLIF(total,0))) STORED
        );
        CREATE TEMP TABLE credit_payments (id INT, paid_at TIMESTAMP);
        CREATE TEMP TABLE credit_payment_allocations (id INT, sale_id INT, payment_id INT, amount NUMERIC);
        INSERT INTO sales VALUES (1,7,'2026-08-10',100,80,60,10), (2,8,'2026-09-02',3,3,3,1),
          (3,7,'2026-10-20',100,0,0,10);
        INSERT INTO credit_payments VALUES (1,'2026-09-20'),(2,'2026-10-20'),
          (3,'2026-09-10'),(4,'2026-10-14'),(5,'2026-10-15');
        INSERT INTO credit_payment_allocations VALUES (1,1,1,20),(2,1,2,40),
          (3,2,3,1),(4,2,4,1),(5,2,5,1);`);
        const earnings = () => client.query(`SELECT id, EXTRACT(MONTH FROM ${periodExpr('commission_date')})::int AS month,
            SUM(earned_commission)::text AS total FROM ${commissionEarnings} e GROUP BY 1,2 ORDER BY 1,2`);
        assert.deepEqual((await earnings()).rows, [
            {id:1,month:8,total:'2.00'}, {id:1,month:9,total:'2.00'}, {id:1,month:10,total:'4.00'},
            {id:2,month:9,total:'0.67'}, {id:2,month:10,total:'0.33'}, {id:3,month:10,total:'10.00'}
        ]);
        const totals = await client.query(`SELECT e.commission_user_id, SUM(e.earned_commission)::text AS total
            FROM ${commissionEarnings} e GROUP BY 1 ORDER BY 1`);
        assert.deepEqual(totals.rows,[{commission_user_id:7,total:'18.00'},{commission_user_id:8,total:'1.00'}]);
        await client.query(`CREATE TEMP TABLE users (id INT PRIMARY KEY, name TEXT, username TEXT, role TEXT);
            INSERT INTO users VALUES (7,'Seller','seller','Cashier'),(8,'Other','other','Cashier');
            CREATE TEMP TABLE commission_settlements (id INT, user_id INT, year INT, month INT,
                total_commission NUMERIC, staff_confirmed_at TIMESTAMP, admin_confirmed_at TIMESTAMP);`);
        const pool = require('../src/db/pool');
        await client.query("ALTER TABLE users ADD COLUMN status TEXT DEFAULT 'Active', ADD COLUMN can_write BOOLEAN DEFAULT true");
        const ddl = require('fs').readFileSync(path.join(__dirname,'../schema.sql'),'utf8')
            .split('-- Worker loans')[1].split('CREATE INDEX')[0];
        const tempDDL = ddl.replaceAll('CREATE TABLE IF NOT EXISTS','CREATE TEMP TABLE IF NOT EXISTS');
        // Upgrade the previous method constraint, then repeat the startup migration.
        await client.query(tempDDL.split('ALTER TABLE worker_repayments ADD COLUMN IF NOT EXISTS remarks')[0]
            .replace('method TEXT NOT NULL,', "method TEXT NOT NULL CHECK (method IN ('Commission','Cash','Mobile money','Bank transfer')),"));
        await client.query(tempDDL);
        await client.query(tempDDL);
        const originalQuery = pool.query;
        const originalConnect = pool.connect;
        pool.connect = async () => ({
            query: (sql, values) => client.query(({
                BEGIN: 'SAVEPOINT repayment', COMMIT: 'RELEASE SAVEPOINT repayment',
                ROLLBACK: 'ROLLBACK TO SAVEPOINT repayment'
            })[sql] || sql, values),
            release() {}
        });
        const request = require('supertest');
        const jwt = require('jsonwebtoken');
        process.env.JWT_SECRET = 'commission-regression-test';
        const app = require('../src/app');
        pool.query = (...args) => client.query(...args);
        const auth = role => 'Bearer ' + jwt.sign({id:7,role,shopId:1},process.env.JWT_SECRET);
        try {
            for (const [month,total] of [[9,'2.00'],[10,'14.00']]) {
                const response = await request(app).get(`/api/sales/commission/summary?year=2026&month=${month}`)
                    .set('Authorization',auth('Cashier'));
                assert.equal(response.status,200);
                assert.equal(response.body.mine.selected,total);
                assert.equal(response.body.byStaff,undefined);
            }
            const admin = await request(app).get('/api/sales/commission/summary?year=2026&month=9')
                .set('Authorization',auth('Admin'));
            assert.equal(admin.status,200);
            assert.deepEqual(admin.body.byStaff.map(s=>[s.user_id,s.selected]),[[8,'0.67'],[7,'2.00']]);
            assert.equal((await request(app).get('/api/commission/pending-admin')
                .set('Authorization',auth('Cashier'))).status,403);
            assert.equal((await request(app).get('/api/sales/commission/summary')
                .set('Authorization',auth('Stock Manager'))).status,403);
            const url = '/api/worker-loans';
            for (const role of ['Cashier','Manager','Stock Manager','Delivery Person']) {
                await request(app).get(url).set('Authorization',auth(role)).expect(403);
                await request(app).post(url).set('Authorization',auth(role)).send({}).expect(403);
            }
            const post = (path,body) => request(app).post(url+path).set('Authorization',auth('Admin')).send(body);
            await post('',{userId:7,amount:'30',date:'2026-10-15'}).expect(201);
            const pay = (amount,method='Commission') => post('/1/repayments',{date:'2026-10-21',amount,method});
            const preview = (role='Admin') => request(app).get(url+'/1/commission?date=2026-10-21')
                .set('Authorization',auth(role));
            await preview('Cashier').expect(403);
            const before = await preview().expect(200);
            assert.equal(before.body.start,'2026-10-15');
            assert.equal(before.body.remaining,'14.00');
            await pay('5.00').expect(201);
            assert.equal((await preview().expect(200)).body.remaining,'9.00');
            await pay(10).expect(400);
            await pay(6,'Cash').expect(201);
            await pay(20,'Cash').expect(400);
            const ledger = await request(app).get(url).set('Authorization',auth('Admin')).expect(200);
            assert.equal(ledger.body.loans[0].balance,'19.00');
            await request(app).get(url+'/mine').expect(401);
            const personal = await request(app).get(url+'/mine?userId=8')
                .set('Authorization',auth('Cashier')).expect(200);
            assert.equal(personal.body[0].balance,'19.00');
            assert.deepEqual(personal.body[0].payments.map(p => p.method),['Cash','Commission']);
            const other = await request(app).get(url+'/mine?userId=7')
                .set('Authorization','Bearer '+jwt.sign({id:8,role:'Cashier'},process.env.JWT_SECRET)).expect(200);
            assert.deepEqual(other.body,[]);
            const net = await request(app).get('/api/sales/commission/summary?year=2026&month=10')
                .set('Authorization',auth('Cashier')).expect(200);
            assert.equal(net.body.mine.selected,'9.00');
            await client.query('INSERT INTO commission_settlements(user_id,year,month,admin_confirmed_at) VALUES(7,2026,10,NOW())');
            await pay(1).expect(400);
            const locked = (await preview().expect(200)).body;
            assert.equal(locked.confirmed,true);
            assert.equal(locked.earlier[0].remaining,'2.00');
            const earlierPayment = commissionStart => post('/1/repayments',{
                date:'2026-10-21',amount:'2.00',method:'Commission',commissionStart
            });
            await earlierPayment('2026-11-15').expect(400);
            await earlierPayment('2026-09-01').expect(201);
            await earlierPayment('2026-09-01').expect(400);
            const updated = (await request(app).get(url).set('Authorization',auth('Admin')).expect(200)).body;
            assert.equal(updated.payments[0].paid_on,'2026-10-21');
            assert.equal(updated.payments[0].commission_on,'2026-10-14');
            assert.equal(updated.loans[0].balance,'17.00');
            assert.ok(!(await preview()).body.earlier.some(p=>p.start==='2026-09-01'));
            await client.query("UPDATE commission_settlements SET admin_confirmed_at=NULL,staff_confirmed_at='2026-11-16',total_commission=9 WHERE user_id=7 AND month=10");
            // A later backdated sale changes live earnings without changing the receipt.
            await client.query("INSERT INTO sales VALUES (4,7,'2026-10-23',100,0,0,2)");
            const correction = received => post('/1/repayments',{
                date:'2026-11-16',amount:'3.00',method:'Commission',commissionStart:'2026-10-15',received
            });
            const periods = await request(app).get(url+'/1/commission?date=2026-11-16').set('Authorization',auth('Admin')).expect(200);
            assert.ok(periods.body.earlier.some(p=>p.start==='2026-10-15' && p.staffConfirmed && Number(p.snapshot)===9 && Number(p.remaining)===11));
            await correction(undefined).expect(400);
            await correction('8.00').expect(400);
            await correction('6.00').expect(201);
            await correction('6.00').expect(400);
            await correction('3.00').expect(400);
            const settlement = (await client.query('SELECT total_commission,staff_confirmed_at::date::text AS recorded FROM commission_settlements WHERE user_id=7 AND month=10')).rows[0];
            assert.equal(Number(settlement.total_commission),6);
            assert.equal(settlement.recorded,'2026-11-16');
            const corrected = await request(app).get(url).set('Authorization',auth('Admin')).expect(200);
            assert.equal(corrected.body.loans[0].balance,'14.00');
            assert.equal(corrected.body.payments[0].commission_received,'6.00');
            assert.equal((await preview()).body.remaining,'8.00');
            const manual = {date:'2026-11-17',amount:'4.00',method:'Already Deducted from Commission',remarks:'November payout'};
            const path = '/1/repayments';
            await post(path,manual).expect(400);
            manual.withheld = true;
            await request(app).post(url+path).set('Authorization',auth('Cashier')).send(manual).expect(403);
            await post(path,{...manual,amount:'15.00'}).expect(400);
            await post(path,{...manual,date:'2026-11-16',amount:'3.00'}).expect(400);
            await post(path,manual).expect(201);
            await post(path,manual).expect(400);
            const history = (await request(app).get(url).set('Authorization',auth('Admin')).expect(200)).body;
            assert.equal(history.loans[0].balance,'10.00');
            assert.equal(history.payments[0].remarks,'November payout');
            assert.equal(history.payments[0].method,manual.method);
            assert.equal((await preview()).body.remaining,'8.00');
            assert.equal((await request(app).get(url+'/1/commission?date=2026-11-17').set('Authorization',auth('Admin'))).body.remaining,'0');
            assert.deepEqual((await client.query('SELECT total_commission,staff_confirmed_at::date::text AS recorded FROM commission_settlements WHERE user_id=7 AND month=10')).rows[0],settlement);
        } finally { pool.query = originalQuery; pool.connect = originalConnect; }
        // Reversing a repayment removes its slice and reduces the lifetime total.
        await client.query(`DELETE FROM credit_payment_allocations WHERE payment_id=2;
            DELETE FROM credit_payments WHERE id=2; UPDATE sales SET credit_amount_paid=20 WHERE id=1;`);
        assert.deepEqual((await earnings()).rows.filter(r=>r.id===1),[
            {id:1,month:8,total:'2.00'},{id:1,month:9,total:'2.00'}
        ]);
    } finally {
        await client.query('ROLLBACK');
        await client.end();
    }
});
