// ---------- вкладка «Доска»: файл доски, список досок, автосохранение ----------
// Доска сама пишется в свой файл .kboard (boardfile.go). Правка сразу попадает в запись на случай сбоя (board-keep), а файл
// целиком переписывается реже: он весит столько, сколько все картинки. Уход с вкладки, другая доска, закрытие и обновление
// дописывают файл сразу; вопрос появляется, только если записать не вышло.
const bdf = {
  open: false, path: '', name: '', rev: '', bytes: 0,   // path пуст, пока на новой доске ничего нет
  seq: 0, saved: 0,          // номер правки и какая из них уже в файле
  since: 0, last: 0,         // когда появилась первая несохранённая правка; когда писали файл
  timer: 0, keep: 0, job: null, err: '',
  dropped: -1,               // номер правки, которую решили не сохранять
  moving: false,             // идёт переход на другую доску
  arrived: null,             // что положили «На доску» с другой вкладки: показать при заходе (boardlink.js)
  gen: 0,                    // номер открытой доски: ответ, пришедший после перехода, не к ней
  grey: false,               // в миниатюру попали не все картинки
  redone: false,             // и её уже переделывали
  example: false,            // открыта доска «Пример» (boardexample.js): на диск не пишется
  exKeep: false,             // и в ней уже решили оставлять свои картинки
  dir: '', list: [],
};
const BD_FILE = /\.kboard$/i;
const bdHomeOn = () => $('boardView').classList.contains('home');
const bdUnsaved = () => bdf.open && !bdf.example && bdf.seq !== bdf.saved && !!(bdf.path || bd.items.length);

// ----- сохранение -----
// правка доски: зовут bdMark и отмена (board.js)
function bdEdited() {
  if (bdf.seq === bdf.saved) bdf.since = Date.now();
  bdf.seq++;
  clearTimeout(bdf.keep);
  bdf.keep = setTimeout(bdKeepNow, 400);
  bdPlan();
  bdNameShow();
}
// большую доску пишем реже: в среднем не больше 5 МБ в секунду
function bdPlan(ms = Math.max(2000, bdf.last + bdf.bytes / 5000 - Date.now())) {
  if (!bdf.timer) bdf.timer = setTimeout(() => {
    bdf.timer = 0;
    if (!bdUnsaved()) return;
    const small = tab === 'board' && Date.now() - bdf.since < 60000 && bd.items.some(p => bdIsImg(p) && !bdSmall(p) && !bdPic(p).bad.has(BD_LV[0]));
    if (bd.act || bd.crop || small || bd.edit && bd.items.length === 1 && !bd.edit.p.text) bdPlan(700);   // мышь ещё тянет, идёт обрезка (её могут отменить) или на новой доске пока только пустое поле ввода; для миниатюры ждём мелкие копии
    else bdSave();
  }, ms);
}
const BD_FIELDS = ['id', 'kind', 'path', 'x', 'y', 'w', 'h', 'text', 'fs', 'font', 'col', 'crop', 'fx', 'fy', 'rot', 'bw', 'op', 'from', 'to', 'grp', 'lock', 'pts', 'brush', 'print', 'seed', 'shape', 'fill', 'stamp', 'ang', 'turn', 'ord'];   // boardItem в boardfile.go
// предмет для программы. Тоньше сотой программа не берёт (boardItemOK), а полоска в точку высотой, если её уменьшить, тоньше: иначе не записалась бы вся доска
const bdPlain = p => Object.fromEntries(BD_FIELDS.map(k => [k, /^(w|h|fs)$/.test(k) && p[k] < .01 ? .01 : p[k]]));
const bdDoc = () => ({
  items: bd.items.filter(p => p.kind !== 'text' || p.text.trim()).map(bdPlain),   // текст, который ещё не начали набирать, не пишем
  view: {x: bdv.x + bdv.W / 2 / bdv.z, y: bdv.y + bdv.H / 2 / bdv.z, z: bdv.z},
});
// строго по очереди: ранняя запись не должна лечь поверх поздней
let bdKeepLast = Promise.resolve();
function bdKeepSend(body) {
  clearTimeout(bdf.keep); bdf.keep = 0;
  return bdKeepLast = bdKeepLast.then(() => api('board-keep', body));
}
async function bdKeepNow() {
  if (bdf.open && !bdf.example) await bdKeepSend({path: bdf.path, name: bdf.name, rev: bdf.rev, dirty: bdUnsaved(), doc: bdDoc()});
}
const bdKeepDrop = () => bdKeepSend({});

