// ---------- вкладка «Доска»: рисование и подгрузка ----------
// Поле — один canvas. Картинки рисуются копиями 256…2048 (board.go) по масштабу, вблизи поверх копии ложатся плитки оригинала
// из worker. Предел памяти зависит от компьютера. Кадры идут медленно — на время движения поле рисуется в меньшем разрешении.
// Кадры запрашиваются, только пока есть что делать (bdWake): открытая доска в покое процессор не занимает.
const BD_LV = [256, 512, 1024, 2048], BD_TS = 1024;   // BD_TS — сторона плитки оригинала
const BD_SETTLE = 120;                 // через сколько мс после остановки грузить крупное
const BD_PAR = 4;                      // загрузок сразу: у окна всего 6 соединений с программой, опросу тоже нужно
const BD_LADDER = [1, .75, .5, .35];   // разрешение поля в движении
const BD_ZMIN = .02, BD_ZMAX = 8;
const bdv = {
  cv: $('bdCanvas'), cx: $('bdCanvas').getContext('2d', {alpha: false}),
  x: 0, y: 0, z: 1,                    // левый верхний угол поля и масштаб
  W: 0, H: 0, D: 1, res: 1,
  dirty: true, raf: 0, last: 0, frame: 0,
  moved: -1e9, mot: -1e9,              // когда двигали поле; когда двигали хоть что-нибудь
  low: 0, win: [], good: 0, skip: 10, patience: 240,   // подбор разрешения (bdAdapt)
  soft: null,                          // видеокарты нет: всё рисует процессор
  pics: new Map(), bytes: 0, limit: 250 << 20, busy: 0, ready: [],
  wk: null, wbusy: false, inbox: [], tileWait: false,
  col: {}, dots: null,
  guides: null,                        // что показывает магнит (boardsnap.js)
};
const bdRank = l => l || 1e9;
const bdSize = b => b.width * b.height * 4;
const bdUrl = (path, l) => location.origin + '/board-img?t=' + TOKEN + '&l=' + l + '&p=' + encodeURIComponent(path);

// ----- картинки в памяти: одна на файл, сколько бы раз он ни лежал на доске -----
// im: размер копии → ImageBitmap, tl: 'x,y' → плитка, ld: что грузится, bad: что прочитать не вышло
function bdPic(p) {
  let c = bdv.pics.get(p.path);
  if (!c) bdv.pics.set(p.path, c = {path: p.path, pw: p.pw, ph: p.ph, im: new Map(), tl: new Map(), ld: null, bad: new Set(), used: 0, alpha: false});
  return c;
}
function bdFree(map, key, b) { bdv.bytes -= bdSize(b); b.close(); map.delete(key); }
function bdPicDrop(c, keepSmall) {
  for (const [l, b] of c.im) if (!keepSmall || l !== BD_LV[0]) bdFree(c.im, l, b);
  for (const [k, m] of c.tl) bdFree(c.tl, k, m.b);
}
function bdPicsSync() {
  const imgs = bd.items.filter(bdIsImg), on = new Set(imgs.map(p => p.path));
  for (const [path, c] of bdv.pics) if (!on.has(path)) { bdPicDrop(c); bdv.pics.delete(path); }
  for (const p of imgs) bdPic(p);
}
const bdVis = p => p.x + p.w > bdv.x && p.y + p.h > bdv.y && p.x < bdv.x + bdv.W / bdv.z && p.y - (bdIsSec(p) ? BD_PILL.up / bdv.z : 0) < bdv.y + bdv.H / bdv.z;
// какая копия нужна предмету при этом масштабе; 0 — оригинал
function bdWant(p) {
  const px = Math.max(p.w, p.h) * bdv.z * bdv.D, full = Math.max(p.pw, p.ph);
  for (const l of BD_LV) if (l < full && l >= px * .9) return l;
  return 0;
}
const bdTop = c => BD_LV.findLast(l => l < Math.max(c.pw, c.ph)) ?? BD_LV[0];   // самая крупная копия, какая есть
function bdBest(c, want) {
  const w = bdRank(want); let up = 0, dn = 0;
  for (const l of c.im.keys()) { if (l >= w) { if (!up || l < up) up = l; } else if (l > dn) dn = l; }
  return c.im.get(up || dn);
}
// плитки оригинала, которые видны
function bdTiles(p) {
  const k = p.pw / p.w, out = [];
  const x0 = Math.max(0, (bdv.x - p.x) * k), y0 = Math.max(0, (bdv.y - p.y) * k);
  const x1 = Math.min(p.pw, (bdv.x + bdv.W / bdv.z - p.x) * k), y1 = Math.min(p.ph, (bdv.y + bdv.H / bdv.z - p.y) * k);
  for (let y = Math.floor(y0 / BD_TS) * BD_TS; y < y1; y += BD_TS)
    for (let x = Math.floor(x0 / BD_TS) * BD_TS; x < x1; x += BD_TS) out.push([x, y, Math.min(BD_TS, p.pw - x), Math.min(BD_TS, p.ph - y)]);
  return out;
}

