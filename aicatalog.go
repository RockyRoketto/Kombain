package main

// Каталог ИИ: что можно поставить (ai_catalog.json в репозитории, вшит в программу) и что уже стоит (catalog.json в папке ИИ).
// Каждый файл качается с проверкой размера и sha256 и встаёт на место только проверенным. Один файл может быть нужен
// нескольким моделям (общий текстовый энкодер, VAE): он качается один раз и удаляется, когда не нужен никому.
// Свои модели продвинутых пользователей опознаются по заголовку safetensors (safetensorsGuess).

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

//go:embed ai_catalog.json
var aiCatalogJSON []byte

// CatText: текст на двух языках
type CatText struct {
	RU string `json:"ru"`
	EN string `json:"en"`
}

func (t CatText) String() string {
	if currentLang() == langEN && t.EN != "" {
		return t.EN
	}
	return t.RU
}

// CatFile: один файл. Role говорит движку, чем этот файл служит (см. aiRoles).
type CatFile struct {
	Name   string `json:"name"`          // имя на диске
	Cat    string `json:"cat,omitempty"` // папка models\<cat>; у движков пусто
	Role   string `json:"role,omitempty"`
	URL    string `json:"url"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
	// Dir: у архива движка — папка внутри, из которой брать dll (в пакетах NuGet лежат сборки под все процессоры)
	Dir string `json:"dir,omitempty"`
	// Convert: «fp16» — модель ONNX после проверки переводится в половинную точность (onnxToFP16), исходник удаляется
	Convert string `json:"convert,omitempty"`
}

// diskName: имя файла на диске после перевода
func (f CatFile) diskName() string {
	if f.Convert == "" {
		return f.Name
	}
	return strings.TrimSuffix(f.Name, filepath.Ext(f.Name)) + "_" + f.Convert + filepath.Ext(f.Name)
}

// aiRoles: роль файла → поле ModelSet (aiModelSet). mmproj — проектор картинок у LLM.
var aiRoles = []string{"checkpoint", "diffusion", "vae", "clip_l", "clip_g", "t5xxl", "llm", "tae", "lora", "upscale", "mmproj", "bgremove", "controlnet", "separate"}

// GenDefaults: настройки, с которыми модель рисует лучше всего
type GenDefaults struct {
	Steps     int     `json:"steps"`
	CFG       float64 `json:"cfg"`
	Sampler   string  `json:"sampler,omitempty"`
	Scheduler string  `json:"scheduler,omitempty"`
	Width     int     `json:"width"` // родное разрешение
	Height    int     `json:"height"`
	Negative  string  `json:"negative,omitempty"`
}

type CatModel struct {
	ID         string       `json:"id"`
	Kind       string       `json:"kind"` // см. aiKinds
	Arch       string       `json:"arch"` // sd15, sdxl, flux, zimage, gemma3…: с чем совместимы LoRA и TAE
	Name       CatText      `json:"name"`
	Purpose    CatText      `json:"purpose"`
	License    CatText      `json:"license"` // простыми словами
	LicenseURL string       `json:"licenseUrl"`
	Commercial bool         `json:"commercial"` // можно ли продавать результат
	Preview    string       `json:"preview,omitempty"`
	VRAM       float64      `json:"vram"`           // ГБ видеопамяти, меньше которых не стоит и пробовать
	Good       float64      `json:"good,omitempty"` // ГБ видеопамяти для комфортной работы (нет — VRAM+2); от VRAM до Good значок «средне»
	Files      []CatFile    `json:"files"`
	Defaults   *GenDefaults `json:"defaults,omitempty"`
	Needs      []string     `json:"needs,omitempty"`  // id того, что ставится вместе (TAE для предпросмотра и т. п.)
	Badges     []string     `json:"badges,omitempty"` // метки в списке «Модели» (см. aiBadges), перевод gm.b.<метка>
}

// aiBadges: метки моделей. Начинаются с need — модель нужна для своей кнопки, без неё та не работает.
var aiBadges = []string{"default", "best", "quality", "fastest", "fast", "light", "heavy", "text", "art", "outpaint", "backup",
	"needHelper", "needRefs", "needBg", "needUpscale"}

var aiKinds = []string{"image", "lora", "tae", "upscale", "llm", "bgremove", "controlnet", "separate"}

// CatEngine: сборка движка под один вид видеокарт. Files — архивы zip, из них берутся exe и dll.
type CatEngine struct {
	ID     string    `json:"id"`
	Kind   string    `json:"kind"`   // sd, llm, ort (ONNX Runtime: удаление фона), audio (audio.cpp: голос и музыка)
	Flavor string    `json:"flavor"` // cuda, vulkan, cpu, directml
	Tag    string    `json:"tag"`    // версия сборки: другая — пора обновить
	Exe    string    `json:"exe"`    // главный exe, без него архив не годится
	Files  []CatFile `json:"files"`
}

type Catalog struct {
	Version int         `json:"version"`
	Engines []CatEngine `json:"engines"`
	Models  []CatModel  `json:"models"`
}

func (c Catalog) model(id string) (CatModel, bool) {
	for _, m := range c.Models {
		if m.ID == id {
			return m, true
		}
	}
	return CatModel{}, false
}

// aiCatalog: каталог, вшитый в программу
func aiCatalog() (Catalog, error) { return parseCatalog(aiCatalogJSON) }

var (
	reSHA256 = regexp.MustCompile(`^[0-9a-f]{64}$`)
	reID     = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]*$`)
)

