// ---------- «Разделить на голос и музыку» ----------
// Считает separate.go: голос достаёт нейросеть, музыка — исходный звук минус голос. Модель скачивается при первом нажатии.
// Голос встаёт на место исходного звука, музыка — на дорожку под ним. Окно можно свернуть: работа идёт дальше,
// а клипы ищутся по номеру, когда всё готово, поэтому монтаж всё это время можно править.
const SP_KEY = 'konv9000.sep', SP_POLL = 500;
const SP_FINE = 'sep-melband';
const sp = {clips: [], info: null, model: '', step: 'pick', run: 0, text: '', pct: -1, err: ''};   // step: pick, get (скачивание), work

const spOpened = () => !$('sepBox').classList.contains('hide');
const spClips = () => mtSoundClips().filter(c => !tkLocked(c));
const spModel = id => sp.info.models.find(m => m.id === id);
const spWait = ms => new Promise(r => setTimeout(r, ms));
const spClock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function spDraw() {
  const busy = sp.step !== 'pick', m = !busy && sp.info && spModel(sp.model);
  $('spModels').classList.toggle('hide', busy || !sp.info);
  if (sp.info) $('spModels').innerHTML = sp.info.models.map(x => {
    const name = x.id === SP_FINE ? t('sp.fine') : t('sp.light'), note = x.id === SP_FINE ? t('sp.fineNote') : t('sp.lightNote');
    const size = x.ready ? t('sp.have') : t('sp.size', {size: fmtSize(x.size)});
    return `<label><input type="radio" name="spModel" value="${x.id}"${x.id === sp.model ? ' checked' : ''}><span><b>${esc(name)}${x.id === sp.info.pick ? ` <em>${esc(t('sp.pick'))}</em>` : ''}</b>` +
      `<small>${esc(note)} ${esc(size)}</small></span></label>`;
  }).join('');
  $('spProg').classList.toggle('hide', !busy);
  $('spText').textContent = sp.text;
  $('spPct').textContent = sp.pct >= 0 ? Math.floor(sp.pct) + '%' : '';
  $('spBar').style.width = Math.max(sp.pct, 0) + '%';
  $('spBar').parentNode.classList.toggle('hide', sp.pct < 0);
  $('spErr').textContent = sp.err;
  $('spErr').classList.toggle('hide', !sp.err);
  $('spStop').classList.toggle('hide', !busy);
  $('spNo').textContent = t(busy ? 'sp.hide' : 'close.cancel');
  $('spGo').classList.toggle('hide', busy);
  $('spGo').textContent = t(m && !m.ready ? 'sp.getGo' : 'sp.go');
  $('spGo').disabled = !m;
  $('mtSep').textContent = busy ? t('sp.busy') + (sp.pct >= 0 ? ` ${Math.floor(sp.pct)}%` : '') : t('sp.btn');
}
function spSay(text, pct = -1) { sp.text = text; sp.pct = pct; spDraw(); }

async function spOpen() {
  if (sp.step !== 'pick') { $('sepBox').classList.remove('hide'); spDraw(); $('spNo').focus(); return; }
  const list = spClips();
  if (!list.length) return;
  mvPause();
  sp.clips = list.map(c => ({id: c.id, path: c.path, comp: c.comp}));
  const names = [...new Set(list.map(cmSndName))];
  $('spName').textContent = names.length === 1 ? names[0] : tn(list.length, 'dk.clips');
  $('spName').title = names.slice(0, 12).join('\n');
  sp.err = '';
  $('sepBox').classList.remove('hide');
  spDraw();
  const info = await api('sep-info');
  if (sp.step !== 'pick') return;
  if (!info.models) { sp.err = info.error || t('sf.fail'); spDraw(); return; }
  sp.info = info;
  const last = storeGet(SP_KEY);
  sp.model = info.models.some(m => m.id === last) ? last : info.pick;
  spDraw();
  $('spGo').focus();
}
function spClose() { $('sepBox').classList.add('hide'); }

