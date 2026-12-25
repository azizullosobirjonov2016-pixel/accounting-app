const sqlite3 = require('sqlite3');
const { suite } = require('./helper');

suite('Shtrix-kodlar', async ({ c, ok, server }) => {
    const P = (b) => c('POST', '/products', { name: 'P', unit: 'dona', ...b });
    const a = await P({ name: 'A' }),
        b = await P({ name: 'B', barcode: ' 4780012345678 ' });
    ok('avto', a.b.barcode, '2000000000015');
    ok('zavod kodi', b.b.barcode, '4780012345678');
    ok('takror 400', (await P({ barcode: '4780012345678' })).b.error, '4780012345678 shtrix-kodi "B" mahsulotiga berilgan');
    for (const x of ['a b', 'ж1', 'x'.repeat(25)]) ok('yaroqsiz ' + x.slice(0, 5), (await P({ barcode: x })).s, 400);
    const many = await Promise.all(Array.from({ length: 30 }, (_, i) => P({ name: 'M' + i })));
    ok('30 parallel takrorsiz', new Set(many.map((x) => x.b.barcode)).size, 30);
    ok('parallel bir xil zavod kodi', (await Promise.all([P({ barcode: 'X1' }), P({ barcode: 'X1' })])).map((x) => x.s).sort(), [200, 400]);
    const U = (b) => c('PUT', '/products/' + a.b.id, { name: 'A', ...b });
    ok('maydonsiz PUT saqlaydi', (await U({})).b.barcode, '2000000000015');
    ok('band kodga PUT 400', (await U({ barcode: 'X1' })).s, 400);
    ok("o'zgartirish", (await U({ barcode: 'ABC-1' })).b.barcode, 'ABC-1');
    const back = (await U({ barcode: '' })).b.barcode;
    ok("bo'sh -> yangi", [back.length, many.some((x) => x.b.barcode === back)], [13, false]);
    await c('DELETE', '/products/' + b.b.id);
    ok("bekor mahsulot kodi bo'shaydi", (await P({ barcode: '4780012345678' })).s, 200);
    // eski baza va kodsiz zaxira
    const db = new sqlite3.Database(server.dbFile);
    await new Promise((r) => db.run("UPDATE products SET barcode=NULL WHERE name LIKE 'M%'", r));
    db.close();
    let l = await Promise.all([c('GET', '/products'), c('GET', '/products')]);
    ok(
        'eskilarga kod',
        [
            l[0].b.filter((p) => !p.barcode).length,
            new Set(l[0].b.map((p) => p.barcode)).size === l[0].b.length,
            JSON.stringify(l[0].b) === JSON.stringify(l[1].b)
        ],
        [0, true, true]
    );
    const bk = (await c('GET', '/backup')).b;
    bk.products.forEach((p) => delete p.barcode);
    ok('kodsiz zaxira', (await c('POST', '/backup/restore', bk)).s, 200);
    l = (await c('GET', '/products')).b;
    ok('tiklangach', [l.length > 30, l.every((p) => p.barcode), new Set(l.map((p) => p.barcode)).size === l.length], [true, true, true]);
});
