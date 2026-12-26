const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const sqlite3 = require('sqlite3').verbose();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const { randomUUID, randomBytes } = require('crypto');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 5000;
const DB_FILE = path.resolve(process.env.DB_PATH || './accounting.db');
const DATA_DIR = path.dirname(DB_FILE);

// Kodda yoki .env.example'da ochiq turgan kalit bilan har kim admin tokeni yasay oladi. Shuning uchun
// JWT_SECRET berilmagan yoki namunadagi qiymat qolgan bo'lsa, tasodifiy kalit yaratilib, baza yonida saqlanadi.
const loadJwtSecret = () => {
    const fromEnv = process.env.JWT_SECRET || '';
    if (fromEnv && !fromEnv.startsWith('your-')) {
        if (fromEnv.length < 32) console.warn('OGOHLANTIRISH: JWT_SECRET juda qisqa, kamida 32 belgi tavsiya etiladi');
        return fromEnv;
    }
    const file = path.join(DATA_DIR, '.jwt-secret');
    try {
        const saved = fs.readFileSync(file, 'utf8').trim();
        if (saved.length >= 64) return saved;
    } catch (err) {
        if (err.code !== 'ENOENT') throw err;
    }
    const secret = randomBytes(48).toString('hex');
    fs.writeFileSync(file, secret, { mode: 0o600 });
    console.log(`JWT kaliti yaratildi: ${file}`);
    return secret;
};
const JWT_SECRET = loadJwtSecret();
const BASE_CURRENCY = process.env.BASE_CURRENCY || 'UZS';

// Teskari proksi (Caddy, Nginx) ortida TRUST_PROXY=1 qo'ying - aks holda hamma mijoz bitta IP bo'lib ko'rinadi
// TRUST_PROXY=loopback - proksi shu kompyuterda (Cloudflare Tunnel): tarmoqdan to'g'ridan-to'g'ri kelgan soxta manzilga ishonilmaydi
if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY === 'loopback' ? 'loopback' : Number(process.env.TRUST_PROXY) || 1);
app.disable('x-powered-by');

app.use((req, res, next) => {
    res.set({
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
            "img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
    });
    // Korxona ichidagi o'zimiz yaratgan sertifikatda bu sarlavha yuborilmaydi: aks holda sertifikat o'rnatilmagan
    // kompyuterda brauzer ogohlantirishdan o'tishga ham yo'l qo'ymaydi
    if (req.secure && !req.socket.encrypted) res.set('Strict-Transport-Security', 'max-age=31536000');
    if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
    next();
});

// Middleware
// Boshqa domendagi sahifalar API'ga kira olmaydi. Kerak bo'lsa: CORS_ORIGIN=https://a.uz,https://b.uz
if (process.env.CORS_ORIGIN) app.use(cors({ origin: process.env.CORS_ORIGIN.split(',').map(o => o.trim()) }));
// Zaxira fayli katta bo'ladi (hujjat matnlari) - faqat shu manzilga va faqat admin uchun katta limit
app.use('/api/backup/restore', (req, res, next) => authenticate(req, res, next),
    (req, res, next) => requireRole('admin')(req, res, next), bodyParser.json({ limit: '100mb' }));
app.use('/api/bank-import', (req, res, next) => authenticate(req, res, next), bodyParser.json({ limit: '5mb' }));
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

// Faqat frontend fayllari beriladi. Butun papkani ochish bazani (accounting.db) ham hammaga berib qo'yardi.
app.get(['/', '/index.html'], (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.use('/css', express.static(path.join(__dirname, 'css')));
app.use('/js', express.static(path.join(__dirname, 'js')));

// Database initialization
const db = new sqlite3.Database(DB_FILE, (err) => {
    if (err) console.error('Database connection error:', err);
    else console.log('Connected to SQLite database');
});

// Zaxiradan tiklash alohida ulanishda yozadi - shu payt kelgan so'rovlar xato bermay kutadi
db.configure('busyTimeout', 10000);

// Promise helpers around sqlite3's callback API
const dbRun = (sql, params = []) => new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
        if (err) reject(err); else resolve(this);
    });
});
const dbGet = (sql, params = []) => new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => { if (err) reject(err); else resolve(row); });
});
const dbAll = (sql, params = []) => new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => { if (err) reject(err); else resolve(rows); });
});

const pendingColumns = [];
const addColumnIfNotExists = (table, columnName, columnDef) => {
    pendingColumns.push(new Promise((resolve) => {
        db.all(`PRAGMA table_info(${table})`, (err, rows) => {
            if (err) { console.error('PRAGMA error', err); return resolve(); }
            if (rows.some(r => r.name === columnName)) return resolve();
            db.run(`ALTER TABLE ${table} ADD COLUMN ${columnDef}`, (err) => {
                if (err) console.error(`Could not add column ${columnName} to ${table}:`, err.message);
                resolve();
            });
        });
    }));
};

// Yozuvlar ko'payganda bog'lanish bo'yicha qidiruv butun jadvalni o'qimasin
const INDEXES = [['invoices', 'orderId'], ['transactions', 'invoiceId'], ['transactions', 'orderId'], ['transactions', 'clientId'],
    ['production_units', 'orderId'], ['production_units', 'invoiceId'], ['production_stage_log', 'unitId'], ['warranty_claims', 'unitId']];

const CANCELLABLE_TABLES = ['clients', 'suppliers', 'products', 'transactions', 'invoices',
    'production_recipes', 'production_orders', 'production_units', 'employees', 'payroll_records', 'documents', 'sales_orders', 'warranty_claims'];

// Kasr miqdorlarda 0.1 + 0.2 = 0.30000000000000004 kabi qoldiqlarni yo'qotadi
const roundQty = (n) => Math.round(n * 1e6) / 1e6;

const returnStock = async (items) => {
    for (const item of items) {
        await dbRun('UPDATE products SET stock = ROUND(stock + ?, 6) WHERE id = ?', [item.quantity, item.productId]);
    }
};

// Hamma qatorni ombordan ayiradi yoki hech birini: bir mahsulot bir necha qatorda bo'lsa jamlab tekshiradi.
// Yetarli bo'lsa null, yetishmasa xato matni qaytadi (nima qancha yetishmasligi - xarid uchun ro'yxat).
const takeStock = async (items) => {
    const totals = new Map();
    items.forEach(i => totals.set(i.productId, roundQty((totals.get(i.productId) || 0) + Number(i.quantity))));

    const taken = [];
    const shortages = [];
    for (const [productId, quantity] of totals) {
        const result = await dbRun(
            'UPDATE products SET stock = ROUND(stock - ?, 6) WHERE id = ? AND cancelledAt IS NULL AND ROUND(stock - ?, 6) >= 0',
            [quantity, productId, quantity]
        );
        if (result.changes > 0) {
            taken.push({ productId, quantity });
        } else {
            const p = await dbGet('SELECT name, unit, stock FROM products WHERE id = ?', [productId]);
            const stock = (p && p.stock) || 0;
            shortages.push(`"${p ? p.name : productId}": kerak ${quantity}, mavjud ${stock}, yetishmaydi ${roundQty(quantity - stock)} ${(p && p.unit) || ''}`.trim());
        }
    }
    if (shortages.length === 0) return null;
    await returnStock(taken);
    return `Omborda yetarli emas: ${shortages.join('; ')}`;
};

// Tayyor mahsulotni omborga kirim qilib, o'rtacha o'lchangan tannarxni qayta hisoblaydi (bitta atomar so'rov)
const receiveFinished = (productId, quantity, unitCost) => dbRun(
    `UPDATE products SET
        purchasePrice = CASE WHEN COALESCE(stock, 0) + ? > 0
            THEN (COALESCE(stock, 0) * COALESCE(purchasePrice, 0) + ? * ?) / (COALESCE(stock, 0) + ?) ELSE ? END,
        stock = ROUND(COALESCE(stock, 0) + ?, 6)
     WHERE id = ?`,
    [quantity, quantity, unitCost, quantity, unitCost, quantity, productId]
);

// Ro'yxatlar bekor qilingan yozuvlarni ko'rsatmaydi; ?includeCancelled=true ularni ham qaytaradi
const activeOnly = (req) => (req.query.includeCancelled === 'true' ? '' : 'WHERE cancelledAt IS NULL');

// Yozuvni bekor qiladi. 'cancelled' faqat birinchi marta qaytadi - qoldiq/provodka faqat shunda
// tiklanadi, takroriy so'rov ularni ikkinchi marta o'zgartirmaydi.
const cancelRecord = async (table, id, user) => {
    const result = await dbRun(
        `UPDATE ${table} SET cancelledAt = ?, cancelledBy = ? WHERE id = ? AND cancelledAt IS NULL`,
        [new Date().toISOString(), user.username || user.userId || '', id]
    );
    if (result.changes > 0) return 'cancelled';
    return (await dbGet(`SELECT id FROM ${table} WHERE id = ?`, [id])) ? 'already' : 'missing';
};

const cancelHandler = (table, label) => async (req, res) => {
    try {
        const outcome = await cancelRecord(table, req.params.id, req.user);
        if (outcome === 'missing') return res.status(404).json({ error: `${label} not found` });
        res.json({ message: `${label} cancelled` });
    } catch (err) { res.status(500).json({ error: err.message }); }
};

// Initialize database schema
const initializeDatabase = () => {
    db.serialize(() => {
        db.run(`CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            username TEXT UNIQUE NOT NULL,
            password TEXT NOT NULL,
            name TEXT NOT NULL,
            role TEXT NOT NULL,
            createdAt TEXT NOT NULL
        )`);

        db.run(`CREATE TABLE IF NOT EXISTS clients (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            stir TEXT,
            phone TEXT,
            address TEXT,
            bankAccount TEXT,
            mfo TEXT,
            createdAt TEXT NOT NULL
        )`);

        db.run(`CREATE TABLE IF NOT EXISTS suppliers (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            stir TEXT,
            phone TEXT,
            address TEXT,
            productType TEXT,
            bankAccount TEXT,
            mfo TEXT,
            createdAt TEXT NOT NULL
        )`);

        db.run(`CREATE TABLE IF NOT EXISTS products (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            category TEXT,
            unit TEXT,
            purchasePrice REAL,
            sellingPrice REAL,
            stock INTEGER DEFAULT 0,
            minStock INTEGER DEFAULT 0,
            default_currency TEXT,
            createdAt TEXT NOT NULL
        )`);

        db.run(`CREATE TABLE IF NOT EXISTS inventory_movements (
            id TEXT PRIMARY KEY,
            productId TEXT NOT NULL,
            type TEXT NOT NULL,
            quantity INTEGER NOT NULL,
            newStock INTEGER,
            date TEXT NOT NULL,
            description TEXT,
            createdAt TEXT NOT NULL
        )`);

        db.run(`CREATE TABLE IF NOT EXISTS transactions (
            id TEXT PRIMARY KEY,
            date TEXT NOT NULL,
            clientId TEXT,
            supplierId TEXT,
            payrollRecordId TEXT,
            type TEXT NOT NULL,
            category TEXT,
            description TEXT,
            amount REAL NOT NULL,
            status TEXT,
            createdAt TEXT NOT NULL
        )`);

        db.run(`CREATE TABLE IF NOT EXISTS production_recipes (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            finishedProductId TEXT NOT NULL,
            materials TEXT,
            createdAt TEXT NOT NULL
        )`);

        db.run(`CREATE TABLE IF NOT EXISTS production_orders (
            id TEXT PRIMARY KEY,
            finishedProductId TEXT NOT NULL,
            producedQuantity INTEGER,
            materials TEXT,
            date TEXT NOT NULL,
            description TEXT,
            recipeId TEXT,
            productionCost REAL,
            materialCostPerUnit REAL,
            createdAt TEXT NOT NULL
        )`);

        // Seriya raqamli har bir dona: qaysi bosqichda, holati (in_progress | done | scrapped)
        db.run(`CREATE TABLE IF NOT EXISTS production_units (
            id TEXT PRIMARY KEY,
            serial TEXT NOT NULL UNIQUE,
            productId TEXT NOT NULL,
            recipeId TEXT,
            orderId TEXT,
            status TEXT NOT NULL DEFAULT 'in_progress',
            currentStage INTEGER NOT NULL DEFAULT 1,
            materials TEXT,
            materialCost REAL,
            description TEXT,
            date TEXT NOT NULL,
            completedAt TEXT,
            createdAt TEXT NOT NULL
        )`);

        // Bosqich tarixi: kim bajardi, necha soat, natija (pass | rework | scrap) va brak sababi
        db.run(`CREATE TABLE IF NOT EXISTS production_stage_log (
            id TEXT PRIMARY KEY,
            unitId TEXT NOT NULL,
            stage INTEGER NOT NULL,
            result TEXT NOT NULL,
            employeeId TEXT,
            employeeName TEXT,
            hours REAL,
            defectReason TEXT,
            note TEXT,
            recordedBy TEXT,
            createdAt TEXT NOT NULL
        )`);

        db.run(`CREATE TABLE IF NOT EXISTS invoices (
            id TEXT PRIMARY KEY,
            number TEXT UNIQUE,
            clientId TEXT,
            description TEXT,
            lines TEXT,
            subtotal REAL,
            vatRate REAL,
            vatAmount REAL,
            total REAL,
            date TEXT NOT NULL,
            status TEXT,
            createdAt TEXT NOT NULL
        )`);

        // Mijoz buyurtmasi. Sotilgani alohida belgilanmaydi: unga ishora qilgan kuchdagi faktura bo'lsa - sotilgan
        // Kafolat murojaati. Sotuv ma'lumoti ochilgan paytdagi holicha saqlanadi.
        db.run(`CREATE TABLE IF NOT EXISTS warranty_claims (
            id TEXT PRIMARY KEY,
            number TEXT UNIQUE NOT NULL,
            unitId TEXT NOT NULL,
            clientName TEXT,
            phone TEXT,
            soldAt TEXT,
            warrantyUntil TEXT,
            date TEXT NOT NULL,
            complaint TEXT NOT NULL,
            status TEXT NOT NULL,
            result TEXT,
            resolution TEXT,
            parts TEXT,
            cost REAL,
            transactionId TEXT,
            closedAt TEXT,
            closedBy TEXT,
            createdBy TEXT,
            createdAt TEXT NOT NULL
        )`);

        db.run(`CREATE TABLE IF NOT EXISTS sales_orders (
            id TEXT PRIMARY KEY,
            number TEXT UNIQUE,
            clientId TEXT NOT NULL,
            description TEXT,
            lines TEXT,
            subtotal REAL,
            vatRate REAL,
            vatAmount REAL,
            total REAL,
            date TEXT NOT NULL,
            dueDate TEXT,
            createdBy TEXT,
            createdAt TEXT NOT NULL
        )`);

        db.run(`CREATE TABLE IF NOT EXISTS employees (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            position TEXT,
            salary REAL,
            taxRate REAL,
            createdAt TEXT NOT NULL
        )`);

        db.run(`CREATE TABLE IF NOT EXISTS payroll_records (
            id TEXT PRIMARY KEY,
            employeeId TEXT NOT NULL,
            period TEXT NOT NULL,
            gross REAL,
            tax REAL,
            socialTax REAL,
            deductions REAL,
            net REAL,
            date TEXT NOT NULL,
            createdAt TEXT NOT NULL
        )`);

        db.run(`CREATE TABLE IF NOT EXISTS currencies (
            code TEXT PRIMARY KEY,
            name TEXT,
            symbol TEXT
        )`);

        db.run(`CREATE TABLE IF NOT EXISTS exchange_rates (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            from_currency TEXT,
            to_currency TEXT,
            rate REAL,
            date TEXT,
            source TEXT
        )`);

        db.run(`CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT
        )`);

        db.run(`CREATE TABLE IF NOT EXISTS documents (
            id TEXT PRIMARY KEY,
            type TEXT NOT NULL,
            number TEXT,
            date TEXT,
            clientId TEXT,
            supplierId TEXT,
            status TEXT DEFAULT 'created',
            html TEXT,
            meta TEXT,
            createdAt TEXT NOT NULL
        )`);

        // Sayt harakatlari tarixi — har bir muvaffaqiyatli yozuv/o'zgartirish/o'chirish avtomatik qayd etiladi
        db.run(`CREATE TABLE IF NOT EXISTS activity_log (
            id TEXT PRIMARY KEY,
            userId TEXT,
            username TEXT,
            displayName TEXT,
            method TEXT NOT NULL,
            path TEXT NOT NULL,
            description TEXT NOT NULL,
            createdAt TEXT NOT NULL
        )`);

        // Legacy DB migration: add columns that may be missing on an older accounting.db
        addColumnIfNotExists('products', 'category', 'category TEXT');
        addColumnIfNotExists('products', 'unit', 'unit TEXT');
        addColumnIfNotExists('products', 'barcode', 'barcode TEXT');
        addColumnIfNotExists('products', 'sellingPrice', 'sellingPrice REAL');
        addColumnIfNotExists('products', 'default_currency', 'default_currency TEXT');
        addColumnIfNotExists('transactions', 'clientId', 'clientId TEXT');
        addColumnIfNotExists('transactions', 'supplierId', 'supplierId TEXT');
        addColumnIfNotExists('documents', 'supplierId', 'supplierId TEXT');
        addColumnIfNotExists('clients', 'bankAccount', 'bankAccount TEXT');
        addColumnIfNotExists('clients', 'mfo', 'mfo TEXT');
        addColumnIfNotExists('suppliers', 'bankAccount', 'bankAccount TEXT');
        addColumnIfNotExists('suppliers', 'mfo', 'mfo TEXT');
        addColumnIfNotExists('documents', 'status', "status TEXT DEFAULT 'created'");
        addColumnIfNotExists('transactions', 'payrollRecordId', 'payrollRecordId TEXT');
        addColumnIfNotExists('transactions', 'currency', 'currency TEXT');
        addColumnIfNotExists('transactions', 'amount_base', 'amount_base REAL');
        addColumnIfNotExists('transactions', 'rate', 'rate REAL');
        addColumnIfNotExists('transactions', 'rate_date', 'rate_date TEXT');
        addColumnIfNotExists('invoices', 'subtotal', 'subtotal REAL');
        addColumnIfNotExists('invoices', 'vatRate', 'vatRate REAL');
        addColumnIfNotExists('invoices', 'vatAmount', 'vatAmount REAL');
        addColumnIfNotExists('payroll_records', 'socialTax', 'socialTax REAL');
        addColumnIfNotExists('documents', 'meta', 'meta TEXT');
        addColumnIfNotExists('transactions', 'debitAccount', 'debitAccount TEXT');
        addColumnIfNotExists('transactions', 'creditAccount', 'creditAccount TEXT');
        addColumnIfNotExists('production_orders', 'overheadCost', 'overheadCost REAL DEFAULT 0');

        // Yozuv o'chirilmaydi, bekor qilinadi: kim va qachon bekor qilgani saqlanadi
        CANCELLABLE_TABLES.forEach(table => {
            addColumnIfNotExists(table, 'cancelledAt', 'cancelledAt TEXT');
            addColumnIfNotExists(table, 'cancelledBy', 'cancelledBy TEXT');
        });
        addColumnIfNotExists('transactions', 'invoiceId', 'invoiceId TEXT');
        addColumnIfNotExists('transactions', 'orderId', 'orderId TEXT');
        // Bank ko'chirmasidagi qator belgisi: o'sha qator qayta yuklansa, ikkinchi marta yozilmaydi
        addColumnIfNotExists('transactions', 'bankRef', 'bankRef TEXT');
        addColumnIfNotExists('invoices', 'orderId', 'orderId TEXT');
        addColumnIfNotExists('invoices', 'deliveredAt', 'deliveredAt TEXT');
        addColumnIfNotExists('invoices', 'deliveryAddress', 'deliveryAddress TEXT');
        addColumnIfNotExists('invoices', 'deliveredTo', 'deliveredTo TEXT');
        addColumnIfNotExists('production_units', 'invoiceId', 'invoiceId TEXT');
        addColumnIfNotExists('users', 'passwordChangedAt', 'passwordChangedAt INTEGER');
        // Tannarx yozuv paytidagi stavkada saqlanadi - keyin oylik yoki tarif o'zgarsa ham o'zgarmaydi
        addColumnIfNotExists('production_stage_log', 'laborCost', 'laborCost REAL');
        addColumnIfNotExists('production_stage_log', 'energyCost', 'energyCost REAL');
        // Sinov natijalari o'sha paytdagi me'yori bilan saqlanadi - keyin me'yor o'zgarsa ham eski bayonnoma o'zgarmaydi
        addColumnIfNotExists('production_stage_log', 'tests', 'tests TEXT');
        addColumnIfNotExists('production_units', 'overheadShare', 'overheadShare REAL');
        // Sotilgan paytdagi kafolat muddati: sozlama keyin o'zgarsa ham mijozga berilgan muddat o'zgarmaydi
        addColumnIfNotExists('production_units', 'warrantyMonths', 'warrantyMonths INTEGER');

        // Indeks eski bazaga keyin qo'shilgan ustunlarda ham bor, shuning uchun ustunlar tayyor bo'lgach yaratiladi
        Promise.all(pendingColumns)
            .then(() => Promise.all(INDEXES.map(([table, column]) => dbRun(`CREATE INDEX IF NOT EXISTS idx_${table}_${column} ON ${table} (${column})`))))
            .catch(err => console.error('Indeks yaratilmadi:', err.message));

        console.log('Database schema initialized');
    });
};

