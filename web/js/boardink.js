// ---------- вкладка «Доска»: карандаш и фигуры ----------
// Линия карандаша (pen): pts — точки в долях своего прямоугольника, base64 от пар uint16 (0…65535), поэтому она переносится, растёт и
// копируется как все. Фигура (shp): shape — вид из BD_SHAPES, fill — закрашена, иначе контур. fs — толщина линии, col — цвет, как у стрелки.
// Пока мышь рисует, предмета ещё нет: он в bd.act.ink (k: 'ink') и попадает на доску, когда кнопку отпустили.
const BD_INKS = [3, 6, 14];   // толщина: тонкая, средняя, толстая
const BD_PTS = 4000;          // точек в одной линии; boardMaxPts в boardfile.go
const BD_SHAPES = {   // вершины в долях прямоугольника; у прямоугольника и овала свой путь. Ключи проверяет boardShapes (boardfile.go)
  rect: [[0, 0], [1, 0], [1, 1], [0, 1]],
  oval: Array.from({length: 48}, (_, i) => [.5 + Math.cos(i * Math.PI / 24) / 2, .5 + Math.sin(i * Math.PI / 24) / 2]),
  tri: [[.5, 0], [1, 1], [0, 1]],
  dia: [[.5, 0], [1, .5], [.5, 1], [0, .5]],
  star: (() => {
    const l = Array.from({length: 10}, (_, i) => { const r = i % 2 ? .4 : 1, a = i * Math.PI / 5; return [Math.sin(a) * r, -Math.cos(a) * r]; });
    const x = Math.max(...l.map(q => q[0])), y = Math.max(...l.map(q => q[1]));
    return l.map(q => [(q[0] + x) / (x * 2), (q[1] + 1) / (y + 1)]);
  })(),
};
const BD_SHP_ICO = {
  rect: '<rect x="4" y="5.500" width="16" height="13" rx="2"/>',
  oval: '<circle cx="12" cy="12" r="8"/>',
  tri: '<path d="M12 4.500 20.500 19h-17z"/>',
  dia: '<path d="m12 3.500 8.500 8.500-8.500 8.500L3.500 12z"/>',
  star: '<path d="m12 3.500 2.600 5.400 5.900.8-4.300 4.100 1.100 5.900-5.300-2.900-5.300 2.900 1.100-5.900-4.300-4.100 5.900-.8z"/>',
};
const bdIsPen = p => p.kind === 'pen', bdIsShp = p => p.kind === 'shp', bdIsInk = p => bdIsPen(p) || bdIsShp(p);
const bdIsLine = p => bdIsArr(p) || bdIsPen(p);          // ни к чему не магнитится и в ряды не встаёт
const bdHollow = p => bdIsShp(p) && !p.fill;
bd.draw = {col: '', size: 0, shape: 'rect', fill: false};   // чем рисуем сейчас; size — номер в BD_INKS
const bdDrawing = () => bd.tool === 'pen' || bd.tool === 'shp';

// ----- точки -----
const bdPtsWas = new Map();   // pts → {xy: точки в долях, w, h, path}: разбирать и собирать путь в каждом кадре дорого
function bdPtsOf(p) {
  let m = bdPtsWas.get(p.pts);
  if (m) return m;
  if (bdPtsWas.size > 6000) bdPtsWas.clear();
  const s = atob(p.pts), xy = [], at = i => (s.charCodeAt(i) | s.charCodeAt(i + 1) << 8) / 65535;
  for (let i = 0; i + 3 < s.length; i += 4) xy.push([at(i), at(i + 2)]);
  bdPtsWas.set(p.pts, m = {xy, w: 0, h: 0, path: null});
  return m;
}
// плавная линия: точки стоят часто, кривая идёт через середины отрезков
function bdCurve(l) {
  const c = new Path2D();
  c.moveTo(...l[0]);
  for (let i = 1; i < l.length - 1; i++) c.quadraticCurveTo(...l[i], (l[i][0] + l[i + 1][0]) / 2, (l[i][1] + l[i + 1][1]) / 2);
  const [x, y] = l.at(-1);
  c.lineTo(l.length === 1 ? x + BD_THIN : x, y);   // одна точка — просто точка
  return c;
}
// линия по точкам поля
function bdPenMake(l, fs, col) {
  if (l.length > 2) l = l.map((q, i) => i && i < l.length - 1 ? [0, 1].map(k => (l[i - 1][k] + q[k] * 2 + l[i + 1][k]) / 4) : q);   // дрожь руки
  while (l.length > BD_PTS) l = l.filter((q, i) => !(i % 2) || i === l.length - 1);
  if (l.length === 1) l = [l[0], [l[0][0] + BD_THIN, l[0][1]]];
  const b = {x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity};
  for (const [x, y] of l) { b.x0 = Math.min(b.x0, x); b.y0 = Math.min(b.y0, y); b.x1 = Math.max(b.x1, x); b.y1 = Math.max(b.y1, y); }
  const w = Math.max(BD_THIN, b.x1 - b.x0), h = Math.max(BD_THIN, b.y1 - b.y0);
  let s = '';
  for (const q of l) for (const v of [(q[0] - b.x0) / w, (q[1] - b.y0) / h]) { const n = Math.round(Math.max(0, Math.min(1, v)) * 65535); s += String.fromCharCode(n & 255, n >> 8); }
  return {kind: 'pen', pts: btoa(s), fs, col, x: b.x0, y: b.y0, w, h};
}

