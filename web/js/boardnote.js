// ---------- вкладка «Доска»: стикеры, текст и разделы ----------
// Стикер (note), текст (text): text, fs (высота шрифта), font (шрифт Windows, пусто — BD_FONT), col. Раздел (sec): text — название, col.
// Разделы всегда лежат ниже остальных, больший под меньшим (bdSort). Что лежит в разделе, нигде не записано: решает место (bdWith).
// col — ключ BD_COLS, а не сам цвет. Пусто — обычный цвет этого вида; у текста он от темы: белый или чёрный.
const BD_COLS = {   // фон стикера; буквы и рамка раздела: средний тон, читается на тёмном и на светлом поле. От темы не зависит (решение автора). Ключи проверяет boardCols (boardfile.go)
  sand: ['#f2cf7a', '#b38312'],
  clay: ['#f2a27c', '#d9653a'],
  rose: ['#f29bb2', '#dc5079'],
  plum: ['#c9a0e6', '#a868d2'],
  blue: ['#8dbbf2', '#4387dd'],
  teal: ['#7bd1b8', '#1f9a80'],
  moss: ['#c0d672', '#7c931c'],
  gray: ['#cfccc6', '#85838a'],
};
const BD_INK = '#2b2720';   // буквы на стикере и табличке: фон у них светлый
const BD_DEF = {note: 'sand', sec: 'gray', text: '', arr: '', pen: '', shp: ''};   // обычный цвет вида
bd.col = 'sand';   // цвет новых стикеров
bd.edit = null;    // правка текста на месте, см. bdEdit
const bdIsSec = p => p.kind === 'sec', bdIsNote = p => p.kind === 'note';
const bdCol = (key, ink) => key ? BD_COLS[key][+!!ink] : bdv.col.tx;
const bdColKey = p => p.col || BD_DEF[p.kind];

// ----- размер текста -----
const bdPad = p => bdIsNote(p) ? p.fs * .8 : 0;
const bdTextH = p => bdLines(p).length * p.fs * BD_LH + bdPad(p) * 2;
const bdAutoW = p => Math.max(p.fs, bdTextWide(p) + p.fs * .1);
// ширина текста — по самому тексту, рукой её не меняли
const bdHugs = p => p.kind === 'text' && bdLines(p).length === p.text.split('\n').length && Math.abs(p.w - bdAutoW(p)) < p.fs * .06;
// высота по тексту; auto — предел ширины, пока её не задали рукой; min — ниже стикер не сжимать
function bdTextFit(p, auto, min = p.h) {
  if (bdIsSec(p) || bdIsInk(p) || bdIsStp(p)) return;
  const was = {x: p.x, y: p.y, w: p.w, h: p.h};
  if (auto && !bdIsNote(p)) p.w = Math.min(auto, bdAutoW(p));
  p.h = bdIsNote(p) ? Math.max(min, bdTextH(p)) : bdTextH(p);
  bdRepin(p, was);
}
const bdTextClean = s => s.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').replace(/[\0-\x08\x0b-\x1f]/g, '').replace(/\s+$/, '');

