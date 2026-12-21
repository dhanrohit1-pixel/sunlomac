// Exact mathematical concentric semi-circle calculation for SUN LO VU Meter
const cx = 160.0;
const cy = 140.0;
const R_num = 95.0;
const R_arc = 108.0;
const R_sub = 82.0;

// Standard VU meter angles: symmetrical across -38 deg to +38 deg
// Or standard ANSI VU dial layout:
// -20 dB to +3 dB
const vu_points = [
  { label: '-20', deg: -38.0, red: false },
  { label: '-10', deg: -22.0, red: false },
  { label: '-7',  deg: -12.0, red: false },
  { label: '-5',  deg: -4.0,  red: false },
  { label: '-3',  deg:  5.0,  red: false },
  { label: '-2',  deg: 11.0,  red: false },
  { label: '-1',  deg: 17.0,  red: false },
  { label: '0',   deg: 24.0,  red: true },
  { label: '+1',  deg: 30.0,  red: true },
  { label: '+2',  deg: 35.0,  red: true },
  { label: '+3',  deg: 40.0,  red: true }
];

function arcPt(r, deg) {
  const rad = deg * (Math.PI / 180.0);
  return {
    x: (cx + r * Math.sin(rad)).toFixed(1),
    y: (cy - r * Math.cos(rad)).toFixed(1)
  };
}

console.log('=== MAIN SCALE NUMBERS (Concentric Arc R = 95) ===');
vu_points.forEach(p => {
  const pt = arcPt(R_num, p.deg);
  const cls = p.red ? 'vu-num red' : 'vu-num';
  console.log(`<text x="${pt.x}" y="${pt.y}" class="${cls}" text-anchor="middle">${p.label}</text>`);
});

const startPt = arcPt(R_arc, -41.0);
const zeroPt  = arcPt(R_arc, 24.0);
const endPt   = arcPt(R_arc, 41.0);

console.log('\n=== MAIN SCALE ARCS (Concentric Arc R = 108) ===');
console.log(`<path d="M ${startPt.x} ${startPt.y} A ${R_arc} ${R_arc} 0 0 1 ${zeroPt.x} ${zeroPt.y}" fill="none" stroke="#222222" stroke-width="2.5" stroke-linecap="round" />`);
console.log(`<path d="M ${zeroPt.x} ${zeroPt.y} A ${R_arc} ${R_arc} 0 0 1 ${endPt.x} ${endPt.y}" fill="none" stroke="#dc2626" stroke-width="3.5" stroke-linecap="round" />`);

// Percentage subscale
const sub_points = [
  { label: '20%', deg: -22.0, red: false },
  { label: '60%', deg:  -4.0, red: false },
  { label: '80%', deg:  11.0, red: false },
  { label: '100%', deg: 24.0, red: true }
];
console.log('\n=== SUB SCALE PERCENTAGES (Concentric Arc R = 82) ===');
sub_points.forEach(p => {
  const pt = arcPt(R_sub, p.deg);
  const cls = p.red ? 'vu-sub red' : 'vu-sub';
  console.log(`<text x="${pt.x}" y="${pt.y}" class="${cls}" text-anchor="middle">${p.label}</text>`);
});

console.log('\n=== TICK MARKS ===');
vu_points.forEach(p => {
  const inner = arcPt(103.0, p.deg);
  const outer = arcPt(108.0, p.deg);
  const col = p.red ? '#dc2626' : '#222222';
  console.log(`<line x1="${inner.x}" y1="${inner.y}" x2="${outer.x}" y2="${outer.y}" stroke="${col}" stroke-width="${p.label === '0' ? '2.5' : '1.5'}" />`);
});
