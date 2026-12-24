// ---------- вкладка «Доска»: связки с другими вкладками ----------
// Две общие части: отдать картинку с доски (bdGiveFile, bdGivePaths) и принять на доску (bdTake).
// Отдаётся оригинал с правками доски, файл на доске не меняется.

// ----- отдать -----
// картинка с доски файлом; want — какие расширения берёт получатель, остальные переводятся в PNG
async function bdGiveFile(p, want) {
  const r = await fetch(bdUrl(p.path, 0));
  if (!r.ok) throw new Error(t('bd.sendFail'));
  let blob = await r.blob();
  let ext = p.path.split('.').pop().toLowerCase();
  if (ext === 'jfif') ext = 'jpg';
  const name = () => `${bdf.name || 'board'} ${base(p.path).slice(0, 6)}.${ext}`;
  const edited = bdPicEdited(p) || !!p.turn;
  if (edited || want && !want.test('.' + ext)) {
    let m = await createImageBitmap(blob);
    if (p.bw) m = bdGrayOf(m);
    const [cx, cy, cw, ch] = bdCropOf(p);
    const w = Math.max(1, Math.round(m.width * cw)), h = Math.max(1, Math.round(m.height * ch)), side = bdRot(p) & 1;
    const box = bdAabb({x: 0, y: 0, w: side ? h : w, h: side ? w : h, turn: p.turn});
    const c = new OffscreenCanvas(Math.max(1, Math.round(box.w)), Math.max(1, Math.round(box.h))), g = c.getContext('2d');
    const jpg = (ext === 'jpg' || ext === 'jpeg') && !p.turn;   // углы повёрнутой прозрачные
    g.imageSmoothingQuality = 'high';
    if (p.op) g.globalAlpha = p.op;
    g.translate(c.width / 2, c.height / 2); g.rotate(((p.turn || 0) + (p.rot || 0) * 90) * Math.PI / 180); g.translate(-w / 2, -h / 2);
    if (p.fx || p.fy) { g.translate(p.fx ? w : 0, p.fy ? h : 0); g.scale(p.fx ? -1 : 1, p.fy ? -1 : 1); }
    g.drawImage(m, cx * m.width, cy * m.height, cw * m.width, ch * m.height, 0, 0, w, h);
    m.close();
    // фото остаётся фото: JPG не раздувается в PNG. Прозрачности в JPG нет
    const toJpg = jpg && !p.op && (!want || want.test('.jpg'));
    blob = await c.convertToBlob(toJpg ? {type: 'image/jpeg', quality: .95} : {type: 'image/png'});
    ext = toJpg ? 'jpg' : 'png';
  }
  const mime = {jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp'}[ext];
  return new File([blob], name(), {type: mime || blob.type});
}
// картинки с доски файлами на диске: для вкладок, которым нужен путь
async function bdGivePaths(list, want) {
  const out = [];
  for (const p of list) {
    const f = await bdGiveFile(p, want);
    const r = await (await fetch('/api/board-give?name=' + encodeURIComponent(f.name), {method: 'POST', headers: {'X-Token': TOKEN}, body: f})).json();
    if (!r.path) throw new Error(r.error || t('bd.sendFail'));
    out.push({path: r.path, size: r.size});
  }
  return out;
}
// несколько картинок одной полосой: из неё «Цвет» берёт общую палитру
async function bdGiveStrip(list) {
  if (list.length === 1) return bdGiveFile(list[0]);
  const bits = [];
  for (const p of list.slice(0, 24)) bits.push(await createImageBitmap(await bdGiveFile(p), {resizeHeight: 320, resizeQuality: 'medium'}));
  const w = bits.reduce((a, m) => a + m.width, 0), k = Math.min(1, 4000 / w);
  const c = new OffscreenCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(320 * k))), g = c.getContext('2d');
  let x = 0;
  for (const m of bits) { g.drawImage(m, x * k, 0, m.width * k, 320 * k); x += m.width; m.close(); }
  return new File([await c.convertToBlob({type: 'image/png'})], 'board.png', {type: 'image/png'});
}

