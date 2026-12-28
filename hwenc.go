package main

// Кодирование H.264 и H.265 видеокартой: NVENC (NVIDIA), Quick Sync (Intel), AMF (AMD).
// Список кодировщиков ffmpeg ничего не говорит о компьютере, поэтому каждый проверяется пробной кодировкой
// с теми же параметрами, что и настоящая. Не справилась видеокарта с файлом — convert повторит его на процессоре.

import (
	"context"
	"os"
	"os/exec"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Значения настройки «Кодирование видео» (StartReq.HW). Всё прочее, и пустое тоже, значит процессор.
const (
	hwAuto = "auto"
	hwGPU  = "gpu"
)

// hwEnc: проверенный кодировщик видеокарты; пустой Kind — видеокарта не умеет
type hwEnc struct {
	Kind  string // nvenc, qsv, amf
	plain bool   // карта постарше: без B-кадров и просмотра вперёд
}

// hwKinds: в каком порядке пробовать. Обычно видеокарта NVIDIA быстрее встроенной Intel или AMD в том же компьютере.
var hwKinds = []hwEnc{{Kind: "nvenc"}, {Kind: "nvenc", plain: true}, {Kind: "qsv"}, {Kind: "amf"}}

// Когда «Авто» берёт видеокарту: кадр больше 1080p или процессор до 4 ядер (8 потоков). Замеры на RTX 4080 SUPER
// против x264 medium: в 1080p на 16 ядрах выигрыш 1,3 раза, в 1440p 1,7, в 4K 2; на 4 ядрах 4–6 раз.
// Файл при том же качестве бывает тяжелее, поэтому без заметного выигрыша остаётся процессор.
const (
	hwAutoPixels  = 1920 * 1200
	hwAutoThreads = 8
)

// hwCQ: насколько шкала видеокарты сдвинута от CRF при равном VMAF (замеры на NVENC; у Intel и AMD не мерили)
var hwCQ = map[string]int{"libx264": 5, "libx265": 6}

// hwWants: просить ли видеокарту для этого файла. w и h — кадр результата.
func hwWants(f Format, req StartReq, w, h, threads int) bool {
	switch {
	case req.HW != hwAuto && req.HW != hwGPU:
		return false
	case !slices.Contains(f.Args, "{crf}") || hwCQ[f.codec()] == 0:
		return false
	case req.Format == "small" || req.TargetMB > 0: // тут важнее размер
		return false
	case strings.TrimSpace(req.Extra) != "": // свои аргументы написаны для x264 и x265
		return false
	case req.CRF < 1: // CRF 0 у x264 — без потерь
		return false
	}
	return req.HW == hwGPU || w*h > hwAutoPixels || threads <= hwAutoThreads
}

// hwFrame: размер кадра на выходе с учётом выбранной высоты
func hwFrame(si srcInfo, req StartReq) (w, h int) {
	w, h = si.w, si.h
	if v, err := strconv.Atoi(num(req.Height)); err == nil && v > 0 && h > 0 {
		w, h = w*v/h, v
	}
	return w, h
}

// hwPick: чем кодировать файл; ok == false — процессором
func hwPick(ffm string, f Format, req StartReq, si srcInfo) (e hwEnc, ok bool) {
	w, h := hwFrame(si, req)
	if !hwWants(f, req, w, h, runtime.NumCPU()) {
		return hwEnc{}, false
	}
	e = hwFind(ffm)[f.codec()]
	if e.Kind == "" || (req.HW == hwAuto && e.Kind != "nvenc") { // Intel и AMD не мерили: только по выбору
		return hwEnc{}, false
	}
	return e, true
}

// codecArgs: параметры видеокарты вместо «-c:v libx264 -preset … -crf … -pix_fmt yuv420p»
func (e hwEnc) codecArgs(codec, preset string, crf int) []string {
	name := map[string]string{"libx264": "h264_", "libx265": "hevc_"}[codec] + e.Kind
	q := strconv.Itoa(min(max(crf+hwCQ[codec], 1), 51))
	a := []string{"-c:v", name}
	fast := preset == "ultrafast" || preset == "veryfast"
	switch e.Kind {
	case "nvenc":
		p := "p4"
		if fast {
			p = "p2"
		} else if preset == "slow" {
			p = "p6"
		}
		a = append(a, "-preset", p, "-tune", "hq", "-rc", "vbr", "-cq", q, "-b:v", "0", "-spatial-aq", "1")
		if !e.plain {
			a = append(a, "-temporal-aq", "1", "-rc-lookahead", "20", "-bf", "3", "-b_ref_mode", "middle")
		}
		return append(a, "-pix_fmt", "yuv420p")
	case "qsv":
		p := "medium"
		if fast {
			p = "veryfast"
		} else if preset == "slow" {
			p = "slow"
		}
		a = append(a, "-preset", p, "-global_quality", q)
	case "amf":
		p := "balanced"
		if fast {
			p = "speed"
		} else if preset == "slow" {
			p = "quality"
		}
		a = append(a, "-quality", p, "-rc", "cqp", "-qp_i", q, "-qp_p", q)
		if codec == "libx264" {
			a = append(a, "-qp_b", q)
		}
	}
	return append(a, "-pix_fmt", "nv12")
}

// swap меняет в готовых аргументах ffmpeg (buildArgs) кодек процессора на видеокарту. Нет знакомого куска — как было.
func (e hwEnc) swap(args []string, crf int) []string {
	for i := 0; i+8 <= len(args); i++ {
		a := args[i : i+8]
		if a[0] == "-c:v" && hwCQ[a[1]] > 0 && a[2] == "-preset" && a[4] == "-crf" && a[6] == "-pix_fmt" {
			return slices.Concat(args[:i], e.codecArgs(a[1], a[3], crf), args[i+8:])
		}
	}
	return args
}

// ---------- пробная кодировка ----------

var hwFound struct {
	sync.Mutex
	key string
	enc map[string]hwEnc // libx264, libx265 → чем заменить
}

// hwFind: что умеет видеокарта. Проверка идёт один раз за запуск программы (и заново, если сменился ffmpeg):
// так новая видеокарта или драйвер замечаются сами.
func hwFind(ffm string) map[string]hwEnc {
	st, err := os.Stat(ffm)
	if err != nil {
		return nil
	}
	key := ffm + "|" + st.ModTime().String() + "|" + strconv.FormatInt(st.Size(), 10)
	hwFound.Lock()
	defer hwFound.Unlock()
	if hwFound.key != key {
		hwFound.key, hwFound.enc = key, map[string]hwEnc{}
		for codec := range hwCQ {
			for _, e := range hwKinds {
				if hwTry(ffm, codec, e) {
					hwFound.enc[codec] = e
					break
				}
			}
		}
	}
	return hwFound.enc
}

// hwTry: полсекунды тестовой картинки с настоящими параметрами
func hwTry(ffm, codec string, e hwEnc) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second) // зависший драйвер не держит очередь
	defer cancel()
	args := []string{"-v", "error", "-nostdin", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=0.5"}
	args = append(args, e.codecArgs(codec, "medium", 23)...)
	cmd := exec.CommandContext(ctx, ffm, append(args, "-f", "null", "-")...)
	hide(cmd)
	return cmd.Run() == nil
}

// HWEncInfo: что показать под настройкой
type HWEncInfo struct {
	Name string `json:"name"` // видеокарта; пусто — кодировать ей нельзя
	H264 bool   `json:"h264"`
	H265 bool   `json:"h265"`
	Auto bool   `json:"auto"` // «Авто» может её взять
}

func hwEncInfo(ffm string) HWEncInfo {
	enc := hwFind(ffm)
	a, b := enc["libx264"].Kind, enc["libx265"].Kind
	info := HWEncInfo{H264: a != "", H265: b != "", Auto: a == "nvenc" || b == "nvenc"}
	kind := a
	if kind == "" {
		kind = b
	}
	vendor := map[string]string{"nvenc": "nvidia", "qsv": "intel", "amf": "amd"}[kind]
	if vendor == "" {
		return info
	}
	info.Name = map[string]string{"nvidia": "NVIDIA", "intel": "Intel", "amd": "AMD"}[vendor]
	if gpu, _ := regGPU(); hwVendor(gpu) == vendor { // в компьютере бывает две видеокарты, название берём только своё
		info.Name = gpu
	}
	return info
}