// ----- рисование. k — точек холста в единице поля, px — точек холста в точке экрана (0 — без названий разделов) -----
function bdDrawItem(g, p, k, px) { bdTurned(g, p, () => bdDrawOne(g, p, k, px)); }
function bdDrawOne(g, p, k, px) { bdIsSec(p) ? bdDrawSec(g, p, k, px) : bdIsArr(p) ? bdDrawArr(g, p, k) : bdIsInk(p) ? bdDrawInk(g, p, k) : bdIsStp(p) ? bdDrawStp(g, p) : bdDrawText(g, p, k); }
function bdDrawNote(g, p, k) {
  const r = p.fs * .25;
  if (p.h * k > 24) {   // тень обычным прямоугольником: размытая на слабой машине дорогая
    g.fillStyle = bdv.light ? 'rgba(60,45,20,.16)' : 'rgba(0,0,0,.35)';
    g.beginPath(); g.roundRect(p.x + r * .6, p.y + r * 1.2, p.w - r * 1.2, p.h, r); g.fill();
  }
  g.fillStyle = bdCol(bdColKey(p));
  g.beginPath(); g.roundRect(p.x, p.y, p.w, p.h, Math.min(r, p.w / 4, p.h / 4)); g.fill();
}
const BD_PILL = {h: 24, up: 30, pad: 10, font: '600 13px "Segoe UI"'};   // табличка с названием, в точках экрана: от масштаба не зависит
const bdPillW = s => { bdTx.g.font = BD_PILL.font; return bdTx.g.measureText(s).width; };
// u — единиц поля в точке экрана. null — раздел на экране слишком мелкий
function bdPill(p, u) {
  const room = p.w / u - BD_PILL.pad * 2;
  if (room < 16 || !p.text) return null;
  let s = p.text, w = bdPillW(s);
  if (w > room) {
    let n = s.length;
    while (n > 1 && w > room) { n = Math.max(1, Math.min(n - 1, Math.floor(n * room / w))); w = bdPillW(s = p.text.slice(0, n).trimEnd() + '…'); }
  }
  return {s, x: p.x, y: p.y - BD_PILL.up * u, w: (w + BD_PILL.pad * 2) * u, h: BD_PILL.h * u};
}
function bdDrawSec(g, p, k, px) {
  const c = bdCol(bdColKey(p), true), r = Math.min(14, p.w / 6, p.h / 6), u = (px || 1) / k;
  g.save();
  g.fillStyle = g.strokeStyle = c;
  g.beginPath(); g.roundRect(p.x, p.y, p.w, p.h, r);
  g.globalAlpha = .13; g.fill();
  g.globalAlpha = .45; g.lineWidth = u; g.stroke();
  g.globalAlpha = 1;
  const t = px && !(g === bdv.cx && bd.edit?.p === p) ? bdPill(p, u) : null;
  if (t) {
    g.fillStyle = bdCol(bdColKey(p));
    g.beginPath(); g.roundRect(t.x, t.y, t.w, t.h, 7 * u); g.fill();
    g.translate(t.x + BD_PILL.pad * u, t.y + 16.5 * u); g.scale(u, u);
    g.font = BD_PILL.font; g.fillStyle = BD_INK; g.fillText(t.s, 0, 0);
  }
  g.restore();
}

// ----- что лежит в разделе -----
const bdSort = () => { bd.items = [...bd.items.filter(bdIsSec).sort((a, b) => b.w * b.h - a.w * a.h), ...bd.items.filter(p => !bdIsSec(p))]; };
// какая часть p внутри s
function bdPart(q, s) {
  const p = bdAabb(q);
  const w = Math.min(p.x + p.w, s.x + s.w) - Math.max(p.x, s.x), h = Math.min(p.y + p.h, s.y + s.h) - Math.max(p.y, s.y);
  return w > 0 && h > 0 ? w * h / (p.w * p.h) : 0;
}
// предмет → раздел, в котором он лежит больше чем наполовину (раздел в разделе — целиком). Из нескольких — самый маленький
function bdParents(items = bd.items) {
  const secs = items.filter(bdIsSec), out = new Map();
  if (secs.length) for (const p of items) {
    let best = null, area = 0, part = 0;
    for (const s of secs) {
      const a = s.w * s.h, n = s === p || bdIsSec(p) && a <= p.w * p.h ? 0 : bdPart(p, s);
      if (n < (bdIsSec(p) ? .999 : .5)) continue;
      if (!best || a < area * .999 || a < area * 1.001 && n > part) { best = s; area = a; part = n; }   // раздел и его копия внахлёст: чей больше
    }
    if (best) out.set(p, best);
  }
  return out;
}
const bdUnder = (p, up, ids) => { for (let s = up.get(p); s; s = up.get(s)) if (ids.has(s.id)) return true; return false; };
// предметы ids вместе с содержимым разделов, в порядке слоёв
function bdWith(ids) {
  const up = bdParents();
  return bd.items.filter(p => ids.has(p.id) || bdUnder(p, up, ids));
}
const bdWhole = () => bdWith(bd.sel);
// из списка — только те, что не лежат в разделах этого же списка
function bdOuter(list) {
  const up = bdParents(list);
  return list.filter(p => !up.has(p));
}
// взялись за сам раздел (табличку или край), а не за пустое место внутри
const bdOnPill = (p, x, y) => { const t = bdPill(p, 1 / bdv.z); return !!t && x >= t.x && x <= t.x + t.w && y >= t.y && y <= p.y; };
function bdSecGrab(p, x, y) {
  const e = 6 / bdv.z;
  return y <= p.y || x < p.x + e || x > p.x + p.w - e || y < p.y + e || y > p.y + p.h - e;
}

