// ---------- инспектор монтажа: разделы с тумблером в заголовке, «↺» раздела, сегменты ----------
// Всё объявлено через var и function: mtTabs может позвать сюда раньше, чем выполнится этот файл.
var mtSecsOpen;   // что открыто: тот же объект, что пишется в konv9000.mtSecs (montage.js)
var mtResets;

// Раздел с тумблером: выключенный свёрнут и потускнел, включённый раскрыт (или как оставил пользователь).
function mtSecOn(sec, on) {
  const d = $('mtPanel').querySelector(`details[data-sec="${sec}"]`), was = d.classList.contains('mt-off');
  d.classList.toggle('mt-off', !on);
  d.querySelector('.mt-hsw input').checked = on;
  d.querySelector(':scope > div').classList.toggle('hide', !on);
  if (!on) d.open = false; else if (was) d.open = (mtSecsOpen || {})[sec] ?? true;
}

// сегменты вместо короткого списка: значение хранит скрытый select
function mtSegsShow() {
  for (const box of $('mtPanel').querySelectorAll('.mt-segs')) {
    const v = $(box.dataset.for).value;
    for (const b of box.children) { b.classList.toggle('on', b.dataset.v === v); b.setAttribute('aria-pressed', b.dataset.v === v); }
  }
}

// «↺» в заголовке: changed — есть что сбрасывать, run — сброс внутри одного шага отмены
function mtResetList() {
  const frame = () => mtFrameClips(), sound = () => mtSoundClips(), one = () => mtFrameOne();
  const keyed = (c, props) => props.some(p => kfOn(c, p));
  const unkey = (c, props) => { props.forEach(p => kfSet(c, p, [])); kfPosed.delete(c); };
  // движение держится на ключах этих свойств: сначала штатно снять анимацию и «Живое фото», что их трогают
  const unmove = (c, props) => {
    for (const side of ['i', 'o']) if (kfAProps(c.anim && c.anim[side]).some(p => props.includes(p))) kfAnimSet(c, side, null);
    if (c.live && LIVE_PROPS.some(p => props.includes(p))) liveSet(c, '');
  };
  const grade = (fields, props) => ({
    changed: () => frame().some(c => fields.some(f => c[f]) || keyed(c, props)),
    run: () => frame().forEach(c => { fields.forEach(f => delete c[f]); unkey(c, props); }),
  });
  const soundSec = (changed, run) => ({changed: () => sound().some(changed), run: () => sound().forEach(run)});
  const KEY_DEF = {key: '#00b140', keySim: .25, keyBlend: .08, keySpill: .5}, SH_DEF = {shA: .6, shX: .01, shY: .015, shB: .015, shC: '#000000'};
  const off = (c, def) => Object.keys(def).some(k => c[k] !== undefined && c[k] !== def[k]);
  const animSide = side => {
    const fade = side === 'i' ? 'fadeIn' : 'fadeOut';
    const letters = () => { const c = tkOne(); return side === 'i' && c && c.text && c.text.fx ? c : null; };
    const draw = () => { const c = tkOne(); return side === 'i' && c && c.shape && c.shape.on ? c : null; };
    return {
      changed: () => frame().some(c => (c.anim && c.anim[side]) || c[fade]) || !!letters() || !!draw(),
      run: () => {
        frame().forEach(c => { if (c.anim && c.anim[side]) kfAnimSet(c, side, null); delete c[fade]; });
        if (letters()) mtTextPatch({fx: undefined});
        const s = draw();
        if (s) { const x = {...s.shape}; delete x.on; s.shape = x; mtShapeRedraw(s); }
      },
    };
  };
  return {
    time: {
      changed: () => tkSelected().some(c => !tkPhoto(c) && (c.speed !== 1 || c.reverse)),
      run: () => tkTracks.forEach(tr => { tr.clips.forEach(c => { if (tkSel.has(c.id) && !tkPhoto(c)) { c.speed = 1; c.reverse = false; } }); tkPush(tr); }),
    },
    motion: {
      changed: () => {
        const c = one();
        if (!c) return false;
        const b = mvBox(c), f = mvFitBox(c), d = mvCanvasDims();
        return !!(Math.round((b.x + b.w / 2 - .5) * d.w) || Math.round((b.y + b.h / 2 - .5) * d.h) || mtRnd(b.w / f.w * 100, 1) !== 100 || c.rot || keyed(c, ['x', 'y', 'w', 'r']));
      },
      run: () => {
        const c = one();
        if (!c) return;
        unmove(c, ['x', 'y', 'w', 'r']);
        unkey(c, ['x', 'y', 'w', 'r']);
        ['x', 'y', 'w', 'h', 'rot'].forEach(k => delete c[k]);
      },
    },
    mix: {
      changed: () => frame().some(c => c.op !== undefined || c.blend || keyed(c, ['o'])),
      run: () => frame().forEach(c => { unmove(c, ['o']); unkey(c, ['o']); delete c.op; delete c.blend; }),
    },
    crop: {
      changed: () => { const c = one(); return !!c && (!!(c.cl || c.ct || c.cr || c.cb) || keyed(c, ['kl', 'kr', 'kt', 'kb'])); },
      run: () => { const c = one(); if (c) { unkey(c, ['kl', 'kr', 'kt', 'kb']); ['cl', 'ct', 'cr', 'cb'].forEach(k => delete c[k]); } },
    },
    light: grade(['cBri', 'cCon', 'cMid'], ['gb', 'gc', 'gm']),
    tone: grade(['cSat', 'cTemp', 'cTint'], ['gs', 'gt', 'gn']),
    lut: {changed: () => frame().some(c => c.lut), run: () => frame().forEach(c => { delete c.lut; delete c.lutA; })},
    key: {
      changed: () => frame().some(c => c.key && off(c, KEY_DEF)),
      run: () => frame().forEach(c => { if (c.key) Object.assign(c, KEY_DEF); }),
    },
    shadow: {
      changed: () => frame().some(c => (c.shA || keyed(c, ['sa'])) && (off(c, SH_DEF) || keyed(c, ['sa', 'sx', 'sy', 'sb']))),
      run: () => frame().forEach(c => { if (c.shA || keyed(c, ['sa'])) { unkey(c, ['sa', 'sx', 'sy', 'sb']); Object.assign(c, SH_DEF); } }),
    },
    live: {changed: () => liveClips().some(c => c.live), run: () => liveApply(liveClips(), '')},
    animin: animSide('i'),
    animout: animSide('o'),
    volume: soundSec(c => c.vol !== undefined || c.lvl !== undefined || keyed(c, ['v']), c => { delete c.vol; delete c.lvl; unkey(c, ['v']); }),
    noise: {changed: () => sound().some(c => c.dn), run: null},   // свой шаг отмены и повторный замер громкости (sfDenoise)
    afade: soundSec(c => c.fadeIn || c.fadeOut, c => { delete c.fadeIn; delete c.fadeOut; }),
  };
}
function mtResetSync() {
  mtResets = mtResets || mtResetList();
  for (const b of $('mtPanel').querySelectorAll('.mt-reset')) b.classList.toggle('hide', !mtResets[b.dataset.reset].changed());
}

