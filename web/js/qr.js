// ---------- «QR-коды» в «Утилитах» ----------
// Матрицу кода и проверку читаемости делает Go (qr.go: qr-make, qr-check), рисует страница.
// Геометрия одна на всё: пути в формате SVG (в модулях кода), canvas берёт их через Path2D, SVG — как есть.
// Обычный код — просто вид по умолчанию (QR_STYLE0); всё оформление на той же панели, превью сразу.
const QR_KEY = 'k9000.qr', QR_STYLES_KEY = 'k9000.qrStyles', QR_LOGOS_KEY = 'k9000.qrLogos';
const QR_LOGOS_N = 6, QR_STYLES_N = 12, QR_CHECK_MAX = 1200, QR_PV = 800;
const QR_KINDS = ['url', 'text', 'wifi', 'vcard', 'email', 'tel', 'sms', 'geo', 'event'];
// поля по видам: [ключ, вид поля, варианты]; подписи — qr.f.<ключ>
const QR_FIELDS = {
  url: [['url', 'text']],
  text: [['text', 'area']],
  wifi: [['ssid', 'text'], ['wpass', 'text'], ['wsec', 'sel', ['WPA', 'WEP', 'nopass']], ['whid', 'check']],
  vcard: [['cname', 'text'], ['corg', 'text'], ['ctitle', 'text'], ['cphone', 'tel'], ['cemail', 'email'], ['csite', 'text'], ['caddr', 'text']],
  email: [['mto', 'email'], ['msubj', 'text'], ['mbody', 'area']],
  tel: [['phone', 'tel']],
  sms: [['sphone', 'tel'], ['stext', 'area']],
  geo: [['lat', 'text'], ['lon', 'text']],
  event: [['ename', 'text'], ['eloc', 'text'], ['estart', 'datetime-local'], ['eend', 'datetime-local'], ['edesc', 'area']],
};
// главное поле вида: в пакете без заголовка вся строка идёт в него, из него же имя файла
const QR_MAIN = {url: 'url', text: 'text', wifi: 'ssid', vcard: 'cname', email: 'mto', tel: 'phone', sms: 'sphone', geo: 'lat', event: 'ename'};
// заголовки столбцов CSV, которые понимаем: ключ поля, подпись поля и синонимы qr.col.<ключ> на обоих языках
// (таблицу могли собрать в другом языке интерфейса). Синонимы в словаре через «|».
const qrWords = key => [I18N.ru, I18N.en].flatMap(d => (d[key] || '').toLowerCase().split('|')).filter(Boolean);
const qrAlias = k => [k, ...qrWords('qr.f.' + k), ...qrWords('qr.col.' + k)];
const QR_DOTS = ['square', 'round', 'circle', 'diamond', 'star', 'blob', 'hbar', 'vbar'];
const QR_EYE_O = ['square', 'round', 'circle', 'drop'];
const QR_EYE_I = ['square', 'round', 'circle', 'diamond', 'drop'];
const QR_STYLE0 = {dot: 'square', dotC: '#000000', eyeO: 'square', eyeI: 'square', eyeOC: '#000000', eyeIC: '#000000', eyeSame: true,
  bg: '#ffffff', bgClear: false, quiet: 4, frame: 'none', frameText: '', frameC: '#000000', frameTC: '#ffffff',
  logoSize: 20, logoPad: 'square', logoPadC: '#ffffff'};
// вид «Картинка» (полутон, qrpic.js): точка — доля клетки в %, подложка — сила ореола в %, цвета от картинки или свои
const QR_HT0 = {dot: 45, halo: 50, col: 'pic', dark: '#141414', light: '#ffffff'};
// вид «Нейросеть»: промт, модель (id из gen-info), сила в % (0,6 по умолчанию), сколько вариантов
const QR_AI0 = {prompt: '', model: '', str: 60, n: 4};
// «Нейросеть» пока выключена: true — снова видны кнопка вида и её подсказка, сохранённый вид 'ai' принимается
const QR_AI_ON = false;
const QR_MODES = QR_AI_ON ? ['plain', 'pic', 'ai'] : ['plain', 'pic'], QR_PIC_KEY = 'k9000.qrPic';
const qrLin = (a, b, p = [0, 0, 1, 1]) => ({g: 'lin', stops: [{at: 0, c: a}, {at: 1, c: b}], p});
const qrRad = (a, b) => ({g: 'rad', stops: [{at: 0, c: a}, {at: 1, c: b}], p: [.5, .5, 1, .5]});
// готовые стили: всё, чего нет, берётся из QR_STYLE0; у каждого точки заметно темнее фона
const QR_PRESETS = [
  ['classic', {}],
  ['soft', {dot: 'round', eyeO: 'round', eyeI: 'round'}],
  ['dots', {dot: 'circle', eyeO: 'circle', eyeI: 'circle'}],
  ['liquid', {dot: 'blob', eyeO: 'round', eyeI: 'round', dotC: '#1d3557'}],
  ['ocean', {dot: 'round', eyeO: 'drop', eyeI: 'drop', dotC: qrLin('#0b3d91', '#0f766e')}],
  ['berry', {dot: 'circle', eyeO: 'round', eyeI: 'circle', dotC: qrRad('#7e1d4f', '#3b0a45')}],
  ['lines', {dot: 'vbar', eyeO: 'round', eyeI: 'circle', dotC: '#222222'}],
  ['stars', {dot: 'star', eyeO: 'circle', eyeI: 'circle', dotC: '#3b0764', eyeSame: false, eyeOC: '#3b0764', eyeIC: '#b45309'}],
  ['craft', {dot: 'diamond', eyeO: 'square', eyeI: 'diamond', dotC: '#5b3a1a', bg: '#fbf3e6', frame: 'box', frameC: '#5b3a1a', frameTC: '#fbf3e6'}],
  ['brand', {dot: 'round', eyeO: 'drop', eyeI: 'round', dotC: '#3a2a12', eyeSame: false, eyeOC: '#3a2a12', eyeIC: '#b7791f', frame: 'under', frameC: '#3a2a12'}],
];

const qr = {
  kind: 'url', f: {url: ''}, batch: false, list: '', st: {...QR_STYLE0}, logo: '', fmt: 'png', size: 1024, ecc: 'auto', dir: '',
  mode: 'plain', ht: {...QR_HT0}, pic: '', picPrompt: '', ai: {...QR_AI0}, vars: [], vSel: -1, aiTask: 0, aiText: '', aiGeo: null, models: null, picTask: 0, picSeq: 0, aim: null,
  m: null, mKey: '', text: '', seq: 0, ck: null, ckSeq: 0, ckT: 0, saveT: 0, busy: false, stop: false, imgs: new Map(), sample: null,
};

