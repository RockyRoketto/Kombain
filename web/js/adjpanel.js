// ---------- слой-корректировка: кнопка и её раздел в инспекторе. Модель: tracks.js (tkAdjLoad), просмотр: mvflat.js ----------
function mtAdjStrip(c) {
  ['key', 'keySim', 'keyBlend', 'keySpill', 'blend', 'shA', 'shX', 'shY', 'shB', 'shC'].forEach(k => delete c[k]);
  ['sa', 'sx', 'sy', 'sb'].forEach(p => kfSet(c, p, []));
}
// adj заменяется целиком: у половин разрезанного и у копий объект общий
const mtAdjPatch = patch => mtAdjClips().forEach(c => {
  const a = {...c.adj, ...patch};
  if (!a.off) delete a.off;
  c.adj = a;
});

function mtAdjFill() {
  const clips = mtAdjClips(), all = mtAllAdj();
  $('mtAdjBox').classList.toggle('hide', !all);
  $('mtBlendRow').classList.toggle('hide', all);
  for (const sec of ['time', 'key', 'shadow']) $('mtPanel').querySelector(`details[data-sec="${sec}"]`).classList.toggle('hide', all);
  if (!all) return;
  const k = mtSame(clips, c => c.adj.k), sel = $('mtAdjK');
  if (k) sel.value = k; else sel.selectedIndex = -1;
  mtVal('mtAdjSoft', mtSame(clips, c => mtRnd(c.adj.f * 100, 0)));
  mtVal('mtAdjPx', mtSame(clips, c => mtRnd(c.adj.px * 100, 2)));
  $('mtAdjOff').checked = clips.every(c => c.adj.off);
  mtSum('mtSumAdj', clips.every(c => c.adj.off) ? t('mt.adjOff') : '');
  mtSegsShow();
}
mtRow('mtAdjSoft', .5, v => mtAdjPatch({f: mtRnd(Math.min(Math.max(v, 0), 100) / 100, 3)}));
mtRow('mtAdjPx', .05, v => mtAdjPatch({px: mtRnd(Math.min(Math.max(v / 100, 0), TK_ADJ_PX), 4)}));
$('mtAdjK').addEventListener('change', e => { const k = e.target.value; tkDo(() => mtAdjPatch({k})); });
$('mtAdjOff').addEventListener('change', e => { const off = e.target.checked; e.target.blur(); tkDo(() => mtAdjPatch({off})); });
// кнопки «что изменить»: открыть нужную вкладку и раздел
$('mtAdjBox').querySelector('.mt-adj-go').onclick = e => {
  const b = e.target.closest('[data-go]');
  if (!b) return;
  const [tabId, sec] = b.dataset.go.split(' ');
  mtTabGo(tabId);
  const d = $('mtPanel').querySelector(`details[data-sec="${sec}"]`);
  if (!d.classList.contains('mt-off')) d.open = true;
  d.scrollIntoView({block: 'nearest'});
  d.classList.remove('mt-flash'); d.offsetWidth; d.classList.add('mt-flash');
};

// Значок корректировки (#tkAddAdj): 5 секунд от линии кадра на верхней видеодорожке, а занято — на новой над ней
function mtAdjAdd() {
  mvFileOff();
  const at = tkAt, v = tkTracks.filter(tr => tr.kind === 'v'), top = v[v.length - 1];
  const busy = top.off || top.lock || top.clips.some(c => c.at < at + TK_PHOTO - TK_EPS && tkEnd(c) > at + TK_EPS);
  tkDo(() => {
    const c = {id: tkNext++, path: '', at, from: 0, len: TK_PHOTO, speed: 1, reverse: false, src: 0, adj: {k: 'rect', f: 0, px: 0}};
    (busy ? tkNewRow('v') : top).clips.push(c);
    tkSel = new Set([c.id]);
  });
  mtPanel();
  mtTab = 'clip';
  mtTabs();
  $('mtPanel').querySelector('details[data-sec=adj]').open = true;
}
$('tkAddAdj').onclick = mtAdjAdd;
