// ---------- вкладка «Доска»: порядок слоёв, копии, раскладка, буфер обмена ----------
const bdPicked = () => bd.items.filter(p => bd.sel.has(p.id));   // в порядке слоёв
const BD_MAX = 5000;   // boardMaxItems в boardfile.go
function bdRoom(n) {
  if (bd.items.length + n <= BD_MAX) return true;
  say('warn', t('bd.fullTitle'), t('bd.full', {n: BD_MAX}));
  return false;
}
// положить готовые предметы сверху и выбрать их
function bdPut(list) {
  for (const p of list) p.id = bd.nextId++;
  bd.items.push(...list);
  bd.sel = new Set(list.map(p => p.id));
}

// ----- порядок слоёв: up — выше или ниже; step — через одного, кто перекрывается, иначе в самый верх или низ -----
function bdOrder(up, step) {
  if (bd.act || !bd.sel.size) return;
  let list = bd.items.slice();
  if (!step) {
    const on = bdPicked(), off = list.filter(p => !bd.sel.has(p.id));
    list = up ? [...off, ...on] : [...on, ...off];
  } else {
    if (!up) list.reverse();
    for (const p of list.filter(p => bd.sel.has(p.id)).reverse()) {
      const i = list.indexOf(p), j = list.findIndex((q, n) => n > i && !bd.sel.has(q.id) && bdCross(q, bdRect(p)));
      if (j > 0) { list.splice(i, 1); list.splice(j, 0, p); }
    }
    if (!up) list.reverse();
  }
  if (list.every((p, i) => p === bd.items[i])) return;
  bdMark();
  bd.items = list;
  bdChanged();
}

// ----- копия рядом и сдвиг стрелками -----
function bdDup() {
  if (bd.act || !bd.sel.size || !bdRoom(bd.sel.size)) return;
  const d = Math.max(BD_GAP, 16 / bdv.z), list = bdPicked().map(p => ({...p, x: p.x + d, y: p.y + d}));
  bdMark();
  bdPut(list);
  bdChanged();
}
// нажатия подряд — одна отмена
function bdNudge(dx, dy) {
  if (bd.act || !bd.sel.size) return;
  const key = [...bd.sel].join(), now = performance.now(), was = bd.nudge;
  if (was && was.key === key && now - was.at < 1000 && was.top === bd.undo.at(-1)) bdEdited(); else bdMark();
  bd.nudge = {key, at: now, top: bd.undo.at(-1)};
  for (const p of bdPicked()) { p.x += dx; p.y += dy; }
  bdPanels(); bdPaint();
}

// ----- «Разложить»: выбранное, а без выбора всё, ровными рядами одной высоты. Порядок как читается: сверху вниз, слева направо -----
const bdTidyList = () => bd.sel.size > 1 ? bdPicked() : bd.items;
function bdTidy() {
  const all = bdTidyList();
  if (bd.act || all.length < 2) return;
  const hs = all.filter(bdIsImg).map(p => p.h).sort((p, q) => p - q), h = hs[hs.length >> 1];   // высота ряда — средняя из имеющихся
  const snap = bdSnap(), b = bdBox(all), rows = [];
  for (const p of all.slice().sort((p, q) => p.y - q.y)) {
    const r = rows.at(-1);
    if (r && p.y < r[0].y + (h || r[0].h) * .6) r.push(p); else rows.push([p]);
  }
  const list = rows.flatMap(r => r.sort((p, q) => p.x - q.x));
  for (const p of list) if (bdIsImg(p)) { p.w *= h / p.h; p.h = h; }   // текст не растягиваем
  bdRows(list);
  for (const p of list) { p.x += b.x0; p.y += b.y0; }
  const was = new Map(snap.items.map(p => [p.id, p]));
  if (list.every(p => { const o = was.get(p.id); return bdEq(p.x, o.x) && bdEq(p.y, o.y) && bdEq(p.h, o.h); })) { bdRestore(snap); return; }
  bdMark(snap);
  bdChanged();
  bdReveal(list);
}