const bdSmall = p => bdv.pics.get(bdKey(p))?.im.get(BD_LV[0]);
function bdThumb() {
  bdf.grey = false;
  if (!bd.items.length) return '';
  const c = document.createElement('canvas'), g = c.getContext('2d'), b = bdBox(bd.items), W = c.width = 480, H = c.height = 300;
  const k = Math.min(1, (W - 24) / (b.x1 - b.x0), (H - 24) / (b.y1 - b.y0));
  g.fillStyle = bdv.col.bg || '#17171a'; g.fillRect(0, 0, W, H);
  g.translate(W / 2 - (b.x0 + b.x1) / 2 * k, H / 2 - (b.y0 + b.y1) / 2 * k); g.scale(k, k);
  g.imageSmoothingQuality = 'medium';
  for (const p of bd.items) {
    if (!bdIsImg(p)) { bdDrawItem(g, p, k, 0); if (bdOwnOf(p) && bdOwns.get(p.path)?.ld) bdf.grey = true; continue; }   // свой принт ещё грузится
    const m = bdSmall(p);
    if (m) bdPicTo(g, m, p);
    else { bdf.grey = true; g.fillStyle = '#7778'; bdTurned(g, p, () => g.fillRect(p.x, p.y, p.w, p.h)); }
  }
  return c.toDataURL('image/jpeg', .8).split(',')[1];
}

// true — всё в файле. as — спросить, куда
async function bdSave(as) {
  while (bdf.job) await bdf.job;
  if (!as && !bdUnsaved()) return true;
  clearTimeout(bdf.timer); bdf.timer = 0;
  bdf.job = bdSaveRun(as);
  bdNameShow();
  try { return await bdf.job; } finally { bdf.job = null; bdNameShow(); }
}
async function bdSaveRun(as) {
  const seq = bdf.seq, r = await api('board-save', {as: !!as, path: bdf.path, name: bdf.name, rev: bdf.rev, thumb: bdThumb(), doc: bdDoc()});
  if (r.error) {
    bdf.last = Date.now();
    if (bdUnsaved()) bdPlan(15000);   // диск могли подключить обратно
    if (as || bdf.err !== r.error) toast({id: 'bdsave', type: 'err', title: t('bd.saveFailed'), text: esc(r.error), actions: [{t: t('bd.saveAs'), fn: () => dialog(() => bdSave(true))}]});
    bdf.err = r.error;
    return false;
  }
  if (!r.path) return false;   // передумали в диалоге
  if (r.fork) toast({type: 'warn', title: t('bd.forkTitle'), text: esc(t('bd.fork', {name: r.name})), ttl: 0});
  Object.assign(bdf, {path: r.path, name: r.name, rev: r.rev, bytes: r.bytes, example: false, saved: seq, last: Date.now(), since: Date.now(), err: ''});
  closeToast('bdsave');
  if (as) toast({type: 'ok', title: t('bd.saved'), text: esc(r.name), ttl: 4000});
  bdNameShow();
  await bdKeepNow();
  if (bdf.grey && !bdf.redone && tab === 'board') { bdf.grey = false; bdf.redone = true; bdEdited(); }   // один раз: картинки догрузятся, и миниатюра станет полной
  return true;
}
// дописать перед уходом с доски. false — остаёмся: передумали или сохранить не вышло
async function bdLeave() {
  bdActCancel();
  while (bdUnsaved() && bdf.dropped !== bdf.seq) {
    if (await bdSave()) continue;
    if (askDone) return false;
    const a = await askBox(t('bd.lostTitle'), t('bd.lostText', {name: bdf.name, err: bdf.err}), [
      {id: 'cancel', text: t('close.cancel')},
      {id: 'drop', text: t('close.drop')},
      {id: 'as', text: t('bd.saveAs'), primary: true},
    ]);
    if (a === 'drop') { bdf.dropped = bdf.seq; return true; }
    if (a !== 'as' || !await bdSave(true)) return false;
  }
  return true;
}