// ---------- состояние ----------
function qrLoad() {
  try {
    const o = JSON.parse(storeGet(QR_KEY) || '{}');
    if (QR_KINDS.includes(o.kind)) qr.kind = o.kind;
    if (o.f && typeof o.f === 'object') qr.f = o.f;
    qr.batch = !!o.batch;
    if (typeof o.list === 'string') qr.list = o.list.slice(0, 200000);
    qr.st = qrStyleOk(o.st);
    if (typeof o.logo === 'string' && o.logo.startsWith('data:image/')) qr.logo = o.logo;
    if (['png', 'svg', 'jpg', 'webp'].includes(o.fmt)) qr.fmt = o.fmt;
    if (Number.isFinite(o.size)) qr.size = Math.min(Math.max(Math.round(o.size), 64), 8192);
    if (['auto', 'L', 'M', 'Q', 'H'].includes(o.ecc)) qr.ecc = o.ecc;
    if (typeof o.dir === 'string') qr.dir = o.dir;
    if (QR_MODES.includes(o.mode)) qr.mode = o.mode;
    qr.ht = qrHtOk(o.ht);
    if (QR_AI_ON && typeof o.picPrompt === 'string') qr.picPrompt = o.picPrompt.slice(0, 400);
    if (o.ai && typeof o.ai === 'object') {
      if (typeof o.ai.prompt === 'string') qr.ai.prompt = o.ai.prompt.slice(0, 1000);
      if (typeof o.ai.model === 'string') qr.ai.model = o.ai.model;
      if (Number.isFinite(o.ai.str)) qr.ai.str = Math.min(Math.max(Math.round(o.ai.str / 5) * 5, 30), 90);
      if ([4, 6, 8].includes(o.ai.n)) qr.ai.n = o.ai.n;
    }
    const pic = storeGet(QR_PIC_KEY);
    if (typeof pic === 'string' && pic.startsWith('data:image/')) qr.pic = pic;
  } catch (e) {}
}
function qrHtOk(s) {
  const o = {...QR_HT0};
  if (!s || typeof s !== 'object') return o;
  if (Number.isFinite(s.dot)) o.dot = Math.min(Math.max(Math.round(s.dot), 25), 70);
  if (Number.isFinite(s.halo)) o.halo = Math.min(Math.max(Math.round(s.halo), 0), 100);
  if (['pic', 'own'].includes(s.col)) o.col = s.col;
  o.dark = cpValid(s.dark, o.dark, false); o.light = cpValid(s.light, o.light, false);
  return o;
}
function qrSave() {
  clearTimeout(qr.saveT);
  qr.saveT = setTimeout(() => storeSet(QR_KEY, JSON.stringify({kind: qr.kind, f: qr.f, batch: qr.batch, list: qr.list, st: qr.st,
    logo: qr.logo, fmt: qr.fmt, size: qr.size, ecc: qr.ecc, dir: qr.dir, mode: qr.mode, ht: qr.ht, picPrompt: qr.picPrompt, ai: qr.ai})), 300);
}
// стиль из хранилища или из «Моих стилей»: чужое и битое заменяется значением по умолчанию
function qrStyleOk(s) {
  const o = {...QR_STYLE0};
  if (!s || typeof s !== 'object') return o;
  const pick = (k, list) => { if (list.includes(s[k])) o[k] = s[k]; };
  pick('dot', QR_DOTS); pick('eyeO', QR_EYE_O); pick('eyeI', QR_EYE_I);
  pick('frame', ['none', 'under', 'box', 'top']); pick('logoPad', ['none', 'square', 'round', 'circle']);
  for (const k of ['dotC', 'eyeOC', 'eyeIC', 'bg']) o[k] = cpValidG(s[k], o[k]);
  for (const k of ['frameC', 'frameTC', 'logoPadC']) o[k] = cpValid(s[k], o[k], true);
  o.eyeSame = s.eyeSame !== false; o.bgClear = !!s.bgClear;
  if (Number.isFinite(s.quiet)) o.quiet = Math.min(Math.max(Math.round(s.quiet), 0), 8);
  if (Number.isFinite(s.logoSize)) o.logoSize = Math.min(Math.max(Math.round(s.logoSize), 10), 30);
  if (typeof s.frameText === 'string') o.frameText = s.frameText.slice(0, 40);
  return o;
}
const qrStyles = () => { try { return (JSON.parse(storeGet(QR_STYLES_KEY)) || []).map(qrStyleOk).slice(0, QR_STYLES_N); } catch (e) { return []; } };
const qrLogos = () => { try { return (JSON.parse(storeGet(QR_LOGOS_KEY)) || []).filter(s => typeof s === 'string' && s.startsWith('data:image/')).slice(0, QR_LOGOS_N); } catch (e) { return []; } };
// логотип только у обычного кода; пакета у «Нейросети» нет (одна картинка — один код)
const qrLogoOn = () => qr.mode === 'plain' && !!qr.logo;
const qrBatchOn = () => qr.batch && qr.mode !== 'ai';
// картинка и нейросеть съедают часть модулей: запас по умолчанию H
const qrEccOf = () => qr.ecc === 'auto' ? (qrLogoOn() || qr.mode !== 'plain' ? 'H' : 'M') : qr.ecc;

