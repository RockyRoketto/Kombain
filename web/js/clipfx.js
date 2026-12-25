// ---------- клип на дорожке: своя метка цвета и значки эффектов ----------
// Метка — поле c.label с именем цвета из TK_LABELS, цвета обеих тем в style.css (.tk-clip.lb-*). Ставится из меню правой кнопки,
// живёт в проекте, в рендер не уходит. Значки стоят на полоске с названием; щелчок открывает нужный раздел инспектора.
const TK_LABELS = ['red', 'yellow', 'green', 'cyan', 'blue', 'violet', 'pink', 'gray'];
const tkLabelName = id => id ? t(`tk.color.${id}`) : t('tk.color.auto');
function tkLabelSet(id) { tkDo(() => tkSelected().forEach(c => mtPut(c, 'label', id, ''))); }
// строка кружков в меню; выбраны клипы разных цветов — не отмечен никакой
function tkLabelItem() {
  const list = tkSelected(), now = mtSame(list, c => c.label || '');
  const same = list.every(c => (c.label || '') === now);
  return {title: t('tk.color'), sw: ['', ...TK_LABELS].map(id => ({cls: id ? 'lb-' + id : 'auto', tip: tkLabelName(id), on: same && id === now, run: () => tkLabelSet(id)}))};
}

const TK_FX_ICON = {
  color: '<circle cx="12" cy="12" r="8.5"/><path class="solid" d="M12 3.5a8.5 8.5 0 0 1 0 17z"/>',
  key: '<path class="solid" d="M4 4h8v8H4zM12 12h8v8h-8z"/><rect x="4" y="4" width="16" height="16"/>',
  blur: '<circle class="solid" cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="8.5" stroke-dasharray="3 3.7"/>',
  blend: '<circle cx="9" cy="12" r="6.5"/><circle cx="15" cy="12" r="6.5"/>',
  noise: '<path d="M3 12h3l2-6 3 12 3-9 2 3h5"/>',
  level: '<path d="M5 20V10M12 20V4M19 20v-7"/>',
};
// вкладка и раздел инспектора для каждого значка
const TK_FX_AT = {speed: ['clip', 'time'], color: ['color', 'color'], key: ['color', 'key'], blur: ['fx', 'blur'], blend: ['fx', 'blend'], noise: ['sound', 'noise'], level: ['sound', 'volume']};
const TK_BLEND_KEY = {screen: 'mt.blendScreen', 'plus-lighter': 'mt.blendAdd', lighten: 'mt.blendLighten', multiply: 'mt.blendMultiply', darken: 'mt.blendDarken', overlay: 'mt.blendOverlay', 'hard-light': 'mt.blendHard', difference: 'mt.blendDiff'};
const tkSpeedText = c => String(c.speed).replace('.', lang === 'ru' ? ',' : '.') + '×';
// что на клипе включено: имя значка и подпись
function tkFxList(c, tr) {
  const list = [];
  if (c.speed !== 1) list.push(['speed', `${t('mt.speed')} ${tkSpeedText(c)}`]);
  if (sfOn(c)) list.push(['noise', `${t('mt.secNoise')}: ${sfName(c.dn)}`]);
  if (c.lvl !== undefined && sfHeard(c)) list.push(['level', `${t('sf.level')}: ${sfDb(c.lvl)}`]);
  if (tr.kind !== 'v') return list;
  if (chromaGraded(c) || ['gb', 'gc', 'gm', 'gs', 'gt', 'gn'].some(p => kfOn(c, p))) list.push(['color', t('mt.secColor')]);
  if (c.key) list.push(['key', t('mt.secKey')]);
  if (c.blur || kfOn(c, 'bl')) list.push(['blur', t('mt.secBlur')]);
  if (c.blend) list.push(['blend', `${t('mt.secBlend')}: ${t(TK_BLEND_KEY[c.blend])}`]);
  return list;
}
// Значки встают правее ручки обрезки; не помещаются — лишние не рисуются, в низкой дорожке их нет совсем.
// Скорость значком заменяет приписку «2×» у названия (класс fx-spd).
function tkFxPaint(el, c, tr) {
  const W = tkLen(c) * tkPps;
  let html = '', used = 0, spd = false;
  if (!tkSmall(tr)) for (const [id, tip] of tkFxList(c, tr)) {
    const text = id === 'speed' ? tkSpeedText(c) : '', w = text ? Math.ceil(text.length * 6 + 7) : 16;
    if (13 + used + w > W - 13) break;
    used += w + 1;
    if (id === 'speed') spd = true;
    html += `<b class="tk-fx" data-fx="${id}" title="${esc(`${tip}. ${t('tk.fxTip')}`)}" style="width:${w}px">${text || `<svg viewBox="0 0 24 24" aria-hidden="true">${TK_FX_ICON[id]}</svg>`}</b>`;
  }
  el.classList.toggle('fx-spd', spd);
  el.style.setProperty('--tk-fx', used ? 13 + used + 2 + 'px' : '0px');
  tkFdBox(el, 'tk-fxs', html);
}
// щелчок по значку: вкладка, раздел, подсветка
function tkFxOpen(id) {
  const [tabId, sec] = TK_FX_AT[id];
  mtTabGo(tabId);
  const d = $('mtPanel').querySelector(`details[data-sec="${sec}"]`);
  d.open = true;
  d.scrollIntoView({block: 'nearest'});
  d.classList.remove('mt-flash'); d.offsetWidth; d.classList.add('mt-flash');
}
// нажатие на значке: потянули — это обычный перенос клипа, отпустили на месте — открыть раздел
function tkFxDown(e, id) {
  const x = e.clientX, y = e.clientY;
  const off = () => { removeEventListener('pointerup', up); removeEventListener('pointercancel', off); };
  const up = ev => { off(); if (Math.hypot(ev.clientX - x, ev.clientY - y) < 4) tkFxOpen(id); };
  addEventListener('pointerup', up);
  addEventListener('pointercancel', off);
}
