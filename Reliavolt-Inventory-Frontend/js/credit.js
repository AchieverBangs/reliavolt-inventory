// ===== STATE =====
let _creditCustomers = [];
let _activePaymentCustomerId = null;
let _activeHistoryData = null; // { customer, timeline } for the currently-open history modal, used by printCreditHistory()
let _activeHistoryCustomerId = null;
let _editingCreditItemId = null;
let _savingCreditItem = false;

// ===== RENDER =====
function renderCreditTable(filter = '') {
    const tbody = document.getElementById('creditTableBody');
    if (!tbody) return;

    const admin = isAdmin();
    const status = document.getElementById('creditStatusFilter')?.value || 'outstanding';
    const filtered = _creditCustomers.filter(c =>
        (status === 'all' || (status === 'paid' ? Number(c.credit_balance) <= 0 : Number(c.credit_balance) > 0)) && (!filter ||
        c.name.toLowerCase().includes(filter) ||
        (c.phone || '').includes(filter))
    );

    if (!filtered.length) {
        tbody.innerHTML = `<tr><td colspan="${admin ? 5 : 4}">
            <div class="empty-state"><span class="empty-icon">📒</span><p>No matching credit accounts. Try another status or search.</p></div>
        </td></tr>`;
        return;
    }

    tbody.innerHTML = filtered.map(c => `
        <tr>
            <td><strong>${escHtml(c.name)}</strong></td>
            <td>${escHtml(c.phone || '—')}</td>
            ${admin ? `<td><span class="badge badge-secondary">${escHtml(c.shop_name || '—')}</span></td>` : ''}
            <td>${Number(c.credit_balance) > 0 ? `<strong style="color:#dc2626;">${formatCurrency(c.credit_balance)}</strong>` : '<span class="badge badge-success">Fully Paid</span>'}</td>
            <td>
                <div class="action-cell">
                    ${Number(c.credit_balance) > 0 ? `<button class="btn btn-success btn-sm" onclick="openPaymentModal(${c.id})">💵 Record Payment</button>` : ''}
                    <button class="btn btn-secondary btn-sm" onclick="openCreditHistory(${c.id})">📋 History</button>
                </div>
            </td>
        </tr>`).join('');
}

function updateCreditSummary() {
    setEl('totalOwingCount', _creditCustomers.filter(c => Number(c.credit_balance) > 0).length);
    const total = _creditCustomers.reduce((sum, c) => sum + Number(c.credit_balance), 0);
    setEl('totalOutstanding', formatCurrency(total));
}

async function reloadCreditCustomers() {
    try {
        const customers = await api.get('/api/customers/credit?history=1');
        _creditCustomers = customers;
    } catch (err) {
        showToast('Failed to load credit customers: ' + err.message, 'error');
    }
    renderCreditTable(document.getElementById('searchCreditCustomer')?.value.toLowerCase().trim() || '');
    updateCreditSummary();
}

// ===== RECORD PAYMENT =====
let savingPayment = false;
function openPaymentModal(id) {
    if (savingPayment) return;
    setEl('paymentError', '');
    const customer = _creditCustomers.find(c => c.id === id);
    if (!customer || Number(customer.credit_balance) <= 0) return;

    _activePaymentCustomerId = id;
    setEl('paymentCustomerName', customer.name);
    setEl('paymentCurrentBalance', formatCurrency(customer.credit_balance));

    const amountInput = document.getElementById('paymentAmount');
    if (amountInput) { amountInput.value = ''; amountInput.max = customer.credit_balance; }
    const dateInput = document.getElementById('paymentDate');
    if (dateInput) dateInput.value = todayStr();
    const noteInput = document.getElementById('paymentNote');
    if (noteInput) noteInput.value = '';

    openModal('paymentModal');
}

async function savePayment(event) {
    event?.preventDefault();
    if (savingPayment) return;
    const customer = _creditCustomers.find(c => c.id === _activePaymentCustomerId);
    const error = message => setEl('paymentError', message);
    if (!customer) return error('Refresh the credit list and reopen the customer.');
    const amount = Number(document.getElementById('paymentAmount').value);
    const paid_date = document.getElementById('paymentDate').value || undefined;
    const note = document.getElementById('paymentNote').value.trim() || undefined;
    if (!Number.isFinite(amount) || amount <= 0 || Number(amount.toFixed(2)) !== amount)
        return error('Enter a positive amount with up to two decimal places.');
    if (amount > Number(customer.credit_balance))
        return error('Payment exceeds the balance of ' + formatCurrency(customer.credit_balance) + '.');
    if (paid_date && paid_date > todayStr()) return error('Payment date cannot be in the future.');

    const button = document.getElementById('savePaymentBtn');
    const label = button.textContent;
    savingPayment = button.disabled = true;
    button.textContent = 'Saving...';
    error('');
    try {
        const result = await api.post('/api/customers/' + customer.id + '/credit-payments', { amount, note, paid_date });
        if (!result?.payment?.id || result.newBalance == null)
            return error('Payment could not be confirmed. Check History before trying again.');
        customer.credit_balance = result.newBalance;
    } catch (err) {
        return error(err.message + ' Check History before retrying.');
    } finally {
        savingPayment = button.disabled = false;
        button.textContent = label;
    }
    _activePaymentCustomerId = null;
    closeModal('paymentModal');
    showToast('Payment saved. Remaining balance ' + formatCurrency(customer.credit_balance), 'success');
    renderCreditTable(document.getElementById('searchCreditCustomer')?.value.toLowerCase().trim() || '');
    await reloadCreditCustomers();
}

