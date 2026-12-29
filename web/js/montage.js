// ---------- вкладка «Монтаж»: окно файлов, вьюпорт, панель клипа, отправка в конвертер. Сами дорожки: tracks.js ----------
let mtFiles = [];             // окно файлов: {name, dir, path, size, dur, w, h, fps, kind, bad}; kind: 'v' видео, 'p' фото, 'a' звук
const mtKnown = new Map();    // уже прочитанные файлы: отмена возвращает файл без нового чтения
let mtLast = '';

const mtFits = name => MEDIA.test(name);
const mtKey = p => p.toLowerCase();
const mtFile = p => mtKnown.get(mtKey(p));
function mtItem(path, size) {
  const key = mtKey(path);
  let it = mtKnown.get(key);
  if (!it) {
    it = {name: base(path), dir: dirOf(path), path, size: size || 0};
    mtKnown.set(key, it);
    it.reading = mtRead(it);
  }
  return it;
}
async function mtRead(it) {
  const mi = await api('info', {path: it.path, last: true});
  it.dur = mi.dur; it.w = mi.rotated ? mi.h : mi.w; it.h = mi.rotated ? mi.w : mi.h; it.fps = mi.fps;
  it.size = it.size || mi.size || 0;
  it.audio = !!mi.acodec; it.tint = !!mi.tint; it.last = mi.last || 0;   // tint: цвет верный только у копии (proxy.go, tagMisread)
  it.kind = IMAGES.test(it.name) ? 'p' : mi.vcodec && !mi.cover ? 'v' : mi.acodec ? 'a' : '';
  it.bad = !!mi.error || !it.kind || (it.kind !== 'p' && !(it.dur > 0));
  cmFresh();
  tkRender(); mtRender(); mtPanel(); mvShow();
}
function mtSetFiles(list) {
  const seen = new Set();
  mtFiles = [];
  for (const f of list) {
    const key = mtKey(f.path);
    if (seen.has(key)) continue;
    seen.add(key);
    mtFiles.push(mtItem(f.path, f.size));
  }
}
// Брошенные мимо дорожек файлы падают в окно файлов, на дорожки их переносят мышью. Что уже есть в окне, второй раз не встаёт.
function mtAdd(list) {
  const bad = [], fresh = [];
  for (const f of list || []) {
    const name = base(f.path);
    if (!mtFits(name)) bad.push(name);
    else if (!mtFiles.some(x => mtKey(x.path) === mtKey(f.path))) fresh.push(f);
  }
  if (bad.length) say('warn', t('mt.notMedia'), bad.join(', '));
  if (fresh.length) tkDo(() => { fresh.forEach(f => mtFiles.push(mtItem(f.path, f.size))); });
}
// Файлы брошены на дорожку: на каждой дорожке встают друг за другом от места броска. Окно файлов и дорожка меняются одним шагом отмены.
async function mtAddAt(list, aim) {
  const names = (list || []).map(f => base(f.path)), bad = names.filter(n => !mtFits(n));
  if (bad.length) say('warn', t('mt.notMedia'), bad.join(', '));
  const items = (list || []).filter(f => mtFits(base(f.path))).map(f => mtItem(f.path, f.size));
  if (!items.length) return;
  await Promise.allSettled(items.map(it => it.reading));   // длина и вид файла известны только после чтения
  const good = items.filter(it => !it.bad && it.kind);
  if (good.length < items.length) say('warn', t('mt.noDurTitle'), t('mt.noDur'));
  mvFileOff();
  tkDo(() => {
    items.forEach(it => { if (!mtFiles.includes(it)) mtFiles.push(it); });
    const next = new Map(), ids = [];
    for (const it of good) {
      // пока файлы читались, дорожка могла исчезнуть; звук не встанет на видео, и наоборот: тогда первая подходящая в то же время
      const tr = tkTracks.includes(aim.tr) && tkFitsTrack(it, aim.tr) ? aim.tr : tkFirstOf(it.kind === 'a' ? 'a' : 'v');
      const c = tkPlace(it, tr, next.has(tr) ? next.get(tr) : aim.at);
      next.set(tr, tkEnd(c));
      ids.push(...tkIds(c));
    }
    tkSel = new Set(ids);
  });
}
// файл из плеера: встаёт в окно файлов и в конец дорожки
async function mtShow(f) {
  mtAdd([f]);
  const it = mtFile(f.path);
  if (!it) return;
  await it.reading;
  if (it.bad) { say('warn', t('mt.noDurTitle'), t('mt.noDur')); return; }
  if (!tkClips().some(c => mtKey(c.path) === mtKey(f.path))) tkDo(() => { tkAppend(it); });
}
function mtRemove(it) {
  if (mv.file === it) mvFileOff();
  if (tkAllTracks().some(tr => tr.lock && tr.clips.some(c => mtKey(c.path) === mtKey(it.path)))) { say('warn', t('tk.lockedTitle'), t('tk.lockedFile')); return; }
  tkDo(() => {
    mtFiles = mtFiles.filter(x => x !== it);
    tkAllTracks().forEach(tr => { tr.clips = tr.clips.filter(c => mtKey(c.path) !== mtKey(it.path)); });
  });
}
function mtClear() {
  if (tkTab) tkTabLeave(); else mvFileOff();
  tkDo(() => { tkComps = []; tkTab = 0; tkTabs = []; tkMain = null; tkViews.clear(); mtFiles = []; tkTracks = tkFresh(); tkAt = 0; tkPath = ''; tkIn = tkOut = null; tkMarkers = []; tkCanvas = null; tkSubs = null; tkGuides = {x: [], y: []}; });
}
function mtRender() {
  const n = mtFiles.length + tkComps.length;   // композиции стоят под файлами (comppanel.js)
  $('mtEmpty').classList.toggle('hide', n > 0);
  $('mtList').classList.toggle('hide', !n);
  $('mtAllIn').classList.toggle('hide', !mtFiles.length);
  $('mtCnt').textContent = n ? tn(n, 'n.pcs') : '';
  const onRows = new Set(tkAllClips().map(c => mtKey(c.path)));   // и в закрытых композициях
  const html = mtFiles.map((it, i) => {
    const used = onRows.has(mtKey(it.path));
    return `<div class="f sel mt-file${used ? ' used' : ''}${it.bad ? ' error' : ''}${mv.file === it ? ' cur' : ''}" data-i="${i}" title="${esc(it.path)}">` +
      `<div class="badge th"><img src="${thumbUrl(it.path, .1, 160)}" alt="" draggable="false" loading="lazy" onerror="this.remove()"><span class="ex">${esc(ext(it.name))}</span></div>` +
      `<div class="meta"><div class="n">${esc(it.name)}</div><div class="sub">${it.bad ? esc(t('mt.badFile')) : (it.dur > 0 && it.kind !== 'p' ? fmtDur(it.dur) + ' · ' : '') + fmtSize(it.size)}</div></div>` +
      `<button class="x" data-a="rm" title="${t('list.remove')}" aria-label="${t('list.remove')}">✕</button></div>`;
  }).join('') + cmListHtml();
  if (html !== mtLast && !$('mtList').querySelector('.cm-ren')) { $('mtList').innerHTML = html; mtLast = html; }   // открытое поле имени не сбивать
  mtInfo();
}
function mtButtons() {
  $('mtSend').disabled = $('start').disabled;
  $('dock').classList.toggle('hide', (tab === 'mont' || tab === 'play' || tab === 'util' || tab === 'color' || tab === 'board' || tab === 'gen' || tab === 'qr') && !snap.running);
}
function mtTabChanged() {
  if (tab !== 'mont') { mvPause(); mvUnload(); return; }
  plHold();
  mtSplitLoad(); mtVSplitLoad();
  tkRender();
  mvShow();
  mtCopies();
}

