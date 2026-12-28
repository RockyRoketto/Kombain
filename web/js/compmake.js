// ---------- композиции: собрать из выбранных клипов, разобрать, сделать отдельной ----------
// Сборка не должна менять ролик. План (cmPlan, cmUnplan) считается на копиях клипов и ничего не трогает: он говорит, что изменится,
// и только потом, после ответа в окне, план применяется одним шагом отмены.
// Что переносится само:
//   порядок слоёв — композиция встаёт на такую дорожку, где невыбранные клипы остаются ниже или выше неё, как были;
//   переход с соседом вне группы — переходит на край композиции, а клипу внутри добавляется запас файла за краем (cmRoom);
//   общий режим наложения — с клипов на композицию.
// Чего перенести нельзя, то и спрашивается: взять мешающие клипы внутрь, собрать как есть или отменить.
// d.back у композиции: как она стояла при сборке, чтобы разборка вернула клипы на свои дорожки. v, a — номер её дорожки, считая от нижней
// (у звука от верхней) внутренней; nv, na — дорожка была сделана для неё; e — сколько секунд запаса добавлено за краями.
const CM_EPS = 2e-3;
const CM_SOLID = /\.(mp4|m4v|avi|mts|m2ts|mpe?g|wmv|3gp|flv|jpe?g)$/i;   // в этих файлах прозрачности не бывает
const CM_GRADE = ['gb', 'gc', 'gm', 'gs', 'gt', 'gn'];
const cmHit = (a, b) => a[0] < b[1] - CM_EPS && b[0] < a[1] - CM_EPS;
const cmFlat = c => [c.at, tkEnd(c)];
// где клип виден вместе с половинами переходов за краями
const cmSpan = (c, map) => { const x = map.get(c.id); return [c.at - (x && x.i && x.i.cut ? x.i.h : 0), tkEnd(c) + (x && x.o && x.o.cut ? x.o.h : 0)]; };
const cmRows = kind => tkTracks.filter(tr => tr.kind === kind);
// есть ли у клипа с картинкой свой звук (клип целиком из старого проекта, композиция без отдельного звука)
const cmLoud = c => !c.part && (c.comp ? cmHasKind(c.comp, 'a') : !tkPhoto(c) && !!(mtFile(c.path) || {}).audio);
// есть ли в композиции картинка ('v') или звук ('a')
function cmHasKind(id, kind, seen = new Set()) {
  const d = !seen.has(id) && tkCompOf(id);
  seen.add(id);
  return !!d && d.tracks.some(tr => tr.clips.some(c => {
    if (c.comp) return (kind === 'v' ? tr.kind === 'v' && c.part !== 'a' : c.part !== 'v') && cmHasKind(c.comp, kind, seen);
    return tr.kind === kind ? !c.adj : kind === 'a' && !c.adj && cmLoud(c);
  }));
}
// сколько раз композиция стоит в проекте: связанная пара считается за один
const cmUses = id => new Set(tkAllClips().filter(c => c.comp === id).map(c => c.link || 'c' + c.id)).size;
// композиция, с которой работают меню и клавиши: выбрана одна (или одна связанная пара)
const cmOne = () => { const c = tkOne(); return c && c.comp && tkCompOf(c.comp) ? c : null; };
// закрывает ли клип весь кадр непрозрачной картинкой. Сомневаемся — нет
function cmSolid(c, map) {
  if (c.adj || c.comp || c.text || c.shape || !CM_SOLID.test(c.path) || c.key || c.blend || c.blur || c.fadeIn || c.fadeOut || c.rot || (c.op ?? 1) < 1 ||
    c.cl || c.ct || c.cr || c.cb || caVisual().some(p => kfOn(c, p))) return false;
  const e = map.get(c.id), b = mvBox(c);
  return !(e && ((e.i && !e.i.cut) || (e.o && !e.o.cut))) && b.x < 1e-3 && b.y < 1e-3 && b.x + b.w > .999 && b.y + b.h > .999;
}
// закрыт ли отрезок span сплошной картинкой одной из дорожек rows: то, что под ней, всё равно не видно
function cmCovered(span, rows, map) {
  const gap = 1 / tkFps();
  return rows.some(list => {
    let x = span[0];
    for (const c of [...list].sort((a, b) => a.at - b.at)) if (cmSolid(c, map) && c.at <= x + gap) x = Math.max(x, tkEnd(c));
    return x >= span[1] - gap;
  });
}
const cmGraded = c => chromaGraded(c) || CM_GRADE.some(p => kfOn(c, p));
// посчитать fn, как будто на открытой вкладке дорожки tracks, а композиции — comps
function cmWith(tracks, comps, fn) {
  const was = [tkTracks, tkComps];
  tkTracks = tracks; tkComps = comps;
  try { return fn(); } finally { [tkTracks, tkComps] = was; }
}

