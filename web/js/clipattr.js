// ---------- вставка только свойств клипа (Ctrl+Alt+V) и стоп-кадр в месте курсора (Ctrl+Shift+K) ----------
// Свойства берутся из того же буфера, что и обычная вставка (tkBoard, Ctrl+C). Длина, скорость и переходы не переносятся.
const CA_GROUPS = {
  color: {fields: ['cBri', 'cCon', 'cMid', 'cSat', 'cTemp', 'cTint', 'lut', 'lutA', 'key', 'keySim', 'keyBlend', 'keySpill'], kf: ['gb', 'gc', 'gm', 'gs', 'gt', 'gn']},
  fx: {fields: ['blur', 'shA', 'shX', 'shY', 'shB', 'shC', 'blend'], kf: ['b', 'sa', 'sx', 'sy', 'sb']},
  frame: {fields: ['rot', 'op', 'cl', 'ct', 'cr', 'cb'], kf: ['x', 'y', 'w', 'r', 'o', 'kl', 'kr', 'kt', 'kb']},
  anim: {fields: [], kf: []},   // анимация и ключи: всё, что на картинке меняется со временем
  sound: {fields: ['vol', 'dn', 'lvl', 'fadeIn', 'fadeOut'], kf: ['v']},
};
const caVisual = () => KF_PROPS.filter(p => p !== 'v');   // KF_PROPS объявлен в keyframes.js, он грузится позже
// из буфера: первый клип с картинкой и первый со звуком
function caSources() {
  return {
    v: tkBoard.find(c => tkBoardKind(c) === 'v'),
    a: tkBoard.find(c => tkBoardKind(c) === 'a' || (!c.part && cmLoud(c))),
  };
}
const caSrcOf = (g, src) => g === 'sound' ? src.a : src.v;
const caTargets = g => g === 'sound' ? mtSoundClips() : mtFrameClips();
// есть ли у источника в этой группе что-то своё: от этого зависит, стоит ли галочка сразу
function caHas(g, s) {
  if (g === 'anim') return !!s.anim || caVisual().some(p => kfOn(s, p));
  return CA_GROUPS[g].fields.some(f => s[f] !== undefined) || CA_GROUPS[g].kf.some(p => kfOn(s, p)) || (g === 'frame' && s.w > 0);
}
// ключи источника в клип c: время от начала клипа, а не секунда файла
const caKeys = (c, list) => list.map(k => ({s: +mvSrc(c, c.at + k.t).toFixed(4), v: k.v, ...(k.e ? {e: k.e} : {})})).sort((a, b) => a.s - b.s);
function caPasteStatic(c, s, g) {
  if (g === 'frame') {
    // середина и ширина как у источника, высота по пропорциям своей картинки
    if (s.w > 0) { const b = mvBox(c), w = s.w, h = b.h * w / b.w; Object.assign(c, {w, h, x: (s.x || 0) + s.w / 2 - w / 2, y: (s.y || 0) + s.h / 2 - h / 2}); }
    else ['x', 'y', 'w', 'h'].forEach(f => delete c[f]);
  }
  // «Убрать шум» и «Выровнять громкость» считаются по файлу: композиции их не переносим
  for (const f of CA_GROUPS[g].fields) if (s[f] === undefined || (c.comp && TK_COMP_DROP.includes(f))) delete c[f]; else c[f] = s[f];
}
function caPasteAnim(c, s) {
  // ключи готовых анимаций не копируются: анимация ставится заново, от длины и позы самого клипа
  const zone = (p, t) => ['i', 'o'].some(side => { const a = s.anim && s.anim[side]; return a && kfAProps(a).includes(p) && (side === 'i' ? t <= a.d + kfHalf() : t >= kfAEnd(s) - a.d - kfHalf()); });
  delete c.anim;
  for (const p of caVisual()) kfSet(c, p, caKeys(c, kfList(s, p).filter(k => !zone(p, k.t))));
  kfPosed.delete(c);
  for (const side of ['i', 'o']) if (s.anim && s.anim[side]) kfAnimSet(c, side, {...s.anim[side]});
}
function caApply(groups) {
  const src = caSources();
  tkDo(() => {
    const touched = new Set();
    for (const g of groups) {
      const s = caSrcOf(g, src);
      if (!s || g === 'anim') continue;
      for (const c of caTargets(g)) {
        caPasteStatic(c, s, g);
        if (c.adj) mtAdjStrip(c);
        // свои ключи этих свойств перебили бы вставленное; у звука берутся ключи источника
        for (const p of CA_GROUPS[g].kf) kfSet(c, p, g === 'sound' ? caKeys(c, kfList(s, p)) : []);
        if (g !== 'sound' && c.anim) {
          for (const side of ['i', 'o']) if (c.anim[side] && kfAProps(c.anim[side]).some(p => CA_GROUPS[g].kf.includes(p))) delete c.anim[side];
          if (!c.anim.i && !c.anim.o) delete c.anim;
        }
        touched.add(c);
      }
    }
    if (groups.includes('anim') && src.v) for (const c of caTargets('anim')) { caPasteAnim(c, src.v); touched.add(c); }
    touched.forEach(c => kfPosed.delete(c));
  });
}
const caClose = () => $('attrBox').classList.add('hide');
function caOpen() {
  if (!tkBoard.length || !tkSel.size) return;
  mvPause();
  const src = caSources();
  let any = false;
  for (const box of $('attrBox').querySelectorAll('input[data-g]')) {
    const g = box.dataset.g, s = caSrcOf(g, src), ok = !!s && caTargets(g).length > 0;
    box.disabled = !ok;
    box.checked = ok && caHas(g, s);
    any = any || ok;
  }
  if (!any) return;
  caSync();
  $('attrBox').classList.remove('hide');
  $('attrGo').focus();
}
const caPicked = () => [...$('attrBox').querySelectorAll('input[data-g]')].filter(x => x.checked).map(x => x.dataset.g);
const caSync = () => { $('attrGo').disabled = !caPicked().length; };
$('attrBox').addEventListener('change', caSync);
$('attrNo').onclick = caClose;
$('attrGo').onclick = () => { const list = caPicked(); caClose(); caApply(list); };
$('attrBox').addEventListener('click', e => { if (e.target === $('attrBox')) caClose(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('attrBox').classList.contains('hide')) { e.stopPropagation(); caClose(); } }, true);

