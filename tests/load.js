// Yuklama sinovi: `npm run load`. Talab: 10 kishi bir vaqtda ishlaganda sahifa 2 soniya ichida ochilsin.
// Vaqtinchalik bazaga bir necha yillik hajmda ma'lumot yozadi, keyin 10 kishi nomidan tanaffussiz sahifa ochadi va
// yangi yozuv kiritadi. Haqiqiy bazaga tegmaydi. Davomiyligi: LOAD_SECONDS (odatda 20).
const { startServer, createClient, GOOD_TESTS, ROLES } = require('./helper');

const LIMIT_MS = 2000;
const SECONDS = Number(process.env.LOAD_SECONDS) || 20;
const SIZE = { clients: 300, suppliers: 60, products: 80, units: 500, sales: 1000, bankRows: 5000, documents: 400 };
const USERS = ['admin', 'manager', 'accountant', 'accountant', 'seller', 'seller', 'seller', 'foreman', 'foreman', 'storekeeper'];

const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

// Bir vaqtda ko'pi bilan 8 ta so'rov
const inBatches = async (count, task) => {
    const results = [];
    let next = 0;
    await Promise.all(Array.from({ length: 8 }, async () => {
        while (next < count) {
            const i = next++;
            results[i] = await task(i);
        }
    }));
    return results;
};

const seed = async ({ c }) => {
    const send = async (method, route, body) => {
        const { s, b } = await c(method, route, body);
        if (s !== 200) throw new Error(`${method} ${route}: ${s} ${JSON.stringify(b)}`);
        return b;
    };
    const clients = await inBatches(SIZE.clients, (i) => send('POST', '/clients', { name: `Fermer xo'jaligi ${i}`, stir: String(300000000 + i) }));
    const suppliers = await inBatches(SIZE.suppliers, (i) => send('POST', '/suppliers', { name: `Ta'minotchi ${i}` }));
    const products = await inBatches(SIZE.products, (i) => send('POST', '/products', { name: `Material ${i}`, unit: 'kg', purchasePrice: 1000 + i }));
    const crusher = await send('POST', '/products', { name: 'Drobilka', unit: 'dona', sellingPrice: 12000000 });
    await inBatches(SIZE.products * 10, (i) => send('POST', '/inventory-movements', {
        productId: products[i % products.length].id, type: 'in', quantity: 10000, date: daysAgo(i)
    }));
    const employee = await send('POST', '/employees', { name: 'Usta', salary: 5000000 });
    const recipe = await send('POST', '/production/recipes', {
        name: 'Drobilka', finishedProductId: crusher.id, materials: products.slice(0, 25).map((p) => ({ productId: p.id, qtyPerUnit: 3 }))
    });
    const units = [];
    for (let i = 0; i < SIZE.units; i += 50) units.push(...await send('POST', '/production/units', { recipeId: recipe.id, quantity: 50, date: daysAgo(500 - i) }));
    await inBatches(units.length - 60, async (i) => {
        for (let stage = 1; stage <= 8; stage++) {
            await send('POST', `/production/units/${units[i].id}/stage`, { stage, result: 'pass', employeeId: employee.id, hours: 2, tests: stage === 8 ? GOOD_TESTS : undefined });
        }
    });
    // Asosiysi zapchast savdosi, bir qismi hali ochiq buyurtma
    await inBatches(SIZE.sales, async (i) => {
        const sale = await send('POST', '/sales', {
            clientId: clients[i % clients.length].id, date: daysAgo(i % 700),
            lineItems: [{ productId: products[i % products.length].id, quantity: 2, price: 50000 }, { productId: products[(i + 7) % products.length].id, quantity: 1, price: 90000 }]
        });
        if (i % 10 === 0) return;
        await send('POST', `/sales/${sale.id}/invoice`, { date: daysAgo(i % 700) });
        if (i % 3) await send('POST', `/sales/${sale.id}/payments`, { amount: sale.total, date: daysAgo(i % 700) });
    });
    await send('POST', '/bank-import', { rows: Array.from({ length: SIZE.bankRows }, (_, i) => ({
        type: i % 3 ? 'expense' : 'income', date: daysAgo(i % 900), amount: 10000 + i, docNumber: String(i), choice: 'other',
        supplierId: i % 3 ? suppliers[i % suppliers.length].id : '', category: i % 3 ? 'materials' : 'services', description: `№${i} — shartnoma bo'yicha to'lov`
    })) });
    await inBatches(SIZE.documents, (i) => send('POST', '/documents', {
        type: 'invoice-faktura', number: `H-${i}`, clientId: clients[i % clients.length].id, title: `Hujjat ${i}`, html: '<p>Shartnoma matni</p>'.repeat(400)
    }));
    return { clients, products, employee, openUnits: units.slice(-60) };
};

