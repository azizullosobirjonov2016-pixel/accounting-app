# 📊 Task Status Overview

## Holat Xulosa (Summary)

| Task | Nomi | Status | Priority | Tugallash % |
|------|------|--------|----------|------------|
| TASK-1 | Database Schema | ✅ Tugallandi | 🔴 HIGH | 100% |
| TASK-2 | API Endpoints | ✅ Tugallandi | 🔴 HIGH | 100% |
| TASK-3 | api-client.js | ✅ Tugallandi | 🔴 HIGH | 100% |
| TASK-4 | app.js Server Mode | ✅ Tugallandi | 🔴 HIGH | 100% |
| TASK-5 | Password Encryption | ✅ Tugallandi | 🟡 MEDIUM | 100% |
| TASK-6 | Error Handling | 🟡 Chala | 🟡 MEDIUM | 70% |
| TASK-7 | RBAC | ✅ Tugallandi | 🟡 MEDIUM | 100% |
| TASK-8 | .env Config | ✅ Tugallandi | 🟡 MEDIUM | 100% |
| TASK-9 | Settings UI | ✅ Tugallandi | 🟡 MEDIUM | 90% |
| TASK-10 | Unit Tests | ✅ Tugallandi | 🟢 LOW | 100% |
| TASK-11 | Reporting | 🔴 Boshlanmagan | 🟢 LOW | 0% |
| TASK-12 | WebSocket | 🔴 Boshlanmagan | 🟢 LOW | 0% |
| TASK-13 | Mobile UI | 🟡 Chala | 🟢 LOW | 70% |
| TASK-14 | Docker | ⚪ Kerak emas (server Windows kompyuterda) | 🟢 LOW | - |
| TASK-15 | Deployment | 🟡 Windows'da sinash qoldi | 🟢 LOW | 80% |

---

## 🎯 Tavsiy Ishlash Davomi (Recommended Sequence)

### 1️⃣ Phase: Core Backend Completion (1-2 soat)
```
→ TASK-1: Database Schema tugallash
→ TASK-2: API Endpoints yozish  
→ TASK-8: .env file sozlash
```
**Natijaviy**: Server ishga tushadi va API bilan ishlaydi

### 2️⃣ Phase: Frontend Integration (1 soat)
```
→ TASK-3: api-client.js tugallash
→ TASK-4: app.js server mode'ga o'tkazish
→ TASK-9: Settings UI qo'shish
```
**Natijaviy**: Frontend server bilan integrated ishlaydi

### 3️⃣ Phase: Security & Validation (30 minut)
```
→ TASK-5: Password encryption
→ TASK-6: Error handling
→ TASK-7: RBAC
```
**Natijaviy**: System secure va production-ready

### 4️⃣ Phase: Testing & Deployment (1-2 soat)
```
→ TASK-10: Unit tests
→ TASK-14: Docker
→ TASK-15: Deployment guide
```
**Natijaviy**: Production'ga deploy qilishga tayyar

### 5️⃣ Phase: Advanced Features (Keyingi vaqt)
```
→ TASK-11: Advanced reporting
→ TASK-12: WebSocket real-time
→ TASK-13: Mobile UI optimization
```

---

## 🚀 Per AI Agent Instructions

### Har bir task'ni shunday amalga oshiring:

1. **UNDERSTAND** - TASKS.md-dan task tavsifini o'qing
2. **PLAN** - Kerakli fayl va o'zgarishlarni aniqlang
3. **IMPLEMENT** - Code yozing yoki tayyorlangan template'dan foydalaning
4. **TEST** - O'zgarishlari test qiling (agar mumkin bo'lsa)
5. **REPORT** - Natijani va o'zgarishlarni tavsiflab bergan

### Code Style

- **Language**: JavaScript (Vanilla)
- **Naming**: camelCase (variables, functions)
- **Formatting**: 2-space indentation
- **Comments**: O'zbekcha va Englishcha
- **Error handling**: Try-catch + meaningful messages

