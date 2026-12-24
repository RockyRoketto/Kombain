// ---------- вкладка «Доска»: штампы ----------
// Штамп (stamp): stamp — ключ BD_STAMPS или эмодзи из BD_EMOJI, ang — наклон рисунка в градусах по часовой. Прямоугольник, выбор и попадание не наклоняются,
// поэтому рисунок с обводкой и тенью целиком лежит в круге, вписанном в прямоугольник: под любым углом он за него не выступает.
// Как и линия, штамп ни к чему не магнитится и в ряды не встаёт: его ставят поверх другого.
const BD_STP_SIZE = 88;   // сторона нового штампа
const BD_STP_DISC = 'M12 50a38 38 0 1 0 76 0a38 38 0 1 0-76 0z';
const BD_STP_HAND = 'M36 45 45 21C47 13 59 14 59 25L57 39H75C83 39 87 45 85 52L79 73C77 79 73 81 68 81H44C39 81 36 78 36 74zM15 48a4 4 0 0 1 4-4h7a4 4 0 0 1 4 4v29a4 4 0 0 1-4 4h-7a4 4 0 0 1-4-4z';
const BD_STP_STAR = 'M' + Array.from({length: 10}, (_, i) => { const r = i % 2 ? 19 : 38, a = i * Math.PI / 5; return `${(50 + Math.sin(a) * r).toFixed(2)} ${(52 - Math.cos(a) * r).toFixed(2)}`; }).join('L') + 'z';
// ключ → слои [путь в поле 100 × 100, цвет, толщина линии; без неё — заливка]. Первый слой — силуэт: по нему белая обводка и тень. Ключи проверяет boardStamps (boardfile.go)
const BD_STAMPS = {
  like: [[BD_STP_HAND, '#3f86e0']],
  dislike: [[BD_STP_HAND, '#e0643f']],   // тот же рисунок вверх ногами: BD_STP_FLIP
  heart: [['M50 84C20 64 12 50 12 36 12 23 22 15 32 15 40 15 47 19 50 27 53 19 60 15 68 15 78 15 88 23 88 36 88 50 80 64 50 84z', '#e23d5e']],
  star: [[BD_STP_STAR, '#f5b921'], [BD_STP_STAR, '#f5b921', 5]],
  plus: [['M13 46h12v-12h10v12h12v10h-12v12h-10v-12h-12zM55 36 68 24h11v53h-12v-37l-7 6z', '#8a5fd0'], ['M13 46h12v-12h10v12h12v10h-12v12h-10v-12h-12zM55 36 68 24h11v53h-12v-37l-7 6z', '#8a5fd0', 4]],
  ask: [[BD_STP_DISC, '#1f93b8'], ['M38 41C38 33 43 28 50 28S62 33 62 40C62 49 50 49 50 58', '#fff', 8.5], ['M50 71v.01', '#fff', 10.5]],
  check: [[BD_STP_DISC, '#2fa85a'], ['M32 51 45 64 69 38', '#fff', 9.5]],
  fire: [['M52 10C56 27 77 37 77 60 77 77 65 88 50 88S23 77 23 61C23 50 29 43 35 36 36 42 39 45 43 46 40 32 43 18 52 10z', '#f2702c'], ['M51 47C53 57 63 61 63 71 63 79 57 83 50 83S37 79 37 71C37 63 47 58 51 47z', '#ffd35c']],
};
const BD_STP_FLIP = {dislike: true};
// эмодзи из середины колеса, в файле stamp — сам знак. Рисуются шрифтом Windows. Набор проверяет boardEmojis (boardfile.go).
// Только знаки без U+FE0F из Emoji 11 и старше: их знает и Windows 10. Флагов в Segoe UI Emoji нет
const BD_EMOJI = ['😀', '😂', '🥰', '😍', '😎', '🤔', '😮', '😢', '😡', '🥳', '🤯', '👀', '👏', '🙏', '💪', '🤝', '🎉', '💯', '💡', '🚀', '🏆', '💩', '⚡', '❌'];
const bdIsStp = p => p.kind === 'stamp';
bd.stamp = 'like';   // какой ставим

