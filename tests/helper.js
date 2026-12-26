// Testlar uchun yordamchi. Har bir test fayli o'z serverini vaqtinchalik papkadagi bo'sh baza bilan ishga tushiradi:
// loyiha papkasidagi haqiqiy baza, zaxiralar va .env fayliga tegilmaydi.
const { spawn } = require('node:child_process');
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const ROLES = ['foreman', 'storekeeper', 'seller', 'accountant', 'manager'];

// 8-bosqich sinovlarining me'yordagi natijalari
const GOOD_TESTS = {
    bearingTemp: 62, noNoise: true, vibration: 3.1, grainMass: 85, grainMinutes: 9.5, grainEnergy: 1.4,
    interlockStops: 5, emergencyStops: 5, groundResistance: 0.05
};

const freePort = () => new Promise((resolve, reject) => {
    const probe = net.createServer().on('error', reject);
    probe.listen(0, () => {
        const { port } = probe.address();
        probe.close(() => resolve(port));
    });
});

const startServer = async (extraEnv = {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'accounting-test-'));
    const port = await freePort();
    const env = { ...process.env, PORT: String(port), DB_PATH: path.join(dir, 'test.db') };
    for (const key of ['JWT_SECRET', 'BACKUP_DIR', 'BASE_CURRENCY', 'CORS_ORIGIN', 'TRUST_PROXY', 'HTTPS_KEY', 'HTTPS_CERT', 'HTTP_REDIRECT_PORT', 'LOCAL_HTTP_PORT']) delete env[key];
    Object.assign(env, extraEnv);
    // cwd vaqtinchalik papka: loyihadagi .env o'qilmaydi
    const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    child.stdout.on('data', (chunk) => { log += chunk; });
    child.stderr.on('data', (chunk) => { log += chunk; });
    const exited = new Promise((resolve) => { child.once('exit', resolve); });

    const stop = async () => {
        child.kill();
        await exited;
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    };
    const url = `http://localhost:${port}`;
    for (const deadline = Date.now() + 20000; ;) {
        if (log.includes('Accounting Server running')) break;
        if (child.exitCode !== null || Date.now() > deadline) {
            await stop();
            throw new Error(`Server ishga tushmadi:\n${log}`);
        }
        await new Promise((resolve) => { setTimeout(resolve, 100); });
    }
    return { url, port, dir, dbFile: env.DB_PATH, stop, getLog: () => log };
};

const createClient = (url) => {
    let adminToken = '';
    // s - javob kodi, b - javob tanasi
    const as = async (token, method, route, body) => {
        const res = await fetch(`${url}/api${route}`, {
            method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        return { s: res.status, b: await res.json().catch(() => null) };
    };
    const c = (method, route, body) => as(adminToken, method, route, body);
    const signIn = async (username, password) => (await as('', 'POST', '/auth/login', { username, password })).b.token;
    return {
        as, c, signIn,
        login: async () => {
            await as('', 'POST', '/auth/register', { username: 'admin', password: 'admin123', name: 'Rahbar' });
            adminToken = await signIn('admin', 'admin123');
            return adminToken;
        },
        // Har bir roldan bittadan foydalanuvchi ochadi va tokenlarini qaytaradi
        createRoles: async (roles = ROLES) => {
            const tokens = {};
            for (const role of roles) {
                await c('POST', '/users', { username: role, password: `${role}12345`, name: role, role });
                tokens[role] = await signIn(role, `${role}12345`);
            }
            return tokens;
        },
        stock: async (productId) => (await c('GET', `/products/${productId}`)).b.stock
    };
};

// Bitta server ustidagi ketma-ket tekshiruvlar. ok() birinchi xatoda to'xtamaydi, oxirida hamma xato birga ko'rsatiladi.
const suite = (name, body) => test(name, { timeout: 120000 }, async () => {
    const server = await startServer();
    const failures = [];
    let count = 0;
    const ok = (label, actual, expected) => {
        count += 1;
        try {
            assert.deepStrictEqual(actual, expected);
        } catch {
            failures.push(`${label}: ${JSON.stringify(actual)}, kutilgani ${JSON.stringify(expected)}`);
        }
    };
    try {
        const client = createClient(server.url);
        await client.login();
        await body({ ...client, ok, server });
    } catch (err) {
        failures.push(`Test to'xtab qoldi: ${err.stack}\nServer jurnali:\n${server.getLog().slice(-2000)}`);
    } finally {
        await server.stop();
    }
    if (failures.length) assert.fail(`${count} tekshiruvdan ${failures.length} tasi xato:\n- ${failures.join('\n- ')}`);
});

module.exports = { suite, startServer, createClient, GOOD_TESTS, ROLES, ROOT, freePort };
