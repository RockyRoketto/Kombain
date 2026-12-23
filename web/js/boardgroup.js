// ---------- вкладка «Доска»: группы и закрепление ----------
// grp — номер группы, один уровень. Щелчок выбирает группу целиком (bdSelect), Ctrl + щелчок — один предмет в ней.
// lock — закреплён: не двигается, не растёт, не правится и не удаляется, рамка выбора проходит сквозь него. Раздел везёт с собой и закреплённое.
const bdGrpNext = () => bd.items.reduce((a, p) => Math.max(a, p.grp || 0), 0) + 1;
// ids вместе с остальными из тех же групп
function bdGrown(ids) {
  const g = new Set(bd.items.filter(p => p.grp && ids.has(p.id)).map(p => p.grp));
  return g.size ? new Set(bd.items.filter(p => ids.has(p.id) || g.has(p.grp)).map(p => p.id)) : ids;
}
// выбор без предмета id и его группы
const bdWithout = (ids, id) => { const off = bdGrown(new Set([id])); return [...ids].filter(i => !off.has(i)); };
// группа из одного предмета — не группа
function bdGrpTidy() {
  const n = new Map();
  for (const p of bd.items) if (p.grp) n.set(p.grp, (n.get(p.grp) || 0) + 1);
  for (const p of bd.items) if (p.grp && n.get(p.grp) < 2) p.grp = 0;
}
const bdFreePicked = () => bdPicked().filter(p => !p.lock);
const bdLoose = () => bdWith(new Set(bdFreePicked().map(p => p.id)));   // что поедет вслед за мышью
const bdCanGroup = () => { const l = bdFreePicked(); return l.length > 1 && !(l[0].grp && l.every(p => p.grp === l[0].grp)); };
const bdCanUngroup = () => bdFreePicked().some(p => p.grp);
function bdGroup() {
  if (bd.act || !bdCanGroup()) return;
  bdMark();
  const n = bdGrpNext();
  for (const p of bdFreePicked()) p.grp = n;
  bdGrpTidy();
  bdPanels(); bdPaint();
}
function bdUngroup() {
  if (bd.act || !bdCanUngroup()) return;
  bdMark();
  for (const p of bdFreePicked()) p.grp = 0;
  bdGrpTidy();
  bdPanels(); bdPaint();
}
const bdAllLocked = () => bd.sel.size > 0 && bdPicked().every(p => p.lock);
function bdLock() {
  if (bd.act || !bd.sel.size) return;
  const on = !bdAllLocked();
  bdMark();
  for (const p of bdPicked()) p.lock = on;
  bdPanels(); bdPaint();
}
