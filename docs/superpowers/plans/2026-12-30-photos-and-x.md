# X, photos, GIF and made-for-kids videos: implementation plan

> **For agentic workers:** the coordinator implements T1, T2 and T5; T3, T4, T6 and T7 go to parallel implementers in the same checkout, split by file. Edit only the files your task lists. Never commit, push, stash, reset or check out: the tree holds the user's uncommitted logo work.

**Goal:** make X downloads work again, download photos/carousels/GIFs with a per-item selection, and accept made-for-kids YouTube videos.

**Architecture:** one queue task per post item. A photo is one more entry in `videoChoices` (container `jpg`/`png`), so mode, identity, queue and recovery stay. The private yt-dlp plugin emits photo formats and small preview files; the Go engine verifies photos by fully decoding them and publishes the original bytes.

**Tech stack:** Go (stdlib `image/*` only, no new module), yt-dlp 2026.08.19 plugin in Python, plain JS in the app window, TypeScript extension. No new dependency.

**Spec:** [2026-12-30-photos-and-x-design.md](../specs/2026-12-30-photos-and-x-design.md)

## Global constraints

- User-visible text is Portuguese (PT-BR), plain and short; code, comments and test names are English. Match the density and tone of the surrounding comments.
- Digests from `SelectionIdentity` and `fingerprint` for existing video/MP3 selections stay byte-identical. Every new persisted field is `omitempty`; a queue saved by 0.4.1 loads unchanged.
- 401/403/429 stay final. No cookies, account credentials, third-party services or challenge solving.
- `MaxMessageBytes` stays 524288.
- No network in automated tests.
- Go tests: `-p 1`, caches under `.tools` (see README "Para desenvolvedores").

## Review focus

1. A photo cut short in transit (valid header, missing end) → never published (T3).
2. A saved 0.4.1 queue or an old single pending send in the extension → still loads and confirms (T4, T7).
3. The site refusing item 4 of 9 → items 5–9 stop with a clear text, items 1–3 stay completed (T4).
4. The app closing between "send" and its answer → resending the same `enqueueItems` adds nothing twice (T4, T7).
5. A redirect on the X route to another host → neither the public code nor the guest token follows (T1).

## Fixed interfaces

Go (`host/internal/contracts/types.go`), done in T2:

```go
type MediaItem struct { /* … */ Thumbnail string `json:"thumbnail,omitempty"` }
const NoMedia ErrorCode = "NO_MEDIA"
```

Plugin → engine, inside the private work folder of an analysis:

- `metadata.json`: `{"entries":[{id,title,duration,availability,has_drm,formats:[…]}], "omitted": <int>}`. `omitted` is the number of post items left out.
- `thumbs/<n>`: optional preview bytes (JPEG or PNG) for `entries[n]`, zero-based, each at most 2 MiB. Missing files are normal.
- Photo format: `{"format_id":"photo","ext":"jpg"|"png","vcodec":"mjpeg"|"png","acodec":"none","width":W,"height":H,"protocol":"https"}`.
- GIF format, beside the item's normal MP4 formats: `{"format_id":"gif","ext":"gif","vcodec":"unknown","acodec":"none",…same width/height…}`. **The downloaded bytes are the site's MP4**; the engine converts them.
- Sound item: one format with `vcodec:"none"`, `acodec:"unknown"`.
- Failure marker `DWNL_NO_MEDIA:`.

Desktop `Dispatch("enqueueItems", payload)`: see the spec, "Contrato". Per-item tasks get `requestId` = `<requestId>-<n>` (n from 1, in payload order) and `postId` = `<requestId>`. A post of one ticked item still uses `enqueue`.