// ---------- запас за краем клипа ----------
// сколько секунд дорожки есть у клипа за краем side ('l' — перед началом, 'r' — после конца)
function cmRoom(c, side) {
  if (c.live) return 0;
  if (tkPhoto(c)) return c.kf || c.anim || c.seq || c.marks ? 0 : Infinity;
  return Math.max((side === 'l') === !c.reverse ? c.from : c.src - c.from - c.len, 0) / c.speed;
}
function cmExtend(c, side, e) {
  const s = e * c.speed;
  c.len += s;
  if (!tkPhoto(c) && (side === 'l') === !c.reverse) c.from -= s;
  if (side === 'l') c.at -= e;
}
// Обрезать копию клипа до [a, b] времени её дорожки. Вернёт, сколько срезано с самого большого края
function cmTrim(c, a, b, bad) {
  const L = Math.max(a - c.at, 0), R = Math.max(tkEnd(c) - b, 0);
  if (L > CM_EPS) {
    if (tkPhoto(c)) {
      kfSplit(c, L * c.speed);
      if (c.marks) c.marks = c.marks.map(m => m - L).filter(m => m >= 0);
    } else if (!c.reverse) c.from += L * c.speed;
    c.len -= L * c.speed;
    c.at = a;
  }
  if (R > CM_EPS) {
    if (!tkPhoto(c) && c.reverse) c.from += R * c.speed;
    c.len -= R * c.speed;
  }
  for (const [cut, fade, tr, side] of [[L, 'fadeIn', 'trIn', 'i'], [R, 'fadeOut', 'trOut', 'o']]) {
    if (cut <= CM_EPS) continue;
    if (cut < (c[fade] || 0)) bad.add('mt.secSmooth');
    if (c[tr] && cut < c[tr].d) bad.add('cm.trans');
    delete c[fade]; delete c[tr]; delete c.live;
    // анимация цела, только если все её ключи остались внутри
    const an = c.anim && c.anim[side], half = kfHalf();
    if (an && ((tkPhoto(c) && side === 'i') || kfAProps(an).some(p => kfList(c, p).some(k => side === 'i' ? k.t < -half : k.t > tkLen(c) + half)))) {
      const left = {...c.anim};
      delete left[side];
      if (left.i || left.o) c.anim = left; else delete c.anim;
    }
  }
  return Math.max(L, R);
}

