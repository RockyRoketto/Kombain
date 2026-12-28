// ---------- «Монтаж по тексту» ----------
// Панель на месте инспектора: вычеркнул слово, проверил стык, «Вырезать». Слова с границами даёт speechtext.go в секундах файла,
// здесь они переводятся в секунды монтажа, поэтому скорость, реверс и уже вырезанные куски учтены. Режет scApply (silence.js).
const TC_KEY = 'konv9000.textcut';
const TC_GAP = .3, TC_VIEW = .5, TC_NEAR = 1.2;   // пауза отсюда видна в тексте; запас волны вокруг выреза; сколько слышно вокруг стыка
const tc = {on: false, view: '', path: '', clips: [], text: null, id: '', items: [], sig: '', els: [], cut: new Set(), adjA: new Map(), adjB: new Map(),
  sel: null, list: [], foc: null, zoom: null, drag: '', listen: null, run: 0, err: '', now: -1, set: null, joint: null, jrun: 0};
// clips: id клипов одного файла; text: ответ speech-text; cut: ключи вычеркнутого «клип:слово» или «клип:слово:g» для паузы;
// adjA, adjB: на сколько секунд сдвинут край выреза, ключ — первое и последнее слово; sel: [откуда, докуда] в items

const tcLive = () => tc.clips.map(tkById).filter(c => c && cmSndOf(c) === tc.path);
const tcHas = i => !!tc.items[i] && tc.cut.has(tc.items[i].key);
const tcSpan = () => tc.sel ? [Math.min(...tc.sel), Math.max(...tc.sel)] : [-1, -2];
const tcSec = x => { const v = x.toFixed(2); return t('dk.sec', {s: lang === 'ru' ? v.replace('.', ',') : v}); };

// ---------- слова на дорожке ----------
function tcBuild() {
  const out = [], w = tc.text.words;
  for (const c of tcLive()) {
    const put = (key, a, b, word) => {
      const r = dkOnTrack(c, [a, b]);
      if (r && (r[1] - r[0]) * c.speed > (b - a) / 2) out.push({key: `${c.id}:${key}`, clip: c, a: r[0], b: r[1], word});   // разрезанное слово показывает тот кусок, где его больше
    };
    w.forEach((x, i) => {
      const next = i + 1 < w.length ? w[i + 1].a : x.b, gap = next - x.b >= TC_GAP;
      put(i, x.a, gap ? x.b : Math.max(next, x.b), x.t);
      if (gap) put(i + ':g', x.b, next, '');
    });
  }
  return out.sort((p, q) => p.a - q.a);
}
// подряд вычеркнутое в одном клипе — один вырез, края по кадрам
function tcFind() {
  const out = [];
  tc.items.forEach((x, i) => {
    if (!tc.cut.has(x.key)) return;
    const last = out[out.length - 1];
    if (last && last.j === i - 1 && last.clip === x.clip) { last.j = i; last.b = x.b; } else out.push({i, j: i, a: x.a, b: x.b, clip: x.clip});
  });
  const frame = 1 / tkFps();
  for (const p of out) {
    const c = p.clip, a = p.a + (tc.adjA.get(tc.items[p.i].key) || 0), b = p.b + (tc.adjB.get(tc.items[p.j].key) || 0);
    p.a = Math.max(tkRound(a), c.at);
    p.b = Math.min(tkRound(b), tkEnd(c));
    if (p.b - p.a < frame) p.b = Math.min(p.a + frame, tkEnd(c));
    p.ids = tkIds(c);
  }
  return out.filter(p => p.b - p.a > frame / 2);
}

