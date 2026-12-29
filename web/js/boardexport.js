// ---------- вкладка «Доска»: выгрузка в PNG и PDF ----------
// Вся доска, раздел или выбранное. Рисует страница (там те же стикеры, текст и стрелки), картинки читаются из оригиналов
// по одной. Размер ограничен памятью компьютера (bdExpMax): про уменьшение говорим до сохранения и после.
const BD_EXP_SIDE = 16384;   // boardExportSide в boardexport.go
// точек в готовой картинке: 40, 65 или 100 млн по тому же пределу памяти, что у копий на поле
const bdExpMax = () => Math.max(32e6, Math.min(100e6, bdv.limit / 4));
const BD_EXP_PAD = 32;       // поля вокруг, в единицах поля
let bdExpScope = 'all', bdExpFmt = localStorage.bdExpFmt === 'pdf' ? 'pdf' : 'png', bdExpRun = null;

const bdExpSecs = () => bd.items.filter(bdIsSec);
function bdExpList(scope) {
  if (scope === 'sel') return bdWhole();
  if (scope === 'sec') return bdWith(new Set([+$('bdExpSec').value]));
  return bd.items;
}
// что получится: размер, масштаб k (точек в единице поля), u — крупность названий разделов, small — сколько картинок мельче оригинала
function bdExpPlan(list, max = bdExpMax()) {
  if (!list.length) return null;
  const pics = list.filter(bdIsImg), single = list.length === 1 && pics.length === 1 && !pics[0].turn;   // одна картинка — ровно она, без полей и фона
  const b = bdBox(list), pad = single ? 0 : Math.max(BD_EXP_PAD, ...list.filter(bdIsPen).map(p => p.fs / 2 + 8), ...list.filter(bdIsArr).map(p => p.fs * 3));   // толстый маркер и наконечник стрелки выступают за свой прямоугольник
  const u = Math.max(1, Math.min(3, (b.x1 - b.x0) / 3000));   // на огромной доске названия крупнее, иначе не прочитать
  for (const p of list) if (bdIsSec(p)) b.y0 = Math.min(b.y0, p.y - BD_PILL.up * u);
  const box = {x0: b.x0 - pad, y0: b.y0 - pad, x1: b.x1 + pad, y1: b.y1 + pad}, W = box.x1 - box.x0, H = box.y1 - box.y0;
  const dens = pics.map(bdDens), full = !pics.length ? 2 : single ? dens[0] : Math.max(1, ...dens);
  const k = Math.min(full, BD_EXP_SIDE / W, BD_EXP_SIDE / H, Math.sqrt(max / (W * H)));
  const side = v => Math.max(1, Math.min(BD_EXP_SIDE, Math.floor(v * k + .01)));
  return {list, box, k, u, single, w: side(W), h: side(H),
    cut: k < full * .999, pics: pics.length, small: dens.filter(d => d > k * 1.05).length};
}
const bdExpNum = n => n.toLocaleString(lang);
const bdExpSize = (w, h) => `${bdExpNum(w)} × ${bdExpNum(h)}`;