// ----- новый стикер, текст, раздел -----
const bdBig = () => 2 ** Math.max(0, Math.floor(-Math.log2(bdv.z)));   // поле отдалено: новый предмет крупнее, иначе его не разглядеть
// at — середина {x, y} или нарисованный мышью прямоугольник {x, y, w, h}
function bdMake(kind, at) {
  bdTool('select');
  if (!bdRoom(1)) return;
  const k = bdBig();
  const [w, h] = {note: [240, 180], text: [20, 20 * BD_LH], sec: [800, 500]}[kind].map(v => v * k);
  const p = {kind, text: kind === 'sec' ? t('bd.secName') : '', col: kind === 'note' && bd.col !== BD_DEF.note ? bd.col : '', x: at.x, y: at.y - h / 2, w, h};
  if (kind !== 'sec') p.fs = 20 * k;
  if (at.w) Object.assign(p, at); else if (kind !== 'text') p.x -= w / 2;
  if (at.w && kind === 'note') { p.w = Math.max(p.w, p.fs * 3); p.h = Math.max(p.h, p.fs * 3); }   // меньше стикер не бывает (bdFreeTo)
  bdBorn(p);
}
function bdBorn(p) {
  bdMark();
  bdPut([p]);
  bdChanged();
  bdEdit(p, true);
}
// раздел вокруг выбранного
function bdWrap() {
  if (bd.act || !bd.sel.size || !bdRoom(1)) return;
  const list = bdPicked(), b = bdBox(list), g = 32, top = list.some(bdIsSec) ? g + BD_PILL.up : g;
  bdBorn({kind: 'sec', text: t('bd.secName'), col: '', x: b.x0 - g, y: b.y0 - top, w: b.x1 - b.x0 + g * 2, h: b.y1 - b.y0 + g + top});
}

