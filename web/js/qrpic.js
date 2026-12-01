// ---------- «QR-коды»: виды «Картинка» (полутон) и «Нейросеть» (img2img по коду) ----------
// Общее с обычным кодом (qr.js): содержимое, матрица, проверка qr-check, блок выгрузки.
// «Картинка»: картинка под кодом, каждый модуль — точка в центре клетки, «глаза», тайминги и выравнивающие — целиком
// (qrFnMask); цвет точки от картинки под ней (темнее или светлее) или свой. Рисует qrHtPaint (canvas) и qrHtSvg.
// «Нейросеть»: код с серыми модулями в размере модели уходит в очередь генератора (qr-ai, qrai.go), варианты
// лежат во временной папке, каждый проверяется (qr-ai-check); «Починить» ставит точки только туда, где цвет
// под центром модуля неверный, и рисует «глаза» целиком. Вид выключен: QR_AI_ON в qr.js.
const QR_AI_Q = 3;                                  // тихая зона основы для нейросети, модулей
const QR_AI_AMP = .55, QR_AI_NOISE = 90;            // основа: перепад яркости кода (доля) и сила зерна (уровней)
const QR_FIX_DOTS = [.34, .42, .5, .6, .72, .86];    // «Починить»: размер точки по попыткам (доля клетки)
const QR_PIC_SIDE = 1024;                           // картинка хранится квадратом не больше этого
const QR_HT_LONG = 8, QR_HT_BIG = 65;               // с этой версии кода (длинный текст) точке меньше стольких % часто не хватает

// ---------- служебные модули ----------
// центры выравнивающих узоров по версии (ISO 18004, приложение E): от 6 до n-7 с равным шагом, у 32-й шаг 26
function qrAlignPos(v) {
  if (v < 2) return [];
  const cnt = Math.floor(v / 7) + 2, n = 17 + 4 * v;
  const step = v === 32 ? 26 : Math.ceil((n - 13) / (2 * cnt - 2)) * 2;
  const r = [6];
  for (let p = n - 7; r.length < cnt; p -= step) r.splice(1, 0, p);
  return r;
}
// маска n×n: 1 — «глаз» с белой каймой (8×8), 2 — тайминг, 3 — выравнивающий узор
function qrFnMask(n, ver) {
  const m = new Uint8Array(n * n), set = (x, y, v) => { if (x >= 0 && y >= 0 && x < n && y < n && !m[y * n + x]) m[y * n + x] = v; };
  for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) { set(i, j, 1); set(n - 1 - i, j, 1); set(i, n - 1 - j, 1); }
  for (let i = 8; i < n - 8; i++) { set(i, 6, 2); set(6, i, 2); }
  const ap = qrAlignPos(ver), last = ap[ap.length - 1];
  for (const a of ap) {
    for (const b of ap) {
      if ((a === 6 && b === 6) || (a === 6 && b === last) || (a === last && b === 6)) continue;   // там «глаза»
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(a + dx, b + dy, 3);
    }
  }
  return m;
}

// ---------- цвета ----------
const qrLuma = (r, g, b) => (.299 * r + .587 * g + .114 * b) / 255;
const qrRgb = (r, g, b) => '#' + [r, g, b].map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');
// тот же цвет, но не светлее T (тёмный модуль) или не темнее T (светлый): оттенок картинки остаётся
function qrDarker(r, g, b, T = .2) { const L = qrLuma(r, g, b), k = L > T ? T / L : 1; return qrRgb(r * k, g * k, b * k); }
function qrLighter(r, g, b, T = .86) { const L = qrLuma(r, g, b), k = L < T ? (T - L) / Math.max(1 - L, .001) : 0; return qrRgb(r + (255 - r) * k, g + (255 - g) * k, b + (255 - b) * k); }

// средний цвет середины каждой клетки картинки (сетка N×N), кэш по картинке
const qrHtCache = new WeakMap();
function qrHtSample(im, N) {
  let m = qrHtCache.get(im);
  if (!m) { m = new Map(); qrHtCache.set(im, m); }
  if (m.has(N)) return m.get(N);
  const s = 4, W = N * s, cv = document.createElement('canvas');
  cv.width = cv.height = W;
  const g = cv.getContext('2d', {willReadFrequently: true});
  g.imageSmoothingQuality = 'high';
  g.drawImage(im, 0, 0, W, W);
  const d = g.getImageData(0, 0, W, W).data, out = new Uint8ClampedArray(N * N * 3);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let r = 0, gg = 0, b = 0;
      for (let dy = 1; dy <= 2; dy++) for (let dx = 1; dx <= 2; dx++) { const o = ((y * s + dy) * W + x * s + dx) * 4; r += d[o]; gg += d[o + 1]; b += d[o + 2]; }
      const i = (y * N + x) * 3;
      out[i] = r / 4; out[i + 1] = gg / 4; out[i + 2] = b / 4;
    }
  }
  if (m.size > 6) m.clear();
  m.set(N, out);
  return out;
}

