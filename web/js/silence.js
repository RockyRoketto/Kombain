// ---------- «Вырезать паузы» ----------
// Панель на месте инспектора: дорожки остаются на виду, и паузы видны на клипе до удаления. Громкость файла частыми
// замерами даёт silence.go, паузы считаются здесь. Времена пауз — секунды монтажа, поэтому скорость и реверс уже учтены.
const SC_KEY = 'konv9000.pauses';
const SC_ROWS = {th: {id: 'scTh', lo: -70, hi: -10}, min: {id: 'scMin', lo: .1, hi: 5, def: .5}, pre: {id: 'scPre', lo: 0, hi: 1, def: .1}, post: {id: 'scPost', lo: 0, hi: 1, def: .2}};
const SC_JOIN = .06, SC_CLICK = .08;   // провал короче не разрывает фразу; звук короче — щелчок, а не речь
const sc = {on: false, clips: [], lv: new Map(), th: null, set: null, keep: [], list: [], ready: false, err: '', run: 0, listen: false, loud: new Map()};
// clips: {id, path} выбранного звука; th: null — порог подбирается каждому файлу; keep: {id, s} — оставленные паузы, секунда файла в их середине

const scOpened = () => sc.on;
const scTh = path => sc.th ?? (sc.lv.get(path) || {}).auto ?? -40;
const scLive = () => sc.clips.map(x => { const c = tkById(x.id); return c && cmSndOf(c) === x.path ? c : null; }).filter(Boolean);
function scSettings() {
  let o = {};
  try { o = JSON.parse(storeGet(SC_KEY)) || {}; } catch (e) {}
  const s = {pic: o.pic === true, close: o.close === true, follow: o.follow !== false};   // сразу режется только звук, и на месте пауз пусто: голос не съезжает с картинки
  for (const k of ['min', 'pre', 'post']) s[k] = Number.isFinite(o[k]) ? Math.min(Math.max(o[k], SC_ROWS[k].lo), SC_ROWS[k].hi) : SC_ROWS[k].def;
  return s;
}

// ---------- расчёт ----------
// громкие места файла, секунды файла
function scLoud(path) {
  const q = sc.lv.get(path), th = scTh(path), key = th + '|' + path;
  if (!q) return [];
  if (sc.loud.has(key)) return sc.loud.get(key);
  const out = [], join = Math.round(SC_JOIN * q.rate);
  for (let i = 0; i < q.lv.length; i++) {
    if (q.lv[i] < th) continue;
    const last = out[out.length - 1];
    if (last && i - last[1] <= join) last[1] = i + 1; else out.push([i, i + 1]);
  }
  const res = out.filter(([a, b]) => b - a >= SC_CLICK * q.rate).map(([a, b]) => [a / q.rate, b / q.rate]);
  if (sc.loud.size > 40) sc.loud.clear();
  sc.loud.set(key, res);
  return res;
}
// Паузы связанных клипов: [[a, b]]. Звук есть хотя бы в одном из них — это не пауза. У краёв клипа отступа нет: там нечего беречь.
function scPauses(clips) {
  const s = sc.set, from = Math.min(...clips.map(c => c.at)), to = Math.max(...clips.map(tkEnd)), out = [];
  const loud = dkMerge(clips.flatMap(c => scLoud(cmSndOf(c)).map(x => dkOnTrack(c, x)).filter(Boolean)), 0);
  if (!loud.length) return out;   // весь клип тихий: порог не тот, а не клип лишний
  let p = from;
  for (const [a, b] of [...loud, [to, to]]) {
    if (a - p >= s.min - 1e-6) {
      const x = p > from ? tkRound(p + s.post) : from, y = a < to ? tkRound(a - s.pre) : to;
      if (y - x >= 1.5 / tkFps()) out.push([x, y]);
    }
    p = Math.max(p, b);
  }
  return out;
}
// [{ids: клипы, которые режутся вместе, a, b, keep: номер в sc.keep или -1}] по порядку
function scFind() {
  const groups = new Map(), out = [];
  for (const c of scLive()) { const k = c.link ? 'l' + c.link : c.id; groups.has(k) ? groups.get(k).push(c) : groups.set(k, [c]); }
  for (const clips of groups.values()) {
    const ids = sc.set.pic ? tkIds(clips[0]) : clips.map(c => c.id);
    const own = ids.map(tkById), frame = 1 / tkFps();
    for (const [a, b] of scPauses(clips)) {
      if (!own.some(c => Math.min(b, tkEnd(c)) - Math.max(a, c.at) > frame - 1e-6)) continue;   // пусто: эту паузу уже вырезали
      const keep = sc.keep.findIndex(k => clips.some(c => { if (c.id !== k.id) return false; const x = c.at + kfTime(c, k.s); return x >= a && x < b; }));
      out.push({ids, a, b, keep, clip: clips[0]});
    }
  }
  return out.sort((p, q) => p.a - q.a);
}
const scCuts = () => sc.list.filter(p => p.keep < 0);

