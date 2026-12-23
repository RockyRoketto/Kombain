// ---------- вкладка «Доска»: доска «Пример» ----------
// Настоящая доска для первого знакомства: всё двигается и правится, по ней идёт тур. На диск не пишется (bdf.example,
// boardfile.js), пока её не сохранят через «Сохранить как». Картинки лежат в web/example (boardexample.go).
const BD_EX_PAL = ['#1d4e6b', '#7db9cf', '#f3e3c3', '#e4572e', '#33241f'];
const BD_EX_ROW = 240, BD_EX_PAD = 24, BD_EX_GAP = 16;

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

// раскладка: заголовок, раздел с двумя рядами картинок, маяк справа, палитра и стикеры-подсказки снизу
function bdExampleItems(pics) {
  const [car, sail, man, girl, forest, reef, house, pal] = pics, items = [];
  const add = p => { p.id = items.length + 1; items.push(p); return p; };
  const pic = (s, x, y, w, h) => add({kind: 'img', path: s.path, pw: s.w, ph: s.h, x, y, w, h});
  const note = (key, col, x, y) => {
    const p = {kind: 'note', text: t(key), col, fs: 20, x, y, w: 240, h: 130};
    bdTextFit(p);
    return add(p);
  };
  const title = {kind: 'text', text: t('bd.ex.title'), fs: 44, x: 0, y: 0, w: 900, h: 0};
  bdTextFit(title, 900);
  add(title);
  const top = 140, rows = [[car, sail, man], [girl, forest, reef]];
  const rowW = row => row.reduce((a, s) => a + BD_EX_ROW * s.w / s.h, 0) + BD_EX_GAP * (row.length - 1);
  const w = Math.max(...rows.map(rowW)) + BD_EX_PAD * 2, h = BD_EX_PAD * 2 + BD_EX_ROW * 2 + BD_EX_GAP;
  add({kind: 'sec', text: t('bd.ex.sec'), col: '', x: 0, y: top, w, h});
  rows.forEach((row, i) => {
    let x = BD_EX_PAD;
    for (const s of row) { const cw = BD_EX_ROW * s.w / s.h; pic(s, x, top + BD_EX_PAD + i * (BD_EX_ROW + BD_EX_GAP), cw, BD_EX_ROW); x += cw + BD_EX_GAP; }
  });
  const side = w + 130;
  const big = pic(house, side, top, 440, 440 * house.h / house.w);
  const low = top + h + 40;
  pic(pal, 0, low, 500, 500 * pal.h / pal.w);
  note('bd.ex.drag', 'sand', 540, low);
  note('bd.ex.zoom', 'teal', 800, low);
  const sel = note('bd.ex.sel', 'plum', side, big.y + big.h + 90);
  note('bd.ex.paste', 'rose', side + 270, sel.y);
  add({kind: 'arr', from: sel.id, to: big.id, fs: BD_ARR, col: '', x: side + 100, y: big.y + big.h, w: 20, h: 80});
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