// Скачать движок и модель, если их нет. false — отменили; ошибка — исключением
async function spGet(run) {
  if (spModel(sp.model).ready) return true;
  spSay(t('sp.getting'), 0);
  const r = await api('ai-install', {models: [sp.model]});
  if (r.error) throw new Error(r.error);
  for (;;) {
    await spWait(SP_POLL);
    if (run !== sp.run) return false;
    const s = await api('sep-state'), j = s.install;
    if (!j) continue;   // связь моргнула: спросим ещё раз
    if (j.active) { spSay(t('gm.dl', {done: fmtSize(j.done) || '0', total: fmtSize(j.total), speed: fmtSize(j.speed) || '0'}), j.total > 0 ? j.done / j.total * 100 : 0); continue; }
    if (j.err) throw new Error(j.err);
    return !!j.ok;
  }
}
// Разделить один файл. null — отменили
async function spFile(run, f, note) {
  const r = await api('sep-start', {path: f.path, from: f.from, to: f.to, model: sp.model, ...(f.near ? {near: f.near, name: f.name} : {})});
  if (r.error) throw new Error(r.error);
  for (;;) {
    const s = await api('sep-state'), j = s.job;
    if (run !== sp.run) return null;
    if (j && !j.active) {
      if (j.error) throw new Error(j.error);
      return j.voice ? j : null;
    }
    if (j) {
      const text = j.stage === 'wait' ? t('sp.wait') : j.stage === 'run' ? t(j.cpu ? 'sp.cpu' : 'sp.work') : j.stage === 'save' ? t('sp.save') : t('sp.prep');
      spSay(`${text}${note} · ${spClock(j.secs)}`, j.stage === 'run' ? j.pct : -1);
    }
    await spWait(SP_POLL);
  }
}
async function spGo() {
  if (sp.step !== 'pick' || !sp.info) return;
  const run = ++sp.run, home = tkTab, end = err => { if (run !== sp.run) return; sp.step = 'pick'; sp.err = err || ''; spSay(''); };
  storeSet(SP_KEY, sp.model);
  sp.err = '';
  sp.step = 'get';
  try {
    if (!await spGet(run)) return end();
    if (run !== sp.run) return;
    sp.step = 'work';
    // один файл делится один раз, даже если выбрано несколько его кусков
    const files = new Map(), mine = sp.clips.map(x => [x, tkAnyClip(x.id)]).filter(([x, c]) => c && spSame(c, x));
    if (mine.some(([, c]) => c.comp)) spSay(t('cm.snd'));
    if (!await cmSndReady(mine.map(([, c]) => c), pct => spSay(t('cm.snd'), pct), () => run === sp.run)) return;
    for (const [x, c] of mine) {
      const path = x.snd = cmSndOf(c), d = c.comp && tkCompOf(c.comp);
      // голос и музыку композиции кладём рядом с первым файлом внутри неё: её собственный звук лежит в кэше
      const f = files.get(path) || {path, from: Infinity, to: 0, ...(d ? {near: mtPathsOf(c)[0], name: d.name} : {})};
      f.from = Math.min(f.from, c.from); f.to = Math.max(f.to, c.from + c.len);
      files.set(path, f);
    }
    const done = new Map();
    for (const f of files.values()) {
      spSay(t('sp.prep'));
      const r = await spFile(run, f, files.size > 1 ? ` ${done.size + 1}/${files.size}` : '');
      if (!r) return end();
      const voice = mtItem(r.voice), music = mtItem(r.music);
      await Promise.allSettled([voice.reading, music.reading]);
      if (voice.bad || music.bad) throw new Error(t('sf.fail'));
      done.set(f.path, {voice, music, start: r.start});
    }
    if (run !== sp.run) return;
    end();
    tkTabGo(home);   // вкладку могли сменить, пока файл делился
    const inside = sp.clips.some(x => x.comp), got = spPut(sp.clips, done);
    spClose();
    if (got) say('ok', t('sp.title'), t('sp.done') + (inside ? ' ' + t('sp.comp') : '')); else say('warn', t('sp.title'), t('sp.gone'));
  } catch (e) {
    end(e.message);
    if (run === sp.run && !spOpened()) say('warn', t('sp.title'), e.message);
  }
}
async function spStop() {
  const step = sp.step;
  sp.run++;
  sp.step = 'pick'; sp.err = '';
  spSay('');
  await api(step === 'get' ? 'ai-cancel' : 'sep-stop');
}