// ----- рисование -----
const bdInset = p => p.fill ? 0 : Math.min(p.fs, p.w / 2, p.h / 2) / 2;   // контур целиком внутри прямоугольника
function bdShpPath(g, p) {
  const d = bdInset(p), x = p.x + d, y = p.y + d, w = p.w - d * 2, h = p.h - d * 2;
  g.beginPath();
  if (p.shape === 'rect') g.roundRect(x, y, w, h, Math.min(p.fs * 2, w / 6, h / 6));
  else if (p.shape === 'oval') g.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  else { for (const [a, b] of BD_SHAPES[p.shape]) g.lineTo(x + a * w, y + b * h); g.closePath(); }
}
function bdDrawInk(g, p, k) {
  g.save();
  g.strokeStyle = g.fillStyle = bdCol(p.col, true);
  g.lineWidth = Math.max(p.fs, 1.2 / k); g.lineCap = g.lineJoin = 'round';
  if (p.live) g.stroke(bdCurve(p.live));
  else if (bdIsPen(p)) {
    const m = bdPtsOf(p);
    if (!m.path || m.w !== p.w || m.h !== p.h) { m.path = bdCurve(m.xy.map(([x, y]) => [x * p.w, y * p.h])); m.w = p.w; m.h = p.h; }
    g.translate(p.x, p.y); g.stroke(m.path);
  } else { bdShpPath(g, p); if (p.fill) g.fill(); else g.stroke(); }
  g.restore();
}

// ----- попадание: по самой линии, у закрашенной фигуры и внутри -----
function bdInkPts(p) {
  if (bdIsPen(p)) return bdPtsOf(p).xy.map(([x, y]) => [p.x + x * p.w, p.y + y * p.h]);
  const d = bdInset(p), l = BD_SHAPES[p.shape].map(([x, y]) => [p.x + d + x * (p.w - d * 2), p.y + d + y * (p.h - d * 2)]);
  return [...l, l[0]];
}
function bdInside(l, x, y) {
  let on = false;
  for (let i = 1; i < l.length; i++) { const [ax, ay] = l[i - 1], [bx, by] = l[i]; if (ay > y !== by > y && x < (bx - ax) * (y - ay) / (by - ay) + ax) on = !on; }
  return on;
}
function bdInkHit(p, x, y) {
  const r = Math.max(p.fill ? 0 : p.fs / 2 + 2 / bdv.z, 7 / bdv.z);
  if (x < p.x - r || y < p.y - r || x > p.x + p.w + r || y > p.y + p.h + r) return false;
  const l = bdInkPts(p);
  return !!p.fill && bdInside(l, x, y) || l.some((q, i) => i > 0 && bdSegFar(l[i - 1], q, x, y) <= r);
}
function bdInkCross(p, b) {
  if (!bdCross(p, b)) return false;
  const l = bdInkPts(p);
  return !!p.fill && bdInside(l, b.x0, b.y0) || l.some((q, i) => i > 0 && bdSegCross(l[i - 1], q, b));
}

// ----- мышь -----
function bdInkDown(x, y, px, py) {
  if (!bdRoom(1)) { bdTool('select'); return; }
  const fs = BD_INKS[bd.draw.size] * bdBig(), {col, shape, fill} = bd.draw, box = {x, y, w: BD_THIN, h: BD_THIN};
  bd.act = {k: 'ink', x, y, px, py, on: false, ink: bd.tool === 'pen' ? {kind: 'pen', live: [[x, y]], fs, col, ...box} : {kind: 'shp', shape, fill, fs, col, ...box}};
  bdPaint();
}
// even (Shift): карандаш ведёт прямую под ровным углом, фигура — с равными сторонами
function bdInkTo(a, list, even) {
  const p = a.ink, [x, y] = list.at(-1);
  if (p.live) {
    if (even) p.live = [p.live[0], bdEven(p.live[0], x, y)];
    else for (const q of list) { const e = p.live.at(-1); if (Math.hypot(q[0] - e[0], q[1] - e[1]) * bdv.z >= 2.5) p.live.push(q); }
  } else {
    let w = Math.abs(x - a.x), h = Math.abs(y - a.y);
    if (even) w = h = Math.max(w, h);
    Object.assign(p, {x: x < a.x ? a.x - w : a.x, y: y < a.y ? a.y - h : a.y, w: Math.max(BD_THIN, w), h: Math.max(BD_THIN, h)});
  }
  bdPaint();
}
function bdInkUp(a) {
  let p = a.ink;
  if (p.live) p = bdPenMake(p.live, p.fs, p.col);
  else if (!a.on || Math.max(p.w, p.h) * bdv.z < 6) { const s = 160 * bdBig(); Object.assign(p, {x: a.x - s / 2, y: a.y - s / 2, w: s, h: s}); }   // просто щёлкнули
  else { p.w = Math.max(p.w, p.fs); p.h = Math.max(p.h, p.fs); }
  bdMark();
  bdPut([p]);
  if (bdIsPen(p)) bd.sel = new Set(); else bdTool('select');   // карандаш рисует дальше, фигуру сразу можно двигать
  bdChanged();
}