// ----- рисование -----
const bdStpPaths = new Map();   // путь строкой → Path2D
const bdStpPath = d => { let m = bdStpPaths.get(d); if (!m) bdStpPaths.set(d, m = new Path2D(d)); return m; };
// ----- тень: на сколько ниже штампа и каким цветом на тёмном и светлом поле -----
const BD_STP_DROP = 3, BD_STP_SHADE = ['rgba(0,0,0,.28)', 'rgba(60,45,20,.18)'];
// всегда вниз, как бы ни был повёрнут сам предмет (turn)
const bdStpDown = (d, p) => bdSpin(0, d, 0, 0, -(p.turn || 0));

// ----- эмодзи -----
// обвести цветной знак шрифта линией нельзя, поэтому силуэт с обводкой и тенью собирается из его же копий, сдвинутых по кругу.
// Поле картинки — 120 единиц, больший размер знака — 66: вместе с обводкой и тенью он не выходит из круга в прямоугольнике под любым углом
const BD_EMO_BOX = 120, BD_EMO_SIZE = 66, BD_EMO_EDGE = 6;
const bdEmoWas = new Map();   // знак и ступень размера → {face, edge, dark, light}
function bdEmo(ch, px) {   // px — точек на единицу поля; размер ступенями, чтобы не пересобирать при каждом шаге масштаба
  const k = Math.min(8, 2 ** Math.ceil(Math.log2(Math.max(px, 1)))), key = ch + k;
  let e = bdEmoWas.get(key);
  if (e) { bdEmoWas.delete(key); bdEmoWas.set(key, e); return e; }
  const layer = () => { const c = new OffscreenCanvas(BD_EMO_BOX * k, BD_EMO_BOX * k); return [c, c.getContext('2d')]; };
  const [face, f] = layer();
  const font = s => `${s}px "Segoe UI Emoji"`;
  f.font = font(100);
  const m = f.measureText(ch), w = m.actualBoundingBoxLeft + m.actualBoundingBoxRight, h = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
  const z = BD_EMO_SIZE * k / Math.max(w, h, 1);
  f.font = font(100 * z);
  f.fillText(ch, (BD_EMO_BOX * k - w * z) / 2 + m.actualBoundingBoxLeft * z, (BD_EMO_BOX * k - h * z) / 2 + m.actualBoundingBoxAscent * z);
  const around = (r, col) => {
    const [c, x] = layer();
    for (let i = 0; i < 24; i++) x.drawImage(face, Math.cos(i * Math.PI / 12) * r * k, Math.sin(i * Math.PI / 12) * r * k);
    x.drawImage(face, 0, 0);
    x.globalCompositeOperation = 'source-in';
    x.fillStyle = col; x.fillRect(0, 0, c.width, c.height);
    return c;
  };
  bdEmoWas.set(key, e = {face, edge: around(BD_EMO_EDGE, '#fff'), dark: around(BD_EMO_EDGE, BD_STP_SHADE[0]), light: around(BD_EMO_EDGE, BD_STP_SHADE[1])});
  if (bdEmoWas.size > 48) bdEmoWas.delete(bdEmoWas.keys().next().value);
  return e;
}
function bdDrawEmo(g, p) {
  const s = Math.min(p.w, p.h) / 100 * .88, t = g.getTransform(), e = bdEmo(p.stamp, s * Math.hypot(t.a, t.b));
  const put = (img, dy = 0) => {
    g.save(); g.translate(...bdStpDown(dy, p)); g.rotate((p.ang || 0) * Math.PI / 180);
    g.drawImage(img, -BD_EMO_BOX / 2, -BD_EMO_BOX / 2, BD_EMO_BOX, BD_EMO_BOX);
    g.restore();
  };
  g.save();
  g.translate(p.x + p.w / 2, p.y + p.h / 2); g.scale(s, s);
  g.imageSmoothingQuality = 'high';
  put(bdv.light ? e.light : e.dark, BD_STP_DROP); put(e.edge); put(e.face);
  g.restore();
}

