// ---------- вкладка «Доска»: док внизу (наборы «Добавить» и «Правка»), действия с выбранным и выбор цвета ----------
const BD_ICO = {
  rotate: '<path d="M19.500 12a7.500 7.500 0 1 1-2.500-5.600M19.500 4v4.500H15"/>',
  tidy: '<rect x="3.5" y="5" width="7" height="6" rx="1.5"/><rect x="13.5" y="5" width="7" height="6" rx="1.5"/><rect x="3.5" y="14" width="10" height="6" rx="1.5"/><rect x="16.5" y="14" width="4" height="6" rx="1.5"/>',
  dup: '<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2.5"/><path d="M15.5 5.500A1.500 1.500 0 0 0 14 4H6.500A2.500 2.500 0 0 0 4 6.500V14a1.500 1.500 0 0 0 1.500 1.500"/>',
  del: '<path d="M5 7h14M10 7V4.500h4V7M7 7l.8 12.500h8.400L17 7"/>',
  crop: '<path d="M7 3v14h14M3 7h14v14"/>',
  flipH: '<path d="M12 3.500v17M9 7v10H3.500zM15 7v10h5.500z"/>',
  flipV: '<path d="M3.500 12h17M7 9h10V3.500zM7 15h10v5.500z"/>',
  gray: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/>',
  op: '<path d="M12 3.500s6 6.300 6 10.500a6 6 0 0 1-12 0c0-4.200 6-10.500 6-10.500z"/><path d="M6.500 14h11"/>',
  group: '<rect x="7" y="7" width="6" height="6" rx="1.200"/><rect x="11" y="11" width="6" height="6" rx="1.200"/><path d="M3.500 6.500v-3h3M17.500 3.500h3v3M20.500 17.500v3h-3M6.500 20.500h-3v-3"/>',
  ungroup: '<rect x="3.500" y="3.500" width="8" height="8" rx="1.500"/><rect x="13.500" y="13.500" width="7" height="7" rx="1.500"/><path d="M15.500 5.500h3v3M8.500 18.500h-3v-3" stroke-dasharray="2 2.500"/>',
  lock: '<rect x="5.500" y="10.500" width="13" height="9.500" rx="2.500"/><path d="M8.500 10.500V8a3.500 3.500 0 0 1 7 0v2.500"/>',
};
const BD_SIZES = [10, 12, 14, 16, 20, 24, 32, 40, 48, 64, 80, 96, 128, 160, 200, 256, 320, 400, 512];   // список у поля размера, вписать можно любой
const bdLettered = () => bdFreePicked().filter(p => p.kind === 'text' || p.kind === 'note');
const bdTinted = () => bdFreePicked().filter(p => !bdIsImg(p) && !bdIsTape(p) && !bdIsStp(p));   // у скотча вместо цвета принт, у штампа свои цвета
const bdSame = l => l.length && l.every(v => v === l[0]) ? l[0] : null;
const bdSwatch = (key, ink) => `<i class="bd-sw${ink ? '' : ' sq'}" style="background:${bdCol(key, ink)}"></i>`;

