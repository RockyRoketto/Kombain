// ---------- вкладка «Доска»: мышь и клавиши ----------
// bd.act: {k: 'pan'} — двигаем поле, 'move' — предметы, 'band' — рамка выбора
let bdSpace = false;
const bdCv = bdv.cv;
const bdXY = e => { const r = bdCv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
const bdWorld = (px, py) => [bdv.x + px / bdv.z, bdv.y + py / bdv.z];
const bdHit = (x, y) => bd.items.findLast(p => x >= p.x && y >= p.y && x <= p.x + p.w && y <= p.y + p.h);
function bdCursor() {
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
bdCv.addEventListener('contextmenu', e => e.preventDefault());
bdCv.addEventListener('pointerdown', e => {
  if (bd.act || e.button > 1) return;
  const [px, py] = bdXY(e), [x, y] = bdWorld(px, py);
  bdCv.setPointerCapture(e.pointerId);
  if (e.button === 1 || bdSpace || bd.tool === 'hand') { bd.act = {k: 'pan', px, py}; bdCursor(); return; }
  const p = bdHit(x, y);
  if (!p) {
    const was = e.shiftKey ? [...bd.sel] : [];
    if (!e.shiftKey) bdSelect([]);
    bd.act = {k: 'band', x, y, px, py, was, on: false};
    return;
  }
  const had = bd.sel.has(p.id);
  if (!had) bdSelect(e.shiftKey ? [...bd.sel, p.id] : [p.id]);
  bd.act = {k: 'move', id: p.id, had, x, y, px, py, on: false, snap: bdSnap()};
});
bdCv.addEventListener('pointermove', e => {
  const a = bd.act;
  if (!a) return;
  const [px, py] = bdXY(e), [x, y] = bdWorld(px, py);
  if (a.k === 'pan') {
    bdv.x -= (px - a.px) / bdv.z; bdv.y -= (py - a.py) / bdv.z;
    a.px = px; a.py = py;
    bdTouch();
    return;
  }
  if (!a.on && Math.hypot(px - a.px, py - a.py) < 4) return;   // дрогнула рука при щелчке
  a.on = true;
  bdv.mot = performance.now();
  if (a.k === 'move') {
    const from = a.snap.items;
    bd.items.forEach((p, i) => { if (bd.sel.has(p.id)) { p.x = from[i].x + x - a.x; p.y = from[i].y + y - a.y; } });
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
  bd.act = null;
  bdBand(null); bdCursor();
  if (a.k === 'move') {
    if (a.on) { bdMark(a.snap); bdPanels(); }
    else if (a.had) bdSelect(e.shiftKey ? [...bd.sel].filter(id => id !== a.id) : [a.id]);   // щелчок по уже выбранной
  }
  bdPaint();
});
// Esc, уход с вкладки, перехват мыши системой: всё как было до нажатия
function bdActCancel() {
  const a = bd.act;
  if (!a) return;
  bd.act = null;
  bdBand(null); bdCursor();
  if (a.k === 'move' && a.on) bdRestore(a.snap);
  else if (a.k === 'band') bdSelect(a.was);
}
bdCv.addEventListener('pointercancel', bdActCancel);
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
};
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
  else if (ctrl) return;
  else if (e.code === 'Space') fn = () => { bdSpace = true; bdCursor(); };
  else if (e.shiftKey && e.code === 'Digit1') fn = () => bdFit();
  else if (e.key === 'Escape' && (bd.act || bd.sel.size)) fn = () => bd.act ? bdActCancel() : bdSelect([]);
  else if (!e.shiftKey) fn = BD_KEYS[e.code];
  if (!fn) return;
  e.preventDefault();
  if (e.repeat && (ctrl && (e.code === 'KeyS' || e.code === 'KeyO') || e.code === 'KeyI' || e.code === 'Space')) return;
  fn();
});
document.addEventListener('keyup', e => { if (e.code === 'Space' && bdSpace) { bdSpace = false; bdCursor(); } });
window.addEventListener('blur', () => { bdSpace = false; bdCursor(); });
