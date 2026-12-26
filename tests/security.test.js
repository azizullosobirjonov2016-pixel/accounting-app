const fs = require('node:fs');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const sqlite3 = require('sqlite3');
const { suite } = require('./helper');

suite('Xavfsizlik', async ({ c, ok, server }) => {
    const g = async (p, h = {}) => {
        const r = await fetch(server.url + p, { headers: h });
        return { s: r.status, h: r.headers, t: await r.text() };
    };
    const sql = (query) =>
        new Promise((resolve, reject) => {
            const db = new sqlite3.Database(server.dbFile);
            db.run(query, (err) => db.close(() => (err ? reject(err) : resolve())));
        });
    ok('zaif parol 400', (await c('POST', '/users', { username: 'zaif', role: 'seller', password: '1', name: 'A' })).s, 400);
    for (const p of [
        '/accounting.db',
        '/server.js',
        '/package.json',
        '/.env',
        '/.jwt-secret',
        '/backups/',
        '/yuklamalar/docs_301758771.xlsx',
        '/js/../accounting.db',
        '/js/%2e%2e/accounting.db',
        '/css/..%2faccounting.db',
        '/js/..%5caccounting.db'
    ])
        ok('yopiq ' + p, (await g(p)).s, 404);
    ok('sahifa ochiq', [(await g('/')).s, (await g('/js/app.js')).s, (await g('/css/styles.css')).s], [200, 200, 200]);
    const id = jwt.decode((await c('POST', '/auth/login', { username: 'admin', password: 'admin123' })).b.token).userId;
    for (const k of ['your-secret-key-change-in-production', 'your-secret-key-change-this-in-production'])
        ok('eski kalitli token 401', (await g('/api/clients', { Authorization: 'Bearer ' + jwt.sign({ userId: id, role: 'admin' }, k) })).s, 401);
    ok('kalit fayli huquqi 600', (fs.statSync(path.join(server.dir, '.jwt-secret')).mode & 0o777).toString(8), '600');
    ok("begona domen CORS yo'q", (await g('/api/clients', { Origin: 'https://yomon.uz' })).h.get('access-control-allow-origin'), null);
    const L = (u, p) => c('POST', '/auth/login', { username: u, password: p });
    ok(
        '10 xatodan keyin 429 (parallel)',
        (await Promise.all(Array.from({ length: 14 }, () => L('qurbon', 'x')))).filter((r) => r.s === 429).length,
        4
    );
    ok('admin bloklanmadi', (await L('admin', 'admin123')).s, 200);
    ok('login obyekt 400', (await c('POST', '/auth/login', { username: { a: 1 }, password: 'x' })).s, 400);
    await c('POST', '/users', { username: 'm1', password: 'menejer12', name: 'M', role: 'manager' });
    const mt = (await L('m1', 'menejer12')).b.token;
    await sql("UPDATE users SET role='user' WHERE username='m1'");
    ok('rol tushirilsa darhol kuchga kiradi', (await g('/api/production/summary', { Authorization: 'Bearer ' + mt })).s, 403);
    await sql("DELETE FROM users WHERE username='m1'");
    ok("o'chirilgan foydalanuvchi 401", (await g('/api/clients', { Authorization: 'Bearer ' + mt })).s, 401);
});