// ---------- содержимое ----------
const qrEsc = s => String(s).replace(/([\\;,:"])/g, '\\$1');                                  // Wi-Fi
const qrVEsc = s => String(s).replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');   // vCard, событие
// дата из поля или из таблицы: 2026-12-01T10:00, 2026-12-01 10:00, 01.12.2026 10:00 → 20261201T100000
function qrDay(y, m, d, h, mi) {
  const p = v => v.padStart(2, '0');
  if (+m < 1 || +m > 12 || +d < 1 || +d > 31 || +h > 23 || +mi > 59) return '';
  return y + p(m) + p(d) + (h ? `T${p(h)}${mi}00` : '');
}
function qrDate(s) {
  s = String(s || '').trim();
  let m = s.match(/^(\d{4})[-\/.](\d\d?)[-\/.](\d\d?)(?:[T ]+(\d\d?):(\d\d))?/);
  if (m) return qrDay(m[1], m[2], m[3], m[4], m[5]);
  m = s.match(/^(\d\d?)\.(\d\d?)\.(\d{4})(?:,?\s+(\d\d?):(\d\d))?/);
  if (m) return qrDay(m[3], m[2], m[1], m[4], m[5]);
  return '';
}
// текст кода по полям вида; пусто — кодировать нечего
function qrPayload(kind, f) {
  const v = k => String(f[k] == null ? '' : f[k]).trim();
  switch (kind) {
    case 'url': { let u = v('url'); if (u && (!/^[a-z][a-z0-9+.-]*:/i.test(u) || /^[a-z0-9.-]+:\d+(?:[\/?#]|$)/i.test(u) && !/^(?:tel|sms|smsto|callto|geo):/i.test(u))) u = 'https://' + u; return u; }
    case 'text': return String(f.text || '').trim() ? String(f.text) : '';
    case 'wifi': {
      if (!v('ssid')) return '';
      const sec = ['WPA', 'WEP', 'nopass'].includes(f.wsec) ? f.wsec : 'WPA';
      return `WIFI:T:${sec};S:${qrEsc(v('ssid'))};` + (sec !== 'nopass' ? `P:${qrEsc(v('wpass'))};` : '') + (f.whid ? 'H:true;' : '') + ';';
    }
    case 'vcard': {
      if (!v('cname') && !v('cphone') && !v('cemail') && !v('corg')) return '';
      const parts = v('cname').split(/\s+/).filter(Boolean), first = parts.shift() || '', last = parts.join(' ');
      const L = ['BEGIN:VCARD', 'VERSION:3.0', `N:${qrVEsc(last)};${qrVEsc(first)};;;`, `FN:${qrVEsc(v('cname') || v('corg'))}`];
      if (v('corg')) L.push('ORG:' + qrVEsc(v('corg')));
      if (v('ctitle')) L.push('TITLE:' + qrVEsc(v('ctitle')));
      if (v('cphone')) L.push('TEL;TYPE=CELL:' + v('cphone').replace(/[^\d+]/g, ''));
      if (v('cemail')) L.push('EMAIL:' + v('cemail'));
      if (v('csite')) L.push('URL:' + v('csite'));
      if (v('caddr')) L.push('ADR:;;' + qrVEsc(v('caddr')) + ';;;;');
      L.push('END:VCARD');
      return L.join('\n');
    }
    case 'email': {
      if (!v('mto')) return '';
      const q = [];
      if (v('msubj')) q.push('subject=' + encodeURIComponent(v('msubj')));
      if (v('mbody')) q.push('body=' + encodeURIComponent(v('mbody')));
      return 'mailto:' + v('mto') + (q.length ? '?' + q.join('&') : '');
    }
    case 'tel': { const p = v('phone').replace(/[^\d+*#]/g, ''); return p ? 'tel:' + p : ''; }
    case 'sms': { const p = v('sphone').replace(/[^\d+]/g, ''); return p ? `SMSTO:${p}:${v('stext')}` : ''; }
    case 'geo': {
      let la = v('lat'), lo = v('lon');
      const m = la.match(/^(-?\d+(?:[.,]\d+)?)\s*[,; ]\s*(-?\d+(?:[.,]\d+)?)$/);   // пару целиком вставили в одно поле
      if (m && !lo) { la = m[1]; lo = m[2]; }
      la = la.replace(',', '.'); lo = lo.replace(',', '.');
      if (la === '' || lo === '' || !isFinite(+la) || !isFinite(+lo) || Math.abs(+la) > 90 || Math.abs(+lo) > 180) return '';
      return `geo:${+la},${+lo}`;
    }
    case 'event': {
      if (!v('ename') || ['estart', 'eend'].some(k => v(k) && !qrDate(v(k)))) return '';   // непонятная дата в таблице: строка с ошибкой, а не событие без даты
      const L = ['BEGIN:VEVENT', 'SUMMARY:' + qrVEsc(v('ename'))];
      if (qrDate(v('estart'))) L.push('DTSTART:' + qrDate(v('estart')));
      if (qrDate(v('eend'))) L.push('DTEND:' + qrDate(v('eend')));
      if (v('eloc')) L.push('LOCATION:' + qrVEsc(v('eloc')));
      if (v('edesc')) L.push('DESCRIPTION:' + qrVEsc(v('edesc')));
      L.push('END:VEVENT');
      return L.join('\n');
    }
  }
  return '';
}

// ---------- пакет: строки или CSV ----------
function qrSplitCsv(line, d) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"' && cur.trim() === '') { q = true; cur = ''; }
    else if (c === d) { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out.map(s => s.trim());
}
// строки таблицы: перенос внутри кавычек строку не рвёт. Кавычку не закрыли — делим просто по строкам
function qrRecords(text, d) {
  const out = []; let from = 0, q = false, start = true;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') i++; else q = false; } }
    else if (c === '"' && start) q = true;
    else if (c === '\n') { out.push(text.slice(from, i).replace(/\r$/, '')); from = i + 1; start = true; }
    else if (c === d) start = true;
    else if (c.trim()) start = false;
  }
  if (q) return text.split(/\r?\n/).filter(l => l.trim());
  out.push(text.slice(from));
  return out.filter(l => l.trim());
}
// заголовок столбца → ключ поля текущего вида (или file); не узнали — ''
function qrColKey(h, kind) {
  h = h.trim().toLowerCase();
  if (qrAlias('file').includes(h)) return 'file';
  for (const [k] of QR_FIELDS[kind]) if (qrAlias(k).includes(h)) return k;
  return '';
}
// строки пакета: [{f, name}]. Первая строка с узнанными заголовками — CSV, иначе каждая строка — главное поле
function qrRows(kind = qr.kind, text = qr.list) {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) return [];
  const first = lines[0], cnt = c => qrSplitCsv(first, c).length - 1;
  const d = ['\t', ';', ','].sort((a, b) => cnt(b) - cnt(a))[0];
  const head = cnt(d) > 0 ? qrSplitCsv(first, d).map(h => qrColKey(h, kind)) : lines.length > 1 ? [qrColKey(first, kind)] : [];
  const main = QR_MAIN[kind];
  if (cnt(d) < 1 && head[0] !== main) head.length = 0;   // один столбец: заголовок только с названием главного поля
  if (head.some(k => k && k !== 'file')) {
    return qrRecords(text, d).slice(1).map(l => {
      const cells = qrSplitCsv(l, d), f = {};
      head.forEach((k, i) => { if (k && cells[i] != null) f[k] = cells[i]; });
      if (kind === 'wifi' && f.wsec) f.wsec = qrWords('qr.col.nopass').includes(f.wsec.toLowerCase()) ? 'nopass' : /wep/i.test(f.wsec) ? 'WEP' : 'WPA';
      return {f, name: f.file || f[main] || ''};
    });
  }
  return lines.map(l => ({f: {[main]: kind === 'text' ? l : l.trim()}, name: l.trim()}));
}

// ---------- геометрия: пути SVG в модулях, начало — левый верхний модуль кода ----------
const qrN = v => +v.toFixed(3);
const qrRect = (x, y, w, h) => `M${qrN(x)} ${qrN(y)}h${qrN(w)}v${qrN(h)}h${qrN(-w)}z`;
// прямоугольник со своим скруглением у каждого угла: [лв, пв, пн, лн]
function qrRR(x, y, w, h, r) {
  const [a, b, c, d] = r.map(v => Math.min(v, w / 2, h / 2)), A = (rr, x1, y1) => rr ? `A${qrN(rr)} ${qrN(rr)} 0 0 1 ${qrN(x1)} ${qrN(y1)}` : `L${qrN(x1)} ${qrN(y1)}`;
  return `M${qrN(x + a)} ${qrN(y)}H${qrN(x + w - b)}${A(b, x + w, y + b)}V${qrN(y + h - c)}${A(c, x + w - c, y + h)}H${qrN(x + d)}${A(d, x, y + h - d)}V${qrN(y + a)}${A(a, x + a, y)}z`;
}
const qrCircle = (cx, cy, r) => `M${qrN(cx - r)} ${qrN(cy)}a${qrN(r)} ${qrN(r)} 0 1 0 ${qrN(2 * r)} 0a${qrN(r)} ${qrN(r)} 0 1 0 ${qrN(-2 * r)} 0z`;
const qrDiamond = (cx, cy, h) => `M${qrN(cx)} ${qrN(cy - h)}L${qrN(cx + h)} ${qrN(cy)}L${qrN(cx)} ${qrN(cy + h)}L${qrN(cx - h)} ${qrN(cy)}z`;
function qrStar(cx, cy, R) {
  let d = '';
  for (let i = 0; i < 10; i++) {
    const r = i % 2 ? R * .45 : R, a = -Math.PI / 2 + i * Math.PI / 5;
    d += (i ? 'L' : 'M') + qrN(cx + r * Math.cos(a)) + ' ' + qrN(cy + r * Math.sin(a));
  }
  return d + 'z';
}
// угол «глаза», который смотрит в середину кода: у формы «Капля» он острый
const qrEyes = n => [[0, 0, 2], [n - 7, 0, 3], [0, n - 7, 1]];   // x, y, номер угла [лв, пв, пн, лн]
function qrEyeOuter(shape, x, y, k) {
  if (shape === 'round') return qrRR(x, y, 7, 7, [2, 2, 2, 2]) + qrRR(x + 1, y + 1, 5, 5, [1.2, 1.2, 1.2, 1.2]);
  if (shape === 'circle') return qrCircle(x + 3.5, y + 3.5, 3.5) + qrCircle(x + 3.5, y + 3.5, 2.5);
  if (shape === 'drop') { const r = [3, 3, 3, 3], ri = [2, 2, 2, 2]; r[k] = 0; ri[k] = 0; return qrRR(x, y, 7, 7, r) + qrRR(x + 1, y + 1, 5, 5, ri); }
  return qrRect(x, y, 7, 7) + qrRect(x + 1, y + 1, 5, 5);
}
function qrEyeInner(shape, x, y, k) {
  if (shape === 'round') return qrRR(x + 2, y + 2, 3, 3, [1, 1, 1, 1]);
  if (shape === 'circle') return qrCircle(x + 3.5, y + 3.5, 1.5);
  if (shape === 'diamond') return qrDiamond(x + 3.5, y + 3.5, 1.9);
  if (shape === 'drop') { const r = [1.5, 1.5, 1.5, 1.5]; r[k] = 0; return qrRR(x + 2, y + 2, 3, 3, r); }
  return qrRect(x + 2, y + 2, 3, 3);
}
// точки кода (без «глаз» и места под логотип); dark(x, y) — модуль тёмный и рисуется
function qrDotsPath(n, shape, dark) {
  const P = [];
  if (shape === 'hbar' || shape === 'vbar') {
    const h = shape === 'hbar';
    for (let a = 0; a < n; a++) {
      for (let b = 0; b < n;) {
        const on = i => h ? dark(i, a) : dark(a, i);
        if (!on(b)) { b++; continue; }
        let e = b;
        while (e < n && on(e)) e++;
        const len = e - b;
        P.push(h ? qrRR(b + .08, a + .1, len - .16, .8, [.4, .4, .4, .4]) : qrRR(a + .1, b + .08, .8, len - .16, [.4, .4, .4, .4]));
        b = e;
      }
    }
    return P.join('');
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (!dark(x, y)) continue;
      switch (shape) {
        case 'round': P.push(qrRR(x + .05, y + .05, .9, .9, [.3, .3, .3, .3])); break;
        case 'circle': P.push(qrCircle(x + .5, y + .5, .46)); break;
        case 'diamond': P.push(qrDiamond(x + .5, y + .5, .55)); break;
        case 'star': P.push(qrStar(x + .5, y + .5, .62)); break;
        case 'blob': {   // скругляется только угол, у которого нет соседей с обеих сторон
          const u = dark(x, y - 1), d = dark(x, y + 1), l = dark(x - 1, y), r = dark(x + 1, y);
          P.push(qrRR(x, y, 1, 1, [!u && !l ? .5 : 0, !u && !r ? .5 : 0, !d && !r ? .5 : 0, !d && !l ? .5 : 0]));
          break;
        }
        default: P.push(qrRect(x, y, 1, 1));
      }
    }
  }
  return P.join('');
}

// ---------- раскладка: тихая зона, рамка, подпись, логотип (всё в модулях) ----------
function qrLayout(n, st, logo) {
  const q = st.quiet, W = n + 2 * q, fr = st.frame;
  const bw = fr === 'box' || fr === 'top' ? Math.max(W * .04, 1) : 0;
  const band = fr === 'none' ? 0 : Math.max(W * .17, 3.5);
  const w = W + 2 * bw, h = W + 2 * bw + band;
  const cx = bw, cy = fr === 'top' ? bw + band : bw;
  const L = {n, q, W, w, h, cx, cy, ox: cx + q, oy: cy + q, bw, band, fr, logo: null};
  if (logo) {   // логотип и подложка по центру кода; модули под подложкой не рисуются
    const s = n * st.logoSize / 100, m = st.logoPad === 'none' ? .4 : Math.max(s * .08, .6);
    const ps = st.logoPad === 'circle' ? s * 1.25 + 2 * m : s + 2 * m;
    L.logo = {s, x: (n - s) / 2, y: (n - s) / 2, ps, px: (n - ps) / 2, py: (n - ps) / 2};
  }
  return L;
}
// модуль тёмный, вне «глаз» и вне места под логотипом
function qrDarkFn(M, L) {
  const n = M.size, rows = M.rows, lg = L.logo;
  return (x, y) => {
    if (x < 0 || y < 0 || x >= n || y >= n || rows[y][x] !== '1') return false;
    if ((x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7)) return false;
    if (lg && x + 1 > lg.px && x < lg.px + lg.ps && y + 1 > lg.py && y < lg.py + lg.ps) return false;
    return true;
  };
}
function qrPlatePath(lg, pad) {
  if (pad === 'circle') return qrCircle(lg.px + lg.ps / 2, lg.py + lg.ps / 2, lg.ps / 2);
  if (pad === 'round') return qrRR(lg.px, lg.py, lg.ps, lg.ps, Array(4).fill(lg.ps * .22));
  return qrRect(lg.px, lg.py, lg.ps, lg.ps);
}
// всё, что надо нарисовать: слои с путями и заливками (в модулях; tr — сдвиг слоя).
// pic — вид «Картинка»: {src, ht}; вместо точек и «глаз» полутон поверх картинки (S.pic, qrpic.js), рамка та же.
function qrScene(M, st, logo, pic) {
  if (pic) logo = false;
  const n = M.size, L = qrLayout(n, st, logo), dark = qrDarkFn(M, L);
  const eyeOC = st.eyeSame ? st.dotC : st.eyeOC, eyeIC = st.eyeSame ? st.dotC : st.eyeIC;
  const eo = qrEyes(n).map(([x, y, k]) => qrEyeOuter(st.eyeO, x, y, k)).join('');
  const ei = qrEyes(n).map(([x, y, k]) => qrEyeInner(st.eyeI, x, y, k)).join('');
  const S = {L, layers: [], text: null, logo: null};
  const push = (d, fill, box, tr, rule) => S.layers.push({d, fill, box, tr, rule});
  const all = [0, 0], code = [L.ox, L.oy];
  if (L.fr === 'box' || L.fr === 'top') {
    push(qrRR(0, 0, L.w, L.h, Array(4).fill(L.bw * 2.2)), st.frameC, [L.w, L.h], all);
    if (!st.bgClear) push(qrRR(L.cx, L.cy, L.W, L.W, Array(4).fill(L.bw * 1.2)), st.bg, [L.W, L.W], all);
  } else if (!st.bgClear) push(qrRect(0, 0, L.w, L.h), st.bg, [L.w, L.h], all);
  if (pic) S.pic = {src: pic.src || '', ht: pic.ht, x: L.cx, y: L.cy, s: L.W, q: L.q, n, rows: M.rows, ver: M.version};
  else {
    push(qrDotsPath(n, st.dot, dark), st.dotC, [n, n], code);
    push(eo, eyeOC, [n, n], code, 'evenodd');
    push(ei, eyeIC, [n, n], code);
  }
  if (L.logo && st.logoPad !== 'none') push(qrPlatePath(L.logo, st.logoPad), st.logoPadC, [n, n], code);
  if (L.logo) S.logo = {x: L.ox + L.logo.x, y: L.oy + L.logo.y, s: L.logo.s};
  if (L.fr !== 'none') {
    const txt = (st.frameText || '').trim() || t('qr.frameDef');
    const y0 = L.fr === 'top' ? 0 : L.cy + L.W, y1 = L.fr === 'top' ? L.cy - L.bw * .3 : L.h - L.bw * .3;
    let fs = L.band * .48;
    const g = qrMeasure();
    g.font = `700 ${fs * 10}px ${QR_FONT}`;
    const tw = g.measureText(txt).width / 10;
    if (tw > L.w * .86) fs *= L.w * .86 / tw;
    S.text = {s: txt, x: L.w / 2, y: (y0 + y1) / 2, fs, c: L.fr === 'under' ? st.frameC : st.frameTC};
  }
  return S;
}
const QR_FONT = '"Segoe UI", Arial, sans-serif';
let qrMeasureCv = null;
const qrMeasure = () => (qrMeasureCv || (qrMeasureCv = document.createElement('canvas'))).getContext('2d');

// ---------- canvas ----------
function qrPaint(g, S, k, logoImg) {
  g.save();
  g.scale(k, k);
  for (const l of S.layers) {
    g.save();
    g.translate(l.tr[0], l.tr[1]);
    g.fillStyle = cpStyle(g, l.fill, l.box[0], l.box[1]);
    g.fill(new Path2D(l.d), l.rule || 'nonzero');
    g.restore();
  }
  if (S.pic) qrHtPaint(g, S.pic, k);
  if (S.logo && logoImg && logoImg.naturalWidth) {
    const {x, y, s} = S.logo, r = logoImg.naturalWidth / logoImg.naturalHeight;
    const w = r >= 1 ? s : s * r, h = r >= 1 ? s / r : s;
    g.imageSmoothingQuality = 'high';
    g.drawImage(logoImg, x + (s - w) / 2, y + (s - h) / 2, w, h);
  }
  if (S.text) {
    g.fillStyle = S.text.c;
    g.font = `700 ${S.text.fs}px ${QR_FONT}`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(S.text.s, S.text.x, S.text.y);
  }
  g.restore();
}
// картинка кода: canvas размером side по длинной стороне; jpg — на белом, если фон прозрачный
function qrCanvas(S, side, logoImg, opaque) {
  const L = S.L, k = side / Math.max(L.w, L.h);
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(L.w * k)); cv.height = Math.max(1, Math.round(L.h * k));
  const g = cv.getContext('2d');
  if (opaque) { g.fillStyle = '#ffffff'; g.fillRect(0, 0, cv.width, cv.height); }
  qrPaint(g, S, k, logoImg);
  return cv;
}
const qrBlob = (cv, fmt) => new Promise(res => cv.toBlob(res, fmt === 'jpg' ? 'image/jpeg' : fmt === 'webp' ? 'image/webp' : 'image/png', .92));
const qrB64 = blob => new Promise(res => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.readAsDataURL(blob); });

// ---------- SVG ----------
// заливка для SVG: цвет (с прозрачностью отдельно) или градиент в той же рамке, что у cpStyle
function qrSvgPaint(v, w, h, id, defs) {
  const col = c => { const p = cpParse(c) || {r: 0, g: 0, b: 0, a: 1}; return {hex: cpHex({...p, a: 1}, false), a: +p.a.toFixed(3)}; };
  if (!cpGrad(v)) { const c = col(v); return `fill="${c.hex}"` + (c.a < 1 ? ` fill-opacity="${c.a}"` : ''); }
  const [x0, y0, x1, y1] = v.p.map((n, i) => qrN(n * (i % 2 ? h : w)));
  const stops = v.stops.map(s => { const c = col(s.c); return `<stop offset="${qrN(s.at)}" stop-color="${c.hex}"${c.a < 1 ? ` stop-opacity="${c.a}"` : ''}/>`; }).join('');
  defs.push(v.g === 'rad'
    ? `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${x0}" cy="${y0}" r="${qrN(Math.max(Math.hypot(x1 - x0, y1 - y0), .001))}">${stops}</radialGradient>`
    : `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}">${stops}</linearGradient>`);
  return `fill="url(#${id})"`;
}
function qrSvg(S, side, logoSrc) {
  const L = S.L, k = side / Math.max(L.w, L.h), defs = [], body = [];
  S.layers.forEach((l, i) => {
    const fill = qrSvgPaint(l.fill, l.box[0], l.box[1], 'g' + i, defs);
    const tr = l.tr[0] || l.tr[1] ? ` transform="translate(${qrN(l.tr[0])} ${qrN(l.tr[1])})"` : '';
    body.push(`<path${tr} ${fill}${l.rule ? ' fill-rule="evenodd"' : ''} d="${l.d}"/>`);
  });
  if (S.pic) body.push(qrHtSvg(S.pic, defs));
  if (S.logo && logoSrc) body.push(`<image x="${qrN(S.logo.x)}" y="${qrN(S.logo.y)}" width="${qrN(S.logo.s)}" height="${qrN(S.logo.s)}" preserveAspectRatio="xMidYMid meet" href="${logoSrc}"/>`);
  if (S.text) {
    const c = cpParse(S.text.c) || {r: 0, g: 0, b: 0, a: 1};
    body.push(`<text x="${qrN(S.text.x)}" y="${qrN(S.text.y)}" font-family='${QR_FONT}' font-weight="700" font-size="${qrN(S.text.fs)}" text-anchor="middle" dominant-baseline="central" fill="${cpHex({...c, a: 1}, false)}"${c.a < 1 ? ` fill-opacity="${+c.a.toFixed(3)}"` : ''}>${esc(S.text.s)}</text>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(L.w * k)}" height="${Math.round(L.h * k)}" viewBox="0 0 ${qrN(L.w)} ${qrN(L.h)}" shape-rendering="geometricPrecision">` +
    (defs.length ? `<defs>${defs.join('')}</defs>` : '') + body.join('') + '</svg>';
}

// ---------- матрица, логотип ----------
const qrMCache = new Map();
async function qrMatrix(text, ecc) {
  const key = ecc + '|' + text;
  if (qrMCache.has(key)) return qrMCache.get(key);
  const r = await api('qr-make', {text, ecc});
  if (!r || r.error || !r.rows) return {error: (r && r.error) || t('net.err')};
  if (qrMCache.size > 300) qrMCache.clear();
  qrMCache.set(key, r);
  return r;
}
// картинка логотипа по data URL (готова — сразу, иначе null и перерисовка после загрузки)
function qrImg(src) {
  if (!src) return null;
  let im = qr.imgs.get(src);
  if (!im) {
    im = new Image();
    im.onload = () => qrRender();
    im.src = src;
    if (qr.imgs.size > 20) qr.imgs.clear();
    qr.imgs.set(src, im);
  }
  return im.complete && im.naturalWidth ? im : null;
}
async function qrImgReady(src) {
  const im = qrImg(src) || qr.imgs.get(src);
  if (!im || (im.complete && im.naturalWidth)) return im;
  await new Promise(res => { im.addEventListener('load', res, {once: true}); im.addEventListener('error', res, {once: true}); });
  return im;
}
// файл логотипа → PNG не больше 512 точек (так «Последние» не раздувают хранилище)
async function qrTakeLogo(file) {
  if (!file) return;
  try {
    const isSvg = /\.svg$/i.test(file.name) || file.type === 'image/svg+xml';
    let src;
    if (isSvg) {
      const svg = fvSvgSized(await file.text());
      if (!svg) throw new Error('svg');
      src = 'data:image/svg+xml;base64,' + fvB64(svg);
    } else src = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
    const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
    const k = Math.min(1, 512 / Math.max(im.naturalWidth, im.naturalHeight));
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(im.naturalWidth * k)); cv.height = Math.max(1, Math.round(im.naturalHeight * k));
    const g = cv.getContext('2d'); g.imageSmoothingQuality = 'high';
    g.drawImage(im, 0, 0, cv.width, cv.height);
    qrSetLogo(cv.toDataURL('image/png'));
  } catch (e) { say('warn', t('qr.logoBad'), t('qr.logoType')); }
}
function qrSetLogo(src) {
  qr.logo = src;
  if (src) storeSet(QR_LOGOS_KEY, JSON.stringify([src, ...qrLogos().filter(s => s !== src)].slice(0, QR_LOGOS_N)));
  qrChanged();
}

// ---------- контраст и подсказки ----------
function qrLum(c) {
  const p = cpParse(c) || {r: 0, g: 0, b: 0, a: 1};
  const ch = v => { v = (v * p.a + 255 * (1 - p.a)) / 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; };
  return .2126 * ch(p.r) + .7152 * ch(p.g) + .0722 * ch(p.b);
}
const qrCols = v => cpGrad(v) ? v.stops.map(s => s.c) : [v];
const qrRatio = (a, b) => { const x = qrLum(a), y = qrLum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
function qrWarnings(st) {
  if (qr.mode === 'pic') return qrHtWarnings();
  const W = [], bg = st.bgClear ? ['#ffffff'] : qrCols(st.bg);
  const avg = cs => cs.reduce((s, c) => s + qrLum(c), 0) / cs.length;
  // прозрачный фон со светлыми точками: одна понятная подсказка вместо списка «слабый контраст»
  if (st.bgClear && avg(qrCols(st.dotC)) > .4) {
    W.push(t('qr.wClear'));
    if (st.quiet < 2) W.push(t('qr.wQuiet'));
    return W;
  }
  const parts = [['qr.wDots', st.dotC]];
  if (!st.eyeSame) parts.push(['qr.wEyeO', st.eyeOC], ['qr.wEyeI', st.eyeIC]);
  for (const [what, v] of parts) {
    const cs = qrCols(v);
    cs.forEach((c, i) => {
      const r = Math.min(...bg.map(b => qrRatio(c, b)));
      if (r < 3) W.push(t('qr.wLow', {what: t(what), stop: cs.length > 1 ? t('qr.wStop', {n: i + 1}) : '', c: c.slice(0, 7), r: r.toFixed(1).replace('.', lang === 'ru' ? ',' : '.')}));
    });
  }
  if (!st.bgClear && avg(qrCols(st.dotC)) > avg(bg)) W.push(t('qr.wInvert'));
  if (st.quiet < 2) W.push(t('qr.wQuiet'));
  if (qr.logo && qr.ecc !== 'auto' && qr.ecc !== 'H') W.push(t('qr.wLogoEcc'));
  return W;
}

// ---------- превью и проверка ----------
const qrCur = () => qrBatchOn() ? (qrRows()[0] || {f: {}}).f : qr.f;
// вид «Картинка»: что передать в qrScene
const qrPicOpt = () => qr.mode === 'pic' ? {src: qr.pic, ht: {...qr.ht}} : null;
const qrSceneOf = M => qrScene(M, qr.st, qrLogoOn(), qrPicOpt());
async function qrRender() {
  const seq = ++qr.seq, text = qrPayload(qr.kind, qrCur()), ecc = qrEccOf();
  const cv = $('qrCv'), g = cv.getContext('2d');
  qrBatchInfo();
  qr.ck = null;
  if (!text) {
    qr.m = null; qr.text = '';
    g.clearRect(0, 0, cv.width, cv.height);
    $('qrPv').classList.add('empty');
    $('qrInfo').textContent = t(qrBatchOn() ? 'qr.emptyBatch' : 'qr.empty');
    qrAiShow();
    qrCheckShow(null); qrWarnShow([]); qrButtons();
    return;
  }
  const M = await qrMatrix(text, ecc);
  if (seq !== qr.seq) return;
  if (M.error) {
    qr.m = null; qr.text = '';
    g.clearRect(0, 0, cv.width, cv.height);
    $('qrPv').classList.add('empty');
    $('qrInfo').textContent = M.error;
    qrCheckShow(null); qrWarnShow([]); qrButtons();
    return;
  }
  qr.m = M; qr.text = text;
  if (qr.mode === 'ai') { qrAiRender(seq); return; }   // свой показ: выбранный вариант или основа (qrpic.js)
  qrAiShow();
  if (qr.mode === 'pic' && qr.pic) qrImg(qr.pic);   // загрузка картинки сама перерисует превью
  const S = qrSceneOf(M), L = S.L, k = QR_PV / Math.max(L.w, L.h);
  cv.width = Math.round(L.w * k); cv.height = Math.round(L.h * k);
  g.clearRect(0, 0, cv.width, cv.height);
  qrPaint(g, S, k, qrImg(qr.logo));
  $('qrPv').classList.remove('empty');
  $('qrInfo').textContent = t('qr.info', {v: M.version, n: M.size, ecc: M.ecc});
  qrWarnShow(qrWarnings(qr.st));
  qrButtons();
  clearTimeout(qr.ckT);
  qrCheckShow('wait');
  qr.ckT = setTimeout(() => qrCheckRun(seq), 350);
}
// проверка того, что уйдёт в файл: та же сцена в размере выгрузки (не больше 1200 точек)
async function qrCheckOf(S, text, logoSrc) {
  const im = logoSrc ? await qrImgReady(logoSrc) : null;
  if (S.pic && S.pic.src) await qrImgReady(S.pic.src);
  const cv = qrCanvas(S, Math.min(qr.size, QR_CHECK_MAX), im, qr.fmt === 'jpg');
  const png = await qrB64(await qrBlob(cv, 'png'));
  return api('qr-check', {png, want: text});
}
async function qrCheckRun(seq) {
  if (seq !== qr.seq || !qr.m) return;
  const r = await qrCheckOf(qrSceneOf(qr.m), qr.text, qrLogoOn() ? qr.logo : '');
  if (seq !== qr.seq) return;
  qr.ck = r && !r.error ? r : null;
  qrCheckShow(qr.ck);
  if (qr.mode === 'pic') qrWarnShow(qrHtWarnings());   // подсказка про длинный текст зависит от итога проверки
  qrButtons();
}
function qrCheckShow(r) {
  const el = $('qrCheck');
  if (!r) { el.className = 'qr-check'; el.innerHTML = ''; return; }
  if (r === 'wait') { if (!el.classList.contains('wait')) { el.className = 'qr-check wait'; el.innerHTML = `<b>${esc(t('qr.ck.wait'))}</b>`; } return; }
  const mark = (ok, key) => `<span class="${ok ? 'y' : 'n'}">${ok ? '✓' : '✕'} ${esc(t(key))}</span>`;
  el.className = 'qr-check ' + r.level;
  // совет под итогом; у «Картинки» свой (логотипа там нет, запас уже H), а для длинного текста совет даёт qrHtWarnings
  const hint = qr.mode !== 'pic' ? 'qr.ck.hint' : qr.m && qr.m.version >= QR_HT_LONG ? '' : 'qr.ck.hintPic';
  el.innerHTML = `<b>${esc(t(`qr.ck.${r.level}`))}</b><div class="qr-ckl">${mark(r.full, 'qr.ck.full')}${mark(r.small, 'qr.ck.small')}${mark(r.blur, 'qr.ck.blur')}</div>` +
    (r.wrong ? `<small>${esc(t('qr.ck.wrong'))}</small>` : r.inverted ? `<small>${esc(t('qr.ck.inv'))}</small>` : r.level !== 'ok' && hint ? `<small>${esc(t(hint))}</small>` : '');
}
function qrWarnShow(list) {
  const h = list.map(s => `<div>${esc(s)}</div>`).join('');
  if ($('qrWarn').innerHTML !== h) $('qrWarn').innerHTML = h;
}
function qrButtons() {
  const batch = qrBatchOn(), n = batch ? qrRows().filter(r => qrPayload(qr.kind, r.f)).length : 0;
  const noPic = qr.mode === 'pic' && !qr.pic;   // «Картинка» без картинки: сохранять нечего
  const ready = qr.mode === 'ai' ? !!qrAiCur() : !!qr.m && !noPic;
  $('qrSave').disabled = qr.busy ? false : batch ? !n || noPic : !ready;
  $('qrCopy').disabled = qr.busy || !ready;
  $('qrCopy').classList.toggle('hide', batch);
  $('qrToBoard').disabled = $('qrCopy').disabled;
  $('qrToBoard').classList.toggle('hide', batch);
  $('qrSave').textContent = qr.busy ? t('qr.stop') : batch ? t('qr.saveAll', {n}) : t('qr.save');
  $('qrDirRow').classList.toggle('hide', !batch);
}
let qrRenderT = 0;
function qrChanged() { qrSave(); clearTimeout(qrRenderT); qrRenderT = setTimeout(qrRender, 60); qrSync(); }

// ---------- панель ----------
function qrFieldsDraw() {
  const box = $('qrFields');
  box.innerHTML = QR_FIELDS[qr.kind].map(([k, kind, opts]) => {
    const lb = `<span class="lb">${esc(t(`qr.f.${k}`))}</span>`, ph = t(`qr.ph.${k}`) !== 'qr.ph.' + k ? ` placeholder="${esc(t(`qr.ph.${k}`))}"` : '';
    const val = esc(qr.f[k] == null ? '' : qr.f[k]);
    if (kind === 'area') return `<label class="qr-fl wide">${lb}<textarea data-k="${k}" rows="3"${ph}>${val}</textarea></label>`;
    if (kind === 'check') return `<label class="ck qr-ck wide"><input type="checkbox" data-k="${k}"${qr.f[k] ? ' checked' : ''}><span>${esc(t(`qr.f.${k}`))}</span></label>`;
    if (kind === 'sel') return `<label class="qr-fl">${lb}<select data-k="${k}">${opts.map(o => `<option value="${o}"${(qr.f[k] || opts[0]) === o ? ' selected' : ''}>${esc(t(`qr.opt.${o}`))}</option>`).join('')}</select></label>`;
    const wide = kind === 'datetime-local' ? '' : ' wide';
    // телефон и почта — обычные текстовые поля (их стиль общий), клавиатуру подсказывает inputmode
    const type = kind === 'datetime-local' ? kind : 'text', mode = kind === 'tel' || kind === 'email' ? ` inputmode="${kind}"` : '';
    return `<label class="qr-fl${wide}">${lb}<input type="${type}"${mode} data-k="${k}" value="${val}"${ph} spellcheck="false"></label>`;
  }).join('');
  box.classList.toggle('off', qrBatchOn());
}
$('qrFields').addEventListener('input', e => {
  const k = e.target.dataset.k; if (!k) return;
  qr.f[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
  qrChanged();
});
$('qrFields').addEventListener('change', e => { if (e.target.tagName === 'SELECT' || e.target.type === 'checkbox') e.target.dispatchEvent(new Event('input', {bubbles: true})); });

function qrBatchInfo() {
  if (!qrBatchOn()) return;
  const rows = qrRows(), ok = rows.filter(r => qrPayload(qr.kind, r.f)).length;
  $('qrBatchCnt').textContent = rows.length ? t('qr.batchCnt', {n: ok, all: rows.length}) : t('qr.batchNone');
}
function qrBatchHelp() {
  const cols = QR_FIELDS[qr.kind].map(([k]) => t(`qr.f.${k}`)).join(', ');
  $('qrBatchQ').textContent = t('qr.batchQ', {main: t(`qr.f.${QR_MAIN[qr.kind]}`), cols});
  $('qrList').placeholder = t(`qr.batchPh.${qr.kind}`);
}

// значки форм: та же геометрия, что у кода
const QR_ICON_M = ['110', '111', '011'];
function qrDotIcon(shape) {
  const d = qrDotsPath(3, shape, (x, y) => x >= 0 && y >= 0 && x < 3 && y < 3 && QR_ICON_M[y][x] === '1');
  return `<svg viewBox="-.2 -.2 3.4 3.4"><path d="${d}"/></svg>`;
}
const qrEyeIcon = (outer, shape) => `<svg viewBox="-.4 -.4 7.8 7.8"><path fill-rule="evenodd" d="${outer ? qrEyeOuter(shape, 0, 0, 2) : qrEyeOuter('square', 0, 0, 2)}"${outer ? '' : ' opacity=".28"'}/>${outer ? '' : `<path d="${qrEyeInner(shape, 0, 0, 2)}"/>`}</svg>`;
function qrShapesDraw() {
  const b = (id, v, html, key) => `<button type="button" data-v="${v}" title="${esc(t(key))}" aria-label="${esc(t(key))}">${html}</button>`;
  $('qrDot').innerHTML = QR_DOTS.map(v => b('qrDot', v, qrDotIcon(v), 'qr.dot.' + v)).join('');
  $('qrEyeO').innerHTML = QR_EYE_O.map(v => b('qrEyeO', v, qrEyeIcon(true, v), 'qr.eyeO.' + v)).join('');
  $('qrEyeI').innerHTML = QR_EYE_I.map(v => b('qrEyeI', v, qrEyeIcon(false, v), 'qr.eyeI.' + v)).join('');
}
// плитки стилей: маленький код каждым стилем
async function qrPresetsDraw() {
  if (!qr.sample) { const M = await qrMatrix('Kombain', 'L'); if (M.error) return; qr.sample = M; }
  const tile = (st, i, mine) => {
    const S = qrScene(qr.sample, {...st, frame: 'none', quiet: 1}, false), cv = qrCanvas(S, 112, null, false);
    const name = mine ? t('qr.mine', {n: i + 1}) : t(`qr.pre.${QR_PRESETS[i][0]}`);
    return `<button type="button" class="qr-pre${mine ? ' mine' : ''}" data-${mine ? 'mine' : 'pre'}="${i}" title="${esc(name)}" aria-label="${esc(name)}">` +
      `<img alt="" src="${cv.toDataURL()}">${mine ? `<i class="x" data-del="${i}" title="${esc(t('qr.styleDel'))}">✕</i>` : ''}</button>`;
  };
  $('qrPresets').innerHTML = QR_PRESETS.map(([, p], i) => tile({...QR_STYLE0, ...p}, i, false)).join('') + qrStyles().map((s, i) => tile(s, i, true)).join('');
  qrSync();
}
function qrLogosDraw() {
  const L = qrLogos();
  $('qrLogos').innerHTML = `<button type="button" class="qr-lg add" id="qrLogoAdd" title="${esc(t('qr.logoAdd'))}" aria-label="${esc(t('qr.logoAdd'))}"><svg viewBox="0 0 24 24"><path d="M12 6v12M6 12h12"/></svg></button>` +
    `<button type="button" class="qr-lg none${qr.logo ? '' : ' on'}" data-logo="" title="${esc(t('qr.logoNone'))}" aria-label="${esc(t('qr.logoNone'))}">∅</button>` +
    L.map((s, i) => `<button type="button" class="qr-lg${s === qr.logo ? ' on' : ''}" data-logo="${i}" title="${esc(t('qr.logoRecent'))}"><img alt="" src="${s}"><i class="x" data-lgdel="${i}" title="${esc(t('qr.logoForget'))}">✕</i></button>`).join('');
  $('qrLogoSet').classList.toggle('off', !qr.logo);
}
const qrSameSt = (a, b) => JSON.stringify(qrStyleOk(a)) === JSON.stringify(qrStyleOk(b));
// разметка по состоянию (без перерисовки полей ввода)
function qrSync() {
  const st = qr.st, seg = (id, v) => $(id).querySelectorAll('[data-v]').forEach(b => b.classList.toggle('on', b.dataset.v === String(v)));
  seg('qrKind', qr.kind); seg('qrDot', st.dot); seg('qrEyeO', st.eyeO); seg('qrEyeI', st.eyeI);
  seg('qrLogoPad', st.logoPad); seg('qrFrame', st.frame); seg('qrFmt', qr.fmt);
  for (const [id, k] of [['qrDotColor', 'dotC'], ['qrEyeOColor', 'eyeOC'], ['qrEyeIColor', 'eyeIC'], ['qrBgColor', 'bg'], ['qrLogoPadColor', 'logoPadC'], ['qrFrameColor', 'frameC'], ['qrFrameTextColor', 'frameTC']]) {
    if (!cpSame($(id).value, st[k])) $(id).value = st[k];
  }
  $('qrEyeSame').checked = st.eyeSame;
  $('qrEyeOColor').disabled = $('qrEyeIColor').disabled = st.eyeSame;
  $('qrBgClear').checked = st.bgClear;
  $('qrBgColor').disabled = st.bgClear;
  $('qrQuiet').value = st.quiet; slFill($('qrQuiet')); $('qrQuietV').textContent = st.quiet;
  $('qrLogoSize').value = st.logoSize; slFill($('qrLogoSize')); $('qrLogoSizeV').textContent = st.logoSize + '%';
  $('qrLogoPadColor').disabled = st.logoPad === 'none';
  if (document.activeElement !== $('qrFrameText')) $('qrFrameText').value = st.frameText;
  $('qrFrameSet').classList.toggle('off', st.frame === 'none');
  $('qrFrameTextColor').classList.toggle('hide', st.frame === 'under');
  $('qrBatch').checked = qr.batch;
  $('qrBatchBox').classList.toggle('hide', !qrBatchOn());
  $('qrFields').classList.toggle('off', qrBatchOn());
  if (document.activeElement !== $('qrList')) $('qrList').value = qr.list;
  if (document.activeElement !== $('qrSize')) $('qrSize').value = qr.size;
  $('qrEcc').value = qr.ecc;
  if (document.activeElement !== $('qrDir')) $('qrDir').value = qr.dir;
  plDir('qrDirLine', qrBatchOn() ? qr.dir : '');
  const mine = qrStyles();
  $('qrPresets').querySelectorAll('[data-pre]').forEach(b => b.classList.toggle('on', qrSameSt({...QR_STYLE0, ...QR_PRESETS[+b.dataset.pre][1]}, st)));
  $('qrPresets').querySelectorAll('[data-mine]').forEach(b => b.classList.toggle('on', !!mine[+b.dataset.mine] && qrSameSt(mine[+b.dataset.mine], st)));
  $('qrStyleSave').disabled = mine.some(s => qrSameSt(s, st)) || QR_PRESETS.some(([, p]) => qrSameSt({...QR_STYLE0, ...p}, st));
  qrModeSync();
  qrButtons();
}

const qrSeg = (id, fn) => $(id).addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (b) fn(b.dataset.v); });
qrSeg('qrKind', v => { qr.kind = v; qrFieldsDraw(); qrBatchHelp(); qrChanged(); });
qrSeg('qrDot', v => { qr.st.dot = v; qrChanged(); });
qrSeg('qrEyeO', v => { qr.st.eyeO = v; qrChanged(); });
qrSeg('qrEyeI', v => { qr.st.eyeI = v; qrChanged(); });
qrSeg('qrLogoPad', v => { qr.st.logoPad = v; qrChanged(); });
qrSeg('qrFrame', v => { qr.st.frame = v; qrChanged(); });
qrSeg('qrFmt', v => { qr.fmt = v; qrChanged(); });
for (const [id, k] of [['qrDotColor', 'dotC'], ['qrEyeOColor', 'eyeOC'], ['qrEyeIColor', 'eyeIC'], ['qrBgColor', 'bg'], ['qrLogoPadColor', 'logoPadC'], ['qrFrameColor', 'frameC'], ['qrFrameTextColor', 'frameTC']]) {
  const grad = ['dotC', 'eyeOC', 'eyeIC', 'bg'].includes(k);
  cpField($(id), {alpha: true, grad, live: v => { qr.st[k] = v; qrChanged(); }, done: () => { qr.st[k] = $(id).value; qrChanged(); }});
}
$('qrEyeSame').addEventListener('change', e => {
  qr.st.eyeSame = e.target.checked;
  if (!qr.st.eyeSame && cpSame(qr.st.eyeOC, QR_STYLE0.eyeOC) && cpSame(qr.st.eyeIC, QR_STYLE0.eyeIC)) qr.st.eyeOC = qr.st.eyeIC = qr.st.dotC;   // отдельные цвета начинаются с цвета точек
  qrChanged();
});
$('qrBgClear').addEventListener('change', e => { qr.st.bgClear = e.target.checked; qrChanged(); });
$('qrQuiet').addEventListener('input', e => { qr.st.quiet = +e.target.value; qrChanged(); });
$('qrLogoSize').addEventListener('input', e => { qr.st.logoSize = +e.target.value; qrChanged(); });
$('qrFrameText').addEventListener('input', e => { qr.st.frameText = e.target.value; qrChanged(); });
$('qrSize').addEventListener('change', e => { const v = Math.round(+e.target.value); qr.size = Number.isFinite(v) ? Math.min(Math.max(v, 64), 8192) : 1024; e.target.value = qr.size; qrChanged(); });
$('qrEcc').addEventListener('change', e => { qr.ecc = e.target.value; qrChanged(); });
$('qrBatch').addEventListener('change', e => { qr.batch = e.target.checked; qrChanged(); });
$('qrList').addEventListener('input', e => { qr.list = e.target.value; qrChanged(); });
$('qrBatchFile').addEventListener('click', () => $('qrListFile').click());
$('qrListFile').addEventListener('change', async () => {
  const f = $('qrListFile').files[0]; $('qrListFile').value = '';
  if (f) qrTakeList(f);
});
async function qrTakeList(f) {
  if (f.size > 5 << 20) { say('warn', t('qr.listBad'), t('qr.listBig')); return; }
  let s = await f.text();
  if (s.includes('\uFFFD')) {   // таблица из Excel бывает в Windows-1251
    try { s = new TextDecoder('windows-1251').decode(await f.arrayBuffer()); } catch (e) {}
  }
  qr.list = s.replace(/^\uFEFF/, '');
  qr.batch = true;
  qrChanged();
}
$('qrDir').addEventListener('input', e => { qr.dir = e.target.value.trim(); qrChanged(); });
$('qrDirPick').addEventListener('click', async () => {
  const r = await api('pick-folder', {purpose: 'out'});
  if (r && r.path) { qr.dir = r.path; $('qrDir').value = r.path; qrChanged(); }
});
$('qrPresets').addEventListener('click', e => {
  const del = e.target.closest('[data-del]');
  if (del) {
    e.stopPropagation();
    const list = qrStyles(); list.splice(+del.dataset.del, 1);
    storeSet(QR_STYLES_KEY, JSON.stringify(list)); qrPresetsDraw();
    return;
  }
  const b = e.target.closest('.qr-pre'); if (!b) return;
  const keepText = qr.st.frameText;
  qr.st = b.dataset.pre != null ? {...QR_STYLE0, ...QR_PRESETS[+b.dataset.pre][1]} : qrStyleOk(qrStyles()[+b.dataset.mine]);
  if (!qr.st.frameText) qr.st.frameText = keepText;   // подпись рамки своя, готовый стиль её не стирает
  qrChanged();
});
$('qrStyleSave').addEventListener('click', () => {
  const list = [qrStyleOk(qr.st), ...qrStyles().filter(s => !qrSameSt(s, qr.st))].slice(0, QR_STYLES_N);
  storeSet(QR_STYLES_KEY, JSON.stringify(list));
  qrPresetsDraw();
  toast({type: 'ok', title: t('qr.styleSaved'), ttl: 2000});
});
$('qrLogos').addEventListener('click', e => {
  const del = e.target.closest('[data-lgdel]');
  if (del) {
    e.stopPropagation();
    const L = qrLogos(), gone = L.splice(+del.dataset.lgdel, 1)[0];
    storeSet(QR_LOGOS_KEY, JSON.stringify(L));
    if (gone === qr.logo) qr.logo = '';
    qrLogosDraw(); qrChanged();
    return;
  }
  if (e.target.closest('#qrLogoAdd')) { $('qrLogoFile').click(); return; }
  const b = e.target.closest('[data-logo]'); if (!b) return;
  qrSetLogo(b.dataset.logo === '' ? '' : qrLogos()[+b.dataset.logo] || '');
  qrLogosDraw();
});
$('qrLogoFile').addEventListener('change', async () => { const f = $('qrLogoFile').files[0]; $('qrLogoFile').value = ''; await qrTakeLogo(f); qrLogosDraw(); });
// куда ляжет перетаскиваемый файл (по типу): картинка — в ячейку картинки или в «+» логотипа, таблица или текст —
// в список пакета (пока выключен — в его переключатель); null — не подойдёт. Тип таблицы Windows называет
// по-разному, а то и никак.
function qrDropAim(type) {
  const logo = qr.mode === 'plain';
  if (/^image\/(png|jpeg|webp)$/.test(type) || (logo && type === 'image/svg+xml')) return $(logo ? 'qrLogoAdd' : 'qrPicThumb');
  if (type && !/csv|ms-excel|^text\/plain/.test(type)) return null;
  return qrBatchOn() ? $('qrList') : document.querySelector('#qrContent .qr-bsw');
}
// подсветить только это место, пока файл тащат над окном (drop.js); null — убрать подсветку
function qrDragOver(e) {
  const it = e && [...e.dataTransfer.items].find(i => i.kind === 'file'), el = it ? qrDropAim(it.type) : null;
  if (el === qr.aim) return;
  if (qr.aim) qr.aim.classList.remove('qr-aim');
  qr.aim = el;
  if (el) { el.classList.add('qr-aim'); el.scrollIntoView({block: 'nearest'}); }
}
// бросили в любое место окна: картинка — логотип (у «Картинки» — сама картинка), таблица или текстовый файл — пакет
async function qrDrop(e) {
  const f = e.dataTransfer.files[0];
  if (!f) return;
  if (/\.(csv|txt)$/i.test(f.name)) { await qrTakeList(f); return; }
  if (qr.mode !== 'plain' && /\.(png|jpe?g|webp)$/i.test(f.name)) { await qrPicTake(f); return; }
  if (qr.mode !== 'plain' && /\.svg$/i.test(f.name)) { say('warn', t('qr.picBad'), t('qr.picType')); return; }   // логотипа у «Картинки» нет
  if (/\.(png|jpe?g|webp|svg)$/i.test(f.name)) { await qrTakeLogo(f); qrLogosDraw(); return; }
  say('warn', t('drop.notSuitableTitle'), t('qr.dropBad'));
}

// ---------- выгрузка ----------
// файл кода: {ext, data}; data — base64 (PNG, JPG, WebP) или текст SVG
async function qrFile(S, text) {
  if (S.pic && S.pic.src) await qrImgReady(S.pic.src);
  const logo = qrLogoOn() ? qr.logo : '';
  if (qr.fmt === 'svg') return {ext: 'svg', data: qrSvg(S, qr.size, logo)};
  const im = logo ? await qrImgReady(logo) : null;
  const cv = qrCanvas(S, qr.size, im, qr.fmt === 'jpg');
  return {ext: qr.fmt, data: await qrB64(await qrBlob(cv, qr.fmt))};
}
// имя файла: из подписи пакета или главного поля, Go уберёт лишнее
const qrNameOf = (f, name) => String(name || f[QR_MAIN[qr.kind]] || qrPayload(qr.kind, f) || 'qr').slice(0, 120);
// «Не читается» молча не сохраняем: спросить
const qrBadOk = async ck => !ck || ck.level !== 'bad' || await askYes(t('qr.badAsk'), t('qr.badSave'));
async function qrSaveOne() {
  let file;
  if (qr.mode === 'ai') {
    const v = qrAiCur();
    if (!v || !await qrBadOk(v.ck)) return;
    file = await qrAiFile(v);
  } else {
    if (!qr.m) return;
    if (qr.mode === 'pic' && !await qrBadOk(qr.ck)) return;
    file = await qrFile(qrSceneOf(qr.m), qr.text);
  }
  if (!file) return;
  const r = await api('qr-save', {ext: file.ext, name: qrNameOf(qr.f), data: file.data});
  if (r.error) { say('err', t('qr.saveErr'), r.error); return; }
  if (!r.path) return;   // передумали
  toast({type: 'ok', title: t('qr.saved'), text: esc(r.path), ttl: 6000, actions: [{t: t('qr.show'), primary: true, fn: () => api('gen-reveal', {path: r.path})}]});
}
async function qrSaveAll() {
  const rows = qrRows().filter(r => qrPayload(qr.kind, r.f));
  if (!rows.length) return;
  if (!qr.dir) {
    const r = await api('pick-folder', {purpose: 'out'});
    if (!r || !r.path) return;
    qr.dir = r.path; qrSave(); qrSync();
  }
  qr.busy = true; qr.stop = false; qrButtons();
  const ecc = qrEccOf(), bad = [], errs = [];
  let done = 0;
  try {
    for (const row of rows) {
      if (qr.stop) break;
      $('qrSave').textContent = t('qr.saving', {i: done + 1, n: rows.length});
      const text = qrPayload(qr.kind, row.f), name = qrNameOf(row.f, row.name);
      const M = await qrMatrix(text, ecc);
      if (M.error) { errs.push(esc(name) + ': ' + esc(M.error)); continue; }
      const S = qrSceneOf(M);
      const ck = await qrCheckOf(S, text, qrLogoOn() ? qr.logo : '');
      if (!ck || ck.level !== 'ok') bad.push(esc(name) + (ck && ck.level === 'limit' ? ' — ' + esc(t('qr.ck.limit')) : ''));
      const file = await qrFile(S, text);
      const r = await api('qr-file', {dir: qr.dir, ext: file.ext, name, data: file.data});
      if (r.error) { errs.push(esc(name) + ': ' + esc(r.error)); if (!r.path) continue; }
      done++;
    }
  } finally {
    qr.busy = false; qrButtons();
  }
  const dir = qr.dir;
  toast({type: errs.length ? 'err' : bad.length ? 'warn' : 'ok', title: t('qr.batchDone', {n: done, all: rows.length}),
    text: bad.length ? esc(t('qr.batchBad', {n: bad.length})) : '', list: [...errs, ...bad].slice(0, 12), ttl: errs.length || bad.length ? 0 : 7000,
    actions: done ? [{t: t('btn.openFolder'), primary: true, keep: true, fn: async () => { const x = await api('open-dir', {path: dir}); if (x.error) say('warn', t('folder.title'), x.error); }}] : []});
}
$('qrSave').addEventListener('click', () => { if (qr.busy) { qr.stop = true; return; } if (qrBatchOn()) qrSaveAll(); else qrSaveOne(); });
// картинка кода, как она есть сейчас: для буфера и для доски
async function qrPngCanvas() {
  let cv;
  if (qr.mode === 'ai') {
    const v = qrAiCur(); if (!v) return null;
    cv = await qrAiCanvas(v, Math.min(qr.size, 2048), false);
  } else {
    if (!qr.m) return null;
    const S = qrSceneOf(qr.m), im = qrLogoOn() ? await qrImgReady(qr.logo) : null;
    if (S.pic && S.pic.src) await qrImgReady(S.pic.src);
    cv = qrCanvas(S, Math.min(qr.size, 2048), im, false);
  }
  return cv;
}
$('qrCopy').addEventListener('click', async () => {
  const cv = await qrPngCanvas();
  if (!cv) return;
  const r = await api('qr-copy', {png: await qrB64(await qrBlob(cv, 'png'))});
  if (r.error) say('err', t('qr.copyErr'), r.error);
  else toast({type: 'ok', title: t('qr.copied'), ttl: 2000});
});
$('qrToBoard').addEventListener('click', async () => {
  const cv = await qrPngCanvas();
  if (cv) bdTake([new File([await qrBlob(cv, 'png')], 'qr.png', {type: 'image/png'})]);
});
// запуск — в конце qrpic.js (там виды «Картинка» и «Нейросеть», их константы нужны уже первому показу)
