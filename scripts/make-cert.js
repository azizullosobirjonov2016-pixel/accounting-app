// Korxona tarmog'i uchun HTTPS sertifikati (domen yo'q joyda): node scripts/make-cert.js <papka>
// server.key - maxfiy kalit, hech kimga berilmaydi. server.cer - boshqa kompyuterlarga o'rnatiladigan ochiq sertifikat.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { X509Certificate } = require('crypto');
const selfsigned = require('selfsigned');

const lanAddresses = () => Object.values(os.networkInterfaces()).flat()
    .filter(a => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')).map(a => a.address);

const makeCert = async (dir) => {
    const name = os.hostname().toLowerCase();
    const certFile = path.join(dir, 'server.cer');
    const keyFile = path.join(dir, 'server.key');
    if (fs.existsSync(certFile) && fs.existsSync(keyFile)) {
        const old = new X509Certificate(fs.readFileSync(certFile));
        const month = 30 * 86400000;
        // Yangi sertifikatni hamma kompyuterga qayta o'rnatish kerak bo'ladi, shuning uchun yaroqlisi almashtirilmaydi
        if (old.checkHost(name) && new Date(old.validTo) - Date.now() > month) return { name, certFile, created: false };
    }
    const notAfterDate = new Date();
    notAfterDate.setFullYear(notAfterDate.getFullYear() + 10);
    const pems = await selfsigned.generate([{ name: 'commonName', value: name }], {
        keySize: 2048, algorithm: 'sha256', notAfterDate,
        extensions: [
            // cA: false - bu sertifikat bilan boshqa saytlarga sertifikat yasab bo'lmaydi
            { name: 'basicConstraints', cA: false, critical: true },
            { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
            { name: 'extKeyUsage', serverAuth: true },
            { name: 'subjectAltName', altNames: [
                ...[name, 'localhost'].map(value => ({ type: 2, value })),
                ...['127.0.0.1', ...lanAddresses()].map(ip => ({ type: 7, ip }))
            ] }
        ]
    });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(keyFile, pems.private, { mode: 0o600 });
    fs.writeFileSync(certFile, pems.cert);
    return { name, certFile, created: true };
};

module.exports = { makeCert, lanAddresses };
if (require.main === module) {
    makeCert(path.resolve(process.argv[2] || 'cert'))
        .then(({ name, certFile, created }) => console.log(`${created ? 'Sertifikat yaratildi' : 'Sertifikat yaroqli'}: ${name}, ${certFile}`))
        .catch((err) => { console.error(err.message); process.exitCode = 1; });
}
