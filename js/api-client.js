/**
 * API Client - butun ilova ma'lumotlari shu orqali Express + SQLite backendga boradi.
 * localStorage endi faqat JWT tokenni saqlash uchun ishlatiladi.
 */
class APIClient {
    constructor() {
        this.baseURL = localStorage.getItem('API_URL') || '/api';
        this.token = localStorage.getItem('auth_token');
        this.deniedLists = [];
    }

    // Rolga yopiq ro'yxatlar so'ralmaydi, bo'sh deb olinadi (server baribir 403 qaytaradi)
    setUser(user) {
        this.deniedLists = (user && user.deniedLists) || [];
    }

    async request(method, endpoint, data = null) {
        if (method === 'GET' && this.deniedLists.includes(endpoint)) return [];
        const options = {
            method,
            headers: {
                'Content-Type': 'application/json',
                ...(this.token && { 'Authorization': `Bearer ${this.token}` })
            }
        };

        if (data !== null && data !== undefined) {
            options.body = JSON.stringify(data);
        }

        const response = await fetch(`${this.baseURL}${endpoint}`, options);
        let body = null;
        try { body = await response.json(); } catch (e) { /* no JSON body */ }

        if (!response.ok) {
            const error = new Error((body && body.error) || `API xatosi: ${response.status}`);
            error.status = response.status;
            error.body = body;
            throw error;
        }
        return body;
    }

    // ==================== AUTH ====================

    async login(username, password) {
        const result = await this.request('POST', '/auth/login', { username, password });
        if (result.token) {
            this.token = result.token;
            localStorage.setItem('auth_token', result.token);
        }
        return result;
    }

    async register(username, password, name, role) {
        return await this.request('POST', '/auth/register', { username, password, name, role });
    }

    async changePassword(currentPassword, newPassword) {
        const { token } = await this.request('POST', '/auth/password', { currentPassword, newPassword });
        this.token = token;
        localStorage.setItem('auth_token', token);
    }

    getUsers() { return this.request('GET', '/users'); }
    addUser(user) { return this.request('POST', '/users', user); }
    updateUser(id, updates) { return this.request('PUT', `/users/${id}`, updates); }

    async getMe() {
        return await this.request('GET', '/auth/me');
    }

    logout() {
        this.token = null;
        localStorage.removeItem('auth_token');
    }

    isAuthenticated() {
        return !!this.token;
    }

    // ==================== CLIENTS ====================

    getClients() { return this.request('GET', '/clients'); }
    getClientById(id) { return this.request('GET', `/clients/${id}`); }
    addClient(client) { return this.request('POST', '/clients', client); }
    updateClient(id, updates) { return this.request('PUT', `/clients/${id}`, updates); }
    deleteClient(id) { return this.request('DELETE', `/clients/${id}`); }

    // ==================== SUPPLIERS ====================

    getSuppliers() { return this.request('GET', '/suppliers'); }
    getSupplierById(id) { return this.request('GET', `/suppliers/${id}`); }
    addSupplier(supplier) { return this.request('POST', '/suppliers', supplier); }
    updateSupplier(id, updates) { return this.request('PUT', `/suppliers/${id}`, updates); }
    deleteSupplier(id) { return this.request('DELETE', `/suppliers/${id}`); }

    // ==================== PRODUCTS ====================

    getProducts() { return this.request('GET', '/products'); }
    getProductById(id) { return this.request('GET', `/products/${id}`); }
    addProduct(product) { return this.request('POST', '/products', product); }
    updateProduct(id, updates) { return this.request('PUT', `/products/${id}`, updates); }
    deleteProduct(id) { return this.request('DELETE', `/products/${id}`); }

    // ==================== INVENTORY MOVEMENTS ====================

    getInventoryMovements(productId) {
        return this.request('GET', productId ? `/inventory-movements?productId=${encodeURIComponent(productId)}` : '/inventory-movements');
    }
    addInventoryMovement(movement) { return this.request('POST', '/inventory-movements', movement); }

    // Ochiq buyurtmalar bo'yicha: nima ishlab chiqariladi, nima sotib olinadi
    getMaterialPlan() { return this.request('GET', '/material-plan'); }

    // ==================== TRANSACTIONS ====================

    getTransactions() { return this.request('GET', '/transactions'); }
    getTransactionById(id) { return this.request('GET', `/transactions/${id}`); }
    addTransaction(transaction) { return this.request('POST', '/transactions', transaction); }
    deleteTransaction(id) { return this.request('DELETE', `/transactions/${id}`); }

    // ==================== INVOICES ====================

    getInvoices() { return this.request('GET', '/invoices'); }
    getInvoiceById(id) { return this.request('GET', `/invoices/${id}`); }
    addInvoice(invoice) { return this.request('POST', '/invoices', invoice); }
    deleteInvoice(id) { return this.request('DELETE', `/invoices/${id}`); }

    matchBankRows(rows) { return this.request('POST', '/bank-import/match', { rows }); }
    importBankRows(rows) { return this.request('POST', '/bank-import', { rows }); }
    linkSalePayment(id, transactionId) { return this.request('POST', `/sales/${id}/link-payment`, { transactionId }); }