// ----- переход между досками -----
// d — ответ board-open или board-state; без него новая пустая. Память прошлой доски освобождается целиком
function bdShow(d) {
  bdShowStop();
  bdWipe();
  clearTimeout(bdf.timer); clearTimeout(bdf.keep);
  const items = d?.doc?.items || [], v = d?.doc?.view, lost = d?.lost || 0;
  Object.assign(bd, {items, sel: new Set(), undo: [], redo: [], nextId: items.reduce((a, p) => Math.max(a, p.id + 1), 1)});
  // часть картинок не прочиталась: прежний файл не трогаем, доска сохранится рядом под новым именем
  Object.assign(bdf, {open: true, path: lost ? '' : d?.path || '', name: d?.name || t('bd.newName'), rev: d?.rev || '', bytes: d?.bytes || 0,
    seq: 0, saved: 0, dropped: -1, since: Date.now(), last: 0, timer: 0, keep: 0, err: '', grey: false, redone: false, gen: bdf.gen + 1, example: !!d?.example, exKeep: false});
  bdf.arrived = null;
  bdSort();
  closeToast('bdsave');
  bdHome(false);
  bdResize();
  if (v) { bdv.z = v.z; bdv.x = v.x - bdv.W / 2 / v.z; bdv.y = v.y - bdv.H / 2 / v.z; bdTouch(); } else bdFit();
  bdChanged(); bdNameShow();
  if (lost) say('warn', t('bd.partTitle'), t('bd.part', {n: tn(lost, 'n.pics')}));
  if (bdf.example) bdKeepDrop();   // запись о прошлой доске не должна вернуться после перезагрузки
  else if (d && (lost || d.dirty)) bdEdited();
  else bdKeepNow();
}
async function bdMove(fn) {
  if (bdf.moving) return false;
  bdf.moving = true; bdNameShow();
  try { return await fn(); } finally { bdf.moving = false; bdNameShow(); }
}
const bdNew = () => bdMove(async () => {
  if (bdf.open && !bdf.example && !bdf.path && !bd.items.length) { bdHome(false); return true; }   // уже новая и пустая
  if (!await bdLeave()) return false;
  bdShow();
  return true;
});
const bdOpen = path => bdMove(async () => {
  if (!path) {
    const r = await api('board-pick');
    if (r.error) say('err', t('bd.openFailed'), r.error);
    if (!(path = r.path)) return false;
  }
  if (bdf.open && path === bdf.path) { bdHome(false); return true; }
  if (!await bdLeave()) return false;
  const r = await api('board-open', {path});
  if (r.error) { say('err', t('bd.openFailed'), r.error); if (bdHomeOn()) bdListLoad(); return false; }
  if (!await bdLeave()) return false;   // пока файл читался, прежнюю доску могли поправить
  bdShow(r);
  return true;
});
const bdSaveAs = () => dialog(() => bdMove(() => bdSave(true)));

// ----- название -----
function bdNameShow() {
  const un = bdUnsaved(), el = $('bdName');
  $('bdNameT').textContent = bdf.moving ? t('bd.opening') : bdf.name;
  $('bdOwn').classList.toggle('hide', !bdf.example);
  el.classList.toggle('dirty', un);
  el.classList.toggle('err', un && !!bdf.err);
  el.title = !bdf.open ? '' : bdf.example ? t('bd.exTitle') : bdf.err && un ? t('bd.saveFailed') : un ? t('bd.saving') : bdf.path || t('bd.notYet');
}
function bdRename() {
  bdMenu(false);
  const inp = $('bdNameIn');
  inp.value = bdf.name;
  $('bdName').classList.add('hide'); inp.classList.remove('hide');
  inp.focus(); inp.select();
}
async function bdRenameEnd(ok) {
  const inp = $('bdNameIn'), name = inp.value.trim();
  if (inp.classList.contains('hide')) return;
  inp.classList.add('hide'); $('bdName').classList.remove('hide');
  if (!ok || !name || name === bdf.name) return;
  await bdMove(async () => {
    while (bdf.job) await bdf.job;
    if (bdf.path) {
      // как запись файла: автосохранение ждёт, иначе доска появилась бы ещё и под прежним именем
      const ok = await (bdf.job = (async () => {
        const r = await api('board-rename', {path: bdf.path, name});
        bdf.job = null;
        if (r.error) { say('err', t('bd.renameFailed'), r.error); return false; }
        bdf.path = r.path; bdf.name = r.name;
        return true;
      })());
      if (!ok) return;
    } else bdf.name = name;
    await bdKeepNow();
  });
}
$('bdNameIn').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); bdRenameEnd(e.key === 'Enter'); } });
$('bdNameIn').addEventListener('blur', () => bdRenameEnd(true));