// ---------- текст ----------
function tcText() {
  const box = $('tcText'), top = box.scrollTop;
  let h = '<p>';
  tc.items.forEach((x, i) => {
    h += x.word ? `<span class="tc-w" data-i="${i}">${esc(x.word)}</span> ` : `<span class="tc-g" data-i="${i}" title="${esc(t('tc.gapTip'))}">${scSec(x.b - x.a)}</span> `;
    if (/[.!?…؟。！？]$/.test(x.word)) h += '</p><p>';
  });
  box.innerHTML = h + '</p>';
  box.scrollTop = top;
  tc.els = [...box.querySelectorAll('[data-i]')];
  tc.now = -1;
}
function tcMarks() {
  const [a, b] = tcSpan();
  tc.els.forEach((el, i) => {
    const cls = (tc.items[i].word ? 'tc-w' : 'tc-g') + (tcHas(i) ? ' cut' : '') + (i >= a && i <= b ? ' sel' : '') + (i === tc.now ? ' now' : '');
    if (el.className !== cls) el.className = cls;
  });
}
// слово под линией кадра; зовётся из tkDrawHead на каждом кадре проигрывания
function tcNow() {
  if (tc.view !== 'text') return;
  let lo = 0, hi = tc.items.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (tc.items[m].b > tkAt + 1e-4) hi = m; else lo = m + 1; }
  const n = lo < tc.items.length && tc.items[lo].a <= tkAt + 1e-4 ? lo : -1;
  if (n === tc.now) return;
  if (tc.els[tc.now]) tc.els[tc.now].classList.remove('now');
  tc.now = n;
  const el = tc.els[n];
  if (!el) return;
  el.classList.add('now');
  if (mv.playing) el.scrollIntoView({block: 'nearest'});
}
// Зовётся из tkRender: клип подвинули, отменили шаг, сменили масштаб
function tcDraw() {
  $('tkLanes').querySelectorAll('.tc-p').forEach(e => e.remove());
  if (!tc.on) return;
  if (!tcLive().length) { tcShut(); return; }
  for (const [id, v] of [['tcStart', 'start'], ['tcRun', 'run'], ['tcMain', 'text'], ['tcGo', 'text'], ['tcPlay', 'text']]) $(id).classList.toggle('hide', tc.view !== v);
  $('tcErr').textContent = tc.err;
  $('tcErr').classList.toggle('hide', !tc.err);
  if (tc.view !== 'text') return;
  const sig = tcLive().map(c => [c.id, c.at, c.from, c.len, c.speed, !!c.reverse].join()).join('|') + '|' + tc.id + lang;
  if (sig !== tc.sig) {
    const [a, b] = (tc.sel || []).map(i => (tc.items[i] || {}).key);
    tc.sig = sig;
    tc.items = tcBuild();
    const at = k => tc.items.findIndex(x => x.key === k);
    tc.sel = a && at(a) >= 0 && at(b) >= 0 ? [at(a), at(b)] : null;
    tcText();
  }
  tc.list = tcFind();
  tcMarks();
  tcHatch();
  tcEdge();
  tcTotal();
  tcNow();
}
function tcHatch() {
  const lanes = $('tkLanes').querySelectorAll('.tk-lane'), shown = tkShown();
  tc.list.forEach((p, i) => p.ids.forEach(id => {
    const c = tkById(id), a = Math.max(p.a, c.at), b = Math.min(p.b, tkEnd(c));
    if (b <= a) return;
    const el = document.createElement('div');
    el.className = `sc-p tc-p ${tkTrackOf(c).kind}`;
    el.dataset.t = i;
    el.style.left = a * tkPps + 'px';
    el.style.width = Math.max((b - a) * tkPps, 2) + 'px';
    el.title = tcWords(p);
    lanes[shown.indexOf(tkTrackOf(c))].appendChild(el);
  }));
}
const tcWords = p => tc.items.slice(p.i, p.j + 1).map(x => x.word).filter(Boolean).join(' ') || t('tc.gap');
function tcTotal() {
  const s = tc.set, n = tc.list.length, gone = scGone(tc.list)(Infinity), was = dkMerge(tcLive().map(c => [c.at, tkEnd(c)]), 0).reduce((q, [a, b]) => q + b - a, 0);
  $('tcTotal').textContent = !tc.items.length ? t('tc.noWords') : n ? t(s.close ? 'sc.found' : 'sc.foundOpen', {n: tn(n, 'tc.places'), time: scSec(gone), was: scSec(was), now: scSec(was - gone)}) : t('tc.none');
  $('tcGo').disabled = $('tcPlay').disabled = $('tcBack').disabled = !n;
  $('tcClose').checked = s.close;
  $('tcFollow').checked = s.close && s.follow;
  $('tcFollow').disabled = !s.close;
  $('tcPlay').textContent = tc.listen && !tc.listen.to ? '■' : '▶';
  $('tcJoint').textContent = t(tc.joint || (tc.listen && tc.listen.to) ? 'sc.stop' : 'tc.joint');
}
function tcToggle() {
  const [a, b] = tcSpan(), keys = tc.items.slice(Math.max(a, 0), b + 1).map(x => x.key);
  if (!keys.length) return;
  tcQuiet();
  const back = keys.every(k => tc.cut.has(k));
  for (const k of keys) { back ? tc.cut.delete(k) : tc.cut.add(k); tc.adjA.delete(k); tc.adjB.delete(k); }
  tcDraw();
}

