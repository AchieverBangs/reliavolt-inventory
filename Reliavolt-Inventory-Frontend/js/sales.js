// ===== STATE =====
let _products  = [];
let _shops     = [];
let _customers = [];
let _sales     = [];
let _settings  = {};

const SALES_PER_PAGE = 10;
let salesPage = 1;
let salesDateFilter = '';
let salesEndDate = '';
let recentShopId = '';

let salesByProductFrom   = '';
let salesByProductTo     = '';
let salesByProductShopId = '';

let currentSale = {
    productId:     null,
    qty:           1,
    unitPrice:     0,
    unitCost:      0,
    paymentMethod: 'Cash',
    receiptNo:     '—',
};

// Lines already added to the invoice being built ({ productId, name, qty, unitPrice, unitCost }).
// The product still selected in the form (not yet added) is treated as one more line, so a
// single-item sale works exactly as before: pick, Record.
let invoiceLines = [];
// The invoice just recorded — kept on screen (and for Print) until a new one is started.
let lastInvoice = null;

// ===== POPULATE SHOP DROPDOWN =====
// Admins can sell from any shop; everyone else is locked to their own (products are per-shop stock).
function populateShopSelect() {
    const select = document.getElementById('saleShop');
    if (!select) return;
    const shopId = getCurrentUserShopId();

    if (isAdmin()) {
        const active = _shops.filter(s => s.status === 'Active');
        select.innerHTML = '<option value="">-- Select Shop --</option>' +
            active.map(s => `<option value="${s.id}">${escHtml(s.name)}</option>`).join('');
        select.disabled = false;
    } else {
        const shop = _shops.find(s => s.id === shopId);
        select.innerHTML = shop
            ? `<option value="${shop.id}">${escHtml(shop.name)}</option>`
            : '<option value="">No shop assigned</option>';
        select.disabled = true;
    }

    if (shopId) select.value = shopId;
}

// ===== POPULATE PRODUCT DROPDOWN (filtered to the selected shop) =====
function populateProductSelect() {
    const select = document.getElementById('productSelect');
    if (!select) return;
    const shopId = parseInt(document.getElementById('saleShop')?.value) || null;

    const inShop = shopId ? _products.filter(p => p.shop_id === shopId) : [];
    select.innerHTML = '<option value="">-- Select a Product --</option>' +
        inShop.filter(p => p.quantity > 0).map(p => {
            const status = getStockStatus(p.quantity);
            return `<option value="${p.id}" data-cost="${p.cost_price}" data-price="${p.selling_price}" data-qty="${p.quantity}">
                ${escHtml(p.name)} (${escHtml(p.brand || '')}) - ${formatCurrency(p.selling_price)} [Qty: ${p.quantity}]
            </option>`;
        }).join('');
}

// ===== ON PRODUCT CHANGE =====
function onProductChange() {
    const select = document.getElementById('productSelect');
    const opt    = select.options[select.selectedIndex];

    if (!opt || !opt.value) {
        currentSale.productId  = null;
        currentSale.unitPrice  = 0;
        currentSale.unitCost   = 0;
        updateAmountDisplay();
        clearProductInfo();
        return;
    }

    currentSale.productId = parseInt(opt.value);
    currentSale.unitPrice = parseFloat(opt.dataset.price);
    currentSale.unitCost  = parseFloat(opt.dataset.cost) || 0; // absent for non-Admins — cost is hidden from them anyway

    const maxQty   = parseInt(opt.dataset.qty);
    const qtyInput = document.getElementById('saleQty');
    if (qtyInput) {
        qtyInput.max = maxQty;
        if (parseInt(qtyInput.value) > maxQty) qtyInput.value = maxQty;
        currentSale.qty = parseInt(qtyInput.value) || 1;
    }

    showProductInfo(opt.value, maxQty);
    updateAmountDisplay();
    updateReceiptPreview();
}

