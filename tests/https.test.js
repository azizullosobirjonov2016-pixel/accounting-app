const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { makeCert } = require('../scripts/make-cert');
const { startServer, freePort } = require('./helper');

const get = (client, options) =>
    new Promise((resolve, reject) => {
        client
            .get(options, (res) => {
                res.resume();
                resolve(res);
            })
            .on('error', reject);
    });

test("Korxona tarmog'i: HTTPS", { timeout: 60000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'accounting-cert-'));
    let server;
    try {
        const { name, certFile, created } = await makeCert(dir);
        const ca = fs.readFileSync(certFile);
        assert.strictEqual(created, true);
        assert.strictEqual((await makeCert(dir)).created, false, 'yaroqli sertifikat almashtirilmaydi');
        assert.deepStrictEqual(fs.readFileSync(certFile), ca);

        const redirectPort = await freePort();
        server = await startServer({ HTTPS_KEY: path.join(dir, 'server.key'), HTTPS_CERT: certFile, HTTP_REDIRECT_PORT: String(redirectPort) });
        const at = { host: '127.0.0.1', port: server.port };
        // Sertifikat o'rnatilgan kompyuter: nom va IP bo'yicha ogohlantirishsiz ochiladi
        for (const servername of [name, 'localhost']) assert.strictEqual((await get(https, { ...at, ca, servername })).statusCode, 200, servername);
        const page = await get(https, { ...at, ca });
        assert.strictEqual(page.statusCode, 200, 'IP manzil');
        assert.strictEqual(page.headers['strict-transport-security'], undefined);
        await assert.rejects(get(https, at), "sertifikat o'rnatilmagan bo'lsa ishonilmaydi");

        const moved = await get(http, { host: '127.0.0.1', port: redirectPort, path: '/api/clients', headers: { Host: `${name}:80` } });
        assert.deepStrictEqual([moved.statusCode, moved.headers.location], [302, `https://${name}:${server.port}/`]);
        const bad = await get(http, { host: '127.0.0.1', port: redirectPort, headers: { Host: 'a.uz/@b' } });
        assert.strictEqual(bad.statusCode, 400);
    } finally {
        if (server) await server.stop();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("80-port band bo'lsa ham asosiy server ishlaydi", { timeout: 60000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'accounting-cert-'));
    const busy = http.createServer().listen(0);
    let server;
    try {
        const { certFile } = await makeCert(dir);
        server = await startServer({
            HTTPS_KEY: path.join(dir, 'server.key'),
            HTTPS_CERT: certFile,
            HTTP_REDIRECT_PORT: String(busy.address().port)
        });
        const page = await get(https, { host: 'localhost', port: server.port, ca: fs.readFileSync(certFile) });
        assert.strictEqual(page.statusCode, 200);
    } finally {
        busy.close();
        if (server) await server.stop();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
