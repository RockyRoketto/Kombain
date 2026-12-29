// ---------- монтаж: слои дорожек, сведённые в один холст, и слой-корректировка в просмотре ----------
// mvFlat рисует то же, что вьюпорт собирает из <video> и <img> (mvPlace, mvFx, mvTrPlace, chromaShow): рамка, кадрирование, поворот,
// режим наложения, непрозрачность, размытие, тень, переходы, цвет. Корректировка (adjust.go) меняет уже нарисованное под ней.
// Во вьюпорте готовый холст непрозрачный и лежит над слоями, которые в него вошли: они играют под ним как обычно.
// Тем же холстом показываются стыки с переходом, где у клипа есть просветы (mvfSummed): обычными слоями их не сложить.
// Нет ни того, ни другого — нет и холста, просмотр идёт прежним путём.
const mvf = {cv: null, g: null, on: false, tmp: null, gl: null, grades: [], own: null, pads: []};

// ---------- корректировка на WebGL: цвет (chroma.js) → размытие → пиксели → сведение по маске ----------
// Точки считаются с левого верхнего угла, как в движке, переворот только при выводе.
// Цвет умножен на прозрачность: в композиции под корректировкой бывает пусто (tlAdjGraph). На чёрном холсте монтажа прозрачность везде 1.
const MVF_VERT = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`;
const MVF_HEAD = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D tex;
out vec4 frag;
`;
const MVF_FRAG = {
  // среднее по отрезкам длиной n вдоль оси; последний отрезок короче, как у pixelize
  box: `uniform ivec2 axis; uniform float n;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy), z = textureSize(tex, 0);
  int i = p.x * axis.x + p.y * axis.y, len = z.x * axis.x + z.y * axis.y;
  float a = float(i) * n, b = min(a + n, float(len)), sum = 0.0;
  ivec2 at = p * (1 - axis);
  vec4 c = vec4(0.0);
  for (int k = int(floor(a)); k < len && float(k) < b; k++) {
    float w = min(b, float(k + 1)) - max(a, float(k));
    c += texelFetch(tex, at + axis * k, 0) * w;
    sum += w;
  }
  frag = c / max(sum, 1e-6);
}`,
  // гауссиана вдоль оси, край кадра повторяется, как у gblur
  blur: `uniform ivec2 axis; uniform float sigma;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy), hi = textureSize(tex, 0) - 1;
  int r = int(ceil(sigma * 3.0));
  float k = -0.5 / (sigma * sigma), sum = 0.0;
  vec4 c = vec4(0.0);
  for (int i = -r; i <= r; i++) {
    float w = exp(float(i * i) * k);
    c += texelFetch(tex, clamp(p + axis * i, ivec2(0), hi), 0) * w;
    sum += w;
  }
  frag = c / sum;
}`,
  // обратно в полный размер после уменьшения в n раз
  grow: `uniform float n;
void main() { frag = texture(tex, gl_FragCoord.xy / n / vec2(textureSize(tex, 0))); }`,
  // under + (эффект - under) * маска. Маска как adjAlpha (adjust.go) в повёрнутой рамке, cut — кадрирование
  mix: `uniform sampler2D under;
uniform vec2 size, mid, box, rot;
uniform vec4 cut;
uniform float n, ell, soft, op;
float hill(float v) { v = clamp(v, 0.0, 1.0); return v * v * (3.0 - 2.0 * v); }
void main() {
  vec2 p = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y), d = p - mid;
  vec2 q = vec2(d.x * rot.x + d.y * rot.y, d.y * rot.x - d.x * rot.y) + box * 0.5;
  float a, small = min(box.x, box.y);
  if (ell > 0.5) {
    float r = length(2.0 * q / box - 1.0), one = 2.0 / small;
    a = soft <= one ? clamp((1.0 - r) / one + 0.5, 0.0, 1.0) : hill((1.0 - r) / soft);
  } else if (soft <= 0.0) a = 1.0;
  else {
    vec2 e = min(q, box - q) / (soft * small * 0.5);
    a = hill(e.x) * hill(e.y);
  }
  vec2 lo = q - cut.xy * box, hi = (1.0 - cut.zw) * box - q;
  a *= clamp(min(min(lo.x, lo.y), min(hi.x, hi.y)) + 0.5, 0.0, 1.0) * op;
  ivec2 at = ivec2(p);
  frag = mix(texelFetch(under, at, 0), texelFetch(tex, n > 0.0 ? ivec2(floor(p / n)) : at, 0), a);
}`,
};
function mvfGL() {
  if (mvf.gl && !mvf.gl.gl.isContextLost()) return mvf.gl;
  const cv = document.createElement('canvas'), gl = cv.getContext('webgl2', {antialias: false});
  if (!gl) return null;
  const wide = !!gl.getExtension('EXT_color_buffer_float'), make = (kind, text) => { const sh = gl.createShader(kind); gl.shaderSource(sh, text); gl.compileShader(sh); return sh; };
  const progs = {};
  for (const [name, text] of Object.entries(MVF_FRAG)) {
    const prog = gl.createProgram();
    gl.attachShader(prog, make(gl.VERTEX_SHADER, MVF_VERT));
    gl.attachShader(prog, make(gl.FRAGMENT_SHADER, MVF_HEAD + text));
    gl.bindAttribLocation(prog, 0, 'p');
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { console.error('mvflat', name, gl.getProgramInfoLog(prog)); return null; }
    const u = {};
    for (let i = 0, n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS); i < n; i++) { const x = gl.getActiveUniform(prog, i).name; u[x] = gl.getUniformLocation(prog, x); }
    progs[name] = {prog, u};
  }
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  return mvf.gl = {cv, gl, progs, wide, tex: new Map()};
}
// текстура по имени; размер меняется редко, поэтому память под неё выделяется один раз
function mvfTex(G, name, w, h) {
  const {gl} = G;
  let x = G.tex.get(name);
  if (!x) {
    x = {tex: gl.createTexture(), fb: null, w: 0, h: 0};
    gl.bindTexture(gl.TEXTURE_2D, x.tex);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
    G.tex.set(name, x);
  }
  gl.bindTexture(gl.TEXTURE_2D, x.tex);
  if (w && (x.w !== w || x.h !== h)) {
    gl.texImage2D(gl.TEXTURE_2D, 0, G.wide ? gl.RGBA16F : gl.RGBA8, w, h, 0, gl.RGBA, G.wide ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
    if (!x.fb) { x.fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, x.fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, x.tex, 0); }
    x.w = w; x.h = h;
  }
  return x;
}
// один проход: из текстуры from в текстуру to (null — на холст)
function mvfPass(G, name, from, to, w, h, set) {
  const {gl} = G, {prog, u} = G.progs[name], out = to && mvfTex(G, to, w, h);
  gl.useProgram(prog);
  gl.bindFramebuffer(gl.FRAMEBUFFER, out ? out.fb : null);
  gl.viewport(0, 0, w, h);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, G.tex.get(from).tex);
  gl.uniform1i(u.tex, 0);
  set(gl, u);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  return to;
}
// размер «пикселя» в точках кадра монтажа, меньше двух эффекта нет (adjBlock)
function mvfBlock(c, d = mvCanvasDims()) { const n = Math.round((c.adj.px || 0) * d.h); return n >= 2 ? Math.min(n, 1024) : 0; }
const mvfOp = (c, at) => (c.op ?? 1) * mvFadeAt(c, at);
// меняет ли корректировка что-нибудь сейчас
const mvfActs = (c, at, d) => !c.adj.off && mvfOp(c, at) > 0 && (chromaGraded(c) || c.blur > 0 || mvfBlock(c, d) > 0);
// Один холст цвета на все слои внутри композиций: результат сразу уходит в холст композиции, а число WebGL в окне ограничено
function mvfOwn() {
  if (!mvf.own || mvf.own.gl.isContextLost()) mvf.own = chromaMake();
  return mvf.own;
}
// корректировка c меняет холст g, d — кадр монтажа; no — какая она по счёту снизу: у каждой своя таблица LUT, -1 — внутри композиции
function mvfAdjust(g, c, at, no, d) {
  const G = mvfGL(), W = g.canvas.width, H = g.canvas.height;
  if (!G) return;
  const {gl, cv} = G;
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  gl.activeTexture(gl.TEXTURE0);
  const load = (name, src) => { mvfTex(G, name); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src); return name; };
  load('under', g.canvas);
  let now = 'under';
  if (chromaGraded(c)) {
    let l = no < 0 ? mvfOwn() : mvf.grades[no];
    if (no >= 0 && (!l || l.gl.isContextLost())) l = mvf.grades[no] = chromaMake();
    if (l && chromaRun(l, g.canvas, c, W, H)) now = load('grade', l.cv);
  }
  const sigma = (c.blur || 0) * H;
  if (sigma > .05) {
    // широкое размытие считается на уменьшенной картинке; уменьшение и растяжка сами размывают, это вычтено
    const f = Math.max(Math.floor(sigma / 4), 1), w = Math.ceil(W / f), h = Math.ceil(H / f);
    if (f > 1) {
      now = mvfPass(G, 'box', now, 'b1', w, H, (gl, u) => { gl.uniform2i(u.axis, 1, 0); gl.uniform1f(u.n, f); });
      now = mvfPass(G, 'box', now, 'b2', w, h, (gl, u) => { gl.uniform2i(u.axis, 0, 1); gl.uniform1f(u.n, f); });
    }
    const s = f > 1 ? Math.sqrt(sigma * sigma - (f * f - 1) / 12 - f * f / 6) / f : sigma;
    now = mvfPass(G, 'blur', now, 'b3', w, h, (gl, u) => { gl.uniform2i(u.axis, 1, 0); gl.uniform1f(u.sigma, s); });
    now = mvfPass(G, 'blur', now, 'b4', w, h, (gl, u) => { gl.uniform2i(u.axis, 0, 1); gl.uniform1f(u.sigma, s); });
    if (f > 1) now = mvfPass(G, 'grow', now, 'b5', W, H, (gl, u) => gl.uniform1f(u.n, f));
  }
  const n = mvfBlock(c, d) * H / d.h;   // в просмотре блок может быть дробным
  if (n > 0) {
    const w = Math.ceil(W / n - 1e-4), h = Math.ceil(H / n - 1e-4);
    now = mvfPass(G, 'box', now, 'p1', w, H, (gl, u) => { gl.uniform2i(u.axis, 1, 0); gl.uniform1f(u.n, n); });
    now = mvfPass(G, 'box', now, 'p2', w, h, (gl, u) => { gl.uniform2i(u.axis, 0, 1); gl.uniform1f(u.n, n); });
  }
  const b = mvBox(c), o = mvCropOf(c), a = (c.rot || 0) * Math.PI / 180;
  mvfPass(G, 'mix', now, null, W, H, (gl, u) => {
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, G.tex.get('under').tex);
    gl.uniform1i(u.under, 1);
    gl.uniform2f(u.size, W, H);
    gl.uniform2f(u.mid, (b.x + b.w / 2) * W, (b.y + b.h / 2) * H);
    gl.uniform2f(u.box, b.w * W, b.h * H);
    gl.uniform2f(u.rot, Math.cos(a), Math.sin(a));
    gl.uniform4f(u.cut, o.l, o.t, o.r, o.b);
    gl.uniform1f(u.n, n);
    gl.uniform1f(u.ell, c.adj.k === 'ell' ? 1 : 0);
    gl.uniform1f(u.soft, c.adj.f || 0);
    gl.uniform1f(u.op, Math.min(mvfOp(c, at), 1));
  });
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'copy';
  g.drawImage(cv, 0, 0);
  g.restore();
}

