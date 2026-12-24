// ---------- вкладка «Доска»: презентация ----------
// Слайд — это раздел. Порядок — по полю ord раздела (его задают в списке #bdSlides), без него по чтению: ряды сверху вниз, в ряду слева направо.
// Во время показа камеру ведёт этот файл, мышь и клавиши поля не работают; прежнее место камеры возвращается на выходе.
const BD_FLIP = 420;                // сколько листается слайд, мс
const BD_SHOW_PAD = .05;            // поля вокруг слайда, доля окна
const bdCalm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function bdSlides() {
  const secs = bd.items.filter(bdIsSec).sort((a, b) => a.y - b.y || a.x - b.x), rows = [];
  for (const s of secs) {
    const row = rows.at(-1);
    if (row && s.y < row[0].y + row[0].h / 2) row.push(s); else rows.push([s]);
  }
  const read = rows.flatMap(r => r.sort((a, b) => a.x - b.x));
  return read.map((s, i) => [s, i]).sort((a, b) => (a[0].ord || 1e9) - (b[0].ord || 1e9) || a[1] - b[1]).map(x => x[0]);   // новые разделы — в конец
}

// ----- камера показа: середина (cx, cy) и масштаб z. Между слайдами она не едет, а переставляется: листаются готовые кадры -----
function bdShowCam(s) {
  const z = Math.min(BD_ZMAX, Math.max(BD_ZMIN, Math.min(bdv.W / s.w, bdv.H / s.h) * (1 - BD_SHOW_PAD * 2)));
  return {cx: s.x + s.w / 2, cy: s.y + s.h / 2, z, x: s.x, y: s.y, w: s.w, h: s.h};
}
function bdShowPut(c) {
  bds.cam = c;
  bdv.z = c.z; bdv.x = c.cx - bdv.W / 2 / c.z; bdv.y = c.cy - bdv.H / 2 / c.z;
}
// прежний слайд — снимок холста поверх — уезжает, новый въезжает следом; dir: 1 — вперёд, -1 — назад
function bdShowFlipOff() {
  if (!bds.flip) return;
  for (const a of bds.flip.anims) a.cancel();
  bds.flip.old.remove();
  bds.flip = null;
}
function bdShowFlip(dir, draw) {
  bdShowFlipOff();
  const old = document.createElement('canvas');
  old.width = bdv.cv.width; old.height = bdv.cv.height; old.style.pointerEvents = 'none';
  old.getContext('2d').drawImage(bdv.cv, 0, 0);
  draw();
  bdv.cv.after(old);
  const run = (el, from, to) => el.animate([{transform: `translateX(${from}%)`}, {transform: `translateX(${to}%)`}], {duration: BD_FLIP, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'both'});
  const flip = bds.flip = {old, anims: [run(old, 0, -100 * dir), run(bdv.cv, 100 * dir, 0)]};
  flip.anims[1].onfinish = () => { if (bds.flip === flip) bdShowFlipOff(); };
}
// всё вокруг слайда закрыто фоном: соседние слайды не отвлекают
function bdShowMask(cx) {
  const c = bds.cam;
  if (!c) return;
  cx.save();
  cx.setTransform(1, 0, 0, 1, 0, 0);
  const k = bdv.z * bdv.D, x = (c.x - bdv.x) * k, y = (c.y - bdv.y) * k;
  cx.beginPath();
  cx.rect(0, 0, bdv.cv.width, bdv.cv.height);
  cx.roundRect(x, y, c.w * k, c.h * k, Math.min(14, c.w / 6, c.h / 6) * k);
  cx.fillStyle = bdv.col.bg;
  cx.fill('evenodd');
  cx.restore();
}

function bdShowGo(i, jump) {
  const list = bds.list, was = bds.i;
  bds.i = Math.max(0, Math.min(list.length - 1, i));
  const b = bdShowCam(list[bds.i]);
  if (jump || bdCalm() || !bds.cam) { bdShowFlipOff(); bdShowPut(b); }
  else if (bds.i !== was) bdShowFlip(Math.sign(bds.i - was), () => { bdShowPut(b); bdDraw(); });   // новый кадр рисуем сразу: въезжает уже он
  $('bdShowN').textContent = `${bds.i + 1} / ${list.length}`;
  $('bdShowT').textContent = list[bds.i].text || '';
  $('bdShowPrev').disabled = !bds.i;
  $('bdShowNext').disabled = bds.i === list.length - 1;
  bdPaint();
}
// окно поменяло размер (вошли в полный экран): тот же слайд под новый размер
function bdShowResized() { if (bds.on) bdShowGo(bds.i, true); }

// панель управления и курсор видны, пока шевелят мышью
function bdShowWake() {
  const el = $('bdShow');
  el.classList.remove('idle');
  clearTimeout(bds.idle);
  bds.idle = setTimeout(() => { if (!el.querySelector('.bd-show-bar:hover')) el.classList.add('idle'); }, 2200);
}

