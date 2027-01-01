package engine

import (
	"bytes"
	"context"
	"crypto/sha256"
	"dwnl/host/internal/contracts"
	"dwnl/host/internal/ports"
	"dwnl/host/internal/testutil"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
)

func testPicture(width, height int) image.Image {
	img := image.NewNRGBA(image.Rect(0, 0, width, height))
	for y := range height {
		for x := range width {
			img.SetNRGBA(x, y, color.NRGBA{uint8(x * 7), uint8(y * 11), uint8(x * y), 255})
		}
	}
	return img
}
func testJPEG(t *testing.T, width, height int) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := jpeg.Encode(&b, testPicture(width, height), nil); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}
func testPNG(t *testing.T, img image.Image) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// 24x16; Go writes only baseline JPEG and the sites also serve progressive.
const progressiveJPEG = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wgARCAAQABgDASIAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAABAUA/8QAFgEBAQEAAAAAAAAAAAAAAAAAAwEF/9oADAMBAAIQAxAAAAGIlyxOdrOul//EABgQAAMBAQAAAAAAAAAAAAAAAAABAwIR/9oACAEBAAEFAlMUxSMzMzFjh//EABkRAAIDAQAAAAAAAAAAAAAAAAAEAQIDEf/aAAgBAwEBPwHJkozPD//EABkRAQACAwAAAAAAAAAAAAAAAAEAAgMREv/aAAgBAgEBPwGr1FxDpZ//xAAUEAEAAAAAAAAAAAAAAAAAAAAg/9oACAEBAAY/Al//xAAYEAEBAAMAAAAAAAAAAAAAAAAAYQEhQf/aAAgBAQABPyGSaSCLDxt//9oADAMBAAIAAwAAABCjH//EABgRAAIDAAAAAAAAAAAAAAAAAAABESFB/9oACAEDAQE/EItGKH//xAAYEQACAwAAAAAAAAAAAAAAAAAAATFxsf/aAAgBAgEBPxA86VN4j//EABgQAQEBAQEAAAAAAAAAAAAAAAAxASFR/9oACAEBAAE/EJkiRMmaGZ14f//Z"

// The same kind of file with a restart marker after every block, by Pillow 12.2.
const restartedJPEG = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wgARCAAQABgDASIAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAABAAF/8QAFQEBAQAAAAAAAAAAAAAAAAAAAwT/3QAEAAH/2gAMAwEAAhADEAAAAcRLlif/0C2zFd//xAAYEAADAQEAAAAAAAAAAAAAAAAAAQMCEf/aAAgBAQABBQJTP//QUz//0VI//9LMz//TzM//1Fjh/8QAGREAAgMBAAAAAAAAAAAAAAAAAAQBAgMR/9oACAEDAQE/AcmT/9CjM8P/xAAZEQEAAgMAAAAAAAAAAAAAAAABAAIDERL/2gAIAQIBAT8Bq9T/0FxDpZ//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAY/An//0H//0X//0n//03//1H//xAAYEAEBAAMAAAAAAAAAAAAAAAAAYQEhQf/aAAgBAQABPyGT/9Cb/9GT/9KD/9OL/9TDxt//2gAMAwEAAgADAAAAEKP/0Mf/xAAYEQACAwAAAAAAAAAAAAAAAAAAAREhQf/aAAgBAwEBPxCLT//QYof/xAAYEQACAwAAAAAAAAAAAAAAAAAAATFxsf/aAAgBAgEBPxA//9CdKm8R/8QAGBABAQEBAQAAAAAAAAAAAAAAADEBIVH/2gAIAQEAAT8Qmf/Qkf/Rkf/Smf/Tmf/U0Mzrw//Z"

func writePhoto(t *testing.T, data []byte) string {
	t.Helper()
	path := filepath.Join(testutil.TempDir(t), "downloaded.bin")
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestVerifyPhotoNamesTheContainerAfterTheBytes(t *testing.T) {
	progressive, err := base64.StdEncoding.DecodeString(progressiveJPEG)
	if err != nil {
		t.Fatal(err)
	}
	restarted, err := base64.StdEncoding.DecodeString(restartedJPEG)
	if err != nil {
		t.Fatal(err)
	}
	// The day this decodes, decodesByColor can go.
	if _, _, err := decodePhoto(context.Background(), restarted, maxPhotoPixels); err == nil {
		t.Error("Go now decodes a progressive JPEG with restarts")
	}
	for _, tc := range []struct {
		name string
		data []byte
		want string
	}{
		{"baseline", testJPEG(t, 24, 16), "jpg"},
		{"progressive", progressive, "jpg"},
		{"progressive with restarts", restarted, "jpg"},
		{"png", testPNG(t, testPicture(24, 16)), "png"},
		// Phones append a gain map, itself a JPEG, after the photo.
		{"gain map", append(testJPEG(t, 24, 16), testJPEG(t, 8, 8)...), "jpg"},
		{"png with a tail", append(testPNG(t, testPicture(24, 16)), "tail"...), "png"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			container, width, height, err := verifyPhoto(context.Background(), writePhoto(t, tc.data))
			if err != nil || container != tc.want || width != 24 || height != 16 {
				t.Fatalf("%s %dx%d %v", container, width, height, err)
			}
		})
	}
}