// ---------- полутон ----------
// клетки сетки N = n + 2·тихая зона (её модули светлые): {X, Y, dark, full, c}
function qrHtPlan(P) {
  const im = P.src ? qrImg(P.src) : null, n = P.n, q = P.q, N = n + 2 * q, ht = P.ht;
  const smp = im ? qrHtSample(im, N) : null, fn = qrFnMask(n, P.ver), cells = [];
  for (let Y = 0; Y < N; Y++) {
    for (let X = 0; X < N; X++) {
      const x = X - q, y = Y - q, inCode = x >= 0 && y >= 0 && x < n && y < n;
      const dark = inCode && P.rows[y][x] === '1', full = inCode && fn[y * n + x] > 0;
      let c;
      if (ht.col === 'own') c = dark ? ht.dark : ht.light;
      else {
        const i = (Y * N + X) * 3, r = smp ? smp[i] : 232, g = smp ? smp[i + 1] : 232, b = smp ? smp[i + 2] : 232;
        c = dark ? qrDarker(r, g, b) : qrLighter(r, g, b);
      }
      cells.push({X, Y, dark, full, c});
    }
  }
  return {im, N, cells};
}
// canvas: рисуем в точках (без масштаба qrPaint), чтобы размытие подложки считалось в пикселях
function qrHtPaint(g, P, k) {
  const pl = qrHtPlan(P), X0 = P.x * k, Y0 = P.y * k, S = P.s * k, c = S / pl.N, r = c * P.ht.dot / 200;
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  if (pl.im) { g.imageSmoothingQuality = 'high'; g.drawImage(pl.im, X0, Y0, S, S); } else { g.fillStyle = '#e8e8e8'; g.fillRect(X0, Y0, S, S); }
  if (P.ht.halo > 0) {   // подложка: круги цвета точки чуть больше неё, размытые, полупрозрачные
    const w = Math.ceil(S) + 2, off = document.createElement('canvas'), bl = document.createElement('canvas');
    off.width = off.height = bl.width = bl.height = w;
    const o = off.getContext('2d'), hr = r + c * .24;
    for (const e of pl.cells) {
      if (e.full) continue;
      o.fillStyle = e.c; o.beginPath(); o.arc((e.X + .5) * c, (e.Y + .5) * c, hr, 0, 7); o.fill();
    }
    const b = bl.getContext('2d');
    b.filter = `blur(${Math.max(c * .2, .6).toFixed(2)}px)`;
    b.drawImage(off, 0, 0);
    g.globalAlpha = P.ht.halo / 100 * .85;
    g.drawImage(bl, X0, Y0);
    g.globalAlpha = 1;
  }
  const e1 = .5;   // целые клетки чуть внахлёст: без щелей сглаживания между соседями
  for (const e of pl.cells) {
    g.fillStyle = e.c;
    if (e.full) g.fillRect(X0 + e.X * c - e1 / 2, Y0 + e.Y * c - e1 / 2, c + e1, c + e1);
    else { g.beginPath(); g.arc(X0 + (e.X + .5) * c, Y0 + (e.Y + .5) * c, r, 0, 7); g.fill(); }
  }
  g.restore();
}
// SVG: картинка внутри файла, подложка — размытая группа, точки и клетки — пути по цветам
function qrHtSvg(P, defs) {
  const pl = qrHtPlan(P), c = P.s / pl.N, r = c * P.ht.dot / 200, out = [];
  out.push(pl.im ? `<image x="${qrN(P.x)}" y="${qrN(P.y)}" width="${qrN(P.s)}" height="${qrN(P.s)}" preserveAspectRatio="xMidYMid slice" href="${P.src}"/>`
    : `<path fill="#e8e8e8" d="${qrRect(P.x, P.y, P.s, P.s)}"/>`);
  const group = (fn) => {
    const by = new Map();
    for (const e of pl.cells) { const d = fn(e); if (d) by.set(e.c, (by.get(e.c) || '') + d); }
    return [...by].map(([col, d]) => `<path fill="${col}" d="${d}"/>`).join('');
  };
  const cx = e => P.x + (e.X + .5) * c, cy = e => P.y + (e.Y + .5) * c;
  if (P.ht.halo > 0) {
    defs.push(`<filter id="qrHalo" x="-5%" y="-5%" width="110%" height="110%"><feGaussianBlur stdDeviation="${qrN(c * .2)}"/></filter>`);
    out.push(`<g filter="url(#qrHalo)" opacity="${qrN(P.ht.halo / 100 * .85)}">` + group(e => e.full ? '' : qrCircle(cx(e), cy(e), r + c * .24)) + '</g>');
  }
  const e1 = c * .04;   // целые клетки чуть внахлёст, как на canvas: без щелей между соседями
  out.push(group(e => e.full ? qrRect(P.x + e.X * c - e1 / 2, P.y + e.Y * c - e1 / 2, c + e1, c + e1) : qrCircle(cx(e), cy(e), r)));
  return out.join('');
}
function qrHtWarnings() {
  const W = [];
  if (!qr.pic) W.push(t('qr.picNone'));
  if (qr.ht.col === 'own') {
    if (qrRatio(qr.ht.dark, qr.ht.light) < 3) W.push(t('qr.htLow'));
    else if (qrLum(qr.ht.dark) > qrLum(qr.ht.light)) W.push(t('qr.wInvert'));
  }
  if (qr.st.quiet < 2) W.push(t('qr.wQuiet'));
  // только когда проверка уже не прошла (qr.ck): длинному тексту мелких точек не хватает
  if (qr.pic && qr.ck && qr.ck.level !== 'ok' && qr.m.version >= QR_HT_LONG) W.push(t(qr.ht.dot < QR_HT_BIG ? 'qr.htLong' : 'qr.htLongMax', {p: QR_HT_BIG}));
  return W;
}

