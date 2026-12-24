// ---------- вкладка «Доска»: магнит и умные направляющие ----------
// Прямоугольник здесь {x0, y0, x1, y1}. Обе оси считаются одним кодом: [начало, конец, начало и конец поперёк].
// Прилипает к видимым невыбранным предметам: края и центры, равные промежутки, при изменении размера ещё и одинаковый размер.
const BD_PULL = 6;      // сила магнита в точках экрана, при любом масштабе одна
const BD_EPS = .01;     // «совпало» на поле
const BD_AX = [['x0', 'x1', 'y0', 'y1'], ['y0', 'y1', 'x0', 'x1']];
const bdRect = p => ({x0: p.x, y0: p.y, x1: p.x + p.w, y1: p.y + p.h, sec: bdIsSec(p)});
const bdEq = (a, b) => Math.abs(a - b) < BD_EPS;
const bdSnapTo = () => bd.items.filter(p => !bdIsLine(p) && !bd.sel.has(p.id) && !bd.act?.from?.has(p.id) && bdVis(p)).map(p => bdRect(bdAabb(p)));   // содержимое раздела едет с ним
const bdMarks = (q, s, e) => [q[s], (q[s] + q[e]) / 2, q[e]];

// ряд, в котором стоит b: соседи L и R и промежутки между остальными. Промежуток, где сейчас сам b, не считается.
// Раздел, внутри которого стоит b, — не сосед: считаются те, кто лежит в нём рядом
function bdRow(b, list, [s, e, cs, ce]) {
  const mid = (b[s] + b[e]) / 2, row = list.filter(q => q[cs] < b[ce] && q[ce] > b[cs] && !(q.sec && q[s] < b[e] && q[e] > b[s])).sort((p, q) => p[s] - q[s]);
  let L = null, R = null, end = null;
  const gaps = [];
  for (const q of row) {
    if (q[e] <= mid && (!L || q[e] > L[e])) L = q;
    if (q[s] >= mid && (!R || q[s] < R[s])) R = q;
    if (end && q[s] - end[e] > BD_EPS && !(end[e] <= mid && q[s] >= mid)) gaps.push(bdGap(end, q, s, e, cs, ce));
    if (!end || q[e] > end[e]) end = q;
  }
  return {L, R, gaps};
}
// промежуток от p до q; at — где поперёк рисовать линию
const bdGap = (p, q, s, e, cs, ce) => ({a: p[e], z: q[s], g: q[s] - p[e], at: (Math.max(p[cs], q[cs]) + Math.min(p[ce], q[ce])) / 2, ax: s === 'x0' ? 0 : 1});

// насколько сдвинуть блок b, чтобы он прилип: [по x, по y]
function bdSnapMove(b, list) {
  return BD_AX.map(ax => {
    const [s, e] = ax, len = b[e] - b[s];
    let best = BD_PULL / bdv.z, hit = 0;
    const at = v => { const d = v - b[s]; if (Math.abs(d) < best) { best = Math.abs(d); hit = d; } };   // v — где встанет начало блока
    for (const q of list) for (const v of bdMarks(q, s, e)) { at(v); at(v - len / 2); at(v - len); }
    const {L, R, gaps} = bdRow(b, list, ax);
    if (L && R && R[s] - L[e] > len) at((L[e] + R[s] - len) / 2);
    for (const {g} of gaps) { if (L) at(L[e] + g); if (R) at(R[s] - g - len); }
    return hit;
  });
}
// a — перенос угла (boardinput.js): неподвижный угол ax, ay, стороны sx, sy (1 или -1), исходный размер w, h. k — во сколько раз больше
const bdSizeBox = (a, k) => {
  const x = a.ax + a.sx * a.w * k, y = a.ay + a.sy * a.h * k;
  return {x0: Math.min(a.ax, x), y0: Math.min(a.ay, y), x1: Math.max(a.ax, x), y1: Math.max(a.ay, y)};
};
// размеры вдоль оси i, к которым тянет подвижный край блока b; from — неподвижный край, dir — в какую сторону от него
function bdPulls(b, list, i, from, dir) {
  const [s, e] = BD_AX[i], out = [], edge = v => out.push((v - from) * dir);
  for (const q of list) { for (const v of bdMarks(q, s, e)) edge(v); out.push(q[e] - q[s]); }
  const {L, R, gaps} = bdRow(b, list, BD_AX[i]);
  for (const {g} of gaps) { if (dir > 0 && R) edge(R[s] - g); if (dir < 0 && L) edge(L[e] + g); }
  return out.filter(v => v > 0);
}
function bdSnapSize(a, k, list) {
  const b = bdSizeBox(a, k);
  let best = BD_PULL / bdv.z, hit = k;
  for (const i of [0, 1]) {
    const len = i ? a.h : a.w;
    if (len * k * bdv.z < BD_PULL) continue;   // почти прямая линия: по этой оси магнит растянул бы её в сотни раз
    for (const v of bdPulls(b, list, i, i ? a.ay : a.ax, i ? a.sy : a.sx)) { const d = Math.abs(v - len * k); if (d < best) { best = d; hit = v / len; } }
  }
  return hit;
}
// одна сторона сама по себе (стикер, раздел, ширина текста): len — длина сейчас
function bdSnapSide(b, list, i, from, dir, len) {
  let best = BD_PULL / bdv.z, hit = len;
  for (const v of bdPulls(b, list, i, from, dir)) { const d = Math.abs(v - len); if (d < best) { best = d; hit = v; } }
  return hit;
}