// ---------- слои ----------
// элемент, который сейчас показывает клип; ready — его кадр уже на месте; n — композиция, где клип лежит (mvcomp.js)
function mvFlatEl(c, n, at) {
  const key = mvcKey(n, c);
  if (c.comp) { const o = mv.comps.get(key); return o ? {el: o.cv, ready: o.ready} : {el: null, ready: true}; }
  const e = mv.pool.find(p => p.clip === key && p.ready && !p.el.classList.contains('mv-off')), el = e ? e.el : mv.pics.get(key);
  if (!el || el.classList.contains('hide')) return {el: null, ready: true};
  return {el: c.seq ? mtShapePic(c, at, el) : el, ready: el.tagName === 'VIDEO' ? el.readyState >= 2 && !el.seeking : el.complete};
}
// Слой c картинкой src (el или холст цвета) на g. Порядок как в mvPlace и mvTrPlace: кадрирование, поворот вокруг середины рамки,
// размытие и тень, увеличение и сдвиг перехода в координатах кадра, срез и непрозрачность. d — кадр монтажа, где лежит клип.
// sum — слой сведения стыка (mvFlat): свою долю берёт каждая сторона, а не только уходящая.
function mvFlatDraw(g, c, src, at, d, sum = false) {
  const W = g.canvas.width, H = g.canvas.height, sw = chromaW(src), sh = chromaH(src);   // у битой картинки 0: drawImage оборвал бы весь кадр
  const b = mvBox(c), o = mvCropOf(c), cw = 1 - o.l - o.r, ch = 1 - o.t - o.b, st = mvTrAt(c, at), L = st && mvTrLook(sum ? {...st, cut: false} : st);
  const op = Math.min(Math.max((c.op ?? 1) * mvFadeAt(c, at) * (L ? L.op : 1), 0), 1);
  if (!sw || !sh || !(cw > 0 && ch > 0) || op <= 0) return;
  const paint = to => {
    to.save();
    let s = 1;
    if (L) {
      if (L.poly) { to.beginPath(); L.poly.forEach(([x, y]) => to.lineTo(x * W, y * H)); to.closePath(); to.clip(); }
      s = Math.min(L.zoom, d.w);
      const zx = s !== 1 ? (Math.ceil((d.w - 1) / 2) + .5) / d.w * W : W / 2, zy = s !== 1 ? (Math.ceil((d.h - 1) / 2) + .5) / d.h * H : H / 2;   // как в mvTrPlace
      to.translate(zx + L.dx * W, zy + L.dy * H);
      to.scale(s, s);
      to.translate(-zx, -zy);
    }
    const fx = [];   // filter холста считается уже на кадре: сдвиг тени за поворотом не идёт, а увеличение нужно учесть самим
    if (c.blur) fx.push(`blur(${c.blur * H * s}px)`);
    if (c.shA) {
      const [R, G, B] = chromaRGB(c.shC || '#000000').map(v => Math.round(v * 255));
      fx.push(`drop-shadow(${(c.shX || 0) * H * s}px ${(c.shY || 0) * H * s}px ${(c.shB || 0) * H * s}px rgba(${R},${G},${B},${c.shA}))`);
    }
    if (fx.length) to.filter = fx.join(' ');
    to.imageSmoothingQuality = 'medium';
    to.translate((b.x + b.w / 2) * W, (b.y + b.h / 2) * H);
    if (c.rot) to.rotate(c.rot * Math.PI / 180);
    to.drawImage(src, o.l * sw, o.t * sh, cw * sw, ch * sh, (o.l - .5) * b.w * W, (o.t - .5) * b.h * H, cw * b.w * W, ch * b.h * H);
    to.restore();
  };
  const put = () => {
    g.globalAlpha = op;
    g.globalCompositeOperation = mvfMode(c.blend);
  };
  g.save();
  if (L && L.circle || c.shA && op < 1) {   // мягкий круг: слой на отдельном холсте, лишнее стирается. Тень полупрозрачного слоя тоже: сквозь него она не видна
    const cv = mvf.tmp || (mvf.tmp = document.createElement('canvas')), k = cv.getContext('2d');
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; } else k.clearRect(0, 0, W, H);
    paint(k);
    if (L && L.circle) {
      const N = 30, R = Math.hypot(W, H) / 2 * 2.5, fill = k.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, R);
      for (let j = 0; j <= N; j++) fill.addColorStop(j / N, `rgba(0,0,0,${Math.min(Math.max(L.circle(j / N * 2.5), 0), 1).toFixed(3)})`);
      k.save();
      k.globalCompositeOperation = 'destination-in';
      k.fillStyle = fill;
      k.fillRect(0, 0, W, H);
      k.restore();
    }
    put();
    g.drawImage(cv, 0, 0);
  } else { put(); paint(g); }
  g.restore();
}
// название режима наложения для холста: кроме сложения, те же, что у mix-blend-mode
const mvfMode = blend => blend === 'plus-lighter' ? 'lighter' : blend || 'source-over';
// Режимы, которые над пустотой композиции считаются от чёрного, как в движке (tlBlendGraph): холст оставил бы там сам слой.
// У остальных режимов слой над чёрным такой же, как без него.
const MVF_VOID = ['multiply', 'darken', 'overlay', 'hard-light'];
function mvfPad(i, W, H) {
  const g = mvf.pads[i] || (mvf.pads[i] = document.createElement('canvas').getContext('2d'));
  if (g.canvas.width !== W || g.canvas.height !== H) { g.canvas.width = W; g.canvas.height = H; } else g.clearRect(0, 0, W, H);
  return g;
}
function mvFlatVoid(g, c, src, at, d) {
  const lay = mvfPad(0, g.canvas.width, g.canvas.height);
  mvFlatDraw(lay, {...c, blend: ''}, src, at, d);
  mvFlatOnVoid(g, lay, c.blend);
}
// готовый слой lay в режиме blend поверх g
function mvFlatOnVoid(g, lay, blend) {
  const W = g.canvas.width, H = g.canvas.height, black = mvfPad(1, W, H);
  const put = (to, from, mode) => { to.save(); to.globalCompositeOperation = mode; to.drawImage(from.canvas, 0, 0); to.restore(); };
  black.fillStyle = '#000';
  black.fillRect(0, 0, W, H);
  put(black, lay, blend);
  put(black, lay, 'destination-in');   // слой над чёрным
  put(lay, g, 'destination-in');       // слой там, где под ним что-то есть
  put(g, lay, blend);
  put(g, black, 'destination-over');
}
// Стык с переходом. xfade смешивает клипы вместе с их прозрачностью и только потом кладёт на нижние дорожки: A × доля + B × доля.
// Наложение «A поверх целого B» даёт то же, лишь когда оба клипа непрозрачны на весь кадр, иначе сквозь A виден весь B, а слой ниже пропадает.
// Поэтому стороны складываются в отдельном слое. Шторки и сдвиги делят кадр между клипами, там складывать нечего.
const MVF_SUM = ['fade', 'fadeblack', 'fadewhite', 'circleopen', 'circleclose', 'zoomin'];
const mvfSummed = st => !!st && st.cut && MVF_SUM.includes(st.k);
// закрывает ли клип весь кадр без просветов: тогда стык верен и из обычных слоёв вьюпорта
function mvfSolid(c, at) {
  if (c.comp || c.seq || c.adj || c.key || c.blend || c.blur || c.shA || c.rot || (c.op ?? 1) < 1 || mvFadeAt(c, at) < 1) return false;
  if (c.cl || c.ct || c.cr || c.cb || !/\.(mp4|m4v|mpe?g|ts|m2ts|avi|wmv|flv|jpe?g|bmp)$/i.test(c.path)) return false;
  const b = mvBox(c);
  return b.x < 1e-3 && b.y < 1e-3 && b.x + b.w > .999 && b.y + b.h > .999;
}
// Кадр дорожек tracks в момент at на чёрном холсте g, у композиции n — на прозрачном. top — номер верхней дорожки, skip — id клипа, который не рисуется,
// drawn — холсты цвета, уже посчитанные в этом кадре (chromaShow). Клипы уже стоят в позе момента at (kfPose).
// false — какой-то слой ещё грузится или перематывается: он нарисован прежним кадром или пропущен.
function mvFlat(tracks, g, at, {top = Infinity, skip = -1, drawn, n = null} = {}) {
  const W = g.canvas.width, H = g.canvas.height, d = n ? mvDocDims(n.d) : mvCanvasDims();
  let ready = true, no = 0;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
  if (n) g.clearRect(0, 0, W, H);
  else { g.fillStyle = '#000'; g.fillRect(0, 0, W, H); }
  tracks.forEach((tr, z) => {
    if (tr.off || tr.kind !== 'v' || z > top) return;
    // у стыка с переходом уходящий клип лежит над приходящим, плашка цвета над обоими
    const list = tr.clips.filter(c => c.id !== skip && mvShown(c, at)).map(c => ({c, st: mvTrAt(c, at)})).sort((a, b) => (a.st && a.st.role === 'a' ? 1 : 0) - (b.st && b.st.role === 'a' ? 1 : 0));
    const sum = list.some(x => mvfSummed(x.st)) && mvfPad(2, W, H);
    for (const {c, st} of list) {
      if (c.adj) { if (mvfActs(c, at, d)) mvfAdjust(g, c, at, n ? -1 : no++, d); continue; }
      const {el, ready: here} = mvFlatEl(c, n, at);
      if (!here) ready = false;
      if (!el) continue;
      let src = el;
      if (c.key || chromaGraded(c)) {
        const l = n ? mvfOwn() : chromaLayers.get(el), w = chromaW(el), h = chromaH(el);
        if (n) src = l && w && h && chromaRun(l, el, c, w, h) ? l.cv : el;
        else src = l && drawn && drawn.has(l.cv) ? l.cv : chromaPaint(el, c) || el;
      }
      if (sum && mvfSummed(st)) mvFlatDraw(sum, {...c, blend: 'plus-lighter'}, src, at, d, true);
      else if (n && MVF_VOID.includes(c.blend)) mvFlatVoid(g, c, src, at, d);
      else mvFlatDraw(g, c, src, at, d);
    }
    for (const {c, st} of list) {
      const bg = st && (st.role === 'b' || !st.cut) && mvTrLook(st).bg;
      if (!bg) continue;
      const to = sum && mvfSummed(st) ? sum : g;   // цвет стыка входит в смесь до наложения
      to.save();
      to.globalAlpha = bg.a;
      to.globalCompositeOperation = to === g ? mvfMode(c.blend) : 'source-over';
      to.fillStyle = bg.color;
      to.fillRect(0, 0, W, H);
      to.restore();
    }
    if (sum) {
      const blend = list.find(x => mvfSummed(x.st)).c.blend;   // у стыка режим наложения общий (mvTrMap)
      if (n && MVF_VOID.includes(blend)) mvFlatOnVoid(g, sum, blend);
      else { g.save(); g.globalCompositeOperation = mvfMode(blend); g.drawImage(sum.canvas, 0, 0); g.restore(); }
    }
  });
  return ready;
}

