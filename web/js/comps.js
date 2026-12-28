// ---------- композиции: монтаж внутри монтажа. Модель, вкладки над дорожками, проверка вложенности ----------
// Композиция: {id, name, canvas, tracks, markers, guides, in, out, back}, на дорожке её клип {comp: id, path: ''}, src — её длина.
// tkTracks, tkIn, tkOut, tkMarkers, tkCanvas, tkGuides, tkSubs (tracks.js) — это открытая вкладка: вся правка дорожек работает с ними.
// Остальное лежит в tkMain (основной монтаж, пока открыта композиция) и tkComps. У открытой композиции запись в tkComps устаревшая,
// поэтому читать только через tkMainDoc, tkCompDocs, tkDocOf. id клипов и link в проекте не повторяются.
// Субтитры есть только у основного монтажа: внутри композиции tkSubs = null. in и out композиции — область цикла в её вкладке, на ролик не влияют.
const TK_COMP_DEEP = 3, TK_COMP_MAX = 500;   // сколько уровней композиций друг в друге; предел числа композиций в файле
let tkComps = [], tkTab = 0, tkTabs = [], tkMain = null;   // tkTab: id открытой композиции, 0 — основной монтаж; tkTabs: какие вкладки стоят в ряду
const tkViews = new Map();   // вкладка → {at, pps, sel, left, top}: курсор, масштаб, выделение, прокрутка. Не часть правки: отмена их не трогает
let tkTabPend = null;        // вид, который ждёт отрисовки дорожек: прокрутку раньше не поставить

const tkDocNow = () => ({tracks: tkTracks, in: tkIn, out: tkOut, markers: tkMarkers, canvas: tkCanvas, guides: tkGuides});
const tkMainDoc = () => tkTab ? tkMain : {...tkDocNow(), subs: tkSubs};
const tkCompDocs = () => tkTab ? tkComps.map(d => d.id === tkTab ? {...d, ...tkDocNow()} : d) : tkComps;
const tkCompOf = id => tkCompDocs().find(d => d.id === id);
const tkDocOf = id => id ? tkCompOf(id) : tkMainDoc();
// весь проект, открытая вкладка первой
const tkAllTracks = () => [...tkTracks, ...(tkTab ? tkMain.tracks : []), ...tkComps.filter(d => d.id !== tkTab).flatMap(d => d.tracks)];
const tkAllClips = () => tkAllTracks().flatMap(x => x.clips);
const tkAnyClip = id => tkAllClips().find(c => c.id === id);
// чья это вкладка: монтаж или композиция, где лежит клип
const tkDocWith = id => [tkMainDoc(), ...tkCompDocs()].find(d => d.tracks.some(tr => tr.clips.some(c => c.id === id)));
const tkLiveOf = d => d.tracks.filter(x => !x.off).flatMap(x => x.clips);
const tkCompName = c => { const d = tkComps.find(x => x.id === c.comp), name = '⧉ ' + (d ? d.name : '?'); return c.part === 'a' ? t('tk.compSound', {name}) : name; };

function tkDocPut(d) {
  tkTracks = d.tracks; tkIn = d.in ?? null; tkOut = d.out ?? null; tkMarkers = d.markers || []; tkCanvas = d.canvas || null;
  tkGuides = d.guides || {x: [], y: []}; tkSubs = d.subs || null;
}

