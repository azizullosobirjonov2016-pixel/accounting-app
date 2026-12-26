const { suite, GOOD_TESTS } = require('./helper');

suite('Kafolat', async ({ c, as, createRoles, stock, ok }) => {
    const T = await createRoles(['foreman', 'storekeeper', 'seller', 'accountant']);
    const P = async (name, purchasePrice) => (await c('POST', '/products', { name, unit: 'dona', purchasePrice })).b.id;
    const m = await P('Metall', 10),
        f = await P('Drobilka'),
        bp = await P('Podshipnik', 7771);
    for (const [id, q] of [
        [m, 500],
        [bp, 5]
    ])
        await c('POST', '/inventory-movements', { productId: id, type: 'in', quantity: q });
    const e = (await c('POST', '/employees', { name: 'Ali', salary: 1 })).b.id,
        r = (await c('POST', '/production/recipes', { name: 'R', finishedProductId: f, materials: [{ productId: m, qtyPerUnit: 10 }] })).b.id;
    const us = (await c('POST', '/production/units', { recipeId: r, quantity: 3 })).b;
    for (const u of us)
        for (let s = 1; s <= 8; s++)
            await c('POST', '/production/units/' + u.id + '/stage', { tests: GOOD_TESTS, stage: s, result: 'pass', employeeId: e, hours: 1 });
    const cl = (await c('POST', '/clients', { name: 'Fermer', phone: '901' })).b.id;
    const sell = (u, date) =>
        c('POST', '/invoices', { clientId: cl, date, unitIds: [u.id], lineItems: [{ productId: f, quantity: 1, price: 1000 }] });
    const [a, b, n] = us;
    ok('sotilmagan 400', (await c('GET', '/warranty/unit/' + a.serial)).s, 400);
    const ia = (await sell(a, '2026-12-01')).b;
    await sell(b, '2024-02-29');
    let z = (await as(T.seller, 'GET', '/warranty/unit/' + a.serial.toLowerCase())).b;
    ok('muddat', [z.soldAt, z.warrantyUntil, z.buyer, z.buyerPhone, z.warrantyMonths], ['2026-12-01', '2027-12-01', 'Fermer', '901', 12]);
    ok('kabisa', (await c('GET', '/warranty/unit/' + b.serial)).b.warrantyUntil, '2025-02-28');
    await c('PUT', '/settings', { warrantyMonths: 3 });
    ok('sozlama eski sotuvga tegmaydi', (await c('GET', '/warranty/unit/' + a.serial)).b.warrantyUntil, '2027-12-01');
    z = (await c('GET', '/quality/' + a.serial)).b;
    ok('pasportda', [z.buyer, z.warrantyUntil, z.warrantyMonths], ['Fermer', '2027-12-01', 12]);
    const O = (x, y = {}, t = T.seller) => as(t, 'POST', '/warranty', { serial: x.serial, date: '2026-12-24', complaint: 'Shovqin', ...y });
    for (const [k, y] of [
        ['shikoyatsiz', { complaint: ' ' }],
        ['sana', { date: '24.12.2026' }],
        ["sana yo'q kun", { date: '2026-13-01' }],
        ['sotuvdan oldin', { date: '2026-11-30' }],
        ['sotilmagan', { serial: n.serial }]
    ])
        ok(k + ' 400', (await O(a, y)).s, 400);
    ok("yo'q 404", (await O({ serial: 'NOPE' })).s, 404);
    const two = await Promise.all([O(a), O(a)]);
    ok('ikki marta bosish', two.map((x) => x.s).sort(), [200, 400]);
    const k = two.find((x) => x.s == 200).b;
    ok('raqam', [k.number, k.covered, k.phone, k.status], ['KF-2026-0001', true, '901', 'open']);
    const C = (id, y, t = T.foreman) => as(t, 'POST', '/warranty/' + id + '/close', { result: 'free', resolution: 'Almashtirildi', ...y });
    ok('sotuvchi yopolmaydi', (await C(k.id, {}, T.seller)).s, 403);
    for (const y of [
        { resolution: '' },
        { result: 'x' },
        { parts: 'x' },
        { parts: [{ productId: 'x', quantity: 1 }] },
        { parts: [{ productId: bp, quantity: -1 }] },
        { parts: [{ productId: bp, quantity: 'a' }] },
        { parts: [null] },
        {
            parts: [
                { productId: bp, quantity: 3 },
                { productId: bp, quantity: 3 }
            ]
        },
        { result: 'rejected', parts: [{ productId: bp, quantity: 1 }] }
    ])
        ok('yaroqsiz ' + JSON.stringify(y).slice(0, 40), (await C(k.id, y)).s, 400);
    ok('qoldiq tegilmadi', await stock(bp), 5);
    const x0 = (await c('GET', '/statistics')).b;
    const par = await Promise.all([C(k.id, { parts: [{ productId: bp, quantity: 2 }] }), C(k.id, { parts: [{ productId: bp, quantity: 2 }] })]);
    ok('ikki marta yopish', [par.map((x) => x.s).sort(), await stock(bp)], [[200, 400], 3]);
    ok(
        "usta narx ko'rmaydi",
        /7771|15542|cost/.test(
            JSON.stringify([par, (await as(T.foreman, 'GET', '/warranty')).b, (await as(T.seller, 'GET', '/warranty/unit/' + a.serial)).b])
        ),
        false
    );
    const x1 = (await c('GET', '/statistics')).b;
    ok('xarajat', x1.totalExpense - x0.totalExpense, 15542);
    const tr = (await c('GET', '/transactions')).b.filter((t) => t.category == 'warranty');
    ok(
        'provodka',
        tr.map((t) => [t.debitAccount, t.creditAccount, t.amount]),
        [['9030', '2710', 15542]]
    );
    ok(
        'harakat',
        (await c('GET', '/inventory-movements')).b.filter((q) => /KF-/.test(q.description)).map((q) => q.quantity),
        [-2]
    );
    const l = (await O(b)).b;
    ok("muddati o'tgan", l.covered, false);
    ok('usta bepul 400', (await C(l.id, {})).s, 400);
    ok('usta pullik', (await C(l.id, { result: 'paid' })).b.result, 'paid');
    const l2 = (await O(b)).b;
    ok('rahbar bepul', (await c('POST', '/warranty/' + l2.id + '/close', { result: 'free', resolution: 'ok' })).s, 200);
    // band qism
    await c('POST', '/sales', { clientId: cl, date: '2026-12-24', lineItems: [{ productId: bp, quantity: 3, price: 1 }] });
    const q = (await O(a)).b;
    ok('band qism ustaga 400', /band/.test((await C(q.id, { parts: [{ productId: bp, quantity: 1 }] })).b.error), true);
    ok('rad', (await C(q.id, { result: 'rejected', resolution: "noto'g'ri ishlatilgan" })).b.result, 'rejected');
    ok('usta bekor qilolmaydi', (await as(T.foreman, 'DELETE', '/warranty/' + k.id)).s, 403);
    await Promise.all([c('DELETE', '/warranty/' + k.id), c('DELETE', '/warranty/' + k.id)]);
    ok(
        'bekor: qaytdi',
        [await stock(bp), (await c('GET', '/statistics')).b.totalExpense - x0.totalExpense, (await c('GET', '/warranty')).b.length],
        [5, 0, 3]
    );
    const rs = {};
    for (const t in T) rs[t] = [(await as(T[t], 'GET', '/warranty')).s, (await O(n, {}, T[t])).s];
    ok('rollar', rs, { foreman: [200, 400], storekeeper: [403, 403], seller: [200, 400], accountant: [200, 403] });
    const bk = (await c('GET', '/backup')).b;
    ok('zaxirada', bk.warrantyClaims.length, 4);
    ok('tiklash', (await c('POST', '/backup/restore', bk)).s, 200);
    ok('tiklangach', (await c('GET', '/warranty')).b.length, 3);
    await c('DELETE', '/invoices/' + ia.id);
    ok("sotuv bekor -> kafolat yo'q", (await c('GET', '/warranty/unit/' + a.serial)).s, 400);
    ok(
        'jurnal',
        (await c('GET', '/activity-log')).b.some?.((q) => /Kafolat murojaati KF-2026-0001 yopildi/.test(q.description)),
        true
    );
});
