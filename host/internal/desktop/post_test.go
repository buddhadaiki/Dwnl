package desktop

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"dwnl/host/internal/contracts"
	"dwnl/host/internal/desktopipc"
	hostwin "dwnl/host/internal/windows"
)

const postStopped = "O site parou de responder a este post. Tente de novo mais tarde."

func pauseQueue(s *Service) {
	s.mu.Lock()
	s.paused = true
	s.mu.Unlock()
}

// postSelection searches a post and ticks the items at the given positions.
func postSelection(t *testing.T, s *Service, id string, positions ...int) enqueueItemsPayload {
	t.Helper()
	v, err := s.Dispatch(context.Background(), "analyze", json.RawMessage(`{"url":"https://www.instagram.com/p/owned/"}`))
	if err != nil {
		t.Fatal(err)
	}
	a := v.(contracts.Analysis)
	p := enqueueItemsPayload{RequestID: id, AnalysisID: a.AnalysisID, DestinationID: snapshot(t, s).Destination.DestinationID}
	for _, position := range positions {
		item := a.Items[position-1]
		if len(item.VideoChoices) == 0 {
			p.Items = append(p.Items, enqueueItem{ItemID: item.ItemID, Mode: contracts.ModeMP3, BitrateKbps: 192})
		} else {
			p.Items = append(p.Items, enqueueItem{ItemID: item.ItemID, Mode: contracts.ModeVideo, VideoOptionID: item.VideoChoices[0].OptionID})
		}
	}
	return p
}
func dispatchItems(s *Service, p enqueueItemsPayload) ([]Task, error) {
	b, _ := json.Marshal(p)
	v, err := s.Dispatch(context.Background(), "enqueueItems", b)
	if err != nil {
		return nil, err
	}
	return v.(EnqueueItemsResult).Tasks, nil
}
func enqueuePost(t *testing.T, s *Service, p enqueueItemsPayload) []Task {
	t.Helper()
	tasks, err := dispatchItems(s, p)
	if err != nil {
		t.Fatal(err)
	}
	return tasks
}
func sameIDs(a, b []Task) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i].ID != b[i].ID {
			return false
		}
	}
	return true
}

func TestEnqueueItemsQueuesTheTickedItemsInOrder(t *testing.T) {
	f := newFake()
	f.post = []string{"jpg", "mp4", "gif", "mp3"}
	s := startService(t, fixtureConfig(t, f))
	tasks := enqueuePost(t, s, postSelection(t, s, "post", 1, 2, 3, 4))
	for i, want := range []Task{
		{RequestID: "post-1", Title: "Post #1", Mode: contracts.ModeVideo, Position: 1, Container: "jpg"},
		{RequestID: "post-2", Title: "Post #2", Mode: contracts.ModeVideo, Position: 2},
		{RequestID: "post-3", Title: "Post #3", Mode: contracts.ModeVideo, Position: 3, Container: "gif"},
		{RequestID: "post-4", Title: "Post #4", Mode: contracts.ModeMP3, Position: 4, BitrateKbps: 192},
	} {
		want.ID, want.CreatedAt = tasks[i].ID, tasks[i].CreatedAt
		want.PostID, want.PostItems, want.URL, want.State = "post", 4, "https://www.instagram.com/p/owned/", "queued"
		if !reflect.DeepEqual(tasks[i], want) {
			t.Fatalf("task %d: %+v", i, tasks[i])
		}
		f.gate <- struct{}{}
	}
	waitFor(t, func() bool { return state(t, s, tasks[3].ID) == "completed" })
	for i, extension := range []string{".jpg", ".mp4", ".gif", ".mp3"} {
		if got := <-f.started; got != tasks[i].RequestID {
			t.Fatalf("order: %s", got)
		}
		if got := taskByID(t, s, tasks[i].ID); got.State != "completed" || filepath.Ext(got.CompletedFile.Path) != extension {
			t.Fatalf("item %d: %+v", i, got)
		}
	}
}

