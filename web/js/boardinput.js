// ---------- вкладка «Доска»: мышь и клавиши ----------
// bd.act: {k: 'pan'} — двигаем поле, 'move' — предметы, 'size' — тянем за угол, 'band' — рамка выбора,
// 'new' — ставим стикер, текст, штамп или рисуем раздел, 'end' — тянем стрелку за конец, 'ink' — рисуем карандашом, маркером, скотчем или фигуру, 'era' — стираем (boardink.js), 'crop' — обрезаем картинку
let bdSpace = false;
const bdCv = bdv.cv;
const bdXY = e => { const r = bdCv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
const bdWorld = (px, py) => [bdv.x + px / bdv.z, bdv.y + py / bdv.z];
const bdInRect = (p, x, y) => x >= p.x && y >= p.y && x <= p.x + p.w && y <= p.y + p.h;
const bdHit = (x, y) => bd.items.findLast(p => { const [u, v] = bdLocal(p, x, y); return bdIsArr(p) ? bdArrHit(p, u, v) : bdIsInk(p) ? bdInkHit(p, u, v) : bdIsStp(p) ? bdStpHit(p, u, v) : bdInRect(p, u, v) || bdIsSec(p) && bdOnPill(p, u, v); });
// рамка с углами вокруг выбранного; нет её, пока предмет на экране слишком мелкий
function bdGrips() {
  if (!bd.sel.size || bd.crop || bd.tool !== 'select' || bd.act && !/^(size|pan|turn)$/.test(bd.act.k)) return null;
  const list = bdFreePicked();
  if (!list.length || list.length === 1 && bdIsArr(list[0])) return null;
  const b = bdBox(list);
  return Math.max(b.x1 - b.x0, b.y1 - b.y0) * bdv.z < 20 ? null : b;
}
const bdCorners = b => [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]];
// один выбранный стикер, текст, раздел или фигура: его тянут и за стороны
const bdLone = () => { const p = bdOne(); return p && !bdIsImg(p) && !bdIsLine(p) && !p.lock ? p : null; };
// угол под курсором: 0…3 по кругу от левого верхнего; сторона: 4…7 — верх, право, низ, лево; -1 — мимо. При обрезке — углы и стороны её рамки
function bdGripAt(px, py) {
  let g = bdSpace ? null : bd.crop ? bdRect(bd.crop.p) : bdGrips();
  if (!g) return -1;
  const tilted = bd.crop ? bd.crop.p : bdTiltedOne();
  if (tilted?.turn) {   // считаем в координатах предмета
    const [x, y] = bdLocal(tilted, ...bdWorld(px, py));
    px = (x - bdv.x) * bdv.z; py = (y - bdv.y) * bdv.z; g = bdRect(tilted);
  }
  const n = bdCorners(g).findIndex(([x, y]) => Math.abs((x - bdv.x) * bdv.z - px) < 8 && Math.abs((y - bdv.y) * bdv.z - py) < 8), p = n < 0 && (bd.crop?.p || bdLone());
  if (!p) return n;
  const x0 = (g.x0 - bdv.x) * bdv.z, y0 = (g.y0 - bdv.y) * bdv.z, x1 = (g.x1 - bdv.x) * bdv.z, y1 = (g.y1 - bdv.y) * bdv.z, on = (a, b) => Math.abs(a - b) < 5;
  if (py > y0 && py < y1 && x1 - x0 > 24) { if (on(px, x1)) return 5; if (on(px, x0)) return 7; }
  if (px > x0 && px < x1 && y1 - y0 > 24 && p.kind !== 'text') { if (on(py, y0)) return 4; if (on(py, y1)) return 6; }
  return -1;
}
function bdGripCursor(n) {
  const turn = (bd.crop ? bd.crop.p : bdTiltedOne())?.turn || 0, at = [315, 45, 135, 225, 0, 90, 180, 270][n] + turn;   // куда смотрит угол или сторона
  bdCv.style.cursor = n < 0 ? '' : ['ns', 'nesw', 'ew', 'nwse'][((Math.round(at / 45) % 4) + 4) % 4] + '-resize';
}
// предметы до начала движения: id → прежнее место. Разделы берут с собой содержимое, закреплённое стоит
const bdFrom = (list = bdLoose()) => new Map(list.map(p => [p.id, {...p}]));
function bdCursor() {
  if (bd.act?.k !== 'size') bdCv.style.cursor = '';
  bdCv.classList.toggle('hand', bdSpace || bd.tool === 'hand');
  bdCv.classList.toggle('grab', bd.act?.k === 'pan');
  bdCv.classList.toggle('era', !bdSpace && bd.tool === 'era');
  bdCv.classList.toggle('cross', !bdSpace && !/^(select|hand|era)$/.test(bd.tool));
  bdToolCursor(bd.tool);
  bdCv.classList.toggle('stp', !bdSpace && bd.tool === 'stamp' && bd.act?.k !== 'pan');
  if (bd.tool === 'stamp') bdStpRedraw();   // пробел и перетаскивание доски прячут штамп под курсором
}
// курсор поставленного инструмента — его значок из дока: у карандаша, маркера и пипетки остриём в точку, у остальных стрелка и значок рядом
const BD_TIPS = {pen: [8, 24], mark: [12, 22], pick: [7, 26]};
const bdCurs = new Map();
function bdToolCursor(k) {
  if (/^(select|hand|era|stamp)$/.test(k)) return;
  let u = bdCurs.get(k);
  if (!u) {
    const svg = BD_PENS[k] ? null : document.querySelector(`#bdTools button[data-tool=${k}] svg`);
    const icon = BD_PENS[k] ? BD_PENS[k][1] : svg?.innerHTML, box = svg?.viewBox.baseVal.width || 24, tip = BD_TIPS[k];
    if (!icon) return;
    const [x, y, side] = tip ? [4, 4, 24] : [12, 12, 19], at = `<g transform='translate(${x} ${y}) scale(${side / box})'`;
    const art = icon.replace(/currentColor/g, '#201706'), w = 1.8 * box / 24;
    const arrow = tip ? '' : `<path d='M3 3l4.5 13 2.4-5.6L15.5 8z' fill='#201706' stroke='#fff' stroke-width='1.6'/>`;
    u = bdCursorUrl(`${at} stroke='#fff' stroke-width='${w * 2.8}' color='#fff'>${icon.replace(/currentColor/g, '#fff')}</g>${at} stroke='#201706' stroke-width='${w}'>${art}</g>${arrow}`, ...(tip || [3, 3]), 'crosshair');
    bdCurs.set(k, u);
  }
  bdCv.style.setProperty('--bd-cur', u);
}
function bdBand(a, b) {
  const el = $('bdBand');
  el.classList.toggle('hide', !a);
  if (a) Object.assign(el.style, {left: Math.min(a[0], b[0]) + 'px', top: Math.min(a[1], b[1]) + 'px', width: Math.abs(a[0] - b[0]) + 'px', height: Math.abs(a[1] - b[1]) + 'px'});
}
bdCv.addEventListener('mousedown', e => {
  e.preventDefault();   // средняя кнопка не включает автопрокрутку
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
});
bdCv.addEventListener('pointerdown', e => {
  if (bd.act || e.button > 1) return;
  const [px, py] = bdXY(e), [x, y] = bdWorld(px, py);
  bdCv.setPointerCapture(e.pointerId);
  bdStpAim(px, py);   // палец и перо: движения до нажатия не было
  if (e.button === 1 || bdSpace || bd.tool === 'hand') { bd.act = {k: 'pan', px, py}; bdCursor(); return; }
  if (bd.crop) { bdCropDown(px, py, x, y); return; }
  if (bd.tool === 'pick') { bdPickColor(px, py, e.shiftKey); return; }
  if (bd.tool === 'arr') { bdArrDown(x, y, px, py, e.ctrlKey || e.metaKey); return; }
  if (bdDrawing()) { bdInkDown(x, y, px, py); return; }
  if (bd.tool === 'era') { bdEraDown(x, y); return; }
  if (bd.tool !== 'select') { bd.act = {k: 'new', x, y, px, py, on: false}; return; }
  const end = bdEndAt(px, py);
  if (end >= 0) { const p = bdArrOne(); bd.act = {k: 'end', p, i: end, far: bdEnds(p)[1 - end], px, py, on: false, snap: bdSnap()}; return; }
  if (bdKnobAt(px, py)) { bdTurnDown(px, py, x, y); return; }
  const n = bdGripAt(px, py), one = n >= 0 && bdLone(), spin = n >= 0 ? bdTiltedOne() : null, [lx, ly] = spin ? bdLocal(spin, x, y) : [x, y];
  if (one && (n > 3 || one.kind !== 'text')) {   // свободный размер; текст за угол растёт вместе с буквами, как картинка
    const sx = BD_SX[n], sy = BD_SY[n], b = bdRect(one);
    bd.act = {k: 'size', free: one, spin: spin && {...spin}, px, py, on: false, snap: bdSnap(), from: bdFrom([one]), sx, sy, b, ox: lx - (sx < 0 ? b.x0 : b.x1), oy: ly - (sy < 0 ? b.y0 : b.y1)};
    bdGripCursor(n);
    return;
  }
  if (n >= 0) {
    const b = spin ? bdRect(spin) : bdGrips(), at = bdCorners(b), [cx, cy] = at[n], [ax, ay] = at[(n + 2) % 4], from = bdFrom(), all = [...from.values()];
    bd.act = {k: 'size', spin: spin && {...spin}, px, py, on: false, snap: bdSnap(), from, ax, ay, sx: Math.sign(cx - ax), sy: Math.sign(cy - ay), w: b.x1 - b.x0, h: b.y1 - b.y0,
      ox: lx - cx, oy: ly - cy,   // взяли чуть мимо угла: он не должен прыгнуть
      min: Math.min(1, 8 / Math.min(...all.map(p => Math.max(p.w, p.h)))), max: Math.max(1, 1e5 / Math.max(b.x1 - b.x0, b.y1 - b.y0))};
    bdGripCursor(n);
    return;
  }
  let p = bdHit(x, y), tap = 0;
  if (p && (p.lock || bdIsSec(p) && !bd.sel.has(p.id) && !bdSecGrab(p, x, y))) { tap = p.id; p = null; }   // внутри раздела и по закреплённому рамка выбирает предметы, щелчок — сам предмет
  if (!p) {
    const was = e.shiftKey ? [...bd.sel] : [];
    if (!e.shiftKey) bdSelect([]);
    bd.act = {k: 'band', x, y, px, py, was, tap, on: false};
    return;
  }
  const had = bd.sel.has(p.id);
  if (!had) bdSelect(e.shiftKey ? [...bd.sel, p.id] : [p.id]);
  bd.act = {k: 'move', id: p.id, had, x, y, px, py, on: false, snap: bdSnap(), alt: e.altKey};
  if (e.altKey) bdCv.style.cursor = BD_COPY_CURSOR;   // держится, пока не отпустят кнопку мыши
});
// перенос: Alt оставляет прежние на месте и двигает копии, Ctrl отключает магнит
function bdMoveTo(a, x, y, free) {
  if (!a.from) {
    let list = bdLoose();
    if (a.alt && bdRoom(list.length)) bdPut(list = list.map(p => ({...p}))); else bdUnlink(list);
    const solid = bdFreePicked().filter(p => !bdIsLine(p));
    a.from = bdFrom(list); a.box = solid.length ? bdBox(solid) : null;   // стрелки и карандаш сами ни к чему не магнитятся
  }
  let dx = x - a.x, dy = y - a.y;
  const at = () => ({x0: a.box.x0 + dx, y0: a.box.y0 + dy, x1: a.box.x1 + dx, y1: a.box.y1 + dy});
  bdv.guides = null;
  if (!free && a.box) {
    const list = bdSnapTo(), [sx, sy] = bdSnapMove(at(), list);
    dx += sx; dy += sy;
    bdv.guides = bdGuides(at(), list);
  }
  for (const p of bd.items) {
    const f = a.from.get(p.id);
    if (!f) continue;
    if (bdIsArr(p)) Object.assign(p, {w: f.w, h: f.h, fx: f.fx, fy: f.fy});   // прилипший конец мог её повернуть
    p.x = f.x + dx; p.y = f.y + dy;
  }
}
// размер за угол: пропорции всегда сохраняются, противоположный угол стоит на месте
function bdSizeTo(a, x, y, free) {
  const lim = k => Math.min(a.max, Math.max(a.min, k));
  let k = lim(((x - a.ox - a.ax) * a.sx * a.w + (y - a.oy - a.ay) * a.sy * a.h) / (a.w * a.w + a.h * a.h));
  bdv.guides = null;
  if (!free) {
    const list = bdSnapTo();
    k = lim(bdSnapSize(a, k, list));
    bdv.guides = bdGuides(bdSizeBox(a, k), list, a);
  }
  for (const p of bd.items) {
    const f = a.from.get(p.id);
    if (!f) continue;
    p.x = a.ax + (f.x - a.ax) * k; p.y = a.ay + (f.y - a.ay) * k; p.w = f.w * k; p.h = f.h * k;
    if (f.fs) p.fs = f.fs * k;
    if (bdIsArr(p)) { p.fx = f.fx; p.fy = f.fy; }
  }
}
// размер стикера, фигуры и раздела: стороны сами по себе, противоположная стоит на месте. Фигура за угол с Shift сохраняет пропорции. Содержимое раздела не меняется
function bdFreeTo(a, x, y, free, even) {
  const p = a.free, b = a.b, list = free ? [] : bdSnapTo(), now = bdRect(p);
  const least = bdIsSec(p) ? 40 : p.fs * 3, was = a.from.get(p.id);
  const side = (i, dir, v, from, len) => { const n = Math.max(least, (v - from) * dir); return dir ? Math.max(least, Math.min(1e5, bdSnapSide(now, list, i, from, dir, n))) : len; };
  p.w = side(0, a.sx, x - a.ox, a.sx < 0 ? b.x1 : b.x0, was.w);
  p.h = side(1, a.sy, y - a.oy, a.sy < 0 ? b.y1 : b.y0, was.h);
  if (even && bdIsShp(p) && a.sx && a.sy) { const k = Math.max(p.w / was.w, p.h / was.h); p.w = was.w * k; p.h = was.h * k; }
  bdTextFit(p);
  p.x = a.sx < 0 ? b.x1 - p.w : b.x0;
  p.y = a.sy < 0 ? b.y1 - p.h : b.y0;
  bdv.guides = free ? null : bdGuides(bdRect(p), list, a);
}
// что показать курсору, пока мышь ничего не держит. alt — перенос сделает копию
let bdHover = null;   // где мышь над полем, точки холста
function bdHoverCursor(px, py, alt) {
  const [x, y] = bdWorld(px, py);
  if (bdKnobAt(px, py)) { bdCv.style.cursor = BD_SPIN_CURSOR; return; }
  const n = bdGripAt(px, py);
  bdGripCursor(n);
  if (n >= 0 || bdSpace) return;
  if (bd.crop) { if (bdInRect(bd.crop.p, ...bdLocal(bd.crop.p, x, y))) bdCv.style.cursor = 'move'; return; }
  if (bd.tool !== 'select') return;
  if (bdEndAt(px, py) >= 0) { bdCv.style.cursor = 'move'; return; }
  const p = bdHit(x, y);
  if (p && !p.lock && (!bdIsSec(p) || bd.sel.has(p.id) || bdSecGrab(p, x, y))) bdCv.style.cursor = alt ? BD_COPY_CURSOR : 'move';
  else if (bd.items.some(q => bdIsSec(q) && !q.lock && bdOnPill(q, x, y))) bdCv.style.cursor = 'move';
}
bdCv.addEventListener('pointerleave', () => { bdHover = null; });
// Alt нажали или отпустили, не двигая мышь: курсор меняется сразу. Окно при этом не должно уходить в своё меню
for (const type of ['keydown', 'keyup']) document.addEventListener(type, e => {
  if (e.key !== 'Alt' || tab !== 'board' || !bdHover || tkTyping(e.target)) return;
  e.preventDefault();
  if (!bd.act) bdHoverCursor(...bdHover, type === 'keydown');
});
bdCv.addEventListener('pointermove', e => {
  const a = bd.act, [px, py] = bdXY(e), [x, y] = bdWorld(px, py);
  if (!a || a.k === 'pan') bdStpAim(px, py);
  if (!a) {
    if (bd.tool === 'pick') { bdPickShow(bdSpace ? -1 : px, py); return; }
    if (bd.tool === 'arr') { bdAim(bdSpace || e.ctrlKey || e.metaKey ? 0 : bdLinkAt(x, y)?.id || 0); return; }
    bdHover = [px, py];
    bdHoverCursor(px, py, e.altKey);
    return;
  }
  if (a.k === 'pan') {
    bdv.x -= (px - a.px) / bdv.z; bdv.y -= (py - a.py) / bdv.z;
    a.px = px; a.py = py;
    bdTouch();
    return;
  }
  if (a.k === 'era' || a.k === 'ink' && a.ink.live) {   // мышь шлёт точки чаще, чем идут кадры: берём все
    const all = e.getCoalescedEvents?.() || [], list = (all.length ? all : [e]).map(q => bdWorld(...bdXY(q)));
    if (a.k === 'era') bdEraTo(a, list); else bdInkTo(a, list, e.shiftKey);
    return;
  }
  if (!a.on && Math.hypot(px - a.px, py - a.py) < 4) return;   // дрогнула рука при щелчке
  a.on = true;
  bdv.mot = performance.now();
  if (a.k === 'new') { if (/^(sec|note)$/.test(bd.tool)) bdBand([(a.x - bdv.x) * bdv.z, (a.y - bdv.y) * bdv.z], [px, py]); }
  else if (a.k === 'ink') bdInkTo(a, [[x, y]], e.shiftKey);
  else if (a.k !== 'band') {
    const free = e.ctrlKey || e.metaKey;
    if (a.spin) {   // повёрнутый тянут в его координатах, без магнита
      const [u, v] = bdLocal(a.spin, x, y), p = bd.items.find(q => q.id === a.spin.id);
      (a.free ? bdFreeTo : bdSizeTo)(a, u, v, true, e.shiftKey);
      bdRepin(p, a.spin);
    } else ({move: bdMoveTo, end: bdEndTo, crop: bdCropTo, turn: bdTurnTo}[a.k] || (a.free ? bdFreeTo : bdSizeTo))(a, x, y, free, e.shiftKey);
    bdPaint();
  } else {
    const b = {x0: Math.min(x, a.x), y0: Math.min(y, a.y), x1: Math.max(x, a.x), y1: Math.max(y, a.y)};
    bdSelect([...a.was, ...bd.items.filter(p => p.lock ? false : bdIsArr(p) ? bdArrCross(p, b) : bdIsInk(p) ? bdInkCross(p, b) : bdIsSec(p) ? p.x >= b.x0 && p.y >= b.y0 && p.x + p.w <= b.x1 && p.y + p.h <= b.y1 : bdCross(p, b)).map(p => p.id)]);   // раздел — только целиком
    bdBand([(a.x - bdv.x) * bdv.z, (a.y - bdv.y) * bdv.z], [px, py]);
  }
});
bdCv.addEventListener('pointerup', e => {
  const a = bd.act;
  if (!a) return;
  bd.act = null; bdv.guides = null; bdv.aim = 0;
  bdBand(null); bdCursor();
  if (a.k === 'ink') { bdInkUp(a); return; }
  if (a.k === 'era') { bdEraUp(a); return; }
  if (a.k === 'new') {
    if (bd.tool === 'stamp') { bdStpPut(a.x, a.y); return; }
    const [x, y] = bdWorld(...bdXY(e)), w = Math.abs(x - a.x), h = Math.abs(y - a.y), drawn = /^(sec|note)$/.test(bd.tool) && a.on && Math.min(w, h) * bdv.z > 16;
    bdMake(bd.tool, drawn ? {x: Math.min(x, a.x), y: Math.min(y, a.y), w, h} : a);
    return;
  }
  if (a.k === 'band') {
    if (!a.on && a.tap) bdSelect(a.was.includes(a.tap) ? bdWithout(a.was, a.tap) : [...a.was, a.tap]);
    bdPanels();
  }
  if (a.k === 'end' && a.on) { bdMark(a.snap); if (a.born) bdTool('select'); else bdPanels(); }
  if (a.k === 'turn' && a.on) { bdMark(a.snap); bdSort(); bdPanels(); }
  if (a.k === 'move' || a.k === 'size') {
    if (a.on) { bdMark(a.snap); bdSort(); bdPanels(); }
    else if (e.ctrlKey || e.metaKey) bdSelect([a.id], true);   // один предмет в группе
    else if (a.had) bdSelect(e.shiftKey ? bdWithout(bd.sel, a.id) : [a.id]);   // щелчок по уже выбранной
  }
  bdPaint();
});
// Esc, уход с вкладки, перехват мыши системой: всё как было до нажатия
function bdActCancel() {
  bdEditEnd();
  const a = bd.act;
  if (!a) return;
  bd.act = null; bdv.guides = null; bdv.aim = 0;
  bdBand(null); bdCursor();
  if (/^(move|size|turn|end|era)$/.test(a.k) && a.on) bdRestore(a.snap);
  else if (a.k === 'band') bdSelect(a.was);
  else if (a.k === 'ink') bdPaint();
}
bdCv.addEventListener('pointercancel', bdActCancel);
bdCv.addEventListener('dblclick', e => {
  if (e.button || e.shiftKey || bdSpace || bd.act || bd.crop || bd.tool !== 'select') return;
  if (bdKnobAt(...bdXY(e))) { bdTurnReset(); return; }
  const [x, y] = bdWorld(...bdXY(e)), p = bdHit(x, y);
  if (!p) return;
  if (bdIsImg(p)) bdLook(p); else if (!bdIsSec(p) || y <= p.y) bdEdit(p);
});
for (const el of [bdCv, bdTa]) el.addEventListener('wheel', e => {
  e.preventDefault();   // и Ctrl + колесо: иначе масштабируется вся страница
  const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 300 : 1, [px, py] = bdXY(e);
  if (e.shiftKey && !e.ctrlKey) { bdv.x += (e.deltaY || e.deltaX) * unit / bdv.z; bdTouch(); return; }
  const d = Math.max(-300, Math.min(300, e.deltaY * unit));
  bdZoomTo(bdv.z * Math.exp(-d * (e.ctrlKey && Math.abs(d) < 50 ? .01 : .0015)), px, py);   // щипок на тачпаде шлёт мелкие шаги с Ctrl
}, {passive: false});

