// Удаление фона и цветокоррекция в просмотре. Поверх слоя кладётся canvas с WebGL, сам слой становится невидимым, но продолжает играть.
// Формулы те же, что у ffmpeg (tlKeyChain и tlGradeChain в timeline.go, LUT — lut3d с таблицей из lutBake в lut.go): просмотр и результат совпадают.
const chromaLayers = new Map();   // элемент-источник → {cv, gl, u}
const CHROMA_FRAG = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 v;
out vec4 frag;
uniform sampler2D tex;
uniform vec3 key;
uniform float sim, soft, spill, mode, keyed;
uniform vec3 gain;
uniform float mid, con, bri, sat;
uniform sampler3D lut;
uniform float lutN, lutA;
// между точками таблицы по тетраэдрам, как lut3d: от ближнего угла к дальнему, сначала по оси с большей дробной частью
vec3 lutAt(vec3 c) {
  vec3 p = c * (lutN - 1.0);
  ivec3 a = ivec3(min(floor(p), lutN - 2.0));
  vec3 d = p - vec3(a);
  ivec3 x = ivec3(1, 0, 0), y = ivec3(0, 1, 0), z = ivec3(0, 0, 1), i, j;
  if (d.r >= d.g) { if (d.g >= d.b) { i = x; j = y; } else if (d.r >= d.b) { i = x; j = z; } else { i = z; j = x; } }
  else { if (d.r >= d.b) { i = y; j = x; } else if (d.g >= d.b) { i = y; j = z; } else { i = z; j = y; } }
  float hi = max(d.r, max(d.g, d.b)), lo = min(d.r, min(d.g, d.b)), me = d.r + d.g + d.b - hi - lo;
  return (1.0 - hi) * texelFetch(lut, a, 0).rgb + (hi - me) * texelFetch(lut, a + i, 0).rgb
    + (me - lo) * texelFetch(lut, a + i + j, 0).rgb + lo * texelFetch(lut, a + 1, 0).rgb;
}
void main() {
  vec4 s = texture(tex, v);
  vec3 c = s.rgb;
  float a = 1.0;
  if (keyed > 0.5) {
    float d = length(c - key) / 1.7320508;
    a = soft > 0.0001 ? clamp((d - sim) / soft, 0.0, 1.0) : step(sim, d);
    if (mode > 1.5) c.b = max(c.b - max(c.b - (c.r + c.g) * 0.5, 0.0) * spill, 0.0);
    else if (mode > 0.5) c.g = max(c.g - max(c.g - (c.r + c.b) * 0.5, 0.0) * spill, 0.0);
  }
  c = pow(clamp(c * gain, 0.0, 1.0), vec3(mid));
  c = clamp((c - 0.5) * con + 0.5 + bri, 0.0, 1.0);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = clamp(l + (c - l) * sat, 0.0, 1.0);
  if (lutA > 0.0) c = clamp(mix(c, lutAt(c), lutA), 0.0, 1.0);
  frag = vec4(c, a * s.a);
}`;
const CHROMA_VERT = `#version 300 es
in vec2 p;
out vec2 v;
void main() { v = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;
// холст с шейдером; пока его не показали, он скрыт
function chromaMake() {
  const cv = document.createElement('canvas');
  cv.className = 'mv-layer hide';
  const gl = cv.getContext('webgl2', {premultipliedAlpha: false, antialias: false});
  if (!gl) return null;
  const prog = gl.createProgram();
  [[gl.VERTEX_SHADER, CHROMA_VERT], [gl.FRAGMENT_SHADER, CHROMA_FRAG]].forEach(([kind, text]) => {
    const sh = gl.createShader(kind);
    gl.shaderSource(sh, text);
    gl.compileShader(sh);
    gl.attachShader(prog, sh);
  });
  gl.bindAttribLocation(prog, 0, 'p');
  gl.linkProgram(prog);
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  const u = {};
  ['key', 'sim', 'soft', 'spill', 'mode', 'keyed', 'gain', 'mid', 'con', 'bri', 'sat', 'lut', 'lutN', 'lutA'].forEach(n => { u[n] = gl.getUniformLocation(prog, n); });
  gl.uniform1i(u.lut, 1);   // таблица на своём месте: две текстуры разного вида на одном нельзя
  return {cv, gl, u, lut: null};
}
// холст больше не нужен: видеокарта освобождается сразу, а не когда до него дойдёт сборщик мусора (браузер держит не больше 16 таких)
function chromaDrop(src, l) {
  l.cv.remove();
  chromaLayers.delete(src);
  if (!l.gl.isContextLost()) l.gl.getExtension('WEBGL_lose_context')?.loseContext();
}
function chromaLayer(src) {
  let l = chromaLayers.get(src);
  if (l && !l.gl.isContextLost()) return l;
  const seen = !!l;
  if (l) chromaDrop(src, l);   // браузер отобрал видеокарту (много холстов, сон, сбой драйвера): старый холст остался бы чёрным
  l = chromaMake();
  if (!l) return null;
  chromaLayers.set(src, l);
  mvCv.appendChild(l.cv);
  const cv = l.cv;
  cv.addEventListener('webglcontextlost', () => { if (cv.isConnected) mvLook(); });
  if (seen) return l;
  // на паузе кадр меняется только после перемотки или загрузки
  ['seeked', 'loadeddata', 'load'].forEach(n => src.addEventListener(n, () => mvLook()));
  return l;
}

// ---------- LUT: таблицы цвета из файлов .cube ----------
// Файл читает программа (lut.go), сюда приходят готовые числа. Пока таблица едет или файла нет, клип виден без LUT.
const lutTables = new Map();   // путь → {n, data, error}
const lutOn = c => !!c.lut && (c.lutA ?? 1) > 0;
function lutTable(path) {
  let e = lutTables.get(path);
  if (e) return e;
  e = {n: 0, data: null, error: ''};
  lutTables.set(path, e);
  e.ready = api('lut', {path}).then(r => {
    if (r.data) {
      e.n = r.n;
      e.data = new Float32Array(Uint8Array.from(atob(r.data), x => x.charCodeAt(0)).buffer);
    } else e.error = r.error || t('net.err');
    mvLook();
    mtFramePanel();
  });
  return e;
}
// таблица в видеокарту; у каждого слоя свой WebGL, поэтому и текстура своя
function lutBind(l, tab) {
  if (l.lut === tab) return;
  const {gl, u} = l;
  gl.activeTexture(gl.TEXTURE1);
  if (!l.lutTex) {
    l.lutTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, l.lutTex);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_3D, k, gl.NEAREST);
  }
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);   // с переворотом трёхмерную текстуру не загрузить
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB32F, tab.n, tab.n, tab.n, 0, gl.RGB, gl.FLOAT, tab.data);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.activeTexture(gl.TEXTURE0);
  gl.uniform1f(u.lutN, tab.n);
  l.lut = tab;
}
const chromaRGB = hex => [1, 3, 5].map(i => parseInt(hex.substr(i, 2), 16) / 255);
// Какой канал освобождать от отсвета: 1 зелёный, 2 синий, 0 никакой. Как в tlKeyChain
const chromaMode = ([r, g, b]) => g >= r && g >= b ? 1 : b >= r ? 2 : 0;
const chromaGraded = c => !!(c.cBri || c.cCon || c.cMid || c.cSat || c.cTemp || c.cTint || lutOn(c));
// картинка src с удалённым фоном и цветом клипа c на холсте l; false — картинки ещё нет
function chromaRun(l, src, c, cw, ch) {
  const {cv, gl, u} = l, rgb = c.key ? chromaRGB(c.key) : [0, 0, 0];
  if (cv.width !== cw || cv.height !== ch) { cv.width = cw; cv.height = ch; gl.viewport(0, 0, cw, ch); }
  try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src); } catch (err) { return false; }
  gl.uniform1f(u.keyed, c.key ? 1 : 0);
  gl.uniform3f(u.gain, 1 + .3 * (c.cTemp || 0), 1 - .3 * (c.cTint || 0), 1 - .3 * (c.cTemp || 0));
  gl.uniform1f(u.mid, Math.pow(2, -(c.cMid || 0)));
  gl.uniform1f(u.con, Math.pow(2, 2 * (c.cCon || 0)));
  gl.uniform1f(u.bri, (c.cBri || 0) / 2);
  gl.uniform1f(u.sat, 1 + (c.cSat || 0));
  gl.uniform3fv(u.key, rgb);
  gl.uniform1f(u.sim, c.keySim || 0);
  gl.uniform1f(u.soft, c.keyBlend || 0);
  gl.uniform1f(u.spill, c.keySpill || 0);
  gl.uniform1f(u.mode, chromaMode(rgb));
  const tab = lutOn(c) ? lutTable(c.lut) : null;
  if (tab && tab.data) lutBind(l, tab);
  gl.uniform1f(u.lutA, tab && tab.data ? c.lutA ?? 1 : 0);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  return true;
}
// размер картинки: <video>, <img> или холст композиции
const chromaW = src => src.videoWidth || src.naturalWidth || (src.getContext ? src.width : 0), chromaH = src => src.videoHeight || src.naturalHeight || (src.getContext ? src.height : 0);
// холст клипа с его цветом; null — не посчитался.
function chromaPaint(src, c) {
  const w = chromaW(src), h = chromaH(src), l = w && h ? chromaLayer(src) : null;
  if (!l) return null;
  // Качество просмотра: считать меньше точек. У копии файл уже уменьшен, второй раз не делим
  // холст композиции тоже уже уменьшен (mvcDraw)
  const it = mtFile(c.path), s = c.comp ? 1 : Math.min(1, ((it && it.w) || w) / mvQual / w);
  return chromaRun(l, src, c, Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))) ? l.cv : null;
}
function chromaShow(src, c, used) {
  if ((!c.key && !chromaGraded(c)) || mv.file) return;
  const cv = chromaPaint(src, c);
  if (!cv) return;
  mvPlace(cv, c);
  cv.style.zIndex = src.style.zIndex;
  cv.style.opacity = src.style.opacity;
  cv.classList.remove('hide');
  src.style.opacity = 0;
  used.add(cv);
}
// Что в этом кадре не показано, прячется; слой от удалённого элемента убирается совсем
function chromaSweep(used) {
  for (const [src, l] of chromaLayers) {
    if (!src.isConnected) chromaDrop(src, l);
    else if (!used.has(l.cv)) l.cv.classList.add('hide');
  }
}

