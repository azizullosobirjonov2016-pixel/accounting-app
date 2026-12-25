const { suite } = require('./helper');

suite("Bank ko'chirmasi", async ({ c, as, createRoles, ok }) => {
    const T = await createRoles(['foreman', 'storekeeper', 'seller', 'accountant']);
    await c('PUT', '/settings', { taxVAT: 0, vatRate: 0, taxQQS: 0 });
    const p = (await c('POST', '/products', { name: 'P', unit: 'dona' })).b.id;
    await c('POST', '/inventory-movements', { productId: p, type: 'in', quantity: 1000 });
    const cl = (await c('POST', '/clients', { name: 'Fermer' })).b.id,
        c2 = (await c('POST', '/clients', { name: 'Boshqa' })).b.id;
    const I = async (price, date, client = cl) => {
        await c('POST', '/invoices', { clientId: client, date, lineItems: [{ productId: p, quantity: 1, price }] });
        return (await c('GET', '/sales')).b.find((s) => s.date === date && s.clientId === client);
    };
    const a = await I(1000, '2026-10-01'),
        b = await I(2000, '2026-10-02'),
        d = await I(500, '2026-10-03');
    const tot = [a.total, b.total, d.total];
    const [A1, B1, D1] = tot;
    const G = async () => Object.fromEntries((await c('GET', '/sales')).b.map((s) => [s.number, s.remaining]));
    const N = async () => (await c('GET', '/statistics')).b.totalIncome;
    const inc = await N();
    const row = (amount, x = {}) => ({
        type: 'income',
        date: '2026-10-05',
        amount,
        clientId: cl,
        docNumber: '1',
        party: 'S',
        description: '№1 — tovar uchun',
        category: 'sales',
        ...x
    });
    const M = async (rows) => (await c('POST', '/bank-import/match', { rows })).b,
        W = (rows) => c('POST', '/bank-import', { rows });
    let m = await M([row(B1)]);
    ok(
        'aynan summa',
        m[0].allocations.map((x) => x.number),
        [b.number]
    );
    m = await M([row(D1, { description: "to'lov " + a.number.toLowerCase() })]);
    ok("raqam bo'yicha", m[0].allocations, [{ id: a.id, number: a.number, amount: D1 }]);
    m = await M([
        row(A1 + 100),
        row(A1 + B1, { docNumber: '2' }),
        row(9999, { docNumber: '3', clientId: c2 }),
        row(5, { type: 'expense', docNumber: '4', clientId: '' })
    ]);
    ok(
        'ketma-ket taqsim',
        [m[0].allocations.map((x) => [x.number, x.amount]), m[1].allocations.map((x) => x.amount), m[1].rest, m[2].allocations, m[3].rest],
        [
            [
                [a.number, A1],
                [b.number, 100]
            ],
            [B1 - 100, D1],
            A1 + 100 - D1,
            [],
            5
        ]
    );
    const r1 = row(A1 + 100, { choice: 'sales', saleIds: [a.id, b.id] });
    ok('yozildi', (await W([r1])).b, { sales: 1, advance: 0, matched: 0, other: 0, duplicates: 0 });
    let g = await G();
    ok('qoldiqlar', [g[a.number], g[b.number], g[d.number]], [0, B1 - 100, D1]);
    ok('daromad oshmadi', await N(), inc);
    ok('takror', [(await M([r1]))[0].duplicate, (await W([r1])).b.duplicates], [true, 1]);
    ok(
        'bir faylda ikki bir xil qator',
        (await W([row(7, { choice: 'other', docNumber: '9' }), row(7, { choice: 'other', docNumber: '9' })])).b.other,
        2
    );
    ok(
        'ular takror',
        (await M([row(7, { docNumber: '9' }), row(7, { docNumber: '9' }), row(7, { docNumber: '9' })])).map((x) => x.duplicate),
        [true, true, false]
    );
    const par = await Promise.all([W([row(33, { docNumber: 'p', choice: 'other' })]), W([row(33, { docNumber: 'p', choice: 'other' })])]);
    ok('parallel yuklash', par.map((x) => x.b.other).sort(), [0, 1]);
    // savdoda qo'lda yozilgan
    await c('POST', '/sales/' + d.id + '/payments', { amount: D1, date: '2026-10-04', method: 'bank' });
    m = await M([row(D1, { docNumber: '5' }), row(D1, { docNumber: '6' })]);
    ok("qo'lda yozilgani topildi", [!!m[0].payment, !!m[1].payment], [true, false]);
    const n0 = (await c('GET', '/transactions')).b.length;
    ok("bog'landi", (await W([row(D1, { docNumber: '5', choice: 'payment', paymentId: m[0].payment.id })])).b.matched, 1);
    ok("yangi yozuv yo'q", (await c('GET', '/transactions')).b.length, n0);
    ok('qayta: takror', (await M([row(D1, { docNumber: '5' })]))[0].duplicate, true);
    // ortgani avans, keyin bog'lash
    ok('ortgani avans', (await W([row(B1, { docNumber: '7', choice: 'sales', saleIds: [b.id] })])).b, {
        sales: 1,
        advance: 1,
        matched: 0,
        other: 0,
        duplicates: 0
    });
    ok('b yopildi', (await G())[b.number], 0);
    const e = await I(60, '2026-10-06');
    let z = (await c('GET', '/sales/' + e.id)).b;
    const av = z.unlinked.find((t) => t.type == 'payment');
    ok("avans ko'rinadi", av.amount, 100);
    z = await c('POST', '/sales/' + e.id + '/link-payment', { transactionId: av.id });
    ok("avans bog'landi", [z.s, z.b.remaining], [200, 0]);
    ok('ikkinchi marta 400', (await c('POST', '/sales/' + e.id + '/link-payment', { transactionId: av.id })).s, 400);
    // eski import: daromad bo'lib kirgan
    const old = (
        await c('POST', '/transactions', {
            type: 'income',
            clientId: cl,
            date: '2026-10-07',
            amount: 300,
            category: 'sales',
            description: '№77 — eski'
        })
    ).b;
    ok('eski import takrori', (await M([row(300, { date: '2026-10-07', docNumber: '77', description: '№77 — eski' })]))[0].duplicate, true);
    const h = await I(200, '2026-10-08');
    const n1 = await N();
    const lk = await Promise.all([0, 1].map(() => c('POST', '/sales/' + h.id + '/link-payment', { transactionId: old.id })));
    ok("parallel bog'lash", lk.map((x) => x.s).sort(), [200, 400]);
    ok('daromaddan chiqdi', n1 - (await N()), h.total);
    ok('shundan keyin ham takror', (await M([row(300, { date: '2026-10-07', docNumber: '77', description: '№77 — eski' })]))[0].duplicate, true);
    const o2 = await I(50, '2026-10-09', c2);
    const cx = (await c('POST', '/transactions', { type: 'income', clientId: cl, date: '2026-10-07', amount: 3, description: 'x' })).b;
    ok('boshqa mijoz tushumi 400', (await c('POST', '/sales/' + o2.id + '/link-payment', { transactionId: cx.id })).s, 400);
    ok('begona savdo -> avans', (await W([row(40, { docNumber: '8', choice: 'sales', saleIds: [o2.id] })])).b.advance, 1);
    for (const [n, x] of [
        ["bo'sh", []],
        ['obyekt', {}],
        ['null qator', [null]],
        ['summa', [row(-1, { choice: 'other' })]],
        ['sana', [row(1, { date: 'x', choice: 'other' })]],
        ['tanlovsiz', [row(1)]],
        ['mijozsiz avans', [row(1, { clientId: '', choice: 'advance' })]],
        ['savdosiz', [row(1, { choice: 'sales' })]],
        ['chiqim savdoga', [row(1, { type: 'expense', choice: 'sales', saleIds: [a.id] })]]
    ])
        ok(n + ' 400', (await W(x)).s, 400);
    const rs = {};
    for (const t in T)
        rs[t] = [
            (await as(T[t], 'POST', '/bank-import/match', { rows: [row(1)] })).s,
            (await as(T[t], 'POST', '/sales/' + a.id + '/link-payment', {})).s
        ];
    ok('rollar', rs, { foreman: [403, 403], storekeeper: [403, 403], seller: [403, 403], accountant: [200, 400] });
    ok("sotuvchida bog'lash yo'q", (await as(T.seller, 'GET', '/sales/' + o2.id)).b.unlinked, []);
    const big = Array.from({ length: 2000 }, (_, i) => row(1, { docNumber: 'B' + i, description: 'uzun matn '.repeat(15), choice: 'other' }));
    const mm = await c('POST', '/bank-import/match', { rows: big });
    const ww = await W(big);
    ok('katta fayl', [mm.s, ww.b.other], [200, 2000]);
});
