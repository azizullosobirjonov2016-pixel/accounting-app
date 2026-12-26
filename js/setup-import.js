/**
 * Boshlang'ich ma'lumot: material, retsept, xodim va tannarx sozlamalari bitta Excel fayldan kiritiladi.
 * Fayl to'liq tekshirilmaguncha hech narsa yozilmaydi. Qayta yuklansa, bor material va qoldiq ikkilanmaydi.
 */
class SetupImport {
    constructor() {
        this.sheets = { materials: 'Materiallar', employees: 'Xodimlar', settings: 'Sozlamalar' };
        this.materialHeader = ['Material', 'Birlik', '1 drobilkaga ketadi', 'Hozir omborda bor', "1 birlik narxi, so'm (QQSsiz)", 'Eng kam qoldiq'];
        // Me'yorlar texnik topshiriqdan. Bo'sh joylarni korxona to'ldiradi.
        this.materials = [
            ["Po'lat (list, profil, val)", 'kg', 131], ['Dvigatel 7,5 kVt', 'dona', 1], ['Podshipnik uzeli UC209', 'dona', 2],
            ["Bolg'acha 65G (zaxira komplekti bilan)", 'dona', 48], ['Elak (3, 5, 8, 20 mm)', 'dona', 4], ['Mufta, elastik', 'dona', 1],
            ['Elektr shkafi IP54', 'dona', 1], ['Vibrotayanch', 'dona', 4], ["Bo'yoq", 'kg', ''], ['Payvandlash simi', 'kg', '']
        ];
        this.employeeHeader = ['Ism familiya', 'Lavozimi', "Oyligi, so'm"];
        this.employees = ['Kesuvchi', 'Tokar', 'Payvandchi', "Bo'yoqchi-yig'uvchi", 'Elektrik'].map(position => ['', position, '']);
        this.settingsHeader = ["Ko'rsatkich", 'Qiymati'];
        this.settings = [
            ['productName', 'Drobilka nomi', 'Drobilka DR-500'],
            ['sellingPrice', "1 dona sotish narxi, so'm (QQSsiz)", ''],
            ['electricityPrice', "1 kVt·soat elektr narxi, so'm", ''],
            ['monthlyOverhead', "Oylik umumiy xarajat, so'm (ijara, idora, omborchi va usta oyligi)", ''],
            ['monthlyUnits', 'Oyiga nechta drobilka chiqariladi', 20],
            ['monthlyHours', "1 ishchining oylik ish soati", 160]
        ];
    }

    template() {
        const wb = XLSX.utils.book_new();
        const add = (name, rows, widths) => {
            const ws = XLSX.utils.aoa_to_sheet(rows);
            ws['!cols'] = widths.map(wch => ({ wch }));
            XLSX.utils.book_append_sheet(wb, ws, name);
        };
        add(this.sheets.materials, [this.materialHeader, ...this.materials], [40, 10, 20, 20, 30, 16]);
        add(this.sheets.employees, [this.employeeHeader, ...this.employees], [30, 24, 18]);
        add(this.sheets.settings, [this.settingsHeader, ...this.settings.map(([, label, value]) => [label, value])], [66, 22]);
        return wb;
    }