// ---------- разделитель между верхом и дорожками: высота дорожек тянется мышью и запоминается ----------
const MT_SPLIT_KEY = 'konv9000.mtSplit';
function mtSplitSet(h) {
  const view = $('montView').clientHeight;
  // сверху остаётся место на вьюпорт с кнопками, снизу на панель и шкалу с одной дорожкой
  const max = Math.max(view - 240, 170), v = Math.min(Math.max(h, 170), max);
  $('tkBox').style.maxHeight = 'none';
  $('tkBox').style.height = v + 'px';
  mvSizeCanvas();
  return v;
}
$('mtSplit').addEventListener('pointerdown', e => {
  if (e.button !== 0) return;
  e.preventDefault();
  const bar = $('mtSplit'), y0 = e.clientY, h0 = $('tkBox').offsetHeight;
  let cur = h0;
  bar.setPointerCapture(e.pointerId);
  bar.classList.add('on');
  const move = ev => { cur = mtSplitSet(h0 - (ev.clientY - y0)); };
  const up = () => {
    bar.removeEventListener('pointermove', move);
    bar.removeEventListener('pointerup', up);
    bar.removeEventListener('pointercancel', up);
    bar.classList.remove('on');
    storeSet(MT_SPLIT_KEY, cur);
  };
  bar.addEventListener('pointermove', move);
  bar.addEventListener('pointerup', up);
  bar.addEventListener('pointercancel', up);
});
function mtSplitLoad() { const h = +storeGet(MT_SPLIT_KEY); if (h > 0) mtSplitSet(h); }
window.addEventListener('resize', () => { if (tab === 'mont') { mtSplitLoad(); mtVSplitLoad(); } });
// Ширина панели эффектов: тянется за полосу между ней и вьюпортом, двойной щелчок возвращает как было
const MT_VSPLIT_KEY = 'konv9000.mtPanelW';
function mtVSplitPlace() {
  const p = $('mtPanel'), bar = $('mtVSplit');
  const v = $('mtStage').closest('.mt-view');
  // полоса шириной 10 px ровно посередине зазора между вьюпортом и панелью
  Object.assign(bar.style, {left: Math.round((v.offsetLeft + v.offsetWidth + p.offsetLeft) / 2) - 5 + 'px', top: p.offsetTop + 'px', height: p.offsetHeight + 'px'});
}
function mtVSplitSet(w) {
  const view = $('montView').clientWidth, left = $('mtStage').closest('.mt-view').offsetLeft;
  const v = Math.round(Math.min(Math.max(w, 240), Math.max(view - left - 320, 240)));
  $('montView').style.setProperty('--mt-right', v + 'px');
  mvSizeCanvas();
  return v;
}
function mtVSplitLoad() { const w = +storeGet(MT_VSPLIT_KEY); if (w > 0) mtVSplitSet(w); }
new ResizeObserver(mtVSplitPlace).observe($('mtPanel'));
$('mtVSplit').addEventListener('pointerdown', e => {
  if (e.button !== 0) return;
  e.preventDefault();
  const bar = $('mtVSplit'), x0 = e.clientX, w0 = $('mtPanel').offsetWidth;
  let cur = w0;
  bar.setPointerCapture(e.pointerId);
  bar.classList.add('on');
  const move = ev => { cur = mtVSplitSet(w0 - (ev.clientX - x0)); mtVSplitPlace(); };
  const up = () => {
    bar.removeEventListener('pointermove', move);
    bar.removeEventListener('pointerup', up);
    bar.removeEventListener('pointercancel', up);
    bar.classList.remove('on');
    storeSet(MT_VSPLIT_KEY, cur);
  };
  bar.addEventListener('pointermove', move);
  bar.addEventListener('pointerup', up);
  bar.addEventListener('pointercancel', up);
});
$('mtVSplit').addEventListener('dblclick', () => {
  $('montView').style.removeProperty('--mt-right');
  storeSet(MT_VSPLIT_KEY, '');
  mvSizeCanvas();
  mtVSplitPlace();
});

// ---------- перенос файла на дорожку ----------
// Файлы из Проводника над дорожками: метка места и линия магнита. Длина файла до броска неизвестна, поэтому метка условной длины.
function mtDropHide() { $('tkDrop').classList.add('hide'); $('tkSnapLine').classList.add('hide'); }
function mtDropHover(e) {
  const r = tkRowAt(e.clientY), tr = tkShown()[r], box = $('tkScroll').getBoundingClientRect(), drop = $('tkDrop');
  if (!tr || e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) { mtDropHide(); return null; }
  let at = tkTimeAt(e);
  at = Math.max(at + tkSnapBy([at], tkSnapPts(new Set())), 0);
  $('tkLanes').querySelectorAll('.tk-lane')[r].appendChild(drop);
  drop.style.left = at * tkPps + 'px';
  drop.style.width = TK_PHOTO * tkPps + 'px';
  drop.classList.remove('hide');
  return {tr, at};
}
function mtDragFile(e, it) {
  const x0 = e.clientX, y0 = e.clientY;
  let ghost = null, follow = null, row = -1, at = 0, ins = -1;   // ins: куда встанет файл, если отпустить над списком
  const drop = $('tkDrop');
  const len = () => it.kind === 'p' ? TK_PHOTO : it.dur;
  const lanes = () => $('tkLanes').querySelectorAll('.tk-lane');
  const place = ev => {
    const r = tkRowAt(ev.clientY), tr = tkShown()[r], box = $('tkScroll').getBoundingClientRect();
    const inside = r >= 0 && ev.clientX >= box.left && ev.clientX <= box.right && tkFitsTrack(it, tr);
    row = inside ? r : -1;
    drop.classList.toggle('hide', !inside);
    if (!inside) { $('tkSnapLine').classList.add('hide'); return; }
    at = tkTimeAt(ev);
    at = Math.max(at + tkSnapBy([at, at + len()], tkSnapPts(new Set())), 0);
    lanes()[r].appendChild(drop);
    drop.style.left = at * tkPps + 'px';
    drop.style.width = len() * tkPps + 'px';
  };
  // порядок в самом списке: над списком показываем линию вставки, отпустили там — файл встаёт на это место
  const rows = () => [...$('mtList').querySelectorAll('.f[data-i]')];
  const from = () => mtFiles.indexOf(it);
  const insMark = i => {
    rows().forEach(r => r.classList.remove('ins-before', 'ins-after'));
    const rs = rows();
    if (i < 0 || !rs.length || i === from() || i === from() + 1) return;   // на своём же месте ничего не меняется
    if (i >= rs.length) rs[rs.length - 1].classList.add('ins-after'); else rs[i].classList.add('ins-before');
  };
  const listAt = ev => {
    const b = $('mtList').getBoundingClientRect();
    if (it.comp) return -1;   // порядок меняется только у файлов
    if (ev.clientX < b.left || ev.clientX > b.right || ev.clientY < b.top || ev.clientY > b.bottom) return -1;
    return rows().filter(r => { const q = r.getBoundingClientRect(); return ev.clientY > q.top + q.height / 2; }).length;
  };
  const move = ev => {
    if (ev.pointerId !== e.pointerId) return;
    if (!ghost) {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < KIN.drag) return;
      if (it.bad || !it.kind) { end(); say('warn', t('mt.noDurTitle'), t('mt.noDur')); return; }
      if (it.comp && !cmCanPut(it)) { end(); return; }
      ghost = document.createElement('div');
      ghost.className = 'tk-ghost';
      ghost.textContent = it.name;
      ghost.style.left = x0 + 'px';
      ghost.style.top = y0 + 'px';
      document.body.appendChild(ghost);
      follow = kinFollow(ghost, {still: true});
    }
    follow.aim(ev.clientX - x0, ev.clientY - y0);
    place(ev);
    ins = row < 0 ? listAt(ev) : -1;
    insMark(ins);
  };
  const end = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
  };
  const up = ev => {
    if (ev.pointerId !== e.pointerId) return;
    end();
    if (!ghost) return;
    drop.classList.add('hide');
    $('tkSnapLine').classList.add('hide');
    insMark(-1);
    const f = from();
    if (ev.type === 'pointerup' && row < 0 && ins >= 0 && f >= 0) {
      follow.stop();
      ghost.remove();
      const to = ins > f ? ins - 1 : ins;
      if (to !== f) tkDo(() => { mtFiles.splice(to, 0, mtFiles.splice(f, 1)[0]); });
    } else if (ev.type === 'pointerup' && row >= 0) {
      const tr = tkShown()[row];
      follow.stop();
      ghost.remove();
      tkDo(() => { tkSel = new Set(tkIds(tkPlace(it, tr, at))); });
    } else follow.land(0, 0, () => ghost.remove());
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}
$('mtList').addEventListener('pointerdown', e => {
  const row = e.target.closest('.f');
  if (e.button !== 0 || !row || e.target.closest('button')) return;
  const it = mtFiles[+row.dataset.i];
  if (it) { e.preventDefault(); mtDragFile(e, it); }
});
$('mtList').addEventListener('click', e => {
  const row = e.target.closest('.f');
  const it = row && mtFiles[+row.dataset.i];
  if (!it) return;
  if (e.target.closest('[data-a="rm"]')) mtRemove(it);
  else mvFileShow(it);   // щелчок показывает файл во вьюпорте, щелчок по дорожкам возвращает монтаж
});
$('mtList').addEventListener('dblclick', e => {
  const row = e.target.closest('.f');
  const it = row && mtFiles[+row.dataset.i];
  if (!it || e.target.closest('button')) return;
  if (it.bad || !it.kind) { say('warn', t('mt.noDurTitle'), t('mt.noDur')); return; }
  mvFileOff();
  tkDo(() => { tkSel = new Set(tkIds(tkAppend(it))); });
});
// старая склейка: все файлы по порядку, встык
$('mtAllIn').onclick = () => {
  const list = mtFiles.filter(it => it.kind && !it.bad);
  if (list.length) tkDo(() => list.forEach(tkAppend));
  tkFit();
};
pickButtons('mtAddFiles', 'mtAddFolder', mtAdd);
$('mtClear').onclick = mtClear;

