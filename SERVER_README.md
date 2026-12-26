# 🏢 Ombor Boshqaruv Tizimi (Accounting & Warehouse Management System)

## Complete Accounting System with Production, Sales, Payroll & Multi-User Support

---

## 📋 Project Overview

A full-featured accounting and warehouse management system built with HTML/CSS/Vanilla JS frontend and Node.js/Express backend.

**Features:**
- ✅ Inventory Management (products, stock tracking)
- ✅ Production Module (BOM, recipes, production orders, cost calculation)
- ✅ Sales Module (invoices, automatic stock adjustment)
- ✅ Payroll & HR (employees, salary calculation, automatic expense transactions)
- ✅ Accounting (transactions, income/expense tracking, tax calculation)
- ✅ Multi-User Support with Role-Based Access Control
- ✅ JWT Authentication
- ✅ SQLite Database

---

## 🚀 Quick Start (Frontend Only - No Server)

### Prerequisites
- Modern web browser (Chrome, Firefox, Safari, Edge)
- Any text editor or VS Code

### How to Run
1. Open `index.html` in your browser
2. App uses browser localStorage (data persists locally)
3. All features work without a server

**Test Accounts (localStorage mode):**
- Username: `user` / Password: `pass` / Role: `user`
- Username: `manager` / Password: `pass` / Role: `manager`
- Username: `admin` / Password: `pass` / Role: `admin`

---

## 🔧 Setup with Node.js Server (Production)