initializeDatabase();

// ==================== CHART OF ACCOUNTS (soddalashtirilgan schyotlar rejasi, NAS asosida) ====================
// 1C:Buxgalteriya andazasidagi kabi har bir tranzaksiya ikki tomonlama (Debet/Kredit) yoziladi.
// Bu ro'yxat to'liq schyotlar rejasi emas, balki loyiha ehtiyoji uchun soddalashtirilgan variant.
const CHART_OF_ACCOUNTS = {
    '5010': { name: 'Kassa va bank hisob-kitoblari', nature: 'debit' },
    '4010': { name: 'Xaridorlar bilan hisob-kitoblar (debitorlik qarzi)', nature: 'debit' },
    '2710': { name: 'Tovar-moddiy zaxiralar (ombor)', nature: 'debit' },
    '6010': { name: "Ta'minotchilar bilan hisob-kitoblar (kreditorlik qarzi)", nature: 'credit' },
    '6410': { name: "Byudjetga soliqlar bo'yicha qarz", nature: 'credit' },
    '6520': { name: "Ijtimoiy sug'urta bo'yicha qarz (ISHV)", nature: 'credit' },
    '6710': { name: "Mehnatga haq to'lash bo'yicha xodimlar bilan hisob-kitoblar", nature: 'credit' },
    '9010': { name: 'Mahsulot/xizmatlarni sotishdan daromad', nature: 'credit' },
    '9020': { name: 'Sotilgan mahsulot/xizmat tannarxi (COGS)', nature: 'debit' },
    '9030': { name: 'Davr xarajatlari', nature: 'debit' }
};

// Tranzaksiya turi va kategoriyasi asosida Debet/Kredit schyotlarni avtomatik aniqlaydi
// (1C'dagi "tezkor provodka shabloni" mantig'iga o'xshash soddalashtirilgan qoida).
function resolveAccounts(type, category) {
    const cat = (category || '').toLowerCase();
    if (type === 'payment') return { debitAccount: '5010', creditAccount: '4010' };
    if (type === 'income') {
        if (cat === 'sales' || cat === 'services') return { debitAccount: '4010', creditAccount: '9010' };
        return { debitAccount: '5010', creditAccount: '9010' };
    }
    if (cat === 'cogs') return { debitAccount: '9020', creditAccount: '2710' };
    if (cat === 'salaries') return { debitAccount: '9030', creditAccount: '6710' };
    if (cat === 'social_tax') return { debitAccount: '9030', creditAccount: '6520' };
    if (cat === 'materials') return { debitAccount: '2710', creditAccount: '6010' };
    if (['tax', 'vat', 'qqs', 'turnover_tax', 'income_tax'].includes(cat)) return { debitAccount: '9030', creditAccount: '6410' };
    // Boshqa davriy xarajatlar (ijara, kommunal, transport va h.k.) odatda kassa/bankdan to'lanadi
    return { debitAccount: '9030', creditAccount: '5010' };
}

// Default tax/business settings - seeded into the settings table on first run only
const DEFAULT_SETTINGS = {
    taxRegime: 'umumiy',
    taxVAT: '12',
    taxIncome: '15',
    taxTurnover: '4',
    taxSSV: '12',
    taxNDFL: '12',
    defaultCurrency: BASE_CURRENCY,
    productionMarkup: '20',
    serialPrefix: 'DR',
    electricityPrice: '0',
    monthlyHours: '160',
    unitOverhead: '0',
    warrantyMonths: '12',
    // Pasportdagi texnik ko'rsatkichlar, har qatorda "Nomi: qiymati". Boshlang'ich qiymatlar texnik topshiriqdan.
    passportSpecs: [
        'Vazifasi: don va quruq xashak maydalash',
        'Unumdorlik (don, 5 mm elak): 500 kg/soat',
        'Unumdorlik (xashak, 20 mm elak): 150 kg/soat',
        'Dvigatel: 7,5 kVt, 380 V, 50 Hz, 2900 ayl/min, IP54',
        'Nominal tok: taxminan 15 A',
        'Rotor diametri: 500 mm',
        "Bolg'achalar soni: 24",
        'Elak teshiklari: 3, 5, 8 mm (don); 20 mm (xashak)',
        "Shovqin (operator joyida): ko'pi bilan 90 dBA",
        "Massasi: ko'pi bilan 170 kg",
        'Xizmat muddati: 7 yil'
    ].join('\n')
};

const COMPANY_INFO_KEYS = ['companyName', 'companyLegalForm', 'companyStir', 'companyOked', 'companyAddress',
    'companyPhone', 'companyBankName', 'companyBankAccount', 'companyMfo', 'companyDirector', 'companyAccountant'];
const DEFAULT_COMPANY_INFO = {
    companyName: '', companyLegalForm: 'MChJ', companyStir: '', companyOked: '', companyAddress: '',
    companyPhone: '', companyBankName: '', companyBankAccount: '', companyMfo: '', companyDirector: '', companyAccountant: ''
};

const seedDefaultSettings = async () => {
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        await dbRun('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)', [key, value]);
    }
};
setTimeout(() => { seedDefaultSettings().catch(err => console.error('Settings seed error:', err)); }, 300);

const getSettingsObject = async () => {
    const rows = await dbAll('SELECT key, value FROM settings');
    const settings = { ...DEFAULT_SETTINGS };
    rows.forEach(r => { settings[r.key] = r.value; });
    return settings;
};

// ==================== AUTH MIDDLEWARE ====================

const authenticate = async (req, res, next) => {
    if (req.user) return next(); // /api uchun umumiy tekshiruvdan allaqachon o'tgan
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) {
        return res.status(401).json({ error: 'No token provided' });
    }

    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        // Rol tokendan emas, bazadan olinadi - o'zgartirilgan huquq darhol kuchga kiradi
        const user = await dbGet('SELECT id, username, name, role, passwordChangedAt FROM users WHERE id = ?', [decoded.userId]);
        // Parol almashsa, eski kirishlar (tokenlar) ham bekor bo'ladi
        if (!user || decoded.iat < (user.passwordChangedAt || 0)) return res.status(401).json({ error: 'Invalid token' });
        req.user = { userId: user.id, username: user.username, name: user.name, role: user.role };
    } catch (err) {
        return res.status(401).json({ error: 'Invalid token' });
    }
    next();
};

const requireRole = (...roles) => (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
        return res.status(403).json({ error: 'Forbidden' });
    }
    next();
};

// ==================== ROLLAR VA HUQUQLAR ====================

const ROLES = {
    admin: 'Rahbar', foreman: 'Sex ustasi', storekeeper: 'Omborchi', seller: 'Sotuvchi', accountant: 'Buxgalter',
    manager: 'Menejer (eski rol)', user: "Kirish yo'q"
};

// Qoida: [metodlar, manzil, rollar]. Rahbar hammasiga kiradi. Ro'yxatda yo'q so'rov boshqalarga taqiqlanadi -
// yangi endpoint qo'shilsa, bu yerga yozilmaguncha faqat rahbarga ochiq bo'ladi.
const F = 'foreman', O = 'storekeeper', S = 'seller', B = 'accountant', M = 'manager';
const ACCESS_RULES = [
    ['GET', /^\/(company-info|currencies|exchange-rates|chart-of-accounts|settings)$/, [F, O, S, B, M]],
    ['PUT', /^\/company-info$/, [B, M]],
    ['POST', /^\/(currencies|exchange-rates)$/, [B, M]],

    ['GET POST', /^\/clients$/, [S, B, M]],
    ['GET PUT', /^\/clients\/[^/]+$/, [S, B, M]],
    ['GET POST', /^\/suppliers$/, [O, B, M]],
    ['GET PUT', /^\/suppliers\/[^/]+$/, [O, B, M]],

    ['GET', /^\/products(\/[^/]+)?$/, [F, O, S, B, M]],
    ['POST', /^\/products$/, [O, B, M]],
    ['PUT', /^\/products\/[^/]+$/, [O, B, M]],
    ['GET', /^\/inventory-movements$/, [F, O, B, M]],
    ['GET', /^\/material-plan$/, [F, O, B, M]],
    ['POST', /^\/inventory-movements$/, [O, B, M]],

    ['GET', /^\/transactions(\/[^/]+)?$/, [S, B, M]],
    ['POST', /^\/transactions$/, [B, M]],
    ['DELETE', /^\/transactions\/[^/]+$/, [B, M]],
    ['GET', /^\/invoices(\/[^/]+)?$/, [S, B, M]],
    ['POST', /^\/invoices$/, [S, B, M]],
    ['GET POST', /^\/sales$/, [S, B, M]],
    ['GET', /^\/sales\/[^/]+$/, [S, B, M]],
    ['POST', /^\/sales\/[^/]+\/(invoice|payments)$/, [S, B, M]],
    ['PUT', /^\/sales\/[^/]+\/delivery$/, [S, B, M]],
    ['POST', /^\/sales\/[^/]+\/link-payment$/, [B, M]],
    ['POST', /^\/bank-import(\/match)?$/, [B, M]],
    ['GET', /^\/documents(\/[^/]+)?$/, [S, B, M]],
    ['POST', /^\/documents$/, [S, B, M]],
    ['PUT', /^\/documents\/[^/]+\/status$/, [S, B, M]],
    ['DELETE', /^\/documents\/[^/]+$/, [B, M]],

    ['GET', /^\/production\/(recipes|orders|stages|units|units\/[^/]+)$/, [F, B, M]],
    ['POST', /^\/production\/(recipes|units|units\/[^/]+\/stage)$/, [F, M]],
    ['PUT', /^\/production\/recipes\/[^/]+$/, [F, M]],
    // Bosqichsiz ishlab chiqarish sinovni chetlab o'tadi - ustaga berilmaydi; buxgalterga faktura importi uchun kerak
    ['POST', /^\/production\/orders$/, [B, M]],
    ['GET', /^\/production\/summary$/, [B, M]],
    ['GET', /^\/production\/report$/, [F, B, M]],
    ['GET', /^\/quality\/[^/]+$/, [F, S, B, M]],
    ['GET', /^\/warranty(\/unit\/[^/]+)?$/, [F, S, B, M]],
    ['POST', /^\/warranty$/, [F, S, M]],
    ['POST', /^\/warranty\/[^/]+\/close$/, [F, M]],

    ['GET', /^\/employees$/, [F, B, M]],
    ['POST', /^\/employees$/, [B, M]],
    ['PUT', /^\/employees\/[^/]+$/, [B, M]],
    ['GET POST', /^\/payroll$/, [B, M]],
    ['DELETE', /^\/payroll\/[^/]+$/, [B, M]],
    ['GET', /^\/statistics$/, [B, M]],

    ['DELETE', /^\/(clients|suppliers|products|invoices|sales|warranty|employees|production\/(recipes|orders|units))\/[^/]+$/, [M]],
    ['GET', /^\/(activity-log|backup)$/, [M]]
];

const canAccess = (role, method, pathname) => role === 'admin' || ACCESS_RULES.some(([methods, pattern, roles]) =>
    roles.includes(role) && methods.split(' ').includes(method === 'HEAD' ? 'GET' : method) && pattern.test(pathname));

// Rolga ko'rinmaydigan maydonlar har qanday javobdan, ichki ob'ektlardan ham olib tashlanadi
const COST_FIELDS = ['materialCost', 'productionCost', 'materialCostPerUnit', 'overheadCost', 'overheadShare', 'laborCost', 'energyCost',
    'cost', 'cogsTransaction', 'salary', 'taxRate', 'electricityPrice', 'monthlyHours', 'unitOverhead', 'productionMarkup'];
const HIDDEN_FIELDS = {
    foreman: new Set([...COST_FIELDS, 'purchasePrice', 'sellingPrice']),
    storekeeper: new Set(COST_FIELDS),
    seller: new Set([...COST_FIELDS, 'purchasePrice'])
};

// Sotuvchi ro'yxatlarda faqat o'ziga tegishlisini ko'radi: kirimlar, mijoz tranzaksiyalari va mijoz hujjatlari
// (xarid fakturasi va ishlab chiqarish dalolatnomasida tannarx bor)
const SELLER_DOCUMENTS = "(COALESCE(supplierId, '') = '' AND COALESCE(meta, '') NOT LIKE '%production-certificate%')";
const rowScope = (req, table) => {
    if (req.user.role !== 'seller') return '1 = 1';
    return { transactions: "(type = 'income' OR COALESCE(clientId, '') != '')", documents: SELLER_DOCUMENTS }[table];
};

// Interfeys taqiqlangan ro'yxatlarni so'ramasligi uchun: kirishda foydalanuvchi bilan birga yuboriladi
const LIST_PATHS = ['/clients', '/suppliers', '/products', '/inventory-movements', '/transactions', '/invoices', '/documents',
    '/production/recipes', '/production/orders', '/production/units', '/employees', '/payroll', '/warranty'];
const userInfo = (user) => ({
    id: user.id, username: user.username, name: user.name, role: user.role, roleName: ROLES[user.role] || user.role,
    deniedLists: LIST_PATHS.filter(p => !canAccess(user.role, 'GET', p))
});

// ==================== ACTIVITY LOG (Sayt harakatlari tarixi) ====================
// Har bir muvaffaqiyatli yozuv/o'zgartirish/o'chirish (/api/... ostidagi POST/PUT/DELETE)
// avtomatik ravishda activity_log jadvaliga yoziladi — har bir endpointni alohida o'zgartirmaslik uchun.

const ACTIVITY_ENTITY_LABELS = {
    clients: 'Mijoz', suppliers: 'Yetkazib beruvchi', products: 'Mahsulot',
    'inventory-movements': 'Ombor harakati', currencies: 'Valyuta', 'exchange-rates': 'Valyuta kursi',
    transactions: 'Tranzaksiya', invoices: 'Savdo hisob-fakturasi', sales: 'Mijoz buyurtmasi',
    'production/recipes': 'Ishlab chiqarish kalkulyatsiyasi (retsept)', 'production/orders': 'Ishlab chiqarish buyurtmasi',
    'production/units': 'Seriyali dona', warranty: 'Kafolat murojaati',
    employees: 'Xodim', payroll: 'Ish haqi yozuvi', settings: 'Sozlamalar', 'company-info': "Tashkilot ma'lumotlari",
    documents: 'Hujjat', users: 'Foydalanuvchi', backup: 'Zaxira nusxa'
};

const ACTIVITY_ACTION_WORDS = { POST: "qo'shildi", PUT: 'yangilandi', DELETE: 'bekor qilindi' };

