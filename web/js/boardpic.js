// ---------- вкладка «Доска»: правки картинки ----------
// Файл картинки не меняется, правки лежат в предмете: crop — видимая часть [x, y, ширина, высота] в долях оригинала, fx, fy — отражена
// по горизонтали и вертикали, rot — повёрнута на столько четвертей по часовой (после отражения), bw — чёрно-белая, op — непрозрачность
// (0 — полная). crop не правим на месте, а заменяем целиком: массив общий с отменой.
bd.crop = null;   // идёт обрезка: {p, snap — как было до неё}
const BD_WHOLE = [0, 0, 1, 1];
const bdCropOf = p => p.crop || BD_WHOLE;
const bdPicEdited = p => !!(p.crop || p.fx || p.fy || p.rot || p.bw || p.op);
const bdRot = p => p.rot || 0;
// прямоугольник картинки «в себе», до поворота: середина та же. Рисуем и считаем в нём, а холст поворачиваем (bdTurn)
const bdOwn = p => bdRot(p) & 1 ? {...p, x: p.x + (p.w - p.h) / 2, y: p.y + (p.h - p.w) / 2, w: p.h, h: p.w} : p;
function bdTurn(g, p) {
  const x = p.x + p.w / 2, y = p.y + p.h / 2;
  g.translate(x, y); g.rotate(bdRot(p) * Math.PI / 2); g.translate(-x, -y);
}
// обрезка в долях оригинала → как её видно на поле (отражение, потом поворот) и обратно
function bdCropScr([x, y, w, h], p) {
  if (p.fx) x = 1 - x - w;
  if (p.fy) y = 1 - y - h;
  for (let i = 0; i < bdRot(p); i++) [x, y, w, h] = [1 - y - h, x, h, w];
  return [x, y, w, h];
}
function bdCropOrig([x, y, w, h], p) {
  for (let i = 0; i < bdRot(p); i++) [x, y, w, h] = [y, 1 - x - w, h, w];
  if (p.fx) x = 1 - x - w;
  if (p.fy) y = 1 - y - h;
  return [x, y, w, h];
}
// где на поле лежала бы картинка целиком; shown — как её видно, иначе как до отражения (p тогда — bdOwn)
function bdFullOf(p, shown) {
  const [x, y, w, h] = shown ? bdCropScr(bdCropOf(p), p) : bdCropOf(p), W = p.w / w, H = p.h / h;
  return {x: p.x - x * W, y: p.y - y * H, w: W, h: H};
}
const bdDens = p => p.pw * bdCropOf(p)[2] / (bdRot(p) & 1 ? p.h : p.w);   // точек оригинала в единице поля

// ----- рисование -----
// ч/б готовится один раз на копию, а не фильтром в каждом кадре
function bdGrayOf(b) {
  const c = new OffscreenCanvas(b.width, b.height), g = c.getContext('2d');
  g.filter = 'grayscale(1)'; g.drawImage(b, 0, 0); b.close();
  return c.transferToImageBitmap();
}
// копия b картинки p с обрезкой, отражением и прозрачностью; ч/б в ней уже есть
function bdPicTo(g, b, p) { bdTurned(g, p, () => bdPicFlat(g, b, p)); }
function bdPicFlat(g, b, p) {
  const [x, y, w, h] = bdCropOf(p), W = b.width, H = b.height;
  g.save();
  if (p.op) g.globalAlpha *= p.op;
  if (p.rot) bdTurn(g, p);
  const q = bdOwn(p);
  if (q.fx || q.fy) { g.translate(q.fx ? q.x * 2 + q.w : 0, q.fy ? q.y * 2 + q.h : 0); g.scale(q.fx ? -1 : 1, q.fy ? -1 : 1); }
  g.drawImage(b, x * W, y * H, w * W, h * H, q.x, q.y, q.w, q.h);
  g.restore();
}

