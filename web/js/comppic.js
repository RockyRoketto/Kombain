// ---------- композиции: миниатюры и волна ----------
// Миниатюра собирается из тех же картинок /thumb, что стоят на обычных клипах, и рисуется как в просмотре (mvFlatDraw): рамка, цвет,
// режимы, корректировка. Плавность и переходы не учитываются: на краю композиции иначе был бы пустой кадр.
// Волна — сумма пиков звука внутри с громкостью, ключами и плавностью каждого клипа.
const cmPics = new Map();    // композиция и секунда → {sig, url, busy}; пока новая считается, видна прежняя
const cmWaves = new Map();   // композиция и частота → {sig, peaks, ver}
const cmImgs = new Map();    // адрес картинки → <img> или null, если не загрузилась
let cmSigs = new Map(), cmPicVer = 0, cmPicTimer = 0;
const CM_PIC_W = 160;

// отпечаток содержимого вместе с вложенным: сменился — картинки и волна считаются заново
function cmSig(id) {
  if (cmSigs.has(id)) return cmSigs.get(id);
  cmSigs.set(id, '');
  const d = tkCompOf(id);
  const s = d ? JSON.stringify([mvDocDims(d), d.tracks.map(tr => [tr.kind, tr.off, tr.clips.map(c => { const it = mtFile(c.path); return [kfCanon(c), c.comp ? cmSig(c.comp) : it ? it.w : 0]; })])]) : '';
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  const sig = h + '.' + s.length;
  cmSigs.set(id, sig);
  return sig;
}
// содержимое могло поменяться: tkChanged и чтение файла (mtRead)
const cmFresh = () => { cmSigs = new Map(); cpFresh(); };

function cmImg(url) {
  if (cmImgs.has(url)) return Promise.resolve(cmImgs.get(url));
  return new Promise(res => {
    const el = new Image(), done = ok => { cmImgs.set(url, ok ? el : null); if (cmImgs.size > 300) cmImgs.delete(cmImgs.keys().next().value); res(ok ? el : null); };
    el.onload = () => done(true);
    el.onerror = () => done(false);
    el.src = url;
  });
}
// клип для миниатюры: поза в момент x, рамка явная, без плавности; номер -1, чтобы не нашлись переходы (mv.tr)
function cmPosed(c, x) {
  const o = {...c};
  if (kfHas(c)) kfApply(o, kfValues(c, x));
  Object.assign(o, mvBox(o), {id: -1});
  delete o.fadeIn; delete o.fadeOut; delete o.kf;
  return o;
}
async function cmDraw(d, x, W) {
  const q = mvDocDims(d), k = W / Math.max(q.w, q.h * 16 / 9), g = document.createElement('canvas').getContext('2d');
  g.canvas.width = Math.max(Math.round(q.w * k), 2);
  g.canvas.height = Math.max(Math.round(q.h * k), 2);
  const list = d.tracks.filter(tr => tr.kind === 'v' && !tr.off).flatMap(tr => tr.clips.filter(c => c.at <= x + 1e-4 && tkEnd(c) > x + 1e-4)).map(c => ({o: cmPosed(c, x), c}));
  // сначала все картинки, потом рисование без пауз: холсты цвета и корректировки общие с просмотром
  const srcs = await Promise.all(list.map(({c}) => {
    if (c.adj) return null;
    const s = Math.min(Math.max(mvSrc(c, x), 0), Math.max(c.src - .05, 0));
    if (!c.comp) return cmImg(tkThumb(c, s));
    const inner = tkCompOf(c.comp);
    return inner ? cmDraw(inner, s, W) : null;
  }));
  list.forEach(({o}, i) => {
    if (o.adj) { if (mvfActs(o, o.at, q)) mvfAdjust(g, o, o.at, -1, q); return; }
    let src = srcs[i];
    if (!src) return;
    if (o.key || chromaGraded(o)) { const l = mvfOwn(), w = chromaW(src), h = chromaH(src); if (l && w && h && chromaRun(l, src, o, w, h)) src = l.cv; }
    if (MVF_VOID.includes(o.blend)) mvFlatVoid(g, o, src, o.at, q); else mvFlatDraw(g, o, src, o.at, q);
  });
  return g.canvas;
}
// адрес миниатюры композиции id в секунду x; пусто — ещё не готова, дорожки и окно файлов перерисуются сами
function cmPic(id, x) {
  const d = tkCompOf(id), key = id + '|' + x.toFixed(2), sig = cmSig(id);
  if (!d || !cmHasKind(id, 'v')) return '';
  let p = cmPics.get(key);
  if (!p) {
    if (cmPics.size > 200) cmPics.delete(cmPics.keys().next().value);
    cmPics.set(key, p = {sig: '', url: '', busy: ''});
  }
  if (p.sig !== sig && p.busy !== sig) {
    p.busy = sig;
    cmDraw(d, x, CM_PIC_W).then(cv => cv.toDataURL('image/webp', .8)).catch(() => '').then(url => {
      if (p.busy !== sig) return;   // пока рисовалась, содержимое снова поменяли
      Object.assign(p, {sig, url, busy: ''});
      cmPicVer++;
      clearTimeout(cmPicTimer);
      cmPicTimer = setTimeout(() => { tkRender(); mtRender(); }, 30);
    });
  }
  return p.url;
}
// Секунда для миниатюры у края: чуть внутрь клипа, там появление уже кончилось
function cmPicAt(c, last) {
  const d = tkCompOf(c.comp), end = Math.min(c.from + c.len, d ? tkEndOf(tkLiveOf(d)) : 0), pad = Math.min(.5, Math.max(end - c.from, 0) / 3);
  return Math.max(last ? end - pad : c.from + pad, 0);
}

