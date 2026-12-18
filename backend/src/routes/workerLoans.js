const router = require('express').Router();
const pool = require('../db/pool');
const { verifyToken, requireRole } = require('../middleware/auth');
const { netCommission } = require('../services/commissionEarnings');
const { periodOf, periodRange } = require('../services/commissionPeriod');

router.use(verifyToken);

// Self-service reads never accept a worker ID from the browser.
router.get('/mine', async (req, res, next) => {
    try {
        const { rows } = await pool.query(`
            SELECT l.id,l.amount,l.issued_on::text,l.due_on::text,
                   l.amount - COALESCE(SUM(r.amount),0) AS balance,
                   COALESCE(json_agg(json_build_object(
                       'id', r.id, 'amount', r.amount::text, 'date', r.paid_on::text, 'method', r.method
                   ) ORDER BY r.id DESC) FILTER (WHERE r.id IS NOT NULL), '[]') AS payments
            FROM worker_loans l LEFT JOIN worker_repayments r ON r.loan_id=l.id
            WHERE l.user_id=$1 GROUP BY l.id ORDER BY l.id DESC`, [req.user.id]);
        res.set('Cache-Control','no-store').json(rows);
    } catch (err) { next(err); }
});

router.use(requireRole('Admin'));

router.get('/', async (req, res, next) => {
    try {
        const workers = await pool.query("SELECT id,name,username FROM users WHERE status='Active' ORDER BY name");
        const loans = await pool.query(`
            SELECT l.id,l.user_id,u.name,u.username,l.amount,l.issued_on::text,l.due_on::text,
                   l.amount - COALESCE(SUM(r.amount),0) AS balance
            FROM worker_loans l JOIN users u ON u.id=l.user_id
            LEFT JOIN worker_repayments r ON r.loan_id=l.id
            GROUP BY l.id,u.id ORDER BY l.id DESC`);
        const payments = await pool.query(`
            SELECT r.loan_id,r.amount,r.paid_on::text,r.method,u.name AS recorder
            FROM worker_repayments r JOIN users u ON u.id=r.recorded_by ORDER BY r.id DESC`);
        res.json({ workers: workers.rows, loans: loans.rows, payments: payments.rows });
    } catch (err) { next(err); }
});

function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return false;
    const date = new Date(value);
    return value >= '1000-01-01' && Number.isFinite(+date) && date.toISOString().startsWith(value);
}

function reject(message) {
    throw Object.assign(new Error(message), { status: 400 });
}

async function record(req, res, next) {
    const { amount, date, due, method, userId } = req.body;
    const loanId = req.params.id;
    let db;
    try {
        if (!/^[1-9]\d{0,9}$/.test(String(loanId || userId)) || Number(loanId || userId) > 2147483647 ||
            (!loanId && !Number.isInteger(userId))) reject('Choose a worker or loan.');
        if (!['string','number'].includes(typeof amount) || !/^\d{1,12}(\.\d{1,2})?$/.test(amount) ||
            Number(amount) <= 0) reject('Enter a positive amount with up to two decimal places.');
        if (!validDate(date) || date > new Date().toISOString().slice(0,10)) reject('Enter a valid date through today.');
        if (!loanId && due && (!validDate(due) || due < date)) reject('Check the planned repayment date.');
        if (loanId && !['Commission','Cash','Mobile money','Bank transfer'].includes(method)) reject('Choose a payment method.');

        db = await pool.connect();
        await db.query('BEGIN');
        if (!loanId) {
            const result = await db.query(`INSERT INTO worker_loans(user_id,amount,issued_on,due_on,recorded_by)
                SELECT id,$2,$3,$4,$5 FROM users WHERE id=$1 AND status='Active' RETURNING id`,
                [userId, amount, date, due || null, req.user.id]);
            if (!result.rowCount) reject('Choose an active worker.');
        } else {
            // Serialize repayments and settlement confirmations for this worker.
            const { rows: [loan] } = await db.query(`SELECT l.user_id,l.issued_on::text
                FROM worker_loans l JOIN users u ON u.id=l.user_id WHERE l.id=$1 FOR UPDATE OF u`, [loanId]);
            if (!loan || date < loan.issued_on) reject('Check the loan and repayment date.');
            const balance = await db.query(`SELECT 1 FROM worker_loans WHERE id=$1 AND amount >=
                $2::numeric + (SELECT COALESCE(SUM(amount),0) FROM worker_repayments WHERE loan_id=$1)`, [loanId,amount]);
            if (!balance.rowCount) reject('Payment exceeds the remaining loan balance.');
            if (method === 'Commission') {
                const { year, month } = periodOf(new Date(date + 'T12:00:00'));
                const { start, end } = periodRange(year, month);
                const settled = await db.query(`SELECT 1 FROM commission_settlements
                    WHERE user_id=$1 AND year=$2 AND month=$3
                    AND (admin_confirmed_at IS NOT NULL OR staff_confirmed_at IS NOT NULL)`, [loan.user_id,year,month]);
                if (settled.rowCount) reject('Commission for this period has already been confirmed.');
                const available = await db.query(`SELECT COALESCE(SUM(earned_commission),0) AS remaining
                    FROM ${netCommission} earnings WHERE commission_user_id=$1
                    AND commission_date >= $2::date AND commission_date < $3::date`, [loan.user_id,start,end]);
                const remaining = available.rows[0].remaining;
                if (Number(remaining) < Number(amount)) reject('Available commission for this period is ' + remaining + '.');
            }
            await db.query(`INSERT INTO worker_repayments(loan_id,amount,paid_on,method,recorded_by)
                VALUES ($1,$2,$3,$4,$5)`, [loanId,amount,date,method,req.user.id]);
        }
        await db.query('COMMIT');
        res.status(201).json({ saved: true });
    } catch (err) {
        if (db) await db.query('ROLLBACK');
        if (err.status === 400) return res.status(400).json({ error: err.message });
        next(err);
    } finally { db?.release(); }
}

router.post('/', record);
router.post('/:id/repayments', record);
module.exports = router;