// ----- окно -----
function bdExpOpen(scope) {
  bdEditEnd();
  if (!bd.items.length || bd.act || bdHomeOn()) return;
  if (bdExpRun) { toast({type: 'warn', title: t('bd.expBusy'), ttl: 3000}); return; }
  const secs = bdExpSecs(), one = bd.sel.size === 1 ? bdPicked()[0] : null;
  bdExpScope = scope || (bd.sel.size ? 'sel' : 'all');
  if (one && bdIsSec(one) && bdExpScope === 'sel') bdExpScope = 'sec';
  const sel = $('bdExpSec');
  sel.replaceChildren(...secs.map(s => new Option(s.text || t('bd.secName'), s.id)));
  const near = bdPicked().find(bdIsSec);
  if (near) sel.value = near.id;
  if (bdExpScope === 'sec' && !secs.length) bdExpScope = 'all';
  bdExpShow();
  $('bdExp').classList.remove('hide');
  $('bdExpGo').focus();
}
function bdExpShow() {
  const off = {all: false, sec: !bdExpSecs().length, sel: !bd.sel.size};
  for (const b of $('bdExpScope').children) { b.classList.toggle('on', b.dataset.scope === bdExpScope); b.disabled = off[b.dataset.scope]; }
  for (const b of $('bdExpFmt').children) b.classList.toggle('on', b.dataset.fmt === bdExpFmt);
  $('bdExpSec').classList.toggle('hide', bdExpScope !== 'sec' || bdExpSecs().length < 2);
  const q = bdExpPlan(bdExpList(bdExpScope)), lines = [];
  if (q) {
    lines.push(`<b>${esc(t('bd.expSize', {size: bdExpSize(q.w, q.h)}))}</b>`);
    if (q.cut && q.small) lines.push(esc(t('bd.expCut')), esc(t('bd.expSmall', {n: q.small, all: q.pics})));
    else if (q.cut) lines.push(esc(t('bd.expCut')));
    else if (q.pics) lines.push(esc(t('bd.expFull')));
  }
  $('bdExpInfo').innerHTML = lines.join('<br>');
  $('bdExpGo').disabled = !q;
}
const bdExpClose = () => $('bdExp').classList.add('hide');
$('bdExport').onclick = () => bdExpOpen();
$('bdExpNo').onclick = bdExpClose;
$('bdExp').addEventListener('mousedown', e => { if (e.target === $('bdExp')) bdExpClose(); });
$('bdExpScope').addEventListener('click', e => { const b = e.target.closest('[data-scope]'); if (b && !b.disabled) { bdExpScope = b.dataset.scope; bdExpShow(); } });
$('bdExpFmt').addEventListener('click', e => { const b = e.target.closest('[data-fmt]'); if (b) { bdExpFmt = localStorage.bdExpFmt = b.dataset.fmt; bdExpShow(); } });
$('bdExpSec').addEventListener('change', bdExpShow);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('bdExp').classList.contains('hide')) { e.stopPropagation(); e.preventDefault(); bdExpClose(); } }, true);

// ----- рисование -----
// оригинал нужного размера; не прочитался — самая крупная копия, какая есть. null — картинки нет совсем
async function bdExpBitmap(p, k) {
  const F = bdFullOf(bdOwn(p)), w = Math.max(1, Math.round(F.w * k)), h = Math.max(1, Math.round(F.h * k));
  for (const l of [0, BD_LV.at(-1), BD_LV[0]]) {
    try {
      const r = await fetch(bdUrl(p.path, l));
      if (!r.ok) continue;
      // крупнее, чем ляжет, в памяти не держим
      let m = await createImageBitmap(await r.blob(), w < p.pw && l === 0 ? {resizeWidth: w, resizeHeight: h, resizeQuality: 'high'} : {});
      if (p.bw) m = bdGrayOf(m);
      return {m, copy: l !== 0};
    } catch (e) {}
  }
  return null;
}
// готовый файл в памяти: PNG, а для PDF — JPEG
async function bdExpDraw(q, fmt, bg, signal, step) {
  await Promise.all(q.list.map(p => fontReady(p.font)));
  const c = new OffscreenCanvas(q.w, q.h), g = c.getContext('2d', {willReadFrequently: true});   // в памяти процессора: на видеокарте большой холст занял бы втрое больше
  if (!g) throw new Error('canvas');
  try {
    if (!q.single || fmt === 'pdf') { g.fillStyle = bg; g.fillRect(0, 0, q.w, q.h); }
    g.setTransform(q.k, 0, 0, q.k, -q.box.x0 * q.k, -q.box.y0 * q.k);
    g.imageSmoothingQuality = 'high';
    let done = 0, lost = 0, copies = 0;
    for (const p of q.list) {
      if (signal.aborted) return null;
      if (!bdIsImg(p)) { if (!await bdOwnReady(p)) lost++; bdDrawItem(g, p, q.k, q.k * q.u); delete p.tile; continue; }
      step(++done);
      const got = await bdExpBitmap(p, q.k);
      if (!got) { lost++; continue; }
      bdPicTo(g, got.m, p); got.m.close();
      if (got.copy) copies++;
    }
    const blob = await c.convertToBlob(fmt === 'pdf' ? {type: 'image/jpeg', quality: .92} : {type: 'image/png'});
    return {blob, lost, copies};
  } finally {
    c.width = c.height = 1;   // память холста отдаём сразу, не дожидаясь сборщика
  }
}

