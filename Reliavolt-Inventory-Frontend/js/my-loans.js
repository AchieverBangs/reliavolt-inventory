document.addEventListener('DOMContentLoaded', () => {
    const user = getTokenPayload();
    if (!user) return;
    const button = document.getElementById('myLoansButton');
    const dialog = document.getElementById('myLoansDialog');
    const content = document.getElementById('myLoanDetails');
    const key = 'rv_my_loans_' + user.id;
    let displayed = '';

    function line(parent, tag, text) {
        const node = document.createElement(tag);
        node.textContent = text;
        parent.append(node);
        return node;
    }

    function render(loans) {
        content.replaceChildren();
        if (!loans.length) {
            line(content, 'p', 'You have no recorded loans.');
            return;
        }
        const cents = loans.reduce((sum, loan) => sum + Math.round(loan.balance * 100), 0);
        line(content, 'h3', 'Outstanding balance ' + formatCurrency(cents / 100));
        const latest = loans.flatMap(loan => loan.payments).sort((a,b) => b.id - a.id)[0];
        if (latest) line(content, 'p', 'Latest update: ' + paymentMessage(latest));
        for (const loan of loans) {
            const block = document.createElement('section');
            block.style.cssText = 'border-top:1px solid #8885;margin-top:1rem;padding-top:1rem';
            line(block, 'h4', 'Loan #' + loan.id + ' ? ' + formatCurrency(loan.amount) + ' borrowed on ' + loan.issued_on);
            line(block, 'p', Number(loan.balance) > 0
                ? 'Remaining ' + formatCurrency(loan.balance) + (loan.due_on ? ' ? Due ' + loan.due_on : '')
                : 'Paid in full');
            if (!loan.payments.length) line(block, 'p', 'No repayments recorded yet.');
            for (const payment of loan.payments) line(block, 'p', paymentMessage(payment));
            content.append(block);
        }
    }

    function paymentMessage(payment) {
        if (payment.method === 'Already Deducted from Commission') {
            return 'We recorded ' + formatCurrency(payment.amount) + ' previously withheld from your commission on ' +
                payment.date + '. No additional deduction was made.';
        }
        if (payment.received != null) {
            return 'On ' + payment.date + ', ' + formatCurrency(payment.amount) +
                ' was withheld for your loan before you received ' + formatCurrency(payment.received) +
                '. This records the earlier deduction. No additional payment was taken.';
        }
        return formatCurrency(payment.amount) + (payment.method === 'Commission'
            ? ' was deducted from your commission' + (payment.commission_on ? ' for the period ending ' + payment.commission_on : '')
            : ' was paid by ' + payment.method.toLowerCase()) + ' on ' + payment.date + '.';
    }

    async function load(manual) {
        button.disabled = true;
        try {
            const loans = await api.get('/api/worker-loans/mine');
            if (!loans || getTokenPayload()?.id !== user.id) return;
            const version = loans.map(l => l.id + '-' + (l.payments[0]?.id || 0)).join(',');
            const outstanding = loans.some(l => Number(l.balance) > 0);
            let notify = Boolean(loans.length);
            try {
                notify = loans.length && (localStorage.getItem(key) !== version ||
                    (outstanding && sessionStorage.getItem(key) !== version));
            } catch { /* Storage may be disabled. */ }
            if (!manual && !notify) return;
            render(loans);
            displayed = version;
            dialog.showModal();
        } catch (err) {
            if (manual) showToast('Unable to load your loans. Please try again.', 'error');
        } finally { button.disabled = false; }
    }

    dialog.addEventListener('close', () => {
        content.replaceChildren();
        try {
            sessionStorage.setItem(key, displayed);
            localStorage.setItem(key, displayed);
        } catch { /* The next visit may show the reminder again. */ }
    });
    button.addEventListener('click', () => load(true));
    load(false);
});