func parseCatalog(b []byte) (Catalog, error) {
	var c Catalog
	if err := json.Unmarshal(b, &c); err != nil {
		return c, err
	}
	return c, c.validate()
}

// validate ловит ошибки в каталоге до того, как они дойдут до пользователя: проверяется в тестах
func (c Catalog) validate() error {
	if c.Version != 1 {
		return fmt.Errorf("catalog version %d", c.Version)
	}
	ids := map[string]bool{}
	for _, e := range c.Engines {
		if !reID.MatchString(e.ID) || ids[e.ID] {
			return fmt.Errorf("engine id %q", e.ID)
		}
		ids[e.ID] = true
		if !slices.Contains([]string{"sd", "llm", "ort", "audio"}, e.Kind) || !slices.Contains([]string{"cuda", "vulkan", "cpu", "directml"}, e.Flavor) || e.Tag == "" || e.Exe == "" || len(e.Files) == 0 {
			return fmt.Errorf("engine %s: kind, flavor, tag, exe or files", e.ID)
		}
		for _, f := range e.Files {
			if err := f.check(false); err != nil {
				return fmt.Errorf("engine %s: %w", e.ID, err)
			}
		}
	}
	for _, m := range c.Models {
		if !reID.MatchString(m.ID) || ids[m.ID] {
			return fmt.Errorf("model id %q", m.ID)
		}
		ids[m.ID] = true
		if !slices.Contains(aiKinds, m.Kind) || m.Arch == "" || m.Name.RU == "" || m.Name.EN == "" || m.License.RU == "" || m.License.EN == "" || len(m.Files) == 0 {
			return fmt.Errorf("model %s: kind, arch, name, license or files", m.ID)
		}
		for _, b := range m.Badges {
			if !slices.Contains(aiBadges, b) {
				return fmt.Errorf("model %s: badge %q", m.ID, b)
			}
		}
		for _, f := range m.Files {
			if err := f.check(true); err != nil {
				return fmt.Errorf("model %s: %w", m.ID, err)
			}
		}
		if m.Kind == "image" && !slices.ContainsFunc(m.Files, func(f CatFile) bool { return f.Role == "checkpoint" || f.Role == "diffusion" }) {
			return fmt.Errorf("model %s: no checkpoint or diffusion file", m.ID)
		}
	}
	for _, m := range c.Models {
		for _, n := range m.Needs {
			if _, ok := c.model(n); !ok || n == m.ID {
				return fmt.Errorf("model %s needs unknown %q", m.ID, n)
			}
		}
	}
	return nil
}