// ---------- вырезание ----------
const scGone = cuts => { const list = dkMerge(cuts.map(p => [p.a, p.b]), 0); return x => list.reduce((n, [a, b]) => n + Math.max(Math.min(x, b) - a, 0), 0); };
// связанные клипы ездят вместе: [[клип, …]] по порядку начала
function scUnits() {
  const m = new Map();
  for (const c of tkClips()) { const k = c.link ? 'l' + c.link : c.id; m.has(k) ? m.get(k).push(c) : m.set(k, [c]); }
  return [...m.values()].map(u => ({u, at: Math.min(...u.map(c => c.at))})).sort((p, q) => p.at - q.at);
}
// какие дорожки сдвигаются: все незапертые или только те, где режем
const scRows = (ids, follow) => tkTracks.filter(tr => !tr.lock && (follow || tr.clips.some(c => ids.has(c.id))));
// режется только звук: видео и всё, что с ним связано, стоит на месте, за речью едут звук и титры
const scMoves = (u, rows, pic) => u.some(c => rows.includes(tkTrackOf(c))) && (pic || u.every(c => c.text || tkTrackOf(c).kind === 'a'));
// Режется только звук. У видео со звуком в одном клипе звук сначала отделяется. Куски сомкнутся — с картинкой им больше не по пути.
function scSoundOnly(ids, close) {
  return ids.map(id => {
    let c = tkById(id);
    if (tkTrackOf(c).kind === 'v') { const v = c; tkAddSound(v, tkNext++); c = tkGroup(v).find(o => o !== v) || v; }
    if (close) delete c.link;
    return c.id;
  });
}
// keepLink: куски остаются связаны с тем, с чем был связан целый клип
function scCutGroup(ids, cuts, keepLink) {
  const link = keepLink && tkById(ids[0]).link;
  const first = tkNext, own = new Set(ids), half = .5 / tkFps(), mine = tr => tr.clips.filter(c => own.has(c.id) || c.id >= first);
  for (const p of cuts) for (const x of [p.a, p.b]) tkSplitAll(tkTracks.flatMap(mine).filter(c => x > c.at && x < tkEnd(c)), x);
  for (const tr of tkTracks) {
    const list = mine(tr).sort((p, q) => p.at - q.at);
    if (!list.length) continue;
    const dead = new Set(list.filter(c => cuts.some(p => c.at >= p.a - half && tkEnd(c) <= p.b + half))), left = list.filter(c => !dead.has(c));
    // тихий край ушёл вместе с плавностью, анимацией и переходом: они остаются у нового края
    const move = (from, to, fade, trans, side) => {
      if (!to || from === to) return;
      if (from[fade]) to[fade] = from[fade];
      if (from[trans]) to[trans] = from[trans];
      if (from.anim && from.anim[side]) to.anim = {...to.anim, [side]: from.anim[side]};
    };
    move(list[0], left[0], 'fadeIn', 'trIn', 'i');
    move(list[list.length - 1], left[left.length - 1], 'fadeOut', 'trOut', 'o');
    tr.clips = tr.clips.filter(c => !dead.has(c));
    if (link) for (const c of left) c.link = link;
    left.forEach(c => tkSel.add(c.id));   // первого куска могло не остаться: выделение переходит к тем, что есть
  }
}
// Каждый клип едет влево на столько, сколько вырезано до его начала; длина не меняется, поэтому музыка остаётся целой.
// Впереди на дорожке кто-то стоит — сдвигается, насколько влезет.
function scClose(rows, gone, pic) {
  const home = new Map(tkTracks.flatMap(tr => tr.clips.map(c => [c, tr])));
  for (const {u, at} of scUnits()) {
    if (!scMoves(u, rows, pic)) continue;
    let d = gone(at);
    for (const c of u) d = Math.min(d, c.at - home.get(c).clips.reduce((m, o) => !u.includes(o) && o.at < c.at ? Math.max(m, tkEnd(o)) : m, 0));
    if (d > 1e-6) for (const c of u) c.at = Math.max(+(c.at - d).toFixed(6), 0);
  }
}
function scFollow(gone, pic) {
  const to = x => +(x - gone(x)).toFixed(4);
  tkMarkers = [...new Set(tkMarkers.map(to))];
  if (pic && tkIn !== null) tkIn = to(tkIn);
  if (pic && tkOut !== null) tkOut = to(tkOut);
  if (tkOut !== null && tkOut <= (tkIn || 0)) tkOut = null;
  if (!tkSubs || !tkSubs.cues) return;
  tkSubs = {...tkSubs, cues: tkSubs.cues.map(q => gone(q.b) ? {...q, a: to(q.a), b: to(q.b), ...(q.w ? {w: q.w.map(to)} : {})} : q).filter(q => q.b - q.a > .02)};   // реплика целиком в паузе уходит с ней
  mtCueNone();
}
function scGo() {
  const cuts = scCuts();
  if (!cuts.length || !sc.ready) return;
  const total = scApply(cuts, sc.set, scShut);
  if (total) say('ok', t('sc.title'), t('sc.done', {n: tn(cuts.length, 'sc.pauses'), time: scSec(total)}));
}
// Общее с «Монтажом по тексту» (textcut.js). shut закрывает панель, first — что сделать тем же шагом отмены до сдвига. Ответ — сколько секунд ушло, 0 — не вышло.
function scApply(cuts, {pic, close, follow}, shut, first) {
  mvPause();
  const ids = new Set(cuts.flatMap(p => p.ids)), gone = scGone(cuts), rows = scRows(ids, follow);
  if (close && tkShiftStuck(scUnits().filter(({u, at}) => gone(at) > TK_EPS && scMoves(u, rows, pic)).flatMap(x => x.u))) return 0;
  if ([...ids].some(id => tkLocked(tkById(id)))) { tkShiftStuck(tkClips()); return 0; }
  const total = gone(Infinity), byGroup = new Map();
  for (const p of cuts) { const k = p.ids.join(); byGroup.has(k) ? byGroup.get(k).push(p) : byGroup.set(k, [p]); }
  shut();
  tkDo(() => {
    if (first) first();
    for (const list of byGroup.values()) scCutGroup(pic ? list[0].ids : scSoundOnly(list[0].ids, close), list, !pic && !close);
    tkTidyLinks();   // до сдвига: у кусков уже свои пары
    if (close) {
      scClose(rows, gone, pic);
      if (follow) scFollow(gone, pic);
      tkAt = tkRound(Math.max(tkAt - gone(tkAt), 0));
    }
  });
  return total;
}

