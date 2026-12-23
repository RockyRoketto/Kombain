// ---------- вкладка «Доска»: подсказки у кнопок ----------
// Системная подсказка открывается прямо под курсором, и он её закрывает. Поэтому на доске title на время наведения снимаем,
// а текст показываем своей плашкой #bdTip рядом с кнопкой. Ушли с кнопки — title возвращается.
const bdTip = {el: null, text: '', timer: 0, y: 0, last: 0, box: document.createElement('div')};
bdTip.box.id = 'bdTip';
bdTip.box.className = 'bd-tip hide';
bdTip.box.setAttribute('aria-hidden', 'true');   // для чтения с экрана у кнопок есть aria-label
document.body.append(bdTip.box);

function bdTipHide() {
  clearTimeout(bdTip.timer);
  if (!bdTip.box.classList.contains('hide')) bdTip.last = Date.now();
  bdTip.box.classList.add('hide');
}
function bdTipOff() {
  bdTipHide();
  if (bdTip.el && !bdTip.el.hasAttribute('title')) bdTip.el.title = bdTip.text;
  bdTip.el = null;
}
function bdTipTake(el) {
  bdTip.text = el.title;
  el.removeAttribute('title');
}
// Над кнопкой; не влезает под шапкой — ниже кнопки и ниже самого курсора. У строк меню сбоку, чтобы не закрыть соседние (правила clQPlace в color.js)
function bdTipPlace() {
  const {el, box} = bdTip, r = el.getBoundingClientRect(), hero = document.querySelector('.hero');
  const min = (hero ? hero.getBoundingClientRect().bottom : 0) + 6, w = box.offsetWidth, h = box.offsetHeight;
  const m = el.closest('.bd-menu')?.getBoundingClientRect();
  let x = (r.left + r.right - w) / 2, y = r.top - 8 - h;
  if (m && m.right + 8 + w <= innerWidth - 8) { x = m.right + 8; y = Math.max(min, (r.top + r.bottom - h) / 2); }
  else if (y < min) y = Math.max(r.bottom + 8, bdTip.y + 26);
  box.style.left = Math.max(8, Math.min(x, innerWidth - w - 8)) + 'px';
  box.style.top = Math.max(min, Math.min(y, innerHeight - h - 8)) + 'px';
}
function bdTipShow() {
  if (!bdTip.el?.isConnected || !bdTip.text) return;
  bdTip.box.textContent = bdTip.text;
  bdTip.box.classList.remove('hide');
  bdTipPlace();
}
$('boardView').addEventListener('pointerover', e => {
  if (bdTip.el?.contains(e.target)) return;
  bdTipOff();
  const el = e.target.closest('[title]');
  if (!el || !el.title || e.pointerType === 'touch') return;
  bdTip.el = el;
  bdTipTake(el);
  bdTip.timer = setTimeout(bdTipShow, Date.now() - bdTip.last < 400 ? 60 : 450);   // с кнопки на кнопку — почти сразу
});
$('boardView').addEventListener('pointermove', e => {
  bdTip.y = e.clientY;
  if (!bdTip.el?.title) return;
  bdTipTake(bdTip.el);   // пока мышь на кнопке, подпись поменялась (например, доска сохранилась)
  if (!bdTip.box.classList.contains('hide')) bdTipShow();
});
$('boardView').addEventListener('pointerleave', bdTipOff);
for (const k of ['pointerdown', 'keydown', 'wheel']) document.addEventListener(k, bdTipHide, {capture: true, passive: true});
window.addEventListener('blur', bdTipOff);