// ----- worker: раскодировать оригинал не на главном потоке и отдать только нужные плитки -----
const BD_WORKER = `let url = '', big = null, tm;
const drop = () => { if (big) big.close(); big = null; url = ''; };
onmessage = async e => {
  const {path, src, tiles} = e.data;
  clearTimeout(tm);
  let bad = false;
  try {
    if (url !== src) {
      drop();
      const r = await fetch(src);
      if (!r.ok) throw 0;
      big = await createImageBitmap(await r.blob());
      url = src;
    }
    for (const [x, y, w, h] of tiles) { const b = await createImageBitmap(big, x, y, w, h); postMessage({path, x, y, b}, [b]); }
  } catch (er) { bad = true; }
  tm = setTimeout(drop, 2000);   // большой оригинал не держать дольше 2 с
  postMessage({path, done: true, bad});
};`;
function bdAskTiles(c, tiles) {
  if (!bdv.wk) {
    const src = URL.createObjectURL(new Blob([BD_WORKER], {type: 'text/javascript'}));
    bdv.wk = new Worker(src);
    URL.revokeObjectURL(src);
    bdv.wk.onmessage = e => {
      const m = e.data;
      if (m.done) { bdv.wbusy = false; bdv.busy--; if (m.bad) bdv.pics.get(m.path)?.bad.add(0); }
      else if (tab !== 'board') m.b.close();
      else bdv.inbox.push(m);
      bdWake();
    };
  }
  bdv.wbusy = true; bdv.busy++;
  bdv.wk.postMessage({path: c.path, src: bdUrl(c.path, 0), tiles});
}
// без видеокарты каждая перерисовка дорогая: плитки показываем пачкой, когда пришли все
const bdSlow = () => bdv.soft || bdv.low > 0;

