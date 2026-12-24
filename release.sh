#!/usr/bin/env bash
# Выпуск новой версии: release.cmd 2.1 (или bash release.sh 2.1 "- что нового" "- what's new")
# Меняет версию в update.go и winres.json, дописывает CHANGELOG.md и CHANGELOG.en.md, делает коммит, тег vX.Y и git push.
# Дальше GitHub Actions сам соберёт Konvertor.exe и выложит релиз — у коллег программа предложит обновиться.
set -euo pipefail
cd "$(dirname "$(cygpath -u "$0" 2>/dev/null || echo "$0")")"

die() { echo "Ошибка: $*" >&2; exit 1; }

cur=$(grep -oE 'appVersion *= *"[0-9]+(\.[0-9]+)+"' update.go | grep -oE '[0-9]+(\.[0-9]+)+')
ver=${1:-}
[ -n "$ver" ] || read -rp "Сейчас версия $cur. Новая версия (например 2.1): " ver
ver=${ver#[vV]}
[[ $ver =~ ^[0-9]+\.[0-9]+$ ]] || die "версия должна быть вида 2.1, а не «$ver»"
newest=$(printf '%s\n%s\n' "$cur" "$ver" | sort -V | tail -1)
[ "$ver" != "$cur" ] && [ "$newest" = "$ver" ] || die "новая версия $ver должна быть больше текущей $cur"
! git rev-parse -q --verify "refs/tags/v$ver" >/dev/null || die "тег v$ver уже есть"

# проверки до любых правок: на них раньше падала сборка на GitHub (gofmt, Linux, расхождение с origin)
export PATH="/c/Program Files/Go/bin:$PATH"
command -v go >/dev/null || die "go не найден в PATH"
git fetch -q || die "git fetch не удался"
git merge-base --is-ancestor origin/main HEAD || die "на GitHub есть коммиты, которых нет здесь: git rebase origin/main"
bad=$(gofmt -l .) && [ -z "$bad" ] || die "gofmt не прошёл (gofmt -w *.go): $bad"
GOOS=linux go vet . 2>&1 | grep -v -E 'unsafe.Pointer|^#' && die "go vet под Linux нашёл проблемы" || true
GOOS=linux go test -c -o /dev/null . || die "тесты не собираются под Linux"

# что нового на обоих языках: из аргументов или в Блокноте
ask_notes() {
  local tmp
  tmp=$(mktemp --suffix=.txt)
  printf -- '- ' >"$tmp"
  echo "Открываю Блокнот: напиши, что нового $1 (по пункту на строку), сохрани и закрой." >&2
  notepad.exe "$(cygpath -w "$tmp")"
  sed -e '1s/^\xEF\xBB\xBF//' -e 's/\r$//' "$tmp"
  rm -f "$tmp"
}
clean_notes() { printf '%s\n' "$1" | sed -e 's/[[:space:]]*$//' | sed -e '/./,$!d'; }

notes=${2:-}
notes_en=${3:-}
[ -z "$notes" ] || [ -n "$notes_en" ] || die 'нужен и английский текст: release.sh 2.1 "- пункт" "- item"'
[ -n "$notes" ] || notes=$(ask_notes 'по-русски')
[ -n "$notes_en" ] || notes_en=$(ask_notes 'по-английски')
notes=$(clean_notes "$notes")
notes_en=$(clean_notes "$notes_en")
empty() { [ -z "$1" ] || [ "$1" = "-" ]; }
if empty "$notes" && empty "$notes_en"; then
  notes='- Исправления и улучшения.'
  notes_en='- Bug fixes and improvements.'
elif empty "$notes" || empty "$notes_en"; then
  die 'что нового нужно написать на обоих языках'
fi

# если дальше что-то не пройдёт, вернуть эти файлы как были (незакоммиченные правки в них не теряются)
files=(update.go winres/winres.json CHANGELOG.md CHANGELOG.en.md)
backup=$(mktemp -d)
tar -cf "$backup/files.tar" "${files[@]}"
restore() {
  [ -n "${committed:-}" ] || { tar -xf "$backup/files.tar"; rm -f CHANGELOG.md.part CHANGELOG.en.md.part; echo "Версия и тексты релиза возвращены как были." >&2; }
  rm -rf "$backup"
}
trap restore EXIT

# версия в коде и в свойствах exe
re=${cur//./\\.}
sed -i -E "s/(appVersion *= *\")$re\"/\1$ver\"/" update.go
# числовая версия в свойствах exe всегда из четырёх частей: 2.1 -> 2.1.0.0
four() { local v=$1; while [ "$(tr -cd . <<<"$v" | wc -c)" -lt 3 ]; do v=$v.0; done; printf %s "$v"; }
cur4=$(four "$cur")
sed -i -e "s/\"${cur4//./\\.}\"/\"$(four "$ver")\"/g" -e "s/\"$re\"/\"$ver\"/g" winres/winres.json

# журналы: новый раздел над прошлыми
add_section() {
  local section
  printf -v section '## %s\n\n%s\n' "$ver" "$2"
  SEC=$section awk 'BEGIN { s = ENVIRON["SEC"] } !done && /^## / { print s; done = 1 } { print } END { if (!done) print "\n" s }' \
    "$1" >"$1.part"
  mv "$1.part" "$1"
}
add_section CHANGELOG.md "$notes"
add_section CHANGELOG.en.md "$notes_en"

# тесты после правок: часть из них проверяет версию и тексты релиза, на GitHub они идут именно так
go test ./... || die "go test не прошёл"

git add -A .
git commit -q -m "Версия $ver"
committed=1
git tag "v$ver"
git push
git push origin "v$ver"

remote=$(git remote get-url origin)
remote=${remote%.git}
echo
echo "Готово: версия $ver отправлена на GitHub."
echo "Сборка идёт тут (3-5 минут): $remote/actions"
echo "Потом релиз появится здесь:  $remote/releases"
