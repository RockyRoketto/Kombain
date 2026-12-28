// ---------- монтаж: композиции в просмотре ----------
// Вставка композиции — узел: {key, c, d, up, z, sees, hears}. key — путь из id клипов снаружи внутрь, «12/34»: одна композиция бывает
// на экране дважды, id внутри у вставок одинаковые, поэтому <video>, картинки и холсты вложенных клипов ищутся по пути.
// У клипа открытой вкладки путь — просто его id числом. up — узел снаружи, null — открытая вкладка.
// Время, скорость и громкость узла считаются на каждом кадре от tkAt (mvcTimes): t — момент внутри, rate и vol — произведение по уровням,
// held — стык с переходом вышел за край композиции: стоит крайний кадр, звука нет.
// Содержимое рисует mvFlat в свой прозрачный холст (mv.comps). Дальше холст ведёт себя как <video> обычного клипа: рамка, переходы,
// цвет, удаление фона. Вложенные <video> лежат в кадре невидимыми и играют, как под холстом chroma.js.
const mvcKey = (n, c) => n ? n.key + '/' + c.id : c.id;
const mvcAt = n => n ? n.t : tkAt;
// момент внутри композиции, когда снаружи x. Запас, как и в движке, до src (tkCompSrcs), дальше последний кадр
const mvcTime = (c, x) => Math.min(Math.max(mvSrc(c, x), 0), Math.max(c.src - .5 / tkFps(), 0));

// Все клипы монтажа вместе с вложенными, которые видны сейчас или начнутся скоро. x — момент дорожек, ahead — на сколько секунд
// их времени смотреть вперёд, on — виден ли сам узел. Вызывает take(клип) и node(узел), снизу вверх.
// У клипа: {c, z, tr, n, key, sees, hears, on, t0}, t0 — момент, с которого его готовить.
function mvcWalk(tracks, n, x, ahead, on, take, node) {
  tracks.forEach((tr, z) => tr.off || tr.clips.forEach(c => {
    if (c.adj) return;   // своей картинки нет, рисует mvFlat
    const [a, b] = mvSpan(c), now = on && mvShown(c, x);
    if (!now && !(ahead > 0 && b > x && a - x < ahead)) return;
    const it = {c, z, tr, n, key: mvcKey(n, c), sees: tr.kind === 'v' && (!n || n.sees), hears: !mvMuted(c) && (!n || n.hears), on: now, t0: now ? x : Math.max(a, x)};
    if (!c.comp) {
      if (!n || it.sees || (it.hears && (c.copy ? c.snd : sfHeard(c)))) take(it);
      return;
    }
    const d = mvcDoc(c.comp);   // с готовой копией вместо содержимого один её клип (mvcopy.js)
    if (!d || (!it.sees && !it.hears)) return;
    const me = {...it, d, up: n, t: 0, rate: 1, vol: 1, held: false}, left = Math.min(ahead - (it.t0 - x), b - it.t0);
    if (now) node(me);
    mvcWalk(d.tracks, me, mvcTime(c, it.t0), left * c.speed, now, take, node);
  }));
}
// клипы открытой вкладки и всего, что в ней стоит
function mvcClips(tracks = tkTracks, seen = new Set()) {
  return tracks.flatMap(tr => tr.clips).flatMap(c => {
    if (!c.comp) return [c];
    const d = !seen.has(c.comp) && mvcDoc(c.comp);
    seen.add(c.comp);
    return d ? mvcClips(d.tracks, seen) : [];
  });
}

