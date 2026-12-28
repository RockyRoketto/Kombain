// ---------- эмодзи к репликам субтитров ----------
// Знак лежит в реплике (c.e), высота от строки в tkSubs.emo. Рисует их страница встроенным шрифтом Noto (/fonts/emoji.ttf), поэтому вид
// у всех одинаковый. Та же картинка идёт в просмотр и на сервер (emoji-png) для вжигания. Место: emoBox, как subsEmojiBox в subs_emoji.go.
const EMO_PX = 512, EMO_DEF = 2.2, EMO_GAP = .2, EMO_FONT = 'KbEmoji';
let emoFontWait = null;
function emoFont() {
  return emoFontWait ||= (async () => {
    const f = new FontFace(EMO_FONT, 'url(/fonts/emoji.ttf)');
    await f.load();
    document.fonts.add(f);
  })().catch(e => { emoFontWait = null; throw e; });
}
const EMO_ONE = new RegExp('^\\p{RGI_Emoji}$', 'v');
// один знак из строки или '': у части знаков (сердце, солнце) без U+FE0F вид текстовый, его добавляем
function emoOne(s) {
  s = String(s || '').trim();
  return s.length > 32 ? '' : EMO_ONE.test(s) ? s : EMO_ONE.test(s + '\ufe0f') ? s + '\ufe0f' : '';
}
const emoPics = new Map();   // знак → {url, wait, sent}
function emoDraw(ch) {
  const cv = document.createElement('canvas'), g = cv.getContext('2d');
  cv.width = cv.height = EMO_PX;
  g.font = `100px ${EMO_FONT}`;
  const m = g.measureText(ch), up = m.fontBoundingBoxAscent, down = m.fontBoundingBoxDescent, k = EMO_PX / Math.max(m.width, up + down);
  g.font = `${100 * k}px ${EMO_FONT}`;
  g.textAlign = 'center';
  g.fillText(ch, EMO_PX / 2, EMO_PX / 2 + (up - down) * k / 2);
  return cv;
}
function emoPic(ch) {
  let p = emoPics.get(ch);
  if (!p) {
    p = {url: '', data: '', sent: false};
    emoPics.set(ch, p);
    p.wait = emoFont().then(async () => {
      const cv = emoDraw(ch);
      p.data = cv.toDataURL('image/png').split(',')[1];
      const blob = await new Promise(r => cv.toBlob(r));
      p.url = URL.createObjectURL(blob);
    }).catch(() => { emoPics.delete(ch); });
  }
  return p;
}
// картинки всех знаков проекта на диск: без них вжигание не начнётся. Имя по знаку, поэтому хватает одного раза за запуск
let emoKept = null;
function emoKeep() {
  const list = mtCueList();
  emoKept = list;
  for (const ch of new Set(list.map(c => c.e).filter(Boolean))) {
    const p = emoPic(ch);
    if (p.sent) continue;
    p.sent = true;
    p.wait.then(async () => {
      const r = p.data ? await api('emoji-png', {ch, data: p.data}) : {error: '-'};
      if (r.error) p.sent = false; else p.data = '';
    }).catch(() => { p.sent = false; });
  }
}

