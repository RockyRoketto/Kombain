package main

import (
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// lutText: текст .cube с кубом n по формуле
func lutText(n int, head string, f func(r, g, b float64) [3]float64) string {
	var b strings.Builder
	fmt.Fprintf(&b, "TITLE \"проверка\"\r\n# комментарий\r\nLUT_3D_SIZE %d\r\n%s", n, head)
	for z := range n {
		for y := range n {
			for x := range n {
				c := f(float64(x)/float64(n-1), float64(y)/float64(n-1), float64(z)/float64(n-1))
				fmt.Fprintf(&b, "%.6f %.6f %.6f\r\n", c[0], c[1], c[2])
			}
		}
	}
	return b.String()
}

func lutLook(r, g, b float64) [3]float64 {
	return [3]float64{math.Pow(r, 1.4), 0.8*g + 0.2*r*b, 0.7*math.Sqrt(b) + 0.3*(1-r)*g}
}

func TestLutParse(t *testing.T) {
	near := func(name string, l *colorLUT, in, want [3]float64) {
		t.Helper()
		got := lutAt(l.data, l.n, in)
		for i := range got {
			if math.Abs(got[i]-want[i]) > 0.002 {
				t.Errorf("%s: %v → %v, ждали %v", name, in, got, want)
				return
			}
		}
	}
	id := func(r, g, b float64) [3]float64 { return [3]float64{r, g, b} }
	l, ok := lutParse([]byte("\xef\xbb\xbf" + lutText(5, "", id)))
	if !ok || l.n != 5 {
		t.Fatal("обычный куб не прочитан")
	}
	for _, c := range [][3]float64{{0, 0, 0}, {1, 1, 1}, {0.1, 0.6, 0.9}, {0.9, 0.3, 0.31}, {0.5, 0.5, 0.2}} {
		near("тождественный", l, c, c)
	}
	// свои пределы входа: 0…2, значит 0,5 на входе это четверть таблицы
	if l, ok = lutParse([]byte(lutText(5, "DOMAIN_MIN 0 0 0\nDOMAIN_MAX 2 2 2\n", id))); !ok {
		t.Fatal("куб с пределами не прочитан")
	}
	near("пределы", l, [3]float64{0.5, 1, 0}, [3]float64{0.25, 0.5, 0})
	// одномерная таблица: негатив
	if l, ok = lutParse([]byte("LUT_1D_SIZE 2\n1 1 1\n0 0 0\n")); !ok {
		t.Fatal("одномерная таблица не прочитана")
	}
	near("одномерная", l, [3]float64{0.2, 0.5, 1}, [3]float64{0.8, 0.5, 0})
	// кривая на входе и куб подряд
	both := "LUT_1D_SIZE 2\nLUT_1D_INPUT_RANGE 0 1\nLUT_3D_SIZE 2\nLUT_3D_INPUT_RANGE 0 1\n1 1 1\n0 0 0\n" +
		"0 0 0\n.5 0 0\n0 .5 0\n.5 .5 0\n0 0 .5\n.5 0 .5\n0 .5 .5\n.5 .5 .5\n"
	if l, ok = lutParse([]byte(both)); !ok {
		t.Fatal("кривая с кубом не прочитана")
	}
	near("кривая и куб", l, [3]float64{0.2, 0.5, 1}, [3]float64{0.4, 0.25, 0})

	for name, s := range map[string]string{
		"пусто": "", "не таблица": "привет", "без размера": "0 0 0\n1 1 1\n", "не хватает строк": "LUT_3D_SIZE 2\n0 0 0\n",
		"NaN": "LUT_1D_SIZE 2\n0 0 0\n1 NaN 1\n", "огромный": "LUT_3D_SIZE 4000\n0 0 0\n", "пределы наоборот": "LUT_1D_SIZE 2\nDOMAIN_MIN 1 1 1\nDOMAIN_MAX 0 0 0\n0 0 0\n1 1 1\n",
	} {
		if _, ok := lutParse([]byte(s)); ok {
			t.Errorf("%s: такой файл не должен читаться", name)
		}
	}
}

// LUT в ролике: после ползунков, с силой, в 8 и 10 битах и вместе с удалением фона
func TestTimelineLut(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	dir := filepath.Join(t.TempDir(), "мои [LUT], 'тест'")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	cube := filepath.Join(dir, "вид.cube")
	if err := os.WriteFile(cube, []byte(lutText(17, "", lutLook)), 0o644); err != nil {
		t.Fatal(err)
	}
	src := m.color("src.mp4", "0x806040", 320, 240, 30, 1, 0)
	orig := m.rgbOf(src)
	look := func(c [3]float64, a float64) [3]float64 {
		v := lutLook(c[0]/255, c[1]/255, c[2]/255)
		for i := range v {
			v[i] = c[i] + a*(v[i]*255-c[i])
		}
		return v
	}
	amount := func(v float64) *float64 { return &v }
	keys := &Keys{GB: []Key{{S: 0, V: 0.2}, {S: 0.9, V: 0.2}}}
	for _, x := range []struct {
		name string
		c    Clip
		want [3]float64
	}{
		{"целиком", Clip{}, look(orig, 1)},
		{"половина", Clip{LutA: amount(0.5)}, look(orig, 0.5)},
		{"выключен", Clip{LutA: amount(0)}, orig},
		{"после ползунков", Clip{ColBri: 0.3, ColSat: -0.5}, look(gradeCalc(orig, Clip{ColBri: 0.3, ColSat: -0.5}), 1)},
		{"с ключами яркости", Clip{Keys: keys}, look(gradeCalc(orig, Clip{ColBri: 0.2}), 1)},
	} {
		x.c.Path, x.c.Lut = src, cube
		got := m.rgbOf(m.render(tracks([]Clip{x.c}), "mp4"))
		for i := range got {
			if math.Abs(got[i]-x.want[i]) > 5 {
				t.Errorf("%s: получилось %v, по формулам %v", x.name, got, x.want)
				break
			}
		}
	}
	deep := m.make("deep.mov", "-f", "lavfi", "-i", "color=c=0x806040:s=320x240:r=30:d=1", "-c:v", "prores_ks", "-profile:v", "3", "-pix_fmt", "yuv422p10le")
	got, want := m.rgbOf(m.render(tracks([]Clip{{Path: deep, Lut: cube}}), "prores422")), look(m.rgbOf(deep), 1)
	for i := range got {
		if math.Abs(got[i]-want[i]) > 5 {
			t.Errorf("10 бит: получилось %v, по формулам %v", got, want)
			break
		}
	}
	under := m.color("under.mp4", "white", 320, 240, 30, 1, 0)
	green := m.color("green.mp4", "0x00ff00", 320, 240, 30, 1, 0)
	key := Clip{Path: green, KeyColor: "#00ff00", KeySim: 0.2, KeyBlend: 0.05, Lut: cube}
	if got := m.lumaAt(m.render(tracks([]Clip{{Path: under}}, []Clip{key}), "mp4"), 0.5, 0.5, 0.5); got < 200 {
		t.Errorf("LUT не должен мешать удалению фона: яркость %d", got)
	}
}

// lutBake против ffmpeg по точкам: то же, что даёт lutAt с силой и округлением, как в просмотре
func TestLutBakePixels(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	cube := filepath.Join(t.TempDir(), "a.cube")
	if err := os.WriteFile(cube, []byte(lutText(17, "", lutLook)), 0o644); err != nil {
		t.Fatal(err)
	}
	l, err := lutLoad(cube)
	if err != nil {
		t.Fatal(err)
	}
	name, err := lutBake(cube, 0.6, false)
	if err != nil {
		t.Fatal(err)
	}
	if again, _ := lutBake(cube, 0.6, false); again != name {
		t.Errorf("одинаковая таблица должна дать один файл: %s и %s", name, again)
	}
	const side = 64
	in := make([]byte, 0, side*side*3)
	for i := range side * side {
		in = append(in, byte(i*37), byte(i*101>>3), byte(i*211>>5))
	}
	raw := filepath.Join(t.TempDir(), "in.rgb")
	if err := os.WriteFile(raw, in, 0o644); err != nil {
		t.Fatal(err)
	}
	out, err := exec.Command(m.ffm, "-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "64x64", "-i", raw,
		"-vf", "format=rgba,lut3d=file="+subsFilterPath(name)+":interp=tetrahedral", "-f", "rawvideo", "-pix_fmt", "rgb24", "-").Output()
	if err != nil || len(out) != len(in) {
		t.Fatalf("ffmpeg: %v, байт %d", err, len(out))
	}
	off := 0
	for i := 0; i < len(in); i += 3 {
		c := [3]float64{float64(in[i]) / 255, float64(in[i+1]) / 255, float64(in[i+2]) / 255}
		v := lutAt(l.data, l.n, c)
		for ch := range v {
			want := math.Round(min(max(c[ch]+0.6*(v[ch]-c[ch]), 0), 1) * 255)
			if d := math.Abs(want - float64(out[i+ch])); d > 1 {
				t.Fatalf("точка %v: ffmpeg %d, просмотр %v", in[i:i+3], out[i+ch], want)
			} else if d > 0 {
				off++
			}
		}
	}
	if off > len(in)/20 {
		t.Errorf("на единицу расходится %d значений из %d", off, len(in))
	}
}

func TestLutErrors(t *testing.T) {
	m := newMontFixture(t)
	src := m.color("src.mp4", "gray", 64, 64, 30, 1, 0)
	bad := filepath.Join(t.TempDir(), "bad.cube")
	if err := os.WriteFile(bad, []byte("это не таблица"), 0o644); err != nil {
		t.Fatal(err)
	}
	f := formats["mp4"]
	for _, p := range []string{bad, filepath.Join(t.TempDir(), "нет.cube"), src} {
		pr := tracks([]Clip{{Path: src, Lut: p}})
		if _, err := timelineInfo(t.Context(), m.ffm, pr, f); err == nil || !strings.Contains(err.Error(), filepath.Base(p)) {
			t.Errorf("%s: ждали ошибку с именем файла, пришло %v", p, err)
		}
	}
}
