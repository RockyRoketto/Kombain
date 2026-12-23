// ---------- вкладка «Доска»: выравнивание, пипетка, чёрно-белый вид и поиск ----------

// ----- выравнивание: блоками, как «Разложить» (группа и раздел с содержимым едут целиком). Стрелки и закреплённое не двигаются -----
const bdAlignList = () => bd.sel.size > 1 ? bdTidyList() : [];
const BD_ALIGN = {   // значки: линия, к которой ровняют, и два бруска
  l: '<path d="M4 3.500v17M7.500 6.500h12v4h-12zM7.500 13.500h7v4h-7z"/>',
  c: '<path d="M12 3.500v3M12 10.500v3M12 17.500v3M5 6.500h14v4H5zM8 13.500h8v4H8z"/>',
  r: '<path d="M20 3.500v17M4.500 6.500h12v4h-12zM9.500 13.500h7v4h-7z"/>',
  dh: '<path d="M4 3.500v17M20 3.500v17M9.500 7.500h5v9h-5z"/>',
  t: '<path d="M3.500 4h17M6.500 7.500h4v12h-4zM13.500 7.500h4v7h-4z"/>',
  m: '<path d="M3.500 12h3M10.500 12h3M17.500 12h3M6.500 5h4v14h-4zM13.500 8h4v8h-4z"/>',
  b: '<path d="M3.500 20h17M6.500 4.500h4v12h-4zM13.500 9.500h4v7h-4z"/>',
  dv: '<path d="M3.500 4h17M3.500 20h17M7.500 9.500h9v5h-9z"/>',
};
function bdAlign(k) {
  const list = bdAlignList(), dist = k === 'dh' || k === 'dv';
  if (bd.act || list.length < (dist ? 3 : 2)) return;
  const snap = bdSnap(), all = list.map(l => bdBlock(l)), b = bdBox(list.flat());
  if (dist) {   // равные промежутки между крайними; не помещаются — равный нахлёст
    const [at, size, lo, hi] = k === 'dh' ? ['x', 'w', b.x0, b.x1] : ['y', 'h', b.y0, b.y1];
    const gap = (hi - lo - all.reduce((s, u) => s + u[size], 0)) / (all.length - 1);
    let v = lo;
    for (const u of all.slice().sort((p, q) => p[at] + p[size] / 2 - q[at] - q[size] / 2)) { u[at] = v; v += u[size] + gap; }
  } else for (const u of all) {
    if (k === 'l') u.x = b.x0;
    else if (k === 'c') u.x = (b.x0 + b.x1 - u.w) / 2;
    else if (k === 'r') u.x = b.x1 - u.w;
    else if (k === 't') u.y = b.y0;
    else if (k === 'm') u.y = (b.y0 + b.y1 - u.h) / 2;
    else u.y = b.y1 - u.h;
  }
  bdBlocksMove(all);
  const was = new Map(snap.items.map(p => [p.id, p]));
  if (bd.items.every(p => bdEq(p.x, was.get(p.id).x) && bdEq(p.y, was.get(p.id).y))) { bdRestore(snap); return; }
  bdMark(snap);
  bdSort();
  bdChanged();
}
// Панелька у значка справа вверху: восемь способов ровнять (от двух выбранных) и «Разложить» (без выбора — всю доску).
// Остаётся открытой, пока её не закроют: выбирай другие предметы и ровняй дальше
let bdAlWant = false, bdAlWas = '';
const bdAlOn = () => !$('bdAlign').classList.contains('hide');
function bdAlignMenu(on) { bdAlWant = !!on; bdAlignSync(); }
function bdAlignSync() {
  const el = $('bdAlign'), b = $('bdAlignBtn'), n = bdAlignList().length, any = bdTidyList().length > 1, on = bdAlWant && bdf.open && !bdHomeOn();
  b.disabled = !any && !on;
  b.classList.toggle('on', on);
  b.setAttribute('aria-expanded', on);
  el.classList.toggle('hide', !on);
  if (!on) return;
  const s = Object.keys(BD_ALIGN).map(k => { const name = esc(t(`bd.al.${k}`)); return `<button type="button" data-al="${k}"${n < (k[0] === 'd' ? 3 : 2) ? ' disabled' : ''} title="${name}" aria-label="${name}"><svg viewBox="0 0 24 24">${BD_ALIGN[k]}</svg></button>`; }).join('')
    + `<button type="button" id="bdTidy"${any ? '' : ' disabled'} title="${esc(t('bd.tidyT'))}"><svg viewBox="0 0 24 24">${BD_ICO.tidy}</svg><span>${esc(t('bd.tidy'))}</span></button>`;
  if (s !== bdAlWas) el.innerHTML = bdAlWas = s;
  bdPopAt(el, b.getBoundingClientRect());
}
$('bdAlignBtn').onclick = () => bdAlignMenu(!bdAlOn());
$('bdAlign').addEventListener('click', e => { const b = e.target.closest('button'); if (b) b.dataset.al ? bdAlign(b.dataset.al) : bdTidy(); });
window.addEventListener('resize', bdAlignSync);