// ---------- просмотр ----------
// сколько строк займёт текст: перенос как subsFxWrap
function emoLines(text, s) {
  const measure = subFxKarMeasure(s.font), sp = measure('a b') - measure('ab'), limit = (s.w || .9) * mvCv.clientWidth / (s.size * mvCv.clientHeight);
  return text.split('\n').reduce((n, l) => { const w = l.match(SUBFX_WORD); return n + (w ? subFxKarBreak(w.map(measure), sp, limit).length : 1); }, 0);
}
let emoBoxKey = '', emoBoxWas = null;
// сторона и верх в долях высоты кадра, середина в долях ширины
function emoBox(c, s) {
  const key = JSON.stringify([c.a, c.b, c.t, c.w, s.font, s.size, s.w, s.x, s.y, s.h, s.pos, s.join, s.chunk, s.fx, s.emo, Math.round(mvCv.clientWidth / mvCv.clientHeight * 1000), fontWait.size]);
  if (key === emoBoxKey) return emoBoxWas;
  const n = Math.max(1, ...subChunks([c], s.chunk || 0).map(k => emoLines((s.join ? k.t.replace(/\s*\n\s*/g, ' ') : k.t).trim(), s)));
  const size = s.size, plain = n * size, extra = plain * subFxBounce(s), block = plain + extra, side = (s.emo || EMO_DEF) * size, gap = EMO_GAP * size;
  let top;
  if (s.y > 0 && s.h > 0) top = s.y - s.h / 2 - block / 2;
  else if (s.y > 0) top = s.y - block;
  else top = s.pos === 'top' ? .05 : s.pos === 'center' ? .5 - block / 2 : .95 - block;
  let y = top - gap - side;
  if (y < 0) y = top + block + gap;
  emoBoxKey = key;
  return emoBoxWas = {side, y: Math.max(Math.min(y, 1 - side), 0), x: s.x || .5};
}
const emoImg = Object.assign(new Image(), {className: 'mv-emo hide', alt: '', draggable: false});
$('mvSubs').before(emoImg);
function emoPaint(s) {
  if (emoKept !== mtCueList()) emoKeep();
  // только дорожка в файле: там эмодзи не будет, поэтому не показываем и тут
  const c = s && !s.off && s.mode !== 'track' ? mtCueList().find(c => c.e && tkAt >= c.a && tkAt < c.b) : null, p = c && emoPic(c.e);
  if (p && !p.url) { p.wait.then(() => { if (p.url) emoPaint(tkSubs); }); emoImg.classList.add('hide'); return; }
  emoImg.classList.toggle('hide', !p);
  if (!p) return;
  if (emoImg.src !== p.url) emoImg.src = p.url;
  const b = emoBox(c, s), side = b.side * mvCv.clientHeight;
  Object.assign(emoImg.style, {width: side + 'px', height: side + 'px', top: b.y * 100 + '%', left: `calc(${b.x * 100}% - ${side / 2}px)`});
}

