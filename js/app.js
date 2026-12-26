// Main Application Logic
// innerHTML'ga qo'yiladigan har qanday foydalanuvchi matni shu orqali o'tadi
const esc = (value) => documentManager.esc(value);

class AccountingApp {
    constructor() {
        this.currentTab = '';
        this.init();
    }

    async init() {
        this.currentUser = null;

        if (!api.isAuthenticated()) {
            this.setupLoginPage();
            return;
        }

        try {
            const { user } = await api.getMe();
            this.currentUser = user;
        } catch (err) {
            // Token expired/invalid - back to login
            api.logout();
            this.setupLoginPage();
            return;
        }

        document.getElementById('loginModal').classList.remove('active');
        await this.startApp();
    }

    async startApp() {
        api.setUser(this.currentUser);
        this.showMainApp();
        this.setupEventListeners();
        this.updateUserDisplay();
        this.applyRole();
        const [firstTab] = this.allowedTabs();
        if (!firstTab) return;
        await this.updateHeaderOrgName();
        await this.loadCurrencies();
        // Yuklanish paytida bo'lim bosilgan bo'lsa, foydalanuvchi birinchi bo'limga qaytarib yuborilmaydi
        if (!this.currentTab) await this.switchTab(firstTab);
        await this.updateClientDropdowns();
        await this.updateSupplierDropdowns();
    }

    // ROLLAR. Bu yerda faqat ko'rinish boshqariladi, haqiqiy tekshiruv serverda (ACCESS_RULES).
    allowedTabs() {
        const all = [...document.querySelectorAll('.nav-btn')].map(b => b.dataset.tab);
        const byRole = {
            admin: all,
            manager: all,
            foreman: ['production', 'inventory', 'warranty', 'prodreport'],
            storekeeper: ['inventory', 'suppliers'],
            seller: ['orders', 'clients', 'inventory', 'warranty', 'sales', 'documents'],
            accountant: all.filter(t => !['activity', 'settings'].includes(t))
        };
        return byRole[this.currentUser.role] || [];
    }

    applyRole() {
        const { role } = this.currentUser;
        const tabs = this.allowedTabs();
        document.body.dataset.role = role;
        document.querySelectorAll('.nav-btn').forEach(b => { b.style.display = tabs.includes(b.dataset.tab) ? '' : 'none'; });
        // data-roles="..." - element faqat shu rollarga (rahbar va menejerga har doim) ko'rinadi
        document.querySelectorAll('[data-roles]').forEach(el => {
            const roles = el.dataset.roles.split(' ').filter(Boolean);
            const visible = role === 'admin' || (role === 'manager' && !roles.includes('admin')) || roles.includes(role);
            // Formalar kodga kerak, shuning uchun yashiriladi; <option> esa yashirilmaydi, olib tashlanadi
            if (!visible) el.tagName === 'OPTION' ? el.remove() : el.classList.add('role-hidden');
        });
        if (tabs.length === 0) {
            document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
            document.getElementById('noAccess').style.display = '';
        }
        if (role === 'admin') this.loadUsers();
    }

    canSeeCost() {
        return ['admin', 'manager', 'accountant'].includes(this.currentUser?.role);
    }

    // FOYDALANUVCHILAR (faqat rahbar)
    async loadUsers() {
        const { roles, users } = await api.getUsers();
        const options = (selected) => Object.entries(roles)
            // Eski rol yangi odamga taklif qilinmaydi, faqat hozir shu rolda turganda ko'rinadi
            .filter(([key]) => key !== 'manager' || selected === 'manager')
            .map(([key, label]) => `<option value="${esc(key)}" ${key === selected ? 'selected' : ''}>${esc(label)}</option>`).join('');
        document.getElementById('newUserRole').innerHTML = options('seller');
        document.getElementById('usersTableBody').innerHTML = users.map(u => `
            <tr>
                <td>${esc(u.name)}</td>
                <td>${esc(u.username)}</td>
                <td><select aria-label="${esc(u.name)} roli" onchange="app.changeUserRole('${esc(u.id)}', this.value)">${options(u.role)}</select></td>
                <td><button class="btn btn-secondary" style="padding: 0.4rem 0.8rem; font-size: 0.8rem;" onclick="app.openPasswordModal('${esc(u.id)}')">Yangi parol</button></td>
            </tr>`).join('');
    }

    async handleAddUser(e) {
        e.preventDefault();
        const value = (id) => document.getElementById(id).value;
        try {
            await api.addUser({ name: value('newUserName'), username: value('newUserUsername'), password: value('newUserPassword'), role: value('newUserRole') });
        } catch (err) {
            this.showMessage(err.message, 'error');
            return;
        }
        document.getElementById('userForm').reset();
        await this.loadUsers();
        this.showMessage('Foydalanuvchi qo\'shildi', 'success');
    }

    async changeUserRole(id, role) {
        try {
            await api.updateUser(id, { role });
            if (id === this.currentUser.id) { location.reload(); return; }
            this.showMessage('Rol o\'zgartirildi', 'success');
        } catch (err) {
            this.showMessage(err.message, 'error');
        }
        await this.loadUsers();
    }

    // userId berilsa - rahbar boshqa odamga yangi parol qo'yadi, berilmasa - o'z parolini almashtiradi
    openPasswordModal(userId = null) {
        this.passwordUserId = userId === this.currentUser.id ? null : userId;
        document.getElementById('passwordForm').reset();
        const own = !this.passwordUserId;
        document.getElementById('currentPasswordGroup').style.display = own ? '' : 'none';
        document.getElementById('currentPassword').required = own;
        document.getElementById('passwordModal').style.display = 'block';
    }

    async handlePasswordSubmit(e) {
        e.preventDefault();
        const newPassword = document.getElementById('newPassword').value;
        try {
            if (this.passwordUserId) await api.updateUser(this.passwordUserId, { password: newPassword });
            else await api.changePassword(document.getElementById('currentPassword').value, newPassword);
        } catch (err) {
            this.showMessage(err.message, 'error');
            return;
        }
        document.getElementById('passwordModal').style.display = 'none';
        this.showMessage('Parol almashtirildi', 'success');
    }

    canDelete() {
        return !!this.currentUser && ['manager', 'admin'].includes(this.currentUser.role);
    }

    canEditSettings() {
        return !!this.currentUser && this.currentUser.role === 'admin';
    }

    async loadCurrencies() {
        let list = [];
        try {
            const res = await api.getCurrencies();
            if (Array.isArray(res)) list = res;
        } catch (e) {
            console.warn('Could not load currencies from server', e);
        }

        if (list.length === 0) {
            list = [
                { code: 'UZS', name: 'Uzbekistani Som', symbol: "so'm" },
                { code: 'USD', name: 'US Dollar', symbol: '$' },
                { code: 'EUR', name: 'Euro', symbol: '€' }
            ];
        }
        this.currencies = list;

        try {
            this.settings = await api.getSettings();
        } catch (e) {
            console.warn('Could not load settings from server', e);
            this.settings = this.settings || {};
        }

        // Populate selects if present
        const transCurrency = document.getElementById('transCurrency');
        if (transCurrency) {
            const cur = transCurrency.value;
            transCurrency.innerHTML = '<option value="">-- Tanlang --</option>';
            list.forEach(c => {
                const opt = document.createElement('option');
                opt.value = c.code;
                opt.textContent = `${c.code} — ${c.name}`;
                transCurrency.appendChild(opt);
            });
            transCurrency.value = cur;
            transCurrency.addEventListener('change', () => this.updateTransactionAmountPreview());
        }

        const productCurrency = document.getElementById('productCurrency');
        if (productCurrency) {
            const cur = productCurrency.value;
            productCurrency.innerHTML = '<option value="">-- Tanlang --</option>';
            list.forEach(c => {
                const opt = document.createElement('option');
                opt.value = c.code;
                opt.textContent = `${c.code} — ${c.name}`;
                productCurrency.appendChild(opt);
            });
            productCurrency.value = cur;
        }

        const baseCurrencySelect = document.getElementById('baseCurrency');
        if (baseCurrencySelect) {
            const cur = baseCurrencySelect.value;
            baseCurrencySelect.innerHTML = '';
            list.forEach(c => {
                const opt = document.createElement('option');
                opt.value = c.code;
                opt.textContent = `${c.code} — ${c.name}`;
                baseCurrencySelect.appendChild(opt);
            });
            baseCurrencySelect.value = cur || (list[0] && list[0].code);
        }

        const displayCurrencySelect = document.getElementById('displayCurrency');
        if (displayCurrencySelect) {
            const cur = displayCurrencySelect.value;
            displayCurrencySelect.innerHTML = '';
            list.forEach(c => {
                const opt = document.createElement('option');
                opt.value = c.code;
                opt.textContent = `${c.code} — ${c.name}`;
                displayCurrencySelect.appendChild(opt);
            });
            displayCurrencySelect.value = cur || (list[0] && list[0].code);
        }

        // Load admin lists (currencies & rates) if settings UI present
        const defaultCurrency = this.settings.defaultCurrency || (list[0] && list[0].code);

        if (transCurrency && !transCurrency.value && defaultCurrency) {
            transCurrency.value = defaultCurrency;
        }
        if (productCurrency && !productCurrency.value && defaultCurrency) {
            productCurrency.value = defaultCurrency;
        }

        const defaultCurrencySelect = document.getElementById('defaultCurrency');
        if (defaultCurrencySelect) {
            const cur = defaultCurrencySelect.value;
            defaultCurrencySelect.innerHTML = '<option value="">-- Tanlang --</option>';
            list.forEach(c => {
                const opt = document.createElement('option');
                opt.value = c.code;
                opt.textContent = `${c.code} — ${c.name}`;
                defaultCurrencySelect.appendChild(opt);
            });
            defaultCurrencySelect.value = cur || defaultCurrency;
        }

        // Load admin lists (currencies & rates) if settings UI present
        this.loadAdminLists?.();
    }

    getCurrencySymbol(code) {
        const currency = (this.currencies || []).find(c => c.code === code);
        // Eski bazalarda so'm belgisi "so'" bo'lib saqlangan
        return code === 'UZS' ? "so'm" : (currency?.symbol || code);
    }

    formatCurrency(amount, code) {
        const showSymbol = (this.settings && this.settings.showCurrencySymbol) !== false;
        const currencyText = showSymbol ? this.getCurrencySymbol(code) : (code || "so'm");
        return `${this.formatNumber(amount)} ${currencyText}`;
    }

    async updateTransactionAmountPreview() {
        const amountEl = document.getElementById('transAmount');
        const currencyEl = document.getElementById('transCurrency');
        const previewEl = document.getElementById('transAmountBasePreview');
        if (!amountEl || !currencyEl || !previewEl) return;

        const amount = parseFloat(amountEl.value) || 0;
        const currency = currencyEl.value;
        const base = (this.settings && this.settings.defaultCurrency) || 'UZS';
        if (!currency || currency === base) {
            previewEl.textContent = `${this.formatNumber(amount)} ${currency || ''}`;
            return;
        }

        try {
            const rateObj = await api.getExchangeRate(currency, base);
            const rate = rateObj.rate || 1;
            const converted = amount * rate;
            previewEl.textContent = `${this.formatNumber(converted)} so'm (kurs ${rate})`;
        } catch (e) {
            previewEl.textContent = '—';
        }
    }

    // Admin: load and render currencies & rates
    async loadAdminLists() {
        const list = this.currencies || [];
        const container = document.getElementById('adminCurrenciesList');
        const rateFrom = document.getElementById('rateFrom');
        const rateTo = document.getElementById('rateTo');
        const ratesContainer = document.getElementById('adminRatesList');

        if (rateFrom) {
            rateFrom.innerHTML = '<option value="">-- From --</option>';
            list.forEach(c => rateFrom.appendChild(Object.assign(document.createElement('option'), { value: c.code, textContent: `${c.code} — ${c.name}` })));
        }
        if (rateTo) {
            rateTo.innerHTML = '<option value="">-- To --</option>';
            list.forEach(c => rateTo.appendChild(Object.assign(document.createElement('option'), { value: c.code, textContent: `${c.code} — ${c.name}` })));
        }

        if (container) {
            container.innerHTML = '';
            list.forEach(c => {
                const item = document.createElement('div');
                item.className = 'list-item';
                item.innerHTML = `<strong>${esc(c.code)}</strong> — ${esc(c.name)} <span style="margin-left:8px;color:#666">${esc(c.symbol || '')}</span>`;
                container.appendChild(item);
            });
        }

        // Render exchange rate history
        if (ratesContainer) {
            const rates = await api.getExchangeRates().catch(() => []);
            ratesContainer.innerHTML = '';
            if (!rates || rates.length === 0) {
                ratesContainer.innerHTML = '<div class="empty-state"><p>Hali kurs yozuvlari mavjud emas</p></div>';
            } else {
                const table = document.createElement('table');
                table.className = 'transactions-table';
                table.innerHTML = '<thead><tr><th>From</th><th>To</th><th>Rate</th><th>Date</th></tr></thead>';
                const tbody = document.createElement('tbody');
                rates.forEach(r => {
                    const tr = document.createElement('tr');
                    tr.innerHTML = `<td>${esc(r.from_currency || r.from)}</td><td>${esc(r.to_currency || r.to)}</td><td>${esc(r.rate)}</td><td>${esc(r.date)}</td>`;
                    tbody.appendChild(tr);
                });
                table.appendChild(tbody);
                ratesContainer.appendChild(table);
            }
        }
    }

    async handleAddCurrency(e) {
        e.preventDefault();
        const code = document.getElementById('currencyCode').value.trim().toUpperCase();
        const name = document.getElementById('currencyName').value.trim();
        const symbol = document.getElementById('currencySymbol').value.trim();
        if (!code) return this.showMessage('Currency code required', 'error');
        const payload = { code, name, symbol };
        try {
            await api.addCurrency(payload);
            this.showMessage('Currency saved', 'success');
            await this.loadCurrencies();
            await this.loadAdminLists();
            document.getElementById('currencyForm').reset();
        } catch (err) {
            console.error(err);
            this.showMessage('Could not save currency', 'error');
        }
    }

    async handleAddExchangeRate(e) {
        e.preventDefault();
        const from = document.getElementById('rateFrom').value;
        const to = document.getElementById('rateTo').value;
        const rate = parseFloat(document.getElementById('rateValue').value);
        const date = document.getElementById('rateDate').value || new Date().toISOString().split('T')[0];
        if (!from || !to || !rate) return this.showMessage('From, to and rate are required', 'error');
        try {
            await api.addExchangeRate({ from_currency: from, to_currency: to, rate, date, source: 'admin' });
            this.showMessage('Exchange rate added', 'success');
            await this.loadAdminLists();
            document.getElementById('exchangeRateForm').reset();
        } catch (err) {
            console.error(err);
            this.showMessage('Could not add rate', 'error');
        }
    }

    setupLoginPage() {
        const loginForm = document.getElementById('loginForm');
        const bootstrapForm = document.getElementById('bootstrapForm');
        if (loginForm) {
            loginForm.addEventListener('submit', (e) => this.handleLogin(e));
        }
        if (bootstrapForm) {
            bootstrapForm.addEventListener('submit', (e) => this.handleBootstrapRegister(e));
        }
        document.getElementById('showBootstrapLink')?.addEventListener('click', (e) => {
            e.preventDefault();
            loginForm.style.display = 'none';
            bootstrapForm.style.display = '';
        });
        document.getElementById('showLoginLink')?.addEventListener('click', (e) => {
            e.preventDefault();
            bootstrapForm.style.display = 'none';
            loginForm.style.display = '';
        });
    }

    async handleLogin(e) {
        e.preventDefault();
        const username = document.getElementById('loginUsername').value;
        const password = document.getElementById('loginPassword').value;

        try {
            const result = await api.login(username, password);
            this.currentUser = result.user;
        } catch (err) {
            this.showMessage('Noto\'g\'ri foydalanuvchi nomi yoki parol!', 'error');
            return;
        }

        document.getElementById('loginModal').classList.remove('active');
        await this.startApp();
    }

    async handleBootstrapRegister(e) {
        e.preventDefault();
        const name = document.getElementById('bootstrapName').value.trim();
        const username = document.getElementById('bootstrapUsername').value.trim();
        const password = document.getElementById('bootstrapPassword').value;

        try {
            await api.register(username, password, name);
        } catch (err) {
            this.showMessage(err.body?.error || 'Administrator yaratib bo\'lmadi (balki foydalanuvchilar allaqachon mavjud)', 'error');
            return;
        }

        try {
            const result = await api.login(username, password);
            this.currentUser = result.user;
        } catch (err) {
            this.showMessage('Administrator yaratildi, lekin avtomatik kirish muvaffaqiyatsiz. Iltimos, qo\'lda kiring.', 'warning');
            document.getElementById('bootstrapForm').style.display = 'none';
            document.getElementById('loginForm').style.display = '';
            return;
        }

        document.getElementById('loginModal').classList.remove('active');
        await this.startApp();
    }

    showMainApp() {
        document.getElementById('mainApp').style.display = '';
    }

    updateUserDisplay() {
        if (this.currentUser) {
            const userDisplay = document.getElementById('userDisplay');
            const logoutBtn = document.getElementById('logoutBtn');
            if (userDisplay) {
                userDisplay.innerHTML = `👤 ${esc(this.currentUser.name)} (${esc(this.currentUser.roleName || this.currentUser.role)})`;
            }
            if (logoutBtn) {
                logoutBtn.addEventListener('click', () => this.handleLogout());
            }
        }
    }

    async handleLogout() {
        if (await this.confirmDialog('Tizimdan chiqishni xohlaysizmi?')) {
            api.logout();
            location.reload();
        }
    }

