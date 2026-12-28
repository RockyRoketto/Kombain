// ---------- начало и конец работы: возврат проекта после сбоя, вопрос при закрытии ----------
// buttons: [{id, text, primary}]. Ответ: id нажатой кнопки, Esc даёт 'cancel'.
let askDone = null;
function askBox(title, text, buttons) {
  if (askDone) askDone('cancel');   // прежний вопрос ещё открыт: он считается отменённым, иначе его действие зависнет
  $('askTitle').textContent = title;
  $('askText').textContent = text;
  $('askText').classList.toggle('hide', !text);
  const act = $('askAct');
  act.textContent = '';
  for (const b of buttons) {
    const el = document.createElement('button');
    el.className = b.primary ? 'btn primary' : 'linkbtn';
    el.textContent = b.text;
    el.onclick = () => askDone(b.id);
    act.append(el);
  }
  $('askBox').classList.remove('hide');
  act.querySelector('.primary').focus();
  return new Promise(res => {
    askDone = id => { askDone = null; $('askBox').classList.add('hide'); res(id); };
  });
}
// вопрос «да или нет» в окне программы вместо системного confirm.
// Текст вида «Заголовок?\n\nПояснение»: до пустой строки — заголовок окна, после — текст
async function askYes(text, ok) {
  const [title, ...rest] = text.split('\n\n');
  return await askBox(title, rest.join('\n\n'), [
    {id: 'cancel', text: t('close.cancel')},
    {id: 'ok', text: ok, primary: true},
  ]) === 'ok';
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && askDone) { e.stopPropagation(); askDone('cancel'); }
}, true);

// Несохранённый проект монтажа перед закрытием или перезапуском. false — передумали или сохранить не вышло.
async function mtAskSave() {
  if (!tkDirty()) return true;
  const a = await askBox(t('close.saveTitle'), t('close.saveText'), [
    {id: 'cancel', text: t('close.cancel')},
    {id: 'drop', text: t('close.drop')},
    {id: 'save', text: t('close.save'), primary: true},
  ]);
  return a === 'drop' || (a === 'save' && await mtProjectSave(false));
}
// Обновление перезапускает программу, поэтому сначала про проект. Ответ api или null, если передумали.
async function appUpdate() {
  if (askDone || !await bdLeave() || !await mtAskSave()) return null;
  const r = await api('app-update');
  // проект решили не сохранять: после перезапуска его не предлагаем. Любая правка перепишет автосохранение без отметки.
  if (!r.error && tkDirty()) storeSet(TK_SAVE_KEY, JSON.stringify(Object.assign(tkFile(), {path: tkPath, dirty: true, dropped: true})));
  if (!r.error && bdUnsaved() && bdf.dropped === bdf.seq) bdKeepDrop();   // и доску, если её решили не сохранять
  return r;
}

// Окно просит закрыться. running: про идущую работу уже спросили и получили согласие.
window.__konvClose = async running => {
  api('close-ack');
  if (askDone) return;
  if (!await bdLeave()) return;   // доска дописывается сама, вопрос только при неудаче
  if (tkDirty()) {
    if (!await mtAskSave()) return;
  } else if (!running && (files.length || plFiles.length || bFiles.length)) {
    const a = await askBox(t('close.title'), t('close.text'), [
      {id: 'cancel', text: t('close.cancel')},
      {id: 'close', text: t('close.close'), primary: true},
    ]);
    if (a !== 'close') return;
  }
  api('close-go');
};

// Новый запуск чистый. Автосохранение нужно только затем, чтобы вернуть проект после сбоя.
async function mtRecover() {
  let saved = null;
  try { saved = JSON.parse(storeGet(TK_SAVE_KEY) || 'null'); } catch (e) {}
  storeSet(TK_SAVE_KEY, '');
  if (!saved || !Array.isArray(saved.tracks) || !saved.tracks.some(x => x && x.clips && x.clips.length) && !(Array.isArray(saved.comps) && saved.comps.length)) return;
  const r = await api('session');
  // без поля dirty проект записала прежняя версия: он мог быть не сохранён, поэтому тоже спрашиваем
  if (saved.dirty !== undefined && !(r.crashed && saved.dirty && !saved.dropped)) return;
  const a = await askBox(t('restore.title'), t('restore.text'), [
    {id: 'cancel', text: t('restore.no')},
    {id: 'restore', text: t('restore.yes'), primary: true},
  ]);
  if (a !== 'restore' || !tkLoad(saved, saved.path)) return;
  tkSavedWork = '';
  setTab('mont');
  tkChanged();
  mtTextRefresh();
  tkFit();
}
if (NEW_RUN) (async () => {
  const board = await api('board-state');   // сразу: новая доска перепишет эту запись
  await mtRecover();
  await bdRecover(board);
})();
// Перезагрузка страницы возвращает монтаж как был. Здесь, а не в montage.js: tkLoad нужны константы файлов, которые идут после него.
if (!NEW_RUN) {
  try {
    const saved = JSON.parse(storeGet(TK_SAVE_KEY) || 'null');
    if (saved && tkLoad(saved, saved.path)) { if (saved.dirty) tkSavedWork = ''; tkChanged(); }
  } catch (e) { console.error(e); }
}