// ---------- панель эффектов ----------
// Разделы свёрнуты, пока их не откроют; что открыто, запоминается. Новому разделу хватит data-sec в разметке.
(() => {
  const key = 'konv9000.mtSecs';
  const open = mtSecsOpen = {};
  try { Object.assign(open, JSON.parse(localStorage.getItem(key))); } catch (err) {}
  $('mtPanel').querySelectorAll('details[data-sec]').forEach(d => {
    d.open = open[d.dataset.sec] ?? d.open;   // пока не трогали, как в разметке (атрибут open)
    d.addEventListener('toggle', () => {
      if (d.classList.contains('mt-off')) return;
      open[d.dataset.sec] = d.open;
      try { localStorage.setItem(key, JSON.stringify(open)); } catch (err) {}
    });
  });
})();
// Значение в заголовке свёрнутого раздела: пусто, пока в разделе всё как было
const mtSum = (id, text) => { $(id).textContent = text; };
const mtFadeSum = (a, b) => [a ? '↗' + a : '', b ? '↘' + b : ''].filter(Boolean).join(' ');
let mtTrimIt = null;   // что открыто в окне обрезки
// Вкладки инспектора: полоса значков слева. Выбор запоминается; если вкладке нечего показать (нет такого клипа), видна первая доступная.
// Точка на значке: внутри что-то изменено. Раздел, который в вкладке один, всегда открыт.
const MT_TAB_KEY = {clip: 'mt.tab.clip', frame: 'mt.tab.frame', color: 'mt.tab.color', fx: 'mt.tab.fx', anim: 'mt.tab.anim', sound: 'mt.tab.sound', subs: 'mt.tab.subs', trans: 'mt.tab.trans', out: 'mt.tab.out'};
let mtTab = 'frame';
try { mtTab = localStorage.getItem('konv9000.mtTab2') || 'frame'; } catch (err) {}
// Первая вкладка называется и рисуется по выбранному клипу: клип, надпись или фигура.
const MT_CLIP_TAB = {
  clip: ['mt.tab.clip', '<circle cx="12" cy="13.5" r="7.5"/><path d="M12 9.5v4l2.5 2M10 2.5h4M18.5 5.5l1.5 1.5"/>'],
  text: ['mt.tab.text', '<path d="M5 7V5h14v2M12 5v14M9 19h6"/>'],
  adj: ['mt.tab.adj', '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 14 14 4M10 20 20 10M4 20 20 4"/>'],
  comp: ['mt.tab.comp', '<rect x="8.5" y="8.5" width="12" height="12" rx="1.5"/><path d="M15.5 8.5V5A1.5 1.5 0 0 0 14 3.5H5A1.5 1.5 0 0 0 3.5 5v9A1.5 1.5 0 0 0 5 15.5h3.5"/>'],
  shape: ['mt.tab.shape', '<rect x="3.5" y="3.5" width="11" height="11" rx="1.5"/><circle cx="15" cy="15" r="5.5"/>'],
};
// слой-корректировка (adjpanel.js): здесь, потому что mtTabs зовётся раньше, чем выполнится тот файл
const mtAdjClips = () => tkSelected().filter(c => c.adj);
const mtAllAdj = () => { const list = tkSelected(); return list.length > 0 && list.every(c => c.adj); };
// клипы с картинкой: у корректировки нет удаления фона, тени и режима наложения
const mtPicClips = () => mtFrameClips().filter(c => !c.adj);
function mtClipTab() {
  const c = tkOne(), kind = c && c.text ? 'text' : c && c.shape ? 'shape' : mtAllAdj() ? 'adj' : c && c.comp ? 'comp' : 'clip', [key, icon] = MT_CLIP_TAB[kind];
  const b = $('mtTabs').querySelector('[data-tab=clip]'), label = b.querySelector('.mt-tl');
  MT_TAB_KEY.clip = key;
  if (b.dataset.kind !== kind) { b.dataset.kind = kind; b.querySelector('svg').innerHTML = icon; }
  b.dataset.i18nTitle = b.dataset.i18nAria = label.dataset.i18n = key;
  label.textContent = b.title = t(key);
  b.setAttribute('aria-label', t(key));
}
function mtHas() {
  const v = mtFrameClips().length > 0, any = tkSelected().length > 0;
  return {clip: any, frame: v, color: v, fx: v, anim: v, sound: mtSoundClips().length > 0, subs: !tkTab, trans: true, out: true};   // порядок запасной вкладки: без клипа открываются Субтитры
}
function mtTabs() {
  trFill();   // вкладка «Переходы» (trpanel.js)
  mtClipTab();
  const has = mtHas(), show = has[mtTab] ? mtTab : Object.keys(has).find(k => has[k]);
  $('mtPanel').querySelectorAll('.mt-pane').forEach(p => {
    const id = p.dataset.tab, b = $('mtTabs').querySelector(`[data-tab="${id}"]`);
    p.classList.toggle('hide', id !== show);
    b.classList.toggle('on', id === show);
    b.disabled = !has[id];
    b.classList.toggle('mark', has[id] && [...p.querySelectorAll('summary em')].some(e => e.textContent && e.id !== 'mtShapeName' && !e.closest('.mt-one.hide, details.hide')));
    const secs = [...p.querySelectorAll('details[data-sec]')].filter(d => !d.closest('.hide:not(.mt-pane)'));
    if (secs.length === 1 && !secs[0].classList.contains('mt-off')) secs[0].open = true;
  });
  $('mtTabName').textContent = t(MT_TAB_KEY[show]);
  $('mtNoClip').classList.toggle('hide', tkSelected().length > 0 || show === 'trans');
  const clipTab = !['subs', 'out', 'trans'].includes(show);
  $('mtClipName').classList.toggle('hide', !clipTab || !tkSelected().length);
  mtSegsShow();
  mtResetSync();
}
function mtTabGo(id) {
  mtTab = id;
  try { localStorage.setItem('konv9000.mtTab2', mtTab); } catch (err) {}
  mtTabs();
}
$('mtTabs').addEventListener('click', e => {
  const b = e.target.closest('.mt-tab');
  if (!b || b.disabled) return;
  mtTabGo(b.dataset.tab);
});
// Поиск по настройкам: строка ищется в подписях на обоих языках и в ключевых словах раздела (mt.kw.раздел).
// Щелчок по найденному открывает вкладку и раздел и подсвечивает строку.
const mtNorm = s => s.toLowerCase().replace(/\u0451/g, '\u0435').replace(/<[^>]*>/g, ' ');
const mtBoth = key => I18N.ru[key] && I18N.en[key] ? I18N.ru[key] + ' ' + I18N.en[key] : '';
let mtIndex = null;
function mtIndexBuild() {
  mtIndex = [];
  $('mtPanel').querySelectorAll('.mt-pane details[data-sec]').forEach(d => {
    const tab = d.closest('.mt-pane').dataset.tab, sec = d.dataset.sec;
    const name = d.querySelector('summary [data-i18n]').dataset.i18n;
    const base = mtBoth(name) + ' ' + mtBoth('mt.kw.' + sec);
    const tabs = tab === 'clip' ? Object.values(MT_CLIP_TAB).map(x => mtBoth(x[0])).join(' ') : mtBoth(MT_TAB_KEY[tab]);
    mtIndex.push({tab, d, el: null, key: name, hay: mtNorm(base + ' ' + tabs)});   // раздел: по названию и ключевым словам
    d.querySelectorAll('.mt-row, label.sw, .mt-btns > .btn').forEach(el => {
      const lab = el.querySelector('[data-i18n]') || el;
      if (!lab.dataset.i18n) return;
      const keys = [lab.dataset.i18n, el.dataset.i18nTitle, lab.dataset.i18nTitle].filter(Boolean);
      mtIndex.push({tab, d, el, key: lab.dataset.i18n, hay: mtNorm(keys.map(mtBoth).join(' '))});   // строка: только по своей подписи
    });
  });
}
// Строка внутри скрытого тела, которое открывает тумблер перед ним (тень выключена): находится, щелчок подсвечивает тумблер.
// Любое другое скрытие (нет нужного клипа, другой вид слоя) по-прежнему прячет строку из поиска.
function mtHiddenBy(el) {
  const h = el.closest('.hide:not(.mt-pane)');
  if (!h) return null;
  const s = el.closest('details.mt-tg, details[data-sec^=anim]');
  if (s && s.contains(h) && (h.parentElement === s || h.id.startsWith('mtAnimMore')) && !s.closest('.hide:not(.mt-pane)')) return s.querySelector('summary');   // выключенный раздел и невыбранная анимация: подсветить заголовок
  const sw = h.previousElementSibling;
  return sw && sw.matches('label.sw') && !sw.closest('.hide:not(.mt-pane)') ? sw : false;
}
function mtFind() {
  const q = mtNorm($('mtFind').value).split(/\s+/).filter(Boolean), box = $('mtHits');
  box.classList.toggle('hide', !q.length);
  if (!q.length) return;
  if (!mtIndex) mtIndexBuild();
  const has = mtHas();
  const hits = mtIndex.filter(x => q.every(w => x.hay.includes(w)) && mtHiddenBy(x.el || x.d) !== false)
    .sort((a, b) => !has[a.tab] - !has[b.tab]).slice(0, 12);
  box.innerHTML = hits.length ? '' : `<div class="note">${esc(t('mt.findNone'))}</div>`;
  hits.forEach(x => {
    const b = document.createElement('button');
    b.className = 'mt-hit';
    b.disabled = !has[x.tab];
    if (b.disabled) b.title = t('mt.noClip');
    const where = [t(MT_TAB_KEY[x.tab]), x.el ? t(x.d.querySelector('summary [data-i18n]').dataset.i18n) : ''].filter(Boolean).join(' › ');
    b.innerHTML = `${esc(t(x.key).replace(/<[^>]*>/g, ''))}<small>${esc(where)}</small>`;
    b.onclick = () => {
      mtTabGo(x.tab);
      if (!x.d.classList.contains('mt-off')) x.d.open = true;
      const el = mtHiddenBy(x.el || x.d) || x.el || x.d;
      el.scrollIntoView({block: 'center'});
      el.classList.remove('mt-flash'); el.offsetWidth; el.classList.add('mt-flash');
      $('mtFind').value = ''; box.classList.add('hide');
      const f = el.matches('input,select') ? el : el.querySelector('input:not([type=range]),select,textarea');
      if (f) f.focus({preventScroll: true});
    };
    box.append(b);
  });
}
$('mtFind').addEventListener('input', mtFind);
$('mtFind').addEventListener('keydown', e => {
  if (e.key === 'Escape') { $('mtFind').value = ''; mtFind(); $('mtFind').blur(); }
  if (e.key === 'Enter') { const b = $('mtHits').querySelector('.mt-hit:not(:disabled)'); if (b) b.click(); }
});
function mtPanel() {
  mtSubsFill();
  const list = tkSelected(), one = tkOne();
  $('mtNoClip').classList.toggle('hide', list.length > 0);
  if (!list.length) { mtTabs(); return; }
  const clips = list.filter(c => !tkPhoto(c));
  $('mtClipName').textContent = one ? tkClipName(one) : t('mt.clipsN', {clips: tn(list.length, 'n.clips')});
  $('mtClipName').title = one && !one.text && !one.shape && !one.adj && !one.comp ? one.path : '';
  const same = clips.length && clips.every(c => c.speed === clips[0].speed);
  $('mtSpeed').value = same ? String(clips[0].speed) : '';
  $('mtSpeed').disabled = !clips.length;
  $('mtReverse').disabled = clips.every(c => c.comp);   // у композиции реверса нет
  $('mtReverse').checked = clips.length > 0 && clips.every(c => c.reverse);
  mtSum('mtSumTime', [same && clips[0].speed !== 1 ? clips[0].speed + '×' : '', clips.length && $('mtReverse').checked ? '↺' : ''].filter(Boolean).join(' '));
  $('mtTrim').classList.toggle('hide', !one || !clips.length || !!one.comp);
  mtFramePanel();
  mtSoundPanel();
  $('mtClipInfo').innerHTML = one
    ? [[t('mt.clipAt'), fmtTc(one.at)], [t('mt.clipLen'), fmtTc(tkLen(one))], ...(tkPhoto(one) ? [] : [[t('mt.clipFrom'), `${fmtTc(one.from)} – ${fmtTc(one.from + one.len)}`]])]
        .map(([k, x]) => `<div>${esc(k)}<b>${esc(x)}</b></div>`).join('')
    : '';
}
// ---------- разделы видео и звука ----------
const mtFrameClips = () => tkSelected().filter(c => tkTrackOf(c).kind === 'v');
const mtSoundClips = () => tkSelected().filter(c => tkTrackOf(c).kind === 'a' || (!c.part && (c.comp ? cmLoud(c) : !!(mtFile(c.path) || {}).audio)));
const mtFrameOne = () => { const c = tkOne(); return c && tkTrackOf(c).kind === 'v' ? c : null; };
// общее значение поля для нескольких клипов; разные значения: поле пустое
const mtSame = (list, get) => { const v = get(list[0]); return list.every(c => get(c) === v) ? v : ''; };
const mtRnd = (v, n) => +v.toFixed(n);
const mtPut = (c, key, v, none) => { if (v === none) delete c[key]; else c[key] = v; };
const MT_COLOR = [['mtColBri', 'cBri'], ['mtColCon', 'cCon'], ['mtColMid', 'cMid'], ['mtColSat', 'cSat'], ['mtColTemp', 'cTemp'], ['mtColTint', 'cTint']];
function mtFramePanel() { mtTextFill(); mtShapeFill(); mtFrameFill(); mtAdjFill(); mtCompFill(); liveFill(); kfAnimFill(); mtTabs(); kfDiamonds(); }
function mtSoundPanel() { mtSoundFill(); mtTabs(); kfDiamonds(); }
function mtFrameFill() {
  const clips = mtFrameClips(), one = mtFrameOne();
  $('mtPanel').querySelectorAll('.mt-one').forEach(e => e.classList.toggle('hide', !one));
  if (!clips.length) return;
  const pics = mtPicClips(), keyOn = pics.length > 0 && pics.every(c => c.key);
  mtSecOn('key', keyOn);
  $('mtKeyPick').classList.toggle('hide', !one);
  $('mtKeyPick').classList.toggle('on', chromaPicking());
  if (keyOn) {
    $('mtKeyColor').value = pics[0].key;
    mtVal('mtKeySim', mtSame(pics, c => mtRnd((c.keySim || 0) * 100, 0)));
    mtVal('mtKeyBlend', mtSame(pics, c => mtRnd((c.keyBlend || 0) * 100, 0)));
    mtVal('mtKeySpill', mtSame(pics, c => mtRnd((c.keySpill || 0) * 100, 0)));
  }
  mtSum('mtSumKey', clips.some(c => c.key) ? '●' : '');
  MT_COLOR.forEach(([id, key]) => mtVal(id, mtSame(clips, c => mtRnd((c[key] || 0) * 100, 0))));
  const graded = (fields, props) => clips.some(c => fields.some(f => c[f]) || props.some(p => kfOn(c, p))) ? '●' : '';
  mtSum('mtSumColor', graded(['cBri', 'cCon', 'cMid'], ['gb', 'gc', 'gm']));
  mtSum('mtSumTone', graded(['cSat', 'cTemp', 'cTint'], ['gs', 'gt', 'gn']));
  mtLutFill(clips);
  const blends = new Set(clips.map(c => c.blend || '')), sel = $('mtBlend');
  if (blends.size === 1) sel.value = clips[0].blend || ''; else sel.selectedIndex = -1;   // у выбранных клипов режимы разные
  const alpha = one && one.op !== undefined ? mtRnd(one.op * 100, 0) + '%' : '';
  mtSum('mtSumBlend', [alpha, blends.size > 1 ? '●' : sel.value ? sel.selectedOptions[0].textContent : ''].filter(Boolean).join(' · '));
  mtSecOn('blur', clips.some(c => c.blur || kfOn(c, 'bl')));
  const blur = mtSame(clips, c => mtRnd((c.blur || 0) * 100, 2)), shOn = pics.length > 0 && pics.every(c => c.shA || kfOn(c, 'sa'));
  mtVal('mtBlur', blur);
  mtSum('mtSumBlur', blur ? blur + '%' : clips.some(c => c.blur) ? '●' : '');
  mtSecOn('shadow', shOn);
  if (shOn) {
    $('mtShC').value = pics[0].shC || '#000000';
    mtVal('mtShA', mtSame(pics, c => mtRnd((c.shA || 0) * 100, 0)));
    mtVal('mtShX', mtSame(pics, c => mtRnd((c.shX || 0) * 100, 2)));
    mtVal('mtShY', mtSame(pics, c => mtRnd((c.shY || 0) * 100, 2)));
    mtVal('mtShB', mtSame(pics, c => mtRnd((c.shB || 0) * 100, 2)));
  }
  mtSum('mtSumShadow', clips.some(c => c.shA || kfOn(c, 'sa')) ? '●' : '');
  const fadeIn = mtSame(clips, c => c.fadeIn || 0), fadeOut = mtSame(clips, c => c.fadeOut || 0);
  mtVal('mtFadeIn', fadeIn);
  mtVal('mtFadeOut', fadeOut);
  mtFadeMax(clips, 'mtFadeIn', 'mtFadeOut');
  if (!one) return;
  const b = mvBox(one), f = mvFitBox(one), d = mvCanvasDims(), o = mvCropOf(one);
  const x = Math.round((b.x + b.w / 2 - .5) * d.w), y = Math.round((b.y + b.h / 2 - .5) * d.h), scale = mtRnd(b.w / f.w * 100, 1), rot = one.rot || 0;
  const crop = [o.l, o.r, o.t, o.b].map(v => mtRnd(v * 100, 1));
  mtBounds('mtPosX', -d.w, d.w);
  mtBounds('mtPosY', -d.h, d.h);
  mtVal('mtPosX', x);
  mtVal('mtPosY', y);
  mtVal('mtScale', scale);
  mtVal('mtRot', rot);
  const op = mtRnd((one.op ?? 1) * 100, 0);
  mtVal('mtOpacity', op);
  mtVal('mtCropL', crop[0]);
  mtVal('mtCropR', crop[1]);
  mtVal('mtCropT', crop[2]);
  mtVal('mtCropB', crop[3]);
  mtSum('mtSumMotion', x || y || scale !== 100 || rot ? `${scale}% · ${rot}°` : '');
  mtSum('mtSumCrop', crop.some(Boolean) || ['kl', 'kr', 'kt', 'kb'].some(p => kfOn(one, p)) ? '●' : '');
  $('mtCropMouse').classList.toggle('on', mv.crop === one.id);
}
function mtSoundFill() {
  const clips = mtSoundClips();
  if (!clips.length) return;
  const v = mtSame(clips, c => c.vol === undefined ? 1 : c.vol), fadeIn = mtSame(clips, c => c.fadeIn || 0), fadeOut = mtSame(clips, c => c.fadeOut || 0);
  mtVal('mtVolume', v === '' ? '' : Math.round(v * 100));
  mtVal('mtAFadeIn', fadeIn);
  mtVal('mtAFadeOut', fadeOut);
  mtFadeMax(clips, 'mtAFadeIn', 'mtAFadeOut');
  const lvl = mtSame(clips, c => c.lvl === undefined ? 'no' : c.lvl);
  mtSum('mtSumSound', [v !== '' && v !== 1 ? Math.round(v * 100) + '%' : '', typeof lvl === 'number' ? sfDb(lvl) : ''].filter(Boolean).join(' · '));
  sfFill();
  mtSum('mtSumAFade', mtFadeSum(fadeIn, fadeOut));
}
// число и ползунок одного ряда; разные значения у нескольких клипов: поле пустое, ползунок в начале
function mtVal(id, v) {
  const num = $(id), rng = $(id + 'R');
  num.value = v;
  num.placeholder = v === '' ? '—' : '';
  rng.value = v === '' ? +rng.min || 0 : v;
  rng.classList.toggle('mix', v === '');
  slFill(rng);
}
function mtBounds(id, a, b) { $(id).min = $(id + 'R').min = a; $(id).max = $(id + 'R').max = b; slFill($(id + 'R')); }
function mtFadeMax(clips, ...ids) { const m = mtRnd(Math.max(...clips.map(tkLen)), 2); ids.forEach(id => { $(id).max = $(id + 'R').max = m; slFill($(id + 'R')); }); }
const mtLive = () => { mvShow(); mtFramePanel(); mtSoundPanel(); tkWavesView(); };   // громкость и плавность видно на волне сразу
// Ряд панели: ползунок и число двигают одно значение, Alt с мышью влево-вправо тоже (k: сколько единиц на пиксель).
// set меняет клипы без отмены; всё движение отменяется одним шагом.
const mtRows = new Map();
function mtRow(id, k, set) {
  const num = $(id), rng = $(id + 'R');
  let before = null;
  mtRows.set(id, {k, set});
  num.addEventListener('change', () => { if (num.value !== '' && Number.isFinite(+num.value)) tkDo(() => set(+num.value)); else mtPanel(); });
  num.addEventListener('keydown', e => { if (e.key === 'Enter') num.blur(); });
  rng.addEventListener('input', () => {
    if (before === null) before = tkState();
    set(+rng.value);
    mtLive();
  });
  rng.addEventListener('change', () => {
    rng.blur();
    if (before !== null) tkCommit(before);
    before = null;
  });
}
// Поле цвета (colorpick.js): set меняет клипы без отмены, пока окно открыто цвет виден сразу;
// «ОК» — один шаг отмены, «Отмена» и Esc возвращают всё как было. alpha — можно с прозрачностью (#rrggbbaa).
// grad — можно градиент (поле рисует сама страница); его ручки видны во вьюпорте у выбранного слоя (gradhandles.js).
function mtColor(id, set, alpha, grad) {
  let before = null;
  cpField($(id), {alpha, grad, layer: grad ? tkOne : null, live: v => { if (before === null) before = tkState(); set(v); mtLive(); },
    done: ok => { const b = before; before = null; if (b !== null) ok ? tkCommit(b) : tkRestore(b); }});
}
$('mtPanel').addEventListener('pointermove', e => $('mtPanel').classList.toggle('alt', e.altKey));
$('mtPanel').addEventListener('mousedown', e => { if (e.altKey && e.target.closest('.mt-row[data-n]')) e.preventDefault(); }, true);
$('mtPanel').addEventListener('pointerdown', e => {
  const row = e.altKey && e.button === 0 && e.target.closest('.mt-row[data-n]');
  const num = row && row.querySelector('input[type=number]'), r = num && mtRows.get(num.id);
  if (!r) return;
  e.preventDefault();
  e.stopPropagation();
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  const panel = $('mtPanel'), state = tkState(), x0 = e.clientX, v0 = +num.value || 0, lo = num.min === '' ? -Infinity : +num.min, hi = num.max === '' ? Infinity : +num.max;
  const move = ev => {
    if (ev.pointerId !== e.pointerId) return;
    r.set(Math.min(Math.max(mtRnd(v0 + (ev.clientX - x0) * r.k, 2), lo), hi));
    mtLive();
  };
  const up = ev => {
    if (ev.pointerId !== e.pointerId) return;
    panel.removeEventListener('pointermove', move);
    panel.removeEventListener('pointerup', up);
    panel.removeEventListener('pointercancel', up);
    tkCommit(state);
  };
  panel.setPointerCapture(e.pointerId);
  panel.addEventListener('pointermove', move);
  panel.addEventListener('pointerup', up);
  panel.addEventListener('pointercancel', up);
}, true);
// Подпись на плашке не влезла и кончается многоточием: полный текст в подсказке.
$('mtPanel').addEventListener('pointerover', e => {
  const sw = e.target.closest('.sw>span');
  if (sw) { if (sw.scrollWidth > sw.clientWidth) sw.title = sw.textContent; else sw.removeAttribute('title'); }
  const row = e.target.matches('input') && e.target.closest('.mt-row[data-n]');
  if (!row) return;
  const s = row.firstElementChild;
  if (s.scrollWidth > s.clientWidth) e.target.title = s.textContent + '. ' + row.title; else e.target.removeAttribute('title');
});
const mtBoxRow = (id, k, fn) => mtRow(id, k, v => { const c = mtFrameOne(); if (c) fn(c, v, mvBox(c)); });
mtBoxRow('mtPosX', 2, (c, v, b) => mvSetBox(c, v / mvCanvasDims().w + .5 - b.w / 2, b.y, b.w, b.h));
mtBoxRow('mtPosY', 2, (c, v, b) => mvSetBox(c, b.x, v / mvCanvasDims().h + .5 - b.h / 2, b.w, b.h));
mtBoxRow('mtScale', .5, (c, v, b) => {
  const w = mvFitBox(c).w * Math.max(v, 1) / 100, h = b.h * w / b.w;
  mvSetBox(c, b.x + b.w / 2 - w / 2, b.y + b.h / 2 - h / 2, w, h);
});
mtBoxRow('mtRot', .5, (c, v) => mtPut(c, 'rot', mvRotNorm(v), 0));
mtBoxRow('mtOpacity', .5, (c, v) => mtPut(c, 'op', mtRnd(Math.min(Math.max(v, 0), 100) / 100, 4), 1));
const mtCropRow = (id, key, other) => mtBoxRow(id, .25, (c, v) => mtPut(c, key, mtRnd(Math.min(Math.max(v / 100, 0), MV_MAX_CROP - (c[other] || 0)), 4), 0));
mtCropRow('mtCropL', 'cl', 'cr');
mtCropRow('mtCropR', 'cr', 'cl');
mtCropRow('mtCropT', 'ct', 'cb');
mtCropRow('mtCropB', 'cb', 'ct');
const mtTurn = d => { const c = mtFrameOne(); if (c) tkDo(() => mtPut(c, 'rot', mvRotNorm((c.rot || 0) + d), 0)); };
$('mtTurnL').onclick = () => mtTurn(-90);
$('mtTurnR').onclick = () => mtTurn(90);
$('mtCropMouse').onclick = () => {
  const c = mtFrameOne();
  mv.crop = c && mv.crop !== c.id ? c.id : 0;
  mtFramePanel();
  mvFrameDraw();
};
const mtFadeRow = (id, key, list) => mtRow(id, .02, v => list().forEach(c => mtPut(c, key, mtRnd(Math.min(Math.max(v, 0), tkLen(c)), 2), 0)));
mtFadeRow('mtFadeIn', 'fadeIn', mtFrameClips);
mtFadeRow('mtFadeOut', 'fadeOut', mtFrameClips);
mtFadeRow('mtAFadeIn', 'fadeIn', mtSoundClips);
mtFadeRow('mtAFadeOut', 'fadeOut', mtSoundClips);
// удаление фона: значения в панели в процентах, в клипе доли
const mtKeyRow = (id, key, lo) => mtRow(id, .5, v => mtFrameClips().forEach(c => { if (c.key) mtPut(c, key, mtRnd(Math.min(Math.max(v, lo), 100) / 100, 3), 0); }));
mtKeyRow('mtKeySim', 'keySim', 1);
mtKeyRow('mtKeyBlend', 'keyBlend', 0);
mtKeyRow('mtKeySpill', 'keySpill', 0);
$('mtKeyOn').addEventListener('change', e => {
  const on = e.target.checked;
  tkDo(() => mtPicClips().forEach(c => {
    if (on) { if (!c.key) Object.assign(c, {key: '#00b140', keySim: .25, keyBlend: .08, keySpill: .5}); }
    else { delete c.key; delete c.keySim; delete c.keyBlend; delete c.keySpill; }
  }));
});
mtColor('mtKeyColor', v => mtFrameClips().forEach(c => { if (c.key) c.key = v; }));
$('mtKeyPick').addEventListener('click', () => { chromaPickToggle(); mtFramePanel(); });
// цветокоррекция: в панели от -100 до 100, в клипе доли
MT_COLOR.forEach(([id, key]) => mtRow(id, .5, v => mtFrameClips().forEach(c => mtPut(c, key, mtRnd(Math.min(Math.max(v, -100), 100) / 100, 3), 0))));
// LUT: файл .cube на выбранные клипы, сила в панели в процентах, в клипе доля (1 не пишется)
const lutName = path => path.split(/[\\/]/).pop();
function mtLutFill(clips) {
  const path = mtSame(clips, c => c.lut || ''), some = clips.some(c => c.lut), mixed = some && !path;
  $('mtLutPick').textContent = path ? lutName(path) : mixed ? t('mt.lutMixed') : t('mt.lutPick');
  $('mtLutRow').classList.toggle('hide', !some);
  if (some) mtVal('mtLutA', mtSame(clips.filter(c => c.lut), c => mtRnd((c.lutA ?? 1) * 100, 0)));
  const err = [...new Set(clips.filter(c => c.lut).map(c => lutTable(c.lut).error).filter(Boolean))].join(' ');
  $('mtLutErr').textContent = err;
  $('mtLutErr').classList.toggle('hide', !err);
  mtSum('mtSumLut', some ? '●' : '');
}
$('mtLutPick').onclick = () => dialog(async () => {
  const ids = mtFrameClips().map(c => c.id), r = await api('pick-lut');
  if (r.error) { say('warn', t('mt.secLut'), r.error); return; }
  if (!r.path) return;
  lutTables.delete(r.path);   // файл могли поправить: читается заново
  const e = lutTable(r.path);
  await e.ready;
  if (e.error) { say('warn', t('mt.secLut'), e.error); return; }
  tkDo(() => ids.map(tkById).filter(Boolean).forEach(c => { c.lut = r.path; }));
});
mtRow('mtLutA', .5, v => mtFrameClips().forEach(c => { if (c.lut) mtPut(c, 'lutA', mtRnd(Math.min(Math.max(v, 0), 100) / 100, 3), 1); }));
$('mtBlend').addEventListener('change', e => { const v = e.target.value; tkDo(() => mtPicClips().forEach(c => mtPut(c, 'blend', v, ''))); });
// размытие и тень: в панели проценты высоты кадра, в клипе доли; предел как tlMaxBlur в timeline.go
const mtFxRow = (id, key, lo, hi, on) => mtRow(id, .05, v => (on ? mtPicClips() : mtFrameClips()).forEach(c => { if (!on || c.shA || kfOn(c, 'sa')) mtPut(c, key, mtRnd(Math.min(Math.max(v, lo), hi) / 100, 4), 0); }));
mtFxRow('mtBlur', 'blur', 0, 20);
mtFxRow('mtShX', 'shX', -50, 50, true);
mtFxRow('mtShY', 'shY', -50, 50, true);
mtFxRow('mtShB', 'shB', 0, 20, true);
mtRow('mtShA', .5, v => mtPicClips().forEach(c => { if (c.shA || kfOn(c, 'sa')) mtPut(c, 'shA', mtRnd(Math.min(Math.max(v, kfOn(c, 'sa') ? 0 : 1), 100) / 100, 3), 0); }));
$('mtShOn').addEventListener('change', e => {
  const on = e.target.checked;
  tkDo(() => mtPicClips().forEach(c => {
    if (on) { if (!c.shA) Object.assign(c, {shA: .6, shX: .01, shY: .015, shB: .015, shC: '#000000'}); }
    else { ['shA', 'shX', 'shY', 'shB', 'shC'].forEach(key => delete c[key]); ['sa', 'sx', 'sy', 'sb'].forEach(p => kfSet(c, p, [])); }
  }));
});
mtColor('mtShC', v => mtFrameClips().forEach(c => { if (c.shA || kfOn(c, 'sa')) c.shC = v; }));
mtRow('mtVolume', .5,v => mtSoundClips().forEach(c => mtPut(c, 'vol', mtRnd(Math.min(Math.max(v, 0), 200) / 100, 3), 1)));

