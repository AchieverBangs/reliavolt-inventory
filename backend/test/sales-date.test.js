const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

for (const file of ['sales.js','Reliavolt-Inventory-Frontend/js/sales.js']) {
    test(file + ' filters product history and totals all pages for one date', () => {
        const nodes = {};
        const document = {
            addEventListener() {},
            getElementById(id) { return nodes[id] ||= {querySelectorAll:()=>[]}; }
        };
        const day = '2026-11-02';
        const rows = Array.from({length:12}, (_,i) => ({
            receipt_no:String(i), invoice_no:String(i || 1), product_name:'Battery', total:'2.50', qty:1, shop_id:1,
            sale_date:day + (i ? 'T23:59:59Z' : 'T00:00:00Z')
        }));
        rows.push(...['2026-11-01','2026-11-03'].map(date => ({
            sale_date:date+'T12:00:00Z', total:100, product_name:'Battery', shop_id:2
        })));
        const ctx = vm.createContext({document,rows,day,isAdmin:()=>true,can:()=>false,
            formatCurrency:String,openModal() {}});
        const run = code => vm.runInContext(code,ctx);
        run(fs.readFileSync(path.resolve(__dirname,'../..',file),'utf8'));
        run('_sales=rows; salesByProductFrom=day; openProductSalesHistory("Battery")');
        assert.equal(nodes.productHistoryBody.innerHTML.match(/2026-11-02/g).length,12);
        assert.doesNotMatch(nodes.productHistoryBody.innerHTML,/2026-11-0[13]/);
        assert.equal(run('salesByProductFrom=""; salesByProductTo=day; getFilteredSalesByProduct().length'),12);
        assert.equal(run('salesByProductFrom="2026-11-01"; getFilteredSalesByProduct().length'),13);
        assert.equal(run('salesByProductShopId="1"; getFilteredSalesByProduct().length'),12);
        run('salesDateFilter=day; renderRecentSales()');
        assert.match(nodes.recentSalesTotal.textContent,/2026-11-02.*30$/);
        run('changeSalesPage(2)');
        assert.match(nodes.recentSalesTotal.textContent,/30$/);
        run('salesDateFilter="2026-11-01"; salesEndDate="2026-11-03"; renderRecentSales()');
        assert.match(nodes.recentSalesTotal.textContent,/230$/);
        run('recentShopId="2"; renderRecentSales()');
        assert.match(nodes.recentSalesTotal.textContent,/200$/);
        run('salesEndDate=day; renderRecentSales()');
        assert.match(nodes.recentSalesTotal.textContent,/100$/);
        run('salesDateFilter="2026-11-04"; renderRecentSales()');
        assert.match(nodes.recentSalesTotal.textContent,/End date/);
        run('salesEndDate=""; recentShopId=""; renderRecentSales()');
        assert.match(nodes.recentSalesTotal.textContent,/ - 0$/);
    });
}
