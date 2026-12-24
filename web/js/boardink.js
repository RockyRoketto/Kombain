// ---------- вкладка «Доска»: карандаш, маркер, скотч, ластик и фигуры ----------
// Линия карандаша (pen): pts — точки в долях своего прямоугольника, base64 от пар uint16 (0…65535), поэтому она переносится, растёт и
// копируется как все. Фигура (shp): shape — вид из BD_SHAPES, fill — закрашена, иначе контур. fs — толщина линии, col — цвет, как у стрелки.
// Маркер и скотч — та же линия pen с полем brush: оба всегда прямые (две точки). Маркер полупрозрачный, края срезаны наискось, скос случайный (seed);
// скотч с рваными краями и рисунком print из BD_PRINTS, цвета у него нет. Свой принт — картинка path (pw, ph — её размер), как у предмета-картинки.
// Пока мышь рисует, предмета ещё нет: он в bd.act.ink (k: 'ink') и попадает на доску, когда кнопку отпустили.
const BD_INKS = {'': [3, 6, 14], mark: [16, 28, 48], tape: [28, 44, 72]};   // толщина по brush: тонкая, средняя, толстая. Ключи проверяет boardBrushes (boardfile.go)
const bdThick = p => BD_INKS[p.brush || ''];
const BD_PTS = 4000;          // точек в одной линии; boardMaxPts в boardfile.go
const BD_SHAPES = {   // вершины в долях прямоугольника; у прямоугольника и овала свой путь. Ключи проверяет boardShapes (boardfile.go)
  rect: [[0, 0], [1, 0], [1, 1], [0, 1]],
  oval: Array.from({length: 48}, (_, i) => [.5 + Math.cos(i * Math.PI / 24) / 2, .5 + Math.sin(i * Math.PI / 24) / 2]),
  tri: [[.5, 0], [1, 1], [0, 1]],
  dia: [[.5, 0], [1, .5], [.5, 1], [0, .5]],
  star: (() => {
    const l = Array.from({length: 10}, (_, i) => { const r = i % 2 ? .4 : 1, a = i * Math.PI / 5; return [Math.sin(a) * r, -Math.cos(a) * r]; });
    const x = Math.max(...l.map(q => q[0])), y = Math.max(...l.map(q => q[1]));
    return l.map(q => [(q[0] + x) / (x * 2), (q[1] + 1) / (y + 1)]);
  })(),
};
const BD_SHP_ICO = {
  rect: '<rect x="4" y="5.500" width="16" height="13" rx="2"/>',
  oval: '<circle cx="12" cy="12" r="8"/>',
  tri: '<path d="M12 4.500 20.500 19h-17z"/>',
  dia: '<path d="m12 3.500 8.500 8.500-8.500 8.500L3.500 12z"/>',
  star: '<path d="m12 3.500 2.600 5.400 5.900.8-4.300 4.100 1.100 5.900-5.300-2.900-5.300 2.900 1.100-5.900-4.300-4.100 5.900-.8z"/>',
};
const bdIsPen = p => p.kind === 'pen', bdIsShp = p => p.kind === 'shp', bdIsInk = p => bdIsPen(p) || bdIsShp(p);
const bdIsLine = p => bdIsArr(p) || bdIsPen(p) || bdIsStp(p);   // линия или штамп: ни к чему не магнитится и в ряды не встаёт
const bdHollow = p => bdIsShp(p) && !p.fill;
// чем рисуем сейчас: у карандаша с фигурой, у маркера и у скотча свои цвет и толщина (size — номер в BD_INKS)
const bdInks = {pen: {col: '', size: 0, shape: 'rect', fill: false}, mark: {brush: 'mark', col: 'teal', size: 1}, tape: {brush: 'tape', col: '', print: 'stripe', size: 1}};   // маркер не песочный: на обычном стикере его не было бы видно
Object.defineProperty(bd, 'draw', {get: () => bdInks[bd.tool] || bdInks.pen});
const bdDrawing = () => bd.tool === 'shp' || bd.tool in bdInks;
const bdIsTape = p => p.brush === 'tape';
const bdSoftCol = p => bdIsNote(p) || !!p.brush;   // светлый тон цвета, как у стикера: у маркера и скотча тоже

