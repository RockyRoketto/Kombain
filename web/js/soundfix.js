// ---------- «Убрать шум» (c.dn: ступень 1…3) и «Выровнять громкость» (c.lvl: прибавка в дБ) у звукового клипа ----------
// Считает soundfix.go. Для шума программа готовит копию звука тем же фильтром, что и в результате; пока её нет, играет исходный звук.
// Прибавка громкости слышна сразу: это усилитель и лимитер на пути клипа (sfNodes).
const sfHeard = c => c.comp ? c.part === 'a' || cmLoud(c) : !tkPhoto(c) && c.part !== 'v' && (c.part === 'a' || !!(mtFile(c.path) || {}).audio || (mtFile(c.path) || {}).kind === 'a');
const sfOn = c => c.dn > 0 && !c.comp && sfHeard(c);
const sfGain = c => c && c.lvl ? Math.pow(10, c.lvl / 20) : 1;
const sfDb = v => t('sf.db', {v: (v > 0 ? '+' : v < 0 ? '−' : '') + String(Math.abs(mtRnd(v, 1))).replace('.', lang === 'ru' ? ',' : '.')});
const sfName = n => t(['anim.none', 'sf.n1', 'sf.n2', 'sf.n3'][n]);

// ---------- копии очищенного звука ----------
const sfCopies = {ready: new Set(), bad: new Map(), busy: new Map()};   // bad: id → что пошло не так
// что просить у программы. Звук от видеофайла идёт без картинки, старый клип «всё сразу» с картинкой
function sfPiece(c) {
  const it = mtFile(c.path), snd = c.part === 'a' || !it || it.kind === 'a';
  const rev = mvRev(c), low = !snd && mvLowWanted(c) ? mvQual : 0;
  return {dn: c.dn, ...(snd ? {snd: true} : {}), ...(rev ? {rev: true, ...rev} : {}), ...(low ? {scale: low} : {})};
}
const sfId = c => `${mtKey(c.path)}|${JSON.stringify(sfPiece(c))}`;
// готовая копия клипа: её имя для mvKey, иначе пусто
function sfKey(c) { if (!sfOn(c)) return ''; const id = sfId(c); return sfCopies.ready.has(id) ? id : ''; }
// волна рисуется по копии всего файла без шума, если она готова
const sfWave = c => sfOn(c) && !c.reverse && sfKey(c) && sfPiece(c).snd ? c.dn : 0;
// откуда играть клип: параметры для attachMedia
function sfSource(c) {
  if (!sfKey(c)) return {rev: mvRev(c), scale: mvLowOf(c)};
  const p = sfPiece(c);
  return {proxy: true, rev: mvRev(c), scale: p.scale || 0, fix: {dn: p.dn, ...(p.snd ? {snd: true} : {})}};
}
async function sfPoll(id, j) {
  const r = await api('proxy', {path: j.path, ...j.piece});
  if (sfCopies.busy.get(id) !== j) return;
  if (r.ready || r.error) {
    sfCopies.busy.delete(id);
    if (r.error) sfCopies.bad.set(id, r.error);
    else {
      sfCopies.ready.add(id);
      mv.state.set(id, {ok: true, proxy: true, pct: 0, fail: ''});
      mtCopies();
      mvShow();
      tkWavesView();
    }
  } else {
    j.pct = r.pct || 0;
    j.timer = setTimeout(() => sfPoll(id, j), 400);
  }
  sfFill();
}
// зовёт mvPrep: копии, которые больше не нужны, останавливаются
function sfPrep() {
  const want = new Map();
  for (const c of tkAllClips()) if (sfOn(c)) want.set(sfId(c), c);
  for (const [id, j] of sfCopies.busy) {
    if (want.has(id)) continue;
    clearTimeout(j.timer);
    sfCopies.busy.delete(id);
    api('proxy-stop', {path: j.path, ...j.piece});
  }
  for (const [id, c] of want) {
    if (sfCopies.ready.has(id) || sfCopies.bad.has(id) || sfCopies.busy.has(id)) continue;
    const j = {path: c.path, piece: sfPiece(c), pct: 0, timer: 0};
    sfCopies.busy.set(id, j);
    sfPoll(id, j);
  }
}
// копии стёрты: всё считается заново
function sfReset() {
  for (const j of sfCopies.busy.values()) clearTimeout(j.timer);
  sfCopies.busy.clear(); sfCopies.ready.clear(); sfCopies.bad.clear();
}

