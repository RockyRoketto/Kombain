// ---------- «Тише под голос» ----------
// Музыка — выбранные звуковые клипы, голос — отмеченные в окне дорожки. Где говорят, находит программа (voicefind.go),
// а на музыку ставятся обычные ключи громкости (c.kf.v): дальше их правят как любые другие.
// c.duck = {b, h}: громкость клипа до ключей и отпечаток поставленных ключей, по нему видно, что их правили руками.
const DK_KEY = 'konv9000.duck';
const DK_ROWS = {db: {id: 'dkDb', lo: 3, hi: 30, def: 12}, down: {id: 'dkDown', lo: 0, hi: 2, def: .3}, up: {id: 'dkUp', lo: 0, hi: 5, def: .8}, gap: {id: 'dkGap', lo: 0, hi: 10, def: 1.5}};
const DK_SENS = 1;
const dk = {music: [], off: new Set(), set: null, spans: null, run: 0, timer: 0};   // off: дорожки без галочки; spans: голос над музыкой

const dkHash = c => { let h = 0; for (const ch of JSON.stringify(c.kf.v.map(k => [k.s, k.v, k.e || '']))) h = (h * 31 + ch.charCodeAt(0)) | 0; return h; };
const dkOurs = c => !!c.duck && kfOn(c, 'v');
const dkEdited = c => kfOn(c, 'v') && !(c.duck && c.duck.h === dkHash(c));
// громкость, от которой считается снижение. Ключи поставлены руками: самая громкая из них
const dkBase = c => dkOurs(c) ? c.duck.b : kfOn(c, 'v') ? Math.max(...c.kf.v.map(k => k.v)) : c.vol ?? 1;
const dkLoad = x => x && x.b >= 0 && x.b <= 2 && Number.isFinite(x.h) ? {duck: {b: x.b, h: x.h}} : {};

// настройки прошлого раза
function dkSettings() {
  let o = {};
  try { o = JSON.parse(storeGet(DK_KEY)) || {}; } catch (e) {}
  const s = {sens: [0, 1, 2].includes(o.sens) ? o.sens : DK_SENS};
  for (const k in DK_ROWS) s[k] = Number.isFinite(o[k]) ? Math.min(Math.max(o[k], DK_ROWS[k].lo), DK_ROWS[k].hi) : DK_ROWS[k].def;
  return s;
}

// ---------- расчёт ----------
// отрезок файла → отрезок монтажа, обрезанный по клипу; не попал — null
function dkOnTrack(c, [a, b]) {
  a = Math.max(a, c.from); b = Math.min(b, c.from + c.len);
  if (b <= a) return null;
  const x = c.at + kfTime(c, a), y = c.at + kfTime(c, b);
  return x < y ? [x, y] : [y, x];
}
// соседние фразы в одну: пауза короче заданной или музыка всё равно не успеет подняться и опуститься
const dkGap = s => Math.max(s.gap, Math.max(s.down, 1 / tkFps()) + Math.max(s.up, 1 / tkFps()) + 2 / tkFps());
function dkMerge(list, gap) {
  const out = [];
  for (const [a, b] of [...list].sort((p, q) => p[0] - q[0])) {
    const last = out[out.length - 1];
    if (last && a - last[1] <= gap) last[1] = Math.max(last[1], b); else out.push([a, b]);
  }
  return out;
}
// Ключи клипа c: [{t, v}], t — момент монтажа. Моменты стоят на кадрах, иначе ромбик и линия кадра не сойдутся.
function dkCurve(c, spans, s) {
  const f = 1 / tkFps(), down = Math.max(s.down, f), up = Math.max(s.up, f), end = tkEnd(c);
  const base = dkBase(c), low = base * Math.pow(10, -s.db / 20), pts = [];
  for (const [a, b] of dkMerge(spans, dkGap(s)))
    pts.push({t: tkRound(a - down), v: base}, {t: tkRound(a), v: low}, {t: tkRound(b), v: low}, {t: tkRound(b + up), v: base});
  if (!pts.length || pts[0].t >= end - 1e-6 || pts[pts.length - 1].t <= c.at + 1e-6) return [];
  const inside = pts.filter(p => p.t > c.at + 1e-6 && p.t < end - 1e-6);
  // край клипа посреди спада или подъёма: ключ с тем значением, что там должно быть
  const edge = x => ({t: x, v: kfAt(pts, x)}), first = edge(c.at), last = edge(end);
  if (!inside.length) return first.v === base && last.v === base ? [] : first.v === last.v ? [first] : [first, last];
  if (first.v !== inside[0].v) inside.unshift(first);
  if (last.v !== inside[inside.length - 1].v) inside.push(last);
  return inside;
}
function dkClear(c) {
  const base = dkBase(c);
  kfSet(c, 'v', []);
  delete c.duck;
  mtPut(c, 'vol', mtRnd(base, 4), 1);
  kfPosed.delete(c);   // иначе поза с прежней громкостью вернётся в поля клипа
}
function dkApply(c, spans, s) {
  const base = dkBase(c), pts = dkCurve(c, spans, s);
  dkClear(c);
  if (!pts.length) return;
  kfSet(c, 'v', pts.map(p => ({s: +mvSrc(c, p.t).toFixed(4), v: +p.v.toFixed(4)})).sort((a, b) => a.s - b.s));
  c.duck = {b: base, h: dkHash(c)};
}