// ---------- логотип: картинка на новой верхней дорожке, на весь монтаж, в правом верхнем углу ----------
const MT_LOGO_W = .15, MT_LOGO_GAP = .03;
$('mtLogo').onclick = () => dialog(async () => {
  const r = await api('pick-files');
  if (r.error) { alert(r.error); return; }
  if (!r.files || !r.files.length) return;
  const f = r.files.find(x => IMAGES.test(base(x.path)));
  if (!f) { say('warn', t('mt.logoTitle'), t('mt.logoNotPic')); return; }
  mtAdd([f]);
  const it = mtFile(f.path);
  await it.reading;
  if (it.bad || !(it.w > 0)) { say('warn', t('mt.noDurTitle'), t('mt.noDur')); return; }
  const v = tkTracks.filter(x => x.kind === 'v'), top = v[v.length - 1], total = tkTotal(), d = mvCanvasDims();
  tkDo(() => {
    let row = top;
    if (top.clips.length || top.lock) row = tkNewRow('v');
    const c = tkNewClip(it, 0);
    if (total > 0) c.len = total;
    const h = MT_LOGO_W * d.w / d.h * it.h / it.w;
    Object.assign(c, {x: 1 - MT_LOGO_W - MT_LOGO_GAP, y: MT_LOGO_GAP * d.w / d.h, w: MT_LOGO_W, h});
    row.clips.push(c);
    tkSel = new Set([c.id]);
  });
});