// набор «Правка»: кнопки по тому, что выбрано; одно и то же второй раз не собираем.
// Остальное (слои, закрепить, «Отправить в…», «Обвести разделом») — в меню правой кнопки
let bdBarWas = '';
function bdBarFill() {
  const el = $('bdBar'), draw = bdDrawing(), list = draw ? [] : bdPicked(), tint = draw ? [] : bdTinted(), text = draw ? [] : bdLettered();
  const col = draw ? bd.draw.col : tint.length ? bdSame(tint.map(bdColKey)) : null;
  const pics = draw ? [] : bdPics(), locked = !draw && bdAllLocked();
  const btn = (k, title, in_, on) => `<button type="button" data-do="${k}"${on ? ' class="on"' : ''} title="${esc(title)}" aria-label="${esc(title)}">${in_ || `<svg viewBox="0 0 24 24">${BD_ICO[k]}</svg>`}</button>`;
  const parts = bd.crop ? [btn('uncrop', t('bd.uncropT'), esc(t('bd.uncrop'))), btn('cropok', t('bd.cropOkT'), esc(t('bd.cropOk')), true)]
  : locked ? [btn('lock', t('bd.unlock') + ' (Ctrl+Shift+L)', `<svg viewBox="0 0 24 24">${BD_ICO.lock}</svg><span>${esc(t('bd.unlock'))}</span>`), btn('dup', t('bd.dup') + ' (Ctrl+D)')]
  : [
    (pics.length === 1 && list.length === 1 ? btn('crop', t('bd.crop') + ' (Enter)', '', !!pics[0].crop) : '')
      + (pics.length ? btn('turn', t('bd.turn'), `<svg viewBox="0 0 24 24">${BD_ICO.rotate}</svg>`)
      + btn('gray', t('bd.gray'), '', pics.every(p => p.bw)) + btn('op', t('bd.op'), '', pics.some(p => p.op)) : ''),
    ...bdInkParts(),
    (tint.length || draw && !bdIsTape(bd.draw) ? btn('color', t('bd.colT'), col === null ? '<i class="bd-sw mix"></i>' : bdSwatch(col, !(draw ? bd.draw.brush : tint.some(bdSoftCol)))) : '')
      + (text.length ? '<i data-txt></i>' : ''),   // сюда встаёт #bdTxt
    draw ? '' : bdCanGroup() ? btn('group', t('bd.group') + ' (Ctrl+G)') : bdCanUngroup() ? btn('ungroup', t('bd.ungroup') + ' (Ctrl+Shift+G)') : '',
    draw ? '' : btn('dup', t('bd.dup') + ' (Ctrl+D)') + btn('del', t('kh.del') + ' (Delete)'),
  ];
  const s = parts.filter(Boolean).join('<hr>');
  if (text.length) bdTxtFill(text);
  if (s === bdBarWas) return;
  const at = document.activeElement, keep = bdTxt.contains(at);
  bdTxt.classList.add('hide'); $('bdTools').append(bdTxt);   // не выбран текст — поля ждут в доке скрытыми
  el.innerHTML = bdBarWas = s;
  const slot = el.querySelector('[data-txt]');
  if (slot) { slot.replaceWith(bdTxt); bdTxt.classList.remove('hide'); }
  nbSoon();   // бейдж «Новое» у полей
  if (keep && slot) at.focus();
}
// Какой набор в доке. Выбрали предмет — «Правка» открывается сама, сняли выбор — возвращается «Добавить».
// Взяли инструмент из «Добавить» (хоть клавишей) — открывается «Добавить», а с карандашом и фигурой — «Правка» с их настройками. Пока мышь что-то тянет, набор не меняется.
const bdk = {at: 'add', sel: false, tool: 'select'};
const BD_SETS = {add: 'bdAdd', edit: 'bdBar'};
function bdDock(k) {
  if (k === 'edit' && !bd.sel.size && !bdDrawing()) return;
  if (k !== bdk.at) bdPopsOff();
  bdk.at = k;
  bdDockShow();
}
let bdDockWas = 'add';
function bdDockShow() {
  if (bdDockWas !== bdk.at) { bdDockWas = bdk.at; nbSoon(); }
  for (const [k, id] of Object.entries(BD_SETS)) $(id).classList.toggle('hide', k !== bdk.at);
  document.querySelectorAll('#bdDock [data-dock]').forEach(b => {
    const on = b.dataset.dock === bdk.at;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on);
    if (b.dataset.dock === 'edit') b.disabled = !bd.sel.size && !bdDrawing();
  });
}
function bdDockSync() {
  if (bd.act && bd.act.k !== 'pan') return;
  const free = bd.tool === 'select' || bd.tool === 'hand', sel = bd.sel.size > 0 && free;
  if (sel !== bdk.sel) {
    bdk.sel = sel;
    if (sel) bdk.at = 'edit'; else { bdPopsOff(); if (bdk.at === 'edit') bdk.at = 'add'; }
  }
  if (bd.tool !== bdk.tool) {
    bdk.tool = bd.tool;
    bdPopsOff();
    if (!free) bdk.at = bdDrawing() ? 'edit' : 'add'; else if (!sel) bdk.at = 'add';
  }
  bdDockShow();
}
$('bdDock').addEventListener('click', e => { const b = e.target.closest('[data-dock]'); if (b) bdDock(b.dataset.dock); });
// панельки у кнопок «Правки»
function bdPopsOff() {
  if (bdPalAt) bdPalette(null);
  if (bdOpOn()) bdOpShow(false);
  if (bdSendOn()) bdSendMenu(null);
  if (bdTurnOn()) bdTurnShow(false);
  if (bdKindOn()) bdKindShow(false);
  if (bdPensOn()) bdPensShow(false);
  if (bdPrnOn()) bdPrnShow(false);
  if (bdStpOn()) bdStpShow(false);
  if (bdSizesOn()) bdSizesShow(false);
  if (fp.sel === bdFontEl) fpClose();
}