// ----- пипетка: цвет берётся с холста, то есть как его видно (с прозрачностью и ч/б картинки, но без «ч/б всей доски») -----
const bdPx = new OffscreenCanvas(1, 1).getContext('2d', {willReadFrequently: true});
function bdColorAt(px, py) {
  bdPx.drawImage(bdv.cv, Math.floor(px * bdv.D), Math.floor(py * bdv.D), 1, 1, 0, 0, 1, 1);
  return '#' + [...bdPx.getImageData(0, 0, 1, 1).data.slice(0, 3)].map(v => v.toString(16).padStart(2, '0')).join('').toUpperCase();
}
// подпись у курсора; px < 0 — убрать
function bdPickShow(px, py) {
  const el = $('bdDrop');
  el.classList.toggle('hide', px < 0);
  if (px < 0) return;
  const hex = bdColorAt(px, py);
  el.firstElementChild.style.background = hex;
  el.lastElementChild.textContent = hex;
  const x = px + 18 + el.offsetWidth > bdv.W ? px - 18 - el.offsetWidth : px + 18, y = py + 18 + el.offsetHeight > bdv.H ? py - 18 - el.offsetHeight : py + 18;
  el.style.transform = `translate(${x}px,${y}px)`;
}
// образец на доску: картинка с квадратом цвета и его кодом, как палитра из «Цвета»
async function bdSwatchPut(hex) {
  const c = new OffscreenCanvas(320, 400), g = c.getContext('2d');
  g.fillStyle = hex; g.fillRect(0, 0, 320, 320);
  g.fillStyle = '#17171a'; g.fillRect(0, 320, 320, 80);
  g.fillStyle = '#e8e6e1'; g.font = '600 38px "Segoe UI"'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(hex, 160, 361);
  const file = new File([await c.convertToBlob({type: 'image/png'})], `color-${hex.slice(1)}.png`, {type: 'image/png'});
  await bdDropFiles([{plain: file}]);
}
// щелчок копирует код, Shift + щелчок ещё и кладёт образец
async function bdPickColor(px, py, put) {
  const hex = bdColorAt(px, py);
  if (put) bdSwatchPut(hex);   // образец не зависит от того, дался ли буфер обмена
  try { await navigator.clipboard.writeText(hex); } catch (e) { say('warn', t('warn.title'), t('cl.copyFail')); return; }
  toast({id: 'bdpick', type: 'ok', title: t('cl.copied', {v: hex}), ttl: 4000, actions: put ? [] : [{t: t('bd.swatch'), fn: () => bdSwatchPut(hex)}]});
}
bdv.cv.addEventListener('pointerleave', () => bdPickShow(-1));

// ----- чёрно-белый вид всей доски: проверить тон и контраст. Только на экране, предметы не меняются и это не запоминается -----
function bdMono() {
  const on = $('boardView').classList.toggle('mono');
  $('bdMono').classList.toggle('on', on);
  $('bdMono').setAttribute('aria-pressed', on);
}
$('bdMono').onclick = bdMono;

// ----- поиск по тексту стикеров, надписей и названиям разделов -----
let bdFound = [], bdFoundAt = 0;
const bdFindOn = () => !$('bdFind').classList.contains('hide');
const bdFindNorm = s => s.toLowerCase().replaceAll('\u0451', '\u0435');
function bdFindOpen() {
  if (bdHomeOn() || !bdf.open) return;
  bdEditEnd();
  $('bdFind').classList.remove('hide');
  const el = $('bdFindIn');
  el.focus(); el.select();
  bdFindRun();
}
function bdFindClose() {
  if (!bdFindOn()) return;
  $('bdFind').classList.add('hide');
  $('bdFindIn').blur();
}
// заново после каждой буквы: сверху вниз, слева направо
function bdFindRun() {
  const q = bdFindNorm($('bdFindIn').value.trim());
  bdFound = q ? bd.items.filter(p => p.text && bdFindNorm(p.text).includes(q)).sort((a, b) => a.y - b.y || a.x - b.x).map(p => p.id) : [];
  bdFoundAt = 0;
  bdFindShow();
}
function bdFindShow() {
  const q = $('bdFindIn').value.trim();
  $('bdFindN').textContent = !q ? '' : bdFound.length ? `${bdFoundAt + 1}/${bdFound.length}` : t('bd.findNone');
  $('bdFindPrev').disabled = $('bdFindNext').disabled = bdFound.length < 2;
  const p = bd.items.find(p => p.id === bdFound[bdFoundAt]);
  if (!p || bd.act) return;
  if (bd.tool !== 'select') bdTool('select');
  bdSelect([p.id], true);
  bdFit([p], Math.max(1, bdv.z));   // показать по середине; мелкий масштаб приближаем
}
function bdFindStep(d) {
  bdFound = bdFound.filter(id => bd.items.some(p => p.id === id));
  if (!bdFound.length) { bdFindRun(); return; }
  bdFoundAt = (bdFoundAt + d + bdFound.length) % bdFound.length;
  bdFindShow();
}
$('bdFindBtn').onclick = () => bdFindOn() ? bdFindClose() : bdFindOpen();
$('bdFindIn').addEventListener('input', bdFindRun);
$('bdFindPrev').onclick = () => bdFindStep(-1);
$('bdFindNext').onclick = () => bdFindStep(1);
$('bdFindX').onclick = bdFindClose;
$('bdFind').addEventListener('keydown', e => {
  if (e.key === 'Escape') bdFindClose();
  else if (e.key === 'Enter' && e.target === $('bdFindIn')) bdFindStep(e.shiftKey ? -1 : 1);
  else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyF') $('bdFindIn').select();
  else return;
  e.preventDefault(); e.stopPropagation();
});
