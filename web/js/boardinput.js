// ---------- вкладка «Доска»: мышь и клавиши ----------
// bd.act: {k: 'pan'} — двигаем поле, 'move' — предметы, 'size' — тянем за угол, 'band' — рамка выбора
let bdSpace = false;
const bdCv = bdv.cv;
const bdXY = e => { const r = bdCv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
const bdWorld = (px, py) => [bdv.x + px / bdv.z, bdv.y + py / bdv.z];
const bdHit = (x, y) => bd.items.findLast(p => x >= p.x && y >= p.y && x <= p.x + p.w && y <= p.y + p.h);
// рамка с углами вокруг выбранного; нет её, пока предмет на экране слишком мелкий
function bdGrips() {
  if (!bd.sel.size || bd.tool !== 'select' || bd.act && bd.act.k !== 'size' && bd.act.k !== 'pan') return null;
  const b = bdBox(bd.items.filter(p => bd.sel.has(p.id)));
  return Math.max(b.x1 - b.x0, b.y1 - b.y0) * bdv.z < 20 ? null : b;
}
const bdCorners = b => [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]];
// угол под курсором: 0…3 по кругу от левого верхнего, -1 — мимо
function bdGripAt(px, py) {
  const g = bdSpace ? null : bdGrips();
  return g ? bdCorners(g).findIndex(([x, y]) => Math.abs((x - bdv.x) * bdv.z - px) < 8 && Math.abs((y - bdv.y) * bdv.z - py) < 8) : -1;
}
const bdGripCursor = n => { bdCv.style.cursor = n < 0 ? '' : n % 2 ? 'nesw-resize' : 'nwse-resize'; };
// выбранные до начала движения: id → прежнее место
const bdFrom = () => new Map(bd.items.filter(p => bd.sel.has(p.id)).map(p => [p.id, {...p}]));
function bdCursor() {
  if (bd.act?.k !== 'size') bdCv.style.cursor = '';
  bdCv.classList.toggle('hand', bdSpace || bd.tool === 'hand');
  bdCv.classList.toggle('grab', bd.act?.k === 'pan');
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
  if (e.button === 1 || bdSpace || bd.tool === 'hand') { bd.act = {k: 'pan', px, py}; bdCursor(); return; }
  const n = bdGripAt(px, py);
  if (n >= 0) {
    const b = bdGrips(), at = bdCorners(b), [cx, cy] = at[n], [ax, ay] = at[(n + 2) % 4], from = bdFrom(), all = [...from.values()];
    bd.act = {k: 'size', px, py, on: false, snap: bdSnap(), from, ax, ay, sx: Math.sign(cx - ax), sy: Math.sign(cy - ay), w: b.x1 - b.x0, h: b.y1 - b.y0,
      ox: x - cx, oy: y - cy,   // взяли чуть мимо угла: он не должен прыгнуть
      min: Math.min(1, 8 / Math.min(...all.map(p => Math.max(p.w, p.h)))), max: Math.max(1, 1e5 / Math.max(b.x1 - b.x0, b.y1 - b.y0))};
    bdGripCursor(n);
    return;
  }
  const p = bdHit(x, y);
  if (!p) {
    const was = e.shiftKey ? [...bd.sel] : [];
    if (!e.shiftKey) bdSelect([]);
    bd.act = {k: 'band', x, y, px, py, was, on: false};
    return;
  }
  const had = bd.sel.has(p.id);
  if (!had) bdSelect(e.shiftKey ? [...bd.sel, p.id] : [p.id]);
  bd.act = {k: 'move', id: p.id, had, x, y, px, py, on: false, snap: bdSnap(), alt: e.altKey};
});
// перенос: Alt оставляет прежние на месте и двигает копии, Ctrl отключает магнит
function bdMoveTo(a, x, y, free) {
  if (!a.from) {
    if (a.alt && bdRoom(bd.sel.size)) bdPut(bdPicked().map(p => ({...p})));
    a.from = bdFrom(); a.box = bdBox([...a.from.values()]);
  }
  let dx = x - a.x, dy = y - a.y;
  const at = () => ({x0: a.box.x0 + dx, y0: a.box.y0 + dy, x1: a.box.x1 + dx, y1: a.box.y1 + dy});
  bdv.guides = null;
  if (!free) {
    const list = bdSnapTo(), [sx, sy] = bdSnapMove(at(), list);
    dx += sx; dy += sy;
    bdv.guides = bdGuides(at(), list);
  }
  for (const p of bd.items) { const f = a.from.get(p.id); if (f) { p.x = f.x + dx; p.y = f.y + dy; } }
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
  }
}
bdCv.addEventListener('pointermove', e => {
  const a = bd.act, [px, py] = bdXY(e), [x, y] = bdWorld(px, py);
  if (!a) { bdGripCursor(bdGripAt(px, py)); return; }
  if (a.k === 'pan') {
    bdv.x -= (px - a.px) / bdv.z; bdv.y -= (py - a.py) / bdv.z;
    a.px = px; a.py = py;
    bdTouch();
    return;
  }
  if (!a.on && Math.hypot(px - a.px, py - a.py) < 4) return;   // дрогнула рука при щелчке
  a.on = true;
  bdv.mot = performance.now();
  if (a.k !== 'band') {
    (a.k === 'move' ? bdMoveTo : bdSizeTo)(a, x, y, e.ctrlKey || e.metaKey);
    bdPaint();
  } else {
    const b = {x0: Math.min(x, a.x), y0: Math.min(y, a.y), x1: Math.max(x, a.x), y1: Math.max(y, a.y)};
    bdSelect([...a.was, ...bd.items.filter(p => bdCross(p, b)).map(p => p.id)]);
    bdBand([(a.x - bdv.x) * bdv.z, (a.y - bdv.y) * bdv.z], [px, py]);
  }
});
bdCv.addEventListener('pointerup', e => {
  const a = bd.act;
  if (!a) return;
  bd.act = null; bdv.guides = null;
  bdBand(null); bdCursor();
  if (a.k === 'move' || a.k === 'size') {
    if (a.on) { bdMark(a.snap); bdPanels(); }
    else if (a.had) bdSelect(e.shiftKey ? [...bd.sel].filter(id => id !== a.id) : [a.id]);   // щелчок по уже выбранной
  }
  bdPaint();
});
// Esc, уход с вкладки, перехват мыши системой: всё как было до нажатия
function bdActCancel() {
  const a = bd.act;
  if (!a) return;
  bd.act = null; bdv.guides = null;
  bdBand(null); bdCursor();
  if ((a.k === 'move' || a.k === 'size') && a.on) bdRestore(a.snap);
  else if (a.k === 'band') bdSelect(a.was);
}
bdCv.addEventListener('pointercancel', bdActCancel);
bdCv.addEventListener('dblclick', e => {
  if (e.button || e.shiftKey || bdSpace || bd.act || bd.tool !== 'select') return;
  const p = bdHit(...bdWorld(...bdXY(e)));
  if (p && bdIsImg(p)) bdLook(p);
});
bdCv.addEventListener('wheel', e => {
  e.preventDefault();   // и Ctrl + колесо: иначе масштабируется вся страница
  const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 300 : 1, [px, py] = bdXY(e);
  if (e.shiftKey && !e.ctrlKey) { bdv.x += (e.deltaY || e.deltaX) * unit / bdv.z; bdTouch(); return; }
  const d = Math.max(-300, Math.min(300, e.deltaY * unit));
  bdZoomTo(bdv.z * Math.exp(-d * (e.ctrlKey && Math.abs(d) < 50 ? .01 : .0015)), px, py);   // щипок на тачпаде шлёт мелкие шаги с Ctrl
}, {passive: false});