// ---------- субтитры из файла: они на весь монтаж, поэтому раздел виден и без выбранного клипа ----------
var mtSubsWait = '', mtSubsErr = '';   // var: mtPanel может позвать раньше, чем дойдёт до этой строки
// Раздел «Распознать» нужен, пока субтитров нет. Потом он прячется, вернуть его можно кнопкой «Заменить» в шапке вкладки.
var mtSubsSrc = false, mtAutoOn = false;
// проект старой сборки хранит только путь: реплики прочитать из файла, дальше они живут в проекте
async function mtSubsLoad(path) {
  mtSubsWait = path;
  mtSubsErr = '';
  const r = await api('subs-read', {path});
  if (!tkSubs || tkSubs.path !== path || tkSubs.cues) return;
  if (r.error) mtSubsErr = r.error; else tkSubs.cues = r.cues || [];
  mtSubsFill();
  tkRender();
  mvSubsDraw();
}
function mtSubsFill() {
  const s = tkSubs;
  if (!s) mtSubsSrc = false;
  const src = document.querySelector('details[data-sec=subsSrc]'), srcWas = !src.classList.contains('hide');
  src.classList.toggle('hide', !!s && !mtSubsSrc && !mtAutoOn);
  if (!srcWas && !src.classList.contains('hide')) src.open = true;   // открыли «Заменить» или идёт распознавание
  $('mtSubsKeep').classList.toggle('hide', !s || mtAutoOn);
  $('mtSubsRedo').classList.toggle('hide', !src.classList.contains('hide'));
  $('mtSubsHead').classList.toggle('hide', !s);
  document.querySelectorAll('.mt-subsec').forEach(d => d.classList.toggle('hide', !s));
  // «Заменить»: распознавание встаёт под остальными разделами; пока субтитров нет — первым
  const pane = src.parentElement;
  if (s) { if (pane.lastElementChild !== src) pane.append(src); } else if ($('mtSubsErr').nextElementSibling !== src) $('mtSubsErr').after(src);
  mtSum('mtSumSubs', s ? t({track: 'mt.subsTrack', both: 'mt.subsBoth'}[s.mode] || 'mt.subsBurn') : '');
  $('mtSubsName').textContent = s ? base(s.path) : '';
  $('mtSubsName').title = s ? s.path : '';
  mtCuesFill();
  if (!s) { mtSubsWait = mtSubsErr = ''; $('mtSubsErr').classList.add('hide'); return; }
  if (!s.cues && s.path !== mtSubsWait) mtSubsLoad(s.path);
  $('mtSubsErr').textContent = mtSubsErr;
  $('mtSubsErr').classList.toggle('hide', !mtSubsErr);
  // оба выключить нельзя: для этого есть кнопка «Убрать»
  $('mtSubsBurn').checked = s.mode !== 'track';
  $('mtSubsTrk').checked = s.mode !== 'burn';
  $('mtSubsBurn').disabled = s.mode === 'burn';
  $('mtSubsTrk').disabled = s.mode === 'track';
  mtFontPut($('mtSubsFont'), s.font);
  $('mtSubsPos').value = s.pos;
  mtSegsShow();
  mtVal('mtSubsSize', mtRnd(s.size * 100, 1));
  $('mtSubsColor').value = s.color || '#ffffff';
  $('mtSubsBackOn').checked = !!s.back;
  $('mtSubsBackBody').classList.toggle('hide', !s.back);
  $('mtSubsBack').value = s.back || '#000000';
  mtVal('mtSubsBackA', Math.round((s.backA > 0 ? s.backA : .6) * 100));
  mtVal('mtSubsW', Math.round((s.w || .9) * 100));
  $('mtSubsJoin').checked = !!s.join;
  $('mtSubsNote').classList.toggle('hide', s.mode === 'burn');
  subFxFill();
}
$('mtSubsPick').onclick = () => dialog(async () => {
  const r = await api('subs-pick');
  if (r.error) { say('err', t('mt.secSubs'), r.error); return; }
  if (!r.path) return;
  const c = await api('subs-read', {path: r.path});
  if (c.error) { say('warn', t('mt.secSubs'), c.error); return; }
  mtSubsSrc = false;
  tkTabGo(0);
  tkDo(() => { tkSubs = {mode: 'burn', font: 'Arial', size: .05, pos: 'bottom', ...(tkSubs || {}), path: r.path, cues: c.cues || [], off: false}; mtCueNone(); });
});
$('mtSubsOff').onclick = () => tkDo(() => { tkSubs = null; });
$('mtSubsRedo').onclick = () => { mtSubsSrc = true; mtSubsFill(); mtTabs(); };
$('mtSubsKeep').onclick = () => { mtSubsSrc = false; mtSubsFill(); mtTabs(); };
// Автосубтитры: выбор модели и языка запоминается, сама работа идёт в программе (whisper.go), страница только следит за ходом
const mtAutoSizes = {tiny: 77691713, base: 147951465, small: 487601967};
['mtAutoModel', 'mtAutoLang'].forEach(id => {
  const v = storeGet('konv9000.' + id);
  if (v && [...$(id).options].some(o => o.value === v)) $(id).value = v;
  $(id).addEventListener('change', () => { storeSet('konv9000.' + id, $(id).value); $(id).blur(); });
});
function mtAutoShow(job) {
  if (mtAutoOn !== !!job.active) { mtAutoOn = !!job.active; mtSubsFill(); mtTabs(); }
  $('mtAutoGo').classList.toggle('hide', job.active);
  $('mtAutoRun').classList.toggle('hide', !job.active);
  if (job.active) {
    const pct = Math.round(job.pct || 0), stage = job.stage || 'audio';
    $('mtAutoText').textContent = t({tool: 'mt.auto.getTool', model: 'mt.auto.getModel', audio: 'mt.auto.audio', speech: 'mt.auto.speech'}[stage]) + (stage === 'audio' ? '' : ` ${pct}%`);
    $('mtAutoBar').style.width = (stage === 'audio' ? 0 : pct) + '%';
  }
}
async function mtAutoWatch() {
  const job = await api('whisper-state');
  mtAutoShow(job);
  if (job.active) { setTimeout(mtAutoWatch, 400); return; }
  if (job.err) { say('err', t('mt.auto.title'), job.err); return; }
  if (!job.path) return;   // отменили
  // реплики из программы несут начала слов (эффект «по слову»); в файле .srt их нет
  const c = job.cues && job.cues.length ? {cues: job.cues} : await api('subs-read', {path: job.path});
  if (c.error) { say('warn', t('mt.auto.title'), c.error); return; }
  mtSubsSrc = false;
  tkTabGo(0);   // субтитры только у основного монтажа, а распознавание могло закончиться, когда открыта композиция
  tkDo(() => { tkSubs = {mode: 'burn', font: 'Arial', size: .05, pos: 'bottom', ...(tkSubs || {}), path: job.path, cues: c.cues || [], off: false}; mtCueNone(); });
  document.querySelector('details[data-sec=subsText]').open = true;
  toast({id: 'auto', type: 'ok', title: t('mt.auto.done'), text: esc(base(job.path)), ttl: 6000});
}
$('mtAutoGo').onclick = () => dialog(async () => {
  if (!tkLiveOf(tkMainDoc()).length) { say('warn', t('start.emptyTitle'), t('mt.empty')); return; }
  mvPause();
  const model = $('mtAutoModel').value, info = await api('whisper-info');
  const need = (info.tool ? 0 : info.toolSize) + (info.models && info.models[model] ? 0 : mtAutoSizes[model]);
  if (need > 0 && !await askYes(t('mt.auto.ask', {size: fmtSize(need)}), t('ask.download'))) return;
  const r = await api('whisper-start', {project: mtProject().project, model, lang: $('mtAutoLang').value});
  if (r.error) { say('err', t('mt.auto.title'), r.error); return; }
  mtAutoWatch();
});
$('mtAutoStop').onclick = () => api('whisper-cancel');
['mtSubsBurn', 'mtSubsTrk'].forEach(id => $(id).addEventListener('change', () => {
  $(id).blur();
  const burn = $('mtSubsBurn').checked, trk = $('mtSubsTrk').checked;
  if (tkSubs) tkDo(() => { tkSubs = {...tkSubs, mode: burn && trk ? 'both' : trk ? 'track' : 'burn'}; });
}));
[['mtSubsFont', 'font'], ['mtSubsPos', 'pos']].forEach(([id, key]) => $(id).addEventListener('change', () => {
  const v = $(id).value;
  $(id).blur();
  // выбор положения из списка снимает то, что перетащили мышью
  if (tkSubs) tkDo(() => { tkSubs = {...tkSubs, [key]: v}; if (key === 'pos') { delete tkSubs.x; delete tkSubs.y; delete tkSubs.h; } });
}));
$('mtSubsJoin').addEventListener('change', () => { if (tkSubs) tkDo(() => { tkSubs = {...tkSubs, join: $('mtSubsJoin').checked}; }); });
mtColor('mtSubsColor', v => mtSubsLive({color: v}));
mtColor('mtSubsBack', v => mtSubsLive({back: v}));
$('mtSubsBackOn').addEventListener('change', () => {
  $('mtSubsBackOn').blur();
  if (tkSubs) tkDo(() => { tkSubs = {...tkSubs}; if ($('mtSubsBackOn').checked) tkSubs.back = $('mtSubsBack').value; else delete tkSubs.back; });
});
const mtSubsLive = patch => { if (tkSubs) { tkSubs = {...tkSubs, ...patch}; mtSubsFill(); mvSubsDraw(); } };
mtRow('mtSubsBackA', .5, v => mtSubsLive({backA: mtRnd(Math.min(Math.max(v, 5), 100) / 100, 2)}));
mtRow('mtSubsW', .25, v => { const w = mtRnd(Math.min(Math.max(v, 10), 100) / 100, 3), x = tkSubs ? tkSubs.x || .5 : .5; mtSubsLive({w, ...(tkSubs && tkSubs.x ? {x: Math.min(Math.max(x, w / 2), 1 - w / 2)} : {})}); });
mtRow('mtSubsSize', .05, v => { if (tkSubs) { tkSubs = {...tkSubs, size: mtRnd(Math.min(Math.max(v, 1), 20) / 100, 4)}; mtSubsFill(); mvSubsDraw(); } });

