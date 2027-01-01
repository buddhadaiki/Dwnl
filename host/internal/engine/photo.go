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
		if format := jpeg.FormatError(""); container == "jpg" && errors.As(err, &format) && decodesByColor(limited, raw) {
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

// decodesByColor decodes a complete progressive JPEG with restart markers and
// reduced color. Go counts the markers per group of blocks where a scan of one
// color has them per block, so it refuses good files that every viewer opens.
// As a gray picture of its own, a color has one block per group and the counts
// agree. The scans that mix colors are counted right and keep the real header.
func decodesByColor(ctx context.Context, raw []byte) bool {
	// Part 0 has the scans that mix colors. Each color has a part after it.
	var parts [5]struct {
		data  []byte
		scans int
	}
	for p := range parts {
		parts[p].data = append(parts[p].data, raw[:2]...)
	}
	var colors []byte // ID, sampling and table of each color.
	grouped, interval, tables := false, false, 0
	for i := 2; i+2 <= len(raw) && raw[i] == 0xff; {
		marker := raw[i+1]
		if marker == 0xff {
			i++
			continue
		}
		if marker == 0xd9 {
			if !grouped || !interval {
				return false
			}
			decoded := false
			for _, part := range parts {
				if part.scans == 0 {
					continue
				}
				r := bytes.NewReader(append(part.data, 0xff, 0xd9))
				if _, err := jpeg.Decode(contextReader{ctx: ctx, r: r}); err != nil {
					return false
				}
				decoded = true
			}
			return decoded
		}
		if i+4 > len(raw) {
			return false
		}
		start, end := i, i+2+int(raw[i+2])<<8+int(raw[i+3])
		if end < i+4 || end > len(raw) {
			return false
		}
		segment := raw[start:end]
		i = end
		switch {
		case marker == 0xc2:
			if colors != nil || len(segment) < 13 || len(segment) > 22 || len(segment) != 10+3*int(segment[9]) {
				return false
			}
			colors = segment[10:]
			across, down := 1, 1
			for c := 1; c < len(colors); c += 3 {
				across, down = max(across, int(colors[c]>>4)), max(down, int(colors[c]&15))
				// Each color says how many of its blocks go in a group: 0x11 is one.
				grouped = grouped || colors[c] != 0x11
			}
			parts[0].data = append(parts[0].data, segment...)
			height, width := int(segment[5])<<8+int(segment[6]), int(segment[7])<<8+int(segment[8])
			for c := 0; c < len(colors); c += 3 {
				h, w := (height*int(colors[c+1]&15)+down-1)/down, (width*int(colors[c+1]>>4)+across-1)/across
				part := &parts[1+c/3]
				part.data = append(part.data, 0xff, 0xc2, 0, 11, segment[4], byte(h>>8), byte(h), byte(w>>8), byte(w), 1, colors[c], 0x11, colors[c+2])
			}
		case marker == 0xda:
			// The data of a scan goes on until a marker that is not one of its own.
			for ; i+1 < len(raw); i++ {
				if raw[i] == 0xff && raw[i+1] != 0 && raw[i+1] != 0xff && raw[i+1]&0xf8 != 0xd0 {
					break
				}
			}
			// An unknown color ends in part 0, where Go refuses it.
			part := 0
			if len(segment) > 5 && segment[4] == 1 {
				for part = len(colors) / 3; part > 0 && colors[3*part-3] != segment[5]; part-- {
				}
			}
			parts[part].data = append(parts[part].data, raw[start:i]...)
			parts[part].scans++
		case marker >= 0xe0:
			// Notes of cameras and editors, and how the colors are mixed.
			parts[0].data = append(parts[0].data, segment...)
		default:
			// The tables take a few KB. They are copied to every part, so a file
			// made only of them must not fill the memory.
			if tables += len(segment); tables > 1<<20 {
				return false
			}
			interval = interval || marker == 0xdd && len(segment) == 6 && segment[4]|segment[5] != 0
			for p := range parts {
				parts[p].data = append(parts[p].data, segment...)
			}
		}
	}
	return false
}
