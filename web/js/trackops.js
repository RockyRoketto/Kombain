// ---------- замок и имя дорожки, сдвиг содержимого клипа, закрытие пустого места ----------
// Дорожка: lock — клипы на ней не выбрать и не изменить, name — своё имя. В рендер ни то, ни другое не идёт.
// Связанная пара с половиной на запертой дорожке заперта целиком, иначе картинка и звук разъедутся; с Alt берётся свободная половина.
const tkLocked = c => tkGroup(c).some(o => { const tr = tkTrackOf(o); return !!tr && !!tr.lock; });

function tkNewRow(kind) {
  const row = {kind, thin: false, clips: []};
  if (kind === 'a') tkTracks.push(row);
  else tkTracks.splice(tkTracks.filter(x => x.kind === 'v').length, 0, row);
  return row;
}
// куда класть новый клип: сама дорожка, а запертая — первая свободная того же вида или новая
const tkOpenRow = (tr, kind = tr.kind) => tr && !tr.lock ? tr : tkTracks.find(x => x.kind === kind && !x.lock) || tkNewRow(kind);

function tkLockToggle(tr) {
  tkTrSel = null; tkGapSel = null;
  if (kfPick) kfPickSet(null);
  tkDo(() => {
    if (tr.lock) delete tr.lock;
    else { tr.lock = true; tkSel = new Set(tkSelected().filter(c => !tkLocked(c)).map(c => c.id)); }
  });
  mvFrameDraw();
  mtTabs();
}
// щелчок по запертому: мигнуть замком дорожки, которая не пускает
function tkLockFlash(c) {
  const shown = tkShown(), rows = $('tkLanes').children;
  for (const o of tkGroup(c)) {
    const tr = tkTrackOf(o), b = tr && tr.lock && rows[shown.indexOf(tr)].querySelector('[data-a="lock"]');
    if (!b) continue;
    b.classList.remove('flash');
    void b.offsetWidth;   // чтобы мигание началось заново
    b.classList.add('flash');
  }
}
// Сдвиг остальных клипов (удаление со сдвигом, стоп-кадр) не должен разлучать пару с запертой половиной
function tkShiftStuck(list) {
  const stuck = list.some(tkLocked);
  if (stuck) say('warn', t('tk.lockedTitle'), t('tk.lockedShift'));
  return stuck;
}

// ---------- имя дорожки: двойной щелчок по заголовку ----------
function tkRename(th, tr) {
  if (th.querySelector('.tk-ren')) return;
  const inp = document.createElement('input');
  Object.assign(inp, {type: 'text', className: 'tk-ren', maxLength: 30, value: tr.name || '', placeholder: t('tk.namePh'), spellcheck: false});
  let done = false;
  const end = save => {
    if (done) return;
    done = true;
    const v = inp.value.trim();
    inp.remove();
    if (save && v !== (tr.name || '') && tkTracks.includes(tr)) tkDo(() => { if (v) tr.name = v; else delete tr.name; });
  };
  inp.onkeydown = e => {
    e.stopPropagation();
    if (e.key === 'Enter') end(true);
    if (e.key === 'Escape') end(false);
  };
  inp.onblur = () => end(true);
  th.appendChild(inp);
  inp.focus();
  inp.select();
}
$('tkLanes').addEventListener('dblclick', e => {
  const th = e.target.closest('.tk-th');
  if (!th || e.target.closest('button, input, .tk-rowh')) return;
  const tr = tkShown()[[...$('tkLanes').children].indexOf(th.closest('.tk-row'))];
  if (tr) tkRename(th, tr);
});