// что показать, когда блок уже встал. size — меняется размер: {sx, sy}, тогда важны только подвижные края (0 — по этой оси размер не меняется)
function bdGuides(b, list, size) {
  const lines = [], gaps = [], sizes = [];
  BD_AX.forEach((ax, i) => {
    const [s, e, cs, ce] = ax, mid = (b[s] + b[e]) / 2, dir = size && (i ? size.sy : size.sx);
    if (dir === 0) return;
    const line = v => {
      const on = list.filter(q => bdMarks(q, s, e).some(m => bdEq(m, v)));
      if (on.length) lines.push({ax: i, v, a: Math.min(b[cs], ...on.map(q => q[cs])), z: Math.max(b[ce], ...on.map(q => q[ce]))});
      return on.length > 0;
    };
    if (size) line(dir > 0 ? b[e] : b[s]);
    else { const both = [line(b[s]), line(b[e])].every(Boolean); if (!both) line(mid); }   // оба края совпали: линия центра уже лишняя

    const {L, R, gaps: row} = bdRow(b, list, ax), own = [];
    if (L && b[s] - L[e] > BD_EPS) own.push(bdGap(L, b, s, e, cs, ce));
    if (R && R[s] - b[e] > BD_EPS) own.push(bdGap(b, R, s, e, cs, ce));
    const all = [...own, ...row];
    for (const g of all) if (own.some(o => bdEq(o.g, g.g) && all.some(q => q !== o && bdEq(q.g, o.g)))) gaps.push(g);

    if (size) {
      const far = q => Math.hypot(q.x0 + q.x1 - b.x0 - b.x1, q.y0 + q.y1 - b.y0 - b.y1);
      const same = list.filter(q => bdEq(q[e] - q[s], b[e] - b[s])).sort((p, q) => far(p) - far(q)).slice(0, 2);   // хватит ближайших: в ровных рядах совпадут все
      if (same.length) for (const q of [b, ...same]) sizes.push({ax: i, a: q[s], z: q[e], at: q[ce], g: q[e] - q[s]});
    }
  });
  return {lines, gaps, sizes};
}

// линии рисуются поверх поля в точках экрана: толщина и числа от масштаба не зависят
function bdDrawGuides(G) {
  const cx = bdv.cx, X = v => (v - bdv.x) * bdv.z, Y = v => (v - bdv.y) * bdv.z;
  cx.setTransform(bdv.D, 0, 0, bdv.D, 0, 0);
  cx.strokeStyle = cx.fillStyle = bdv.col.guide; cx.lineWidth = 1;
  cx.beginPath();
  const seg = (ax, a, z, c) => { if (ax) { cx.moveTo(c, a); cx.lineTo(c, z); } else { cx.moveTo(a, c); cx.lineTo(z, c); } };   // вдоль оси ax
  for (const l of G.lines) l.ax ? seg(0, X(l.a), X(l.z), Y(l.v)) : seg(1, Y(l.a), Y(l.z), X(l.v));
  const tags = [];
  for (const [list, off] of [[G.gaps, 0], [G.sizes, 7]]) for (const g of list) {
    const a = g.ax ? Y(g.a) : X(g.a), z = g.ax ? Y(g.z) : X(g.z), c = (g.ax ? X(g.at) : Y(g.at)) + off;
    seg(g.ax, a, z, c); seg(1 - g.ax, c - 4, c + 4, a); seg(1 - g.ax, c - 4, c + 4, z);   // засечки на концах
    tags.push([g.ax, (a + z) / 2, c, String(Math.round(g.g))]);
  }
  cx.stroke();
  cx.font = '600 11px "Segoe UI"'; cx.textAlign = 'center'; cx.textBaseline = 'middle';
  for (const [ax, m, c, s] of tags) {
    const w = cx.measureText(s).width + 10, x = ax ? c + 8 + w / 2 : m, y = ax ? m : c + 15;
    cx.fillStyle = bdv.col.guide; cx.beginPath(); cx.roundRect(x - w / 2, y - 8, w, 16, 5); cx.fill();
    cx.fillStyle = '#fff'; cx.fillText(s, x, y + .5);
  }
  cx.textAlign = 'start'; cx.textBaseline = 'alphabetic';
}
