const { suite, GOOD_TESTS } = require('./helper');

suite('Seriya raqami va 8 bosqich', async ({ c, stock, ok }) => {
    const P = async (n, u, p) => (await c('POST', '/products', { name: n, unit: u, purchasePrice: p })).b.id;
    const mv = (id, q) => c('POST', '/inventory-movements', { productId: id, type: 'in', quantity: q });
    const m = await P("Po'lat", 'kg', 10),
        d = await P('Dvigatel', 'dona', 1000),
        f = await P('Drobilka DR-500', 'dona', 0);
    await mv(m, 300);
    await mv(d, 2);
    const emp = (await c('POST', '/employees', { name: 'Ali <b>', position: 'Payvandchi', salary: 1 })).b.id;
    ok(
        'faktura: bir mahsulot 2 qatorda rad',
        (
            await c('POST', '/invoices', {
                lineItems: [
                    { productId: d, quantity: 1.5, price: 1 },
                    { productId: d, quantity: 1.5, price: 1 }
                ]
            })
        ).s,
        400
    );
    ok('tegilmadi', await stock(d), 2);
    ok(
        'buyurtma: 2 qatorda rad',
        (
            await c('POST', '/production/orders', {
                finishedProductId: f,
                producedQuantity: 1,
                materials: [
                    { productId: m, quantity: 10 },
                    { productId: d, quantity: 2 },
                    { productId: d, quantity: 1 }
                ]
            })
        ).s,
        400
    );
    ok('m,d tegilmadi', [await stock(m), await stock(d)], [300, 2]);
    const iv = { number: 'DUP', lineItems: [{ productId: m, quantity: 1, price: 1 }] };
    const i1 = await c('POST', '/invoices', iv);
    const i2 = await c('POST', '/invoices', iv);
    ok('takror raqam: qoldiq qaytadi', [i1.s, i2.s, await stock(m)], [200, 400, 299]);
    await c('DELETE', '/invoices/' + i1.b.id);
    const r = (
        await c('POST', '/production/recipes', {
            name: 'DR-500',
            finishedProductId: f,
            materials: [
                { productId: m, qtyPerUnit: 131.5 },
                { productId: d, qtyPerUnit: 1 }
            ]
        })
    ).b.id;
    const U = (q, x = {}) => c('POST', '/production/units', { recipeId: r, quantity: q, date: '2027-01-04', ...x });
    const big = await U(3);
    ok('yetishmasa 400', big.s, 400);
    ok('tegilmadi', [await stock(m), await stock(d)], [300, 2]);
    for (const q of [0, 1.5, 'x', 101]) ok('son ' + q, (await U(q)).s, 400);
    const two = await Promise.all([U(1), U(1)]);
    const us = two.map((x) => x.b[0]).sort((a, b) => (a.serial < b.serial ? -1 : 1));
    ok(
        'parallel seriya',
        us.map((u) => u.serial),
        ['DR-2027-0001', 'DR-2027-0002']
    );
    ok('material olindi', [await stock(m), await stock(d)], [37, 0]);
    const S = (u, stage, result = 'pass', x = {}) =>
        c('POST', '/production/units/' + u.id + '/stage', { tests: GOOD_TESTS, stage, result, employeeId: emp, hours: 1.5, ...x });
    ok('bosqich sakrash 409', (await S(us[0], 8)).s, 409);
    ok('xodimsiz 400', (await S(us[0], 1, 'pass', { employeeId: '' })).s, 400);
    ok('sababsiz brak 400', (await S(us[0], 1, 'rework')).s, 400);
    ok('ikki marta bosish', (await Promise.all([S(us[0], 1), S(us[0], 1)])).map((x) => x.s).sort(), [200, 409]);
    for (let s = 2; s < 8; s++) await S(us[0], s);
    await S(us[0], 8, 'rework', { defectReason: 'Tebranish 6 mm/s' });
    ok(
        "sinovdan o'tmagan: omborda yo'q, sotilmaydi",
        [await stock(f), (await c('POST', '/invoices', { lineItems: [{ productId: f, quantity: 1, price: 9 }] })).s],
        [0, 400]
    );
    const fin = await S(us[0], 8);
    ok('tayyor', [fin.b.status, await stock(f)], ['done', 1]);
    ok('tannarx', (await c('GET', '/products/' + f)).b.purchasePrice, 2315);
    const h = (await c('GET', '/production/units/DR-2027-0001')).b;
    ok('tarix 9 yozuv', h.log.length, 9);
    ok("yakunlanganga yozib bo'lmaydi", (await S(us[0], 8)).s, 409);
    ok("tayyor dona to'g'ridan bekor bo'lmaydi", (await c('DELETE', '/production/units/' + us[0].id)).s, 400);
    ok("buyurtma ro'yxatida", (await c('GET', '/production/orders')).b[0].description, 'Seriya raqami: DR-2027-0001');
    await c('DELETE', '/production/orders/' + h.orderId);
    ok(
        'buyurtma bekor: hammasi qaytdi',
        [await stock(m), await stock(d), await stock(f), (await c('GET', '/production/units')).b.length],
        [168.5, 1, 0, 1]
    );
    await c('DELETE', '/production/units/' + us[1].id);
    await c('DELETE', '/production/units/' + us[1].id);
    ok('dona bekor (2x): 1 marta qaytdi', [await stock(m), await stock(d)], [300, 2]);
    const n = (await U(1)).b[0];
    ok('raqam qayta ishlatilmaydi', n.serial, 'DR-2027-0003');
    await S(n, 1, 'scrap', { defectReason: 'Yoriq' });
    ok('yaroqsiz: material qaytmaydi', [await stock(m), await stock(d)], [168.5, 1]);
    await c('DELETE', '/production/units/' + n.id);
    ok('yaroqsizni yashirish material qaytarmaydi', await stock(d), 1);
});