func TestVerifyPhotoRejectsEveryTruncation(t *testing.T) {
	progressive, _ := base64.StdEncoding.DecodeString(progressiveJPEG)
	for name, data := range map[string][]byte{"baseline": testJPEG(t, 24, 16), "progressive": progressive, "png": testPNG(t, testPicture(24, 16))} {
		for cut := range data {
			if _, _, err := decodePhoto(context.Background(), data[:cut], maxPhotoPixels); err == nil {
				t.Errorf("%s accepted with %d of %d bytes", name, cut, len(data))
			}
		}
		_, _, _, err := verifyPhoto(context.Background(), writePhoto(t, data[:len(data)-2]))
		code(t, err, contracts.InvalidOutput)
	}
}

// Go refuses these whole, so each color is decoded by itself.
func TestVerifyPhotoRejectsABrokenRestartedJPEG(t *testing.T) {
	whole, _ := base64.StdEncoding.DecodeString(restartedJPEG)
	frame, interval, scan := bytes.Index(whole, []byte{0xff, 0xc2}), bytes.Index(whole, []byte{0xff, 0xdd}), bytes.Index(whole, []byte{0xff, 0xda})
	first, second := bytes.Index(whole, []byte{0xff, 0xd0}), bytes.Index(whole, []byte{0xff, 0xd1})
	if frame < 0 || interval < frame || scan < interval || first < scan || second < first {
		t.Fatal("fixture has no restart markers")
	}
	// A scan of the third color alone, with its table.
	third := bytes.Index(whole, []byte{0xff, 0xda, 0, 8, 1, 3})
	alone := whole[bytes.LastIndex(whole[:third], []byte{0xff, 0xc4}) : third+bytes.Index(whole[third:], []byte{0xff, 0xc4})]
	gray := []byte{0xff, 0xc2, 0, 11, 8, 0, 16, 0, 24, 1, 1, 0x11, 0}
	without := func(from, to int) []byte { return append(bytes.Clone(whole[:from]), whole[to:]...) }
	broken := map[string][]byte{
		"missing block":  without(first, second),
		"damaged header": without(first-10, first),
		"no scans":       append(bytes.Clone(whole[:scan]), 0xff, 0xd9),
		"two frames":     bytes.Join([][]byte{whole[:frame], gray, whole[frame:scan], alone, {0xff, 0xd9}}, nil),
		"unknown color":  bytes.Replace(whole, []byte{0xff, 0xda, 0, 8, 1, 3}, []byte{0xff, 0xda, 0, 8, 1, 9}, 1),
		"only tables":    append(bytes.Clone(whole[:interval]), append(bytes.Repeat(whole[interval:scan], 1<<18), whole[scan:]...)...),
	}
	for cut := range whole {
		broken[fmt.Sprintf("%d of %d bytes", cut, len(whole))] = whole[:cut]
	}
	// The markers stay in order, and the data before one of them is gone.
	for at := first; at+1 < len(whole); at++ {
		if whole[at] != 0xff || whole[at+1] < 0xd0 || whole[at+1] > 0xd7 {
			continue
		}
		start := at
		for start > scan && whole[start-1] != 0xff {
			start--
		}
		if whole[start] >= 0xd0 && whole[start] <= 0xd7 {
			broken[fmt.Sprintf("no data before the marker at %d", at)] = without(start+1, at)
		}
	}
	for name, data := range broken {
		if _, _, _, err := verifyPhoto(context.Background(), writePhoto(t, data)); err == nil {
			t.Errorf("accepted: %s", name)
		} else {
			code(t, err, contracts.InvalidOutput)
		}
	}
}