// ---------- выбор ----------
const emoEl = $('emoPop'), emoFind = emoEl.querySelector('input'), emoGrid = emoEl.querySelector('.emo-grid'), emo = {btn: null, cur: '', off: false, take: null, at: 0};
let emoAllWas = null;
// слова обоих языков: искать можно на любом
function emoAll() {
  if (emoAllWas) return emoAllWas;
  const by = new Map();
  for (const l of Object.values(I18N)) for (const s of l['emo.list'].split('|')) {
    const i = s.indexOf(' '), ch = s.slice(0, i);
    by.set(ch, (by.get(ch) || '') + ' ' + s.slice(i + 1).toLowerCase());
  }
  return emoAllWas = [...by].map(([ch, words]) => ({ch, words}));
}
function emoFill() {
  const q = emoFind.value.trim().toLowerCase(), own = emoOne(emoFind.value), all = emoAll();
  const list = own ? [own] : q ? all.filter(e => q.split(/\s+/).every(w => e.words.includes(' ' + w))).map(e => e.ch) : all.map(e => e.ch);
  const cur = emo.cur;
  emoGrid.innerHTML = list.map(ch => `<button type="button" role="option" tabindex="-1" data-e="${esc(ch)}" aria-selected="${ch === cur}"${ch === cur ? ' class="on"' : ''}>${esc(ch)}</button>`).join('');
  emoEl.querySelector('.emo-none').classList.toggle('hide', !!list.length);
  $('emoOff').classList.toggle('hide', !emo.off);
  emo.at = Math.max(0, q ? 0 : list.indexOf(cur));
  emoHl();
}
function emoHl() {
  [...emoGrid.children].forEach((b, i) => b.classList.toggle('hl', i === emo.at));
  if (emoGrid.children[emo.at]) emoGrid.children[emo.at].scrollIntoView({block: 'nearest'});
}
// cur — выбранный знак, off — показать «Убрать», take(знак или '') — что сделать с выбором
function emoOpen(btn, cur, off, take) {
  Object.assign(emo, {btn, cur, off, take});
  emoFind.value = '';
  emoFont().catch(() => {});
  emoEl.classList.remove('hide');
  emoFill();
  bdPopAt(emoEl, btn.getBoundingClientRect());
  emoFind.focus({preventScroll: true});
}
function emoCueOpen(btn, i) {
  if (!mtCuePicked(i) || mtCueMany.size < 2) mtCueSelect(i, true);
  const idx = mtCueMany.size > 1 && mtCueMany.has(i) ? [...mtCueMany] : [i], list = mtCueList();   // выбрано несколько реплик — знак всем
  emoOpen(btn, list[i].e, idx.some(n => list[n].e), ch => tkDo(() => idx.forEach(n => {
    const c = mtCueList()[n];
    if (!c) return;
    // выбор вручную: «Расставить» такую реплику не трогает, убранную тоже
    if (ch) { c.e = ch; delete c.em; } else { delete c.e; c.em = 'x'; }
  })));
}
function emoClose(back) {
  if (!emo.btn) return;
  const b = emo.btn;
  emo.btn = null;
  emoEl.classList.add('hide');
  if (back && b.isConnected) b.focus({preventScroll: true});
}
function emoTake(ch) {
  const take = emo.take;
  emoClose();
  take(ch);
}
emoFind.addEventListener('input', emoFill);
emoEl.addEventListener('mousedown', e => { if (e.target !== emoFind) e.preventDefault(); });
emoGrid.addEventListener('click', e => { const b = e.target.closest('[data-e]'); if (b) emoTake(b.dataset.e); });
$('emoOff').onclick = () => emoTake('');
emoEl.addEventListener('keydown', e => {
  if (e.isComposing) return;
  e.stopPropagation();
  const n = emoGrid.children.length, row = Math.max(1, getComputedStyle(emoGrid).gridTemplateColumns.split(' ').length);
  const d = {ArrowDown: row, ArrowUp: -row, ...(emoFind.value ? {} : {ArrowRight: 1, ArrowLeft: -1})}[e.key];
  if (d) { if (emo.at + d >= 0 && emo.at + d < n) { emo.at += d; emoHl(); } }
  else if (e.key === 'Enter') { if (e.target === $('emoOff')) return; const b = emoGrid.children[emo.at]; if (b) emoTake(b.dataset.e); }
  else if (e.key === 'Escape') emoClose(true);
  else return;
  e.preventDefault();
});
document.addEventListener('pointerdown', e => { if (emo.btn && !emoEl.contains(e.target) && !emo.btn.contains(e.target)) emoClose(); }, true);
window.addEventListener('resize', () => emoClose());

// кнопка в строке списка реплик
const EMO_ADD = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M8.5 14.5c1.8 2.4 5.2 2.4 7 0M9 9.8v.4M15 9.8v.4"/></svg>';
function emoBtn(b, c) {
  const k = c.e || '';
  if (b.dataset.k === k && b.firstChild && b.title) return;
  b.dataset.k = k;
  b.title = t('emo.tip');
  b.setAttribute('aria-label', b.title);
  b.classList.toggle('on', !!k);
  if (k) { b.textContent = k; emoFont().catch(() => {}); } else b.innerHTML = EMO_ADD;
}
$('mtCueList').addEventListener('mousedown', e => { if (e.target.closest('.mt-cue-e')) e.preventDefault(); });   // фокус не меняется: выбор нескольких реплик остаётся
$('mtCueList').addEventListener('click', e => {
  const b = e.target.closest('.mt-cue-e');
  if (!b) return;
  if (emo.btn === b) emoClose(); else emoCueOpen(b, mtCueRowOf(b));
});
mtRow('mtSubsEmo', .1, v => mtSubsLive({emo: mtRnd(Math.min(Math.max(v, 1), 6), 1)}));