    // -> { data, errors }
    parse(workbook) {
        const errors = [];
        const text = (v) => String(v ?? '').trim();
        const rowsOf = (key) => {
            const sheet = workbook.Sheets[this.sheets[key]];
            if (!sheet) { errors.push(`"${this.sheets[key]}" varag'i topilmadi`); return []; }
            return XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', blankrows: true })
                .map((cells, i) => ({ cells, where: `${this.sheets[key]}, ${i + 1}-qator` })).slice(1);
        };
        // "12 500,5" ham son deb o'qiladi. Bo'sh bo'lsa null.
        const number = (raw, where, label) => {
            if (text(raw) === '') return null;
            const value = typeof raw === 'number' ? raw : Number(text(raw).replace(/[\s\u00a0]/g, '').replace(',', '.'));
            if (Number.isFinite(value) && value >= 0) return value;
            errors.push(`${where}: "${label}" son bo'lishi kerak ("${text(raw)}")`);
            return null;
        };
        const unique = (list, where, name) => {
            if (list.some(x => x.name.toLowerCase() === name.toLowerCase())) errors.push(`${where}: "${name}" ikki marta yozilgan`);
        };

        const materials = [];
        for (const { cells, where } of rowsOf('materials')) {
            const name = text(cells[0]);
            const [norm, stock, price, minStock] = [2, 3, 4, 5].map(i => number(cells[i], where, this.materialHeader[i]));
            if (!name) {
                if (cells.some(c => text(c))) errors.push(`${where}: material nomi yozilmagan`);
                continue;
            }
            // Umuman to'ldirilmagan qator ishlatilmaydigan material deb olinadi
            if (!norm && !stock && !price) continue;
            unique(materials, where, name);
            if (!price) errors.push(`${where}: "${name}" narxi yozilmagan`);
            materials.push({ name, unit: text(cells[1]) || 'dona', norm: norm || 0, stock: stock || 0, price: price || 0, minStock: minStock || 0 });
        }
        if (!materials.some(m => m.norm > 0)) errors.push('Birorta materialga "1 drobilkaga ketadi" yozilmagan');

        const employees = [];
        for (const { cells, where } of rowsOf('employees')) {
            const [name, position] = [text(cells[0]), text(cells[1])];
            const salary = number(cells[2], where, this.employeeHeader[2]);
            if (!name && !salary) continue;
            if (!name) errors.push(`${where}: xodim ismi yozilmagan`);
            if (!salary) errors.push(`${where}: "${name || position}" oyligi yozilmagan`);
            if (name) unique(employees, where, name);
            employees.push({ name, position, salary: salary || 0 });
        }
        if (!employees.length) errors.push('Birorta xodim yozilmagan');

        const rows = rowsOf('settings');
        const settings = {};
        for (const [key, label] of this.settings) {
            const row = rows.find(r => text(r.cells[0]) === label);
            const value = key === 'productName' ? text(row && row.cells[1]) : number(row && row.cells[1], row ? row.where : this.sheets.settings, label);
            if (!value) errors.push(`${this.sheets.settings}: "${label}" yozilmagan`);
            settings[key] = value;
        }
        if (materials.some(m => m.name.toLowerCase() === String(settings.productName).toLowerCase())) errors.push('Drobilka nomi material nomi bilan bir xil');
        return { data: { materials, employees, settings }, errors };
    }

    async apply(api, { materials, employees, settings }) {
        const same = (a, b) => String(a || '').trim().toLowerCase() === b.toLowerCase();
        const done = { materials: 0, kept: [], employees: 0 };
        const products = await api.getProducts();
        const ids = new Map();
        for (const m of materials) {
            let product = products.find(p => same(p.name, m.name));
            const untouched = !product || (!product.stock && !product.purchasePrice);
            if (!product) product = await api.addProduct({ name: m.name, category: 'materials', unit: m.unit, minStock: m.minStock, purchasePrice: 0, sellingPrice: 0 });
            ids.set(m.name, product.id);
            // Ishlatilayotgan materialning qoldig'i va o'rtacha narxiga tegilmaydi
            if (!untouched) { done.kept.push(m.name); continue; }
            if (m.stock > 0) await api.addInventoryMovement({ productId: product.id, type: 'in', quantity: m.stock, unitCost: m.price, description: "Boshlang'ich qoldiq" });
            else await api.updateProduct(product.id, { ...product, purchasePrice: m.price });
            done.materials++;
        }

        const { productName, sellingPrice } = settings;
        let crusher = products.find(p => same(p.name, productName));
        if (crusher) await api.updateProduct(crusher.id, { ...crusher, sellingPrice });
        else crusher = await api.addProduct({ name: productName, category: 'other', unit: 'dona', minStock: 0, purchasePrice: 0, sellingPrice });
        const recipe = {
            name: productName, finishedProductId: crusher.id, overheadCost: 0,
            materials: materials.filter(m => m.norm > 0).map(m => ({ productId: ids.get(m.name), qtyPerUnit: m.norm }))
        };
        // Bir nechta retsept bo'lsa, dastur oxirgisini ishlatadi
        const existing = (await api.getProductionRecipes()).filter(r => r.finishedProductId === crusher.id)
            .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))).pop();
        if (existing) await api.updateProductionRecipe(existing.id, { ...existing, ...recipe });
        else await api.addProductionRecipe(recipe);

        const staff = await api.getEmployees();
        for (const e of employees) {
            const old = staff.find(s => same(s.name, e.name));
            if (old) await api.updateEmployee(old.id, { ...old, salary: e.salary, position: e.position || old.position });
            else await api.addEmployee(e);
            done.employees++;
        }
        await api.updateSettings({
            electricityPrice: settings.electricityPrice, monthlyHours: settings.monthlyHours,
            unitOverhead: Math.round(settings.monthlyOverhead / settings.monthlyUnits)
        });
        return done;
    }
}

const setupImport = new SetupImport();
if (typeof module !== 'undefined') module.exports = { setupImport };
