// ---------- вкладка «Доска»: модель и отмена ----------
// Предмет: {id, kind, x, y, w, h (место на поле)}, порядок в bd.items — порядок слоёв. У картинки (kind 'img') ещё path (файл в board-src,
// см. boardfile.go), pw, ph (её размер) и правки (boardpic.js). Стикер, текст и раздел — boardnote.js, стрелка — boardarrow.js, grp и lock — boardgroup.js.
// Файлы доски: boarddraw.js (рисование и подгрузка), boardsnap.js (магнит), boardnote.js (стикеры, текст, разделы), boardpic.js (правки картинки), boardarrow.js (стрелки), boardink.js (карандаш и фигуры), boardstamp.js (штампы), boardgroup.js (группы, закрепление), boardinput.js (мышь и клавиши), boardedit.js (слои, копии, буфер),
// boardbar.js (плашка над выбранным, цвет), boardpanel.js (панели и добавление файлов), boardfile.js (файл доски и список досок).
const bd = {
  items: [], sel: new Set(),   // sel — id выбранных
  undo: [], redo: [], nextId: 1,
  tool: 'select',              // 'select', 'hand' или что сейчас ставим: 'note', 'text', 'arr', 'sec', 'pen', 'mark', 'tape', 'shp', 'stamp'; 'era' — ластик
  act: null,                   // что сейчас делает мышь (boardinput.js)
};
const bds = {on: false};   // идёт презентация (boardshow.js)
const BD_UNDO = 100;
const bdIsImg = p => p.kind === 'img';
const bdSnap = () => ({items: bd.items.map(p => ({...p})), sel: [...bd.sel]});
// запомнить состояние до правки; snap — снятое заранее (перенос мышью)
function bdMark(snap = bdSnap()) {
  bd.undo.push(snap);
  if (bd.undo.length > BD_UNDO) bd.undo.shift();
  bd.redo = [];
  bdEdited();
}
function bdRestore(snap) {
  bd.items = snap.items.map(p => ({...p}));
  bd.sel = new Set(snap.sel);
  bdChanged();
}
function bdBack(from, to) {
  bdEditEnd();
  if (bd.act || !from.length) return;
  to.push(bdSnap());
  bdRestore(from.pop());
  bdEdited();
}
const bdUndo = () => bdBack(bd.undo, bd.redo), bdRedo = () => bdBack(bd.redo, bd.undo);
// предметы поменялись: лишние картинки из памяти, кнопки, поле
function bdChanged() { bdPicsSync(); bdPanels(); bdNameShow(); bdPaint(); }
// группа выбирается целиком; exact — ровно эти
function bdSelect(ids, exact) { bd.sel = new Set(ids); if (!exact) bd.sel = bdGrown(bd.sel); bdPanels(); bdPaint(); }
function bdRemove(ids) {
  if (!bd.items.some(p => ids.has(p.id) && !p.lock)) { say('warn', t('bd.lockedT'), t('bd.lockedD')); return; }
  bdMark();
  bd.items = bd.items.filter(p => !ids.has(p.id) || p.lock);
  bdGrpTidy();
  bd.sel = new Set();
  bdChanged();
}
function bdDelete() { if (!bd.act && bd.sel.size) bdRemove(bd.sel); }
function bdBox(list) {
  const b = {x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity};
  for (const q of list) { const p = bdAabb(q); b.x0 = Math.min(b.x0, p.x); b.y0 = Math.min(b.y0, p.y); b.x1 = Math.max(b.x1, p.x + p.w); b.y1 = Math.max(b.y1, p.y + p.h); }
  return b;
}
const bdCross = (p, b) => { const r = bdAabb(p); return r.x < b.x1 && r.y < b.y1 && r.x + r.w > b.x0 && r.y + r.h > b.y0; };

const BD_ROW = 480, BD_GAP = 24;
// ровные ряды от точки (0, 0) не шире wide, порядок списка сохраняется
function bdRows(list, wide = Math.sqrt(list.reduce((a, p) => a + (p.w + BD_GAP) * (p.h + BD_GAP), 0) * 1.6)) {
  let cx = 0, cy = 0, row = 0;
  for (const p of list) {
    if (cx > 0 && cx + p.w > wide) { cx = 0; cy += row + BD_GAP; row = 0; }
    p.x = cx; p.y = cy;
    cx += p.w + BD_GAP; row = Math.max(row, p.h);
  }
}
// левый верхний угол свободного места w × h, ближайшего к тому, чтобы встать серединой в точку (x, y), среди предметов among. Раздел или закреплённая подложка вокруг этой точки не мешают: кладём на них
function bdSpot(w, h, x, y, among = bd.items) {
  const X = x - w / 2, Y = y - h / 2, G = BD_GAP, far = (a, b) => Math.hypot(a - X, b - Y), xs = [X], ys = [Y];
  const all = among.filter(p => !bdIsArr(p) && !((bdIsSec(p) || p.lock) && p.w > w && p.h > h && x > p.x && y > p.y && x < p.x + p.w && y < p.y + p.h));
  const near = all.map(bdAabb).map(p => [far(p.x + (p.w - w) / 2, p.y + (p.h - h) / 2), p]).sort((a, b) => a[0] - b[0]).slice(0, 60);
  for (const [, p] of near) { xs.push(p.x + p.w + G, p.x - G - w); ys.push(p.y + p.h + G, p.y - G - h); }
  const at = xs.flatMap(a => ys.map(b => [a, b])).sort((p, q) => far(...p) - far(...q)), g = G - .01;
  return at.find(([a, b]) => { const r = {x0: a - g, y0: b - g, x1: a + w + g, y1: b + h + g}; return !all.some(p => bdCross(p, r)); })
    || [bdBox(all).x1 + G * 2, Y];
}
// новые картинки ровными рядами вокруг точки (x, y). Мелкие не растягиваем. free — не ложиться на то, что уже есть
function bdPlace(pics, x, y, free) {
  const list = pics.map(p => {
    const k = Math.min(1, BD_ROW / p.h, BD_ROW * 2 / p.w);
    return {kind: 'img', path: p.path, pw: p.w, ph: p.h, x: 0, y: 0, w: p.w * k, h: p.h * k};
  });
  bdRows(list);
  const b = bdBox(list), [dx, dy] = free ? bdSpot(b.x1, b.y1, x, y) : [x - b.x1 / 2, y - b.y1 / 2];
  for (const p of list) { p.x += dx; p.y += dy; }
  bdMark();
  bdPut(list);
  bdChanged();
  return list;
}