async function bdLoad(c, l) {
  bdv.busy++; c.ld = l;
  try {
    const r = await fetch(bdUrl(c.path, l));
    if (!r.ok) throw 0;
    const blob = await r.blob(), b = await createImageBitmap(blob);
    await new Promise(ok => { bdv.ready.push([bdSize(b), ok]); bdWake(); });
    if (bdv.pics.get(c.path) !== c || c.im.has(l) || tab !== 'board' && l !== BD_LV[0]) { b.close(); return; }   // пока грузили, картинку убрали или ушли с вкладки
    c.alpha = blob.type === 'image/png';
    c.im.set(l, b); bdv.bytes += bdSize(b); c.used = bdv.frame; bdv.dirty = true;
  } catch (er) {
    c.bad.add(l); bdv.dirty = true;
  } finally { bdv.busy--; c.ld = null; bdWake(); }
}
// не больше 12 МБ новых картинок за кадр: иначе рывок
function bdRelease(all) {
  let left = all ? Infinity : 12e6;
  while (bdv.ready.length && left > 0) { const [n, ok] = bdv.ready.shift(); left -= n; ok(); }
}
// что догрузить и что выбросить; true — в следующем кадре есть что ещё выбросить
function bdPump() {
  const calm = performance.now() - bdv.moved > BD_SETTLE;
  const mx = bdv.x + bdv.W / 2 / bdv.z, my = bdv.y + bdv.H / 2 / bdv.z;
  for (let n = 0; n < 2 && bdv.inbox.length; n++) {
    const m = bdv.inbox.shift(), c = bdv.pics.get(m.path), k = m.x + ',' + m.y;
    if (!c || c.tl.has(k)) { m.b.close(); continue; }
    c.tl.set(k, m); bdv.bytes += bdSize(m.b);
    if (!bdSlow()) bdv.dirty = true;
  }
  if (!bdv.inbox.length && !bdv.wbusy && bdv.tileWait) { bdv.tileWait = false; bdv.dirty = true; }
  // что нужно видимым: копия и плитки
  const need = new Map();
  for (const p of bd.items) {
    if (!bdIsImg(p) || !bdVis(p)) continue;
    const c = bdPic(p), w = bdWant(p), far = Math.hypot(p.x + p.w / 2 - mx, p.y + p.h / 2 - my);
    let n = need.get(c);
    if (!n) need.set(c, n = {l: 0, tiles: new Map(), far});
    n.far = Math.min(n.far, far);
    n.l = Math.max(n.l, w || bdTop(c));
    if (!w) for (const q of bdTiles(p)) n.tiles.set(q[0] + ',' + q[1], q);
  }
  if (calm && !bdv.wbusy && !bdv.inbox.length) {
    for (const [c, n] of [...need].sort((a, b) => a[1].far - b[1].far)) {
      if (c.bad.has(0)) continue;
      const ask = [...n.tiles].filter(([k]) => !c.tl.has(k)).map(([, q]) => q);
      if (ask.length) { bdv.tileWait = true; bdAskTiles(c, ask); break; }
    }
  }
  const load = [];
  for (const c of bdv.pics.values()) {
    if (c.ld != null || c.bad.has(BD_LV[0])) continue;
    const n = need.get(c);
    if (!c.im.has(BD_LV[0])) load.push([n ? n.far : 1e12, c, BD_LV[0]]);
    else if (n && !c.im.has(n.l) && !c.bad.has(n.l) && (n.l <= 1024 || calm)) load.push([1e9 + n.far, c, n.l]);
  }
  load.sort((a, b) => a[0] - b[0]);
  for (const [, c, l] of load) { if (bdv.busy >= BD_PAR) break; bdLoad(c, l); }
  // предел памяти: плитки, которые не нужны; затем крупные копии, самые давние первыми. Мелкая копия остаётся всегда
  for (const c of bdv.pics.values()) {
    if (!c.tl.size) continue;
    const use = need.get(c)?.tiles;
    if (bdv.bytes > bdv.limit || !use?.size) for (const [k, m] of c.tl) if (!use?.has(k)) bdFree(c.tl, k, m.b);
  }
  if (bdv.bytes <= bdv.limit) return false;
  const old = [];
  for (const c of bdv.pics.values()) {
    const n = need.get(c);
    for (const l of c.im.keys()) if (l !== BD_LV[0] && !(n && (l === n.l || !c.im.has(n.l)))) old.push([c.used, -l, c, l]);
  }
  old.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (const [, , c, l] of old.slice(0, 2)) bdFree(c.im, l, c.im.get(l));   // не больше двух за кадр: иначе рывок
  return old.length > 2;
}

