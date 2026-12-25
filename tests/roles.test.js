const { suite, GOOD_TESTS } = require('./helper');

suite('Rollar', async ({ as, signIn, stock, ok }) => {
    const T = { admin: await signIn('admin', 'admin123') };
    const q = (r, m, p, b) => as(T[r] || '', m, p, b);
    const lg = async (u, p) => await q('x', 'POST', '/auth/login', { username: u, password: p });

    ok('reg closed', (await q('admin', 'POST', '/auth/register', { username: 'z', password: 'zzzzzzzz1', name: 'z' })).s, 403);
    const ids = {};
    for (const r of ['foreman', 'storekeeper', 'seller', 'accountant', 'manager', 'user']) {
        const u = await q('admin', 'POST', '/users', { username: r, password: r + '12345', name: r, role: r });
        ok('create ' + r, u.s, 200);
        ids[r] = u.b.id;
        const l = await lg(r, r + '12345');
        T[r] = l.b.token;
    }
    ok('bad role', (await q('admin', 'POST', '/users', { username: 'q', password: 'qqqqqqqq', name: 'q', role: '__proto__' })).s, 400);
    ok('dup', (await q('admin', 'POST', '/users', { username: 'seller', password: 'qqqqqqqq', name: 'q', role: 'seller' })).b.error, 'Bu login band');
    // data with distinctive costs
    const A = (m, p, b) => q('admin', m, p, b);
    const mat = (await A('POST', '/products', { name: "Po'lat", unit: 'kg', purchasePrice: 7771, sellingPrice: 9992 })).b;
    const fin = (await A('POST', '/products', { name: 'Drobilka', unit: 'dona', purchasePrice: 0, sellingPrice: 555000 })).b;
    ok(
        'in',
        (await q('storekeeper', 'POST', '/inventory-movements', { productId: mat.id, type: 'in', quantity: 1000, unitCost: 7771 })).s < 300,
        true
    );
    const cl = (await q('seller', 'POST', '/clients', { name: 'Mijoz' })).b,
        su = (await q('storekeeper', 'POST', '/suppliers', { name: 'Taminot' })).b;
    ok('cl', !!cl.id && !!su.id, true);
    const em = (await q('accountant', 'POST', '/employees', { name: 'Usta', position: 'p', salary: 4443330 })).b;
    ok('emp', !!em.id, true);
    const rc = await q('foreman', 'POST', '/production/recipes', {
        name: 'R',
        finishedProductId: fin.id,
        materials: [{ productId: mat.id, quantity: 10, qtyPerUnit: 10 }],
        overheadCost: 0,
        productId: fin.id
    });
    ok('recipe', [rc.s], [200]);
    const un = await q('foreman', 'POST', '/production/units', { recipeId: rc.b.id, quantity: 2 });
    ok('units', un.s, 200);
    const stages = (await q('foreman', 'GET', '/production/stages')).b;
    const uid = un.b[0].id;
    let last;
    for (const s of stages)
        last = await q('foreman', 'POST', '/production/units/' + uid + '/stage', {
            stage: stages.indexOf(s) + 1,
            employeeId: em.id,
            hours: 2,
            result: 'pass',
            tests: GOOD_TESTS
        });
    ok('8 stages', [last.s, last.b && last.b.status], [200, 'done']);
    ok('fin stock', (await A('GET', '/products/' + fin.id)).b.stock, 1);
    const inv = await q('seller', 'POST', '/invoices', {
        unitIds: [uid],
        clientId: cl.id,
        lineItems: [{ productId: fin.id, quantity: 1, price: 555000 }]
    });
    ok('invoice', inv.s, 200);
    ok('seller pay out', (await q('seller', 'POST', '/transactions', { type: 'expense', amount: 5, category: 'other', date: '2026-01-01' })).s, 403);
    ok('seller pay in', (await q('seller', 'POST', '/transactions', { type: 'income', amount: 5 })).s, 403);
    const xt = await q('accountant', 'POST', '/transactions', { type: 'expense', amount: 888123, category: 'rent', date: '2026-01-01' });
    ok('acc exp', xt.s < 300, true);
    ok(
        'seller hidden trans',
        [
            (await q('seller', 'GET', '/transactions/' + xt.b.id)).s,
            (await q('seller', 'GET', '/transactions?includeCancelled=true')).b.some((t) => t.type !== 'income')
        ],
        [404, false]
    );
    const pd = await q('accountant', 'POST', '/documents', {
        type: 'invoice-faktura',
        number: 'X1',
        supplierId: su.id,
        title: 't',
        html: '<p>1</p>'
    });
    ok('doc', pd.s < 300, true);
    ok(
        'seller supplier doc',
        [
            (await q('seller', 'GET', '/documents/' + pd.b.id)).s,
            (await q('seller', 'PUT', '/documents/' + pd.b.id + '/status', { status: 'sent' })).s,
            (await q('seller', 'GET', '/documents')).b.length
        ],
        [404, 404, 0]
    );
    // prices
    const P = (r, b) => q(r, 'PUT', '/products/' + mat.id, { name: "Po'lat", unit: 'kg', ...b });
    for (const r of ['storekeeper', 'accountant']) {
        ok(r + ' price', (await P(r, { purchasePrice: 1 })).s, 403);
        ok(r + ' rename', (await P(r, { minStock: 3 })).s, 200);
    }
    const m2 = (await A('GET', '/products/' + mat.id)).b;
    ok('price kept', [m2.purchasePrice, m2.sellingPrice], [7771, 9992]);
    ok('admin price', (await P('admin', { purchasePrice: 7771, sellingPrice: 10000 })).b.sellingPrice, 10000);
    ok('sk adjust', (await q('storekeeper', 'POST', '/inventory-movements', { productId: mat.id, type: 'adjust', quantity: 1 })).s, 403);
    // matrix GET
    const all = [
        '/clients',
        '/suppliers',
        '/products',
        '/inventory-movements',
        '/transactions',
        '/invoices',
        '/documents',
        '/production/recipes',
        '/production/orders',
        '/production/units',
        '/production/units/' + uid,
        '/production/summary?month=2026-12',
        '/employees',
        '/payroll',
        '/statistics',
        '/activity-log',
        '/backup',
        '/users',
        '/settings',
        '/company-info'
    ];
    const exp = {
        foreman: [2, 3, 7, 8, 9, 10, 12, 18, 19],
        storekeeper: [1, 2, 3, 18, 19],
        seller: [0, 2, 4, 5, 6, 18, 19],
        accountant: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 18, 19],
        manager: all.map((_, i) => i).filter((i) => i !== 17),
        admin: all.map((_, i) => i),
        user: []
    };
    const secret = {
        foreman: /7771|77710|4443330|555000|9992|10000|"(salary|purchasePrice|sellingPrice|cost|materialCost|laborCost|productionCost)"/,
        seller: /7771|4443330|"(salary|purchasePrice|cogsTransaction|cogs|cost)"|888123/,
        storekeeper: /4443330|"salary"/
    };
    for (const r in exp)
        for (let i = 0; i < all.length; i++) {
            const x = await q(r, 'GET', all[i]);
            ok(r + ' GET ' + all[i], x.s, exp[r].includes(i) ? 200 : 403);
            if (x.s === 200 && secret[r]) ok(r + ' leak ' + all[i], (JSON.stringify(x.b).match(secret[r]) || [])[0], undefined);
        }
    ok('invoice resp leak', /7771|cogs/.test(JSON.stringify(inv.b)), false);
    ok('stage resp leak', /cost/i.test(JSON.stringify(last.b)), false);
    // write denials
    for (const [r, m, p] of [
        ['foreman', 'POST', '/production/orders'],
        ['foreman', 'POST', '/products'],
        ['seller', 'POST', '/inventory-movements'],
        ['seller', 'POST', '/products'],
        ['storekeeper', 'POST', '/invoices'],
        ['accountant', 'PUT', '/settings'],
        ['accountant', 'DELETE', '/clients/' + cl.id],
        ['accountant', 'POST', '/users'],
        ['manager', 'PUT', '/settings'],
        ['manager', 'POST', '/backup/restore'],
        ['seller', 'DELETE', '/transactions/' + xt.b.id],
        ['user', 'POST', '/clients'],
        ['foreman', 'GET', '/Employees/'],
        ['seller', 'GET', '/EMPLOYEES'],
        ['seller', 'GET', '//employees'],
        ['seller', 'GET', '/%65mployees']
    ]) {
        const x = await q(r, m, p, m === 'GET' ? undefined : {});
        const good = r === 'foreman' && p === '/Employees/' ? !/4443330/.test(JSON.stringify(x.b)) : [403, 404].includes(x.s);
        ok(r + ' ' + m + ' ' + p + ' ' + x.s, good, true);
    }
    ok('acc delete trans', (await q('accountant', 'DELETE', '/transactions/' + xt.b.id)).s, 200);
    // users
    ok('last admin', (await A('PUT', '/users/' + (await A('GET', '/users')).b.users.find((u) => u.role === 'admin').id, { role: 'seller' })).s, 400);
    ok('no hash', /password/.test(JSON.stringify((await A('GET', '/users')).b)), false);
    await A('PUT', '/users/' + ids.seller, { role: 'user' });
    ok('closed now', (await q('seller', 'GET', '/clients')).s, 403);
    // token vaqti soniyagacha yaxlitlanadi
    await new Promise((r) => setTimeout(r, 1100));
    await A('PUT', '/users/' + ids.seller, { role: 'seller', password: 'yangi12345' });
    ok('old token dead', (await q('seller', 'GET', '/clients')).s, 401);
    ok('login new', (await lg('seller', 'yangi12345')).s, 200);
    ok('login old', (await lg('seller', 'seller12345')).s, 401);
    ok('own pw wrong', (await q('foreman', 'POST', '/auth/password', { currentPassword: 'x', newPassword: '12345678a' })).s, 400);
    const np = await q('foreman', 'POST', '/auth/password', { currentPassword: 'foreman12345', newPassword: '12345678a' });
    ok('own pw', np.s, 200);
    ok('old tok', (await q('foreman', 'GET', '/products')).s, 401);
    T.foreman = np.b.token;
    ok('new tok', (await q('foreman', 'GET', '/products')).s, 200);
});