// ---------- прослушивание без пауз ----------
// Зовётся на каждом кадре проигрывания (mvTick). true: линия кадра перепрыгнула паузу, слоям надо встать на новое место.
function scSkip() {
  if (!sc.listen || mv.rate < 0) return false;
  const p = scCuts().find(p => tkAt >= p.a - 1e-4 && tkAt < p.b - .5 / tkFps());
  if (!p) return false;
  tkAt = p.b;
  return p.b < tkTotal() - 1e-3;
}
function scStop() { if (sc.listen) { sc.listen = false; scPlayShow(); } }
function scPlayShow() { $('scPlay').textContent = t(sc.listen ? 'sc.stop' : 'sc.play'); }
function scListen() {
  if (sc.listen) { mvPause(); return; }
  mvPause();
  mvFileOff();
  const list = scLive(), from = Math.min(...list.map(c => c.at));
  if (!list.some(c => tkAt >= c.at && tkAt < tkEnd(c) - .1)) tkAt = from;
  sc.listen = true;
  scSkip();
  scPlayShow();
  mvPlay();
}

// ---------- панель и штриховка ----------
const scSec = x => { const v = x.toFixed(1); return x < 60 ? t('dk.sec', {s: lang === 'ru' ? v.replace('.', ',') : v}) : dkTime(x); };
// Зовётся из tkRender: клип подвинули, отменили шаг, сменили масштаб
function scDraw() {
  $('tkLanes').querySelectorAll('.sc-p').forEach(e => e.remove());
  if (!sc.on) return;
  if (!scLive().length) { scShut(); return; }
  sc.list = sc.ready ? scFind() : [];
  const lanes = $('tkLanes').querySelectorAll('.tk-lane'), shown = tkShown();
  sc.list.forEach((p, i) => p.ids.forEach(id => {
    const c = tkById(id), a = c && Math.max(p.a, c.at), b = c && Math.min(p.b, tkEnd(c));
    if (!c || b <= a) return;
    const tr = tkTrackOf(c), w = (b - a) * tkPps, keep = p.keep >= 0, el = document.createElement('div');
    el.className = `sc-p ${tr.kind}${keep ? ' keep' : ''}`;
    el.dataset.i = i;
    el.style.left = a * tkPps + 'px';
    el.style.width = Math.max(w, 2) + 'px';
    el.title = keep ? t('sc.keptTip') : t('sc.cutTip', {time: scSec(p.b - p.a)});
    if (w >= 52) el.innerHTML = `<span>${esc(keep ? t('sc.kept') : '−' + scSec(p.b - p.a))}</span>`;
    lanes[shown.indexOf(tr)].appendChild(el);
  }));
  scFill();
}
function scFill() {
  const list = scLive(), cuts = scCuts(), s = sc.set, names = [...new Set(list.map(cmSndName))];
  $('scName').textContent = names.length === 1 ? names[0] : tn(list.length, 'dk.clips');
  $('scName').title = names.slice(0, 12).join('\n');
  for (const k in SC_ROWS) {
    const id = SC_ROWS[k].id, v = k === 'th' ? scTh(cmSndOf(list[0])) : s[k];
    if (document.activeElement !== $(id)) $(id).value = v;
    $(id + 'R').value = v;
    slFill($(id + 'R'));
    $(id).disabled = $(id + 'R').disabled = !sc.ready;
  }
  $('scPic').checked = s.pic;
  $('scClose').checked = s.close;
  $('scFollow').checked = s.close && s.follow;
  $('scFollow').disabled = !s.close;
  $('scAuto').disabled = !sc.ready || sc.th === null;
  const gone = scGone(cuts)(Infinity), was = dkMerge(list.map(c => [c.at, tkEnd(c)]), 0).reduce((n, [a, b]) => n + b - a, 0);
  $('scTotal').textContent = sc.err || (!sc.ready ? t('sc.search') : cuts.length ? t(s.close ? 'sc.found' : 'sc.foundOpen', {n: tn(cuts.length, 'sc.pauses'), time: scSec(gone), was: scSec(was), now: scSec(was - gone)}) : t(sc.list.length ? 'sc.allKept' : 'sc.none'));
  $('scTotal').classList.toggle('warn', !!sc.err || (sc.ready && !cuts.length));
  $('scGo').disabled = $('scPlay').disabled = !cuts.length;
  scPlayShow();
  scGraph(list);
}
// громкость выбранного звука в децибелах: на обычной волне тихого не видно
const SC_TOP = -5, SC_BOT = -75;
function scGraph(list) {
  const cv = $('scCv'), dpr = devicePixelRatio || 1, W = cv.width = Math.max(Math.round(cv.clientWidth * dpr), 1), H = cv.height = Math.max(Math.round(cv.clientHeight * dpr), 1);
  const g = cv.getContext('2d'), css = getComputedStyle(cv), loud = css.getPropertyValue('--tk-wave'), quiet = css.getPropertyValue('--line3');
  const y = db => Math.min(Math.max((SC_TOP - db) / (SC_TOP - SC_BOT), 0), 1), all = [...list].sort((p, q) => p.at - q.at), total = all.reduce((n, c) => n + tkLen(c), 0);
  $('scLine').classList.toggle('hide', !sc.ready);
  if (!sc.ready) return;
  let x0 = 0;
  for (const c of all) {
    const w = tkLen(c) / total * W, q = sc.lv.get(cmSndOf(c)), th = scTh(cmSndOf(c)), step = c.len / w * q.rate;
    for (let x = 0; x < w; x++) {
      const i = Math.floor(c.from * q.rate + (c.reverse ? w - 1 - x : x) * step), end = Math.min(Math.max(i + 1, Math.ceil(i + step)), q.lv.length);
      let v = -100;
      for (let k = Math.max(i, 0); k < end; k++) if (q.lv[k] > v) v = q.lv[k];
      g.fillStyle = v >= th ? loud : quiet;
      g.fillRect(Math.floor(x0 + x), y(v) * H, 1, H);
    }
    x0 += w;
  }
  const th = scTh(cmSndOf(list[0])), top = y(th) * cv.clientHeight;
  $('scLine').style.top = top + 'px';
  $('scLine').classList.toggle('low', top < 22);   // подпись под линией, если над ней не влезает
  $('scLine').firstElementChild.textContent = t('sc.db', {n: th});
}
async function scOpen() {
  const list = mtSoundClips().filter(c => !tkLocked(c) && sfHeard(c));
  if (!list.length) return;
  mvPause();
  tcShut();
  const run = ++sc.run;
  Object.assign(sc, {on: true, clips: list.map(c => ({id: c.id, path: cmSndOf(c)})), th: null, set: scSettings(), keep: [], list: [], ready: false, err: ''});
  sc.lv.clear(); sc.loud.clear();
  $('mtPanel').classList.add('sc-on');
  $('scBox').classList.remove('hide');
  scDraw();
  try { if (!await cmSndReady(list, undefined, () => run === sc.run)) return; } catch (e) { sc.err = e.message; scDraw(); return; }
  sc.clips = list.map(c => ({id: c.id, path: cmSndOf(c)}));
  for (const [path, name] of new Map(list.map(c => [cmSndOf(c), cmSndName(c)]))) {
    const r = await api('quiet-levels', {path});
    if (run !== sc.run) return;   // панель закрыли или открыли заново
    if (!r || !r.lv) { sc.err = name + ': ' + ((r && r.error) || t('sf.fail')); scDraw(); return; }
    sc.lv.set(path, r);
  }
  sc.ready = true;
  scDraw();
}
function scShut() {
  if (!sc.on) return;
  if (sc.listen) mvPause();
  sc.run++;
  Object.assign(sc, {on: false, clips: [], list: [], ready: false});
  $('mtPanel').classList.remove('sc-on');
  $('scBox').classList.add('hide');
  scDraw();
}
function scSet(k, v) {
  if (Number.isFinite(v)) {
    const r = SC_ROWS[k];
    v = Math.min(Math.max(v, r.lo), r.hi);
    if (k === 'th') sc.th = Math.round(v); else sc.set[k] = mtRnd(v, 2);
  }
  scSave();
}
function scSave() { storeSet(SC_KEY, JSON.stringify(sc.set)); scDraw(); }
for (const k in SC_ROWS) {
  const num = $(SC_ROWS[k].id), rng = $(SC_ROWS[k].id + 'R');
  num.onchange = () => { const v = num.value === '' ? NaN : +num.value; num.blur(); scSet(k, v); };
  num.addEventListener('keydown', e => { if (e.key === 'Enter') num.blur(); });
  rng.oninput = () => scSet(k, +rng.value);
}
$('scPic').onchange = e => { sc.set.pic = e.target.checked; scSave(); };
$('scClose').onchange = e => { sc.set.close = e.target.checked; scSave(); };
$('scFollow').onchange = e => { sc.set.follow = e.target.checked; scSave(); };
$('scAuto').onclick = () => { sc.th = null; scDraw(); };
$('scPlay').onclick = scListen;
$('scNo').onclick = scShut;
$('scGo').onclick = scGo;
$('mtPauses').onclick = scOpen;
$('scGraph').addEventListener('pointerdown', e => {
  if (!sc.ready || e.button !== 0) return;
  const box = $('scGraph'), put = ev => { const r = $('scCv').getBoundingClientRect(); scSet('th', SC_TOP - (ev.clientY - r.top) / r.height * (SC_TOP - SC_BOT)); };
  box.setPointerCapture(e.pointerId);
  put(e);
  box.onpointermove = put;
  box.onpointerup = box.onpointercancel = () => { box.onpointermove = null; };
});
$('tkLanes').addEventListener('click', e => {
  const el = e.target.closest('.sc-p'), p = el && sc.list[+el.dataset.i];
  if (!p) return;
  if (p.keep >= 0) {   // в одной паузе могли остаться отметки от двух, слившихся после смены порога
    sc.keep = sc.keep.filter(k => { const o = tkById(k.id), x = o ? o.at + kfTime(o, k.s) : -1; return !(o && p.ids.includes(k.id) && x >= p.a && x < p.b); });
  } else sc.keep.push({id: p.clip.id, s: mvSrc(p.clip, (p.a + p.b) / 2)});
  scDraw();
});
// обе половины паузы, на звуке и на картинке, подсвечиваются вместе
$('tkLanes').addEventListener('pointerover', e => {
  if (!sc.on) return;
  const el = e.target.closest('.sc-p');
  $('tkLanes').querySelectorAll('.sc-p').forEach(x => x.classList.toggle('hv', !!el && x.dataset.i === el.dataset.i));
});
new ResizeObserver(() => { if (sc.on && scLive().length) scGraph(scLive()); }).observe($('scGraph'));
new MutationObserver(() => { if (sc.on && scLive().length) scGraph(scLive()); }).observe(document.documentElement, {attributeFilter: ['data-theme']});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !sc.on || tab !== 'mont' || document.querySelector('.modal:not(.hide)')) return;
  e.stopPropagation();
  scShut();
}, true);