func (f CatFile) check(model bool) error {
	if f.Name == "" || f.Name != filepath.Base(f.Name) || f.Name != path.Base(f.Name) || strings.HasPrefix(f.Name, ".") {
		return fmt.Errorf("file name %q", f.Name)
	}
	if u, err := url.Parse(f.URL); err != nil || u.Scheme != "https" || u.Host == "" {
		return fmt.Errorf("file %s: url must be https", f.Name)
	}
	if f.Size <= 0 || !reSHA256.MatchString(f.SHA256) {
		return fmt.Errorf("file %s: size or sha256", f.Name)
	}
	if model && (!slices.Contains(aiModelCats, f.Cat) || !slices.Contains(aiRoles, f.Role)) {
		return fmt.Errorf("file %s: cat %q or role %q", f.Name, f.Cat, f.Role)
	}
	if f.Convert != "" && (!model || f.Convert != "fp16" || !strings.EqualFold(filepath.Ext(f.Name), ".onnx")) {
		return fmt.Errorf("file %s: convert %q", f.Name, f.Convert)
	}
	if f.Dir != "" && (model || strings.Contains(f.Dir, "..") || !strings.HasSuffix(f.Dir, "/")) {
		return fmt.Errorf("file %s: dir %q", f.Name, f.Dir)
	}
	return nil
}

// ---- установленное ----

// InstFile: путь внутри models\ через «/»
type InstFile struct {
	Path   string `json:"path"`
	Role   string `json:"role"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256,omitempty"` // у своих моделей не считаем: это минуты на большом файле
}

type InstModel struct {
	ID       string       `json:"id"`
	Kind     string       `json:"kind"`
	Arch     string       `json:"arch"`
	Name     string       `json:"name,omitempty"` // только у своих; у моделей каталога имя берётся из каталога на нужном языке
	Source   string       `json:"source"`         // catalog, user
	Files    []InstFile   `json:"files"`
	Defaults *GenDefaults `json:"defaults,omitempty"`
	Added    time.Time    `json:"added"`
}

type InstEngine struct {
	Kind   string `json:"kind"`
	Flavor string `json:"flavor"`
	Tag    string `json:"tag"`
}

type Installed struct {
	Version int          `json:"version"`
	Models  []InstModel  `json:"models"`
	Engines []InstEngine `json:"engines"`
}

func (in Installed) model(id string) (InstModel, bool) {
	for _, m := range in.Models {
		if m.ID == id {
			return m, true
		}
	}
	return InstModel{}, false
}

// usedBy: сколько установленных моделей (кроме skip) держат файл
func (in Installed) usedBy(p, skip string) int {
	n := 0
	for _, m := range in.Models {
		if m.ID != skip && slices.ContainsFunc(m.Files, func(f InstFile) bool { return f.Path == p }) {
			n++
		}
	}
	return n
}

var instMu sync.Mutex // чтение, правка и запись catalog.json — одним куском

func aiLoadInstalled() Installed {
	in := Installed{Version: 1}
	if b, err := os.ReadFile(aiCatalogPath()); err == nil {
		json.Unmarshal(b, &in)
	}
	in.Version = 1
	return in
}

func aiSaveInstalled(in Installed) error {
	b, err := json.MarshalIndent(in, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(aiCatalogPath(), b)
}

// aiUpdateInstalled: прочитать, поправить, записать, не пуская других между этими шагами
func aiUpdateInstalled(fn func(*Installed) error) error {
	instMu.Lock()
	defer instMu.Unlock()
	in := aiLoadInstalled()
	if err := fn(&in); err != nil {
		return err
	}
	return aiSaveInstalled(in)
}

// aiFetch качает файл каталога, сверяет размер и сумму и только потом ставит на место
func aiFetch(ctx context.Context, f CatFile, dst string, progress func(done int64)) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	part := dst + ".part"
	h := sha256.New()
	n, err := downloadResume(ctx, f.URL, part, f.Size, f.Size+1, h, func(pct float64) { progress(int64(pct / 100 * float64(f.Size))) })
	if err != nil {
		return err
	}
	if n != f.Size || hex.EncodeToString(h.Sum(nil)) != f.SHA256 {
		os.Remove(part)
		return errT("ai.badFile", f.Name)
	}
	return replaceFile(ctx, part, dst) // антивирус мог ещё держать только что скачанный файл
}

