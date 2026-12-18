const SALES_PER_PAGE = 10;
let salesPage = 1;
let salesDateFilter = '';
let salesEndDate = '';
let recentShopId = '';

let salesByProductFrom   = '';
let salesByProductTo     = '';
let salesByProductShopId = '';
// ===== STATE =====
let _products  = [];
let _shops     = [];
let _customers = [];
let _sales     = [];
let _settings  = {};

let currentSale = {
    productId:     null,
    qty:           1,
    unitPrice:     0,
    unitCost:      0,
    paymentMethod: 'Cash',
    receiptNo:     '—',
};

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
    currentSale.unitCost  = parseFloat(opt.dataset.cost);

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
function updateAmountDisplay() {
    const qty    = currentSale.qty || 1;
    const total  = currentSale.unitPrice * qty;
    const cost   = currentSale.unitCost  * qty;
    const profit = total - cost;

    setVal('displayUnitPrice', formatCurrency(currentSale.unitPrice));
    setVal('displayQty',       qty);
    setVal('displayTotal',     formatCurrency(total));
    setVal('displayProfit',    formatCurrency(profit));
    setVal('displayCost',      formatCurrency(cost));
}

// ===== PAYMENT METHOD =====
function selectPaymentMethod(method) {
    currentSale.paymentMethod = method;
    document.querySelectorAll('.payment-method-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.method === method);
    });
    updateReceiptPreview();
}

// ===== RECEIPT PREVIEW =====
function updateReceiptPreview() {
    const qty    = currentSale.qty || 1;
    const total  = currentSale.unitPrice * qty;
    const product = currentSale.productId ? _products.find(p => p.id === currentSale.productId) : null;
    const customerName = document.getElementById('customerName')?.value.trim() || '—';

    setInner('receiptCompanyName', escHtml(_settings.company_name || 'Reliavolt Supply'));
    setInner('receiptNo',          currentSale.receiptNo || '—');
    setInner('receiptDate',        formatDateTime(new Date().toISOString()));
    setInner('receiptCustomer',    escHtml(customerName));
    setInner('receiptPayment',     currentSale.paymentMethod);
    setInner('receiptProductName', product ? escHtml(product.name) : '—');
    setInner('receiptQty',         qty);
    setInner('receiptUnitPrice',   product ? formatCurrency(currentSale.unitPrice) : '—');
    setInner('receiptSubtotal',    formatCurrency(total));
    setInner('receiptTotal',       formatCurrency(total));
    setInner('receiptFooterText',  _settings.receipt_footer || 'Thank you for your business!');
}

// ===== RECORD SALE =====
async function recordSale() {
    if (!currentSale.productId) { showToast('Please select a product.', 'error'); return; }

    const qty          = parseInt(document.getElementById('saleQty').value) || 1;
    const customerName = document.getElementById('customerName').value.trim();
    const paymentMethod = currentSale.paymentMethod;

    if (qty < 1) { showToast('Quantity must be at least 1.', 'error'); return; }

    const product = _products.find(p => p.id === currentSale.productId);
    if (!product) { showToast('Product not found.', 'error'); return; }
    if (product.quantity < qty) { showToast(`Only ${product.quantity} units available in stock.`, 'warning'); return; }

    try {
        const sale = await api.post('/api/sales', {
            product_id:     currentSale.productId,
            customer_name:  customerName || 'Walk-in Customer',
            qty,
            payment_method: paymentMethod,
        });

        // Update local product quantity and sales list
        const pidx = _products.findIndex(p => p.id === currentSale.productId);
        if (pidx !== -1) _products[pidx].quantity -= qty;

        _sales.unshift(sale);

        currentSale.receiptNo = sale.receipt_no;
        updateReceiptPreview();

        showToast(`Sale recorded! Receipt: ${sale.receipt_no}`, 'success');
        renderRecentSales();
        renderSalesByProduct();
        resetSaleForm();
        populateProductSelect();
    } catch (err) {
        showToast(err.message, 'error');
    }
}

function resetSaleForm() {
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

    clearProductInfo();
    updateAmountDisplay();
    updateReceiptPreview();
}

// ===== RECENT SALES TABLE =====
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

    const filtered = _sales.filter(matchesRecentSale);

    const cents = filtered.reduce((sum, sale) => sum + Math.round(Number(sale.total) * 100), 0);
    setInner('recentSalesTotal', salesEndDate && salesDateFilter > salesEndDate ? 'End date must be on or after the start date.' : 'Total sales ' + range + ' - ' + formatCurrency(cents / 100));

        const totalPages = Math.max(1, Math.ceil(filtered.length / SALES_PER_PAGE));
    if (salesPage > totalPages) salesPage = totalPages;
    if (salesPage < 1) salesPage = 1;

    const startIdx = (salesPage - 1) * SALES_PER_PAGE;
    const sales = filtered.slice(startIdx, startIdx + SALES_PER_PAGE);

    renderSalesPagination(filtered.length, totalPages);


    if (!sales.length) {
        tbody.innerHTML = `<tr><td colspan="8"><div class="empty-state"><span class="empty-icon">🛒</span><p>No sales recorded yet.</p></div></td></tr>`;
        return;
    }

    tbody.innerHTML = sales.map(s => `
        <tr>
            <td><strong>${escHtml(s.receipt_no)}</strong></td>
            <td>${escHtml(s.customer_name)}</td>
            <td>${escHtml(s.product_name)}</td>
            <td>${s.qty}</td>
            <td><strong>${formatCurrency(s.total)}</strong></td>
            <td><span style="color:#16a34a;font-weight:600;">${formatCurrency(s.profit)}</span></td>
            <td><span class="badge badge-secondary">${escHtml(s.payment_method || 'Cash')}</span></td>
            <td>
                ${isAdmin() ? `<button class="btn btn-danger btn-sm" onclick="deleteSale(${s.id})">🗑️ Delete</button>` : '—'}
            </td>
        </tr>`).join('');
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

    document.querySelectorAll('.payment-method-btn').forEach(btn => {
        btn.addEventListener('click', () => selectPaymentMethod(btn.dataset.method));
    });

    document.getElementById('recordSaleBtn')?.addEventListener('click', recordSale);
    document.getElementById('printReceiptBtn')?.addEventListener('click', () => window.print());
    document.getElementById('newSaleBtn')?.addEventListener('click', () => {
        resetSaleForm();
        updateReceiptPreview();
    });
});