function bdTool(k) { bd.tool = k; bdCursor(); bdPanels(); }
const BD_KEYS = {
  KeyV: () => bdTool('select'), KeyH: () => bdTool('hand'), KeyI: () => bdPick(),
  Delete: bdDelete, Backspace: bdDelete,
  BracketRight: () => bdOrder(true), BracketLeft: () => bdOrder(false),
};
const BD_CTRL = {   // Ctrl+V приходит событием paste (boardedit.js)
  KeyC: () => bdCopy(), KeyX: () => bdCopy(true), KeyD: bdDup,
  BracketRight: () => bdOrder(true, true), BracketLeft: () => bdOrder(false, true),
};
const BD_ARROWS = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]};
document.addEventListener('keydown', e => {
  if (tab !== 'board' || document.querySelector('.modal:not(.hide)') || tkTyping(e.target) || e.altKey) return;
  const ctrl = e.ctrlKey || e.metaKey, menu = !$('bdMenu').classList.contains('hide');
  let fn;
  if (ctrl && e.code === 'KeyO') fn = BD_MENU.open;
  else if (e.key === 'Escape' && (menu || bdHomeOn() && bdf.open)) fn = () => menu ? bdMenu(false) : bdHome(false);
  else if (bdHomeOn() || menu || bdf.moving) return;   // на экране досок и в меню клавиши поля не работают
  else if (ctrl && e.code === 'KeyS') fn = () => e.shiftKey ? bdSaveAs() : bdSave().then(ok => { if (ok && bdf.path) toast({id: 'bdok', type: 'ok', title: t('bd.saved'), text: esc(bdf.name), ttl: 2500}); });
  else if (ctrl && e.code === 'KeyZ') fn = e.shiftKey ? bdRedo : bdUndo;
  else if (ctrl && e.code === 'KeyY') fn = bdRedo;
  else if (ctrl && e.code === 'KeyA') fn = () => { if (!bd.act) bdSelect(bd.items.map(p => p.id)); };
  else if (ctrl && !e.shiftKey && BD_CTRL[e.code] && (bd.sel.size || e.code === 'KeyD')) fn = BD_CTRL[e.code];
  else if (ctrl) return;
  else if (BD_ARROWS[e.code] && bd.sel.size) fn = () => bdNudge(...BD_ARROWS[e.code].map(v => v * (e.shiftKey ? 10 : 1)));
  else if (e.code === 'Space') fn = () => { bdSpace = true; bdCursor(); };
  else if (e.shiftKey && e.code === 'Digit1') fn = () => bdFit();
  else if (e.key === 'Escape' && (bd.act || bd.sel.size)) fn = () => bd.act ? bdActCancel() : bdSelect([]);
  else if (!e.shiftKey) fn = BD_KEYS[e.code];
  if (!fn) return;
  e.preventDefault();
  if (e.repeat && (ctrl && /^Key[SOCXD]$/.test(e.code) || e.code === 'KeyI' || e.code === 'Space')) return;
  fn();
});
document.addEventListener('keyup', e => { if (e.code === 'Space' && bdSpace) { bdSpace = false; bdCursor(); } });
window.addEventListener('blur', () => { bdSpace = false; bdCursor(); });