// ----- точки -----
const bdPtsWas = new Map();   // pts → {xy: точки в долях, w, h, path}: разбирать и собирать путь в каждом кадре дорого
function bdPtsOf(p) {
  let m = bdPtsWas.get(p.pts);
  if (m) return m;
  if (bdPtsWas.size > 6000) bdPtsWas.clear();
  const s = atob(p.pts), xy = [], at = i => (s.charCodeAt(i) | s.charCodeAt(i + 1) << 8) / 65535;
  for (let i = 0; i + 3 < s.length; i += 4) xy.push([at(i), at(i + 2)]);
  bdPtsWas.set(p.pts, m = {xy, w: 0, h: 0, path: null});
  return m;
}
// плавная линия: точки стоят часто, кривая идёт через середины отрезков
function bdCurve(l) {
  const c = new Path2D();
  c.moveTo(...l[0]);
  for (let i = 1; i < l.length - 1; i++) c.quadraticCurveTo(...l[i], (l[i][0] + l[i + 1][0]) / 2, (l[i][1] + l[i + 1][1]) / 2);
  const [x, y] = l.at(-1);
  c.lineTo(l.length === 1 ? x + BD_THIN : x, y);   // одна точка — просто точка
  return c;
}
// линия по точкам поля
function bdPenMake(l, fs, col, more) {
  if (l.length > 2) l = l.map((q, i) => i && i < l.length - 1 ? [0, 1].map(k => (l[i - 1][k] + q[k] * 2 + l[i + 1][k]) / 4) : q);   // дрожь руки
  while (l.length > BD_PTS) l = l.filter((q, i) => !(i % 2) || i === l.length - 1);
  if (l.length === 1) l = [l[0], [l[0][0] + BD_THIN, l[0][1]]];
  const b = {x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity};
  for (const [x, y] of l) { b.x0 = Math.min(b.x0, x); b.y0 = Math.min(b.y0, y); b.x1 = Math.max(b.x1, x); b.y1 = Math.max(b.y1, y); }
  const w = Math.max(BD_THIN, b.x1 - b.x0), h = Math.max(BD_THIN, b.y1 - b.y0);
  let s = '';
  for (const q of l) for (const v of [(q[0] - b.x0) / w, (q[1] - b.y0) / h]) { const n = Math.round(Math.max(0, Math.min(1, v)) * 65535); s += String.fromCharCode(n & 255, n >> 8); }
  return {kind: 'pen', ...more, pts: btoa(s), fs, col, x: b.x0, y: b.y0, w, h};
}