function showProductInfo(productId, availableQty) {
    const el = document.getElementById('productInfo');
    if (!el) return;
    const p = _products.find(pr => pr.id == productId);
    if (!p) return;

    const status = getStockStatus(p.quantity);
    el.innerHTML = `
        <div style="display:flex;align-items:center;gap:0.75rem;padding:0.75rem;background:rgba(59,130,246,0.06);border:1px solid rgba(59,130,246,0.15);border-radius:var(--radius);">
            <span style="font-size:1.5rem;">${p.icon || '📦'}</span>
            <div>
                <div style="font-weight:600;font-size:0.9rem;">${escHtml(p.name)}</div>
                <div style="font-size:0.8rem;color:var(--text-light);">${escHtml(p.brand || '')} &bull; ${escHtml(p.category || '')}</div>
                <div style="font-size:0.8rem;margin-top:0.2rem;">Available: <strong>${availableQty}</strong> &nbsp; <span class="badge ${status.cls}">${status.label}</span></div>
            </div>
        </div>`;
    el.style.display = 'block';
}

function clearProductInfo() {
    const el = document.getElementById('productInfo');
    if (el) { el.innerHTML = ''; el.style.display = 'none'; }
}

// ===== AMOUNT DISPLAY =====
// The current selection plus everything already added — what Record Sale will submit.
function pendingLine() {
    if (!currentSale.productId) return null;
    const product = _products.find(p => p.id === currentSale.productId);
    return {
        productId: currentSale.productId,
        name:      product ? product.name : '—',
        qty:       currentSale.qty || 1,
        unitPrice: currentSale.unitPrice,
        unitCost:  currentSale.unitCost,
    };
}

function allInvoiceLines() {
    const pending = pendingLine();
    return pending ? [...invoiceLines, pending] : invoiceLines.slice();
}

function updateAmountDisplay() {
    const qty   = currentSale.qty || 1;
    const lines = allInvoiceLines();
    const total = lines.reduce((sum, l) => sum + l.unitPrice * l.qty, 0);
    const cost  = lines.reduce((sum, l) => sum + l.unitCost  * l.qty, 0);

    setVal('displayUnitPrice', formatCurrency(currentSale.unitPrice));
    setVal('displayQty',       qty);
    setVal('displayTotal',     formatCurrency(total));
    setVal('displayProfit',    formatCurrency(total - cost));
    setVal('displayCost',      formatCurrency(cost));

    const creditRow = document.getElementById('creditBalanceRow');
    if (currentSale.paymentMethod === 'Credit') {
        const paidNow = Math.max(0, parseFloat(document.getElementById('creditAmountPaid')?.value) || 0);
        const onCredit = Math.max(0, total - paidNow);
        setVal('displayCreditBalance', formatCurrency(onCredit));
        if (creditRow) creditRow.style.display = 'flex';
    } else if (creditRow) {
        creditRow.style.display = 'none';
    }
}

// ===== PAYMENT METHOD =====
function selectPaymentMethod(method) {
    currentSale.paymentMethod = method;
    document.querySelectorAll('.payment-method-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.method === method);
    });

    const creditGroup = document.getElementById('creditAmountPaidGroup');
    if (creditGroup) creditGroup.style.display = method === 'Credit' ? 'block' : 'none';

    // A credit sale needs a real customer to owe the balance to — make that obvious on
    // the field itself, not just as an error toast after the fact.
    const nameLabel = document.getElementById('customerNameLabel');
    const nameInput = document.getElementById('customerName');
    if (nameLabel) nameLabel.innerHTML = method === 'Credit' ? 'Customer Name <span style="color:#dc2626;">*</span>' : 'Customer Name';
    if (nameInput) nameInput.placeholder = method === 'Credit' ? 'Required for a credit sale' : 'Walk-in Customer';

    updateAmountDisplay();
    updateReceiptPreview();
}