// строка в панели: сколько получится и что программа сделает сама. Речь о ролике, поэтому это всегда основной монтаж
function mtInfo() {
  const m = tkMainDoc(), parts = [], total = tkLiveOf(m).length, [a, b] = mtRange(m);
  if (total > 0) parts.push(t('mt.total', {dur: fmtTc(Math.max(b - a, 0))}));
  const marks = m.in !== null || m.out !== null;
  $('mtRange').classList.toggle('hide', !marks);
  if (marks) $('mtRangeText').textContent = t('mt.range', {a: fmtTc(a), b: fmtTc(b), dur: fmtTc(Math.max(b - a, 0))});
  const seen = m.tracks.filter(x => x.kind === 'v' && !x.off).flatMap(x => x.clips).map(mvClipDims).filter(Boolean);
  if (!m.canvas && seen.some(it => it.w !== seen[0].w || it.h !== seen[0].h)) parts.push(t('mt.sizes', {size: `${seen[0].w}×${seen[0].h}`}));
  if (m.tracks.some(tr => tr.clips.some(c => c.reverse))) parts.push(t('mt.revNote'));
  const html = parts.map(esc).join('<br>');
  if ($('mtInfo').innerHTML !== html) $('mtInfo').innerHTML = html;
}
$('mtMarksOff').onclick = () => { tkTabGo(0); tkMarksOff(); };
// сколько места занимают копии для просмотра; строка видна, только если они есть
async function mtCopies() {
  const r = await api('proxy-usage');
  $('mtCopies').classList.toggle('hide', !(r.bytes > 0));
  if (r.bytes > 0) $('mtCopiesText').textContent = t('mt.copies', {size: fmtSize(r.bytes)});
}
// окно отпускает копии, пока программа их стирает; call — proxy-clear или storage-clear из настроек
async function mtFreeCache(call) {
  mvPause(); mvUnload();
  mv.state.clear();
  mvLowReset();
  cpReset();
  const r = await api(call);
  await mtCopies();
  mvShow();
  return r;
}
$('mtCopiesClear').onclick = () => mtFreeCache('proxy-clear');
$('mtSpeed').addEventListener('change', () => {
  const v = +$('mtSpeed').value;
  $('mtSpeed').blur();
  if (v) tkDo(() => tkTracks.forEach(tr => { tr.clips.forEach(c => { if (tkSel.has(c.id) && !tkPhoto(c)) c.speed = v; }); tkPush(tr); }));
});
$('mtReverse').addEventListener('change', () => {
  const on = $('mtReverse').checked;
  $('mtReverse').blur();
  tkDo(() => tkSelected().forEach(c => { if (!tkPhoto(c) && !c.comp) c.reverse = on; }));
});
const mtRepeat = () => Math.min(Math.max(Math.round(+$('mtRepeat').value) || 2, 2), 20);
$('mtRepeat').addEventListener('change', () => { $('mtRepeat').value = mtRepeat(); });
// повтор: копии клипа встают сразу за ним, следующие клипы отъезжают
$('mtRepeatGo').onclick = () => {
  const n = mtRepeat() - 1, fresh = new Map();
  // у каждого повтора связанной пары своя связь
  const linkOf = (c, i) => { const k = `${c.link}|${i}`; if (!fresh.has(k)) fresh.set(k, tkNext++); return fresh.get(k); };
  tkDo(() => tkSelected().forEach(c => {
    const tr = tkTrackOf(c);
    tr.clips.sort((a, b) => a.at - b.at);
    let at = tr.clips.indexOf(c);
    for (let i = 1; i <= n; i++) tr.clips.splice(++at, 0, Object.assign({}, c, {id: tkNext++, at: c.at + i * tkLen(c)}, c.link ? {link: linkOf(c, i)} : {}));
    tkCascade(tr);
  }));
};
$('mtTrim').onclick = () => {
  const c = tkOne();
  if (!c) return;
  mvPause(); mvUnload();
  const it = mtFile(c.path) || {};
  mtTrimIt = {name: base(c.path), path: c.path, dir: dirOf(c.path), size: it.size, id: c.id, trim: {start: c.from, end: c.from + c.len}};
  openTrim(mtTrimIt);
};
// окно обрезки закрылось: что выбрано, то и станет куском файла
function mtTrimClosed() {
  const it = mtTrimIt;
  mtTrimIt = null;
  const c = it && tkById(it.id);
  if (c) {
    const a = it.trim ? it.trim.start : 0, b = it.trim ? it.trim.end : c.src;
    const da = a - c.from, db = b - (c.from + c.len);   // связанный клип обрезается на те же сдвиги
    if (Math.abs(da) > 1e-3 || Math.abs(db) > 1e-3) tkDo(() => tkGroup(c).forEach(m => {
      m.from = Math.max(m.from + da, 0);
      m.len = Math.min(Math.max(m.len - da + db, m.speed / tkFps()), m.src - m.from);
      tkPush(tkTrackOf(m));
    }));
  }
  mvShow();
}

