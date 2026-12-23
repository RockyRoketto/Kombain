// ---------- вкладка «Доска»: модель и отмена ----------
// Предмет: {id, kind: 'img', path (картинка в board-src, см. boardfile.go), pw, ph (её размер), x, y, w, h (место на поле)}. Порядок в bd.items — порядок слоёв.
// Файлы доски: boarddraw.js (рисование и подгрузка), boardinput.js (мышь и клавиши), boardpanel.js (панели и добавление файлов), boardfile.js (файл доски и список досок).
const bd = {
  items: [], sel: new Set(),   // sel — id выбранных
  undo: [], redo: [], nextId: 1,
  tool: 'select',              // 'select' или 'hand'
  act: null,                   // что сейчас делает мышь (boardinput.js)
};
const BD_UNDO = 100;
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
  if (bd.act || !from.length) return;
  to.push(bdSnap());
  bdRestore(from.pop());
  bdEdited();
}
const bdUndo = () => bdBack(bd.undo, bd.redo), bdRedo = () => bdBack(bd.redo, bd.undo);
// предметы поменялись: лишние картинки из памяти, кнопки, поле
function bdChanged() { bdPicsSync(); bdPanels(); bdNameShow(); bdPaint(); }
function bdSelect(ids) { bd.sel = new Set(ids); bdPanels(); bdPaint(); }
function bdDelete() {
  if (bd.act || !bd.sel.size) return;
  bdMark();
  bd.items = bd.items.filter(p => !bd.sel.has(p.id));
  bd.sel = new Set();
  bdChanged();
}
function bdBox(list) {
  const b = {x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity};
  for (const p of list) { b.x0 = Math.min(b.x0, p.x); b.y0 = Math.min(b.y0, p.y); b.x1 = Math.max(b.x1, p.x + p.w); b.y1 = Math.max(b.y1, p.y + p.h); }
  return b;
}
const bdCross = (p, b) => p.x < b.x1 && p.y < b.y1 && p.x + p.w > b.x0 && p.y + p.h > b.y0;

// новые картинки ровными рядами вокруг точки (x, y). Мелкие не растягиваем. free — не ложиться на то, что уже есть
const BD_ROW = 480, BD_GAP = 24;
function bdPlace(pics, x, y, free) {
  const list = pics.map(p => {
    const k = Math.min(1, BD_ROW / p.h, BD_ROW * 2 / p.w);
    return {id: bd.nextId++, kind: 'img', path: p.path, pw: p.w, ph: p.h, x: 0, y: 0, w: p.w * k, h: p.h * k};
  });
  const area = list.reduce((a, p) => a + (p.w + BD_GAP) * (p.h + BD_GAP), 0), wide = Math.sqrt(area * 1.6);
  let cx = 0, cy = 0, row = 0;
  for (const p of list) {
    if (cx > 0 && cx + p.w > wide) { cx = 0; cy += row + BD_GAP; row = 0; }
    p.x = cx; p.y = cy;
    cx += p.w + BD_GAP; row = Math.max(row, p.h);
  }
  const b = bdBox(list);
  let dx = x - (b.x0 + b.x1) / 2;
  const dy = y - (b.y0 + b.y1) / 2;
  const at = {x0: b.x0 + dx, y0: b.y0 + dy, x1: b.x1 + dx, y1: b.y1 + dy};
  if (free && bd.items.some(p => bdCross(p, at))) dx = bdBox(bd.items).x1 + BD_GAP * 2 - b.x0;   // занято: справа от всего
  for (const p of list) { p.x += dx; p.y += dy; }
  bdMark();
  bd.items.push(...list);
  bd.sel = new Set(list.map(p => p.id));
  bdChanged();
  return list;
}
