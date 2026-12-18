document.addEventListener('DOMContentLoaded', () => {
    if (!isAdmin()) return location.replace('dashboard.html');
    const el = id => document.getElementById(id);
    const url = '/api/worker-loans';
    const today = new Date().toISOString().slice(0, 10);
    const status = el('loanStatus');
    const issue = el('issueLoan');
    const repay = el('payLoan');
    const workerName = w => w.name + ' (@' + w.username + ')';
    let loans = new Map();
    for (const id of ['issued','paid']) el(id).value = el(id).max = today;
    el('issued').onchange = () => { el('due').min = el('issued').value; };
    el('issued').onchange();
    el('method').onchange = () => { el('commissionHint').hidden = el('method').value !== 'Commission'; };
    el('loan').onchange = () => {
        const loan = loans.get(Number(el('loan').value));
        el('payment').max = loan?.balance || '0';
        el('paid').min = loan?.issued_on || '';
    };

    function table(id, rows, columns) {
        const body = el(id);
        body.replaceChildren();
        if (!rows.length) {
            const cell = body.insertRow().insertCell();
            cell.colSpan = columns;
            cell.textContent = 'No records yet.';
        }
        for (const values of rows) {
            const row = body.insertRow();
            for (const value of values) row.insertCell().textContent = value;
        }
    }

    function render(data) {
        loans = new Map(data.loans.map(l => [l.id, l]));
        const open = data.loans.filter(l => Number(l.balance) > 0);
        el('worker').replaceChildren(new Option('Choose worker',''),
            ...data.workers.map(w => new Option(workerName(w),w.id)));
        el('loan').replaceChildren(new Option(open.length ? 'Choose loan' : 'No outstanding loans',''),
            ...open.map(l => new Option('#' + l.id + ' ' + workerName(l) + ' - ' + formatCurrency(l.balance),l.id)));
        el('loan').onchange();
        el('outstanding').textContent = formatCurrency(open.reduce((sum,l) => sum + Math.round(l.balance * 100),0)/100);
        table('loanRows',data.loans.map(l => ['#'+l.id,workerName(l),l.issued_on,l.due_on || '-',
            formatCurrency(l.amount),formatCurrency(l.amount-l.balance),Number(l.balance) ? formatCurrency(l.balance) : 'Paid']),7);
        table('paymentRows',data.payments.map(p => [p.paid_on,workerName(loans.get(p.loan_id)),
            '#'+p.loan_id,p.method,formatCurrency(p.amount),p.recorder]),6);
        issue.querySelector('button').disabled = !data.workers.length;
        repay.querySelector('button').disabled = !open.length;
    }

    async function refresh(message = '') {
        el('refreshLoans').disabled = true;
        issue.querySelector('button').disabled = repay.querySelector('button').disabled = true;
        try {
            render(await api.get(url));
            status.textContent = message;
        } catch (err) {
            status.textContent = message + ' Refresh failed. ' + err.message;
        } finally { el('refreshLoans').disabled = false; }
    }

    async function save(event) {
        event.preventDefault();
        if (el('refreshLoans').disabled) return;
        const payment = event.target === repay;
        const path = payment ? url + '/' + el('loan').value + '/repayments' : url;
        const payload = payment
            ? { amount: el('payment').value, date: el('paid').value, method: el('method').value }
            : { amount: el('principal').value, date: el('issued').value, due: el('due').value, userId: Number(el('worker').value) };
        const button = event.target.querySelector('button');
        button.disabled = el('refreshLoans').disabled = true;
        try {
            await api.post(path,payload);
            el(payment ? 'payment' : 'principal').value = '';
            if (!payment) el('due').value = '';
            await refresh(payment ? 'Repayment recorded.' : 'Loan recorded.');
        } catch (err) {
            status.textContent = err.message;
            button.disabled = el('refreshLoans').disabled = false;
        }
    }
    issue.onsubmit = repay.onsubmit = save;
    el('refreshLoans').onclick = () => refresh();
    refresh();
});