// ---------- проект файлом ----------
async function mtProjectSave(ask) {
  const r = await api('project-save', {path: ask ? '' : tkPath, data: tkFile()});
  if (r.error) { say('err', t('mt.saveFailed'), r.error); return false; }
  if (!r.path) return false;
  tkPath = r.path;
  tkMarkSaved();
  tkAutosave();
  toast({id: 'snap', type: 'ok', title: t('mt.saved'), text: esc(base(r.path)), ttl: 5000});
  return true;
}
// path: файл открыли снаружи, двойным щелчком; без него программа спросит сама
async function mtProjectOpen(path) {
  const r = await api('project-open', {path: path || ''});
  if (r.error) { say('err', t('mt.openFailed'), r.error); return; }
  if (!r.path) return;
  scShut();
  tcShut();
  if (!tkLoad(r.data, r.path)) { say('err', t('mt.openFailed'), base(r.path)); return; }
  mvPause(); mvUnload();
  tkChanged();
  mtTextRefresh();
  tkFit();
  if (r.data.v > TK_FILE_V) say('warn', t('mt.newerTitle'), t('mt.newerText'));   // чего программа не знает, при загрузке уже отброшено
  if (tkCompsLost) say('warn', t('tk.compBadTitle'), t('tk.compBad'));
}
function mtProjectIncoming(path) { setTab('mont'); mtProjectOpen(path); }
$('mtOpenProject').onclick = () => dialog(() => mtProjectOpen());
$('mtSaveProject').onclick = () => dialog(() => mtProjectSave(false));

