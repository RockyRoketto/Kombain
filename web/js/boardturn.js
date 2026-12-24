// ---------- вкладка «Доска»: свободный поворот ----------
// turn — поворот предмета вокруг своей середины в градусах по часовой (−180…180, 0 или пусто — прямо); x, y, w, h — прямоугольник
// до поворота. Разделы и стрелки не крутятся: у раздела это слайд, стрелку направляют концами. Поворот картинки на четверти (rot,
// boardpic.js) — отдельно, он внутри этого.
const bdCanTurn = p => !bdIsSec(p) && !bdIsArr(p);
const bdDeg = a => { a = ((a % 360) + 360) % 360; return a > 180 ? a - 360 : a; };
// точку (x, y) вокруг (cx, cy) на a градусов по часовой
function bdSpin(x, y, cx, cy, a) {
  const r = a * Math.PI / 180, c = Math.cos(r), s = Math.sin(r), dx = x - cx, dy = y - cy;
  return [cx + dx * c - dy * s, cy + dx * s + dy * c];
}
// точка поля в координатах предмета: будто он стоит прямо
const bdLocal = (p, x, y) => p.turn ? bdSpin(x, y, p.x + p.w / 2, p.y + p.h / 2, -p.turn) : [x, y];
// прямоугольник, в котором предмет лежит на поле
function bdAabb(p) {
  if (!p.turn) return p;
  const r = p.turn * Math.PI / 180, c = Math.abs(Math.cos(r)), s = Math.abs(Math.sin(r)), w = p.w * c + p.h * s, h = p.w * s + p.h * c;
  return {x: p.x + (p.w - w) / 2, y: p.y + (p.h - h) / 2, w, h};
}
// draw рисует предмет прямо, а холст повёрнут вместе с ним
function bdTurned(g, p, draw) {
  if (!p.turn) { draw(); return; }
  const x = p.x + p.w / 2, y = p.y + p.h / 2;
  g.save(); g.translate(x, y); g.rotate(p.turn * Math.PI / 180); g.translate(-x, -y);
  draw();
  g.restore();
}
// размер посчитали в координатах повёрнутого предмета was: ставим так, чтобы на поле неподвижные точки остались на месте
function bdRepin(p, was) {
  if (!p.turn) return;
  const [nx, ny] = bdSpin(p.x + p.w / 2, p.y + p.h / 2, was.x + was.w / 2, was.y + was.h / 2, p.turn);
  p.x = nx - p.w / 2; p.y = ny - p.h / 2;
}
// один выбранный повёрнутый предмет: рамка и углы повёрнуты вместе с ним
const bdTiltedOne = () => { const p = bd.sel.size === 1 ? bdPicked()[0] : null; return p?.turn ? p : null; };

// ----- ручка поворота над рамкой выбранного -----
const BD_KNOB = 26;   // от рамки, точки экрана
// {x, y — ручка, cx, cy — вокруг чего крутим, tx, ty — откуда к ней черта}; null — крутить нечего
function bdKnob() {
  const g = bdGrips();
  if (!g) return null;
  const list = bdLoose();
  if (!list.length || list.some(p => bdIsSec(p) || bdIsArr(p) && !(p.from && p.to))) return null;   // прилипшие стрелки идут следом сами
  const u = 1 / bdv.z, one = bdTiltedOne(), b = one ? bdRect(one) : g, cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
  const at = y => one ? bdSpin(cx, y, cx, cy, one.turn) : [cx, y];
  const [x, y] = at(b.y0 - BD_KNOB * u), [tx, ty] = at(b.y0);
  return {x, y, tx, ty, cx, cy};
}
const bdKnobAt = (px, py) => { const k = !bdSpace && bdKnob(); return !!k && Math.hypot((k.x - bdv.x) * bdv.z - px, (k.y - bdv.y) * bdv.z - py) < 11; };
// из bdDraw
function bdDrawKnob(g) {
  const k = bdKnob(), u = 1 / bdv.z;
  if (!k) return;
  g.strokeStyle = bdv.col.sel; g.fillStyle = '#fff'; g.lineWidth = 1.5 * u;
  g.beginPath(); g.moveTo(k.tx, k.ty); g.lineTo(k.x, k.y); g.stroke();
  g.beginPath(); g.arc(k.x, k.y, 6 * u, 0, 7); g.fill(); g.stroke();
}
function bdTurnDown(px, py, x, y) {
  const k = bdKnob(), one = bd.sel.size === 1 ? bdPicked()[0] : null;
  bd.act = {k: 'turn', px, py, on: false, snap: bdSnap(), cx: k.cx, cy: k.cy, from: null,
    base: one?.turn || 0, a0: Math.atan2(y - k.cy, x - k.cx) * 180 / Math.PI};
  bdCv.style.cursor = BD_SPIN_CURSOR;
}
// even (Shift) — шаг 15°; без Ctrl ровные 0, 90, 180 и 270 притягивают
function bdTurnTo(a, x, y, free, even) {
  a.from ||= bdFrom();
  let total = a.base + Math.atan2(y - a.cy, x - a.cx) * 180 / Math.PI - a.a0;
  if (even) total = Math.round(total / 15) * 15;
  else if (!free && Math.abs(total - Math.round(total / 90) * 90) < 3) total = Math.round(total / 90) * 90;
  const d = total - a.base;
  for (const p of bd.items) {
    const f = a.from.get(p.id);
    if (!f || bdIsArr(p)) continue;
    const [nx, ny] = bdSpin(f.x + f.w / 2, f.y + f.h / 2, a.cx, a.cy, d);
    p.x = nx - f.w / 2; p.y = ny - f.h / 2; p.turn = bdDeg((f.turn || 0) + d) || 0;
  }
  a.deg = Math.round(bdDeg(total));
}
// двойной щелчок по ручке — поставить прямо
function bdTurnReset() {
  const list = bdLoose().filter(p => p.turn);
  if (!list.length) return false;
  bdMark();
  for (const p of list) p.turn = 0;
  bdSort(); bdChanged();
  return true;
}
const bdCursorUrl = (body, x, y, fallback) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 32 32' fill='none' stroke-linecap='round' stroke-linejoin='round'>${body}</svg>`)}") ${x} ${y}, ${fallback}`;
// копия при переносе с Alt: две стрелки, как в Photoshop
const BD_ARROW_D = 'M3 2v17l4.2-3.8 3 6.6 3.4-1.6-3-6.4H16z';
const BD_COPY_CURSOR = bdCursorUrl(`<path d='${BD_ARROW_D}' transform='translate(7 6)' fill='#fff' stroke='#201706' stroke-width='1.6'/><path d='${BD_ARROW_D}' fill='#201706' stroke='#fff' stroke-width='1.6'/>`, 3, 2, 'copy');
const BD_SPIN_D = 'M22 12a7 7 0 1 0 1 6M22 6v6h-6';
const BD_SPIN_CURSOR = bdCursorUrl(`<path d='${BD_SPIN_D}' stroke='#fff' stroke-width='5'/><path d='${BD_SPIN_D}' stroke='#201706' stroke-width='2'/>`, 16, 16, 'grab');