// ---------- время и громкость ----------
// Узлы идут снаружи внутрь (mvcWalk), поэтому внешний уже посчитан.
function mvcTimes() {
  for (const n of mv.nodes) {
    const {c, up} = n, x = mvcAt(up), s = mvSrc(c, x);
    if (c.kf) kfPose(c, x);   // один клип бывает в двух вставках в разные моменты: поза ставится перед каждым чтением
    n.t = mvcTime(c, x);
    n.held = (up ? up.held : false) || s < -1e-3 || s > c.src + 1e-3;
    n.rate = c.speed * (up ? up.rate : 1);
    n.vol = mvcLoud(c, x) * (up ? up.vol : 1);
  }
}
// громкость клипа в момент x: ползунок, плавность, переход
const mvcLoud = (c, x) => (c.vol === undefined ? 1 : c.vol) * mvFadeAt(c, x) * mvTrGain(c, x);

// ---------- элементы ----------
// Вложенный <video> или <img>: места в кадре у него нет, картинку берёт mvFlat. Полностью убирать нельзя: перестанет играть.
function mvcHide(el) {
  delete el.dataset.z;
  Object.assign(el.style, {left: 0, top: 0, width: '100%', height: '100%', zIndex: 0, opacity: 0, objectFit: 'contain', objectViewBox: '',
    clipPath: '', transform: '', transformOrigin: '', filter: '', mixBlendMode: '', maskImage: '', webkitMaskImage: ''});
}
// Холсты для узлов, которые видны; лишние убираются. Холст клипа открытой вкладки встаёт в кадр, вложенный остаётся в памяти.
function mvcCanvases() {
  const keep = new Set();
  for (const n of mv.nodes) {
    if (!n.sees) continue;
    keep.add(n.key);
    let o = mv.comps.get(n.key);
    if (!o) {
      const cv = document.createElement('canvas');
      cv.className = 'mv-layer';
      o = {cv, g: cv.getContext('2d'), ready: false};
      if (!n.up) mvCv.appendChild(cv);
      mv.comps.set(n.key, o);
    }
    if (!n.up) { o.cv.dataset.z = n.z; mvPlace(o.cv, n.c); }
  }
  for (const [key, o] of mv.comps) if (!keep.has(key)) { o.cv.remove(); mv.comps.delete(key); }
}
function mvcClear() {
  mv.nodes = [];
  for (const o of mv.comps.values()) o.cv.remove();
  mv.comps.clear();
}
// Картинка текста или фигуры с тем же именем появилась заново: загрузить ещё раз, где бы клип ни стоял
function mvcPicStale(id) {
  for (const [key, el] of mv.pics) if (key === id || String(key).endsWith('/' + id)) delete el.dataset.url;
}

// ---------- картинка ----------
// Из mvLook, до цвета и корректировок открытой вкладки: им нужны готовые холсты
function mvcPaint() {
  if (mv.file) return;
  for (const n of mv.nodes) if (n.sees && !n.up) mvcDraw(n, mvCv.clientWidth * (devicePixelRatio || 1) / mvQual, mvCv.clientHeight * (devicePixelRatio || 1) / mvQual);
}
// W, H — сколько точек занимает кадр, в котором стоит композиция
function mvcDraw(n, W, H) {
  const o = mv.comps.get(n.key);
  if (!o || cpWaits(n)) return;
  for (const tr of n.d.tracks) if (tr.kind === 'v' && !tr.off) for (const c of tr.clips) if (c.kf && mvShown(c, n.t)) kfPose(c, n.t);
  // Не крупнее, чем видно на экране, и не крупнее самого кадра. Шаг в 1/8: при ключах ширины холст не пересоздаётся на каждом кадре.
  const d = mvDocDims(n.d), b = mvBox(n.c), need = Math.max(b.w * W / d.w, b.h * H / d.h), k = Math.min(Math.ceil(need * 8) / 8, 1 / mvQual);
  const w = Math.max(Math.round(d.w * k), 2), h = Math.max(Math.round(d.h * k), 2);
  if (o.cv.width !== w || o.cv.height !== h) { o.cv.width = w; o.cv.height = h; }
  for (const m of mv.nodes) if (m.up === n && m.sees) mvcDraw(m, w, h);
  o.ready = mvFlat(n.d.tracks, o.g, n.t, {n});
}
