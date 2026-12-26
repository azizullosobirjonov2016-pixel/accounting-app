const { suite, GOOD_TESTS } = require('./helper');

suite('Sex hisoboti', async ({ c, as, createRoles, ok }) => {
    // Bosqichlar hozirgi vaqt bilan yoziladi, shuning uchun davr ham joriy oydan olinadi
    const today = new Date().toISOString().slice(0, 10);
    const mo = today.slice(0, 7);
    const [yy, mm] = mo.split('-').map(Number);
    const prev = new Date(Date.UTC(yy, mm - 2, 1)).toISOString().slice(0, 7);
    const n2 = (x) => (x == null ? x : Math.round(x * 100) / 100);
    const T = await createRoles(['foreman', 'storekeeper', 'seller', 'accountant']);
    await c('PUT', '/settings', { electricityPrice: 0, monthlyHours: 160, unitOverhead: 1000, taxSSV: 0 });
    const P = async (name, purchasePrice) => (await c('POST', '/products', { name, unit: 'dona', purchasePrice })).b.id;
    const m = await P('Metall', 10),
        f = await P('Drobilka');
    await c('POST', '/inventory-movements', { productId: m, type: 'in', quantity: 1000 });
    const E = async (name, salary) => (await c('POST', '/employees', { name, salary })).b.id;
    const ali = await E('Ali', 1600000),
        vali = await E('Vali', 800000); // 10000 va 5000 so'm/soat
    const r = (await c('POST', '/production/recipes', { name: 'R', finishedProductId: f, materials: [{ productId: m, qtyPerUnit: 100 }] })).b.id;
    const [a, b, s, x] = (await c('POST', '/production/units', { recipeId: r, quantity: 4 })).b;
    const S = (u, stage, e, hours, result = 'pass', defectReason = '') =>
        c('POST', '/production/units/' + u.id + '/stage', { tests: GOOD_TESTS, stage, result, employeeId: e, hours, defectReason });
    for (let i = 1; i <= 8; i++) await S(a, i, ali, 2);
    await S(b, 1, vali, 4, 'rework', 'Chok  yorildi');
    await S(b, 1, vali, 1, 'rework', 'chok yorildi ');
    for (let i = 1; i <= 8; i++) await S(b, i, vali, 3);
    await S(s, 1, ali, 1);
    await S(s, 2, ali, 2, 'scrap', 'Egilgan');
    await S(x, 1, ali, 99);
    await c('DELETE', '/production/units/' + x.id);
    const cl = (await c('POST', '/clients', { name: 'F' })).b.id;
    await c('POST', '/invoices', { clientId: cl, date: today, unitIds: [a.id], lineItems: [{ productId: f, quantity: 1, price: 500000 }] });
    await c('POST', '/warranty', { serial: a.serial, date: today, complaint: 'z' });
    const y = await c('GET', `/production/report?from=${prev}&to=${mo}`);
    const d = y.b,
        M = d.months.at(-1);
    // a: 1000+16*10000+1000=162000; b: 1000+24*5000+brak 5*5000+1000=147000
    ok(
        'oy',
        [M.done, M.scrapped, n2(M.scrapRate), M.avgHours, M.avgCost, M.sold, M.revenue, M.soldCost, M.profit, M.claims],
        [2, 1, 33.33, 22.5, 154500, 1, 500000, 162000, 338000, 1]
    );
    ok("bo'sh oy", d.months[0], {
        month: prev,
        done: 0,
        scrapped: 0,
        scrapRate: null,
        avgHours: null,
        claims: 0,
        avgCost: null,
        sold: 0,
        revenue: 0,
        soldCost: 0,
        profit: 0,
        claimCost: 0
    });
    const sm = (await c('GET', '/production/summary?month=' + mo)).b;
    ok('oylik xulosa bilan bir xil', [sm.done, sm.avgCost, n2(sm.scrapRate)], [M.done, M.avgCost, 33.33]);
    // Ali: 9 yopgan, 24+3=27 norma, 16+1+2=19 soat; Vali 24 norma, 29 soat
    ok(
        'ishchilar',
        d.workers.map((w) => [w.name, w.passed, w.hours, w.normHours, n2(w.productivity), w.rework, w.scrap, n2(w.defectRate), w.laborCost]),
        [
            ['Ali', 9, 19, 27, 142.11, 0, 1, 10, 190000],
            ['Vali', 8, 29, 24, 82.76, 2, 0, 20, 145000]
        ]
    );
    ok('1-bosqich', [d.stages[0].passed, d.stages[0].hours, n2(d.stages[0].hoursPerUnit), d.stages[0].rework], [3, 11, 3.67, 2]);
    ok(
        'sabablar',
        d.defects.map((q) => [q.reason, q.stage, q.rework, q.scrap, q.hours, q.loss]),
        [
            ['Chok  yorildi', 1, 2, 0, 5, 25000],
            ['Egilgan', 2, 0, 1, 2, 31000]
        ]
    );
    ok("yaroqsiz yo'qotish mos", sm.scrapLoss, 31000);
    const fr = (await as(T.foreman, 'GET', `/production/report?from=${mo}&to=${mo}`)).b;
    ok('usta pulsiz', /cost|loss|revenue|profit|sold/i.test(JSON.stringify(fr)), false);
    ok('usta ishchi', fr.workers.length, 2);
    const rs = {};
    for (const t in T) rs[t] = (await as(T[t], 'GET', `/production/report?from=${mo}&to=${mo}`)).s;
    ok('rollar', rs, { foreman: 200, storekeeper: 403, seller: 403, accountant: 200 });
    for (const q of ['', '?from=2026-13&to=2026-12', '?from=2026-12&to=2026-11', '?from=2020-01&to=2026-12', '?from[]=1&to=2'])
        ok('xato davr ' + q, (await c('GET', '/production/report' + q)).s, 400);
    ok(
        "yil oralig'i",
        (await c('GET', '/production/report?from=2026-11&to=2027-02')).b.months.map((q) => q.month),
        ['2026-11', '2026-12', '2027-01', '2027-02']
    );
});