// ===== HISTORY =====
async function openCreditHistory(id) {
    const customer = _creditCustomers.find(c => c.id === id);
    if (!customer) return;

    _activeHistoryCustomerId = id;
    setEl('historyCustName', customer.name);
    setEl('historyCustBalance', formatCurrency(customer.credit_balance));
    const tbody = document.getElementById('creditHistoryBody');
    if (tbody) tbody.innerHTML = `<tr><td colspan="5">Loading...</td></tr>`;
    openModal('creditHistoryModal');
    _activeHistoryData = null;

    try {
        const data = await api.get(`/api/customers/${id}/credit-history`);
        if (_activeHistoryCustomerId !== id) return;
        setEl('historyCustBalance', formatCurrency(data.customer.credit_balance));
        _activeHistoryData = { customer: data.customer, timeline: data.timeline };
        renderCreditHistoryBody();
    } catch (err) {
        if (tbody) tbody.innerHTML = `<tr><td colspan="5">Failed to load history: ${escHtml(err.message)}</td></tr>`;
    }
}

function renderCreditHistoryBody() {
    const tbody = document.getElementById('creditHistoryBody');
    if (!tbody || !_activeHistoryData) return;
    const { timeline } = _activeHistoryData;

    if (!timeline.length) {
        tbody.innerHTML = `<tr><td colspan="5"><div class="empty-state"><span class="empty-icon">📒</span><p>No credit history.</p></div></td></tr>`;
        return;
    }

    // Follow the Role Permissions toggles (Users page): deleting a credit sale is
    // "Delete Sales", reversing a payment is "Delete Customers" — same as the backend.
    const canDeleteSale     = can('sales', 'delete');
    const canReversePayment = can('customers', 'delete');

    tbody.innerHTML = timeline.map(entry => {
        if (entry.type === 'sale') {
            return `<tr>
                <td>${formatDateTime(entry.at)}</td>
                <td><span class="badge badge-warning">Credit Sale</span></td>
                <td>${escHtml(entry.product_name)} &times; ${entry.qty} <span style="color:var(--text-light);">(${escHtml(entry.receipt_no)})</span></td>
                <td style="color:#dc2626;">+${formatCurrency(entry.amount)}</td>
                <td><div class="action-cell">
                    ${isAdmin() ? `<button class="btn btn-primary btn-sm" onclick="openCreditItemEditor(${entry.id})">Edit</button>` : ''}
                    <button class="btn btn-secondary btn-sm" onclick="printInvoiceByNo('${escHtml(entry.invoice_no || entry.receipt_no)}')">🧾 Invoice</button>
                    ${isAdmin() && Number(entry.unpaid_amount) > 0 && entry.qty > 0 ? `<button class="btn btn-secondary btn-sm" onclick="returnCreditGoods(${entry.id})">↩️ Return goods</button>` : ''}
                    ${canDeleteSale ? `<button class="btn btn-danger btn-sm" onclick="deleteCreditSale(${entry.id})">🗑️ Delete</button>` : ''}
                </div></td>
            </tr>`;
        }
        return `<tr>
            <td>${formatDateTime(entry.at)}</td>
            <td><span class="badge badge-success">Payment</span></td>
            <td>${escHtml(entry.note || '—')} <span style="color:var(--text-light);">by ${escHtml(entry.recorded_by || 'Unknown')}</span></td>
            <td style="color:#16a34a;">&minus;${formatCurrency(entry.amount)}</td>
            <td>${canReversePayment ? `<button class="btn btn-danger btn-sm" onclick="reversePayment(${entry.id})">↩️ Reverse</button>` : '—'}</td>
        </tr>`;
    }).join('');
}

// Admin can correct one line without deleting its invoice or payment history.
function openCreditItemEditor(id) {
    if (!isAdmin() || _savingCreditItem) return;
    const item = _activeHistoryData?.timeline.find(e => e.type === 'sale' && e.id === id);
    if (!item) return;
    _editingCreditItemId = id;
    setEl('editCreditProduct', item.product_name);
    setEl('editCreditReceipt', item.receipt_no);
    setEl('editCreditPaid', formatCurrency(Number(item.total) - Number(item.amount) + Number(item.credit_amount_paid)));
    document.getElementById('editCreditQty').value = item.qty;
    document.getElementById('editCreditPrice').value = Number(item.unit_price).toFixed(2);
    openModal('editCreditItemModal');
}