func TestResentPostNeverAddsItsItemsTwice(t *testing.T) {
	f := newFake()
	f.post = []string{"jpg", "jpg", "jpg"}
	c := fixtureConfig(t, f)
	s := startService(t, c)
	pauseQueue(s)
	p := postSelection(t, s, "post", 1, 3)
	first := enqueuePost(t, s, p)
	if got := enqueuePost(t, s, p); !sameIDs(got, first) {
		t.Fatal("live resend", got)
	}
	changed := p
	changed.Items = []enqueueItem{p.Items[1], p.Items[0]}
	if _, err := dispatchItems(s, changed); err == nil || err.Error() != "Este identificador já pertence a outro download." {
		t.Fatalf("changed resend: %v", err)
	}
	// The app closed before its answer arrived: a new session no longer knows
	// the analysis or the folder ID, and one item already left the list.
	command(t, s, "cancel", `{"id":"`+first[0].ID+`"}`)
	command(t, s, "archiveHistory", `{"id":"`+first[0].ID+`"}`)
	s.Close()
	c.Engine = newFake()
	s2 := startService(t, c)
	if got := enqueuePost(t, s2, p); !sameIDs(got, first) || got[0].State != "canceled" || got[1].State != "queued" {
		t.Fatal("resend after restart", got)
	}
	command(t, s2, "cancel", `{"id":"`+first[1].ID+`"}`)
	if archive(t, s2) != 1 {
		t.Fatal("second item not archived")
	}
	if got := enqueuePost(t, s2, p); !sameIDs(got, first) {
		t.Fatal("archived resend", got)
	}
	if _, err := dispatchItems(s2, changed); !errors.Is(err, ErrArchiveConflict) {
		t.Fatalf("changed archived resend: %v", err)
	}
	if got := snapshot(t, s2).Tasks; len(got) != 0 {
		t.Fatal("resend queued again", got)
	}
}

// A lost receipt must not turn a resend into a partial second download.
func TestResentPostReturnsOnlyTheItemsStillKnown(t *testing.T) {
	f := newFake()
	f.post = []string{"jpg", "jpg"}
	s := startService(t, fixtureConfig(t, f))
	pauseQueue(s)
	p := postSelection(t, s, "post", 1, 2)
	first := enqueuePost(t, s, p)
	s.mu.Lock()
	s.tasks = s.tasks[1:]
	s.mu.Unlock()
	if got := enqueuePost(t, s, p); !sameIDs(got, first[1:]) || len(snapshot(t, s).Tasks) != 1 {
		t.Fatal("resend", got)
	}
}

func TestPostItemNeverAdoptsAnotherDownloadsIdentifier(t *testing.T) {
	f := newFake()
	f.post = []string{"jpg", "jpg"}
	s := startService(t, fixtureConfig(t, f))
	pauseQueue(s)
	p := postSelection(t, s, "post", 1, 2)
	single := enqueuePayload{RequestID: "post-1", StartPayload: contracts.StartPayload{AnalysisID: p.AnalysisID, ItemID: p.Items[0].ItemID, Mode: p.Items[0].Mode, VideoOptionID: p.Items[0].VideoOptionID, DestinationID: p.DestinationID}}
	enqueue(t, s, single)
	if _, err := dispatchItems(s, p); err == nil || len(snapshot(t, s).Tasks) != 1 {
		t.Fatalf("second item dropped silently: %v", err)
	}
}