// ----- двойной щелчок: картинка во весь экран, ещё раз — обратно -----
function bdLook(p) {
  const now = {x: bdv.x, y: bdv.y, z: bdv.z}, was = bd.look, there = was && was.to.x === now.x && was.to.y === now.y && was.to.z === now.z;   // вид не двигали с прошлого раза
  if (there && was.id === p.id) { bd.look = null; Object.assign(bdv, was.from); bdTouch(); return; }
  bdFit([p], Math.max(1, 2 * p.pw / p.w / devicePixelRatio));   // мелкую больше чем вдвое не растягиваем
  bd.look = {id: p.id, from: there ? was.from : now, to: {x: bdv.x, y: bdv.y, z: bdv.z}};
}

// ----- буфер обмена. Предметы хранит программа (boardclip.go): прежнюю доску можно закрыть, картинки вставятся оригиналами -----
let bdCopying = Promise.resolve();
function bdCopy(cut) {
  if (bd.act || !bd.sel.size) return;
  const list = bdPicked().map(p => ({...p})), gen = bdf.gen, ids = new Set(bd.sel);
  bdCopying = (async () => {
    const r = await api('board-copy', {items: list});
    if (!r.n) { say('err', t('bd.copyFailed'), r.error || ''); return; }
    if (cut && gen === bdf.gen && !bd.act) bdRemove(ids);
    bdCopyPic(r.n, list);   // картинку для других программ не ждём: на доску уже можно вставлять
  })();
}
async function bdCopyPic(n, list) {
  let png = '';
  try { if (list.length > 1 && list.some(bdIsImg)) png = await bdShot(list); } catch (e) { return; }
  const r = await api('board-copy-pic', {n, png});
  if (r.error) say('warn', t('bd.copyPic'), r.error);
}
// снимок выбранного для других программ: копии подходящего размера по одной, чтобы не занять память
async function bdShot(list) {
  const b = bdBox(list), w = b.x1 - b.x0, h = b.y1 - b.y0;
  const k = Math.min(2400 / Math.max(w, h), Math.max(...list.map(p => bdIsImg(p) ? p.pw / p.w : 2)));
  const c = new OffscreenCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))), g = c.getContext('2d');
  if (list.some(p => !bdIsImg(p))) { g.fillStyle = bdv.col.bg; g.fillRect(0, 0, c.width, c.height); }   // светлый текст на прозрачном не видно
  g.setTransform(k, 0, 0, k, -b.x0 * k, -b.y0 * k);
  g.imageSmoothingQuality = 'high';
  for (const p of list) {
    if (!bdIsImg(p)) { bdDrawText(g, p, k); continue; }
    const need = Math.max(p.w, p.h) * k, l = BD_LV.find(l => l >= need && l < Math.max(p.pw, p.ph)) || 0;
    let r = await fetch(bdUrl(p.path, l));
    if (!r.ok) r = await fetch(bdUrl(p.path, BD_LV[0]));
    if (!r.ok) continue;
    const m = await createImageBitmap(await r.blob());
    g.drawImage(m, p.x, p.y, p.w, p.h); m.close();
  }
  const u = new Uint8Array(await (await c.convertToBlob({type: 'image/png'})).arrayBuffer());
  let s = '';
  for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768));
  return btoa(s);
}