async function saveCreditItem() {
    if (!isAdmin() || !_editingCreditItemId || !_activeHistoryCustomerId || _savingCreditItem) return;
    const qty = Number(document.getElementById('editCreditQty').value);
    const unit_price = document.getElementById('editCreditPrice').value;
    if (!Number.isInteger(qty) || qty <= 0 || !/^\d+(\.\d{1,2})?$/.test(unit_price) || Number(unit_price) <= 0) {
        showToast('Enter a positive whole quantity and unit price with at most two decimal places.', 'error');
        return;
    }
    const customerId = _activeHistoryCustomerId;
    const button = document.getElementById('saveCreditItemBtn');
    _savingCreditItem = true;
    if (button) button.disabled = true;
    try {
        await api.put(`/api/customers/${customerId}/credit-items/${_editingCreditItemId}`, { qty, unit_price });
        closeModal('editCreditItemModal');
        showToast('Credit item updated.', 'success');
        _editingCreditItemId = null;
        await reloadCreditCustomers();
        if (_activeHistoryCustomerId === customerId) await openCreditHistory(customerId);
    } catch (err) {
        showToast(err.message, 'error');
    } finally {
        _savingCreditItem = false;
        if (button) button.disabled = false;
    }
}

// Quantities determine the credit reduction using the original sale price.
function returnCreditGoods(saleId) {
    if (!isAdmin() || !_activeHistoryCustomerId) return;
    const entry = _activeHistoryData?.timeline.find(row => row.type === 'sale' && row.id === saleId);
    if (!entry) return;
    const max = Math.min(entry.qty, Math.floor((Number(entry.unpaid_amount) + 0.000001) / Number(entry.unit_price)));
    if (max < 1) { showToast('The unpaid balance is less than one unit. A refund is required.', 'error'); return; }
    const value = window.prompt(`Return ${entry.product_name}: how many units? Maximum ${max}. Original unit price: ${formatCurrency(entry.unit_price)}.`);
    if (value === null) return;
    const qty = Number(value);
    if (!Number.isSafeInteger(qty) || qty < 1 || qty > max) { showToast('Enter a valid whole number of units.', 'error'); return; }
    const customerId = _activeHistoryCustomerId;
    showConfirm('Return credit goods', `Return ${qty} units to the original shop and reduce this credit by ${formatCurrency(qty * Number(entry.unit_price))}? This is a goods return, not a payment.`, async () => {
        try {
            await api.post(`/api/customers/${customerId}/credit-returns/${saleId}`, { qty, expected_qty: entry.qty });
            showToast('Stock restored and credit reduced.', 'success');
            await reloadCreditCustomers();
            await openCreditHistory(customerId);
        } catch (err) { showToast(err.message, 'error'); }
    });
}

// Reversing works the same whether the payment was made moments ago or months ago —
// the backend replays exactly which sale(s) it paid down (see credit_payment_allocations
// in schema.sql) and gives each one's credit_amount_paid back.
function reversePayment(paymentId) {
    if (!_activeHistoryCustomerId) return;
    showConfirm('Reverse Payment', 'Undo this payment? The amount will be added back to the customer\'s balance and any commission it had released will be taken back. This cannot be undone.', async () => {
        try {
            await api.delete(`/api/customers/${_activeHistoryCustomerId}/credit-payments/${paymentId}`);
            showToast('Payment reversed.', 'success');
            await openCreditHistory(_activeHistoryCustomerId);
            await reloadCreditCustomers();
        } catch (err) {
            showToast(err.message, 'error');
        }
    });
}

// A credit sale no longer shows up on the Sales page while it's still owed — this
// is the only place left to undo one entered by mistake (wrong customer/amount), so it
// reuses the same sales.js delete endpoint the Sales page used to expose for this.
function deleteCreditSale(saleId) {
    if (!_activeHistoryCustomerId) return;
    showConfirm('Delete Credit Sale', 'Permanently delete this credit sale? Any amount still owed on it will be removed from the customer\'s balance. This cannot be undone.', async () => {
        try {
            await api.delete(`/api/sales/${saleId}`);
            showToast('Credit sale deleted.', 'success');
            await openCreditHistory(_activeHistoryCustomerId);
            await reloadCreditCustomers();
        } catch (err) {
            showToast(err.message, 'error');
        }
    });
}

