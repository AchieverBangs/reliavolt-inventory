const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

test('personal dashboard shows changed payments, dismisses reminders and allows reopening', async () => {
    const source = fs.readFileSync(path.resolve(__dirname,'../../my-loans.js'),'utf8');
    assert.equal(source,fs.readFileSync(path.resolve(__dirname,'../../Reliavolt-Inventory-Frontend/js/my-loans.js'),'utf8'));
    const storage = () => {
        const map = new Map();
        return { getItem:k=>map.get(k), setItem:(k,v)=>map.set(k,v) };
    };
    const localStorage = storage();
    const sessionStorage = storage();
    const loan = {id:3,amount:'50',balance:'30',issued_on:'2026-10-01',
        payments:[{id:1,amount:'20',date:'2026-10-02',method:'Cash'}]};
    async function visit() {
        const events = {};
        const lines = [];
        const node = {
            append(child) { if (child.textContent) lines.push(child.textContent); },
            style:{}, replaceChildren() { lines.length=0; },
            addEventListener(name,fn) { events[name]=fn; },
            showModal() { events.visible=true; }
        };
        vm.runInNewContext(source, {
            document:{...node,getElementById:()=>node,createElement:()=>({...node})},
            getTokenPayload:()=>({id:7}), api:{get:async()=>[loan]}, formatCurrency:String,
            localStorage,sessionStorage
        });
        events.DOMContentLoaded();
        await new Promise(resolve=>setImmediate(resolve));
        return {events,lines};
    }
    const first = await visit();
    assert.ok(first.events.visible);
    assert.match(first.lines.join(' '),/20 was paid by cash/);
    first.events.close();
    assert.ok(!(await visit()).events.visible);
    loan.balance='0';
    loan.payments.unshift({id:2,amount:'30',date:'2026-10-03',method:'Commission'});
    const final = await visit();
    assert.ok(final.events.visible);
    assert.match(final.lines.join(' '),/30 was deducted from your commission/);
    assert.ok(final.lines.includes('Paid in full'));
    final.events.close();
    const manual = await visit();
    assert.ok(!manual.events.visible);
    await manual.events.click();
    assert.ok(manual.events.visible);
    loan.payments.unshift({id:3,amount:'4',date:'2026-11-17',method:'Already Deducted from Commission'});
    const past = await visit();
    assert.match(past.lines.join(' '),/4 previously withheld.*No additional deduction/);
});