// ----- отражение, поворот, ч/б, прозрачность: у всех выбранных картинок -----
const bdPics = () => bdPicked().filter(p => bdIsImg(p) && !p.lock);
function bdFlip(k) {
  const list = bdPics();
  if (bd.act || !list.length) return;
  bdMark();
  for (const p of list) { const own = bdRot(p) & 1 ? (k === 'fx' ? 'fy' : 'fx') : k; p[own] = !p[own]; }   // отражаем так, как видно: у лежащей на боку оси поменялись
  bdPanels(); bdPaint();
}
// на четверть по часовой, вокруг своей середины
function bdRotate() {
  const list = bdPics();
  if (bd.act || !list.length) return;
  bdMark();
  for (const p of list) {
    Object.assign(p, {x: p.x + (p.w - p.h) / 2, y: p.y + (p.h - p.w) / 2, w: p.h, h: p.w});
    p.rot = (bdRot(p) + 1) % 4;
  }
  bdSort(); bdPanels(); bdPaint();
}
function bdGray() {
  const list = bdPics(), on = !list.every(p => p.bw);
  if (bd.act || !list.length) return;
  bdMark();
  for (const p of list) p.bw = on;
  bdChanged();
}
let bdOpTop = null;   // отмена, в которую идёт движение ползунка
function bdSetOp(v) {
  const list = bdPics();
  if (bd.act || !list.length) return;
  if (!bdOpTop || bd.undo.at(-1) !== bdOpTop) { bdMark(); bdOpTop = bd.undo.at(-1); } else bdEdited();
  for (const p of list) p.op = v >= 100 ? 0 : v / 100;
  bdPanels(); bdPaint();
}
// убрать все правки: картинка снова целая, на том же месте
function bdPicReset() {
  const list = bdPics().filter(bdPicEdited);
  if (bd.act || !list.length) return;
  bdMark();
  for (const p of list) {
    const was = {...p}, {x, y, w, h} = bdOwn({...bdFullOf(p, true), rot: p.rot});   // целая и снова прямо, на той же середине
    Object.assign(p, {x, y, w, h, crop: undefined, fx: false, fy: false, rot: 0, bw: false, op: 0});
    bdRepin(p, was);
  }
  bdChanged();
}
const bdOpEl = $('bdOp'), bdOpIn = bdOpEl.querySelector('input');
const bdOpText = () => { bdOpEl.querySelector('b').textContent = bdOpIn.value + '%'; };
function bdOpShow(on) {
  bdOpEl.classList.toggle('hide', !on);
  bdOpTop = null;
  const p = on && bdPics()[0], b = $('bdBar').querySelector('[data-do=op]');
  if (!p || !b) { bdOpEl.classList.add('hide'); return; }
  bdOpIn.value = Math.round((p.op || 1) * 100);
  bdOpText();
  bdPopAt(bdOpEl, b.getBoundingClientRect());
}
const bdOpOn = () => !bdOpEl.classList.contains('hide');
bdOpIn.addEventListener('input', () => { bdOpText(); bdSetOp(+bdOpIn.value); });
bdOpIn.addEventListener('change', () => { bdOpTop = null; bdOpIn.blur(); });   // стрелки снова двигают предмет, а не ползунок
document.addEventListener('pointerdown', e => { if (bdOpOn() && !e.target.closest('#bdOp,[data-do=op]')) bdOpShow(false); }, true);
window.addEventListener('resize', () => bdOpShow(false));