// ---------- сдвиг содержимого: клип стоит на месте, меняется то, какой кусок файла в нём ----------
// Мышь тянет содержимое за собой: вправо — в клипе окажется более ранний кусок. У реверса файл идёт навстречу.
// Ключи и анимации остаются на своих местах в клипе, метки — на своих кадрах.
function tkSlipDrag(e, grab, alone) {
  const list = (alone ? [grab] : tkGroup(grab)).filter(c => !tkPhoto(c));
  if (!list.length) { e.preventDefault(); return; }
  const before = tkState(), at0 = tkAt, x0 = e.clientX;
  const items = list.map(c => ({c, from: c.from, kf: c.kf, dir: c.reverse ? 1 : -1}));
  let lo = -Infinity, hi = Infinity;   // пределы сдвига мыши в секундах дорожки: кусок не выходит за файл
  for (const {c, from, dir} of items) {
    const a = -from / (dir * c.speed), b = (c.src - c.len - from) / (dir * c.speed);
    lo = Math.max(lo, Math.min(a, b));
    hi = Math.min(hi, Math.max(a, b));
  }
  lo = Math.min(lo, 0); hi = Math.max(hi, 0);
  const view = list.find(c => tkTrackOf(c).kind === 'v') || grab, el = tkEls.get(grab.id);
  const tip = document.createElement('div');
  tip.className = 'tk-sliptip';
  let on = false;
  const show = d => {
    tip.textContent = hi - lo < TK_EPS ? t('tk.slipNone')
      : `${d < 0 ? '−' : '+'}${fmtTc(Math.abs(d))} · ${fmtTc(view.from)} – ${fmtTc(view.from + view.len)}`;
    if (!tip.parentNode) document.body.appendChild(tip);
    const r = el.getBoundingClientRect(), box = $('tkScroll').getBoundingClientRect(), head = document.querySelector('.hero').getBoundingClientRect().bottom;
    const above = r.top - tip.offsetHeight - 6;
    tip.style.top = (above >= head + 4 ? above : Math.min(r.bottom + 6, innerHeight - tip.offsetHeight - 4)) + 'px';
    const mid = (Math.max(r.left, box.left + TK_HEAD) + Math.min(r.right, box.right)) / 2;
    tip.style.left = Math.min(Math.max(mid - tip.offsetWidth / 2, 4), innerWidth - tip.offsetWidth - 4) + 'px';
  };
  tkDrag(e, ev => {
    if (!on && Math.abs(ev.clientX - x0) < KIN.drag) return;
    if (!on) {
      on = true;
      if (mv.playing) mvPause();
      // линия кадра вне клипа: на время тяги встаёт на его начало, чтобы было видно, что в нём окажется
      if (tkAt < view.at || tkAt >= tkEnd(view)) { tkAt = view.at; tkDrawHead(); }
    }
    const d = Math.min(Math.max(tkRound((ev.clientX - x0) / tkPps), lo), hi);
    let shown = 0;
    for (const {c, from, kf, dir} of items) {
      c.from = Math.min(Math.max(from + dir * d * c.speed, 0), Math.max(c.src - c.len, 0));
      const by = c.from - from;
      if (kf) c.kf = Object.fromEntries(Object.entries(kf).map(([p, l]) => [p, l.map(k => ({...k, s: +Math.max(k.s + by, 0).toFixed(4)}))]));
      kfPosed.delete(c);
      if (c === view) shown = by;
      const node = tkEls.get(c.id);
      tkPaintMarks(node, c);
      tkWaveDraw(node, c);
    }
    show(shown);
    mvShow();
  }, () => {
    tip.remove();
    if (!on) return;
    tkAt = at0;
    tkDrawHead();
    tkCommit(before);
  });
}

// ---------- пустое место между клипами: щелчок выделяет, кнопка или Delete закрывает ----------
let tkGapSel = null;   // {tr, a, b}
function tkGapAt(tr, x) {
  if (!tr || tr.lock || tr.clips.some(c => x >= c.at && x < tkEnd(c))) return null;
  const right = tr.clips.filter(c => c.at > x);
  if (!right.length) return null;
  const a = tr.clips.reduce((m, c) => tkEnd(c) <= x + TK_EPS ? Math.max(m, tkEnd(c)) : m, 0), b = Math.min(...right.map(c => c.at));
  return b - a > .5 / tkFps() ? {tr, a, b} : null;
}
function tkGapDraw() {
  const old = $('tkLanes').querySelector('.tk-gapbox');
  if (old) old.remove();
  if (!tkGapSel) return;
  // после отмены и правок место могло занять клипом или пропасть
  tkGapSel = tkTracks.includes(tkGapSel.tr) ? tkGapAt(tkGapSel.tr, (tkGapSel.a + tkGapSel.b) / 2) : null;
  if (!tkGapSel) return;
  const {tr, a, b} = tkGapSel, lane = $('tkLanes').querySelectorAll('.tk-lane')[tkShown().indexOf(tr)];
  const box = document.createElement('div'), w = (b - a) * tkPps;
  box.className = 'tk-gapbox' + (w < 140 ? ' small' : '');
  box.style.left = a * tkPps + 'px';
  box.style.width = w + 'px';
  const tip = esc(t('tk.gapCloseTip'));
  box.innerHTML = `<button data-a="gap" title="${tip}" aria-label="${tip}"><svg viewBox="0 0 24 24"><path d="M4 5v14M20 12H9M13 8l-4 4 4 4"/></svg><span>${esc(t('tk.gapClose'))}</span></button>`;
  lane.appendChild(box);
}
function tkGapClear() {
  if (!tkGapSel) return;
  tkGapSel = null;
  tkGapDraw();
}
// Всё правее пустоты на этой дорожке уезжает влево, связанные картинка и звук — вместе с ним. Мешает клип на другой дорожке — на сколько влезет.
function tkGapClose() {
  const g = tkGapSel;
  if (!g) return;
  const moving = new Set();
  for (const c of g.tr.clips) if (c.at >= g.b - TK_EPS) tkGroup(c).forEach(o => moving.add(o));
  if (tkShiftStuck([...moving])) return;
  let d = g.b - g.a;
  for (const c of moving) {
    const stay = tkTrackOf(c).clips.filter(o => !moving.has(o) && o.at < c.at);
    d = Math.min(d, c.at - stay.reduce((m, o) => Math.max(m, tkEnd(o)), 0));
  }
  if (d <= TK_EPS) { say('info', t('tk.gapClose'), t('tk.gapStuck')); return; }
  tkGapSel = null;
  const f = tkFps();
  tkDo(() => moving.forEach(c => { c.at = tkBackTo(c.at - d, f); }));
}
