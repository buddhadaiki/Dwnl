package engine

import (
	"bytes"
	"context"
	"dwnl/host/internal/contracts"
	"errors"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"os"
	"time"
)

const (
	maxPhotoBytes = 64 << 20
	maxPhotoSide  = 16384
	// Counted in 1024s so that photos from 64 MP phones (9248x6936) fit.
	maxPhotoPixels = 64 << 20
)

// How long one photo may take to decode: 64 MP takes under 4 s.
var maxPhotoTime = time.Minute

const gifContainer = "gif"

func photoContainer(container string) bool { return container == "jpg" || container == "png" }

// image reports a photo or the GIF version of a clip. Each one is a choice of
// its own, outside the one-per-resolution contest, and has no sound.
func (f extractedFormat) image() bool { return photoContainer(f.Ext) || f.Ext == gifContainer }

// readBounded reads a whole private file into memory, or fails above limit.
func readBounded(ctx context.Context, path string, limit int64) ([]byte, error) {
	if err := validateLocalPath(path, false); err != nil {
		return nil, err
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	raw, err := io.ReadAll(io.LimitReader(contextReader{ctx: ctx, r: file}, limit+1))
	if err == nil && int64(len(raw)) > limit {
		err = errors.New("image file exceeds its limit")
	}
	return raw, err
}

// decodePhoto decodes a whole JPEG or PNG, so a file cut short fails. The
// container is named after the bytes, not after what the site called them.
// Anything after the end of the image is accepted: phones append gain maps.
func decodePhoto(ctx context.Context, raw []byte, maxPixels int) (image.Image, string, error) {
	container, header, decode := "jpg", jpeg.DecodeConfig, jpeg.Decode
	if bytes.HasPrefix(raw, []byte("\x89PNG")) {
		container, header, decode = "png", png.DecodeConfig, png.Decode
	}
	// Checked first: a small file can ask for a huge canvas.
	size, err := header(bytes.NewReader(raw))
	if err != nil {
		return nil, "", err
	}
	if size.Width < 1 || size.Height < 1 || size.Width > maxPhotoSide || size.Height > maxPhotoSide || size.Width*size.Height > maxPixels {
		return nil, "", errors.New("image dimensions are outside the limits")
	}
	img, err := decode(contextReader{ctx: ctx, r: bytes.NewReader(raw)})
	return img, container, err
}

// verifyPhoto proves that a downloaded photo is a complete JPEG or PNG. The
// caller publishes the original file, never a re-encoded one.
func verifyPhoto(ctx context.Context, path string) (container string, width, height int, err error) {
	raw, err := readBounded(ctx, path, maxPhotoBytes)
	if err == nil {
		var img image.Image
		limited, cancel := context.WithTimeout(ctx, maxPhotoTime)
		defer cancel()
		if img, container, err = decodePhoto(limited, raw, maxPhotoPixels); err == nil {
			size := img.Bounds().Size()
			return container, size.X, size.Y, nil
		}
		// The header passed the limits when only the decoding failed.
		if format := jpeg.FormatError(""); container == "jpg" && errors.As(err, &format) && wholeRestartedJPEG(raw) {
			if size, e := jpeg.DecodeConfig(bytes.NewReader(raw)); e == nil {
				return container, size.Width, size.Height, nil
			}
		}
	}
	if ctx.Err() != nil {
		return "", 0, 0, ctx.Err()
	}
	return "", 0, 0, protocolError(contracts.InvalidOutput, "The downloaded photo is incomplete or is not a JPEG or PNG image.")
}

// wholeRestartedJPEG reports a complete progressive JPEG with restart markers
// and reduced color. Go counts the markers per group of blocks where a scan of
// one color has them per block, so it refuses good files that every viewer
// opens. In place of the pixels, the markers themselves have to be in order,
// from the first to the end of the image.
func wholeRestartedJPEG(raw []byte) bool {
	grouped, interval := false, false
	for i := 2; i+2 <= len(raw) && raw[i] == 0xff; {
		marker := raw[i+1]
		if marker == 0xff {
			i++
			continue
		}
		if marker == 0xd9 {
			return grouped && interval
		}
		if i+4 > len(raw) {
			return false
		}
		end := i + 2 + int(raw[i+2])<<8 + int(raw[i+3])
		if end < i+4 || end > len(raw) {
			return false
		}
		switch marker {
		case 0xc2:
			// Each color says how many of its blocks go in a group: 0x11 is one.
			for color := i + 11; color < end; color += 3 {
				grouped = grouped || raw[color] != 0x11
			}
		case 0xdd:
			interval = end == i+6 && raw[i+4]|raw[i+5] != 0
		}
		i = end
		if marker != 0xda {
			continue
		}
		// The data of a scan goes on until a marker that is not one of its own.
		for restart := byte(0xd0); i+1 < len(raw); i++ {
			if raw[i] != 0xff || raw[i+1] == 0 || raw[i+1] == 0xff {
				continue
			}
			if raw[i+1] != restart {
				break
			}
			restart = 0xd0 + (restart+1)%8
		}
	}
	return false
}
