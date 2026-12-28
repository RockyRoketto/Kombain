// ---------- курсор во время жеста мышью ----------
// Правило для всей программы: какой курсор был при наведении, такой и остаётся, пока не отпустили кнопку мыши («рука»
// сжимается), даже если мышь ушла с ручки; отпустили — сразу тот, что нужен под мышью. Отдельным жестам делать ничего не надо.
// Захват мыши (setPointerCapture) сам курсор не держит: он берётся у захватившего блока, например у всего таймлайна.
// Начался другой жест, чем показывало наведение (рамка выбора по плиткам), — жест сам зовёт curHold('crosshair').
const curS = {id: null, el: null, was: '', done: false};
const curMouse = {x: 0, y: 0, id: 1, seen: false, shift: false, alt: false, ctrl: false, meta: false};
const curRoot = document.documentElement;
// курсор элемента; «auto» — над полем и выделяемым текстом буква I, над остальным стрелка
function curOf(el) {
  const s = getComputedStyle(el);
  if (s.cursor !== 'auto') return s.cursor;
  return el.matches('textarea,input:not([type=range],[type=checkbox],[type=radio],[type=color],[type=button]),[contenteditable]') || s.userSelect === 'text' ? 'text' : 'default';
}
function curSet(css) {
  curRoot.style.setProperty('--cur-hold', css === 'grab' ? 'grabbing' : css);
  curRoot.classList.add('cur-hold');
}
function curHold(css) {
  if (curS.id === null) return;
  curS.done = true;
  curSet(css);
}
// Курсор наведения держится уже с pointerdown: ждать обработчиков нельзя, захват мыши успевает показать курсор захватившего
// блока (вспышка на пару кадров). Здесь, после них, один раз уточняем: они могли сменить курсор ручки. Ручку перерисовали — прежний
function curStart() {
  if (curS.id === null || curS.done) return;
  let now = 'default';
  if (curS.el.isConnected) {
    curRoot.classList.remove('cur-hold');   // иначе прочитаем удержанный
    now = curOf(curS.el);
  }
  curHold(now === 'default' ? curS.was : now);
  getComputedStyle(curRoot).cursor;   // пересчитать стиль сразу: без этого на кадр показывается стрелка
}
function curEnd() {
  if (curS.id === null) return;
  curS.id = curS.el = null;
  curRoot.classList.remove('cur-hold');
  curAsk();
}
// Мышь стоит, а под ней всё сменилось (отпустили кнопку, нажали Alt): те, кто решает курсор по движению, решают заново
function curAsk() {
  if (!curMouse.seen || curS.id !== null) return;
  const m = curMouse, el = document.elementFromPoint(m.x, m.y);
  if (el) el.dispatchEvent(new PointerEvent('pointermove', {bubbles: true, cancelable: true, composed: true, pointerId: m.id, pointerType: 'mouse', isPrimary: true,
    button: -1, buttons: 0, clientX: m.x, clientY: m.y, shiftKey: m.shift, altKey: m.alt, ctrlKey: m.ctrl, metaKey: m.meta}));
}
const curKeys = e => Object.assign(curMouse, {shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey, meta: e.metaKey});
// нажатие на полосу прокрутки: отпускание с неё не приходит
const curBar = e => { const b = e.target; return b.clientWidth > 0 && (b.scrollHeight > b.clientHeight && e.offsetX >= b.clientWidth || b.scrollWidth > b.clientWidth && e.offsetY >= b.clientHeight); };
addEventListener('pointerdown', e => {
  if (e.pointerType !== 'mouse' || e.button > 1 || curS.id !== null || !(e.target instanceof Element) || curBar(e)) return;
  Object.assign(curS, {id: e.pointerId, el: e.target, was: curOf(e.target), done: false});
  curSet(curS.was);
  setTimeout(curStart);
}, true);
addEventListener('pointermove', e => {
  if (e.pointerType !== 'mouse' || !e.isTrusted) return;
  Object.assign(curMouse, {x: e.clientX, y: e.clientY, id: e.pointerId, seen: true});
  curKeys(e);
  if (curS.id === null) return;
  if (!e.buttons) curEnd(); else curStart();   // кнопку отпустили там, откуда событие не дошло
}, true);
for (const type of ['pointerup', 'pointercancel']) addEventListener(type, e => {
  if (e.pointerId !== curS.id) return;
  curKeys(e);
  setTimeout(curEnd);   // сначала жест закончит своё
}, true);
document.addEventListener('mouseleave', () => { if (curS.id === null) curMouse.seen = false; });
for (const type of ['keydown', 'keyup']) addEventListener(type, e => {
  if (e.repeat || !['Shift', 'Alt', 'Control', 'Meta'].includes(e.key)) return;
  curKeys(e);
  setTimeout(curAsk);
}, true);
