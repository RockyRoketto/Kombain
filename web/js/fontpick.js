// ---------- шрифты Windows: список с поиском у полей «Шрифт» (монтаж, субтитры, доска) ----------
// Сам <select> хранит только выбранное имя, вместо системного списка открывается #fontPop: строит одни видимые строки,
// поэтому и тысяча шрифтов открывается сразу. fontReady подключает шрифты, которых браузер по имени из Windows не знает.
let mtFontList = [], fontFull = {}, fontCyr = new Set();   // fontFull — полное имя начертания, fontCyr — с кириллицей по данным Windows
const fontDead = new Set();   // браузер не открыл ни по одному имени
const fontWait = new Map(), fontG = document.createElement('canvas').getContext('2d');
// В значковых шрифтах вместо букв рисунки, название было бы не прочитать
const MT_FONT_ICONS = /^(wingdings|webdings|symbol|marlett|ms outlook|bookshelf symbol|mt extra)/i;
const fontBadName = f => /["\\\n]/.test(f);
const fontLetters = s => [...new Set((s || '').match(/\p{L}/gu))].slice(0, 80);
// каких букв из chars в шрифте нет: тогда ширину задаёт запасной шрифт, и с двумя разными запасными она разная
function fontMiss(font, chars) {
  if (fontBadName(font)) return [...chars];
  const w = (c, back) => { fontG.font = `100px "${font}", "${back}"`; return fontG.measureText(c).width; };
  return [...chars].filter(c => Math.abs(w(c, 'Courier New') - w(c, 'Times New Roman')) > .5);
}
const fontListed = api('fonts').then(r => {
  mtFontList = r.fonts && r.fonts.length ? r.fonts : ['Arial', 'Segoe UI', 'Tahoma', 'Verdana', 'Times New Roman', 'Georgia', 'Impact'];
  mtFontList.sort((a, b) => a.localeCompare(b));
  fontFull = r.full || {};
  fontCyr = new Set(r.cyr || mtFontList);
}).catch(() => {});
// «Akrobat Bold» для Windows — семейство, для браузера — начертание другого семейства: такие берутся по полному имени
function fontReady(font) {
  if (!font || fontBadName(font)) return Promise.resolve();
  if (!fontWait.has(font)) fontWait.set(font, (async () => {
    await fontListed;
    if (!fontMiss(font, 'Rgaw').length) return;
    for (const name of new Set([fontFull[font], font])) {
      if (!name || fontBadName(name)) continue;
      try {
        const f = new FontFace(font, `local("${name}")`);
        await f.load();
        document.fonts.add(f);
        fontCame();
        return;
      } catch (e) {}
    }
    fontDead.add(font);
  })());
  return fontWait.get(font);
}
// шрифт подключился: всё, что было измерено без него, посчитать заново
function fontCame() {
  bdTx.lines.clear(); bdBases.clear(); mvSubLines.clear();
  if (tab === 'board') bdPaint();
  if (tkSubs) mvSubsDraw();
}
// показать имя в поле; пусто — выбраны разные
function mtFontPut(sel, font) {
  if (sel.options.length !== 1 || sel.options[0].value !== font) sel.replaceChildren(new Option(font || '…', font));
  sel.value = font;
}

// ----- сам список -----
const FP_ROW = 32;
const fp = {sel: null, rows: [], hl: -1, chars: [], cyr: false, back: null, timer: 0, warm: new Set()};
const fpEl = $('fontPop'), fpFind = fpEl.querySelector('input'), fpList = fpEl.querySelector('.fp-list'), fpIn = fpList.firstElementChild;
const fpOn = () => !!fp.sel;
const fpChars = text => { const c = fontLetters(text); return c.length ? c : [...(lang === 'en' ? 'Rg' : '\u0416\u044f')]; };
const fpCyrIn = chars => chars.some(c => /\p{Script=Cyrillic}/u.test(c));
function fpOpen(sel, text) {
  fp.back = document.activeElement;
  fp.sel = sel;
  fp.chars = fpChars(text);
  fp.cyr = fpCyrIn(fp.chars);
  fpFind.value = '';
  fpEl.classList.remove('hide');
  bdPopAt(fpEl, sel.getBoundingClientRect());
  fpFill();
  fpFind.focus({preventScroll: true});
  if (!mtFontList.length) fontListed.then(() => { if (fp.sel === sel) fpFill(); });
}
// back — вернуть фокус туда, где он был
function fpClose(back) {
  if (!fp.sel) return;
  fp.sel = null;
  clearTimeout(fp.timer);
  const el = fp.back;
  fp.back = null;
  if (back && el && el !== document.body && el.isConnected) el.focus({preventScroll: true});
  fpEl.classList.add('hide');
}
// соседний шрифт по списку, в котором есть все буквы из text; null — дальше таких нет
async function fontNext(font, step, text) {
  await fontListed;
  const chars = fpChars(text), list = fpCyrIn(chars) ? mtFontList.filter(f => fontCyr.has(f)) : mtFontList;
  let i = list.indexOf(font);
  if (i < 0) { i = list.findIndex(f => f.localeCompare(font) > 0); if (i < 0) i = list.length; if (step > 0) i--; }   // шрифта в списке нет: место по алфавиту
  while (list[i += step]) {
    await fontReady(list[i]);
    if (!MT_FONT_ICONS.test(list[i]) && !fontMiss(list[i], chars).length) return list[i];
  }
  return null;
}
function fpFill() {
  const q = fpFind.value.trim().toLowerCase(), list = q ? mtFontList.filter(f => f.toLowerCase().includes(q)) : mtFontList;
  const no = fp.cyr ? list.filter(f => !fontCyr.has(f)) : [], yes = no.length ? list.filter(f => fontCyr.has(f)) : list;
  fp.rows = [...yes.map(f => ({f})), ...(no.length ? [{h: t('font.noCyrH')}, ...no.map(f => ({f}))] : [])];
  fpIn.style.height = fp.rows.length * FP_ROW + 'px';
  fpEl.querySelector('.fp-none').classList.toggle('hide', !!fp.rows.length);
  fp.hl = q ? fp.rows.findIndex(r => r.f) : fp.rows.findIndex(r => r.f === fp.sel.value);
  fpList.scrollTop = q ? 0 : Math.max(0, fp.hl * FP_ROW - (fpList.clientHeight - FP_ROW) / 2);
  fpDraw();
}
function fpDraw() {
  clearTimeout(fp.timer);
  const a = Math.max(0, Math.floor(fpList.scrollTop / FP_ROW) - 2), b = Math.min(fp.rows.length, a + Math.ceil(fpList.clientHeight / FP_ROW) + 4), els = [];
  for (let i = a; i < b; i++) {
    const r = fp.rows[i], el = document.createElement('div');
    el.style.top = i * FP_ROW + 'px';
    if (r.h) { el.className = 'fp-h'; el.textContent = r.h; els.push(el); continue; }
    el.className = 'fp-row' + (i === fp.hl ? ' hl' : '') + (r.f === fp.sel.value ? ' on' : '');
    el.setAttribute('role', 'option'); el.setAttribute('aria-selected', r.f === fp.sel.value);
    el.dataset.i = i;
    el.append(Object.assign(document.createElement('span'), {textContent: r.f}));
    if (fp.warm.has(r.f)) fpDress(el, r.f);
    els.push(el);
  }
  fpIn.replaceChildren(...els);
  fp.timer = setTimeout(() => {   // начертания подгружаются, когда прокрутка встала
    for (const el of fpIn.querySelectorAll('.fp-row')) {
      const f = fp.rows[el.dataset.i].f;
      if (!fp.warm.has(f)) fontReady(f).then(() => { fp.warm.add(f); if (el.isConnected && fp.sel) fpDress(el, f); });
    }
  }, 40);
}
// название своим шрифтом и пометка, если в нём нет букв текста
function fpDress(el, f) {
  if (!MT_FONT_ICONS.test(f) && !fontMiss(f, fontLetters(f)).length) el.firstChild.style.fontFamily = `"${f}"`;
  const miss = fontMiss(f, fp.chars);
  if (!miss.length) return;
  el.classList.add('miss');
  el.append(Object.assign(document.createElement('small'), {textContent: t(fontDead.has(f) ? 'font.dead' : fpCyrOnly(miss) ? 'font.noCyr' : 'font.noLet')}));
}
const fpCyrOnly = miss => miss.every(c => /\p{Script=Cyrillic}/u.test(c));
function fpStep(d) {
  let i = fp.hl;
  do i += d; while (fp.rows[i] && !fp.rows[i].f);
  if (!fp.rows[i]) return;
  fp.hl = i;
  const y = i * FP_ROW, h = fpList.clientHeight;
  if (y < fpList.scrollTop) fpList.scrollTop = y; else if (y + FP_ROW > fpList.scrollTop + h) fpList.scrollTop = y + FP_ROW - h;
  fpDraw();
}
async function fpTake(i) {
  const f = fp.rows[i]?.f, sel = fp.sel, chars = fp.chars;
  if (!f) return;
  fpClose(true);
  mtFontPut(sel, f);
  sel.dispatchEvent(new Event('change', {bubbles: true}));
  await fontReady(f);
  const miss = fontMiss(f, chars);
  if (miss.length) toast({id: 'fontmiss', type: 'warn', title: esc(t(fontDead.has(f) ? 'font.deadT' : fpCyrOnly(miss) ? 'font.missCyrT' : 'font.missT', {f})), text: esc(t('font.missD')), ttl: 6000});
}
fpFind.addEventListener('input', fpFill);
fpList.addEventListener('scroll', () => { if (fp.sel) fpDraw(); });
fpEl.addEventListener('mousedown', e => { if (e.target !== fpFind) e.preventDefault(); });   // фокус остаётся в поиске
fpEl.addEventListener('click', e => { const r = e.target.closest('.fp-row'); if (r) fpTake(+r.dataset.i); });
fpEl.addEventListener('keydown', e => {
  if (e.isComposing) return;
  e.stopPropagation();
  const d = {ArrowDown: 1, ArrowUp: -1}[e.key];
  if (d) fpStep(d); else if (e.key === 'Enter') fpTake(fp.hl); else if (e.key === 'Escape' || e.key === 'Tab') fpClose(true); else return;
  e.preventDefault();
});
document.addEventListener('pointerdown', e => { if (fp.sel && !fpEl.contains(e.target) && e.target !== fp.sel) fpClose(); }, true);
window.addEventListener('resize', () => fpClose());
// вместо системного списка у поля sel; text() — какие буквы нужны
function fontPick(sel, text) {
  const flip = () => fp.sel === sel ? fpClose(true) : fpOpen(sel, text());
  sel.addEventListener('mousedown', e => { if (e.button) return; e.preventDefault(); flip(); });
  sel.addEventListener('keydown', e => {
    if (!/^(Enter| |F4|ArrowDown|ArrowUp)$/.test(e.key)) return;
    e.preventDefault(); e.stopPropagation();
    flip();
  });
}
fontPick($('mtTextFont'), () => $('mtTextS').value);
fontPick($('mtSubsFont'), () => (tkSubs?.cues || []).slice(0, 200).map(c => c.text || '').join(''));
fontPick($('bdFont'), () => bdLettered().map(p => p.text).join(''));