### Database Connection

```javascript
// SQLite connection patterns
const sqlite3 = require('sqlite3').verbose();
const db = new sqlite3.Database('./accounting.db');

// Query execution
db.run("INSERT INTO users ...", [params], function(err) {
  if (err) console.error(err);
});

db.all("SELECT * FROM users", [], (err, rows) => {
  if (err) console.error(err);
});
```

### API Response Format

```javascript
// Success
res.json({
  success: true,
  data: { /* result */ }
})

// Error
res.status(400).json({
  success: false,
  error: "Error message"
})
```

### JWT Token Handling

```javascript
// Header uchun
Authorization: Bearer <token>

// Verification
const token = req.headers.authorization?.split(' ')[1];
const decoded = jwt.verify(token, JWT_SECRET);
```

---

## 📂 Fayl Struktуrasi

```
accounting-app/
├── server.js              ← Main server file (TASKS-1,2 uchun)
├── package.json           ← Dependencies (TASK-8)
├── .env                   ← Config file (TASK-8 - Create)
├── test.js                ← Tests (TASK-10 - Create)
├── Dockerfile             ← Container (TASK-14 - Create)
├── docker-compose.yml     ← Compose (TASK-14 - Create)
│
├── js/
│   ├── app.js            ← Main app (TASK-4 uchun)
│   ├── api-client.js     ← API client (TASK-3 uchun)
│   └── storage.js        ← LocalStorage manager
│
├── css/
│   └── styles.css        ← Styles
│
├── ishlar/               ← Tasks folder
│   ├── TASKS.md          ← This file
│   └── STATUS.md         ← Status overview
│
└── index.html            ← Main UI
```

---

## 🔧 Quick Commands

```bash
# Start server (development)
npm run dev

# Start server (production)
npm start

# Run tests
npm test

# Check status
curl http://localhost:5000

# Login
curl -X POST http://localhost:5000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"admin123"}'
```

---

## ⚠️ Important Notes

1. **SQLite Path**: `./accounting.db` - server.js bilan bir katalogda
2. **JWT Secret**: Production'da environment'dan o'qing
3. **CORS**: Frontend va backend boshqa port'da bo'lsa, CORS sozlang
4. **Password Hashing**: Hech qachon plain-text password saqlamang
5. **Error Logs**: Console va file'ga log qilish implement qiling

---

## 🔄 2026-08-05 yangilanishi: to'liq dinamik (SQLite) rejimga o'tildi

Loyiha localStorage'dan butunlay voz kechib, faqat serverga (Express + SQLite) tayanadigan qilib qayta qurildi:
- `server.js`: barcha entity uchun to'liq CRUD (suppliers, invoices+QQS, production, inventory-movements, settings, company-info, documents), bootstrap-admin, `crypto.randomUUID()` ID'lar
- `js/api-client.js`: `js/storage.js`dagi barcha metodlarga mos keluvchi to'liq client
- `js/app.js`: 3000+ qatorning deyarli barchasi asinxron `api.*` chaqiruvlariga o'tkazildi, `js/storage.js` butunlay o'chirildi
- Ko'p-foydalanuvchili (bir vaqtda ikki sessiya bir xil ma'lumotni ko'radi) Playwright orqali tasdiqlandi
- Zaxira olish/qaytarish (backup/restore) ID moslashtirish bilan qayta yozildi

## 🔄 2026-12-23 yangilanishi: ombor va o'chirish qoidalari