// ----- рисование -----
const bdInset = p => p.fill ? 0 : Math.min(p.fs, p.w / 2, p.h / 2) / 2;   // контур целиком внутри прямоугольника
function bdShpPath(g, p) {
  const d = bdInset(p), x = p.x + d, y = p.y + d, w = p.w - d * 2, h = p.h - d * 2;
  g.beginPath();
  if (p.shape === 'rect') g.roundRect(x, y, w, h, Math.min(p.fs * 2, w / 6, h / 6));
  else if (p.shape === 'oval') g.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  else { for (const [a, b] of BD_SHAPES[p.shape]) g.lineTo(x + a * w, y + b * h); g.closePath(); }
}
// принты скотча: ширина плитки и рисунок на ней, высота всегда BD_TAPE_H — вся ширина скотча. Плитки стыкуются слева направо. Пустой ключ — без рисунка. Ключи проверяет boardPrints (boardfile.go)
const BD_TAPE_H = 192, BD_TAPE_BG = '#efe3c6';
const bdPrnBg = (g, w, c) => { g.fillStyle = c; g.fillRect(0, 0, w, BD_TAPE_H); };
function bdPrnDiag(g, w, a, b) {   // косые полосы
  bdPrnBg(g, w, a); g.fillStyle = b;
  for (let x = -w * 4; x < w; x += w) { g.beginPath(); g.moveTo(x, BD_TAPE_H); g.lineTo(x + w / 2, BD_TAPE_H); g.lineTo(x + w / 2 + BD_TAPE_H, 0); g.lineTo(x + BD_TAPE_H, 0); g.fill(); }
}
const BD_PRINTS = {
  '': [96, (g, w) => bdPrnBg(g, w, BD_TAPE_BG)],
  stripe: [96, (g, w) => bdPrnDiag(g, w, '#fbf4ea', '#e2574c')],
  dots: [96, (g, w) => {
    bdPrnBg(g, w, '#3f9c8f'); g.fillStyle = '#fff';
    for (const [x, y] of [[72, 0], [24, 48], [72, 96], [24, 144], [72, 192]]) { g.beginPath(); g.arc(x, y, 13, 0, 7); g.fill(); }
  }],
  check: [96, (g, w) => {
    bdPrnBg(g, w, '#fff'); g.fillStyle = 'rgba(58,120,200,.5)';
    g.fillRect(24, 0, 48, BD_TAPE_H); g.fillRect(0, 24, w, 48); g.fillRect(0, 120, w, 48);
  }],
  hearts: [128, (g, w) => {
    bdPrnBg(g, w, '#f9c6d3'); g.fillStyle = '#d6335c';
    for (const [x, y] of [[32, 56], [96, 136]]) { g.beginPath(); g.moveTo(x, y + 24); g.bezierCurveTo(x - 48, y - 6, x - 20, y - 38, x, y - 12); g.bezierCurveTo(x + 20, y - 38, x + 48, y - 6, x, y + 24); g.fill(); }
  }],
  stars: [128, (g, w) => {
    bdPrnBg(g, w, '#2f3e73'); g.fillStyle = '#ffd766';
    for (const [x, y] of [[32, 56], [96, 136]]) { g.beginPath(); for (let i = 0; i < 10; i++) { const r = i % 2 ? 11 : 26, a = i * Math.PI / 5; g.lineTo(x + Math.sin(a) * r, y - Math.cos(a) * r); } g.fill(); }
  }],
  wave: [96, (g, w) => {
    bdPrnBg(g, w, '#fdf3dc'); g.strokeStyle = '#4a8fd0'; g.lineWidth = 12;
    for (const y of [32, 96, 160]) { g.beginPath(); for (let x = -12; x <= w + 12; x += 4) g.lineTo(x, y + Math.sin(x / w * Math.PI * 2) * 15); g.stroke(); }
  }],
  hazard: [144, (g, w) => bdPrnDiag(g, w, '#f6c521', '#24221f')],
  kombain: [900, (g, w) => {   // фирменный: крупное слово во всю ленту, между словами точка
    bdPrnBg(g, w, '#e9b872'); g.fillStyle = '#1b1a1d';
    g.font = 'italic 900 168px "Segoe UI Black", "Segoe UI", sans-serif'; g.textBaseline = 'alphabetic';
    const m = g.measureText('KOMBAIN'), k = (w - 110) / (m.actualBoundingBoxLeft + m.actualBoundingBoxRight);   // слово ровно в плитку, каким бы ни был шрифт
    g.save(); g.translate(20, (BD_TAPE_H + m.actualBoundingBoxAscent) / 2); g.scale(k, 1); g.fillText('KOMBAIN', m.actualBoundingBoxLeft, 0); g.restore();
    g.beginPath(); g.arc(w - 45, BD_TAPE_H / 2, 17, 0, 7); g.fill();
  }],
};
const bdPrnWas = new Map();   // print → {cv: плитка, url: она же для кнопок}
function bdPrn(key) {
  let m = bdPrnWas.get(key);
  if (m) return m;
  const cv = document.createElement('canvas'), [w, draw] = BD_PRINTS[key];
  cv.width = w; cv.height = BD_TAPE_H; draw(cv.getContext('2d'), w);
  bdPrnWas.set(key, m = {cv, url: cv.toDataURL()});
  return m;
}
// ----- свой принт: картинка, уменьшенная до плитки. Вытянутая сильнее чем 16:1 обрезается по середине, а длинная сторона плитки не больше 2048: иначе чужой файл заказал бы плитку в миллион точек -----
const BD_OWN_H = 384, BD_OWN_MAX = 96 << 20;   // высота плитки, у длинной меньше; сколько байт плиток держать
const BD_OWN = 'own:';                          // ключ своего принта в списке: own:<path>
const bdOwns = new Map();                       // path → {cv: плитка, used: кадр, ld: загрузка, bad}
const bdOwnQ = []; let bdOwnN = 0;              // грузим по две
const bdPrnKey = p => p.path ? BD_OWN + p.path : p.print || '';
const bdOwnOf = p => bdIsTape(p) && !!p.path;
// место под новые плитки: уходят те, что в последних кадрах не рисовались. force — любые старые (выгрузка). false — всё занято видимыми
function bdOwnRoom(force) {
  let sum = 0;
  for (const m of bdOwns.values()) if (m.cv) sum += bdSize(m.cv);
  for (const [k, m] of bdOwns) {
    if (sum <= BD_OWN_MAX) break;
    if (m.cv && (force || m.used < bdv.frame - 1)) { sum -= bdSize(m.cv); bdOwns.delete(k); }
  }
  return force || sum <= BD_OWN_MAX;
}
function bdOwnTile(p) {
  const m = bdOwns.get(p.path);
  if (m?.cv) { m.used = bdv.frame; return m.cv; }
  if (!m) bdOwnLoad(p);
  return null;
}
function bdOwnLoad(p, force) {
  let m = bdOwns.get(p.path);
  if (m && (m.ld || m.cv || !force)) return m.ld || Promise.resolve(m.cv);
  bdOwns.set(p.path, m = {cv: null, used: 0, ld: null, bad: false});
  return m.ld = bdOwnRun(p.path, p.pw, p.ph, m, force);
}
async function bdOwnRun(path, pw, ph, m, force) {
  if (bdOwnN < 2) bdOwnN++; else await new Promise(ok => bdOwnQ.push(ok));
  try {
    if (!force && bdOwns.get(path) !== m) return null;   // пока ждали очереди, открыли другую доску
    if (!bdOwnRoom(force)) { bdOwns.delete(path); return null; }
    const top = BD_LV.at(-1), q = Math.max(1 / 16, Math.min(16, pw / ph)), h = Math.round(Math.min(BD_OWN_H, top / q)), w = Math.round(h * q);
    const full = Math.max(pw, ph), need = Math.min(top, full * Math.max(w / pw, h / ph));
    const r = await fetch(bdUrl(path, BD_LV.find(l => l >= need && l < full) || 0));   // оригинал — только когда он мельче самой крупной копии
    if (!r.ok) throw 0;
    const b = await createImageBitmap(await r.blob()), cv = document.createElement('canvas'), g = cv.getContext('2d'), s = Math.max(w / b.width, h / b.height);
    cv.width = w; cv.height = h;
    g.fillStyle = BD_TAPE_BG; g.fillRect(0, 0, w, h);   // под прозрачной картинкой — обычный скотч
    g.imageSmoothingQuality = 'high';
    g.drawImage(b, (w - b.width * s) / 2, (h - b.height * s) / 2, b.width * s, b.height * s);
    b.close();
    m.used = bdv.frame; m.cv = cv; bdv.dirty = true;
  } catch (e) { m.bad = true; }
  finally {
    m.ld = null;
    const next = bdOwnQ.shift();
    if (next) next(); else bdOwnN--;
    if (m.cv) bdWake();
  }
  return m.cv;
}
// для снимка и выгрузки: плитка нужна сейчас, сколько бы их ни было. Рисует её bdStrip из p.tile, поэтому p — копия предмета. false — не прочиталась
async function bdOwnReady(p) {
  if (!bdOwnOf(p)) return true;
  p.tile = await bdOwnLoad(p) || await bdOwnLoad(p, true);
  return !!p.tile;
}
const bdPrnIco = key => `<i class="bd-prn" style="${key === 'kombain' ? 'background-position:left;' : ''}background-image:url(${key.startsWith(BD_OWN) ? esc(`"${bdUrl(key.slice(BD_OWN.length), BD_LV[0])}"`) : bdPrn(key).url})"></i>`;
// маркер и скотч от a до b: рисуем вдоль оси x, ширина полосы — BD_TAPE_H
function bdStrip(g, p, a, b, w) {
  const s = w / BD_TAPE_H, H = BD_TAPE_H, n = Math.max(.01, Math.hypot(b[0] - a[0], b[1] - a[1]) / s), l = [];
  if (bdIsTape(p)) {   // края зубчиками, как оторван
    const d = Math.min(H * .09, n / 4), N = 8;
    for (let i = 0; i <= N; i++) l.push([i % 2 ? d : 0, H * i / N]);
    for (let i = N; i >= 0; i--) l.push([n - (i % 2 ? d : 0), H * i / N]);
  } else {   // у каждого конца свой скос, до 17° в любую сторону
    const cut = v => Math.max(-n / 3, Math.min(n / 3, ((v & 15) / 15 - .5) * H * .6)), c = cut(p.seed || 0), e = cut((p.seed || 0) >> 4);
    l.push([-c / 2, 0], [c / 2, H], [n + e / 2, H], [n - e / 2, 0]);
  }
  g.translate(...a); g.rotate(Math.atan2(b[1] - a[1], b[0] - a[0])); g.scale(s, s); g.translate(0, -H / 2);
  if (bdIsTape(p)) {
    const cv = p.path && (p.tile || bdOwnTile(p)) || bdPrn(p.print || '').cv, m = g.createPattern(cv, 'repeat');
    m.setTransform(new DOMMatrix().scale(H / cv.height));
    g.fillStyle = m;
  }
  g.beginPath(); for (const q of l) g.lineTo(...q);
  g.closePath(); g.fill();
}
function bdDrawInk(g, p, k) {
  g.save();
  g.strokeStyle = g.fillStyle = bdCol(p.col, !p.brush);
  if (p.brush) g.globalAlpha = bdIsTape(p) ? .92 : .5;
  if (p.brush) { const l = p.live || bdInkPts(p); bdStrip(g, p, l[0], l.at(-1), Math.max(p.fs, 1.2 / k)); g.restore(); return; }
  g.lineWidth = Math.max(p.fs, 1.2 / k); g.lineCap = g.lineJoin = 'round';
  if (p.live) g.stroke(bdCurve(p.live));
  else if (bdIsPen(p)) {
    const m = bdPtsOf(p);
    if (!m.path || m.w !== p.w || m.h !== p.h) { m.path = bdCurve(m.xy.map(([x, y]) => [x * p.w, y * p.h])); m.w = p.w; m.h = p.h; }
    g.translate(p.x, p.y); g.stroke(m.path);
  } else { bdShpPath(g, p); if (p.fill) g.fill(); else g.stroke(); }
  g.restore();
}