$('bdExpGo').onclick = () => dialog(async () => {
  const list = bdExpList(bdExpScope), fmt = bdExpFmt, sec = bdExpScope === 'sec' && bdExpSecs().find(s => s.id === +$('bdExpSec').value);
  if (!list.length || bdExpRun) return;
  // снимок доски: пока рисуем, на поле можно работать дальше
  const items = list.map(p => ({...p})), name = [bdf.name || t('tab.board'), sec && sec.text].filter(Boolean).join(' — '), bg = bdv.col.bg;
  bdExpClose();
  const at = await api('board-export-pick', {format: fmt, name});
  if (at.error) { say('err', t('bd.expFail'), at.error); return; }
  if (at.id) bdExport(items, fmt, bg, at);   // не ждём: окно диалога уже закрыто
});

async function bdExport(items, fmt, bg, at) {
  const ac = bdExpRun = new AbortController(), stop = {t: t('bd.stop'), keep: true, fn: () => ac.abort()};
  const prog = text => toast({id: 'bdexp', type: 'info', title: t('bd.expRun'), text: esc(text), ttl: 0, actions: [stop]});
  try {
    bdRelease(true);
    let q = bdExpPlan(items), got = null, max = q.w * q.h;
    const first = q;
    // не хватило памяти — пробуем вдвое меньше точек, и так два раза
    for (let i = 0; i < 3 && !got; i++, max /= 2) {
      q = i ? bdExpPlan(items, max) : first;
      prog(t('bd.expStart'));
      try {
        got = await bdExpDraw(q, fmt, bg, ac.signal, n => prog(`${n} / ${q.pics}`));
      } catch (e) {
        if (i === 2) throw new Error(t('bd.expMem'));
        continue;
      }
      if (!got) break;   // остановили
    }
    if (ac.signal.aborted) { toast({type: 'warn', title: t('upc.stopped'), ttl: 3000}); return; }
    prog(t('bd.expWrite'));
    const r = await (await fetch('/api/board-export?id=' + at.id, {method: 'POST', headers: {'X-Token': TOKEN}, body: got.blob})).json();
    if (r.error) throw new Error(r.error);
    const notes = [at.name, t('bd.expSize', {size: bdExpSize(q.w, q.h)})];
    if (q !== first) notes.push(t('bd.expLess'));
    if (q.cut && q.small) notes.push(t('bd.expSmall', {n: q.small, all: q.pics}));
    if (got.copies) notes.push(t('bd.expCopies', {n: tn(got.copies, 'n.pics')}));
    if (got.lost) notes.push(t('bd.expLost', {n: tn(got.lost, 'n.pics')}));
    toast({type: got.lost || got.copies || q !== first ? 'warn' : 'ok', title: t('bd.expDone'), text: notes.map(esc).join('<br>'), ttl: got.lost ? 0 : 9000,
      actions: [{t: t('bgc.show'), fn: () => api('gen-reveal', {path: r.path})}]});
  } catch (e) {
    say('err', t('bd.expFail'), String(e.message || e));
  } finally {
    bdExpRun = null;
    closeToast('bdexp');
  }
}