const bdCanPaste = () => tab === 'board' && bdf.open && !bdf.moving && !bdHomeOn() && !bd.act && !document.querySelector('.modal:not(.hide)');
// files и text — что лежит в буфере Windows; если последними копировали предметы доски, вставляются они
async function bdPaste(files, text) {
  const gen = bdf.gen;
  await bdCopying;
  const r = await api('board-paste');
  if (gen !== bdf.gen || !bdCanPaste()) return;
  if (r.items) {
    if (r.lost) say('warn', t('bd.badTitle'), tn(r.lost, 'n.pics'));
    if (!r.items.length || !bdRoom(r.items.length)) return;
    const b = bdBox(r.items), [x, y] = bdSpot(b.x1 - b.x0, b.y1 - b.y0, ...bdWorld(bdv.W / 2, bdv.H / 2));
    for (const p of r.items) { p.x += x - b.x0; p.y += y - b.y0; }
    bdMark();
    bdPut(r.items);
    bdChanged();
    bdReveal(r.items);
  } else if (files.length && (!text.trim() || /^\S+:\/\/\S+$/.test(text.trim()))) await bdDropFiles(files.map(f => ({plain: f})));   // таблица из Excel кладёт и текст, и картинку: нужен текст
  else if (text.trim()) bdAddText(text);
  else say('warn', t('bd.pasteNone'), t('bd.pasteWhat'));
}
document.addEventListener('paste', e => {
  if (!bdCanPaste() || tkTyping(e.target) || !e.clipboardData) return;
  e.preventDefault();
  bdPaste([...e.clipboardData.files], e.clipboardData.getData('text/plain'));
});
// «Вставить» в меню: события paste нет, буфер читаем сами
async function bdPasteMenu() {
  const files = []; let text = '';
  try {
    for (const it of await navigator.clipboard.read()) {
      const k = it.types.find(k => k.startsWith('image/'));
      if (k) files.push(new File([await it.getType(k)], 'image.png', {type: k}));
      if (it.types.includes('text/plain')) text = await (await it.getType('text/plain')).text();
    }
  } catch (e) {}
  bdPaste(files, text);
}

// ----- текст: пока только вставка из буфера, правка появится вместе со стикерами -----
const BD_TEXT = 10000;
function bdAddText(raw) {
  let s = raw.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').replace(/[\0-\x08\x0b-\x1f]/g, '').replace(/^\n+|\s+$/g, '');
  if (!s || !bdRoom(1)) return;
  if (s.length > BD_TEXT) { s = s.slice(0, BD_TEXT).replace(/[\ud800-\udbff]$/, ''); say('warn', t('bd.cutTitle'), t('bd.cut', {n: BD_TEXT})); }
  const p = {kind: 'text', text: s, fs: 20, x: 0, y: 0, w: 480, h: 0};
  p.w = Math.min(480, bdTextWide(p) + 2);
  p.h = bdLines(p).length * p.fs * BD_LH;
  [p.x, p.y] = bdSpot(p.w, p.h, ...bdWorld(bdv.W / 2, bdv.H / 2));
  bdMark();
  bdPut([p]);
  bdChanged();
  bdReveal([p]);
}

// ----- меню правой кнопки -----
bdCv.addEventListener('contextmenu', e => {
  e.preventDefault(); e.stopPropagation();
  if (bd.act) return;
  const p = bdHit(...bdWorld(...bdXY(e)));
  if (p && !bd.sel.has(p.id)) bdSelect([p.id]);
  const tidy = {label: t('bd.tidy'), off: bdTidyList().length < 2, run: bdTidy};
  ctxOpen(e.clientX, e.clientY, p ? [
    {label: t('ctx.cut'), key: 'Ctrl+X', run: () => bdCopy(true)},
    {label: t('ctx.copy'), key: 'Ctrl+C', run: () => bdCopy()},
    {label: t('bd.dup'), key: 'Ctrl+D', run: bdDup},
    '-',
    {label: t('bd.front'), key: ']', run: () => bdOrder(true)},
    {label: t('bd.fwd'), key: 'Ctrl+]', run: () => bdOrder(true, true)},
    {label: t('bd.bwd'), key: 'Ctrl+[', run: () => bdOrder(false, true)},
    {label: t('bd.behind'), key: '[', run: () => bdOrder(false)},
    '-',
    ...(bdIsImg(p) ? [{label: t('bd.look'), key: t('bd.dbl'), run: () => bdLook(p)}] : []),
    ...(bd.sel.size > 1 ? [tidy] : []),
    {label: t('kh.del'), key: 'Delete', run: bdDelete},
  ] : [
    {label: t('ctx.paste'), key: 'Ctrl+V', run: bdPasteMenu},
    {label: t('kh.all'), key: 'Ctrl+A', off: !bd.items.length, run: () => bdSelect(bd.items.map(p => p.id))},
    '-',
    tidy,
    {label: t('bd.fitAll'), key: 'Shift+1', off: !bd.items.length, run: () => bdFit()},
  ]);
});
