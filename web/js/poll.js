// «Стоп» встаёт на место «Старта»: второй щелчок двойного попадал бы в него и обрывал работу, не начав.
// Щелчок по «Стопу» раньше чем через 0,7 с после его появления не считается.
const stopSeen = {};
const STOPS = ['stop', 'bgStop', 'imStop', 'upStop', 'bmStop'];
function stopMark() {
  for (const id of STOPS) {
    if ($(id).classList.contains('hide')) delete stopSeen[id]; else stopSeen[id] = stopSeen[id] || performance.now();
  }
}
document.addEventListener('click', e => {
  const b = e.target.closest && e.target.closest('button');
  if (b && STOPS.includes(b.id) && performance.now() - (stopSeen[b.id] || 0) < 700) { e.preventDefault(); e.stopPropagation(); }
}, true);
$('exitBtn').onclick = async () => {
  await api('exit');
  document.body.innerHTML = `<p style="padding:40px;color:var(--dim);font:15px system-ui">${t('exit.closed')}</p>`;
};
$('logBtn').onclick = () => $('logWrap').classList.toggle('hide');

function updateButtons() {
  const noFF = !snap.ffmpeg;
  $('start').disabled = snap.running || noFF || pending > 0 || !!(snap.dl && snap.dl.active);
  $('stop').classList.toggle('hide', !snap.running);
  $('addFiles').disabled = $('addFolder').disabled = $('clearBtn').disabled = snap.running;
  $('bAddFiles').disabled = $('bAddFolder').disabled = $('bClear').disabled = snap.running;
  plButtons();
  mtButtons();
  $('bStart').disabled = $('start').disabled;
  $('start').classList.toggle('hide', snap.running || tab !== 'conv');
  $('bStart').classList.toggle('hide', snap.running || tab !== 'banner');
  $('pdfStart').disabled = snap.running || pending > 0;
  $('pdfStart').classList.toggle('hide', snap.running || tab !== 'pdf');
  $('bgStart').disabled = snap.running || bgBusy || !bgPending().length;
  $('bgStart').classList.toggle('hide', snap.running || bgBusy || tab !== 'bgcut');
  $('bgStop').classList.toggle('hide', tab !== 'bgcut' || !bgBusy);
  $('imStart').disabled = snap.running || imBusy || !imPending().length;
  $('imStart').classList.toggle('hide', snap.running || imBusy || tab !== 'imgops');
  $('imStop').classList.toggle('hide', tab !== 'imgops' || !imBusy);
  $('upStart').disabled = snap.running || upBusy || !upPending().length;
  $('upStart').classList.toggle('hide', snap.running || upBusy || tab !== 'upscale');
  $('upStop').classList.toggle('hide', tab !== 'upscale' || !upBusy);
  $('bmStart').disabled = snap.running || bmBusy || !bmImg;
  $('bmStart').classList.toggle('hide', snap.running || bmBusy || tab !== 'bmake');
  $('bmStop').classList.toggle('hide', tab !== 'bmake' || !bmBusy);
  $('pdfAddFiles').disabled = $('pdfAddFolder').disabled = $('pdfClear').disabled = snap.running;
  const anyOk = (snap.files || []).some(f => f.status === 'ok' && f.dst);
  $('openOut').classList.toggle('hide', snap.running || !anyOk);
  stopMark();
}
// итог в нижней панели и заголовок вкладки
function renderSummary(s) {
  const fl = s.files || [];
  const done = fl.filter(f => ['ok','error','skipped','kept','canceled'].includes(f.status)).length;
  $('summary').textContent = s.running ? t('dock.running', {done, n: fl.length})
    : (tab === 'pdf' && pdfPlanText()) || s.summary || (pending ? t('dock.copying') : tab === 'banner' ? t($('bAutoDirs').checked ? 'dock.idleBannerAuto' : 'dock.idleBanner') : tab === 'pdf' ? t('dock.idlePdf') : tab === 'bgcut' ? t(bgBusy ? 'dock.bgBusy' : 'dock.idleBg') : tab === 'imgops' ? t(imBusy ? 'dock.imBusy' : 'dock.idleIm') : tab === 'upscale' ? t(upBusy ? 'dock.upBusy' : 'dock.idleUp') : tab === 'bmake' ? t(bmBusy ? 'dock.bmBusy' : 'dock.idleBm') : t('dock.idle'));
  $('summary').title = $('summary').textContent;   // в узком окне строка обрезается многоточием
  document.title = s.running ? `${done}/${fl.length} · ${t('app.name')}` : t('app.name');
}