// ---------- прибавка с лимитером в просмотре, как levelChain в soundfix.go ----------
const SF_THR = -2, SF_RATIO = 20;
function sfNodes(e, c) {
  const up = !!(c && c.lvl > 0);
  if (up && !e.fix) {
    const a = mv.audio, pre = a.createGain(), lim = a.createDynamicsCompressor(), post = a.createGain();
    lim.threshold.value = SF_THR; lim.knee.value = 0; lim.ratio.value = SF_RATIO; lim.attack.value = .001; lim.release.value = .05;
    // браузер сам прибавляет громкость после сжатия (0,6 от убавки на полной шкале): снимаем
    post.gain.value = Math.pow(10, (SF_THR - SF_THR / SF_RATIO) * .6 / 20);
    pre.connect(lim); lim.connect(post); post.connect(e.gain);
    e.fix = {pre, on: false};
  }
  if (!e.fix) return;
  if (e.fix.on !== up) {
    e.fix.on = up;
    e.src.disconnect();
    e.src.connect(up ? e.fix.pre : e.gain);
  }
  if (up) e.fix.pre.gain.value = sfGain(c);
}

// ---------- инспектор ----------
const sfMeasuring = new Set();   // id клипов, громкость которых сейчас измеряется
// Замер идёт в фоне. fresh: включили сейчас, это один шаг отмены; иначе прибавка уточняется молча (сменили «Убрать шум»)
async function sfMeasure(clips, fresh) {
  sfNoComp(clips, 'sf.level');
  const jobs = clips.filter(c => !c.comp).map(c => ({id: c.id, path: c.path, from: c.from, len: c.len, dn: c.dn || 0}));   // у композиции файла нет
  jobs.forEach(j => sfMeasuring.add(j.id));
  sfFill();
  const got = [];
  let bad = '';
  for (const j of jobs) {   // по одному: замер и так занимает все ядра
    const r = await api('sound-level', {path: j.path, from: j.from, len: j.len, dn: j.dn});
    if (Number.isFinite(r.gain)) got.push({...j, gain: r.gain}); else bad = r.error || t('sf.fail');
  }
  jobs.forEach(j => sfMeasuring.delete(j.id));
  // пока мерили, клип могли удалить, а шум переключить ещё раз
  const put = () => got.forEach(j => {
    const c = tkAnyClip(j.id);   // вкладку могли сменить
    if (c && c.path === j.path && (c.dn || 0) === j.dn && (fresh || c.lvl !== undefined)) c.lvl = j.gain;
  });
  if (fresh) tkDo(put); else { put(); tkChanged(); }
  if (bad) say('warn', t('sf.level'), bad);
}
// «Убрать шум» и «Выровнять громкость» считаются по файлу: у композиции их ставят клипам внутри
function sfNoComp(clips, title) { if (clips.some(c => c.comp)) say('info', t(title), t('sf.comp')); }
function sfDenoise(n) {
  if (n) sfNoComp(mtSoundClips(), 'mt.secNoise');
  const clips = mtSoundClips().filter(c => !c.comp && (c.dn || 0) !== n);
  if (!clips.length) { sfFill(); return; }
  tkDo(() => clips.forEach(c => mtPut(c, 'dn', n, 0)));
  const again = clips.filter(c => c.lvl !== undefined);   // без шума клип звучит тише: прибавку надо уточнить
  if (again.length) sfMeasure(again, false);
}
function sfFill() {
  const clips = mtSoundClips();
  if (!clips.length) return;
  const dn = mtSame(clips, c => c.dn || 0);
  $('mtDnTiles').querySelectorAll('button').forEach(b => { const on = String(dn) === b.dataset.n; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  const ids = clips.filter(sfOn).map(sfId), jobs = ids.map(id => sfCopies.busy.get(id)).filter(Boolean), bad = ids.map(id => sfCopies.bad.get(id)).find(Boolean);
  const note = bad || (jobs.length ? t('sf.prep', {pct: Math.round(jobs.reduce((a, j) => a + j.pct, 0) / jobs.length)}) : '');
  $('mtDnNote').textContent = note;
  $('mtDnNote').classList.toggle('hide', !note);
  mtSum('mtSumNoise', dn === '' ? '●' : dn ? sfName(dn) : '');
  const busy = clips.some(c => sfMeasuring.has(c.id)), lvl = mtSame(clips, c => c.lvl === undefined ? 'no' : c.lvl);
  const box = $('mtLevel');
  box.checked = clips.every(c => c.lvl !== undefined) || (busy && clips.every(c => c.lvl !== undefined || sfMeasuring.has(c.id)));
  box.disabled = busy;
  const text = busy ? t('sf.measuring') : typeof lvl === 'number' ? t('sf.gain', {db: sfDb(lvl)}) : '';
  $('mtLevelNote').textContent = text;
  $('mtLevelNote').classList.toggle('hide', !text);
}
$('mtDnTiles').onclick = e => { const b = e.target.closest('button'); if (b) sfDenoise(+b.dataset.n); };
$('mtLevel').onchange = e => {
  const clips = mtSoundClips();
  if (e.target.checked) sfMeasure(clips.filter(c => c.lvl === undefined), true);
  else tkDo(() => clips.forEach(c => delete c.lvl));
};