// ----- обрезка на месте: рамка стоит на картинке, вокруг видна убранная часть. Вся обрезка — одна отмена -----
const BD_SX = [-1, 1, 1, -1, 0, 1, 0, -1], BD_SY = [-1, -1, 1, 1, -1, 0, 1, 0];   // стороны углов и краёв по номерам bdGripAt
const bdOne = () => bd.sel.size === 1 ? bdPicked()[0] : null;
function bdCropStart(p = bdOne()) {
  bdEditEnd();
  if (!p || bd.act || p.lock || !bdIsImg(p)) return;
  bdSelect([p.id], true);
  bd.crop = {p, snap: bdSnap()};
  bdPanels(); bdPaint();
}
// зовёт bdEditEnd; back — вернуть как было
function bdCropEnd(back) {
  const C = bd.crop;
  if (!C) return;
  bd.crop = null;
  if (bd.act?.k === 'crop') bd.act = null;
  if (back) { bdRestore(C.snap); return; }
  const was = bdCropOf(C.snap.items.find(q => q.id === C.p.id));
  if (bdCropOf(C.p).some((v, i) => Math.abs(v - was[i]) > 1e-6)) bdMark(C.snap); else { bdRestore(C.snap); return; }
  bdChanged();
}
// F — картинка целиком на поле, рамка (x0, y0, x1, y1) внутри неё
function bdCropPut(p, F, x0, y0, x1, y1) {
  let x = (x0 - F.x) / F.w, y = (y0 - F.y) / F.h, w = (x1 - x0) / F.w, h = (y1 - y0) / F.h;
  if (w > .9999 && h > .9999) { Object.assign(p, F); p.crop = undefined; return; }
  [x, y, w, h] = bdCropOrig([x, y, w, h], p);
  x = Math.max(0, x); y = Math.max(0, y); w = Math.min(w, 1 - x); h = Math.min(h, 1 - y);
  Object.assign(p, {crop: [x, y, w, h], x: x0, y: y0, w: x1 - x0, h: y1 - y0});
}
function bdCropWhole() {
  const p = bd.crop?.p;
  if (!p) return;
  const F = bdFullOf(p, true), was = {...p};
  bdCropPut(p, F, F.x, F.y, F.x + F.w, F.y + F.h);
  bdRepin(p, was);
  bdPaint();
}
// мышь: край или угол рамки, внутри рамки двигается сама картинка, мимо — готово
function bdCropDown(px, py, x, y) {
  const p = bd.crop.p, n = bdGripAt(px, py);
  [x, y] = bdLocal(p, x, y);
  if (n < 0 && !bdInRect(p, x, y)) { bdEditEnd(); return; }
  bd.act = {k: 'crop', p, n, x, y, px, py, on: false, F: bdFullOf(p, true), r: {...p}};
}
function bdCropTo(a, x, y) {
  [x, y] = bdLocal(a.r, x, y);
  bdCropBy(a, x, y);
  bdRepin(a.p, a.r);
}
function bdCropBy(a, x, y) {
  const {p, F, r, n} = a, dx = x - a.x, dy = y - a.y, lim = (v, lo, hi) => Math.max(lo, Math.min(hi, v)), x1 = r.x + r.w, y1 = r.y + r.h;
  if (n < 0) { bdCropPut(p, {...F, x: lim(F.x + dx, x1 - F.w, r.x), y: lim(F.y + dy, y1 - F.h, r.y)}, r.x, r.y, x1, y1); return; }
  const mw = Math.min(r.w, Math.max(F.w * .01, 12 / bdv.z)), mh = Math.min(r.h, Math.max(F.h * .01, 12 / bdv.z)), sx = BD_SX[n], sy = BD_SY[n];   // меньше рамку не сжать
  bdCropPut(p, F, sx < 0 ? lim(r.x + dx, F.x, x1 - mw) : r.x, sy < 0 ? lim(r.y + dy, F.y, y1 - mh) : r.y,
    sx > 0 ? lim(x1 + dx, r.x + mw, F.x + F.w) : x1, sy > 0 ? lim(y1 + dy, r.y + mh, F.y + F.h) : y1);
}
function bdDrawCrop() {
  const cx = bdv.cx, p = bd.crop.p, F = bdFullOf(p, true), u = 1 / bdv.z, b = bdBest(bdPic(p), bdWant(p));
  cx.fillStyle = bdv.col.bg;
  cx.globalAlpha = .6; cx.fillRect(bdv.x, bdv.y, bdv.W * u, bdv.H * u);
  bdTurned(cx, p, () => {
    cx.globalAlpha = .4; if (b) bdPicFlat(cx, b, {...p, ...F, crop: undefined, op: 0});
    cx.globalAlpha = 1; cx.fillStyle = bdv.col.bg; cx.fillRect(p.x, p.y, p.w, p.h);
  });
  bdDrawImg(cx, {...p, op: 0});   // поворачивает себя сам: плитки ставят холсту своё преобразование
  bdTurned(cx, p, () => bdCropFrame(cx, p, u));
}
function bdCropFrame(cx, p, u) {
  cx.strokeStyle = 'rgba(255,255,255,.35)'; cx.lineWidth = u;   // трети
  cx.beginPath();
  for (const i of [1, 2]) { cx.moveTo(p.x + p.w * i / 3, p.y); cx.lineTo(p.x + p.w * i / 3, p.y + p.h); cx.moveTo(p.x, p.y + p.h * i / 3); cx.lineTo(p.x + p.w, p.y + p.h * i / 3); }
  cx.stroke();
  cx.strokeStyle = bdv.col.sel; cx.lineWidth = 1.5 * u; cx.strokeRect(p.x, p.y, p.w, p.h);
  const L = Math.min(18 * u, p.w / 3), M = Math.min(18 * u, p.h / 3);
  cx.beginPath();
  bdCorners(bdRect(p)).forEach(([x, y], i) => { cx.moveTo(x - BD_SX[i] * L, y); cx.lineTo(x, y); cx.lineTo(x, y - BD_SY[i] * M); });
  for (const y of [p.y, p.y + p.h]) { cx.moveTo(p.x + p.w / 2 - L / 2, y); cx.lineTo(p.x + p.w / 2 + L / 2, y); }
  for (const x of [p.x, p.x + p.w]) { cx.moveTo(x, p.y + p.h / 2 - M / 2); cx.lineTo(x, p.y + p.h / 2 + M / 2); }
  cx.lineWidth = 6 * u; cx.strokeStyle = 'rgba(0,0,0,.45)'; cx.stroke();
  cx.lineWidth = 3.5 * u; cx.strokeStyle = '#fff'; cx.stroke();
}
// нажали на другую панель: обрезка закончена. Мышь на поле разбирает bdCropDown
document.addEventListener('pointerdown', e => { if (bd.crop && e.target !== bdv.cv && !e.target.closest('#bdBar,#bdZoom,#bdDock')) bdEditEnd(); }, true);