function bdDrawStp(g, p) {
  if (BD_EMOJI.includes(p.stamp)) { bdDrawEmo(g, p); return; }
  const list = BD_STAMPS[p.stamp], s = Math.min(p.w, p.h) / 100 * .88, body = bdStpPath(list[0][0]);
  const turn = () => { g.rotate((p.ang || 0) * Math.PI / 180); if (BD_STP_FLIP[p.stamp]) g.scale(1, -1); g.translate(-50, -50); };
  g.save();
  g.translate(p.x + p.w / 2, p.y + p.h / 2); g.scale(s, s);
  g.lineJoin = g.lineCap = 'round';
  g.save();   // тень — тот же силуэт чуть ниже, чёткий и еле заметный, как у наклейки
  g.translate(...bdStpDown(BD_STP_DROP, p)); turn();
  g.strokeStyle = BD_STP_SHADE[+!!bdv.light]; g.lineWidth = 12; g.stroke(body);
  g.restore();
  turn();
  g.strokeStyle = g.fillStyle = '#fff'; g.lineWidth = 12; g.stroke(body); g.fill(body);
  for (const [d, col, w] of list) {
    if (w) { g.strokeStyle = col; g.lineWidth = w; g.stroke(bdStpPath(d)); } else { g.fillStyle = col; g.fill(bdStpPath(d)); }
  }
  g.restore();
}
// картинка значка для колеса
const bdStpWas = new Map();
function bdStpUrl(key) {
  const k = key + !!bdv.light;
  let u = bdStpWas.get(k);
  if (!u) {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 144;
    bdDrawStp(cv.getContext('2d'), {stamp: key, x: 0, y: 0, w: 144, h: 144});
    bdStpWas.set(k, u = cv.toDataURL());
  }
  return u;
}

// ----- штамп под курсором и чёрточки: только на экране, в файл и выгрузку не идут -----
const BD_STP_TILT = 15, BD_STP_STEP = 10, BD_STP_BURST = 400;   // наклон нового штампа в обе стороны, градусы; сколько расходятся чёрточки, мс
// каждый следующий наклонён заметно иначе, чем прошлый (was): случайные подряд часто выходили почти одинаковыми
function bdStpRoll(was) {
  let a;
  do a = Math.round((Math.random() * 2 - 1) * BD_STP_TILT); while (was !== undefined && Math.abs(a - was) < BD_STP_STEP);
  return a;
}
const bdStp = {
  ang: bdStpRoll(),   // с этим наклоном встанет следующий
  at: null,           // где курсор над полем, точки холста
  from: null,         // где только что поставили: пока мышь не отошла, под курсором пусто, иначе не видно, что встало
  bursts: [],         // чёрточки: {id штампа, x, y — его середина, r — половина стороны, t0}
};
function bdStpRedraw() { bdv.dirty = true; bdWake(); }
function bdStpAim(px, py) {
  if (bdStp.from && Math.hypot(px - bdStp.from[0], py - bdStp.from[1]) < 4) return;
  bdStp.from = null;
  bdStp.at = [px, py];
  if (bd.tool === 'stamp') bdStpRedraw();
}
// из bdDraw, поверх предметов
function bdStpOver(g) {
  if (bd.tool === 'stamp' && bdStp.at && !bdSpace && bd.act?.k !== 'pan') {
    const [x, y] = bd.act?.k === 'new' ? [bd.act.x, bd.act.y] : bdWorld(...bdStp.at), s = BD_STP_SIZE * bdBig();   // кнопка зажата: встанет там, где нажали
    bdDrawStp(g, {stamp: bd.stamp, ang: bdStp.ang, x: x - s / 2, y: y - s / 2, w: s, h: s});
  }
  if (!bdStp.bursts.length) return;
  const now = performance.now();
  bdStp.bursts = bdStp.bursts.filter(b => now - b.t0 < BD_STP_BURST && bd.items.some(p => p.id === b.id));   // отменили — чёрточек тоже нет
  g.save();
  g.lineCap = 'round'; g.strokeStyle = bdv.col.sel;
  for (const b of bdStp.bursts) {
    const q = Math.max(0, now - b.t0) / BD_STP_BURST, from = b.r * (.98 + .42 * (1 - (1 - q) ** 2)), to = from + b.r * .34 * (1 - q);
    g.globalAlpha = 1 - q * q; g.lineWidth = b.r * .09;
    g.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i + .5) * Math.PI / 4, c = Math.cos(a), s = Math.sin(a);
      g.moveTo(b.x + c * from, b.y + s * from); g.lineTo(b.x + c * to, b.y + s * to);
    }
    g.stroke();
  }
  g.restore();
  bdv.dirty = true;   // следующий кадр: дорисовать или стереть
}
bdv.cv.addEventListener('pointerleave', () => { bdStp.at = bdStp.from = null; if (bd.tool === 'stamp') bdStpRedraw(); });