// ---------- сборка: план ----------
// чем отличаются края переходов клипа до и после
const cmSameEdge = (a, b) => !a && !b ? true : !!a && !!b && a.k === b.k && a.cut === b.cut && Math.abs(a.h - b.h) < .02;
// Поставить композицию на дорожку r (fresh — на новую, вставленную на это место). part: 'v' или 'a', list — выбранные клипы этого вида,
// box — её начало и конец на таймлайне. Вернёт дорожки без выбранных клипов, её клип, клипы внутри и сломанные переходы.
function cmPlace(rows, list, box, r, fresh, before, blend) {
  const mine = new Set(list), half = kfHalf(), carry = [], comp = {id: -1, path: '', at: box.a, from: 0, len: box.b - box.a, speed: 1, reverse: false, src: 0, ...(blend ? {blend} : {})};
  const near = (c, side) => rows.find(tr => tr.clips.includes(c)).clips.find(o => !o.adj && o !== c && Math.abs(side === 'l' ? tkEnd(o) - c.at : o.at - tkEnd(c)) < mvJoinGap());
  if (!fresh) for (const side of ['l', 'r']) {
    const c = rows[r].clips.find(o => mine.has(o) && Math.abs(side === 'l' ? o.at - box.a : tkEnd(o) - box.b) < half), e = c && before.get(c.id), x = e && e[side === 'l' ? 'i' : 'o'];
    if (!x || !x.cut || mine.has(near(c, side))) continue;
    const zone = side === 'l' ? [box.a, box.a + x.h] : [box.b - x.h, box.b];
    if (list.some(o => o !== c && cmHit(cmSpan(o, before), zone)) || (side === 'l' ? c.fadeIn : c.fadeOut || c.trOut)) continue;   // край делят несколько слоёв: вместе с композицией перешли бы и они
    const room = cmRoom(c, side), f = tkFps(), want = x.h + 1 / f;   // кадр сверху: движок округляет половину перехода до кадра
    carry.push({c, side, need: x.h, e: room >= want ? want : Math.floor(room * f + 1e-6) / f});
    if (side === 'l') comp.trIn = {...c.trIn};
  }
  const at = [...mine].map(c => rows.findIndex(tr => tr.clips.includes(c))), lo = Math.min(...at), hi = Math.max(...at);
  const inner = rows.slice(lo, hi + 1).map(tr => ({kind: tr.kind, thin: !!tr.thin, ...(tr.h ? {h: tr.h} : {}), ...(tr.off ? {off: true} : {}), ...(tr.name ? {name: tr.name} : {}),
    clips: tr.clips.filter(c => mine.has(c)).map(c => {
      const o = {...kfCanon(c)};
      for (const x of carry) if (x.c === c) { cmExtend(o, x.side, x.e); if (x.side === 'l') delete o.trIn; }
      if (blend) delete o.blend;
      return o;
    })}));
  const out = rows.map(tr => ({...tr, clips: tr.clips.filter(c => !mine.has(c))}));
  if (fresh) out.splice(r, 0, {kind: rows[0].kind, thin: false, clips: [comp]}); else out[r].clips.push(comp);
  // переходы до и после: у невыбранных, у выбранных внутри, у перенесённых на край композиции
  const after = mvTrMap(true, out), into = mvTrMap(true, inner), broken = new Map();
  for (const tr of rows) for (const c of tr.clips) for (const side of ['l', 'r']) {
    const k = side === 'l' ? 'i' : 'o', was = (before.get(c.id) || {})[k], x = carry.find(q => q.c === c && q.side === side);
    const now = ((x ? after.get(-1) : (mine.has(c) ? into : after).get(c.id)) || {})[k];
    if (cmSameEdge(was || null, now || null)) continue;
    const o = was && was.cut ? near(c, side) : null, pair = !o ? [c] : side === 'l' ? [o, c] : [c, o];
    broken.set(pair.map(q => q.id).join(), pair);
  }
  return {rows: out, comp, inner, carry, off: r - lo, broken};
}
const cmBreaks = (p, mine) => [...p.broken.values()].map(pair => ({kind: 'trans', clips: pair, add: pair.filter(c => !mine.has(c) && pair.length > 1)}));
// весь план сборки клипов ids (связанные пары целиком)
function cmPlan(ids) {
  const f = tkFps(), before = mvTrMap(true), V = cmRows('v'), A = cmRows('a'), mine = new Set(tkClips().filter(c => ids.has(c.id))), probs = [];
  const rowOf = c => V.findIndex(tr => tr.clips.includes(c)), seen = tr => !tr.off, live = c => !(c.adj && c.adj.off);
  const vs = V.flatMap(tr => tr.clips.filter(c => mine.has(c))), as = A.flatMap(tr => tr.clips.filter(c => mine.has(c)));
  const vis = V.filter(seen).flatMap(tr => tr.clips.filter(c => mine.has(c) && live(c))), rest = V.filter(seen).flatMap(tr => tr.clips.filter(c => !mine.has(c) && live(c)));
  const span = c => cmSpan(c, before), hit = (a, b) => cmHit(span(a), span(b));

  // порядок: lo — композиция обязана стоять выше этой дорожки, hi — ниже этой
  let lo = -1, hi = V.length;
  for (const u of rest) if (vis.some(c => rowOf(c) > rowOf(u) && hit(c, u))) lo = Math.max(lo, rowOf(u));
  for (const u of rest) if (vis.some(c => rowOf(c) < rowOf(u) && hit(c, u))) { if (rowOf(u) <= lo) probs.push({kind: 'between', clips: [u], add: [u]}); else hi = Math.min(hi, rowOf(u)); }

  // Режим наложения и корректировка внутри действуют только на то, что внутри. Один режим на всех и слои не накрывают друг друга — он переходит на композицию
  const mode = vis.length && vis[0].blend, raise = mode && vis.every((c, i) => !c.adj && c.blend === mode && !vis.some((o, j) => j > i && rowOf(o) !== rowOf(c) && hit(o, c))) ? mode : '';
  for (const c of vis) {
    if (!c.adj && (!c.blend || raise)) continue;
    const under = rest.filter(u => !u.adj && rowOf(u) < rowOf(c) && hit(u, c));
    if (cmCovered(span(c), V.slice(0, rowOf(c)).filter(seen).map(tr => tr.clips.filter(o => mine.has(o))), before)) continue;
    if (under.length) probs.push({kind: c.adj ? 'adj' : 'blend', clips: [c], add: under});
    else if (c.adj && !tkTab && cmGraded(c)) probs.push({kind: 'void', clips: [c], add: []});
  }

  const box = list => ({a: Math.min(...list.map(c => c.at)), b: tkEndOf(list)});
  const free = (tr, b) => !tr.lock && !tr.off && !tr.clips.some(c => !mine.has(c) && cmHit(cmFlat(c), [b.a, b.b]));
  // лучшая дорожка: меньше сломанных переходов, та же частота проекта, не новая, из выбранных, пониже
  const best = (rows, list, b, from, to, blend, rate) => {
    const own = i => rows[i].clips.some(c => mine.has(c)), tries = [];
    for (let i = from; i < to; i++) if (free(rows[i], b)) tries.push([cmPlace(rows, list, b, i, false, before, blend), own(i) ? 0 : 1, i]);
    const top = rows.reduce((m, tr, i) => own(i) ? i : m, 0) + 1, at = Math.min(Math.max(top, from), to);
    tries.push([cmPlace(rows, list, b, at, true, before, blend), 2, at]);
    for (const x of tries) x.push(rate(x[0]) ? 0 : 1);
    tries.sort((x, y) => x[0].broken.size - y[0].broken.size || x[3] - y[3] || x[1] - y[1] || x[2] - y[2]);
    return {...tries[0][0], fresh: tries[0][1] === 2, rate: !tries[0][3]};
  };
  const doc = tracks => ({id: -9, name: '', canvas: {...mvCanvasDims()}, tracks, markers: [], guides: {x: [], y: []}});
  const keepsRate = p => cmWith([...p.rows.map(tr => ({...tr, clips: tr.clips.map(c => c.id === -1 ? {...c, comp: -9, src: 1} : c)})), ...A], [...tkComps, doc(p.inner)], () => Math.abs(tkFps() - f) < .01);
  const snd = [...as, ...vs.filter(cmLoud)];
  const v = vs.length ? best(V, vs, box(vs), lo + 1, hi, raise, keepsRate) : null;
  // звук из одних целых клипов: своей дорожки внутри нет, ставится на первую свободную
  let a = null;
  if (as.length) a = best(A, as, box(snd), 0, A.length, '', () => true);
  else if (snd.length) {
    const b = box(snd), i = A.findIndex(tr => free(tr, b)), comp = {id: -1, path: '', at: b.a, from: 0, len: b.b - b.a, speed: 1, reverse: false, src: 0};
    const out = A.map(tr => ({...tr, clips: [...tr.clips]}));
    if (i < 0) out.push({kind: 'a', thin: false, clips: [comp]}); else out[i].clips.push(comp);
    a = {rows: out, comp, inner: [], carry: [], off: 0, broken: new Map(), fresh: i < 0, rate: true};
  }
  for (const p of [v, a]) if (p) probs.push(...cmBreaks(p, mine));
  if (v && !v.rate) probs.push({kind: 'fps', clips: [], add: []});

  // Время внутри: сетка кадров та же. Запас за краем левого клипа сдвигает содержимое вправо на целое число кадров
  const parts = [v, a].filter(Boolean), all = parts.flatMap(p => p.inner.flatMap(tr => tr.clips));
  const base = Math.floor(Math.min(...parts.map(p => p.comp.at)) * f + 1e-6) / f, early = Math.min(...all.map(c => c.at), base), shift = Math.ceil((base - early) * f - 1e-6) / f;
  const end = tkEndOf(all);
  for (const p of parts) for (const x of p.carry) {
    // файла за краем не хватило: последний кадр держится, только если он крайний и у всей композиции
    const edge = x.side === 'l' ? x.c.at - x.e - base + shift : end - tkEnd(x.c) - x.e;
    if (x.e < x.need - 1e-6 && edge > 1 / f && !probs.some(q => q.kind === 'trans' && q.clips.includes(x.c))) {
      const row = tkTrackOf(x.c), o = row.clips.find(q => !mine.has(q) && Math.abs(x.side === 'l' ? tkEnd(q) - x.c.at : q.at - tkEnd(x.c)) < mvJoinGap());
      probs.push({kind: 'trans', clips: x.side === 'l' ? [o, x.c] : [x.c, o], add: [o]});
    }
  }
  for (const c of all) c.at = Math.max(c.at - base + shift, 0);
  for (const p of parts) p.comp.from = Math.max(p.comp.at - base + shift, 0);
  const ext = Math.max(0, ...parts.flatMap(p => p.carry.map(x => x.e)));
  return {probs, v, a, tracks: parts.flatMap(p => p.inner),
    back: {...(v ? {v: v.off, ...(v.fresh ? {nv: 1} : {})} : {}), ...(a ? {a: a.off, ...(a.fresh ? {na: 1} : {})} : {}), ...(ext ? {e: +(ext + 1 / f).toFixed(4)} : {})}};
}
const cmWhole = ids => new Set(tkClips().filter(c => ids.has(c.id)).flatMap(tkIds));
// можно ли собрать эти клипы: внутри открытой вкладки и с вложенными не глубже трёх уровней
function cmDeepOk(ids) {
  const docs = tkCompDocs(), kids = new Map(docs.map(d => [d.id, tkCompKids(d)]));
  const down = x => 1 + Math.max(0, ...(kids.get(x) || []).map(down)), up = x => 1 + Math.max(0, ...docs.filter(d => kids.get(d.id).includes(x)).map(d => up(d.id)));
  return (tkTab ? up(tkTab) : 0) + 1 + Math.max(0, ...tkClips().filter(c => ids.has(c.id) && c.comp).map(c => down(c.comp))) <= TK_COMP_DEEP;
}
// Кого ещё взять внутрь, чтобы картинка не изменилась; null — так не выйдет
function cmGrow(ids, plan) {
  let now = ids;
  for (let i = 0; i < 50; i++) {
    const add = plan.probs.flatMap(p => p.add).filter(c => !now.has(c.id));
    if (!add.length) break;
    if (add.some(tkLocked)) return null;
    now = cmWhole(new Set([...now, ...add.map(c => c.id)]));
    plan = cmPlan(now);
  }
  return now.size > ids.size && cmDeepOk(now) ? now : null;
}
const cmName = c => { const s = tkClipName(c); return s.length > 40 ? s.slice(0, 39) + '…' : s; };
function cmWhy(p) {
  const [x, y] = p.clips, some = list => list.slice(0, 3).map(c => `«${cmName(c)}»`).join(', ') + (list.length > 3 ? '…' : '');
  if (p.kind === 'trans') return y ? t('cm.why.trans', {a: cmName(x), b: cmName(y)}) : t('cm.why.trans1', {a: cmName(x)});
  return t(`cm.why.${p.kind}`, {a: x ? cmName(x) : '', list: some(p.add)});
}
async function cmMake(want) {
  const ids = cmWhole(want instanceof Set ? want : tkSel), list = tkClips().filter(c => ids.has(c.id));
  if (!list.length) return;
  if (list.some(tkLocked)) { say('warn', t('tk.lockedTitle'), t('cm.locked')); return; }
  if (list.every(c => c.adj)) { say('warn', t('cm.noTitle'), t('cm.onlyAdj')); return; }
  if (!cmDeepOk(ids)) { say('warn', t('cm.noTitle'), t('cm.deep')); return; }
  if (tkComps.length >= TK_COMP_MAX) return;
  mvFileOff();
  let plan = cmPlan(ids);
  if (plan.probs.length) {
    mvPause();
    const more = cmGrow(ids, plan), why = [...new Set(plan.probs.map(cmWhy))];
    const a = await askBox(t('cm.askTitle'), [...why.slice(0, 5), ...(why.length > 5 ? [t('cm.whyMore', {n: why.length - 5})] : [])].join('\n\n'), [
      {id: 'cancel', text: t('close.cancel')},
      {id: 'go', text: t('cm.anyway'), primary: !more},
      ...(more ? [{id: 'more', text: t('cm.take', {clips: tn(more.size - ids.size, 'n.clips')}), primary: true}] : []),
    ]);
    if (a === 'cancel' || !list.every(c => tkById(c.id))) return;
    if (a === 'more') { cmMake(more); return; }
    plan = cmPlan(ids);   // пока окно было открыто, файл мог дочитаться
  }
  tkDo(() => {
    const dims = {...mvCanvasDims()}, id = tkCompNew({canvas: dims, tracks: plan.tracks}), link = plan.v && plan.a ? tkNext++ : 0, sel = [];
    tkComps = tkComps.map(d => d.id === id ? {...d, back: plan.back} : d);
    for (const [p, part] of [[plan.v, 'v'], [plan.a, 'a']]) {
      if (!p) continue;
      const c = Object.assign(p.comp, {id: tkNext++, comp: id});
      if (part === 'a' || plan.a) c.part = part;   // без звука клип остаётся целым: появится звук внутри — он будет слышен
      if (link) c.link = link;
      sel.push(c.id);
    }
    tkTracks = [...(plan.v ? plan.v.rows : cmRows('v')), ...(plan.a ? plan.a.rows : cmRows('a'))];
    tkSel = new Set(sel);
    tkCompSrcs();
    cmKeepDims(dims);
  });
}
// размер кадра монтажа без своего холста берётся у первого видео: сборка и разборка не должны его менять
function cmKeepDims(was) { const d = mvCanvasDims(); if (d.w !== was.w || d.h !== was.h) tkCanvas = {w: was.w, h: was.h}; }

