// ---------- вкладка «Доска»: стрелки ----------
// Стрелка (arr) — диагональ своего прямоугольника x, y, w, h: переносится, растёт и копируется как все. fx, fy — начало справа, снизу;
// fs — толщина, col — цвет. from, to — id предметов, к которым прилипли начало и остриё: такой конец смотрит в середину предмета и
// останавливается у его края. Места прилипших концов считает bdLinks перед каждым кадром и записью.
const BD_ARR = 3;   // толщина новой стрелки
const bdIsArr = p => p.kind === 'arr';
const bdEnds = p => [[p.fx ? p.x + p.w : p.x, p.fy ? p.y + p.h : p.y], [p.fx ? p.x : p.x + p.w, p.fy ? p.y : p.y + p.h]];
const BD_THIN = .01;   // тоньше прямоугольника у предмета не бывает: boardItemOK
function bdEndsSet(p, [ax, ay], [bx, by]) {
  p.fx = ax > bx; p.fy = ay > by;
  p.x = Math.min(ax, bx); p.y = Math.min(ay, by);
  p.w = Math.max(BD_THIN, Math.abs(ax - bx)); p.h = Math.max(BD_THIN, Math.abs(ay - by));
}
function bdLinks() {
  let at = null;
  for (const p of bd.items) {
    if (!bdIsArr(p)) continue;
    p.w = Math.max(BD_THIN, p.w); p.h = Math.max(BD_THIN, p.h);
    if (!p.from && !p.to) continue;
    at ||= new Map(bd.items.map(q => [q.id, q]));
    const to = [at.get(p.from), at.get(p.to)].map(q => q?.turn ? {...bdAabb(q), shape: q.shape} : q), end = bdEnds(p);
    if (!to[0]) p.from = 0;   // предмет удалили: конец остаётся, где был
    if (!to[1]) p.to = 0;
    const mid = to.map((q, i) => q ? [q.x + q.w / 2, q.y + q.h / 2] : end[i]);
    const dx = Math.abs(mid[0][0] - mid[1][0]), dy = Math.abs(mid[0][1] - mid[1][1]), gap = p.fs * 2;
    const out = to.map(q => {
      if (!q) return 0;
      const u = dx / (q.w / 2 + gap), v = dy / (q.h / 2 + gap);
      return 1 / (q.shape === 'oval' ? Math.hypot(u, v) : q.shape === 'dia' ? u + v : Math.max(u, v));   // у овала и ромба край ближе, чем у прямоугольника
    });   // какая доля пути проходит внутри предмета
    const cut = out[0] + out[1] < 1;   // предметы внахлёст: от середины до середины
    const [a, b] = to.map((q, i) => q && cut ? [0, 1].map(k => mid[i][k] + (mid[1 - i][k] - mid[i][k]) * out[i]) : mid[i]);
    bdEndsSet(p, a, b);
  }
}
// стрелку потащили саму по себе: от предметов она отцепляется
const bdUnlink = list => { if (list.length === 1 && bdIsArr(list[0])) list[0].from = list[0].to = 0; };

// как далеко точка от отрезка
function bdSegFar([ax, ay], [bx, by], x, y) {
  const dx = bx - ax, dy = by - ay, k = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(ax + dx * k - x, ay + dy * k - y);
}
const bdArrHit = (p, x, y) => bdSegFar(...bdEnds(p), x, y) <= Math.max(p.fs * 1.5, 7 / bdv.z);
// задевает ли сама линия прямоугольник b, а не её рамка
const bdArrCross = (p, b) => bdSegCross(...bdEnds(p), b);
function bdSegCross([ax, ay], [bx, by], b) {
  let t0 = 0, t1 = 1;
  for (const [s, d, lo, hi] of [[ax, bx - ax, b.x0, b.x1], [ay, by - ay, b.y0, b.y1]]) {
    if (!d) { if (s < lo || s > hi) return false; continue; }
    const u = (lo - s) / d, v = (hi - s) / d;
    t0 = Math.max(t0, Math.min(u, v)); t1 = Math.min(t1, Math.max(u, v));
  }
  return t0 <= t1;
}