func TestEnqueueItemsRefusesInvalidRequestsWithoutChanges(t *testing.T) {
	f := newFake()
	f.post = []string{"jpg", "mp3"}
	s := startService(t, fixtureConfig(t, f))
	pauseQueue(s)
	p := postSelection(t, s, "post", 1, 2)
	valid, _ := json.Marshal(p)
	photo, _ := json.Marshal(p.Items[0])
	sound, _ := json.Marshal(p.Items[1])
	items := string(photo) + "," + string(sound)
	many := strings.TrimSuffix(strings.Repeat(string(photo)+",", 101), ",")
	for name, change := range map[string][2]string{
		"extra key":             {`{"requestId"`, `{"extra":1,"requestId"`},
		"extra item key":        {`{"itemId":"item-1-1"`, `{"title":"x","itemId":"item-1-1"`},
		"missing request":       {`"requestId":"post",`, ``},
		"missing analysis":      {`"analysisId":"analysis-1",`, ``},
		"missing items":         {`,"items":[` + items + `]`, ``},
		"no items":              {items, ``},
		"null item":             {items, `null`},
		"missing item ID":       {`"itemId":"item-1-1",`, ``},
		"missing option":        {`,"videoOptionId":"choice-1-1"`, ``},
		"missing bitrate":       {`,"bitrateKbps":192`, ``},
		"option on MP3":         {`"bitrateKbps":192`, `"bitrateKbps":192,"videoOptionId":"choice-1-1"`},
		"unknown mode":          {`"mode":"mp3"`, `"mode":"photo"`},
		"repeated item":         {items, string(photo) + "," + string(photo)},
		"over 100 items":        {items, many},
		"long request ID":       {`"requestId":"post"`, `"requestId":"` + strings.Repeat("p", 121) + `"`},
		"unsafe request ID":     {`"requestId":"post"`, `"requestId":"../post"`},
		"unknown analysis":      {`"analysis-1"`, `"analysis-9"`},
		"unknown folder":        {p.DestinationID, `destination-9`},
		"unknown last item":     {`"item-1-2"`, `"item-1-9"`},
		"option of other item":  {`"choice-1-1"`, `"choice-1-2"`},
		"video without choices": {`"mode":"mp3","bitrateKbps":192`, `"mode":"video","videoOptionId":"choice-1-2"`},
	} {
		payload := strings.Replace(string(valid), change[0], change[1], 1)
		if payload == string(valid) {
			t.Fatalf("%s: nothing changed in %s", name, valid)
		}
		if _, err := s.Dispatch(context.Background(), "enqueueItems", json.RawMessage(payload)); err == nil {
			t.Fatalf("%s accepted", name)
		}
		if len(snapshot(t, s).Tasks) != 0 {
			t.Fatalf("%s left tasks behind", name)
		}
	}
	// The extension drops a refused request only on an answer the app gave.
	response := desktopipc.Handle(context.Background(), s.Dispatch, desktopipc.Request{Version: desktopipc.Version, ID: "bridge", Method: "enqueueItems", Payload: json.RawMessage(`{}`)})
	if response.Error == nil || response.Error.Code != "APP_ERROR" || response.Error.Message != protocolMessages[contracts.InvalidMessage] {
		t.Fatalf("bridge error: %+v", response.Error)
	}
	if got := enqueuePost(t, s, p); len(got) != 2 {
		t.Fatal("refusals poisoned the valid request", got)
	}
}

func TestEnqueueItemsPersistenceFailureAcceptsNone(t *testing.T) {
	f := newFake()
	f.post = []string{"jpg", "jpg"}
	c := fixtureConfig(t, f)
	s := startService(t, c)
	earlier := enqueue(t, s, selection(t, s, "earlier"))
	waitStarted(t, f)
	p := postSelection(t, s, "post", 1, 2)
	unlock, err := hostwin.LockPath(filepath.Join(c.StateRoot, "desktop-queue.json"), false)
	if err != nil {
		t.Fatal(err)
	}
	_, err = dispatchItems(s, p)
	unlock()
	if err == nil {
		t.Skip("platform permits replacing an open file; Windows covers this regression")
	}
	if got := snapshot(t, s); len(got.Tasks) != 1 || got.Tasks[0].ID != earlier.ID || got.Paused {
		t.Fatalf("failed save changed the queue: %+v", got)
	}
	if got := enqueuePost(t, s, p); len(got) != 2 {
		t.Fatal("retry after the failed save", got)
	}
}

func TestLargestPostAndQueueLimit(t *testing.T) {
	f := newFake()
	for range 100 {
		f.post = append(f.post, "jpg")
	}
	c := fixtureConfig(t, f)
	s := startService(t, c)
	pauseQueue(s)
	positions := make([]int, 100)
	for i := range positions {
		positions[i] = i + 1
	}
	p := postSelection(t, s, strings.Repeat("p", 120), positions...)
	first := enqueuePost(t, s, p)
	if len(first) != 100 || first[99].Position != 100 || first[99].RequestID != p.RequestID+"-100" {
		t.Fatalf("largest post: %+v", first[len(first)-1])
	}
	s.Close()
	s = startService(t, c)
	if got := enqueuePost(t, s, p); !sameIDs(got, first) {
		t.Fatal("largest post not saved")
	}
	s.mu.Lock()
	template := s.tasks[0]
	for len(s.tasks) < maxTasks-2 {
		r := template
		r.Task.ID = fmt.Sprintf("task-%d", len(s.tasks))
		r.Task.RequestID = fmt.Sprintf("other-%d", len(s.tasks))
		s.tasks = append(s.tasks, r)
	}
	s.mu.Unlock()
	if _, err := dispatchItems(s, postSelection(t, s, "three", 1, 2, 3)); err == nil || err.Error() != "Este post tem 3 itens e a fila só tem lugar para 2. Limpe o histórico ou desmarque alguns." {
		t.Fatalf("limit: %v", err)
	}
	if got := len(snapshot(t, s).Tasks); got != maxTasks-2 {
		t.Fatal("refused post changed the queue", got)
	}
	enqueuePost(t, s, postSelection(t, s, "two", 1, 2))
	if _, err := dispatchItems(s, postSelection(t, s, "one", 1)); err == nil || !strings.Contains(err.Error(), "200 registros") {
		t.Fatalf("full queue: %v", err)
	}
	if got := enqueuePost(t, s, p); !sameIDs(got, first) {
		t.Fatal("full queue lost the receipts of an accepted post")
	}
}