// щелчки в заголовке: «↺», тумблер и название выключенного раздела не должны сворачивать раздел сами
$('mtPanel').addEventListener('click', e => {
  const sum = e.target.closest('summary');
  if (!sum) return;
  const b = e.target.closest('.mt-reset'), d = sum.parentElement;
  if (b) {
    e.preventDefault();
    const sec = b.dataset.reset;
    if (sec === 'noise') sfDenoise(0); else tkDo(mtResets[sec].run);
  } else if (d.classList.contains('mt-off') && !e.target.closest('.mt-hsw')) {   // название выключенного: включить
    e.preventDefault();
    sum.querySelector('.mt-hsw input').click();
  }
});
// включили тумблером — раздел раскрывается (раньше, чем обработчики самих тумблеров заполнят панель)
$('mtPanel').addEventListener('change', e => {
  const sw = e.target.closest('.mt-hsw'), sec = sw && sw.closest('details').dataset.sec;
  if (sec && e.target.checked && mtSecsOpen) mtSecsOpen[sec] = true;
}, true);
// Space на тумблере не должен доходить до заголовка: тот свернул бы раздел
$('mtPanel').addEventListener('keydown', e => { if (e.target.closest('.mt-hsw')) e.stopPropagation(); });
for (const box of $('mtPanel').querySelectorAll('.mt-segs')) box.onclick = e => {
  const b = e.target.closest('[data-v]'), sel = $(box.dataset.for);
  if (!b || sel.value === b.dataset.v) return;
  sel.value = b.dataset.v;
  sel.dispatchEvent(new Event('change', {bubbles: true}));
  mtSegsShow();
};

// новые тумблеры: у размытия и обводок «выключено» — это ноль
$('mtBlurOn').addEventListener('change', e => {
  const on = e.target.checked;
  tkDo(() => mtFrameClips().forEach(c => {
    if (on) { if (!c.blur && !kfOn(c, 'bl')) c.blur = .02; }
    else { delete c.blur; kfSet(c, 'bl', []); }
  }));
});
$('mtTextStrokeOn').addEventListener('change', e => mtTextDo({stroke: e.target.checked ? .08 : 0}));
$('mtShapeStrokeOn').addEventListener('change', e => mtShapeDo({sw: e.target.checked ? .005 : 0}));