// ---------- картинка: с диска, перетаскиванием, из галереи («QR-коды» в окне просмотра), по промту ----------
const qrLoadImg = src => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
// файл или Blob → квадрат по центру не больше QR_PIC_SIDE, JPEG (хранится между запусками)
async function qrPicTake(file) {
  if (!file) return;
  try {
    const src = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
    const im = await qrLoadImg(src), w = im.naturalWidth, h = im.naturalHeight, s = Math.min(w, h);
    if (s < 64) throw new Error('small');
    const side = Math.min(QR_PIC_SIDE, s), cv = document.createElement('canvas');
    cv.width = cv.height = side;
    const g = cv.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(im, (w - s) / 2, (h - s) / 2, s, s, 0, 0, side, side);
    qr.pic = cv.toDataURL('image/jpeg', .9);
    storeSet(QR_PIC_KEY, qr.pic);
    qr.mode = 'pic';
    qrPicDraw();
    qrChanged();
  } catch (e) { say('warn', t('qr.picBad'), t('qr.picType')); }
}
function qrPicDraw() {
  const lbl = k => `title="${esc(t(k))}" aria-label="${esc(t(k))}"`;
  $('qrPicThumb').innerHTML = qr.pic ? `<img alt="" src="${qr.pic}"><button type="button" class="qr-picdel" ${lbl('qr.picDel')}>✕</button>`
    : `<button type="button" class="qr-picadd" ${lbl('qr.picAdd')}>+</button>`;
}
// картинка, полутон и промт разом; убранное и сброшенное можно вернуть из плашки
function qrPicSet(s) {
  qr.pic = s.pic; qr.ht = {...s.ht}; qr.picPrompt = s.picPrompt;
  storeSet(QR_PIC_KEY, qr.pic);
  qrPicDraw();
  qrChanged();
}
function qrPicReplace(next, title) {
  const old = {pic: qr.pic, ht: {...qr.ht}, picPrompt: qr.picPrompt};
  qrPicSet({...old, ...next});
  toast({id: 'qrPicUndo', type: 'ok', title: t(title), ttl: 8000, actions: [{t: t('qr.undo'), primary: true, fn: () => qrPicSet(old)}]});
}
// «Сбросить»: без картинки, полутон и промт по умолчанию; идущее рисование по промту отменяется
function qrPicReset() {
  if (qr.picTask) api('gen-cancel', {id: qr.picTask});
  qr.picSeq++; qr.picTask = 0;
  $('qrPicGenSt').classList.add('hide');
  qrPicReplace({pic: '', ht: {...QR_HT0}, picPrompt: ''}, 'qr.picResetDone');
}
const qrPicClean = () => !qr.pic && !qr.picPrompt && !qr.picTask && JSON.stringify(qr.ht) === JSON.stringify(QR_HT0);
// ждать задачу очереди генератора: onTick(задача) на каждый опрос; вернуть законченную (или null — пропала)
async function qrGenWait(id, onTick) {
  for (;;) {
    const r = await api('gen-state');
    const x = r && r.tasks ? r.tasks.find(q => q.id === id) : null;
    if (!x) return null;
    onTick(x);
    if (['done', 'failed', 'cancelled'].includes(x.status)) return x;
    await new Promise(res => setTimeout(res, document.hidden ? 2000 : 800));
  }
}
function qrGenStatus(x) {
  if (x.status === 'queued') return t('qr.aiQueued');
  if (x.status === 'loading') return t('qr.aiLoad');
  if (x.status === 'running') return t(x.count > 1 ? 'qr.aiRun' : 'qr.picRun',{i: x.index + 1, n: x.count, s: x.progress.step || 0, t: x.progress.total || '…'});
  return '';
}
const qrGenFail = x => x && x.status === 'failed' ? t('qr.aiFail') + (x.err ? ': ' + gnErrText(x.errKind).t : '') : t('qr.aiStopped');
// одна картинка по промту через очередь генератора (она ложится и в его галерею, как обычная)
async function qrPicGen() {
  if (qr.picTask) { api('gen-cancel', {id: qr.picTask}); return; }
  const prompt = qr.picPrompt.trim();
  if (!prompt) { $('qrPicPrompt').focus(); return; }
  const seq = qr.picSeq, M = await qrAiModels();
  if (!M.ready) { say('warn', t('qr.aiNoneT'), t('qr.aiNone')); return; }
  if (seq !== qr.picSeq) return;   // пока ждали, нажали «Сбросить»
  const r = await api('gen-add', {model: qr.ai.model, prompt, preset: 'none', ratio: '1:1', count: 1, seed: -1});
  if (r.error) { say('err', t('qr.aiErr'), r.error); return; }
  if (seq !== qr.picSeq) { api('gen-cancel', {id: r.id}); return; }
  const st = $('qrPicGenSt');
  qr.picTask = r.id; st.textContent = t('qr.aiQueued'); st.classList.remove('hide'); qrModeSync();
  const x = await qrGenWait(r.id, x => { if (seq === qr.picSeq) st.textContent = qrGenStatus(x); });
  if (seq !== qr.picSeq) return;
  qr.picTask = 0; qrModeSync();
  if (x && x.status === 'done' && x.images.length) {
    st.classList.add('hide');
    try { await qrPicTake(await (await fetch(mediaUrl(x.images[0]))).blob()); } catch (e) { say('warn', t('qr.picBad'), String(e)); }
  } else st.textContent = qrGenFail(x);
}