// ----- «Отправить в…» -----
const BD_UT_EXT = /\.(png|jpe?g|webp|gif)$/i;
// id, ключ названия, many — берёт и несколько картинок
const BD_SEND = [
  {id: 'gen', name: 'bd.toRef', many: true}, {id: 'color', name: 'tab.color', many: true},
  {id: 'mont', name: 'tab.mont', many: true}, {id: 'conv', name: 'tab.conv', many: true}, '-',
  {id: 'bg', name: 'ut.tBg', many: true}, {id: 'up2', name: 'bd.up2', many: true}, {id: 'up4', name: 'bd.up4', many: true},
  {id: 'imgops', name: 'ut.tImg', many: true}, {id: 'banner', name: 'ut.tBanner', many: true}, {id: 'bmake', name: 'ut.tBm'},
  {id: 'fav', name: 'ut.tFav'}, {id: 'pdf', name: 'ut.tPdf', many: true},
];
const bdSendList = () => bdWhole().filter(bdIsImg);
async function bdSend(to) {
  const list = bdSendList();
  if (!list.length) return;
  if (snap.running && /^(conv|banner|pdf|imgops)$/.test(to)) { toast({type: 'warn', title: t('bd.busy'), ttl: 4000}); return; }
  try {
    if (to === 'bg' || to === 'up2' || to === 'up4') { await bdProcess(to, list); return; }
    if (to === 'gen') {
      const files = [];
      for (const p of list.slice(0, GN_REF_MAX)) files.push(await bdGiveFile(p, /\.(png|jpe?g|webp)$/i));
      setTab('gen'); $('gnRefsSec').open = true;
      await gnRefUpload(files);
      if (list.length > files.length) toast({type: 'info', title: t('gn.ref.full'), ttl: 3000});
    } else if (to === 'color') {
      const f = await bdGiveStrip(list);
      setTab('color'); await csPhTake(f);
    } else if (to === 'bmake') {
      const f = await bdGiveFile(list[0]);
      setTab('bmake'); await bmTake(f);
    } else if (to === 'fav') {
      const f = await bdGiveFile(list[0]);
      setTab('util'); await fvTake(f, 'light');
    } else {
      const want = {banner: /\.png$/i, imgops: IM_EXT, pdf: /\.(png|jpe?g|webp)$/i}[to];
      const files = await bdGivePaths(list, want);
      setTab(to);
      if (to === 'conv') { addInfos(files); updateButtons(); }
      else if (to === 'mont') mtAdd(files);
      else if (to === 'banner') bAdd(files);
      else if (to === 'imgops') imAdd(files);
      else if (to === 'pdf') await pdfAddPaths(files.map(f => f.path));
    }
  } catch (e) { say('warn', t('bd.sendFail'), String(e.message || e)); }
}

// «Убрать фон» и «Увеличить» работают прямо с доски: результат ложится рядом с исходной
let bdProcAbort = null;
async function bdProcess(kind, list) {
  if (bdProcAbort) { toast({type: 'warn', title: t('bd.procBusy'), ttl: 3000}); return; }
  const ac = bdProcAbort = new AbortController(), gen = bdf.gen, bg = kind === 'bg', factor = kind === 'up4' ? 4 : 2;
  const stop = {t: t('bd.stop'), keep: true, fn: () => ac.abort()};
  let done = 0, last = '';
  try {
    for (let i = 0; i < list.length && !ac.signal.aborted; i++) {
      const p = list[i];
      toast({id: 'bdproc', type: 'info', title: t(bg ? 'bd.bgRun' : 'bd.upRun'), text: list.length > 1 ? `${i + 1} / ${list.length}` : '', actions: [stop]});
      const [src] = await bdGivePaths([p], BD_UT_EXT);
      const r = bg ? await api('bg-file', {path: src.path, outDir: ''}, ac.signal)
        : await api('up-file', {path: src.path, factor, kind: $('upKind').value, outDir: ''}, ac.signal);
      if (r.aborted) break;
      if (r.error) {
        if (r.needModel) (bg ? bgNeedModel : upNeedModel)(r.error);
        else say('warn', t(bg ? 'gg.bgFail' : 'gg.upFail'), r.error);
        break;
      }
      last = r.path; done++;
      if (gen === bdf.gen) await bdPutNear(r.path, p, gen);
    }
  } finally {
    bdProcAbort = null;
    closeToast('bdproc');
  }
  if (ac.signal.aborted) toast({type: 'warn', title: t('upc.stopped'), ttl: 3000});
  else if (done) toast({type: 'ok', title: t(gen === bdf.gen ? 'bd.procDone' : 'bd.procFiles'), ttl: 6000, actions: [{t: t('bgc.show'), fn: () => api('gen-reveal', {path: last})}]});
}
// новая картинка справа от исходной p, того же размера на поле
async function bdPutNear(path, p, gen) {
  const r = await api('board-info', {paths: [path]});
  const pic = r.pics && r.pics[0];
  if (!pic) return;
  while (bd.act || bd.edit || bd.crop) await new Promise(res => setTimeout(res, 200));   // не вклиниваться в то, что сейчас делают мышью
  if (gen !== bdf.gen || !bdRoom(1)) return;   // пока ждали, открыли другую доску
  const near = bd.items.find(q => q.id === p.id) || p, w = near.w, h = w * pic.h / pic.w;
  const [x, y] = bdSpot(w, h, near.x + near.w + BD_GAP + w / 2, near.y + h / 2);
  const it = {kind: 'img', path: pic.path, pw: pic.w, ph: pic.h, x, y, w, h};
  bdMark(); bdPut([it]); bdChanged();
  if (tab === 'board') bdReveal([it]);
}