// ===== INVOICE PREVIEW =====
function currentInvoiceData() {
    const customerName = document.getElementById('customerName')?.value.trim() || 'Walk-in Customer';
    const customer = _customers.find(c => c.name.toLowerCase() === customerName.toLowerCase());
    return {
        settings:        _settings,
        invoiceNo:       '—',
        customerName,
        customerContact: customer ? (customer.address || customer.phone || '') : '',
        date:            document.getElementById('saleDate')?.value ? new Date(document.getElementById('saleDate').value + 'T12:00:00') : new Date(),
        paymentMethod:   currentSale.paymentMethod,
        amountPaid:      parseFloat(document.getElementById('creditAmountPaid')?.value) || 0,
        lines: allInvoiceLines().map(l => ({ qty: l.qty, description: l.name, unitPrice: l.unitPrice, amount: l.unitPrice * l.qty })),
    };
}

function updateReceiptPreview() {
    const el = document.getElementById('invoicePreview');
    if (!el) return;

    // Starting a new invoice clears the one just recorded from view.
    if (lastInvoice && (invoiceLines.length || currentSale.productId)) lastInvoice = null;

    if (lastInvoice) {
        el.innerHTML = renderInvoiceHtml(lastInvoice);
        return;
    }
    el.innerHTML = renderInvoiceHtml({ ...currentInvoiceData(), removable: true });
    el.querySelectorAll('[data-remove-line]').forEach(btn => {
        btn.addEventListener('click', () => removeInvoiceLine(Number(btn.dataset.removeLine)));
    });
}

function removeInvoiceLine(index) {
    if (index < invoiceLines.length) {
        invoiceLines.splice(index, 1);
    } else {
        // The last line is the still-selected product — removing it just clears the selection.
        clearCurrentSelection();
    }
    updateAmountDisplay();
    updateReceiptPreview();
}

function clearCurrentSelection() {
    currentSale.productId = null;
    currentSale.unitPrice = 0;
    currentSale.unitCost  = 0;
    currentSale.qty       = 1;
    const select = document.getElementById('productSelect');
    if (select) select.value = '';
    const qtyInput = document.getElementById('saleQty');
    if (qtyInput) qtyInput.value = 1;
    clearProductInfo();
}

// Qty of a product already on the invoice (so adding it again can't oversell).
function qtyOnInvoice(productId) {
    return invoiceLines.filter(l => l.productId === productId).reduce((sum, l) => sum + l.qty, 0);
}

function addToInvoice() {
    const line = pendingLine();
    if (!line) { showToast('Please select a product.', 'error'); return false; }
    if (line.qty < 1) { showToast('Quantity must be at least 1.', 'error'); return false; }

    const product = _products.find(p => p.id === line.productId);
    if (!product) { showToast('Product not found.', 'error'); return false; }
    if (qtyOnInvoice(line.productId) + line.qty > product.quantity) {
        showToast(`Only ${product.quantity} units of ${product.name} available in stock.`, 'warning');
        return false;
    }

    const existing = invoiceLines.find(l => l.productId === line.productId);
    if (existing) existing.qty += line.qty; else invoiceLines.push(line);

    clearCurrentSelection();
    updateAmountDisplay();
    updateReceiptPreview();
    document.getElementById('productSelect')?.focus();
    return true;
}

