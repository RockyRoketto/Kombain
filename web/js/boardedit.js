// ---------- вкладка «Доска»: порядок слоёв, копии, раскладка, буфер обмена ----------
const bdPicked = () => bd.items.filter(p => bd.sel.has(p.id));   // в порядке слоёв
const BD_MAX = 5000;   // boardMaxItems в boardfile.go
function bdRoom(n) {
  if (bd.items.length + n <= BD_MAX) return true;
  say('warn', t('bd.fullTitle'), t('bd.full', {n: BD_MAX}));
  return false;
}
// положить готовые предметы сверху и выбрать их; те, что лежат в новых разделах, поедут с разделом и так.
// У копий прежние id: стрелки цепляются к копиям своих предметов, а если их не копировали, остаются свободными. Группы у копий свои
function bdPut(list) {
  const ids = new Map(), grp = new Map(), g = bdGrpNext();
  for (const p of list) {
    const was = p.id;
    p.id = bd.nextId++;
    if (was) ids.set(was, p.id);
    if (p.grp) { if (!grp.has(p.grp)) grp.set(p.grp, g + grp.size); p.grp = grp.get(p.grp); }
  }
  for (const p of list) if (bdIsArr(p) && ids.size) { p.from = ids.get(p.from) || 0; p.to = ids.get(p.to) || 0; }
  bd.items.push(...list);
  bdGrpTidy(); bdSort();
  bd.sel = bdGrown(new Set(bdOuter(list).map(p => p.id)));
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
      const i = list.indexOf(p), j = list.findIndex((q, n) => n > i && !bd.sel.has(q.id) && bdCross(q, bdBox([p])));
      if (j > 0) { list.splice(i, 1); list.splice(j, 0, p); }
    }
    if (!up) list.reverse();
  }
  const was = bd.items;
  bd.items = list; bdSort(); list = bd.items; bd.items = was;   // разделы остаются внизу
  if (list.every((p, i) => p === was[i])) return;
  bdMark();
  bd.items = list;
  bdChanged();
}

// ----- копия рядом и сдвиг стрелками -----
function bdDup() {
  const all = bdWhole(), d = Math.max(BD_GAP, 16 / bdv.z);
  if (bd.act || !all.length || !bdRoom(all.length)) return;
  let dx = d, dy = d;
  const sec = all.some(bdIsSec);
  if (sec) {   // раздел — на свободное место: внахлёст не понять, где чьё содержимое
    const b = bdBox(all), w = b.x1 - b.x0, h = b.y1 - b.y0 + BD_SEC_UP, [x, y] = bdSpot(w, h, b.x1 + BD_GAP + w / 2, b.y0 - BD_SEC_UP + h / 2);
    dx = x - b.x0; dy = y + BD_SEC_UP - b.y0;
  }
  const list = all.map(p => ({...p, x: p.x + dx, y: p.y + dy, lock: !!p.lock && !bd.sel.has(p.id)}));   // копию закреплённого можно сразу двигать
  bdMark();
  bdPut(list);
  bdChanged();
  if (sec) bdReveal(list);
}
// нажатия подряд — одна отмена
function bdNudge(dx, dy) {
  const list = bdLoose();
  if (bd.act || !list.length) return;
  const key = [...bd.sel].join(), now = performance.now(), was = bd.nudge;
  if (was && was.key === key && now - was.at < 1000 && was.top === bd.undo.at(-1)) bdEdited(); else bdMark();
  bd.nudge = {key, at: now, top: bd.undo.at(-1)};
  bdUnlink(list);
  for (const p of list) { p.x += dx; p.y += dy; }
  bdPanels(); bdPaint();
}

