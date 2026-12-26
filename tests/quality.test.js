const { suite, GOOD_TESTS } = require('./helper');

suite('Sifat: 8-bosqich sinovlari', async ({ c, as, createRoles, stock, ok }) => {
    const T = await createRoles(['foreman', 'storekeeper', 'seller', 'accountant']);
    const m = (await c('POST', '/products', { name: 'Metall', unit: 'kg', purchasePrice: 7771 })).b.id,
        f = (await c('POST', '/products', { name: 'Drobilka', unit: 'dona' })).b.id;
    await c('POST', '/inventory-movements', { productId: m, type: 'in', quantity: 100 });
    const e = (await c('POST', '/employees', { name: 'Ali', salary: 1 })).b.id,
        r = (await c('POST', '/production/recipes', { name: 'R', finishedProductId: f, materials: [{ productId: m, qtyPerUnit: 10 }] })).b.id;
    const [u, v, w] = (await c('POST', '/production/units', { recipeId: r, quantity: 3 })).b;
    const S = (x, stage, result, tests) =>
        as(T.foreman, 'POST', '/production/units/' + x.id + '/stage', { stage, result, employeeId: e, hours: 1, defectReason: 'tebranish', tests });
    for (const x of [u, v, w]) for (let s = 1; s < 8; s++) await S(x, s, 'pass');
    const G = GOOD_TESTS;
    ok('sinovdan oldin pasport 400', (await c('GET', '/quality/' + u.serial)).s, 400);
    let z = await S(u, 8, 'pass', {});
    ok("bo'sh: 9 ta yetishmaydi", [z.s, z.b.error.split(';').length], [400, 9]);
    ok('tests null', (await S(u, 8, 'pass', null)).s, 400);
    const bad = {
        bearingTemp: 80.1,
        noNoise: false,
        vibration: 4.51,
        grainMass: 84.9,
        grainMinutes: 10.1,
        grainEnergy: 1.4451,
        interlockStops: 4,
        emergencyStops: 6,
        groundResistance: 0.11
    };
    for (const k in bad) {
        z = await S(u, 8, 'pass', { ...G, [k]: bad[k] });
        ok("me'yordan chet " + k, z.s, 400);
    }
    for (const [k, x] of [
        ['vibration', 'abc'],
        ['vibration', -1],
        ['noNoise', 'ha'],
        ['vibration', ''],
        ['grainMass', 0]
    ])
        ok("noto'g'ri " + k + '=' + x, (await S(u, 8, 'pass', { ...G, [k]: x })).s, 400);
    ok('xashak yarim 400', (await S(u, 8, 'pass', { ...G, hayMass: 25 })).s, 400);
    ok('xashak chet 400', (await S(u, 8, 'pass', { ...G, hayMass: 25, hayMinutes: 11 })).s, 400);
    ok('omborga tushmadi', await stock(f), 0);
    ok('brak yarim natija bilan', (await S(u, 8, 'rework', { vibration: 6 })).s, 200);
    const edge = {
        bearingTemp: 80,
        noNoise: true,
        vibration: '4.5',
        grainMass: 100,
        grainMinutes: 10,
        grainEnergy: 1.7,
        interlockStops: 5,
        emergencyStops: 5,
        groundResistance: 0.1
    };
    ok("aynan me'yorda o'tadi", (await S(u, 8, 'pass', edge)).b.status, 'done');
    ok('omborda', await stock(f), 1);
    ok('xashak bilan', (await S(v, 8, 'pass', { ...G, hayMass: 25, hayMinutes: 8 })).b.status, 'done');
    ok('yaroqsiz sinovsiz', (await S(w, 8, 'scrap')).b.status, 'scrapped');
    const d = (await c('GET', '/production/units/' + u.id)).b;
    ok(
        "tarixda brak+o'tgan",
        d.log.filter((l) => l.stage == 8).map((l) => [l.result, l.tests.length]),
        [
            ['rework', 1],
            ['pass', 9]
        ]
    );
    z = (await c('GET', '/quality/' + u.serial)).b;
    const en = z.tests.find((t) => t.key == 'grainEnergy');
    ok('1 tonnaga', [en.value, en.unit, en.measured, z.tester, z.warrantyMonths], [17, 'kVt·soat/t', '1.7 kVt·soat', 'Ali', '12']);
    const rs = {};
    for (const k in T) {
        const x = await as(T[k], 'GET', '/quality/' + u.serial);
        rs[k] = x.s;
        ok('narx sizmaydi ' + k, /7771|ost"/.test(JSON.stringify(x.b)), false);
    }
    ok('rollar', rs, { foreman: 200, storekeeper: 403, seller: 200, accountant: 200 });
    ok("yaroqsizga pasport yo'q", (await c('GET', '/quality/' + w.serial)).s, 400);
    ok("yo'q raqam", (await c('GET', '/quality/NOPE')).s, 404);
    await c('PUT', '/settings', { passportSpecs: 'Rang: yashil', warrantyMonths: 18 });
    z = (await c('GET', '/quality/' + u.id)).b;
    ok('sozlama', [z.specs, z.warrantyMonths], ['Rang: yashil', '18']);
});