function bdShowStart(from) {
  if (bds.on || bdHomeOn() || !bdf.open) return;
  bdSlidesOff();
  bdActCancel(); if (bd.crop) bdCropEnd(); bdTool('select'); bdMenu(false); bdFindClose(); bdAlignMenu(null); bdPensShow(false); bdStpShow(false);
  const list = bdSlides();
  if (!list.length) { say('warn', t('bd.noSecT'), t('bd.noSecD')); return; }
  const picked = from ?? list.findIndex(s => bd.sel.has(s.id));
  Object.assign(bds, {on: true, list, i: 0, cam: null, flip: null, was: {x: bdv.x, y: bdv.y, z: bdv.z, W: bdv.W, H: bdv.H}});
  document.activeElement?.blur();
  $('boardView').classList.add('show');
  document.body.classList.add('bd-showing');
  bdResize();
  bdShowGo(Math.max(0, picked), true);
  bdShowWake();
  api('window-full', {on: true}).then(r => { if (bds.on && !r.ok) document.documentElement.requestFullscreen?.().catch(() => {}); });
}
function bdShowStop() {
  if (!bds.on) return;
  bds.on = false; bds.list = []; bdShowFlipOff();
  clearTimeout(bds.idle);
  $('boardView').classList.remove('show');
  document.body.classList.remove('bd-showing');
  api('window-full', {on: false});
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  const w = bds.was;
  bdResize();
  bdv.z = w.z; bdv.x = w.x + w.W / 2 / w.z - bdv.W / 2 / w.z; bdv.y = w.y + w.H / 2 / w.z - bdv.H / 2 / w.z;
  bdZoomText(); bdPanels(); bdPaint();
}

const BD_SHOW_KEYS = {
  ArrowRight: 1, ArrowDown: 1, PageDown: 1, Space: 1, Enter: 1, NumpadEnter: 1,
  ArrowLeft: -1, ArrowUp: -1, PageUp: -1, Backspace: -1,
};
// раньше всех остальных: пока идёт показ, клавиши программы не работают
window.addEventListener('keydown', e => {
  if (!bds.on || document.querySelector('.modal:not(.hide)')) return;
  e.stopImmediatePropagation();
  e.preventDefault();
  if (e.key === 'Escape' || e.code === 'F5') { if (!e.repeat) bdShowStop(); }
  else if (e.code === 'Home') bdShowGo(0);
  else if (e.code === 'End') bdShowGo(bds.list.length - 1);
  else if (BD_SHOW_KEYS[e.code] && !e.ctrlKey && !e.altKey) bdShowGo(bds.i + BD_SHOW_KEYS[e.code]);
}, true);
window.addEventListener('paste', e => { if (bds.on) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) bdShowStop(); });   // в браузере Esc снимает полный экран сам

{
  const el = $('bdShow');
  el.addEventListener('pointermove', bdShowWake);
  el.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (b) { if (b.id === 'bdShowX') bdShowStop(); else bdShowGo(bds.i + (b.id === 'bdShowPrev' ? -1 : 1)); return; }
    if (!e.target.closest('.bd-show-bar')) bdShowGo(bds.i + 1);
  });
  el.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); bdShowGo(bds.i - 1); });
  let turned = 0;
  el.addEventListener('wheel', e => {
    e.preventDefault();
    if (performance.now() - turned < 350 || Math.abs(e.deltaY) < 4) return;
    turned = performance.now();
    bdShowGo(bds.i + Math.sign(e.deltaY));
  }, {passive: false});
}