Task JSON (window and extension): `postId?`, `position?` (1-based index in the analysis), `container?` (the chosen choice's container; absent for MP3).

Item kind, the same rule in the window and the extension:

```
photo: videoChoices.length > 0 and every container is jpg or png
gif:   some container is gif
audio: videoChoices.length === 0 and (hasAudio or audioUnknown)
video: anything else
```

Labels: `Foto N`, `GIF N`, `Vídeo N`, `Som`, N = position in the post. Second line: `W × H` for photos, the quality name for videos and GIFs, `MP3` for sound.

## Tasks

### T1: X through the visitor route (coordinator)
**Files:** `host/internal/engine/online.go` (`onlineArgs` only), `host/internal/engine/online_test.go`, `transport/yt_dlp_plugins/extractor/dwnl.py`, new `transport/tests/test_x.py`, `transport/tests/test_transport.py`.
- [ ] Tests: the extractor argument is `twitter:api=graphql`; the public code passes only on the two spec addresses with the exact method; any other `Authorization` value, host, path or method drops it; a redirect drops it and `x-guest-token`; syndication is never requested, including after a 429; `summary`/`player` cards do not break a post with a video; `/photo/2` and `/video/2` return the whole post; sensitive/protected/withheld → `DWNL_ACCESS_RESTRICTED`; text-only and deleted → `DWNL_NO_MEDIA`.
- [ ] Implement in `DwnlRH._send_owned` (decision repeated per hop) and `_Twitter`.

### T2: contract (coordinator)
**Files:** `host/internal/contracts/{types,decode}.go` + tests, `extension/src/protocol.ts` + `extension/tests/protocol.test.ts`, `contracts/cases.json`, `contracts/protocol.v1.md`, `host/internal/desktop/service.go` (`protocolMessages` line only).
- [ ] Shared cases first: photo analysis with thumbnail, completed `jpg`, `NO_MEDIA`, and rejected ones (thumbnail with another MIME type, over 16384 characters, container `webp`). A completed `jpg`/`png`/`gif` forbids `audioCodec` and `mp3BitrateKbps`.

### T3: photos and GIF in the engine
**Files:** `host/internal/engine/{formats,online,media,ytdlp,probe}.go`, new `photo.go`, `thumbnail.go` and their tests. Leave `onlineArgs` alone.
- [ ] `videoPicks` keeps photo and `gif` formats out of the one-per-resolution contest and offers each as its own choice, container = its `ext`, after the MP4 choices. MP4 results for existing inputs stay identical.
- [ ] `photo.go`: `func verifyPhoto(ctx context.Context, path string) (container string, width, height int, err error)`. At most 64 MiB, sides up to 16384 and 64 megapixels, checked from the header before the full decode. Full decode must succeed. Bytes after the image end are accepted (phones append gain maps). Container follows the bytes (`jpg` or `png`).
- [ ] Photo download: no ffprobe, no duration check, no FFmpeg; the untouched file goes through the same `finalize` path (same title rule, collision rule, hash, durable proof). `CompletedFile` has no codecs. A photo works even when FFmpeg is missing only if that needs no change to capabilities; otherwise keep the current capability rule.
- [ ] GIF: one more fixed FFmpeg command in the closed grammar of `ytdlp.go` (palette from the clip, endless loop, video stream only), input = the downloaded MP4; output probed as `gif`, at least one frame, size as the source. GIF may be read only when checking our own output.
- [ ] `extractorRun` maps `DWNL_NO_MEDIA:` → `NoMedia`. `Analysis.OmittedMetadata` = `omitted > 0`.
- [ ] `thumbnail.go`: `func thumbnailURI(path string) string` (empty on any problem): header limits first, area-average down to 160 px on the longer side, JPEG quality 70, at most 16384 characters. Attached only when the analysis has 2+ items or its only item is a photo, up to 256 KiB in total.
- [ ] Existing media tests (`DWNL_MEDIA_BIN=%LOCALAPPDATA%/Dwnl/bin`) stay green, plus: photo end to end with a fake extractor, truncated JPEG, PNG served under `ext: jpg`, GIF from a generated clip.

### T4: queue
**Files:** `host/internal/desktop/*.go`, `host/internal/desktopipc/*.go`, `host/cmd/dwnl-desktop-host/*.go` if needed, `host/cmd/dwnl-app/*.go` and tests.
- [ ] `Task` gains `PostID`, `Position`, `Container` (all `omitempty`), set by `enqueue` (`Position` only when the analysis has 2+ items; `Container` only for `jpg`/`png`/`gif`) and `enqueueItems`, validated on load, copied by `wireTask`.
- [ ] `enqueueItems`: same checks as `enqueue` (share the code), all under one lock and one `persist`; any failure leaves the queue as it was. Resend: any task or archived receipt with `<requestId>-1`…`-n` means "already accepted" → same fingerprints return those tasks, different ones are refused. Limit text: `Este post tem N itens e a fila só tem lugar para M. Limpe o histórico ou desmarque alguns.`
- [ ] Post stop rule in `execute`: a task that fails with `ACCESS_RESTRICTED` and has a `postId` turns the still `queued` tasks of that post into `failed` with `O site parou de responder a este post. Tente de novo mais tarde.`, in the same save.
- [ ] `.jpg`, `.png`, `.gif` open from the app (`actions_windows.go`).
- [ ] Version 0.5.0 in `service.go`, `tools/build-desktop.ps1`, `tools/release-desktop.ps1` and every test that pins it.

### T5: photos, sound, GIF, previews and kids videos in the plugin (coordinator)
**Files:** `dwnl.py`, new `transport/tests/test_photos.py`, `test_short_forms.py`.
- [ ] Instagram photos and carousels; TikTok `/photo/` links and slideshows with sound; X photos in post order at `name=orig`, `animated_gif` with the `gif` format; unreadable items skipped and counted; numbered titles; previews (4 daemon threads, 8 s, 2 MiB each); `ios_producer` only for made-for-kids videos that the default client refuses.

### T6: app window
**Files:** `host/cmd/dwnl-app/frontend/*`.
- [ ] `model.mjs` (tested in `model.test.mjs`): `itemKind`, `itemLabel`, `itemDetail`, `postSelection(items, ticked, bitrate)` → the `items` array of `enqueueItems`, `pickSummary(kinds)`.
- [ ] Tile grid, "Marcar todos"/"Desmarcar todos", button texts, one-item options, omitted-items notice, photo/GIF rows in the queue and history, per-post cancel, retry that ticks the items not downloaded, one toast per post.

### T7: extension
**Files:** `extension/src/*` except `protocol.ts`, `extension/desktop-popup.{html,css}`, `extension/manifest.desktop.json`, `extension/tests/*` except `protocol.test.ts`.
- [ ] Same grid in the panel width, `enqueueItems` in `desktop-client.ts`/`desktop-worker.ts`, pending send of either shape under the same storage key, draft keeps the ticked items, photo icon in "Concluídos". Legacy Ubuntu panel (`popup.ts`, `state.ts`): photo choices get a correct label and default; no grid there.

### T8: texts, review, real check (coordinator)
- [ ] README ("Limites", supported content), `release/INSTALL.desktop.pt-BR.md`, `docs/validation/2026-12-30-photos-and-x.md`.
- [ ] Adversarial review, all suites, then the real app with an isolated state folder.
