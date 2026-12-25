// ---------- на клипе в дорожке: линия плавного появления и исчезания с кружком, полоски готовых анимаций ----------
// Линия — поля fadeIn и fadeOut, те же, что в инспекторе. Край с переходом плавность заменяет он (mvFadeAt, tlFades), там линии и кружка нет.
// Кружок стоит под полоской с названием и не ближе TK_FD_IN точек к краю: край остаётся обрезке (.tk-edge), низ клипа — ромбикам ключей.
const TK_FD_IN = 22, TK_FD_MIN_W = 64, TK_FD_MIN_H = 54;   // на клипе уже и в дорожке ниже (если есть ключи) кружку нет места
let tkFdNow = null;   // кружок под мышью во время тяги: {id, side}
const tkFdKey = side => side === 'i' ? 'fadeIn' : 'fadeOut';
const tkFdName = side => t(side === 'i' ? 'anim.in' : 'anim.out');
const tkFdOff = (c, side) => { const x = tkTrNow && tkTrNow.get(c.id); return !!(x && x[side]); };
const tkFdLen = (c, side) => tkFdOff(c, side) ? 0 : Math.min(c[tkFdKey(side)] || 0, tkLen(c));

function tkFadePaint(el, c, tr) {
  const W = tkLen(c) * tkPps, dots = W >= TK_FD_MIN_W && !tkSmall(tr) && (!kfHas(c) || tkRowH(tr) >= TK_FD_MIN_H);
  let html = '';
  for (const side of ['i', 'o']) {
    if (tkFdOff(c, side)) continue;
    const d = tkFdLen(c, side), w = d * tkPps, at = side === 'i' ? 'left' : 'right';
    if (w > 0) {
      const line = side === 'i' ? 'M0 1L1 0' : 'M0 0L1 1', shade = side === 'i' ? 'M0 0H1L0 1z' : 'M1 0H0L1 1z';
      html += `<i class="tk-fd ${at}" style="width:${w.toFixed(1)}px"><svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true"><path class="s" d="${shade}"/><path class="b" d="${line}"/><path class="l" d="${line}"/></svg></i>`;
    }
    if (dots) {
      const x = Math.min(Math.max(w, TK_FD_IN), W - TK_FD_IN - 18), now = tkFdNow && tkFdNow.id === c.id && tkFdNow.side === side;
      html += `<b class="tk-fdot${w > 0 ? '' : ' zero'}${now ? ' act' : ''}" data-side="${side}" title="${esc(`${tkFdName(side)}: ${tkTrSecs(d)}. ${t('tk.fadeTip')}`)}" style="${at}:${x.toFixed(1)}px"></b>`;
    }
  }
  tkFdBox(el, 'tk-fds', html);
}
function tkFdBox(el, cls, html) {
  let box = el.querySelector('.' + cls);
  if (!html && !box) return;
  if (!box) { box = document.createElement('div'); box.className = cls; el.appendChild(box); }
  if (box.dataset.h !== html) { box.dataset.h = html; box.innerHTML = html; }
}
// всё, что зависит от длины клипа: обрезка края рисует это на ходу
function tkLivePaint(el, c) {
  tkFadePaint(el, c, tkTrackOf(c));
  tkFxPaint(el, c, tkTrackOf(c));
  if (c.kf || el.querySelector('.tk-kfs')) kfPaintClip(el, c);
  tkAnimPaint(el, c, tkTrackOf(c));
  tkWaveDraw(el, c);   // высота волны зависит от громкости и плавности
}

// ---------- тяга кружка ----------
function tkFadeDown(e, c, side) {
  const key = tkFdKey(side), before = tkState(), x0 = e.clientX, d0 = tkFdLen(c, side), len = tkLen(c), el = tkEls.get(c.id);
  const lim = Math.max(len - tkFdLen(c, side === 'i' ? 'o' : 'i'), d0), pts = tkSnapPts(new Set([c.id]));   // появление и исчезание не заходят друг на друга
  let moved = false;
  tkFdNow = {id: c.id, side};
  tkFadePaint(el, c, tkTrackOf(c));
  tkDrag(e, ev => {
    if (!moved && Math.abs(ev.clientX - x0) < 3) return;
    moved = true;
    const dx = (ev.clientX - x0) / tkPps;
    let x = side === 'i' ? c.at + d0 + dx : tkEnd(c) - d0 + dx;
    x += tkSnapBy([x], pts);
    const d = tkRound(Math.min(Math.max(side === 'i' ? x - c.at : tkEnd(c) - x, 0), lim));
    mtPut(c, key, mtRnd(Math.min(d, lim), 2), 0);
    tkWaveDraw(el, c);
    tkFadePaint(el, c, tkTrackOf(c));
    tkDragTip(el, ev.clientX, `${tkFdName(side)} ${tkTrSecs(c[key] || 0)}`);
    mtLive();
  }, () => {
    tkFdNow = null;
    tkDragTip(null);
    $('tkSnapLine').classList.add('hide');
    if (moved) tkCommit(before); else tkFadePaint(el, c, tkTrackOf(c));
  });
}
// подпись над клипом, пока тянут: вне дорожек, иначе её обрежет прокрутка. Не выше низа шапки и не за краем окна
function tkDragTip(el, x, text) {
  let tip = $('tkDragTip');
  if (!el) { if (tip) tip.classList.add('hide'); return; }
  if (!tip) { tip = document.createElement('div'); tip.id = 'tkDragTip'; document.body.appendChild(tip); }
  tip.textContent = text;
  tip.classList.remove('hide');
  const r = el.getBoundingClientRect(), hero = document.querySelector('.hero'), top = (hero ? hero.getBoundingClientRect().bottom : 0) + 4;
  const y = r.top - tip.offsetHeight - 5;
  tip.style.left = Math.min(Math.max(x - tip.offsetWidth / 2, 6), innerWidth - tip.offsetWidth - 6) + 'px';
  tip.style.top = (y >= top ? y : Math.min(r.bottom + 5, innerHeight - tip.offsetHeight - 6)) + 'px';
}