### Prerequisites
- Node.js 18+ ([download](https://nodejs.org/))
- NPM (comes with Node.js)

### Installation

1. **Clone/navigate to project folder:**
   ```bash
   cd "path/to/accounting-app"
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Create .env file from template:**
   ```bash
   copy .env.example .env
   ```

4. **Edit .env with production settings:**
   ```
   PORT=5000
   JWT_SECRET=your-super-secret-key-change-this
   NODE_ENV=production
   ```

5. **Start the server:**
   ```bash
   npm start
   ```

   Server runs at `http://localhost:5000`

### Development Mode with Auto-Reload
```bash
npm run dev
```

## Testlar

```bash
npm test        # avtomatik testlar, taxminan 10 soniya
npm run load    # yuklama sinovi: 10 kishi, 1000 savdo, 5000 bank qatori; 1-2 daqiqa
```

Ikkalasi vaqtinchalik bazada ishlaydi, haqiqiy baza va `.env` ga tegmaydi. Node.js 18 yoki yangirog'i kerak.
Yangi imkoniyat yoki tuzatish bilan birga `tests/*.test.js` ga tekshiruv qo'shing. `npm run load` talab (sahifa 2 soniya ichida) bajarilmasa xato kodi bilan tugaydi;
u server javobini o'lchaydi, brauzerda chizish vaqtini emas.

---

## 📚 API Documentation

### Base URL
```
http://localhost:5000/api
```

### Authentication Endpoints

**POST /auth/login** - User login
```json
{
    "username": "admin",
    "password": "pass"
}
```
Response: `{ token, user: { id, username, name, role } }`

**POST /auth/register** - Birinchi administratorni yaratish (faqat baza bo'sh bo'lganda)

**POST /auth/password** - O'z parolini almashtirish: `{ currentPassword, newPassword }`

**GET /users**, **POST /users** `{ username, password, name, role }`, **PUT /users/:id** `{ role?, password? }` - faqat `admin`

### Clients API

**GET /clients** - Get all clients (requires auth)

**POST /clients** - Create client
```json
{
    "name": "ABC Corporation",
    "phone": "+998901234567",
    "email": "info@abc.uz",
    "address": "Tashkent, Uzbekistan"
}
```

**DELETE /clients/:id** - Delete client (manager/admin only)

### Products API

**GET /products** - Get all products

**POST /products** - Create product
```json
{
    "name": "Laptop",
    "code": "LAP-001",
    "purchasePrice": 800,
    "salePrice": 1200,
    "stock": 10,
    "minStock": 2,
    "productType": "good"
}
```

**DELETE /products/:id** - Delete product (manager/admin only)

### Transactions API

**GET /transactions** - Get all transactions

**POST /transactions** - Create transaction
```json
{
    "date": "2026-07-20",
    "type": "income",
    "category": "sales",
    "description": "Product sale",
    "amount": 5000,
    "status": "completed"
}
```

**DELETE /transactions/:id** - Delete transaction (manager/admin only)

### Employees API

**GET /employees** - Get all employees

**POST /employees** - Create employee
```json
{
    "name": "A'zamjon O'zakov",
    "position": "Bosh bukhgalter",
    "salary": 5000000,
    "taxRate": 15
}
```

**DELETE /employees/:id** - Delete employee (manager/admin only)

### Payroll API

**GET /payroll** - Get payroll records

**POST /payroll** - Create payroll record
```json
{
    "employeeId": "123456",
    "period": "2026-07",
    "gross": 5000000,
    "tax": 750000,
    "deductions": 0,
    "net": 4250000
}
```

### Statistics API

**GET /statistics** - Get financial statistics
```json
{
    "totalIncome": 50000000,
    "totalExpense": 10000000,
    "totalTax": 7500000,
    "netProfit": 32500000
}
```

---

## 🗄️ Database Schema

### SQLite Tables

**users** - Users and authentication
- id, username (unique), password (hashed), name, role, createdAt

**clients** - Customer information
- id, name, phone, email, address, createdAt

**products** - Inventory items
- id, name, code (unique), purchasePrice, salePrice, stock, minStock, productType, createdAt

**transactions** - Financial records
- id, date, type, category, description, amount, status, createdAt

**production_recipes** - BOM and recipes
- id, name, finishedProductId, materials (JSON), createdAt

**production_orders** - Production history
- id, finishedProductId, producedQuantity, materials (JSON), date, cost, createdAt

**invoices** - Sales invoices
- id, number (unique), clientId, lines (JSON), total, date, status, createdAt

**employees** - HR records
- id, name, position, salary, taxRate, createdAt

**payroll_records** - Salary records
- id, employeeId, period, gross, tax, deductions, net, date, createdAt

---

## 🛒 Savdo (Sales)

Buyurtma -> sotuv (faktura) -> to'lov -> yetkazish. Hammasi `/api/sales` da:

- `GET /sales`, `GET /sales/:id` - jami, to'langan, qoldiq, holat (`open` | `sold` | `delivered`), sotuvdagi seriya raqamlari
- `POST /sales` `{ clientId, date, dueDate, description, lineItems: [{ productId, quantity, price }] }`
- `POST /sales/:id/invoice` `{ date, unitIds }` - ombordan chiqaradi, faktura ochadi
- `POST /sales/:id/payments` `{ amount, date, method: bank|cash|card, note }` - sotuvgacha avans, keyin qarz to'lovi
- `PUT /sales/:id/delivery` `{ date, address, receiver }`
- `DELETE /sales/:id` - buyurtmani bekor qilish; sotuv `DELETE /invoices/:id`, to'lov `DELETE /transactions/:id` bilan

8-bosqich `POST /production/units/:id/stage` da `tests` obyektini talab qiladi (maydonlar va me'yorlar: `GET /production/stages`, 8-bosqichdagi `tests`).
Me'yordan o'tmasa yoki natija yetishmasa, `pass` 400 qaytaradi. `GET /quality/:id` (id yoki seriya raqami) - bayonnoma va pasport ma'lumoti.

Mahsulotdagi `barcode`: yuborilmasa yoki bo'sh bo'lsa, dastur ichki EAN-13 beradi; ikki faol mahsulotda bir xil kod bo'lmaydi.

Kafolat: `GET /warranty`, `GET /warranty/unit/:serial` (kimga sotilgan, kafolat qachongacha), `POST /warranty {serial, date, phone, complaint}`,
`POST /warranty/:id/close {result: free|paid|rejected, resolution, parts: [{productId, quantity}]}`, `DELETE /warranty/:id` (qismlar omborga qaytadi).

Bank ko'chirmasi: `POST /bank-import/match {rows}` har bir qatorga taklif qaytaradi (takror, savdolarga taqsimot, avval yozilgan to'lov), hech narsa yozmaydi.
`POST /bank-import {rows}` tasdiqlanganini yozadi: `choice` = `sales` (+`saleIds`) | `advance` | `payment` (+`paymentId`) | `other`. Bir qator ikki marta yozilmaydi (`bankRef`).
`POST /sales/:id/link-payment {transactionId}` avval yozilgan avans yoki "daromad"ni savdoga o'tkazadi.

`GET /production/report?from=YYYY-MM&to=YYYY-MM` - oylar, ishchilar, bosqichlar va brak sabablari (24 oygacha; sex ustasiga pul ko'rsatkichlarisiz).

`GET /material-plan` - ochiq buyurtmalar bo'yicha `toProduce` (nima ishlab chiqariladi) va `purchase` (xarid ro'yxati).
`GET /products` dagi `reserved` - buyurtmalarga band miqdor. U saqlanmaydi, har safar ochiq buyurtmalardan hisoblanadi.

To'lov `payment` turidagi tranzaksiya (Dt 5010 Kt 4010): daromad sotuvda bir marta yoziladi.

## 🔐 Role-Based Access Control

### User Roles

| Role | Permissions |
|------|------------|
| **admin** (Rahbar) | Hammasi: narx, tannarx, foydalanuvchilar, sozlamalar, bekor qilish |
| **foreman** (Sex ustasi) | Dona ochish, 8 bosqich, retsept, ombor qoldig'i. Narx, tannarx va oylik ko'rinmaydi |
| **storekeeper** (Omborchi) | Mahsulot, kirim, chiqim, yetkazib beruvchilar |
| **seller** (Sotuvchi) | Mijoz, buyurtma, sotuv, mijoz to'lovi, yetkazish, hujjatlar. Xarid narxi, tannarx va xarajatlar ko'rinmaydi |
| **accountant** (Buxgalter) | To'lov, xarajat, ish haqi, hisobotlar, Excel. Mavjud narxni o'zgartira olmaydi |
| **manager** (eski rol) | Foydalanuvchilar va sozlamalardan tashqari hammasi |
| **user** (Kirish yo'q) | Hech narsa. Kirishni yopish uchun ham shu rol qo'yiladi |

- Huquqlar `server.js` dagi `ACCESS_RULES` jadvalida. Unda yozilmagan endpoint faqat `admin` ga ochiq
- Rolga yopiq maydonlar (`HIDDEN_FIELDS`) javobdan serverda olib tashlanadi
- Parol almashtirilsa, eski kirishlar bekor bo'ladi

---

## 🖥️ Korxona ichida server qilish (Windows, domensiz)

1. Dastur turgan papkada `install-server.bat` ni ikki marta bosing va administrator ruxsatini bering. Oxirida "TAYYOR" va manzil chiqadi: `https://kompyuter-nomi:5000`.
2. Server kompyuterida manzilni ochib, birinchi foydalanuvchini (rahbarni) **darhol** yarating: bo'sh bazada birinchi ro'yxatdan o'tgan odam rahbar bo'ladi.
3. Boshqa kompyuterlarga `C:\Users\user\accounting-app-run\cert\server.cer` faylini fleshkada olib boring: ikki marta bosing → "Установить сертификат / Install Certificate" → "Локальный компьютер / Local Machine" → "Доверенные корневые центры сертификации / Trusted Root Certification Authorities". Keyin brauzerni qayta oching. `server.key` ni hech kimga bermang.

- Tayyor papka: `scripts/build-package.sh <papka>` hammasi ichida bo'lgan `Buxgalteriya.zip` yig'adi (Node.js, kutubxonalar, cloudflared). Internet va Node.js o'rnatish kerak emas.
- Birinchi ma'lumot: Sozlamalar → "Boshlang'ich ma'lumot (Excel)" → Shablon, to'ldirib qayta yuklang.
- Yangilash: yangi fayllarni oling va `install-server.bat` ni qayta bosing. Baza, zaxiralar va sertifikat saqlanadi.
- O'chirish: buyruq oynasida `install-server.bat -Remove`. Ma'lumotlar qoladi.
- Boshqa kompyuter kira olmasa: ikkalasi bitta tarmoqdami (mehmon Wi-Fi emasmi), nom ishlamasa IP manzil bilan urinib ko'ring. IP o'zgarib turmasligi uchun uni routerda band qilib qo'ying.
- Routerda 5000-portni internetga ochmang.
- O'rnatgich kompyuterning avtomatik uxlashini (tokda turganda) o'chiradi. Kompyuter o'chiq bo'lsa, dastur hech kimda ishlamaydi.

---

## 🌐 Internetdan kirish (Cloudflare Tunnel)

Avval `install-server.bat` o'rnatilgan va rahbar hisobi ochilgan bo'lsin. Routerda port ochilmaydi.

- **Vaqtinchalik, domensiz:** `start-online.bat`. `https://...trycloudflare.com` manzili chiqadi va nusxalanadi. Har safar yangi, oyna yopilsa ishlamaydi. Cloudflare buni sinov uchun beradi, doimiy ishga mo'ljallanmagan.
- **Doimiy, domen bilan:** domenni Cloudflare hisobiga ulang, Zero Trust → Networks → Tunnels da tunnel oching, Public hostname xizmatini `HTTP`, `127.0.0.1:5001` qiling. Berilgan tokenni administrator buyruq oynasida: `start-online.bat -Token <token>`. O'chirish: `start-online.bat -Remove`. Access bo'limida faqat xodimlar emailiga ruxsat bering.
- Login oynasi internetda ko'rinadi: hamma parol uzun va takrorlanmas bo'lsin. Trafik Cloudflare serverlaridan o'tadi, u yerda ochiladi va qayta shifrlanadi.

---

## 🔒 Internetga chiqarishdan oldin

1. **Birinchi administratorni darhol yarating.** Bo'sh bazada birinchi ro'yxatdan o'tgan odam admin bo'ladi - buni server internetga ochilishidan oldin qiling.
2. **HTTPS.** Node serverni to'g'ridan-to'g'ri ochmang, oldiga proksi qo'ying. Caddy sertifikatni o'zi oladi, `Caddyfile`:
   ```
   buxgalteriya.example.uz {
       reverse_proxy localhost:5000
   }
   ```
   `.env` ga `TRUST_PROXY=1` yozing, 5000-portni tashqaridan yoping.
3. **Kalit.** `JWT_SECRET` bo'sh bo'lsa, server uni yaratib `.jwt-secret` faylida saqlaydi. Bu fayl va `.env` hech kimga berilmaydi. Diski vaqtinchalik xostingda (Heroku va h.k.) kalitni o'zingiz bering, SQLite bazasi esa u yerda saqlanib qolmaydi.

### Kunlik zaxira

Server har kuni `backups/accounting-YYYY-MM-DD.db` nusxasini oladi, oxirgi 30 tasini saqlaydi (`BACKUP_DIR` bilan boshqa diskka yo'naltirish mumkin). Nusxalar shu kompyuterda turadi, haftada bir marta boshqa joyga ham ko'chiring.

Tiklash: serverni to'xtating, `accounting.db` ni boshqa nomga o'zgartiring, kerakli nusxani `accounting.db` nomi bilan o'rniga ko'chiring, serverni ishga tushiring.

---

## 📦 Deploying to Production

### Using Docker

Create `Dockerfile`:
```dockerfile
FROM node:18-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install --production
COPY . .
EXPOSE 5000
CMD ["npm", "start"]
```

Build and run:
```bash
docker build -t accounting-app .
docker run -p 5000:5000 accounting-app
```

### Using Heroku

1. Install Heroku CLI
2. Login: `heroku login`
3. Create app: `heroku create your-app-name`
4. Set environment variable:
   ```bash
   heroku config:set JWT_SECRET=$(openssl rand -hex 48)
   ```
5. Deploy:
   ```bash
   git push heroku main
   ```

### Using DigitalOcean App Platform

1. Connect GitHub repository
2. Select Node.js main file: `server.js`
3. Set environment variables in dashboard
4. Deploy

---

## 💾 Data Management

### Export/Import Data

**Frontend Storage:**
- Settings → Backup → Export Data (downloads JSON)
- Settings → Restore → Import Data (uploads JSON)

**Server API:**
Endpoint: `GET /api/backup` (admin only)
Downloads full database as JSON

---

## 🔧 Troubleshooting

### "npm: command not found"
- Install Node.js from https://nodejs.org/
- Restart terminal after installation

### "Port 5000 already in use"
- Change PORT in .env file
- Or kill existing process:
  ```bash
  # Windows
  netstat -ano | findstr :5000
  taskkill /PID <PID> /F
  ```

### Database locked error
- Stop server, delete `accounting.db`, restart server
- Fresh database will be created

### Authentication fails
- Verify JWT_SECRET in .env matches client expectations
- Check token expiry: 24 hours by default
- See browser console for detailed errors

---

## 📝 System Architecture

```
┌─────────────────────────────────────────┐
│  Frontend (HTML/CSS/Vanilla JS)         │
│  - Login & User Management              │
│  - Inventory, Production, Sales, Payroll│
│  - LocalStorage (dev) or API Client     │
└────────────────┬────────────────────────┘
                 │ HTTPS/REST API
                 ▼
┌─────────────────────────────────────────┐
│  Express.js Server                      │
│  - JWT Authentication                   │
│  - Role-Based Access Control            │
│  - API Endpoints                        │
└────────────────┬────────────────────────┘
                 │ SQL Queries
                 ▼
┌─────────────────────────────────────────┐
│  SQLite Database                        │
│  - Users, Clients, Products             │
│  - Transactions, Payroll, Invoices      │
│  - Production recipes & orders          │
└─────────────────────────────────────────┘
```

---

## 📞 Support & Documentation

### File Structure
```
accounting-app/
├── index.html              # Main frontend
├── css/styles.css          # Styling
├── js/
│   ├── app.js             # Main application logic
│   ├── storage.js         # LocalStorage manager
│   └── api-client.js      # API client layer
├── server.js              # Express server
├── package.json           # Node.js dependencies
├── .env.example           # Environment template
├── ARCHITECTURE.md        # System design
└── accounting.db          # SQLite database (auto-created)
```

---

## 🎯 Features Implemented

✅ **Inventory Management**
- Product CRUD operations
- Stock tracking and adjustments
- Low stock alerts
- Product categorization

✅ **Production Module**
- BOM (Bill of Materials) creation
- Production recipes management
- Production order creation
- Automatic cost calculation
- Material stock deduction

✅ **Sales Module**
- Invoice creation and management
- Line item handling
- Automatic stock decrement
- Invoice export to HTML
- Transaction auto-creation

✅ **Payroll Module**
- Employee database
- Salary calculation with deductions
- Tax computation
- Automatic salary expense tracking
- Payroll summary reporting

✅ **Accounting**
- Transaction logging
- Income/expense categorization
- Financial statistics
- Tax calculation
- Period-based reporting

✅ **Multi-User Support**
- User authentication (JWT)
- Five roles (rahbar, sex ustasi, omborchi, sotuvchi, buxgalter)
- Permission-based operations
- Session management
- Password hashing (bcryptjs)

---

## 🚀 Next Steps

1. **Deploy to Production**
   - Follow deployment guide above
   - Set strong JWT_SECRET
   - Enable HTTPS

2. **Enhance Features**
   - Add PDF report generation
   - Implement email notifications
   - Add mobile app API
   - Create analytics dashboard

3. **Security**
   - Add rate limiting
   - Implement CSRF protection
   - Add input validation layer
   - Enable database encryption

4. **Scalability**
   - Migrate to PostgreSQL
   - Implement caching (Redis)
   - Add background job queue
   - Create microservices architecture

---

## 📄 License

ISC License - Your Company 2024-2026

---

## 👨‍💼 Author

Built for small to medium businesses in Uzbekistan.
Supports Uzbek language interface and UZS currency.

---

**Version:** 1.0.0  
**Last Updated:** July 2026  
**Status:** Production Ready ✅
