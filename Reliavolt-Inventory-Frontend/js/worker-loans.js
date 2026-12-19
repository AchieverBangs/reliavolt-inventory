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
    const feedback = el('repaymentStatus');
    const hint = el('commissionHint');
    const periodSelect = el('commissionPeriod');
    function periodLabel(period) {
        const last = new Date(Date.parse(period.end) - 86400000);
        return period.start + ' to ' + last.toISOString().slice(0,10);
    }
    function receiptMode(active) {
        el('receiptField').hidden = !active;
        el('commissionReceived').disabled = el('alreadyWithheld').disabled = !active;
        el('commissionReceived').value = '';
        el('alreadyWithheld').checked = false;
    }
    // Native validation can stop submit before the save handler runs.
    repay.addEventListener('invalid', event => {
        const field = event.target;
        const name = field.labels?.[0]?.textContent.trim() || 'Repayment';
        feedback.textContent = name + ' ? ' + field.validationMessage;
    }, true);
    const manualMethod = 'Already Deducted from Commission';
    function updateManual() {
        const manual = el('method').value === manualMethod;
        el('manualField').hidden = el('manualConfirmed').disabled = !manual;
        el('manualConfirmed').checked = false;
        if (!manual) return;
        const loan = loans.get(Number(el('loan').value));
        const amount = Number(el('payment').value);
        let text = 'Only the loan balance changes. No additional commission will be deducted.';
        if (loan && amount > 0 && amount <= Number(loan.balance)) {
            text += ' Remaining loan balance after saving ' + formatCurrency(loan.balance - amount) + '.';
        }
        el('manualPreview').textContent = text;
    }
    el('payment').oninput = updateManual;
    let preview = 0;
    let previewReady = false;
    async function updateCommission() {
        updateManual();
        const version = ++preview;
        previewReady = false;
        receiptMode(false);
        el('periodField').hidden = true;
        periodSelect.replaceChildren(new Option('Payment date period',''));
        feedback.textContent = '';
        const id = el('loan').value;
        const date = el('paid').value;
        hint.hidden = el('method').value !== 'Commission';
        if (hint.hidden) return;
        if (!id || !date) {
            hint.textContent = 'Select a loan and payment date to see available commission.';
            return;
        }
        hint.textContent = 'Checking commission...';
        try {
            const result = await api.get(url + '/' + id + '/commission?date=' + encodeURIComponent(date));
            if (version !== preview || !result) return;
            const choices = [result, ...(result.earlier || [])];
            periodSelect.replaceChildren(...choices.map(p => new Option(
                periodLabel(p) + (p.confirmed ? ' (confirmed)' : ' - ' + formatCurrency(p.remaining)), p.start)));
            el('periodField').hidden = choices.length === 1;
            periodSelect.onchange = () => {
                feedback.textContent = '';
                const current = choices.find(p => p.start === periodSelect.value) || result;
                receiptMode(current.staffConfirmed);
                previewReady = true;
                if (current.staffConfirmed) {
                    hint.textContent = 'Receipt confirmed for ' + periodLabel(current) + '. Recorded commission is ' +
                        formatCurrency(current.snapshot ?? current.remaining) +
                        '. Enter the withheld amount as the loan repayment and the balance the worker received below.';
                    return;
                }
                hint.textContent = current.confirmed
                    ? 'Commission for ' + periodLabel(current) + ' has already been confirmed.'
                    : 'Available commission for ' + periodLabel(current) + ' is ' + formatCurrency(current.remaining) + '.';
            };
            periodSelect.onchange();
        } catch {
            if (version === preview) hint.textContent = 'Unable to load commission. Reselect Commission to retry.';
        }
    }
    el('method').onchange = el('paid').onchange = updateCommission;
    el('loan').onchange = () => {
        const loan = loans.get(Number(el('loan').value));
        el('payment').max = loan?.balance || '999999999999.99';
        el('paid').min = loan?.issued_on || '';
        updateCommission();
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
            '#'+p.loan_id,(p.commission_on ? 'Commission ending ' + p.commission_on : p.method) + (p.commission_received != null ? ' (already withheld, worker received ' + formatCurrency(p.commission_received) + ')' : ''),formatCurrency(p.amount),p.recorder,p.remarks || '-']),7);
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
        if (payment) payload.remarks = el('remarks').value.trim();
        if (payment && payload.method === manualMethod) {
            if (!el('manualConfirmed').checked) {
                feedback.textContent = 'Please confirm the previous withholding.';
                return;
            }
            payload.withheld = true;
        }
        if (payment && payload.method === 'Commission' && !previewReady) {
            feedback.textContent = hint.textContent;
            return;
        }
        if (payment && payload.method === 'Commission' && periodSelect.value) {
            payload.commissionStart = periodSelect.value;
            if (!el('receiptField').hidden) {
                if (!el('alreadyWithheld').checked || !el('commissionReceived').value) {
                    feedback.textContent = 'Enter the amount received and confirm the deduction already happened.';
                    return;
                }
                payload.received = el('commissionReceived').value;
            }
        }
        const button = event.target.querySelector('button');
        button.disabled = el('refreshLoans').disabled = true;
        const message = payment ? feedback : status;
        const label = button.textContent;
        button.textContent = 'Saving...';
        message.textContent = '';
        try {
            const result = await api.post(path,payload);
            if (!result?.saved) throw new Error('Save not confirmed. Check the history before trying again.');
            el(payment ? 'payment' : 'principal').value = '';
            if (payment) el('remarks').value = '';
            else el('due').value = '';
            const confirmation = payment
                ? formatCurrency(payload.amount) + (payload.received != null || payload.method === manualMethod ? ' recorded as already withheld' : payload.method === 'Commission' ? ' deducted from commission' : ' paid by ' + payload.method) + ' for loan #' + el('loan').value + '.'
                : 'Loan recorded.';
            await refresh(confirmation);
            if (payment) feedback.textContent = confirmation;
        } catch (err) {
            message.textContent = err.message;
            if (payment) feedback.focus();
            button.disabled = el('refreshLoans').disabled = false;
        } finally { button.textContent = label; }
    }
    issue.onsubmit = repay.onsubmit = save;
    el('refreshLoans').onclick = () => refresh();
    refresh();
});