// aiPlan: модель и всё, что ей нужно, в порядке установки (сначала зависимости). Уже стоящее не входит.
func aiPlan(c Catalog, in Installed, id string) ([]CatModel, error) {
	var out []CatModel
	seen := map[string]bool{}
	var add func(id string) error
	add = func(id string) error {
		if seen[id] {
			return nil
		}
		seen[id] = true
		m, ok := c.model(id)
		if !ok {
			return errT("ai.unknownModel", id)
		}
		for _, n := range m.Needs {
			if err := add(n); err != nil {
				return err
			}
		}
		if _, ok := in.model(id); !ok {
			out = append(out, m)
		}
		return nil
	}
	return out, add(id)
}

// aiPlanFiles: файлы плана, которых нет ни у одной установленной модели, каждый по разу (ключ — путь в models)
func aiPlanFiles(plan []CatModel, in Installed) map[string]CatFile {
	out := map[string]CatFile{}
	for _, m := range plan {
		for _, f := range m.Files {
			if p := f.Cat + "/" + f.diskName(); in.usedBy(p, "") == 0 {
				out[p] = f
			}
		}
	}
	return out
}

// aiPlanSize: объём файлов, которые ставит план. Общий с уже установленной моделью в него не входит; уже лежащий
// на диске после оборванной установки входит и засчитывается в прогресс как скачанный.
func aiPlanSize(plan []CatModel, in Installed) int64 {
	var total int64
	for _, f := range aiPlanFiles(plan, in) {
		total += f.Size
	}
	return total
}

// aiPartLeft: сколько уже лежит в недокачанном .part файла f (докачка продолжит с этого места)
func aiPartLeft(f CatFile, dst string) int64 {
	if st, err := os.Stat(dst + ".part"); err == nil && st.Size() < f.Size {
		return st.Size()
	}
	return 0
}

// aiPlanNeed: сколько места на диске ещё понадобится под модели плана: размер минус уже скачанное и докачанное.
// Спрашивается раз в секунду, поэтому готовый файл узнаётся по размеру, без суммы.
func aiPlanNeed(plan []CatModel, in Installed) int64 {
	var total int64
	for p, f := range aiPlanFiles(plan, in) {
		if f.Convert != "" && fileExists(filepath.Join(aiModelsDir(), filepath.FromSlash(p))) {
			continue
		}
		src := filepath.Join(aiModelsDir(), f.Cat, f.Name)
		if st, err := os.Stat(src); err == nil && st.Size() == f.Size {
			continue
		}
		total += f.Size - aiPartLeft(f, src)
	}
	return total
}

// aiEngineNeed: место под установку движка. Архив и распакованное лежат рядом, пока архив не удалён,
// поэтому к докачиваемому добавляем распаковку (примерно размер архивов).
func aiEngineNeed(e CatEngine) int64 {
	var total, left int64
	dl := aiEngineDir(e.Kind) + ".dl"
	for _, f := range e.Files {
		total += f.Size
		left += aiPartLeft(f, filepath.Join(dl, f.Name))
	}
	return total - left + total
}