// Builds a letterhead + the customer's full credit timeline into a hidden print target,
// triggers the browser's print dialog ("Save as PDF" is one of its destinations), then
// cleans up — same pattern as printAiChatMessage() in ai-chat.js.
function printCreditHistory() {
    if (!_activeHistoryData) { showToast('History is still loading — please wait a moment.', 'error'); return; }
    const { customer, timeline } = _activeHistoryData;

    const rows = timeline.length ? timeline.map(entry => {
        if (entry.type === 'sale') {
            return `<tr>
                <td style="padding:0.5rem 0.75rem;border-bottom:1px solid #e2e8f0;">${formatDateTime(entry.at)}</td>
                <td style="padding:0.5rem 0.75rem;border-bottom:1px solid #e2e8f0;">Credit Sale</td>
                <td style="padding:0.5rem 0.75rem;border-bottom:1px solid #e2e8f0;">${escHtml(entry.product_name)} &times; ${entry.qty} (${escHtml(entry.receipt_no)})</td>
                <td style="padding:0.5rem 0.75rem;border-bottom:1px solid #e2e8f0;color:#dc2626;">+${formatCurrency(entry.amount)}</td>
            </tr>`;
        }
        return `<tr>
            <td style="padding:0.5rem 0.75rem;border-bottom:1px solid #e2e8f0;">${formatDateTime(entry.at)}</td>
            <td style="padding:0.5rem 0.75rem;border-bottom:1px solid #e2e8f0;">Payment</td>
            <td style="padding:0.5rem 0.75rem;border-bottom:1px solid #e2e8f0;">${escHtml(entry.note || '—')} by ${escHtml(entry.recorded_by || 'Unknown')}</td>
            <td style="padding:0.5rem 0.75rem;border-bottom:1px solid #e2e8f0;color:#16a34a;">&minus;${formatCurrency(entry.amount)}</td>
        </tr>`;
    }).join('') : `<tr><td colspan="4" style="padding:0.75rem;color:#64748b;">No credit history.</td></tr>`;

    const area = document.createElement('div');
    area.id = 'creditPrintArea';
    const generated = new Date().toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    area.innerHTML = `
        <div style="display:flex;align-items:center;gap:1rem;margin-bottom:1.5rem;padding-bottom:1rem;border-bottom:2px solid #1a3a8f;">
            <img src="images/logo.svg" alt="Reliavolt Supply" style="width:60px;height:60px;object-fit:contain;">
            <div>
                <strong style="font-size:1.15rem;color:#1a3a8f;display:block;">Reliavolt Supply</strong>
                <span style="font-size:0.82rem;color:#dc2626;">"We Go For Value" &mdash; Customer Credit Record</span>
            </div>
        </div>
        <div style="font-size:0.78rem;color:#64748b;margin-bottom:1rem;">Generated ${generated}</div>
        <div style="margin-bottom:1rem;">
            <strong style="font-size:1.05rem;color:#1e293b;">${escHtml(customer.name)}</strong><br>
            <span style="font-size:0.9rem;color:#1e293b;">Current balance owed: <strong style="color:#dc2626;">${formatCurrency(customer.credit_balance)}</strong></span>
        </div>
        <table style="width:100%;border-collapse:collapse;font-size:0.85rem;">
            <thead>
                <tr style="text-align:left;border-bottom:2px solid #1a3a8f;">
                    <th style="padding:0.5rem 0.75rem;">Date</th>
                    <th style="padding:0.5rem 0.75rem;">Type</th>
                    <th style="padding:0.5rem 0.75rem;">Details</th>
                    <th style="padding:0.5rem 0.75rem;">Amount</th>
                </tr>
            </thead>
            <tbody>${rows}</tbody>
        </table>
    `;
    document.body.appendChild(area);
    document.body.classList.add('credit-printing');

    let cleaned = false;
    const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        document.body.classList.remove('credit-printing');
        area.remove();
        window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    setTimeout(cleanup, 15000); // safety net for browsers that don't fire afterprint

    window.print();
}

// ===== HELPERS =====
function setEl(id, val) { const el = document.getElementById(id); if (el) el.textContent = val; }

function escHtml(str) {
    return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ===== INIT =====
document.addEventListener('DOMContentLoaded', async () => {
    document.getElementById('paymentForm')?.addEventListener('submit', savePayment);
    await loadMyPermissions();
    await reloadCreditCustomers();

    document.getElementById('searchCreditCustomer')?.addEventListener('input', (e) => {
        renderCreditTable(e.target.value.toLowerCase().trim());
    });

    document.getElementById('saveCreditItemBtn')?.addEventListener('click', saveCreditItem);
    document.getElementById('creditStatusFilter')?.addEventListener('change', () => {
        renderCreditTable(document.getElementById('searchCreditCustomer')?.value.toLowerCase().trim() || '');
    });
    document.getElementById('refreshCreditBtn')?.addEventListener('click', reloadCreditCustomers);
    document.getElementById('printCreditHistoryBtn')?.addEventListener('click', printCreditHistory);
});