func TestRefusedItemStopsOnlyTheWaitingItemsOfItsPost(t *testing.T) {
	refusal := &contracts.ProtocolError{Code: contracts.AccessRestricted, Message: "refused"}
	f := newFake()
	f.post = []string{"jpg", "jpg", "jpg", "jpg", "jpg"}
	f.refuse = map[string]error{"post-3": refusal}
	c := fixtureConfig(t, f)
	s := startService(t, c)
	post := enqueuePost(t, s, postSelection(t, s, "post", 1, 2, 3, 4, 5))
	single := selection(t, s, "single")
	alone := enqueue(t, s, single)
	other := enqueuePost(t, s, postSelection(t, s, "other", 1, 2))
	waitStarted(t, f)
	command(t, s, "cancel", `{"id":"`+post[1].ID+`"}`)
	f.gate <- struct{}{}
	if got := waitStarted(t, f); got != "post-3" {
		t.Fatalf("a canceled item stopped the post: %s started", got)
	}
	f.gate <- struct{}{}
	for _, want := range []string{"single", "other-1", "other-2"} {
		if got := waitStarted(t, f); got != want {
			t.Fatalf("%s started instead of %s", got, want)
		}
		f.gate <- struct{}{}
	}
	waitFor(t, func() bool { return state(t, s, other[1].ID) == "completed" })
	check := func(s *Service) {
		t.Helper()
		for i, want := range []Task{{State: "completed"}, {State: "canceled"}, {State: "failed", Error: protocolMessages[contracts.AccessRestricted]}, {State: "failed", Error: postStopped}, {State: "failed", Error: postStopped}} {
			if got := taskByID(t, s, post[i].ID); got.State != want.State || got.Error != want.Error {
				t.Fatalf("item %d: %+v", i+1, got)
			}
		}
		if state(t, s, alone.ID) != "completed" || state(t, s, other[0].ID) != "completed" {
			t.Fatal("another download was stopped")
		}
	}
	check(s)
	s.Close()
	c.Engine = newFake()
	check(startService(t, c))
}

// Position alone does not make a post: one ticked item is a single download.
func TestOnlyARefusalStopsAPost(t *testing.T) {
	f := newFake()
	f.post = []string{"jpg", "jpg"}
	f.refuse = map[string]error{
		"post-1":   &contracts.ProtocolError{Code: contracts.NetworkError, Message: "offline"},
		"single-1": &contracts.ProtocolError{Code: contracts.AccessRestricted, Message: "refused"},
	}
	s := startService(t, fixtureConfig(t, f))
	enqueuePost(t, s, postSelection(t, s, "post", 1, 2))
	for _, id := range []string{"single-1", "single-2"} {
		single := selection(t, s, id)
		if task := enqueue(t, s, single); task.PostID != "" || task.Position != 1 || task.Container != "jpg" {
			t.Fatalf("single photo: %+v", task)
		}
	}
	for _, want := range []string{"post-1", "post-2", "single-1", "single-2"} {
		if got := waitStarted(t, f); got != want {
			t.Fatalf("%s started instead of %s", got, want)
		}
		f.gate <- struct{}{}
	}
}