// ---------- нейросеть ----------
// установленные модели (gen-info); null — ещё не спрашивали
async function qrAiModels(force) {
  if (qr.models && !force) return qr.models;
  const r = await api('gen-info');
  qr.models = r && !r.error ? {ready: !!r.ready, list: r.models || []} : {ready: false, list: []};
  qrAiModelsDraw();
  return qr.models;
}
function qrAiModelsDraw() {
  const M = qr.models, none = !!M && (!M.ready || !M.list.length);
  $('qrAiNone').classList.toggle('hide', !none);
  $('qrAiSet').classList.toggle('hide', none);
  if (!M) return;
  if (M.list.length && !M.list.some(m => m.id === qr.ai.model)) qr.ai.model = (M.list.find(m => m.arch === 'zimage') || M.list[0]).id;
  const h = M.list.map(m => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');
  if ($('qrAiModel').innerHTML !== h) $('qrAiModel').innerHTML = h;
  $('qrAiModel').value = qr.ai.model;
}
// сторона основы: родное разрешение модели (меньшая сторона), 512–1536, кратно 8
function qrAiSide() {
  const m = qr.models && qr.models.list.find(x => x.id === qr.ai.model), d = (m && m.def) || {};
  return Math.min(Math.max(Math.min(d.width || 1024, d.height || 1024), 512), 1536) & ~7;
}
// основа для модели: код серыми модулями (перепад QR_AI_AMP вокруг середины) и тихой зоной QR_AI_Q, поверх —
// цветное зерно. Замеры на Z-Image Turbo 2026-11-30: по чистому серому коду при силе до 0,6 модель почти копирует
// код, а размытая основа даёт размытую картинку; зерно она превращает в детали и рисует сцену уже при 0,6.
function qrAiBase(M, side) {
  const N = M.size + 2 * QR_AI_Q, c = side / N, cv = document.createElement('canvas');
  cv.width = cv.height = side;
  const g = cv.getContext('2d'), id = g.createImageData(side, side), d = id.data;
  const dk = 128 - 128 * QR_AI_AMP, lt = 128 + 110 * QR_AI_AMP;
  let s = 0x9e3779b9;   // одно и то же зерно: превью не мерцает, одинаковые запросы одинаковы
  const rnd = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) / 4294967296 - .5) * QR_AI_NOISE; };
  for (let py = 0; py < side; py++) {
    const y = Math.floor(py / c) - QR_AI_Q, row = y >= 0 && y < M.size ? M.rows[y] : '';
    for (let px = 0; px < side; px++) {
      const x = Math.floor(px / c) - QR_AI_Q, v = row && x >= 0 && x < M.size && row[x] === '1' ? dk : lt, o = (py * side + px) * 4;
      d[o] = v + rnd(); d[o + 1] = v + rnd(); d[o + 2] = v + rnd(); d[o + 3] = 255;
    }
  }
  g.putImageData(id, 0, 0);
  return cv;
}
const qrAiSel = () => qr.mode === 'ai' && qr.vSel >= 0 ? qr.vars[qr.vSel] || null : null;
// вариант для сохранения: только если сделан для текущего текста кода
const qrAiCur = () => { const v = qrAiSel(); return v && qr.aiText === qr.text ? v : null; };
const QR_RANK = {ok: 0, limit: 1, wait: 2, bad: 3};
function qrAiPick() {   // ничего не выбрано — первый читаемый; не читается ни один — первый, когда проверены все
  if (qrAiSel()) return;
  const i = qr.vars.map((v, i) => i).sort((a, b) => QR_RANK[qr.vars[a].level] - QR_RANK[qr.vars[b].level] || a - b)[0];
  if (i != null && (qr.vars[i].level === 'ok' || qr.vars[i].level === 'limit' || (!qr.aiTask && !qr.vars.some(v => v.level === 'wait')))) qr.vSel = i;
}
function qrAiDrop() {
  const paths = qr.vars.map(v => v.path);
  if (paths.length) api('qr-ai-drop', {paths});
  qr.vars = []; qr.vSel = -1;
}
async function qrAiGo() {
  if (qr.aiTask) { api('gen-cancel', {id: qr.aiTask}); return; }
  if (!qr.m) { say('warn', t('qr.aiNoText'), t('qr.empty')); return; }
  const prompt = qr.ai.prompt.trim();
  if (!prompt) { $('qrAiPrompt').focus(); say('warn', t('qr.aiNoPrompt'), t('qr.aiPh')); return; }
  const models = await qrAiModels();
  if (!models.ready) return;
  qrAiDrop();
  const M = qr.m, side = qrAiSide(), png = await qrB64(await qrBlob(qrAiBase(M, side), 'png'));
  qr.aiText = qr.text; qr.aiGeo = {M, q: QR_AI_Q}; qr.aiN = qr.ai.n;
  const r = await api('qr-ai', {model: qr.ai.model, prompt, strength: qr.ai.str / 100, count: qr.ai.n, png});
  if (r.error) { say('err', t('qr.aiErr'), r.error); return; }
  qr.aiTask = r.id;
  qr.aiMsg = () => t('qr.aiQueued');
  qrModeSync(); qrRender();
  const x = await qrGenWait(r.id, qrAiTick);
  qr.aiTask = 0;
  if (x) qrAiTick(x);
  // итог считается при показе: последние варианты ещё проверяются
  const done = () => { const ok = qr.vars.filter(v => v.level === 'ok' || v.level === 'limit').length, n = qr.vars.length; return n ? t('qr.aiDone', {ok, n}) : ''; };
  qr.aiMsg = x && x.status === 'done' ? done : () => qrGenFail(x) + (qr.vars.length ? ' · ' + done() : '');
  qrAiPick();
  qrModeSync(); qrRender();
}
// опрос очереди: прогресс и новые варианты (каждый сразу на проверку)
function qrAiTick(x) {
  if (!['done', 'failed', 'cancelled'].includes(x.status)) { const s = qrGenStatus(x); qr.aiMsg = () => s; }
  for (const path of x.images || []) {
    if (qr.vars.some(v => v.path === path)) continue;
    const v = {path, url: mediaUrl(path), level: 'wait', ck: null, fixed: ''};
    qr.vars.push(v);
    api('qr-ai-check', {path, want: qr.aiText}).then(ck => {
      v.ck = ck && !ck.error ? ck : null;
      v.level = v.ck ? v.ck.level : 'bad';
      qrAiPick();
      qrRender();
    });
  }
  $('qrAiProg').textContent = qr.aiMsg ? qr.aiMsg() : '';
  qrAiTiles();
}
function qrAiTiles() {
  const box = $('qrAiTiles'), show = qr.mode === 'ai' && (qr.vars.length > 0 || !!qr.aiTask);
  box.classList.toggle('hide', !show);
  if (!show) return;
  const order = qr.vars.map((v, i) => i).sort((a, b) => QR_RANK[qr.vars[a].level] - QR_RANK[qr.vars[b].level] || a - b);
  const mark = {ok: '✓', limit: '!', bad: '✕', wait: '…'};
  const wait = qr.aiTask ? Math.max(0, (qr.aiN || qr.ai.n) - qr.vars.length) : 0;
  const h = order.map(i => {
    const v = qr.vars[i], tip = t(v.level === 'wait' ? 'qr.ck.wait' : 'qr.ck.' + v.level) + (v.fixed ? ' · ' + t('qr.aiFixedT') : '');
    return `<button type="button" class="qr-tile ${v.level}${i === qr.vSel ? ' on' : ''}" data-i="${i}" title="${esc(tip)}" aria-label="${esc(tip)}"><img alt="" src="${v.fixed || v.url}"><i class="${v.level}">${mark[v.level]}</i></button>`;
  }).join('') + '<span class="qr-tile wait">…</span>'.repeat(wait);
  if (box.innerHTML !== h) box.innerHTML = h;
}
// превью «Нейросети»: выбранный вариант крупно или основа, по которой рисует модель
async function qrAiRender(seq) {
  const cv = $('qrCv'), g = cv.getContext('2d'), v = qrAiSel();
  qrAiShow();
  if (v) {
    let im;
    try { im = await qrLoadImg(v.fixed || v.url); } catch (e) { return; }
    if (seq !== qr.seq) return;
    cv.width = cv.height = QR_PV;
    g.imageSmoothingQuality = 'high';
    g.drawImage(im, 0, 0, QR_PV, QR_PV);
    $('qrInfo').textContent = t('qr.aiInfo', {i: qr.vSel + 1, n: qr.vars.length}) + (v.fixed ? ' · ' + t('qr.aiFixedT') : '');
    qrCheckShow(v.ck || (v.level === 'wait' ? 'wait' : null));
  } else {
    const base = qrAiBase(qr.m, QR_PV);
    cv.width = cv.height = QR_PV;
    g.drawImage(base, 0, 0);
    $('qrInfo').textContent = t('qr.aiBase');
    qrCheckShow(null);
  }
  $('qrPv').classList.remove('empty');
  qrWarnShow(qr.vars.length && qr.aiText !== qr.text ? [t('qr.aiStale')] : []);
  qrButtons();
}
// плитки, «Починить» и строка состояния — по виду и выбранному варианту
function qrAiShow() {
  qrAiTiles();
  const v = qrAiSel(), row = qr.mode === 'ai' && !!v && (v.level === 'bad' || v.level === 'limit' || !!v.fixed);
  $('qrAiRow').classList.toggle('hide', !row);
  if (row) {
    $('qrAiFix').disabled = !!qr.fixing || qr.aiText !== qr.text;
    $('qrAiFix').textContent = t(v.fixed ? 'qr.aiUnfix' : 'qr.aiFix');
    $('qrAiFixSt').textContent = qr.fixing ? t('qr.aiFixing') : v.fixMsg ? v.fixMsg() : '';
  }
  $('qrAiProg').textContent = qr.mode === 'ai' && qr.aiMsg ? qr.aiMsg() : '';
}
// «Починить»: точки только в модули, где цвет под центром неверный, «глаза» и выравнивающий узор целиком
// (без узора сетка сканера на текстуре уплывает с мелких точек); не прочиталось — точки крупнее и порог строже
async function qrAiFix() {
  const v = qrAiSel();
  if (!v || qr.fixing || !qr.aiGeo) return;
  if (v.fixed) {   // «Как было»
    v.fixed = ''; v.fixMsg = null; v.ck = v.ck0 || v.ck; v.level = v.ck ? v.ck.level : 'bad';
    qrRender();
    return;
  }
  qr.fixing = true; qrAiShow();
  try {
    const im = await qrLoadImg(v.url), W = im.naturalWidth, H = im.naturalHeight;
    const {M, q} = qr.aiGeo, n = M.size, N = n + 2 * q, cw = W / N, chh = H / N;
    const src = document.createElement('canvas');
    src.width = W; src.height = H;
    const sg = src.getContext('2d', {willReadFrequently: true});
    sg.drawImage(im, 0, 0);
    const d = sg.getImageData(0, 0, W, H).data, fn = qrFnMask(n, M.version), cells = [];
    for (let Y = 0; Y < N; Y++) {
      for (let X = 0; X < N; X++) {
        const x = X - q, y = Y - q, inCode = x >= 0 && y >= 0 && x < n && y < n;
        // круг вокруг центра клетки, куда может попасть сканер: средний цвет и худшие точки (15% самых тёмных
        // и самых светлых). На зернистой картинке среднее в порядке, а отдельные точки у центра — нет.
        const cx = (X + .5) * cw, cy = (Y + .5) * chh, rr = Math.max(1, Math.min(cw, chh) * .3), Ls = [];
        let r = 0, g = 0, b = 0;
        for (let py = Math.floor(cy - rr); py <= cy + rr; py++) {
          for (let px = Math.floor(cx - rr); px <= cx + rr; px++) {
            if (px < 0 || py < 0 || px >= W || py >= H || (px - cx) ** 2 + (py - cy) ** 2 > rr * rr) continue;
            const o = (py * W + px) * 4; r += d[o]; g += d[o + 1]; b += d[o + 2]; Ls.push(qrLuma(d[o], d[o + 1], d[o + 2]));
          }
        }
        const k = Ls.length || 1;
        Ls.sort((a, b) => a - b);
        const lo = Ls.length ? Ls[Math.floor(Ls.length * .15)] : 0, hi = Ls.length ? Ls[Math.floor(Ls.length * .85)] : 1;
        const fv = inCode ? fn[y * n + x] : 0;
        cells.push({X, Y, dark: inCode && M.rows[y][x] === '1', whole: fv === 1 || fv === 3, rgb: [r / k, g / k, b / k], lo, hi});
      }
    }
    // первая «Читается»; если ни одной — первая «На пределе» (точки мельче — картинку видно лучше)
    let got = null, lim = null;
    for (let tr = 0; tr < QR_FIX_DOTS.length && !got; tr++) {
      const dot = QR_FIX_DOTS[tr], thD = .45 - tr * .03, thL = .55 + tr * .03;
      const cv = document.createElement('canvas');
      cv.width = W; cv.height = H;
      const g = cv.getContext('2d');
      g.drawImage(im, 0, 0);
      let cnt = 0;
      for (const e of cells) {
        const col = e.dark ? qrDarker(...e.rgb) : qrLighter(...e.rgb);
        g.fillStyle = col;
        if (e.whole) { g.fillRect(e.X * cw - .25, e.Y * chh - .25, cw + .5, chh + .5); continue; }   // «глаза» и выравнивающий узор
        if (e.dark ? e.hi <= thD : e.lo >= thL) continue;
        g.beginPath(); g.ellipse((e.X + .5) * cw, (e.Y + .5) * chh, cw * dot / 2, chh * dot / 2, 0, 0, 7); g.fill();
        cnt++;
      }
      const ck = await api('qr-check', {png: await qrB64(await qrBlob(cv, 'png')), want: qr.aiText});
      if (ck && !ck.error && ck.level === 'ok') got = {cv, ck, cnt, dot};
      else if (ck && !ck.error && ck.level === 'limit' && !lim) lim = {cv, ck, cnt, dot};
    }
    got = got || lim;
    if (got) {
      v.ck0 = v.ck0 || v.ck;
      v.fixed = got.cv.toDataURL('image/png'); v.ck = got.ck; v.level = got.ck.level;
      const n = got.cnt, p = Math.round(got.dot * 100);
      v.fixMsg = () => t('qr.aiFixed', {n, p});
    } else v.fixMsg = () => t('qr.aiFixNo');
  } catch (e) { v.fixMsg = () => t('qr.aiFixNo'); }
  qr.fixing = false;
  qrRender();
}
// выбранный вариант нужного размера (починенный, если чинили)
async function qrAiCanvas(v, side, opaque) {
  const im = await qrLoadImg(v.fixed || v.url), cv = document.createElement('canvas');
  cv.width = cv.height = side;
  const g = cv.getContext('2d');
  if (opaque) { g.fillStyle = '#ffffff'; g.fillRect(0, 0, side, side); }
  g.imageSmoothingQuality = 'high';
  g.drawImage(im, 0, 0, side, side);
  return cv;
}
async function qrAiFile(v) {
  if (qr.fmt === 'svg') {   // картинка внутри SVG (PNG не больше 2048 точек)
    const s = qr.size, href = (await qrAiCanvas(v, Math.min(s, 2048), false)).toDataURL('image/png');
    return {ext: 'svg', data: `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}"><image width="${s}" height="${s}" href="${href}"/></svg>`};
  }
  const cv = await qrAiCanvas(v, qr.size, qr.fmt === 'jpg');
  return {ext: qr.fmt, data: await qrB64(await qrBlob(cv, qr.fmt))};
}