- Yozuvlar bazadan o'chirilmaydi: `DELETE` endpointlari `cancelledAt`/`cancelledBy` belgisini qo'yadi, ro'yxat va statistika ularni ko'rsatmaydi (`?includeCancelled=true` bilan ko'rish mumkin)
- Faktura bekor qilinganda ombor qoldig'i qaytadi, daromad va COGS provodkalari ham bekor bo'ladi
- Kasr miqdorlar (2.6 t) butunligicha saqlanadi
- Qoldiqdan ortiq chiqim va sotilib ketgan mahsulotning ishlab chiqarish buyurtmasini bekor qilish 400 xato qaytaradi

## 🔄 2026-12-23: seriya raqami va 8 bosqichli ishlab chiqarish

- Jadvallar: `production_units` (seriya raqamli dona), `production_stage_log` (kim, necha soat, natija, brak sababi)
- API: `GET /api/production/stages`, `GET|POST /api/production/units`, `GET|DELETE /api/production/units/:id`, `POST /api/production/units/:id/stage` (`pass` | `rework` | `scrap`)
- Material dona ochilganda ombordan olinadi; tayyor mahsulot faqat 8-bosqich (sinov) yopilganda omborga kiradi
- Seriya raqami `DR-YYYY-NNNN`, prefiks `serialPrefix` sozlamasida
- Faktura va buyurtmada bir mahsulot bir necha qatorda bo'lsa, qoldiq jamlab tekshiriladi

## 🔄 2026-12-23: zaxira nusxa va haqiqiy tannarx

- `GET /api/backup`, `POST /api/backup/restore` (admin): jadvallar o'z ID'si bilan, bitta tranzaksiyada tiklanadi; eski fayllar ham qabul qilinadi. Avvalgi usul fakturalarni qayta "sotib", qoldiqni kamaytirar va daromadni ikkilantirar edi
- Tannarx (reja/haqiqat): material + ish haqi + elektr + brak + umumiy xarajat. Faqat `manager`/`admin` ko'radi
- `GET /api/production/summary?month=YYYY-MM`: chiqarish, brak foizi, o'rtacha tannarx
- Sozlamalar: `electricityPrice`, `monthlyHours`, `unitOverhead`
- Bu boshqaruv hisobi: ombor narxi va provodkalarga qo'shilmaydi (ish haqi "Ish haqi" bo'limidan alohida xarajat bo'ladi)

## 🔒 2026-12-24: xavfsizlik

- Server faqat `index.html`, `css/`, `js/` ni beradi (avval `accounting.db` ham yuklab olinardi)
- JWT kaliti: `.env` da bo'lmasa tasodifiy yaratiladi (`.jwt-secret`); rol har so'rovda bazadan tekshiriladi
- Login: 15 daqiqada 10 ta xato urinish; parol kamida 8 belgi
- Foydalanuvchi matni `esc()` orqali, saqlangan hujjat HTML'i `sanitize()` orqali chiqadi; CSP va boshqa sarlavhalar; CORS sukut bo'yicha yopiq
- Kunlik zaxira `backups/` da, 30 nusxa. HTTPS (Caddy) va tiklash: `SERVER_README.md`

## 👥 2026-12-24: 5 ta rol

- Rahbar (`admin`), sex ustasi (`foreman`), omborchi (`storekeeper`), sotuvchi (`seller`), buxgalter (`accountant`). Jadval: `SERVER_README.md`
- Huquq bitta joyda: `server.js` dagi `ACCESS_RULES`; ro'yxatda yo'q endpoint faqat rahbarga ochiq
- Narx, tannarx va oylik ruxsati yo'q rolga serverdan umuman yuborilmaydi
- Sozlamalar → Foydalanuvchilar: qo'shish, rol, yangi parol. Har kim o'z parolini yuqoridagi "Parol" tugmasidan almashtiradi
- Eski `user` rolidagilar endi hech narsa ko'rmaydi: rahbar ularga rol berishi kerak

## 🛒 2026-12-24: savdo

- "Savdo" bo'limi: buyurtma, avans, seriya raqamini tanlab sotish, to'lov, qarz, yetkazish. API: `SERVER_README.md`
- Mijoz to'lovi alohida tur (`payment`), daromadga qo'shilmaydi. Sotuvchi "Tranzaksiyalar"ga kirmaydi, to'lovni savdo oynasida yozadi
- Seriya raqamli dona ikki marta sotilmaydi; sotilgan donaning ishlab chiqarish buyurtmasi bekor bo'lmaydi
- To'lovi bor sotuv bekor bo'lmaydi: avval to'lov bekor qilinadi. Sotuv bekor bo'lsa buyurtma qayta ochiladi, avans joyida qoladi

## 📌 2026-12-24: materialni band qilish

- Ochiq buyurtma tayyor zahirani, keyin jarayondagi donani, qolganiga retsept bo'yicha materialni band qiladi. Navbat: muddati yaqin buyurtma birinchi
- Ombor: "band" miqdori va "Xarid ro'yxati" (Excel). Ishlab chiqarish: buyurtmalar uchun nima yasash kerak
- Omborchi va sex ustasi band materialni boshqa ishga sarflay olmaydi; rahbar va menejer oladi; buxgalterga cheklov yo'q (faktura importi to'xtamasin)
- Bir mahsulotga bir necha retsept bo'lsa, oxirgisi olinadi. Tayyor drobilka band bo'lsa ham boshqa mijozga sotish mumkin, keyingi buyurtma qayta hisoblanadi

