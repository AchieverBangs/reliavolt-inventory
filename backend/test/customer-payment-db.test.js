const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
test('credit payments persist, allocate oldest first and reject overpayment',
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
        await client.query(`
            CREATE TEMP TABLE customers(id int,name text,shop_id int,credit_balance numeric(14,2));
            CREATE TEMP TABLE sales(id int,customer_id int,sale_date date,credit_amount numeric,credit_amount_paid numeric);
            CREATE TEMP TABLE credit_payments(id serial,customer_id int,amount numeric,note text,shop_id int,user_id int,paid_at timestamp);
            CREATE TEMP TABLE credit_payment_allocations(payment_id int,sale_id int,amount numeric);
            CREATE TEMP TABLE activity_log(user_id int,username text,name text,role text,action text,entity_type text,entity_id int,description text);
            INSERT INTO customers VALUES(1,'Test',1,50);
            INSERT INTO sales VALUES(1,1,'2025-01-01',10,0),(2,1,'2025-01-02',40,0);
        `);
        const pool = require('../src/db/pool');
        const request = require('supertest');
        const jwt = require('jsonwebtoken');
        process.env.JWT_SECRET='local-payment-test';
        const app = require('express')();
        app.use(require('express').json(),require('../src/routes/customers'));
        const {connect,query}=pool;
        pool.query=client.query.bind(client);
        pool.connect=async()=>({query:pool.query,release(){}});
        try {
            const pay=amount=>request(app).post('/1/credit-payments')
                .set('Authorization','Bearer '+jwt.sign({id:7,role:'Cashier',shopId:1},process.env.JWT_SECRET))
                .send({amount,paid_date:'2025-01-03'});
            const saved=await pay(12.50).expect(201);
            assert.equal(saved.body.newBalance,37.5);
            await pay(40).expect(400);
            assert.equal((await client.query('SELECT credit_balance FROM customers')).rows[0].credit_balance,'37.50');
            assert.deepEqual((await client.query('SELECT amount FROM credit_payment_allocations ORDER BY sale_id')).rows.map(r=>Number(r.amount)),[10,2.5]);
            await pay(37.50).expect(201);
            assert.equal((await client.query('SELECT credit_balance FROM customers')).rows[0].credit_balance,'0.00');
        } finally { pool.connect=connect; pool.query=query; }
    } finally { await client.end(); }
});