// ----- настройки в «Правке» дока: с инструментом говорят, чем рисовать, без него меняют выбранное. Кнопки в обоих случаях одни и те же -----
const bdInked = () => bdDrawing() ? [] : bdFreePicked().filter(bdIsInk);
// что показать: shp — фигуры (вид, контур или заливка), size — номер толщины, thin — толщина ни на что не влияет. null — настраивать нечего
function bdInkNow() {
  const list = bdInked(), d = bd.draw;
  if (bdDrawing()) { const shp = bd.tool === 'shp'; return {shp, shape: d.shape, fill: d.fill, size: d.size, thin: shp && d.fill}; }
  if (!list.length) return null;
  return {shp: list.every(bdIsShp), shape: bdSame(list.map(p => p.shape)), fill: bdSame(list.map(p => !!p.fill)),
    size: BD_INKS.findIndex(v => list.every(p => Math.abs(p.fs - v * bdBig()) < .01)), thin: list.every(p => p.fill)};
}
const bdShpIco = (k, fill) => `<svg viewBox="0 0 24 24"><g${fill ? ' fill="currentColor"' : ''}>${BD_SHP_ICO[k || 'rect']}</g></svg>`;
function bdInkParts() {
  const now = bdInkNow();
  if (!now) return [];
  const btn = (k, name, html, on, off) => { const n = esc(name); return `<button type="button" data-do="${k}"${on ? ' class="on"' : ''}${off ? ' disabled' : ''} aria-pressed="${!!on}" title="${n}" aria-label="${n}">${html}</button>`; };
  const seg = s => `<span class="bd-dock">${s}</span>`;
  return [
    now.shp ? `<button type="button" class="bd-kind" data-do="shape" aria-haspopup="true" title="${esc(t('bd.shpKind'))}" aria-label="${esc(t('bd.shpKind'))}">${bdShpIco(now.shape)}<svg class="bd-more" viewBox="0 0 24 24"><path d="m7 10 5 5 5-5"/></svg></button>`
      + seg(btn('line', t('bd.line'), bdShpIco(now.shape), now.fill === false) + btn('fill', t('bd.fill'), bdShpIco(now.shape, true), now.fill === true)) : '',
    seg(BD_INKS.map((v, i) => btn('size' + i, t(`bd.thick.${i}`), `<svg viewBox="0 0 24 24"><path d="M5 12h14" stroke-width="${[1.5, 3.5, 7][i]}"/></svg>`, i === now.size && !now.thin, now.thin)).join('')),
  ];
}
function bdInkSet(k, v) {
  if (bd.act) return;
  if (bdDrawing()) { bd.draw[k] = v; bdPanels(); return; }
  const list = bdInked(), [f, to] = k === 'size' ? ['fs', BD_INKS[v] * bdBig()] : [k, v];
  if (!list.some(p => (p[f] || false) !== to)) return;
  bdMark();
  for (const p of list) p[f] = to;
  bdPanels(); bdPaint();
}
// список фигур у кнопки: выбрал — закрылся
const bdKindOn = () => !$('bdKind').classList.contains('hide');
function bdKindShow(on) {
  const el = $('bdKind'), b = $('bdBar').querySelector('[data-do=shape]');
  el.classList.toggle('hide', !on || !b);
  if (!on || !b) return;
  const now = bdInkNow().shape;
  el.innerHTML = Object.keys(BD_SHAPES).map(k => { const n = esc(t(`bd.shp.${k}`)); return `<button type="button" data-shape="${k}"${k === now ? ' class="on"' : ''} title="${n}" aria-label="${n}">${bdShpIco(k)}</button>`; }).join('');
  bdPopAt(el, b.getBoundingClientRect());
}
$('bdKind').addEventListener('click', e => { const b = e.target.closest('[data-shape]'); if (b) { bdInkSet('shape', b.dataset.shape); bdKindShow(false); } });
document.addEventListener('pointerdown', e => { if (bdKindOn() && !e.target.closest('#bdKind,[data-do=shape]')) bdKindShow(false); }, true);
window.addEventListener('resize', () => bdKindShow(false));
