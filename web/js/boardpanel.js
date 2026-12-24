// ---------- вкладка «Доска»: панели и добавление картинок ----------
const BD_IMG = /\.(jpe?g|jfif|png|webp|gif|bmp)$/i;
function bdPanels() {
  const none = !bd.items.length;
  $('bdEmpty').classList.toggle('hide', !none);
  $('bdHint').classList.toggle('hide', !none);
  $('bdUndo').disabled = !bd.undo.length;
  $('bdRedo').disabled = !bd.redo.length;
  $('bdFit').disabled = none;
  $('bdExport').disabled = none;
  $('bdColor').innerHTML = bdSwatch(bd.col);
  $('bdColor').disabled = bdDrawing();   // цвет карандаша, маркера, скотча и фигур — в «Правке», рядом с толщиной
  $('bdFindBtn').disabled = none;
  $('bdPlay').disabled = none;
  bdSlidesFill();
  bdPenSync(); bdStpSync(); bdBarFill(); bdDockSync(); bdAlignSync();
  document.querySelectorAll('#bdTools [data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === bd.tool));
}
function bdZoomText() { $('bdPct').textContent = Math.round(bdv.z * 100) + '%'; }
// размер в точках файла под единственной выбранной картинкой, с обрезкой
function bdSizeTag() {
  const p = bd.sel.size === 1 && !bdv.guides && bd.act?.k !== 'band' ? bd.items.find(q => bd.sel.has(q.id) && bdIsImg(q)) : null, el = $('bdSz');
  const turning = bd.act?.k === 'turn' && bd.act.deg !== undefined;
  el.classList.toggle('hide', !p && !turning);
  if (turning) {
    const k = bdKnob();
    el.textContent = bd.act.deg + '°';
    if (k) el.style.transform = `translate(${(k.x - bdv.x) * bdv.z}px,${(k.y - bdv.y) * bdv.z - 30}px) translateX(-50%)`;
    return;
  }
  if (!p) return;
  const c = bdCropOf(p), d = [Math.round(p.pw * c[2]), Math.round(p.ph * c[3])], s = (bdRot(p) & 1 ? d.reverse() : d).join(' × ');
  if (el.textContent !== s) el.textContent = s;
  const r = bdAabb(p);
  el.style.transform = `translate(${(r.x + r.w / 2 - bdv.x) * bdv.z}px,${(r.y + r.h - bdv.y) * bdv.z + 9}px) translateX(-50%)`;
}

// at — точка экрана {px, py}, куда бросили; без неё в середину, не поверх других
async function bdAddPaths(paths, at) {
  const board = paths.find(p => BD_FILE.test(p));
  if (board) { await bdOpen(board); return; }
  const good = paths.filter(p => BD_IMG.test(p));
  if (!good.length) { say('warn', t('bd.noImgTitle'), t('bd.formats')); return; }
  if (!bdf.open || bdHomeOn()) {   // бросили на список досок: картинки начинают новую
    if (!await bdNew()) return;
    at = null;
  }
  if (bdf.example && !bdf.exKeep && !bdHomeOn()) {   // пример не сохраняется: своим картинкам лучше своя доска
    const a = await askBox(t('bd.exAskT'), t('bd.exAskD'), [
      {id: 'cancel', text: t('close.cancel')},
      {id: 'here', text: t('bd.exAskHere')},
      {id: 'new', text: t('bd.exAskNew'), primary: true},
    ]);
    if (a === 'here') bdf.exKeep = true;
    else if (a !== 'new' || !await bdNew()) return;
    else at = null;
  }
  const gen = bdf.gen;
  const r = await api('board-info', {paths: good});
  if (r.error || !r.pics) { say('err', t('bd.noImgTitle'), r.error || ''); return; }
  if (gen !== bdf.gen) return;   // пока картинки копировались, открыли другую доску
  if (r.bad.length) say('warn', t('bd.badTitle'), nameList(r.bad, n => n).join(', '));
  if (!r.pics.length || !bdRoom(r.pics.length)) return;
  bdActCancel();
  const was = bd.items.length, [x, y] = bdWorld(at ? at.px : bdv.W / 2, at ? at.py : bdv.H / 2);
  const list = bdPlace(r.pics, x, y, !at);
  const b = bdBox(list), [x1, y1] = bdWorld(bdv.W, bdv.H);
  if (!was) bdFit();
  else if (!at) bdReveal(list);
  else if (b.x0 < bdv.x || b.y0 < bdv.y || b.x1 > x1 || b.y1 > y1) bdFit();   // новые не видны целиком
}
const bdPick = () => dialog(async () => {
  const r = await api('pick-images');
  if (r.error) alert(r.error);
  if ((r.files || []).length) await bdAddPaths(r.files.map(f => f.path));
});
// из Проводника (drop.js): окно программы даёт пути, браузер — только сами файлы, их кладём во временную папку
const bdDropAt = e => { const [px, py] = bdXY(e); return {board: true, px, py}; };
// из браузера может прийти AVIF или картинка без расширения: такую страница сама переводит в PNG
async function bdAsPic(f) {
  if (BD_IMG.test(f.name) || !/^image\//.test(f.type)) return f;
  try {
    const m = await createImageBitmap(f), c = new OffscreenCanvas(m.width, m.height);
    c.getContext('2d').drawImage(m, 0, 0); m.close();
    return new File([await c.convertToBlob({type: 'image/png'})], f.name.replace(/\.\w+$/, '') + '.png');
  } catch (er) { return f; }
}
async function bdDropFiles(entries, at) {
  const paths = [];
  for (const raw of await collect(entries)) {
    const f = await bdAsPic(raw);
    if (!BD_IMG.test(f.name)) continue;
    try {
      const r = await fetch('/api/upload?name=' + encodeURIComponent(f.name), {method: 'POST', headers: {'X-Token': TOKEN}, body: f}), j = await r.json();
      if (j.path) paths.push(j.path); else say('err', t('bd.badTitle'), f.name + ': ' + (j.error || ''));
    } catch (er) { say('err', t('bd.badTitle'), f.name); }
  }
  await bdAddPaths(paths, at);
  if (paths.length) api('discard', {paths});   // на доске уже своя копия
}

let bdInited = false, bdStarted = false;
// всё, что нужно доске до первого показа: её зовут и «На доску» с других вкладок (boardlink.js)
function bdInit() {
  if (bdInited) return;
  bdInited = true;
  if (bdv.soft = bdSoftCheck()) bdv.low = 2;
  api('board-info', {paths: []}).then(r => { if (r.mem) bdv.limit = r.mem * 1048576; });
  bdTheme();
}
function bdTabChanged() {
  if (tab !== 'board') { if (bdInited) { bdShowStop(); bdSlidesOff(); bdActCancel(); bdSpace = false; bdMenu(false); bdFindClose(); bdAlignMenu(null); bdPickShow(-1); bdRest(); bdSave(); } return; }
  bdInit();
  if (!bdStarted) { bdStarted = true; if (!bdf.open) bdStart(); }
  if (bdf.grey) { bdf.grey = false; bdEdited(); }   // ушли раньше, чем загрузились картинки: миниатюра доделается сейчас
  bdResize(); bdPanels(); bdCursor(); bdZoomText(); bdPaint(); bdShowArrived();
}

$('boardView').addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });   // фокус не уходит на кнопку: пробел остаётся за полем
$('bdTools').addEventListener('click', e => { const b = e.target.closest('[data-tool]'); if (b) bdTool(b.dataset.tool); });
$('bdImg').onclick = $('bdPick').onclick = () => bdPick();
$('bdUndo').onclick = bdUndo;
$('bdRedo').onclick = bdRedo;
$('bdFit').onclick = () => bdFit();
$('bdPct').onclick = () => bdZoomTo(1);
$('bdOut').onclick = () => bdZoomTo(bdv.z / 1.25);
$('bdIn').onclick = () => bdZoomTo(bdv.z * 1.25);
