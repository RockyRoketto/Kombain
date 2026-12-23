// ---------- вкладка «Доска»: плашка действий над выбранным и выбор цвета ----------
const BD_ICO = {
  look: '<path d="M4 9V4h5M20 15v5h-5M4 4l6 6M20 20l-6-6"/>',
  tidy: '<rect x="3.5" y="5" width="7" height="6" rx="1.5"/><rect x="13.5" y="5" width="7" height="6" rx="1.5"/><rect x="3.5" y="14" width="10" height="6" rx="1.5"/><rect x="16.5" y="14" width="4" height="6" rx="1.5"/>',
  wrap: '<path d="M4 8V5h6v3M4 8h16v11H4z"/>',
  dup: '<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2.5"/><path d="M15.5 5.500A1.500 1.500 0 0 0 14 4H6.500A2.500 2.500 0 0 0 4 6.500V14a1.500 1.500 0 0 0 1.500 1.500"/>',
  del: '<path d="M5 7h14M10 7V4.500h4V7M7 7l.8 12.500h8.400L17 7"/>',
  more: '<path d="M6 12h.01M12 12h.01M18 12h.01" stroke-width="3"/>',
};
const BD_SIZES = [10, 12, 14, 16, 20, 24, 32, 40, 48, 64, 80, 96, 128, 160, 200, 256, 320, 400, 512];
const bdLettered = () => bdPicked().filter(p => p.kind === 'text' || p.kind === 'note');
const bdTinted = () => bdPicked().filter(p => !bdIsImg(p));
const bdSame = l => l.length && l.every(v => v === l[0]) ? l[0] : null;
const bdSwatch = (key, ink) => `<i class="bd-sw${ink ? '' : ' sq'}" style="background:${bdCol(key, ink)}"></i>`;