async function poll() {
  const s = await api('state');
  if (!s.error) {
    snap = s;
    if (s.project) mtProjectIncoming(s.project);
    if (s.board) bdIncoming(s.board);
    if ((s.incoming || []).length) {   // файлы снаружи: «Отправить» или второй запуск
      if (tab === 'banner' && s.incoming.every(f => /\.png$/i.test(f.path))) bAdd(s.incoming);
      else if (s.incoming.every(f => /\.pdf$/i.test(f.path))) { setTab('pdf'); pdfAddPaths(s.incoming.map(f => f.path)); }
      else { setTab('conv'); addInfos(s.incoming); }
    }
    const conv = s.batch !== 'banner' && s.batch !== 'pdf';
    // законченная пачка уже учтена: иначе после «Очистить» её статусы вернулись бы к заново добавленным файлам
    if (doneSeq === null || s.running || s.batchSeq !== doneSeq) (s.files || []).forEach(f => { (conv ? res : s.batch === 'pdf' ? pdfRes : bres)[f.path] = f; });
    const dl = s.dl || {}, inst = (s.app || {}).install || {};
    if (ffWasActive && !dl.active && !dl.err && s.ffmpeg && hadFF) ffDoneUntil = Date.now() + 8000;
    if (!dl.active) hadFF = !!s.ffmpeg;
    ffWasActive = !!dl.active;
    if (setupState === 'auto' && inst.supported && inst.offer && !(s.app || {}).setupSeen) openSetup();
    newsBanner(s); appBanner(s); ffBanner(s); renderSetup(s); renderInstallBtn(s); aboutRender(s);
    renderOut();
    const fl = s.files || [];
    const done = fl.filter(f => ['ok','error','skipped','kept','canceled'].includes(f.status)).length;
    const part = fl.filter(f => f.status === 'running').reduce((a, f) => a + (f.pct || 0) / 100, 0);
    $('total').style.width = fl.length ? ((done + part) / fl.length * 100) + '%' : '0';
    renderSummary(s);
    if (conv) batchEvents(s);
    if (doneSeq === null) doneSeq = s.batchSeq;   // пачки до открытия страницы не наши
    if (!s.running && s.batchSeq !== doneSeq) { doneSeq = s.batchSeq; batchSound(s); conv ? batchDone(s) : s.batch === 'pdf' ? pdfDone(s) : bDone(s); }
    if (s.app && $('appVer').textContent === '') $('appVer').textContent = 'v' + s.app.version + ' · ';
    const log = $('logWrap'), bottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 20;
    const logText = (s.log || []).join('\n');
    if (log.textContent !== logText) log.textContent = logText;   // иначе сбрасывается выделение текста в логе
    if (bottom) log.scrollTop = log.scrollHeight;
    updateButtons(); render(); bRender(); pdfRender(); mtRender();
  }
  // в простое опрашиваем реже, в свёрнутом окне ещё реже; после действий pollSoon() спрашивает сразу
  const active = snap.running || pending > 0 || !!(snap.dl && snap.dl.active);
  clearTimeout(pollTimer);   // если опросов шло два (pollSoon во время ответа), цепочка остаётся одна
  pollTimer = setTimeout(poll, active ? 700 : document.hidden ? 3000 : 1500);
}
let pollTimer = 0;
function pollSoon() { clearTimeout(pollTimer); pollTimer = setTimeout(poll, 50); }
document.addEventListener('visibilitychange', () => { if (!document.hidden) pollSoon(); });

