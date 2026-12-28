// ---------- «Живое фото»: наезды и проезды на обычных ключах, и «9:16 с размытым фоном» ----------
// c.live = {k, s, x, y, w, auto, mix}: вид движения, сила 0.1…1 и поза отдыха (середина и ширина рамки), с которой оно построено.
// auto — своей рамки у клипа не было (вписан по центру). Сами движения — по два ключа x, y, w на начале и конце клипа.
const LIVE_KINDS = ['in', 'out', 'l', 'r', 'u', 'd'], LIVE_MIX = ['in', 'l', 'out', 'r', 'in', 'u', 'out', 'd'];
const LIVE_PROPS = ['x', 'y', 'w'];
let liveStr = .5;   // сила для фото без движения
// размытый фон (c.bg) стоит на месте, даже если выбрано всё
// Композиция из одних картинок, текста и фигур движется как фото. С видео внутри нет, как и само видео
const liveStill = (id, seen = new Set()) => { const d = !seen.has(id) && tkCompOf(id); seen.add(id); return !d || d.tracks.filter(tr => tr.kind === 'v').every(tr => tr.clips.every(c => c.comp ? liveStill(c.comp, seen) : tkPhoto(c))); };
const liveIs = c => { if (c.comp) return !c.bg && c.part !== 'a' && cmHasKind(c.comp, 'v') && liveStill(c.comp); const it = !c.text && !c.shape && !c.bg && mtFile(c.path); return !!it && it.kind === 'p' && tkPhoto(c); };
const liveClips = () => mtFrameClips().filter(liveIs);
// ключи для позы отдыха c.live: {x: [начало, конец], y, w}. h — высота рамки отдыха
function livePath(c, lv) {
  const b = mvBox(c), h = b.h * lv.w / b.w, z = .05 + .3 * lv.s, big = Math.min(lv.w * (1 + z), MV_MAX_BOX);
  const dx = (big - lv.w) / 2, dy = h * dx / lv.w;
  const one = v => [v, v], move = (v, d, back) => back ? [v - d, v + d] : [v + d, v - d];
  if (lv.k === 'in') return {x: one(lv.x), y: one(lv.y), w: [lv.w, big]};
  if (lv.k === 'out') return {x: one(lv.x), y: one(lv.y), w: [big, lv.w]};
  if (lv.k === 'l' || lv.k === 'r') return {x: move(lv.x, dx, lv.k === 'r'), y: one(lv.y), w: one(big)};
  return {x: one(lv.x), y: move(lv.y, dy, lv.k === 'd'), w: one(big)};
}
// ключи всё ещё те, что ставила программа (руками не меняли): тогда их можно перестроить
function liveIntact(c) {
  if (!c.live) return false;
  const path = livePath(c, c.live);
  return LIVE_PROPS.every(p => kfOn(c, p) && c.kf[p].length === 2 && !c.kf[p].some(k => k.e)
    && c.kf[p].every((k, i) => Math.abs(k.v - path[p][i]) < 1e-4));
}
function liveKeys(c) {
  const path = livePath(c, c.live), end = kfAEnd(c);
  for (const p of LIVE_PROPS) kfSet(c, p, [0, end].map((t, i) => ({s: +mvSrc(c, c.at + t).toFixed(4), v: +path[p][i].toFixed(6)})));
}
// поставить движение k с силой s или убрать (k пусто). Позу отдыха берёт у прошлого движения, иначе у кадра под линией
function liveSet(c, k, s, mix) {
  if (!k && !c.live) return;
  kfPose(c, tkAt);
  let lv = c.live && kfOn(c, 'w') ? c.live : null;
  if (!lv) {
    for (const side of ['i', 'o']) if (kfAProps(c.anim && c.anim[side]).some(p => LIVE_PROPS.includes(p))) kfAnimSet(c, side, null);
    const auto = !(c.w > 0), now = kfNow(c);
    lv = {x: now.x, y: now.y, w: now.w, ...(auto ? {auto: true} : {})};
  }
  if (k) {
    c.live = {k, s, x: lv.x, y: lv.y, w: lv.w, ...(lv.auto ? {auto: true} : {}), ...(mix ? {mix: true} : {})};
    liveKeys(c);
  } else {
    for (const p of LIVE_PROPS) kfSet(c, p, []);
    kfApply(c, {...kfNow(c), x: lv.x, y: lv.y, w: lv.w});
    if (lv.auto) for (const p of ['x', 'y', 'w', 'h']) delete c[p];
    delete c.live;
  }
  kfPosed.delete(c);
  kfPose(c, tkAt);
}
// k: вид, 'mix' — разные по порядку на таймлайне, '' — убрать
function liveApply(clips, k) {
  const list = [...clips].sort((a, b) => a.at - b.at);
  list.forEach((c, i) => liveSet(c, k === 'mix' ? LIVE_MIX[i % LIVE_MIX.length] : k, c.live ? c.live.s : liveStr, k === 'mix'));
}
// длину фото поменяли: движение снова на весь клип (tkCommit, до записи отмены)
function liveRefit() {
  for (const c of tkClips()) if (c.live && liveIntact(c) && (Math.abs(c.kf.w[1].s - mvSrc(c, c.at + kfAEnd(c))) > 1e-3 || Math.abs(c.kf.w[0].s - mvSrc(c, c.at)) > 1e-3)) { liveKeys(c); kfPosed.delete(c); }
}
// из файла проекта
function liveLoad(x) {
  if (!x || !LIVE_KINDS.includes(x.k) || ![x.x, x.y, x.w].every(Number.isFinite) || !(x.w > 0)) return {};
  return {live: {k: x.k, s: kfAStr(x.s), x: x.x, y: x.y, w: Math.min(x.w, MV_MAX_BOX), ...(x.auto ? {auto: true} : {}), ...(x.mix ? {mix: true} : {})}};
}