// ----- список досок: экран и меню у названия -----
function bdWhen(ms) {
  const d = new Date(ms), now = new Date(), loc = lang === 'ru' ? 'ru-RU' : 'en-GB';
  if (d.toDateString() === now.toDateString()) return t('bd.today', {time: d.toLocaleTimeString(loc, {hour: '2-digit', minute: '2-digit'})});
  return d.toLocaleDateString(loc, {day: 'numeric', month: 'long', ...(d.getFullYear() === now.getFullYear() ? {} : {year: 'numeric'})});
}
// имена и пути чужие: в разметку только через esc
const BD_STAR = '<svg viewBox="0 0 24 24"><path d="m12 3.500 2.600 5.400 5.900.8-4.300 4.100 1 5.900-5.200-2.800-5.200 2.800 1-5.900L3.500 9.700l5.900-.8z"/></svg>';
const bdTilePic = b => `<span class="bd-pic"><img src="/board-thumb?t=${TOKEN}&amp;v=${b.mod}&amp;p=${encodeURIComponent(b.path)}" alt="" loading="lazy" onerror="this.remove()"></span>`;
const bdRecentRow = b => `<button type="button" class="bd-row" data-path="${esc(b.path)}" title="${esc(b.path)}">${bdTilePic(b)}<span><b>${esc(b.name)}</b><small>${esc(bdWhen(b.mod))}</small></span>${b.pin ? BD_STAR : ''}</button>`;
const bdAct = (act, b, title, svg, on) => `<button type="button" data-act="${act}" data-of="${esc(b.path)}"${on ? ' class="on"' : ''} title="${esc(title)}" aria-label="${esc(title + ': ' + b.name)}">${svg}</button>`;
const bdTile = b => `<div class="bd-cell"><button type="button" class="bd-tile${b.path === bdf.path ? ' on' : ''}" data-path="${esc(b.path)}" title="${esc(b.path)}">` +
  `${bdTilePic(b)}<b>${esc(b.name)}</b><small>${esc(bdWhen(b.mod))}</small></button>` +
  `<div class="bd-acts">${bdAct('del', b, t('bd.del'), `<svg viewBox="0 0 24 24">${BD_ICO.del}</svg>`)}${bdAct('pin', b, t(b.pin ? 'bd.unpin' : 'bd.pin'), BD_STAR, b.pin)}</div></div>`;
function bdListShow() {
  $('bdTiles').innerHTML = `<button type="button" class="bd-tile bd-plus" data-new><span class="bd-pic"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></span><b>${t('bd.newName')}</b></button>` + bdf.list.map(bdTile).join('') +
    `<button type="button" class="bd-tile bd-plus${bdf.example ? ' on' : ''}" data-do="example"><span class="bd-pic"><svg viewBox="0 0 24 24"><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/></svg></span><b>${t('bd.exName')}</b><small>${t('bd.exTile')}</small></button>`;
  $('bdRecent').innerHTML = bdf.list.filter(b => b.path !== bdf.path).slice(0, 6).map(bdRecentRow).join('');
  $('bdRecentH').classList.toggle('hide', !$('bdRecent').children.length);
  $('bdDir').textContent = $('bdDir').title = bdf.dir;
  $('bdBack').classList.toggle('hide', !bdf.open);
}
async function bdListLoad() {
  const r = await api('board-list');
  if (r.error || !r.list) return;
  bdf.dir = r.dir; bdf.list = r.list;
  bdListShow();
  if (!$('bdMenu').classList.contains('hide')) bdMenuPlace();
}
async function bdPinBoard(b) {
  const r = await api('board-pin', {path: b.path, on: !b.pin});
  if (r.error) say('err', t('bd.pinFailed'), r.error);
  await bdListLoad();
}
async function bdDelBoard(b) {
  if (bdf.moving || await askBox(t('bd.delT', {name: b.name}), t(b.hard ? 'bd.delHard' : 'bd.delD'), [
    {id: 'cancel', text: t('close.cancel')},
    {id: 'del', text: t('kh.del'), primary: true},
  ]) !== 'del') return;
  await bdMove(async () => {
    const mine = () => bdf.open && bdf.path.toLowerCase() === b.path.toLowerCase();
    while (bdf.job) await bdf.job;
    // как запись файла: автосохранение ждёт, иначе удалённая доска записалась бы заново
    await (bdf.job = (async () => {
      const r = await api('board-delete', {path: b.path});
      if (r.error) say('err', t('bd.delFailed'), r.error);
      else if (mine()) bdClose();
      bdf.job = null;
    })());
  });
  await bdListLoad();
}
// открытую доску удалили: остаётся список
function bdClose() {
  bdWipe();
  clearTimeout(bdf.timer); clearTimeout(bdf.keep);
  Object.assign(bd, {items: [], sel: new Set(), undo: [], redo: [], nextId: 1});
  Object.assign(bdf, {open: false, path: '', name: '', rev: '', bytes: 0, seq: 0, saved: 0, timer: 0, keep: 0, err: '', grey: false, arrived: null, gen: bdf.gen + 1});
  closeToast('bdsave');
  bdKeepDrop();
  bdHome(true); bdChanged();
}
function bdHome(on) {
  bdMenu(false); bdFindClose(); bdAlignMenu(null); bdSlidesOff();
  if (on) bdShowStop();
  if (on) { bdActCancel(); if (bdDrawing()) bdTool('select'); bdListShow(); }
  if (on !== bdHomeOn()) { $('boardView').classList.toggle('home', on); if (tab === 'board') tourCtxChanged(); }   // шаги тура видны только на самой доске
}
async function bdHomeOpen() {
  bdHome(true);
  await bdSave();   // чтобы дата и миниатюра были свежие
  await bdListLoad();
}
// меню ставим под названием; не влезает — выше края окна не выходит, а прокручивается (правила clQPlace в color.js)
function bdMenuPlace() {
  const m = $('bdMenu'), hero = document.querySelector('.hero'), minTop = (hero ? hero.getBoundingClientRect().bottom : 0) + 8;
  m.style.maxHeight = '';
  const r = $('bdName').parentElement.getBoundingClientRect(), top = Math.max(minTop, r.bottom + 6);
  m.style.maxHeight = Math.max(80, window.innerHeight - top - 8) + 'px';
  m.style.left = Math.max(8, Math.min(r.left, window.innerWidth - m.offsetWidth - 8)) + 'px';
  m.style.top = top + 'px';
}
function bdMenu(on) {
  $('bdMenu').classList.toggle('hide', !on);
  $('bdName').setAttribute('aria-expanded', on);
  if (!on) return;
  bdListShow(); bdMenuPlace();
  bdSave().then(bdListLoad);
}
$('bdName').onclick = () => { if (!bdf.moving) bdMenu($('bdMenu').classList.contains('hide')); };
document.addEventListener('pointerdown', e => { if (!e.target.closest('#bdMenu,#bdName')) bdMenu(false); }, true);
window.addEventListener('blur', () => bdMenu(false));
window.addEventListener('resize', () => bdMenu(false));
const BD_MENU = {
  example: () => bdExample(), new: bdNew, open: () => dialog(() => bdOpen()), as: bdSaveAs, rename: bdRename, all: bdHomeOpen, back: () => bdHome(false),
  dir: () => dialog(async () => {
    const r = await api('board-dir');
    if (r.error) say('err', t('bd.dirFailed'), r.error);
    if (r.dir) await bdListLoad();
  }),
};
for (const id of ['bdMenu', 'bdHome']) $(id).addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (id === 'bdMenu') bdMenu(false);
  if (b.dataset.act) {
    const of = bdf.list.find(l => l.path === b.dataset.of);
    if (of) (b.dataset.act === 'pin' ? bdPinBoard : bdDelBoard)(of);
  } else if (b.dataset.path) bdOpen(b.dataset.path);
  else if ('new' in b.dataset) bdNew();
  else BD_MENU[b.dataset.do]?.();
});