// ----- попадание: по самой линии, у закрашенной фигуры и внутри -----
function bdInkPts(p) {
  if (bdIsPen(p)) return bdPtsOf(p).xy.map(([x, y]) => [p.x + x * p.w, p.y + y * p.h]);
  const d = bdInset(p), l = BD_SHAPES[p.shape].map(([x, y]) => [p.x + d + x * (p.w - d * 2), p.y + d + y * (p.h - d * 2)]);
  return [...l, l[0]];
}
function bdInside(l, x, y) {
  let on = false;
  for (let i = 1; i < l.length; i++) { const [ax, ay] = l[i - 1], [bx, by] = l[i]; if (ay > y !== by > y && x < (bx - ax) * (y - ay) / (by - ay) + ax) on = !on; }
  return on;
}
function bdInkHit(p, x, y) {
  const r = Math.max(p.fill ? 0 : p.fs / 2 + 2 / bdv.z, 7 / bdv.z);
  if (x < p.x - r || y < p.y - r || x > p.x + p.w + r || y > p.y + p.h + r) return false;
  const l = bdInkPts(p);
  return !!p.fill && bdInside(l, x, y) || l.some((q, i) => i > 0 && bdSegFar(l[i - 1], q, x, y) <= r);
}
function bdInkCross(p, b) {
  if (!bdCross(p, b)) return false;
  const l = bdInkPts(p);
  return !!p.fill && bdInside(l, b.x0, b.y0) || l.some((q, i) => i > 0 && bdSegCross(l[i - 1], q, b));
}