// ---------- длина, петли, глубина ----------
// Длина клипа от правки внутри не меняется, меняется только запас, до которого его можно растянуть. Композиция стала короче клипа:
// запас не меньше самого клипа, хвост пустой. Ноль нельзя: src 0 значит фото.
function tkCompSrcs() {
  if (!tkComps.length) return;
  const len = new Map(tkCompDocs().map(d => [d.id, tkEndOf(tkLiveOf(d))]));
  for (const c of tkAllClips()) if (c.comp) c.src = Math.max(len.get(c.comp) || 0, c.from + c.len);
}
const tkCompKids = d => [...new Set(d.tracks.flatMap(tr => tr.clips).filter(c => c.comp).map(c => c.comp))];
// можно ли поставить композицию id на вкладку into: не внутрь самой себя и не глубже TK_COMP_DEEP
function tkCompFits(id, into = tkTab) {
  const docs = tkCompDocs(), kids = new Map(docs.map(d => [d.id, tkCompKids(d)]));
  if (!kids.has(id)) return false;
  if (!into) return true;
  const has = x => x === into || kids.get(x).some(has);
  if (has(id)) return false;
  const down = x => 1 + Math.max(0, ...kids.get(x).map(down));
  const up = x => 1 + Math.max(0, ...docs.filter(d => kids.get(d.id).includes(x)).map(d => up(d.id)));
  return up(into) + down(id) <= TK_COMP_DEEP;
}
// Файл могли испортить: клипы, которые замыкают петлю или уходят глубже предела, убираются. Вернёт, сколько убрано.
function tkCompsTrim(comps) {
  const by = new Map(comps.map(d => [d.id, d])), deep = new Map();   // композиция → высота; 0 — ещё разбирается, значит петля
  let gone = 0;
  const walk = d => {
    if (deep.has(d.id)) return deep.get(d.id);
    deep.set(d.id, 0);
    let h = 1;
    for (const tr of d.tracks) tr.clips = tr.clips.filter(c => {
      if (!c.comp) return true;
      const k = walk(by.get(c.comp));
      if (!k || k >= TK_COMP_DEEP) { gone++; return false; }
      h = Math.max(h, k + 1);
      return true;
    });
    deep.set(d.id, h);
    return h;
  };
  comps.forEach(walk);
  return gone;
}
// Клип композиции из файла: чего у неё нет, то отбрасывается (реверс держал бы в памяти все кадры, шум и уровень считаются по файлу)
const TK_COMP_DROP = ['adj', 'text', 'shape', 'seq', 'seqN', 'seqFps', 'nw', 'live', 'bg', 'dn', 'lvl'];
function tkCompClip(c, id) {
  const o = {...c, path: '', reverse: false, comp: id};
  TK_COMP_DROP.forEach(k => delete o[k]);
  return o;
}
// Откуда её собрали: на какие дорожки вернуть клипы при разборке (compmake.js)
function tkBackLoad(x) {
  if (!x || typeof x !== 'object') return {};
  const o = {};
  for (const k of ['v', 'a']) if (Number.isInteger(x[k]) && Math.abs(x[k]) < 1000) o[k] = x[k];
  for (const k of ['nv', 'na']) if (x[k]) o[k] = 1;
  if (x.e > 0 && x.e < 60) o.e = x.e;
  return Object.keys(o).length ? {back: o} : {};
}
// Новая композиция, на дорожки не встаёт. Кадр как у открытой вкладки. id клипов в tracks — свежие, из tkNext. Звать внутри tkDo.
function tkCompNew({name, canvas, tracks} = {}) {
  const d = mvCanvasDims(), id = tkNext++, rows = tracks ? [...tracks] : tkFresh(), used = new Set(tkComps.map(x => x.name));
  let n = 1;
  while (used.has(t('tk.compN', {n}))) n++;
  for (const kind of ['v', 'a']) if (!rows.some(x => x.kind === kind)) rows.push({kind, thin: false, clips: []});
  rows.sort((a, b) => (a.kind === 'v' ? 0 : 1) - (b.kind === 'v' ? 0 : 1));
  tkComps = [...tkComps, {id, name: name || t('tk.compN', {n}), canvas: canvas || {w: d.w, h: d.h}, tracks: rows, markers: [], guides: {x: [], y: []}, in: null, out: null}];
  return id;
}

