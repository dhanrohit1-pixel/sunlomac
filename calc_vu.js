const cx = 160.0;
const cy = 152.0;
const r_arc = 132.0;
const r_text = 110.0;
const r_tick_in = 122.0;
const r_tick_out = 132.0;
const r_tick_out_maj = 135.0;

const points = [
    { vu: -20, deg: -62.0, label: '-20', is_red: false, is_maj: true },
    { vu: -15, deg: -50.0, label: '',     is_red: false, is_maj: false },
    { vu: -10, deg: -38.0, label: '-10', is_red: false, is_maj: true },
    { vu: -7,  deg: -26.0, label: '-7',  is_red: false, is_maj: true },
    { vu: -5,  deg: -15.0, label: '-5',  is_red: false, is_maj: true },
    { vu: -3,  deg: -3.0,  label: '-3',  is_red: false, is_maj: true },
    { vu: -2,  deg: 4.0,   label: '',     is_red: false, is_maj: false },
    { vu: -1,  deg: 11.0,  label: '',     is_red: false, is_maj: false },
    { vu: 0,   deg: 18.0,  label: '0',   is_red: true,  is_maj: true },
    { vu: 1,   deg: 28.0,  label: '',     is_red: true,  is_maj: false },
    { vu: 2,   deg: 38.0,  label: '',     is_red: true,  is_maj: false },
    { vu: 3,   deg: 48.0,  label: '+3',  is_red: true,  is_maj: true }
];

console.log("=== SCALE ARCS ===");
const a_start = -62.0 * Math.PI / 180;
const a_mid = 18.0 * Math.PI / 180;
const a_end = 48.0 * Math.PI / 180;

const x1 = cx + r_arc * Math.sin(a_start);
const y1 = cy - r_arc * Math.cos(a_start);
const x2 = cx + r_arc * Math.sin(a_mid);
const y2 = cy - r_arc * Math.cos(a_mid);
const x3 = cx + r_arc * Math.sin(a_end);
const y3 = cy - r_arc * Math.cos(a_end);

console.log(`<path d="M ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r_arc} ${r_arc} 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)}" fill="none" stroke="#222222" stroke-width="2.6" stroke-linecap="round" />`);
console.log(`<path d="M ${x2.toFixed(1)} ${y2.toFixed(1)} A ${r_arc} ${r_arc} 0 0 1 ${x3.toFixed(1)} ${y3.toFixed(1)}" fill="none" stroke="#dc2626" stroke-width="3.6" stroke-linecap="round" />`);

console.log("\n=== NUMBERS ===");
for (const p of points) {
    if (p.label) {
        const rad = p.deg * Math.PI / 180;
        const tx = cx + r_text * Math.sin(rad);
        const ty = cy - r_text * Math.cos(rad) + 4.0;
        const col = p.is_red ? 'red bold' : 'bold';
        console.log(`<text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" class="vu-num ${col}" text-anchor="middle">${p.label}</text>`);
    }
}

console.log("\n=== TICKS ===");
for (const p of points) {
    const rad = p.deg * Math.PI / 180;
    const r_out = p.is_maj ? r_tick_out_maj : r_tick_out;
    const x_in = cx + r_tick_in * Math.sin(rad);
    const y_in = cy - r_tick_in * Math.cos(rad);
    const x_out = cx + r_out * Math.sin(rad);
    const y_out = cy - r_out * Math.cos(rad);
    const col = p.is_red ? '#dc2626' : '#222222';
    const w = p.is_maj ? 2.4 : 1.2;
    console.log(`<line x1="${x_in.toFixed(1)}" y1="${y_in.toFixed(1)}" x2="${x_out.toFixed(1)}" y2="${y_out.toFixed(1)}" stroke="${col}" stroke-width="${w}" stroke-linecap="round" />`);
}

console.log("\n=== VU_ANGLES ARRAY ===");
console.log(JSON.stringify(points.map(p => ({ vu: p.vu, deg: p.deg }))));