// ----- список слайдов под кнопкой показа -----
const bdSlidesOn = () => !$('bdSlides').classList.contains('hide');
function bdSlidesOff() {
  if (!bdSlidesOn()) return;
  $('bdSlides').classList.add('hide');
  $('bdPlay').setAttribute('aria-expanded', 'false');
  bds.hover = 0; bdPaint();
}
// пока список открыт, на самой доске видно, что стало слайдами: рамка и номер на каждом разделе
function bdSlidesMarks(cx) {
  const u = 1 / bdv.z;
  cx.save();
  cx.font = `600 ${14 * u}px "Segoe UI"`; cx.textAlign = 'center'; cx.textBaseline = 'middle';
  bdSlides().forEach((s, i) => {
    const on = s.id === bds.hover;
    cx.strokeStyle = bdv.col.sel; cx.lineWidth = (on ? 4 : 1.5) * u;
    cx.setLineDash(on ? [] : [7 * u, 5 * u]);
    cx.beginPath(); cx.roundRect(s.x, s.y, s.w, s.h, Math.min(14, s.w / 6, s.h / 6)); cx.stroke();
    cx.setLineDash([]);
    const x = s.x + 22 * u, y = s.y + 22 * u;
    cx.fillStyle = bdv.col.sel; cx.beginPath(); cx.arc(x, y, (on ? 16 : 13) * u, 0, 7); cx.fill();
    cx.fillStyle = '#1d1a15'; cx.fillText(i + 1, x, y + u);
  });
  cx.restore();
}
// «новый слайд»: выбранное оборачивается разделом, без выбора раздел рисуют мышью
const bdSlideWraps = () => bd.items.some(p => bd.sel.has(p.id) && !bdIsSec(p));
// под кнопкой, не выше низа шапки и не ниже края окна (правила clQPlace в color.js)
function bdSlidesPlace() {
  const m = $('bdSlides'), r = $('bdPlay').getBoundingClientRect(), hero = document.querySelector('.hero'), minTop = (hero ? hero.getBoundingClientRect().bottom : 0) + 8;
  m.style.maxHeight = '';
  const top = Math.max(minTop, r.bottom + 10);
  m.style.top = top + 'px';
  m.style.left = Math.max(8, Math.min(innerWidth - m.offsetWidth - 8, r.right - m.offsetWidth)) + 'px';
  m.style.maxHeight = Math.max(120, innerHeight - top - 8) + 'px';
}
function bdSlidesFill() {
  if (!bdSlidesOn()) return;
  const list = bdSlides();
  $('bdSlidesList').innerHTML = list.map((s, i) => `<li data-id="${s.id}"><i>${i + 1}</i><b style="background:${bdCol(bdColKey(s))}"></b><span>${esc(s.text || t('bd.secName'))}</span></li>`).join('');
  $('bdSlidesGo').disabled = !list.length;
  $('bdSlidesAdd').textContent = t(bdSlideWraps() ? 'bd.slideWrap' : 'bd.slideDraw');
  $('bdSlidesHint').textContent = list.length ? t('bd.slidesHint') : t('bd.noSecD');
  bdSlidesPlace();
}
function bdSlidesToggle() {
  if (bdSlidesOn()) { bdSlidesOff(); return; }
  bdActCancel(); bdMenu(false); bdFindClose(); bdAlignMenu(null); bdPensShow(false); bdStpShow(false);
  $('bdSlides').classList.remove('hide');
  $('bdPlay').setAttribute('aria-expanded', 'true');
  bdSlidesFill();
  bdPaint();
}
// новый порядок: номер каждому разделу, это правка доски — отменяется и сохраняется
function bdSlidesOrder(ids) {
  const now = bdSlides().map(s => s.id);
  if (ids.length !== now.length || ids.every((id, i) => id === now[i])) return;
  bdMark();
  for (const p of bd.items) if (bdIsSec(p)) p.ord = ids.indexOf(p.id) + 1;
  bdChanged();
}
$('bdPlay').onclick = bdSlidesToggle;
$('bdSlidesGo').onclick = () => bdShowStart();
$('bdSlidesAdd').onclick = () => {
  if (bdSlideWraps()) bdWrap(); else { bdSlidesOff(); bdTool('sec'); }
};
{
  const ul = $('bdSlidesList');
  let held = null;
  ul.addEventListener('pointerdown', e => {
    const li = e.target.closest('li');
    if (!li || e.button) return;
    e.preventDefault();
    held = {li, y: e.clientY, moved: false};
    ul.setPointerCapture(e.pointerId);
  });
  ul.addEventListener('pointermove', e => {
    if (!held || !held.moved && Math.abs(e.clientY - held.y) < 4) return;
    held.moved = true;
    held.li.classList.add('held');
    const next = [...ul.children].find(c => c !== held.li && e.clientY < c.getBoundingClientRect().top + c.offsetHeight / 2);
    if (next !== held.li.nextElementSibling) ul.insertBefore(held.li, next || null);
  });
  ul.addEventListener('pointerup', () => {
    const h = held;
    held = null;
    if (!h) return;
    if (!h.moved) { bdShowStart([...ul.children].indexOf(h.li)); return; }   // щелчок — показать с этого слайда
    h.li.classList.remove('held');
    bdSlidesOrder([...ul.children].map(c => +c.dataset.id));
    bdSlidesFill();
  });
  const point = id => { if (bds.hover !== id) { bds.hover = id; bdPaint(); } };
  ul.addEventListener('pointerover', e => point(+e.target.closest('li')?.dataset.id || 0));
  ul.addEventListener('pointerleave', () => point(0));
  ul.addEventListener('pointercancel', () => { held = null; bdSlidesFill(); });
}
document.addEventListener('pointerdown', e => { if (bdSlidesOn() && !e.target.closest('#bdSlides,#bdPlay')) bdSlidesOff(); }, true);
window.addEventListener('resize', () => { if (bdSlidesOn()) bdSlidesPlace(); });