// ---------- дорожки ----------
// тот же клип, но из нового файла. start: с какой секунды исходного файла он начинается
function spMove(c, it, start) {
  c.path = it.path; c.src = it.dur; delete c.part; delete c.comp;
  if (!start) return;
  c.from = Math.max(c.from - start, 0);
  if (c.marks) c.marks = c.marks.map(s => s - start).filter(s => s >= 0);
  if (c.kf) c.kf = Object.fromEntries(Object.entries(c.kf).map(([p, l]) => [p, l.map(k => ({...k, s: k.s - start}))]));
}
const spFree = (tr, c) => tr.clips.every(o => c.at < o.at ? tkEnd(c) <= o.at + tkSlack() : c.at > o.at && c.at >= tkEnd(o) - tkSlack());
// дорожка для музыки: прошлая «Музыка», если там свободно, или пустая сразу под голосом, иначе новая на этом же месте
function spRow(tr, c) {
  const i = tkTracks.indexOf(tr) + 1, next = tkTracks[i], name = t('sp.track');
  const old = tkTracks.find(x => x !== tr && x.kind === 'a' && !x.lock && !!x.off === !!tr.off && x.name === name && spFree(x, c));
  if (old) return old;
  if (next && !next.lock && !next.name && !next.clips.length && !!next.off === !!tr.off) { next.name = name; return next; }
  const row = {kind: 'a', thin: false, clips: [], name, ...(tr.off ? {off: true} : {})};
  tkTracks.splice(i, 0, row);
  return row;
}
// тот ли это клип, с которым начинали
const spSame = (c, x) => c.path === x.path && c.comp === x.comp;
function spPut(list, done) {
  const from = new Map(list.map(x => [x.id, x.snd]));
  const live = list.map(x => tkById(x.id)).filter((c, i) => c && spSame(c, list[i]) && done.has(list[i].snd) && !tkLocked(c));
  if (!live.length) return 0;
  tkDo(() => {
    const picked = [];
    for (const c of live) {
      let a = c;
      if (tkTrackOf(c).kind === 'v') {   // видео и звук одним клипом: сначала отделяем звук
        tkAddSound(c, tkNext++);
        a = tkGroup(c).find(o => o !== c);
      }
      const d = done.get(from.get(c.id)), tr = tkTrackOf(a), m = Object.assign({}, a, {id: tkNext++});
      // музыка без связи с видео: иначе вместе с ней выделялся бы и голос, и «Тише под голос» нечего было бы приглушать
      for (const k of ['link', 'marks', 'dn']) delete m[k];
      spMove(a, d.voice, d.start);
      spMove(m, d.music, d.start);
      const row = spRow(tr, m);
      row.clips.push(m);
      for (const r of [tr, row]) r.clips.sort((x, y) => x.at - y.at);
      picked.push([a, m]);
      for (const it of [d.voice, d.music]) if (!mtFiles.some(f => mtKey(f.path) === mtKey(it.path))) mtFiles.push(it);
    }
    // переход держится за соседа: у музыки без соседа он стал бы другим
    for (const [a, m] of picked) {
      const near = (c, end) => tkTrackOf(c).clips.some(o => o !== c && Math.abs(end ? o.at - tkEnd(c) : tkEnd(o) - c.at) < TK_EPS * 2);
      if (near(a, false) && !near(m, false)) delete m.trIn;
      if (near(a, true) && !near(m, true)) delete m.trOut;
    }
    tkSel = new Set(picked.map(([, m]) => m.id));
  });
  return live.length;
}

$('mtSep').onclick = spOpen;
$('dkSep').onclick = () => { dkClose(); spOpen(); };
$('spGo').onclick = spGo;
$('spStop').onclick = spStop;
$('spNo').onclick = spClose;
$('spModels').onchange = e => { sp.model = e.target.value; spDraw(); const r = $('spModels').querySelector('input:checked'); if (r) r.focus(); };
$('sepBox').addEventListener('click', e => { if (e.target === $('sepBox')) spClose(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && spOpened()) { e.stopPropagation(); spClose(); } }, true);
