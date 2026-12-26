const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { startServer, freePort } = require('./helper');

const post = (port, ip, body) =>
    new Promise((resolve, reject) => {
        const headers = { 'Content-Type': 'application/json', 'X-Forwarded-For': ip, 'X-Forwarded-Proto': 'https' };
        const req = http.request({ host: '127.0.0.1', port, path: '/api/auth/login', method: 'POST', headers }, (res) => {
            res.resume();
            resolve(res);
        });
        req.on('error', reject).end(JSON.stringify(body));
    });

test("Cloudflare Tunnel: har bir kiruvchi o'z manzili bilan cheklanadi", { timeout: 60000 }, async () => {
    const port = await freePort();
    const server = await startServer({ LOCAL_HTTP_PORT: String(port), TRUST_PROXY: 'loopback' });
    try {
        const register = (body) =>
            fetch(`http://127.0.0.1:${port}/api/auth/register`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
        // start-online.ps1 bo'sh so'rov bilan rahbar bor-yo'qligini shunday biladi
        assert.strictEqual((await register({})).status, 400);
        assert.strictEqual((await register({ username: 'admin', password: 'admin123', name: 'A' })).status, 200);
        assert.strictEqual((await register({})).status, 403);

        const wrong = { username: 'admin', password: 'xato' };
        for (let i = 0; i < 10; i++) await post(port, '203.0.113.5', wrong);
        assert.strictEqual((await post(port, '203.0.113.5', wrong)).statusCode, 429, "hujumchi to'xtatiladi");
        // Soxta manzil oldiga qo'shilsa ham, Cloudflare yozgan oxirgi (haqiqiy) manzil hisoblanadi
        assert.strictEqual((await post(port, '1.1.1.1, 203.0.113.5', wrong)).statusCode, 429, 'soxta manzil yordam bermaydi');
        const owner = await post(port, '198.51.100.7', { username: 'admin', password: 'admin123' });
        assert.strictEqual(owner.statusCode, 200, 'rahbar bloklanmaydi');
        assert.ok(owner.headers['strict-transport-security']);
    } finally {
        await server.stop();
    }
});
