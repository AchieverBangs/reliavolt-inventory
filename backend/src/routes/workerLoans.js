const router = require('express').Router();
const pool = require('../db/pool');
const { verifyToken, requireRole } = require('../middleware/auth');
const { netCommission } = require('../services/commissionEarnings');
const { periodOf, periodRange, periodExpr } = require('../services/commissionPeriod');

router.use(verifyToken);

// Self-service reads never accept a worker ID from the browser.
router.get('/mine', async (req, res, next) => {
    try {
        const { rows } = await pool.query(`
            SELECT l.id,l.amount,l.issued_on::text,l.due_on::text,
                   l.amount - COALESCE(SUM(r.amount),0) AS balance,
                   COALESCE(json_agg(json_build_object(
                       'id', r.id, 'amount', r.amount::text, 'date', r.paid_on::text, 'method', r.method, 'commission_on', r.commission_on::text, 'received', r.commission_received::text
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
            SELECT r.loan_id,r.amount,r.paid_on::text,r.commission_on::text,r.commission_received,r.method,r.remarks,u.name AS recorder
            FROM worker_repayments r JOIN users u ON u.id=r.recorded_by ORDER BY r.id DESC`);
        res.json({ workers: workers.rows, loans: loans.rows, payments: payments.rows });
    } catch (err) { next(err); }
});

function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return false;
    const date = new Date(value);
    return value >= '1000-01-01' && Number.isFinite(+date) && date.toISOString().startsWith(value);
}

// Always repeat this check inside the locked repayment transaction.
async function commissionBalance(db, userId, date) {
    const { year, month } = periodOf(new Date(date + 'T12:00:00'));
    const { start, end } = periodRange(year, month);
    const settled = await db.query(`SELECT staff_confirmed_at, total_commission FROM commission_settlements
        WHERE user_id=$1 AND year=$2 AND month=$3
        AND (admin_confirmed_at IS NOT NULL OR staff_confirmed_at IS NOT NULL)`, [userId,year,month]);

    const available = await db.query(`SELECT COALESCE(SUM(earned_commission),0) AS remaining
        FROM ${netCommission} earnings WHERE commission_user_id=$1
        AND commission_date >= $2::date AND commission_date < $3::date`, [userId,start,end]);
    const remaining = available.rows[0].remaining;
    return { start, end, confirmed: !!settled.rowCount, staffConfirmed: !!settled.rows[0]?.staff_confirmed_at, snapshot: settled.rows[0]?.total_commission, remaining };
}

router.get('/:id/commission', async (req, res, next) => {
    const { date } = req.query;
    if (!validDate(date) || !/^[1-9]\d{0,9}$/.test(req.params.id) || Number(req.params.id) > 2147483647)
        return res.status(400).json({ error: 'Choose a valid loan and payment date.' });
    try {
        const { rows: [loan] } = await pool.query('SELECT user_id FROM worker_loans WHERE id=$1', [req.params.id]);
        if (!loan) return res.status(404).json({ error: 'Loan not found.' });
        const current = await commissionBalance(pool, loan.user_id, date);
        const { rows } = await pool.query(`
            WITH totals AS (
                SELECT EXTRACT(YEAR FROM ${periodExpr('commission_date')})::int AS year,
                       EXTRACT(MONTH FROM ${periodExpr('commission_date')})::int AS month,
                       SUM(earned_commission) AS remaining
                FROM ${netCommission} earnings
                WHERE commission_user_id=$1 AND commission_date < $2::date
                GROUP BY 1,2 HAVING SUM(earned_commission)>0
            )
            SELECT t.*, cs.total_commission AS snapshot, cs.staff_confirmed_at IS NOT NULL AS "staffConfirmed" FROM totals t LEFT JOIN commission_settlements cs
                ON cs.user_id=$1 AND cs.year=t.year AND cs.month=t.month
            WHERE cs.admin_confirmed_at IS NULL OR cs.staff_confirmed_at IS NOT NULL
            ORDER BY t.year DESC,t.month DESC`, [loan.user_id,current.start]);
        const earlier = rows.map(row => ({ ...periodRange(row.year,row.month), remaining:row.remaining, snapshot:row.snapshot, confirmed:row.staffConfirmed, staffConfirmed:row.staffConfirmed }));
        res.set('Cache-Control','no-store').json({ ...current, earlier });
    } catch (err) { next(err); }
});