// содержимое плашки; одно и то же второй раз не собираем
let bdBarWas = '', bdBarW = 0, bdBarH = 0;
function bdBarFill() {
  const el = $('bdBar'), list = bdPicked(), tint = bdTinted(), text = bdLettered();
  const col = tint.length ? bdSame(tint.map(bdColKey)) : null, fs = text.length ? bdSame(text.map(p => Math.round(p.fs))) : null;
  const btn = (k, title, in_) => `<button type="button" data-do="${k}" title="${esc(title)}" aria-label="${esc(title)}">${in_ || `<svg viewBox="0 0 24 24">${BD_ICO[k]}</svg>`}</button>`;
  const parts = [
    (tint.length ? btn('color', t('bd.colT'), col === null ? '<i class="bd-sw mix"></i>' : bdSwatch(col, !tint.some(bdIsNote))) : '')
      + (text.length ? btn('less', t('bd.less'), '<b class="bd-a1">A</b>') + `<span class="bd-fs">${fs ?? '…'}</span>` + btn('bigger', t('bd.bigger'), '<b class="bd-a2">A</b>') : ''),
    (list.length === 1 && bdIsImg(list[0]) ? btn('look', t('bd.look')) : '')
      + (bd.sel.size > 1 || list.some(bdIsSec) && bdTidyList().length > 1 ? btn('tidy', t('bd.tidy')) : '')
      + (bd.sel.size > 1 ? btn('wrap', t('bd.wrap')) : ''),
    btn('dup', t('bd.dup') + ' (Ctrl+D)') + btn('del', t('kh.del') + ' (Delete)') + btn('more', t('bd.more')),
  ];
  const s = parts.filter(Boolean).join('<hr>');
  if (s === bdBarWas) return;
  el.innerHTML = bdBarWas = s;
  bdBarW = 0;
}
// Плашка над выбранным (правила clQPlace в color.js): выше — низ верхних панелей, ниже — панель инструментов, по бокам — края окна.
// Не влезла ни сверху, ни снизу — ложится на сам предмет у верхнего края.
function bdBarPlace() {
  const el = $('bdBar'), show = bd.sel.size && bd.tool === 'select' && (!bd.act || bd.act.k === 'pan') && !bdHomeOn();
  let out = !show;
  if (show) {
    const list = bdPicked(), b = bdBox(list), r = bdv.cv.getBoundingClientRect();
    const x0 = r.left + (b.x0 - bdv.x) * bdv.z, x1 = r.left + (b.x1 - bdv.x) * bdv.z, y0 = r.top + (b.y0 - bdv.y) * bdv.z, y1 = r.top + (b.y1 - bdv.y) * bdv.z;
    out = x1 < r.left || x0 > r.right || y1 < r.top || y0 > r.bottom;
    if (!out) {
      el.classList.remove('hide');
      if (!bdBarW) { bdBarW = el.offsetWidth; bdBarH = el.offsetHeight; }
      const min = r.top + 64, max = r.bottom - 84, up = y0 - (list.some(bdIsSec) ? BD_PILL.up : 0) - 12 - bdBarH, dn = y1 + (list.length === 1 && bdIsImg(list[0]) ? 38 : 12);
      const y = up >= min ? Math.min(up, max - bdBarH) : dn >= min && dn + bdBarH <= max ? dn : min;
      const x = Math.max(8, Math.min((x0 + x1 - bdBarW) / 2, innerWidth - bdBarW - 8));
      el.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`;
    }
  }
  if (out) { el.classList.add('hide'); if (bdPalAt === 'bar') bdPalette(null); }
}

// ----- цвет: одна палитра у плашки и у нижней панели -----
let bdPalAt = null;   // 'bar' или 'tools' — у чего открыта
function bdPalette(at) {
  const el = $('bdPal');
  bdPalAt = at;
  el.classList.toggle('hide', !at);
  $('bdColor').setAttribute('aria-expanded', at === 'tools');
  if (!at) return;
  const tint = bdTinted(), ink = tint.length > 0 && !tint.some(bdIsNote), now = tint.length ? bdSame(tint.map(bdColKey)) : bd.col;
  const keys = [...(tint.length && tint.every(p => p.kind === 'text') ? [''] : []), ...Object.keys(BD_COLS)];
  el.innerHTML = keys.map(k => { const n = esc(t(`bd.col.${k || 'none'}`)); return `<button type="button" data-col="${k}" class="${k === now ? 'on' : ''}" title="${n}" aria-label="${n}">${bdSwatch(k, ink)}</button>`; }).join('');
  const r = (at === 'bar' ? $('bdBar').querySelector('[data-do=color]') : $('bdColor')).getBoundingClientRect();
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
  const list = bdTinted();
  if (list.some(p => bdColKey(p) !== key)) {
    bdMark();
    for (const p of list) p.col = key === BD_DEF[p.kind] ? '' : key;
  }
  if (key && (!list.length || list.some(bdIsNote))) bd.col = key;   // следующий стикер такой же
  bdPanels(); bdPaint();
}
// буквы на ступень крупнее или мельче
function bdSetSize(up) {
  const list = bdLettered().map(p => {
    const v = up ? BD_SIZES.find(s => s > p.fs + .5) ?? p.fs * 1.25 : BD_SIZES.findLast(s => s < p.fs - .5) ?? p.fs * .8;
    return [p, Math.max(1, Math.min(bdIsNote(p) ? p.w / 4 : 4000, v))];
  }).filter(([p, v]) => up ? v > p.fs : v < p.fs);
  if (bd.act || !list.length) return;
  bdMark();
  for (const [p, v] of list) {
    const k = v / p.fs, E = bd.edit?.p === p ? bd.edit : null;
    p.fs = v;
    if (!bdIsNote(p)) { p.w *= k; if (E) E.auto *= k; }
    bdTextFit(p);
  }
  bdPanels(); bdPaint();
}

const BD_DO = {
  color: () => bdPalette(bdPalAt === 'bar' ? null : 'bar'), less: () => bdSetSize(false), bigger: () => bdSetSize(true),
  look: () => bdLook(bdPicked()[0]), tidy: () => bdTidy(), wrap: () => bdWrap(), dup: () => bdDup(), del: () => bdDelete(),
  more: b => { const r = b.getBoundingClientRect(); bdCtx(r.left, r.bottom + 6, bdPicked()[0]); },
};
$('bdBar').addEventListener('click', e => {
  const b = e.target.closest('[data-do]');
  if (!b) return;
  if (!/^(color|less|bigger)$/.test(b.dataset.do)) bdEditEnd();
  if (bd.sel.size) BD_DO[b.dataset.do](b);
});
$('bdPal').addEventListener('click', e => { const b = e.target.closest('[data-col]'); if (b) { bdSetCol(b.dataset.col); bdPalette(null); } });
$('bdColor').onclick = () => bdPalette(bdPalAt === 'tools' ? null : 'tools');
document.addEventListener('pointerdown', e => { if (bdPalAt && !e.target.closest('#bdPal,#bdColor,[data-do=color]')) bdPalette(null); }, true);
window.addEventListener('resize', () => bdPalette(null));