// ---------- панель: раздел «Живое фото» на вкладке «Анимация» ----------
const LIVE_ICON = {
  '': '<circle cx="12" cy="12" r="8"/><path d="M6.5 17.5l11-11"/>',
  in: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21M10.5 7.5v6M7.5 10.5h6"/>',
  out: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21M7.5 10.5h6"/>',
  mix: '<path d="M3 7h4l9 10h5M3 17h4l9-10h5M18 4l3 3-3 3M18 14l3 3-3 3"/>',
  l: '<path d="M20 12H5M11 6l-6 6 6 6"/>', r: '<path d="M4 12h15M13 6l6 6-6 6"/>',
  u: '<path d="M12 20V5M6 11l6-6 6 6"/>', d: '<path d="M12 4v15M6 13l6 6 6-6"/>',
};
const liveName = k => ({'': t('live.none'), in: t('live.in'), out: t('live.out'), mix: t('live.mix'), l: t('live.l'), r: t('live.r'), u: t('live.u'), d: t('live.d')}[k]);
function liveFill() {
  const clips = liveClips(), sec = $('mtLiveSec');
  sec.classList.toggle('hide', !clips.length);
  if (!clips.length) return;
  const box = $('mtLiveTiles');
  if (box.dataset.lang !== lang) {
    box.dataset.lang = lang;
    box.innerHTML = ['', 'in', 'out', 'mix', 'l', 'r', 'u', 'd'].map(k => { const n = esc(liveName(k)); return `<button type="button" class="mt-anim-t" data-k="${k}" title="${n}"><svg viewBox="0 0 24 24">${LIVE_ICON[k]}</svg><span>${n}</span></button>`; }).join('');
  }
  const on = c => c.live && kfOn(c, 'w') ? c.live : null, live = clips.map(on).filter(Boolean);
  const all = live.length === clips.length;
  const cur = !live.length ? '' : all && live.every(a => a.mix) ? 'mix' : all && live.every(a => a.k === live[0].k && !a.mix) ? live[0].k : null;
  for (const b of box.children) b.classList.toggle('on', b.dataset.k === cur);
  const s = !live.length ? liveStr : live.every(a => a.s === live[0].s) ? live[0].s : '';
  mtVal('mtLiveS', s === '' ? '' : Math.round(s * 100));
  $('mtLiveCount').textContent = clips.length > 1 ? t('live.count', {n: clips.length}) : '';
  mtSum('mtSumLive', live.length ? '●' : '');
}
$('mtLiveTiles').onclick = e => {
  const b = e.target.closest('[data-k]'), clips = liveClips();
  if (b && clips.length) tkDo(() => liveApply(clips, b.dataset.k));
};
mtRow('mtLiveS', 1, v => {
  liveStr = kfAStr(v / 100);
  for (const c of liveClips()) if (c.live && kfOn(c, 'w')) liveSet(c, c.live.k, liveStr, c.live.mix);
});