// ----- поворот и отражение: одна кнопка, три действия в панельке; она не закрывается, чтобы повернуть несколько раз -----
const bdTurnOn = () => !$('bdTurn').classList.contains('hide');
function bdTurnShow(on) {
  const el = $('bdTurn'), b = $('bdBar').querySelector('[data-do=turn]');
  el.classList.toggle('hide', !on || !b);
  if (!on || !b) return;
  el.innerHTML = [['rotate', t('bd.rotate') + ' (Shift+R)'], ['flipH', t('bd.flipH') + ' (Shift+H)'], ['flipV', t('bd.flipV') + ' (Shift+V)']].map(([k, name]) => { const n = esc(name); return `<button type="button" data-do="${k}" title="${n}" aria-label="${n}"><svg viewBox="0 0 24 24">${BD_ICO[k]}</svg></button>`; }).join('');
  bdPopAt(el, b.getBoundingClientRect());
}
$('bdTurn').addEventListener('click', e => { const b = e.target.closest('[data-do]'); if (b && bd.sel.size) BD_DO[b.dataset.do](b); });
document.addEventListener('pointerdown', e => { if (bdTurnOn() && !e.target.closest('#bdTurn,[data-do=turn]')) bdTurnShow(false); }, true);
window.addEventListener('resize', () => bdTurnShow(false));