// ----- начало и конец работы -----
// первый заход на вкладку: перезагрузка страницы возвращает доску, новый запуск показывает список, а без досок — пустую новую
async function bdStart() {
  $('boardView').classList.add('home');
  if (!NEW_RUN) {
    const r = await api('board-state');
    if (bdf.open) return;
    if (r.doc) { bdShow(r); return; }
  }
  await bdListLoad();
  if (bdf.open || bdf.moving) return;
  if (bdf.list.length) { bdListShow(); return; }
  // первый раз вместо пустой доски — «Пример»; вернуть его можно из списка досок
  await tourS.loaded;
  if (bdf.open || bdf.moving) return;
  if (!tourSeen('bd.example') && await bdExample()) tourMark(['bd.example']);
  else if (!bdf.open) bdShow();
}
// двойной щелчок по .kboard в Проводнике (poll.js)
async function bdIncoming(path) {
  bdStarted = true;   // не открывать по дороге список досок
  setTab('board');
  await bdOpen(path);
  if (!bdf.open) await bdStart();   // не прочитался: обычный первый экран
}
// после сбоя: правки, которые не успели попасть в файл (session.js)
async function bdRecover(r) {
  if (!r.doc) return;
  if (!r.crashed || !r.dirty || await askBox(t('bd.backTitle'), t('bd.backText', {name: r.name}), [
    {id: 'cancel', text: t('restore.no')},
    {id: 'restore', text: t('restore.yes'), primary: true},
  ]) !== 'restore') { if (!bdf.open) bdKeepDrop(); return; }
  if (bdf.open && !await bdLeave()) return;   // пока висел вопрос о монтаже, доску уже могли открыть
  bdf.open = true;   // чтобы заход на вкладку не показал список
  setTab('board');
  bdShow(r);
}