// ---------- «Расставить»: эмодзи по словам реплик ----------
// Словарь emo.dict в i18n.json: «знак основы…|…»; слово* — любое окончание, без звёздочки — точно, _ — слова подряд. Работают оба языка сразу.
// Чей знак, помнит c.em: 'a' — поставила программа, 'x' — убран вручную; знак без em выбран вручную.
const EMO_GAPS = {low: 8, mid: 4, high: 0}, EMO_SAME = 6, EMO_OWN_KEY = 'konv9000.emoWords', EMO_OWN_MAX = 200;
function emoCueLoad({e, em, ...c}) {
  const ch = emoOne(e);
  return {...c, ...(ch ? {e: ch, ...(em === 'a' ? {em} : {})} : em === 'x' ? {em} : {})};
}
const emoWords = s => s.toLowerCase().replaceAll('\u0451', '\u0435').replaceAll('\u2019', "'").match(/[\p{L}\p{N}]+(?:'[\p{L}]+)?/gu) || [];
let emoDictWas = null;
function emoDict() {
  if (emoDictWas) return emoDictWas;
  const list = [], not = new Set();
  for (const l of Object.values(I18N)) {
    for (const s of l['emo.dict'].split('|')) {
      const [ch, ...keys] = s.split(' ');
      for (const k of keys) list.push({ch, own: 0, parts: k.split('_').map(w => w.endsWith('*') ? {w: w.slice(0, -1), any: 99} : {w, any: 0})});
    }
    l['emo.not'].split(' ').forEach(w => not.add(w));
  }
  const first = new Map();   // по первым двум буквам: реплик бывают сотни
  for (const d of list) { const k = d.parts[0].w.slice(0, 2); if (!first.has(k)) first.set(k, []); first.get(k).push(d); }
  return emoDictWas = {first, not};
}
// своё слово: окончание отбрасывается, дальше слово может быть чуть длиннее исходного
function emoOwnPart(w) {
  if (w.length < 4) return {w, any: 0};
  let cut = w;
  for (let i = 0; i < 2 && cut.length > 3 && /[\u0430\u0435\u0438\u0439\u043e\u0443\u044b\u044c\u044d\u044e\u044f]$/.test(cut); i++) cut = cut.slice(0, -1);
  return {w: cut, any: w.length - cut.length + 3};
}
let emoOwn = [];   // [[слово, знак]]
try { emoOwn = (JSON.parse(storeGet(EMO_OWN_KEY)) || []).filter(x => Array.isArray(x) && typeof x[0] === 'string' && emoOne(x[1])).slice(0, EMO_OWN_MAX).map(x => [x[0].slice(0, 40), emoOne(x[1])]); } catch (e) { emoOwn = []; }
const emoOwnKeep = () => storeSet(EMO_OWN_KEY, JSON.stringify(emoOwn.filter(x => emoWords(x[0]).length && x[1])));
const emoFits = (p, w) => p.any ? w.startsWith(p.w) && w.length <= p.w.length + p.any : w === p.w;
// знаки к тексту, лучшие первыми: свои слова, потом самое длинное совпадение, потом то, что раньше в тексте
function emoHits(text, own) {
  const words = emoWords(text), {first, not} = emoDict(), hits = [];
  words.forEach((w, i) => {
    if (i && not.has(words[i - 1]) || /^\u043d\u0435\u0442?$/.test(words[i + 1] || '')) return;   // «не люблю», «денег нет», «денег не было»
    for (const d of [...own, ...(first.get(w.slice(0, 2)) || [])]) {
      if (d.parts.every((p, n) => words[i + n] !== undefined && emoFits(p, words[i + n]))) hits.push({ch: d.ch, own: d.own, i, len: d.parts.reduce((s, p) => s + p.w.length, (d.parts.length - 1) * 10)});
    }
  });
  return hits.sort((a, b) => b.own - a.own || b.len - a.len || a.i - b.i);
}
// расставить без шага отмены: его делает вызывающий. Возвращает, сколько реплик получили знак
function emoPlace() {
  const list = mtCueList(), gap = EMO_GAPS[tkSubs.emoFq] ?? EMO_GAPS.mid, set = [];
  const own = emoOwn.map(([w, ch]) => ({ch, own: 1, parts: emoWords(w).map(emoOwnPart)})).filter(d => d.parts.length && d.ch);
  for (const c of list) {
    if (c.em === 'a') { delete c.e; delete c.em; }
    if (c.e) set.push({at: c.a, ch: c.e});
  }
  const free = list.filter(c => !c.e && c.em !== 'x').map(c => ({c, hits: emoHits(c.t, own)})).filter(x => x.hits.length);
  let n = 0;
  // сначала свои слова: словарь не должен занять их место
  for (const mine of [true, false]) for (const {c, hits} of free) {
    if (c.e || set.some(s => Math.abs(s.at - c.a) < gap)) continue;
    const h = hits.find(h => (!mine || h.own) && !set.some(s => s.ch === h.ch && Math.abs(s.at - c.a) < Math.max(EMO_SAME, gap * 2)));   // один и тот же знак подряд не ставим
    if (!h) continue;
    c.e = h.ch; c.em = 'a';
    set.push({at: c.a, ch: h.ch});
    n++;
  }
  return n;
}
$('emoRun').onclick = () => {
  if (!tkSubs) return;
  let n = 0;
  tkDo(() => { n = emoPlace(); });
  toast(n ? {id: 'emo', type: 'ok', title: t('emo.done', {n: tn(n, 'n.emo')}), ttl: 3500} : {id: 'emo', type: 'warn', title: t('emo.doneNone'), text: t('emo.doneNoneD'), ttl: 5000});
};
$('emoClear').onclick = () => { if (tkSubs) tkDo(() => mtCueList().forEach(c => { delete c.e; delete c.em; })); };
$('mtSubsEmoFq').addEventListener('change', () => {
  const v = $('mtSubsEmoFq').value;
  if (tkSubs) tkDo(() => {
    const {emoFq, ...rest} = tkSubs;
    tkSubs = v === 'mid' ? rest : {...rest, emoFq: v};
    if (mtCueList().some(c => c.em === 'a')) emoPlace();   // уже расставлено: сразу видно новую частоту
  });
});

// свои слова
function emoOwnFill() {
  $('emoOwn').innerHTML = emoOwn.map(([w, ch], i) => `<div class="emo-own" data-i="${i}"><input type="text" maxlength="40" spellcheck="false" value="${esc(w)}" placeholder="${esc(t('emo.ownPh'))}" aria-label="${esc(t('emo.ownPh'))}"><button type="button" class="mt-cue-e" title="${esc(t('emo.ownPick'))}" aria-label="${esc(t('emo.ownPick'))}">${ch ? esc(ch) : EMO_ADD}</button><button type="button" class="x" title="${esc(t('emo.ownDel'))}" aria-label="${esc(t('emo.ownDel'))}">×</button></div>`).join('');
  if (emoOwn.some(x => x[1])) emoFont().catch(() => {});
}
$('emoOwnAdd').onclick = () => {
  if (emoOwn.length >= EMO_OWN_MAX) return;
  if (!emoOwn.length || emoOwn[emoOwn.length - 1][0].trim()) emoOwn.push(['', '']);
  emoOwnFill();
  $('emoOwn').lastElementChild.querySelector('input').focus();
};
$('emoOwn').addEventListener('input', e => { emoOwn[+e.target.closest('.emo-own').dataset.i][0] = e.target.value; emoOwnKeep(); });
$('emoOwn').addEventListener('click', e => {
  const row = e.target.closest('.emo-own'), b = e.target.closest('button');
  if (!row || !b) return;
  const x = emoOwn[+row.dataset.i];
  if (b.classList.contains('x')) { emoOwn.splice(+row.dataset.i, 1); emoOwnKeep(); emoOwnFill(); return; }
  if (emo.btn === b) emoClose(); else emoOpen(b, x[1], false, ch => { x[1] = ch; emoOwnKeep(); emoOwnFill(); });
});
var emoOwnLang = '';
function emoFillPanel() {
  const s = tkSubs, n = s ? mtCueList().filter(c => c.e).length : 0;
  $('mtSubsEmoBox').classList.toggle('hide', !n);
  mtSum('mtSumSubsEmo', n ? String(n) : '');
  if (emoOwnLang !== lang) { emoOwnLang = lang; emoOwnFill(); }   // подсказки в строках на языке окна
  if (!s) return;
  mtVal('mtSubsEmo', mtRnd(s.emo || EMO_DEF, 1));
  $('mtSubsEmoFq').value = s.emoFq || 'mid';
  mtSegsShow();
  $('emoClear').disabled = !mtCueList().some(c => c.e || c.em);
  $('emoRun').disabled = !mtCueList().length;
  $('emoTrackNote').classList.toggle('hide', s.mode !== 'track');
}