// ===== RECORD SALE =====
async function recordSale() {
    if (currentSale.productId) {
        // Fold the still-selected product in, with the same stock check as Add to Invoice.
        if (!addToInvoice()) return;
    }
    if (!invoiceLines.length) { showToast('Please select a product.', 'error'); return; }

    const customerName  = document.getElementById('customerName').value.trim();
    const paymentMethod = currentSale.paymentMethod;
    const saleDate      = document.getElementById('saleDate')?.value || '';

    if (saleDate && saleDate > todayStr()) { showToast('Sale date cannot be in the future.', 'error'); return; }

    if (paymentMethod === 'Credit' && (!customerName || customerName.toLowerCase() === 'walk-in customer')) {
        showToast('A customer name is required to sell on credit.', 'error');
        return;
    }

    const btn = document.getElementById('recordSaleBtn');
    if (btn) btn.disabled = true;
    try {
        const draft = currentInvoiceData();
        const amountPaid = paymentMethod === 'Credit' ? (parseFloat(document.getElementById('creditAmountPaid')?.value) || 0) : undefined;
        const result = await api.post('/api/sales', {
            items:          invoiceLines.map(l => ({ product_id: l.productId, qty: l.qty })),
            customer_name:  customerName || 'Walk-in Customer',
            payment_method: paymentMethod,
            amount_paid:    amountPaid,
            sale_date:      saleDate || undefined,
        });

        // Update local product quantities and sales list
        for (const sale of result.sales) {
            const pidx = _products.findIndex(p => p.id === sale.product_id);
            if (pidx !== -1) _products[pidx].quantity -= sale.qty;
            // A credit line still owed isn't listed on this page (see GET /api/sales).
            if (Number(sale.credit_amount) <= Number(sale.credit_amount_paid)) _sales.unshift(sale);
        }
        salesPage = 1; // jump back to page 1 so the new sale is visible right away

        const first = result.sales[0];
        lastInvoice = {
            ...draft,
            invoiceNo:    result.invoice_no,
            customerName: first.customer_name,
            date:         first.sale_date,
            amountPaid,
            lines: result.sales.map(s => ({ qty: s.qty, description: s.product_name, unitPrice: s.unit_price, amount: s.total })),
        };

        showToast(`Sale recorded! Invoice: ${result.invoice_no}`, 'success');
        renderRecentSales();
        renderSalesByProduct();
        resetSaleForm(true);
        populateProductSelect();
    } catch (err) {
        showToast(err.message, 'error');
    } finally {
        if (btn) btn.disabled = false;
    }
}

function resetSaleForm(keepLastInvoice = false) {
    invoiceLines = [];
    if (!keepLastInvoice) lastInvoice = null;
    currentSale.productId  = null;
    currentSale.unitPrice  = 0;
    currentSale.unitCost   = 0;
    currentSale.qty        = 1;
    currentSale.receiptNo  = '—';

    const select = document.getElementById('productSelect');
    if (select) select.value = '';

    const qtyInput = document.getElementById('saleQty');
    if (qtyInput) qtyInput.value = 1;

    const custInput = document.getElementById('customerName');
    if (custInput) custInput.value = '';

    const dateInput = document.getElementById('saleDate');
    if (dateInput) dateInput.value = todayStr();

    const creditPaidInput = document.getElementById('creditAmountPaid');
    if (creditPaidInput) creditPaidInput.value = 0;

    clearProductInfo();
    updateAmountDisplay();
    updateReceiptPreview();
}

// ===== RECENT SALES TABLE (filtered by date, paginated by invoice) =====
function matchesRecentSale(sale) {
    if (recentShopId && String(sale.shop_id) !== recentShopId) return false;
    const from = salesDateFilter || salesEndDate;
    const to = salesEndDate || salesDateFilter;
    const day = (sale.sale_date || '').slice(0, 10);
    return !from || (day >= from && day <= to);
}