// ---------- края выреза ----------
function tcEdge() {
  const [a, b] = tcSpan(), p = tc.foc = tc.list.find(p => p.i <= b && p.j >= a) || null;
  $('tcEdge').classList.toggle('off', !p);
  $('tcJoint').disabled = !p;
  $('tcEdgeName').textContent = p ? `«${tcWords(p)}», ${tcSec(p.b - p.a)}` : t('tc.hint');
  $('tcWave').querySelectorAll('.tc-lb').forEach(e => e.remove());
  const cv = $('tcCv'), dpr = devicePixelRatio || 1, W = cv.width = Math.max(Math.round(cv.clientWidth * dpr), 1), H = cv.height = Math.max(Math.round(cv.clientHeight * dpr), 1);
  if (!p) return;
  const c = p.clip;
  if (tc.drag !== 'edge' || !tc.zoom) tc.zoom = [Math.max(p.a - TC_VIEW, c.at), Math.min(p.b + TC_VIEW, tkEnd(c))];
  const [z0, z1] = tc.zoom, pos = x => (x - z0) / (z1 - z0) * 100;
  const peaks = tkWavePeaks(tc.path, TK_WAVE_FINE, 0), g = cv.getContext('2d');
  if (peaks) {
    const all = [];
    for (let x = 0; x < W; x++) {
      const s0 = mvSrc(c, z0 + (z1 - z0) * x / W) * TK_WAVE_FINE, s1 = mvSrc(c, z0 + (z1 - z0) * (x + 1) / W) * TK_WAVE_FINE;
      let v = 0;
      for (let i = Math.max(Math.floor(Math.min(s0, s1)), 0), e = Math.min(Math.max(s0, s1), peaks.length); i < e; i++) if (peaks[i] > v) v = peaks[i];
      all.push(v);
    }
    const top = Math.max(...all, 20);
    g.fillStyle = getComputedStyle(cv).getPropertyValue('--tx3');
    all.forEach((v, x) => { const h = Math.max(v / top * H * .92, 1); g.fillRect(x, (H - h) / 2, 1, h); });
  } else setTimeout(() => { if (tc.foc === p) tcEdge(); }, 300);
  $('tcMid').style.left = pos(p.a) + '%';
  $('tcMid').style.width = pos(p.b) - pos(p.a) + '%';
  $('tcEdgeA').style.left = pos(p.a) + '%';
  $('tcEdgeB').style.left = pos(p.b) + '%';
  const wide = $('tcWave').clientWidth;
  for (const x of tc.items) {
    const l = Math.max(x.a, z0), r = Math.min(x.b, z1);
    if (!x.word || r <= l || (pos(r) - pos(l)) / 100 * wide < 22) continue;
    const el = document.createElement('span');
    el.className = 'tc-lb';
    el.textContent = x.word;
    el.style.left = pos(l) + '%';
    el.style.width = pos(r) - pos(l) + '%';
    $('tcWave').appendChild(el);
  }
}
function tcEdgeMove(side, x) {
  const p = tc.foc, map = side ? tc.adjB : tc.adjA, item = tc.items[side ? p.j : p.i], frame = 1 / tkFps();
  const near = tc.list[tc.list.indexOf(p) + (side ? 1 : -1)], own = near && near.clip === p.clip;
  const lo = side ? p.a + frame : own ? near.b : p.clip.at, hi = side ? (own ? near.a : tkEnd(p.clip)) : p.b - frame;
  map.set(item.key, tkRound(Math.min(Math.max(x, lo), hi)) - (side ? item.b : item.a));
  tcDraw();
}
[$('tcEdgeA'), $('tcEdgeB')].forEach((el, side) => {
  el.onpointerdown = e => {
    if (e.button || !tc.foc) return;
    e.preventDefault();
    tcQuiet();
    tc.drag = 'edge';
    el.setPointerCapture(e.pointerId);
    const [z0, z1] = tc.zoom, r = $('tcWave').getBoundingClientRect(), off = e.clientX - r.left - ((side ? tc.foc.b : tc.foc.a) - z0) / (z1 - z0) * r.width;
    el.onpointermove = ev => { if (tc.foc) tcEdgeMove(side, z0 + (ev.clientX - r.left - off) / r.width * (z1 - z0)); };
    el.onpointerup = el.onpointercancel = () => { el.onpointermove = el.onpointerup = el.onpointercancel = null; tc.drag = ''; tcDraw(); };
  };
  el.addEventListener('keydown', e => {
    if (!tc.foc || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation();
    tcQuiet();
    tcEdgeMove(side, (side ? tc.foc.b : tc.foc.a) + (e.key === 'ArrowLeft' ? -1 : 1) / tkFps());
  });
  el.ondblclick = () => { if (!tc.foc) return; (side ? tc.adjB : tc.adjA).delete(tc.items[side ? tc.foc.j : tc.foc.i].key); tcDraw(); };
});

// ---------- прослушивание ----------
// Зовётся на каждом кадре проигрывания (mvTick), как scSkip
function tcSkip() {
  if (!tc.listen || mv.rate < 0) return false;
  if (tc.listen.to && tkAt >= tc.listen.to) { mvPause(); return false; }
  const p = tc.list.find(p => tkAt >= p.a - 1e-4 && tkAt < p.b - .5 / tkFps());
  if (!p) return false;
  tkAt = p.b;
  return p.b < tkTotal() - 1e-3;
}
function tcStop() { if (tc.listen) { tc.listen = null; tcTotal(); } }
function tcJointStop() {
  tc.jrun++;
  if (!tc.joint) return;
  const list = tc.joint;
  tc.joint = null;
  list.forEach(s => { s.onended = null; try { s.stop(); } catch (e) {} });
  tcTotal();
}
function tcQuiet() { tcJointStop(); if (tc.listen) mvPause(); }
function tcPlayFrom(at, to) {
  mvPause();
  mvFileOff();
  tkAt = tkRound(at);
  tc.listen = {to};
  tcSkip();
  tcTotal();
  mvPlay();
}
function tcListen() {
  if (tc.listen && !tc.listen.to) { mvPause(); return; }
  tcQuiet();
  const list = tcLive(), from = Math.min(...list.map(c => c.at));
  tcPlayFrom(list.some(c => tkAt >= c.at && tkAt < tkEnd(c) - .1) ? tkAt : from, 0);
}
// Стык играет сразу кусками звука файла: в просмотре видео перематывается, и на стыке была бы заминка, которой в ролике нет.
// Другая скорость, реверс и вырез у края клипа (рядом уже другой клип) — через просмотр.
async function tcJoint() {
  if (tc.joint || (tc.listen && tc.listen.to)) { tcQuiet(); return; }
  const p = tc.foc;
  if (!p) return;
  tcQuiet();
  mvPause();
  const c = p.clip, a = Math.max(p.a - TC_NEAR, c.at), b = Math.min(p.b + TC_NEAR, tkEnd(c));
  if (c.speed !== 1 || c.reverse || p.a - c.at < .05 || tkEnd(c) - p.b < .05) { tcPlayFrom(a, b); return; }
  const run = ++tc.jrun, from = mvSrc(c, a);
  mvAudio();
  let buf;
  try {
    const r = await fetch(`/speech-wav?t=${TOKEN}&p=${encodeURIComponent(tc.path)}&a=${from}&b=${from + b - a}`);
    buf = r.ok && await mv.audio.decodeAudioData(await r.arrayBuffer());
  } catch (e) {}
  if (run !== tc.jrun || !tc.on) return;
  if (!buf) { tcPlayFrom(a, b); return; }
  const g = mv.audio.createGain(), parts = [];
  g.gain.value = Math.min((c.vol ?? 1) * sfGain(c), 2);
  g.connect(mv.bus);
  let x = a, at = mv.audio.currentTime + .06;
  for (const q of [...tc.list.filter(q => q.clip === c && q.b > a && q.a < b), {a: b, b}]) {
    if (q.a > x) {
      const s = mv.audio.createBufferSource();
      s.buffer = buf;
      s.connect(g);
      s.start(at, x - a, q.a - x);
      at += q.a - x;
      parts.push(s);
    }
    x = Math.max(x, q.b);
  }
  if (!parts.length) return;
  tc.joint = parts;
  parts[parts.length - 1].onended = tcJointStop;
  tcTotal();
}

// ---------- вырезание ----------
// Вырезанное слово уходит и из субтитров. Реплика знает начала своих слов; без них (.srt) место слова берётся по доле текста.
function tcCues(gone) {
  if (!tkSubs || !tkSubs.cues) return;
  const norm = s => s.toLowerCase().replace(/\u0451/g, '\u0435').replace(/[^\p{L}\p{N}]/gu, '');
  tkSubs = {...tkSubs, cues: tkSubs.cues.map(q => {
    const mine = gone.filter(x => x.b > q.a - .3 && x.a < q.b + .3);
    if (!mine.length) return q;
    const words = [...q.t.matchAll(SUBFX_WORD)], own = Array.isArray(q.w) && q.w.length === words.length;
    const at = i => own ? q.w[i] : q.a + (q.b - q.a) * words[i].index / Math.max(q.t.length, 1), dead = new Set();
    for (const x of mine) {
      let best = -1;
      words.forEach((m, i) => { if (!dead.has(i) && norm(m[0]) === norm(x.word) && Math.abs(at(i) - x.a) < (own ? .7 : 1.5) && (best < 0 || Math.abs(at(i) - x.a) < Math.abs(at(best) - x.a))) best = i; });
      if (best >= 0) dead.add(best);
    }
    if (!dead.size) return q;
    if (dead.size === words.length) return null;
    let s = '';
    words.forEach((m, i) => { const end = i + 1 < words.length ? words[i + 1].index : q.t.length; if (!dead.has(i)) s += q.t.slice(m.index, end); });
    const {w, ...rest} = q;
    return {...rest, t: s.trim(), ...(own ? {w: w.filter((v, i) => !dead.has(i))} : {})};
  }).filter(Boolean)};
  mtCueNone();
}
function tcGo() {
  if (tc.view !== 'text' || !tc.list.length) return;
  tcQuiet();
  const {close, follow} = tc.set, cuts = tc.list, words = cuts.flatMap(p => tc.items.slice(p.i, p.j + 1)).filter(x => x.word);
  const total = scApply(cuts, {pic: true, close, follow}, tcShut, () => { if (close && follow) tcCues(words); });
  if (total) say('ok', t('tc.title'), t('sc.done', {n: tn(cuts.length, 'tc.places'), time: scSec(total)}));
}

// ---------- распознавание ----------
const tcRange = () => { const l = tcLive(); return {path: tc.path, from: +Math.min(...l.map(c => c.from)).toFixed(3), to: +Math.max(...l.map(c => c.from + c.len)).toFixed(3), model: $('tcModel').value, lang: $('tcLang').value}; };
async function tcLoad() {
  const run = tc.run, r = await api('speech-text', tcRange());
  if (run !== tc.run || !tc.on) return false;
  if (r.error) tc.err = r.error;
  if (!r.words) return false;
  const id = [r.path, r.model, r.lang, r.from, r.to].join('|');
  if (id !== tc.id) { tc.id = id; tc.cut.clear(); tc.adjA.clear(); tc.adjB.clear(); }
  Object.assign(tc, {text: r, view: 'text', sig: '', sel: null, err: ''});
  tcDraw();
  $('tcText').focus();
  return true;
}
async function tcWatch(run) {
  const job = await api('whisper-state');
  if (run !== tc.run || !tc.on) return;
  if (job.active && job.kind === 'text') {
    const pct = Math.round(job.pct || 0), stage = job.stage || 'audio';
    tc.view = 'run';
    $('tcRunText').textContent = t({tool: 'mt.auto.getTool', model: 'mt.auto.getModel', audio: 'mt.auto.audio', speech: 'mt.auto.speech'}[stage]) + (stage === 'audio' ? '' : ` ${pct}%`);
    $('tcBar').style.width = (stage === 'audio' ? 0 : pct) + '%';
    tcDraw();
    setTimeout(tcWatch, 400, run);
    return;
  }
  tc.err = job.kind === 'text' && job.err || '';
  if (tc.err || !await tcLoad()) { if (run === tc.run && tc.on) { tc.view = 'start'; tcDraw(); } }
}
async function tcOpen() {
  const all = mtSoundClips().filter(c => !tkLocked(c) && sfHeard(c));
  if (!all.length) return;
  mvPause();
  scShut();
  tcShut();
  const list = all.filter(c => c.path === all[0].path && c.comp === all[0].comp), run = ++tc.run;
  let o = {};
  try { o = JSON.parse(storeGet(TC_KEY)) || {}; } catch (e) {}
  Object.assign(tc, {on: true, view: '', path: cmSndOf(list[0]), clips: list.map(c => c.id), set: {close: o.close !== false, follow: o.follow !== false}, sel: null, sig: '', err: '', foc: null, list: [], items: []});
  $('tcLang').value = $('mtAutoLang').value;
  $('tcModel').value = $('mtAutoModel').value;
  $('tcName').textContent = $('tcName').title = cmSndName(list[0]);
  $('mtPanel').classList.add('tc-on');
  $('tcBox').classList.remove('hide');
  if (list[0].comp) {   // сначала звук композиции одним файлом
    const show = pct => { tc.view = 'run'; $('tcRunText').textContent = t('cm.snd'); $('tcBar').style.width = pct + '%'; tcDraw(); };
    show(0);
    try { if (!await cmSndReady(list, show, () => run === tc.run && tc.on)) return; } catch (e) { tcShut(); say('warn', t('tc.title'), e.message); return; }
    tc.path = cmSndOf(list[0]);
  }
  await tcWatch(run);
}
function tcShut() {
  if (!tc.on) return;
  tcQuiet();
  tc.run++;
  Object.assign(tc, {on: false, view: '', list: [], items: [], els: [], sel: null, foc: null});
  $('mtPanel').classList.remove('tc-on');
  $('tcBox').classList.add('hide');
  tcDraw();
}
$('tcHear').onclick = () => dialog(async () => {
  const model = $('tcModel').value, info = await api('whisper-info');
  const need = (info.tool ? 0 : info.toolSize) + (info.models && info.models[model] ? 0 : mtAutoSizes[model]);
  if (need > 0 && !await askYes(t('mt.auto.ask', {size: fmtSize(need)}), t('ask.download'))) return;
  if (!tc.on) return;
  mvPause();
  tc.err = '';
  const r = await api('speech-text', {...tcRange(), start: true});
  if (r.error) { tc.err = r.error; tcDraw(); return; }
  tcWatch(tc.run);
});
$('tcHalt').onclick = () => api('whisper-cancel');
$('tcAgain').onclick = () => { tcQuiet(); tc.view = 'start'; tcDraw(); };
// язык и модель те же, что у автосубтитров
[['tcLang', 'mtAutoLang'], ['tcModel', 'mtAutoModel']].forEach(([id, from]) => {
  $(id).innerHTML = $(from).innerHTML;
  $(id).addEventListener('change', async () => {
    $(id).blur();
    $(from).value = $(id).value;
    $(from).dispatchEvent(new Event('change'));
    tc.err = '';
    if (tc.on && !await tcLoad()) tcDraw();   // этим языком и моделью уже распознано
  });
});
const tcSave = () => { storeSet(TC_KEY, JSON.stringify(tc.set)); tcDraw(); };
$('tcClose').onchange = e => { tc.set.close = e.target.checked; tcSave(); };
$('tcFollow').onchange = e => { tc.set.follow = e.target.checked; tcSave(); };
$('mtByText').onclick = tcOpen;
$('tcNo').onclick = tcShut;
$('tcBack').onclick = () => { tcQuiet(); tc.cut.clear(); tc.adjA.clear(); tc.adjB.clear(); tcDraw(); };
$('tcPlay').onclick = tcListen;
$('tcJoint').onclick = tcJoint;
$('tcGo').onclick = tcGo;

// ---------- мышь и клавиши ----------
const tcAt = e => { const el = document.elementFromPoint(e.clientX, e.clientY), w = el && el.closest('#tcText [data-i]'); return w ? +w.dataset.i : -1; };
$('tcText').addEventListener('pointerdown', e => {
  if (e.button) return;
  const i = tcAt(e);
  if (i < 0) return;
  e.preventDefault();
  $('tcText').focus();
  tcQuiet();
  mvPause();
  tc.sel = e.shiftKey && tc.sel ? [tc.sel[0], i] : [i, i];
  tc.drag = 'text';
  $('tcText').setPointerCapture(e.pointerId);
  if (!e.shiftKey) tkSeek(tc.items[i].a);
  tcMarks(); tcEdge();
});
$('tcText').addEventListener('pointermove', e => {
  if (tc.drag !== 'text') return;
  const r = $('tcText').getBoundingClientRect();
  if (e.clientY < r.top + 12) $('tcText').scrollTop -= 12; else if (e.clientY > r.bottom - 12) $('tcText').scrollTop += 12;
  const i = tcAt(e);
  if (i < 0 || !tc.sel || i === tc.sel[1]) return;
  tc.sel = [tc.sel[0], i];
  tcMarks(); tcEdge();
});
['pointerup', 'pointercancel'].forEach(n => $('tcText').addEventListener(n, () => { if (tc.drag === 'text') tc.drag = ''; }));
// штриховка на клипе выбирает своё место в тексте; щелчок мимо снимает выделение слов, и Delete снова удаляет клипы
$('tkLanes').addEventListener('pointerdown', e => {
  if (!tc.on || !tc.items.length) return;
  const el = e.target.closest('.tc-p'), p = el && tc.list[+el.dataset.t];
  tcQuiet();
  tc.sel = p ? [p.i, p.j] : null;
  tcMarks(); tcEdge();
  if (!p) return;
  e.stopPropagation();
  e.preventDefault();
  tc.els[p.i].scrollIntoView({block: 'nearest'});
}, true);
document.addEventListener('keydown', e => {
  if (!tc.on || tab !== 'mont' || document.querySelector('.modal:not(.hide)')) return;
  const stop = () => { e.preventDefault(); e.stopPropagation(); };
  if (e.key === 'Escape') { stop(); tcShut(); return; }
  if (tc.view !== 'text' || tkTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && tc.sel) { stop(); tcToggle(); return; }
  if (document.activeElement !== $('tcText') || !['ArrowLeft', 'ArrowRight'].includes(e.key) || !tc.items.length) return;
  stop();
  tcQuiet();
  const d = e.key === 'ArrowLeft' ? -1 : 1, i = Math.min(Math.max(tc.sel ? tc.sel[1] + d : Math.max(tc.now, 0), 0), tc.items.length - 1);
  tc.sel = e.shiftKey && tc.sel ? [tc.sel[0], i] : [i, i];
  tkSeek(tc.items[tcSpan()[0]].a);
  tcMarks(); tcEdge();
  tc.els[i].scrollIntoView({block: 'nearest'});
}, true);
new ResizeObserver(() => { if (tc.on && tc.view === 'text') tcEdge(); }).observe($('tcWave'));
new MutationObserver(() => { if (tc.on && tc.view === 'text') tcEdge(); }).observe(document.documentElement, {attributeFilter: ['data-theme']});
