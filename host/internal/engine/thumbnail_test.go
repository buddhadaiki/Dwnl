package engine

import (
	"bytes"
	"context"
	"dwnl/host/internal/contracts"
	"dwnl/host/internal/testutil"
	"encoding/base64"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"math/rand/v2"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func decodeThumbnail(t *testing.T, uri string) image.Image {
	t.Helper()
	encoded, ok := strings.CutPrefix(uri, "data:image/jpeg;base64,")
	if !ok || len(uri) > contracts.MaxThumbnailLength {
		t.Fatalf("thumbnail outside the contract: %d characters, %.40q", len(uri), uri)
	}
	raw, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		t.Fatal(err)
	}
	img, err := jpeg.Decode(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	return img
}
func near(a, b uint32) bool { return max(a, b)-min(a, b) < 12<<8 }

func TestThumbnailAveragesDownTo160Pixels(t *testing.T) {
	// A one-pixel checkerboard averages to grey; picking the nearest pixel
	// would give solid black or white.
	checkers := image.NewGray(image.Rect(0, 0, 640, 800))
	for y := range 800 {
		for x := range 640 {
			checkers.SetGray(x, y, color.Gray{uint8((x + y) % 2 * 255)})
		}
	}
	red := image.NewRGBA(image.Rect(0, 0, 800, 200))
	draw.Draw(red, red.Rect, image.NewUniform(color.RGBA{200, 30, 60, 255}), image.Point{}, draw.Src)
	for _, tc := range []struct {
		name          string
		img           image.Image
		width, height int
		want          color.Color
	}{
		{"tall", checkers, 128, 160, color.Gray{127}},
		{"wide", red, 160, 40, color.RGBA{200, 30, 60, 255}},
		// JPEG has no transparency: it becomes white, not black.
		{"transparent", image.NewNRGBA(image.Rect(0, 0, 100, 50)), 100, 50, color.White},
		{"narrow", image.NewGray(image.Rect(0, 0, 4000, 2)), 160, 1, color.Black},
	} {
		t.Run(tc.name, func(t *testing.T) {
			img := decodeThumbnail(t, thumbnailURI(context.Background(), writePhoto(t, testPNG(t, tc.img))))
			if size := img.Bounds().Size(); size.X != tc.width || size.Y != tc.height {
				t.Fatalf("size=%v", size)
			}
			r, g, b, _ := img.At(tc.width/2, tc.height/2).RGBA()
			wr, wg, wb, _ := tc.want.RGBA()
			if !near(r, wr) || !near(g, wg) || !near(b, wb) {
				t.Fatalf("colour=%d,%d,%d want %v", r>>8, g>>8, b>>8, tc.want)
			}
		})
	}
}

func noise(side int) image.Image {
	random := rand.New(rand.NewPCG(1, 2))
	img := image.NewRGBA(image.Rect(0, 0, side, side))
	for i := range img.Pix {
		img.Pix[i] = uint8(random.Uint32()) | uint8(i%4/3*255)
	}
	return img
}

// Pure noise does not fit at the usual quality; the lower one must be used.
func TestDetailedThumbnailStaysWithinTheContract(t *testing.T) {
	picture := noise(thumbnailSide)
	var usual bytes.Buffer
	if err := jpeg.Encode(&usual, picture, &jpeg.Options{Quality: 70}); err != nil {
		t.Fatal(err)
	}
	if base64.StdEncoding.EncodedLen(usual.Len()) <= contracts.MaxThumbnailLength {
		t.Fatal("fixture does not need the lower quality")
	}
	decodeThumbnail(t, thumbnailURI(context.Background(), writePhoto(t, testPNG(t, picture))))
}

func TestUnusablePreviewGivesNoThumbnail(t *testing.T) {
	whole := testJPEG(t, 24, 16)
	oversized := writePhoto(t, whole)
	if err := os.Truncate(oversized, maxPreviewBytes+1); err != nil {
		t.Fatal(err)
	}
	for name, path := range map[string]string{
		"missing":         filepath.Join(testutil.TempDir(t), "0"),
		"folder":          testutil.TempDir(t),
		"cut short":       writePhoto(t, whole[:len(whole)/2]),
		"webp":            writePhoto(t, []byte("RIFF\x24\x00\x00\x00WEBPVP8 ")),
		"too many bytes":  oversized,
		"too many pixels": writePhoto(t, testPNG(t, image.NewPaletted(image.Rect(0, 0, 4097, 4096), color.Palette{color.Black}))),
	} {
		if uri := thumbnailURI(context.Background(), path); uri != "" {
			t.Errorf("%s: %.40q", name, uri)
		}
	}
}

// patience is a context that ends after it was asked a number of times.
type patience struct {
	context.Context
	left *int
}

func (p patience) Err() error {
	if *p.left--; *p.left < 0 {
		return context.Canceled
	}
	return nil
}

// A preview is optional: one that takes long to decode cannot hold the search.
func TestSlowPreviewStopsWithTheSearch(t *testing.T) {
	path := writePhoto(t, testJPEG(t, 1200, 1200))
	asked := func(work func(context.Context)) int {
		left := 1 << 20
		work(patience{context.Background(), &left})
		return 1<<20 - left
	}
	reading := asked(func(ctx context.Context) { readBounded(ctx, path, maxPreviewBytes) })
	whole := asked(func(ctx context.Context) { decodeThumbnail(t, thumbnailURI(ctx, path)) })
	if whole < reading+3 {
		t.Fatalf("asked %d times, %d of them to read the file", whole, reading)
	}
	for left := range whole {
		if uri := thumbnailURI(patience{context.Background(), &left}, path); uri != "" {
			t.Fatal("thumbnail made after the search ended")
		}
	}
}

func TestPreviewsBelongToPostsAndSinglePhotos(t *testing.T) {
	video := `{"id":"video","title":"Video","duration":2,"formats":[{"format_id":"v","ext":"mp4","vcodec":"h264","acodec":"aac","width":160,"height":90}]}`
	sound := `{"id":"sound","title":"Som","formats":[{"format_id":"audio","ext":"mp3","vcodec":"none","acodec":"unknown"}]}`
	preview := testJPEG(t, 24, 16)
	for _, tc := range []struct {
		name     string
		metadata string
		previews map[int][]byte
		want     string
	}{
		{"post", post(photoEntry("a", "Foto"), video, sound, photoEntry("b", "Foto")), map[int][]byte{0: preview, 1: preview, 3: []byte("broken")}, "yes yes no no"},
		{"photo", post(photoEntry("a", "Foto")), map[int][]byte{0: preview}, "yes"},
		{"video", post(video), map[int][]byte{0: preview}, "no"},
		{"sound", post(sound), map[int][]byte{0: preview}, "no"},
		{"no previews", post(photoEntry("a", "Foto"), video), nil, "no no"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, a := postEngine(t, &postRunner{metadata: tc.metadata, previews: tc.previews})
			var got []string
			for _, item := range a.Items {
				if item.Thumbnail == "" {
					got = append(got, "no")
				} else {
					decodeThumbnail(t, item.Thumbnail)
					got = append(got, "yes")
				}
			}
			if strings.Join(got, " ") != tc.want {
				t.Fatalf("thumbnails: %v, want %s", got, tc.want)
			}
		})
	}
}

func TestThumbnailsOfOneAnalysisShareALimit(t *testing.T) {
	r := &postRunner{previews: map[int][]byte{}}
	var entries []string
	heavy := testPNG(t, noise(thumbnailSide))
	for n := range 35 {
		entries = append(entries, photoEntry(fmt.Sprintf("photo-%d", n), "Foto"))
		r.previews[n] = heavy
	}
	r.metadata = post(entries...)
	_, a := postEngine(t, r)
	total, with := 0, 0
	for _, item := range a.Items {
		total += len(item.Thumbnail)
		if item.Thumbnail != "" {
			with++
		}
	}
	if one := len(a.Items[0].Thumbnail); total > 256<<10 || total+one <= 256<<10 || with == 35 {
		t.Fatalf("%d thumbnails, %d characters", with, total)
	}
}