    getWarrantyClaims() { return this.request('GET', '/warranty'); }
    getWarrantyUnit(serial) { return this.request('GET', `/warranty/unit/${encodeURIComponent(serial)}`); }
    addWarrantyClaim(claim) { return this.request('POST', '/warranty', claim); }
    closeWarrantyClaim(id, data) { return this.request('POST', `/warranty/${id}/close`, data); }
    deleteWarrantyClaim(id) { return this.request('DELETE', `/warranty/${id}`); }

    getQuality(idOrSerial) { return this.request('GET', `/quality/${encodeURIComponent(idOrSerial)}`); }

    // ==================== SAVDO (buyurtma, sotuv, to'lov, yetkazish) ====================

    getSales() { return this.request('GET', '/sales'); }
    getSaleById(id) { return this.request('GET', `/sales/${id}`); }
    addSale(sale) { return this.request('POST', '/sales', sale); }
    invoiceSale(id, data) { return this.request('POST', `/sales/${id}/invoice`, data); }
    addSalePayment(id, payment) { return this.request('POST', `/sales/${id}/payments`, payment); }
    deliverSale(id, data) { return this.request('PUT', `/sales/${id}/delivery`, data); }
    deleteSale(id) { return this.request('DELETE', `/sales/${id}`); }

    // ==================== PRODUCTION RECIPES (BOM) ====================

    getProductionRecipes() { return this.request('GET', '/production/recipes'); }
    addProductionRecipe(recipe) { return this.request('POST', '/production/recipes', recipe); }
    updateProductionRecipe(id, updates) { return this.request('PUT', `/production/recipes/${id}`, updates); }
    deleteProductionRecipe(id) { return this.request('DELETE', `/production/recipes/${id}`); }

    // ==================== PRODUCTION ORDERS ====================

    getProductionOrders() { return this.request('GET', '/production/orders'); }
    addProductionOrder(order) { return this.request('POST', '/production/orders', order); }
    deleteProductionOrder(id) { return this.request('DELETE', `/production/orders/${id}`); }

    // ==================== PRODUCTION UNITS (seriya raqami, 8 bosqich) ====================

    getProductionStages() { return this.request('GET', '/production/stages'); }
    getProductionUnits() { return this.request('GET', '/production/units'); }
    getProductionUnit(idOrSerial) { return this.request('GET', `/production/units/${encodeURIComponent(idOrSerial)}`); }
    addProductionUnits(batch) { return this.request('POST', '/production/units', batch); }
    recordProductionStage(id, entry) { return this.request('POST', `/production/units/${id}/stage`, entry); }
    getProductionReport(from, to) { return this.request('GET', `/production/report?from=${from}&to=${to}`); }
    getProductionSummary(month) { return this.request('GET', `/production/summary?month=${month}`); }
    deleteProductionUnit(id) { return this.request('DELETE', `/production/units/${id}`); }

    // ==================== EMPLOYEES ====================

    getEmployees() { return this.request('GET', '/employees'); }
    addEmployee(employee) { return this.request('POST', '/employees', employee); }
    updateEmployee(id, updates) { return this.request('PUT', `/employees/${id}`, updates); }
    deleteEmployee(id) { return this.request('DELETE', `/employees/${id}`); }

    // ==================== PAYROLL ====================

    getPayroll() { return this.request('GET', '/payroll'); }
    addPayrollRecord(record) { return this.request('POST', '/payroll', record); }
    deletePayrollRecord(id) { return this.request('DELETE', `/payroll/${id}`); }

    // ==================== SETTINGS ====================

    getSettings() { return this.request('GET', '/settings'); }
    updateSettings(settings) { return this.request('PUT', '/settings', settings); }

    // ==================== COMPANY INFO & DOCUMENTS ====================

    getCompanyInfo() { return this.request('GET', '/company-info'); }
    updateCompanyInfo(info) { return this.request('PUT', '/company-info', info); }

    getDocuments() { return this.request('GET', '/documents'); }
    getDocumentById(id) { return this.request('GET', `/documents/${id}`); }
    addDocument(doc) { return this.request('POST', '/documents', doc); }
    updateDocumentStatus(id, status) { return this.request('PUT', `/documents/${id}/status`, { status }); }
    deleteDocument(id) { return this.request('DELETE', `/documents/${id}`); }

    // ==================== BACKUP & RESTORE ====================

    getBackup() { return this.request('GET', '/backup'); }
    restoreBackup(data) { return this.request('POST', '/backup/restore', data); }

    // ==================== STATISTICS ====================

    getStatistics() { return this.request('GET', '/statistics'); }

    // ==================== ACTIVITY LOG ====================

    getActivityLog(limit = 200) { return this.request('GET', `/activity-log?limit=${limit}`); }

    // ==================== CURRENCIES & RATES ====================

    getCurrencies() { return this.request('GET', '/currencies'); }
    addCurrency(currency) { return this.request('POST', '/currencies', currency); }

    getExchangeRates() { return this.request('GET', '/exchange-rates'); }

    // ==================== CHART OF ACCOUNTS (Schyotlar rejasi) ====================

    getChartOfAccounts() { return this.request('GET', '/chart-of-accounts'); }

    getExchangeRate(from, to, date = null) {
        let endpoint = `/exchange-rates?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
        if (date) endpoint += `&date=${encodeURIComponent(date)}`;
        return this.request('GET', endpoint);
    }
    addExchangeRate(rate) { return this.request('POST', '/exchange-rates', rate); }
}

// Global instance
const api = new APIClient();