// ---------- полоски готовых анимаций ----------
// Где анимация стороны side стоит на самом деле: {a, b} — секунды клипа, whole — от самого края, и её длину можно тянуть.
// Ищется по ключам, а не по c.anim.d: после обрезки ключи остаются у своих кадров, после смены скорости меняется их шаг.
function kfAnimZone(c, side) {
  const a = c.anim && c.anim[side], p = a && KF_ANIM_PROPS[a.k];
  if (!p) return null;
  const n = a.k === 'pop' ? 4 : a.k === 'shake' ? Math.min(Math.max(Math.round(a.d * 14), 4), 150) + 2 : 2;   // сколько ключей ставит kfAPath
  const ts = kfList(c, p[0]).map(k => k.t), half = kfHalf(), end = kfAEnd(c), last = ts.length - n;
  if (last < 0) return null;
  const starts = [...Array(last + 1).keys()];
  if (side === 'o') starts.reverse();
  const edge = i => side === 'i' ? Math.abs(ts[i]) < half : Math.abs(ts[i + n - 1] - end) < half;
  const same = i => Math.abs(ts[i + n - 1] - ts[i] - a.d) < 2 * half;
  const i = starts.find(j => edge(j) && same(j)) ?? starts.find(same) ?? (edge(starts[0]) ? starts[0] : undefined);
  if (i === undefined) return null;   // ключи переставили руками: готовой анимации уже нет
  const z = {a: ts[i], b: ts[i + n - 1], whole: edge(i)};
  return z.b > 0 && z.a < tkLen(c) ? z : null;
}
// какой стороне принадлежит ромбик в секунду t: дальний от края клипа конец полоски меняет длину анимации
function kfAnimGrip(c, t) {
  for (const side of ['i', 'o']) {
    const z = kfAnimZone(c, side);
    if (z && z.whole && Math.abs((side === 'i' ? z.b : z.a) - t) < kfHalf()) return side;
  }
  return '';
}
function tkAnimPaint(el, c, tr) {
  const len = tkLen(c), small = tkSmall(tr);
  let html = '';
  if (c.anim) for (const side of ['i', 'o']) {
    const z = kfAnimZone(c, side);
    if (!z) continue;
    const a = Math.max(z.a, 0), b = side === 'o' && z.whole ? len : Math.min(z.b, len), w = (b - a) * tkPps;
    // подпись встаёт в самый широкий промежуток между ромбиками; не помещается — только стрелка
    const xs = small ? [] : [a, ...kfClipTimes(c).map(k => k.t).filter(t => t > a && t < b), b].sort((p, q) => p - q);
    let gap = 0, mid = 0;
    for (let i = 1; i < xs.length; i++) if (xs[i] - xs[i - 1] > gap) { gap = xs[i] - xs[i - 1]; mid = (xs[i] + xs[i - 1]) / 2; }
    const arrow = side === 'i' ? '↗' : '↘', full = `${arrow} ${kfAName(side, c.anim[side].k)}`, room = gap * tkPps - 22;
    const text = room >= full.length * 5.8 ? full : room >= 9 ? arrow : '';
    html += `<i class="tk-an ${side === 'i' ? 'left' : 'right'}" style="left:${(a * tkPps).toFixed(1)}px;width:${w.toFixed(1)}px">${text ? `<span style="left:${((mid - a) * tkPps).toFixed(1)}px">${esc(text)}</span>` : ''}</i>`;
  }
  tkFdBox(el, 'tk-ans', html);
}
// тяга крайнего ромбика: анимация каждый раз ставится заново от ключей, какими они были до тяги
function kfAnimDrag(e, c, side) {
  kfPose(c, tkAt);
  const before = tkState(), z = kfAnimZone(c, side), {kf, anim} = c, was = {...anim, [side]: {...anim[side], d: z.b - z.a}};
  const el = tkEls.get(c.id), pts = tkSnapPts(new Set([c.id])), end = kfAEnd(c), x0 = e.clientX, t0 = side === 'i' ? z.b : z.a;
  let moved = false;
  const grip = () => { const y = kfAnimZone(c, side); return y ? (side === 'i' ? y.b : y.a) : t0; };
  tkDrag(e, ev => {
    if (!moved && Math.abs(ev.clientX - x0) < 3) return;
    moved = true;
    let x = c.at + t0 + (ev.clientX - x0) / tkPps;
    x = tkRound(x + tkSnapBy([x], pts)) - c.at;
    c.kf = kf; c.anim = was;
    kfPosed.delete(c);
    kfAnimSet(c, side, {...was[side], d: side === 'i' ? x : end - x});
    kfPick = {id: c.id, t: grip()};
    tkLivePaint(el, c);
    if (c.anim && c.anim[side]) tkDragTip(el, ev.clientX, `${kfAName(side, c.anim[side].k)} ${tkTrSecs(c.anim[side].d)}`);
    mtLive();
  }, () => {
    tkDragTip(null);
    $('tkSnapLine').classList.add('hide');
    if (moved) tkCommit(before); else tkSeek(c.at + t0);
    kfPickSet({id: c.id, t: grip()});
  });
}