// ----- мышь -----
function bdInkDown(x, y, px, py) {
  if (!bdRoom(1)) { bdTool('select'); return; }
  const {col, shape, fill, size, brush, print, path, pw, ph} = bd.draw, fs = BD_INKS[brush || ''][size] * bdBig(), box = {x, y, w: BD_THIN, h: BD_THIN};
  bd.act = {k: 'ink', x, y, px, py, on: false, ink: bd.tool === 'shp' ? {kind: 'shp', shape, fill, fs, col, ...box} : {kind: 'pen', ...(brush && {brush}), ...(print && {print}), ...(path && {path, pw, ph}), ...(brush === 'mark' && {seed: 1 + Math.floor(Math.random() * 255)}), live: [[x, y]], fs, col, ...box}};
  bdPaint();
}
// even (Shift): карандаш, маркер и скотч ведут прямую под ровным углом, фигура — с равными сторонами
function bdInkTo(a, list, even) {
  const p = a.ink, [x, y] = list.at(-1);
  if (p.live) {
    if (even) p.live = [p.live[0], bdEven(p.live[0], x, y)];
    else if (p.brush) p.live = [p.live[0], [x, y]];
    else for (const q of list) { const e = p.live.at(-1); if (Math.hypot(q[0] - e[0], q[1] - e[1]) * bdv.z >= 2.5) p.live.push(q); }
  } else {
    let w = Math.abs(x - a.x), h = Math.abs(y - a.y);
    if (even) w = h = Math.max(w, h);
    Object.assign(p, {x: x < a.x ? a.x - w : a.x, y: y < a.y ? a.y - h : a.y, w: Math.max(BD_THIN, w), h: Math.max(BD_THIN, h)});
  }
  bdPaint();
}
function bdInkUp(a) {
  let p = a.ink;
  if (p.brush && Math.hypot(p.live.at(-1)[0] - a.x, p.live.at(-1)[1] - a.y) * bdv.z < 6) { bdPaint(); return; }   // просто щёлкнули: линии нет
  if (p.live) { const {live, fs, col, brush, print, path, pw, ph, seed} = p; p = bdPenMake(live, fs, col, {...(brush && {brush}), ...(print && {print}), ...(path && {path, pw, ph}), ...(seed && {seed})}); }
  else if (!a.on || Math.max(p.w, p.h) * bdv.z < 6) { const s = 160 * bdBig(); Object.assign(p, {x: a.x - s / 2, y: a.y - s / 2, w: s, h: s}); }   // просто щёлкнули
  else { p.w = Math.max(p.w, p.fs); p.h = Math.max(p.h, p.fs); }
  bdMark();
  bdPut([p]);
  if (bdIsPen(p)) bd.sel = new Set(); else bdTool('select');   // карандаш рисует дальше, фигуру сразу можно двигать
  bdChanged();
}

