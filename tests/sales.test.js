const { suite, GOOD_TESTS } = require('./helper');

suite('Savdo: buyurtma, avans, sotuv, qarz', async ({ c, stock, ok }) => {
    const j = JSON.stringify;
    const P = async (n, b) => (await c('POST', '/products', { name: n, unit: 'dona', ...b })).b.id;
    const mv = (id, q, t = 'in') => c('POST', '/inventory-movements', { productId: id, type: t, quantity: q });
    const m = await P('Metall', { purchasePrice: 10 }),
        f = await P('Drobilka', { sellingPrice: 1000 }),
        x = await P('Elak', { purchasePrice: 5 });
    await mv(m, 1000);
    await mv(x, 10);
    const e = (await c('POST', '/employees', { name: 'Ali', salary: 1 })).b.id,
        r = (await c('POST', '/production/recipes', { name: 'R', finishedProductId: f, materials: [{ productId: m, qtyPerUnit: 10 }] })).b.id;
    const us = (await c('POST', '/production/units', { recipeId: r, quantity: 4, date: '2026-12-01' })).b;
    const fin = async (u) => {
        for (let s = 1; s <= 8; s++)
            await c('POST', '/production/units/' + u.id + '/stage', { tests: GOOD_TESTS, stage: s, result: 'pass', employeeId: e, hours: 1 });
    };
    for (const u of us.slice(0, 3)) await fin(u);
    const cl = (await c('POST', '/clients', { name: 'Fermer' })).b.id;
    const stat = async () => {
        const s = (await c('GET', '/statistics')).b;
        return [s.totalIncome, s.totalExpense];
    };
    ok('mijozsiz 400', (await c('POST', '/sales', { lineItems: [{ productId: f, quantity: 1, price: 1 }] })).s, 400);
    ok('narxsiz 400', (await c('POST', '/sales', { clientId: cl, lineItems: [{ productId: f, quantity: 1 }] })).s, 400);
    const mk = (q, ex = []) =>
        c('POST', '/sales', { clientId: cl, date: '2026-12-24', lineItems: [{ productId: f, quantity: q, price: 1000 }, ...ex] });
    const o = (await mk(2, [{ productId: x, quantity: 4, price: 10 }])).b;
    ok('buyurtma', [/^BYU-2026-0001$/.test(o.number), o.total, o.remaining, o.status], [true, 2284.8, 2284.8, 'open']);
    ok('buyurtma ombor/daromadga tegmaydi', [await stock(f), await stat()], [3, [0, 0]]);
    let a = await c('POST', '/sales/' + o.id + '/payments', { amount: 685.44, date: '2026-12-24', method: 'cash' });
    ok('avans 30%', [a.s, a.b.paid, a.b.remaining], [200, 685.44, 1599.36]);
    ok('avans daromad emas', await stat(), [0, 0]);
    ok("avansli buyurtma bekor bo'lmaydi", (await c('DELETE', '/sales/' + o.id)).s, 400);
    const inv = (id, unitIds) => c('POST', '/sales/' + id + '/invoice', { date: '2026-12-24', unitIds });
    ok('seriyasiz 400', (await inv(o.id, [])).s, 400);
    ok('kam seriya 400', (await inv(o.id, [us[0].id])).s, 400);
    ok(
        'ortiqcha 400',
        (
            await inv(
                o.id,
                us.slice(0, 3).map((u) => u.id)
            )
        ).s,
        400
    );
    ok("sinovdan o'tmagan 400", (await inv(o.id, [us[0].id, us[3].id])).s, 400);
    ok('takror id 400', (await inv(o.id, [us[0].id, us[0].id])).s, 400);
    ok('ombor tegilmadi', await stock(f), 3);
    const two = await Promise.all([inv(o.id, [us[0].id, us[1].id]), inv(o.id, [us[0].id, us[1].id])]);
    ok('parallel sotish bitta', two.map((q) => q.s).sort(), [200, 400]);
    const s = (await c('GET', '/sales/' + o.id)).b;
    ok('sotildi', [s.status, s.paid, s.lineItems[0].serials, s.invoice.number], ['sold', 685.44, ['DR-2026-0001', 'DR-2026-0002'], 'HF-2026-0001']);
    ok('ombor', [await stock(f), await stock(x)], [1, 6]);
    ok('daromad+tannarx', await stat(), [2284.8, 220]);
    const t = (await c('GET', '/transactions')).b.find((q) => q.type === 'payment');
    ok('provodka', [t.debitAccount, t.creditAccount, t.amount], ['5010', '4010', 685.44]);
    ok('sotilgan belgi', (await c('GET', '/production/units')).b.map((q) => [q.serial, q.sold]).sort(), [
        ['DR-2026-0001', 1],
        ['DR-2026-0002', 1],
        ['DR-2026-0003', 0],
        ['DR-2026-0004', 0]
    ]);
    const o2 = (await mk(1)).b;
    ok('sotilgan seriya yana sotilmaydi', (await inv(o2.id, [us[0].id])).s, 400);
    ok(
        "ro'yxatda faqat 3",
        (await c('GET', '/sales/' + o2.id)).b.availableUnits[f].map((q) => q.serial),
        ['DR-2026-0003']
    );
    const un = (await c('GET', '/production/units')).b.find((q) => q.id === us[0].id);
    ok('sotilgan dona buyurtmasi bekor emas', (await c('DELETE', '/production/orders/' + un.orderId)).s, 400);
    ok("ortiq to'lov 400", (await c('POST', '/sales/' + o.id + '/payments', { amount: 1599.37 })).s, 400);
    ok('manfiy', (await c('POST', '/sales/' + o.id + '/payments', { amount: -1 })).s, 400);
    const pp = await Promise.all([1, 2].map(() => c('POST', '/sales/' + o.id + '/payments', { amount: 1599.36, date: '2026-12-25' })));
    ok("parallel to'lov bitta", pp.map((q) => q.s).sort(), [200, 400]);
    ok('qarz 0', (await c('GET', '/sales/' + o.id)).b.remaining, 0);
    ok("daromad o'zgarmadi", await stat(), [2284.8, 220]);
    ok(
        "ro'yxat va bitta savdo bir xil",
        (await c('GET', '/sales')).b.find((q) => q.id === o.id).payments,
        (await c('GET', '/sales/' + o.id)).b.payments
    );
    ok('buyurtma fakturasi alohida savdo emas', (await c('GET', '/sales/' + s.invoice.id)).s, 404);
    ok('yetkazish sotuvdan oldin 400', (await c('PUT', '/sales/' + o2.id + '/delivery', {})).s, 400);
    const d = (await c('PUT', '/sales/' + o.id + '/delivery', { date: '2026-12-26', address: 'Samarqand', receiver: 'Vali' })).b;
    ok('yetkazildi', [d.status, d.invoice.deliveryAddress], ['delivered', 'Samarqand']);
    ok("to'lovli faktura bekor 400", (await c('DELETE', '/invoices/' + d.invoice.id)).s, 400);
    await c('DELETE', '/transactions/' + d.payments[1].id);
    ok("to'lov bekor -> qarz", (await c('GET', '/sales/' + o.id)).b.remaining, 1599.36);
    ok('faktura bekor', (await c('DELETE', '/invoices/' + d.invoice.id)).s, 200);
    const b = (await c('GET', '/sales/' + o.id)).b;
    ok(
        'buyurtma qayta ochiq, avans joyida',
        [b.status, b.paid, b.availableUnits[f].length, await stock(f), await stat()],
        ['open', 685.44, 3, 3, [0, 0]]
    );
    ok('qayta sotish', [(await inv(o.id, [us[1].id, us[2].id])).b.invoice.number], ['HF-2026-0002']);
    ok("bo'sh buyurtma bekor", (await c('DELETE', '/sales/' + o2.id)).s, 200);
    ok("ro'yxat", (await c('GET', '/sales')).b.length, 1);
    await mv(f, 2);
    const o3 = (await mk(3)).b;
    ok('aralash: 1 seriya shart', [(await inv(o3.id, [])).s, (await inv(o3.id, [us[0].id])).s, await stock(f)], [400, 200, 0]);
    ok('payment turi yopiq', (await c('POST', '/transactions', { type: 'payment', amount: 5 })).s, 400);
    ok(
        "orderId soxtalab bo'lmaydi",
        (await c('POST', '/invoices', { orderId: o.id, lineItems: [{ productId: x, quantity: 1, price: 1 }] })).b.orderId,
        ''
    );
    const many = await Promise.all(Array.from({ length: 12 }, () => mk(1)));
    ok('12 parallel raqam', new Set(many.map((q) => q.b.number)).size, 12);
    const snap = async () => j((await c('GET', '/sales')).b),
        z = await snap(),
        bk = (await c('GET', '/backup')).b;
    for (const q of many) await c('DELETE', '/sales/' + q.b.id);
    const rs = await c('POST', '/backup/restore', bk);
    ok('zaxira', [rs.s, (await snap()) === z], [200, true]);
    ok('jurnal', (await c('GET', '/activity-log')).b.map((q) => q.description).filter((q) => /^Savdo BYU-2026-0001/.test(q)).length, 5);
});
