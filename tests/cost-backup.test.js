const { suite, GOOD_TESTS } = require('./helper');

suite('Haqiqiy tannarx va zaxira', async ({ c, as, signIn, stock, ok }) => {
    const near = (n, x, e) => ok(n, Math.round(x * 100) / 100, Math.round(e * 100) / 100);
    const P = async (n, u, p) => (await c('POST', '/products', { name: n, unit: u, purchasePrice: p })).b.id;
    const mv = (id, q) => c('POST', '/inventory-movements', { productId: id, type: 'in', quantity: q });
    const m = await P('Metall', 'kg', 10),
        f = await P('Drobilka', 'dona', 0);
    await mv(m, 1000);
    const e = (await c('POST', '/employees', { name: 'Ali', salary: 8000000 })).b.id;
    await c('PUT', '/settings', { electricityPrice: 1000, monthlyHours: 160, unitOverhead: 50000, taxSSV: 12 });
    const r = (await c('POST', '/production/recipes', { name: 'R', finishedProductId: f, materials: [{ productId: m, qtyPerUnit: 100 }] })).b.id;
    const [u, w, z] = (await c('POST', '/production/units', { recipeId: r, quantity: 3 })).b;
    const S = (x, stage, hours, result = 'pass') =>
        c('POST', '/production/units/' + x.id + '/stage', { tests: GOOD_TESTS, stage, result, employeeId: e, hours, defectReason: 'x' });
    ok('soatsiz 400', (await S(u, 1, '')).s, 400);
    await S(u, 1, 2, 'rework');
    for (let s = 1; s <= 8; s++) await S(u, s, 2);
    await S(w, 1, 1, 'scrap');
    await S(z, 1, 3);
    const g = (await c('GET', '/production/units/' + u.id)).b.cost,
        rate = 56000,
        kw = [13.5, 7.5, 9.7, 10, 1.5, 9.5, 0, 7.5].reduce((a, b) => a + b);
    near('ish haqi', g.actual.labor, 16 * rate);
    near('elektr', g.actual.energy, 2 * kw * 0.6 * 1000);
    near('brak', g.actual.defect, 2 * rate + 2 * 13.5 * 600);
    near('jami', g.actual.total, 1000 + 16 * rate + 2 * kw * 600 + 2 * rate + 16200 + 50000);
    near('reja ish haqi', g.planned.labor, 24 * rate);
    near('reja elektr', g.planned.energy, 115800);
    const y = (await c('GET', '/production/summary?month=' + new Date().toISOString().slice(0, 7))).b;
    ok('oylik', [y.done, y.scrapped, y.scrapRate], [1, 1, 50]);
    near("yaroqsiz yo'qotish", y.scrapLoss, 1000 + rate + 8100);
    ok('ombor narxi faqat material', (await c('GET', '/products/' + f)).b.purchasePrice, 1000);
    await c('PUT', '/settings', { electricityPrice: 9999, unitOverhead: 1 });
    await c('PUT', '/employees/' + e, { name: 'Ali', salary: 1 });
    ok("eski tannarx o'zgarmadi", (await c('GET', '/production/units/' + u.id)).b.cost.actual.total, g.actual.total);
    // oddiy foydalanuvchi
    await c('POST', '/users', { username: 'usta', password: 'usta1234', name: 'U', role: 'foreman' });
    const t = await signIn('usta', 'usta1234');
    const uu = (await as(t, 'GET', '/production/units/' + u.id)).b;
    ok(
        "usta tannarxni ko'rmaydi",
        [
            uu.cost === undefined,
            'laborCost' in uu.log[0],
            (await as(t, 'GET', '/production/summary')).s,
            (await as(t, 'POST', '/backup/restore', {})).s
        ],
        [true, false, 403, 403]
    );
    // zaxira
    await c('POST', '/invoices', { number: 'N-1', unitIds: [u.id], lineItems: [{ productId: f, quantity: 1, price: 9000 }] });
    const snap = async () => {
        const s = (await c('GET', '/statistics')).b;
        return JSON.stringify([
            await stock(m),
            await stock(f),
            s.totalIncome,
            s.totalExpense,
            (await c('GET', '/invoices')).b.length,
            (await c('GET', '/production/units')).b.map((q) => [q.serial, q.status, q.currentStage]),
            (await c('GET', '/production/units/' + u.id)).b.log.length,
            (await c('GET', '/transactions')).b.length
        ]);
    };
    const before = await snap(),
        bk = (await c('GET', '/backup')).b;
    const yangi = await P("Keyin qo'shilgan", 'dona', 1);
    await mv(m, 77);
    await S(z, 2, 1);
    for (const i of (await c('GET', '/invoices')).b) await c('DELETE', '/invoices/' + i.id);
    await c('POST', '/production/units', { recipeId: r, quantity: 1 });
    let x = await c('POST', '/backup/restore', bk);
    ok('tiklash 200', x.s, 200);
    ok('aynan oldingi holat', await snap(), before);
    ok(
        'keyingi yozuv bekor, lekin bazada',
        [
            (await c('GET', '/products')).b.some((q) => q.id == yangi),
            (await c('GET', '/products?includeCancelled=true')).b.some((q) => q.id == yangi)
        ],
        [false, true]
    );
    await c('POST', '/backup/restore', bk);
    ok('ikki marta tiklash ham shu', await snap(), before);
    ok('tiklangach yangi seriya ishlaydi', (await c('POST', '/production/units', { recipeId: r, quantity: 1 })).b[0].serial.slice(-4), '0005');
    await c('POST', '/backup/restore', bk);
    const bad = JSON.parse(JSON.stringify(bk));
    bad.documents = [{ id: 'q' }];
    x = await c('POST', '/backup/restore', bad);
    ok("buzuq fayl 400, hech narsa o'zgarmadi", [x.s, await snap()], [400, before]);
    ok('begona JSON 400', (await c('POST', '/backup/restore', { a: 1 })).s, 400);
    // boshqa raqam egasi
    bk.invoices[0].id = 'boshqa-id';
    ok("raqam to'qnashuvi", (await c('POST', '/backup/restore', bk)).s, 200);
    const big = JSON.parse(JSON.stringify(bk));
    big.documents = [{ id: 'd', type: 'act', html: 'x'.repeat(3e6) }];
    ok('3 MB fayl', (await c('POST', '/backup/restore', big)).s, 200);
    for (const n of ['demo-data-2026.json', 'sample-data.json']) {
        x = await c('POST', '/backup/restore', require('../' + n));
        ok('eski format ' + n, x.s, 200);
    }
    ok('admin paroli joyida', (await c('POST', '/auth/login', { username: 'admin', password: 'admin123' })).s, 200);
});