// ---------- разборка: план ----------
const cmScale = (c, p, k) => { if (kfOn(c, p)) kfSet(c, p, c.kf[p].map(x => ({...x, v: k(x.v)}))); };
// рамка композиции → рамка клипа из неё. P — клип-композиция в позе покоя, d — её содержимое, o — копия клипа, b — его рамка внутри
function cmFrame(P, d, o, b, bad) {
  const D = mvCanvasDims(), q = mvDocDims(d), B = mvBox(P), K = mvCropOf(P), rot = P.rot || 0, whole = Math.abs(B.x) + Math.abs(B.y) + Math.abs(B.w - 1) + Math.abs(B.h - 1) < 4e-3 && !rot;
  const crop = K.l || K.t || K.r || K.b, same = Math.abs(D.w / D.h - q.w / q.h) < .005 * D.w / D.h;
  if (whole && !crop && same) return true;
  const keyed = ['x', 'y', 'w', 'r'].some(p => kfOn(o, p)), vals = (p, x) => kfOn(o, p) ? o.kf[p].map(k => k.v) : [x];
  // край кадра композиции срезает клип: без поворота и ключей это обычное кадрирование клипа
  const w = Math.max(...vals('w', b.w)), h = b.h * w / b.w, turn = o.rot || kfOn(o, 'r'), R = Math.hypot(w * q.w, h * q.h) / 2, hw = turn ? R / q.w : w / 2, hh = turn ? R / q.h : h / 2;
  const xs = vals('x', b.x + b.w / 2), ys = vals('y', b.y + b.h / 2);
  const over = Math.min(...xs) - hw < K.l - 1e-3 || Math.max(...xs) + hw > 1 - K.r + 1e-3 || Math.min(...ys) - hh < K.t - 1e-3 || Math.max(...ys) + hh > 1 - K.b + 1e-3;
  if (over && (!whole || crop)) {
    if (keyed || turn || ['kl', 'kr', 'kt', 'kb'].some(p => kfOn(o, p))) bad.add('mt.secCrop');
    else {
      const cut = {cl: (K.l - b.x) / b.w, ct: (K.t - b.y) / b.h, cr: (b.x + b.w - 1 + K.r) / b.w, cb: (b.y + b.h - 1 + K.b) / b.h};
      for (const k in cut) if (cut[k] > (o[k] || 0) + 1e-4) o[k] = +cut[k].toFixed(4);
      if ((o.cl || 0) + (o.cr || 0) >= 1 || (o.ct || 0) + (o.cb || 0) >= 1) return false;   // весь за краем: его и не было видно
    }
  }
  const sx = B.w * D.w / q.w, sy = B.h * D.h / q.h;
  if (turn && Math.abs(sx / sy - 1) > .005) bad.add('mt.secMotion');
  if (rot && (kfOn(o, 'x') || kfOn(o, 'y') || kfOn(o, 'sx') || kfOn(o, 'sy'))) bad.add('mt.secMotion');
  const a = rot * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a), mx = B.x + B.w / 2, my = B.y + B.h / 2;
  const dx = (B.x + (b.x + b.w / 2) * B.w - mx) * D.w, dy = (B.y + (b.y + b.h / 2) * B.h - my) * D.h;
  const X = mx + (dx * cos - dy * sin) / D.w, Y = my + (dx * sin + dy * cos) / D.h;
  o.w = b.w * B.w; o.h = b.h * B.h; o.x = X - o.w / 2; o.y = Y - o.h / 2;
  if (rot) { const r = mvRotNorm((o.rot || 0) + rot); if (r) o.rot = r; else delete o.rot; }
  cmScale(o, 'x', v => B.x + v * B.w); cmScale(o, 'y', v => B.y + v * B.h); cmScale(o, 'w', v => v * B.w); cmScale(o, 'r', v => v + rot);
  // размытие, тень и пиксели считаются в долях высоты кадра
  for (const k of ['blur', 'shX', 'shY', 'shB']) if (o[k]) o[k] *= B.h;
  for (const p of ['b', 'sx', 'sy', 'sb']) cmScale(o, p, v => v * B.h);
  if (rot && (o.shX || o.shY)) { const x = o.shX || 0, y = o.shY || 0; o.shX = x * cos - y * sin; o.shY = x * sin + y * cos; }
  if (o.adj) o.adj = {...o.adj, px: Math.min(o.adj.px * B.h, TK_ADJ_PX)};
  delete o.live;   // движение осталось обычными ключами
  return true;
}
// скорость композиции → скорость клипа
function cmSpeed(c, k, bad) {
  if (k === 1) return;
  if (tkPhoto(c)) {
    c.len /= k;
    if (c.kf) c.kf = Object.fromEntries(Object.entries(c.kf).map(([p, l]) => [p, l.map(x => ({...x, s: x.s / k}))]));
    if (c.marks) c.marks = c.marks.map(m => m / k);
    if (c.seq) bad.add('cm.seq');   // рисунок и появление текста идут со своей скоростью
  } else {
    const s = c.speed * k, ok = Math.min(Math.max(s, .25), 8);
    if (ok !== s) { bad.add('mt.speed'); c.len *= ok / s; }
    c.speed = ok;
  }
  for (const f of ['fadeIn', 'fadeOut']) if (c[f]) c[f] /= k;
  for (const f of ['trIn', 'trOut']) if (c[f]) c[f] = {...c[f], d: c[f].d / k};
  if (c.anim) c.anim = Object.fromEntries(Object.entries(c.anim).map(([s, x]) => [s, {...x, d: x.d / k}]));
}
function cmVolume(c, k, bad) {
  if (k === 1) return;
  const top = Math.max(...(kfOn(c, 'v') ? c.kf.v.map(x => x.v) : [c.vol ?? 1])) * k, duck = c.duck && kfOn(c, 'v') && c.duck.h === dkHash(c);
  if (top > 2.001) bad.add('mt.secVolume');
  const v = Math.min((c.vol ?? 1) * k, 2);
  if (v === 1) delete c.vol; else c.vol = v;
  cmScale(c, 'v', x => Math.min(x * k, 2));
  if (duck) c.duck = {b: Math.min(c.duck.b * k, 2), h: dkHash(c)};
}
// клип-композиция без ключей: поза середины, на краях бывает анимация появления
function cmRest(P) {
  const o = {...kfCanon(P)};
  if (kfHas(P)) { kfApply(o, kfValues(P, P.at + tkLen(P) / 2)); delete o.kf; }
  return o;
}
const CM_LOOK = [['key', 'mt.secKey', ['key', 'keySim', 'keyBlend', 'keySpill']], ['lut', 'mt.secLut', ['lut', 'lutA']], ['blur', 'mt.secBlur', ['blur']], ['shA', 'mt.secShadow', ['shA', 'shX', 'shY', 'shB', 'shC']],
  ...['cBri', 'cCon', 'cMid', 'cSat', 'cTemp', 'cTint'].map(k => [k, 'mt.secColor', [k]])];