// ---------- панель ----------
const qrDec = v => String(v).replace('.', lang === 'ru' ? ',' : '.');
// блоки по виду и значения полей «Картинки» и «Нейросети» (из qrSync)
function qrModeSync() {
  const m = qr.mode, hide = (id, h) => $(id).classList.toggle('hide', h), ht = qr.ht;
  $('qrMode').querySelectorAll('[data-v]').forEach(b => b.classList.toggle('on', b.dataset.v === m));
  hide('qrPicCard', m !== 'pic');
  hide('qrAiCard', m !== 'ai');
  for (const id of ['qrStyleCard', 'qrDotsCard', 'qrEyesCard', 'qrLogoCard']) hide(id, m !== 'plain');
  hide('qrBgCard', m === 'ai');
  hide('qrFrameCard', m === 'ai');
  document.querySelector('#qrContent .qr-bsw').classList.toggle('hide', m === 'ai');
  $('qrHtDot').value = ht.dot; slFill($('qrHtDot')); $('qrHtDotV').textContent = ht.dot + '%';
  $('qrHtHalo').value = ht.halo; slFill($('qrHtHalo')); $('qrHtHaloV').textContent = ht.halo + '%';
  $('qrHtCol').querySelectorAll('[data-v]').forEach(b => b.classList.toggle('on', b.dataset.v === ht.col));
  for (const [id, k] of [['qrHtDark', 'dark'], ['qrHtLight', 'light']]) {
    if (!cpSame($(id).value, ht[k])) $(id).value = ht[k];
    $(id).classList.toggle('hide', ht.col !== 'own');
  }
  if (document.activeElement !== $('qrPicPrompt')) $('qrPicPrompt').value = qr.picPrompt;
  $('qrPicGen').textContent = t(qr.picTask ? 'qr.stop' : 'qr.picGen');
  $('qrPicReset').disabled = qrPicClean();
  if (document.activeElement !== $('qrAiPrompt')) $('qrAiPrompt').value = qr.ai.prompt;
  $('qrAiN').querySelectorAll('[data-v]').forEach(b => b.classList.toggle('on', +b.dataset.v === qr.ai.n));
  $('qrAiStr').value = qr.ai.str; slFill($('qrAiStr')); $('qrAiStrV').textContent = qrDec(qr.ai.str / 100);
  $('qrAiGo').textContent = t(qr.aiTask ? 'qr.aiStop' : 'qr.aiGo');
  $('qrAiGo').classList.toggle('primary', !qr.aiTask);
  if (QR_AI_ON && m !== 'plain' && !qr.models) qrAiModels();
}
qrSeg('qrMode', v => { qr.mode = v; qrChanged(); });
qrSeg('qrHtCol', v => { qr.ht.col = v; qrChanged(); });
qrSeg('qrAiN', v => { qr.ai.n = +v; qrSave(); qrModeSync(); });
$('qrHtDot').addEventListener('input', e => { qr.ht.dot = +e.target.value; qrChanged(); });
$('qrHtHalo').addEventListener('input', e => { qr.ht.halo = +e.target.value; qrChanged(); });
for (const [id, k] of [['qrHtDark', 'dark'], ['qrHtLight', 'light']]) {
  cpField($(id), {alpha: false, live: v => { qr.ht[k] = v; qrChanged(); }, done: () => { qr.ht[k] = $(id).value; qrChanged(); }});
}
$('qrPicOpen').addEventListener('click', () => $('qrPicFile').click());
$('qrPicThumb').addEventListener('click', e => { if (e.target.closest('.qr-picdel')) qrPicReplace({pic: ''}, 'qr.picGone'); else if (e.target.closest('.qr-picadd')) $('qrPicFile').click(); });
$('qrPicReset').addEventListener('click', qrPicReset);
$('qrPicFile').addEventListener('change', async () => { const f = $('qrPicFile').files[0]; $('qrPicFile').value = ''; await qrPicTake(f); });
$('qrPicGal').addEventListener('click', () => { setTab('gen'); ggOpen(true); });
$('qrPicPrompt').addEventListener('input', e => { qr.picPrompt = e.target.value; qrSave(); qrModeSync(); });
$('qrPicPrompt').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); qrPicGen(); } });
$('qrPicGen').addEventListener('click', qrPicGen);
$('qrAiPrompt').addEventListener('input', e => { qr.ai.prompt = e.target.value; qrSave(); });
$('qrAiModel').addEventListener('change', e => { qr.ai.model = e.target.value; qrSave(); if (!qr.vars.length) qrRender(); });
$('qrAiStr').addEventListener('input', e => { qr.ai.str = +e.target.value; qrSave(); qrModeSync(); });
$('qrAiGo').addEventListener('click', qrAiGo);
$('qrAiToGen').addEventListener('click', () => setTab('gen'));
$('qrAiFix').addEventListener('click', qrAiFix);
$('qrAiTiles').addEventListener('click', e => { const b = e.target.closest('[data-i]'); if (b) { qr.vSel = +b.dataset.i; qrRender(); } });

// ---------- запуск (обычный код и оба вида) ----------
// рисование по промту в «Картинке» включается вместе с видом «Нейросеть»
if (QR_AI_ON) for (const el of [$('qrMode').querySelector('[data-v="ai"]'), $('qrModeQAi'), $('qrPicGenRow')]) el.classList.remove('hide');
qrLoad();
qrShapesDraw();
qrFieldsDraw();
qrBatchHelp();
qrLogosDraw();
qrPicDraw();
qrPresetsDraw();
qrSync();
qrRender();
// смена языка в настройках: всё, что собирает код (поля, значки, плитки, подписи под кодом)
function qrRelang() { qrShapesDraw(); qrFieldsDraw(); qrBatchHelp(); qrLogosDraw(); qrPicDraw(); qrPresetsDraw(); qrAiModelsDraw(); qrSync(); qrRender(); }