// ----- ластик: стирает целиком линии карандаша, маркера, скотч и штампы; один проход — одна отмена. Закреплённое и всё остальное не трогает -----
const bdErased = (p, x, y) => !p.lock && (bdIsPen(p) ? bdInkHit(p, x, y) : bdIsStp(p) && bdStpHit(p, x, y));
function bdEraDown(x, y) { bd.act = {k: 'era', x, y, on: false, snap: bdSnap()}; bdEraTo(bd.act, [[x, y]]); }
function bdEraTo(a, list) {
  const was = bd.items.length;
  for (const [x, y] of list) {   // мышь идёт рывками: проверяем и путь между точками
    const n = Math.max(1, Math.min(200, Math.ceil(Math.hypot(x - a.x, y - a.y) * bdv.z / 6)));
    for (let i = 1; i <= n; i++) {
      const u = a.x + (x - a.x) * i / n, v = a.y + (y - a.y) * i / n;
      if (bd.items.some(p => bdErased(p, u, v))) bd.items = bd.items.filter(p => !bdErased(p, u, v));
    }
    a.x = x; a.y = y;
  }
  if (bd.items.length !== was) { a.on = true; bdPaint(); }
}
function bdEraUp(a) {
  bd.act = null;
  if (!a.on) return;
  bdMark(a.snap); bdGrpTidy(); bdChanged();
}

// ----- карандаш, маркер, скотч и ластик — одна кнопка дока #bdPen: на ней последний выбранный, остальные в меню у стрелки справа в ней -----
const BD_PENS = {   // инструмент → [клавиша, значок]
  pen: ['P', '<path d="m4 20 1.200-4.800L16 4.400a2 2 0 0 1 2.800 0l.8.8a2 2 0 0 1 0 2.800L8.800 18.800zM14 6.500l3.500 3.500"/>'],
  mark: ['M', '<path d="M9 13.500 16.500 4l4 3.500L13 16.500zM9 13.500 7.500 17l1.700 1.700L13 16.500M4 20.500h7"/>'],
  tape: ['K', '<circle cx="11" cy="11" r="7"/><circle cx="11" cy="11" r="2.600"/><path d="M11 18h9.500v-3"/>'],
  era: ['E', '<path d="m8.500 19-4-4a2 2 0 0 1 0-2.800l8-8a2 2 0 0 1 2.800 0l4.500 4.500a2 2 0 0 1 0 2.800L12.300 19zM9 8l7 7M8.500 19H20"/>'],
};
const bdPenIco = k => `<svg viewBox="0 0 24 24">${BD_PENS[k][1]}</svg>`;
function bdPenSync() {
  const b = $('bdPen');
  if (!BD_PENS[bd.tool] || b.dataset.tool === bd.tool) return;
  b.dataset.tool = bd.tool; b.innerHTML = bdPenIco(bd.tool);
  b.dataset.i18nTitle = b.dataset.i18nAria = `bd.${bd.tool}`;   // при смене языка подпись обновится сама
  b.title = t(`bd.${bd.tool}`); b.setAttribute('aria-label', b.title);
}
const bdPensOn = () => !$('bdPens').classList.contains('hide');
function bdPensShow(on) {
  const el = $('bdPens'), b = $('bdPenMore');
  el.classList.toggle('hide', !on);
  b.setAttribute('aria-expanded', !!on);
  if (!on) return;
  el.innerHTML = Object.keys(BD_PENS).map(k => `<button type="button" role="menuitem" data-pen="${k}"${k === $('bdPen').dataset.tool ? ' class="on"' : ''}>${bdPenIco(k)}<span>${esc(t(`bd.pens.${k}`))}</span><kbd>${BD_PENS[k][0]}</kbd></button>`).join('');
  bdPopAt(el, b.parentNode.getBoundingClientRect());
}
$('bdPenMore').onclick = () => bdPensShow(!bdPensOn());
$('bdPens').addEventListener('click', e => { const b = e.target.closest('[data-pen]'); if (b) { bdPensShow(false); bdTool(b.dataset.pen); } });
document.addEventListener('pointerdown', e => { if (bdPensOn() && !e.target.closest('#bdPens,#bdPenMore')) bdPensShow(false); }, true);
window.addEventListener('resize', () => bdPensShow(false));