// от клипа целиком остаётся только звук
function cmSoundOf(c) {
  const o = {...c, part: 'a'};
  ['x', 'y', 'w', 'h', 'rot', 'op', 'cl', 'ct', 'cr', 'cb', 'anim', 'blend', ...CA_GROUPS.color.fields, ...CA_GROUPS.fx.fields].forEach(f => delete o[f]);
  for (const p of caVisual()) kfSet(o, p, []);
  return o;
}
// Клипы композиции P вида kind на внешней дорожке: [{tr, clips}] по внутренним дорожкам. cut — самый большой срез
function cmOut(P, d, kind, both, bad) {
  const R = cmRest(P), a = P.from, b = P.from + P.len;
  let cut = 0;
  const rows = d.tracks.filter(tr => tr.kind === kind).map(tr => ({tr, clips: tr.clips.flatMap(c => {
    const o = {...kfCanon(c)};
    if (tkEnd(o) <= a + CM_EPS || o.at >= b - CM_EPS) { cut = Infinity; return []; }
    cut = Math.max(cut, c.adj ? 0 : cmTrim(o, a, b, bad));
    if (c.adj) cmTrim(o, a, b, bad);
    o.at = P.at + (o.at - a) / P.speed;
    cmSpeed(o, P.speed, bad);
    if (kind === 'v') {
      if (!both && cmLoud(c)) o.part = 'v';   // звук композиции уже удалён
      if (!cmFrame(R, d, o, mvBox(kfCanon(c)), bad)) { cut = Infinity; return []; }
    }
    if (kind === 'a' || cmLoud(c)) cmVolume(o, (kind === 'a' || !P.part ? R : both || R).vol ?? 1, bad);
    return [o];
  })}));
  // картинка композиции уже удалена, а звук внутри лежит в клипах целиком
  if (kind === 'a' && !both) rows.push({tr: {kind: 'a', thin: false}, clips: cmOut({...P, part: ''}, {...d, tracks: d.tracks.filter(tr => !tr.off)}, 'v', true, new Set()).rows.flatMap(x => x.clips).filter(cmLoud).map(cmSoundOf)});
  if (kind === 'a' ? kfOn(P, 'v') : P.anim || caVisual().some(p => kfOn(P, p))) bad.add('cm.keys');
  return {R, rows, cut};
}
// эффекты картинки композиции → на клипы. Они действуют на готовую картинку, поэтому годятся, только когда слои не накрывают друг друга
function cmLook(R, rows, map, bad) {
  const vis = rows.filter(x => !x.tr.off).flatMap(x => x.clips.filter(c => !(c.adj && c.adj.off)).map(c => ({c, x})));
  const solo = !vis.some(({c, x}, i) => c.adj || vis.some((q, j) => j > i && q.x !== x && cmHit(cmFlat(q.c), cmFlat(c)))), clips = vis.map(q => q.c);
  const plain = clips.every(c => !c.blend && ![...CA_GROUPS.color.fields, ...CA_GROUPS.fx.fields].some(f => c[f] !== undefined) && ![...CA_GROUPS.color.kf, ...CA_GROUPS.fx.kf].some(p => kfOn(c, p)));
  if ((R.op ?? 1) < 1) {
    if (solo) clips.forEach(c => { c.op = (c.op ?? 1) * R.op; cmScale(c, 'o', v => v * R.op); }); else bad.add('cm.op');
  }
  for (const [has, name, fields] of CM_LOOK) if (R[has]) {
    if (solo && plain) clips.forEach(c => fields.forEach(f => { if (R[f] !== undefined) c[f] = R[f]; })); else bad.add(name);
  }
  if (R.blend) { if (solo && clips.every(c => !c.blend)) clips.forEach(c => { c.blend = R.blend; }); else bad.add('mt.secBlend'); }
}
// Плавность и переход на краю композиции → крайнему клипу. Звук гаснет одинаково у всех, кто начинается на краю; картинка только у одного
function cmEdges(P, rows, kind, was, bad) {
  const clips = rows.filter(x => !x.tr.off).flatMap(x => x.clips).filter(c => !c.adj), half = kfHalf(), got = {};
  for (const [side, fade, tr] of [['i', 'fadeIn', 'trIn'], ['o', 'fadeOut', 'trOut']]) {
    const edge = was && was[side], d = edge ? edge.h : tkFdLen(P, side), at = side === 'i' ? P.at : tkEnd(P);
    if (!d) continue;
    const zone = side === 'i' ? [at, at + d] : [at - d, at], list = clips.filter(c => cmHit(cmFlat(c), zone));
    const flush = list.every(c => Math.abs((side === 'i' ? c.at : tkEnd(c)) - at) < half && tkLen(c) >= d - half && !c[fade] && !c[tr]);
    if (edge) {
      if (list.length === 1 && flush) { got[side] = list[0]; if (P[tr] && !(side === 'o' && edge.cut)) list[0][tr] = {...P[tr]}; } else bad.add('cm.trans');
    } else if (list.length && flush && (kind === 'a' || list.length === 1)) list.forEach(c => { c[fade] = d; });
    else if (list.length) bad.add('mt.secSmooth');
  }
  return got;
}
// Разложить внутренние дорожки по внешним. rows — внешние дорожки этого вида без композиции, r — где она стояла, back — как её собирали,
// keep — клип, который обязан остаться на её дорожке (к нему перешёл переход с соседом). Вернёт новые внешние дорожки.
function cmSpread(rows, r, inner, P, kind, off, own, keep, map) {
  const used = inner.map((x, i) => ({...x, i})).filter(x => x.clips.length), copy = list => list.map(tr => ({...tr, clips: [...tr.clips]}));
  const fits = (tr, x) => !tr.lock && !!tr.off === !!x.tr.off && !tr.clips.some(u => x.clips.some(c => cmHit(cmFlat(u), cmFlat(c))));
  const gone = own && !rows[r].clips.length && !rows[r].name;   // дорожку делали для композиции, и на ней больше ничего нет
  if (!used.length) return copy(rows).filter((tr, i) => !gone || i !== r);
  // как было при сборке
  if (off !== undefined) {
    const out = copy(rows), base = r - off, belowP = j => (gone && j >= r ? j + 1 : j) < r;
    if (gone) out.splice(r, 1);
    const ok = used.every(x => {
      const y = base + x.i, tr = out[y];
      if (!tr || !fits(tr, x)) return false;
      if (kind === 'a') return true;
      return out.every((row, j) => row.off || x.tr.off || j === y || belowP(j) === (j < y) || !row.clips.some(u => x.clips.some(c => cmHit(cmSpan(u, map), cmFlat(c)))));
    });
    if (ok && (!keep || used.find(x => x.clips.includes(keep)).i === off)) { used.forEach(x => out[base + x.i].clips.push(...x.clips)); return out; }
  }
  const out = copy(rows), fresh = x => { const {thin, h, name} = x.tr; return {kind, thin: !!thin, ...(h ? {h} : {}), ...(x.tr.off ? {off: true} : {}), ...(name ? {name} : {}), clips: [...x.clips]}; };
  const wide = [P.at, tkEnd(P)], empty = (tr, x) => tr && fits(tr, x) && !tr.clips.some(u => cmHit(cmSpan(u, map), wide));
  const k = Math.max(keep ? used.findIndex(x => x.clips.includes(keep)) : used.findIndex(x => fits(out[r], x)), 0);
  if (kind === 'a') {
    used.forEach((x, i) => {
      const tr = i === k && fits(out[r], x) ? out[r] : out.find((q, j) => (j !== r || i > k) && fits(q, x));
      if (tr) tr.clips.push(...x.clips); else out.push(fresh(x));
    });
    return out;
  }
  // порядок слоёв: своя дорожка, выше неё и ниже неё — соседние, если они пусты на всём протяжении, иначе новые
  let up = r, down = r;
  if (fits(out[r], used[k])) out[r].clips.push(...used[k].clips); else { out.splice(r + 1, 0, fresh(used[k])); up = down = r + 1; }
  for (let i = k + 1; i < used.length; i++) {
    up++;
    if (empty(out[up], used[i])) out[up].clips.push(...used[i].clips); else out.splice(up, 0, fresh(used[i]));
  }
  for (let i = k - 1; i >= 0; i--) {
    if (empty(out[down - 1], used[i])) { down--; out[down].clips.push(...used[i].clips); } else out.splice(down, 0, fresh(used[i]));
  }
  return out;
}
function cmUnplan(one) {
  const d = tkCompOf(one.comp), group = tkGroup(one).filter(c => c.comp === one.comp), bad = new Set(), before = mvTrMap(true), f = tkFps(), back = d.back || {};
  const kindOf = c => tkTrackOf(c).kind, pic = group.filter(c => kindOf(c) === 'v'), snd = group.filter(c => kindOf(c) === 'a');
  let V = cmRows('v'), A = cmRows('a'), cut = 0;
  const strip = rows => rows.map(tr => ({...tr, clips: tr.clips.filter(c => !group.includes(c))}));
  const parts = [...pic.map(P => [P, 'v']), ...pic.filter(P => !P.part).map(P => [P, 'a']), ...snd.map(P => [P, 'a'])];
  const at = new Map(group.map(P => [P, (kindOf(P) === 'v' ? V : A).findIndex(tr => tr.clips.includes(P))]));
  const own = new Set(), edges = [];
  V = strip(V); A = strip(A);
  const outside = V.filter(tr => !tr.off).flatMap((tr, i) => tr.clips.map(c => ({c, i: V.indexOf(tr)})));
  for (const [P, kind] of parts) {
    const o = cmOut(P, d, kind, kind === 'a' ? pic.length > 0 : !P.part || (snd[0] && cmRest(snd[0])), bad), was = kindOf(P) === kind ? before.get(P.id) : null;
    cut = Math.max(cut, o.cut);
    o.rows.forEach(x => x.clips.forEach(c => own.add(c)));
    const inside = mvTrMap(true, o.rows.map(x => ({...x.tr, clips: x.clips})));
    if (kind === 'v') {
      // режим наложения и корректировка внутри: теперь под ними окажется и то, что ниже композиции
      const r = at.get(P), rows = o.rows.map(x => x.tr.off ? [] : x.clips);
      rows.forEach((list, i) => list.forEach(c => {
        if (!(c.adj ? !c.adj.off : c.blend) || cmCovered(cmFlat(c), rows.slice(0, i), inside)) return;
        if (outside.some(u => !u.c.adj && u.i < r && cmHit(cmSpan(u.c, before), cmFlat(c))) || (c.adj && !tkTab && cmGraded(c))) bad.add(c.adj ? 'cm.leakAdj' : 'cm.leakBlend');
      }));
      cmLook(o.R, o.rows, inside, bad);
    }
    const got = cmEdges(P, o.rows, kind, was, bad);
    for (const side of ['i', 'o']) if (was && was[side]) edges.push([got[side], side, was[side]]);
    const keep = ['i', 'o'].map(s => was && was[s] && was[s].cut && got[s]).find(Boolean) || null, rows = kind === 'v' ? V : A;
    const put = cmSpread(rows, at.has(P) && kindOf(P) === kind ? at.get(P) : 0, o.rows, P, kind, kindOf(P) === kind ? back[kind] : undefined, kind === 'v' ? back.nv : back.na, keep, before);
    // после вставки или удаления дорожек номера остальных кусков могли съехать
    for (const Q of group) if (Q !== P && kindOf(Q) === kind) at.set(Q, Math.min(at.get(Q), put.length - 1));
    if (kind === 'v') V = put; else A = put;
  }
  const tracks = [...V, ...A], after = mvTrMap(true, tracks);
  for (const [c, side, was] of edges) if (!c || !cmSameEdge(was, (after.get(c.id) || {})[side] || null)) bad.add('cm.trans');
  for (const tr of tkTracks) for (const c of tr.clips) if (!group.includes(c)) for (const s of ['i', 'o']) if (!cmSameEdge((before.get(c.id) || {})[s] || null, (after.get(c.id) || {})[s] || null)) bad.add('cm.trans');
  // Больше нигде не стоит и ничего не срезано: композиция не нужна. Иначе остаётся в окне файлов
  const heard = pic.some(P => !P.part) || snd.length > 0, seen = pic.length > 0;
  const drop = cmUses(one.comp) === 1 && cut <= (back.e || 0) + CM_EPS && (heard || !cmHasKind(d.id, 'a')) && (seen || !cmHasKind(d.id, 'v')) && pic.length < 2 && snd.length < 2;
  if (Math.abs(cmWith(tracks, tkComps, tkFps) - f) > .01) bad.add('cm.fps');
  return {d, tracks, own, bad, drop};
}
async function cmUnmake() {
  const c = cmOne();
  if (!c || tkLocked(c)) return;
  mvFileOff();
  let p = cmUnplan(c);
  if (!p.own.size) { say('info', t('cm.unmake'), t('cm.empty')); return; }
  if (p.bad.size) {
    mvPause();
    const leak = [...p.bad].filter(k => k.startsWith('cm.leak') || k === 'cm.fps' || k === 'cm.seq'), lost = [...p.bad].filter(k => !leak.includes(k));
    const a = await askBox(t('cm.unTitle'), [...(lost.length ? [t('cm.unLost', {list: lost.map(k => t(k).replace(/, %$/, '')).join(', ')})] : []), ...leak.map(k => t(k))].join('\n\n'), [
      {id: 'cancel', text: t('close.cancel')},
      {id: 'open', text: t('cm.open')},
      {id: 'go', text: t('cm.unAnyway'), primary: true},
    ]);
    if (a === 'open' && tkById(c.id)) { tkTabGo(c.comp); return; }
    if (a !== 'go' || !tkById(c.id)) return;
    p = cmUnplan(c);
  }
  tkDo(() => {
    const dims = {...mvCanvasDims()};
    if (!p.drop) cmFreshIds([...p.own]);
    tkTracks = p.tracks;
    tkTracks.forEach(tr => tr.clips.sort((a, b) => a.at - b.at));
    if (p.drop) { tkComps = tkComps.filter(d => d.id !== p.d.id); tkTabsFit(); }
    tkSel = new Set([...p.own].map(o => o.id));
    cmKeepDims(dims);
  });
}
// новые номера клипам и их связям: старые остались у композиции
function cmFreshIds(clips) {
  const links = new Map();
  for (const c of clips) {
    c.id = tkNext++;
    if (!c.link) continue;
    if (!links.has(c.link)) links.set(c.link, tkNext++);
    c.link = links.get(c.link);
  }
}

// ---------- сделать отдельной ----------
// Эта вставка получает свою копию содержимого: правки внутри больше не видны в остальных. Вложенные композиции остаются общими
function cmDetach() {
  const c = cmOne(), d = c && tkCompOf(c.comp);
  if (!d || tkLocked(c) || cmUses(c.comp) < 2 || tkComps.length >= TK_COMP_MAX) return;
  tkDo(() => {
    const tracks = d.tracks.map(tr => ({...tr, clips: tr.clips.map(o => ({...kfCanon(o)}))})), id = tkNext++;
    cmFreshIds(tracks.flatMap(tr => tr.clips));
    tkComps = [...tkComps, {...d, id, name: cmCopyName(d.name), tracks, markers: [...d.markers], guides: {x: [...d.guides.x], y: [...d.guides.y]}}];
    tkGroup(c).forEach(o => { if (o.comp === d.id) o.comp = id; });
  });
}
function cmCopyName(name) {
  const used = new Set(tkComps.map(d => d.name)), root = name.replace(/ \d+$/, '');
  for (let n = 2; ; n++) { const s = `${root.slice(0, 55)} ${n}`; if (!used.has(s)) return s; }
}