    // Tab Navigation
    setupEventListeners() {
        // Tab navigation
        document.querySelectorAll('.nav-btn').forEach(btn => {
            btn.addEventListener('click', (e) => this.switchTab(e.target.dataset.tab));
        });

        // Forms
        document.getElementById('clientForm').addEventListener('submit', (e) => this.handleAddClient(e));
        document.getElementById('supplierForm').addEventListener('submit', (e) => this.handleAddSupplier(e));
        document.getElementById('transactionForm').addEventListener('submit', (e) => this.handleAddTransaction(e));
        document.getElementById('barcodeListBtn').addEventListener('click', () => this.openBarcodes());
        document.getElementById('barcodeSource').addEventListener('change', () => this.loadBarcodeRows());
        document.getElementById('barcodeSearch').addEventListener('input', () => this.filterBarcodeRows());
        document.getElementById('barcodeAll').addEventListener('change', (e) => {
            document.querySelectorAll('#barcodeTableBody tr').forEach(tr => {
                if (tr.style.display !== 'none') tr.querySelector('input[type=checkbox]').checked = e.target.checked;
            });
        });
        document.getElementById('barcodePrintBtn').addEventListener('click', () => this.previewBarcodes());
        document.getElementById('prodReportForm').addEventListener('submit', (e) => { e.preventDefault(); this.loadProductionReport(); });
        document.getElementById('prodReportExcelBtn').addEventListener('click', () => this.exportProductionReport());
        document.getElementById('prodReportPrintBtn').addEventListener('click', () => this.printProductionReport());
        document.getElementById('stageDefect').addEventListener('focus', () => this.loadDefectReasons());
        document.getElementById('setupTemplateBtn').addEventListener('click', () => XLSX.writeFile(setupImport.template(), "Boshlangich_malumot.xlsx"));
        document.getElementById('setupImportBtn').addEventListener('click', () => document.getElementById('setupImportInput').click());
        document.getElementById('setupImportInput').addEventListener('change', (e) => this.importSetup(e));
        document.getElementById('bankImportBtn').addEventListener('click', () => this.confirmBankImport());
        // Uzun variant tanlov maydoniga sig'maydi, ostida to'liq chiqadi
        document.getElementById('bankImportBody').addEventListener('change', (e) => {
            e.target.parentElement.querySelector('small').textContent = e.target.selectedOptions[0].text;
        });
        document.getElementById('warrantySerial').addEventListener('keydown', (e) => {
            if (e.key === 'Enter') this.lookupWarranty();
        });
        document.getElementById('warrantyLookupBtn').addEventListener('click', () => this.lookupWarranty());
        document.getElementById('warrantyForm').addEventListener('submit', (e) => this.handleAddClaim(e));
        document.getElementById('warrantySearch').addEventListener('input', () => this.renderClaims());
        document.getElementById('warrantyFilter').addEventListener('change', () => this.renderClaims());
        document.getElementById('warrantyPartAddBtn').addEventListener('click', () => this.addWarrantyPart());
        document.getElementById('warrantyResult').addEventListener('change', () => this.toggleWarrantyParts());
        document.getElementById('warrantyCloseForm').addEventListener('submit', (e) => this.handleCloseClaim(e));
        this.onScan('movementScan', (code) => this.scanMovement(code));
        this.onScan('orderScan', (code) => this.scanOrder(code));
        document.getElementById('productForm').addEventListener('keydown', (e) => {
            // Skaner koddan keyin Enter yuboradi - yarim to'ldirilgan forma saqlanib ketmasin
            if (e.key === 'Enter' && e.target.id === 'productBarcode') e.preventDefault();
        });
        document.getElementById('stageTests').addEventListener('input', () => this.checkTests());
        document.getElementById('qualityPrintBtn').addEventListener('click', () => this.printQualityDocument());
        document.getElementById('purchaseExportBtn').addEventListener('click', () => this.exportPurchaseList());
        document.getElementById('orderForm').addEventListener('submit', (e) => this.handleAddOrder(e));
        document.getElementById('orderRows').addEventListener('input', () => this.updateOrderTotal());
        document.getElementById('addOrderRowBtn').addEventListener('click', () => this.addOrderRow());
        document.getElementById('saleSearch').addEventListener('input', () => this.renderSales());
        document.getElementById('saleFilter').addEventListener('change', () => this.renderSales());
        document.getElementById('saleInvoiceForm').addEventListener('submit', (e) => this.handleSaleInvoice(e));
        document.getElementById('salePaymentForm').addEventListener('submit', (e) => this.handleSalePayment(e));
        document.getElementById('saleDeliveryForm').addEventListener('submit', (e) => this.handleSaleDelivery(e));
        document.getElementById('saleCancelBtn').addEventListener('click', () => this.cancelSalePart('sale'));
        document.getElementById('userForm').addEventListener('submit', (e) => this.handleAddUser(e));
        document.getElementById('passwordForm').addEventListener('submit', (e) => this.handlePasswordSubmit(e));
        document.getElementById('changePasswordBtn').addEventListener('click', () => this.openPasswordModal());
        document.getElementById('settingsForm').addEventListener('submit', (e) => this.handleSaveSettings(e));
        // Currency admin forms (if present)
        if (document.getElementById('currencyForm')) {
            document.getElementById('currencyForm').addEventListener('submit', (e) => this.handleAddCurrency(e));
        }
        if (document.getElementById('exchangeRateForm')) {
            document.getElementById('exchangeRateForm').addEventListener('submit', (e) => this.handleAddExchangeRate(e));
        }

        // Inventory forms
        document.getElementById('productForm').addEventListener('submit', (e) => this.handleAddProduct(e));
        document.getElementById('stockMovementForm').addEventListener('submit', (e) => this.handleStockMovement(e));

        // Inventory buttons
        document.getElementById('addProductBtn').addEventListener('click', () => this.showAddProductModal());
        document.getElementById('stockInBtn').addEventListener('click', () => this.showStockMovementModal('in'));
        document.getElementById('stockOutBtn').addEventListener('click', () => this.showStockMovementModal('out'));
        document.getElementById('adjustStockBtn').addEventListener('click', () => this.showStockMovementModal('adjust'));

        // Inventory filters
        document.getElementById('productSearch').addEventListener('input', () => this.filterProducts());
        document.getElementById('categoryFilter').addEventListener('change', () => this.filterProducts());
        document.getElementById('stockFilter').addEventListener('change', () => this.filterProducts());

        // Clients/suppliers search
        document.getElementById('clientSearch')?.addEventListener('input', () => this.displayClients());
        document.getElementById('supplierSearch')?.addEventListener('input', () => this.displaySuppliers());

        // Modal close buttons
        document.querySelectorAll('.close:not(#confirmModalClose)').forEach(closeBtn => {
            closeBtn.addEventListener('click', () => { closeBtn.closest('.modal').style.display = 'none'; });
        });

        // Close modals when clicking outside
        window.addEventListener('click', (e) => {
            if (e.target.id === 'confirmModal') {
                document.getElementById('confirmModalCancel').click();
                return;
            }
            if (e.target.classList.contains('modal')) {
                e.target.style.display = 'none';
            }
        });

        // Close modals with Escape key (login modal excluded - it can't be dismissed without logging in)
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape') return;
            if (document.getElementById('confirmModal').classList.contains('active')) {
                document.getElementById('confirmModalCancel').click();
                return;
            }
            // Hujjat oynasi dona yoki savdo oynasi ustida ochiladi - avval u yopiladi
            const opened = ['qualityModal', 'addProductModal', 'stockMovementModal', 'unitModal', 'passwordModal', 'saleModal', 'barcodeModal', 'warrantyModal', 'bankImportModal']
                .map(id => document.getElementById(id)).find(modal => modal.style.display === 'block');
            if (opened) opened.style.display = 'none';
        });

        // Transaction filters
        document.getElementById('applyFilter').addEventListener('click', () => this.filterTransactions());
        document.getElementById('filterSearch')?.addEventListener('input', () => this.filterTransactions());
        document.getElementById('clearFilter')?.addEventListener('click', () => this.clearTransactionFilters());
        document.getElementById('transAmount')?.addEventListener('input', () => this.updateTransactionAmountPreview());

        // Elektron hujjatlar almashinuvi (Savdo o'rnida)
        document.getElementById('docExchangeTypeFilter')?.addEventListener('change', () => this.displayDocumentExchange());
        document.getElementById('docExchangeStatusFilter')?.addEventListener('change', () => this.displayDocumentExchange());
        document.getElementById('docExchangeSearch')?.addEventListener('input', () => this.displayDocumentExchange());

        // Sayt harakatlari tarixi
        document.getElementById('activitySearch')?.addEventListener('input', () => this.displayActivityLog());
        document.getElementById('activityRefreshBtn')?.addEventListener('click', () => this.loadActivityLog());

        // Production actions
        document.getElementById('productionForm').addEventListener('submit', (e) => this.handleAddProductionOrder(e));
        document.getElementById('unitForm').addEventListener('submit', (e) => this.handleAddUnits(e));
        document.getElementById('unitMonth').addEventListener('change', () => this.loadUnitSummary());
        document.getElementById('unitSearch').addEventListener('input', () => this.renderUnits());
        document.getElementById('unitStatusFilter').addEventListener('change', () => this.renderUnits());
        document.getElementById('stageForm').addEventListener('submit', (e) => this.handleStageSubmit(e));
        document.getElementById('stageResult').addEventListener('change', () => this.toggleDefectField());
        document.getElementById('addMaterialRowBtn').addEventListener('click', () => this.addProductionMaterialRow());
        document.getElementById('productionRecipeSelect').addEventListener('change', () => this.applySelectedRecipe());
        document.getElementById('loadRecipeBtn').addEventListener('click', () => this.applySelectedRecipe());
        document.getElementById('productionQuantity').addEventListener('input', () => {
            const recipeId = document.getElementById('productionRecipeSelect').value;
            if (recipeId) {
                this.applySelectedRecipe();
            } else {
                this.updateProductionCostPreview();
            }
        });
        document.getElementById('productionOverheadCost')?.addEventListener('input', () => this.updateProductionCostPreview());
        document.getElementById('recipeForm').addEventListener('submit', (e) => this.handleSaveRecipe(e));
        document.getElementById('addRecipeMaterialRowBtn').addEventListener('click', () => this.addRecipeMaterialRow());

        // Report period selector
        document.querySelectorAll('input[name="period"]').forEach(radio => {
            radio.addEventListener('change', (e) => this.handlePeriodChange(e));
        });

        document.getElementById('generateReport').addEventListener('click', () => this.generateReport());
        document.getElementById('exportReport').addEventListener('click', () => this.exportReport());

        // Soliq hisobotlari davr selektori
        document.querySelectorAll('input[name="taxPeriod"]').forEach(radio => {
            radio.addEventListener('change', (e) => this.handleTaxPeriodChange(e));
        });
        document.getElementById('generateTaxReport')?.addEventListener('click', () => this.generateTaxReports());
        document.getElementById('printTaxReport')?.addEventListener('click', () => window.print());

        // Backup/Restore
        document.getElementById('backupData').addEventListener('click', () => this.backupData());
        document.getElementById('restoreData').addEventListener('click', () => {
            document.getElementById('restoreInput').click();
        });
        document.getElementById('restoreInput').addEventListener('change', (e) => this.restoreData(e));
        document.getElementById('clearData').addEventListener('click', () => this.clearAllData());

        // Set today's date for date inputs
        const today = new Date().toISOString().split('T')[0];
        document.getElementById('transDate').value = today;

        document.getElementById('employeeForm').addEventListener('submit', (e) => this.handleAddEmployee(e));
        document.getElementById('payrollForm').addEventListener('submit', (e) => this.handleAddPayrollRecord(e));
        // Set up payroll controls
        document.getElementById('addEmployeeBtn')?.addEventListener('click', (e) => {
            e.preventDefault();
            document.getElementById('employeeForm').requestSubmit();
        });

        // Excel import/export
        this.setupExcelToolbar('products', this.exportProductsToExcel, this.importProductsFromExcel);
        this.setupExcelToolbar('clients', this.exportClientsToExcel, this.importClientsFromExcel);
        this.setupExcelToolbar('suppliers', this.exportSuppliersToExcel, this.importSuppliersFromExcel);
        this.setupExcelToolbar('transactions', this.exportTransactionsToExcel, this.importTransactionsFromExcel);
        this.setupExcelToolbar('employees', this.exportEmployeesToExcel, this.importEmployeesFromExcel);

        // Elektron hujjatlar almashinuvi — soliq.uz/Didox "docs_<STIR>.xlsx" formatiga moslashtirilgan,
        // shuning uchun generic setupExcelToolbar() o'rniga alohida ulanadi (bespoke shablon/format).
        document.getElementById('docExchangeTemplateBtn')?.addEventListener('click', () => excelManager.downloadDocExchangeTemplate());
        document.getElementById('docExchangeExportBtn')?.addEventListener('click', () => this.exportDocumentExchangeToExcel());
        document.getElementById('docExchangeImportBtn')?.addEventListener('click', () => document.getElementById('docExchangeImportInput')?.click());
        document.getElementById('docExchangeImportInput')?.addEventListener('change', (e) => this.importDocumentExchangeFromExcel(e));

        // Mijozlar/Yetkazib beruvchilar — davr bo'yicha qarzdorlik-haqdorlik grafigi va Excel hisoboti
        document.getElementById('clientsBalanceReportBtn')?.addEventListener('click', () => this.exportPartyBalanceReport('client'));
        document.getElementById('suppliersBalanceReportBtn')?.addEventListener('click', () => this.exportPartyBalanceReport('supplier'));
        document.getElementById('clientsBalanceFrom')?.addEventListener('change', () => this.renderPartyBalanceChart('client'));
        document.getElementById('clientsBalanceTo')?.addEventListener('change', () => this.renderPartyBalanceChart('client'));
        document.getElementById('suppliersBalanceFrom')?.addEventListener('change', () => this.renderPartyBalanceChart('supplier'));
        document.getElementById('suppliersBalanceTo')?.addEventListener('change', () => this.renderPartyBalanceChart('supplier'));

        // Documents (Hujjatlar)
        document.getElementById('companyInfoForm')?.addEventListener('submit', (e) => this.handleSaveCompanyInfo(e));
        document.getElementById('documentType')?.addEventListener('change', () => this.renderDocumentDynamicFields());
        document.getElementById('docReconPartyType')?.addEventListener('change', () => this.updateReconciliationPartyDropdown());
        document.getElementById('documentForm')?.addEventListener('submit', (e) => this.handleGenerateDocument(e));
        document.getElementById('printDocumentBtn')?.addEventListener('click', () => window.print());
        document.getElementById('saveDocumentBtn')?.addEventListener('click', () => this.handleSaveDocument());
    }

    // entityPrefix mos keladi HTML id'lariga: <entityPrefix>TemplateBtn/ExportBtn/ImportBtn/ImportInput
    setupExcelToolbar(entityPrefix, exportFn, importFn) {
        const templateBtn = document.getElementById(`${entityPrefix}TemplateBtn`);
        const exportBtn = document.getElementById(`${entityPrefix}ExportBtn`);
        const importBtn = document.getElementById(`${entityPrefix}ImportBtn`);
        const importInput = document.getElementById(`${entityPrefix}ImportInput`);

        templateBtn?.addEventListener('click', () => excelManager.downloadTemplate(entityPrefix));
        exportBtn?.addEventListener('click', () => exportFn.call(this));
        importBtn?.addEventListener('click', () => importInput?.click());
        importInput?.addEventListener('change', (e) => importFn.call(this, e));
    }

    switchTab(tabName) {
        if (!this.allowedTabs().includes(tabName)) return;
        // Hide all tabs
        document.querySelectorAll('.tab-content').forEach(tab => {
            tab.classList.remove('active');
        });

        // Show selected tab
        const selectedTab = document.getElementById(tabName);
        if (selectedTab) {
            selectedTab.classList.add('active');
        }

        // Update active button
        document.querySelectorAll('.nav-btn').forEach(btn => {
            btn.classList.remove('active');
            if (btn.dataset.tab === tabName) {
                btn.classList.add('active');
            }
        });

        this.currentTab = tabName;

        // Load content for tab (promise qaytariladi, kerak bo'lsa chaqiruvchi await qila oladi)
        if (tabName === 'dashboard') {
            return this.loadDashboard();
        } else if (tabName === 'inventory') {
            return this.loadInventory();
        } else if (tabName === 'clients') {
            this.editingClientId = null;
            document.getElementById('clientForm').reset();
            const clientSubmitBtn = document.querySelector('#clientForm button[type="submit"]');
            if (clientSubmitBtn) clientSubmitBtn.textContent = 'Qo\'shish';
            return this.displayClients();
        } else if (tabName === 'suppliers') {
            this.editingSupplierId = null;
            document.getElementById('supplierForm').reset();
            const supplierSubmitBtn = document.querySelector('#supplierForm button[type="submit"]');
            if (supplierSubmitBtn) supplierSubmitBtn.textContent = 'Qo\'shish';
            return this.displaySuppliers();
        } else if (tabName === 'transactions') {
            return this.displayTransactions();
        } else if (tabName === 'orders') {
            return this.loadOrders();
        } else if (tabName === 'prodreport') {
            return this.loadProductionReport();
        } else if (tabName === 'warranty') {
            return this.loadWarranty();
        } else if (tabName === 'sales') {
            return this.loadSales();
        } else if (tabName === 'payroll') {
            return this.loadPayroll();
        } else if (tabName === 'production') {
            return this.loadProduction();
        } else if (tabName === 'settings') {
            return this.loadSettings();
        } else if (tabName === 'documents') {
            return this.loadDocuments();
        } else if (tabName === 'company') {
            return this.loadCompanyInfoForm();
        } else if (tabName === 'activity') {
            return this.loadActivityLog();
        }
    }

    // SAVDO: buyurtma -> sotuv -> to'lov -> yetkazish
    async loadOrders() {
        [this.sales, this.saleProducts, this.settings] = await Promise.all([api.getSales(), api.getProducts(), api.getSettings()]);
        const clients = await api.getClients();
        const select = document.getElementById('orderClient');
        const current = select.value;
        select.innerHTML = '<option value="">-- Tanlang --</option>'
            + clients.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
        select.value = current;
        if (!document.getElementById('orderDate').value) document.getElementById('orderDate').value = this.today();
        if (!document.querySelector('#orderRows .material-row')) this.addOrderRow();
        this.updateOrderTotal();
        this.renderSales();
    }

    today() {
        const d = new Date();
        return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');
    }

    addOrderRow() {
        const row = document.createElement('div');
        row.className = 'material-row';
        row.innerHTML = `
            <div class="form-grid material-row-grid">
                <div><label>Mahsulot:</label><select class="order-product" required>
                    <option value="">-- Tanlang --</option>
                    ${this.saleProducts.map(p => `<option value="${esc(p.id)}">${esc(p.name)} (qoldiq ${esc(p.stock || 0)} ${esc(p.unit || '')})</option>`).join('')}
                </select></div>
                <div><label>Miqdor:</label><input type="number" class="order-quantity" min="0" step="any" value="1" required></div>
                <div><label>Narxi (QQSsiz, so'm):</label><input type="number" class="order-price" min="0" step="any" required></div>
                <div class="material-row-actions"><button type="button" class="btn btn-danger">O'chirish</button></div>
            </div>`;
        row.querySelector('.order-product').addEventListener('change', (e) => {
            const product = this.saleProducts.find(p => p.id === e.target.value);
            row.querySelector('.order-price').value = (product && product.sellingPrice) || '';
            this.updateOrderTotal();
        });
        row.querySelector('button').addEventListener('click', () => {
            row.remove();
            if (!document.querySelector('#orderRows .material-row')) this.addOrderRow();
            this.updateOrderTotal();
        });
        document.getElementById('orderRows').appendChild(row);
    }

    orderLines() {
        return [...document.querySelectorAll('#orderRows .material-row')].map(row => ({
            productId: row.querySelector('.order-product').value,
            quantity: row.querySelector('.order-quantity').value,
            price: row.querySelector('.order-price').value
        }));
    }

    updateOrderTotal() {
        const subtotal = this.orderLines().reduce((sum, l) => sum + (parseFloat(l.quantity) || 0) * (parseFloat(l.price) || 0), 0);
        const vatRate = this.settings.taxRegime === 'soddalashtirilgan' ? 0 : parseFloat(this.settings.taxVAT) || 0;
        document.getElementById('orderTotal').textContent =
            `${this.formatNumber(subtotal)} + QQS ${vatRate}% = ${this.formatNumber(subtotal * (1 + vatRate / 100))} so'm`;
    }

    async handleAddOrder(e) {
        e.preventDefault();
        let sale;
        try {
            sale = await this.withLoading(document.getElementById('orderSubmitBtn'), () => api.addSale({
                clientId: document.getElementById('orderClient').value,
                date: document.getElementById('orderDate').value,
                dueDate: document.getElementById('orderDueDate').value,
                description: document.getElementById('orderDescription').value.trim(),
                lineItems: this.orderLines()
            }));
        } catch (err) {
            this.showMessage(err.message, 'error');
            return;
        }
        document.getElementById('orderForm').reset();
        document.getElementById('orderRows').innerHTML = '';
        await this.loadOrders();
        this.showMessage(`${sale.number} ochildi`, 'success');
        await this.openSale(sale.id);
    }

    saleStatus(sale) {
        return { open: '🟡 Buyurtma', sold: '📦 Sotildi, yetkazilmagan', delivered: '✅ Yetkazildi' }[sale.status];
    }

    renderSales() {
        const inBase = (s) => s.remaining * s.rate;
        const sold = this.sales.filter(s => s.status !== 'open');
        document.getElementById('salesOpenCount').textContent = this.sales.length - sold.length;
        document.getElementById('salesDebt').textContent = this.formatNumber(sold.reduce((sum, s) => sum + inBase(s), 0));
        document.getElementById('salesUndelivered').textContent = this.sales.filter(s => s.status === 'sold').length;

        const search = document.getElementById('saleSearch').value.trim().toLowerCase();
        const filter = document.getElementById('saleFilter').value;
        const rows = this.sales.filter(s => (!filter || (filter === 'debt' ? s.status !== 'open' && s.remaining > 0 : s.status === filter))
            && (!search || [s.number, s.invoice?.number, s.clientName, ...s.lineItems.flatMap(l => l.serials || [])]
                .some(v => String(v || '').toLowerCase().includes(search))));
        document.getElementById('salesTableBody').innerHTML = rows.map(s => {
            const late = s.status === 'open' && s.dueDate && s.dueDate < this.today();
            return `
                <tr>
                    <td><strong>${esc(s.number)}</strong>${s.invoice && s.orderId ? `<br><small>${esc(s.invoice.number)}</small>` : ''}</td>
                    <td>${esc(s.clientName || '-')}</td>
                    <td>${esc(String(s.date).split('T')[0])}${s.status === 'open' && s.dueDate ? `<br><small>${late ? '⚠️ muddati o\'tgan: ' : 'muddat: '}${esc(s.dueDate)}</small>` : ''}</td>
                    <td>${esc(this.formatCurrency(s.total, s.currency))}</td>
                    <td>${esc(this.formatCurrency(s.paid, s.currency))}</td>
                    <td>${s.remaining > 0 ? `<strong>${esc(this.formatCurrency(s.remaining, s.currency))}</strong>` : '0'}</td>
                    <td>${this.saleStatus(s)}${s.material?.shortages.length ? '<br><small>⚠️ material yetmaydi</small>' : ''}</td>
                    <td><button class="btn btn-secondary" style="padding: 0.4rem 0.8rem; font-size: 0.8rem;" onclick="app.openSale('${esc(s.id)}')">Ochish</button></td>
                </tr>`;
        }).join('') || '<tr><td colspan="8" class="empty-state">Savdo yo\'q</td></tr>';
    }

    async openSale(id) {
        try {
            this.renderSale(await api.getSaleById(id));
        } catch (err) {
            this.showMessage(err.message, 'error');
            return;
        }
        document.getElementById('saleModal').style.display = 'block';
    }

    renderSale(sale) {
        this.currentSale = sale;
        const money = (v) => esc(this.formatCurrency(v, sale.currency));
        const show = (elementId, visible) => { document.getElementById(elementId).style.display = visible ? '' : 'none'; };
        document.getElementById('saleModalTitle').textContent = `${sale.number} — ${sale.clientName || 'Mijozsiz'}`;
        document.getElementById('saleInfo').innerHTML = `
            <p>${this.saleStatus(sale)}${sale.invoice ? ` · ${esc(sale.invoice.number)}, ${esc(String(sale.invoice.date).split('T')[0])}` : ''}</p>
            ${sale.description ? `<p>${esc(sale.description)}</p>` : ''}
            ${sale.material?.toProduce.length ? `<p>🏭 Ishlab chiqarish kerak: ${esc(this.materialText(sale.material.toProduce))}</p>` : ''}
            ${sale.material?.shortages.length ? `<p>⚠️ <strong>Sotib olish kerak:</strong> ${esc(this.materialText(sale.material.shortages))}</p>`
                : (sale.material?.toProduce.length ? '<p>✅ Material yetarli va band qilindi</p>' : '')}
            ${sale.invoice?.deliveredAt ? `<p>Yetkazildi: ${esc([sale.invoice.deliveredAt.split('T')[0], sale.invoice.deliveryAddress, sale.invoice.deliveredTo].filter(Boolean).join(', '))}</p>` : ''}
            <table class="transactions-table">
                <thead><tr><th>Mahsulot</th><th>Miqdor</th><th>Narxi</th><th>Summa</th></tr></thead>
                <tbody>${sale.lineItems.map(l => `<tr>
                    <td>${esc(l.productName)}${(l.serials || []).map(n => `<br><small>${esc(n)}</small> ${this.qualityButtons(n, true)}`).join('')}</td>
                    <td>${esc(l.quantity)} ${esc(l.unit)}</td><td>${money(l.price)}</td><td>${money(l.quantity * l.price)}</td></tr>`).join('')}</tbody>
            </table>
            <p>QQS ${esc(sale.vatRate || 0)}%: ${money(sale.vatAmount || 0)}. Jami: <strong>${money(sale.total)}</strong>.
               To'langan: ${money(sale.paid)}. Qoldiq: <strong>${money(sale.remaining)}</strong></p>`;

        show('saleInvoiceForm', sale.status === 'open');
        if (sale.status === 'open') {
            document.getElementById('saleInvoiceDate').value = this.today();
            document.getElementById('saleUnits').innerHTML = Object.entries(sale.availableUnits).filter(([, units]) => units.length).map(([productId, units]) => `
                <div><strong>${esc(sale.lineItems.find(l => l.productId === productId).productName)}: seriya raqamini belgilang</strong>
                    <div class="sale-units">${units.map(u => `<label><input type="checkbox" value="${esc(u.id)}"> ${esc(u.serial)}</label>`).join('')}</div>
                </div>`).join('');
        }

        document.getElementById('salePayments').innerHTML = sale.payments.map(p => `<tr>
            <td>${esc(String(p.date).split('T')[0])}</td><td>${money(p.amount)}</td><td>${esc(p.description)}</td>
            <td>${this.canSeeCost() ? `<button class="btn btn-danger" style="padding: 0.4rem 0.8rem; font-size: 0.8rem;" onclick="app.cancelSalePart('payment', '${esc(p.id)}')">Bekor qilish</button>` : ''}</td></tr>`).join('')
            || '<tr><td colspan="4" class="empty-state">To\'lov yo\'q</td></tr>';
        show('saleUnlinked', sale.unlinked?.length > 0);
        document.getElementById('saleUnlinkedBody').innerHTML = (sale.unlinked || []).map(t => `<tr>
            <td>${esc(String(t.date).split('T')[0])}</td><td>${money(t.amount)}</td><td>${t.type === 'income' ? 'Daromad' : 'Avans'}: ${esc(t.description)}</td>
            <td><button class="btn btn-primary" style="padding: 0.4rem 0.8rem; font-size: 0.8rem;" onclick="app.linkPayment('${esc(t.id)}')">Bog'lash</button></td></tr>`).join('');
        show('salePaymentForm', sale.remaining > 0);
        document.getElementById('salePaymentForm').reset();
        document.getElementById('salePaymentAmount').value = sale.remaining;
        document.getElementById('salePaymentDate').value = this.today();

        show('saleDeliveryForm', sale.status === 'sold');
        document.getElementById('saleDeliveryForm').reset();
        document.getElementById('saleDeliveryDate').value = this.today();

        const cancelBtn = document.getElementById('saleCancelBtn');
        cancelBtn.style.display = this.canDelete() ? '' : 'none';
        cancelBtn.textContent = sale.invoice ? 'Sotuvni bekor qilish' : 'Buyurtmani bekor qilish';
    }

    // Savdo oynasidagi amal: bajaradi, oynani va ro'yxatni yangilaydi
    async saleAction(action, message) {
        const { id } = this.currentSale;
        try {
            await action(id);
        } catch (err) {
            // Yetishmagan mahsulotlar ro'yxati uzun bo'lishi mumkin
            await this.alertDialog(err.message, 'Bajarilmadi');
            return false;
        }
        await this.loadOrders();
        this.showMessage(message, 'success');
        if (this.sales.some(s => s.id === id)) await this.openSale(id);
        else document.getElementById('saleModal').style.display = 'none';
        return true;
    }

    handleSaleInvoice(e) {
        e.preventDefault();
        const unitIds = [...document.querySelectorAll('#saleUnits input:checked')].map(i => i.value);
        const date = document.getElementById('saleInvoiceDate').value;
        return this.withLoading(document.getElementById('saleInvoiceBtn'),
            () => this.saleAction((id) => api.invoiceSale(id, { date, unitIds }), 'Sotildi, ombordan chiqarildi'));
    }

    handleSalePayment(e) {
        e.preventDefault();
        const value = (name) => document.getElementById(`salePayment${name}`).value;
        const payment = { amount: value('Amount'), date: value('Date'), method: value('Method'), note: value('Note').trim() };
        return this.withLoading(document.getElementById('salePaymentBtn'),
            () => this.saleAction((id) => api.addSalePayment(id, payment), 'To\'lov yozildi'));
    }

    handleSaleDelivery(e) {
        e.preventDefault();
        const value = (name) => document.getElementById(`saleDelivery${name}`).value.trim();
        const data = { date: value('Date'), address: value('Address'), receiver: value('Receiver') };
        return this.withLoading(document.getElementById('saleDeliveryBtn'),
            () => this.saleAction((id) => api.deliverSale(id, data), 'Yetkazildi deb belgilandi'));
    }

    async cancelSalePart(part, paymentId) {
        const sale = this.currentSale;
        const kind = part === 'payment' ? 'payment' : (sale.invoice ? 'invoice' : 'order');
        const question = {
            payment: 'To\'lov bekor qilinsinmi?',
            invoice: 'Sotuv bekor qilinsinmi? Mahsulot omborga qaytadi.',
            order: 'Buyurtma bekor qilinsinmi?'
        }[kind];
        if (!(await this.confirmDialog(question))) return;
        await this.saleAction(() => ({
            payment: () => api.deleteTransaction(paymentId),
            invoice: () => api.deleteInvoice(sale.invoice.id),
            order: () => api.deleteSale(sale.id)
        })[kind](), 'Bekor qilindi');
    }

    // DOCUMENTS (Hujjatlar)
    async loadDocuments() {
        await this.updateDocumentClientDropdown();
        await this.updateDocumentInvoiceDropdown();
        const dateField = document.getElementById('documentDate');
        if (dateField && !dateField.value) {
            dateField.value = new Date().toISOString().split('T')[0];
        }
        this.renderDocumentDynamicFields();
        document.getElementById('documentPreviewSection').style.display = 'none';
    }

    async loadCompanyInfoForm() {
        const info = await api.getCompanyInfo();
        document.getElementById('companyLegalForm').value = info.companyLegalForm || 'MChJ';
        document.getElementById('companyName').value = info.companyName || '';
        document.getElementById('companyStir').value = info.companyStir || '';
        document.getElementById('companyOked').value = info.companyOked || '';
        document.getElementById('companyAddress').value = info.companyAddress || '';
        document.getElementById('companyPhone').value = info.companyPhone || '';
        document.getElementById('companyBankName').value = info.companyBankName || '';
        document.getElementById('companyBankAccount').value = info.companyBankAccount || '';
        document.getElementById('companyMfo').value = info.companyMfo || '';
        document.getElementById('companyDirector').value = info.companyDirector || '';
        document.getElementById('companyAccountant').value = info.companyAccountant || '';
    }

    async handleSaveCompanyInfo(e) {
        e.preventDefault();
        const info = {
            companyLegalForm: document.getElementById('companyLegalForm').value,
            companyName: document.getElementById('companyName').value.trim(),
            companyStir: document.getElementById('companyStir').value.trim(),
            companyOked: document.getElementById('companyOked').value.trim(),
            companyAddress: document.getElementById('companyAddress').value.trim(),
            companyPhone: document.getElementById('companyPhone').value.trim(),
            companyBankName: document.getElementById('companyBankName').value.trim(),
            companyBankAccount: document.getElementById('companyBankAccount').value.trim(),
            companyMfo: document.getElementById('companyMfo').value.trim(),
            companyDirector: document.getElementById('companyDirector').value.trim(),
            companyAccountant: document.getElementById('companyAccountant').value.trim()
        };
        try {
            await api.updateCompanyInfo(info);
        } catch (err) {
            this.showMessage('Saqlashda xato: ' + err.message, 'error');
            return;
        }
        await this.updateHeaderOrgName();
        this.showMessage('Korxona rekvizitlari saqlandi', 'success');
    }

    // Interfeys yuqorisidagi sarlavhani tashkilot nomiga moslashtirish
    async updateHeaderOrgName() {
        const titleEl = document.getElementById('headerTitle');
        const subtitleEl = document.getElementById('headerSubtitle');
        if (!titleEl || !subtitleEl) return;
        let info;
        try {
            info = await api.getCompanyInfo();
        } catch (err) {
            return;
        }
        if (info.companyName) {
            titleEl.textContent = `🏢 ${info.companyName}`;
            subtitleEl.textContent = 'Ombor Boshqaruv Tizimi';
        } else {
            titleEl.textContent = '🏢 Ombor Boshqaruv Tizimi';
            subtitleEl.textContent = 'Mukammal buxgalteriya hisobi va oson ombor boshqaruvi';
        }
    }

    // SAYT HARAKATLARI TARIXI — serverdagi har bir muvaffaqiyatli POST/PUT/DELETE avtomatik qayd etiladi
    activityActionLabel(method) {
        const labels = { POST: "➕ Qo'shildi", PUT: '✏️ Yangilandi', DELETE: "🗑️ O'chirildi" };
        return labels[method] || method;
    }

    async loadActivityLog() {
        this.activityLogCache = await api.getActivityLog(200);
        this.displayActivityLog();
    }

    displayActivityLog() {
        const tbody = document.getElementById('activityTableBody');
        if (!tbody) return;
        const rows = this.activityLogCache || [];
        const search = (document.getElementById('activitySearch')?.value || '').toLowerCase().trim();

        const filtered = search
            ? rows.filter(r => `${r.displayName || ''} ${r.username || ''} ${r.description || ''}`.toLowerCase().includes(search))
            : rows;

        tbody.innerHTML = '';
        if (filtered.length === 0) {
            tbody.innerHTML = '<tr><td colspan="4" class="empty-state">Hozircha harakatlar tarixi bo\'sh</td></tr>';
            return;
        }

        filtered.forEach(r => {
            const row = document.createElement('tr');
            const when = new Date(r.createdAt);
            const whenStr = isNaN(when.getTime()) ? r.createdAt : when.toLocaleString('uz-UZ');
            row.innerHTML = `
                <td>${whenStr}</td>
                <td>${esc(r.displayName || r.username || 'Noma\'lum')}</td>
                <td>${this.activityActionLabel(r.method)}</td>
                <td>${esc(r.description || '')}</td>
            `;
            tbody.appendChild(row);
        });
    }

    async updateDocumentClientDropdown() {
        const select = document.getElementById('documentClient');
        if (!select) return;
        const clients = await api.getClients();
        const cur = select.value;
        select.innerHTML = '<option value="">-- Tanlang --</option>';
        clients.forEach(c => {
            const opt = document.createElement('option');
            opt.value = c.id;
            opt.textContent = c.name;
            select.appendChild(opt);
        });
        select.value = cur;
    }

    async updateDocumentInvoiceDropdown() {
        const select = document.getElementById('documentInvoice');
        if (!select) return;
        const [invoices, clients] = await Promise.all([api.getInvoices(), api.getClients()]);
        const clientMap = new Map(clients.map(c => [c.id, c]));
        const cur = select.value;
        select.innerHTML = '<option value="">-- Tanlang --</option>';
        invoices.forEach(inv => {
            const client = clientMap.get(inv.clientId);
            const opt = document.createElement('option');
            opt.value = inv.id;
            opt.textContent = `${inv.number} — ${client ? client.name : ''} (${this.formatNumber(inv.total)} ${inv.currency || "so'm"})`;
            select.appendChild(opt);
        });
        select.value = cur;
    }

    async updateReconciliationPartyDropdown() {
        const select = document.getElementById('docReconParty');
        const partyType = document.getElementById('docReconPartyType').value;
        if (!select) return;
        const list = partyType === 'supplier' ? await api.getSuppliers() : await api.getClients();
        const cur = select.value;
        select.innerHTML = '<option value="">-- Tanlang --</option>';
        list.forEach(p => {
            const opt = document.createElement('option');
            opt.value = p.id;
            opt.textContent = p.name;
            select.appendChild(opt);
        });
        select.value = cur;
    }

    renderDocumentDynamicFields() {
        const type = document.getElementById('documentType').value;
        const container = document.getElementById('documentDynamicFields');
        const invoiceFieldWrap = document.getElementById('documentInvoiceField');
        const clientFieldWrap = document.getElementById('documentClientField');
        const reconciliationFieldWrap = document.getElementById('documentReconciliationFields');
        container.innerHTML = '';

        if (!type) {
            invoiceFieldWrap.style.display = 'none';
            clientFieldWrap.style.display = 'none';
            reconciliationFieldWrap.style.display = 'none';
            return;
        }

        const config = documentManager.fieldConfigs[type];
        invoiceFieldWrap.style.display = config.needsInvoice ? '' : 'none';
        clientFieldWrap.style.display = config.needsClient ? '' : 'none';
        reconciliationFieldWrap.style.display = config.needsReconciliation ? '' : 'none';
        if (config.needsReconciliation) {
            this.updateReconciliationPartyDropdown();
            const today = new Date().toISOString().split('T')[0];
            const fromField = document.getElementById('docReconFrom');
            const toField = document.getElementById('docReconTo');
            if (!toField.value) toField.value = today;
            if (!fromField.value) fromField.value = new Date(new Date().getFullYear(), 0, 1).toISOString().split('T')[0];
        }

        if (config.fields.length > 0) {
            const grid = document.createElement('div');
            grid.className = 'form-grid';
            config.fields.forEach(f => {
                const wrap = document.createElement('div');
                const placeholderAttr = f.placeholder ? ` placeholder="${f.placeholder}"` : '';
                wrap.innerHTML = `<label>${f.label}:</label><input type="${f.type}" id="${f.id}"${placeholderAttr}>`;
                grid.appendChild(wrap);
            });
            container.appendChild(grid);
        }
    }

    async handleGenerateDocument(e) {
        e.preventDefault();
        const type = document.getElementById('documentType').value;
        if (!type) {
            this.showMessage('Hujjat turini tanlang', 'error');
            return;
        }

        const companyInfo = await api.getCompanyInfo();
        const company = {
            legalForm: companyInfo.companyLegalForm, name: companyInfo.companyName, stir: companyInfo.companyStir,
            oked: companyInfo.companyOked, address: companyInfo.companyAddress, phone: companyInfo.companyPhone,
            bankName: companyInfo.companyBankName, bankAccount: companyInfo.companyBankAccount, mfo: companyInfo.companyMfo,
            director: companyInfo.companyDirector, accountant: companyInfo.companyAccountant
        };
        if (!company.name) {
            this.showMessage("Avval korxona rekvizitlarini to'ldiring", 'error');
            return;
        }

        const date = document.getElementById('documentDate').value || new Date().toISOString().split('T')[0];
        const clientId = document.getElementById('documentClient').value;
        const invoiceId = document.getElementById('documentInvoice').value;
        const [clientById, invoice, products] = await Promise.all([
            clientId ? api.getClientById(clientId).catch(() => null) : null,
            invoiceId ? api.getInvoiceById(invoiceId).catch(() => null) : null,
            api.getProducts()
        ]);
        let effectiveClient = clientById;
        const productMap = new Map(products.map(p => [p.id, p]));

        let items = null;
        let currency = null;
        if (invoice) {
            items = (invoice.lineItems || []).map(li => {
                const product = productMap.get(li.productId);
                const serials = li.serials ? ` (seriya raqami: ${li.serials.join(', ')})` : '';
                return { name: (product ? product.name : li.productId) + serials, quantity: li.quantity, price: li.price };
            });
            currency = invoice.currency;
            if (!effectiveClient && invoice.clientId) effectiveClient = await api.getClientById(invoice.clientId).catch(() => null);
        }

        const number = `${type.toUpperCase()}-${Date.now()}`;
        const contractAmountField = document.getElementById('docContractAmount');
        const cashAmountField = document.getElementById('docCashAmount');

        const data = {
            company,
            client: effectiveClient,
            date,
            number,
            items,
            currency,
            vatRate: invoice ? invoice.vatRate : (this.settings && this.settings.taxVAT) || 12,
            totals: invoice ? { vatAmount: invoice.vatAmount || 0, total: invoice.total } : null,
            subject: document.getElementById('docContractSubject')?.value.trim(),
            amount: parseFloat(contractAmountField?.value) || parseFloat(cashAmountField?.value) || 0,
            term: document.getElementById('docContractTerm')?.value.trim(),
            party: document.getElementById('docCashParty')?.value.trim(),
            basis: document.getElementById('docCashBasis')?.value.trim(),
            poaName: document.getElementById('docPoaName')?.value.trim(),
            poaPassport: document.getElementById('docPoaPassport')?.value.trim(),
            poaValidUntil: document.getElementById('docPoaValidUntil')?.value,
            poaAuthority: document.getElementById('docPoaAuthority')?.value.trim()
        };

        let reconPartyId = null;
        if (type === 'reconciliation-act') {
            const reconResult = await this.buildReconciliationData();
            if (!reconResult) return;
            Object.assign(data, reconResult.data);
            reconPartyId = reconResult.partyId;
        }

        const html = documentManager.build(type, data);
        document.getElementById('documentPreview').innerHTML = html;
        const previewSection = document.getElementById('documentPreviewSection');
        previewSection.style.display = '';
        previewSection.scrollIntoView({ behavior: 'smooth' });

        this.currentGeneratedDocument = {
            type, number, date,
            clientId: type === 'reconciliation-act'
                ? (data.reconPartyType === 'client' ? reconPartyId : null)
                : (effectiveClient ? effectiveClient.id : null),
            supplierId: type === 'reconciliation-act' && data.reconPartyType === 'supplier' ? reconPartyId : null,
            html,
            meta: type === 'invoice-faktura' && items && items.length
                ? { items, currency: currency || "so'm", vatRate: data.vatRate }
                : null
        };
    }

    // Solishtirma dalolatnoma uchun tanlangan kontragentning davr bo'yicha tranzaksiyalarini yig'ib, saldo hisoblaydi
    async buildReconciliationData() {
        const partyType = document.getElementById('docReconPartyType').value;
        const partyId = document.getElementById('docReconParty').value;
        const fromDate = document.getElementById('docReconFrom').value;
        const toDate = document.getElementById('docReconTo').value || new Date().toISOString().split('T')[0];

        if (!partyId) {
            this.showMessage('Kontragentni tanlang', 'error');
            return null;
        }

        const party = partyType === 'supplier'
            ? await api.getSupplierById(partyId).catch(() => null)
            : await api.getClientById(partyId).catch(() => null);

        const allTransactions = await api.getTransactions();
        const partyTransactions = allTransactions.filter(t =>
            partyType === 'supplier' ? t.supplierId === partyId : t.clientId === partyId
        );

        // Mijoz uchun: 'income' — mijozning bizga qarzi (Debet), 'payment' — mijozdan olingan to'lov (Kredit)
        // Yetkazib beruvchi uchun: 'expense' — bizning unga qarzimiz (Debet), 'income' — unga qilingan to'lov (Kredit)
        const toDebitCredit = (t) => {
            const isDebit = partyType === 'supplier' ? t.type === 'expense' : t.type === 'income';
            return {
                date: t.date,
                description: t.description || this.getCategoryLabel(t.category) || '',
                debit: isDebit ? (parseFloat(t.amount) || 0) : 0,
                credit: !isDebit ? (parseFloat(t.amount) || 0) : 0
            };
        };

        const before = partyTransactions.filter(t => fromDate && t.date < fromDate).map(toDebitCredit);
        const openingBalance = before.reduce((sum, r) => sum + r.debit - r.credit, 0);

        const rows = partyTransactions
            .filter(t => (!fromDate || t.date >= fromDate) && t.date <= toDate)
            .sort((a, b) => new Date(a.date) - new Date(b.date))
            .map(toDebitCredit);
        const closingBalance = rows.reduce((sum, r) => sum + r.debit - r.credit, openingBalance);

        return {
            partyId,
            data: {
                reconParty: party,
                reconPartyType: partyType,
                fromDate,
                toDate,
                openingBalance,
                rows,
                closingBalance
            }
        };
    }

    async handleSaveDocument() {
        if (!this.currentGeneratedDocument) {
            this.showMessage('Avval hujjatni shakllantiring', 'error');
            return;
        }
        try {
            await api.addDocument(this.currentGeneratedDocument);
        } catch (err) {
            this.showMessage('Saqlashda xato: ' + err.message, 'error');
            return;
        }
        this.showMessage('Hujjat saqlandi', 'success');
        await this.displayDocumentExchange();
    }

    async viewSavedDocument(id) {
        const doc = await api.getDocumentById(id).catch(() => null);
        if (!doc) return;
        if (this.currentTab !== 'documents') {
            await this.switchTab('documents');
        }
        document.getElementById('documentPreview').innerHTML = documentManager.sanitize(doc.html);
        const previewSection = document.getElementById('documentPreviewSection');
        previewSection.style.display = '';
        previewSection.scrollIntoView({ behavior: 'smooth' });
        this.currentGeneratedDocument = doc;
    }

    async deleteSavedDocument(id) {
        if (!(await this.confirmDialog("Hujjatni o'chirishni tasdiqlaysizmi?"))) return;
        try {
            await api.deleteDocument(id);
        } catch (err) {
            this.showMessage('O\'chirishda xato: ' + err.message, 'error');
            return;
        }
        await this.displayDocumentExchange();
    }

    // PAYROLL
    async loadPayroll() {
        // initialize forms and lists
        document.getElementById('employeeForm').reset();
        document.getElementById('payrollForm').reset();
        document.getElementById('payrollPeriod').value = new Date().toISOString().slice(0, 7);
        document.getElementById('employeesList').innerHTML = '';
        document.getElementById('payrollTableBody').innerHTML = '';
        await this.displayEmployees();
        await this.displayPayrollRecords();
        await this.updateEmployeeDropdowns();
    }

    async handleAddEmployee(e) {
        e.preventDefault();
        const emp = {
            name: document.getElementById('employeeName').value.trim(),
            position: document.getElementById('employeePosition').value.trim(),
            salary: parseFloat(document.getElementById('employeeSalary').value) || 0,
            taxRate: parseFloat(document.getElementById('employeeTaxRate').value) || 0
        };
        try {
            await api.addEmployee(emp);
        } catch (err) {
            this.showMessage('Xodim qo\'shishda xato: ' + err.message, 'error');
            return;
        }
        document.getElementById('employeeForm').reset();
        await this.displayEmployees();
        await this.updateEmployeeDropdowns();
        this.showMessage('Xodim qo\'shildi', 'success');
    }

    async displayEmployees() {
        const employees = await api.getEmployees();
        const container = document.getElementById('employeesList');
        container.innerHTML = '';
        if (employees.length === 0) {
            container.innerHTML = '<div class="empty-state"><p>Hali xodim qo\'shilmagan</p></div>';
            return;
        }
        employees.forEach(emp => {
            const item = document.createElement('div');
            item.className = 'list-item';
            item.innerHTML = `
                <h4>${esc(emp.name)}</h4>
                <p><strong>Lavozim:</strong> ${esc(emp.position || '-')} </p>
                <p><strong>Oyma-oy maosh:</strong> ${this.formatNumber(emp.salary)} so'm</p>
                <div class="list-item-actions">
                    <button class="btn btn-danger" onclick="app.deleteEmployee('${emp.id}')">O'chirish</button>
                </div>
            `;
            container.appendChild(item);
        });
    }

    async updateEmployeeDropdowns() {
        const employees = await api.getEmployees();
        const select = document.getElementById('payrollEmployee');
        if (!select) return;
        const current = select.value;
        select.innerHTML = '<option value="">-- Tanlang --</option>';
        employees.forEach(emp => {
            const option = document.createElement('option');
            option.value = emp.id;
            option.textContent = `${emp.name} — ${emp.position || ''}`;
            select.appendChild(option);
        });
        select.value = current;
    }

    async handleAddPayrollRecord(e) {
        e.preventDefault();
        const employeeId = document.getElementById('payrollEmployee').value;
        const period = document.getElementById('payrollPeriod').value;
        const bonus = parseFloat(document.getElementById('payrollBonus').value) || 0;
        const deductions = parseFloat(document.getElementById('payrollDeductions').value) || 0;
        if (!employeeId) { this.showMessage('Iltimos, xodimni tanlang', 'error'); return; }

        // JShDS/ISHV ajratish, netto hisoblash va ikkita xarajat tranzaksiyasini yaratish serverda amalga oshadi
        try {
            await api.addPayrollRecord({ employeeId, period, bonus, deductions });
        } catch (err) {
            this.showMessage('Ish haqi yozuvida xato: ' + err.message, 'error');
            return;
        }

        document.getElementById('payrollForm').reset();
        document.getElementById('payrollPeriod').value = period;
        await this.displayPayrollRecords();
        this.showMessage('Ish haqi yozuvi va xarajat tranzaksiyasi saqlandi', 'success');
    }

    async displayPayrollRecords() {
        const [records, employees] = await Promise.all([api.getPayroll(), api.getEmployees()]);
        records.sort((a,b) => new Date(b.date) - new Date(a.date));
        const empMap = new Map(employees.map(e => [e.id, e]));
        const tbody = document.getElementById('payrollTableBody');
        tbody.innerHTML = '';
        if (records.length === 0) {
            tbody.innerHTML = '<tr><td colspan="7" class="empty-state">Hali yozuv mavjud emas</td></tr>';
            this.displayPayrollSummary([]);
            return;
        }
        records.forEach(r => {
            const emp = empMap.get(r.employeeId);
            const row = document.createElement('tr');
            row.innerHTML = `
                <td>${new Date(r.date).toLocaleDateString('uz-UZ')}</td>
                <td>${esc(emp ? emp.name : 'Noma\'lum')}</td>
                <td>${esc(r.period)}</td>
                <td>${this.formatNumber(r.gross)} so'm</td>
                <td>${this.formatNumber((r.deductions || 0) + (r.tax || 0))} so'm</td>
                <td><strong>${this.formatNumber(r.net)} so'm</strong></td>
                <td><button class="btn btn-danger" onclick="app.deletePayrollRecord('${r.id}')">O'chirish</button></td>
            `;
            tbody.appendChild(row);
        });
        // Display payroll summary
        this.displayPayrollSummary(records);
    }

    displayPayrollSummary(records) {
        if (!records || records.length === 0) return;
        
        const totalGross = records.reduce((s, r) => s + (r.gross || 0), 0);
        const totalTax = records.reduce((s, r) => s + (r.tax || 0), 0);
        const totalSocialTax = records.reduce((s, r) => s + (r.socialTax || 0), 0);
        const totalDeductions = records.reduce((s, r) => s + (r.deductions || 0), 0);
        const totalNet = records.reduce((s, r) => s + (r.net || 0), 0);

        let summaryHTML = `
            <div class="summary-box">
                <h4>Ish haqi bo'yicha yakun:</h4>
                <p>Jami (bruto): ${this.formatNumber(totalGross)} so'm</p>
                <p>JShDS (xodimdan ushlangan): ${this.formatNumber(totalTax)} so'm</p>
                <p>Ijtimoiy soliq - ISHV (ish beruvchi to'laydi): ${this.formatNumber(totalSocialTax)} so'm</p>
                <p>Boshqa ajratmalar: ${this.formatNumber(totalDeductions)} so'm</p>
                <p><strong>Xodimlarga to'lanadigan (netto): ${this.formatNumber(totalNet)} so'm</strong></p>
                <p><strong>Ish beruvchi uchun jami xarajat: ${this.formatNumber(totalNet + totalSocialTax)} so'm</strong></p>
            </div>
        `;
        
        const summaryContainer = document.getElementById('payrollSummary');
        if (summaryContainer) {
            summaryContainer.innerHTML = summaryHTML;
        }
    }

    async deleteEmployee(empId) {
        if (!this.canDelete()) {
            this.showMessage('Faqat menejeri va administratorlar o\'chira oladi', 'error');
            return;
        }
        if (!(await this.confirmDialog('Xodimni o\'chirishni xohlaysizmi?'))) return;
        try {
            await api.deleteEmployee(empId);
        } catch (err) {
            this.showMessage('O\'chirishda xato: ' + err.message, 'error');
            return;
        }
        await this.displayEmployees();
        await this.updateEmployeeDropdowns();
        this.showMessage('Xodim o\'chirildi', 'success');
    }

    async deletePayrollRecord(id) {
        if (!this.canSeeCost()) {
            this.showMessage('Faqat menejeri va administratorlar o\'chira oladi', 'error');
            return;
        }
        if (!(await this.confirmDialog('Yozuvni o\'chirishni xohlaysizmi?'))) return;
        try {
            await api.deletePayrollRecord(id);
        } catch (err) {
            this.showMessage('O\'chirishda xato: ' + err.message, 'error');
            return;
        }
        await this.displayPayrollRecords();
        this.showMessage('Yozuv o\'chirildi', 'success');
    }

    // DASHBOARD
    async loadDashboard() {
        const [stats, products] = await Promise.all([api.getStatistics(), api.getProducts()]);

        document.getElementById('totalIncome').textContent = this.formatNumber(stats.totalIncome);
        document.getElementById('totalExpense').textContent = this.formatNumber(stats.totalExpense);
        document.getElementById('totalTax').textContent = this.formatNumber(stats.totalTax);
        document.getElementById('netProfit').textContent = this.formatNumber(stats.netProfit);

        // Inventory stats
        const totalValue = products.reduce((sum, p) => sum + (p.stock * p.purchasePrice), 0);
        const lowStockItems = products.filter(p => p.stock <= p.minStock && p.stock > 0).length;

        document.getElementById('dashboardInventoryValue').textContent = this.formatNumber(totalValue);
        document.getElementById('dashboardLowStock').textContent = lowStockItems;

        await this.displayRecentTransactions();
    }

    transactionType(trans) {
        return {
            income: { label: 'Daromad', color: '#10b981' },
            payment: { label: 'Mijoz to\'lovi', color: '#0e7490' }
        }[trans.type] || { label: 'Chiqim', color: '#ef4444' };
    }

    async displayRecentTransactions() {
        const all = await api.getTransactions();
        const recent = all.slice(0, 5);
        const tbody = document.getElementById('recentTableBody');
        tbody.innerHTML = '';

        if (recent.length === 0) {
            tbody.innerHTML = '<tr><td colspan="4" class="empty-state">Hali tranzaksiya mavjud emas</td></tr>';
            return;
        }

        recent.forEach(trans => {
            const row = document.createElement('tr');
            row.innerHTML = `
                <td>${new Date(trans.date).toLocaleDateString('uz-UZ')}</td>
                <td>${esc(trans.description)}</td>
                <td><span style="background: ${this.transactionType(trans).color}; color: white; padding: 0.25rem 0.75rem; border-radius: 0.25rem; font-size: 0.8rem;">
                    ${this.transactionType(trans).label}
                </span></td>
                <td>
                    <strong>${this.formatNumber(trans.amount)}${trans.currency ? ' ' + esc(trans.currency) : ' so\'m'}</strong>
                    ${trans.amount_base ? `<div style="font-size:0.85rem;color:#666;">(${this.formatNumber(trans.amount_base)} so'm bazada)</div>` : ''}
                </td>
            `;
            tbody.appendChild(row);
        });
    }

    // MIJOZLAR/YETKAZIB BERUVCHILAR QARZDORLIK GRAFIGI — tanlangan davr uchun, "Mijozlar_<boshi>_<oxiri>.xlsx"
    // Excel hisobotidagi bilan bir xil hisob-kitob (Boshlanish qoldig'i + Debet - Kredit = Yakuniy qoldiq)
    // asosida, shu grafik pastroqdagi "📊 Davr bo'yicha Excel hisobot" bilan har doim mos keladi.
    async renderPartyBalanceChart(kind) {
        const isSupplier = kind === 'supplier';
        const chartEl = document.getElementById(isSupplier ? 'suppliersBalanceChart' : 'clientsBalanceChart');
        const summaryEl = document.getElementById(isSupplier ? 'suppliersBalanceSummary' : 'clientsBalanceSummary');
        if (!chartEl) return;

        const fromInput = document.getElementById(isSupplier ? 'suppliersBalanceFrom' : 'clientsBalanceFrom');
        const toInput = document.getElementById(isSupplier ? 'suppliersBalanceTo' : 'clientsBalanceTo');
        if (fromInput && !fromInput.value) fromInput.value = `${new Date().getFullYear()}-01-01`;
        if (toInput && !toInput.value) toInput.value = new Date().toISOString().split('T')[0];
        const fromDate = fromInput?.value || '';
        const toDate = toInput?.value || '';

        const [parties, transactions] = await Promise.all([
            isSupplier ? api.getSuppliers() : api.getClients(),
            api.getTransactions()
        ]);

        const balances = parties
            .map(p => ({ name: p.name, ...this.computePartyPeriodBalance(transactions, p.id, isSupplier, fromDate, toDate) }))
            .filter(p => Math.abs(p.closing) > 0.5)
            .sort((a, b) => Math.abs(b.closing) - Math.abs(a.closing));

        const totalDebt = balances.filter(p => p.closing > 0).reduce((s, p) => s + p.closing, 0);
        const totalCredit = balances.filter(p => p.closing < 0).reduce((s, p) => s + Math.abs(p.closing), 0);
        const debtLabel = isSupplier ? "Bizning qarzimiz (ularga)" : 'Mijozlar qarzi (bizga)';
        const creditLabel = isSupplier ? "Ortiqcha to'langan (ular qaytarishi kerak)" : "Ortiqcha to'lov (biz qaytarishimiz kerak)";

        if (summaryEl) {
            summaryEl.innerHTML = `
                <div class="stat-chip balance-chip-debt"><strong>${this.formatNumber(totalDebt)}</strong> so'm — ${debtLabel}</div>
                <div class="stat-chip balance-chip-credit"><strong>${this.formatNumber(totalCredit)}</strong> so'm — ${creditLabel}</div>
            `;
        }

        if (balances.length === 0) {
            chartEl.innerHTML = `<p class="empty-state">Tanlangan davrda qarzdorlik yoki ortiqcha to'lov aniqlanmadi.</p>`;
            return;
        }

        const TOP_N = 15;
        const shown = balances.slice(0, TOP_N);
        const maxAbs = Math.max(...shown.map(p => Math.abs(p.closing)));

        let rows = shown.map(p => {
            const pct = maxAbs ? Math.round((Math.abs(p.closing) / maxAbs) * 100) : 0;
            const cls = p.closing > 0 ? 'balance-bar-debt' : 'balance-bar-credit';
            const tag = p.closing > 0 ? (isSupplier ? 'qarzimiz' : 'qarzi bor') : "ortiqcha to'lov";
            const detail = `Boshlanish: ${this.formatNumber(p.opening)} | Debet: ${this.formatNumber(p.debit)} | Kredit: ${this.formatNumber(p.credit)}`;
            return `
                <div class="balance-chart-row" title="${detail}">
                    <div class="balance-chart-label">${esc(p.name)}</div>
                    <div class="balance-chart-track">
                        <div class="balance-chart-bar ${cls}" style="width:${pct}%"></div>
                    </div>
                    <div class="balance-chart-value">${this.formatNumber(Math.abs(p.closing))} so'm <span class="balance-chart-tag">${tag}</span></div>
                </div>`;
        }).join('');

        if (balances.length > TOP_N) {
            rows += `<p class="excel-hint">... yana ${balances.length - TOP_N} ta kontragent (eng yuqori ${TOP_N} tasi ko'rsatilmoqda)</p>`;
        }

        chartEl.innerHTML = rows;
    }

    // Bitta kontragent uchun davr bo'yicha boshlang'ich qoldiq (fromDate'dan oldingi barcha tranzaksiyalar) +
    // davr ichidagi Debet/Kredit + yakuniy qoldiq. buildReconciliationData() dagi bitta-kontragentli hisob-kitobning
    // barcha mijoz/yetkazib beruvchi bo'yicha umumlashtirilgan varianti.
    computePartyPeriodBalance(transactions, partyId, isSupplier, fromDate, toDate) {
        let opening = 0, debit = 0, credit = 0;
        transactions.forEach(t => {
            const matches = isSupplier ? t.supplierId === partyId : t.clientId === partyId;
            if (!matches) return;
            const isDebit = isSupplier ? t.type === 'expense' : t.type === 'income';
            const amount = parseFloat(t.amount) || 0;
            const tDate = t.date ? String(t.date).split('T')[0] : '';
            if (fromDate && tDate < fromDate) {
                opening += isDebit ? amount : -amount;
            } else if (!toDate || tDate <= toDate) {
                if (isDebit) debit += amount; else credit += amount;
            }
        });
        return { opening, debit, credit, closing: opening + debit - credit };
    }

    // "Mijozlar_<boshi>_<oxiri>.xlsx" andazasi bo'yicha har bir kontragentning davr boshi/oxiri qoldig'ini Excel'ga chiqaradi
    async exportPartyBalanceReport(kind) {
        const isSupplier = kind === 'supplier';
        const fromInput = document.getElementById(isSupplier ? 'suppliersBalanceFrom' : 'clientsBalanceFrom');
        const toInput = document.getElementById(isSupplier ? 'suppliersBalanceTo' : 'clientsBalanceTo');
        const fromDate = fromInput?.value || `${new Date().getFullYear()}-01-01`;
        const toDate = toInput?.value || new Date().toISOString().split('T')[0];
        if (fromInput) fromInput.value = fromDate;
        if (toInput) toInput.value = toDate;

        if (fromDate > toDate) {
            this.showMessage("Davr boshi davr oxiridan keyin bo'lishi mumkin emas", 'error');
            return;
        }

        const [parties, transactions] = await Promise.all([
            isSupplier ? api.getSuppliers() : api.getClients(),
            api.getTransactions()
        ]);

        const rows = parties
            .map(p => ({ name: p.name, stir: p.stir, ...this.computePartyPeriodBalance(transactions, p.id, isSupplier, fromDate, toDate) }))
            .filter(r => Math.abs(r.opening) > 0.5 || Math.abs(r.debit) > 0.5 || Math.abs(r.credit) > 0.5)
            .sort((a, b) => Math.abs(b.closing) - Math.abs(a.closing));

        if (rows.length === 0) {
            this.showMessage("Tanlangan davrda hech qanday kontragent bo'yicha harakat topilmadi", 'error');
            return;
        }

        excelManager.exportPartyBalanceReport(kind, rows, fromDate, toDate);
        this.showMessage(`${rows.length} ta kontragent bo'yicha hisobot Excel'ga yuklab olindi`, 'success');
    }

    // CLIENTS
    async handleAddClient(e) {
        e.preventDefault();

        const client = {
            name: document.getElementById('clientName').value,
            stir: document.getElementById('clientSTIR').value,
            bankAccount: document.getElementById('clientBankAccount').value,
            mfo: document.getElementById('clientMfo').value,
            phone: document.getElementById('clientPhone').value,
            address: document.getElementById('clientAddress').value
        };

        const submitBtn = document.querySelector('#clientForm button[type="submit"]');
        try {
            await this.withLoading(submitBtn, async () => {
                if (this.editingClientId) {
                    await api.updateClient(this.editingClientId, client);
                } else {
                    await api.addClient(client);
                }
            });
        } catch (err) {
            this.showMessage('Mijozni saqlashda xato: ' + err.message, 'error');
            return;
        }

        const wasEditing = !!this.editingClientId;
        this.editingClientId = null;
        submitBtn.textContent = 'Qo\'shish';
        document.getElementById('clientForm').reset();

        await this.displayClients();
        await this.updateClientDropdowns();
        await this.updateSupplierDropdowns();

        this.showMessage(wasEditing ? 'Mijoz muvaffaqiyatli yangilandi' : 'Mijoz muvaffaqiyatli qo\'shildi', 'success');
    }

    async displayClients(searchTerm) {
        await this.renderPartyBalanceChart('client');

        const term = (searchTerm !== undefined ? searchTerm : (document.getElementById('clientSearch')?.value || '')).toLowerCase();
        let clients = await api.getClients();
        if (term) {
            clients = clients.filter(c => (c.name || '').toLowerCase().includes(term));
        }
        const container = document.getElementById('clientsList');
        container.innerHTML = '';

        if (clients.length === 0) {
            container.innerHTML = `<div class="empty-state"><p>${term ? 'Shartga mos mijoz topilmadi' : 'Hali mijoz qo\'shilmagan'}</p></div>`;
            return;
        }

        clients.forEach(client => {
            const item = document.createElement('div');
            item.className = 'list-item';
            item.innerHTML = `
                <h4>${esc(client.name)}</h4>
                <p><strong>STIR:</strong> ${esc(client.stir || 'Belgilanmagan')}</p>
                <p><strong>Xisob raqami:</strong> ${esc(client.bankAccount || 'Belgilanmagan')}</p>
                <p><strong>MFO:</strong> ${esc(client.mfo || 'Belgilanmagan')}</p>
                <p><strong>Telefon:</strong> ${esc(client.phone || 'Belgilanmagan')}</p>
                <p><strong>Manzil:</strong> ${esc(client.address || 'Belgilanmagan')}</p>
                <div class="list-item-actions">
                    <button class="btn btn-secondary" onclick="app.editClient('${client.id}')">Tahrirlash</button>
                    <button class="btn btn-danger" onclick="app.deleteClient('${client.id}')">O'chirish</button>
                </div>
            `;
            container.appendChild(item);
        });
    }

    async updateClientDropdowns() {
        const clients = await api.getClients();
        const transSelect = document.getElementById('transClient');
        const transValue = transSelect ? transSelect.value : '';

        if (transSelect) {
            transSelect.innerHTML = '<option value="">-- Tanlang --</option>';
        }

        clients.forEach(client => {
            if (!transSelect) return;
            const option = document.createElement('option');
            option.value = client.id;
            option.textContent = client.name;
            transSelect.appendChild(option);
        });

        if (transSelect) transSelect.value = transValue;
    }

    async deleteClient(clientId) {
        if (!this.canDelete()) {
            this.showMessage('Faqat menejeri va administratorlar o\'chira oladi', 'error');
            return;
        }
        if (await this.confirmDialog('Ushbu mijozni o\'chirishga ishonch hosil qildingizmi?')) {
            try {
                await api.deleteClient(clientId);
            } catch (err) {
                this.showMessage('O\'chirishda xato: ' + err.message, 'error');
                return;
            }
            await this.displayClients();
            await this.updateClientDropdowns();
            this.showMessage('Mijoz muvaffaqiyatli o\'chirildi', 'success');
        }
    }

    async editClient(clientId) {
        const client = await api.getClientById(clientId);
        if (!client) return;

        document.getElementById('clientName').value = client.name || '';
        document.getElementById('clientSTIR').value = client.stir || '';
        document.getElementById('clientBankAccount').value = client.bankAccount || '';
        document.getElementById('clientMfo').value = client.mfo || '';
        document.getElementById('clientPhone').value = client.phone || '';
        document.getElementById('clientAddress').value = client.address || '';

        this.editingClientId = clientId;
        const submitBtn = document.querySelector('#clientForm button[type="submit"]');
        if (submitBtn) submitBtn.textContent = 'Yangilash';
        document.getElementById('clientForm').scrollIntoView({ behavior: 'smooth' });
    }

    // SUPPLIERS
    async handleAddSupplier(e) {
        e.preventDefault();

        const supplier = {
            name: document.getElementById('supplierName').value,
            stir: document.getElementById('supplierSTIR').value,
            bankAccount: document.getElementById('supplierBankAccount').value,
            mfo: document.getElementById('supplierMfo').value,
            phone: document.getElementById('supplierPhone').value,
            address: document.getElementById('supplierAddress').value,
            productType: document.getElementById('supplierProductType').value
        };

        const submitBtn = document.querySelector('#supplierForm button[type="submit"]');
        try {
            await this.withLoading(submitBtn, async () => {
                if (this.editingSupplierId) {
                    await api.updateSupplier(this.editingSupplierId, supplier);
                } else {
                    await api.addSupplier(supplier);
                }
            });
        } catch (err) {
            this.showMessage('Yetkazib beruvchini saqlashda xato: ' + err.message, 'error');
            return;
        }

        const wasEditing = !!this.editingSupplierId;
        this.editingSupplierId = null;
        submitBtn.textContent = 'Qo\'shish';
        document.getElementById('supplierForm').reset();

        await this.displaySuppliers();
        await this.updateSupplierDropdowns();

        this.showMessage(wasEditing ? 'Yetkazib beruvchi muvaffaqiyatli yangilandi' : 'Yetkazib beruvchi muvaffaqiyatli qo\'shildi', 'success');
    }

    async displaySuppliers(searchTerm) {
        await this.renderPartyBalanceChart('supplier');

        const term = (searchTerm !== undefined ? searchTerm : (document.getElementById('supplierSearch')?.value || '')).toLowerCase();
        let suppliers = await api.getSuppliers();
        if (term) {
            suppliers = suppliers.filter(s => (s.name || '').toLowerCase().includes(term));
        }
        const container = document.getElementById('suppliersList');
        container.innerHTML = '';

        if (suppliers.length === 0) {
            container.innerHTML = `<div class="empty-state"><p>${term ? 'Shartga mos yetkazib beruvchi topilmadi' : 'Hali yetkazib beruvchi qo\'shilmagan'}</p></div>`;
            return;
        }

        suppliers.forEach(supplier => {
            const item = document.createElement('div');
            item.className = 'list-item';
            item.innerHTML = `
                <h4>${esc(supplier.name)}</h4>
                <p><strong>STIR:</strong> ${esc(supplier.stir || 'Belgilanmagan')}</p>
                <p><strong>Xisob raqami:</strong> ${esc(supplier.bankAccount || 'Belgilanmagan')}</p>
                <p><strong>MFO:</strong> ${esc(supplier.mfo || 'Belgilanmagan')}</p>
                <p><strong>Telefon:</strong> ${esc(supplier.phone || 'Belgilanmagan')}</p>
                <p><strong>Mahsulot turi:</strong> ${esc(this.getProductTypeLabel(supplier.productType))}</p>
                <p><strong>Manzil:</strong> ${esc(supplier.address || 'Belgilanmagan')}</p>
                <div class="list-item-actions">
                    <button class="btn btn-secondary" onclick="app.editSupplier('${supplier.id}')">Tahrirlash</button>
                    <button class="btn btn-danger" onclick="app.deleteSupplier('${supplier.id}')">O'chirish</button>
                </div>
            `;
            container.appendChild(item);
        });
    }

    async updateSupplierDropdowns() {
        const suppliers = await api.getSuppliers();
        const select = document.getElementById('transSupplier');
        const currentValue = select.value;

        select.innerHTML = '<option value="">-- Tanlang --</option>';

        suppliers.forEach(supplier => {
            const option = document.createElement('option');
            option.value = supplier.id;
            option.textContent = supplier.name;
            select.appendChild(option);
        });

        select.value = currentValue;
    }

    async deleteSupplier(supplierId) {
        if (!this.canDelete()) {
            this.showMessage('Faqat menejeri va administratorlar o\'chira oladi', 'error');
            return;
        }
        if (await this.confirmDialog('Ushbu yetkazib beruvchini o\'chirishga ishonch hosil qildingizmi?')) {
            try {
                await api.deleteSupplier(supplierId);
            } catch (err) {
                this.showMessage('O\'chirishda xato: ' + err.message, 'error');
                return;
            }
            await this.displaySuppliers();
            await this.updateSupplierDropdowns();
            this.showMessage('Yetkazib beruvchi muvaffaqiyatli o\'chirildi', 'success');
        }
    }

    async editSupplier(supplierId) {
        const supplier = await api.getSupplierById(supplierId);
        if (!supplier) return;

        document.getElementById('supplierName').value = supplier.name || '';
        document.getElementById('supplierSTIR').value = supplier.stir || '';
        document.getElementById('supplierBankAccount').value = supplier.bankAccount || '';
        document.getElementById('supplierMfo').value = supplier.mfo || '';
        document.getElementById('supplierPhone').value = supplier.phone || '';
        document.getElementById('supplierAddress').value = supplier.address || '';
        document.getElementById('supplierProductType').value = supplier.productType || '';

        this.editingSupplierId = supplierId;
        const submitBtn = document.querySelector('#supplierForm button[type="submit"]');
        if (submitBtn) submitBtn.textContent = 'Yangilash';
        document.getElementById('supplierForm').scrollIntoView({ behavior: 'smooth' });
    }

    // PRODUCTION
    async loadProduction() {
        const today = new Date().toISOString().split('T')[0];
        document.getElementById('productionForm').reset();
        document.getElementById('productionDate').value = today;
        document.getElementById('materialUsageRows').innerHTML = '';
        await this.addProductionMaterialRow();
        await this.updateProductionDropdowns();
        await this.loadRecipeManagement();
        await this.displayProductionOrders();
        await this.updateProductionCostPreview();
        document.getElementById('unitForm').reset();
        document.getElementById('unitDate').value = today;
        document.getElementById('unitMonth').value ||= today.slice(0, 7);
        await this.loadUnits();
    }

    // SERIYALI ISHLAB CHIQARISH (seriya raqami, 8 bosqich)
    async loadUnits() {
        const [units, stages, products] = await Promise.all([
            api.getProductionUnits(), api.getProductionStages(), api.getProducts()
        ]);
        this.units = units;
        this.stages = stages;
        this.unitProductNames = new Map(products.map(p => [p.id, p.name]));
        this.renderUnits();
        await this.loadProductionDemand();
        await this.loadUnitSummary();
    }

    async loadProductionDemand() {
        const { toProduce } = await api.getMaterialPlan();
        document.getElementById('demandSection').style.display = toProduce.length ? '' : 'none';
        document.getElementById('demandTableBody').innerHTML = toProduce.map(p => `
            <tr>
                <td>${esc(p.name)}</td>
                <td><strong>${esc(p.quantity)} ${esc(p.unit)}</strong></td>
                <td>${esc(p.dueDate || '-')}</td>
                <td>${esc(p.orders.join(', '))}</td>
                <td>${p.missing.length ? `⚠️ Yetmaydi: ${esc(this.materialText(p.missing))}` : '✅ Band qilingan'}</td>
            </tr>`).join('');
    }

    materialText(items) {
        return items.map(m => `${m.name} ${m.quantity} ${m.unit}`.trim()).join(', ');
    }

    // Tannarx faqat menejer va administratorga ko'rinadi (server ham boshqalarga bermaydi)
    async loadUnitSummary() {
        const section = document.getElementById('unitSummarySection');
        const month = document.getElementById('unitMonth').value;
        section.style.display = this.canSeeCost() ? '' : 'none';
        if (!this.canSeeCost() || !month) return;
        const s = await api.getProductionSummary(month);
        const money = (v) => `${this.formatNumber(v)} so'm`;
        document.getElementById('unitSummary').innerHTML = `
            <p><strong>Tayyor:</strong> ${s.done} dona</p>
            <p><strong>Yaroqsiz:</strong> ${s.scrapped} dona (${s.scrapRate.toFixed(1)}%), yo'qotish ${money(s.scrapLoss)}</p>
            <p><strong>O'rtacha mehnat:</strong> ${s.avgHours.toFixed(1)} soat (norma ${this.stages.reduce((t, x) => t + x.normHours, 0)})</p>
            <p><strong>Bir dona o'rtacha tannarxi:</strong> ${money(s.avgCost)}</p>
            ${s.scrapLoss > 0 && s.done > 0 ? `<p><strong>Yaroqsiz donalar yo'qotishi bilan:</strong> ${money(s.avgCostWithScrap)}</p>` : ''}`;
    }

    renderUnitCost(cost) {
        const section = document.getElementById('unitCostSection');
        section.style.display = cost ? '' : 'none';
        if (!cost) return;
        const rows = [['Material', 'material'], ['Ish haqi (ijtimoiy soliq bilan)', 'labor'], ['Elektr', 'energy'],
            ['Brak (qayta ishlash)', 'defect'], ['Umumiy xarajat ulushi', 'overhead'], ['Jami', 'total']];
        const fmt = (v) => this.formatNumber(v);
        document.getElementById('unitCostBody').innerHTML = rows.map(([label, key]) => {
            const cell = (v) => (key === 'total' ? `<strong>${v}</strong>` : v);
            return `<tr><td>${cell(label)}</td><td>${cell(fmt(cost.planned[key]))}</td><td>${cell(fmt(cost.actual[key]))}</td></tr>`;
        }).join('') + `<tr><td>Soat</td><td>${cost.planned.hours}</td><td>${Math.round(cost.actual.hours * 100) / 100}</td></tr>`;
    }

    renderUnits() {
        const search = document.getElementById('unitSearch').value.trim().toLowerCase();
        const status = document.getElementById('unitStatusFilter').value;
        const nameOf = (u) => this.unitProductNames.get(u.productId) || 'Noma\'lum';
        const rows = (this.units || []).filter(u => (!status || u.status === status)
            && (!search || `${u.serial} ${nameOf(u)} ${u.description || ''}`.toLowerCase().includes(search)));

        const tbody = document.getElementById('unitTableBody');
        if (rows.length === 0) {
            tbody.innerHTML = '<tr><td colspan="6" class="empty-state">Bu holatda dona yo\'q</td></tr>';
            return;
        }
        const btn = 'style="padding: 0.4rem 0.8rem; font-size: 0.8rem;"';
        tbody.innerHTML = rows.map(u => {
            const stage = this.stages[u.currentStage - 1];
            const label = u.status === 'done' ? (u.sold ? '🛒 Sotilgan' : '✅ Tayyor')
                : `${u.status === 'scrapped' ? '❌ Yaroqsiz: ' : ''}${u.currentStage}/${this.stages.length} ${stage.name}`;
            return `
                <tr>
                    <td><strong>${esc(u.serial)}</strong>${u.description ? `<br><small>${esc(u.description)}</small>` : ''}</td>
                    <td>${esc(nameOf(u))}</td>
                    <td>${new Date(u.date).toLocaleDateString('uz-UZ')}</td>
                    <td>${esc(label)}</td>
                    <td>${this.formatNumber(u.materialCost || 0)} so'm</td>
                    <td>
                        <button class="btn btn-secondary" ${btn} onclick="app.openUnit('${u.id}')">${u.status === 'in_progress' ? 'Bosqich' : 'Tarix'}</button>
                        ${u.status === 'in_progress' ? `<button class="btn btn-danger" ${btn} onclick="app.cancelUnit('${u.id}')">Bekor qilish</button>` : ''}
                    </td>
                </tr>`;
        }).join('');
    }

    async handleAddUnits(e) {
        e.preventDefault();
        let units;
        try {
            units = await this.withLoading(document.getElementById('unitSubmitBtn'), () => api.addProductionUnits({
                recipeId: document.getElementById('unitRecipe').value,
                quantity: document.getElementById('unitQuantity').value,
                date: document.getElementById('unitDate').value,
                description: document.getElementById('unitDescription').value.trim()
            }));
        } catch (err) {
            // Yetishmagan materiallar ro'yxati uzun bo'lishi mumkin - 3 soniyalik xabar o'rniga oyna
            await this.alertDialog(err.message, 'Ishga tushirib bo\'lmadi');
            return;
        }
        const serials = units.map(u => u.serial);
        await this.loadProduction();
        this.showMessage(`Ishga tushirildi: ${serials[0]}${serials.length > 1 ? ` – ${serials[serials.length - 1]}` : ''}`, 'success');
    }

    async openUnit(unitId) {
        let unit, employees;
        try {
            [unit, employees] = await Promise.all([api.getProductionUnit(unitId), api.getEmployees()]);
        } catch (err) {
            this.showMessage('Donani ochishda xato: ' + err.message, 'error');
            return;
        }
        this.openedUnit = unit;
        document.getElementById('unitModalTitle').textContent = `${unit.serial} — ${this.unitProductNames.get(unit.productId) || 'Noma\'lum'}`;

        const form = document.getElementById('stageForm');
        form.style.display = unit.status === 'in_progress' ? '' : 'none';
        if (unit.status === 'in_progress') {
            const stage = this.stages[unit.currentStage - 1];
            form.reset();
            this.autoDefect = '';
            document.getElementById('stageFormTitle').textContent = `${stage.stage}-bosqich: ${stage.name} (norma ${stage.normHours} soat)`;
            document.getElementById('stageEmployee').innerHTML =
                `<option value="">${employees.length ? '-- Tanlang --' : 'Avval xodim qo\'shing'}</option>` +
                employees.map(emp => `<option value="${emp.id}">${esc(emp.name)}${emp.position ? ` (${esc(emp.position)})` : ''}</option>`).join('');
            this.toggleDefectField();
        }

        this.renderTestFields(unit);
        document.getElementById('unitDocuments').innerHTML = unit.log.some(l => l.result === 'pass' && l.tests.length) ? this.qualityButtons(unit.serial) : '';
        this.renderUnitCost(unit.cost);

        const results = { pass: '✅ Bajarildi', rework: '🔁 Brak', scrap: '❌ Yaroqsiz' };
        document.getElementById('unitLogBody').innerHTML = unit.log.length === 0
            ? '<tr><td colspan="5" class="empty-state">Hali yozuv yo\'q</td></tr>'
            : unit.log.map(l => `
                <tr>
                    <td>${new Date(l.createdAt).toLocaleString('uz-UZ')}</td>
                    <td>${l.stage}. ${esc(this.stages[l.stage - 1].name)}</td>
                    <td>${esc(l.employeeName)}</td>
                    <td>${l.hours === null ? '' : l.hours}</td>
                    <td>${results[l.result]}${l.defectReason ? `: ${esc(l.defectReason)}` : ''}${l.note ? `<br><small>${esc(l.note)}</small>` : ''}${l.tests.map(t => `<br><small>${t.passed ? '✅' : '❌'} ${esc(t.name)}: ${esc(documentManager.testValue(t))}</small>`).join('')}</td>
                </tr>`).join('');
        document.getElementById('unitModal').style.display = 'block';
    }

    // SIFAT: sinov maydonlari (me'yorlar serverdan keladi, yakuniy tekshiruv ham serverda)
    renderTestFields(unit) {
        const stage = this.stages[unit.currentStage - 1];
        this.stageTests = (unit.status === 'in_progress' && stage.tests) || [];
        const field = (t) => {
            const limit = t.equals !== undefined ? `aniq ${t.equals}` : (t.max !== undefined ? `≤ ${t.max}` : `≥ ${t.min}`);
            const id = `test_${t.key}`;
            const input = t.yes
                ? `<select id="${id}"><option value="">-- Tanlang --</option><option value="true">Ha, tovush yo'q</option><option value="false">Tovush bor</option></select>`
                : `<input type="number" id="${id}" min="0" step="any">`;
            return `<div><label for="${id}">${esc(t.name)}<br><small>${esc(t.label)}${t.yes ? '' : `, ${esc(t.unit)} (${esc(limit)}${t.perTonUnit ? ` ${esc(t.perTonUnit)}` : ''}${t.optional ? ', ixtiyoriy' : ''})`} <span id="${id}_mark"></span></small></label>${input}</div>`;
        };
        document.getElementById('stageTests').innerHTML = this.stageTests.length
            ? `<h4>Sinov natijalari</h4><div class="form-grid">${this.stageTests.map(field).join('')}</div>` : '';
    }

    readTests() {
        return Object.fromEntries(this.stageTests.map(t => {
            const { value } = document.getElementById(`test_${t.key}`);
            return [t.key, t.yes && value ? value === 'true' : value];
        }));
    }

    // Me'yordan chetdagi sinovlarni belgilaydi va natijani "Brak"ka o'tkazadi
    checkTests() {
        const values = this.readTests();
        const failed = this.stageTests.filter(t => {
            const mark = document.getElementById(`test_${t.key}_mark`);
            mark.textContent = '';
            if (values[t.key] === '') return false;
            let value = values[t.key];
            if (!t.yes) {
                value = parseFloat(value);
                if (t.perTon) {
                    const mass = parseFloat(values[t.perTon]);
                    if (!(mass > 0)) return false;
                    value = value * 1000 / mass;
                }
            }
            const passed = t.yes ? value : !((t.max !== undefined && value > t.max + 1e-9) || (t.min !== undefined && value < t.min)
                || (t.equals !== undefined && value !== t.equals));
            mark.textContent = `${passed ? '✅' : '❌'}${t.perTon ? ` ${Math.round(value * 100) / 100} ${t.perTonUnit}` : ''}`;
            return !passed;
        });
        const result = document.getElementById('stageResult');
        const defect = document.getElementById('stageDefect');
        const auto = failed.length ? `Sinovdan o'tmadi: ${failed.map(t => `${t.name} (${t.label.toLowerCase()})`).join('; ')}` : '';
        const untouched = defect.value === '' || defect.value === this.autoDefect;
        if (failed.length && result.value === 'pass') result.value = 'rework';
        // Xato yozilgan qiymat tuzatilsa, avtomatik qo'yilgan "Brak" ham qaytariladi
        if (!failed.length && this.autoDefect && untouched && result.value === 'rework') result.value = 'pass';
        if (untouched) defect.value = auto;
        this.autoDefect = auto;
        this.toggleDefectField();
    }

    qualityButtons(serial, sold = false) {
        const button = (type, label) => `<button type="button" class="btn btn-secondary" style="padding: 0.3rem 0.7rem; font-size: 0.8rem;" onclick="app.openQualityDocument('${type}', '${esc(serial)}')">${label}</button>`;
        return `${button('test-report', '📋 Bayonnoma')} ${button('passport', '📘 Pasport')}${sold ? ` ${button('warranty-card', '🛡️ Kafolat taloni')}` : ''}`;
    }

    async openQualityDocument(type, serial) {
        try {
            const [unit, companyInfo] = await Promise.all([
                type === 'warranty-card' ? api.getWarrantyUnit(serial) : api.getQuality(serial), api.getCompanyInfo()]);
            this.showPrintPreview(documentManager.build(type, { unit, company: this.companyInfoToDocCompany(companyInfo) }),
                `${{ passport: 'Pasport', 'test-report': 'Bayonnoma', 'warranty-card': 'Kafolat' }[type]}_${serial}`);
        } catch (err) {
            await this.alertDialog(err.message, 'Hujjat ochilmadi');
        }
    }

    // Brauzer PDF fayl nomini sahifa sarlavhasidan oladi
    printQualityDocument() {
        const title = document.title;
        document.title = this.qualityFileName;
        window.print();
        document.title = title;
    }

    toggleDefectField() {
        const isDefect = document.getElementById('stageResult').value !== 'pass';
        document.getElementById('stageDefectGroup').style.display = isDefect ? '' : 'none';
        document.getElementById('stageDefect').required = isDefect;
    }

    async handleStageSubmit(e) {
        e.preventDefault();
        const unit = this.openedUnit;
        const result = document.getElementById('stageResult').value;
        if (result === 'scrap' && !(await this.confirmDialog(`${unit.serial} yaroqsiz deb yopiladi. Sarflangan material omborga qaytmaydi. Davom etilsinmi?`))) return;

        let updated;
        try {
            updated = await this.withLoading(document.getElementById('stageSubmitBtn'), () => api.recordProductionStage(unit.id, {
                stage: unit.currentStage, result,
                employeeId: document.getElementById('stageEmployee').value,
                hours: document.getElementById('stageHours').value,
                defectReason: document.getElementById('stageDefect').value,
                note: document.getElementById('stageNote').value.trim(),
                ...(this.stageTests.length && { tests: this.readTests() })
            }));
        } catch (err) {
            await this.alertDialog(err.message, 'Bosqich saqlanmadi');
            return;
        }

        if (updated.status === 'in_progress') {
            await this.loadUnits();
            await this.openUnit(unit.id);
            this.showMessage(result === 'pass' ? `${unit.currentStage}-bosqich yopildi` : 'Brak qayd etildi', 'success');
        } else {
            document.getElementById('unitModal').style.display = 'none';
            await this.loadProduction();
            this.showMessage(updated.status === 'done' ? `${unit.serial} tayyor, omborga qo'shildi` : `${unit.serial} yaroqsiz deb yopildi`, 'success');
        }
    }

    async cancelUnit(unitId) {
        if (!this.canDelete()) {
            this.showMessage('Faqat menejer va administratorlar bekor qila oladi', 'error');
            return;
        }
        if (!(await this.confirmDialog('Dona bekor qilinadi va materiali omborga qaytadi. Davom etilsinmi?'))) return;
        try {
            await api.deleteProductionUnit(unitId);
        } catch (err) {
            this.showMessage('Bekor qilishda xato: ' + err.message, 'error');
            return;
        }
        await this.loadProduction();
        this.showMessage('Dona bekor qilindi, material omborga qaytdi', 'success');
    }

    async updateProductionDropdowns() {
        const products = await api.getProducts();

        const productionSelect = document.getElementById('productionProduct');
        const recipeSelects = [document.getElementById('productionRecipeSelect'), document.getElementById('unitRecipe')];
        const recipeProductSelect = document.getElementById('recipeProductSelect');

        [productionSelect, recipeProductSelect].forEach(select => {
            if (!select) return;
            const currentValue = select.value;
            select.innerHTML = '<option value="">-- Tanlang --</option>';
            products.forEach(product => {
                const option = document.createElement('option');
                option.value = product.id;
                option.textContent = `${product.name} (${product.stock || 0} ${product.unit})`;
                select.appendChild(option);
            });
            select.value = currentValue;
        });

        const recipes = await api.getProductionRecipes();
        for (const recipeSelect of recipeSelects) {
            const currentValue = recipeSelect.value;
            recipeSelect.innerHTML = '<option value="">-- Tanlang --</option>';
            recipes.forEach(recipe => {
                const option = document.createElement('option');
                option.value = recipe.id;
                const product = products.find(p => p.id === recipe.finishedProductId);
                option.textContent = `${recipe.name} — ${product ? product.name : 'Noma\'lum'}`;
                recipeSelect.appendChild(option);
            });
            recipeSelect.value = currentValue;
        }

        const materialSelects = document.querySelectorAll('.material-product-select');
        materialSelects.forEach(select => {
            const currentValue = select.value;
            select.innerHTML = '<option value="">-- Tanlang --</option>';
            products.forEach(product => {
                const option = document.createElement('option');
                option.value = product.id;
                option.textContent = `${product.name} (${product.stock || 0} ${product.unit})`;
                select.appendChild(option);
            });
            select.value = currentValue;
        });

        const recipeMaterialSelects = document.querySelectorAll('.recipe-material-product-select');
        recipeMaterialSelects.forEach(select => {
            const currentValue = select.value;
            select.innerHTML = '<option value="">-- Tanlang --</option>';
            products.forEach(product => {
                const option = document.createElement('option');
                option.value = product.id;
                option.textContent = `${product.name} (${product.unit})`;
                select.appendChild(option);
            });
            select.value = currentValue;
        });
    }

    async loadRecipeManagement() {
        const recipeForm = document.getElementById('recipeForm');
        if (recipeForm) {
            recipeForm.reset();
        }
        const container = document.getElementById('recipeMaterialRows');
        if (container) {
            container.innerHTML = '';
        }
        await this.addRecipeMaterialRow();
        await this.displayProductionRecipes();
        await this.updateProductionDropdowns();
    }

    async applySelectedRecipe() {
        const recipeId = document.getElementById('productionRecipeSelect').value;
        if (!recipeId) {
            await this.updateProductionCostPreview();
            return;
        }

        const recipes = await api.getProductionRecipes();
        const recipe = recipes.find(r => r.id === recipeId);
        if (!recipe) {
            this.showMessage('Tanlangan retsept topilmadi', 'error');
            return;
        }

        await this.loadRecipeIntoProductionForm(recipe);
    }

    async loadRecipeIntoProductionForm(recipe) {
        const producedQuantity = parseFloat(document.getElementById('productionQuantity').value) || 1;
        const container = document.getElementById('materialUsageRows');
        container.innerHTML = '';

        const productionProduct = document.getElementById('productionProduct');
        if (productionProduct) {
            productionProduct.value = recipe.finishedProductId;
        }

        for (const material of recipe.materials) {
            await this.addProductionMaterialRow({
                productId: material.productId,
                quantity: Math.round(material.qtyPerUnit * producedQuantity * 1e6) / 1e6
            });
        }

        await this.updateProductionCostPreview();
    }

    async updateProductionCostPreview() {
        const rows = Array.from(document.querySelectorAll('#materialUsageRows .material-row'));
        const products = await api.getProducts();
        const productMap = new Map(products.map(p => [p.id, p]));
        let totalCost = 0;

        rows.forEach(row => {
            const productId = row.querySelector('.material-product-select').value;
            const quantity = parseFloat(row.querySelector('.material-quantity').value) || 0;
            const product = productMap.get(productId);
            totalCost += (product ? product.purchasePrice : 0) * quantity;
        });

        const overheadCost = parseFloat(document.getElementById('productionOverheadCost')?.value) || 0;
        totalCost += overheadCost;

        const producedQuantity = parseFloat(document.getElementById('productionQuantity').value) || 1;
        const unitCost = producedQuantity > 0 ? totalCost / producedQuantity : 0;

        document.getElementById('productionCostPreview').textContent = this.formatNumber(totalCost) + ' so\'m';
        document.getElementById('productionUnitCostPreview').textContent = this.formatNumber(unitCost) + ' so\'m';
    }

    async addProductionMaterialRow(item = {}) {
        const container = document.getElementById('materialUsageRows');
        const row = document.createElement('div');
        row.className = 'material-row';
        row.innerHTML = `
            <div class="form-grid material-row-grid">
                <div>
                    <label>Material:</label>
                    <select class="material-product-select" required>
                        <option value="">-- Tanlang --</option>
                    </select>
                </div>
                <div>
                    <label>Miqdor:</label>
                    <input type="number" class="material-quantity" min="0" step="any" value="${esc(item.quantity || 1)}" required>
                </div>
                <div class="material-row-actions">
                    <button type="button" class="btn btn-danger remove-material-row">O'chirish</button>
                </div>
            </div>
        `;

        container.appendChild(row);
        await this.updateProductionDropdowns();

        const productSelect = row.querySelector('.material-product-select');
        const quantityInput = row.querySelector('.material-quantity');
        if (productSelect && item.productId) {
            productSelect.value = item.productId;
        }

        const updatePreview = () => this.updateProductionCostPreview();
        productSelect.addEventListener('change', updatePreview);
        quantityInput.addEventListener('input', updatePreview);

        row.querySelector('.remove-material-row').addEventListener('click', () => {
            row.remove();
            this.updateProductionCostPreview();
        });
    }

    async addRecipeMaterialRow(item = {}) {
        const container = document.getElementById('recipeMaterialRows');
        const row = document.createElement('div');
        row.className = 'material-row';
        row.innerHTML = `
            <div class="form-grid material-row-grid">
                <div>
                    <label>Material:</label>
                    <select class="recipe-material-product-select" required>
                        <option value="">-- Tanlang --</option>
                    </select>
                </div>
                <div>
                    <label>Bir birlik uchun miqdor:</label>
                    <input type="number" class="recipe-material-quantity" min="0" step="any" value="${esc(item.quantity || 1)}" required>
                </div>
                <div class="material-row-actions">
                    <button type="button" class="btn btn-danger remove-material-row">O'chirish</button>
                </div>
            </div>
        `;

        container.appendChild(row);
        await this.updateProductionDropdowns();

        const productSelect = row.querySelector('.recipe-material-product-select');
        if (productSelect && item.productId) {
            productSelect.value = item.productId;
        }

        row.querySelector('.remove-material-row').addEventListener('click', () => {
            row.remove();
        });
    }

    async handleSaveRecipe(e) {
        e.preventDefault();

        const finishedProductId = document.getElementById('recipeProductSelect').value;
        const recipeName = document.getElementById('recipeName').value.trim();
        const rows = Array.from(document.querySelectorAll('#recipeMaterialRows .material-row'));

        if (!finishedProductId) {
            this.showMessage('Iltimos, retsept uchun mahsulotni tanlang', 'error');
            return;
        }

        if (!recipeName) {
            this.showMessage('Iltimos, retsept nomini kiriting', 'error');
            return;
        }

        const materials = [];
        for (const row of rows) {
            const productId = row.querySelector('.recipe-material-product-select').value;
            const quantity = parseFloat(row.querySelector('.recipe-material-quantity').value);
            if (!productId || !quantity || quantity <= 0) {
                this.showMessage('Iltimos, retsept materiallarini to\'liq kiriting', 'error');
                return;
            }
            materials.push({ productId, qtyPerUnit: quantity });
        }

        if (materials.length === 0) {
            this.showMessage('Iltimos, kamida bitta material qo\'shing', 'error');
            return;
        }

        try {
            await api.addProductionRecipe({ finishedProductId, name: recipeName, materials });
        } catch (err) {
            this.showMessage('Retseptni saqlashda xato: ' + err.message, 'error');
            return;
        }

        this.showMessage('Retsept saqlandi', 'success');
        await this.loadRecipeManagement();
        await this.applySelectedRecipe();
    }

    async displayProductionRecipes() {
        const [recipes, products] = await Promise.all([api.getProductionRecipes(), api.getProducts()]);
        const tbody = document.getElementById('recipeTableBody');
        tbody.innerHTML = '';

        if (recipes.length === 0) {
            tbody.innerHTML = '<tr><td colspan="4" class="empty-state">Hali retsept mavjud emas</td></tr>';
            return;
        }

        recipes.forEach(recipe => {
            const finishedProduct = products.find(p => p.id === recipe.finishedProductId);
            const materialSummary = recipe.materials.map(item => {
                const product = products.find(p => p.id === item.productId);
                return `${esc(product ? product.name : 'Noma\'lum')} (${esc(item.qtyPerUnit)})`;
            }).join(', ');

            const row = document.createElement('tr');
            row.innerHTML = `
                <td>${esc(finishedProduct ? finishedProduct.name : 'Noma\'lum')}</td>
                <td>${esc(recipe.name)}</td>
                <td>${materialSummary}</td>
                <td>
                    <button class="btn btn-danger" onclick="app.deleteProductionRecipe('${recipe.id}')" style="padding: 0.4rem 0.8rem; font-size: 0.8rem;">O'chirish</button>
                </td>
            `;
            tbody.appendChild(row);
        });
    }

    async deleteProductionRecipe(recipeId) {
        if (!this.canDelete()) {
            this.showMessage('Faqat menejeri va administratorlar o\'chira oladi', 'error');
            return;
        }
        if (!(await this.confirmDialog('Ushbu retseptni o\'chirishga ishonchingiz komilmi?'))) {
            return;
        }

        try {
            await api.deleteProductionRecipe(recipeId);
        } catch (err) {
            this.showMessage('O\'chirishda xato: ' + err.message, 'error');
            return;
        }
        await this.loadRecipeManagement();
        this.showMessage('Retsept o\'chirildi', 'success');
    }

    async handleAddProductionOrder(e) {
        e.preventDefault();

        const finishedProductId = document.getElementById('productionProduct').value;
        const producedQuantity = parseFloat(document.getElementById('productionQuantity').value);
        const date = document.getElementById('productionDate').value;
        const description = document.getElementById('productionDescription').value;
        const rows = Array.from(document.querySelectorAll('#materialUsageRows .material-row'));

        if (!finishedProductId) {
            this.showMessage('Iltimos, ishlab chiqariladigan mahsulotni tanlang', 'error');
            return;
        }

        if (!producedQuantity || producedQuantity <= 0) {
            this.showMessage('Iltimos, ishlab chiqarish miqdorini to\'g\'ri kiriting', 'error');
            return;
        }

        const materials = [];
        for (const row of rows) {
            const productId = row.querySelector('.material-product-select').value;
            const quantity = parseFloat(row.querySelector('.material-quantity').value);
            if (!productId || !quantity || quantity <= 0) {
                this.showMessage('Iltimos, material va miqdorni to\'g\'ri belgilang', 'error');
                return;
            }
            materials.push({ productId, quantity });
        }

        if (materials.length === 0) {
            this.showMessage('Iltimos, ishlab chiqarishda ishlatiladigan kamida bitta material kiriting', 'error');
            return;
        }

        const recipeId = document.getElementById('productionRecipeSelect').value;
        const overheadCost = parseFloat(document.getElementById('productionOverheadCost')?.value) || 0;

        // Zahira tekshiruvi, tannarx hisoblash va materiallar/mahsulot zahirasini yangilash serverda amalga oshadi
        try {
            await api.addProductionOrder({ finishedProductId, producedQuantity, materials, date, description, recipeId, overheadCost });
        } catch (err) {
            this.showMessage('Ishlab chiqarish buyurtmasini saqlashda xato: ' + err.message, 'error');
            return;
        }

        document.getElementById('productionForm').reset();
        document.getElementById('materialUsageRows').innerHTML = '';
        await this.loadProduction();
        await this.loadInventory();
        await this.loadDashboard();

        this.showMessage('Ishlab chiqarish buyurtmasi muvaffaqiyatli qo\'shildi', 'success');
    }

    async displayProductionOrders() {
        const [orders, products] = await Promise.all([api.getProductionOrders(), api.getProducts()]);
        orders.sort((a, b) => new Date(b.date) - new Date(a.date));
        const productMap = new Map(products.map(p => [p.id, p]));
        const tbody = document.getElementById('productionTableBody');
        tbody.innerHTML = '';

        if (orders.length === 0) {
            tbody.innerHTML = '<tr><td colspan="6" class="empty-state">Hali ishlab chiqarish buyurtmasi mavjud emas</td></tr>';
            return;
        }

        orders.forEach(order => {
            const finishedProduct = productMap.get(order.finishedProductId);
            const productName = finishedProduct ? finishedProduct.name : 'Noma\'lum';
            const cost = parseFloat(order.productionCost || 0);
            const overhead = parseFloat(order.overheadCost || 0);
            const costTitle = overhead > 0 ? `shundan bilvosita xarajat: ${this.formatNumber(overhead)} so'm` : '';
            const materialSummary = order.materials.map(item => {
                const product = productMap.get(item.productId);
                return `${esc(product ? product.name : 'Noma\'lum')} (${esc(item.quantity)})`;
            }).join(', ');

            const row = document.createElement('tr');
            row.innerHTML = `
                <td>${new Date(order.date).toLocaleDateString('uz-UZ')}</td>
                <td title="${esc(order.description)}">${esc(productName)}</td>
                <td>${esc(order.producedQuantity)}</td>
                <td>${materialSummary}</td>
                <td title="${costTitle}"><strong>${this.formatNumber(cost)} so'm</strong></td>
                <td>
                    <button class="btn btn-danger" onclick="app.deleteProductionOrder('${order.id}')" style="padding: 0.4rem 0.8rem; font-size: 0.8rem;">O'chirish</button>
                </td>
            `;
            tbody.appendChild(row);
        });
    }

    async deleteProductionOrder(orderId) {
        if (!this.canDelete()) {
            this.showMessage('Faqat menejeri va administratorlar o\'chira oladi', 'error');
            return;
        }
        if (!(await this.confirmDialog('Ishlab chiqarish buyurtmasini o\'chirish zahira miqdorlarini tiklaydi. Davom etilsinmi?'))) {
            return;
        }

        // Materiallar/mahsulot zahirasini tiklash serverda amalga oshadi
        try {
            await api.deleteProductionOrder(orderId);
        } catch (err) {
            this.showMessage('O\'chirishda xato: ' + err.message, 'error');
            return;
        }

        await this.loadProduction();
        await this.loadInventory();
        await this.loadDashboard();
        this.showMessage('Ishlab chiqarish buyurtmasi o\'chirildi va zahira tiklandi', 'success');
    }

    // TRANSACTIONS
    async handleAddTransaction(e) {
        e.preventDefault();
        const date = document.getElementById('transDate').value;
        const clientId = document.getElementById('transClient').value;
        const supplierId = document.getElementById('transSupplier').value;
        const type = document.getElementById('transType').value;
        const category = document.getElementById('transCategory').value;
        const amount = parseFloat(document.getElementById('transAmount').value) || 0;
        const description = document.getElementById('transDescription').value;
        const currency = document.getElementById('transCurrency')?.value || '';

        if (!clientId) {
            this.showMessage('Iltimos, mijozni tanlang', 'warning');
            return;
        }

        const submitBtn = document.querySelector('#transactionForm button[type="submit"]');
        try {
            await this.withLoading(submitBtn, () =>
                api.addTransaction({ date, clientId, supplierId, type, category, amount, description, currency: currency || undefined })
            );
        } catch (err) {
            this.showMessage('Tranzaksiya qo\'shishda xato: ' + err.message, 'error');
            return;
        }

        document.getElementById('transactionForm').reset();
        document.getElementById('transDate').value = new Date().toISOString().split('T')[0];
        await this.displayTransactions();
        await this.loadDashboard();
        this.showMessage('Tranzaksiya muvaffaqiyatli qo\'shildi', 'success');
    }

    // clients/suppliers ro'yxatini bir marta olib, xaridor/yetkazib beruvchi nomini tez qidirish uchun lug'at yasaydi
    async buildPartyLookup() {
        const [clients, suppliers] = await Promise.all([api.getClients(), api.getSuppliers()]);
        const clientMap = new Map(clients.map(c => [c.id, c]));
        const supplierMap = new Map(suppliers.map(s => [s.id, s]));
        return { clientMap, supplierMap };
    }

    // Minglab qatorni birdaniga chizish brauzerni qotiradi: 200 tadan chiqariladi, qolgani tugma bilan
    renderTransactionRows(transactions, clientMap, supplierMap, emptyMessage, start = 0) {
        const end = start + 200;
        const tbody = document.getElementById('transactionsTableBody');
        if (start === 0) tbody.innerHTML = '';
        const more = document.getElementById('transactionsMoreBtn');
        more.style.display = transactions.length > end ? '' : 'none';
        more.textContent = `Yana ko'rsatish (${Math.min(end, transactions.length)} / ${transactions.length})`;
        more.onclick = () => this.renderTransactionRows(transactions, clientMap, supplierMap, emptyMessage, end);

        if (transactions.length === 0) {
            tbody.innerHTML = `<tr><td colspan="7" class="empty-state">${emptyMessage}</td></tr>`;
            return;
        }

        transactions.slice(start, end).forEach(trans => {
            const client = clientMap.get(trans.clientId);
            const supplier = supplierMap.get(trans.supplierId);
            const row = document.createElement('tr');

            const { label: typeLabel, color: typeColor } = this.transactionType(trans);
            const amountDisplay = trans.currency ? this.formatCurrency(trans.amount, trans.currency) : `${this.formatNumber(trans.amount)} so'm`;
            const baseDisplay = trans.amount_base ? `<div style="font-size:0.8rem;color:#666;">(${this.formatNumber(trans.amount_base)} so'm bazada)</div>` : '';

            row.innerHTML = `
                <td>${new Date(trans.date).toLocaleDateString('uz-UZ')}</td>
                <td>${esc(client ? client.name : 'Noma\'lum')}</td>
                <td>${esc(supplier ? supplier.name : '-')}</td>
                <td>${esc(this.getCategoryLabel(trans.category))}</td>
                <td><span style="background: ${typeColor}; color: white; padding: 0.25rem 0.75rem; border-radius: 0.25rem; font-size: 0.8rem;">${typeLabel}</span></td>
                <td><strong>${esc(amountDisplay)}</strong>${baseDisplay}</td>
                <td>
                    <button class="btn btn-danger" onclick="app.deleteTransaction('${trans.id}')" style="padding: 0.4rem 0.8rem; font-size: 0.8rem;">O'chirish</button>
                </td>
            `;
            tbody.appendChild(row);
        });
    }

    async displayTransactions() {
        const [transactions, { clientMap, supplierMap }] = await Promise.all([api.getTransactions(), this.buildPartyLookup()]);
        transactions.sort((a, b) => new Date(b.date) - new Date(a.date));
        this.renderTransactionRows(transactions, clientMap, supplierMap, 'Hali tranzaksiya mavjud emas');
    }

    async filterTransactions() {
        const fromDate = document.getElementById('filterFromDate').value;
        const toDate = document.getElementById('filterToDate').value;
        const type = document.getElementById('filterType').value;
        const search = document.getElementById('filterSearch').value.trim().toLowerCase();

        const [allTransactions, { clientMap, supplierMap }] = await Promise.all([api.getTransactions(), this.buildPartyLookup()]);
        let transactions = allTransactions;

        if (fromDate) {
            transactions = transactions.filter(t => new Date(t.date) >= new Date(fromDate));
        }
        if (toDate) {
            transactions = transactions.filter(t => new Date(t.date) <= new Date(toDate));
        }
        if (type) {
            transactions = transactions.filter(t => t.type === type);
        }
        if (search) {
            transactions = transactions.filter(t => {
                const clientName = clientMap.get(t.clientId)?.name || '';
                const supplierName = supplierMap.get(t.supplierId)?.name || '';
                const description = (t.description || '').toLowerCase();
                const currency = (t.currency || '').toLowerCase();
                return clientName.toLowerCase().includes(search)
                    || supplierName.toLowerCase().includes(search)
                    || description.includes(search)
                    || currency.includes(search);
            });
        }

        transactions.sort((a, b) => new Date(b.date) - new Date(a.date));
        this.renderTransactionRows(transactions, clientMap, supplierMap, 'Shartga mos tranzaksiya topilmadi');
    }

    async deleteTransaction(transId) {
        if (!this.canSeeCost()) {
            this.showMessage('Faqat menejeri va administratorlar o\'chira oladi', 'error');
            return;
        }
        if (await this.confirmDialog('Ushbu tranzaksiyani o\'chirishga ishonch hosil qildingizmi?')) {
            try {
                await api.deleteTransaction(transId);
            } catch (err) {
                this.showMessage('O\'chirishda xato: ' + err.message, 'error');
                return;
            }
            await this.displayTransactions();
            await this.loadDashboard();
            this.showMessage('Tranzaksiya muvaffaqiyatli o\'chirildi', 'success');
        }
    }

    // ELEKTRON HUJJATLAR ALMASHINUVI (Didox uslubida) — Hujjatlar tab'ida shakllantirilgan
    // barcha hujjatlarning yagona kuzatuv jadvali (Savdo bo'limi o'rnida)
    async loadSales() {
        await this.displayDocumentExchange();
    }

    docExchangeTypeIcon(type) {
        const icons = {
            'invoice-faktura': '🧾', 'act': '📝', 'contract': '📃', 'cash-in': '💵',
            'cash-out': '💸', 'power-of-attorney': '🪪', 'reconciliation-act': '🔄'
        };
        return icons[type] || '📄';
    }

    docExchangeStatusMeta(status) {
        const meta = {
            created: { label: 'Yaratildi', cls: 'doc-status-created' },
            sent: { label: 'Yuborildi', cls: 'doc-status-sent' },
            signed: { label: 'Imzolandi', cls: 'doc-status-signed' },
            rejected: { label: 'Rad etildi', cls: 'doc-status-rejected' }
        };
        return meta[status] || meta.created;
    }

    async displayDocumentExchange() {
        const tbody = document.getElementById('docExchangeTableBody');
        if (!tbody) return;

        const [documents, clients, suppliers] = await Promise.all([api.getDocuments(), api.getClients(), api.getSuppliers()]);
        documents.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        const clientMap = new Map(clients.map(c => [c.id, c]));
        const supplierMap = new Map(suppliers.map(s => [s.id, s]));

        const statusCounts = { created: 0, sent: 0, signed: 0, rejected: 0 };
        documents.forEach(d => {
            const status = d.status || 'created';
            statusCounts[status] = (statusCounts[status] || 0) + 1;
        });
        const statsEl = document.getElementById('docExchangeStats');
        if (statsEl) {
            statsEl.innerHTML = `
                <div class="stat-chip"><strong>${documents.length}</strong> Jami hujjat</div>
                <div class="stat-chip doc-status-created"><strong>${statusCounts.created}</strong> Yaratildi</div>
                <div class="stat-chip doc-status-sent"><strong>${statusCounts.sent}</strong> Yuborildi</div>
                <div class="stat-chip doc-status-signed"><strong>${statusCounts.signed}</strong> Imzolandi</div>
                <div class="stat-chip doc-status-rejected"><strong>${statusCounts.rejected}</strong> Rad etildi</div>
            `;
        }

        const typeFilter = document.getElementById('docExchangeTypeFilter')?.value || '';
        const statusFilter = document.getElementById('docExchangeStatusFilter')?.value || '';
        const search = (document.getElementById('docExchangeSearch')?.value || '').toLowerCase().trim();

        const filtered = documents.filter(doc => {
            if (typeFilter && doc.type !== typeFilter) return false;
            if (statusFilter && (doc.status || 'created') !== statusFilter) return false;
            if (search) {
                const client = doc.clientId ? clientMap.get(doc.clientId) : null;
                const supplier = doc.supplierId ? supplierMap.get(doc.supplierId) : null;
                const partyName = (client ? client.name : (supplier ? supplier.name : '')).toLowerCase();
                if (!`${doc.number} ${partyName}`.toLowerCase().includes(search)) return false;
            }
            return true;
        });

        tbody.innerHTML = '';
        if (filtered.length === 0) {
            tbody.innerHTML = `<tr><td colspan="6" class="empty-state">Hujjatlar topilmadi. "📄 Hujjatlar" bo'limida yangi hujjat shakllantiring va saqlang.</td></tr>`;
            return;
        }

        filtered.forEach(doc => {
            const client = doc.clientId ? clientMap.get(doc.clientId) : null;
            const supplier = doc.supplierId ? supplierMap.get(doc.supplierId) : null;
            const partyName = client ? client.name : (supplier ? supplier.name : '—');
            const status = doc.status || 'created';
            const meta = this.docExchangeStatusMeta(status);
            const row = document.createElement('tr');
            row.innerHTML = `
                <td>${this.docExchangeTypeIcon(doc.type)} ${esc(documentManager.typeLabels[doc.type] || doc.type)}</td>
                <td>${esc(doc.number)}</td>
                <td>${documentManager.formatDate(doc.date)}</td>
                <td>${esc(partyName)}</td>
                <td>
                    <select class="doc-status-select ${meta.cls}" onchange="app.updateDocumentStatus('${doc.id}', this.value)">
                        <option value="created" ${status === 'created' ? 'selected' : ''}>Yaratildi</option>
                        <option value="sent" ${status === 'sent' ? 'selected' : ''}>Yuborildi</option>
                        <option value="signed" ${status === 'signed' ? 'selected' : ''}>Imzolandi</option>
                        <option value="rejected" ${status === 'rejected' ? 'selected' : ''}>Rad etildi</option>
                    </select>
                </td>
                <td>
                    <button class="btn btn-secondary" onclick="app.viewSavedDocument('${doc.id}')" style="padding: 0.4rem 0.8rem; font-size: 0.8rem;">Ko'rish</button>
                    <button class="btn btn-danger" onclick="app.deleteSavedDocument('${doc.id}')" style="padding: 0.4rem 0.8rem; font-size: 0.8rem;">O'chirish</button>
                </td>
            `;
            tbody.appendChild(row);
        });
    }

    async updateDocumentStatus(id, status) {
        try {
            await api.updateDocumentStatus(id, status);
        } catch (err) {
            this.showMessage('Holatni yangilashda xato: ' + err.message, 'error');
        }
        await this.displayDocumentExchange();
    }

    clearTransactionFilters() {
        document.getElementById('filterFromDate').value = '';
        document.getElementById('filterToDate').value = '';
        document.getElementById('filterType').value = '';
        document.getElementById('filterSearch').value = '';
        this.filterTransactions();
    }

    // REPORTS
    handlePeriodChange(e) {
        const customDiv = document.getElementById('customPeriod');
        if (e.target.value === 'custom') {
            customDiv.style.display = 'block';
        } else {
            customDiv.style.display = 'none';
        }
    }

    async generateReport() {
        const period = document.querySelector('input[name="period"]:checked').value;
        let fromDate, toDate;

        const today = new Date();

        if (period === 'month') {
            fromDate = new Date(today.getFullYear(), today.getMonth(), 1);
            toDate = new Date(today.getFullYear(), today.getMonth() + 1, 0);
        } else if (period === 'quarter') {
            const quarter = Math.floor(today.getMonth() / 3);
            fromDate = new Date(today.getFullYear(), quarter * 3, 1);
            toDate = new Date(today.getFullYear(), quarter * 3 + 3, 0);
        } else if (period === 'year') {
            fromDate = new Date(today.getFullYear(), 0, 1);
            toDate = new Date(today.getFullYear(), 11, 31);
        } else {
            fromDate = new Date(document.getElementById('reportFromDate').value);
            toDate = new Date(document.getElementById('reportToDate').value);
        }

        const inPeriod = (dateStr) => {
            const d = new Date(dateStr);
            return d >= fromDate && d <= toDate;
        };

        const [allTransactions, allProductionOrders, settings] = await Promise.all([
            api.getTransactions(), api.getProductionOrders(), api.getSettings()
        ]);
        const transactions = allTransactions.filter(t => inPeriod(t.date));
        this.settings = settings;

        // Hisoblashlar
        const incomeTransactions = transactions.filter(t => t.type === 'income');
        const expenseTransactions = transactions.filter(t => t.type === 'expense');

        const totalIncome = incomeTransactions.reduce((sum, t) => sum + parseFloat(t.amount || 0), 0);
        const totalExpense = expenseTransactions.reduce((sum, t) => sum + parseFloat(t.amount || 0), 0);
        const grossProfit = totalIncome - totalExpense;

        const isSimplified = settings.taxRegime === 'soddalashtirilgan';
        // Foyda solig'i faqat foyda bo'lganda hisoblanadi (zararga soliq solinmaydi);
        // soddalashtirilgan rejimda esa Aylanma solig'i jami daromaddan olinadi (QQS/Foyda solig'i o'rniga)
        const turnoverTax = isSimplified ? totalIncome * ((settings.taxTurnover || 0) / 100) : 0;
        const taxIncome = !isSimplified && grossProfit > 0 ? grossProfit * ((settings.taxIncome || 0) / 100) : 0;
        const totalTax = isSimplified ? turnoverTax : taxIncome;
        const netProfit = grossProfit - totalTax;

        // Income kategoriya bo'yicha
        const incomeByCategory = {};
        incomeTransactions.forEach(t => {
            const cat = t.category;
            incomeByCategory[cat] = (incomeByCategory[cat] || 0) + parseFloat(t.amount || 0);
        });

        // Expense kategoriya bo'yicha
        const expenseByCategory = {};
        expenseTransactions.forEach(t => {
            const cat = t.category;
            expenseByCategory[cat] = (expenseByCategory[cat] || 0) + parseFloat(t.amount || 0);
        });

        // HTML hisobot
        let html = `
            <div class="report-summary">
                <h4>📊 DAROMAD VA CHIQIM HISOBOTI</h4>
                <p><strong>Davr:</strong> ${fromDate.toLocaleDateString('uz-UZ')} - ${toDate.toLocaleDateString('uz-UZ')}</p>
                <p><strong>Tayyorlandi:</strong> ${new Date().toLocaleDateString('uz-UZ')} ${new Date().toLocaleTimeString('uz-UZ')}</p>
            </div>

            <h4>ASOSIY KOEFFITSIENTLAR</h4>
            <table class="report-table">
                <tr>
                    <td>Jami Daromad:</td>
                    <td><strong>${this.formatNumber(totalIncome)} so'm</strong></td>
                </tr>
                <tr>
                    <td>Jami Chiqim:</td>
                    <td><strong>${this.formatNumber(totalExpense)} so'm</strong></td>
                </tr>
                <tr>
                    <td>Jami Foyda:</td>
                    <td><strong>${this.formatNumber(grossProfit)} so'm</strong></td>
                </tr>
                <tr style="background: #fff3cd;">
                    <td><strong>${isSimplified ? `Aylanma solig'i (${settings.taxTurnover}%)` : `Foyda solig'i (${settings.taxIncome}%)`}:</strong></td>
                    <td><strong style="color: #ff6b6b;">${this.formatNumber(totalTax)} so'm</strong></td>
                </tr>
                <tr style="background: #d1ecf1;">
                    <td><strong>Toza Foyda:</strong></td>
                    <td><strong style="color: #0c5460;">${this.formatNumber(netProfit)} so'm</strong></td>
                </tr>
            </table>

            <h4>DAROMAD KATEGORIYA BO'YICHA</h4>
            <table class="report-table">
                <thead>
                    <tr>
                        <th>Kategoriya</th>
                        <th>Summa</th>
                        <th>Foiz</th>
                    </tr>
                </thead>
        `;

        Object.entries(incomeByCategory).forEach(([cat, amount]) => {
            const percentage = totalIncome > 0 ? ((amount / totalIncome) * 100).toFixed(2) : 0;
            html += `
                <tr>
                    <td>${esc(this.getCategoryLabel(cat))}</td>
                    <td>${this.formatNumber(amount)} so'm</td>
                    <td>${percentage}%</td>
                </tr>
            `;
        });

        html += `
            </table>

            <h4>CHIQIM KATEGORIYA BO'YICHA</h4>
            <table class="report-table">
                <thead>
                    <tr>
                        <th>Kategoriya</th>
                        <th>Summa</th>
                        <th>Foiz</th>
                    </tr>
                </thead>
        `;

        Object.entries(expenseByCategory).forEach(([cat, amount]) => {
            const percentage = totalExpense > 0 ? ((amount / totalExpense) * 100).toFixed(2) : 0;
            html += `
                <tr>
                    <td>${esc(this.getCategoryLabel(cat))}</td>
                    <td>${this.formatNumber(amount)} so'm</td>
                    <td>${percentage}%</td>
                </tr>
            `;
        });

        const productionOrders = allProductionOrders.filter(o => inPeriod(o.date));
        const productsForOrders = await api.getProducts();
        const productMapForOrders = new Map(productsForOrders.map(p => [p.id, p]));
        const totalProductionCost = productionOrders.reduce((sum, order) => sum + parseFloat(order.productionCost || 0), 0);
        const totalAfterProduction = netProfit - totalProductionCost;

        html += `
            </table>

            <h4>ISHLAB CHIQARISH HISOBOTI</h4>
            <table class="report-table">
                <tr>
                    <td>Buyurtmalar soni:</td>
                    <td><strong>${productionOrders.length}</strong></td>
                </tr>
                <tr>
                    <td>Jami ishlab chiqarish xaraji:</td>
                    <td><strong>${this.formatNumber(totalProductionCost)} so'm</strong></td>
                </tr>
                <tr style="background: #d1ecf1;">
                    <td><strong>Toza foyda (ishlab chiqarish xarajatlari hisobga olinganda):</strong></td>
                    <td><strong style="color: #0c5460;">${this.formatNumber(totalAfterProduction)} so'm</strong></td>
                </tr>
            </table>

            <table class="report-table">
                <thead>
                    <tr>
                        <th>Sana</th>
                        <th>Mahsulot</th>
                        <th>Soni</th>
                        <th>Xarajat</th>
                    </tr>
                </thead>
        `;

        productionOrders.forEach(order => {
            const product = productMapForOrders.get(order.finishedProductId);
            html += `
                <tr>
                    <td>${new Date(order.date).toLocaleDateString('uz-UZ')}</td>
                    <td>${esc(product ? product.name : 'Noma\'lum')}</td>
                    <td>${esc(order.producedQuantity)}</td>
                    <td>${this.formatNumber(order.productionCost || 0)} so'm</td>
                </tr>
            `;
        });

        html += `
            </table>

            <h4>SOLIQ VA IJRO HUJJATLARI</h4>
            <div class="report-summary">
                <p><strong>Soliq rejimi:</strong> ${isSimplified ? "Soddalashtirilgan (Aylanma solig'i)" : 'Umumbelgilangan (QQS + Foyda solig\'i)'}</p>
                ${isSimplified
                    ? `<p><strong>Aylanma solig'i stavkasi:</strong> ${settings.taxTurnover}%</p>`
                    : `<p><strong>Foyda solig'i stavkasi:</strong> ${settings.taxIncome}%</p>
                <p><strong>QQS stavkasi:</strong> ${settings.taxVAT}%</p>`}
                <p><strong>Ijtimoiy soliq (ISHV) stavkasi:</strong> ${settings.taxSSV}%</p>
                <p><strong>JShDS (xodimlar uchun) stavkasi:</strong> ${settings.taxNDFL}%</p>
                <p><strong>Deklaratsiya topshirish:</strong> QQS — har oy, Foyda solig'i — har chorak, JShDS/ISHV — har oy (soliq.uz orqali)</p>
            </div>
        `;

        // ================= QQS (chiqish QQS) — davr uchun sotuv hisob-fakturalaridan =================
        const allInvoices = await api.getInvoices();
        const invoicesInPeriod = allInvoices.filter(inv => inPeriod(inv.date));
        const outputVAT = invoicesInPeriod.reduce((sum, inv) => sum + (parseFloat(inv.vatAmount) || 0), 0);

        if (!isSimplified) {
            html += `
                <h4>QQS HISOB-KITOBI</h4>
                <table class="report-table">
                    <tr>
                        <td>Chiqish QQS (sotuv hisob-fakturalaridan yig'ilgan, ${settings.taxVAT}%):</td>
                        <td><strong>${this.formatNumber(outputVAT)} so'm</strong></td>
                    </tr>
                </table>
                <p class="excel-hint">Kirish QQS (xarid hujjatlaridan) tizimda alohida hisoblanmaydi — byudjetga to'lanadigan yakuniy QQS'ni aniqlash uchun buxgalter kirish QQS'ni qo'lda ayirishi kerak.</p>
            `;
        }

        // ================= BOSH KITOB — schyotlar bo'yicha aylanma (tanlangan davr) =================
        const chartOfAccounts = await api.getChartOfAccounts();
        const accountMap = new Map(chartOfAccounts.map(a => [a.code, a]));
        const amountOfTx = (t) => parseFloat(t.amount_base !== undefined && t.amount_base !== null ? t.amount_base : t.amount) || 0;

        const buildLedger = (txList) => {
            const ledger = {};
            txList.forEach(t => {
                const amt = amountOfTx(t);
                if (t.debitAccount) {
                    ledger[t.debitAccount] = ledger[t.debitAccount] || { debit: 0, credit: 0 };
                    ledger[t.debitAccount].debit += amt;
                }
                if (t.creditAccount) {
                    ledger[t.creditAccount] = ledger[t.creditAccount] || { debit: 0, credit: 0 };
                    ledger[t.creditAccount].credit += amt;
                }
            });
            return ledger;
        };

        const periodLedger = buildLedger(transactions);
        const ledgerCodes = Object.keys(periodLedger).sort();

        html += `
            <h4>BOSH KITOB — SCHYOTLAR BO'YICHA AYLANMA (tanlangan davr)</h4>
            <table class="report-table">
                <thead>
                    <tr><th>Schyot</th><th>Nomi</th><th>Debet aylanma</th><th>Kredit aylanma</th><th>Qoldiq</th></tr>
                </thead>
        `;
        ledgerCodes.forEach(code => {
            const acc = accountMap.get(code) || { name: code, nature: 'debit' };
            const l = periodLedger[code];
            const balance = acc.nature === 'credit' ? (l.credit - l.debit) : (l.debit - l.credit);
            html += `
                <tr>
                    <td>${esc(code)}</td>
                    <td>${esc(acc.name)}</td>
                    <td>${this.formatNumber(l.debit)} so'm</td>
                    <td>${this.formatNumber(l.credit)} so'm</td>
                    <td><strong>${this.formatNumber(balance)} so'm</strong></td>
                </tr>
            `;
        });
        html += `</table>`;

        // ================= BALANS (AKTIV / PASSIV) — toDate holatiga ko'ra, kumulyativ =================
        const upToDate = allTransactions.filter(t => new Date(t.date) <= toDate);
        const cumulativeLedger = buildLedger(upToDate);
        const acctBalance = (code) => {
            const l = cumulativeLedger[code] || { debit: 0, credit: 0 };
            const acc = accountMap.get(code) || { nature: 'debit' };
            return acc.nature === 'credit' ? (l.credit - l.debit) : (l.debit - l.credit);
        };

        const stockValue = productsForOrders.reduce((sum, p) => sum + (p.stock || 0) * (p.purchasePrice || 0), 0);
        const cashBalance = acctBalance('5010');
        const receivables = acctBalance('4010');
        const payables = acctBalance('6010');
        const taxPayable = acctBalance('6410');
        const socialTaxPayable = acctBalance('6520');
        const salaryPayable = acctBalance('6710');

        const cumIncome = upToDate.filter(t => t.type === 'income').reduce((s, t) => s + amountOfTx(t), 0);
        const cumExpense = upToDate.filter(t => t.type === 'expense').reduce((s, t) => s + amountOfTx(t), 0);
        const cumGrossProfit = cumIncome - cumExpense;
        const cumTax = isSimplified
            ? cumIncome * ((parseFloat(settings.taxTurnover) || 0) / 100)
            : (cumGrossProfit > 0 ? cumGrossProfit * ((parseFloat(settings.taxIncome) || 0) / 100) : 0);
        const cumNetProfit = cumGrossProfit - cumTax;

        const totalAktiv = stockValue + cashBalance + receivables;
        const totalPassiv = payables + taxPayable + socialTaxPayable + salaryPayable + cumNetProfit;

        html += `
            <h4>BALANS (AKTIV / PASSIV) — ${toDate.toLocaleDateString('uz-UZ')} holatiga</h4>
            <div class="report-summary">
                <table class="report-table">
                    <tr><th colspan="2">AKTIV</th></tr>
                    <tr><td>Ombor qiymati (tovar-moddiy zaxiralar):</td><td>${this.formatNumber(stockValue)} so'm</td></tr>
                    <tr><td>Kassa/bank qoldig'i:</td><td>${this.formatNumber(cashBalance)} so'm</td></tr>
                    <tr><td>Xaridorlar debitorlik qarzi:</td><td>${this.formatNumber(receivables)} so'm</td></tr>
                    <tr style="background:#d1ecf1;"><td><strong>Jami aktiv:</strong></td><td><strong>${this.formatNumber(totalAktiv)} so'm</strong></td></tr>
                </table>
                <table class="report-table">
                    <tr><th colspan="2">PASSIV</th></tr>
                    <tr><td>Ta'minotchilar kreditorlik qarzi:</td><td>${this.formatNumber(payables)} so'm</td></tr>
                    <tr><td>Byudjetga soliqlar bo'yicha qarz:</td><td>${this.formatNumber(taxPayable)} so'm</td></tr>
                    <tr><td>Ijtimoiy sug'urta (ISHV) bo'yicha qarz:</td><td>${this.formatNumber(socialTaxPayable)} so'm</td></tr>
                    <tr><td>Xodimlarga ish haqi bo'yicha qarz:</td><td>${this.formatNumber(salaryPayable)} so'm</td></tr>
                    <tr><td>Kapital (yig'ilgan sof foyda):</td><td>${this.formatNumber(cumNetProfit)} so'm</td></tr>
                    <tr style="background:#d1ecf1;"><td><strong>Jami passiv:</strong></td><td><strong>${this.formatNumber(totalPassiv)} so'm</strong></td></tr>
                </table>
                <p class="excel-hint">Bu soddalashtirilgan balans: har bir tranzaksiya turi/kategoriyasiga qarab avtomatik biriktirilgan Debet/Kredit schyotlar asosida hisoblangan (1C andazasidagi kabi), lekin naqd/hisob-kitob (kassa/bank) va qarz to'lovlari alohida hujjat sifatida yuritilmaganligi sabab taxminiy xarakterga ega.</p>
            </div>
        `;

        document.getElementById('reportContent').innerHTML = html;
    }

    exportReport() {
        const reportContent = document.getElementById('reportContent').innerHTML;
        
        if (!reportContent) {
            this.showMessage('Iltimos, avval hisobot yarating', 'warning');
            return;
        }

        const period = document.querySelector('input[name="period"]:checked').value;
        const fileName = `Hisobot_${period}_${new Date().toISOString().split('T')[0]}.html`;

        const htmlContent = `
<!DOCTYPE html>
<html lang="uz">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Buxgalteriya Hisoboti</title>
    <style>
        body { font-family: Arial, sans-serif; margin: 2rem; }
        h1, h2, h3, h4 { color: #0f766e; }
        table { width: 100%; border-collapse: collapse; margin: 1rem 0; }
        th, td { border: 1px solid #ddd; padding: 0.75rem; text-align: left; }
        th { background: #0f766e; color: white; }
        tr:nth-child(even) { background: #f9f9f9; }
        .report-summary { background: #f0f9ff; padding: 1rem; border-left: 4px solid #0f766e; margin: 1rem 0; }
    </style>
</head>
<body>
    <h1>📊 Buxgalteriya Hisoboti</h1>
    ${reportContent}
    <footer style="margin-top: 3rem; text-align: center; color: #999; border-top: 1px solid #ddd; padding-top: 1rem;">
        <p>O'zbekiston Respublikasi Soliq Siyosatiga muvofiq tayyorlandi</p>
        <p>Tayyorlandi: ${new Date().toLocaleString('uz-UZ')}</p>
    </footer>
</body>
</html>
        `;

        const blob = new Blob([htmlContent], { type: 'text/html' });
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        a.click();
        window.URL.revokeObjectURL(url);

        this.showMessage('Hisobot HTML formatida chiqarildi', 'success');
    }

    // SOLIQ HISOBOTLARI (soliq.uz rasmiy deklaratsiya shakllari andazasida)
    handleTaxPeriodChange(e) {
        const customDiv = document.getElementById('taxCustomPeriod');
        customDiv.style.display = e.target.value === 'custom' ? 'block' : 'none';
    }

    async generateTaxReports() {
        const period = document.querySelector('input[name="taxPeriod"]:checked').value;
        let fromDate, toDate;
        const today = new Date();

        if (period === 'month') {
            fromDate = new Date(today.getFullYear(), today.getMonth(), 1);
            toDate = new Date(today.getFullYear(), today.getMonth() + 1, 0);
        } else if (period === 'quarter') {
            const quarter = Math.floor(today.getMonth() / 3);
            fromDate = new Date(today.getFullYear(), quarter * 3, 1);
            toDate = new Date(today.getFullYear(), quarter * 3 + 3, 0);
        } else if (period === 'year') {
            fromDate = new Date(today.getFullYear(), 0, 1);
            toDate = new Date(today.getFullYear(), 11, 31);
        } else {
            fromDate = new Date(document.getElementById('taxReportFromDate').value);
            toDate = new Date(document.getElementById('taxReportToDate').value);
        }
        if (isNaN(fromDate.getTime()) || isNaN(toDate.getTime())) {
            this.showMessage("Iltimos, davr sanalarini to'g'ri kiriting", 'error');
            return;
        }
        const periodLabel = `${fromDate.toLocaleDateString('uz-UZ')} — ${toDate.toLocaleDateString('uz-UZ')}`;
        const inPeriod = (dateStr) => {
            const d = new Date(dateStr);
            return d >= fromDate && d <= toDate;
        };

        const [allTransactions, settings, companyInfo, employees, allPayroll] = await Promise.all([
            api.getTransactions(), api.getSettings(), api.getCompanyInfo(), api.getEmployees(), api.getPayroll()
        ]);
        this.settings = settings;

        const company = {
            legalForm: companyInfo.companyLegalForm, name: companyInfo.companyName,
            stir: companyInfo.companyStir, oked: companyInfo.companyOked, address: companyInfo.companyAddress
        };
        if (!company.name) {
            this.showMessage("Avval \"🏢 Tashkilot\" bo'limida korxona rekvizitlarini to'ldiring", 'error');
            return;
        }

        const transactions = allTransactions.filter(t => inPeriod(t.date));
        const incomeTotal = transactions.filter(t => t.type === 'income').reduce((s, t) => s + (parseFloat(t.amount) || 0), 0);
        const expenseTotal = transactions.filter(t => t.type === 'expense').reduce((s, t) => s + (parseFloat(t.amount) || 0), 0);

        const isSimplified = settings.taxRegime === 'soddalashtirilgan';
        const sections = [];

        if (isSimplified) {
            const taxRate = parseFloat(settings.taxTurnover) || 0;
            const taxAmount = incomeTotal * (taxRate / 100);
            sections.push(documentManager.buildTurnoverTaxReport({
                company, periodLabel, totalTurnover: incomeTotal, taxRate, taxAmount
            }));
        } else {
            const vatRate = parseFloat(settings.taxVAT) || 0;
            const outputVat = incomeTotal * (vatRate / 100);
            const inputVat = expenseTotal * (vatRate / 100);
            const payableVat = Math.max(0, outputVat - inputVat);
            sections.push(documentManager.buildVatReport({
                company, periodLabel, outputBase: incomeTotal, outputVat, inputBase: expenseTotal, inputVat, payableVat, vatRate
            }));

            const profitRate = parseFloat(settings.taxIncome) || 0;
            const taxBase = Math.max(0, incomeTotal - expenseTotal);
            const profitTaxAmount = taxBase * (profitRate / 100);
            sections.push(documentManager.buildProfitTaxReport({
                company, periodLabel, totalIncome: incomeTotal, totalExpense: expenseTotal,
                taxBase, taxRate: profitRate, taxAmount: profitTaxAmount
            }));
        }

        // JShDS/ISHV: payroll "period" (YYYY-MM) qiymati tanlangan davr oralig'iga tushishiga qarab filtrlanadi
        const employeeMap = new Map(employees.map(e => [e.id, e]));
        const payrollRows = allPayroll
            .filter(p => {
                const d = new Date(`${p.period}-01`);
                return d >= fromDate && d <= toDate;
            })
            .map(p => {
                const emp = employeeMap.get(p.employeeId);
                return {
                    name: emp ? emp.name : "Noma'lum",
                    position: emp ? emp.position : '',
                    gross: parseFloat(p.gross) || 0,
                    tax: parseFloat(p.tax) || 0,
                    socialTax: parseFloat(p.socialTax) || 0,
                    net: parseFloat(p.net) || 0
                };
            });
        const payrollTotals = payrollRows.reduce((acc, r) => ({
            gross: acc.gross + r.gross, tax: acc.tax + r.tax, socialTax: acc.socialTax + r.socialTax, net: acc.net + r.net
        }), { gross: 0, tax: 0, socialTax: 0, net: 0 });

        sections.push(documentManager.buildPayrollTaxReport({
            company, periodLabel, rows: payrollRows, totals: payrollTotals,
            ndflRate: settings.taxNDFL, ssvRate: settings.taxSSV
        }));

        document.getElementById('taxReportContent').innerHTML =
            sections.join('<hr style="margin: 2.5rem 0; border: none; border-top: 2px solid var(--border-color);">');
    }

    // SETTINGS
    async loadSettings() {
        const [settings, currencies] = await Promise.all([api.getSettings(), api.getCurrencies()]);
        this.settings = settings;
        const defaultCurrencySelect = document.getElementById('defaultCurrency');

        document.getElementById('taxRegime').value = settings.taxRegime || 'umumiy';
        document.getElementById('taxVAT').value = settings.taxVAT;
        document.getElementById('taxIncome').value = settings.taxIncome;
        document.getElementById('taxTurnover').value = settings.taxTurnover;
        document.getElementById('taxSSV').value = settings.taxSSV;
        document.getElementById('taxNDFL').value = settings.taxNDFL;
        document.getElementById('productionMarkup').value = settings.productionMarkup ?? 20;
        document.getElementById('electricityPrice').value = settings.electricityPrice ?? 0;
        document.getElementById('monthlyHours').value = settings.monthlyHours ?? 160;
        document.getElementById('unitOverhead').value = settings.unitOverhead ?? 0;
        document.getElementById('warrantyMonths').value = settings.warrantyMonths;
        document.getElementById('passportSpecs').value = settings.passportSpecs;
        document.getElementById('autoCalculateTax').checked = settings.autoCalculateTax;
        document.getElementById('notifications').checked = settings.notifications;
        document.getElementById('showCurrencySymbol').checked = settings.showCurrencySymbol !== false;

        if (defaultCurrencySelect) {
            defaultCurrencySelect.innerHTML = '<option value="">-- Tanlang --</option>';
            currencies.forEach(c => {
                const opt = document.createElement('option');
                opt.value = c.code;
                opt.textContent = `${c.code} — ${c.name}`;
                defaultCurrencySelect.appendChild(opt);
            });
            defaultCurrencySelect.value = settings.defaultCurrency || (currencies[0] && currencies[0].code) || '';
        }
    }

    async handleSaveSettings(e) {
        e.preventDefault();

        if (!this.canEditSettings()) {
            this.showMessage('Faqat administrator sozlamalarni o\'zgartira oladi', 'error');
            return;
        }

        const settings = {
            taxRegime: document.getElementById('taxRegime').value,
            taxVAT: parseFloat(document.getElementById('taxVAT').value),
            taxIncome: parseFloat(document.getElementById('taxIncome').value),
            taxTurnover: parseFloat(document.getElementById('taxTurnover').value),
            taxSSV: parseFloat(document.getElementById('taxSSV').value),
            taxNDFL: parseFloat(document.getElementById('taxNDFL').value),
            productionMarkup: parseFloat(document.getElementById('productionMarkup').value) || 0,
            electricityPrice: parseFloat(document.getElementById('electricityPrice').value) || 0,
            monthlyHours: parseFloat(document.getElementById('monthlyHours').value) || 160,
            unitOverhead: parseFloat(document.getElementById('unitOverhead').value) || 0,
            warrantyMonths: parseInt(document.getElementById('warrantyMonths').value, 10) || 12,
            passportSpecs: document.getElementById('passportSpecs').value.trim(),
            autoCalculateTax: document.getElementById('autoCalculateTax').checked,
            notifications: document.getElementById('notifications').checked,
            defaultCurrency: document.getElementById('defaultCurrency')?.value || 'UZS',
            showCurrencySymbol: document.getElementById('showCurrencySymbol')?.checked
        };

        try {
            await api.updateSettings(settings);
        } catch (err) {
            this.showMessage('Sozlamalarni saqlashda xato: ' + err.message, 'error');
            return;
        }
        await this.loadCurrencies();
        this.showMessage('Sozlamalar muvaffaqiyatli saqlandi', 'success');
    }

    // BACKUP & RESTORE
    async backupData() {
        const data = await api.getBackup();

        const fileName = `Backup_${new Date().toISOString().split('T')[0]}.json`;
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        a.click();
        window.URL.revokeObjectURL(url);

        this.showMessage('Ma\'lumotlar zaxiraga olingan faylga saqlandi', 'success');
    }

    async restoreData(e) {
        const file = e.target.files[0];
        if (!file) return;

        if (!this.canEditSettings()) {
            this.showMessage('Faqat administrator ma\'lumotlarni qaytara oladi', 'error');
            e.target.value = '';
            return;
        }
        if (!(await this.confirmDialog('DIQQAT: hamma ma\'lumot fayldagi holatga qaytadi. Faylda yo\'q yozuvlar "bekor qilingan" deb belgilanadi. Hozirgi holatning zaxirasi avval avtomatik yuklab olinadi. Davom etilsinmi?'))) {
            e.target.value = '';
            return;
        }

        const reader = new FileReader();
        reader.onload = async (event) => {
            try {
                const data = JSON.parse(event.target.result);

                // Tiklashdan oldingi holat yuklab qo'yiladi - noto'g'ri fayl tanlansa qaytish mumkin
                await this.backupData();
                await api.restoreBackup(data);

                this.showMessage('Ma\'lumotlar muvaffaqiyatli qaytarildi. Sahifa yangilanadi...', 'success');
                setTimeout(() => window.location.reload(), 1200);
            } catch (error) {
                this.showMessage('Faylni qayta ishlashda xato: ' + error.message, 'error');
            }
        };
        reader.readAsText(file);
    }

    async clearAllData() {
        if (!this.canEditSettings()) {
            this.showMessage('Faqat administrator barcha ma\'lumotlarni o\'chira oladi', 'error');
            return;
        }
        if (!(await this.confirmDialog('DIQQAT: bu serverdagi umumiy (barcha foydalanuvchilar ko\'radigan) ma\'lumotlarni ro\'yxatlardan olib tashlaydi (bazada "bekor qilingan" belgisi bilan saqlanadi). Davom etilsinmi?', 'Diqqat!'))) {
            return;
        }
        if (!(await this.confirmDialog('Ishonchingiz komilmi? Bu amalni ilovadan orqaga qaytarib bo\'lmaydi.', 'Oxirgi tasdiq'))) {
            return;
        }

        try {
            const [clients, suppliers, products, transactions, invoices, employees,
                productionRecipes, productionOrders, documents, units, sales, claims] = await Promise.all([
                api.getClients(), api.getSuppliers(), api.getProducts(), api.getTransactions(), api.getInvoices(),
                api.getEmployees(), api.getProductionRecipes(), api.getProductionOrders(), api.getDocuments(), api.getProductionUnits(), api.getSales(), api.getWarrantyClaims()
            ]);
            await Promise.all(claims.map(w => api.deleteWarrantyClaim(w.id)));
            await Promise.all(documents.map(d => api.deleteDocument(d.id)));
            // Mahsulotlar avval bekor qilinadi - aks holda sotilib ketgan mahsulot buyurtmasini bekor qilib bo'lmaydi
            await Promise.all(products.map(p => api.deleteProduct(p.id)));
            // To'lovi bor savdo bekor bo'lmaydi, shuning uchun avval tranzaksiyalar
            await Promise.all(transactions.map(t => api.deleteTransaction(t.id)));
            await Promise.all(invoices.map(i => api.deleteInvoice(i.id)));
            await Promise.all(sales.filter(s => s.orderId).map(s => api.deleteSale(s.id)));
            await Promise.all(productionOrders.map(o => api.deleteProductionOrder(o.id)));
            // Tayyor donalar o'z buyurtmasi bilan birga bekor bo'ladi
            await Promise.all(units.filter(u => u.status !== 'done').map(u => api.deleteProductionUnit(u.id)));
            await Promise.all(productionRecipes.map(r => api.deleteProductionRecipe(r.id)));
            await Promise.all(employees.map(e => api.deleteEmployee(e.id)));
            await Promise.all(clients.map(c => api.deleteClient(c.id)));
            await Promise.all(suppliers.map(s => api.deleteSupplier(s.id)));
        } catch (err) {
            this.showMessage('Tozalashda xato: ' + err.message, 'error');
            return;
        }

        this.showMessage('Barcha ma\'lumotlar o\'chirildi', 'success');
        setTimeout(() => window.location.reload(), 1500);
    }

    // ==================== EXCEL IMPORT/EXPORT ====================

    reportImportResult(label, imported, errors, extraMsg) {
        const base = extraMsg || `${label}: ${imported} ta qator import qilindi`;
        if (errors && errors.length) {
            const preview = errors.slice(0, 5).join('\n');
            const more = errors.length > 5 ? `\n... yana ${errors.length - 5} ta xato` : '';
            this.showMessage(`${base}. ${errors.length} ta qatorda xato bor.`, imported > 0 ? 'success' : 'error');
            this.alertDialog(`${preview}${more}`, 'Import xatolari');
        } else {
            this.showMessage(base, 'success');
        }
    }

    resolveProductCategory(value) {
        const keys = ['electronics', 'clothing', 'food', 'furniture', 'materials', 'other'];
        if (!value) return 'other';
        const v = String(value).toLowerCase().trim();
        if (keys.includes(v)) return v;
        const found = keys.find(k => v.includes(k) || this.getCategoryLabel(k).toLowerCase().includes(v));
        return found || 'other';
    }

    resolveSupplierProductType(value) {
        const keys = ['materials', 'equipment', 'services', 'transport', 'other'];
        if (!value) return '';
        const v = String(value).toLowerCase().trim();
        if (keys.includes(v)) return v;
        const found = keys.find(k => v.includes(k) || this.getProductTypeLabel(k).toLowerCase().includes(v));
        return found || '';
    }

    // Products
    async exportProductsToExcel() {
        const products = await api.getProducts();
        const rows = products.map(p => ({
            name: p.name, category: this.getCategoryLabel(p.category), unit: p.unit, barcode: p.barcode,
            minStock: p.minStock, purchasePrice: p.purchasePrice, sellingPrice: p.sellingPrice,
            default_currency: p.default_currency, stock: p.stock
        }));
        excelManager.exportRows('products', rows);
        this.showMessage(`${rows.length} ta mahsulot Excel'ga eksport qilindi`, 'success');
    }

    async importProductsFromExcel(e) {
        const file = e.target.files[0];
        if (!file) return;
        try {
            const { rows, errors } = await excelManager.readFile('products', file);
            const defaultCurrency = (this.settings && this.settings.defaultCurrency) || 'UZS';
            let imported = 0;
            for (const r of rows) {
                if (!r.name) continue;
                try {
                    await api.addProduct({
                        name: r.name,
                        category: this.resolveProductCategory(r.category),
                        unit: r.unit || 'dona',
                        barcode: r.barcode || '',
                        minStock: r.minStock || 10,
                        purchasePrice: r.purchasePrice || 0,
                        sellingPrice: r.sellingPrice || 0,
                        default_currency: r.default_currency || defaultCurrency
                    });
                    imported++;
                } catch (err) {
                    errors.push(`${r.name}: ${err.message}`);
                }
            }
            await this.loadInventory();
            await this.updateProductDropdowns();
            this.reportImportResult('Mahsulotlar', imported, errors);
        } catch (err) {
            this.showMessage('Import xatosi: ' + err.message, 'error');
        }
        e.target.value = '';
    }

    // Clients
    async exportClientsToExcel() {
        const clients = await api.getClients();
        const rows = clients.map(c => ({
            name: c.name, stir: c.stir, bankAccount: c.bankAccount, mfo: c.mfo, phone: c.phone, address: c.address
        }));
        excelManager.exportRows('clients', rows);
        this.showMessage(`${rows.length} ta mijoz Excel'ga eksport qilindi`, 'success');
    }

    async importClientsFromExcel(e) {
        const file = e.target.files[0];
        if (!file) return;
        try {
            const { rows, errors } = await excelManager.readFile('clients', file);
            let imported = 0;
            for (const r of rows) {
                if (!r.name) continue;
                await api.addClient({
                    name: r.name, stir: r.stir || '', bankAccount: r.bankAccount || '', mfo: r.mfo || '',
                    phone: r.phone || '', address: r.address || ''
                });
                imported++;
            }
            await this.displayClients();
            await this.updateClientDropdowns();
            await this.updateSupplierDropdowns();
            this.reportImportResult('Mijozlar', imported, errors);
        } catch (err) {
            this.showMessage('Import xatosi: ' + err.message, 'error');
        }
        e.target.value = '';
    }

    // Suppliers
    async exportSuppliersToExcel() {
        const suppliers = await api.getSuppliers();
        const rows = suppliers.map(s => ({
            name: s.name, stir: s.stir, bankAccount: s.bankAccount, mfo: s.mfo, phone: s.phone, address: s.address,
            productType: this.getProductTypeLabel(s.productType)
        }));
        excelManager.exportRows('suppliers', rows);
        this.showMessage(`${rows.length} ta yetkazib beruvchi Excel'ga eksport qilindi`, 'success');
    }

    async importSuppliersFromExcel(e) {
        const file = e.target.files[0];
        if (!file) return;
        try {
            const { rows, errors } = await excelManager.readFile('suppliers', file);
            let imported = 0;
            for (const r of rows) {
                if (!r.name) continue;
                await api.addSupplier({
                    name: r.name, stir: r.stir || '', bankAccount: r.bankAccount || '', mfo: r.mfo || '',
                    phone: r.phone || '', address: r.address || '',
                    productType: this.resolveSupplierProductType(r.productType)
                });
                imported++;
            }
            await this.displaySuppliers();
            await this.updateSupplierDropdowns();
            this.reportImportResult('Yetkazib beruvchilar', imported, errors);
        } catch (err) {
            this.showMessage('Import xatosi: ' + err.message, 'error');
        }
        e.target.value = '';
    }

    // Transactions
    async exportTransactionsToExcel() {
        const [clients, suppliers, transactions] = await Promise.all([api.getClients(), api.getSuppliers(), api.getTransactions()]);
        const clientMap = new Map(clients.map(c => [c.id, c]));
        const supplierMap = new Map(suppliers.map(s => [s.id, s]));
        const rows = transactions.map(t => {
            const party = t.clientId ? clientMap.get(t.clientId) : (t.supplierId ? supplierMap.get(t.supplierId) : null);
            const partyInfo = party ? `${party.bankAccount || ''}/${party.stir || ''}/${party.name || ''}` : '';
            return {
                date: t.date ? String(t.date).split('T')[0] : '',
                partyInfo,
                docNumber: '',
                mfo: (party && party.mfo) || '',
                debit: t.type === 'expense' ? t.amount : '',
                credit: t.type === 'expense' ? '' : t.amount,
                description: t.description || '',
                type: t.type,
                category: t.category
            };
        });
        excelManager.exportRows('transactions', rows);
        this.showMessage(`${rows.length} ta tranzaksiya Excel'ga eksport qilindi`, 'success');
    }

    // "Sana" ustunini "DD.MM.YYYY HH:MM:SS" (bank ko'chirmasi) yoki ISO formatdan tanib oladi
    parseImportedDate(raw) {
        if (!raw) return '';
        const str = String(raw).trim();
        const dmy = str.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/);
        if (dmy) {
            const [, d, mo, y] = dmy;
            return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
        }
        const iso = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (iso) return iso[0];
        const parsed = new Date(str);
        if (!isNaN(parsed.getTime())) return parsed.toISOString().split('T')[0];
        return str;
    }

    // "Tashkilot xisob raqami/Tashkilot STIRi/Tashkilot nomi" ustunini "/" bo'yicha ajratadi:
    // 1-qism — 20 xonali hisob raqami, 2-qism — 9/14 xonali STIR, qolgani — tashkilot nomi
    parsePartyInfo(raw) {
        if (!raw) return { bankAccount: '', stir: '', name: '' };
        const parts = String(raw).split('/').map(p => p.trim());
        return {
            bankAccount: parts[0] || '',
            stir: parts[1] || '',
            name: parts.slice(2).join('/').trim()
        };
    }

    resolveTransactionCategory(value) {
        const keys = ['sales', 'services', 'materials', 'salaries', 'social_tax', 'rent', 'utilities', 'transport', 'other'];
        if (!value) return 'other';
        const v = String(value).toLowerCase().trim();
        if (keys.includes(v)) return v;
        const found = keys.find(k => v.includes(k) || this.getCategoryLabel(k).toLowerCase().includes(v));
        return found || 'other';
    }

    async importTransactionsFromExcel(e) {
        const file = e.target.files[0];
        if (!file) return;
        try {
            const { rows, errors } = await excelManager.readFile('transactions', file);
            const [clients, suppliers] = await Promise.all([api.getClients(), api.getSuppliers()]);
            this.bankParties = { clients, suppliers };
            const items = [];
            for (const r of rows) {
                const debit = parseFloat(r.debit) || 0;
                const credit = parseFloat(r.credit) || 0;
                if (!r.date || (!debit && !credit)) continue;

                const t = String(r.type || '').toLowerCase();
                // Savdo to'lovi eksportdan qaytib kelsa daromad bo'lib qolmasin - u Savdo bo'limida kiritiladi
                if (t === 'payment') continue;
                let type = null;
                if (t.includes('income') || t.includes('daromad') || t.includes('xarid')) type = 'income';
                else if (t.includes('expense') || t.includes('chiqim') || t.includes('xaraj')) type = 'expense';
                if (!type) type = credit > 0 ? 'income' : 'expense';

                const party = { ...this.parsePartyInfo(r.partyInfo), mfo: r.mfo || '' };
                const purpose = r.description || '';
                const found = party.name && this.findBankParty(type === 'income' ? clients : suppliers, party);
                items.push({
                    partyInfo: party,
                    row: {
                        type, date: this.parseImportedDate(r.date), amount: Math.abs(type === 'income' ? (credit || debit) : (debit || credit)),
                        clientId: type === 'income' && found ? found.id : '', supplierId: type === 'expense' && found ? found.id : '',
                        party: party.stir || party.bankAccount || party.name, docNumber: r.docNumber || '',
                        category: this.resolveTransactionCategory(r.category),
                        description: r.docNumber ? (purpose ? `№${r.docNumber} — ${purpose}` : `№${r.docNumber}`) : purpose
                    }
                });
            }
            if (!items.length) {
                this.reportImportResult('Tranzaksiyalar', 0, errors);
            } else {
                const matches = await api.matchBankRows(items.map(i => i.row));
                this.bankItems = items.map((item, i) => ({ ...item, match: matches[i] }));
                this.bankErrors = errors;
                this.renderBankImport();
                document.getElementById('bankImportModal').style.display = 'block';
            }
        } catch (err) {
            await this.alertDialog(err.message, 'Import xatosi');
        }
        e.target.value = '';
    }

    findBankParty(list, { stir, name }) {
        return (stir && list.find(p => p.stir && p.stir === stir)) || list.find(p => (p.name || '').toLowerCase() === name.toLowerCase());
    }

    // Har bir kirim uchun tanlov. Birinchi variant - dasturning taklifi.
    bankChoices({ row, match, partyInfo }) {
        const money = (v) => `${this.formatNumber(v)} so'm`;
        const choices = [];
        const advance = (rest) => (rest > 0 ? `, ortgani avans: ${money(rest)}` : '');
        if (match.payment) choices.push({ label: `Savdoda yozilgan (${match.payment.date}), qayta yozilmasin`, choice: 'payment', paymentId: match.payment.id });
        if (match.allocations.length) {
            choices.push({ label: `Savdoga: ${match.allocations.map(a => `${a.number} ${money(a.amount)}`).join(' + ')}${advance(match.rest)}`, choice: 'sales', saleIds: match.allocations.map(a => a.id) });
        }
        const only = match.allocations.length === 1 && match.allocations[0].id;
        match.sales.filter(s => s.id !== only).forEach(s => choices.push({
            label: `Faqat ${s.number} (qoldiq ${money(s.remaining)})${advance(Math.max(0, row.amount - s.remaining))}`, choice: 'sales', saleIds: [s.id] }));
        choices.push({ label: 'Daromad (savdoga aloqasi yo\'q)', choice: 'other' });
        if (partyInfo.name) choices.push({ label: 'Mijoz avansi (savdosi hali yo\'q)', choice: 'advance' });
        choices.push({ label: 'Yozilmasin', choice: 'skip' });
        return choices;
    }

    renderBankImport() {
        const fresh = this.bankItems.filter(i => !i.match.duplicate);
        const count = (type) => fresh.filter(i => i.row.type === type).length;
        document.getElementById('bankImportSummary').textContent =
            `Kirim: ${count('income')} ta, chiqim: ${count('expense')} ta. Avval yuklangan (o'tkazib yuboriladi): ${this.bankItems.length - fresh.length} ta.`
            + (this.bankErrors.length ? ` Faylda ${this.bankErrors.length} ta xato qator bor.` : '');
        const rows = this.bankItems.map((item, i) => ({ item, i })).filter(({ item }) => !item.match.duplicate && item.row.type === 'income');
        document.getElementById('bankImportTable').style.display = rows.length ? '' : 'none';
        document.getElementById('bankImportBody').innerHTML = rows.map(({ item, i }) => `
            <tr>
                <td style="white-space: nowrap;">${esc(item.row.date)}</td>
                <td>${esc(item.partyInfo.name || '-')}${item.partyInfo.name && !item.row.clientId ? '<br><small>yangi mijoz</small>' : ''}</td>
                <td><strong>${this.formatNumber(item.row.amount)}</strong></td>
                <td><small>${esc(item.row.description)}</small></td>
                <td><select data-index="${i}" aria-label="Nima qilinsin" style="max-width: 20rem;">${this.bankChoices(item).map((c, n) => `<option value="${n}">${esc(c.label)}</option>`).join('')}</select><br><small>${esc(this.bankChoices(item)[0].label)}</small></td>
            </tr>`).join('');
        document.getElementById('bankImportBtn').disabled = fresh.length === 0;
    }

    // Kontragentni topadi, bo'lmasa ochadi; bo'sh rekvizitlarini to'ldiradi
    async ensureBankParty({ row, partyInfo }, stats) {
        if (!partyInfo.name) return;
        const { bankAccount, stir, name, mfo } = partyInfo;
        const income = row.type === 'income';
        const list = income ? this.bankParties.clients : this.bankParties.suppliers;
        let party = this.findBankParty(list, partyInfo);
        if (!party) {
            party = await (income ? api.addClient({ name, stir, bankAccount, mfo }) : api.addSupplier({ name, stir, bankAccount, mfo }));
            list.push(party);
            stats.created++;
        } else if ((!party.bankAccount && bankAccount) || (!party.mfo && mfo) || (!party.stir && stir)) {
            const data = {
                ...party, stir: party.stir || stir, bankAccount: party.bankAccount || bankAccount, mfo: party.mfo || mfo
            };
            Object.assign(party, await (income ? api.updateClient(party.id, data) : api.updateSupplier(party.id, data)));
            stats.updated++;
        }
        row[income ? 'clientId' : 'supplierId'] = party.id;
    }

    async confirmBankImport() {
        const stats = { created: 0, updated: 0 };
        let done;
        try {
            done = await this.withLoading(document.getElementById('bankImportBtn'), async () => {
                const rows = [];
                for (const [i, item] of this.bankItems.entries()) {
                    let choice = { choice: 'other' };
                    if (!item.match.duplicate && item.row.type === 'income') {
                        choice = this.bankChoices(item)[document.querySelector(`#bankImportBody select[data-index="${i}"]`).value];
                    }
                    if (choice.choice === 'skip') continue;
                    if (!item.match.duplicate) await this.ensureBankParty(item, stats);
                    // Takror qatorlar ham yuboriladi: server ularni o'zi tanib o'tkazib yuboradi
                    rows.push({ ...item.row, ...choice });
                }
                return rows.length ? api.importBankRows(rows) : { sales: 0, advance: 0, matched: 0, other: 0, duplicates: 0 };
            });
        } catch (err) {
            await this.alertDialog(`${err.message}. Faylni qayta yuklashingiz mumkin: yozilgan qatorlar takrorlanmaydi.`, 'Import xatosi');
            return;
        }
        document.getElementById('bankImportModal').style.display = 'none';
        await this.displayTransactions();
        await this.loadDashboard();
        await this.updateClientDropdowns();
        await this.updateSupplierDropdowns();
        const parts = [[done.sales, 'savdoga bog\'landi'], [done.advance, 'avans'], [done.matched, 'avval yozilgan to\'lov'], [done.other, 'daromad/chiqim'],
            [done.duplicates, 'takror o\'tkazildi'], [stats.created, 'yangi kontragent'], [stats.updated, 'kontragent to\'ldirildi']];
        const imported = done.sales + done.advance + done.matched + done.other;
        this.reportImportResult('Bank', imported, this.bankErrors, `Bank ko'chirmasi: ${parts.filter(([n]) => n).map(([n, label]) => `${n} ta ${label}`).join(', ') || 'hech narsa yozilmadi'}`);
    }

    async importSetup(e) {
        const file = e.target.files[0];
        e.target.value = '';
        if (!file) return;
        try {
            const { data, errors } = setupImport.parse(XLSX.read(await file.arrayBuffer()));
            if (errors.length) {
                await this.alertDialog(`Hech narsa yozilmadi. Faylni to'g'rilab, qayta yuklang: ${errors.slice(0, 12).join('; ')}${errors.length > 12 ? ` va yana ${errors.length - 12} ta` : ''}`, 'Fayl to\'liq emas');
                return;
            }
            const cost = data.materials.reduce((sum, m) => sum + m.norm * m.price, 0);
            const question = `${data.materials.length} ta material, ${data.employees.length} ta xodim. Bitta "${data.settings.productName}" uchun material: ${this.formatNumber(cost)} so'm. Kiritilsinmi?`;
            if (!(await this.confirmDialog(question))) return;
            const done = await this.withLoading(document.getElementById('setupImportBtn'), () => setupImport.apply(api, data));
            await this.loadSettings();
            await this.alertDialog(`Kiritildi: ${done.materials} ta material, ${done.employees} ta xodim, retsept va sozlamalar.`
                + (done.kept.length ? ` Avvaldan bor, qoldiq va narxiga tegilmadi: ${done.kept.join(', ')}.` : ''), 'Tayyor');
        } catch (err) {
            await this.alertDialog(`${err.message}. Faylni qayta yuklashingiz mumkin, yozilganlari ikkilanmaydi.`, 'Import xatosi');
        }
    }

    linkPayment(transactionId) {
        return this.saleAction((id) => api.linkSalePayment(id, transactionId), 'Tushum savdoga bog\'landi');
    }

    // Employees
    async exportEmployeesToExcel() {
        const employees = await api.getEmployees();
        const rows = employees.map(emp => ({
            name: emp.name, position: emp.position, salary: emp.salary, taxRate: emp.taxRate
        }));
        excelManager.exportRows('employees', rows);
        this.showMessage(`${rows.length} ta xodim Excel'ga eksport qilindi`, 'success');
    }

    async importEmployeesFromExcel(e) {
        const file = e.target.files[0];
        if (!file) return;
        try {
            const { rows, errors } = await excelManager.readFile('employees', file);
            const settings = await api.getSettings();
            const defaultNdfl = settings.taxNDFL || 12;
            let imported = 0;
            for (const r of rows) {
                if (!r.name) continue;
                await api.addEmployee({
                    name: r.name, position: r.position || '',
                    salary: r.salary || 0,
                    taxRate: r.taxRate || defaultNdfl
                });
                imported++;
            }
            await this.displayEmployees();
            await this.updateEmployeeDropdowns();
            this.reportImportResult('Xodimlar', imported, errors);
        } catch (err) {
            this.showMessage('Import xatosi: ' + err.message, 'error');
        }
        e.target.value = '';
    }

    // Elektron hujjatlar almashinuvi — soliq.uz/Didox "docs_<STIR>.xlsx" eksport formati bilan ishlash.
    // Har bir hisob-faktura: sarlavha (sotuvchi/xaridor rekvizitlari) + tovar/xizmat qatorlari.
    companyInfoToDocCompany(companyInfo) {
        return {
            legalForm: companyInfo.companyLegalForm, name: companyInfo.companyName, stir: companyInfo.companyStir,
            oked: companyInfo.companyOked, address: companyInfo.companyAddress, phone: companyInfo.companyPhone,
            bankName: companyInfo.companyBankName, bankAccount: companyInfo.companyBankAccount, mfo: companyInfo.companyMfo,
            director: companyInfo.companyDirector, accountant: companyInfo.companyAccountant
        };
    }

    // Faqat meta (items) saqlangan elektron hisob-fakturalarni asl soliq.uz ustun formatida eksport qiladi.
    async exportDocumentExchangeToExcel() {
        const [documents, clients, suppliers, companyInfo] = await Promise.all([
            api.getDocuments(), api.getClients(), api.getSuppliers(), api.getCompanyInfo()
        ]);
        const clientMap = new Map(clients.map(c => [c.id, c]));
        const supplierMap = new Map(suppliers.map(s => [s.id, s]));
        const company = {
            stir: companyInfo.companyStir || '', name: companyInfo.companyName || '',
            bankAccount: companyInfo.companyBankAccount || '', mfo: companyInfo.companyMfo || ''
        };

        const blocks = [];
        documents.filter(d => d.type === 'invoice-faktura' && d.meta).forEach(d => {
            let meta;
            try { meta = JSON.parse(d.meta); } catch { return; }
            if (!meta.items || !meta.items.length) return;

            let seller, buyer;
            if (d.supplierId) {
                const supplier = supplierMap.get(d.supplierId);
                seller = { stir: supplier?.stir || '', name: supplier?.name || '', bankAccount: supplier?.bankAccount || '', mfo: supplier?.mfo || '' };
                buyer = company;
            } else {
                const client = clientMap.get(d.clientId);
                seller = company;
                buyer = { stir: client?.stir || '', name: client?.name || '', bankAccount: client?.bankAccount || '', mfo: client?.mfo || '' };
            }

            blocks.push({
                date: d.date, contractNumber: meta.contractNumber || '', contractDate: meta.contractDate || '',
                seller, buyer, vatRate: meta.vatRate || 12, items: meta.items
            });
        });

        excelManager.exportDocExchange(blocks);
        this.showMessage(`${blocks.length} ta elektron hisob-faktura Excel'ga eksport qilindi`, 'success');
    }

    // docExchange import paytida hisob-faktura qatoridagi mahsulotni ombordagi mahsulot bilan nomi bo'yicha
    // (katta-kichik harflarga sezgir bo'lmagan holda) moslashtiradi va zahirani/ishlab chiqarishni yangilaydi.
    //
    // direction 'client' — tashkilotimiz sotuvchi (sotuv):
    //   - ombordagi zahira faktura miqdoriga yetarli bo'lsa — zahiradan AYIRILADI (chiqim);
    //   - zahira yetarli bo'lmasa (jumladan mahsulot umuman topilmasa, ya'ni zahira 0) va shu mahsulot
    //     uchun "Ishlab chiqarish" bo'limida oldindan kalkulyatsiya (retsept) kiritilgan bo'lsa —
    //     yetishmagan qism shu kalkulyatsiya bo'yicha avtomatik ishlab chiqariladi (xom ashyo omborda
    //     yetarli bo'lsa), so'ng to'liq faktura miqdorida sotiladi (chiqim) va ishlab chiqarilgan qism
    //     haqida tannarx/foyda ko'rsatilgan dalolatnoma hujjati shakllantiriladi;
    //   - retsept ham topilmasa — o'tkazib yuboriladi va ogohlantirish beriladi.
    //     (Retsept mahsulotning DB'dagi ID'siga bog'lanadi, shuning uchun mahsulot avval "Ombor"da
    //     kamida 0 zahira bilan va unga retsept "Ishlab chiqarish"da oldindan yaratilgan bo'lishi kerak.)
    // direction 'supplier' — tashkilotimiz xaridor (xarid) — zahiraga QO'SHILADI (kirim); topilmasa yangi mahsulot yaratiladi.
    async applyDocExchangeInventoryItem(ctx, item, direction, date, number) {
        const { products, recipes, errors, counters, company, defaultCurrency, markupPercent } = ctx;
        const name = (item.name || '').trim();
        if (!name || !item.quantity) return;
        const norm = name.toLowerCase();
        let product = products.find(p => (p.name || '').trim().toLowerCase() === norm);

        if (direction === 'client') {
            // Oldingi qatorlar qoldiqni o'zgartirgan bo'lishi mumkin - joriy qoldiqni serverdan olamiz
            if (product) Object.assign(product, await api.getProductById(product.id));
            const available = product ? (parseFloat(product.stock) || 0) : 0;
            const shortfall = item.quantity - available;

            if (shortfall <= 0) {
                await api.addInventoryMovement({ productId: product.id, type: 'out', quantity: item.quantity, date, description: `Hisob-faktura ${number} bo'yicha sotildi` });
                counters.stockOut++;
                return;
            }

            if (!product) {
                errors.push(`"${name}" ombordan topilmadi — chiqim qilinmadi (hisob-faktura ${number})`);
                return;
            }

            const recipe = recipes.find(r => r.finishedProductId === product.id);
            if (!recipe) {
                errors.push(`"${name}" ombordagi zahira yetarli emas (${available}/${item.quantity}) va unga mos kalkulyatsiya (retsept) yo'q — chiqim qilinmadi (hisob-faktura ${number})`);
                return;
            }

            const materials = recipe.materials.map(m => ({ productId: m.productId, quantity: (m.qtyPerUnit || 0) * shortfall }));

            let order;
            try {
                order = await api.addProductionOrder({
                    finishedProductId: product.id, producedQuantity: shortfall, materials,
                    date, description: `Hisob-faktura ${number} bo'yicha yetishmagan ${shortfall} ${product.unit || 'dona'} avtomatik ishlab chiqarildi ("${recipe.name}" kalkulyatsiyasi)`,
                    recipeId: recipe.id
                });
            } catch (err) {
                errors.push(`"${name}": kalkulyatsiya bo'yicha ishlab chiqarib bo'lmadi (${err.message}) — chiqim qilinmadi (hisob-faktura ${number})`);
                return;
            }
            counters.produced++;

            await api.addInventoryMovement({ productId: product.id, type: 'out', quantity: item.quantity, date, description: `Hisob-faktura ${number} bo'yicha sotildi` });
            counters.stockOut++;

            const materialCost = order.productionCost || 0;
            const markupAmount = materialCost * (markupPercent / 100);
            const totalCost = materialCost + markupAmount;
            const unitCost = shortfall > 0 ? totalCost / shortfall : 0;
            const sellingTotal = shortfall * (parseFloat(item.price) || 0);

            const materialDetails = recipe.materials.map(m => {
                const mp = products.find(p => p.id === m.productId);
                const qty = (m.qtyPerUnit || 0) * shortfall;
                return { name: mp ? mp.name : "Noma'lum", qtyPerUnit: m.qtyPerUnit, quantity: qty, unit: (mp && mp.unit) || '', cost: qty * ((mp && mp.purchasePrice) || 0) };
            });

            const certNumber = `ISHLAB-${number}-${product.id.slice(0, 6)}`;
            const certHtml = documentManager.buildProductionCertificate({
                company, number: certNumber, date,
                recipeName: recipe.name, finishedProductName: product.name,
                producedQuantity: shortfall, unit: product.unit || item.unit || 'dona',
                materials: materialDetails, materialCost, markupPercent, markupAmount, totalCost, unitCost,
                sellingTotal, profit: sellingTotal - totalCost, invoiceNumber: number
            });

            await api.addDocument({
                type: 'act', number: certNumber, date, html: certHtml,
                meta: { kind: 'production-certificate', recipeId: recipe.id, finishedProductId: product.id, producedQuantity: shortfall, materialCost, markupPercent, totalCost }
            });
            counters.certificates++;
        } else {
            if (!product) {
                product = await api.addProduct({
                    name, category: 'materials', unit: item.unit || 'dona',
                    minStock: 10, purchasePrice: item.price || 0, sellingPrice: item.price || 0,
                    default_currency: defaultCurrency
                });
                products.push(product);
                counters.createdProducts++;
            }
            await api.addInventoryMovement({ productId: product.id, type: 'in', quantity: item.quantity, date, description: `Hisob-faktura ${number} bo'yicha xarid qilindi` });
            counters.stockIn++;
        }
    }

    // Bir xil sotuvchi/xaridor STIRi + shartnoma raqami + sana bo'yicha mos hujjat topilsa qayta yaratmaydi.
    // Tashkilotingiz STIRi sotuvchi ustunida bo'lsa — kontragent "Mijozlar"ga, xaridor ustunida bo'lsa — "Yetkazib beruvchilar"ga joylashtiriladi.
    // Har bir tovar qatori "Ombor" bo'limidagi mahsulot bilan nomi bo'yicha moslashtirilib, zahira mos ravishda kirim/chiqim qilinadi.
    async importDocumentExchangeFromExcel(e) {
        const file = e.target.files[0];
        if (!file) return;
        try {
            const { blocks, errors } = await excelManager.readDocExchangeFile(file);
            const [documents, clients, suppliers, companyInfo, products, settings, recipes] = await Promise.all([
                api.getDocuments(), api.getClients(), api.getSuppliers(), api.getCompanyInfo(), api.getProducts(), api.getSettings(), api.getProductionRecipes()
            ]);
            const defaultCurrency = (settings && settings.defaultCurrency) || 'UZS';
            const markupPercent = parseFloat(settings && settings.productionMarkup) || 0;
            const invCounters = { createdProducts: 0, stockIn: 0, stockOut: 0, produced: 0, certificates: 0 };
            const company = this.companyInfoToDocCompany(companyInfo);
            const companyStir = (companyInfo.companyStir || '').trim();
            if (!companyStir) {
                this.showMessage('Avval "🏢 Tashkilot" bo\'limida STIR raqamini to\'ldiring', 'error');
                e.target.value = '';
                return;
            }

            const byNumber = new Map(documents.filter(d => d.number).map(d => [d.number, d]));

            let created = 0, skipped = 0, createdClients = 0, createdSuppliers = 0, updatedParties = 0;

            for (const b of blocks) {
                if (!b.items.length) { skipped++; continue; }

                let direction;
                if (b.sellerStir === companyStir) direction = 'client';
                else if (b.buyerStir === companyStir) direction = 'supplier';
                else {
                    errors.push(`${b.__row}-qator: hujjatda tashkilotingiz STIRi (${companyStir}) uchramadi — o'tkazib yuborildi`);
                    skipped++;
                    continue;
                }

                const number = b.contractNumber
                    ? `HF-${b.contractNumber}-${b.date}`
                    : `HF-${b.date}-${direction === 'client' ? b.buyerStir : b.sellerStir}-${b.__row}`;
                if (byNumber.has(number)) { skipped++; continue; }

                let clientId = null, supplierId = null, docCompany = company, docClient = null;
                if (direction === 'client') {
                    let client = (b.buyerStir && clients.find(c => c.stir && c.stir === b.buyerStir))
                        || clients.find(c => (c.name || '').toLowerCase() === b.buyerName.toLowerCase());
                    if (!client) {
                        client = await api.addClient({ name: b.buyerName, stir: b.buyerStir, bankAccount: b.buyerAccount, mfo: b.buyerMfo });
                        clients.push(client);
                        createdClients++;
                    } else if (!client.bankAccount || !client.mfo || !client.stir) {
                        const upd = await api.updateClient(client.id, {
                            name: client.name, stir: client.stir || b.buyerStir,
                            bankAccount: client.bankAccount || b.buyerAccount, mfo: client.mfo || b.buyerMfo,
                            phone: client.phone, address: client.address
                        });
                        Object.assign(client, upd);
                        updatedParties++;
                    }
                    clientId = client.id;
                    docClient = { name: client.name, stir: client.stir, address: client.address, phone: client.phone, bankAccount: client.bankAccount, mfo: client.mfo };
                } else {
                    let supplier = (b.sellerStir && suppliers.find(s => s.stir && s.stir === b.sellerStir))
                        || suppliers.find(s => (s.name || '').toLowerCase() === b.sellerName.toLowerCase());
                    if (!supplier) {
                        supplier = await api.addSupplier({ name: b.sellerName, stir: b.sellerStir, bankAccount: b.sellerAccount, mfo: b.sellerMfo });
                        suppliers.push(supplier);
                        createdSuppliers++;
                    } else if (!supplier.bankAccount || !supplier.mfo || !supplier.stir) {
                        const upd = await api.updateSupplier(supplier.id, {
                            name: supplier.name, stir: supplier.stir || b.sellerStir,
                            bankAccount: supplier.bankAccount || b.sellerAccount, mfo: supplier.mfo || b.sellerMfo,
                            phone: supplier.phone, address: supplier.address, productType: supplier.productType
                        });
                        Object.assign(supplier, upd);
                        updatedParties++;
                    }
                    supplierId = supplier.id;
                    // Xarid hisob-fakturasida "Sotuvchi" — yetkazib beruvchi, "Xaridor" — o'z tashkilotimiz
                    docCompany = { name: supplier.name, stir: supplier.stir, address: supplier.address, phone: supplier.phone, bankName: '', bankAccount: supplier.bankAccount, mfo: supplier.mfo };
                    docClient = { name: company.name, stir: company.stir, address: company.address, phone: company.phone, bankAccount: company.bankAccount, mfo: company.mfo };
                }

                const items = b.items.map(it => ({ name: it.name, quantity: it.quantity, price: it.price }));
                const html = documentManager.build('invoice-faktura', {
                    company: docCompany, client: docClient, date: b.date, number, items, currency: "so'm", vatRate: b.vatRate
                });
                const meta = { items, currency: "so'm", vatRate: b.vatRate, contractNumber: b.contractNumber, contractDate: b.contractDate };
                const doc = await api.addDocument({ type: 'invoice-faktura', number, date: b.date, clientId, supplierId, html, meta });
                byNumber.set(number, doc);
                created++;

                const invCtx = { products, recipes, errors, counters: invCounters, company, defaultCurrency, markupPercent };
                for (const item of items) {
                    await this.applyDocExchangeInventoryItem(invCtx, item, direction, b.date, number);
                }
            }

            await this.displayDocumentExchange();
            if (invCounters.stockIn || invCounters.stockOut || invCounters.createdProducts) {
                await this.loadInventory();
            }
            if (invCounters.produced) {
                await this.loadProduction();
            }
            let msg = `Hujjatlar: ${created} ta hisob-faktura yaratildi`;
            if (skipped) msg += `, ${skipped} ta o'tkazib yuborildi (mavjud yoki bo'sh)`;
            if (createdClients) msg += `, ${createdClients} ta yangi mijoz avtomatik yaratildi`;
            if (createdSuppliers) msg += `, ${createdSuppliers} ta yangi yetkazib beruvchi avtomatik yaratildi`;
            if (updatedParties) msg += `, ${updatedParties} ta kontragent rekvizitlari to'ldirildi`;
            if (invCounters.stockIn) msg += `, ombor: ${invCounters.stockIn} ta qatorda kirim qilindi`;
            if (invCounters.stockOut) msg += `, ombor: ${invCounters.stockOut} ta qatorda chiqim qilindi`;
            if (invCounters.createdProducts) msg += `, ${invCounters.createdProducts} ta yangi mahsulot ombor bo'limiga qo'shildi`;
            if (invCounters.produced) msg += `, ${invCounters.produced} ta qatorda kalkulyatsiya bo'yicha avtomatik ishlab chiqarildi (${invCounters.certificates} ta dalolatnoma shakllantirildi)`;
            this.reportImportResult('Hujjatlar', created, errors, msg);
        } catch (err) {
            this.showMessage('Import xatosi: ' + err.message, 'error');
        }
        e.target.value = '';
    }

    // INVENTORY METHODS
    async loadInventory() {
        await this.updateInventoryStats();
        await this.displayProducts();
        await this.updateProductDropdowns();
        await this.loadPurchaseList();
    }

    // Ochiq buyurtmalarga yetmayotgan material
    async loadPurchaseList() {
        if (!['admin', 'manager', 'storekeeper', 'accountant'].includes(this.currentUser.role)) return;
        const { purchase } = await api.getMaterialPlan();
        this.purchaseList = purchase;
        document.getElementById('purchaseSection').style.display = purchase.length ? '' : 'none';
        document.getElementById('purchaseTableBody').innerHTML = purchase.map(p => `
            <tr>
                <td>${esc(p.name)}</td>
                <td>${esc(p.required)} ${esc(p.unit)}</td>
                <td>${esc(p.stock)} ${esc(p.unit)}</td>
                <td><strong>${esc(p.quantity)} ${esc(p.unit)}</strong></td>
                <td>${p.purchasePrice ? `${this.formatNumber(p.quantity * p.purchasePrice)} so'm` : 'narx kiritilmagan'}</td>
                <td>${esc(p.orders.join(', '))}</td>
            </tr>`).join('');
        document.getElementById('purchaseTotal').textContent =
            this.formatNumber(purchase.reduce((sum, p) => sum + p.quantity * p.purchasePrice, 0));
    }

    // SHTRIX-KOD: skaner klaviatura kabi kodni yozib, Enter bosadi
    onScan(inputId, handler) {
        document.getElementById(inputId).addEventListener('keydown', (e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            const code = e.target.value.trim();
            if (!code) return;
            e.target.value = '';
            handler(code);
        });
    }

    async scanMovement(code) {
        const product = (await api.getProducts()).find(p => p.barcode === code);
        if (!product) {
            this.showMessage(`${code} kodli mahsulot topilmadi`, 'error');
            return;
        }
        document.getElementById('movementProduct').value = product.id;
        document.getElementById('movementQuantity').focus();
    }

    // Bir mahsulot qayta skanerlansa miqdori oshadi
    scanOrder(code) {
        const product = this.saleProducts.find(p => p.barcode === code);
        if (!product) {
            this.showMessage(`${code} kodli mahsulot topilmadi`, 'error');
            return;
        }
        const rows = () => [...document.querySelectorAll('#orderRows .material-row')];
        const same = rows().find(r => r.querySelector('.order-product').value === product.id);
        if (same) {
            const quantity = same.querySelector('.order-quantity');
            quantity.value = (parseFloat(quantity.value) || 0) + 1;
        } else {
            if (!rows().some(r => !r.querySelector('.order-product').value)) this.addOrderRow();
            const select = rows().find(r => !r.querySelector('.order-product').value).querySelector('.order-product');
            select.value = product.id;
            select.dispatchEvent(new Event('change'));
        }
        this.updateOrderTotal();
    }

    async openBarcodes() {
        document.getElementById('barcodeSource').value = 'products';
        document.getElementById('barcodeSearch').value = '';
        document.getElementById('barcodeModal').style.display = 'block';
        await this.loadBarcodeRows();
    }

    async loadBarcodeRows() {
        document.getElementById('barcodeAll').checked = false;
        const products = await api.getProducts();
        if (document.getElementById('barcodeSource').value === 'units') {
            const names = new Map(products.map(p => [p.id, p.name]));
            this.barcodeRows = (await api.getProductionUnits()).filter(u => u.status === 'done')
                .map(u => ({ code: u.serial, name: names.get(u.productId) || '', unit: 'dona' }));
        } else {
            this.barcodeRows = products.map(p => ({ code: p.barcode, name: p.name, unit: p.unit || '' }));
        }
        document.getElementById('barcodeTableBody').innerHTML = this.barcodeRows.length === 0
            ? '<tr><td colspan="4" class="empty-state">Ro\'yxat bo\'sh</td></tr>'
            : this.barcodeRows.map((r, i) => `
                <tr data-index="${i}">
                    <td><input type="checkbox" aria-label="Tanlash"></td>
                    <td>${esc(r.name)}</td>
                    <td style="text-align: center;">${barcode.svg(r.code, { height: 9 })}<br><small>${esc(r.code)}</small></td>
                    <td><input type="number" min="1" max="500" step="1" value="1" style="width: 5rem;" aria-label="Yorliq soni"></td>
                </tr>`).join('');
    }

    filterBarcodeRows() {
        const term = document.getElementById('barcodeSearch').value.trim().toLowerCase();
        document.querySelectorAll('#barcodeTableBody tr[data-index]').forEach(tr => {
            const row = this.barcodeRows[tr.dataset.index];
            tr.style.display = `${row.name} ${row.code}`.toLowerCase().includes(term) ? '' : 'none';
        });
    }

    async previewBarcodes() {
        const selected = [...document.querySelectorAll('#barcodeTableBody tr[data-index]')]
            .filter(tr => tr.querySelector('input[type=checkbox]').checked)
            .map(tr => ({
                ...this.barcodeRows[tr.dataset.index],
                copies: Math.min(500, Math.max(1, parseInt(tr.querySelector('input[type=number]').value, 10) || 1))
            }));
        if (!selected.length) {
            await this.alertDialog('Avval mahsulotlarni belgilang', 'Shtrix-kod');
            return;
        }
        const format = document.getElementById('barcodeFormat').value;
        const label = (r) => `<div class="barcode-label"><div class="barcode-name">${esc(r.name)}</div>${barcode.svg(r.code, { maxWidth: 54, height: 16 })}<div>${esc(r.code)}</div></div>`;
        const html = format === 'list'
            ? `<div class="doc-header"><div class="doc-title">SHTRIX-KODLAR RO'YXATI</div><div class="doc-meta">Sana: ${documentManager.formatDate(this.today())}</div></div>
               <table class="doc-table"><thead><tr><th>#</th><th>Nomi</th><th>Birlik</th><th>Shtrix-kod</th></tr></thead><tbody>${selected.map((r, i) => `
                   <tr><td>${i + 1}</td><td>${esc(r.name)}</td><td>${esc(r.unit)}</td><td style="text-align: center;">${barcode.svg(r.code, { maxWidth: 60, height: 12 })}<br>${esc(r.code)}</td></tr>`).join('')}</tbody></table>`
            : `<div class="barcode-labels ${format === 'roll' ? 'barcode-roll' : ''}">${selected.flatMap(r => Array(r.copies).fill(label(r))).join('')}</div>`;
        this.showPrintPreview(html, 'Shtrix-kodlar', format === 'roll' ? '@page { size: 58mm 40mm; margin: 0; }' : '');
    }

    showPrintPreview(html, fileName, pageCss = '') {
        document.getElementById('qualityPreview').innerHTML = html;
        document.getElementById('printPageStyle').textContent = pageCss;
        this.qualityFileName = fileName;
        document.getElementById('qualityModal').style.display = 'block';
    }

    // ISHLAB CHIQARISH HISOBOTI
    monthOffset(offset) {
        const [y, m] = this.today().split('-').map(Number);
        const n = y * 12 + m - 1 + offset;
        return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;
    }

    async loadProductionReport() {
        const from = document.getElementById('prodReportFrom');
        const to = document.getElementById('prodReportTo');
        if (!from.value) from.value = this.monthOffset(-5);
        if (!to.value) to.value = this.monthOffset(0);
        try {
            this.prodReport = await api.getProductionReport(from.value, to.value);
        } catch (err) {
            await this.alertDialog(err.message, 'Hisobot ochilmadi');
            return;
        }
        document.getElementById('prodReportContent').innerHTML = this.productionReportHtml('transactions-table');
    }

    // Ekran, bosma va Excel bir xil jadvallardan chiqadi. value - xom son, null - ma'lumot yo'q.
    productionReportTables() {
        const r = this.prodReport;
        const cost = this.canSeeCost();
        const num = (digits, suffix = '') => (v) => `${Number(v).toFixed(digits).replace(/\.?0+$/, (z) => (digits ? '' : z))}${suffix}`;
        const text = { fmt: (v) => v };
        const int = { fmt: num(0) };
        const hours = { fmt: num(1) };
        const pct = { fmt: num(1, '%') };
        const money = { fmt: (v) => this.formatNumber(v) };
        const table = (name, note, rows, columns) => ({ name, note, rows, columns: columns.filter(c => c[3] !== false) });
        const sum = (key) => r.months.reduce((s, m) => s + (m[key] || 0), 0);
        const done = sum('done');
        const average = (key) => (done ? r.months.reduce((s, m) => s + (m[key] || 0) * m.done, 0) / done : null);
        const total = {
            month: 'Jami', done, scrapped: sum('scrapped'), scrapRate: done + sum('scrapped') ? (sum('scrapped') / (done + sum('scrapped'))) * 100 : null,
            avgHours: average('avgHours'), avgCost: average('avgCost'), sold: sum('sold'), revenue: sum('revenue'), soldCost: sum('soldCost'),
            profit: sum('profit'), claims: sum('claims'), claimCost: sum('claimCost')
        };
        return [
            table('Oylar', cost ? "Foyda faqat seriya raqamli donalar bo'yicha: QQSsiz sotuv narxi minus haqiqiy tannarx. Kafolat xarajati alohida." : '', [...r.months, total], [
                ['Oy', 'month', text], ['Tayyor', 'done', int], ['Yaroqsiz', 'scrapped', int], ['Yaroqsiz, %', 'scrapRate', pct], ['Soat/dona', 'avgHours', hours],
                ["Tannarx/dona, so'm", 'avgCost', money, cost], ['Sotildi', 'sold', int, cost], ["Tushum, so'm", 'revenue', money, cost],
                ["Sotilganlar tannarxi, so'm", 'soldCost', money, cost], ["Foyda, so'm", 'profit', money, cost],
                ['Kafolat murojaati', 'claims', int], ["Kafolat xarajati, so'm", 'claimCost', money, cost]]),
            table('Ishchilar', "Unum = yopilgan bosqichlar normasi / sarflangan soat. 100% dan yuqori bo'lsa, normadan tez.", r.workers, [
                ['Ishchi', 'name', text], ['Yopgan bosqich', 'passed', int], ['Sarflangan soat', 'hours', hours], ['Norma soat', 'normHours', hours], ['Unum, %', 'productivity', pct],
                ['Qayta ishlash', 'rework', int], ['Yaroqsiz', 'scrap', int], ['Brak, %', 'defectRate', pct], ["Ish haqi xarajati, so'm", 'laborCost', money, cost]]),
            table('Bosqichlar', "Haqiqiy soat brakka ketgan vaqtni ham o'z ichiga oladi.", r.stages.map(s => ({ ...s, title: `${s.stage}. ${s.name}` })), [
                ['Bosqich', 'title', text], ['Yopilgan', 'passed', int], ['Norma, soat/dona', 'normPerUnit', hours], ['Haqiqiy, soat/dona', 'hoursPerUnit', hours],
                ['Qayta ishlash', 'rework', int], ['Yaroqsiz', 'scrap', int], ['Brak, %', 'defectRate', pct]]),
            table('Brak sabablari', '', r.defects.map(d => ({ ...d, title: `${d.stage}. ${d.stageName}` })), [
                ['Sabab', 'reason', text], ['Bosqich', 'title', text], ['Qayta ishlash', 'rework', int], ['Yaroqsiz', 'scrap', int], ['Ketgan soat', 'hours', hours],
                ["Yo'qotish, so'm", 'loss', money, cost]])
        ];
    }

    productionReportHtml(tableClass) {
        return this.productionReportTables().map(t => `
            <h3 style="margin-top: 1.5rem;">${esc(t.name)}</h3>
            ${t.note ? `<p class="excel-hint">${esc(t.note)}</p>` : ''}
            <div style="overflow-x: auto;"><table class="${tableClass}">
                <thead><tr>${t.columns.map(c => `<th>${esc(c[0])}</th>`).join('')}</tr></thead>
                <tbody>${t.rows.length === 0 ? `<tr><td colspan="${t.columns.length}" class="empty-state">Bu davrda yozuv yo'q</td></tr>`
                    : t.rows.map(row => `<tr>${t.columns.map(([, key, type]) => {
                        const cell = row[key] === null || row[key] === undefined ? '-' : esc(type.fmt(row[key]));
                        return `<td${key === 'month' ? ' style="white-space: nowrap;"' : ''}>${row.month === 'Jami' ? `<strong>${cell}</strong>` : cell}</td>`;
                    }).join('')}</tr>`).join('')}</tbody>
            </table></div>`).join('');
    }

    exportProductionReport() {
        if (!this.prodReport) return;
        const round = (v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v ?? '');
        excelManager.exportSheets(`Ishlab_chiqarish_${this.prodReport.from}_${this.prodReport.to}`, this.productionReportTables().map(t => ({
            name: t.name, header: t.columns.map(c => c[0]), rows: t.rows.map(row => t.columns.map(c => round(row[c[1]])))
        })));
    }

    printProductionReport() {
        if (!this.prodReport) return;
        const { from, to } = this.prodReport;
        this.showPrintPreview(`<div class="doc-header"><div class="doc-title">ISHLAB CHIQARISH HISOBOTI</div><div class="doc-meta">${esc(from)} - ${esc(to)}</div></div>
            ${this.productionReportHtml('doc-table')}`, `Ishlab_chiqarish_${from}_${to}`, '@page { size: A4 landscape; margin: 10mm; }');
    }

    // Avval yozilgan sabablar taklif qilinadi: bir xil yozilsa, hisobotda bitta qator bo'lib yig'iladi
    async loadDefectReasons() {
        try {
            const { defects } = await api.getProductionReport(this.monthOffset(-11), this.monthOffset(0));
            const stage = this.openedUnit.currentStage;
            const reasons = new Set(defects.filter(d => d.stage === stage).concat(defects).map(d => d.reason));
            document.getElementById('defectReasons').innerHTML = [...reasons].slice(0, 30).map(r => `<option value="${esc(r)}"></option>`).join('');
        } catch (err) {
            console.warn('Brak sabablari yuklanmadi:', err.message);
        }
    }

    // KAFOLAT
    async loadWarranty() {
        this.claims = await api.getWarrantyClaims();
        this.renderClaims();
    }

    claimStatus(w) {
        if (w.status === 'open') return '🟡 Ochiq';
        return { free: '✅ Bepul ta\'mir', paid: '💵 Pullik ta\'mir', rejected: '❌ Rad etildi' }[w.result];
    }

    renderClaims() {
        const term = document.getElementById('warrantySearch').value.trim().toLowerCase();
        const filter = document.getElementById('warrantyFilter').value;
        const rows = this.claims.filter(w => (!filter || w.status === filter)
            && `${w.number} ${w.serial} ${w.clientName} ${w.complaint}`.toLowerCase().includes(term));
        const canClose = ['admin', 'manager', 'foreman'].includes(this.currentUser.role);
        document.getElementById('warrantyTableBody').innerHTML = rows.length === 0
            ? '<tr><td colspan="7" class="empty-state">Murojaat yo\'q</td></tr>'
            : rows.map(w => `
                <tr>
                    <td>${esc(w.number)}<br><small>${esc(w.date)}</small></td>
                    <td>${esc(w.serial)}<br><small>${esc(w.productName)}</small></td>
                    <td>${esc(w.clientName)}<br><small>${esc(w.phone)}</small></td>
                    <td>${esc(w.complaint)}</td>
                    <td>${w.covered ? '✅' : '❌ tugagan'}<br><small>${esc(w.warrantyUntil)} gacha</small></td>
                    <td>${this.claimStatus(w)}${w.resolution ? `<br><small>${esc(w.resolution)}</small>` : ''}${w.parts.length ? `<br><small>Qismlar: ${esc(this.materialText(w.parts))}</small>` : ''}${w.cost ? `<br><small>${this.formatNumber(w.cost)} so'm</small>` : ''}</td>
                    <td>
                        ${w.status === 'open' && canClose ? `<button class="btn btn-primary" style="padding: 0.3rem 0.7rem; font-size: 0.8rem;" onclick="app.openCloseClaim('${w.id}')">Yopish</button>` : ''}
                        ${this.canDelete() ? `<button class="btn btn-danger" style="padding: 0.3rem 0.7rem; font-size: 0.8rem;" onclick="app.cancelClaim('${w.id}')">Bekor</button>` : ''}
                    </td>
                </tr>`).join('');
    }

    async lookupWarranty() {
        const serial = document.getElementById('warrantySerial').value.trim();
        const form = document.getElementById('warrantyForm');
        const info = document.getElementById('warrantyInfo');
        form.style.display = 'none';
        info.innerHTML = '';
        if (!serial) return;
        let unit;
        try {
            unit = await api.getWarrantyUnit(serial);
        } catch (err) {
            info.innerHTML = `<p>⚠️ ${esc(err.message)}</p>`;
            return;
        }
        this.warrantyUnit = unit;
        const active = this.today() <= unit.warrantyUntil;
        info.innerHTML = `
            <p><strong>${esc(unit.productName)}, ${esc(unit.serial)}</strong><br>
            Xaridor: ${esc(unit.buyer || '-')} ${esc(unit.buyerPhone)}<br>
            Sotilgan: ${esc(unit.soldAt)} (${esc(unit.invoiceNumber)})<br>
            ${active ? '✅ Kafolat amal qiladi' : '❌ Kafolat tugagan'}: ${esc(unit.warrantyUntil)} gacha<br>
            Oldingi murojaatlar: ${unit.claims.length ? esc(unit.claims.map(w => `${w.number} (${w.complaint})`).join('; ')) : 'yo\'q'}</p>
            ${this.qualityButtons(unit.serial, true)}`;
        form.reset();
        document.getElementById('warrantyDate').value = this.today();
        document.getElementById('warrantyPhone').value = unit.buyerPhone;
        if (['admin', 'manager', 'foreman', 'seller'].includes(this.currentUser.role)) form.style.display = '';
    }

    async handleAddClaim(e) {
        e.preventDefault();
        let claim;
        try {
            claim = await this.withLoading(document.getElementById('warrantySubmitBtn'), () => api.addWarrantyClaim({
                serial: this.warrantyUnit.serial,
                date: document.getElementById('warrantyDate').value,
                phone: document.getElementById('warrantyPhone').value,
                complaint: document.getElementById('warrantyComplaint').value
            }));
        } catch (err) {
            await this.alertDialog(err.message, 'Murojaat ochilmadi');
            return;
        }
        document.getElementById('warrantySerial').value = '';
        await this.lookupWarranty();
        await this.loadWarranty();
        this.showMessage(`${claim.number} murojaat ochildi`, 'success');
    }

    async openCloseClaim(id) {
        const claim = this.claims.find(w => w.id === id);
        this.closingClaim = claim;
        this.partProducts = await api.getProducts();
        document.getElementById('warrantyCloseForm').reset();
        document.getElementById('warrantyParts').innerHTML = '';
        document.getElementById('warrantyModalTitle').textContent = `${claim.number}: ${claim.serial}`;
        document.getElementById('warrantyModalInfo').textContent =
            `${claim.complaint}. ${claim.covered ? `Kafolat amal qiladi, ${claim.warrantyUntil} gacha` : `Kafolat ${claim.warrantyUntil} da tugagan`}.`;
        document.getElementById('warrantyResult').value = claim.covered ? 'free' : 'paid';
        this.toggleWarrantyParts();
        document.getElementById('warrantyModal').style.display = 'block';
    }

    toggleWarrantyParts() {
        const rejected = document.getElementById('warrantyResult').value === 'rejected';
        if (rejected) document.getElementById('warrantyParts').innerHTML = '';
        document.getElementById('warrantyPartAddBtn').style.display = rejected ? 'none' : '';
    }

    addWarrantyPart() {
        const row = document.createElement('div');
        row.className = 'material-row';
        row.innerHTML = `
            <div class="form-grid material-row-grid">
                <div><label>Almashtirilgan qism:</label><select class="part-product" required>
                    <option value="">-- Tanlang --</option>
                    ${this.partProducts.map(p => `<option value="${esc(p.id)}">${esc(p.name)} (qoldiq ${esc(p.stock || 0)} ${esc(p.unit || '')})</option>`).join('')}
                </select></div>
                <div><label>Miqdor:</label><input type="number" class="part-quantity" min="0" step="any" value="1" required></div>
                <div class="material-row-actions"><button type="button" class="btn btn-danger">O'chirish</button></div>
            </div>`;
        row.querySelector('button').addEventListener('click', () => row.remove());
        document.getElementById('warrantyParts').appendChild(row);
    }

    async handleCloseClaim(e) {
        e.preventDefault();
        try {
            await this.withLoading(document.getElementById('warrantyCloseBtn'), () => api.closeWarrantyClaim(this.closingClaim.id, {
                result: document.getElementById('warrantyResult').value,
                resolution: document.getElementById('warrantyResolution').value,
                parts: [...document.querySelectorAll('#warrantyParts .material-row')].map(r => ({
                    productId: r.querySelector('.part-product').value, quantity: r.querySelector('.part-quantity').value
                }))
            }));
        } catch (err) {
            await this.alertDialog(err.message, 'Murojaat yopilmadi');
            return;
        }
        document.getElementById('warrantyModal').style.display = 'none';
        await this.loadWarranty();
        this.showMessage(`${this.closingClaim.number} yopildi`, 'success');
    }

    async cancelClaim(id) {
        const claim = this.claims.find(w => w.id === id);
        if (!(await this.confirmDialog(`${claim.number} bekor qilinsinmi?${claim.parts.length ? ' Yozilgan qismlar omborga qaytadi.' : ''}`))) return;
        try {
            await api.deleteWarrantyClaim(id);
        } catch (err) {
            this.showMessage('Bekor qilishda xato: ' + err.message, 'error');
            return;
        }
        await this.loadWarranty();
        this.showMessage(`${claim.number} bekor qilindi`, 'success');
    }

    exportPurchaseList() {
        excelManager.exportRows('purchase', this.purchaseList.map(p => ({ ...p, orders: p.orders.join(', ') })));
    }

    async updateInventoryStats() {
        const products = await api.getProducts();
        const totalProducts = products.length;
        const totalValue = products.reduce((sum, p) => sum + (p.stock * p.purchasePrice), 0);
        const lowStockItems = products.filter(p => p.stock <= p.minStock && p.stock > 0).length;
        const outOfStockItems = products.filter(p => p.stock === 0).length;

        document.getElementById('totalProducts').textContent = totalProducts;
        document.getElementById('totalInventoryValue').textContent = this.formatNumber(totalValue);
        document.getElementById('lowStockItems').textContent = lowStockItems;
        document.getElementById('outOfStockItems').textContent = outOfStockItems;
    }

    showAddProductModal() {
        this.editingProductId = null;
        document.getElementById('productModalTitle').textContent = 'Yangi Mahsulot Qo\'shish';
        document.getElementById('productSubmitBtn').textContent = 'Qo\'shish';
        document.getElementById('addProductModal').style.display = 'block';
        document.getElementById('productForm').reset();
    }

    async handleAddProduct(e) {
        e.preventDefault();

        const defaultCurrency = (this.settings && this.settings.defaultCurrency) || 'UZS';
        const selectedCurrency = document.getElementById('productCurrency')?.value;
        const product = {
            name: document.getElementById('productName').value,
            category: document.getElementById('productCategory').value,
            unit: document.getElementById('productUnit').value,
            barcode: document.getElementById('productBarcode').value.trim(),
            minStock: parseFloat(document.getElementById('minStock').value) || 10,
            // Narxni rahbar qo'yadi; boshqalarda maydon yashirin, server eski narxni saqlaydi
            ...(this.canDelete() && {
                purchasePrice: parseFloat(document.getElementById('purchasePrice').value) || 0,
                sellingPrice: parseFloat(document.getElementById('sellingPrice').value) || 0
            }),
            default_currency: selectedCurrency || defaultCurrency
        };

        const submitBtn = document.getElementById('productSubmitBtn');
        try {
            await this.withLoading(submitBtn, async () => {
                if (this.editingProductId) {
                    await api.updateProduct(this.editingProductId, product);
                } else {
                    await api.addProduct(product);
                }
            });
        } catch (err) {
            await this.alertDialog(err.message, 'Mahsulot saqlanmadi');
            return;
        }

        const wasEditing = !!this.editingProductId;
        this.editingProductId = null;
        document.getElementById('addProductModal').style.display = 'none';
        await this.loadInventory();
        this.showMessage(wasEditing ? 'Mahsulot muvaffaqiyatli yangilandi' : 'Mahsulot muvaffaqiyatli qo\'shildi', 'success');
    }

    showStockMovementModal(type) {
        const modal = document.getElementById('stockMovementModal');
        const title = document.getElementById('stockMovementTitle');
        const submitBtn = document.getElementById('movementSubmitBtn');
        const quantityLabel = document.querySelector('label[for="movementQuantity"]');
        const unitCostGroup = document.getElementById('movementUnitCostGroup');

        if (type === 'in') {
            title.textContent = 'Ombor Kirimi';
            submitBtn.textContent = 'Kirim qilish';
            if (quantityLabel) quantityLabel.textContent = 'Miqdor:';
            if (unitCostGroup) unitCostGroup.style.display = '';
        } else if (type === 'out') {
            title.textContent = 'Ombor Chiqimi';
            submitBtn.textContent = 'Chiqim qilish';
            if (quantityLabel) quantityLabel.textContent = 'Miqdor:';
            if (unitCostGroup) unitCostGroup.style.display = 'none';
        } else {
            title.textContent = 'Zahira Tuzatish';
            submitBtn.textContent = 'Tuzatish';
            if (quantityLabel) quantityLabel.textContent = 'Yangi zahira miqdori:';
            if (unitCostGroup) unitCostGroup.style.display = 'none';
        }

        this.currentMovementType = type;
        modal.style.display = 'block';
        document.getElementById('stockMovementForm').reset();
        document.getElementById('movementDate').value = new Date().toISOString().split('T')[0];
        this.updateProductDropdowns();
    }

    async handleStockMovement(e) {
        e.preventDefault();

        const productId = document.getElementById('movementProduct').value;
        const quantity = parseFloat(document.getElementById('movementQuantity').value);
        const date = document.getElementById('movementDate').value;
        const description = document.getElementById('movementDescription').value;
        const unitCostRaw = document.getElementById('movementUnitCost').value;
        const unitCost = this.currentMovementType === 'in' && unitCostRaw !== '' ? parseFloat(unitCostRaw) : undefined;

        if (!productId || isNaN(quantity)) {
            this.showMessage('Mahsulot va miqdorni to\'g\'ri kiriting', 'error');
            return;
        }

        try {
            await this.withLoading(document.getElementById('movementSubmitBtn'), () =>
                api.addInventoryMovement({ productId, type: this.currentMovementType, quantity, date, description, unitCost })
            );
        } catch (err) {
            this.showMessage('Harakatni saqlashda xato: ' + err.message, 'error');
            return;
        }

        document.getElementById('stockMovementModal').style.display = 'none';
        await this.loadInventory();
        this.showMessage('Harakat muvaffaqiyatli amalga oshirildi', 'success');
    }

    async displayProducts() {
        const products = await api.getProducts();
        const tbody = document.getElementById('productsTableBody');
        tbody.innerHTML = '';

        if (products.length === 0) {
            tbody.innerHTML = '<tr><td colspan="9" class="empty-state">Hali mahsulot qo\'shilmagan</td></tr>';
            return;
        }

        products.forEach(product => {
            const totalValue = product.stock * product.purchasePrice;
            const rowClass = product.stock === 0 ? 'out-of-stock' : (product.stock <= product.minStock ? 'low-stock' : '');

            const row = document.createElement('tr');
            row.className = rowClass;
            row.innerHTML = `
                <td>${esc(product.name)}</td>
                <td>${esc(this.getCategoryLabel(product.category))}</td>
                <td>${esc(product.unit)}</td>
                <td><strong>${esc(product.stock)}</strong>${product.reserved ? `<br><small>band: ${esc(product.reserved)}</small>` : ''}</td>
                <td>${esc(product.minStock)}</td>
                <td>${this.formatNumber(product.purchasePrice)} so'm</td>
                <td>${this.formatNumber(product.sellingPrice)} so'm</td>
                <td><strong>${this.formatNumber(totalValue)} so'm</strong></td>
                <td>
                    <button class="action-btn edit" onclick="app.editProduct('${product.id}')">Tahrirlash</button>
                    <button class="action-btn delete" onclick="app.deleteProduct('${product.id}')">O'chirish</button>
                </td>
            `;
            tbody.appendChild(row);
        });
    }

    async filterProducts() {
        const searchTerm = document.getElementById('productSearch').value.toLowerCase();
        const categoryFilter = document.getElementById('categoryFilter').value;
        const stockFilter = document.getElementById('stockFilter').value;

        let products = await api.getProducts();

        if (searchTerm) {
            products = products.filter(p => p.name.toLowerCase().includes(searchTerm) || (p.barcode || '').toLowerCase().includes(searchTerm));
        }

        if (categoryFilter) {
            products = products.filter(p => p.category === categoryFilter);
        }

        if (stockFilter) {
            if (stockFilter === 'low') {
                products = products.filter(p => p.stock <= p.minStock && p.stock > 0);
            } else if (stockFilter === 'out') {
                products = products.filter(p => p.stock === 0);
            } else if (stockFilter === 'normal') {
                products = products.filter(p => p.stock > p.minStock);
            }
        }

        // Update table with filtered products
        const tbody = document.getElementById('productsTableBody');
        tbody.innerHTML = '';

        if (products.length === 0) {
            tbody.innerHTML = '<tr><td colspan="9" class="empty-state">Shartga mos mahsulot topilmadi</td></tr>';
            return;
        }

        products.forEach(product => {
            const totalValue = product.stock * product.purchasePrice;
            const rowClass = product.stock === 0 ? 'out-of-stock' : (product.stock <= product.minStock ? 'low-stock' : '');

            const row = document.createElement('tr');
            row.className = rowClass;
            row.innerHTML = `
                <td>${esc(product.name)}</td>
                <td>${esc(this.getCategoryLabel(product.category))}</td>
                <td>${esc(product.unit)}</td>
                <td><strong>${esc(product.stock)}</strong>${product.reserved ? `<br><small>band: ${esc(product.reserved)}</small>` : ''}</td>
                <td>${esc(product.minStock)}</td>
                <td>${this.formatNumber(product.purchasePrice)} so'm</td>
                <td>${this.formatNumber(product.sellingPrice)} so'm</td>
                <td><strong>${this.formatNumber(totalValue)} so'm</strong></td>
                <td>
                    <button class="action-btn edit" onclick="app.editProduct('${product.id}')">Tahrirlash</button>
                    <button class="action-btn delete" onclick="app.deleteProduct('${product.id}')">O'chirish</button>
                </td>
            `;
            tbody.appendChild(row);
        });
    }

    async updateProductDropdowns() {
        const products = await api.getProducts();
        const selects = document.querySelectorAll('#movementProduct');

        selects.forEach(select => {
            const currentValue = select.value;
            select.innerHTML = '<option value="">-- Tanlang --</option>';
            products.forEach(product => {
                const option = document.createElement('option');
                option.value = product.id;
                option.textContent = `${product.name} (${product.stock} ${product.unit})`;
                select.appendChild(option);
            });
            select.value = currentValue;
        });
    }

    async editProduct(productId) {
        const product = await api.getProductById(productId);
        if (!product) return;

        document.getElementById('productForm').reset();
        document.getElementById('productName').value = product.name || '';
        document.getElementById('productCategory').value = product.category || '';
        document.getElementById('productUnit').value = product.unit || 'dona';
        document.getElementById('minStock').value = product.minStock ?? 10;
        document.getElementById('productBarcode').value = product.barcode || '';
        document.getElementById('purchasePrice').value = product.purchasePrice ?? 0;
        document.getElementById('sellingPrice').value = product.sellingPrice ?? 0;
        const currencySelect = document.getElementById('productCurrency');
        if (currencySelect) currencySelect.value = product.default_currency || '';

        this.editingProductId = productId;
        document.getElementById('productModalTitle').textContent = 'Mahsulotni Tahrirlash';
        document.getElementById('productSubmitBtn').textContent = 'Yangilash';
        document.getElementById('addProductModal').style.display = 'block';
    }

    async deleteProduct(productId) {
        if (!this.canDelete()) {
            this.showMessage('Faqat menejeri va administratorlar o\'chira oladi', 'error');
            return;
        }
        if (!(await this.confirmDialog('Mahsulotni o\'chirishni xohlaysizmi? Bu harakatni bekor qilib bo\'lmaydi.'))) return;

        try {
            await api.deleteProduct(productId);
        } catch (err) {
            this.showMessage('O\'chirishda xato: ' + err.message, 'error');
            return;
        }
        await this.loadInventory();
        this.showMessage('Mahsulot o\'chirildi', 'success');
    }

    // UTILITIES
    showMessage(message, type = 'success') {
        const messageDiv = document.createElement('div');
        const className = type === 'success' ? 'success-message' : type === 'warning' ? 'warning-message' : 'error-message';
        messageDiv.className = className;
        messageDiv.textContent = message;

        // document.body ga qo'shiladi, chunki .container login vaqtida yashirin (display:none) bo'lishi mumkin
        document.body.appendChild(messageDiv);

        setTimeout(() => {
            messageDiv.remove();
        }, 3000);
    }

    // Native confirm()/alert() o'rniga ishlatiladigan modal - Promise qaytaradi
    showConfirmModal(message, { title = 'Tasdiqlash', okText = 'Ha, davom etish', showCancel = true } = {}) {
        return new Promise(resolve => {
            const modal = document.getElementById('confirmModal');
            document.getElementById('confirmModalTitle').textContent = title;
            document.getElementById('confirmModalMessage').textContent = message;
            const okBtn = document.getElementById('confirmModalOk');
            const cancelBtn = document.getElementById('confirmModalCancel');
            const closeBtn = document.getElementById('confirmModalClose');
            okBtn.textContent = okText;
            cancelBtn.style.display = showCancel ? '' : 'none';
            modal.classList.add('active');

            const cleanup = (result) => {
                modal.classList.remove('active');
                okBtn.removeEventListener('click', onOk);
                cancelBtn.removeEventListener('click', onCancel);
                closeBtn.removeEventListener('click', onCancel);
                resolve(result);
            };
            const onOk = () => cleanup(true);
            const onCancel = () => cleanup(false);
            okBtn.addEventListener('click', onOk);
            cancelBtn.addEventListener('click', onCancel);
            closeBtn.addEventListener('click', onCancel);
        });
    }

    confirmDialog(message, title = 'Tasdiqlash') {
        return this.showConfirmModal(message, { title });
    }

    alertDialog(message, title = 'Xabar') {
        return this.showConfirmModal(message, { title, okText: 'OK', showCancel: false });
    }

    // Tugmani so'rov davomida disable qilib, "Saqlanmoqda..." holatini ko'rsatadi
    async withLoading(button, fn, loadingText = 'Saqlanmoqda...') {
        if (!button) return fn();
        const originalText = button.textContent;
        button.disabled = true;
        button.textContent = loadingText;
        try {
            return await fn();
        } finally {
            button.disabled = false;
            button.textContent = originalText;
        }
    }

    formatNumber(number) {
        // Formatlovchi yaratish qimmat: katta jadvallarda har katakka yangisi emas, bittasi ishlatiladi
        this.numberFormat ||= new Intl.NumberFormat('uz-UZ', {
            style: 'decimal',
            minimumFractionDigits: 0,
            maximumFractionDigits: 0
        });
        return this.numberFormat.format(number);
    }

    getCategoryLabel(category) {
        const transactionLabels = {
            'sales': '📦 Sotuvlar',
            'client_payment': '💳 Mijoz to\'lovi',
            'services': '🔧 Xizmatlar',
            'materials': '📋 Materiallar xaridi',
            'warranty': '🛡️ Kafolat ta\'miri',
            'cogs': '🏷️ Sotilgan mahsulot tannarxi (COGS)',
            'salaries': '👥 Ishchilarga ish haqi',
            'social_tax': '🏛️ Ijtimoiy soliq (ISHV)',
            'rent': '🏢 Ijaraga to\'lov',
            'utilities': '💡 Kommunal xarajlar',
            'transport': '🚚 Transport xarajlari',
            'other': '📝 Boshqa'
        };

        const productLabels = {
            'electronics': '📱 Elektronika',
            'clothing': '👕 Kiyim',
            'food': '🍎 Oziq-ovqat',
            'furniture': '🪑 Mebel',
            'materials': '📋 Materiallar',
            'other': '📦 Boshqa'
        };

        return transactionLabels[category] || productLabels[category] || category;
    }

    getProductTypeLabel(productType) {
        const labels = {
            'materials': '📋 Materiallar',
            'equipment': '🔧 Uskunalar',
            'services': '🔨 Xizmatlar',
            'transport': '🚚 Transport',
            'other': '📦 Boshqa'
        };
        return labels[productType] || productType || 'Belgilanmagan';
    }
}

// Ilova ishga tushinadi
let app;
document.addEventListener('DOMContentLoaded', () => {
    app = new AccountingApp();
});
