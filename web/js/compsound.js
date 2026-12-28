// ---------- звук композиции одним файлом ----------
// «Вырезать паузы», «Монтаж по тексту», «Тише под голос» и «Разделить на голос и музыку» читают файл клипа. У композиции файла нет,
// поэтому программа сводит её звук в FLAC (compcopy.go), и дальше инструмент работает с ним. Ноль файла — начало композиции,
// так что from, len, скорость и ключи клипа к нему подходят без пересчёта.
const cmSnds = new Map();   // id композиции → {sig, path}
// какой файл слушать у клипа; у композиции пусто, пока cmSndReady его не подготовил
const cmSndOf = c => c.comp ? (cmSnds.get(c.comp) || {}).path || '' : c.path;
const cmSndName = c => c.comp ? tkCompName({comp: c.comp}) : base(c.path);
// Подготовить звук всех композиций среди clips. say(процент) — как идут дела, live — нужен ли ещё ответ. false — уже не нужен; не вышло — исключение
async function cmSndReady(clips, say = () => {}, live = () => true) {
  for (const id of new Set(clips.filter(c => c.comp).map(c => c.comp))) {
    const sig = cpSig(id), name = tkCompName({comp: id});
    let r = await api('comp-copy', {do: 'make', sound: true, project: cpProject(id)});
    while (r.busy) {
      if (!live()) { api('comp-copy', {do: 'stop', key: r.key}); return false; }
      say(r.pct || 0);
      await new Promise(done => setTimeout(done, 200));
      r = await api('comp-copy', {key: r.key, sound: true});
    }
    if (!live()) return false;
    if (!r.path) throw new Error(name + ': ' + (r.error || t('cm.sndFail')));
    cmSnds.set(id, {sig, path: r.path});
  }
  return live();
}