## 📌 2026-12-24: sifat

- 8-bosqichda topshiriqdagi sinovlar kiritiladi, me'yorni server tekshiradi (`QUALITY_TESTS`); o'tmagan dona yopilmaydi va omborga tushmaydi. Xashak sinovi ixtiyoriy
- Sinov bayonnomasi va pasport: donaning oynasidan va Savdo oynasidan chop etiladi yoki PDF saqlanadi
- Pasportdagi texnik ko'rsatkichlar va kafolat muddati Sozlamalarda. Boshlang'ich qiymatlar dastlabki hisob, tajriba nusxadan keyin tekshirilsin
- Ko'rsatkichlar hozircha bitta model uchun. Sinov natijasisiz yopilgan eski donalarga hujjat chiqmaydi

## 📌 2026-12-24: shtrix-kod va kafolat

- Har bir mahsulotda shtrix-kod: zavod kodi kiritiladi yoki dastur ichki EAN-13 beradi (eski mahsulotlarga ham). Seriyali donada seriya raqami Code 128 (`js/barcode.js`)
- Ombor > "Shtrix-kodlar": ro'yxat (A4), yorliqlar (A4), yorliq printeri (58×40 mm). Skaner: ombor qidiruvi, kirim/chiqim, buyurtma, kafolat
- Kafolat: seriya raqami bo'yicha muddat, murojaat, bepul/pullik/rad, almashtirilgan qism ombordan chiqadi, tannarxi 9030 ga yoziladi. Muddati o'tganiga bepul ta'mirni faqat rahbar/menejer yopadi
- Kafolat taloni; pasportda sotilgan sana va xaridor avtomatik
- Pullik ta'mir puli avtomatik yozilmaydi, buxgalter tranzaksiya sifatida kiritadi
- Ichki kodlar faqat korxona ichida ishlaydi; do'kon tarmoqlariga sotish uchun GS1 kodi kerak

## 📌 2026-12-24: sex hisoboti

- "Sex hisoboti" bo'limi: oylik chiqarish, tannarx va foyda, ishchi unumi (norma / haqiqiy soat), bosqichlar, brak sabablari va yo'qotish. Excel va bosma
- Foyda faqat seriya raqamli donalar bo'yicha: QQSsiz sotuv narxi minus to'liq tannarx. Umumiy korxona foydasi "Hisobotlar"da
- Brak sababini yozishda avvalgi sabablar taklif qilinadi

## 📌 2026-12-25: bank kirimi va savdo to'lovi

- Bank ko'chirmasi importi: saqlashdan oldin tekshirish oynasi. Kirim mijoz qarzlariga taklif qilinadi (to'lov maqsadidagi raqam, keyin aynan summa, keyin eng eski qarz), ortgani avans bo'ladi va daromadga qo'shilmaydi
- Qayta yuklangan qator va Savdoda qo'lda yozilgan bank to'lovi (summa teng, 7 kun ichida) tanib olinadi
- Avval "daromad" bo'lib kirgan tushum savdo oynasidagi "Bog'lash" bilan to'lovga o'tadi
- Valyutadagi savdolar avtomatik bog'lanmaydi