// ----- разрешение поля в движении: по медиане кадра, одиночный рывок не повод -----
function bdAdapt(dt) {
  const on = performance.now() - bdv.mot < 180;
  if (dt && on && (bdv.res !== 1 || bdv.low === 0)) {
    if (bdv.skip > 0) bdv.skip--;
    else {
      const w = bdv.win;
      w.push(dt); if (w.length > 8) w.shift();
      const m = w.slice().sort((a, b) => a - b)[w.length >> 1];
      if ((w.length === 8 || w.length > 2 && m > 80) && m > 24 && bdv.low < BD_LADDER.length - 1) {
        bdv.low = Math.min(BD_LADDER.length - 1, bdv.low + (m > 60 ? 2 : 1));
        bdv.win = [];
        if (bdv.good > 0 && bdv.good < 240) bdv.patience = Math.min(7200, bdv.patience * 2);   // рано вернули чёткость: в следующий раз ждём дольше
        bdv.good = 0;
      } else if (bdv.low && m < 18.5 && ++bdv.good > bdv.patience) { bdv.low--; bdv.good = 1; bdv.win = []; }
    }
  }
  const r = on ? BD_LADDER[bdv.low] : 1;
  if (r !== bdv.res) { bdv.res = r; bdResize(); bdv.skip = 2; bdv.win = []; }
}
function bdResize() {
  const box = $('boardView');
  bdv.W = box.clientWidth; bdv.H = box.clientHeight; bdv.D = devicePixelRatio * bdv.res;
  const w = Math.max(1, Math.round(bdv.W * bdv.D)), h = Math.max(1, Math.round(bdv.H * bdv.D));
  if (bdv.cv.width !== w || bdv.cv.height !== h) { bdv.cv.width = w; bdv.cv.height = h; }
  bdv.dirty = true;
}
// видеокарты нет, рисует процессор: сразу начинаем с половинного разрешения
function bdSoftCheck() {
  try {
    const g = document.createElement('canvas').getContext('webgl');
    if (!g) return true;
    const e = g.getExtension('WEBGL_debug_renderer_info'), name = String(g.getParameter(e ? e.UNMASKED_RENDERER_WEBGL : g.RENDERER));
    g.getExtension('WEBGL_lose_context')?.loseContext();
    return /swiftshader|basic render|software|llvmpipe/i.test(name);
  } catch (er) { return true; }
}

// ----- кадр -----
function bdTheme() {
  const s = getComputedStyle(document.documentElement), v = k => s.getPropertyValue(k).trim();
  bdv.col = {bg: v('--bg'), dot: v('--bd-dot'), wait: v('--s3'), bad: v('--dim'), sel: v('--accs'), tx: v('--tx'), guide: v('--bd-guide')};
  bdv.light = document.documentElement.dataset.theme === 'light';
  const c = document.createElement('canvas'), g = c.getContext('2d');
  c.width = c.height = 48;
  g.fillStyle = bdv.col.bg; g.fillRect(0, 0, 48, 48);
  g.fillStyle = bdv.col.dot; g.beginPath(); g.arc(24, 24, 2.2, 0, 7); g.fill();
  bdv.dots = bdv.cx.createPattern(c, 'repeat');
  bdPalette(null); bdPanels();   // цвета на плашке
  bdPaint();
}
function bdDrawTiles(c, p) {
  const cx = bdv.cx, k = bdv.z * bdv.D, q = p.w / p.pw, X = v => Math.round((p.x + v * q - bdv.x) * k), Y = v => Math.round((p.y + v * q - bdv.y) * k);
  cx.save(); cx.setTransform(1, 0, 0, 1, 0, 0);   // края плиток по целым точкам: без швов
  for (const m of c.tl.values()) { const x = X(m.x), y = Y(m.y); cx.drawImage(m.b, x, y, X(m.x + m.b.width) - x, Y(m.y + m.b.height) - y); }
  cx.restore();
}
// ----- текст: переносы считаются при шрифте 100, поэтому строки одни и те же при любом масштабе и размере -----
const BD_LH = 1.35, BD_FONT = '"Segoe UI", sans-serif';   // BD_LH — высота строки в шрифтах
// где можно перенести строку: после пробела, косой черты, дефиса и тире, у смайлика и иероглифа. Повторяет поле ввода, иначе текст прыгал бы после правки
const BD_WIDE = '\\p{Extended_Pictographic}\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}';
const BD_BREAK = new RegExp('(?<=\\s)(?=\\S)|(?<=[^\\s:/]/)(?=[^\\x00-\\x7f])(?=\\p{L})|(?<=\\S[?!–])(?=\\p{L})|(?<=\\S-)(?=[\\p{L}\\d])|(?<=\\S—)(?=\\S)|(?<=\\S)(?=—)'
  + `|(?<=[^\\s\\u200d])(?=[${BD_WIDE}])|(?<=[${BD_WIDE}]\\ufe0f?)(?=[^\\s\\ufe0f\\u200d\\p{Emoji_Modifier}.,!?:;)»])`, 'u');
