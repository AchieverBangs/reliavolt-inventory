const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('commission preview and repayment retry preserve entered details', async () => {
    const read = file => fs.readFileSync(path.join(__dirname,'../..',file),'utf8');
    const source = read('worker-loans.js');
    assert.equal(source,read('Reliavolt-Inventory-Frontend/js/worker-loans.js'));
    const nodes = {};
    const el = id => nodes[id] ||= {
        value:'', textContent:'', addEventListener(){}, focus(){}, querySelector:()=>el(id+'Button'),
        replaceChildren(){ this.value=''; },
        insertRow:()=>({insertCell:()=>({})})
    };
    const loan = {id:1,amount:'20',balance:'20',issued_on:'2026-10-15'};
    const data = {loans:[loan],workers:[],payments:[]};
    let saves = 0;
    const api = {
        get:async url => url === '/api/worker-loans' ? data :
            {start:'2026-10-15',end:'2026-11-15',remaining:'9.00',earlier:[{start:'2026-09-01',end:'2026-10-15',remaining:'7.00',snapshot:'5.00',confirmed:true,staffConfirmed:true}]},
        post:async (url,body) => {
            assert.equal(url,'/api/worker-loans/1/repayments');
            assert.equal(body.method,'Commission');
            saves++;
            if (saves === 2) { assert.equal(body.commissionStart,'2026-09-01'); assert.equal(body.received,'2.00'); }
            if (saves === 1) throw Error('Insufficient commission');
            return {saved:true};
        }
    };
    vm.runInNewContext(source,{
        document:{getElementById:el,addEventListener:(_,fn)=>fn()},
        api,isAdmin:()=>true,formatCurrency:String,Option:function(){}
    });
    await new Promise(resolve=>setImmediate(resolve));
    el('loan').value='1';
    el('loan').onchange();
    el('paid').value='2026-10-21';
    el('method').value='Commission';
    await el('method').onchange();
    assert.match(el('commissionHint').textContent,/9.00/);
    const submit = () => el('payLoan').onsubmit({target:el('payLoan'),preventDefault(){}});
    el('payment').value='10';
    await submit();
    assert.equal(el('payment').value,'10');
    assert.equal(el('repaymentStatus').textContent,'Insufficient commission');
    assert.equal(el('periodField').hidden,false);
    el('commissionPeriod').value='2026-09-01';
    el('commissionPeriod').onchange();
    assert.match(el('commissionHint').textContent,/5.00/);
    el('payment').value='3';
    await submit();
    assert.equal(saves,1);
    el('commissionReceived').value='2.00';
    el('alreadyWithheld').checked=true;
    await Promise.all([submit(),submit()]);
    assert.equal(saves,2);
    assert.match(el('repaymentStatus').textContent,/already withheld/);
    el('loan').value='1';
    el('method').value='Already Deducted from Commission';
    el('payment').value='4';
    await el('method').onchange();
    assert.equal(el('receiptField').hidden,true);
    assert.match(el('manualPreview').textContent,/16/);
    await submit();
    assert.equal(saves,2);
    el('manualConfirmed').checked=true;
    el('remarks').value=' Sample ';
    let sent;
    api.post=async (_,body)=>{ sent=body; return {saved:true}; };
    await submit();
    assert.equal(sent.withheld,true);
    assert.equal(sent.remarks,'Sample');
    assert.equal(sent.received,undefined);
    assert.equal(sent.commissionStart,undefined);
    assert.equal(el('manualConfirmed').checked,false);
});