function renderRecentSales() {
    const shop = document.getElementById('recentSalesShop');
    if (shop && isAdmin() && shop.options?.length === 1) {
        for (const item of _shops) shop.add(new Option(item.name, item.id));
    }
    const range = salesDateFilter && salesEndDate && salesDateFilter !== salesEndDate
        ? salesDateFilter + ' to ' + salesEndDate
        : salesDateFilter || salesEndDate || '(all dates)';
    const tbody = document.getElementById('recentSalesBody');
    if (!tbody) return;

    const admin = isAdmin();
    let cents = 0;
    const invoicesByNumber = new Map();
    for (const sale of _sales) {
        if (!matchesRecentSale(sale)) continue;
        cents += Math.round(Number(sale.total) * 100);
        const invoiceNo = sale.invoice_no || sale.receipt_no;
        if (!invoicesByNumber.has(invoiceNo)) invoicesByNumber.set(invoiceNo, []);
        invoicesByNumber.get(invoiceNo).push(sale);
    }
    setInner('recentSalesTotal', salesEndDate && salesDateFilter > salesEndDate ? 'End date must be on or after the start date.' : 'Total sales ' + range + ' - ' + formatCurrency(cents / 100));

    const invoices = [...invoicesByNumber];
    const totalPages = Math.max(1, Math.ceil(invoices.length / SALES_PER_PAGE));
    salesPage = Math.min(Math.max(1, salesPage), totalPages);
    const startIdx = (salesPage - 1) * SALES_PER_PAGE;
    const page = invoices.slice(startIdx, startIdx + SALES_PER_PAGE);

    renderSalesPagination(invoices.length, totalPages);

    if (!page.length) {
        const msg = salesDateFilter || salesEndDate || recentShopId ? 'No sales match these filters.' : 'No sales recorded yet.';
        tbody.innerHTML = `<tr><td colspan="${admin ? 8 : 7}"><div class="empty-state"><span class="empty-icon">🛒</span><p>${msg}</p></div></td></tr>`;
        return;
    }

    const canEdit = can('sales', 'edit');
    const canDelete = can('sales', 'delete');
    tbody.innerHTML = page.map(([invoiceNo, lines]) => {
        const sortedLines = lines.slice().sort((a, b) => a.id - b.id);
        return sortedLines.map((sale, index) => `
        <tr>
            ${index === 0 ? `<td rowspan="${lines.length}">
                <strong>${escHtml(invoiceNo)}</strong>
                <button type="button" class="btn btn-secondary btn-sm" data-invoice-no="${escHtml(invoiceNo)}">🧾 Invoice</button>
            </td>` : ''}
            <td>${escHtml(sale.customer_name)}</td>
            <td>${escHtml(sale.product_name)}</td>
            <td>${sale.qty}</td>
            <td><strong>${formatCurrency(sale.total)}</strong></td>
            ${admin ? `<td><span style="color:#16a34a;font-weight:600;">${formatCurrency(sale.profit)}</span></td>` : ''}
            <td><span class="badge badge-secondary">${escHtml(sale.payment_method || 'Cash')}</span></td>
            <td>
                <div class="action-cell">
                    ${canEdit ? `<button class="btn btn-warning btn-sm" onclick="openEditSale(${sale.id})">✏️ Edit</button>` : ''}
                    ${canDelete ? `<button class="btn btn-danger btn-sm" onclick="deleteSale(${sale.id})">🗑️ Delete</button>` : ''}
                </div>
            </td>
        </tr>`).join('');
    }).join('');

    tbody.querySelectorAll('[data-invoice-no]').forEach(button => {
        button.addEventListener('click', () => printInvoiceByNo(button.dataset.invoiceNo));
    });
}

// ===== SALES BY PRODUCT =====
// A per-product summary of sales — grouped by product_name rather than product_id,
// since product_id goes null if the product itself is later deleted, but product_name
// stays on the sale either way. "History" shows every one of that product's sales
// (within the same From/To/Shop filter below) by date, newest first.
function populateSalesByProductShopFilter() {
    const select = document.getElementById('salesByProductShop');
    if (!select || select.options.length > 1) return; // already populated
    select.innerHTML = '<option value="">All Shops</option>' +
        _shops.map(s => `<option value="${s.id}">${escHtml(s.name)}</option>`).join('');
}