// aiInstallModel ставит модель из каталога вместе с зависимостями. progress получает скачанное и всего, в байтах.
func aiInstallModel(ctx context.Context, c Catalog, id string, progress func(done, total int64)) error {
	instMu.Lock()
	in := aiLoadInstalled()
	instMu.Unlock()
	plan, err := aiPlan(c, in, id)
	if err != nil {
		return err
	}
	total := aiPlanSize(plan, in)
	count := aiPlanFiles(plan, in) // что ещё не засчитано в done
	var done int64
	// fetch качает файл, если на диске ещё нет целого (прошлую установку поставили на паузу или она оборвалась)
	fetch := func(rel string, f CatFile, dst string) error {
		have, err := aiHaveFile(ctx, rel, f, dst)
		if err != nil || have {
			return err
		}
		base := done
		return aiFetch(ctx, f, dst, func(d int64) { progress(base+d, total) })
	}
	for _, m := range plan {
		inst := InstModel{ID: m.ID, Kind: m.Kind, Arch: m.Arch, Source: "catalog", Defaults: m.Defaults, Added: time.Now()}
		for _, f := range m.Files {
			rel := f.Cat + "/" + f.Name
			dst := filepath.Join(aiModelsDir(), filepath.FromSlash(rel))
			key := f.Cat + "/" + f.diskName()
			got := InstFile{Path: rel, Role: f.Role, Size: f.Size, SHA256: f.SHA256}
			if f.Convert != "" {
				cdst := filepath.Join(aiModelsDir(), filepath.FromSlash(key))
				// готовый перевод пишется атомарно, поэтому если он есть, то целый (прошлая установка оборвалась после него)
				if !fileExists(cdst) {
					if err := fetch(rel, f, dst); err != nil {
						return err
					}
					if err := aiConvert(dst, cdst, f.Convert); err != nil {
						return err
					}
				}
				os.Remove(dst)
				st, err := os.Stat(cdst)
				if err != nil {
					return err
				}
				got = InstFile{Path: key, Role: f.Role, Size: st.Size()}
			} else if err := fetch(rel, f, dst); err != nil {
				return err
			}
			if c, ok := count[key]; ok {
				delete(count, key)
				done += c.Size
				progress(done, total)
			}
			inst.Files = append(inst.Files, got)
		}
		// модель записывается целиком, когда все её файлы на месте: недокачанная не считается установленной
		if err := aiUpdateInstalled(func(in *Installed) error {
			in.Models = slices.DeleteFunc(in.Models, func(x InstModel) bool { return x.ID == inst.ID })
			in.Models = append(in.Models, inst)
			return nil
		}); err != nil {
			return err
		}
	}
	progress(total, total)
	return nil
}

// aiConvert переводит проверенный файл src в dst (пока только fp16 для ONNX)
func aiConvert(src, dst, how string) error {
	if how != "fp16" {
		return fmt.Errorf("convert %q", how)
	}
	b, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	out, err := onnxToFP16(b)
	b = nil
	if err != nil {
		return err
	}
	return writeFileAtomic(dst, out)
}

// aiHaveFile: на диске уже лежит целый файл f. Записанному у установленной модели верим, остальное сверяем по сумме
// (гигабайты, поэтому только при установке и с отменой через ctx). Испорченный ничей файл убирается сразу.
func aiHaveFile(ctx context.Context, rel string, f CatFile, dst string) (bool, error) {
	st, err := os.Stat(dst)
	if err != nil || st.Size() != f.Size {
		return false, nil
	}
	in := aiLoadInstalled()
	for _, m := range in.Models {
		for _, x := range m.Files {
			if x.Path == rel && x.SHA256 == f.SHA256 {
				return true, nil
			}
		}
	}
	file, err := os.Open(dst)
	if err != nil {
		return false, err
	}
	h := sha256.New()
	_, err = io.CopyBuffer(h, ctxReader{ctx, file}, make([]byte, 1<<20))
	file.Close()
	if err != nil {
		return false, err
	}
	if hex.EncodeToString(h.Sum(nil)) == f.SHA256 {
		return true, nil
	}
	if in.usedBy(rel, "") == 0 {
		os.Remove(dst)
	}
	return false, nil
}

// ctxReader прерывает долгое чтение по отмене
type ctxReader struct {
	ctx context.Context
	r   io.Reader
}

func (c ctxReader) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	return c.r.Read(p)
}

// aiRemoveModel удаляет модель и те её файлы, которые больше никому не нужны
func aiRemoveModel(id string) error {
	return aiUpdateInstalled(func(in *Installed) error {
		m, ok := in.model(id)
		if !ok {
			return nil
		}
		for _, f := range m.Files {
			if in.usedBy(f.Path, id) == 0 {
				if err := os.Remove(filepath.Join(aiModelsDir(), filepath.FromSlash(f.Path))); err != nil && !errors.Is(err, os.ErrNotExist) {
					return err
				}
			}
		}
		in.Models = slices.DeleteFunc(in.Models, func(x InstModel) bool { return x.ID == id })
		return nil
	})
}