// ---------- стоп-кадр ----------
const FZ_LEN = 2;
// что можно заморозить: видео под курсором. Сначала выбранное, иначе самое верхнее
function fzClip() {
  const ok = tkTracks.filter(tr => tr.kind === 'v' && !tr.off).flatMap(tr => tr.clips)
    .filter(c => !c.text && !c.shape && !tkPhoto(c) && (!c.comp || cmHasKind(c.comp, 'v')) && !tkLocked(c) && tkAt >= c.at - 1e-4 && tkAt < tkEnd(c) - 1e-4);
  return ok.filter(c => tkSel.has(c.id)).pop() || ok.pop() || null;
}
let fzBusy = false;
// кто начинается не раньше этого, уезжает вправо: ближе полукадра к началу клип не режется (tkSplit), значит едет целиком
const fzFrom = x => x - .5 / tkFps() - TK_EPS;
// кадр композиции собирает движок: пустота в нём прозрачная. Кадр тот же, что в просмотре: последний начавшийся
async function fzComp(c, x) {
  await mtDrawWait();
  const fps = tkFps(), last = Math.max(cmDur(tkCompOf(c.comp)) - 1 / fps, 0), at = Math.floor(Math.max(mvSrc(c, x), 0) * fps + 1e-3) / fps;
  return api('snapshot-montage', {project: cpProject(c.comp), at: Math.min(at, last), still: true});
}
async function fzGo() {
  if (fzBusy || mv.file) return;
  mvPause();
  const c = fzClip();
  if (!c) return;
  const x = tkAt, id = c.id, home = tkTab;
  // запертые дорожки стоят на месте, но пару с запертой половиной сдвиг разлучил бы
  if (tkShiftStuck(tkTracks.filter(row => !row.lock).flatMap(row => row.clips).filter(o => o.at >= fzFrom(x)))) return;
  // у реверса на границе кадра виден предыдущий по файлу
  const at = c.reverse ? Math.max(mvSrc(c, x) - .5 / mvFps(c), 0) : mvSrc(c, x) + .001;
  fzBusy = true;
  try {
    const r = await (c.comp ? fzComp(c, x) : api('snapshot', {path: c.path, at, proxy: true, still: true}));   // proxy: время от начала файла, как у клипа
    if (r.error) { say('warn', t('mt.freeze'), r.error); return; }
    const it = mtItem(r.path);
    await Promise.allSettled([it.reading]);
    tkTabGo(home);
    const src = tkById(id);
    if (!src || x < src.at - 1e-4 || x >= tkEnd(src) - 1e-4) return;   // пока читался кадр, клип убрали или передвинули
    tkDo(() => fzInsert(src, x, r.path, it));
  } finally { fzBusy = false; }
}
// разрезать клип (и связанный звук), всё правее сдвинуть и положить кадр в щель
function fzInsert(c, x, path, item) {
  if (!mtFiles.some(f => mtKey(f.path) === mtKey(path))) mtFiles.push(item);
  kfPose(c, x);
  const still = {id: tkNext++, path, at: x, from: 0, len: FZ_LEN, speed: 1, reverse: false, src: 0};
  for (const f of ['x', 'y', 'w', 'h', 'label', ...CA_GROUPS.color.fields, ...CA_GROUPS.fx.fields, ...CA_GROUPS.frame.fields]) if (c[f] !== undefined) still[f] = c[f];
  const tr = tkTrackOf(c);
  tkSplitAll(tkGroup(c), x);
  for (const row of tkTracks) if (!row.lock) for (const o of row.clips) if (o.at >= fzFrom(x)) o.at = tkRound(o.at + FZ_LEN);
  tkMarkers = tkMarkers.map(m => m >= x - TK_EPS ? tkRound(m + FZ_LEN) : m);
  if (tkIn !== null && tkIn > x + TK_EPS) tkIn = tkRound(tkIn + FZ_LEN);
  if (tkOut !== null && tkOut > x + TK_EPS) tkOut = tkRound(tkOut + FZ_LEN);
  if (tkSubs && tkSubs.cues) tkSubs = {...tkSubs, cues: tkSubs.cues.map(q => q.a >= x - TK_EPS ? {...q, a: tkRound(q.a + FZ_LEN), b: tkRound(q.b + FZ_LEN), ...(q.w ? {w: q.w.map(w => tkRound(w + FZ_LEN))} : {})} : q)};
  tr.clips.push(still);
  tr.clips.sort((a, b) => a.at - b.at);
  tkSel = new Set([still.id]);
}
