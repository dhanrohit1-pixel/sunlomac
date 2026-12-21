import math

# Pivot: (160, 140)
# Scale: -20 to +3 dB
# Total angle sweep: -38 deg to +38 deg (76 deg total)
cx, cy = 160.0, 140.0
R_num = 94.0
R_arc = 106.0
R_sub = 82.0

vu_points = [
    ('-20', -38.0, False),
    ('-10', -4.96, False),
    ('-7',   4.96, False),
    ('-5',  11.57, False),
    ('-3',  18.17, False),
    ('-2',  21.48, False),
    ('-1',  24.78, False),
    ('0',   28.09, True),
    ('+1',  31.39, True),
    ('+2',  34.70, True),
    ('+3',  38.00, True)
]

print("=== NUMBERS ===")
for label, deg, is_red in vu_points:
    rad = math.radians(deg)
    x = cx + R_num * math.sin(rad)
    y = cy - R_num * math.cos(rad)
    cls = "vu-num red" if is_red else "vu-num"
    print(f'<text x="{x:.1f}" y="{y:.1f}" class="{cls}" text-anchor="middle">{label}</text>')

# Also calculate true circular arc paths
# Black arc from -40 deg to 28.09 deg (0 VU)
# Red arc from 28.09 deg to 40 deg
def arc_point(r, deg):
    rad = math.radians(deg)
    return cx + r * math.sin(rad), cy - r * math.cos(rad)

x_start, y_start = arc_point(R_arc, -40.0)
x_zero, y_zero = arc_point(R_arc, 28.09)
x_end, y_end = arc_point(R_arc, 40.0)

print(f'\n=== MAIN ARCS (Radius = {R_arc}) ===')
print(f'<path d="M {x_start:.1f} {y_start:.1f} A {R_arc} {R_arc} 0 0 1 {x_zero:.1f} {y_zero:.1f}" fill="none" stroke="#222222" stroke-width="2.5" stroke-linecap="round" />')
print(f'<path d="M {x_zero:.1f} {y_zero:.1f} A {R_arc} {R_arc} 0 0 1 {x_end:.1f} {y_end:.1f}" fill="none" stroke="#dc2626" stroke-width="3.5" stroke-linecap="round" />')
