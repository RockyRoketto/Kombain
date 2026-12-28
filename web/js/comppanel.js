// ---------- композиции: раздел инспектора, строки в окне файлов, переименование ----------
// «Открыть», «Сделать отдельной», «Разобрать» есть и в разделе, и в меню клипа (ctxmenu.js). Сама работа — в compmake.js.
const cmDur = d => tkEndOf(tkLiveOf(d));
// что внутри: «3 видео, 2 звука»; вложенная композиция считается за одну
function cmInside(d) {
  const n = {};
  for (const tr of d.tracks) for (const c of tr.clips) {
    const k = c.adj ? 'adj' : c.comp ? (c.part === 'a' && c.link ? '' : 'comp') : tr.kind === 'a' ? 'snd' : c.text ? 'text' : c.shape ? 'shape' : tkPhoto(c) ? 'photo' : 'vid';
    if (k) n[k] = (n[k] || 0) + 1;
  }
  return ['vid', 'photo', 'text', 'shape', 'adj', 'comp', 'snd'].filter(k => n[k]).map(k => tn(n[k], 'cm.n.' + k)).join(', ') || t('cm.none');
}
function mtCompFill() {
  const c = cmOne();
  $('mtCompBox').classList.toggle('hide', !c);
  if (!c) return;
  const d = tkCompOf(c.comp), q = mvDocDims(d), n = cmUses(d.id);
  if (document.activeElement !== $('mtCompName')) $('mtCompName').value = d.name;
  $('mtCompInfo').innerHTML = [[t('cm.frame'), `${q.w}×${q.h}`], [t('mt.clipLen'), fmtTc(cmDur(d))], [t('cm.inside'), cmInside(d)], [t('cm.used'), tn(n, 'cm.n.times')], [t('cm.view'), cpText(d.id)]]
    .map(([k, x]) => `<div>${esc(k)}<b>${esc(x)}</b></div>`).join('');
  $('mtCompDetach').disabled = n < 2;
  $('mtCompCopy').textContent = cpLabel(d.id);
  $('mtCompCopy').classList.toggle('hide', cpState(d.id) === 'ready' || !cpCan(d.id));
}
function cmRenameTo(id, name) {
  name = name.trim().slice(0, 60);
  const d = tkCompOf(id);
  if (!d || !name || name === d.name) { mtPanel(); return; }
  tkDo(() => { tkComps = tkComps.map(x => x.id === id ? {...x, name} : x); });
}
$('mtCompName').addEventListener('change', () => { const c = cmOne(); if (c) cmRenameTo(c.comp, $('mtCompName').value); });
$('mtCompName').addEventListener('keydown', e => {
  if (e.key === 'Enter') $('mtCompName').blur();
  if (e.key === 'Escape') { const c = cmOne(); if (c) $('mtCompName').value = tkCompOf(c.comp).name; $('mtCompName').blur(); }
});
$('mtCompOpen').onclick = () => { const c = cmOne(); if (c) tkTabGo(c.comp); };
$('mtCompDetach').onclick = cmDetach;
$('mtCompUn').onclick = cmUnmake;
// поле имени прямо в строке: окно файлов и вкладка над дорожками
function cmRenameIn(host, id) {
  const d = tkCompOf(id);
  if (!d || !host || host.querySelector('.cm-ren')) return;
  const inp = document.createElement('input');
  Object.assign(inp, {type: 'text', className: 'cm-ren', maxLength: 60, value: d.name, spellcheck: false});
  inp.setAttribute('aria-label', t('cm.rename'));
  let done = false;
  const end = save => {
    if (done) return;
    done = true;
    const v = inp.value;
    inp.remove();
    if (save) cmRenameTo(id, v);
  };
  inp.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') end(true); if (e.key === 'Escape') end(false); };
  inp.onblur = () => end(true);
  for (const n of ['pointerdown', 'click', 'dblclick']) inp.addEventListener(n, e => e.stopPropagation());
  host.appendChild(inp);
  inp.focus();
  inp.select();
}
$('tkTabs').addEventListener('dblclick', e => {
  const b = e.target.closest('[data-tab]');
  if (b && +b.dataset.tab) cmRenameIn(b.closest('.tk-tab'), +b.dataset.tab);
});
// из меню клипа: поле имени в инспекторе
function cmRenameClip() {
  mtTabGo('clip');
  $('mtCompBox').querySelector('details').open = true;
  $('mtCompName').focus();
  $('mtCompName').select();
}