// ---------- вкладки ----------
const tkViewNow = () => ({at: tkAt, pps: tkPps, sel: [...tkSel], left: $('tkScroll').scrollLeft, top: $('tkScroll').scrollTop});
function tkViewPut(id) {
  const v = tkViews.get(id) || {};
  tkAt = v.at || 0;
  if (v.pps > 0) tkPps = v.pps;
  tkSel = new Set(v.sel || []);
  tkTabPend = v;
}
// после отрисовки дорожек: прокрутка на место, а новая вкладка целиком в окне
function tkTabScroll() {
  const v = tkTabPend;
  tkTabPend = null;
  if (!v) return;
  if (!(v.pps > 0)) { tkFit(); return; }
  $('tkScroll').scrollLeft = v.left || 0;
  $('tkScroll').scrollTop = v.top || 0;
  tkRuler();
}
// Всё, что держится за клипы открытой вкладки, закрывается до смены: инструменты дописывают своё ещё в неё
function tkTabLeave() {
  mvPause();
  mvFileOff();
  scShut(); tcShut();
  mtTextTool(false); mtShapeTool(false); mtPenTool(false); mtPtsTool(false);
  if (chromaPicking()) chromaPickToggle();
  if (kfPick) kfPickSet(null);
  tkTrSel = null; tkGapSel = null;
  mtCueNone();
}
function tkTabGo(id) {
  if (id === tkTab || (id && !tkComps.some(d => d.id === id))) return;
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();   // правка в поле записывается в свою вкладку
  tkTabLeave();
  tkViews.set(tkTab, tkViewNow());
  const main = tkMainDoc();
  tkComps = tkCompDocs();
  tkTab = id;
  tkMain = id ? main : null;
  tkDocPut(id ? tkComps.find(d => d.id === id) : main);
  tkTabsFit();
  tkViewPut(id);
  tkChanged();
  tkTabScroll();
}
// в ряду только существующие композиции, открытая есть всегда
function tkTabsFit() {
  tkTabs = tkTabs.filter(id => tkComps.some(d => d.id === id));
  if (tkTab && !tkTabs.includes(tkTab)) tkTabs.push(tkTab);
}
function tkTabClose(id) {
  const i = tkTabs.indexOf(id);
  if (i < 0) return;
  if (id === tkTab) tkTabGo(tkTabs[i - 1] || 0);
  tkTabs = tkTabs.filter(x => x !== id);
  tkTabsDraw();
  tkSize();
  tkAutosave();
}
let tkTabsLast = '';
function tkTabsDraw() {
  const row = $('tkTabsRow'), on = tkTabs.length > 0, adj = $('tkAddAdj'), home = on ? row : document.querySelector('.tk-bar');
  row.classList.toggle('hide', !on);
  if (adj.parentNode !== home) { if (on) home.append(adj); else $('mtOpenProject').before(adj); }   // «+ Корректировка» справа в ряду вкладок
  $('mtCompNote').classList.toggle('hide', !tkTab);
  $('mtStage').classList.toggle('incomp', !!tkTab);
  const one = (id, name) => `<div class="tk-tab${id === tkTab ? ' on' : ''}"><button type="button" role="tab" aria-selected="${id === tkTab}" data-tab="${id}" title="${esc(name)}">${esc(name)}</button>` +
    (id ? `<button type="button" class="tk-tabx" data-x="${id}" title="${esc(t('tk.tabClose'))}" aria-label="${esc(t('tk.tabClose'))}">✕</button>` : '') + '</div>';
  const html = on ? one(0, t('tk.tabMain')) + tkTabs.map(id => one(id, '⧉ ' + tkComps.find(d => d.id === id).name)).join('') : '';
  if (html === tkTabsLast) return;
  tkTabsLast = html;
  $('tkTabs').innerHTML = html;
  const cur = $('tkTabs').querySelector('.on');
  if (cur) cur.scrollIntoView({block: 'nearest', inline: 'nearest'});
}
$('tkTabs').addEventListener('click', e => {
  const x = e.target.closest('[data-x]'), b = e.target.closest('[data-tab]');
  if (x) tkTabClose(+x.dataset.x); else if (b) { b.blur(); tkTabGo(+b.dataset.tab); }
});
$('tkTabs').addEventListener('auxclick', e => {   // средняя кнопка закрывает, как в браузере
  const x = e.button === 1 && e.target.closest('.tk-tab')?.querySelector('[data-x]');
  if (x) { e.preventDefault(); tkTabClose(+x.dataset.x); }
});
$('tkTabs').addEventListener('wheel', e => { if (!e.shiftKey && !e.ctrlKey) $('tkTabs').scrollLeft += e.deltaY; }, {passive: true});
// На прокрутке, а не на дорожках: нажатие на клип захватывает мышь (tkDrag), и двойной щелчок приходит сюда. Клип ищется по месту.
$('tkScroll').addEventListener('dblclick', e => {
  const at = document.elementFromPoint(e.clientX, e.clientY), el = at && !at.closest('button,.tk-tr') && at.closest('.tk-clip'), c = el && tkById(+el.dataset.id);
  if (c && c.comp && tkTool === 'select') tkTabGo(c.comp);
});