// ----- мышь -----
const bdStpHit = (p, x, y) => Math.hypot(x - p.x - p.w / 2, y - p.y - p.h / 2) <= Math.max(Math.min(p.w, p.h) * .43, 7 / bdv.z);
// щелчок ставит штамп серединой в точку, инструмент остаётся: можно ставить дальше
function bdStpPut(x, y) {
  if (!bdRoom(1)) { bdTool('select'); return; }
  const s = BD_STP_SIZE * bdBig();
  bdMark();
  const p = {kind: 'stamp', stamp: bd.stamp, ang: bdStp.ang, x: x - s / 2, y: y - s / 2, w: s, h: s};
  bdPut([p]);
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) bdStp.bursts.push({id: p.id, x, y, r: s / 2, t0: performance.now()});
  bdStp.ang = bdStpRoll(bdStp.ang);
  bdStp.from = bdStp.at; bdStp.at = null;
  bd.sel = new Set();
  bdChanged();
}

// ----- колесо выбора у кнопки дока: восемь секторов, в середине вход в эмодзи. Выбрал — закрылось, дальше щелчки по доске ставят этот штамп -----
const BD_STP_WHEEL = 248, BD_STP_LEAST = 150;   // поперечник колеса; меньше этого значки не разглядеть
const bdStpOn = () => !$('bdStamps').classList.contains('hide');
// сектор i из n колеса поперечником S: кусок кольца, соседей разделяет щель одной ширины
function bdStpSector(i, n, S) {
  const R = S / 2 - 5, r = S * .17, gap = 1.5, mid = i * 2 * Math.PI / n, half = Math.PI / n;
  const at = (q, side) => { const a = mid + side * (half - Math.asin(gap / q)); return `${(S / 2 + Math.sin(a) * q).toFixed(2)} ${(S / 2 - Math.cos(a) * q).toFixed(2)}`; };
  return `M${at(R, -1)}A${R} ${R} 0 0 1 ${at(R, 1)}L${at(r, 1)}A${r} ${r} 0 0 0 ${at(r, -1)}Z`;
}
// кнопка по бокам, док сверху и снизу: от кнопки круг касался бы его края
const bdStpFrom = r => { const d = $('bdTools').getBoundingClientRect(); return {left: r.left, right: r.right, top: d.top - 4, bottom: d.bottom + 4}; };
// место по правилам clQPlace (color.js): над кнопкой, если влезает под шапку, иначе снизу, иначе где просторнее. Круг не прокрутить, поэтому он не обрезается, а становится меньше
function bdStpPlace(el, r) {
  r = bdStpFrom(r);
  const hero = document.querySelector('.hero'), min = (hero ? hero.getBoundingClientRect().bottom : 0) + 8;
  const above = r.top - 10 - min, below = innerHeight - r.bottom - 10 - 8, up = BD_STP_WHEEL <= above || BD_STP_WHEEL > below && above >= below;
  const S = Math.max(BD_STP_LEAST, Math.floor(Math.min(BD_STP_WHEEL, up ? above : below, innerWidth - 16)));
  el.style.width = el.style.height = S + 'px';
  el.style.left = Math.max(8, Math.min((r.left + r.right - S) / 2, innerWidth - S - 8)) + 'px';
  el.style.top = Math.max(min, Math.min(up ? r.top - 10 - S : r.bottom + 10, innerHeight - S - 8)) + 'px';
  return S;
}
// набор эмодзи встаёт вместо колеса в тот же блок. Место по тем же правилам; не влез по высоте — прокрутка
function bdEmoShow() {
  const el = $('bdStamps');
  el.classList.add('emo');
  el.style.width = el.style.height = el.style.maxHeight = '';
  el.innerHTML = BD_EMOJI.map(c => `<button type="button" role="menuitem" data-stamp="${c}"${bd.tool === 'stamp' && c === bd.stamp ? ' class="on"' : ''} aria-label="${c}"><img src="${bdStpUrl(c)}" alt="" draggable="false"></button>`).join('');
  const r = bdStpFrom($('bdStamp').getBoundingClientRect()), hero = document.querySelector('.hero'), min = (hero ? hero.getBoundingClientRect().bottom : 0) + 8;
  const above = r.top - 10 - min, below = innerHeight - r.bottom - 10 - 8, H = el.offsetHeight, up = H <= above || H > below && above >= below;
  const h = Math.min(H, Math.max(80, up ? above : below));
  el.style.maxHeight = h + 'px';
  el.style.left = Math.max(8, Math.min((r.left + r.right - el.offsetWidth) / 2, innerWidth - el.offsetWidth - 8)) + 'px';
  el.style.top = Math.max(min, Math.min(up ? r.top - 10 - h : r.bottom + 10, innerHeight - h - 8)) + 'px';
  (el.querySelector('.on') || el.querySelector('button')).focus({preventScroll: true});
}
function bdStpShow(on) {
  const el = $('bdStamps'), b = $('bdStamp');
  if (on && bd.act) return;
  if (on) { if (bd.crop) bdCropEnd(); bdDock('add'); bdPopsOff(); }   // кнопка лежит в наборе «Добавить»
  el.classList.toggle('hide', !on);
  el.classList.remove('emo');
  el.style.maxHeight = '';
  b.setAttribute('aria-expanded', !!on);
  if (!on) return;
  const S = bdStpPlace(el, b.getBoundingClientRect()), keys = Object.keys(BD_STAMPS), ico = Math.round(S * .21), far = S * .335;
  el.innerHTML = keys.map((k, i) => {
    const a = i * 2 * Math.PI / keys.length, n = esc(t(`bd.stp.${k}`)), at = v => (S / 2 + v * far - ico / 2).toFixed(1) + 'px';
    return `<button type="button" role="menuitem" data-stamp="${k}"${bd.tool === 'stamp' && k === bd.stamp ? ' class="on"' : ''} title="${n}" aria-label="${n}" style="--i:${i};clip-path:path('${bdStpSector(i, keys.length, S)}')"><img src="${bdStpUrl(k)}" alt="" draggable="false" style="width:${ico}px;left:${at(Math.sin(a))};top:${at(-Math.cos(a))}"></button>`;
  }).join('') + bdStpMid();
}
// середина колеса: на кнопке эмодзи, который ставим, иначе улыбка
function bdStpMid() {
  const on = BD_EMOJI.includes(bd.stamp), n = esc(t('bd.stp.emoji'));
  return `<button type="button" role="menuitem" class="bd-stp-mid${on && bd.tool === 'stamp' ? ' on' : ''}" data-emo title="${n}" aria-label="${n}"><img src="${bdStpUrl(on ? bd.stamp : BD_EMOJI[0])}" alt="" draggable="false"></button>`;
}
function bdStpSync() { $('bdStamp').classList.toggle('on', bd.tool === 'stamp'); }
$('bdStamp').onclick = () => bdStpShow(!bdStpOn());
$('bdStamps').addEventListener('click', e => {
  if (e.target.closest('[data-emo]')) { e.stopPropagation(); bdEmoShow(); return; }
  const b = e.target.closest('[data-stamp]');
  if (!b) return;
  bd.stamp = b.dataset.stamp;
  bdStpShow(false);
  bdTool('stamp');
});
$('bdStamps').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); });   // нажимают сектор, а не клавишу доски
document.addEventListener('pointerdown', e => { if (bdStpOn() && !e.target.closest('#bdStamps,#bdStamp')) bdStpShow(false); }, true);
window.addEventListener('resize', () => bdStpShow(false));