// ---------- окно файлов ----------
// Строка композиции для переноса на дорожку: ведёт себя как файл (tkPlace, mtDragFile)
function cmItem(id) {
  const d = tkCompOf(id);
  if (!d) return null;
  const pic = cmHasKind(id, 'v'), snd = cmHasKind(id, 'a'), dur = cmDur(d);
  return {comp: id, path: '', name: '⧉ ' + d.name, kind: pic || !snd ? 'v' : 'a', audio: pic && snd, dur, empty: !(dur > 0)};
}
// можно ли поставить её на открытую вкладку; нельзя — сказать почему
function cmCanPut(it) {
  if (it.empty) { say('info', it.name, t('cm.empty')); return false; }
  if (!tkCompFits(it.comp)) { say('warn', t('tk.compNoTitle'), t('tk.compNo')); return false; }
  return true;
}
function cmPutAt(id, at) {
  const it = cmItem(id);
  if (!it || !cmCanPut(it)) return;
  mvFileOff();
  tkDo(() => { tkSel = new Set(tkIds(tkPlace(it, tkFirstOf(it.kind), at))); });
}
// убрать композицию совсем: вместе со всеми её клипами, как файл
function cmDelete(id) {
  if (tkAllTracks().some(tr => tr.clips.some(c => c.comp === id && (tr.lock || (c.link && tkAllTracks().some(x => x.lock && x.clips.some(o => o.link === c.link))))))) { say('warn', t('tk.lockedTitle'), t('cm.lockedDel')); return; }
  if (tkTab === id) tkTabGo(0);
  tkDo(() => {
    tkAllTracks().forEach(tr => { tr.clips = tr.clips.filter(c => c.comp !== id); });
    tkComps = tkComps.filter(d => d.id !== id);
    tkTabsFit();
  });
}
function cmListHtml() {
  const used = new Set(tkAllClips().map(c => c.comp).filter(Boolean));
  return tkCompDocs().map(d => {
    const dur = cmDur(d), pic = cmPic(d.id, Math.min(.5, dur / 3));
    return `<div class="f sel mt-file mt-comp${used.has(d.id) ? ' used' : ''}" data-comp="${d.id}" title="${esc(t('cm.rowTip'))}">` +
      `<div class="badge th">${pic ? `<img src="${pic}" alt="" draggable="false">` : ''}<span class="ex">⧉</span></div>` +
      `<div class="meta"><div class="n">${esc(d.name)}</div><div class="sub">${esc(fmtDur(dur))} · ${esc(cmInside(d))}</div></div>` +
      `<button class="x" data-a="rm" title="${t('cm.delete')}" aria-label="${t('cm.delete')}">✕</button></div>`;
  }).join('');
}
$('mtList').addEventListener('pointerdown', e => {
  const row = e.target.closest('.mt-comp');
  if (e.button !== 0 || !row || e.target.closest('button,input')) return;
  const it = cmItem(+row.dataset.comp);
  if (it) { e.preventDefault(); mtDragFile(e, it); }
});
$('mtList').addEventListener('click', e => {
  const row = e.target.closest('.mt-comp');
  if (row && e.target.closest('[data-a="rm"]')) cmDelete(+row.dataset.comp);
});
$('mtList').addEventListener('dblclick', e => {
  const row = e.target.closest('.mt-comp');
  if (row && !e.target.closest('button,input')) tkTabGo(+row.dataset.comp);
});
function cmRowMenu(row) {
  const id = +row.dataset.comp;
  return [
    {label: t('cm.open'), off: id === tkTab, run: () => tkTabGo(id)},
    {label: t('cm.put'), run: () => cmPutAt(id, tkAt)},
    cpItem(id),
    {label: t('cm.rename'), run: () => cmRenameIn($('mtList').querySelector(`[data-comp="${id}"] .meta`), id)},
    '-',
    {label: t('cm.delete'), run: () => cmDelete(id)},
  ];
}
// то же для клипа: собрать можно любое выделение, остальное — когда выбрана одна композиция
function cmClipMenu() {
  const c = cmOne();
  return [
    ...(c ? [{label: t('cm.open'), run: () => tkTabGo(c.comp)}] : []),
    {label: t('cm.make'), key: 'Ctrl+G', run: () => cmMake()},
    ...(c ? [
      {label: t('cm.detach'), off: cmUses(c.comp) < 2, title: t('cm.detachTip'), run: cmDetach},
      cpItem(c.comp),
      {label: t('cm.unmake'), key: 'Ctrl+Shift+G', run: cmUnmake},
      {label: t('cm.renameMenu'), run: cmRenameClip}] : []),
    '-',
  ];
}