function bdArrLine(g, p) { const [a, b] = bdEnds(p); g.beginPath(); g.moveTo(...a); g.lineTo(...b); }
function bdDrawArr(g, p, k) {
  const [a, b] = bdEnds(p), w = Math.max(p.fs, 1.2 / k), dir = Math.atan2(b[1] - a[1], b[0] - a[0]), L = Math.min(w * 5, Math.hypot(b[0] - a[0], b[1] - a[1]) * .5);
  g.save();
  g.strokeStyle = bdCol(bdColKey(p), true); g.lineWidth = w; g.lineCap = g.lineJoin = 'round';
  bdArrLine(g, p);
  for (const s of [-1, 1]) { g.moveTo(...b); g.lineTo(b[0] - Math.cos(dir + s * .55) * L, b[1] - Math.sin(dir + s * .55) * L); }
  g.stroke();
  g.restore();
}
// единственная выбранная стрелка: её тянут за концы
const bdArrOne = () => { const p = bd.tool === 'select' && bdOne(); return p && bdIsArr(p) && !p.lock && (!bd.act || /^(end|pan)$/.test(bd.act.k)) ? p : null; };
function bdDrawEnds(p) {
  const cx = bdv.cx, u = 1 / bdv.z;
  bdEnds(p).forEach(([x, y], i) => {   // прилипший конец закрашен
    cx.beginPath(); cx.arc(x, y, 5 * u, 0, 7);
    cx.fillStyle = p[i ? 'to' : 'from'] ? bdv.col.sel : '#fff'; cx.fill();
    cx.lineWidth = 1.5 * u; cx.strokeStyle = bdv.col.sel; cx.stroke();
  });
}
// конец под курсором: 0 — начало, 1 — остриё, -1 — мимо
function bdEndAt(px, py) {
  const p = !bdSpace && bdArrOne();
  if (!p) return -1;
  const near = bdEnds(p).map(([x, y]) => Math.hypot((x - bdv.x) * bdv.z - px, (y - bdv.y) * bdv.z - py)), i = near[1] <= near[0] ? 1 : 0;
  return near[i] < 10 ? i : -1;
}
// к чему прилипнет конец в этой точке. К разделу и закреплённому — только у края: внутри стрелки ставят на них, а не к ним
function bdLinkAt(x, y) {
  const m = 8 / bdv.z;
  const at = p => { const r = bdAabb(p); return !bdIsLine(p) && x >= r.x - m && y >= r.y - m && x <= r.x + r.w + m && y <= r.y + r.h + m && (!(p.lock || bdIsSec(p)) || bdSecGrab(p, x, y)); };
  const p = bd.items.findLast(at);
  return p && bdHollow(p) && !bdSecGrab(p, x, y) && bd.items.findLast(q => at(q) && !bdHollow(q)) || p;   // внутри контура — то, что он обводит
}
function bdAim(id) { if (bdv.aim !== id) { bdv.aim = id; bdPaint(); } }   // что подсветить
// a: {k: 'end', p, i — какой конец, far — где другой}, у новой стрелки born и home — от чего она началась. Ctrl — не прилипать, Shift — под ровным углом
function bdArrDown(x, y, px, py, free) {
  if (!bdRoom(1)) { bdTool('select'); return; }
  bd.act = {k: 'end', born: true, p: null, i: 1, far: [x, y], home: free ? null : bdLinkAt(x, y), x, y, px, py, on: false, snap: bdSnap()};
}
// точка на том же расстоянии от far, но под углом, кратным 15°
function bdEven(far, x, y) {
  const dx = x - far[0], dy = y - far[1], q = Math.PI / 12, r = Math.round(Math.atan2(dy, dx) / q) * q, n = Math.hypot(dx, dy);
  return [far[0] + Math.cos(r) * n, far[1] + Math.sin(r) * n];
}
function bdEndTo(a, x, y, free, even) {
  if (!a.p) bdPut([a.p = {kind: 'arr', fs: BD_ARR * bdBig(), col: '', x: a.x, y: a.y, w: BD_THIN, h: BD_THIN}]);
  const p = a.p, side = a.i ? 'to' : 'from', other = a.i ? 'from' : 'to';
  if (even) [x, y] = bdEven(a.far, x, y);
  if (a.home) p.from = bdInRect(a.home, x, y) ? 0 : a.home.id;   // начало и конец внутри одного предмета: просто линия на нём
  let hit = free || even ? null : bdLinkAt(x, y);
  if (hit && (hit === a.home || hit.id === p[other])) hit = null;
  p[side] = hit ? hit.id : 0;
  const at = [x, y];
  bdEndsSet(p, a.i ? a.far : at, a.i ? at : a.far);
  bdv.aim = hit ? hit.id : 0;
}