// ---------- холст во вьюпорте ----------
// Номер верхней дорожки, которой нужен холст: корректировка, которая сейчас что-то меняет, или стык с переходом у клипа с просветами.
// -1 — такой нет
function mvFlatTop(at) {
  let top = -1;
  const needs = c => mvShown(c, at) && (c.adj ? mvfActs(c, at) : mvfSummed(mvTrAt(c, at)) && !mvfSolid(c, at));
  tkTracks.forEach((tr, z) => { if (tr.kind === 'v' && !tr.off && tr.clips.some(needs)) top = z; });
  return top;
}
// Из mvLook, когда слои уже на местах. drawn — холсты цвета этого кадра.
function mvFlatShow(drawn) {
  const top = mv.file ? -1 : mvFlatTop(tkAt), was = mvf.on;
  mvf.on = top >= 0;
  if (!mvf.on) { if (was) mvf.cv.classList.add('hide'); return; }
  if (!mvf.cv) {
    mvf.cv = document.createElement('canvas');
    mvf.cv.className = 'mv-layer';
    Object.assign(mvf.cv.style, {left: 0, top: 0, width: '100%', height: '100%'});
    mvf.g = mvf.cv.getContext('2d', {alpha: false});
    mvCv.appendChild(mvf.cv);
  }
  const {cv, g} = mvf, d = mvCanvasDims(), k = Math.min(1, mvCv.clientWidth * (devicePixelRatio || 1) / d.w) / mvQual;
  const w = Math.max(Math.round(d.w * k), 2), h = Math.max(Math.round(d.h * k), 2);
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  cv.style.zIndex = (top + 1) * 4 + 4;   // над всеми слоями своей дорожки (mvTrPlace) и над плашкой цвета перехода (mvTrFrame): она в холсте уже есть
  mvFlat(tkTracks, g, tkAt, {top, drawn});
  cv.classList.remove('hide');
}
// на паузе кадр слоя приходит позже: после перемотки или загрузки
function mvFlatWatch(el) { ['seeked', 'loadeddata', 'load'].forEach(n => el.addEventListener(n, () => { if (mvf.on || mv.nodes.length) mvLook(); })); }
