global.XLSX = require('../js/vendor/xlsx.full.min.js');
const { setupImport } = require('../js/setup-import');
const { suite } = require('./helper');

suite("Boshlang'ich ma'lumot (Excel)", async ({ c, ok }) => {
    const send = async (method, route, body) => {
        const { s, b } = await c(method, route, body);
        if (s !== 200) throw new Error(`${route}: ${s} ${b.error}`);
        return b;
    };
    const api = {
        getProducts: () => send('GET', '/products'),
        addProduct: (x) => send('POST', '/products', x),
        updateProduct: (id, x) => send('PUT', '/products/' + id, x),
        addInventoryMovement: (x) => send('POST', '/inventory-movements', x),
        getProductionRecipes: () => send('GET', '/production/recipes'),
        addProductionRecipe: (x) => send('POST', '/production/recipes', x),
        updateProductionRecipe: (id, x) => send('PUT', '/production/recipes/' + id, x),
        getEmployees: () => send('GET', '/employees'),
        addEmployee: (x) => send('POST', '/employees', x),
        updateEmployee: (id, x) => send('PUT', '/employees/' + id, x),
        updateSettings: (x) => send('PUT', '/settings', x)
    };
    // Fayl haqiqiy Excel bo'lib yozilib, qayta o'qiladi
    const reopen = (wb) => XLSX.read(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
    const fill = (cells) => {
        const wb = setupImport.template();
        for (const [sheet, address, v] of cells) XLSX.utils.sheet_add_aoa(wb.Sheets[sheet], [[v]], { origin: address });
        return setupImport.parse(reopen(wb));
    };

    const empty = fill([]).errors;
    ok("bo'sh shablon rad etiladi", [empty.filter((e) => /narxi yozilmagan/.test(e)).length, empty.includes('Birorta xodim yozilmagan')], [8, true]);

    const M = 'Materiallar';
    const prices = [12000, '2 800 000', 180000, 8000, 150000, 250000, 1500000, '30 000,5'].map((v, i) => [M, `E${i + 2}`, v]);
    const cells = [
        ...prices,
        [M, 'D2', 500],
        [M, 'F2', 200],
        ['Xodimlar', 'A2', 'Ali Valiyev'],
        ['Xodimlar', 'C2', 6400000],
        ['Sozlamalar', 'B3', 25000000],
        ['Sozlamalar', 'B4', 1000],
        ['Sozlamalar', 'B5', 30000000]
    ];
    const { data, errors } = fill(cells);
    ok('xatosiz', errors, []);
    ok("to'ldirilmagan material tashlanadi", data.materials.length, 8);
    ok("vergul va bo'shliqli son", [data.materials[1].price, data.materials[7].price], [2800000, 30000.5]);
    for (const [name, cell, pattern] of [
        ["matn son o'rnida", [M, 'E2', 'qimmat'], /son bo'lishi kerak/],
        ['manfiy', [M, 'D2', -5], /son bo'lishi kerak/],
        ['takror nom', [M, 'A3', "PO'LAT (list, profil, val)"], /ikki marta/],
        ['nomsiz qator', [M, 'A2', ''], /nomi yozilmagan/],
        ['oyliksiz xodim', ['Xodimlar', 'A3', 'Vali'], /oyligi yozilmagan/],
        ["oyiga 0 dona bo'linmaydi", ['Sozlamalar', 'B6', 0], /Oyiga nechta/]
    ]) {
        ok(
            name,
            fill([...cells, cell]).errors.some((e) => pattern.test(e)),
            true
        );
    }

    ok('kiritildi', await setupImport.apply(api, data), { materials: 8, kept: [], employees: 1 });
    const products = await api.getProducts();
    const steel = products.find((p) => p.name.startsWith("Po'lat"));
    ok('qoldiq, narx', [steel.stock, steel.purchasePrice, steel.minStock, steel.category], [500, 12000, 200, 'materials']);
    ok('qoldiqsiz material narxi', products.find((p) => p.name.startsWith('Dvigatel')).purchasePrice, 2800000);
    const settings = await send('GET', '/settings');
    ok('sozlamalar', [settings.electricityPrice, settings.unitOverhead, settings.monthlyHours], ['1000', '1500000', '160']);
    const recipes = await api.getProductionRecipes();
    ok('retsept', [recipes.length, recipes[0].materials.length, recipes[0].materials[0].qtyPerUnit], [1, 8, 131]);

    await send('POST', '/inventory-movements', { productId: steel.id, type: 'out', quantity: 500 });
    data.employees[0].salary = 7000000;
    data.materials[0].norm = 125;
    const again = await setupImport.apply(api, data);
    ok(
        "ikkinchi yuklash: tugagan qoldiq qayta qo'shilmaydi",
        [again.kept[0], (await send('GET', '/products/' + steel.id)).stock],
        [data.materials[0].name, 0]
    );
    const after = await api.getProductionRecipes();
    ok("me'yor yangilandi, retsept bitta", [after.length, after[0].materials[0].qtyPerUnit], [1, 125]);
    ok(
        'oylik yangilandi, xodim bitta',
        (await api.getEmployees()).map((e) => e.salary),
        [7000000]
    );
    ok('mahsulotlar ikkilanmadi', (await api.getProducts()).length, products.length);
});