// ---------- окно ----------
const dkVoiceClips = tr => tr.clips.filter(c => sfHeard(c) && !dk.music.includes(c));
const dkTracks = () => tkShown().filter(tr => dkVoiceClips(tr).length);
const dkOpened = () => !$('duckBox').classList.contains('hide');
function dkTrackName(tr) {
  const same = tkTracks.filter(x => x.kind === tr.kind);
  return (tr.kind === 'v' ? 'V' : 'A') + (same.indexOf(tr) + 1);
}
function dkList() {
  const names = tr => [...new Set(dkVoiceClips(tr).map(cmSndName))];
  $('dkList').innerHTML = dkTracks().map(tr => {
    const n = names(tr), more = n.length > 1 ? ' ' + t('dk.more', {n: n.length - 1}) : '';
    return `<label><input type="checkbox" data-i="${tkTracks.indexOf(tr)}"${dk.off.has(tr) ? '' : ' checked'}><b>${dkTrackName(tr)}</b>` +
      `<span title="${esc(n.slice(0, 12).join('\n'))}">${esc((tr.name ? tr.name + ' · ' : '') + n[0] + more)}${tr.off ? ' · ' + esc(t('dk.muted')) : ''}</span></label>`;
  }).join('');
}
function dkShow() {
  for (const k in DK_ROWS) { const id = DK_ROWS[k].id; $(id).value = $(id + 'R').value = dk.set[k]; slFill($(id + 'R')); }
  $('dkSens').querySelectorAll('button').forEach((b, i) => { b.classList.toggle('on', i === dk.set.sens); b.setAttribute('aria-pressed', i === dk.set.sens); });
}
const dkTime = x => { x = Math.round(x); return x < 60 ? t('dk.sec', {s: x}) : t('dk.min', {m: Math.floor(x / 60), s: x % 60}); };
// итог внизу окна: сколько голоса звучит над музыкой
function dkTotal(text, warn) {
  let ready = false;
  if (dk.spans) {
    // считаем то, под чем музыка опустится: фразы, склеенные через короткие паузы
    const over = dkMerge(dk.music.flatMap(c => dk.spans.map(([a, b]) => [Math.max(a, c.at), Math.min(b, tkEnd(c))]).filter(([a, b]) => b > a)), dkGap(dk.set));
    ready = over.length > 0;
    text = ready ? t('dk.found', {n: tn(over.length, 'dk.places'), time: dkTime(over.reduce((n, [a, b]) => n + b - a, 0))}) : t('dk.none');
    warn = !ready;
  }
  $('dkTotal').textContent = text;
  $('dkTotal').classList.toggle('warn', !!warn);
  $('dkGo').disabled = !ready;
}
// Ищет голос заново: сменили дорожки или чувствительность. Файлы программа помнит, долгим бывает только первый раз.
async function dkFind() {
  const run = ++dk.run, sens = dk.set.sens, reach = dk.set.down + dk.set.up;
  dk.spans = null;
  const near = c => dk.music.some(m => c.at < tkEnd(m) + reach && tkEnd(c) > m.at - reach);
  const tracks = dkTracks(), clips = tracks.filter(tr => !dk.off.has(tr)).flatMap(dkVoiceClips).filter(near);
  if (!tracks.length) return dkTotal(t('dk.noTracks'), true);
  if (!clips.length) return dkTotal(t(tracks.every(tr => dk.off.has(tr)) ? 'dk.pick' : 'dk.none'), true);
  const byFile = new Map(), spans = [];
  if (clips.some(c => c.comp)) dkTotal(t('cm.snd'));
  try { if (!await cmSndReady(clips, undefined, () => run === dk.run)) return; } catch (e) { return dkTotal(e.message, true); }
  const paths = [...new Map(clips.map(c => [cmSndOf(c), cmSndName(c)]))];
  for (const [i, [path, name]] of paths.entries()) {
    dkTotal(t('dk.search') + (paths.length > 1 ? ` ${i + 1}/${paths.length}` : ''));
    const r = await api('voice-spans', {path, sens});
    if (run !== dk.run) return;   // настройку уже сменили или окно закрыли
    if (!r || !r.spans) return dkTotal(name + ': ' + ((r && r.error) || t('sf.fail')), true);
    byFile.set(path, r.spans);
  }
  for (const c of clips) for (const x of byFile.get(cmSndOf(c))) { const y = dkOnTrack(c, x); if (y) spans.push(y); }
  dk.spans = dkMerge(spans, 0);
  dkTotal();
}
function dkClose() {
  dk.run++;
  clearTimeout(dk.timer);
  $('duckBox').classList.add('hide');
}
function dkOpen() {
  dk.music = mtSoundClips().filter(c => !tkLocked(c));
  if (!dk.music.length) return;
  mvPause();
  dk.music.forEach(kfSync);
  dk.set = dkSettings();
  dk.off = new Set(tkTracks.filter(tr => tr.off));
  dkList();
  dkShow();
  // имя файла: видно, если вместо музыки выбран сам голос
  const names = [...new Set(dk.music.map(cmSndName))];
  $('dkMusic').textContent = names.length === 1 ? names[0] : tn(dk.music.length, 'dk.clips');
  $('dkMusic').title = names.slice(0, 12).join('\n');
  const alone = !dkTracks().length;   // кроме выбранного ничего не звучит: настраивать нечего
  document.querySelector('.dk-card').classList.toggle('alone', alone);
  $('dkWarn').classList.toggle('hide', !dk.music.some(dkEdited));
  $('dkClear').classList.toggle('hide', !dk.music.some(c => kfOn(c, 'v')));
  $('duckBox').classList.remove('hide');
  $(alone ? 'dkNo' : 'dkGo').focus();
  dkFind();
}
const dkSave = () => storeSet(DK_KEY, JSON.stringify(dk.set));
function dkSet(k, v) {
  const r = DK_ROWS[k];
  if (Number.isFinite(v)) dk.set[k] = mtRnd(Math.min(Math.max(v, r.lo), r.hi), 2);
  dkShow();
  dkSave();
  if (dk.spans) dkTotal();
}
for (const k in DK_ROWS) {
  const num = $(DK_ROWS[k].id), rng = $(DK_ROWS[k].id + 'R');
  num.onchange = () => dkSet(k, num.value === '' ? NaN : +num.value);
  rng.oninput = () => dkSet(k, +rng.value);
}
$('dkSens').onclick = e => {
  const b = e.target.closest('button');
  if (!b || +b.dataset.n === dk.set.sens) return;
  dk.set.sens = +b.dataset.n;
  dkShow(); dkSave(); dkFind();
};
$('dkList').onchange = e => {
  const tr = tkTracks[+e.target.dataset.i];
  if (e.target.checked) dk.off.delete(tr); else dk.off.add(tr);
  clearTimeout(dk.timer);
  dk.run++; dk.spans = null; dkTotal(t('dk.search'));
  dk.timer = setTimeout(dkFind, 150);
};
$('dkGo').onclick = () => {
  const {music, spans, set} = dk;
  if (!spans) return;
  dkClose();
  tkDo(() => music.forEach(c => dkApply(c, spans, set)));
};
$('dkClear').onclick = () => { const music = dk.music; dkClose(); tkDo(() => music.filter(c => kfOn(c, 'v')).forEach(dkClear)); };
$('dkNo').onclick = dkClose;
$('duckBox').addEventListener('click', e => { if (e.target === $('duckBox')) dkClose(); });
$('mtDuck').onclick = dkOpen;
document.addEventListener('keydown', e => { if (e.key === 'Escape' && dkOpened()) { e.stopPropagation(); dkClose(); } }, true);