// ---------- волна ----------
// пики композиции, rate — сколько в секунду; null — звука нет или он ещё не прочитан
function cmPeaks(id, rate) {
  const d = tkCompOf(id);
  if (!d) return null;
  const jobs = [];
  for (const tr of d.tracks) if (!tr.off) for (const c of tr.clips) {
    if (mvMuted(c) || c.adj || !(tr.kind === 'a' || cmLoud(c))) continue;
    const peaks = c.comp ? cmPeaks(c.comp, rate) : tkWavePeaks(c.path, rate, 0);
    if (peaks) jobs.push([c, peaks]);
  }
  const key = id + '|' + rate, sig = cmSig(id) + '|' + jobs.map(([c, p]) => c.id + ':' + (p.ver || 0)).join(), was = cmWaves.get(key);
  if (was && was.sig === sig) return was.peaks;
  if (!jobs.length) return null;
  const n = Math.min(Math.ceil(tkEndOf(tkLiveOf(d)) * rate), 2e7), sum = new Float32Array(n);
  for (const [c, peaks] of jobs) {
    const len = tkLen(c), gain = tkWaveGain(c), step = (c.reverse ? -c.speed : c.speed) * rate, from = (c.reverse ? c.from + c.len : c.from) * rate;
    for (let i = Math.max(Math.floor(c.at * rate), 0), to = Math.min(Math.ceil((c.at + len) * rate), n); i < to; i++) {
      const x = Math.max(i / rate - c.at, 0), a = from + x * step, b = a + step / rate;
      let p = 0;
      for (let j = Math.max(Math.floor(Math.min(a, b)), 0), e = Math.min(Math.max(j + 1, Math.floor(Math.max(a, b))), peaks.length); j < e; j++) if (peaks[j] > p) p = peaks[j];
      p *= gain(x);
      sum[i] += p * p;
    }
  }
  const peaks = new Uint8Array(n);
  for (let i = 0; i < n; i++) peaks[i] = Math.min(Math.round(Math.sqrt(sum[i])), 255);
  peaks.ver = ++cmPicVer;
  if (cmWaves.size > 40) cmWaves.delete(cmWaves.keys().next().value);
  cmWaves.set(key, {sig, peaks});
  return peaks;
}