function describeActivity(req, resBody) {
    const cleanPath = req.path.replace(/^\/api\//, '');
    const parts = cleanPath.split('/').filter(Boolean);
    const entityKey = (parts[0] === 'production' && parts[1]) ? `production/${parts[1]}` : parts[0];
    const label = ACTIVITY_ENTITY_LABELS[entityKey] || entityKey;

    if (entityKey === 'documents' && parts[2] === 'status') {
        return `${label} holati "${(req.body && req.body.status) || ''}" ga o'zgartirildi`;
    }

    if (entityKey === 'sales' && parts[2] && resBody) {
        const what = { invoice: 'sotildi', delivery: 'yetkazildi', payments: `bo'yicha to'lov olindi: ${req.body.amount}`,
            'link-payment': "ga avvalgi tushum bog'landi" }[parts[2]];
        return `Savdo ${resBody.number} ${what}`;
    }

    if (entityKey === 'warranty' && parts[2] === 'close' && resBody) return `${label} ${resBody.number} yopildi (${resBody.serial})`;

    if (entityKey === 'bank-import' && resBody) {
        return `Bank ko'chirmasi yuklandi: savdoga ${resBody.sales}, avans ${resBody.advance}, avval yozilgani ${resBody.matched}, boshqa ${resBody.other}, takror ${resBody.duplicates}`;
    }

    if (entityKey === 'backup') return 'Ma\'lumotlar zaxira nusxadan tiklandi';

    if (entityKey === 'production/units' && req.method === 'POST' && resBody) {
        if (Array.isArray(resBody)) return `${label} ishga tushirildi: ${resBody.map(u => u.serial).join(', ')}`;
        const { stage, result } = resBody.logEntry;
        const outcome = { pass: 'yopildi', rework: 'brak, qayta ishlashga', scrap: 'yaroqsiz deb topildi' }[result];
        return `${label} ${resBody.serial}: ${stage}-bosqich ${outcome}`;
    }

    const actionWord = ACTIVITY_ACTION_WORDS[req.method] || req.method;
    const idPart = entityKey === parts[0] ? parts[1] : parts[2];
    const nameSource = (req.body && (req.body.name || req.body.title || req.body.number)) ||
        (resBody && (resBody.name || resBody.title || resBody.number)) ||
        (req.body && req.body.description) ||
        (idPart ? `#${idPart.slice(0, 8)}` : '');

    return `${label} ${actionWord}${nameSource ? `: "${nameSource}"` : ''}`;
}

app.use((req, res, next) => {
    const originalJson = res.json.bind(res);
    res.json = (body) => {
        if (['POST', 'PUT', 'DELETE'].includes(req.method) && req.path.startsWith('/api/')
            && !req.path.startsWith('/api/auth/') && !['/api/activity-log', '/api/bank-import/match'].includes(req.path) && res.statusCode < 400) {
            const description = describeActivity(req, body);
            const user = req.user || {};
            dbRun(
                'INSERT INTO activity_log (id, userId, username, displayName, method, path, description, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                [randomUUID(), user.userId || '', user.username || '', user.name || '', req.method, req.path, description, new Date().toISOString()]
            ).catch(err => console.error('Activity log error:', err.message));
        }
        return originalJson(body);
    };
    next();
});

// Hamma /api so'rovlari uchun yagona tekshiruv (kirish va ro'yxatdan o'tishdan tashqari)
app.use('/api', (req, res, next) => {
    if (['/auth/login', '/auth/register'].includes(req.path.toLowerCase().replace(/\/$/, ''))) return next();
    authenticate(req, res, () => {
        const { role } = req.user;
        const pathname = req.path.replace(/\/$/, '');
        const ownAccount = ['/auth/me', '/auth/password'].includes(pathname);
        if (!ownAccount && !canAccess(role, req.method, pathname)) {
            return res.status(403).json({ error: "Bu amal uchun huquqingiz yo'q" });
        }
        const hidden = HIDDEN_FIELDS[role];
        if (hidden) {
            const send = res.json.bind(res);
            res.json = (body) => send(JSON.parse(JSON.stringify(body, (key, value) => (hidden.has(key) ? undefined : value))));
        }
        next();
    });
});

// ==================== AUTH ENDPOINTS ====================

const createUser = async ({ username, password, name, role }) => {
    if (typeof username !== 'string' || typeof name !== 'string' || !username.trim() || !name.trim()) {
        return { status: 400, error: 'Ism va loginni kiriting' };
    }
    if (!isValidPassword(password)) return { status: 400, error: PASSWORD_RULE };
    if (!Object.hasOwn(ROLES, role)) return { status: 400, error: "Bunday rol yo'q" };
    const id = randomUUID();
    try {
        await dbRun(
            'INSERT INTO users (id, username, password, name, role, createdAt) VALUES (?, ?, ?, ?, ?, ?)',
            [id, username.trim(), await bcrypt.hash(password, 10), name.trim(), role, new Date().toISOString()]
        );
    } catch (err) {
        if (err.code === 'SQLITE_CONSTRAINT') return { status: 400, error: 'Bu login band' };
        throw err;
    }
    return { user: { id, username: username.trim(), name: name.trim(), role } };
};
const PASSWORD_RULE = "Parol kamida 8 belgidan iborat bo'lsin";
const isValidPassword = (password) => typeof password === 'string' && password.length >= 8;

// Faqat birinchi administrator uchun (baza bo'sh bo'lganda). Keyingi foydalanuvchilarni rahbar /api/users orqali qo'shadi.
app.post('/api/auth/register', async (req, res) => {
    try {
        const { count } = await dbGet('SELECT COUNT(*) as count FROM users');
        if (count > 0) return res.status(403).json({ error: "Yangi foydalanuvchini rahbar Sozlamalar bo'limida qo'shadi" });
        const { username, password, name } = req.body;
        const result = await createUser({ username, password, name, role: 'admin' });
        if (result.error) return res.status(result.status).json({ error: result.error });
        res.json({ message: 'User registered successfully', userId: result.user.id, role: 'admin', bootstrap: true });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// Parolni tanlab ko'rishga qarshi: bitta IP + login uchun 15 daqiqada 10 ta xato urinish
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;
const loginFailures = new Map();
setInterval(() => {
    const now = Date.now();
    loginFailures.forEach((entry, key) => { if (entry.resetAt <= now) loginFailures.delete(key); });
}, LOGIN_WINDOW_MS).unref();
// Mavjud bo'lmagan login ham shuncha vaqt olsin - javob tezligidan login borligi bilinmaydi
const DUMMY_HASH = bcrypt.hashSync(randomBytes(16).toString('hex'), 10);

const signToken = (userId) => jwt.sign({ userId }, JWT_SECRET, { expiresIn: '24h' });

// Login
app.post('/api/auth/login', async (req, res) => {
    try {
        const { username, password } = req.body;
        if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
            return res.status(400).json({ error: 'Missing username or password' });
        }

        const key = `${req.ip}|${username}`;
        let entry = loginFailures.get(key);
        if (!entry || entry.resetAt <= Date.now()) entry = { count: 0, resetAt: Date.now() + LOGIN_WINDOW_MS };
        if (entry.count >= LOGIN_MAX_FAILURES) {
            const minutes = Math.ceil((entry.resetAt - Date.now()) / 60000);
            return res.status(429).json({ error: `Juda ko'p xato urinish. ${minutes} daqiqadan keyin qayta urinib ko'ring` });
        }
        // Tekshiruvdan oldin sanaladi - parallel yuborilgan urinishlar ham cheklovdan o'tib ketmaydi
        entry.count++;
        loginFailures.set(key, entry);

        const user = await dbGet('SELECT * FROM users WHERE username = ?', [username]);
        const passwordMatch = await bcrypt.compare(password, user ? user.password : DUMMY_HASH);
        if (!user || !passwordMatch) return res.status(401).json({ error: 'Invalid credentials' });
        loginFailures.delete(key);

        const token = signToken(user.id);
        res.json({ token, user: userInfo(user) });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// Restore session info from a stored token (used on page reload)
app.get('/api/auth/me', authenticate, async (req, res) => {
    res.json({ user: userInfo({ ...req.user, id: req.user.userId }) });
});

const setPassword = async (userId, password) => dbRun('UPDATE users SET password = ?, passwordChangedAt = ? WHERE id = ?',
    [await bcrypt.hash(password, 10), Math.floor(Date.now() / 1000), userId]);

// O'z parolini almashtirish
app.post('/api/auth/password', authenticate, async (req, res) => {
    try {
        const { currentPassword, newPassword } = req.body;
        if (!isValidPassword(newPassword)) return res.status(400).json({ error: PASSWORD_RULE });
        const user = await dbGet('SELECT password FROM users WHERE id = ?', [req.user.userId]);
        if (typeof currentPassword !== 'string' || !(await bcrypt.compare(currentPassword, user.password))) {
            return res.status(400).json({ error: "Hozirgi parol noto'g'ri" });
        }
        await setPassword(req.user.userId, newPassword);
        res.json({ token: signToken(req.user.userId) });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== FOYDALANUVCHILAR (faqat rahbar) ====================

app.get('/api/users', authenticate, requireRole('admin'), async (req, res) => {
    try {
        const users = await dbAll('SELECT id, username, name, role, createdAt FROM users ORDER BY name');
        res.json({ roles: ROLES, users });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/users', authenticate, requireRole('admin'), async (req, res) => {
    try {
        const result = await createUser(req.body);
        if (result.error) return res.status(result.status).json({ error: result.error });
        res.json(result.user);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// Rol va (ixtiyoriy) yangi parol. Kirishni yopish - "user" roli.
app.put('/api/users/:id', authenticate, requireRole('admin'), async (req, res) => {
    try {
        const { role, password } = req.body;
        const user = await dbGet('SELECT id, username, name, role FROM users WHERE id = ?', [req.params.id]);
        if (!user) return res.status(404).json({ error: 'Foydalanuvchi topilmadi' });
        if (role !== undefined && !Object.hasOwn(ROLES, role)) return res.status(400).json({ error: "Bunday rol yo'q" });
        if (password !== undefined && !isValidPassword(password)) return res.status(400).json({ error: PASSWORD_RULE });
        if (role !== undefined && role !== user.role) {
            // Shart so'rovning o'zida: tizim rahbarsiz qolmaydi
            const changed = await dbRun(
                `UPDATE users SET role = ? WHERE id = ? AND (? = 'admin' OR EXISTS (SELECT 1 FROM users WHERE role = 'admin' AND id != ?))`,
                [role, user.id, role, user.id]
            );
            if (changed.changes === 0) return res.status(400).json({ error: "Oxirgi rahbarning rolini o'zgartirib bo'lmaydi" });
        }
        if (password !== undefined) await setPassword(user.id, password);
        res.json({ id: user.id, username: user.username, name: user.name, role: role || user.role });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== CLIENTS ====================

app.get('/api/clients', authenticate, async (req, res) => {
    try { res.json(await dbAll(`SELECT * FROM clients ${activeOnly(req)} ORDER BY name`)); }
    catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/clients/:id', authenticate, async (req, res) => {
    try {
        const row = await dbGet('SELECT * FROM clients WHERE id = ? AND cancelledAt IS NULL', [req.params.id]);
        if (!row) return res.status(404).json({ error: 'Client not found' });
        res.json(row);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/clients', authenticate, async (req, res) => {
    try {
        const { name, stir, phone, address, bankAccount, mfo } = req.body;
        if (!name) return res.status(400).json({ error: 'name is required' });
        const id = randomUUID();
        const createdAt = new Date().toISOString();
        await dbRun('INSERT INTO clients (id, name, stir, phone, address, bankAccount, mfo, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [id, name, stir || '', phone || '', address || '', bankAccount || '', mfo || '', createdAt]);
        res.json({ id, name, stir, phone, address, bankAccount, mfo, createdAt });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/clients/:id', authenticate, async (req, res) => {
    try {
        const { name, stir, phone, address, bankAccount, mfo } = req.body;
        if (!name) return res.status(400).json({ error: 'name is required' });
        await dbRun('UPDATE clients SET name = ?, stir = ?, phone = ?, address = ?, bankAccount = ?, mfo = ? WHERE id = ?',
            [name, stir || '', phone || '', address || '', bankAccount || '', mfo || '', req.params.id]);
        res.json({ id: req.params.id, name, stir, phone, address, bankAccount, mfo });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/clients/:id', authenticate, requireRole('manager', 'admin'), cancelHandler('clients', 'Client'));

// ==================== SUPPLIERS ====================

app.get('/api/suppliers', authenticate, async (req, res) => {
    try { res.json(await dbAll(`SELECT * FROM suppliers ${activeOnly(req)} ORDER BY name`)); }
    catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/suppliers/:id', authenticate, async (req, res) => {
    try {
        const row = await dbGet('SELECT * FROM suppliers WHERE id = ? AND cancelledAt IS NULL', [req.params.id]);
        if (!row) return res.status(404).json({ error: 'Supplier not found' });
        res.json(row);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/suppliers', authenticate, async (req, res) => {
    try {
        const { name, stir, phone, address, productType, bankAccount, mfo } = req.body;
        if (!name) return res.status(400).json({ error: 'name is required' });
        const id = randomUUID();
        const createdAt = new Date().toISOString();
        await dbRun('INSERT INTO suppliers (id, name, stir, phone, address, productType, bankAccount, mfo, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [id, name, stir || '', phone || '', address || '', productType || '', bankAccount || '', mfo || '', createdAt]);
        res.json({ id, name, stir, phone, address, productType, bankAccount, mfo, createdAt });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/suppliers/:id', authenticate, async (req, res) => {
    try {
        const { name, stir, phone, address, productType, bankAccount, mfo } = req.body;
        if (!name) return res.status(400).json({ error: 'name is required' });
        await dbRun('UPDATE suppliers SET name = ?, stir = ?, phone = ?, address = ?, productType = ?, bankAccount = ?, mfo = ? WHERE id = ?',
            [name, stir || '', phone || '', address || '', productType || '', bankAccount || '', mfo || '', req.params.id]);
        res.json({ id: req.params.id, name, stir, phone, address, productType, bankAccount, mfo });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/suppliers/:id', authenticate, requireRole('manager', 'admin'), cancelHandler('suppliers', 'Supplier'));

// Sotuv, chiqim va dona ochish navbat bilan bajariladi: ikki sotuvchi bir vaqtda bitta seriya raqamini sotib qo'ymaydi
// yoki bitta qarzni ikki marta to'latmaydi, bo'sh qoldiq tekshirilib ayirilguncha o'zgarmaydi. (Server bitta jarayonda ishlaydi, shuning uchun xotiradagi navbat yetarli.)
let salesQueue = Promise.resolve();
const locked = (handler) => (req, res) => {
    const run = () => handler(req, res).catch(err => res.status(500).json({ error: err.message }));
    salesQueue = salesQueue.then(run);
    return salesQueue;
};

// ==================== SHTRIX-KOD ====================
// Zavod kodi bo'lsa qo'lda kiritiladi, bo'lmasa dastur ichki EAN-13 beradi: 200000 + 6 xonali tartib raqami + nazorat raqami
// (20 bilan boshlanadigan kodlar korxona ichida ishlatish uchun ajratilgan).
const BARCODE_PREFIX = '200000';
const ean13 = (digits12) => {
    const sum = [...digits12].reduce((total, d, i) => total + Number(d) * (i % 2 ? 3 : 1), 0);
    return digits12 + (10 - (sum % 10)) % 10;
};

// Kodsiz mahsulotlarga (eskilari, zaxiradan tiklanganlari) ham kod beradi. Bir vaqtda faqat bittasi ishlaydi.
let barcodeQueue = Promise.resolve();
const ensureBarcodes = () => {
    const run = async () => {
        const missing = await dbAll("SELECT id FROM products WHERE COALESCE(barcode, '') = '' ORDER BY createdAt, rowid");
        if (!missing.length) return;
        const { last } = await dbGet('SELECT MAX(CAST(substr(barcode, 7, 6) AS INTEGER)) as last FROM products WHERE length(barcode) = 13 AND substr(barcode, 1, 6) = ?', [BARCODE_PREFIX]);
        let next = (last || 0) + 1;
        for (const { id } of missing) {
            await dbRun("UPDATE products SET barcode = ? WHERE id = ? AND COALESCE(barcode, '') = ''", [ean13(BARCODE_PREFIX + String(next++).padStart(6, '0')), id]);
        }
    };
    barcodeQueue = barcodeQueue.catch(() => {}).then(run);
    return barcodeQueue;
};

// Xato matni yoki null
const barcodeError = async (barcode, exceptId = '') => {
    if (!barcode) return null;
    if (!/^[\x21-\x7e]{1,24}$/.test(barcode)) return "Shtrix-kod 24 belgigacha lotin harfi va raqamdan iborat bo'lsin, bo'sh joysiz";
    const other = await dbGet('SELECT name FROM products WHERE barcode = ? AND id != ? AND cancelledAt IS NULL', [barcode, exceptId]);
    return other ? `${barcode} shtrix-kodi "${other.name}" mahsulotiga berilgan` : null;
};

// ==================== PRODUCTS ====================

app.get('/api/products', authenticate, async (req, res) => {
    try {
        await ensureBarcodes();
        const [rows, plan] = await Promise.all([dbAll(`SELECT * FROM products ${activeOnly(req)} ORDER BY name`), materialPlan()]);
        res.json(rows.map(p => ({ ...p, reserved: plan.reserved.get(p.id) || 0 })));
    }
    catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/products/:id', authenticate, async (req, res) => {
    try {
        const row = await dbGet('SELECT * FROM products WHERE id = ? AND cancelledAt IS NULL', [req.params.id]);
        if (!row) return res.status(404).json({ error: 'Product not found' });
        res.json(row);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/products', authenticate, locked(async (req, res) => {
    try {
        const { name, category, unit, minStock, default_currency } = req.body;
        const { purchasePrice, sellingPrice } = req.user.role === 'storekeeper' ? {} : req.body;
        if (!name) return res.status(400).json({ error: 'name is required' });
        const barcode = String(req.body.barcode || '').trim();
        const invalid = await barcodeError(barcode);
        if (invalid) return res.status(400).json({ error: invalid });
        const id = randomUUID();
        const createdAt = new Date().toISOString();
        await dbRun(
            `INSERT INTO products (id, name, category, unit, purchasePrice, sellingPrice, stock, minStock, default_currency, createdAt, barcode)
             VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
            [id, name, category || '', unit || 'dona', purchasePrice || 0, sellingPrice || 0, minStock || 0, default_currency || BASE_CURRENCY, createdAt, barcode]
        );
        await ensureBarcodes();
        const saved = await dbGet('SELECT barcode FROM products WHERE id = ?', [id]);
        res.json({ id, name, category, unit, purchasePrice, sellingPrice, stock: 0, minStock, default_currency, createdAt, barcode: saved.barcode });
    } catch (err) { res.status(500).json({ error: err.message }); }
}));

// Kartochkadagi narxni faqat rahbar (va eski menejer roli) o'zgartiradi. Yangi mahsulotni omborchi narxsiz ochadi,
// xarid narxi kirim hujjatidan hisoblanadi.
const canSetPrice = (user) => ['admin', 'manager'].includes(user.role);

app.put('/api/products/:id', authenticate, locked(async (req, res) => {
    try {
        const { name, category, unit, minStock, default_currency } = req.body;
        if (!name) return res.status(400).json({ error: 'name is required' });
        const current = await dbGet('SELECT purchasePrice, sellingPrice, barcode FROM products WHERE id = ? AND cancelledAt IS NULL', [req.params.id]);
        if (!current) return res.status(404).json({ error: 'Product not found' });
        const priceOf = (key) => (req.body[key] === undefined ? current[key] || 0 : Number(req.body[key]) || 0);
        const purchasePrice = priceOf('purchasePrice');
        const sellingPrice = priceOf('sellingPrice');
        if (!canSetPrice(req.user) && (purchasePrice !== (current.purchasePrice || 0) || sellingPrice !== (current.sellingPrice || 0))) {
            return res.status(403).json({ error: "Narxni faqat rahbar o'zgartira oladi" });
        }
        // Maydon yuborilmasa eski kod qoladi, bo'sh yuborilsa yangi ichki kod beriladi
        const barcode = req.body.barcode === undefined ? current.barcode : String(req.body.barcode || '').trim();
        const invalid = barcode === current.barcode ? null : await barcodeError(barcode, req.params.id);
        if (invalid) return res.status(400).json({ error: invalid });
        await dbRun(
            `UPDATE products SET name = ?, category = ?, unit = ?, purchasePrice = ?, sellingPrice = ?, minStock = ?, default_currency = ?, barcode = ? WHERE id = ?`,
            [name, category || '', unit || 'dona', purchasePrice, sellingPrice, minStock || 0, default_currency || BASE_CURRENCY, barcode, req.params.id]
        );
        await ensureBarcodes();
        const row = await dbGet('SELECT * FROM products WHERE id = ? AND cancelledAt IS NULL', [req.params.id]);
        res.json(row);
    } catch (err) { res.status(500).json({ error: err.message }); }
}));

app.delete('/api/products/:id', authenticate, requireRole('manager', 'admin'), cancelHandler('products', 'Product'));

// ==================== MATERIALNI BAND QILISH ====================
// Band miqdor saqlanmaydi, har safar ochiq buyurtmalardan hisoblanadi - shuning uchun buyurtma ochilsa, sotilsa,
// bekor qilinsa yoki dona ishga tushsa, u o'zi yangilanadi. Navbat: muddati yaqin buyurtma birinchi.
// Har bir qator avval tayyor zahiradan, keyin jarayondagi donalardan, qolgani retsept bo'yicha materialdan qoplanadi.
const materialPlan = async () => {
    const [orders, products, recipes, wipRows] = await Promise.all([
        dbAll(`SELECT * FROM sales_orders WHERE cancelledAt IS NULL
               AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.orderId = sales_orders.id AND i.cancelledAt IS NULL)
               ORDER BY COALESCE(dueDate, '') = '', dueDate, date, number`),
        dbAll('SELECT id, name, unit, stock, purchasePrice, cancelledAt FROM products'),
        dbAll('SELECT finishedProductId, materials FROM production_recipes WHERE cancelledAt IS NULL ORDER BY createdAt'),
        dbAll("SELECT productId, COUNT(*) as count FROM production_units WHERE status = 'in_progress' AND cancelledAt IS NULL GROUP BY productId")
    ]);
    const byId = new Map(products.map(p => [p.id, p]));
    const info = (id) => ({ productId: id, name: (byId.get(id) || {}).name || "Noma'lum", unit: (byId.get(id) || {}).unit || '' });
    // Bir mahsulotga bir necha retsept bo'lsa, oxirgi kiritilgani olinadi
    const recipeOf = new Map();
    for (const r of recipes) {
        const materials = JSON.parse(r.materials || '[]').map(m => ({ productId: m.productId, quantity: Number(m.qtyPerUnit) }));
        if (materials.length && materials.every(m => m.quantity > 0)) recipeOf.set(r.finishedProductId, materials);
    }
    const free = new Map(products.map(p => [p.id, p.cancelledAt ? 0 : Math.max(0, p.stock || 0)]));
    const wip = new Map(wipRows.map(r => [r.productId, r.count]));
    const reserved = new Map();
    const produce = new Map();
    const purchase = new Map();
    const byOrder = new Map();

    const add = (map, id, quantity) => map.set(id, roundQty((map.get(id) || 0) + quantity));
    const takeFrom = (map, id, quantity) => {
        const taken = Math.min(map.get(id) || 0, quantity);
        if (taken > 0) map.set(id, roundQty(map.get(id) - taken));
        return taken;
    };
    const entry = (map, id, order) => {
        if (!map.has(id)) map.set(id, { ...info(id), quantity: 0, orders: [], dueDate: order.dueDate || '', missing: new Map() });
        const e = map.get(id);
        if (!e.orders.includes(order.number)) e.orders.push(order.number);
        return e;
    };
    // makers - retsept zanjiri: o'zini o'zi ishlatadigan retsept cheksiz aylanmasin
    const need = (order, own, productId, quantity, makers) => {
        const fromStock = takeFrom(free, productId, quantity);
        if (fromStock > 0) add(reserved, productId, fromStock);
        let rest = roundQty(quantity - fromStock);
        rest = roundQty(rest - takeFrom(wip, productId, rest));
        if (rest <= 0) return;
        const recipe = makers.includes(productId) ? null : recipeOf.get(productId);
        if (recipe) {
            const e = entry(produce, productId, order);
            e.quantity = roundQty(e.quantity + rest);
            add(own.toProduce, productId, rest);
            recipe.forEach(m => need(order, own, m.productId, roundQty(m.quantity * rest), [...makers, productId]));
            return;
        }
        const e = entry(purchase, productId, order);
        e.quantity = roundQty(e.quantity + rest);
        add(own.shortages, productId, rest);
        makers.forEach(id => add(produce.get(id).missing, productId, rest));
    };
    const toList = (map) => [...map].map(([id, quantity]) => ({ ...info(id), quantity }));

    for (const order of orders) {
        const own = { toProduce: new Map(), shortages: new Map() };
        JSON.parse(order.lines || '[]').forEach(l => need(order, own, l.productId, l.quantity, []));
        byOrder.set(order.id, { toProduce: toList(own.toProduce), shortages: toList(own.shortages) });
    }
    return {
        reserved, free, byOrder,
        toProduce: [...produce.values()].map(e => ({ ...e, missing: toList(e.missing) })),
        purchase: [...purchase.values()].map(({ missing, ...e }) => ({
            ...e, stock: (byId.get(e.productId) || {}).stock || 0, required: roundQty(e.quantity + (reserved.get(e.productId) || 0)),
            purchasePrice: (byId.get(e.productId) || {}).purchasePrice || 0
        }))
    };
};

// Band materialni omborchi va sex ustasi boshqa ishga sarflay olmaydi, rahbar va menejer oladi.
// Buxgalterga cheklov yo'q: soliq.uz fakturalari importi yarim yo'lda to'xtab qolmasin.
const respectsReserve = (user) => ['foreman', 'storekeeper'].includes(user.role);
const reserveError = (plan, items) => {
    const blocked = items.filter(i => i.quantity > (plan.free.get(i.productId) || 0) + 1e-9);
    if (!blocked.length) return null;
    return `Buyurtmalar uchun band: ${blocked.map(i => `"${i.name}" bo'sh qoldiq ${plan.free.get(i.productId) || 0}, so'ralgan ${i.quantity}`).join('; ')}`;
};

app.get('/api/material-plan', authenticate, async (req, res) => {
    try {
        const { toProduce, purchase } = await materialPlan();
        res.json({ toProduce, purchase });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== INVENTORY MOVEMENTS ====================

app.get('/api/inventory-movements', authenticate, async (req, res) => {
    try {
        const { productId } = req.query;
        const rows = productId
            ? await dbAll('SELECT * FROM inventory_movements WHERE productId = ? ORDER BY date DESC', [productId])
            : await dbAll('SELECT * FROM inventory_movements ORDER BY date DESC');
        res.json(rows);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// type: 'in' | 'out' | 'adjust'. quantity is always a positive number from the client;
// the sign/semantics are resolved here, mirroring the previous localStorage logic.
// For 'in' movements an optional unitCost recomputes the product's purchasePrice as a
// weighted-average cost (1C-style o'rtacha o'lchangan tannarx), instead of overwriting it.
app.post('/api/inventory-movements', authenticate, locked(async (req, res) => {
    try {
        const { productId, type, quantity, date, description, unitCost } = req.body;
        if (!productId || !type || quantity === undefined || quantity === null || quantity === '') {
            return res.status(400).json({ error: 'productId, type and quantity are required' });
        }
        // Qoldiqni qo'lda to'g'rilash kamomadni yashirishi mumkin - faqat rahbar va menejer
        if (type === 'adjust' && !canSetPrice(req.user)) {
            return res.status(403).json({ error: "Zahirani faqat rahbar tuzata oladi. Kirim yoki chiqim qiling" });
        }
        // Kasr miqdor (kg, t, m) butunligicha saqlanadi. 'adjust' uchun 0 ham to'g'ri qiymat.
        const qty = Number(quantity);
        if (!Number.isFinite(qty) || qty < 0 || (qty === 0 && type !== 'adjust')) {
            return res.status(400).json({ error: "Miqdor musbat son bo'lishi kerak" });
        }
        const product = await dbGet('SELECT * FROM products WHERE id = ? AND cancelledAt IS NULL', [productId]);
        if (!product) return res.status(404).json({ error: 'Product not found' });

        let signedQuantity = 0;
        let newStock = null;

        if (type === 'adjust') {
            newStock = qty;
            await dbRun('UPDATE products SET stock = ? WHERE id = ?', [newStock, productId]);
        } else if (type === 'in') {
            signedQuantity = qty;
            const updatedStock = roundQty((product.stock || 0) + signedQuantity);
            const incomingCost = unitCost !== undefined && unitCost !== null && unitCost !== '' && !isNaN(parseFloat(unitCost))
                ? parseFloat(unitCost) : null;
            if (incomingCost !== null) {
                const oldStock = product.stock || 0;
                const oldPrice = product.purchasePrice || 0;
                // O'rtacha o'lchangan tannarx: (eski_zahira*eski_narx + kirim_soni*kirim_narxi) / yangi_jami_zahira
                const newAvgPrice = updatedStock > 0 ? ((oldStock * oldPrice) + (signedQuantity * incomingCost)) / updatedStock : incomingCost;
                await dbRun('UPDATE products SET stock = ?, purchasePrice = ? WHERE id = ?', [updatedStock, newAvgPrice, productId]);
            } else {
                await dbRun('UPDATE products SET stock = ? WHERE id = ?', [updatedStock, productId]);
            }
        } else {
            signedQuantity = -qty;
            if (respectsReserve(req.user) && qty <= (product.stock || 0)) {
                const error = reserveError(await materialPlan(), [{ productId, name: product.name, quantity: qty }]);
                if (error) return res.status(400).json({ error });
            }
            // Tekshiruv va ayirish bitta so'rovda - bir vaqtdagi ikki chiqim ham qoldiqni manfiy qila olmaydi
            const result = await dbRun(
                'UPDATE products SET stock = ROUND(stock - ?, 6) WHERE id = ? AND ROUND(stock - ?, 6) >= 0',
                [qty, productId, qty]
            );
            if (result.changes === 0) {
                return res.status(400).json({ error: `"${product.name}" qoldig'i yetarli emas. Mavjud: ${product.stock || 0} ${product.unit || ''}`.trim() });
            }
        }

        const id = randomUUID();
        const createdAt = new Date().toISOString();
        await dbRun(
            'INSERT INTO inventory_movements (id, productId, type, quantity, newStock, date, description, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [id, productId, type, signedQuantity, newStock, date || createdAt, description || '', createdAt]
        );
        const updatedProduct = await dbGet('SELECT * FROM products WHERE id = ? AND cancelledAt IS NULL', [productId]);
        res.json({ movement: { id, productId, type, quantity: signedQuantity, newStock, date, description }, product: updatedProduct });
    } catch (err) { res.status(500).json({ error: err.message }); }
}));

// ==================== CURRENCIES & EXCHANGE RATES ====================

app.get('/api/currencies', authenticate, (req, res) => {
    db.all('SELECT * FROM currencies', [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows || []);
    });
});

app.post('/api/currencies', authenticate, (req, res) => {
    const { code, name, symbol } = req.body;
    if (!code) return res.status(400).json({ error: 'Currency code required' });
    db.run('INSERT OR REPLACE INTO currencies (code, name, symbol) VALUES (?, ?, ?)', [code, name, symbol], function (err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ code, name, symbol });
    });
});

app.get('/api/exchange-rates', authenticate, (req, res) => {
    const { from, to } = req.query;
    let { date } = req.query;

    if (!from || !to) {
        // No pair specified - return the full rate history (used by the admin rates list)
        db.all('SELECT * FROM exchange_rates ORDER BY date DESC', [], (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });
            res.json(rows || []);
        });
        return;
    }

    if (date) {
        db.get('SELECT * FROM exchange_rates WHERE from_currency = ? AND to_currency = ? AND date <= ? ORDER BY date DESC LIMIT 1', [from, to, date], (err, row) => {
            if (err) return res.status(500).json({ error: err.message });
            if (!row) return res.status(404).json({ error: 'Rate not found for the given date' });
            res.json(row);
        });
    } else {
        db.get('SELECT * FROM exchange_rates WHERE from_currency = ? AND to_currency = ? ORDER BY date DESC LIMIT 1', [from, to], (err, row) => {
            if (err) return res.status(500).json({ error: err.message });
            if (!row) return res.status(404).json({ error: 'Rate not found' });
            res.json(row);
        });
    }
});

app.post('/api/exchange-rates', authenticate, (req, res) => {
    const { from_currency, to_currency, rate, date, source } = req.body;
    if (!from_currency || !to_currency || !rate) return res.status(400).json({ error: 'from_currency, to_currency and rate are required' });
    const d = date || new Date().toISOString();
    db.run('INSERT INTO exchange_rates (from_currency, to_currency, rate, date, source) VALUES (?, ?, ?, ?, ?)', [from_currency, to_currency, rate, d, source || 'manual'], function (err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ id: this.lastID, from_currency, to_currency, rate, date: d, source: source || 'manual' });
    });
});

// ==================== TRANSACTIONS ====================

app.get('/api/transactions', authenticate, async (req, res) => {
    try { res.json(await dbAll(`SELECT * FROM (SELECT * FROM transactions ${activeOnly(req)}) WHERE ${rowScope(req, 'transactions')} ORDER BY date DESC`)); }
    catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/transactions/:id', authenticate, async (req, res) => {
    try {
        const row = await dbGet(`SELECT * FROM transactions WHERE id = ? AND ${rowScope(req, 'transactions')}`, [req.params.id]);
        if (!row) return res.status(404).json({ error: 'Transaction not found' });
        res.json(row);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

const insertTransaction = async ({ date, clientId, supplierId, payrollRecordId, invoiceId, type, category, description, amount, status, currency, rate, rateDate, debitAccount, creditAccount, orderId, bankRef }) => {
    const usedCurrency = currency || BASE_CURRENCY;
    const createdAt = new Date().toISOString();
    let appliedRate = 1;
    let appliedRateDate = rateDate || date || createdAt;
    const accounts = resolveAccounts(type, category);
    const finalDebitAccount = debitAccount || accounts.debitAccount;
    const finalCreditAccount = creditAccount || accounts.creditAccount;

    if (usedCurrency !== BASE_CURRENCY) {
        if (rate && !isNaN(parseFloat(rate))) {
            appliedRate = parseFloat(rate);
        } else {
            const row = await dbGet(
                'SELECT rate, date FROM exchange_rates WHERE from_currency = ? AND to_currency = ? ORDER BY date DESC LIMIT 1',
                [usedCurrency, BASE_CURRENCY]
            );
            if (row && row.rate) {
                appliedRate = row.rate;
                appliedRateDate = row.date || appliedRateDate;
            }
        }
    }

    const id = randomUUID();
    const amountBase = amount * appliedRate;
    await dbRun(
        `INSERT INTO transactions (id, date, clientId, supplierId, payrollRecordId, invoiceId, type, category, description, amount, status, currency, rate, amount_base, rate_date, debitAccount, creditAccount, createdAt, orderId, bankRef)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, date || createdAt, clientId || '', supplierId || '', payrollRecordId || '', invoiceId || '', type, category || '', description || '', amount, status || 'completed', usedCurrency, appliedRate, amountBase, appliedRateDate, finalDebitAccount, finalCreditAccount, createdAt, orderId || '', bankRef || '']
    );
    return { id, date, clientId, supplierId, payrollRecordId, type, category, description, amount, status, currency: usedCurrency, rate: appliedRate, amount_base: amountBase, rate_date: appliedRateDate, debitAccount: finalDebitAccount, creditAccount: finalCreditAccount, createdAt };
};

app.post('/api/transactions', authenticate, async (req, res) => {
    try {
        const { date, clientId, supplierId, type, category, description, amount, status, currency, rate } = req.body;
        if (!type || amount === undefined || isNaN(parseFloat(amount))) {
            return res.status(400).json({ error: 'type and amount are required' });
        }
        if (!['income', 'expense'].includes(type)) {
            return res.status(400).json({ error: "Turi income yoki expense bo'lsin. Mijoz to'lovi Savdo bo'limida kiritiladi" });
        }
        const result = await insertTransaction({ date, clientId, supplierId, type, category, description, amount: parseFloat(amount), status, currency, rate });
        res.json(result);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/transactions/:id', authenticate, cancelHandler('transactions', 'Transaction'));

// ==================== INVOICES (Savdo hujjatlari) ====================

app.get('/api/invoices', authenticate, async (req, res) => {
    try {
        const rows = await dbAll(`SELECT * FROM invoices ${activeOnly(req)} ORDER BY date DESC`);
        res.json(rows.map(r => ({ ...r, lineItems: JSON.parse(r.lines || '[]') })));
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/invoices/:id', authenticate, async (req, res) => {
    try {
        const row = await dbGet('SELECT * FROM invoices WHERE id = ?', [req.params.id]);
        if (!row) return res.status(404).json({ error: 'Invoice not found' });
        res.json({ ...row, lineItems: JSON.parse(row.lines || '[]') });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// HF-2027-0001. Bekor qilingan yozuvning raqami qayta ishlatilmaydi.
const nextNumber = async (table, prefix, date) => {
    const base = `${prefix}-${String(date).slice(0, 4)}-`;
    const { last } = await dbGet(`SELECT MAX(CAST(substr(number, ?) AS INTEGER)) as last FROM ${table} WHERE substr(number, 1, ?) = ?`,
        [base.length + 1, base.length, base]);
    return base + String((last || 0) + 1).padStart(4, '0');
};

// Qatorlarni tekshiradi va summani hisoblaydi. QQS sozlamadan olinadi, mijoz yuborgan jami hisobga olinmaydi.
const priceLines = async (lineItems) => {
    if (!Array.isArray(lineItems) || lineItems.length === 0) return { error: 'Kamida bitta mahsulot kiriting' };
    const products = new Map();
    const lines = [];
    for (const item of lineItems) {
        const quantity = Number(item && item.quantity);
        const price = item && item.price !== undefined && item.price !== '' ? Number(item.price) : NaN;
        if (!item || !item.productId || !(quantity > 0) || !(price >= 0) || !Number.isFinite(quantity * price)) {
            return { error: "Har bir qatorda mahsulot, 0 dan katta miqdor va narx bo'lsin" };
        }
        const product = await dbGet('SELECT * FROM products WHERE id = ? AND cancelledAt IS NULL', [item.productId]);
        if (!product) return { error: `Mahsulot topilmadi: ${item.productId}` };
        products.set(product.id, product);
        lines.push({ ...item, quantity, price });
    }
    const settings = await getSettingsObject();
    const vatRate = settings.taxRegime === 'soddalashtirilgan' ? 0 : parseFloat(settings.taxVAT) || 0;
    const subtotal = lines.reduce((sum, l) => sum + l.quantity * l.price, 0);
    const vatAmount = subtotal * (vatRate / 100);
    return { lines, products, subtotal, vatRate, vatAmount, total: subtotal + vatAmount };
};

// Sotilgan dona - kuchdagi fakturaga biriktirilgan dona. Faktura bekor qilinsa, dona o'zidan o'zi yana sotuvga chiqadi.
const UNIT_SOLD = 'EXISTS (SELECT 1 FROM invoices i WHERE i.id = production_units.invoiceId AND i.cancelledAt IS NULL)';
const availableUnits = (productId) => dbAll(
    `SELECT id, serial FROM production_units WHERE productId = ? AND status = 'done' AND cancelledAt IS NULL AND NOT ${UNIT_SOLD} ORDER BY serial`,
    [productId]
);

// Tanlangan donalarni qatorlarga biriktiradi. Xato bo'lsa matn, bo'lmasa null qaytaradi.
const assignUnits = async ({ lines, products }, unitIds) => {
    const wanted = new Set(unitIds);
    for (const product of products.values()) {
        const available = await availableUnits(product.id);
        const chosen = available.filter(u => wanted.delete(u.id));
        const own = lines.filter(l => l.productId === product.id);
        const quantity = roundQty(own.reduce((sum, l) => sum + l.quantity, 0));
        // Zahirada seriya raqamisiz (sotib olingan, eski) dona ham bo'lishi mumkin - faqat ulardan ortig'iga raqam shart
        const required = Math.min(quantity, roundQty(quantity - Math.max(0, (product.stock || 0) - available.length)));
        if (chosen.length > quantity) return `"${product.name}": ${quantity} dona sotilmoqda, ${chosen.length} ta seriya raqami tanlangan`;
        if (available.length > 0 && quantity <= (product.stock || 0) && chosen.length < required) {
            return `"${product.name}": kamida ${Math.ceil(required)} ta seriya raqamini tanlang`;
        }
        for (const line of own) {
            const part = chosen.splice(0, Math.floor(line.quantity));
            delete line.unitIds;
            delete line.serials;
            if (part.length) Object.assign(line, { unitIds: part.map(u => u.id), serials: part.map(u => u.serial) });
        }
        if (chosen.length) return `"${product.name}": seriya raqamli dona butun miqdorda sotiladi`;
    }
    return wanted.size ? "Tanlangan seriya raqami sotuvda yo'q: sotilgan, sinovdan o'tmagan yoki boshqa mahsulotniki" : null;
};

// Faqat locked() ichidan chaqiriladi
const createInvoice = async ({ number, date, clientId, description, lineItems, currency, orderId, unitIds }) => {
    const priced = await priceLines(lineItems);
    if (priced.error) return priced;
    const { lines, products, subtotal, vatRate, vatAmount, total } = priced;
    if (unitIds !== undefined && !Array.isArray(unitIds)) return { error: "unitIds ro'yxat bo'lsin" };
    const unitError = await assignUnits(priced, unitIds || []);
    if (unitError) return { error: unitError };

    // Sotilgan mahsulot tannarxi (COGS) - sotish paytidagi joriy o'rtacha tannarxda
    const cogsTotal = lines.reduce((sum, l) => sum + l.quantity * (products.get(l.productId).purchasePrice || 0), 0);
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const usedDate = date || createdAt;
    const invoiceNumber = number || await nextNumber('invoices', 'HF', usedDate);
    if (await dbGet('SELECT id FROM invoices WHERE number = ?', [invoiceNumber])) return { error: `${invoiceNumber} raqamli faktura bor` };

    const shortage = await takeStock(lines);
    if (shortage) return { error: shortage };

    await dbRun(
        `INSERT INTO invoices (id, number, clientId, description, lines, subtotal, vatRate, vatAmount, total, date, status, orderId, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, invoiceNumber, clientId || '', description || '', JSON.stringify(lines), subtotal, vatRate, vatAmount, total, usedDate, 'Yaratildi', orderId || '', createdAt]
    ).catch(async (err) => { await returnStock(lines); throw err; });
    const warrantyMonths = parseInt((await getSettingsObject()).warrantyMonths, 10) || 12;
    for (const unitId of lines.flatMap(l => l.unitIds || [])) {
        await dbRun('UPDATE production_units SET invoiceId = ?, warrantyMonths = ? WHERE id = ?', [id, warrantyMonths, unitId]);
    }

    const transaction = await insertTransaction({
        date: usedDate, clientId, invoiceId: id, type: 'income', category: 'sales',
        description: `Invoice ${invoiceNumber}: ${description || ''}`, amount: total, currency
    });

    // Daromad bilan bir vaqtda sotilgan mahsulot tannarxini (COGS) ham xarajat sifatida bosh kitobga yozamiz —
    // 1C andazasida realizatsiya bitta hujjatda ikkita provodkani (daromad + tannarx) hosil qiladi.
    let cogsTransaction = null;
    if (cogsTotal > 0) {
        cogsTransaction = await insertTransaction({
            date: usedDate, invoiceId: id, type: 'expense', category: 'cogs',
            description: `Sotilgan mahsulot tannarxi (COGS): ${invoiceNumber}`, amount: cogsTotal
        });
    }
    return { invoice: { id, number: invoiceNumber, clientId, description, lineItems: lines, subtotal, vatRate, vatAmount, total, date: usedDate, status: 'Yaratildi', orderId: orderId || '', createdAt, transaction, cogsTransaction } };
};

app.post('/api/invoices', authenticate, locked(async (req, res) => {
    // Buyurtma bo'yicha sotuv faqat /api/sales/:id/invoice orqali: u yerda takroriy sotuv tekshiriladi
    const { orderId, ...body } = req.body;
    const result = await createInvoice(body);
    if (result.error) return res.status(400).json({ error: result.error });
    res.json(result.invoice);
}));

app.delete('/api/invoices/:id', authenticate, requireRole('manager', 'admin'), locked(async (req, res) => {
    try {
        const invoice = await dbGet('SELECT * FROM invoices WHERE id = ?', [req.params.id]);
        if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
        const payment = await dbGet("SELECT id FROM transactions WHERE invoiceId = ? AND type = 'payment' AND cancelledAt IS NULL", [invoice.id]);
        if (payment) return res.status(400).json({ error: "Avval bu sotuv bo'yicha to'lovlarni bekor qiling" });
        if (await cancelRecord('invoices', invoice.id, req.user) === 'cancelled') {
            await returnStock(JSON.parse(invoice.lines || '[]'));
            // invoiceId ustunidan oldin yaratilgan fakturalar provodkasi tavsifdagi raqam bo'yicha topiladi
            const incomePrefix = `Invoice ${invoice.number}: `;
            await dbRun(
                `UPDATE transactions SET cancelledAt = ?, cancelledBy = ? WHERE cancelledAt IS NULL AND (invoiceId = ?
                    OR (invoiceId IS NULL AND ((category = 'sales' AND substr(description, 1, ?) = ?)
                        OR (category = 'cogs' AND description = ?))))`,
                [new Date().toISOString(), req.user.username || '', invoice.id,
                    incomePrefix.length, incomePrefix, `Sotilgan mahsulot tannarxi (COGS): ${invoice.number}`]
            );
        }
        res.json({ message: 'Invoice cancelled, stock and transactions reverted' });
    } catch (err) { res.status(500).json({ error: err.message }); }
}));

// ==================== SAVDO: buyurtma -> sotuv -> to'lov -> yetkazish ====================
// Bitta "savdo" - buyurtma va uning fakturasi, yoki buyurtmasiz ochilgan faktura.

const CLIENT_PAYMENT_METHODS = { bank: "Bank o'tkazmasi", cash: 'Naqd', card: 'Karta' };
const roundMoney = (n) => Math.round(n * 100) / 100;

// id berilsa, faqat shu savdoning yozuvlari o'qiladi: savdolar ko'paygani bilan bitta to'lov yoki sotuv sekinlashmaydi
const listSales = async (id) => {
    const [orders, invoices] = await Promise.all([
        dbAll(`SELECT * FROM sales_orders WHERE cancelledAt IS NULL ${id ? 'AND id = ?' : ''}`, id ? [id] : []),
        dbAll(`SELECT * FROM invoices WHERE cancelledAt IS NULL ${id ? `AND (orderId = ? OR (id = ?
               AND NOT EXISTS (SELECT 1 FROM sales_orders o WHERE o.id = invoices.orderId AND o.cancelledAt IS NULL)))` : ''}`, id ? [id, id] : [])
    ]);
    const links = [...orders, ...invoices].map(row => row.id);
    const marks = links.map(() => '?').join(', ');
    const [plan, payments, incomes, clients, products] = await Promise.all([
        // Reja faqat ochiq buyurtmaga kerak
        !id || (orders.length && !invoices.length) ? materialPlan() : { byOrder: new Map() },
        dbAll(`SELECT * FROM transactions WHERE type = 'payment' AND cancelledAt IS NULL
               ${id ? `AND (invoiceId IN (${marks}) OR orderId IN (${marks}))` : ''} ORDER BY date, createdAt`, id ? [...links, ...links] : []),
        dbAll(`SELECT invoiceId, currency, rate FROM transactions WHERE type = 'income' AND cancelledAt IS NULL
               AND ${id ? `invoiceId IN (${marks})` : "COALESCE(invoiceId, '') != ''"}`, id ? links : []),
        dbAll('SELECT id, name FROM clients'),
        dbAll('SELECT id, name, unit FROM products')
    ]);
    const paymentsBy = new Map();
    payments.forEach(p => new Set([p.invoiceId, p.orderId]).forEach(key => {
        if (key) paymentsBy.set(key, [...(paymentsBy.get(key) || []), p]);
    }));
    const clientNames = new Map(clients.map(c => [c.id, c.name]));
    const productsById = new Map(products.map(p => [p.id, p]));
    const incomeByInvoice = new Map(incomes.map(t => [t.invoiceId, t]));
    const orderIds = new Set(orders.map(o => o.id));
    const invoiceByOrder = new Map(invoices.filter(i => orderIds.has(i.orderId)).map(i => [i.orderId, i]));

    const view = (order, invoice) => {
        const base = invoice || order;
        const linked = new Set([...(invoice && paymentsBy.get(invoice.id) || []), ...(order && paymentsBy.get(order.id) || [])]);
        const own = [...linked].sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.createdAt).localeCompare(String(b.createdAt)));
        const paid = roundMoney(own.reduce((sum, p) => sum + p.amount, 0));
        const total = roundMoney(base.total || 0);
        const income = (invoice && incomeByInvoice.get(invoice.id)) || {};
        return {
            id: (order || invoice).id, number: (order || invoice).number, orderId: order ? order.id : null,
            clientId: base.clientId, clientName: clientNames.get(base.clientId) || '',
            date: (order || invoice).date, dueDate: order ? order.dueDate : '', description: (order || invoice).description,
            status: !invoice ? 'open' : (invoice.deliveredAt ? 'delivered' : 'sold'),
            lineItems: JSON.parse(base.lines || '[]').map(l => ({
                ...l, productName: (productsById.get(l.productId) || {}).name || "Noma'lum", unit: (productsById.get(l.productId) || {}).unit || ''
            })),
            subtotal: base.subtotal, vatRate: base.vatRate, vatAmount: base.vatAmount, total, paid, remaining: roundMoney(total - paid),
            currency: income.currency || BASE_CURRENCY, rate: income.rate || 1,
            invoice: invoice ? {
                id: invoice.id, number: invoice.number, date: invoice.date,
                deliveredAt: invoice.deliveredAt || '', deliveryAddress: invoice.deliveryAddress || '', deliveredTo: invoice.deliveredTo || ''
            } : null,
            // Ochiq buyurtma uchun nima ishlab chiqariladi va qaysi material yetmaydi
            material: invoice ? null : plan.byOrder.get(order.id) || null,
            payments: own.map(p => ({ id: p.id, date: p.date, amount: p.amount, description: p.description }))
        };
    };
    return [
        ...orders.map(o => view(o, invoiceByOrder.get(o.id))),
        ...invoices.filter(i => !orderIds.has(i.orderId)).map(i => view(null, i))
    ].sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.number).localeCompare(String(a.number)));
};

const UNLINKED_RECEIPT = `type IN ('income', 'payment') AND cancelledAt IS NULL AND COALESCE(invoiceId, '') = '' AND COALESCE(orderId, '') = ''
    AND COALESCE(currency, '${BASE_CURRENCY}') = '${BASE_CURRENCY}' AND amount > 0`;

const findSale = async (id) => (await listSales(id)).find(s => s.id === id);
const sendSale = async (res, id) => res.json(await findSale(id));

app.get('/api/sales', authenticate, async (req, res) => {
    try { res.json(await listSales()); }
    catch (err) { res.status(500).json({ error: err.message }); }
});

// Ochiq buyurtmada sotish mumkin bo'lgan seriya raqamlari ham qaytadi
app.get('/api/sales/:id', authenticate, async (req, res) => {
    try {
        const sale = await findSale(req.params.id);
        if (!sale) return res.status(404).json({ error: 'Savdo topilmadi' });
        // Mijozning hech qaysi savdoga bog'lanmagan tushumlari (avans yoki bankdan "daromad" bo'lib kirganlari)
        sale.unlinked = sale.remaining > 0 && sale.clientId && sale.currency === BASE_CURRENCY && canAccess(req.user.role, 'POST', `/sales/${sale.id}/link-payment`)
            ? (await dbAll(`SELECT * FROM transactions WHERE clientId = ? AND ${UNLINKED_RECEIPT} ORDER BY date`, [sale.clientId]))
                .map(t => ({ id: t.id, date: t.date, amount: t.amount, type: t.type, description: t.description }))
            : [];
        sale.availableUnits = {};
        if (sale.status === 'open') {
            for (const { productId } of sale.lineItems) sale.availableUnits[productId] = await availableUnits(productId);
        }
        res.json(sale);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/sales', authenticate, locked(async (req, res) => {
    const { clientId, date, dueDate, description, lineItems } = req.body;
    const client = clientId && await dbGet('SELECT id FROM clients WHERE id = ? AND cancelledAt IS NULL', [clientId]);
    if (!client) return res.status(400).json({ error: 'Mijozni tanlang' });
    const priced = await priceLines(lineItems);
    if (priced.error) return res.status(400).json({ error: priced.error });
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const lines = priced.lines.map(({ productId, quantity, price }) => ({ productId, quantity, price }));
    await dbRun(
        `INSERT INTO sales_orders (id, number, clientId, description, lines, subtotal, vatRate, vatAmount, total, date, dueDate, createdBy, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, await nextNumber('sales_orders', 'BYU', date || createdAt), clientId, description || '', JSON.stringify(lines), priced.subtotal,
            priced.vatRate, priced.vatAmount, priced.total, date || createdAt, dueDate || '', req.user.username, createdAt]
    );
    await sendSale(res, id);
}));

// Sotish: ombordan chiqim, faktura, daromad va tannarx provodkalari. Buyurtmadagi avans fakturaga o'tadi.
app.post('/api/sales/:id/invoice', authenticate, locked(async (req, res) => {
    const sale = await findSale(req.params.id);
    if (!sale) return res.status(404).json({ error: 'Savdo topilmadi' });
    if (sale.status !== 'open') return res.status(400).json({ error: `${sale.number} allaqachon sotilgan` });
    const result = await createInvoice({
        date: req.body.date, unitIds: req.body.unitIds, orderId: sale.orderId, clientId: sale.clientId,
        description: `Buyurtma ${sale.number}`, lineItems: sale.lineItems.map(({ productId, quantity, price }) => ({ productId, quantity, price }))
    });
    if (result.error) return res.status(400).json({ error: result.error });
    await sendSale(res, sale.id);
}));

// Mijoz to'lovi pul harakati, daromad emas (daromad sotishda yoziladi): Dt 5010 Kt 4010
// Sotuvdan keyingi to'lov fakturaga, avans buyurtmaga bog'lanadi
const paymentTarget = (sale) => (sale.invoice ? { invoiceId: sale.invoice.id } : { orderId: sale.orderId });

app.post('/api/sales/:id/payments', authenticate, locked(async (req, res) => {
    const sale = await findSale(req.params.id);
    if (!sale) return res.status(404).json({ error: 'Savdo topilmadi' });
    const amount = roundMoney(Number(req.body.amount));
    const { date, note } = req.body;
    const method = req.body.method || 'bank';
    if (!(amount > 0)) return res.status(400).json({ error: "To'lov summasini kiriting" });
    if (!Object.hasOwn(CLIENT_PAYMENT_METHODS, method)) return res.status(400).json({ error: "To'lov usuli noto'g'ri" });
    if (amount > sale.remaining) return res.status(400).json({ error: `To'lov qoldiqdan ko'p: qoldiq ${sale.remaining}` });
    await insertTransaction({
        date, clientId: sale.clientId, ...paymentTarget(sale), type: 'payment', category: 'client_payment',
        description: `${sale.number}: ${sale.invoice ? "to'lov" : 'avans'}, ${CLIENT_PAYMENT_METHODS[method]}${note ? `. ${note}` : ''}`,
        amount, currency: sale.currency, rate: sale.rate
    });
    await sendSale(res, sale.id);
}));

app.put('/api/sales/:id/delivery', authenticate, locked(async (req, res) => {
    const sale = await findSale(req.params.id);
    if (!sale) return res.status(404).json({ error: 'Savdo topilmadi' });
    if (!sale.invoice) return res.status(400).json({ error: 'Avval sotuvni rasmiylashtiring' });
    const { date, address, receiver } = req.body;
    await dbRun('UPDATE invoices SET deliveredAt = ?, deliveryAddress = ?, deliveredTo = ? WHERE id = ?',
        [date || new Date().toISOString(), address || '', receiver || '', sale.invoice.id]);
    await sendSale(res, sale.id);
}));

app.delete('/api/sales/:id', authenticate, requireRole('manager', 'admin'), locked(async (req, res) => {
    const sale = await findSale(req.params.id);
    if (!sale || !sale.orderId) return res.status(404).json({ error: 'Buyurtma topilmadi' });
    if (sale.invoice) return res.status(400).json({ error: 'Avval sotuvni bekor qiling' });
    if (sale.payments.length) return res.status(400).json({ error: "Avval buyurtma bo'yicha avansni bekor qiling" });
    await cancelRecord('sales_orders', sale.orderId, req.user);
    res.json({ message: 'Order cancelled', number: sale.number });
}));

// Tushumni savdolarga berilgan tartibda, qoldig'idan oshirmay yozadi. sales[].remaining kamayadi. Ortgan summani qaytaradi.
const payTowardSales = async ({ date, amount, description, bankRef, clientId }, sales) => {
    let rest = roundMoney(amount);
    for (const sale of sales) {
        const part = roundMoney(Math.min(rest, sale.remaining));
        if (!(part > 0)) continue;
        await insertTransaction({
            date, clientId: sale.clientId || clientId, ...paymentTarget(sale), type: 'payment', category: 'client_payment',
            description: `${sale.number}: ${sale.invoice ? "to'lov" : 'avans'}, ${CLIENT_PAYMENT_METHODS.bank}${description ? `. ${description}` : ''}`, amount: part, bankRef
        });
        sale.remaining = roundMoney(sale.remaining - part);
        rest = roundMoney(rest - part);
    }
    return rest;
};

// Avval yozilgan bog'lanmagan tushumni savdoga o'tkazadi: eski yozuv bekor qilinadi, o'rniga to'lov yoziladi.
// "Daromad" bo'lib kirgan pul shu bilan daromaddan chiqadi (sotuv o'zi allaqachon daromad).
app.post('/api/sales/:id/link-payment', authenticate, locked(async (req, res) => {
    const sale = await findSale(req.params.id);
    if (!sale) return res.status(404).json({ error: 'Savdo topilmadi' });
    const receipt = await dbGet(`SELECT * FROM transactions WHERE id = ? AND ${UNLINKED_RECEIPT}`, [String(req.body.transactionId || '')]);
    if (!receipt || !sale.clientId || receipt.clientId !== sale.clientId) return res.status(400).json({ error: "Bu mijozning bog'lanmagan tushumi topilmadi" });
    if (sale.currency !== BASE_CURRENCY) return res.status(400).json({ error: "Valyutadagi savdoga so'mdagi tushum avtomatik bog'lanmaydi" });
    if (!(sale.remaining > 0)) return res.status(400).json({ error: "Bu savdo to'liq to'langan" });
    if (await cancelRecord('transactions', receipt.id, req.user) !== 'cancelled') return res.status(409).json({ error: "Tushum hozirgina o'zgartirildi, sahifani yangilang" });
    const bankRef = receipt.bankRef || legacyBankRef(receipt);
    const rest = await payTowardSales({ ...receipt, bankRef }, [sale]);
    if (rest > 0) {
        await insertTransaction({ date: receipt.date, clientId: receipt.clientId, type: receipt.type, category: receipt.category,
            description: receipt.description, amount: rest, bankRef });
    }
    await sendSale(res, sale.id);
}));

// ==================== BANK KO'CHIRMASI ====================
// Bank kirimi - mijozning qarzini to'lashi, yangi daromad emas: daromad sotuv paytida yozilgan. Shuning uchun har bir kirim
// avval savdolarga taqqoslanadi (/match), foydalanuvchi tasdiqlagach yoziladi.

const day = (date) => String(date || '').slice(0, 10);
// bankRef ustuni paydo bo'lishidan oldin import qilingan yozuvni tanish uchun
const legacyBankRef = (t) => ['old', day(t.date), t.type === 'expense' ? 'D' : 'K', roundMoney(t.amount), t.description || ''].join('|');

// Qatorlarni tekshiradi va har biriga takrorlanmas belgi beradi. Faylda aynan bir xil ikki qator bo'lsa, tartib raqami farqlaydi.
const readBankRows = (input) => {
    if (!Array.isArray(input) || input.length === 0 || input.length > 5000) return { error: "1 tadan 5000 tagacha qator bo'lsin" };
    const seen = new Map();
    const rows = [];
    for (const [i, r] of input.entries()) {
        const amount = roundMoney(Number(r && r.amount));
        if (!r || !['income', 'expense'].includes(r.type) || !(amount > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(r.date || '')) {
            return { error: `${i + 1}-qator: sana, turi yoki summa noto'g'ri` };
        }
        const text = (key) => String(r[key] || '').trim();
        const row = { type: r.type, date: r.date, amount, clientId: text('clientId'), supplierId: text('supplierId'), category: text('category'), description: text('description') };
        const base = [row.date, row.type === 'expense' ? 'D' : 'K', amount, text('docNumber'), text('party'), row.description].join('|');
        const count = (seen.get(base) || 0) + 1;
        seen.set(base, count);
        const legacy = legacyBankRef(row);
        const legacyCount = (seen.get(legacy) || 0) + 1;
        seen.set(legacy, legacyCount);
        rows.push({ ...row, bankRef: count > 1 ? `${base}#${count}` : base, legacy, legacyCount, choice: r.choice, saleIds: r.saleIds, paymentId: r.paymentId });
    }
    return { rows };
};

const loadBankLedger = async () => {
    const transactions = await dbAll("SELECT * FROM transactions WHERE cancelledAt IS NULL AND type IN ('income', 'expense', 'payment')");
    const refs = new Set(transactions.map(t => t.bankRef).filter(Boolean));
    const old = new Map();
    // Izohsiz yozuv tasodifan mos kelishi mumkin, u takror deb olinmaydi
    transactions.filter(t => !t.bankRef && t.description).forEach(t => { const k = legacyBankRef(t); old.set(k, (old.get(k) || 0) + 1); });
    return { transactions, isDuplicate: (row) => refs.has(row.bankRef) || refs.has(row.legacy) || (old.get(row.legacy) || 0) >= row.legacyCount };
};
const payableSales = async () => (await listSales()).filter(s => s.clientId && s.remaining > 0 && s.currency === BASE_CURRENCY);

app.post('/api/bank-import/match', authenticate, async (req, res) => {
    try {
        const { rows, error } = readBankRows(req.body.rows);
        if (error) return res.status(400).json({ error });
        const [ledger, sales] = await Promise.all([loadBankLedger(), payableSales()]);
        // Savdo bo'limida qo'lda yozilgan bank to'lovlari
        const manual = ledger.transactions.filter(t => t.type === 'payment' && !t.bankRef && String(t.description).includes(CLIENT_PAYMENT_METHODS.bank));
        const usedPayments = new Set();
        const result = rows.map((row) => {
            const out = { duplicate: ledger.isDuplicate(row), payment: null, sales: [], allocations: [], rest: row.amount };
            if (out.duplicate || row.type === 'expense' || !row.clientId) return out;
            const near = (t) => Math.abs(Date.parse(day(t.date)) - Date.parse(row.date)) <= 7 * 86400000;
            const payment = manual.find(t => t.clientId === row.clientId && !usedPayments.has(t.id) && Math.abs(t.amount - row.amount) < 0.01 && near(t));
            // Tartib: to'lov maqsadida raqami yozilgani, keyin qoldig'i aynan shu summa, keyin eng eskisi
            const text = row.description.toUpperCase();
            const own = sales.filter(s => s.clientId === row.clientId);
            const mentioned = (s) => [s.number, s.invoice && s.invoice.number].some(n => n && text.includes(n.toUpperCase()));
            const rank = (s) => (mentioned(s) ? 0 : (Math.abs(s.remaining - row.amount) < 0.01 ? 1 : 2));
            own.sort((a, b) => rank(a) - rank(b) || String(a.date).localeCompare(String(b.date)) || String(a.number).localeCompare(String(b.number)));
            out.sales = own.filter(s => s.remaining > 0).map(s => ({ id: s.id, number: s.number, remaining: s.remaining }));
            if (payment) {
                usedPayments.add(payment.id);
                out.payment = { id: payment.id, date: day(payment.date), description: payment.description };
                return out;
            }
            for (const s of own) {
                const part = roundMoney(Math.min(out.rest, s.remaining));
                if (!(part > 0)) continue;
                out.allocations.push({ id: s.id, number: s.number, amount: part });
                s.remaining = roundMoney(s.remaining - part);
                out.rest = roundMoney(out.rest - part);
            }
            return out;
        });
        res.json(result);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// choice: sales - saleIds tartibida savdolarga, ortgani avans; advance - avans; payment - Savdoda yozilgan to'lovga belgi qo'yiladi;
// other - oddiy daromad/chiqim. Takror qatorlar o'tkazib yuboriladi.
app.post('/api/bank-import', authenticate, locked(async (req, res) => {
    const { rows, error } = readBankRows(req.body.rows);
    if (error) return res.status(400).json({ error });
    for (const [i, row] of rows.entries()) {
        const allowed = row.type === 'expense' ? ['other'] : ['sales', 'advance', 'payment', 'other'];
        if (!allowed.includes(row.choice)) return res.status(400).json({ error: `${i + 1}-qator: nima qilinishini tanlang` });
        if (['sales', 'advance', 'payment'].includes(row.choice) && !row.clientId) return res.status(400).json({ error: `${i + 1}-qator: mijoz aniqlanmagan` });
        if (row.choice === 'sales' && !(Array.isArray(row.saleIds) && row.saleIds.length)) return res.status(400).json({ error: `${i + 1}-qator: savdoni tanlang` });
    }
    const [ledger, sales] = await Promise.all([loadBankLedger(), payableSales()]);
    const salesById = new Map(sales.map(s => [s.id, s]));
    const done = { sales: 0, advance: 0, matched: 0, other: 0, duplicates: 0 };
    for (const row of rows) {
        if (ledger.isDuplicate(row)) { done.duplicates++; continue; }
        if (row.choice === 'payment') {
            const linked = await dbRun(
                "UPDATE transactions SET bankRef = ? WHERE id = ? AND clientId = ? AND type = 'payment' AND ABS(amount - ?) < 0.01 AND cancelledAt IS NULL AND COALESCE(bankRef, '') = ''",
                [row.bankRef, String(row.paymentId || ''), row.clientId, row.amount]);
            if (linked.changes > 0) { done.matched++; continue; }
        }
        if (row.choice === 'other') {
            await insertTransaction(row);
            done.other++;
            continue;
        }
        // To'lov orada bekor qilingan yoki savdo to'langan bo'lsa, pul yo'qolmaydi: avans bo'lib qoladi
        const chosen = row.choice === 'sales' ? [...new Set(row.saleIds)].map(id => salesById.get(id)).filter(s => s && s.clientId === row.clientId) : [];
        const rest = await payTowardSales(row, chosen);
        if (rest < row.amount) done.sales++;
        if (rest > 0) {
            await insertTransaction({ date: row.date, clientId: row.clientId, type: 'payment', category: 'client_payment',
                description: `Savdosiz avans, ${CLIENT_PAYMENT_METHODS.bank}${row.description ? `. ${row.description}` : ''}`, amount: rest, bankRef: row.bankRef });
            done.advance++;
        }
    }
    res.json(done);
}));

// ==================== PRODUCTION RECIPES (BOM) ====================

app.get('/api/production/recipes', authenticate, async (req, res) => {
    try {
        const rows = await dbAll(`SELECT * FROM production_recipes ${activeOnly(req)} ORDER BY name`);
        res.json(rows.map(r => ({ ...r, materials: JSON.parse(r.materials || '[]') })));
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/production/recipes', authenticate, async (req, res) => {
    try {
        const { name, finishedProductId, materials } = req.body;
        if (!name || !finishedProductId || !Array.isArray(materials)) {
            return res.status(400).json({ error: 'name, finishedProductId and materials are required' });
        }
        const id = randomUUID();
        const createdAt = new Date().toISOString();
        await dbRun('INSERT INTO production_recipes (id, name, finishedProductId, materials, createdAt) VALUES (?, ?, ?, ?, ?)',
            [id, name, finishedProductId, JSON.stringify(materials), createdAt]);
        res.json({ id, name, finishedProductId, materials, createdAt });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/production/recipes/:id', authenticate, async (req, res) => {
    try {
        const { name, finishedProductId, materials } = req.body;
        if (!name || !finishedProductId || !Array.isArray(materials)) {
            return res.status(400).json({ error: 'name, finishedProductId and materials are required' });
        }
        await dbRun('UPDATE production_recipes SET name = ?, finishedProductId = ?, materials = ? WHERE id = ?',
            [name, finishedProductId, JSON.stringify(materials), req.params.id]);
        res.json({ id: req.params.id, name, finishedProductId, materials });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/production/recipes/:id', authenticate, requireRole('manager', 'admin'), cancelHandler('production_recipes', 'Recipe'));

// ==================== PRODUCTION ORDERS ====================

app.get('/api/production/orders', authenticate, async (req, res) => {
    try {
        const rows = await dbAll(`SELECT * FROM production_orders ${activeOnly(req)} ORDER BY date DESC`);
        res.json(rows.map(r => ({ ...r, materials: JSON.parse(r.materials || '[]') })));
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// Consumes material stock, produces finished-product stock, mirrors the previous
// localStorage addProductionOrder logic (js/storage.js). An optional overheadCost
// (bilvosita xarajatlar: elektr, ijara va h.k.) is added on top of material cost, and the
// finished product's purchasePrice is recomputed as a weighted-average cost, matching the
// same 1C-style logic used for inventory stock-in.
app.post('/api/production/orders', authenticate, async (req, res) => {
    try {
        const { finishedProductId, producedQuantity, materials, date, description, recipeId, overheadCost } = req.body;
        if (!finishedProductId || !producedQuantity || producedQuantity <= 0 || !Array.isArray(materials) || materials.length === 0) {
            return res.status(400).json({ error: 'finishedProductId, producedQuantity and materials are required' });
        }

        let materialCost = 0;
        for (const item of materials) {
            if (!(Number(item.quantity) > 0)) return res.status(400).json({ error: "Material miqdori musbat son bo'lishi kerak" });
            const product = await dbGet('SELECT * FROM products WHERE id = ? AND cancelledAt IS NULL', [item.productId]);
            if (!product) return res.status(400).json({ error: `Material product not found: ${item.productId}` });
            materialCost += (product.purchasePrice || 0) * item.quantity;
        }

        const finishedProduct = await dbGet('SELECT * FROM products WHERE id = ? AND cancelledAt IS NULL', [finishedProductId]);
        if (!finishedProduct) return res.status(400).json({ error: `Finished product not found: ${finishedProductId}` });

        const overhead = parseFloat(overheadCost) || 0;
        const productionCost = materialCost + overhead;

        const id = randomUUID();
        const createdAt = new Date().toISOString();
        const materialCostPerUnit = producedQuantity > 0 ? productionCost / producedQuantity : 0;

        const shortage = await takeStock(materials);
        if (shortage) return res.status(400).json({ error: shortage });

        await dbRun(
            `INSERT INTO production_orders (id, finishedProductId, producedQuantity, materials, date, description, recipeId, productionCost, materialCostPerUnit, overheadCost, createdAt)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, finishedProductId, producedQuantity, JSON.stringify(materials), date || createdAt, description || '', recipeId || '', productionCost, materialCostPerUnit, overhead, createdAt]
        );

        await receiveFinished(finishedProductId, producedQuantity, materialCostPerUnit);

        res.json({ id, finishedProductId, producedQuantity, materials, date, description, recipeId, productionCost, materialCostPerUnit, overheadCost: overhead, createdAt });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/production/orders/:id', authenticate, requireRole('manager', 'admin'), locked(async (req, res) => {
    try {
        const order = await dbGet('SELECT * FROM production_orders WHERE id = ?', [req.params.id]);
        if (!order) return res.status(404).json({ error: 'Order not found' });
        const sold = await dbGet(`SELECT serial FROM production_units WHERE orderId = ? AND ${UNIT_SOLD}`, [order.id]);
        if (sold) return res.status(400).json({ error: `Bekor qilib bo'lmaydi: ${sold.serial} sotilgan` });
        const finished = await dbGet('SELECT * FROM products WHERE id = ? AND cancelledAt IS NULL', [order.finishedProductId]);

        if (await cancelRecord('production_orders', order.id, req.user) === 'cancelled') {
            if (finished) {
                const taken = await dbRun(
                    'UPDATE products SET stock = ROUND(stock - ?, 6) WHERE id = ? AND ROUND(stock - ?, 6) >= 0',
                    [order.producedQuantity, finished.id, order.producedQuantity]
                );
                if (taken.changes === 0) {
                    // Mahsulot allaqachon sotilgan/sarflangan - buyurtma kuchda qoladi
                    await dbRun('UPDATE production_orders SET cancelledAt = NULL, cancelledBy = NULL WHERE id = ?', [order.id]);
                    return res.status(400).json({ error: `Bekor qilib bo'lmaydi: "${finished.name}" qoldig'i ${finished.stock || 0}, buyurtmada ${order.producedQuantity} ishlab chiqarilgan` });
                }
            }
            await returnStock(JSON.parse(order.materials || '[]'));
            // Buyurtma seriyali dona yakunida yaratilgan bo'lsa, o'sha dona ham bekor bo'ladi
            const unit = await dbGet('SELECT id FROM production_units WHERE orderId = ?', [order.id]);
            if (unit) await cancelRecord('production_units', unit.id, req.user);
        }
        res.json({ message: 'Production order cancelled, stock reverted' });
    } catch (err) { res.status(500).json({ error: err.message }); }
}));

// ==================== PRODUCTION UNITS (seriya raqami va 8 bosqich) ====================
// Dona ochilganda materiallar ombordan olinadi, tayyor mahsulot qoldig'iga faqat oxirgi bosqich (sinov)
// yopilganda qo'shiladi - shuning uchun sinovdan o'tmagan dona sotuvga chiqa olmaydi.

// powerKw - texnik topshiriqdagi shu bosqich uskunalarining o'rnatilgan quvvati
const PRODUCTION_STAGES = [
    { stage: 1, name: 'List va profil kesish', normHours: 3, powerKw: 13.5 },
    { stage: 2, name: 'Bukish', normHours: 1.5, powerKw: 7.5 },
    { stage: 3, name: "Val, disk, o'q ishlovi", normHours: 5, powerKw: 9.7 },
    { stage: 4, name: 'Payvandlash', normHours: 6, powerKw: 10 },
    { stage: 5, name: "Rotor yig'ish va balanslash", normHours: 1, powerKw: 1.5 },
    { stage: 6, name: "Tozalash va bo'yash", normHours: 2.5, powerKw: 9.5 },
    { stage: 7, name: "Yig'ish va elektr", normHours: 4, powerKw: 0 },
    { stage: 8, name: 'Sinov va qadoqlash', normHours: 1, powerKw: 7.5 }
];

// Qabul sinovlari (texnik topshiriq, "Sinov va qabul"). min/max - me'yor, equals - aniq qiymat, yes - "ha" bo'lishi shart.
// perTon - o'lchangan qiymat shu maydondagi massaga (kg) bo'linib, 1 tonnaga keltiriladi. optional guruh to'liq yoki umuman kiritilmaydi.
const QUALITY_TESTS = [
    { key: 'bearingTemp', name: 'Yuklamasiz ishlash, 30 daqiqa', label: 'Podshipnik harorati', unit: '°C', max: 80 },
    { key: 'noNoise', name: 'Yuklamasiz ishlash, 30 daqiqa', label: "Begona tovush yo'q", yes: true },
    { key: 'vibration', name: 'Tebranish (podshipnik uzelida)', label: 'Tebranish', unit: 'mm/s', max: 4.5 },
    { key: 'grainMass', name: "Unumdorlik (bug'doy, 5 mm elak)", label: 'Maydalangan don', unit: 'kg', min: 85 },
    { key: 'grainMinutes', name: "Unumdorlik (bug'doy, 5 mm elak)", label: 'Ketgan vaqt', unit: 'daqiqa', max: 10 },
    { key: 'grainEnergy', name: 'Elektr sarfi (don sinovida)', label: "Hisoblagich ko'rsatgan sarf", unit: 'kVt·soat', max: 17, perTon: 'grainMass', perTonUnit: 'kVt·soat/t' },
    { key: 'interlockStops', name: 'Qopqoq blokirovkasi', label: "5 martadan o'chdi", unit: 'marta', equals: 5 },
    { key: 'emergencyStops', name: 'Avariya tugmasi', label: "5 martadan o'chdi", unit: 'marta', equals: 5 },
    { key: 'groundResistance', name: 'Yerga ulash', label: 'Qarshilik', unit: 'Om', max: 0.1 },
    { key: 'hayMass', name: 'Unumdorlik (quruq xashak, 20 mm elak)', label: 'Maydalangan xashak', unit: 'kg', min: 25, optional: 'hay' },
    { key: 'hayMinutes', name: 'Unumdorlik (quruq xashak, 20 mm elak)', label: 'Ketgan vaqt', unit: 'daqiqa', max: 10, optional: 'hay' }
];
PRODUCTION_STAGES[PRODUCTION_STAGES.length - 1].tests = QUALITY_TESTS;

const isBlank = (v) => v === undefined || v === null || v === '';
const criterionText = (t) => {
    if (t.yes) return "yo'q bo'lishi shart";
    const unit = t.perTonUnit || t.unit;
    if (t.equals !== undefined) return `${t.equals} dan ${t.equals} tasi`;
    return t.max !== undefined ? `${t.max} ${unit} dan oshmaydi` : `kamida ${t.min} ${unit}`;
};

// { results, missing } yoki { error }. Kiritilmagan sinov results'ga tushmaydi.
const evaluateTests = (input) => {
    const values = input && typeof input === 'object' ? input : {};
    const started = new Set(QUALITY_TESTS.filter(t => t.optional && !isBlank(values[t.key])).map(t => t.optional));
    const results = [];
    const missing = [];
    for (const t of QUALITY_TESTS) {
        const raw = values[t.key];
        const title = `${t.name}: ${t.label}`;
        if (isBlank(raw)) {
            if (!t.optional || started.has(t.optional)) missing.push(title);
            continue;
        }
        const result = { key: t.key, name: t.name, label: t.label, unit: t.unit || '', criterion: criterionText(t) };
        if (t.yes) {
            if (typeof raw !== 'boolean') return { error: `${title}: ha yoki yo'q bo'lsin` };
            results.push({ ...result, value: raw, passed: raw });
            continue;
        }
        const measured = Number(raw);
        if (!Number.isFinite(measured) || measured < 0) return { error: `${title}: musbat son kiriting` };
        let value = measured;
        if (t.perTon) {
            const mass = Number(values[t.perTon]);
            if (!(mass > 0)) continue; // massasiz 1 tonnaga hisoblab bo'lmaydi, massa missing'da turibdi
            value = measured * 1000 / mass;
            Object.assign(result, { measured: `${measured} ${t.unit}`, unit: t.perTonUnit });
        }
        const passed = (t.max === undefined || value <= t.max + 1e-9) && (t.min === undefined || value >= t.min)
            && (t.equals === undefined || value === t.equals);
        results.push({ ...result, value: Math.round(value * 1000) / 1000, passed });
    }
    return { results, missing };
};
const failedText = (results) => results.filter(r => !r.passed)
    .map(r => `${r.name}, ${r.label.toLowerCase()}: ${typeof r.value === 'boolean' ? 'yo\'q' : `${r.value} ${r.unit}`} (me'yor: ${r.criterion})`).join('; ');
const POWER_LOAD_FACTOR = 0.6;

// Bir ishchi-soat narxi: oylik / oylik soat + ish beruvchi to'laydigan ijtimoiy soliq
const hourlyRate = (salary, settings) => {
    const monthly = parseFloat(settings.monthlyHours) || 160;
    return ((parseFloat(salary) || 0) / monthly) * (1 + (parseFloat(settings.taxSSV) || 0) / 100);
};
const energyCostOf = (stage, hours, settings) =>
    hours * PRODUCTION_STAGES[stage - 1].powerKw * POWER_LOAD_FACTOR * (parseFloat(settings.electricityPrice) || 0);

// Haqiqiy tannarx = material + ish haqi + elektr + brak (qayta ishlash vaqti) + umumiy xarajat ulushi.
// Bu boshqaruv hisobi: ombor narxi va provodkalarga qo'shilmaydi, chunki ish haqi u yerga
// "Ish haqi" bo'limidan alohida xarajat bo'lib tushadi - aks holda foydadan ikki marta ayirilardi.
const actualCost = (unit, log, settings) => {
    const sum = (rows, key) => rows.reduce((total, r) => total + (r[key] || 0), 0);
    const passed = log.filter(l => l.result === 'pass');
    const defects = log.filter(l => l.result !== 'pass');
    const cost = {
        material: unit.materialCost || 0,
        labor: sum(passed, 'laborCost'),
        energy: sum(passed, 'energyCost'),
        defect: sum(defects, 'laborCost') + sum(defects, 'energyCost'),
        overhead: unit.overheadShare !== null && unit.overheadShare !== undefined ? unit.overheadShare : parseFloat(settings.unitOverhead) || 0
    };
    cost.total = cost.material + cost.labor + cost.energy + cost.defect + cost.overhead;
    cost.hours = sum(log, 'hours');
    return cost;
};

// Reja: norma soat x xodimlarning o'rtacha soat narxi
const plannedCost = async (unit, settings) => {
    const avg = await dbGet('SELECT AVG(salary) AS salary FROM employees WHERE cancelledAt IS NULL AND salary > 0');
    const hours = PRODUCTION_STAGES.reduce((total, s) => total + s.normHours, 0);
    const cost = {
        material: unit.materialCost || 0,
        labor: hours * hourlyRate(avg.salary, settings),
        energy: PRODUCTION_STAGES.reduce((total, s) => total + energyCostOf(s.stage, s.normHours, settings), 0),
        defect: 0,
        overhead: parseFloat(settings.unitOverhead) || 0
    };
    cost.total = cost.material + cost.labor + cost.energy + cost.overhead;
    cost.hours = hours;
    return cost;
};

const canSeeCost = (user) => ['manager', 'admin', 'accountant'].includes(user.role);

const formatUnit = (u) => ({ ...u, materials: JSON.parse(u.materials || '[]') });

// DR-2027-0001. Raqam bekor qilingan yoki yaroqsiz donadan keyin ham qayta ishlatilmaydi.
// MAX va INSERT bitta so'rovda - bir vaqtda ochilgan ikki partiya bir xil raqam olmaydi.
const insertUnit = async (unit, prefix) => {
    const base = `${prefix}-${unit.date.slice(0, 4)}-`;
    await dbRun(
        `INSERT INTO production_units (id, serial, productId, recipeId, materials, materialCost, description, date, createdAt)
         SELECT ?, ? || printf('%04d', COALESCE(MAX(CAST(substr(serial, ?) AS INTEGER)), 0) + 1), ?, ?, ?, ?, ?, ?, ?
         FROM production_units WHERE substr(serial, 1, ?) = ?`,
        [unit.id, base, base.length + 1, unit.productId, unit.recipeId, JSON.stringify(unit.materials),
            unit.materialCost, unit.description, unit.date, unit.createdAt, base.length, base]
    );
    return formatUnit(await dbGet('SELECT * FROM production_units WHERE id = ?', [unit.id]));
};

app.get('/api/production/stages', authenticate, (req, res) => res.json(PRODUCTION_STAGES));

app.get('/api/production/units', authenticate, async (req, res) => {
    try {
        const rows = await dbAll(`SELECT *, ${UNIT_SOLD} as sold FROM production_units ${activeOnly(req)} ORDER BY createdAt DESC, serial DESC`);
        res.json(rows.map(formatUnit));
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// Oy bo'yicha natija (completedAt bo'yicha): chiqarish, brak foizi, o'rtacha haqiqiy tannarx
app.get('/api/production/summary', authenticate, async (req, res) => {
    try {
        const month = req.query.month || new Date().toISOString().slice(0, 7);
        if (!/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ error: "Oy YYYY-MM ko'rinishida bo'lishi kerak" });
        const settings = await getSettingsObject();
        const units = await dbAll(
            "SELECT * FROM production_units WHERE cancelledAt IS NULL AND status != 'in_progress' AND substr(completedAt, 1, 7) = ?", [month]);
        const log = await dbAll(
            "SELECT * FROM production_stage_log WHERE unitId IN (SELECT id FROM production_units WHERE substr(completedAt, 1, 7) = ?)", [month]);
        const costs = units.map(u => ({ status: u.status, cost: actualCost(u, log.filter(l => l.unitId === u.id), settings) }));
        const done = costs.filter(c => c.status === 'done');
        const scrapped = costs.filter(c => c.status === 'scrapped');
        const total = (rows) => rows.reduce((sum, c) => sum + c.cost.total, 0);
        // Yaroqsiz donaga umumiy xarajat ulushi yozilmaydi, faqat unga ketgan material, mehnat va elektr
        const scrapLoss = scrapped.reduce((sum, c) => sum + c.cost.total - c.cost.overhead, 0);
        res.json({
            month, done: done.length, scrapped: scrapped.length,
            scrapRate: costs.length ? (scrapped.length / costs.length) * 100 : 0,
            avgHours: done.length ? done.reduce((sum, c) => sum + c.cost.hours, 0) / done.length : 0,
            avgCost: done.length ? total(done) / done.length : 0,
            scrapLoss,
            avgCostWithScrap: done.length ? (total(done) + scrapLoss) / done.length : 0
        });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// Oylar bo'yicha chiqarish va foyda, ishchi unumi, bosqichlar, brak sabablari. from/to - YYYY-MM.
// Tayyor/yaroqsiz dona yakunlangan oyiga, ishchi va brak yozuvlari qayd etilgan oyiga, sotuv faktura oyiga tushadi.
app.get('/api/production/report', authenticate, async (req, res) => {
    try {
        const { from, to } = req.query;
        const isMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m || '');
        if (!isMonth(from) || !isMonth(to)) return res.status(400).json({ error: "from va to YYYY-MM ko'rinishida bo'lishi kerak" });
        const index = (m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5)) - 1;
        const span = index(to) - index(from) + 1;
        if (span < 1 || span > 24) return res.status(400).json({ error: "Davr 1 oydan 24 oygacha bo'lsin" });
        const withCost = canSeeCost(req.user);
        const inRange = (date) => { const m = String(date || '').slice(0, 7); return m >= from && m <= to; };

        const [settings, units, log, invoices, claims] = await Promise.all([
            getSettingsObject(),
            dbAll('SELECT * FROM production_units WHERE cancelledAt IS NULL'),
            dbAll('SELECT * FROM production_stage_log ORDER BY createdAt, rowid'),
            dbAll('SELECT id, date, lines FROM invoices WHERE cancelledAt IS NULL'),
            dbAll('SELECT date, cost FROM warranty_claims WHERE cancelledAt IS NULL')
        ]);
        const unitById = new Map(units.map(u => [u.id, u]));
        const logByUnit = new Map(units.map(u => [u.id, []]));
        // Bekor qilingan dona yozuvlari xato kiritilgan deb hisoblanadi
        log.forEach(l => logByUnit.has(l.unitId) && logByUnit.get(l.unitId).push(l));
        const costOf = (u) => actualCost(u, logByUnit.get(u.id), settings);
        const percent = (part, whole) => (whole > 0 ? (part / whole) * 100 : null);

        const months = Array.from({ length: span }, (_, i) => {
            const n = index(from) + i;
            const month = `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;
            const at = (date) => String(date || '').slice(0, 7) === month;
            const finished = units.filter(u => at(u.completedAt));
            const done = finished.filter(u => u.status === 'done').map(costOf);
            const scrapped = finished.filter(u => u.status === 'scrapped').length;
            const monthClaims = claims.filter(c => at(c.date));
            const row = {
                month, done: done.length, scrapped, scrapRate: percent(scrapped, done.length + scrapped),
                avgHours: done.length ? done.reduce((s, c) => s + c.hours, 0) / done.length : null, claims: monthClaims.length
            };
            if (!withCost) return row;
            // Foyda faqat seriya raqamli donalar bo'yicha: QQSsiz sotuv narxi minus to'liq haqiqiy tannarx
            let sold = 0, revenue = 0, soldCost = 0;
            invoices.filter(i => at(i.date)).forEach(i => JSON.parse(i.lines || '[]').forEach(l => (l.unitIds || []).forEach(id => {
                if (!unitById.has(id)) return;
                sold += 1;
                revenue += Number(l.price) || 0;
                soldCost += costOf(unitById.get(id)).total;
            })));
            return {
                ...row, avgCost: done.length ? done.reduce((s, c) => s + c.total, 0) / done.length : null,
                sold, revenue, soldCost, profit: revenue - soldCost, claimCost: monthClaims.reduce((s, c) => s + (c.cost || 0), 0)
            };
        });

        const entries = log.filter(l => unitById.has(l.unitId) && inRange(l.createdAt));
        const normOf = (l) => PRODUCTION_STAGES[l.stage - 1].normHours;
        const moneyOf = (l) => (l.laborCost || 0) + (l.energyCost || 0);
        const group = (rows, keyOf) => {
            const map = new Map();
            rows.forEach(l => { const k = keyOf(l); map.has(k) ? map.get(k).push(l) : map.set(k, [l]); });
            return [...map.values()];
        };
        const totals = (rows) => {
            const passed = rows.filter(l => l.result === 'pass');
            const hours = rows.reduce((s, l) => s + (l.hours || 0), 0);
            const normHours = passed.reduce((s, l) => s + normOf(l), 0);
            return {
                passed: passed.length, rework: rows.filter(l => l.result === 'rework').length, scrap: rows.filter(l => l.result === 'scrap').length,
                hours: roundQty(hours), normHours: roundQty(normHours), productivity: percent(normHours, hours),
                defectRate: percent(rows.length - passed.length, rows.length)
            };
        };
        const workers = group(entries, l => l.employeeId).map(rows => ({
            name: rows[rows.length - 1].employeeName, ...totals(rows),
            ...(withCost && { laborCost: rows.reduce((s, l) => s + (l.laborCost || 0), 0) })
        })).sort((a, b) => b.normHours - a.normHours);
        const stages = PRODUCTION_STAGES.map(s => {
            const t = totals(entries.filter(l => l.stage === s.stage));
            return { stage: s.stage, name: s.name, normPerUnit: s.normHours, hoursPerUnit: t.passed ? t.hours / t.passed : null, ...t };
        });
        // Yo'qotish: brakka ketgan mehnat va elektr; yaroqsiz donada unga ketgan material va avvalgi bosqichlar ham
        const lossOf = (l) => {
            if (l.result !== 'scrap') return moneyOf(l);
            const unit = unitById.get(l.unitId);
            return moneyOf(l) + (unit.materialCost || 0) + logByUnit.get(unit.id).filter(x => x.result === 'pass').reduce((s, x) => s + moneyOf(x), 0);
        };
        const reasonKey = (text) => String(text || '').trim().toLowerCase().replace(/\s+/g, ' ');
        const defects = group(entries.filter(l => l.result !== 'pass'), l => `${l.stage}|${reasonKey(l.defectReason)}`).map(rows => ({
            stage: rows[0].stage, stageName: PRODUCTION_STAGES[rows[0].stage - 1].name, reason: rows[0].defectReason || '',
            rework: rows.filter(l => l.result === 'rework').length, scrap: rows.filter(l => l.result === 'scrap').length,
            hours: roundQty(rows.reduce((s, l) => s + (l.hours || 0), 0)),
            ...(withCost && { loss: rows.reduce((s, l) => s + lossOf(l), 0) })
        })).sort((a, b) => (b.rework + b.scrap) - (a.rework + a.scrap) || (b.loss || 0) - (a.loss || 0));

        res.json({ from, to, months, workers, stages, defects });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/production/units/:id', authenticate, async (req, res) => {
    try {
        const unit = await dbGet('SELECT * FROM production_units WHERE id = ? OR serial = ?', [req.params.id, req.params.id]);
        if (!unit) return res.status(404).json({ error: 'Unit not found' });
        const log = (await dbAll('SELECT * FROM production_stage_log WHERE unitId = ? ORDER BY createdAt, rowid', [unit.id]))
            .map(l => ({ ...l, tests: JSON.parse(l.tests || '[]') }));
        if (!canSeeCost(req.user)) {
            return res.json({ ...formatUnit(unit), log: log.map(({ laborCost, energyCost, ...entry }) => entry) });
        }
        const settings = await getSettingsObject();
        res.json({ ...formatUnit(unit), log, cost: { actual: actualCost(unit, log, settings), planned: await plannedCost(unit, settings) } });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// Dona kimga, qachon sotilgan va kafolati qachongacha. Sotilmagan bo'lsa null.
const addMonths = (date, months) => {
    const [y, m, d] = date.split('-').map(Number);
    const lastDay = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
    return new Date(Date.UTC(y, m - 1 + months, Math.min(d, lastDay))).toISOString().slice(0, 10);
};
const saleOfUnit = async (unit, settings) => {
    const invoice = await dbGet('SELECT number, date, clientId FROM invoices WHERE id = ? AND cancelledAt IS NULL', [unit.invoiceId || '']);
    if (!invoice) return null;
    const client = await dbGet('SELECT name, phone, address FROM clients WHERE id = ?', [invoice.clientId || '']);
    const soldAt = String(invoice.date).slice(0, 10);
    const warrantyMonths = unit.warrantyMonths || parseInt(settings.warrantyMonths, 10) || 12;
    return {
        soldAt, warrantyMonths, warrantyUntil: addMonths(soldAt, warrantyMonths), invoiceNumber: invoice.number,
        buyer: client ? client.name : '', buyerPhone: (client && client.phone) || '', buyerAddress: (client && client.address) || ''
    };
};

// Bayonnoma va pasport uchun. Tannarx yo'q - sotuvchi ham mijozga topshirish uchun ochadi.
app.get('/api/quality/:id', authenticate, async (req, res) => {
    try {
        const unit = await dbGet('SELECT * FROM production_units WHERE (id = ? OR serial = ?) AND cancelledAt IS NULL', [req.params.id, req.params.id]);
        if (!unit) return res.status(404).json({ error: 'Dona topilmadi' });
        const last = await dbGet("SELECT * FROM production_stage_log WHERE unitId = ? AND stage = ? AND result = 'pass'", [unit.id, PRODUCTION_STAGES.length]);
        if (unit.status !== 'done' || !last) return res.status(400).json({ error: `${unit.serial} hali sinovdan o'tmagan` });
        if (!last.tests) return res.status(400).json({ error: `${unit.serial} sinov natijalari kiritilmasdan yopilgan (sifat bo'limi qo'shilishidan oldin)` });
        const product = await dbGet('SELECT name FROM products WHERE id = ?', [unit.productId]);
        const settings = await getSettingsObject();
        res.json({
            serial: unit.serial, productName: product ? product.name : '', completedAt: unit.completedAt,
            tester: last.employeeName, note: last.note || '', tests: JSON.parse(last.tests),
            specs: settings.passportSpecs, warrantyMonths: settings.warrantyMonths, ...(await saleOfUnit(unit, settings))
        });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/production/units', authenticate, locked(async (req, res) => {
    try {
        const { recipeId, date, description } = req.body;
        const quantity = Number(req.body.quantity === undefined ? 1 : req.body.quantity);
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
            return res.status(400).json({ error: "Soni 1 dan 100 gacha butun son bo'lishi kerak" });
        }
        if (date && !/^\d{4}-\d{2}-\d{2}/.test(date)) return res.status(400).json({ error: "Sana noto'g'ri" });
        const recipe = await dbGet('SELECT * FROM production_recipes WHERE id = ? AND cancelledAt IS NULL', [recipeId]);
        if (!recipe) return res.status(400).json({ error: 'Retsept topilmadi' });
        const product = await dbGet('SELECT id FROM products WHERE id = ? AND cancelledAt IS NULL', [recipe.finishedProductId]);
        if (!product) return res.status(400).json({ error: 'Retseptdagi tayyor mahsulot topilmadi' });

        const materials = JSON.parse(recipe.materials || '[]').map(m => ({ productId: m.productId, quantity: Number(m.qtyPerUnit) }));
        if (materials.length === 0 || materials.some(m => !(m.quantity > 0))) {
            return res.status(400).json({ error: "Retseptda material normasi to'liq emas" });
        }
        let materialCost = 0;
        for (const m of materials) {
            const material = await dbGet('SELECT purchasePrice FROM products WHERE id = ? AND cancelledAt IS NULL', [m.productId]);
            materialCost += ((material && material.purchasePrice) || 0) * m.quantity;
        }

        const batch = materials.map(m => ({ ...m, quantity: roundQty(m.quantity * quantity) }));
        // Buyurtmadagi donalar o'z band materialini ishlatadi, undan ortig'i faqat bo'sh qoldiqdan ochiladi
        let reserved = null;
        if (respectsReserve(req.user)) {
            const plan = await materialPlan();
            const ordered = plan.toProduce.find(p => p.productId === product.id);
            const extra = quantity - Math.ceil(ordered ? ordered.quantity : 0);
            if (extra > 0) {
                const totals = new Map();
                materials.forEach(m => totals.set(m.productId, roundQty((totals.get(m.productId) || 0) + m.quantity * extra)));
                const names = new Map((await dbAll('SELECT id, name FROM products')).map(p => [p.id, p.name]));
                reserved = reserveError(plan, [...totals].map(([productId, q]) => ({ productId, name: names.get(productId), quantity: q })));
            }
        }
        const shortage = await takeStock(batch);
        if (!shortage && reserved) {
            await returnStock(batch);
            return res.status(400).json({ error: reserved });
        }
        if (shortage) return res.status(400).json({ error: shortage });

        const settings = await getSettingsObject();
        const createdAt = new Date().toISOString();
        const units = [];
        try {
            for (let i = 0; i < quantity; i++) {
                units.push(await insertUnit({
                    id: randomUUID(), productId: recipe.finishedProductId, recipeId: recipe.id, materials, materialCost,
                    description: description || '', date: date || createdAt, createdAt
                }, settings.serialPrefix || 'DR'));
            }
        } catch (err) {
            // Ochilmay qolgan donalarning materiali omborga qaytadi
            await returnStock(materials.map(m => ({ ...m, quantity: m.quantity * (quantity - units.length) })));
            throw err;
        }
        res.json(units);
    } catch (err) { res.status(500).json({ error: err.message }); }
}));

// Joriy bosqich natijasi. pass - keyingi bosqich ochiladi (oxirgisi bo'lsa dona omborga kiradi),
// rework - brak qayd etiladi, bosqich ochiq qoladi, scrap - dona yaroqsiz, materiali qaytmaydi.
app.post('/api/production/units/:id/stage', authenticate, async (req, res) => {
    try {
        const { result, employeeId, defectReason, note } = req.body;
        const stage = Number(req.body.stage);
        const hours = req.body.hours === undefined || req.body.hours === null || req.body.hours === '' ? NaN : Number(req.body.hours);
        if (!['pass', 'rework', 'scrap'].includes(result)) return res.status(400).json({ error: "Natija: pass, rework yoki scrap bo'lishi kerak" });
        // Soatsiz yozuv tannarxni kamaytirib ko'rsatadi, shuning uchun majburiy
        if (!Number.isFinite(hours) || hours < 0) return res.status(400).json({ error: 'Sarflangan soatni kiriting' });
        if (result !== 'pass' && !(defectReason || '').trim()) return res.status(400).json({ error: 'Brak sababini yozing' });
        const employee = await dbGet('SELECT * FROM employees WHERE id = ? AND cancelledAt IS NULL', [employeeId]);
        if (!employee) return res.status(400).json({ error: 'Bajaruvchi xodimni tanlang' });

        const unit = await dbGet('SELECT * FROM production_units WHERE id = ? AND cancelledAt IS NULL', [req.params.id]);
        if (!unit) return res.status(404).json({ error: 'Unit not found' });
        const isLast = unit.currentStage === PRODUCTION_STAGES.length;
        // Sinovdan o'tmagan dona yopilmaydi. Brak yoki yaroqsizda o'lchangan natijalar tarix uchun yoziladi.
        let tests = [];
        if (isLast && stage === unit.currentStage) {
            const evaluated = evaluateTests(req.body.tests);
            if (evaluated.error) return res.status(400).json({ error: evaluated.error });
            tests = evaluated.results;
            if (result === 'pass') {
                if (evaluated.missing.length) return res.status(400).json({ error: `Sinov natijasi kiritilmagan: ${evaluated.missing.join('; ')}` });
                if (tests.some(t => !t.passed)) return res.status(400).json({ error: `Sinovdan o'tmadi, dona yopilmaydi. ${failedText(tests)}` });
            }
        }
        const product = await dbGet('SELECT id FROM products WHERE id = ? AND cancelledAt IS NULL', [unit.productId]);
        if (result === 'pass' && isLast && !product) return res.status(400).json({ error: 'Tayyor mahsulot kartochkasi bekor qilingan' });

        // Shart so'rovning o'zida: bosqichni sakrab o'tib yoki ikki marta yopib bo'lmaydi
        const createdAt = new Date().toISOString();
        const finished = result === 'pass' && isLast;
        const settings = await getSettingsObject();
        const status = finished ? 'done' : (result === 'scrap' ? 'scrapped' : 'in_progress');
        const moved = await dbRun(
            `UPDATE production_units SET status = ?, currentStage = ?, completedAt = ?, overheadShare = ?
             WHERE id = ? AND status = 'in_progress' AND currentStage = ? AND cancelledAt IS NULL`,
            [status, result === 'pass' && !isLast ? stage + 1 : stage, status === 'in_progress' ? null : createdAt,
                status === 'in_progress' ? null : parseFloat(settings.unitOverhead) || 0, unit.id, stage]
        );
        if (moved.changes === 0) {
            return res.status(409).json({ error: unit.status === 'in_progress'
                ? `Hozir ${unit.currentStage}-bosqich ochiq, ${req.body.stage}-bosqichni yopib bo'lmaydi`
                : "Bu dona bo'yicha ish yakunlangan" });
        }

        const logEntry = { id: randomUUID(), unitId: unit.id, stage, result, employeeId: employee.id, employeeName: employee.name,
            hours, defectReason: result === 'pass' ? '' : defectReason.trim(), note: note || '', recordedBy: req.user.username || '', createdAt,
            laborCost: hours * hourlyRate(employee.salary, settings), energyCost: energyCostOf(stage, hours, settings),
            tests: tests.length ? JSON.stringify(tests) : null };
        await dbRun(
            `INSERT INTO production_stage_log (id, unitId, stage, result, employeeId, employeeName, hours, defectReason, note, recordedBy, createdAt, laborCost, energyCost, tests)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, Object.values(logEntry));
        if (!canSeeCost(req.user)) { delete logEntry.laborCost; delete logEntry.energyCost; }

        if (finished) {
            // Hisobotlar production_orders'dan o'qiydi - tayyor dona u yerda 1 donalik buyurtma bo'lib ko'rinadi
            const orderId = randomUUID();
            await dbRun(
                `INSERT INTO production_orders (id, finishedProductId, producedQuantity, materials, date, description, recipeId, productionCost, materialCostPerUnit, overheadCost, createdAt)
                 VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, 0, ?)`,
                [orderId, unit.productId, unit.materials, createdAt, `Seriya raqami: ${unit.serial}`, unit.recipeId || '', unit.materialCost, unit.materialCost, createdAt]
            );
            await dbRun('UPDATE production_units SET orderId = ? WHERE id = ?', [orderId, unit.id]);
            await receiveFinished(unit.productId, 1, unit.materialCost);
        }
        res.json({ ...formatUnit(await dbGet('SELECT * FROM production_units WHERE id = ?', [unit.id])), logEntry });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/production/units/:id', authenticate, requireRole('manager', 'admin'), async (req, res) => {
    try {
        const unit = await dbGet('SELECT * FROM production_units WHERE id = ?', [req.params.id]);
        if (!unit) return res.status(404).json({ error: 'Unit not found' });
        // Shart so'rovda: shu paytda yakunlangan dona bekor bo'lib, materiali ikki marta qaytib qolmasin
        const cancelled = await dbRun(
            "UPDATE production_units SET cancelledAt = ?, cancelledBy = ? WHERE id = ? AND status = ? AND status != 'done' AND cancelledAt IS NULL",
            [new Date().toISOString(), req.user.username || '', unit.id, unit.status]
        );
        if (cancelled.changes === 0 && !unit.cancelledAt) {
            return res.status(400).json({ error: "Tayyor dona ishlab chiqarish buyurtmalari ro'yxatidan bekor qilinadi" });
        }
        if (cancelled.changes > 0 && unit.status === 'in_progress') await returnStock(JSON.parse(unit.materials || '[]'));
        res.json({ message: 'Unit cancelled' });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== KAFOLAT ====================

const listClaims = async (where = '', params = []) => (await dbAll(
    `SELECT w.*, u.serial, p.name as productName FROM warranty_claims w
     JOIN production_units u ON u.id = w.unitId LEFT JOIN products p ON p.id = u.productId
     WHERE w.cancelledAt IS NULL ${where} ORDER BY w.date DESC, w.number DESC`, params))
    .map(({ transactionId, ...w }) => ({ ...w, parts: JSON.parse(w.parts || '[]'), covered: w.date <= w.warrantyUntil }));

app.get('/api/warranty', authenticate, async (req, res) => {
    try { res.json(await listClaims()); }
    catch (err) { res.status(500).json({ error: err.message }); }
});

// { unit, sale } yoki { status, error }
const findSoldUnit = async (serial) => {
    const unit = await dbGet('SELECT * FROM production_units WHERE serial = ? COLLATE NOCASE AND cancelledAt IS NULL', [String(serial || '').trim()]);
    if (!unit) return { status: 404, error: 'Bunday seriya raqamli dona topilmadi' };
    const sale = await saleOfUnit(unit, await getSettingsObject());
    return sale ? { unit, sale } : { status: 400, error: `${unit.serial} hali sotilmagan` };
};

app.get('/api/warranty/unit/:serial', authenticate, async (req, res) => {
    try {
        const found = await findSoldUnit(req.params.serial);
        if (found.error) return res.status(found.status).json({ error: found.error });
        const { unit, sale } = found;
        const product = await dbGet('SELECT name FROM products WHERE id = ?', [unit.productId]);
        res.json({ serial: unit.serial, productName: product ? product.name : '', completedAt: unit.completedAt, ...sale, claims: await listClaims('AND w.unitId = ?', [unit.id]) });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/warranty', authenticate, locked(async (req, res) => {
    const complaint = String(req.body.complaint || '').trim();
    const date = String(req.body.date || '');
    if (!complaint) return res.status(400).json({ error: 'Nosozlikni yozing' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) return res.status(400).json({ error: "Murojaat sanasini kiriting" });
    const found = await findSoldUnit(req.body.serial);
    if (found.error) return res.status(found.status).json({ error: found.error });
    const { unit, sale } = found;
    if (date < sale.soldAt) return res.status(400).json({ error: `Murojaat sanasi sotilgan kundan (${sale.soldAt}) oldin bo'lmaydi` });
    const open = await dbGet("SELECT number FROM warranty_claims WHERE unitId = ? AND status = 'open' AND cancelledAt IS NULL", [unit.id]);
    if (open) return res.status(400).json({ error: `${unit.serial} bo'yicha ochiq murojaat bor: ${open.number}` });
    const id = randomUUID();
    await dbRun(
        `INSERT INTO warranty_claims (id, number, unitId, clientName, phone, soldAt, warrantyUntil, date, complaint, status, createdBy, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
        [id, await nextNumber('warranty_claims', 'KF', date), unit.id, sale.buyer, String(req.body.phone || '').trim() || sale.buyerPhone,
            sale.soldAt, sale.warrantyUntil, date, complaint, req.user.username || '', new Date().toISOString()]
    );
    res.json((await listClaims('AND w.id = ?', [id]))[0]);
}));

const recordMovement = (productId, type, quantity, description) => {
    const now = new Date().toISOString();
    return dbRun('INSERT INTO inventory_movements (id, productId, type, quantity, newStock, date, description, createdAt) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)',
        [randomUUID(), productId, type, quantity, now, description, now]);
};

// result: free - kafolat bo'yicha bepul, paid - pullik ta'mir, rejected - rad etildi.
// Almashtirilgan qismlar ombordan chiqadi, tannarxi davr xarajatiga yoziladi.
app.post('/api/warranty/:id/close', authenticate, locked(async (req, res) => {
    const { result } = req.body;
    const resolution = String(req.body.resolution || '').trim();
    if (!['free', 'paid', 'rejected'].includes(result)) return res.status(400).json({ error: "Natija: free, paid yoki rejected bo'lishi kerak" });
    if (!resolution) return res.status(400).json({ error: 'Nima qilinganini yozing' });
    const [claim] = await listClaims('AND w.id = ?', [req.params.id]);
    if (!claim) return res.status(404).json({ error: 'Murojaat topilmadi' });
    if (claim.status !== 'open') return res.status(400).json({ error: `${claim.number} allaqachon yopilgan` });
    if (result === 'free' && !claim.covered && !canSetPrice(req.user)) {
        return res.status(400).json({ error: `Kafolat ${claim.warrantyUntil} da tugagan. Bepul ta'mirga faqat rahbar ruxsat beradi` });
    }

    const input = req.body.parts === undefined ? [] : req.body.parts;
    if (!Array.isArray(input)) return res.status(400).json({ error: "parts ro'yxat bo'lsin" });
    if (result === 'rejected' && input.length) return res.status(400).json({ error: 'Rad etilgan murojaatga qism yozilmaydi' });
    const parts = new Map();
    for (const item of input) {
        const quantity = Number(item && item.quantity);
        const product = await dbGet('SELECT id, name, unit, purchasePrice FROM products WHERE id = ? AND cancelledAt IS NULL', [(item && item.productId) || '']);
        if (!product) return res.status(400).json({ error: 'Almashtirilgan qismni tanlang' });
        if (!Number.isFinite(quantity) || roundQty(quantity) <= 0) return res.status(400).json({ error: `"${product.name}": miqdor musbat bo'lsin` });
        const same = parts.get(product.id);
        parts.set(product.id, {
            productId: product.id, name: product.name, unit: product.unit || '', purchasePrice: product.purchasePrice || 0,
            quantity: roundQty(quantity + (same ? same.quantity : 0))
        });
    }
    const list = [...parts.values()];
    if (list.length && respectsReserve(req.user)) {
        const plan = await materialPlan();
        // Omborda umuman yetmasa, buni takeStock aniqroq aytadi
        const error = reserveError(plan, list.filter(p => (plan.reserved.get(p.productId) || 0) > 0));
        if (error) return res.status(400).json({ error });
    }
    const shortage = await takeStock(list);
    if (shortage) return res.status(400).json({ error: shortage });

    const note = `Kafolat ${claim.number}, ${claim.serial}`;
    const cost = list.reduce((sum, p) => sum + p.quantity * p.purchasePrice, 0);
    const transaction = cost > 0 ? await insertTransaction({
        date: new Date().toISOString(), type: 'expense', category: 'warranty', description: `${note}: almashtirilgan qismlar`, amount: cost,
        debitAccount: '9030', creditAccount: '2710'
    }) : null;
    for (const p of list) await recordMovement(p.productId, 'out', -p.quantity, note);
    await dbRun(
        `UPDATE warranty_claims SET status = 'closed', result = ?, resolution = ?, parts = ?, cost = ?, transactionId = ?, closedAt = ?, closedBy = ? WHERE id = ?`,
        [result, resolution, JSON.stringify(list), cost, transaction ? transaction.id : '', new Date().toISOString(), req.user.username || '', claim.id]
    );
    res.json((await listClaims('AND w.id = ?', [claim.id]))[0]);
}));

app.delete('/api/warranty/:id', authenticate, requireRole('manager', 'admin'), locked(async (req, res) => {
    const claim = await dbGet('SELECT * FROM warranty_claims WHERE id = ?', [req.params.id]);
    if (!claim) return res.status(404).json({ error: 'Murojaat topilmadi' });
    if (await cancelRecord('warranty_claims', claim.id, req.user) === 'cancelled') {
        const parts = JSON.parse(claim.parts || '[]');
        await returnStock(parts);
        for (const p of parts) await recordMovement(p.productId, 'in', p.quantity, `Kafolat ${claim.number} bekor qilindi`);
        if (claim.transactionId) await cancelRecord('transactions', claim.transactionId, req.user);
    }
    res.json({ message: 'Claim cancelled', number: claim.number });
}));

// ==================== EMPLOYEES ====================

app.get('/api/employees', authenticate, async (req, res) => {
    try { res.json(await dbAll(`SELECT * FROM employees ${activeOnly(req)} ORDER BY name`)); }
    catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/employees', authenticate, async (req, res) => {
    try {
        const { name, position, salary, taxRate } = req.body;
        if (!name) return res.status(400).json({ error: 'name is required' });
        const id = randomUUID();
        const createdAt = new Date().toISOString();
        const settings = await getSettingsObject();
        const resolvedTaxRate = taxRate !== undefined && taxRate !== '' ? taxRate : parseFloat(settings.taxNDFL);
        await dbRun('INSERT INTO employees (id, name, position, salary, taxRate, createdAt) VALUES (?, ?, ?, ?, ?, ?)',
            [id, name, position || '', salary || 0, resolvedTaxRate, createdAt]);
        res.json({ id, name, position, salary, taxRate: resolvedTaxRate, createdAt });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/employees/:id', authenticate, async (req, res) => {
    try {
        const { name, position, salary, taxRate } = req.body;
        if (!name) return res.status(400).json({ error: 'name is required' });
        await dbRun('UPDATE employees SET name = ?, position = ?, salary = ?, taxRate = ? WHERE id = ?',
            [name, position || '', salary || 0, taxRate || 0, req.params.id]);
        res.json({ id: req.params.id, name, position, salary, taxRate });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/employees/:id', authenticate, requireRole('manager', 'admin'), cancelHandler('employees', 'Employee'));

// ==================== PAYROLL ====================

app.get('/api/payroll', authenticate, async (req, res) => {
    try { res.json(await dbAll(`SELECT * FROM payroll_records ${activeOnly(req)} ORDER BY date DESC`)); }
    catch (err) { res.status(500).json({ error: err.message }); }
});

// Splits JShDS (withheld from the employee) from ISHV/social tax (paid by the employer on
// top of gross salary) and books them as two separate expense transactions - mirrors the
// previous handleAddPayrollRecord logic in js/app.js.
app.post('/api/payroll', authenticate, async (req, res) => {
    try {
        const { employeeId, period, bonus, deductions } = req.body;
        if (!employeeId || !period) return res.status(400).json({ error: 'employeeId and period are required' });

        const employee = await dbGet('SELECT * FROM employees WHERE id = ? AND cancelledAt IS NULL', [employeeId]);
        if (!employee) return res.status(404).json({ error: 'Employee not found' });

        const settings = await getSettingsObject();
        const gross = (parseFloat(employee.salary) || 0) + (parseFloat(bonus) || 0);
        const ndflRate = parseFloat(employee.taxRate) || 0;
        const tax = gross * (ndflRate / 100);
        const socialTaxRate = parseFloat(settings.taxSSV) || 0;
        const socialTax = gross * (socialTaxRate / 100);
        const ded = parseFloat(deductions) || 0;
        const net = Math.max(0, gross - tax - ded);

        const id = randomUUID();
        const date = new Date().toISOString();
        await dbRun(
            `INSERT INTO payroll_records (id, employeeId, period, gross, tax, socialTax, deductions, net, date, createdAt)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, employeeId, period, gross, tax, socialTax, ded, net, date, date]
        );

        const salaryTx = await insertTransaction({
            date, type: 'expense', category: 'salaries',
            description: `Ish haqi (netto): ${employee.name} (${period})`, amount: net, payrollRecordId: id
        });

        let socialTaxTx = null;
        if (socialTax > 0) {
            socialTaxTx = await insertTransaction({
                date, type: 'expense', category: 'social_tax',
                description: `Ijtimoiy soliq - ISHV (${socialTaxRate}%): ${employee.name} (${period})`, amount: socialTax, payrollRecordId: id
            });
        }

        res.json({ id, employeeId, period, gross, tax, socialTax, deductions: ded, net, date, salaryTx, socialTaxTx });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/payroll/:id', authenticate, async (req, res) => {
    try {
        const outcome = await cancelRecord('payroll_records', req.params.id, req.user);
        if (outcome === 'missing') return res.status(404).json({ error: 'Payroll record not found' });
        await dbRun('UPDATE transactions SET cancelledAt = ?, cancelledBy = ? WHERE payrollRecordId = ? AND cancelledAt IS NULL',
            [new Date().toISOString(), req.user.username || '', req.params.id]);
        res.json({ message: 'Payroll record cancelled' });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== SETTINGS ====================

app.get('/api/settings', authenticate, async (req, res) => {
    try { res.json(await getSettingsObject()); }
    catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/settings', authenticate, requireRole('admin'), async (req, res) => {
    try {
        const entries = Object.entries(req.body || {});
        for (const [key, value] of entries) {
            await dbRun('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, String(value)]);
        }
        res.json(await getSettingsObject());
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== COMPANY INFO (Hujjatlar uchun rekvizitlar) ====================
// Korxona rekvizitlari ham `settings` jadvalida saqlanadi (bir xil global-konfiguratsiya jadvali)

app.get('/api/company-info', authenticate, async (req, res) => {
    try {
        const rows = await dbAll('SELECT key, value FROM settings WHERE key IN (' + COMPANY_INFO_KEYS.map(() => '?').join(',') + ')', COMPANY_INFO_KEYS);
        const info = { ...DEFAULT_COMPANY_INFO };
        rows.forEach(r => { info[r.key] = r.value; });
        res.json(info);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/company-info', authenticate, async (req, res) => {
    try {
        for (const key of COMPANY_INFO_KEYS) {
            if (req.body[key] !== undefined) {
                await dbRun('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, String(req.body[key])]);
            }
        }
        const rows = await dbAll('SELECT key, value FROM settings WHERE key IN (' + COMPANY_INFO_KEYS.map(() => '?').join(',') + ')', COMPANY_INFO_KEYS);
        const info = { ...DEFAULT_COMPANY_INFO };
        rows.forEach(r => { info[r.key] = r.value; });
        res.json(info);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== DOCUMENTS (shartnoma, akt, ishonchnoma, kassa order) ====================

app.get('/api/documents', authenticate, async (req, res) => {
    try {
        // Matn (html) ro'yxatga kerak emas va katta: u hujjat ochilganda /documents/:id dan olinadi
        const rows = await dbAll(`SELECT * FROM (SELECT * FROM documents ${activeOnly(req)}) WHERE ${rowScope(req, 'documents')} ORDER BY createdAt DESC`);
        res.json(rows.map(({ html, ...row }) => row));
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/documents/:id', authenticate, async (req, res) => {
    try {
        const row = await dbGet(`SELECT * FROM documents WHERE id = ? AND ${rowScope(req, 'documents')}`, [req.params.id]);
        if (!row) return res.status(404).json({ error: 'Document not found' });
        res.json(row);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/documents', authenticate, async (req, res) => {
    try {
        const { type, number, date, clientId, supplierId, html, meta } = req.body;
        if (!type || !html) return res.status(400).json({ error: 'type and html are required' });
        const id = randomUUID();
        const createdAt = new Date().toISOString();
        const metaStr = meta && typeof meta === 'object' ? JSON.stringify(meta) : (meta || '');
        await dbRun('INSERT INTO documents (id, type, number, date, clientId, supplierId, status, html, meta, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [id, type, number || '', date || createdAt, clientId || '', supplierId || '', 'created', html, metaStr, createdAt]);
        res.json({ id, type, number, date, clientId, supplierId, status: 'created', html, meta: metaStr, createdAt });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

const DOCUMENT_STATUSES = ['created', 'sent', 'signed', 'rejected'];

app.put('/api/documents/:id/status', authenticate, async (req, res) => {
    try {
        const { status } = req.body;
        if (!DOCUMENT_STATUSES.includes(status)) {
            return res.status(400).json({ error: `status quyidagilardan biri bo'lishi kerak: ${DOCUMENT_STATUSES.join(', ')}` });
        }
        const updated = await dbRun(`UPDATE documents SET status = ? WHERE id = ? AND ${rowScope(req, 'documents')}`, [status, req.params.id]);
        if (updated.changes === 0) return res.status(404).json({ error: 'Document not found' });
        res.json({ id: req.params.id, status });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/documents/:id', authenticate, cancelHandler('documents', 'Document'));

// ==================== CHART OF ACCOUNTS (Schyotlar rejasi) ====================

app.get('/api/chart-of-accounts', authenticate, (req, res) => {
    res.json(Object.entries(CHART_OF_ACCOUNTS).map(([code, v]) => ({ code, ...v })));
});

// ==================== STATISTICS ====================

app.get('/api/statistics', authenticate, async (req, res) => {
    try {
        const sums = await dbAll('SELECT type, SUM(COALESCE(amount_base, amount)) as total FROM transactions WHERE cancelledAt IS NULL GROUP BY type');
        const settings = await getSettingsObject();

        const totalOf = (type) => (sums.find(s => s.type === type) || {}).total || 0;
        const totalIncome = totalOf('income');
        const totalExpense = totalOf('expense');
        const grossProfit = totalIncome - totalExpense;

        const isSimplified = settings.taxRegime === 'soddalashtirilgan';
        const totalTax = isSimplified
            ? totalIncome * ((parseFloat(settings.taxTurnover) || 0) / 100)
            : (grossProfit > 0 ? grossProfit * ((parseFloat(settings.taxIncome) || 0) / 100) : 0);

        res.json({ totalIncome, totalExpense, totalTax, netProfit: grossProfit - totalTax });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== ACTIVITY LOG (Sayt harakatlari tarixi) ====================

app.get('/api/activity-log', authenticate, async (req, res) => {
    try {
        const limit = Math.min(parseInt(req.query.limit, 10) || 200, 500);
        const rows = await dbAll('SELECT * FROM activity_log ORDER BY createdAt DESC LIMIT ?', [limit]);
        res.json(rows);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== BACKUP & RESTORE ====================
// Zaxira - jadvallarning to'liq nusxasi (bekor qilinganlari bilan). Tiklash yozuvlarni qayta "sotmaydi"
// yoki "ishlab chiqarmaydi": qatorlar o'z ID'si bilan qanday bo'lsa shunday qaytadi.

// Fayldagi nom -> jadval. Eski (2026-12 gacha) zaxira fayllari ham shu nomlarni ishlatadi.
const BACKUP_TABLES = {
    clients: 'clients', suppliers: 'suppliers', products: 'products', employees: 'employees', salesOrders: 'sales_orders',
    transactions: 'transactions', invoices: 'invoices', payrollRecords: 'payroll_records',
    productionRecipes: 'production_recipes', productionOrders: 'production_orders',
    productionUnits: 'production_units', productionStageLog: 'production_stage_log', warrantyClaims: 'warranty_claims',
    inventoryMovements: 'inventory_movements', documents: 'documents',
    currencies: 'currencies', exchangeRates: 'exchange_rates'
};
const UNIQUE_COLUMNS = { invoices: 'number', sales_orders: 'number', production_units: 'serial', warranty_claims: 'number' };

app.get('/api/backup', authenticate, async (req, res) => {
    try {
        const data = { version: 2, exportedAt: new Date().toISOString() };
        for (const [key, table] of Object.entries(BACKUP_TABLES)) data[key] = await dbAll(`SELECT * FROM ${table}`);
        data.settings = {};
        (await dbAll('SELECT key, value FROM settings')).forEach(r => { data.settings[r.key] = r.value; });
        res.json(data);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

const normalizeBackupRow = (table, source, now) => {
    const row = { ...source };
    if (table === 'currencies') return row;
    if (table === 'exchange_rates') { delete row.id; return row; }
    row.id = String(row.id || randomUUID());
    row.createdAt = row.createdAt || now;
    if ('date' in row || ['transactions', 'invoices', 'production_orders'].includes(table)) row.date = row.date || row.createdAt;
    if (table === 'invoices' && row.lines === undefined) row.lines = row.lineItems || [];
    if (table === 'transactions' && !row.debitAccount) Object.assign(row, resolveAccounts(row.type, row.category));
    if (table === 'products') row.stock = row.stock || 0;
    return row;
};

app.post('/api/backup/restore', authenticate, requireRole('admin'), async (req, res) => {
    const data = req.body || {};
    const keys = Object.keys(BACKUP_TABLES).filter(k => Array.isArray(data[k]));
    if (!keys.some(k => data[k].length > 0 && CANCELLABLE_TABLES.includes(BACKUP_TABLES[k]))) {
        return res.status(400).json({ error: 'Bu fayl zaxira nusxaga o\'xshamaydi' });
    }

    // Alohida ulanish: tranzaksiyaga boshqa foydalanuvchilarning parallel so'rovlari aralashmaydi
    const conn = new sqlite3.Database(DB_FILE);
    conn.configure('busyTimeout', 10000);
    const run = (sql, params = []) => new Promise((resolve, reject) => conn.run(sql, params, (err) => (err ? reject(err) : resolve())));
    const all = (sql) => new Promise((resolve, reject) => conn.all(sql, (err, rows) => (err ? reject(err) : resolve(rows))));
    try {
        await run('BEGIN IMMEDIATE');
        try {
            const now = new Date().toISOString();
            const restored = {};
            // Faylda yo'q joriy yozuvlar o'chirilmaydi, bekor qilinadi
            for (const table of CANCELLABLE_TABLES) {
                await run(`UPDATE ${table} SET cancelledAt = ?, cancelledBy = ? WHERE cancelledAt IS NULL`, [now, req.user.username || '']);
            }
            for (const key of keys) {
                const table = BACKUP_TABLES[key];
                const columns = (await all(`PRAGMA table_info(${table})`)).map(c => c.name);
                const pk = table === 'currencies' ? 'code' : 'id';
                if (table === 'exchange_rates' && data[key].length) await run('DELETE FROM exchange_rates');
                for (const source of data[key]) {
                    const row = normalizeBackupRow(table, source, now);
                    // Faylda bo'lmagan ustunlar ham tozalanadi, xususan cancelledAt
                    const used = columns.filter(c => c in row || c === 'cancelledAt' || c === 'cancelledBy');
                    const values = used.map(c => {
                        const v = row[c] === undefined ? null : row[c];
                        return v !== null && typeof v === 'object' ? JSON.stringify(v) : v;
                    });
                    const unique = UNIQUE_COLUMNS[table];
                    if (unique && row[unique]) {
                        // Shu raqamli boshqa yozuv (endi bekor qilingan) raqamni band qilib turmasin
                        await run(`UPDATE ${table} SET ${unique} = ${unique} || ' (bekor ' || substr(id, 1, 8) || ')' WHERE ${unique} = ? AND id != ?`, [row[unique], row.id]);
                    }
                    const updates = used.filter(c => c !== pk).map(c => `"${c}" = excluded."${c}"`).join(', ');
                    const conflict = table === 'exchange_rates' ? '' : ` ON CONFLICT("${pk}") DO UPDATE SET ${updates}`;
                    await run(`INSERT INTO ${table} (${used.map(c => `"${c}"`).join(', ')}) VALUES (${used.map(() => '?').join(', ')})${conflict}`, values);
                }
                restored[key] = data[key].length;
            }
            for (const [key, value] of Object.entries({ ...(data.settings || {}), ...(data.companyInfo || {}) })) {
                if (value === null || typeof value === 'object') continue;
                await run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, String(value)]);
            }
            await run('COMMIT');
            res.json({ message: 'Restored', restored });
        } catch (err) {
            await run('ROLLBACK');
            throw err;
        }
    } catch (err) {
        res.status(400).json({ error: `Tiklab bo'lmadi, hech narsa o'zgarmadi: ${err.message}` });
    } finally {
        conn.close();
    }
});

// ==================== ERROR HANDLING ====================

app.use((req, res) => {
    res.status(404).json({ error: 'Endpoint not found' });
});

app.use((err, req, res, next) => {
    console.error('Server error:', err);
    res.status(500).json({ error: 'Internal server error' });
});

// ==================== KUNLIK ZAXIRA ====================
// Har kuni bazaning to'liq nusxasi olinadi, oxirgi 30 tasi saqlanadi. Tiklash: SERVER_README.md

const BACKUP_DIR = path.resolve(process.env.BACKUP_DIR || path.join(DATA_DIR, 'backups'));
const BACKUP_KEEP = 30;

const runDailyBackup = async () => {
    const d = new Date();
    const day = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');
    const target = path.join(BACKUP_DIR, `accounting-${day}.db`);
    if (fs.existsSync(target)) return;
    fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
    // Chala nusxa tayyor zaxira bo'lib ko'rinmasin: avval vaqtinchalik nomga yoziladi
    const temp = `${target}.tmp`;
    fs.rmSync(temp, { force: true });
    await dbRun('VACUUM INTO ?', [temp]);
    fs.renameSync(temp, target);
    const files = fs.readdirSync(BACKUP_DIR).filter(f => /^accounting-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
    files.slice(0, -BACKUP_KEEP).forEach(f => fs.unlinkSync(path.join(BACKUP_DIR, f)));
    console.log(`Kunlik zaxira olindi: ${target}`);
};
const backupQuietly = () => runDailyBackup().catch(err => console.error('ZAXIRA OLINMADI:', err.message));
setTimeout(backupQuietly, 5000).unref();
setInterval(backupQuietly, 60 * 60 * 1000).unref();

// ==================== START SERVER ====================

// HTTPS_KEY va HTTPS_CERT berilsa, server proksisiz o'zi HTTPS beradi (korxona ichki tarmog'i, domen yo'q joy)
const useHttps = Boolean(process.env.HTTPS_KEY && process.env.HTTPS_CERT);
const server = useHttps
    ? https.createServer({ key: fs.readFileSync(process.env.HTTPS_KEY), cert: fs.readFileSync(process.env.HTTPS_CERT) }, app)
    : http.createServer(app);

// Brauzerga faqat kompyuter nomi yozilsa ham dastur ochilsin. Bu port band bo'lsa, asosiy server baribir ishlaydi.
if (useHttps && process.env.HTTP_REDIRECT_PORT) {
    http.createServer((req, res) => {
        const [, host] = /^([a-z0-9.-]+)(:\d+)?$/i.exec(req.headers.host || '') || [];
        if (!host) return res.writeHead(400).end();
        res.writeHead(302, { Location: `https://${host}:${PORT}/` }).end();
    }).on('error', err => console.warn(`${process.env.HTTP_REDIRECT_PORT}-port ochilmadi: ${err.message}`)).listen(process.env.HTTP_REDIRECT_PORT);
}

// Shu kompyuterdagi Cloudflare Tunnel uchun: tashqaridan ko'rinmaydi, shifrlashni Cloudflare bajaradi
if (process.env.LOCAL_HTTP_PORT) {
    http.createServer(app).on('error', err => console.warn(`${process.env.LOCAL_HTTP_PORT}-port ochilmadi: ${err.message}`))
        .listen(process.env.LOCAL_HTTP_PORT, '127.0.0.1');
}

server.listen(PORT, () => {
    console.log(`\n📊 Accounting Server running on ${useHttps ? 'https' : 'http'}://localhost:${PORT}`);
    console.log(`\n📚 API: /api/auth, /api/clients, /api/suppliers, /api/products, /api/inventory-movements,`);
    console.log(`  /api/transactions, /api/invoices, /api/production/recipes, /api/production/orders,`);
    console.log(`  /api/employees, /api/payroll, /api/settings, /api/statistics, /api/currencies, /api/exchange-rates\n`);
});