// Shared by the summary table and the History modal, so both always agree on what's
// currently in view.
function getFilteredSalesByProduct() {
    const from   = salesByProductFrom || salesByProductTo;
    const to     = salesByProductTo || salesByProductFrom;
    const shopId = salesByProductShopId ? Number(salesByProductShopId) : null;

    return _sales.filter(s => {
        if (shopId && s.shop_id !== shopId) return false;
        const d = (s.sale_date || '').slice(0, 10);
        if (from && d < from) return false;
        if (to && d > to) return false;
        return true;
    });
}

function renderSalesByProduct() {
    const tbody = document.getElementById('salesByProductBody');
    if (!tbody) return;

    populateSalesByProductShopFilter();

    const query = (document.getElementById('salesByProductSearch')?.value || '').toLowerCase().trim();
    const filteredSales = getFilteredSalesByProduct();

    const groups = Object.create(null);
    for (const s of filteredSales) {
        const name = s.product_name || 'Unknown';
        if (!groups[name]) groups[name] = { name, qty: 0, total: 0 };
        groups[name].qty   += Number(s.qty) || 0;
        groups[name].total += Number(s.total) || 0;
    }

    let rows = Object.values(groups).sort((a, b) => a.name.localeCompare(b.name));
    if (query) rows = rows.filter(r => r.name.toLowerCase().includes(query));

    if (!rows.length) {
        tbody.innerHTML = `<tr><td colspan="4"><div class="empty-state"><span class="empty-icon">🛒</span><p>${filteredSales.length ? 'No products match.' : 'No sales in this range.'}</p></div></td></tr>`;
        return;
    }

    tbody.innerHTML = rows.map(r => `<tr>
        <td><strong>${escHtml(r.name)}</strong></td>
        <td>${r.qty}</td>
        <td><strong>${formatCurrency(r.total)}</strong></td>
        <td><button class="btn btn-secondary btn-sm" data-product-history="${escHtml(r.name)}">📋 History</button></td>
    </tr>`).join('');

    tbody.querySelectorAll('[data-product-history]').forEach(btn => {
        btn.addEventListener('click', () => openProductSalesHistory(btn.dataset.productHistory));
    });
}

function openProductSalesHistory(productName) {
    setInner('productHistoryName', productName);
    const tbody = document.getElementById('productHistoryBody');
    if (tbody) {
        const sales = getFilteredSalesByProduct()
            .filter(s => (s.product_name || 'Unknown') === productName)
            .sort((a, b) => new Date(b.sale_date) - new Date(a.sale_date));

        tbody.innerHTML = sales.length
            ? sales.map(s => `<tr>
                <td>${escHtml(s.sale_date.slice(0, 16).replace('T', ' '))}</td>
                <td><strong>${escHtml(s.receipt_no)}</strong></td>
                <td>${escHtml(s.customer_name)}</td>
                <td>${s.qty}</td>
                <td><strong>${formatCurrency(s.total)}</strong></td>
                <td><span class="badge badge-secondary">${escHtml(s.payment_method || 'Cash')}</span></td>
            </tr>`).join('')
            : `<tr><td colspan="6"><div class="empty-state"><span class="empty-icon">🛒</span><p>No sales found.</p></div></td></tr>`;
    }
    openModal('productHistoryModal');
}

function renderSalesPagination(totalCount, totalPages) {
    const container = document.getElementById('salesPagination');
    if (!container) return;

    if (!totalCount) { container.innerHTML = ''; return; }

    const startItem = (salesPage - 1) * SALES_PER_PAGE + 1;
    const endItem    = Math.min(salesPage * SALES_PER_PAGE, totalCount);

    container.innerHTML = `
        <span class="pagination-info">Showing ${startItem}–${endItem} of ${totalCount}</span>
        <div style="display:flex;gap:0.5rem;align-items:center;">
            <button class="btn btn-secondary btn-sm" ${salesPage <= 1 ? 'disabled' : ''} onclick="changeSalesPage(${salesPage - 1})">← Prev</button>
            <span style="font-size:0.85rem;color:var(--text-light);">Page ${salesPage} of ${totalPages}</span>
            <button class="btn btn-secondary btn-sm" ${salesPage >= totalPages ? 'disabled' : ''} onclick="changeSalesPage(${salesPage + 1})">Next →</button>
        </div>`;
}