// ----- «Разложить»: выбранное, а без выбора всё, ровными рядами одной высоты. Порядок как читается: сверху вниз, слева направо -----
// Выбран один раздел — раскладывается то, что в нём, и раздел подгоняется по размеру. Иначе раздел двигается целиком, как один предмет, и группа тоже.
// Закреплённое стоит на месте, стрелки тянутся за своими предметами
const BD_SEC_UP = 36;   // место над разделом под табличку
const bdTidyOne = () => { const p = bd.sel.size === 1 && bdPicked()[0]; return p && bdIsSec(p) && !p.lock ? p : null; };
// блоки: списки предметов, которые держатся вместе. Выбрана одна группа — раскладывается она сама
function bdTidyList() {
  const one = bdTidyOne(), out = new Map();
  const list = bdOuter(one ? bdWhole().filter(p => p !== one) : bd.sel.size > 1 ? bdPicked() : bd.items).filter(p => !p.lock && !bdIsLine(p));
  const same = list[0]?.grp && list.every(p => p.grp === list[0].grp);
  for (const p of list) { const k = !same && p.grp ? 'g' + p.grp : p; if (out.has(k)) out.get(k).push(p); else out.set(k, [p]); }
  return [...out.values()];
}
// блок: предмет, раздел с содержимым или группа со всем, что в ней. pill — с табличкой раздела над ним
function bdBlock(l, pill) {
  const p = l.length === 1 ? l[0] : null, c = bdBox(l), g = l[0].grp;
  if (pill && l.some(bdIsSec)) c.y0 -= BD_SEC_UP;
  const ids = new Set((p ? l : bd.items.filter(q => q.grp === g)).map(q => q.id));
  return {x: c.x0, y: c.y0, w: c.x1 - c.x0, h: c.y1 - c.y0, ox: c.x0, oy: c.y0, pic: p && bdIsImg(p) && !p.turn ? p : null, own: p && !bdIsSec(p) ? l : bdWith(ids)};
}
// сдвинуть содержимое блоков на то, на сколько сдвинули сами блоки; dx, dy — ещё и всех вместе
function bdBlocksMove(blocks, dx = 0, dy = 0) {
  const done = new Set();   // предмет группы может лежать ещё и в разделе: двигаем один раз
  for (const u of blocks) for (const p of u.own) if (!done.has(p)) { done.add(p); p.x += u.x + dx - u.ox; p.y += u.y + dy - u.oy; }
}
function bdTidy() {
  const list = bdTidyList(), one = bdTidyOne();
  if (bd.act || list.length < 2) return;
  const hs = list.filter(l => l.length === 1 && bdIsImg(l[0])).map(l => l[0].h).sort((p, q) => p - q), h = hs[hs.length >> 1];   // высота ряда — средняя из имеющихся
  const snap = bdSnap(), rows = [];
  const all = list.map(l => bdBlock(l, true));
  const b = bdBox(all), mine = new Set(all.flatMap(u => u.own));
  const wall = bd.items.filter(p => p.lock && !mine.has(p) && !bdIsArr(p) && !bdIsSec(p) && !all.some(u => bdCross(u, bdBox([p]))));   // закреплённое, на котором ничего из этого не лежало: не накрыть его
  for (const p of all.slice().sort((p, q) => p.y - q.y)) {
    const r = rows.at(-1);
    if (r && p.y < r[0].y + (h || r[0].h) * .6) r.push(p); else rows.push([p]);
  }
  const line = rows.flatMap(r => r.sort((p, q) => p.x - q.x)), g = BD_GAP;
  for (const u of line) if (u.pic) { u.w = u.pic.w *= h / u.pic.h; u.h = u.pic.h = h; }   // текст и стикеры не растягиваем
  if (one) { bdRows(line, Math.max(one.w - g * 2, ...line.map(u => u.w))); b.x0 = one.x + g; b.y0 = one.y + g; } else {
    bdRows(line);
    const c = bdBox(line), at = {x0: b.x0, y0: b.y0, x1: b.x0 + c.x1, y1: b.y0 + c.y1};
    if (wall.some(p => bdCross(p, at))) [b.x0, b.y0] = bdSpot(c.x1, c.y1, b.x0 + c.x1 / 2, b.y0 + c.y1 / 2, wall);
  }
  bdBlocksMove(line, b.x0, b.y0);
  if (one) { const c = bdBox(line); one.w = c.x1 + g * 2; one.h = c.y1 + g * 2; bdSort(); }
  const was = new Map(snap.items.map(p => [p.id, p]));
  if (bd.items.every(p => { const o = was.get(p.id); return bdEq(p.x, o.x) && bdEq(p.y, o.y) && bdEq(p.w, o.w) && bdEq(p.h, o.h); })) { bdRestore(snap); return; }
  bdMark(snap);
  bdChanged();
  bdReveal(one ? [one] : list.flat());
}

// ----- двойной щелчок: картинка во весь экран, ещё раз — обратно -----
function bdLook(p) {
  const now = {x: bdv.x, y: bdv.y, z: bdv.z}, was = bd.look, there = was && was.to.x === now.x && was.to.y === now.y && was.to.z === now.z;   // вид не двигали с прошлого раза
  if (there && was.id === p.id) { bd.look = null; Object.assign(bdv, was.from); bdTouch(); return; }
  bdFit([p], Math.max(1, 2 * bdDens(p) / devicePixelRatio));   // мелкую больше чем вдвое не растягиваем
  bd.look = {id: p.id, from: there ? was.from : now, to: {x: bdv.x, y: bdv.y, z: bdv.z}};
}