// ---------- в конвертер ----------
const mtClipOut = (c, at) => ({path: c.path, at, from: c.from, len: c.len, speed: c.speed, reverse: c.reverse, ...(c.part ? {part: c.part} : {}), ...(c.w > 0 ? {x: c.x || 0, y: c.y || 0, w: c.w, h: c.h} : {}),
  ...Object.fromEntries(['kf', 'rot', 'op', 'cl', 'ct', 'cr', 'cb', 'vol', 'fadeIn', 'fadeOut', 'trIn', 'trOut', 'dn', 'lvl', 'key', 'keySim', 'keyBlend', 'keySpill', 'blend', 'blur', 'shA', 'shX', 'shY', 'shB', 'shC', 'lut', 'lutA', 'seq', 'seqN', 'seqFps', 'adj', 'comp', ...MT_COLOR.map(x => x[1])].filter(key => c[key] !== undefined).map(key => [key, c[key]]))});
// область вывода: от метки до метки, без меток весь монтаж. Всегда основной монтаж, какая бы вкладка ни была открыта
const mtRange = (d = tkMainDoc()) => { const end = tkEndOf(tkLiveOf(d)), a = d.in !== null ? Math.min(d.in, end) : 0; return [a, d.out !== null ? Math.min(d.out, end) : end]; };
const mtInRange = (c, d) => { const [a, b] = mtRange(d); return c.at < b - 1e-4 && tkEnd(c) > a + 1e-4; };
const mtRowsOf = d => d.tracks.filter(x => !x.off).map(x => x.clips).filter(l => l.length);
// композиции, которые стоят в этих клипах, вместе с вложенными: движку нужно их содержимое (Project.Comps в Go)
function mtCompsOut(clips) {
  const seen = new Map();
  const walk = list => list.forEach(c => {
    const d = c.comp && !seen.has(c.comp) && tkCompOf(c.comp);
    if (!d) return;
    const rows = mtRowsOf(d);
    seen.set(c.comp, {id: d.id, ...(d.canvas ? {w: d.canvas.w, h: d.canvas.h} : {}), tracks: rows.map(l => ({clips: l.map(x => mtClipOut(x, x.at))}))});
    rows.forEach(walk);
  });
  walk(clips);
  return seen.size ? {comps: [...seen.values()]} : {};
}
// файлы клипа: свой, а у композиции всё, что внутри; корректировка сама по себе ничего не показывает
function mtPathsOf(c, seen = new Set()) {
  if (c.adj) return [];
  if (!c.comp) return [c.path];
  const d = !seen.has(c.comp) && tkCompOf(c.comp);
  if (!d) return [];
  seen.add(c.comp);
  return mtRowsOf(d).flatMap(l => [...l].sort((x, y) => x.at - y.at)).flatMap(x => mtPathsOf(x, seen));
}
// d — что рендерить: основной монтаж, а для снимка кадра открытая вкладка. Частота у композиции не своя, а основного монтажа
function mtProject(d = tkMainDoc()) {
  const own = mtRowsOf(d), tracks = own.map(l => ({clips: l.map(c => mtClipOut(c, c.at))}));
  const [a, b] = mtRange(d);
  const project = {...(d.canvas || {}), ...(d.id ? {fps: tkFps()} : {}), tracks, ...mtCompsOut(own.flat()), in: d.in || 0, out: d.out || 0, ...(d.subs && !d.subs.off ? {subs: d.subs} : {})};
  return {project, dur: Math.max(b - a, 0), paths: own.flat().filter(c => mtInRange(c, d)).sort((x, y) => x.at - y.at).flatMap(c => mtPathsOf(c))};
}
const mtListOf = paths => [...new Map(paths.map(p => [mtKey(p), mtFile(p) || {path: p}])).values()];
let mtSending = false;
$('mtSend').onclick = async () => {
  if (mtSending) return;
  mtSending = true;
  try { await mtDrawWait(); } finally { mtSending = false; }
  const m = tkMainDoc(), all = tkLiveOf(m);
  if (!all.length) { say('warn', t('start.emptyTitle'), t('mt.empty')); return; }
  const bad = all.flatMap(c => mtPathsOf(c)).map(mtFile).filter(it => it && it.bad);
  if (bad.length) { say('warn', t('mt.badTitle'), [...new Set(bad.map(it => it.name))].join(', ')); return; }
  const inside = all.filter(c => mtInRange(c) && mtPathsOf(c).length);   // корректировка и пустая композиция ничего не показывают
  if (!inside.length) { say('warn', t('start.emptyTitle'), t('mt.rangeEmpty')); return; }
  mvPause();
  if ($('mtEach').checked) {
    const [a, b] = mtRange(), seen = new Set();
    [...inside].sort((x, y) => x.at - y.at).forEach(c => {
      if (c.link && seen.has(c.link)) return;
      seen.add(c.link);
      // клип отдельным файлом, связанная пара одним файлом; остаётся только то, что попало между метками
      const group = c.link ? inside.filter(o => o.link === c.link) : [c];
      const lo = Math.max(a, Math.min(...group.map(o => o.at))), hi = Math.min(b, Math.max(...group.map(tkEnd)));
      addMontage({...(m.canvas || {}), tracks: group.map(o => ({clips: [mtClipOut(o, o.at)]})), ...mtCompsOut(group), in: lo, out: hi, ...(m.subs ? {subs: m.subs} : {})}, mtListOf(group.flatMap(o => mtPathsOf(o))), hi - lo);
    });
  } else {
    const p = mtProject();
    addMontage(p.project, mtListOf(p.paths), p.dur);
  }
  setTab('conv');
};

setTimeout(mtTextRefresh);   // когда все скрипты уже загружены