// ----- цвет: одна палитра у «Правки» и у «Добавить» -----
let bdPalAt = null;   // 'bar' или 'tools' — у чего открыта
function bdPalette(at) {
  const el = $('bdPal');
  bdPalAt = at;
  el.classList.toggle('hide', !at);
  $('bdColor').setAttribute('aria-expanded', at === 'tools');
  if (!at) return;
  const draw = bdDrawing(), tint = draw ? [] : bdTinted(), ink = draw ? !bd.draw.brush : tint.length > 0 && !tint.some(bdSoftCol), now = draw ? bd.draw.col : tint.length ? bdSame(tint.map(bdColKey)) : bd.col;
  const keys = [...(draw || tint.length && tint.every(p => !BD_DEF[p.kind]) ? [''] : []), ...Object.keys(BD_COLS)];
  el.innerHTML = keys.map(k => { const n = esc(t(`bd.col.${k || 'none'}`)); return `<button type="button" data-col="${k}" class="${k === now ? 'on' : ''}" title="${n}" aria-label="${n}">${bdSwatch(k, ink)}</button>`; }).join('');
  bdPopAt(el, (at === 'bar' ? $('bdBar').querySelector('[data-do=color]') : $('bdColor')).getBoundingClientRect());
}
// плашка el у кнопки r: сверху, если влезает между шапкой и кнопкой, иначе снизу
function bdPopAt(el, r) {
  const hero = document.querySelector('.hero'), min = (hero ? hero.getBoundingClientRect().bottom : 0) + 8;
  el.style.maxHeight = '';
  const w = el.offsetWidth, h = el.offsetHeight, above = r.top - 10 - min, below = innerHeight - r.bottom - 10 - 8;
  let y = r.top - 10 - h;
  if (h > above) {
    y = r.bottom + 10;
    if (h > below) { el.style.maxHeight = Math.max(above, below, 48) + 'px'; if (above >= below) y = min; }
  }
  el.style.left = Math.max(8, Math.min((r.left + r.right - w) / 2, innerWidth - w - 8)) + 'px';
  el.style.top = y + 'px';
}
function bdSetCol(key) {
  if (bdDrawing()) { bd.draw.col = key; bdPanels(); return; }
  const list = bdTinted();
  if (list.some(p => bdColKey(p) !== key)) {
    bdMark();
    for (const p of list) p.col = key === BD_DEF[p.kind] ? '' : key;
  }
  if (key && (!list.length || list.some(bdIsNote))) bd.col = key;   // следующий стикер такой же
  bdPanels(); bdPaint();
}
// ----- шрифт и размер букв: поля #bdTxt одни на всё время, поэтому перерисовка «Правки» не отнимает у них фокус -----
const bdTxt = $('bdTxt'), bdFontEl = $('bdFont'), bdFsEl = $('bdFs');
const BD_FONT0 = 'Segoe UI';   // обычный шрифт (BD_FONT), в файл доски не пишется
function bdTxtFill(text) {
  const font = bdSame(text.map(p => p.font || BD_FONT0)), fs = bdSame(text.map(p => Math.round(p.fs)));
  mtFontPut(bdFontEl, font || '');
  bdFontEl.style.fontFamily = font && !MT_FONT_ICONS.test(font) && !fontMiss(font, fontLetters(font)).length ? `"${font}"` : '';
  if (document.activeElement !== bdFsEl || !bdFsEl.dataset.dirty) bdFsEl.value = fs ?? '';
}
// меняет буквы выбранного: set(p) правит предмет. roll — крутят колёсико: повороты подряд — одна отмена
let bdRoll = null;
function bdSetText(list, set, roll) {
  if (bd.act || !list.length) return;
  const key = roll && roll + [...bd.sel].join(), now = performance.now();
  if (roll && bdRoll?.key === key && now - bdRoll.at < 1000 && bdRoll.top === bd.undo.at(-1)) bdEdited(); else bdMark();
  bdRoll = roll ? {key, at: now, top: bd.undo.at(-1)} : null;
  for (const p of list) {
    const E = bd.edit?.p === p ? bd.edit : null, auto = E ? E.auto : bdHugs(p) ? Infinity : 0, fs = p.fs;
    set(p);
    const k = p.fs / fs;
    if (!bdIsNote(p)) { const was = {...p}; p.w *= k; bdRepin(p, was); if (E) E.auto *= k; }
    bdTextFit(p, auto * k);
  }
  bdPanels(); bdPaint();
}
async function bdSetFont(font, roll) {
  font = font === BD_FONT0 ? '' : font;
  const list = bdLettered();
  await fontReady(font);   // ширина надписи считается уже новым шрифтом
  bdSetText(list.filter(p => bd.items.includes(p)).filter(p => (p.font || '') !== font), p => { p.font = font; }, roll);
}
const bdFsFor = (p, v) => Math.max(1, Math.min(bdIsNote(p) ? p.w / 4 : 4000, v));   // в стикер должно влезть хоть несколько букв
function bdSetSize(v, roll) {
  bdSetText(bdLettered().filter(p => Math.round(p.fs) !== v && Math.abs(bdFsFor(p, v) - p.fs) > .01), p => { p.fs = bdFsFor(p, v); }, roll);
}
function bdSizeStep(d, roll) {
  bdFsTake();
  const text = bdLettered();
  if (text.length) bdSetSize(Math.max(1, Math.round(Math.max(...text.map(p => p.fs))) + d), roll);
}
// колёсико над полем: шрифт — следующий по списку, размер — на 1, с Shift на 10. Шрифты подключаются не мгновенно, повороты ждут очереди
const bdWh = {n: 0, busy: false};
async function bdFontRoll(d) {
  bdWh.n += d;
  if (bdWh.busy) return;
  bdWh.busy = true;
  try {
    while (bdWh.n) {
      const step = Math.sign(bdWh.n), text = bdLettered(), sel = bd.sel;
      bdWh.n -= step;
      const font = text.length && await fontNext(bdFontEl.value || text[0].font || BD_FONT0, step, text.map(p => p.text).join(''));
      if (!font || bd.sel !== sel) { bdWh.n = 0; break; }   // список кончился или выбрали другое
      await bdSetFont(font, 'font');
    }
  } finally { bdWh.busy = false; }
}
function bdWheel(el, go) {
  let sum = 0, at = 0;
  el.addEventListener('wheel', e => {
    if (e.ctrlKey) return;
    e.preventDefault();
    const d = (e.deltaY || e.deltaX) * (e.deltaMode ? 40 : 1);   // с Shift поворот приходит в deltaX
    if (e.timeStamp - at > 300 || sum * d < 0) sum = 0;
    at = e.timeStamp;
    sum += d;
    if (Math.abs(sum) < 50) return;   // тачпад шлёт мелкие шаги
    const step = Math.sign(sum);
    sum = 0;
    fpClose(); bdSizesShow(false);
    go(step, e.shiftKey);
  }, {passive: false});
}
bdWheel(bdFontEl, d => bdFontRoll(d));
bdWheel(bdFsEl.parentNode, (d, big) => bdSizeStep(-d * (big ? 10 : 1), 'fs'));
// выбрали: фокус обратно в текст, если его правят, иначе клавиши снова у поля
function bdTxtDone() {
  if (bdTxt.contains(document.activeElement)) document.activeElement.blur();
  if (bd.edit) bdTa.focus({preventScroll: true});
}
bdFontEl.addEventListener('change', () => { bdSetFont(bdFontEl.value); bdTxtDone(); });
function bdFsTake() {
  if (!bdFsEl.dataset.dirty) return;
  delete bdFsEl.dataset.dirty;
  const v = Math.round(parseFloat(bdFsEl.value.replace(',', '.')));
  if (v > 0) bdSetSize(v);
  bdPanels();   // не число — в поле вернётся прежнее
}
bdFsEl.addEventListener('focus', () => bdFsEl.select());
bdFsEl.addEventListener('input', () => { bdFsEl.dataset.dirty = 1; });
bdFsEl.addEventListener('blur', bdFsTake);
bdTxt.addEventListener('keydown', e => {
  if (e.isComposing) return;
  const step = e.target === bdFsEl && {ArrowUp: 1, ArrowDown: -1}[e.key];
  if (step) {
    e.preventDefault();
    bdSizeStep(step * (e.shiftKey ? 10 : 1));
    bdFsEl.select();
    return;
  }
  if (e.key !== 'Escape' && e.key !== 'Tab' && !(e.key === 'Enter' && e.target === bdFsEl)) return;
  e.preventDefault(); e.stopPropagation();
  if (e.key === 'Escape') { delete bdFsEl.dataset.dirty; bdPanels(); }
  bdSizesShow(false);
  bdTxtDone();
});
// нажали мимо: набранный размер применяется, пока выбор ещё прежний
document.addEventListener('pointerdown', e => { if (document.activeElement === bdFsEl && e.target !== bdFsEl) bdFsTake(); }, true);
// список размеров у стрелки
const bdSizesEl = $('bdSizes'), bdSizesOn = () => !bdSizesEl.classList.contains('hide');
function bdSizesShow(on) {
  bdSizesEl.classList.toggle('hide', !on);
  $('bdFsMore').setAttribute('aria-expanded', on);
  if (!on) return;
  const now = bdSame(bdLettered().map(p => Math.round(p.fs)));
  bdSizesEl.innerHTML = BD_SIZES.map(v => `<button type="button" data-fs="${v}"${v === now ? ' class="on"' : ''}>${v}</button>`).join('');
  bdPopAt(bdSizesEl, bdFsEl.parentNode.getBoundingClientRect());
  const b = bdSizesEl.querySelector('.on');
  if (b) bdSizesEl.scrollTop = b.offsetTop - (bdSizesEl.clientHeight - b.offsetHeight) / 2;
}
bdSizesEl.addEventListener('mousedown', e => e.preventDefault());   // фокус остаётся в тексте
bdSizesEl.addEventListener('click', e => { const b = e.target.closest('[data-fs]'); if (!b) return; bdSetSize(+b.dataset.fs); bdSizesShow(false); bdTxtDone(); });
document.addEventListener('pointerdown', e => { if (bdSizesOn() && !e.target.closest('#bdSizes,#bdFsMore')) bdSizesShow(false); }, true);
window.addEventListener('resize', () => bdSizesShow(false));