// ----- настройки в «Правке» дока: с инструментом говорят, чем рисовать, без него меняют выбранное. Кнопки в обоих случаях одни и те же -----
const bdInked = () => bdDrawing() ? [] : bdFreePicked().filter(bdIsInk);
// что показать: shp — фигуры (вид, контур или заливка), size — номер толщины, thin — толщина ни на что не влияет. null — настраивать нечего
function bdInkNow() {
  const list = bdInked(), d = bd.draw;
  if (bdDrawing()) { const shp = bd.tool === 'shp'; return {shp, shape: d.shape, fill: d.fill, size: d.size, thin: shp && d.fill, print: d.brush === 'tape' ? bdPrnKey(d) : null}; }
  if (!list.length) return null;
  return {shp: list.every(bdIsShp), shape: bdSame(list.map(p => p.shape)), fill: bdSame(list.map(p => !!p.fill)),
    size: [0, 1, 2].findIndex(i => list.every(p => Math.abs(p.fs - bdThick(p)[i] * bdBig()) < .01)), thin: list.every(p => p.fill), print: list.every(bdIsTape) ? bdSame(list.map(bdPrnKey)) ?? 'mix' : null};
}
const bdShpIco = (k, fill) => `<svg viewBox="0 0 24 24"><g${fill ? ' fill="currentColor"' : ''}>${BD_SHP_ICO[k || 'rect']}</g></svg>`;
function bdInkParts() {
  const now = bdInkNow();
  if (!now) return [];
  const btn = (k, name, html, on, off) => { const n = esc(name); return `<button type="button" data-do="${k}"${on ? ' class="on"' : ''}${off ? ' disabled' : ''} aria-pressed="${!!on}" title="${n}" aria-label="${n}">${html}</button>`; };
  const seg = s => `<span class="bd-dock">${s}</span>`;
  return [
    now.print !== null ? `<button type="button" class="bd-kind" data-do="print" aria-haspopup="true" title="${esc(t('bd.print'))}" aria-label="${esc(t('bd.print'))}">${now.print === 'mix' ? '<i class="bd-sw mix"></i>' : bdPrnIco(now.print)}<svg class="bd-more" viewBox="0 0 24 24"><path d="m7 10 5 5 5-5"/></svg></button>` : '',
    now.shp ? `<button type="button" class="bd-kind" data-do="shape" aria-haspopup="true" title="${esc(t('bd.shpKind'))}" aria-label="${esc(t('bd.shpKind'))}">${bdShpIco(now.shape)}<svg class="bd-more" viewBox="0 0 24 24"><path d="m7 10 5 5 5-5"/></svg></button>`
      + seg(btn('line', t('bd.line'), bdShpIco(now.shape), now.fill === false) + btn('fill', t('bd.fill'), bdShpIco(now.shape, true), now.fill === true)) : '',
    seg([0, 1, 2].map(i => btn('size' + i, t(`bd.thick.${i}`), `<svg viewBox="0 0 24 24"><path d="M5 12h14" stroke-width="${[1.5, 3.5, 7][i]}"/></svg>`, i === now.size && !now.thin, now.thin)).join('')),
  ];
}
function bdInkSet(k, v) {
  if (bd.act) return;
  if (bdDrawing()) { bd.draw[k] = v; bdPanels(); return; }
  const list = bdInked(), f = k === 'size' ? 'fs' : k, to = p => k === 'size' ? bdThick(p)[v] * bdBig() : v;
  if (!list.some(p => (p[f] || '') !== (to(p) || ''))) return;
  bdMark();
  for (const p of list) p[f] = to(p);
  bdPanels(); bdPaint();
}
// принт: встроенный {print} или своя картинка {path, pw, ph}
function bdPrnSet({print = '', path, pw, ph}) {
  if (bd.act) return;
  const to = {print, path, pw, ph};
  if (path) bdOwnLast = {path, pw, ph};
  if (bdDrawing()) { if (bdIsTape(bd.draw)) Object.assign(bd.draw, to); bdPanels(); return; }
  const list = bdInked().filter(bdIsTape);
  if (list.every(p => bdPrnKey(p) === bdPrnKey(to))) return;
  bdMark();
  for (const p of list) Object.assign(p, to);
  bdChanged();
}
// свой принт в списке один: у выбранного скотча, иначе последний взятый, иначе последний на доске
let bdOwnLast = null;   // {path, pw, ph}
const bdOwnOne = () => bdInked().find(bdOwnOf) || bdOwnLast || bd.items.findLast(bdOwnOf);
// картинка с диска становится принтом: копия ложится в board-src, как у картинок доски
async function bdOwnAdd(paths) {
  const gen = bdf.gen, r = await api('board-info', {paths: paths.filter(p => BD_IMG.test(p))});
  if (r.error || !r.pics) { say('err', t('bd.noImgTitle'), r.error || ''); return; }
  if (r.bad.length) say('warn', t('bd.badTitle'), nameList(r.bad, n => n).join(', '));
  else if (!r.pics.length) say('warn', t('bd.noImgTitle'), t('bd.formats'));
  const p = r.pics[0];
  if (!p) return;
  bdOwnLast = {path: p.path, pw: p.w, ph: p.h};
  if (gen === bdf.gen) bdPrnSet(bdOwnLast);
}
const bdOwnPick = () => dialog(async () => {
  const r = await api('pick-images');
  if (r.error) alert(r.error);
  if ((r.files || []).length) await bdOwnAdd([r.files[0].path]);
});
// принты скотча у кнопки: выбрал — закрылся
const bdPrnOn = () => !$('bdPrints').classList.contains('hide');
function bdPrnShow(on) {
  const el = $('bdPrints'), b = $('bdBar').querySelector('[data-do=print]');
  el.classList.toggle('hide', !on || !b);
  if (!on || !b) return;
  const now = bdInkNow().print, own = bdOwnOne();
  const one = (k, name) => `<button type="button" data-print="${esc(k)}"${k === now ? ' class="on"' : ''} title="${esc(name)}" aria-label="${esc(name)}">${bdPrnIco(k)}</button>`;
  el.innerHTML = Object.keys(BD_PRINTS).map(k => one(k, t(`bd.prn.${k || 'none'}`))).join('') + (own ? one(bdPrnKey(own), t('bd.prn.own')) : '')
    + `<button type="button" class="bd-prn-add${own ? ' two' : ''}" data-own title="${esc(t('bd.prn.addT'))}"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg><span>${esc(t('bd.prn.add'))}</span></button>`;
  bdPopAt(el, b.getBoundingClientRect());
}
$('bdPrints').addEventListener('click', e => { 
  const b = e.target.closest('[data-print],[data-own]'), k = b?.dataset.print;
  if (!b) return;
  if (k === undefined) bdOwnPick(); else bdPrnSet(k.startsWith(BD_OWN) ? bdOwnOne() : {print: k});
  bdPrnShow(false);
});
document.addEventListener('pointerdown', e => { if (bdPrnOn() && !e.target.closest('#bdPrints,[data-do=print]')) bdPrnShow(false); }, true);
window.addEventListener('resize', () => bdPrnShow(false));
// список фигур у кнопки: выбрал — закрылся
const bdKindOn = () => !$('bdKind').classList.contains('hide');
function bdKindShow(on) {
  const el = $('bdKind'), b = $('bdBar').querySelector('[data-do=shape]');
  el.classList.toggle('hide', !on || !b);
  if (!on || !b) return;
  const now = bdInkNow().shape;
  el.innerHTML = Object.keys(BD_SHAPES).map(k => { const n = esc(t(`bd.shp.${k}`)); return `<button type="button" data-shape="${k}"${k === now ? ' class="on"' : ''} title="${n}" aria-label="${n}">${bdShpIco(k)}</button>`; }).join('');
  bdPopAt(el, b.getBoundingClientRect());
}
$('bdKind').addEventListener('click', e => { const b = e.target.closest('[data-shape]'); if (b) { bdInkSet('shape', b.dataset.shape); bdKindShow(false); } });
document.addEventListener('pointerdown', e => { if (bdKindOn() && !e.target.closest('#bdKind,[data-do=shape]')) bdKindShow(false); }, true);
window.addEventListener('resize', () => bdKindShow(false));