## 📌 2026-12-25: avtomatik testlar va yuklama sinovi

- `npm test`: 11 ta to'plam (rollar, xavfsizlik, ishlab chiqarish, sifat, tannarx va zaxira, savdo, bank, material, kafolat, shtrix-kod, sex hisoboti), har biri alohida vaqtinchalik bazada
- `npm run load`: 10 kishi tanaffussiz. Eng sekin sahifa 0,9 s, eng sekin yozish 1,6 s (talab 2 s)
- Sinovda topilib tuzatildi: savdo ko'paygan sari to'lov va sotuv sekinlashishi, "Tranzaksiyalar" bo'limining 2-4 soniyada ochilishi (endi 200 tadan chiqadi), hujjatlar ro'yxatida ortiqcha matn, yuklanish paytida bosilgan bo'limdan qaytarib yuborish
- Interfeys testlari repoda emas (brauzer paketi katta), ular qo'lda yurgiziladi

## 📌 2026-12-25: korxona ichida server

- `install-server.bat`: serverni shu Windows kompyuterga o'rnatadi (avtomatik ishga tushish, tarmoq ruxsati faqat ichki tarmoqqa, o'z sertifikati bilan HTTPS), yangilash ham shu bilan
- O'rnatgich mantiqi Windows buyruqlarining soxta nusxalari bilan sinalgan, haqiqiy Windows'da hali yurgizilmagan
- Qo'llanma: `SERVER_README.md`, "Korxona ichida server qilish"

## 📌 2026-12-25: qabul sinovi (sinov bazasida)

- 5 ta drobilka 4 xodim logini bilan, HTTPS orqali brauzerda buyurtmadan sotuvgacha o'tkazildi: 21/21 tekshiruv
- Tannarx qo'lda hisob bilan, ombor qo'lda sanoq bilan mos; kunlik zaxiradan tiklangan baza aynan bir xil
- Topilib tuzatildi: ombor kirimida ro'yxat yangilanganda tanlangan mahsulot o'chib ketardi
- Narx va oyliklar sinov uchun olingan. Qoldi: haqiqiy kompyuterga o'rnatish va haqiqiy ma'lumot bilan takrorlash

## 📌 2026-12-25: boshlang'ich ma'lumot

- Server foydalanuvchining Windows kompyuteriga o'rnatildi ("TAYYOR" chiqqan)
- Sozlamalar → "Boshlang'ich ma'lumot (Excel)": material, retsept, xodim oyligi va tannarx sozlamalari bitta fayldan. Shablonda me'yorlar texnik topshiriqdan, narxlar bo'sh
- Kutilmoqda: haqiqiy narxlar, oyliklar, elektr narxi va oylik umumiy xarajat

## 📌 2026-12-26: internetdan kirish

- `start-online.bat`: Cloudflare Tunnel (vaqtinchalik manzil yoki token bilan doimiy). Rahbar hisobi yo'q bo'lsa ishlamaydi
- Tunnel ortida parol tanlashdan himoya har bir kiruvchining haqiqiy manzili bo'yicha
- Cloudflare tarmog'i orqali to'liq ulanish hali haqiqiy kompyuterda sinalmagan

## 📌 2026-12-26: bitta papka

- `scripts/build-package.sh`: Windows uchun tayyor ZIP. O'rnatish va yangilash taqlid muhitida sinaldi, haqiqiy Windows'da hali yo'q

## 📞 Support

Agar qandaydir savollar bo'lsa, bu task file'ni referans qilib ishni davom ettirib chiqing.
Har bir task natijasida server va frontend test qilib chiqing.

---

**Created**: 2026-08-01
**Format**: Markdown (AI-Agent readable)
**Encoding**: UTF-8