// меню под кнопкой r (или у точки щелчка); место — по правилам clQPlace (bdPopAt)
function bdSendMenu(r) {
  const el = $('bdSend');
  if (!r) { el.classList.add('hide'); return; }
  const one = bdSendList().length === 1;
  el.innerHTML = BD_SEND.filter(s => s === '-' || s.many || one).map(s => s === '-' ? '<hr>' : `<button type="button" role="menuitem" data-to="${s.id}"><span>${esc(t(s.name))}</span></button>`).join('');
  el.classList.remove('hide');
  bdPopAt(el, r);
}
function bdSendOn() { return !$('bdSend').classList.contains('hide'); }
$('bdSend').addEventListener('click', e => { const b = e.target.closest('[data-to]'); if (b) { bdSendMenu(null); bdSend(b.dataset.to); } });
document.addEventListener('pointerdown', e => { if (bdSendOn() && !e.target.closest('#bdSend,[data-do=send]')) bdSendMenu(null); }, true);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && bdSendOn()) { bdSendMenu(null); e.stopPropagation(); e.preventDefault(); } }, true);
window.addEventListener('resize', () => bdSendMenu(null));

// ----- принять -----
// «На доску»: пути на диске или файлы из страницы. Вкладка не переключается, доски нет — начинается новая.
let bdTaking = Promise.resolve();
const bdTake = srcs => bdTaking = bdTaking.then(() => bdTakeRun(srcs)).catch(e => say('warn', t('bd.takeFail'), String(e.message || e)));
async function bdTakeRun(srcs) {
  const temps = [], paths = [];
  for (const s of srcs) {
    if (typeof s === 'string') { paths.push(s); continue; }
    const j = await (await fetch('/api/upload?name=' + encodeURIComponent(s.name), {method: 'POST', headers: {'X-Token': TOKEN}, body: s})).json();
    if (!j.path) throw new Error(j.error || s.name);
    paths.push(j.path); temps.push(j.path);
  }
  try {
    await bdReady();
    if (bdf.example && !await bdNew()) throw new Error(t('bd.opening'));   // «Пример» не сохраняется, там это пропало бы
    const gen = bdf.gen, r = await api('board-info', {paths});
    if (r.error || !r.pics) throw new Error(r.error || t('bd.formats'));
    if (r.bad.length) say('warn', t('bd.badTitle'), nameList(r.bad, n => n).join(', '));
    if (!r.pics.length) return;
    while (bd.act || bd.edit || bd.crop) await new Promise(res => setTimeout(res, 200));
    if (gen !== bdf.gen || !bdRoom(r.pics.length)) return;
    const [x, y] = bdWorld(bdv.W / 2, bdv.H / 2);
    const list = bdPlace(r.pics, x, y, true), ids = new Set(list.map(p => p.id));
    bdf.arrived = ids;   // при заходе на доску показать, куда легли
    if (!bdf.path) await bdSave();   // у новой доски имя появляется вместе с файлом
    if (tab === 'board') bdShowArrived();
    else toast({id: 'bdtake', type: 'ok', title: t('bd.taken', {name: bdf.name}), ttl: 6000, actions: [{t: t('bd.show'), primary: true, fn: () => { if (gg.lb) ggLbClose(); setTab('board'); bdHome(false); }}]});   // окно картинки генератора закрыло бы доску
  } finally {
    if (temps.length) api('discard', {paths: temps});   // на доске уже своя копия
  }
}
// открытая доска, а если вкладку ещё не открывали — запись после перезагрузки страницы или новая
async function bdReady() {
  bdInit();
  if (bdf.open) return;
  if (!NEW_RUN) {
    const r = await api('board-state');
    if (!bdf.open && r.doc) bdShow(r);
  }
  if (!bdf.open && !await bdNew()) throw new Error(t('bd.opening'));
}
function bdShowArrived() {
  const ids = bdf.arrived;
  if (!ids || bdHomeOn()) return;
  bdf.arrived = null;
  const list = bd.items.filter(p => ids.has(p.id));
  if (!list.length) return;
  if (list.length === bd.items.length) bdFit(); else bdReveal(list);
  bdSelect(ids, true);
}
// кнопка «На доску» у готовой строки списка: «Убрать фон», «Увеличить», «Пакет картинок», «Баннеры»
document.addEventListener('click', e => { const b = e.target.closest('[data-bd]'); if (b) { e.stopPropagation(); bdTake([b.dataset.bd]); } }, true);