function changeSalesPage(page) {
    salesPage = page;
    renderRecentSales();
}

// ===== DELETE SALE =====
async function deleteSale(id) {
    const sale = _sales.find(s => s.id === id);
    if (!sale) return;

    showConfirm('Delete Sale', `Permanently delete receipt ${sale.receipt_no}? This cannot be undone.`, async () => {
        try {
            await api.delete(`/api/sales/${id}`);
            _sales = _sales.filter(s => s.id !== id);
            showToast(`Receipt ${sale.receipt_no} deleted.`, 'warning');
            renderRecentSales();
            renderSalesByProduct();
        } catch (err) {
            showToast(err.message, 'error');
        }
    });
}

// ===== EDIT SALE (date, customer name, payment method only) =====
let editingSaleId = null;

function openEditSale(id) {
    const sale = _sales.find(s => s.id === id);
    if (!sale) return;

    editingSaleId = id;
    document.getElementById('editSaleReceipt').textContent = sale.receipt_no;
    const dateInput = document.getElementById('editSaleDate');
    dateInput.max   = todayStr();
    dateInput.value = (sale.sale_date || '').split('T')[0];
    document.getElementById('editSaleCustomer').value = sale.customer_name === 'Walk-in Customer' ? '' : sale.customer_name;
    document.getElementById('editSalePayment').value  = sale.payment_method || 'Cash';

    openModal('editSaleModal');
}

async function saveEditSale() {
    if (!editingSaleId) return;

    const saleDate      = document.getElementById('editSaleDate').value;
    const customerName  = document.getElementById('editSaleCustomer').value.trim();
    const paymentMethod = document.getElementById('editSalePayment').value;

    if (!saleDate) { showToast('Please choose a sale date.', 'error'); return; }
    if (saleDate > todayStr()) { showToast('Sale date cannot be in the future.', 'error'); return; }

    try {
        const updated = await api.put(`/api/sales/${editingSaleId}`, {
            sale_date:      saleDate,
            customer_name:  customerName || 'Walk-in Customer',
            payment_method: paymentMethod,
        });
        const idx = _sales.findIndex(s => s.id === editingSaleId);
        if (idx !== -1) _sales[idx] = updated;
        showToast(`Receipt ${updated.receipt_no} updated.`, 'success');
        closeModal('editSaleModal');
        renderRecentSales();
    } catch (err) {
        showToast(err.message, 'error');
    }
}

// ===== POPULATE CUSTOMER DATALIST =====
function populateCustomerDatalist() {
    const list = document.getElementById('customerList');
    if (!list) return;
    list.innerHTML = _customers.map(c => `<option value="${escHtml(c.name)}">`).join('');
}

// ===== HELPERS =====
function setVal(id, val)   { const el = document.getElementById(id); if (el) el.textContent = val; }
function setInner(id, val) { const el = document.getElementById(id); if (el) el.textContent = val; }