function reject(message) {
    throw Object.assign(new Error(message), { status: 400 });
}

const alreadyDeducted = 'Already Deducted from Commission';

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
        if (loanId && !['Commission','Cash','Mobile money','Bank transfer',alreadyDeducted].includes(method)) reject('Choose a payment method.');

        const remarks = req.body.remarks;
        if (remarks != null && (typeof remarks !== 'string' || remarks.length > 500))
            reject('Remarks must be at most 500 characters.');
        if (loanId && method === alreadyDeducted && req.body.withheld !== true)
            reject('Confirm that this deduction already happened and has not been recorded.');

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
            // The worker lock serializes duplicate checks, including after a lost response.
            if (method === alreadyDeducted) {
                const duplicate = await db.query(`SELECT 1 FROM worker_repayments
                    WHERE loan_id=$1 AND paid_on=$2 AND amount=$3 AND method IN ('Commission',$4)`,
                    [loanId,date,amount,alreadyDeducted]);
                if (duplicate.rowCount) reject('A matching deduction already exists. Check repayment history.');
            }
            let commissionOn = null;
            let received = null;
            if (method === 'Commission') {
                const selected = req.body.commissionStart;
                if (selected && (!validDate(selected) || selected > date)) reject('Invalid commission period.');
                const { confirmed, staffConfirmed, snapshot, remaining, start, end } = await commissionBalance(db, loan.user_id, selected || date);
                if (selected && selected !== start) reject('Choose a valid commission period.');
                if (end <= date) commissionOn = new Date(Date.parse(end) - 86400000).toISOString().slice(0,10);
                if (confirmed) {
                    received = req.body.received;
                    if (!staffConfirmed || !selected || typeof received !== 'string' ||
                        !/^\d{1,12}(\.\d{1,2})?$/.test(received))
                        reject('This period is confirmed. Only a previously withheld deduction can be recorded with the actual amount received.');
                    const { year, month } = periodOf(new Date(start + 'T12:00:00'));
                    // Later sale edits can change live earnings. The historical payment must
                    // reconcile against the receipt while the live balance still covers the deduction.
                    const cents = value => Math.round(Number(value) * 100);
                    const expected = cents(snapshot) - cents(amount);
                    if (expected < 0) reject('The deduction exceeds the confirmed commission of ' + snapshot + '.');
                    if (expected !== cents(received))
                        reject('The confirmed commission was ' + snapshot + '. This deduction leaves ' +
                            (expected / 100).toFixed(2) + '. Verify the actual payment and deduction before saving.');
                    const corrected = await db.query(`UPDATE commission_settlements
                        SET total_commission=$4::numeric
                        WHERE user_id=$1 AND year=$2 AND month=$3 AND staff_confirmed_at IS NOT NULL
                          AND total_commission=$5::numeric AND total_commission=$4::numeric+$6::numeric
                          AND NOT EXISTS (
                              SELECT 1 FROM worker_repayments r JOIN worker_loans l ON l.id=r.loan_id
                              WHERE l.user_id=$1 AND r.commission_received IS NOT NULL
                                AND COALESCE(r.commission_on,r.paid_on) >= $7::date
                                AND COALESCE(r.commission_on,r.paid_on) < $8::date
                          )`, [loan.user_id,year,month,received,snapshot,amount,start,end]);
                    if (!corrected.rowCount) reject('This period was already corrected or the confirmation changed. Refresh and check repayment history before retrying.');
                } else if (req.body.received != null) reject('Commission status changed. Refresh before saving.');
                if (Number(remaining) < Number(amount)) reject('Available commission for this period is ' + remaining + '.');
            }
            await db.query(`INSERT INTO worker_repayments(loan_id,amount,paid_on,method,recorded_by,commission_on,commission_received,remarks)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [loanId,amount,date,method,req.user.id,commissionOn,received,remarks?.trim() || null]);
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