const bdTx = {g: new OffscreenCanvas(1, 1).getContext('2d'), lines: new Map()};
const bdTextW = s => { bdTx.g.font = '100px ' + BD_FONT; return bdTx.g.measureText(s).width; };
const bdTextWide = p => Math.max(...p.text.split('\n').map(bdTextW)) * p.fs / 100;
function bdLines(p) {
  const wide = Math.max(1, Math.round((p.w - bdPad(p) * 2) / p.fs * 100));
  let m = bdTx.lines.get(p.text);
  if (!m) { if (bdTx.lines.size > 500) bdTx.lines.clear(); bdTx.lines.set(p.text, m = new Map()); }
  let out = m.get(wide);
  if (out) return out;
  m.set(wide, out = []);
  const fits = s => bdTextW(s.trimEnd()) <= wide + 2;
  for (const par of p.text.split('\n')) {
    let line = '';
    for (const word of par.split(BD_BREAK)) {
      if (fits(line + word)) { line += word; continue; }
      if (line.trim()) out.push(line.trimEnd());
      line = word;
      while (!fits(line) && line.length > 1) {   // длинная ссылка: режем по буквам
        let n = line.length;
        while (n > 1 && !fits(line.slice(0, n))) n = Math.max(1, Math.min(n - 1, Math.floor(n * wide / bdTextW(line.slice(0, n)))));
        if (/[\ud800-\udbff]/.test(line[n - 1])) n++;
        out.push(line.slice(0, n)); line = line.slice(n);
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}
// k — точек экрана в единице поля
function bdDrawText(g, p, k) {
  const pad = bdPad(p), note = bdIsNote(p);
  if (note) bdDrawNote(g, p, k);
  if (g === bdv.cx && bd.edit?.p === p) return;   // буквы сейчас в поле ввода
  let list = bdLines(p);
  if (note) list = list.slice(0, Math.max(0, Math.floor((p.h - pad * 2) / (p.fs * BD_LH) + .01)));   // чужой файл: лишнее за край стикера не вылезает
  g.save();
  g.translate(p.x + pad, p.y + pad); g.scale(p.fs / 20, p.fs / 20);
  g.fillStyle = note ? BD_INK : bdCol(p.col, true); g.font = '20px ' + BD_FONT;
  const tiny = p.fs * k < 3.5;   // не прочитать: вместо букв полоски
  if (tiny) g.globalAlpha = .4;
  list.forEach((s, i) => { if (tiny) g.fillRect(0, i * 20 * BD_LH + 9, Math.min((p.w - pad * 2) * 20 / p.fs, s.length * 10), 9); else g.fillText(s, 0, i * 20 * BD_LH + 20); });
  g.restore();
}
function bdDraw() {
  const cx = bdv.cx, k = bdv.z * bdv.D, col = bdv.col;
  bdv.frame++;
  cx.setTransform(1, 0, 0, 1, 0, 0);
  if (bdv.z >= .1) {   // шаг точек на экране от 20 до 40 px, при сильном отдалении точек нет
    let s = 24; while (s * bdv.z < 20) s *= 2; while (s * bdv.z >= 40) s /= 2;
    const f = s * k / 48;
    bdv.dots.setTransform(new DOMMatrix([f, 0, 0, f, -bdv.x * k, -bdv.y * k]));
    cx.fillStyle = bdv.dots;
  } else cx.fillStyle = col.bg;
  cx.fillRect(0, 0, bdv.cv.width, bdv.cv.height);
  cx.setTransform(k, 0, 0, k, -bdv.x * k, -bdv.y * k);
  cx.imageSmoothingQuality = bdv.res < 1 ? 'low' : 'medium';
  for (const p of bd.items) {
    if (!bdVis(p)) continue;
    if (!bdIsImg(p)) { bdDrawItem(cx, p, k, bdv.D); continue; }
    const c = bdPic(p), w = bdWant(p), b = bdBest(c, w);
    c.used = bdv.frame;
    const tiles = !w && c.tl.size > 0;
    const whole = tiles && c.alpha && bdTiles(p).every(q => c.tl.has(q[0] + ',' + q[1]));   // прозрачную дважды не рисуем: края станут толще
    if (b && !whole) cx.drawImage(b, p.x, p.y, p.w, p.h);
    else if (!b) {
      cx.fillStyle = col.wait; cx.fillRect(p.x, p.y, p.w, p.h);
      if (c.bad.has(BD_LV[0])) { cx.strokeStyle = col.bad; cx.lineWidth = 1.5 / bdv.z; cx.beginPath(); cx.moveTo(p.x, p.y); cx.lineTo(p.x + p.w, p.y + p.h); cx.moveTo(p.x + p.w, p.y); cx.lineTo(p.x, p.y + p.h); cx.stroke(); }
    }
    if (tiles && (!c.alpha || whole)) bdDrawTiles(c, p);
  }
  cx.strokeStyle = col.sel; cx.lineWidth = 2 / bdv.z;
  for (const p of bd.items) if (bd.sel.has(p.id) && bdVis(p)) cx.strokeRect(p.x - 1 / bdv.z, p.y - 1 / bdv.z, p.w + 2 / bdv.z, p.h + 2 / bdv.z);
  const g = bdGrips();
  if (g) {   // общая рамка и углы, за которые меняют размер
    if (bd.sel.size > 1) { cx.lineWidth = 1 / bdv.z; cx.strokeRect(g.x0, g.y0, g.x1 - g.x0, g.y1 - g.y0); }
    const s = Math.min(4.5 / bdv.z, Math.max(2.5 / bdv.z, Math.min(g.x1 - g.x0, g.y1 - g.y0) / 6));   // у низкой строки углы меньше, чтобы не закрыть текст
    cx.lineWidth = 1.5 / bdv.z; cx.fillStyle = '#fff';
    for (const [x, y] of bdCorners(g)) { cx.beginPath(); cx.roundRect(x - s, y - s, s * 2, s * 2, 2 / bdv.z); cx.fill(); cx.stroke(); }
  }
  if (bdv.guides) bdDrawGuides(bdv.guides);
  bdSizeTag(); bdBarPlace(); bdEditPlace();
}
function bdPaint() { bdv.dirty = true; bdWake(); }
function bdWake() { if (!bdv.raf && tab === 'board') { bdv.last = 0; bdv.raf = requestAnimationFrame(bdLoop); } }
function bdLoop(at) {
  bdv.raf = 0;
  if (tab !== 'board') return;
  const dt = bdv.last ? at - bdv.last : 0;
  if (!dt) bdv.skip = Math.max(bdv.skip, 2);
  bdAdapt(dt); bdRelease();
  const more = bdPump();
  if (bdv.dirty) { bdv.dirty = false; bdDraw(); }
  const now = performance.now();
  if (more || bdv.dirty || bdv.busy || bdv.ready.length || bdv.inbox.length || bd.act || now - bdv.moved < 300 || now - bdv.mot < 300) {
    bdv.last = at; bdv.raf = requestAnimationFrame(bdLoop);
  }
}

// ----- камера -----
function bdTouch() { bdv.moved = bdv.mot = performance.now(); bdZoomText(); bdPaint(); }
// (px, py) — точка поля на экране, которая остаётся на месте
function bdZoomTo(z, px = bdv.W / 2, py = bdv.H / 2) {
  const x = bdv.x + px / bdv.z, y = bdv.y + py / bdv.z;
  bdv.z = Math.min(BD_ZMAX, Math.max(BD_ZMIN, z));
  bdv.x = x - px / bdv.z; bdv.y = y - py / bdv.z;
  bdTouch();
}
const bdHead = list => list.some(bdIsSec) ? 96 : 70;   // у раздела сверху табличка с названием
// max — крупнее не показывать
function bdFit(list = bd.items, max = 1) {
  if (!list.length) { bdv.z = 1; bdv.x = bdv.y = 0; bdTouch(); return; }
  const b = bdBox(list), top = bdHead(list), bot = 90, side = 40;   // место под панели
  const z = Math.min(max, (bdv.W - side * 2) / (b.x1 - b.x0), (bdv.H - top - bot) / (b.y1 - b.y0));
  bdv.z = Math.min(BD_ZMAX, Math.max(BD_ZMIN, z));
  bdv.x = (b.x0 + b.x1) / 2 - bdv.W / 2 / bdv.z;
  bdv.y = (b.y0 + b.y1) / 2 - (top + (bdv.H - top - bot) / 2) / bdv.z;
  bdTouch();
}
// показать предметы, если они не видны целиком: по возможности только сдвинуть поле
function bdReveal(list) {
  const b = bdBox(list), z = bdv.z, W = bdv.W / z, H = bdv.H / z, top = bdHead(list) / z, bot = 90 / z, side = 40 / z;
  if (b.x0 >= bdv.x && b.y0 >= bdv.y && b.x1 <= bdv.x + W && b.y1 <= bdv.y + H) return;
  if (b.x1 - b.x0 > W - side * 2 || b.y1 - b.y0 > H - top - bot) { bdFit(list); return; }
  bdv.x = Math.min(b.x0 - side, Math.max(b.x1 + side - W, bdv.x));
  bdv.y = Math.min(b.y0 - top, Math.max(b.y1 + bot - H, bdv.y));
  bdTouch();
}
// другая доска: из памяти уходит всё, вместе с worker, где мог остаться целый оригинал
function bdWipe() {
  bdActCancel();
  bdRelease(true);
  if (bdv.wk) { bdv.wk.terminate(); bdv.wk = null; }
  if (bdv.wbusy) { bdv.wbusy = false; bdv.busy--; }
  bdv.tileWait = false;
  for (const m of bdv.inbox.splice(0)) m.b.close();
  for (const c of bdv.pics.values()) bdPicDrop(c);
  bdv.pics.clear();
}
// уход с вкладки: крупные копии и плитки из памяти, мелкие остаются — вернёшься, доска видна сразу
function bdRest() {
  bdRelease(true);
  for (const m of bdv.inbox.splice(0)) m.b.close();
  for (const c of bdv.pics.values()) bdPicDrop(c, true);
}
new ResizeObserver(() => { if (tab === 'board') { bdResize(); bdv.dirty = false; bdDraw(); bdWake(); } }).observe($('boardView'));
window.addEventListener('resize', () => { if (tab === 'board') { bdResize(); bdWake(); } });   // другой монитор: сменился масштаб экрана
new MutationObserver(bdTheme).observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});