// After a restart the refusal comes from the new search, before any download.
func TestRefusedSearchStopsThePostAfterRestart(t *testing.T) {
	f := newFake()
	f.post = []string{"jpg", "jpg", "jpg"}
	c := fixtureConfig(t, f)
	s := startService(t, c)
	post := enqueuePost(t, s, postSelection(t, s, "post", 1, 2, 3))
	waitStarted(t, f)
	s.Close()
	f2 := newFake()
	f2.analyzeErr = &contracts.ProtocolError{Code: contracts.AccessRestricted, Message: "refused"}
	c.Engine = f2
	s2 := startService(t, c)
	command(t, s2, "continue", "{}")
	waitFor(t, func() bool { return state(t, s2, post[2].ID) == "failed" })
	for i, want := range []string{protocolMessages[contracts.AccessRestricted], postStopped, postStopped} {
		if got := taskByID(t, s2, post[i].ID); got.State != "failed" || got.Error != want {
			t.Fatalf("item %d: %+v", i+1, got)
		}
	}
}

// Searching the whole post again for each of its items would multiply the
// requests to the site and the wait by the size of the post.
func TestItemsOfAPostShareOneNewSearchAfterRestart(t *testing.T) {
	f := newFake()
	f.post = []string{"jpg", "mp4", "mp3"}
	c := fixtureConfig(t, f)
	s := startService(t, c)
	pauseQueue(s)
	first := enqueuePost(t, s, postSelection(t, s, "first", 1, 2, 3))
	second := enqueuePost(t, s, postSelection(t, s, "second", 1, 3))
	s.Close()
	f2 := newFake()
	f2.post = f.post
	c.Engine = f2
	s2 := startService(t, c)
	command(t, s2, "continue", "{}")
	for _, task := range append(first, second...) {
		if got := waitStarted(t, f2); got != task.RequestID {
			t.Fatalf("order: %s", got)
		}
		f2.gate <- struct{}{}
		waitFor(t, func() bool { return state(t, s2, task.ID) == "completed" })
	}
	f2.mu.Lock()
	defer f2.mu.Unlock()
	if f2.count != 2 {
		t.Fatalf("%d searches for two posts", f2.count)
	}
}

func TestChangedPhotoSaysSoWithoutVideoWords(t *testing.T) {
	f := newFake()
	f.post = []string{"jpg", "jpg"}
	c := fixtureConfig(t, f)
	s := startService(t, c)
	pauseQueue(s)
	post := enqueuePost(t, s, postSelection(t, s, "post", 1, 2))
	s.Close()
	f2 := newFake()
	f2.post = []string{"jpg", "png"}
	c.Engine = f2
	s2 := startService(t, c)
	command(t, s2, "continue", "{}")
	if got := waitStarted(t, f2); got != "post-1" {
		t.Fatal(got)
	}
	f2.gate <- struct{}{}
	waitFor(t, func() bool { return state(t, s2, post[1].ID) == "failed" })
	if got := taskByID(t, s2, post[1].ID); got.Error != errPhotoChanged.Error() {
		t.Fatalf("changed photo: %q", got.Error)
	}
}

func TestRenamedPhotoKeepsItsExtension(t *testing.T) {
	for _, container := range []string{"jpg", "png", "gif"} {
		f := newFake()
		f.post = []string{container}
		c := fixtureConfig(t, f)
		s := startService(t, c)
		task := enqueue(t, s, selection(t, s, "photo"))
		if task.Position != 0 || task.Container != container {
			t.Fatalf("only item of a post: %+v", task)
		}
		f.gate <- struct{}{}
		waitFor(t, func() bool { return state(t, s, task.ID) == "completed" })
		renamed, err := rename(s, task.ID, "Praia")
		if err != nil || filepath.Base(renamed.CompletedFile.Path) != "Praia."+container {
			t.Fatalf("renamed to %+v: %v", renamed.CompletedFile, err)
		}
		s.Close()
		c.Engine = newFake()
		if got := taskByID(t, startService(t, c), task.ID); got.Title != "Praia" || got.Container != container || got.CompletedFile.Format != container {
			t.Fatalf("saved photo: %+v", got)
		}
	}
}