// ----- буфер обмена. Предметы хранит программа (boardclip.go): прежнюю доску можно закрыть, картинки вставятся оригиналами -----
let bdCopying = Promise.resolve();
function bdCopy(cut) {
  if (bd.act || !bd.sel.size) return;
  const list = bdWhole().map(p => ({...p})), gen = bdf.gen, ids = new Set(list.map(p => p.id));   // раздел копируется с содержимым
  bdCopying = (async () => {
    const r = await api('board-copy', {items: list.map(bdPlain)});
    if (!r.n) { say('err', t('bd.copyFailed'), r.error || ''); return; }
    if (r.lost) say('warn', t('bd.badTitle'), tn(r.lost, 'n.pics'));   // вырезанное не вернулось бы целиком: оставляем на месте
    else if (cut && gen === bdf.gen && !bd.act) bdRemove(ids);
    bdCopyPic(r.n, list);   // картинку для других программ не ждём: на доску уже можно вставлять
  })();
}
async function bdCopyPic(n, list) {
  let png = '';
  try { if (list.length > 1 ? list.some(bdIsImg) : bdIsImg(list[0]) && (bdPicEdited(list[0]) || list[0].turn)) png = await bdShot(list); } catch (e) { return; }
  const r = await api('board-copy-pic', {n, png});
  if (r.error) say('warn', t('bd.copyPic'), r.error);
}
// снимок выбранного или картинки с правками для других программ: копии подходящего размера по одной, чтобы не занять память
async function bdShot(list) {
  await Promise.all(list.map(p => fontReady(p.font)));
  const b = bdBox(list);
  if (list.some(bdIsSec)) b.y0 -= BD_SEC_UP;
  const m = Math.max(0, ...list.filter(bdIsPen).map(p => p.fs / 2), ...list.filter(bdIsArr).map(p => p.fs * 3));   // толстый маркер и скотч выступают за свой прямоугольник
  b.x0 -= m; b.y0 -= m; b.x1 += m; b.y1 += m;
  const w = b.x1 - b.x0, h = b.y1 - b.y0;
  const k = Math.min((list.length > 1 ? 2400 : 4096) / Math.max(w, h), Math.max(...list.map(p => bdIsImg(p) ? bdDens(p) : 2)));
  const c = new OffscreenCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))), g = c.getContext('2d');
  if (list.some(p => !bdIsImg(p))) { g.fillStyle = bdv.col.bg; g.fillRect(0, 0, c.width, c.height); }   // светлый текст на прозрачном не видно
  g.setTransform(k, 0, 0, k, -b.x0 * k, -b.y0 * k);
  g.imageSmoothingQuality = 'high';
  for (const p of list) {
    if (!bdIsImg(p)) { await bdOwnReady(p); bdDrawItem(g, p, k, k); delete p.tile; continue; }
    const F = bdFullOf(bdOwn(p)), need = Math.max(F.w, F.h) * k, l = BD_LV.find(l => l >= need && l < Math.max(p.pw, p.ph)) || 0;
    let r = await fetch(bdUrl(p.path, l));
    if (!r.ok) r = await fetch(bdUrl(p.path, BD_LV[0]));
    if (!r.ok) continue;
    let m = await createImageBitmap(await r.blob());
    if (p.bw) m = bdGrayOf(m);
    bdPicTo(g, m, p); m.close();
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
    const b = bdBox(r.items);
    if (r.items.some(bdIsSec)) b.y0 -= BD_SEC_UP;
    const [x, y] = bdSpot(b.x1 - b.x0, b.y1 - b.y0, ...bdWorld(bdv.W / 2, bdv.H / 2));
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

// ----- вставка текста из буфера; правка на месте — boardnote.js -----
const BD_TEXT = 10000;
function bdAddText(raw) {
  let s = bdTextClean(raw).replace(/^\n+/, '');
  if (!s || !bdRoom(1)) return;
  if (s.length > BD_TEXT) { s = s.slice(0, BD_TEXT).replace(/[\ud800-\udbff]$/, ''); say('warn', t('bd.cutTitle'), t('bd.cut', {n: BD_TEXT})); }
  const p = {kind: 'text', text: s, fs: 20, x: 0, y: 0, w: 480, h: 0};
  bdTextFit(p, 480);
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
  bdEditEnd();
  const [x, y] = bdWorld(...bdXY(e));
  let p = bdHit(x, y);
  if (p && bdIsSec(p) && !bd.sel.has(p.id) && !bdSecGrab(p, x, y)) p = null;   // пустое место внутри раздела
  if (p && !bd.sel.has(p.id)) bdSelect([p.id]);
  bdCtx(e.clientX, e.clientY, p);
});
// p — выбранный предмет, без него меню пустого места
function bdCtx(cx, cy, p) {
  const lock = {label: t(bdAllLocked() ? 'bd.unlock' : 'bd.lock'), key: 'Ctrl+Shift+L', run: bdLock}, pics = bdPics();
  const secs = bdPicked().filter(bdIsSec).length, tidy = {label: t('bd.tidy'), off: bdTidyList().length < 2, run: bdTidy};
  ctxOpen(cx, cy, p ? [
    {label: t('ctx.cut'), key: 'Ctrl+X', run: () => bdCopy(true)},
    {label: t('ctx.copy'), key: 'Ctrl+C', run: () => bdCopy()},
    {label: t('bd.dup'), key: 'Ctrl+D', run: bdDup},
    '-',
    ...(secs === bd.sel.size ? [] : [
    {label: t('bd.front'), key: ']', run: () => bdOrder(true)},
    {label: t('bd.fwd'), key: 'Ctrl+]', run: () => bdOrder(true, true)},
    {label: t('bd.bwd'), key: 'Ctrl+[', run: () => bdOrder(false, true)},
    {label: t('bd.behind'), key: '[', run: () => bdOrder(false)},
    '-']),
    ...(bdLone() && !bdIsShp(p) ? [{label: t(secs ? 'bd.rename' : 'bd.edit'), key: 'Enter', run: () => bdEdit(p)}] : []),
    ...(bdIsImg(p) ? [{label: t('bd.look'), key: t('bd.dbl'), run: () => bdLook(p)}] : []),
    ...(bdSendList().length ? [{label: t('bd.send'), run: () => bdSendMenu({left: cx, right: cx, top: cy, bottom: cy})}] : []),
    {label: t(secs === 1 && bd.sel.size === 1 ? 'bd.expSecM' : 'bd.expSelM'), run: () => bdExpOpen('sel')},
    ...(bdIsImg(p) && bd.sel.size === 1 && !p.lock ? [{label: t('bd.crop'), key: 'Enter', run: () => bdCropStart()}] : []),
    ...(pics.length ? [
    {label: t('bd.flipH'), key: 'Shift+H', run: () => bdFlip('fx')},
    {label: t('bd.flipV'), key: 'Shift+V', run: () => bdFlip('fy')},
    {label: t('bd.rotate'), key: 'Shift+R', run: bdRotate},
    {label: t('bd.picReset'), off: !pics.some(bdPicEdited), run: bdPicReset},
    '-'] : []),
    ...(bd.sel.size > 1 || secs ? [tidy] : []),
    ...(bdAlignList().length > 1 ? [{label: t('bd.align'), run: () => bdAlignMenu(true)}] : []),
    ...(bdCanGroup() ? [{label: t('bd.group'), key: 'Ctrl+G', run: bdGroup}] : []),
    ...(bdCanUngroup() ? [{label: t('bd.ungroup'), key: 'Ctrl+Shift+G', run: bdUngroup}] : []),
    lock,
    {label: t('bd.wrap'), run: bdWrap},
    {label: t(secs ? 'bd.delSec' : 'kh.del'), key: 'Delete', off: bdAllLocked(), run: bdDelete},
    ...(secs && !bdAllLocked() ? [{label: t('bd.delAll'), run: () => bdRemove(new Set(bdWhole().map(p => p.id)))}] : []),
  ] : [
    {label: t('ctx.paste'), key: 'Ctrl+V', run: bdPasteMenu},
    {label: t('kh.all'), key: 'Ctrl+A', off: !bd.items.length, run: () => bdSelect(bd.items.map(p => p.id))},
    '-',
    tidy,
    {label: t('bd.fitAll'), key: 'Shift+1', off: !bd.items.length, run: () => bdFit()},
    {label: t('bd.find'), key: 'Ctrl+F', off: !bd.items.length, run: bdFindOpen},
    {label: t('bd.expAllM'), off: !bd.items.length, run: () => bdExpOpen('all')},
  ]);
}