// ----- правка текста на месте: поле ввода ровно поверх предмета -----
// bd.edit: {p, was, w, h — как было до правки, auto — предел ширины (bdTextFit), top — отмена, в которую идут буквы, fresh — только что создан}
const bdTa = $('bdEdit');
function bdEdit(p, fresh) {
  bdEditEnd();
  if (bd.act || p.lock || bdIsImg(p) || bdIsArr(p) || bdIsInk(p) || bdIsStp(p)) return;
  bdSelect([p.id], true);
  const auto = fresh && p.kind === 'text' || bdHugs(p) ? Math.max(p.fs * 24, p.w) : 0;
  bd.edit = {p, was: p.text || '', w: p.w, h: p.h, auto, top: fresh ? bd.undo.at(-1) : null, fresh};
  bdTa.className = 'bd-edit' + (bdIsSec(p) ? ' sec' : '');
  bdTa.maxLength = bdIsSec(p) ? 200 : BD_TEXT;   // 200 — boardMaxTitle
  bdTa.value = p.text || '';
  bdEditPlace();
  bdTa.focus({preventScroll: true});
  if (bdIsSec(p)) bdTa.select(); else bdTa.setSelectionRange(bdTa.value.length, bdTa.value.length);
  bdPaint();
}
// где в строке поля ввода линия букв: на холсте она на 20 из 27
const bdBases = new Map();
const bdBase = font => {
  let v = bdBases.get(font);
  if (v === undefined) { bdTx.g.font = '100px ' + font; const m = bdTx.g.measureText('x'), a = m.fontBoundingBoxAscent / 5, d = m.fontBoundingBoxDescent / 5; v = 20 - ((20 * BD_LH - a - d) / 2 + a); bdBases.set(font, v); }
  return v;
};
function bdEditPlace() {
  const p = bd.edit?.p;
  if (!p) return;
  const s = bdTa.style, X = (p.x - bdv.x) * bdv.z, Y = (p.y - bdv.y) * bdv.z;
  if (bdIsSec(p)) {
    s.width = Math.max(140, bdPillW(bdTa.value) + BD_PILL.pad * 2 + 6) + 'px'; s.height = BD_PILL.h + 'px';
    s.background = bdCol(bdColKey(p)); s.color = BD_INK; s.fontFamily = '';
    s.transform = `translate(${X}px,${Y - BD_PILL.up}px)`;
    return;
  }
  const u = p.fs / 20, pad = bdPad(p), font = bdFont(p);
  s.fontFamily = font;
  s.width = (p.w - pad * 2) / u + .4 + 'px'; s.height = Math.max(20 * BD_LH, (p.h - pad * 2) / u) + 'px';
  s.background = 'none'; s.color = bdIsNote(p) ? BD_INK : bdCol(p.col, true);
  const hw = p.w * bdv.z / 2, hh = p.h * bdv.z / 2;   // вокруг середины предмета, как на холсте
  s.transform = `translate(${X + hw}px,${Y + hh}px) rotate(${p.turn || 0}deg) translate(${pad * bdv.z - hw}px,${(pad + bdBase(font) * u) * bdv.z - hh}px) scale(${u * bdv.z})`;
}
bdTa.addEventListener('input', () => {
  const E = bd.edit;
  if (!E) return;
  if (!E.top || bd.undo.at(-1) !== E.top) { bdMark(); E.top = bd.undo.at(-1); } else bdEdited();   // буквы подряд — одна отмена
  E.p.text = bdTa.value;
  bdTextFit(E.p, E.auto, E.h);
  bdEditPlace(); bdPanels(); bdPaint();
});
function bdEditEnd() {
  if (bd.crop) bdCropEnd();
  const E = bd.edit;
  if (!E) return;
  bd.edit = null;
  bdTa.className = 'bd-edit hide';
  if (document.activeElement === bdTa) bdTa.blur();
  const p = E.p, drop = () => { if (bd.undo.at(-1) === E.top) bd.undo.pop(); bdEdited(); };
  if (E.top) {
    p.text = bdTextClean(p.text);
    if (bdIsSec(p) && !(p.text = p.text.replace(/\n/g, ' ').trim())) p.text = E.was;
    bdTextFit(p, E.auto, E.h);
    if (p.kind === 'text' && !p.text) {   // пустого текста на доске не бывает
      bd.items = bd.items.filter(q => q !== p);
      bd.sel = new Set();
      if (E.fresh) drop();
    } else if (!E.fresh && p.text === E.was && bdEq(p.w, E.w) && bdEq(p.h, E.h)) drop();   // набрали и стёрли
  }
  bdChanged();
}
bdTa.addEventListener('keydown', e => {
  if (e.isComposing) return;
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && e.code === 'KeyS') { e.preventDefault(); e.stopPropagation(); bdEditEnd(); bdSave(); return; }   // иначе окно предложит сохранить страницу
  if (e.key !== 'Escape' && e.key !== 'Tab' && !(e.key === 'Enter' && (ctrl || bdIsSec(bd.edit.p)))) return;
  e.preventDefault(); e.stopPropagation();
  bdEditEnd();
});
bdTa.addEventListener('blur', e => { if (document.hasFocus() && !bdTxt.contains(e.relatedTarget) && !fpEl.contains(e.relatedTarget)) bdEditEnd(); });   // ушли в другую программу или выбирают шрифт и размер — правка остаётся
bdTa.addEventListener('scroll', () => { bdTa.scrollTop = bdTa.scrollLeft = 0; });
// нажали мимо поля ввода: правка закончена. Цвет и размер на плашке меняются, не прерывая её
document.addEventListener('pointerdown', e => { if (bd.edit && e.target !== bdTa && !e.target.closest('#bdBar,#bdPal,#bdSizes,#fontPop,#bdDock,.ctx')) bdEditEnd(); }, true);
