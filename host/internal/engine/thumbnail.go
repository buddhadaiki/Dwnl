package engine

import (
	"bytes"
	"context"
	"dwnl/host/internal/contracts"
	"encoding/base64"
	"image"
	"image/draw"
	"image/jpeg"
	"path/filepath"
	"slices"
	"strconv"
	"time"
)

const (
	thumbnailSide   = 160
	maxPreviewBytes = 2 << 20
	// Sites serve previews already reduced; a post may have dozens of them.
	maxPreviewPixels = 16 << 20
	// All thumbnails of one analysis, in characters.
	maxThumbnailTotal = 256 << 10
	// And in time: a real one takes a few milliseconds.
	maxThumbnailTime = 5 * time.Second
)

// attachThumbnails adds the previews the adapter left in thumbs/<n>. They only
// help to tell items apart, so a problem leaves the item without one.
func attachThumbnails(ctx context.Context, dir string, items []contracts.MediaItem) {
	if len(items) == 1 && !onlyPhotos(items[0]) {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, maxThumbnailTime)
	defer cancel()
	total := 0
	for i := range items {
		if ctx.Err() != nil {
			return
		}
		uri := thumbnailURI(ctx, filepath.Join(dir, "thumbs", strconv.Itoa(i)))
		if total += len(uri); total > maxThumbnailTotal {
			return
		}
		items[i].Thumbnail = uri
	}
}

func onlyPhotos(item contracts.MediaItem) bool {
	return len(item.VideoChoices) > 0 && !slices.ContainsFunc(item.VideoChoices, func(c contracts.VideoChoice) bool { return !photoContainer(c.Container) })
}

// thumbnailURI turns a preview file into a small JPEG data URI, or returns ""
// when the file is missing, broken or too detailed to fit.
func thumbnailURI(ctx context.Context, path string) string {
	raw, err := readBounded(ctx, path, maxPreviewBytes)
	if err != nil {
		return ""
	}
	img, _, err := decodePhoto(ctx, raw, maxPreviewPixels)
	if err != nil {
		return ""
	}
	small := shrink(img, thumbnailSide)
	for _, quality := range []int{70, 40} {
		var encoded bytes.Buffer
		if jpeg.Encode(&encoded, small, &jpeg.Options{Quality: quality}) != nil {
			return ""
		}
		if uri := "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(encoded.Bytes()); len(uri) <= contracts.MaxThumbnailLength {
			return uri
		}
	}
	return ""
}

// shrink averages each block of pixels into one, so the longer side is at most
// side. Transparent pixels become white because JPEG has no transparency.
func shrink(img image.Image, side int) *image.RGBA {
	bounds := img.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	src := image.NewRGBA(image.Rect(0, 0, width, height))
	draw.Draw(src, src.Rect, image.White, image.Point{}, draw.Src)
	draw.Draw(src, src.Rect, img, bounds.Min, draw.Over)
	longer := max(width, height)
	if longer <= side {
		return src
	}
	out := image.NewRGBA(image.Rect(0, 0, max(1, width*side/longer), max(1, height*side/longer)))
	for y := range out.Rect.Dy() {
		top, bottom := y*height/out.Rect.Dy(), (y+1)*height/out.Rect.Dy()
		for x := range out.Rect.Dx() {
			left, right := x*width/out.Rect.Dx(), (x+1)*width/out.Rect.Dx()
			var sum [4]int
			for line := top; line < bottom; line++ {
				start := src.PixOffset(left, line)
				for i, value := range src.Pix[start : start+4*(right-left)] {
					sum[i%4] += int(value)
				}
			}
			for i := range sum {
				out.Pix[out.PixOffset(x, y)+i] = uint8(sum[i] / ((bottom - top) * (right - left)))
			}
		}
	}
	return out
}