function escHtml(str) {
    return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ===== INIT =====
document.addEventListener('DOMContentLoaded', async () => {
    await loadMyPermissions();
    try {
        [_products, _shops, _customers, _sales, _settings] = await Promise.all([
            api.get('/api/products'),
            api.get('/api/shops'),
            api.get('/api/customers'),
            api.get('/api/sales'),
            api.get('/api/settings').catch(() => ({})),
        ]);
    } catch (err) {
        showToast('Failed to load data: ' + err.message, 'error');
        _products = []; _shops = []; _customers = []; _sales = []; _settings = {};
    }

    const dateInput = document.getElementById('saleDate');
    if (dateInput) { dateInput.max = todayStr(); dateInput.value = todayStr(); }

    populateShopSelect();
    populateProductSelect();
    populateCustomerDatalist();
    renderRecentSales();
    renderSalesByProduct();
    updateAmountDisplay();
    updateReceiptPreview();

    // Hide deleted sales section — API uses hard-delete only
    const deletedSection = document.getElementById('deletedSalesSection');
    if (deletedSection) deletedSection.style.display = 'none';

    document.getElementById('productSelect')?.addEventListener('change', onProductChange);
    document.getElementById('saleShop')?.addEventListener('change', () => {
        resetSaleForm();
        populateProductSelect();
    });

    const qtyInput = document.getElementById('saleQty');
    qtyInput && qtyInput.addEventListener('input', () => {
        currentSale.qty = parseInt(qtyInput.value) || 1;
        updateAmountDisplay();
        updateReceiptPreview();
    });

    document.getElementById('customerName')?.addEventListener('input', updateReceiptPreview);
    document.getElementById('creditAmountPaid')?.addEventListener('input', updateAmountDisplay);

    document.querySelectorAll('.payment-method-btn').forEach(btn => {
        btn.addEventListener('click', () => selectPaymentMethod(btn.dataset.method));
    });

    document.getElementById('recordSaleBtn')?.addEventListener('click', recordSale);
    document.getElementById('saveEditSaleBtn')?.addEventListener('click', saveEditSale);

    const recentFilters = ['recentSalesDateFilter', 'recentSalesTo', 'recentSalesShop']
        .map(id => document.getElementById(id));
    function applyRecentFilters() {
        salesDateFilter = recentFilters[0]?.value || '';
        salesEndDate = recentFilters[1]?.value || '';
        recentShopId = isAdmin() ? recentFilters[2]?.value || '' : '';
        salesPage = 1;
        renderRecentSales();
    }
    recentFilters.forEach(input => input?.addEventListener('change', applyRecentFilters));
    document.getElementById('clearSalesDateFilterBtn')?.addEventListener('click', () => {
        for (const input of recentFilters) if (input) input.value = '';
        applyRecentFilters();
    });
    document.getElementById('salesByProductSearch')?.addEventListener('input', renderSalesByProduct);
    document.getElementById('salesByProductFrom')?.addEventListener('change', e => {
        salesByProductFrom = e.target.value;
        renderSalesByProduct();
    });
    document.getElementById('salesByProductTo')?.addEventListener('change', e => {
        salesByProductTo = e.target.value;
        renderSalesByProduct();
    });
    document.getElementById('salesByProductShop')?.addEventListener('change', e => {
        salesByProductShopId = e.target.value;
        renderSalesByProduct();
    });
    document.getElementById('clearSalesByProductFilterBtn')?.addEventListener('click', () => {
        salesByProductFrom = ''; salesByProductTo = ''; salesByProductShopId = '';
        const fromEl = document.getElementById('salesByProductFrom');
        const toEl   = document.getElementById('salesByProductTo');
        const shopEl = document.getElementById('salesByProductShop');
        const searchEl = document.getElementById('salesByProductSearch');
        if (fromEl) fromEl.value = '';
        if (toEl) toEl.value = '';
        if (shopEl) shopEl.value = '';
        if (searchEl) searchEl.value = '';
        renderSalesByProduct();
    });
    document.getElementById('printReceiptBtn')?.addEventListener('click', () => {
        if (!lastInvoice) { showToast('Record the sale before printing its receipt.', 'error'); return; }
        printInvoiceByNo(lastInvoice.invoiceNo);
    });
    document.getElementById('addToInvoiceBtn')?.addEventListener('click', addToInvoice);
    document.getElementById('saleDate')?.addEventListener('change', updateReceiptPreview);
    document.getElementById('creditAmountPaid')?.addEventListener('input', updateReceiptPreview);
    document.getElementById('newSaleBtn')?.addEventListener('click', () => {
        resetSaleForm();
        updateReceiptPreview();
    });
});