// ---------- пипетка: следующее нажатие во вьюпорте берёт цвет фона ----------
let chromaPick = false;
const chromaPicking = () => chromaPick;
function chromaPickToggle() {
  chromaPick = !chromaPick;
  if (chromaPick) mtTextTool(false);
  mvStage.classList.toggle('mv-pick', chromaPick);
}
function chromaSample(src, u, v) {
  const w = chromaW(src), h = chromaH(src);
  if (!w || !h) return '';
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const g = cv.getContext('2d', {willReadFrequently: true});
  g.drawImage(src, 0, 0, w, h);
  // среднее по маленькому квадрату: один пиксель видео шумит
  const x = Math.max(Math.round(u * w) - 2, 0), y = Math.max(Math.round(v * h) - 2, 0), d = g.getImageData(x, y, 5, 5).data, sum = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < d.length; i += 4) { if (d[i + 3]) { sum[0] += d[i]; sum[1] += d[i + 1]; sum[2] += d[i + 2]; n++; } }
  return n ? '#' + sum.map(s => Math.round(s / n).toString(16).padStart(2, '0')).join('') : '';
}
// перехват раньше обработчиков вьюпорта: в этом режиме нажатие не двигает и не выбирает слой
mvStage.addEventListener('pointerdown', e => {
  if (!chromaPick || e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  chromaPickToggle();
  const c = mtFrameOne(), live = c && mv.live.find(x => x.c.id === c.id), src = live ? live.e.el : c && (mv.pics.get(c.id) || (mv.comps.get(c.id) || {}).cv);
  if (src) {
    // от точки на экране к точке исходника: без поворота, в долях рамки слоя
    const r = mvCv.getBoundingClientRect(), b = mvBox(c), a = -(c.rot || 0) * Math.PI / 180;
    const dx = e.clientX - r.left - (b.x + b.w / 2) * r.width, dy = e.clientY - r.top - (b.y + b.h / 2) * r.height;
    const u = .5 + (dx * Math.cos(a) - dy * Math.sin(a)) / (b.w * r.width), v = .5 + (dx * Math.sin(a) + dy * Math.cos(a)) / (b.h * r.height);
    const color = u >= 0 && u <= 1 && v >= 0 && v <= 1 ? chromaSample(src, u, v) : '';
    if (color) { tkDo(() => { c.key = color; }); return; }
  }
  mtFramePanel();
}, true);