// aiModelSet: из установленной модели картинок — набор файлов для движка. TAE для предпросмотра берётся любой установленный той же архитектуры.
func aiModelSet(in Installed, id string, lowVRAM bool) (ModelSet, error) {
	m, ok := in.model(id)
	if !ok || m.Kind != "image" {
		return ModelSet{}, errT("ai.unknownModel", id)
	}
	abs := func(p string) string { return filepath.Join(aiModelsDir(), filepath.FromSlash(p)) }
	set := ModelSet{LowVRAM: lowVRAM}
	for _, f := range m.Files {
		p := abs(f.Path)
		switch f.Role {
		case "checkpoint":
			set.Checkpoint = p
		case "diffusion":
			set.Diffusion = p
		case "vae":
			set.VAE = p
		case "clip_l":
			set.ClipL = p
		case "clip_g":
			set.ClipG = p
		case "t5xxl":
			set.T5XXL = p
		case "llm":
			set.LLM = p
		case "tae":
			set.TAE = p
		}
	}
	if set.TAE == "" {
		for _, t := range in.Models {
			if t.Kind == "tae" && t.Arch == m.Arch && len(t.Files) > 0 {
				set.TAE = abs(t.Files[0].Path)
				break
			}
		}
	}
	for _, p := range []string{set.Checkpoint, set.Diffusion, set.VAE, set.ClipL, set.ClipG, set.T5XXL, set.LLM, set.TAE} {
		if p != "" && !fileExists(p) {
			return ModelSet{}, errT("ai.missingFile", filepath.Base(p))
		}
	}
	if set.empty() {
		return ModelSet{}, errT("ai.unknownModel", id)
	}
	return set, nil
}

// ---- движки ----

type engineVersion struct {
	Tag    string `json:"tag"`
	Flavor string `json:"flavor"`
}

// aiEngineReady: движок стоит и это нужная сборка
func aiEngineReady(e CatEngine) bool {
	dir := aiEngineDir(e.Kind)
	b, err := os.ReadFile(filepath.Join(dir, "version.json"))
	if err != nil {
		return false
	}
	var v engineVersion
	json.Unmarshal(b, &v)
	return v.Tag == e.Tag && v.Flavor == e.Flavor && fileExists(filepath.Join(dir, e.Exe))
}

// aiInstallEngine качает архивы сборки и подменяет папку движка целиком. Движок перед этим нужно остановить:
// запущенный exe Windows не даст убрать.
func aiInstallEngine(ctx context.Context, e CatEngine, progress func(done, total int64)) error {
	dir := aiEngineDir(e.Kind)
	fresh, old := dir+".new", dir+".old"
	os.RemoveAll(fresh)
	os.RemoveAll(old)
	if err := os.MkdirAll(fresh, 0o755); err != nil {
		return err
	}
	// архивы лежат в отдельной папке: при обрыве недокачанное остаётся, и следующая установка продолжит с этого места
	dl := dir + ".dl"
	if err := os.MkdirAll(dl, 0o755); err != nil {
		return err
	}
	var total, done int64
	for _, f := range e.Files {
		total += f.Size
	}
	for _, f := range e.Files {
		archive := filepath.Join(dl, f.Name)
		base := done
		if err := aiFetch(ctx, f, archive, func(d int64) { progress(base+d, total) }); err != nil {
			os.RemoveAll(fresh)
			return err
		}
		done += f.Size
		err := aiUnpack(archive, fresh, f.Dir)
		os.Remove(archive)
		if err != nil {
			os.RemoveAll(fresh)
			os.RemoveAll(dl)
			return err
		}
	}
	os.RemoveAll(dl)
	if !fileExists(filepath.Join(fresh, e.Exe)) {
		os.RemoveAll(fresh)
		return errT("ai.badFile", e.Exe)
	}
	b, _ := json.Marshal(engineVersion{Tag: e.Tag, Flavor: e.Flavor})
	if err := os.WriteFile(filepath.Join(fresh, "version.json"), b, 0o644); err != nil {
		os.RemoveAll(fresh)
		return err
	}
	if dirExists(dir) {
		if err := os.Rename(dir, old); err != nil {
			os.RemoveAll(fresh)
			return errT("ai.engineBusy")
		}
	}
	if err := os.Rename(fresh, dir); err != nil {
		os.Rename(old, dir)
		return err
	}
	os.RemoveAll(old)
	progress(total, total)
	return aiUpdateInstalled(func(in *Installed) error {
		in.Engines = slices.DeleteFunc(in.Engines, func(x InstEngine) bool { return x.Kind == e.Kind })
		in.Engines = append(in.Engines, InstEngine{Kind: e.Kind, Flavor: e.Flavor, Tag: e.Tag})
		return nil
	})
}

