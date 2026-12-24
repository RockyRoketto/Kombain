// ---------- вкладка «Доска»: доска «Пример» ----------
// Настоящая доска для первого знакомства: всё двигается и правится, по ней идёт тур. На диск не пишется (bdf.example,
// boardfile.js), пока её не сохранят через «Сохранить как». Картинки лежат в web/example (boardexample.go).
const BD_EX_PAL = ['#1d4e6b', '#7db9cf', '#f3e3c3', '#e4572e', '#33241f'];

// картинки с диска и палитра, нарисованная так же, как «На доску» из «Цвета»
async function bdExamplePics() {
  const r = await api('board-example');
  if (r.error || !r.pics) throw new Error(r.error || '');
  const up = await (await fetch('/api/upload?name=palette.png', {method: 'POST', headers: {'X-Token': TOKEN}, body: await clPalBlob(BD_EX_PAL)})).json();
  if (!up.path) throw new Error(up.error || '');
  const p = await api('board-info', {paths: [up.path]});
  api('discard', {paths: [up.path]});
  if (p.error || !p.pics?.length) throw new Error(p.error || '');
  return [...r.pics, p.pics[0]];
}

// раскладка — коллаж афиши, та же, что на кадре в README: заголовок на маркере, три колонки кадров с маяком в середине,
// скотч, штампы, обводка карандашом, снизу палитра и два стикера
function bdExampleItems(pics) {
  const [car, sail, man, girl, forest, reef, house, pal] = pics, items = [];
  const add = p => { p.id = items.length + 1; items.push(p); return p; };
  const pic = (s, x, y, w) => add({kind: 'img', path: s.path, pw: s.w, ph: s.h, x, y, w, h: w * s.h / s.w});
  const line = (pts, fs, col, more) => add(bdPenMake(pts, fs, col, more));
  const tape = (x, y, len, deg, fs = 40) => {
    const a = deg * Math.PI / 180, dx = Math.cos(a) * len / 2, dy = Math.sin(a) * len / 2;
    line([[x - dx, y - dy], [x + dx, y + dy]], fs, '', {brush: 'tape', print: 'kombain'});
  };
  const stamp = (key, x, y, ang, s) => add({kind: 'stamp', stamp: key, ang, x: x - s / 2, y: y - s / 2, w: s, h: s});
  const note = (key, col, x, y, w) => { const p = {kind: 'note', text: t(key), col, fs: 20, x, y, w, h: 96}; bdTextFit(p); return add(p); };

  const title = {kind: 'text', text: t('bd.ex.title'), fs: 56, x: 0, y: 0, w: 1100, h: 0};
  bdTextFit(title, 1100);
  line([[4, 56], [title.w - 4, 46]], 30, 'teal', {brush: 'mark', seed: 77});
  add(title);

  // три колонки равной высоты: два кадра слева, маяк в середине, четыре справа
  const top = 124, H = 460, gap = 22, ar = s => s.w / s.h;
  const lw = (H - gap) / (1 / ar(car) + 1 / ar(sail));
  const a = pic(car, 0, top, lw);
  pic(sail, 0, top + a.h + gap, lw);
  const big = pic(house, lw + 40, top, H * ar(house));
  const rx = big.x + big.w + 40, rw = 440;
  const hm = (rw - gap) / (ar(man) + ar(girl));
  const m = pic(man, rx, top, hm * ar(man)), g = pic(girl, rx + m.w + gap, top, hm * ar(girl));
  const hf = H - m.h - gap;   // нижний ряд добирает высоту колонки, ширина — по пропорциям кадров
  const f = pic(forest, rx, top + m.h + gap, hf * ar(forest)), r = pic(reef, rx + f.w + gap, f.y, hf * ar(reef));

  tape(a.x + 40, a.y + 18, 146, -36);
  tape(big.x + big.w / 2, big.y + 2, 167, -3, 46);
  tape(r.x + r.w - 40, r.y + 18, 146, 36);

  const low = top + H + 44;
  pic(pal, 0, low, lw);
  const n1 = note('bd.ex.lighthouse', 'sand', big.x + big.w / 2 - 120, low, 240);
  note('bd.ex.colors', 'teal', rx, low, 210);
  add({kind: 'arr', from: n1.id, to: big.id, fs: BD_ARR, col: '', x: big.x + big.w / 2, y: big.y + big.h, w: 20, h: 44});

  // карандаш: обводка вокруг фонаря маяка
  const cx = big.x + big.w * .505, cy = big.y + big.h * .2, ring = [];
  for (let i = 0; i <= 40; i++) {
    const u = -2.2 + i / 40 * Math.PI * 2.18, k = 1 + .05 * Math.sin(i * .5) + i * .002;
    ring.push([cx + Math.cos(u) * 76 * k, cy + Math.sin(u) * 64 * k]);
  }
  line(ring, 7, 'rose');

  stamp('check', big.x + big.w - 6, big.y + big.h - 8, 8, 100);
  stamp('heart', g.x + g.w - 8, g.y + 10, 12, 92);
  stamp('😍', f.x + f.w - 4, f.y + f.h - 6, -10, 90);
  return items;
}

const bdExample = () => bdMove(async () => {
  if (bdf.open && bdf.example) { bdHome(false); return true; }
  let items;
  try { items = bdExampleItems(await bdExamplePics()); } catch (e) { say('err', t('bd.openFailed'), String(e.message || e)); return false; }
  if (!await bdLeave()) return false;
  bdShow({example: true, name: t('bd.exName'), doc: {items}});
  // всё в окно между верхними и нижними панелями, чтобы они не закрывали подсказки
  const b = bdBox(bd.items);
  bdv.z = Math.min(1, (bdv.W - 80) / (b.x1 - b.x0), (bdv.H - 190) / (b.y1 - b.y0));
  bdv.x = (b.x0 + b.x1) / 2 - bdv.W / 2 / bdv.z; bdv.y = (b.y0 + b.y1) / 2 - (bdv.H / 2 - 5) / bdv.z;
  bdTouch();
  return true;
});
$('bdOwn').onclick = () => bdNew();
