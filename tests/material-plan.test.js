const { suite } = require('./helper');

suite('Material band qilish', async ({ c, as, createRoles, stock, ok }) => {
    const T = await createRoles(['foreman', 'storekeeper', 'seller', 'accountant']);
    const P = async (n, b) => (await c('POST', '/products', { name: n, unit: 'kg', ...b })).b.id,
        mv = (id, q, t = 'in') => c('POST', '/inventory-movements', { productId: id, type: t, quantity: q });
    const m = await P('Polat', { purchasePrice: 7771 }),
        bolt = await P('Bolt', { purchasePrice: 5 }),
        rot = await P('Rotor'),
        f = await P('Drobilka', { unit: 'dona' }),
        el = await P('Elak');
    await mv(m, 250);
    await mv(bolt, 100);
    await mv(f, 1);
    const R = async (fp, ms) =>
        (
            await c('POST', '/production/recipes', {
                name: 'R' + fp,
                finishedProductId: fp,
                materials: ms.map(([productId, qtyPerUnit]) => ({ productId, qtyPerUnit }))
            })
        ).b.id;
    const rr = await R(rot, [[m, 30]]),
        rf = await R(f, [
            [m, 70.5],
            [bolt, 20],
            [rot, 1]
        ]),
        re = await R(el, [[m, 1]]);
    const cl = (await c('POST', '/clients', { name: 'X' })).b.id,
        O = (q, due, p = f) =>
            c('POST', '/sales', { clientId: cl, date: '2026-12-24', dueDate: due, lineItems: [{ productId: p, quantity: q, price: 1 }] });
    const pl = async () => (await c('GET', '/material-plan')).b,
        rs = async () => Object.fromEntries((await c('GET', '/products')).b.filter((p) => p.reserved).map((p) => [p.name, p.reserved]));
    ok("bo'sh reja", await pl(), { toProduce: [], purchase: [] });
    const a = (await O(2, '2027-02-01')).b;
    ok(
        'A: 1 tayyor + 1 ishlab',
        [a.material.toProduce.map((x) => [x.name, x.quantity]), a.material.shortages],
        [
            [
                ['Drobilka', 1],
                ['Rotor', 1]
            ],
            []
        ]
    );
    ok('band A', await rs(), { Bolt: 20, Drobilka: 1, Polat: 100.5 });
    const b = (await O(3, '2027-01-01')).b;
    let p = await pl();
    // jami 5: 1 tayyor + 4 ishlab: polat 4*100.5=402, bor 250
    ok(
        'xarid',
        p.purchase.map((x) => [x.name, x.required, x.stock, x.quantity]),
        [['Polat', 402, 250, 152]]
    );
    ok(
        'ishlab',
        p.toProduce.map((x) => [x.name, x.quantity, x.dueDate]),
        [
            ['Drobilka', 4, '2027-01-01'],
            ['Rotor', 4, '2027-01-01']
        ]
    );
    ok(
        'muddati yaqin birinchi',
        [(await c('GET', '/sales/' + b.id)).b.material.shortages, (await c('GET', '/sales/' + a.id)).b.material.shortages.map((x) => x.quantity)],
        [[], [152]]
    );
    ok('omborchi band chiqim 400', (await as(T.storekeeper, 'POST', '/inventory-movements', { productId: m, type: 'out', quantity: 1 })).s, 400);
    ok("bo'sh bolt chiqadi", (await as(T.storekeeper, 'POST', '/inventory-movements', { productId: bolt, type: 'out', quantity: 20 })).s, 200);
    ok("ortig'i 400", (await as(T.storekeeper, 'POST', '/inventory-movements', { productId: bolt, type: 'out', quantity: 0.5 })).s, 400);
    ok(
        'usta boshqa ish 400',
        (await as(T.foreman, 'POST', '/production/units', { recipeId: re, quantity: 1 })).b.error,
        'Buyurtmalar uchun band: "Polat" bo\'sh qoldiq 0, so\'ralgan 1'
    );
    ok('qoldiq tegilmadi', await stock(m), 250);
    ok('usta buyurtma donasi', (await as(T.foreman, 'POST', '/production/units', { recipeId: rr, quantity: 3 })).s, 200);
    p = await pl();
    ok(
        'jarayon hisobga olindi',
        [p.toProduce.map((x) => [x.name, x.quantity]), p.purchase[0].quantity],
        [
            [
                ['Drobilka', 4],
                ['Rotor', 1]
            ],
            152
        ]
    );
    await mv(m, 200);
    p = await pl();
    ok('kirimdan keyin', [p.purchase, (await rs()).Polat, await stock(m)], [[], 312, 360]);
    ok(
        "ortiqcha dona bo'shdan",
        [
            (await as(T.foreman, 'POST', '/production/units', { recipeId: re, quantity: 49 })).s,
            (await as(T.foreman, 'POST', '/production/units', { recipeId: re, quantity: 48 })).s
        ],
        [400, 200]
    );
    ok('rahbar oladi', (await mv(m, 1, 'out')).s, 200);
    await mv(m, 1);
    for (const s of [a, b]) await c('DELETE', '/sales/' + s.id);
    ok("bekor -> bo'shadi", [await rs(), await pl()], [{}, { toProduce: [], purchase: [] }]);
    // aylanma retsept, bekor mahsulot
    await c('PUT', '/production/recipes/' + rr, { name: 'x', finishedProductId: rot, materials: [{ productId: f, qtyPerUnit: 1 }] });
    const cy = await O(5, '');
    ok('aylanma retsept', [cy.s, (await pl()).toProduce.length], [200, 2]);
    await c('DELETE', '/sales/' + cy.b.id);
    const e = (await O(3, '', bolt)).b;
    ok('retseptsiz mahsulot band', (await rs()).Bolt, 3);
    const sl = await as(T.seller, 'GET', '/sales/' + e.id);
    ok(
        'sotuvchi',
        [sl.s, /7771/.test(JSON.stringify((await as(T.seller, 'GET', '/sales')).b)), (await as(T.seller, 'GET', '/material-plan')).s],
        [200, false, 403]
    );
    await O(9, '2027-01-01');
    ok('usta narxsiz', /purchasePrice/.test(JSON.stringify((await as(T.foreman, 'GET', '/material-plan')).b)), false);
    ok("sotuv o'tadi", (await c('POST', '/sales/' + e.id + '/invoice', { date: '2026-12-24' })).b.status, 'sold');
});