// Interfeys har bir bo'limni ochganda yuboradigan so'rovlar
const month = new Date().toISOString().slice(0, 7);
const PAGES = {
    'Bosh sahifa': ['/statistics', '/products', '/transactions'],
    Ombor: ['/products', '/material-plan'],
    Savdo: ['/sales', '/products', '/settings', '/clients'],
    Mijozlar: ['/clients', '/transactions'],
    Tranzaksiyalar: ['/transactions', '/clients', '/suppliers'],
    'Ishlab chiqarish': ['/products', '/production/recipes', '/production/orders', '/production/units', '/production/stages', '/material-plan'],
    'Sex hisoboti': [`/production/report?from=${month}&to=${month}`],
    Kafolat: ['/warranty'],
    Hujjatlar: ['/documents', '/clients', '/invoices']
};
const ROLE_PAGES = {
    admin: Object.keys(PAGES), manager: Object.keys(PAGES),
    accountant: ['Bosh sahifa', 'Tranzaksiyalar', 'Savdo', 'Hujjatlar', 'Mijozlar'],
    seller: ['Savdo', 'Mijozlar', 'Hujjatlar', 'Kafolat'],
    foreman: ['Ishlab chiqarish', 'Ombor', 'Sex hisoboti'],
    storekeeper: ['Ombor']
};

const run = async () => {
    const server = await startServer();
    try {
        const client = createClient(server.url);
        const tokens = { admin: await client.login(), ...await client.createRoles(ROLES) };
        const started = Date.now();
        const data = await seed(client);
        console.log(`Ma'lumot tayyor (${Math.round((Date.now() - started) / 1000)} s): ${SIZE.sales} savdo, ${SIZE.units} drobilka, ${SIZE.bankRows} bank qatori`);

        const times = {};
        const errors = [];
        const created = [];
        const timed = async (label, task) => {
            const begin = performance.now();
            const responses = await task();
            (times[label] ||= []).push(performance.now() - begin);
            responses.filter((r) => r.s !== 200).forEach((r) => errors.push(`${label}: ${r.s} ${JSON.stringify(r.b)}`));
            return responses;
        };
        const openUnits = [...data.openUnits];
        const pick = (list, i) => list[i % list.length];
        const writes = {
            seller: (token, i) => timed('Yozish: buyurtma', async () => {
                const sale = await client.as(token, 'POST', '/sales', {
                    clientId: pick(data.clients, i).id, date: daysAgo(0), lineItems: [{ productId: pick(data.products, i).id, quantity: 1, price: 50000 }]
                });
                if (sale.s === 200) created.push(sale.b.number);
                return [sale];
            }),
            foreman: (token) => {
                const unit = openUnits.shift();
                return unit && timed('Yozish: bosqich', async () => [
                    await client.as(token, 'POST', `/production/units/${unit.id}/stage`, { stage: 1, result: 'pass', employeeId: data.employee.id, hours: 1 })
                ]);
            },
            storekeeper: (token, i) => timed('Yozish: kirim', async () => [
                await client.as(token, 'POST', '/inventory-movements', { productId: pick(data.products, i).id, type: 'in', quantity: 1 })
            ])
        };

        const until = Date.now() + SECONDS * 1000;
        await Promise.all(USERS.map(async (role, n) => {
            for (let i = n; Date.now() < until; i++) {
                const page = pick(ROLE_PAGES[role], i);
                await timed(page, () => Promise.all(PAGES[page].map((route) => client.as(tokens[role], 'GET', route))));
                if (writes[role] && i % 4 === 0) await writes[role](tokens[role], i);
            }
        }));

        const at = (sorted, share) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]);
        console.log(`\n${USERS.length} kishi, ${SECONDS} soniya, tanaffussiz:`);
        console.table(Object.fromEntries(Object.entries(times).sort().map(([label, list]) => {
            const sorted = [...list].sort((a, b) => a - b);
            return [label, { soni: list.length, "o'rtacha (ms)": at(sorted, 0.5), '95% (ms)': at(sorted, 0.95), 'eng sekin (ms)': at(sorted, 1) }];
        })));

        const slowest = Math.max(...Object.values(times).flat());
        const duplicates = created.length - new Set(created).size;
        const problems = [
            ...(errors.length ? [`${errors.length} ta so'rov xato: ${errors[0]}`] : []),
            ...(duplicates ? [`${duplicates} ta buyurtma raqami takrorlandi`] : []),
            ...(slowest > LIMIT_MS ? [`eng sekin ochilish ${Math.round(slowest)} ms, talab ${LIMIT_MS} ms`] : [])
        ];
        console.log(problems.length ? `XATO: ${problems.join('; ')}` : `O'TDI: eng sekini ${Math.round(slowest)} ms, talab ${LIMIT_MS} ms`);
        process.exitCode = problems.length ? 1 : 0;
    } finally {
        await server.stop();
    }
};

module.exports = { seed };
if (require.main === module) run().catch((err) => { console.error(err); process.exitCode = 1; });