// ---------- 9:16 с размытым фоном: кадр 1080×1920, под видео — увеличенная размытая копия без звука ----------
const VERT_BLUR = .02, VERT_OVER = 1.12;   // запас за краями кадра: край размытия уходит в прозрачность
const vertMedia = c => { if (c.comp) return !c.bg && c.part !== 'a' && cmHasKind(c.comp, 'v'); const it = !c.text && !c.shape && !c.bg && mtFile(c.path); return !!it && it.w > 0 && (it.kind === 'v' || it.kind === 'p'); };
// основная дорожка — самая нижняя включённая, где есть видео или фото
const vertTrack = () => tkTracks.find(x => x.kind === 'v' && !x.off && x.clips.some(vertMedia));
function vertCopy(c) {
  const o = Object.assign({}, c, {id: tkNext++, part: 'v', bg: true, blur: VERT_BLUR});
  ['link', 'marks', 'label', 'live', 'x', 'y', 'w', 'h', 'rot', 'op', 'cl', 'ct', 'cr', 'cb', 'vol', 'dn', 'lvl', 'blend', 'key', 'keySim', 'keyBlend', 'keySpill', 'shA', 'shX', 'shY', 'shB', 'shC', 'kf', 'anim'].forEach(k => delete o[k]);
  // от движения фону остаётся только проявление и затухание
  if (kfOn(c, 'o')) o.kf = {o: c.kf.o.map(k => ({...k}))};
  const fade = {};
  for (const side of ['i', 'o']) if (c.anim && c.anim[side] && c.anim[side].k === 'fade') fade[side] = {...c.anim[side]};
  if (fade.i || fade.o) o.anim = fade;
  const it = mvClipDims(c), d = mvCanvasDims();
  const s = Math.max(d.w / it.w, d.h / it.h) * VERT_OVER;
  let w = it.w * s / d.w, h = it.h * s / d.h;
  const f = Math.min(1, MV_MAX_BOX / Math.max(w, h));
  w *= f; h *= f;
  mvSetBox(o, (1 - w) / 2, (1 - h) / 2, w, h);
  return o;
}
function vertGo() {
  if (!vertTrack()) { say('warn', t('mv.vertBlur'), t('mv.vertNone')); return; }
  tkDo(() => {
    // прошлый фон заменяется, а не копируется второй раз
    for (const tr of [...tkTracks]) {
      if (tr.lock || !tr.clips.some(c => c.bg)) continue;
      tr.clips = tr.clips.filter(c => !c.bg);
      if (!tr.clips.length) tkTracks.splice(tkTracks.indexOf(tr), 1);
    }
    mvCanvasApply({w: 1080, h: 1920});
    const main = vertTrack();
    if (!main) return;
    const clips = main.clips.filter(vertMedia).map(vertCopy);
    tkTracks.splice(tkTracks.indexOf(main), 0, {kind: 'v', thin: false, name: t('mv.vertTrack'), clips});
  });
}
