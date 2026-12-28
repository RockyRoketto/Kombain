// ---------- «Подготовить для просмотра»: композиция, сведённая в один файл (compcopy.go) ----------
// Копия подменяет в просмотре содержимое композиции одним клипом: mvcDoc отдаёт вместо её дорожек дорожку с этим клипом, и дальше всё идёт
// как у обычной композиции: время, скорость, громкость, рамка, переходы. Ролик, снимок кадра, миниатюры и волна о копии не знают.
// Ключ копии считает программа по содержимому и файлам. Правка внутри (или во вложенной) сразу возвращает живой вариант, отмена правки — копию.
// Состояние: none — копии нет, stale — была, но содержимое изменили, busy — готовится, ready — играет.
const mvCopies = {map: new Map(), timer: 0};   // map: id композиции → {sig, state, key, pct, had, doc, timer}
const cpSig = id => cmSig(id) + '|' + tkFps();
const cpState = id => (mvCopies.map.get(id) || {}).state || 'none';
// есть ли что готовить: у композиции из одних звуков картинки нет
const cpCan = id => { const d = tkCompOf(id); return !!d && cmDur(d) > 0 && cmHasKind(id, 'v'); };
const cpProject = id => mtProject(tkCompOf(id)).project;
// дорожки композиции для просмотра
function mvcDoc(id) {
  const o = mvCopies.map.get(id);
  return o && o.state === 'ready' && o.doc ? o.doc : tkCompOf(id);
}
function cpOn(id, o, key) {
  const d = tkCompOf(id), dur = cmDur(d), q = mvDocDims(d);
  o.state = 'ready'; o.key = key; o.had = true;
  o.doc = {id, copy: key, canvas: {w: q.w, h: q.h}, tracks: [{kind: 'v', clips: [{id: 'c', copy: key, snd: cmHasKind(id, 'a'), path: '', at: 0, from: 0, len: dur, src: dur, speed: 1, reverse: false, x: 0, y: 0, w: 1, h: 1}]}]};
}
function cpOff(o) {
  clearTimeout(o.timer);
  if (o.state === 'busy' && o.key) o.stop = api('comp-copy', {do: 'stop', key: o.key});
  o.state = o.had ? 'stale' : 'none';
  o.key = ''; o.doc = null; o.pct = 0;
}
// Содержимое могло поменяться (cmFresh): копия, которая ему не соответствует, снимается сразу, поиск готовой чуть позже
function cpFresh() {
  for (const [id, o] of mvCopies.map) {
    if (tkCompOf(id) && o.sig === cpSig(id)) continue;
    cpOff(o);
    o.sig = '';
    if (!tkCompOf(id)) mvCopies.map.delete(id);
  }
  clearTimeout(mvCopies.timer);
  if (tkComps.length) mvCopies.timer = setTimeout(cpLook, 300);
}
// Нет ли уже готовой: после отмены правки, в открытом заново проекте
async function cpLook() {
  for (const {id} of tkCompDocs()) {
    const sig = cpSig(id);
    let o = mvCopies.map.get(id);
    if (!o) mvCopies.map.set(id, o = {sig: '', state: 'none', key: '', pct: 0, had: false, doc: null, timer: 0});
    if (o.sig === sig || !cpCan(id)) continue;
    o.sig = sig;
    const r = await api('comp-copy', {project: cpProject(id)});
    if (mvCopies.map.get(id) !== o || o.sig !== sig || o.state === 'busy') continue;
    if (r.ready || r.busy) cpTake(id, o, r);
  }
  cpShow();
}
// ответ программы о копии
function cpTake(id, o, r) {
  clearTimeout(o.timer);
  if (r.ready) {
    cpOn(id, o, r.key);
    mtCopies();
    mvShow();
  } else if (r.busy) {
    Object.assign(o, {state: 'busy', key: r.key, pct: r.pct || 0});
    o.timer = setTimeout(() => cpPoll(id, o), 400);
  } else {
    o.key = '';   // останавливать уже нечего
    cpOff(o);
    if (r.error) say('err', t('cp.failed'), r.error);
  }
  cpShow();
}
async function cpPoll(id, o) {
  const key = o.key, r = await api('comp-copy', {key});
  if (mvCopies.map.get(id) === o && o.state === 'busy' && o.key === key) cpTake(id, o, r);
}
async function cpMake(id) {
  if (!cpCan(id) || cpState(id) === 'busy' || cpState(id) === 'ready') return;
  const sig = cpSig(id), o = mvCopies.map.get(id) || {had: false, doc: null, timer: 0};
  mvCopies.map.set(id, o);
  Object.assign(o, {sig, state: 'busy', key: '', pct: 0});
  cpShow();
  await o.stop;   // отмена прошлой подготовки не должна прийти позже нового запуска
  if (o.sig !== sig || o.state !== 'busy') return;
  const r = await api('comp-copy', {do: 'make', project: cpProject(id)});
  if (mvCopies.map.get(id) !== o || o.sig !== sig || o.state !== 'busy') {   // пока отвечали, содержимое поменяли или нажали «Отменить»
    if (r.busy) api('comp-copy', {do: 'stop', key: r.key});
    return;
  }
  cpTake(id, o, r);
}
function cpStop(id) {
  const o = mvCopies.map.get(id);
  if (o && o.state === 'busy') { cpOff(o); cpShow(); }
}
const cpToggle = id => cpState(id) === 'busy' ? cpStop(id) : cpMake(id);
// Копии стёрты или открыт другой проект. Содержимое не менялось, поэтому это не «устарела», а «копии нет»
function cpReset() {
  clearTimeout(mvCopies.timer);
  for (const o of mvCopies.map.values()) { o.had = false; cpOff(o); }
  mvCopies.map.clear();
  cmSnds.clear();
}
// файл копии пропал: дальше живой вариант
function cpLost(key) {
  for (const o of mvCopies.map.values()) if (o.key === key && o.state === 'ready') { o.had = false; cpOff(o); }
  mvShow();
  cpShow();
}
const cpLabel = id => t({none: 'cp.make', stale: 'cp.again', busy: 'cp.stop', ready: 'cp.make'}[cpState(id)]);
const cpText = id => t({none: 'cm.viewLive', stale: 'cp.stale', busy: 'cp.busy', ready: 'cp.ready'}[cpState(id)], {pct: Math.round((mvCopies.map.get(id) || {}).pct || 0)});
// строка меню клипа и строки в окне файлов
const cpItem = id => ({label: cpLabel(id), title: t('cp.tip'), off: cpState(id) === 'ready' || !cpCan(id), run: () => cpToggle(id)});
function cpShow() {
  const c = cmOne();
  if (c && tab === 'mont') mtCompFill();
}
$('mtCompCopy').onclick = () => { const c = cmOne(); if (c) cpToggle(c.comp); };

// ---------- <video> с копией ----------
const cpKey = c => 'copy|' + c.copy;
function cpAttach(v, c, cb) {
  const fail = () => { if (v.getAttribute('src')) cpLost(c.copy); }, meta = () => cb.ready();
  v.addEventListener('error', fail);
  v.addEventListener('loadedmetadata', meta);
  v.src = mediaUrl('') + '&copy=' + c.copy;
  return () => {
    v.removeEventListener('error', fail);
    v.removeEventListener('loadedmetadata', meta);
    v.pause(); v.removeAttribute('src'); v.load();
  };
}
// Нет ещё первого кадра копии: на холсте остаётся то, что было (живой вариант или прошлый кадр)
function cpWaits(n) {
  if (!n.d.copy) return false;
  const c = n.d.tracks[0].clips[0];
  if (!mvShown(c, n.t)) return false;
  const e = mv.pool.find(p => p.clip === mvcKey(n, c));
  return !e || !e.ready || e.el.readyState < 2;
}
