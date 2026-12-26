// Shtrix-kod chizuvchi (SVG). 13 xonali to'g'ri raqam EAN-13, qolgani Code 128 (B) bo'lib chiqadi -
// ikkalasini ham oddiy USB skaner o'qiydi.
const barcode = {
    // Code 128: 0-105 belgilar, oxirgisi - to'xtash belgisi. Har raqam navbatdagi chiziq/oraliq kengligi.
    code128Widths: ('212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 '
        + '223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 '
        + '112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 '
        + '311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 '
        + '122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 '
        + '214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112').split(' '),

    ean13CheckDigit(digits12) {
        const sum = [...digits12].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0);
        return String((10 - (sum % 10)) % 10);
    },

    isEan13(value) {
        return /^\d{13}$/.test(value) && this.ean13CheckDigit(value.slice(0, 12)) === value[12];
    },

    // '1' - qora, '0' - oq
    ean13Modules(value) {
        const left = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
        const parity = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'][value[0]];
        const invert = (bits) => [...bits].map(b => (b === '1' ? '0' : '1')).join('');
        const right = (d) => invert(left[d]);
        const g = (d) => [...right(d)].reverse().join('');
        const first = [...value.slice(1, 7)].map((d, i) => (parity[i] === 'L' ? left[d] : g(d))).join('');
        return `101${first}01010${[...value.slice(7)].map(right).join('')}101`;
    },

    code128Modules(value) {
        const codes = [...value].map(ch => ch.charCodeAt(0) - 32);
        const check = codes.reduce((sum, code, i) => sum + code * (i + 1), 104) % 103;
        return [104, ...codes, check, 106].map(code => [...this.code128Widths[code]]
            .map((w, i) => (i % 2 ? '0' : '1').repeat(Number(w))).join('')).join('');
    },

    // maxWidth - mm. Bitta chiziq 0,33 mm (EAN standarti), sig'masa torayadi.
    svg(value, { maxWidth = 50, height = 14 } = {}) {
        const text = String(value || '');
        if (!/^[\x20-\x7e]+$/.test(text)) return '';
        const modules = this.isEan13(text) ? this.ean13Modules(text) : this.code128Modules(text);
        const quiet = 11;
        const total = modules.length + quiet * 2;
        const width = Math.min(maxWidth, total * 0.33);
        let bars = '';
        for (const m of modules.matchAll(/1+/g)) bars += `M${m.index + quiet} 0h${m[0].length}v1h-${m[0].length}z`;
        return `<svg xmlns="http://www.w3.org/2000/svg" class="barcode" viewBox="0 0 ${total} 1" preserveAspectRatio="none" shape-rendering="crispEdges" style="width:${width.toFixed(2)}mm;height:${height}mm"><path fill="#000" d="${bars}"/></svg>`;
    }
};