const BD_DO = {
  color: () => bdPalette(bdPalAt === 'bar' ? null : 'bar'), sizes: () => bdSizesShow(!bdSizesOn()),
  crop: () => bdCropStart(), uncrop: () => bdCropWhole(), cropok: () => bdEditEnd(),
  flipH: () => bdFlip('fx'), flipV: () => bdFlip('fy'), gray: () => bdGray(), op: () => bdOpShow(!bdOpOn()),
  turn: () => bdTurnShow(!bdTurnOn()), rotate: () => bdRotate(),
  shape: () => bdKindShow(!bdKindOn()), line: () => bdInkSet('fill', false), fill: () => bdInkSet('fill', true),
  print: () => bdPrnShow(!bdPrnOn()),
  size0: () => bdInkSet('size', 0), size1: () => bdInkSet('size', 1), size2: () => bdInkSet('size', 2),
  group: () => bdGroup(), ungroup: () => bdUngroup(), lock: () => bdLock(),
  dup: () => bdDup(), del: () => bdDelete(),
};
$('bdBar').addEventListener('click', e => {
  const b = e.target.closest('[data-do]');
  if (!b) return;
  if (!/^(color|sizes|uncrop)$/.test(b.dataset.do)) bdEditEnd();
  if (bd.sel.size || bdDrawing()) BD_DO[b.dataset.do](b);
});
$('bdPal').addEventListener('click', e => { const b = e.target.closest('[data-col]'); if (b) { bdSetCol(b.dataset.col); bdPalette(null); } });
$('bdColor').onclick = () => bdPalette(bdPalAt === 'tools' ? null : 'tools');
document.addEventListener('pointerdown', e => { if (bdPalAt && !e.target.closest('#bdPal,#bdColor,[data-do=color]')) bdPalette(null); }, true);
window.addEventListener('resize', () => bdPalette(null));