// Decoding in parts is for these files only, and shares their time limit.
func TestDecodingByColorIsLimited(t *testing.T) {
	whole, _ := base64.StdEncoding.DecodeString(restartedJPEG)
	if !decodesByColor(context.Background(), whole) {
		t.Fatal("good file refused")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if decodesByColor(ctx, whole) {
		t.Fatal("decoded after the limit")
	}
	if progressive, _ := base64.StdEncoding.DecodeString(progressiveJPEG); decodesByColor(context.Background(), progressive) || decodesByColor(context.Background(), testJPEG(t, 24, 16)) {
		t.Error("the exception reaches files without restarts")
	}
}

func TestVerifyPhotoRejectsOtherFilesAndSizes(t *testing.T) {
	broken := testPNG(t, testPicture(24, 16))
	broken[len(broken)-20] ^= 0xff
	var animation bytes.Buffer
	if err := gif.Encode(&animation, testPicture(4, 4), nil); err != nil {
		t.Fatal(err)
	}
	for name, data := range map[string][]byte{
		"webp":        []byte("RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00"),
		"heic":        []byte("\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic"),
		"gif":         animation.Bytes(),
		"page":        []byte("<!doctype html><title>Login</title>"),
		"empty":       {},
		"bad PNG sum": broken,
		"too wide":    testPNG(t, image.NewGray(image.Rect(0, 0, maxPhotoSide+1, 1))),
	} {
		t.Run(name, func(t *testing.T) {
			_, _, _, err := verifyPhoto(context.Background(), writePhoto(t, data))
			code(t, err, contracts.InvalidOutput)
		})
	}
	if _, _, err := decodePhoto(context.Background(), testJPEG(t, 24, 16), 24*16); err != nil {
		t.Fatal(err)
	}
	if _, _, err := decodePhoto(context.Background(), testJPEG(t, 24, 16), 24*16-1); err == nil {
		t.Fatal("pixel limit ignored")
	}
	path := writePhoto(t, testJPEG(t, 24, 16))
	if err := os.Truncate(path, maxPhotoBytes+1); err != nil {
		t.Fatal(err)
	}
	_, _, _, err := verifyPhoto(context.Background(), path)
	code(t, err, contracts.InvalidOutput)
}

func TestVerifyPhotoStopsWhenCanceled(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, _, _, err := verifyPhoto(ctx, writePhoto(t, testJPEG(t, 24, 16))); err != context.Canceled {
		t.Fatalf("err=%v", err)
	}
}

// A small file can ask for minutes of decoding, and the queue waits for it.
func TestVerifyPhotoGivesUpOnASlowFile(t *testing.T) {
	path, limit := writePhoto(t, testJPEG(t, 24, 16)), maxPhotoTime
	defer func() { maxPhotoTime = limit }()
	maxPhotoTime = 0
	_, _, _, err := verifyPhoto(context.Background(), path)
	code(t, err, contracts.InvalidOutput)
}

// postRunner plays the adapter: metadata and previews on analysis, and the
// bytes of one item on download. Media tools go to next.
type postRunner struct {
	next     ports.ProcessRunner
	metadata string
	previews map[int][]byte
	files    map[string][]byte
	guards   []string
	media    int
}

func (r *postRunner) Run(ctx context.Context, s ports.ExecSpec, emit func(ports.ProcessLine)) (ports.ProcessResult, error) {
	if s.Executable != ports.YTDLP {
		r.media++
		if r.next == nil {
			return ports.ProcessResult{ExitCode: -1}, os.ErrNotExist
		}
		return r.next.Run(ctx, s, emit)
	}
	if err := os.WriteFile(filepath.Join(s.Dir, "metadata.json"), []byte(r.metadata), 0600); err != nil {
		return ports.ProcessResult{}, err
	}
	for _, arg := range s.Args {
		if id, ok := strings.CutPrefix(arg, "dwnl:mode=download;item="); ok {
			guard, err := os.ReadFile(filepath.Join(s.Dir, "selection.json"))
			if err != nil {
				return ports.ProcessResult{}, err
			}
			r.guards = append(r.guards, string(guard))
			size := len(r.files[id])
			emit(ports.ProcessLine{Stream: ports.Stdout, Text: fmt.Sprintf("DWNL_PROGRESS %d %d", size, size)})
			return ports.ProcessResult{}, os.WriteFile(filepath.Join(s.Dir, "downloaded.bin"), r.files[id], 0600)
		}
	}
	for n, preview := range r.previews {
		dir := filepath.Join(s.Dir, "thumbs")
		if err := os.MkdirAll(dir, 0700); err != nil {
			return ports.ProcessResult{}, err
		}
		if err := os.WriteFile(filepath.Join(dir, strconv.Itoa(n)), preview, 0600); err != nil {
			return ports.ProcessResult{}, err
		}
	}
	return ports.ProcessResult{}, nil
}

const postURL = "https://www.instagram.com/p/owned/"

func photoEntry(id, title string) string {
	return fmt.Sprintf(`{"id":%q,"title":%q,"formats":[{"format_id":"photo","ext":"jpg","vcodec":"mjpeg","acodec":"none","width":1080,"height":1350,"protocol":"https"}]}`, id, title)
}
func post(entries ...string) string {
	return `{"entries":[` + strings.Join(entries, ",") + `],"omitted":0}`
}
func postEngine(t *testing.T, r *postRunner) (*Engine, contracts.Analysis) {
	t.Helper()
	root := testutil.TempDir(t)
	e, err := New(Config{HostSessionID: "post-session", Runner: r, PrivateBinDir: filepath.Join(root, "bin"), AnalysisRoot: filepath.Join(root, "analyses")})
	if err != nil {
		t.Fatal(err)
	}
	e.capabilities = contracts.Capabilities{Video: true, MP3: true, NetworkAccess: true}
	a, err := e.Analyze(context.Background(), postURL)
	if err != nil {
		t.Fatal(err)
	}
	if entries, err := os.ReadDir(e.config.AnalysisRoot); err != nil || len(entries) != 0 {
		t.Fatalf("analysis work remained: %v %v", entries, err)
	}
	return e, a
}
func postPlan(t *testing.T, a contracts.Analysis, item, option int) contracts.DownloadPlan {
	t.Helper()
	choice := a.Items[item].VideoChoices[option]
	return contracts.DownloadPlan{RequestID: "start", HostSessionID: a.HostSessionID, JobID: "job", Analysis: a, Item: a.Items[item], Mode: contracts.ModeVideo, VideoChoice: &choice, DestinationID: "destination", DestinationPath: testutil.TempDir(t), WorkDir: testutil.TempDir(t)}
}
func emptyFolders(t *testing.T, dirs ...string) {
	t.Helper()
	for _, dir := range dirs {
		if entries, err := os.ReadDir(dir); err != nil || len(entries) != 0 {
			t.Fatalf("files remained in %s: %v %v", dir, entries, err)
		}
	}
}

func TestPhotoIsPublishedByteForByte(t *testing.T) {
	// The site said 1080x1350; the real size may differ.
	data := append(testJPEG(t, 24, 16), "gain map"...)
	r := &postRunner{metadata: post(photoEntry("owned", "Foto de dona")), files: map[string][]byte{"owned": data}}
	e, a := postEngine(t, r)
	plan := postPlan(t, a, 0, 0)
	var prepared contracts.PreparedFinalization
	plan.PrepareFinalization = func(p contracts.PreparedFinalization) error {
		prepared = p
		return nil
	}
	var stages []contracts.JobState
	result, err := e.Execute(context.Background(), plan, func(p contracts.Progress) { stages = append(stages, p.Stage) })
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(data)
	want := contracts.CompletedFile{Path: filepath.Join(plan.DestinationPath, "Foto de dona.jpg"), Format: "jpg", SizeBytes: uint64(len(data)), SHA256: hex.EncodeToString(sum[:])}
	if result != want || prepared.File != want {
		t.Fatalf("result=%+v prepared=%+v want=%+v", result, prepared.File, want)
	}
	if saved, err := os.ReadFile(result.Path); err != nil || !bytes.Equal(saved, data) {
		t.Fatalf("saved bytes differ from the site's: %v", err)
	}
	if !reflect.DeepEqual(stages, []contracts.JobState{contracts.StateDownloading, contracts.StateSaving}) {
		t.Fatalf("stages=%v", stages)
	}
	if r.media != 0 {
		t.Fatalf("a photo started %d media processes", r.media)
	}
	emptyFolders(t, plan.WorkDir)
}

func TestPhotoExtensionFollowsTheRealFile(t *testing.T) {
	data := testPNG(t, testPicture(24, 16))
	e, a := postEngine(t, &postRunner{metadata: post(photoEntry("owned", "Foto")), files: map[string][]byte{"owned": data}})
	if got := a.Items[0].VideoChoices[0].Container; got != "jpg" {
		t.Fatalf("container=%s", got)
	}
	result, err := e.Execute(context.Background(), postPlan(t, a, 0, 0), nil)
	if err != nil {
		t.Fatal(err)
	}
	if result.Format != "png" || filepath.Base(result.Path) != "Foto.png" {
		t.Fatalf("result=%+v", result)
	}
}

func TestBrokenPhotoIsNeverPublished(t *testing.T) {
	whole := testJPEG(t, 24, 16)
	for name, data := range map[string][]byte{"cut short": whole[:len(whole)/2], "missing end": whole[:len(whole)-2], "webp": []byte("RIFF\x24\x00\x00\x00WEBPVP8 ")} {
		t.Run(name, func(t *testing.T) {
			e, a := postEngine(t, &postRunner{metadata: post(photoEntry("owned", "Foto")), files: map[string][]byte{"owned": data}})
			plan := postPlan(t, a, 0, 0)
			plan.PrepareFinalization = func(contracts.PreparedFinalization) error {
				t.Error("broken photo reached the journal")
				return nil
			}
			_, err := e.Execute(context.Background(), plan, nil)
			code(t, err, contracts.InvalidOutput)
			emptyFolders(t, plan.WorkDir, plan.DestinationPath)
		})
	}
}

func TestPhotoCanceledWhileSavingLeavesNothing(t *testing.T) {
	e, a := postEngine(t, &postRunner{metadata: post(photoEntry("owned", "Foto")), files: map[string][]byte{"owned": testJPEG(t, 24, 16)}})
	plan := postPlan(t, a, 0, 0)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	plan.PrepareFinalization = func(contracts.PreparedFinalization) error {
		cancel()
		return nil
	}
	if _, err := e.Execute(ctx, plan, nil); !errors.Is(err, context.Canceled) {
		t.Fatalf("err=%v", err)
	}
	emptyFolders(t, plan.WorkDir, plan.DestinationPath)
}

func TestPhotoKeepsTheVideoCapabilityRule(t *testing.T) {
	e, a := postEngine(t, &postRunner{metadata: post(photoEntry("owned", "Foto"))})
	e.capabilities.Video = false
	_, err := e.Execute(context.Background(), postPlan(t, a, 0, 0), nil)
	code(t, err, contracts.DependencyUnavailable)
}

func TestItemInTheMiddleOfAPostDownloadsItself(t *testing.T) {
	r := &postRunner{files: map[string][]byte{}}
	var entries []string
	for n := 1; n <= 9; n++ {
		id := fmt.Sprintf("photo-%d", n)
		entries = append(entries, photoEntry(id, fmt.Sprintf("Foto #%d", n)))
		r.files[id] = testJPEG(t, 20+n, 16)
	}
	r.metadata = post(entries...)
	e, a := postEngine(t, r)
	result, err := e.Execute(context.Background(), postPlan(t, a, 6, 0), nil)
	if err != nil {
		t.Fatal(err)
	}
	saved, err := os.ReadFile(result.Path)
	if err != nil || filepath.Base(result.Path) != "Foto #7.jpg" || !bytes.Equal(saved, r.files["photo-7"]) {
		t.Fatalf("result=%+v %v", result, err)
	}
	var guard struct {
		ID     string `json:"id"`
		Budget int64  `json:"budget_bytes"`
	}
	if len(r.guards) != 1 || json.Unmarshal([]byte(r.guards[0]), &guard) != nil || guard.ID != "photo-7" || guard.Budget != 5<<30 {
		t.Fatalf("guards=%v", r.guards)
	}
}

func TestPhotoAndGIFIdentitySurvivesReanalysis(t *testing.T) {
	clip := `{"id":"clip","title":"GIF","formats":[{"format_id":"http-0","ext":"mp4","vcodec":"h264","acodec":"none","width":160,"height":90,"protocol":"https"},{"format_id":"gif","ext":"gif","vcodec":"unknown","acodec":"none","width":160,"height":90,"protocol":"https"}]}`
	e, a := postEngine(t, &postRunner{metadata: post(photoEntry("photo-1", "Foto"), photoEntry("photo-2", "Foto"), clip)})
	identities := func(a contracts.Analysis) []string {
		var out []string
		for _, item := range a.Items {
			for _, choice := range item.VideoChoices {
				id, err := e.SelectionIdentity(a.AnalysisID, item.ItemID, choice.OptionID)
				if err != nil {
					t.Fatal(err)
				}
				out = append(out, id)
			}
		}
		return out
	}
	first := identities(a)
	again, err := e.Analyze(context.Background(), postURL)
	if err != nil {
		t.Fatal(err)
	}
	if next := identities(again); !slices.Equal(first, next) {
		t.Fatalf("identity changed: %v %v", first, next)
	}
	unique := slices.Compact(slices.Sorted(slices.Values(first)))
	if len(first) != 4 || len(unique) != 4 {
		t.Fatalf("choices share an identity: %v", first)
	}
}