function bdTool(k) { if (bd.crop) bdCropEnd(); if (bd.act?.k === 'era') bdEraUp(bd.act); if (/^(new|ink)$/.test(bd.act?.k)) { bd.act = null; bdBand(null); } bd.tool = k; if (bdDrawing() || k === 'era' || k === 'stamp') bd.sel = new Set(); bdPickShow(-1); bdAim(0);bdCursor(); bdPanels(); bdPaint(); }
const BD_KEYS = {
  KeyV: () => bdTool('select'), KeyH: () => bdTool('hand'), KeyI: () => bdPick(),
  KeyS: () => bdTool('note'), KeyT: () => bdTool('text'), KeyL: () => bdTool('arr'), KeyF: () => bdTool('sec'), KeyP: () => bdTool('pen'), KeyM: () => bdTool('mark'), KeyK: () => bdTool('tape'), KeyE: () => bdTool('era'), KeyW: () => bdStpShow(!bdStpOn()), KeyR: () => bdTool('shp'), KeyC: () => bdTool('pick'),
  F5: () => bdShowStart(),
  Enter: () => { const p = bdLone(); if (bd.act) return; if (p) bdEdit(p); else bdCropStart(); },
  Delete: bdDelete, Backspace: bdDelete,
  BracketRight: () => bdOrder(true), BracketLeft: () => bdOrder(false),
};
const BD_CTRL = {   // Ctrl+V приходит событием paste (boardedit.js)
  KeyC: () => bdCopy(), KeyX: () => bdCopy(true), KeyD: bdDup, KeyG: bdGroup,
  BracketRight: () => bdOrder(true, true), BracketLeft: () => bdOrder(false, true),
};
const BD_CTRL_SHIFT = {KeyG: bdUngroup, KeyL: bdLock}, BD_SHIFT = {KeyH: () => bdFlip('fx'), KeyV: () => bdFlip('fy'), KeyR: () => bdRotate(), KeyG: () => bdMono()};
const BD_ARROWS = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]};
document.addEventListener('keydown', e => {
  if (tab !== 'board' || document.querySelector('.modal:not(.hide)') || tkTyping(e.target) || e.altKey) return;
  const ctrl = e.ctrlKey || e.metaKey, menu = !$('bdMenu').classList.contains('hide');
  let fn;
  if (bd.crop && !/^(Control|Shift|Meta)$/.test(e.key) && e.code !== 'Space') {   // Esc и Ctrl+Z — вернуть, Enter — готово, другие клавиши заканчивают обрезку и делают своё
    const back = e.key === 'Escape' || ctrl && e.code === 'KeyZ';
    bdCropEnd(back);
    if (back || e.key === 'Enter') { e.preventDefault(); return; }
  }
  if (ctrl && e.code === 'KeyO') fn = BD_MENU.open;
  else if (e.key === 'Escape' && (menu || bdHomeOn() && bdf.open)) fn = () => menu ? bdMenu(false) : bdHome(false);
  else if (bdHomeOn() || menu || bdf.moving) return;   // на экране досок и в меню клавиши поля не работают
  else if (ctrl && e.code === 'KeyS') fn = () => e.shiftKey || bdf.example ? bdSaveAs() : bdSave().then(ok => { if (ok && bdf.path) toast({id: 'bdok', type: 'ok', title: t('bd.saved'), text: esc(bdf.name), ttl: 2500}); });
  else if (ctrl && e.code === 'KeyF') fn = bdFindOpen;
  else if (e.key === 'Escape' && bdFindOn()) fn = bdFindClose;
  else if (e.key === 'Escape' && bdPensOn()) fn = () => bdPensShow(false);
  else if (e.key === 'Escape' && bdStpOn()) fn = () => bdStpShow(false);
  else if (e.key === 'Escape' && bdAlOn()) fn = () => bdAlignMenu(null);
  else if (e.key === 'Escape' && bdSlidesOn()) fn = bdSlidesOff;
  else if (ctrl && e.code === 'KeyZ') fn =e.shiftKey ? bdRedo : bdUndo;
  else if (ctrl && e.code === 'KeyY') fn = bdRedo;
  else if (ctrl && e.code === 'KeyA') fn = () => { if (!bd.act) bdSelect(bd.items.map(p => p.id)); };
  else if (ctrl && !e.shiftKey && BD_CTRL[e.code] && (bd.sel.size || e.code === 'KeyD')) fn = BD_CTRL[e.code];
  else if (ctrl && e.shiftKey && BD_CTRL_SHIFT[e.code]) fn = BD_CTRL_SHIFT[e.code];
  else if (ctrl) return;
  else if (BD_ARROWS[e.code] && bd.sel.size) fn = () => bdNudge(...BD_ARROWS[e.code].map(v => v * (e.shiftKey ? 10 : 1)));
  else if (e.code === 'Space') fn = () => { bdSpace = true; bdCursor(); };
  else if (e.shiftKey && e.code === 'Digit1') fn = () => bdFit();
  else if (e.key === 'Escape' && !bd.act && bd.tool !== 'select') fn = () => bdTool('select');
  else if (e.key === 'Escape' && (bd.act || bd.sel.size)) fn = () => bd.act ? bdActCancel() : bdSelect([]);
  else fn = (e.shiftKey ? BD_SHIFT : BD_KEYS)[e.code];
  if (!fn) return;
  e.preventDefault();
  if (e.repeat && (ctrl && /^Key[SOCXDGL]$/.test(e.code) || e.shiftKey && BD_SHIFT[e.code] || /^(KeyI|KeyW|Space|Enter)$/.test(e.code))) return;
  fn();
});
document.addEventListener('keyup', e => { if (e.code === 'Space' && bdSpace) { bdSpace = false; bdCursor(); } });
window.addEventListener('blur', () => { bdSpace = false; bdCursor(); });