// aiUnpack достаёт из архива exe и dll прямо в dir. Папки внутри архива не учитываются, поэтому выйти за dir нельзя.
// sub — брать только из этой папки архива (пусто — отовсюду); отладочные сборки (*.Debug.dll) не нужны.
func aiUnpack(archive, dir, sub string) error {
	zr, err := zip.OpenReader(archive)
	if err != nil {
		return err
	}
	defer zr.Close()
	for _, f := range zr.File {
		full := strings.ReplaceAll(f.Name, `\`, "/")
		if sub != "" && !strings.HasPrefix(strings.ToLower(full), strings.ToLower(sub)) {
			continue
		}
		name := filepath.Base(filepath.FromSlash(full))
		low := strings.ToLower(name)
		if f.FileInfo().IsDir() || !strings.HasSuffix(low, ".exe") && !strings.HasSuffix(low, ".dll") || strings.HasSuffix(low, ".debug.dll") {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		w, err := os.Create(filepath.Join(dir, name))
		if err == nil {
			_, err = io.Copy(w, rc)
			if e := w.Close(); err == nil {
				err = e
			}
		}
		rc.Close()
		if err != nil {
			return err
		}
	}
	return nil
}

// ---- свои модели: заголовок safetensors ----

// safetensorsHeader читает заголовок: 8 байт длины, дальше JSON с именами тензоров и __metadata__.
// Сами веса не читаются, поэтому это мгновенно даже для файла в 7 ГБ.
func safetensorsHeader(p string) (map[string]json.RawMessage, error) {
	f, err := os.Open(p)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var n uint64
	if err := binary.Read(f, binary.LittleEndian, &n); err != nil {
		return nil, errT("ai.notSafetensors")
	}
	if n < 2 || n > 100<<20 {
		return nil, errT("ai.notSafetensors")
	}
	b := make([]byte, n)
	if _, err := io.ReadFull(f, b); err != nil {
		return nil, errT("ai.notSafetensors")
	}
	var h map[string]json.RawMessage
	if err := json.Unmarshal(b, &h); err != nil {
		return nil, errT("ai.notSafetensors")
	}
	return h, nil
}

// safetensorsGuess: что это за файл по именам тензоров. Пусто — не узнали, тогда спросить пользователя.
// Признаки: SDXL — второй текстовый энкодер conditioner.embedders.1, SD 1.5 — cond_stage_model, FLUX — double_blocks,
// Z-Image — cap_embedder (не проверено на настоящем файле). LoRA — ключи lora_*, VAE — только encoder/decoder.
func safetensorsGuess(h map[string]json.RawMessage) (kind, arch string) {
	has := func(sub string) bool {
		for k := range h {
			if strings.Contains(k, sub) {
				return true
			}
		}
		return false
	}
	switch {
	case has("lora_down") || has("lora_up") || has(".lora_A.") || has(".lora_B.") || has("lora_unet_") || has("lora_te"):
		switch {
		case has("lora_te2_") || has("lora_unet_input_blocks_4_1_transformer_blocks_1") || has("lora_unet_down_blocks_2_attentions_0_transformer_blocks_1"):
			return "lora", "sdxl"
		case has("double_blocks") || has("single_blocks") || has("single_transformer_blocks"):
			return "lora", "flux"
		}
		return "lora", "sd15"
	case has("conditioner.embedders.1."):
		return "image", "sdxl"
	case has("cond_stage_model."):
		return "image", "sd15"
	case has("double_blocks.") || has("double_stream_modulation"):
		return "image", "flux"
	case has("cap_embedder."):
		return "image", "zimage"
	case has("decoder.layers.") && !has("decoder.up."): // TAESD: маленький декодер из простых слоёв
		return "tae", ""
	case has("decoder.conv_in.") && has("encoder.conv_in.") && !has("model.diffusion_model."):
		return "vae", ""
	}
	return "", ""
}