// oldQueue is a queue.json exactly as 0.4.1 wrote it: no post fields, and
// fingerprints of its own making.
func oldQueue(t *testing.T, c Config) string {
	t.Helper()
	owner, err := hostwin.UserID()
	if err != nil {
		t.Fatal(err)
	}
	folder, _ := json.Marshal(c.DefaultDestination)
	file, _ := json.Marshal(filepath.Join(c.DefaultDestination, "Som antigo.mp3"))
	return `{"version":1,"owner":"` + owner + `","paused":true,"tasks":[` +
		`{"task":{"id":"0a1b","requestId":"old-video","url":"https://www.youtube.com/shorts/owned","title":"Vídeo antigo","mode":"video","state":"queued","createdAt":"2026-12-01T12:00:00Z"},` +
		`"selection":{"analysisId":"analysis-1","itemId":"item-1","mode":"video","videoOptionId":"choice-1","destinationId":"destination-1"},` +
		`"identity":"` + strings.Repeat("1a", 32) + `","fingerprint":"5777baa49259bf5684d5745cb52121f81bfa1e7283ff1f43c5d937a6b3968a41","destinationPath":` + string(folder) + `},` +
		`{"task":{"id":"2c3d","requestId":"old-sound","url":"https://www.tiktok.com/@owner/video/1","title":"Som antigo","mode":"mp3","bitrateKbps":192,"state":"completed","createdAt":"2026-12-02T12:00:00Z",` +
		`"completedFile":{"path":` + string(file) + `,"format":"mp3","sizeBytes":8,"sha256":"` + strings.Repeat("2b", 32) + `","audioCodec":"mp3","mp3BitrateKbps":192}},` +
		`"selection":{"analysisId":"analysis-2","itemId":"item-2","mode":"mp3","bitrateKbps":192,"destinationId":"destination-1"},` +
		`"identity":"` + strings.Repeat("3c", 32) + `","fingerprint":"82872fec32029b39b61ed8fc412d603c2ac9ffb1693bf615b4cfae4881eac94b","destinationPath":` + string(folder) + `,"attemptSession":"session-1","attemptJob":"job-1"}]}`
}
func writeQueue(t *testing.T, c Config, saved string) {
	t.Helper()
	if err := os.MkdirAll(c.StateRoot, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(c.StateRoot, "desktop-queue.json"), []byte(saved), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestQueueSavedByOlderVersionLoadsAndSavesUnchanged(t *testing.T) {
	c := fixtureConfig(t, newFake())
	startService(t, c).Close() // creates the owned state folder
	saved := oldQueue(t, c)
	writeQueue(t, c, saved)
	c.Engine = newFake()
	s := startService(t, c)
	if got := snapshot(t, s).Tasks; len(got) != 2 || got[0].State != "queued" || got[1].State != "completed" || got[0].PostID != "" || got[0].Position != 0 || got[0].Container != "" {
		t.Fatalf("old queue: %+v", got)
	}
	s.Close()
	var before, after any
	if json.Unmarshal([]byte(saved), &before) != nil || json.Unmarshal([]byte(savedQueue(t, s)), &after) != nil || !reflect.DeepEqual(before, after) {
		t.Fatalf("saved as %s", savedQueue(t, s))
	}
}

func TestInvalidPostFieldsMakeTheQueueCorrupt(t *testing.T) {
	c := fixtureConfig(t, newFake())
	startService(t, c).Close()
	const video, sound = `"title":"Vídeo antigo"`, `"title":"Som antigo"`
	load := func(field, value string) error {
		t.Helper()
		saved := oldQueue(t, c)
		writeQueue(t, c, strings.Replace(saved, field, field+","+value, 1))
		c.Engine = newFake()
		s, err := New(c)
		if err == nil {
			s.Close()
		}
		return err
	}
	for _, value := range []string{`"postId":"post","position":100,"container":"png"`, `"postId":"` + strings.Repeat("p", 120) + `"`, `"position":1`, `"container":"jpg"`, `"container":"gif"`} {
		if err := load(video, value); err != nil {
			t.Fatalf("%s refused: %v", value, err)
		}
	}
	for _, value := range []string{`"postId":"../post"`, `"postId":"` + strings.Repeat("p", 121) + `"`, `"postId":7`, `"position":-1`, `"position":101`, `"position":1.5`, `"postItems":-1`, `"container":"mp4"`, `"container":"webp"`, `"container":"JPG"`} {
		if err := load(video, value); !errors.Is(err, ErrCorruptQueue) {
			t.Fatalf("%s loaded: %v", value, err)
		}
	}
	if err := load(sound, `"container":"jpg"`); !errors.Is(err, ErrCorruptQueue) {
		t.Fatalf("photo container on an MP3 loaded: %v", err)
	}
}
