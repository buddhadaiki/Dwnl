package desktop

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"dwnl/host/internal/contracts"
	hostruntime "dwnl/host/internal/runtime"
)

// Analysis reads no queue state, so it does not wait for recovery or the
// dependency check: a link sent while the app prepares is searched at once.
func (s *Service) analyze(ctx context.Context, url string) (contracts.Analysis, error) {
	select {
	case s.analyzeSlot <- struct{}{}:
		defer func() { <-s.analyzeSlot }()
	case <-ctx.Done():
		return contracts.Analysis{}, ctx.Err()
	default:
		return contracts.Analysis{}, errors.New("Já existe uma análise em andamento.")
	}
	work, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	analysis, err := s.engine.Analyze(work, url)
	if err != nil {
		s.forgetProbe(err)
		return contracts.Analysis{}, err
	}
	analysis.HostSessionID = s.sessionID
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return contracts.Analysis{}, context.Canceled
	}
	s.analyses[analysis.AnalysisID] = analysis
	s.analysisOrder = append(s.analysisOrder, analysis.AnalysisID)
	if len(s.analysisOrder) > 20 {
		old := s.analysisOrder[0]
		s.analysisOrder = s.analysisOrder[1:]
		delete(s.analyses, old)
		for key, c := range s.cursors {
			if c.analysis == old {
				delete(s.cursors, key)
			}
		}
	}
	wire := analysis
	wire.Items = append([]contracts.MediaItem{}, analysis.Items...)
	for i, item := range wire.Items {
		if len(item.VideoChoices) > 100 {
			item.VideoChoices = append([]contracts.VideoChoice{}, item.VideoChoices[:100]...)
			item.FormatsCursor = hostruntime.NewID()
			item.OmittedMetadata = true
			s.cursors[item.FormatsCursor] = cursor{analysis.AnalysisID, item.ItemID, 100}
		}
		wire.Items[i] = item
	}
	return wire, nil
}
func (s *Service) listFormats(req contracts.Request) (contracts.ListFormatsResult, error) {
	p, _ := contracts.PayloadAs[contracts.ListFormatsPayload](req)
	s.mu.Lock()
	defer s.mu.Unlock()
	a, ok := s.analyses[p.AnalysisID]
	if !ok {
		return contracts.ListFormatsResult{}, errors.New("Analise a página novamente.")
	}
	if err := contracts.ValidateRequestContext(req, contracts.ValidationContext{HostSessionID: s.sessionID, Analysis: &a}); err != nil {
		return contracts.ListFormatsResult{}, err
	}
	for _, item := range a.Items {
		if item.ItemID != p.ItemID {
			continue
		}
		offset := 0
		if p.Cursor != "" {
			c, ok := s.cursors[p.Cursor]
			if !ok || c.analysis != p.AnalysisID || c.item != p.ItemID {
				return contracts.ListFormatsResult{}, errors.New("Página de formatos inválida.")
			}
			offset = c.offset
		}
		if offset > len(item.VideoChoices) {
			return contracts.ListFormatsResult{}, errors.New("Página de formatos inválida.")
		}
		end := min(offset+100, len(item.VideoChoices))
		result := contracts.ListFormatsResult{AnalysisID: a.AnalysisID, ItemID: item.ItemID, Choices: append([]contracts.VideoChoice{}, item.VideoChoices[offset:end]...), OmittedMetadata: item.OmittedMetadata}
		if end < len(item.VideoChoices) {
			result.NextCursor = hostruntime.NewID()
			s.cursors[result.NextCursor] = cursor{a.AnalysisID, item.ItemID, end}
		}
		return result, nil
	}
	return contracts.ListFormatsResult{}, errors.New("Item indisponível.")
}

// EnqueueItemsResult holds one task per item, in the order they were sent.
type EnqueueItemsResult struct {
	Tasks []Task `json:"tasks"`
}

func (s *Service) enqueue(p enqueuePayload) (Task, error) {
	tasks, err := s.accept("", []enqueuePayload{p})
	if err != nil {
		return Task{}, err
	}
	return tasks[0], nil
}

// enqueueItems adds the chosen items of one post, one task each.
func (s *Service) enqueueItems(p enqueueItemsPayload) (EnqueueItemsResult, error) {
	invalid := &contracts.ProtocolDecodeError{Code: contracts.InvalidMessage, Message: "Invalid post selection"}
	if len(p.RequestID) > maxPostIDLength || len(p.Items) == 0 || len(p.Items) > maxPostItems {
		return EnqueueItemsResult{}, invalid
	}
	seen := map[string]bool{}
	entries := make([]enqueuePayload, 0, len(p.Items))
	for i, item := range p.Items {
		if seen[item.ItemID] {
			return EnqueueItemsResult{}, invalid
		}
		seen[item.ItemID] = true
		entries = append(entries, enqueuePayload{
			RequestID:    fmt.Sprintf("%s-%d", p.RequestID, i+1),
			StartPayload: contracts.StartPayload{AnalysisID: p.AnalysisID, ItemID: item.ItemID, Mode: item.Mode, VideoOptionID: item.VideoOptionID, BitrateKbps: item.BitrateKbps, DestinationID: p.DestinationID},
		})
	}
	tasks, err := s.accept(p.RequestID, entries)
	return EnqueueItemsResult{Tasks: tasks}, err
}

// accept checks every entry before it touches the queue and saves them
// together, so either all are added or none. Entries share one analysis and one
// destination; postID is empty for a single download.
func (s *Service) accept(postID string, entries []enqueuePayload) ([]Task, error) {
	requests := make([]contracts.Request, len(entries))
	for i, p := range entries {
		b, _ := json.Marshal(p.StartPayload)
		req, err := s.request(contracts.OperationStart, p.RequestID, b)
		if err != nil {
			return nil, err
		}
		requests[i] = req
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	// Durable idempotency is checked before ephemeral analysis and destination
	// lookups, so reconnecting with the original request remains safe after restart.
	// One known item proves that the whole post was accepted.
	var known []Task
	for _, p := range entries {
		task, err := s.acceptedTask(postID, p)
		if err != nil {
			return nil, err
		}
		if task != nil {
			known = append(known, *task)
		}
	}
	if len(known) > 0 {
		return known, nil
	}
	if s.blocked {
		return nil, errors.New("A fila está bloqueada por um erro de persistência ou encerramento; reinicie o aplicativo após conferir o erro.")
	}
	if s.readiness == "preparing" {
		return nil, errors.New("O aplicativo ainda está preparando os componentes.")
	}
	if free := maxTasks - len(s.tasks); len(entries) > free {
		if len(entries) > 1 {
			return nil, fmt.Errorf("Este post tem %d itens e a fila só tem lugar para %d. Limpe o histórico ou desmarque alguns.", len(entries), free)
		}
		return nil, errors.New("A fila e histórico atingiram o limite de 200 registros. Use Arquivar histórico no aplicativo para liberar espaço sem apagar arquivos ou recibos.")
	}
	a, ok := s.analyses[entries[0].AnalysisID]
	if !ok {
		return nil, errors.New("Analise a página novamente antes de adicionar o download.")
	}
	for i, p := range entries {
		if err := contracts.ValidateRequestContext(requests[i], contracts.ValidationContext{HostSessionID: s.sessionID, Analysis: &a}); err != nil {
			return nil, err
		}
		if p.Mode == contracts.ModeVideo && !s.capabilities.Video {
			return nil, errors.New("Os componentes de mídia não estão disponíveis.")
		}
		if p.Mode == contracts.ModeMP3 && !s.capabilities.MP3 {
			return nil, errors.New("O codificador MP3 não está disponível.")
		}
	}
	destination, err := s.destinations.Resolve(entries[0].DestinationID)
	if err != nil {
		// Resolve is shared with the legacy host and reports in English.
		return nil, &displayError{message: destinationMessage, err: err}
	}
	added := make([]queuedRecord, 0, len(entries))
	tasks := make([]Task, 0, len(entries))
	for _, p := range entries {
		identity, err := s.engine.SelectionIdentity(p.AnalysisID, p.ItemID, p.VideoOptionID)
		var expired *contracts.ProtocolError
		if errors.As(err, &expired) && expired.Code == contracts.AnalysisExpired {
			// The engine also caches worker re-analyses, so it can drop one we still list.
			return nil, errors.New("Analise a página novamente antes de adicionar o download.")
		}
		if err != nil {
			return nil, err
		}
		if !digestPattern.MatchString(identity) {
			return nil, errors.New("Não foi possível confirmar a identidade da mídia.")
		}
		title, position, container := describeChoice(a, p.StartPayload)
		postItems := 0
		if position > 0 {
			postItems = len(a.Items)
		}
		task := Task{ID: hostruntime.NewID(), RequestID: p.RequestID, PostID: postID, URL: a.SourceURL, Title: title, Position: position, PostItems: postItems, Mode: p.Mode, Container: container, BitrateKbps: p.BitrateKbps, State: "queued", CreatedAt: time.Now().UTC().Format(time.RFC3339)}
		added = append(added, queuedRecord{Task: task, Selection: p.StartPayload, Identity: identity, Fingerprint: fingerprint(p.StartPayload), DestinationPath: destination})
		tasks = append(tasks, task)
	}
	before := len(s.tasks)
	s.tasks = append(s.tasks, added...)
	if err = s.persist(); err != nil {
		// The rollback leaves memory equal to the last saved queue, so a rejected
		// addition (size limit, brief sharing violation) must not block it.
		s.tasks = s.tasks[:before]
		return nil, fmt.Errorf("Não foi possível salvar a fila: %w", err)
	}
	s.signal()
	return tasks, nil
}

// acceptedTask finds the task a request already created, in the queue or among
// the archived receipts. The same identifier with another choice, or outside
// this post, is another download. Caller holds mu.
func (s *Service) acceptedTask(postID string, p enqueuePayload) (*Task, error) {
	var record *queuedRecord
	conflict := errors.New("Este identificador já pertence a outro download.")
	for i := range s.tasks {
		if s.tasks[i].Task.RequestID == p.RequestID {
			record = &s.tasks[i]
			break
		}
	}
	if record == nil {
		archived, err := s.readArchived(p.RequestID)
		if err != nil || archived == nil {
			return nil, err
		}
		record, conflict = archived, ErrArchiveConflict
	}
	if record.Fingerprint != fingerprint(p.StartPayload) || postID != "" && record.Task.PostID != postID {
		return nil, conflict
	}
	task := cloneTask(record.Task)
	return &task, nil
}

// describeChoice reads what the task keeps for display: the item's title, its
// place in a post of several items, and the container of a photo or GIF.
func describeChoice(a contracts.Analysis, p contracts.StartPayload) (title string, position int, container string) {
	for i, item := range a.Items {
		if item.ItemID != p.ItemID {
			continue
		}
		if len(a.Items) > 1 && i < maxPostItems {
			position = i + 1
		}
		for _, choice := range item.VideoChoices {
			if choice.OptionID == p.VideoOptionID && imageContainer(choice.Container) {
				container = choice.Container
			}
		}
		return item.Title, position, container
	}
	return "", 0, ""
}
func imageContainer(container string) bool {
	return container == "jpg" || container == "png" || container == "gif"
}
func (s *Service) cancelTask(id string) (Task, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.readiness == "preparing" {
		return Task{}, errors.New("Aguarde a recuperação inicial da fila.")
	}
	for i := range s.tasks {
		r := &s.tasks[i]
		if r.Task.ID != id {
			continue
		}
		if terminal(r.Task.State) && r.Task.State != "interrupted" {
			return cloneTask(r.Task), nil
		}
		before := r.Task
		if s.activeID == id {
			r.Task.State = "canceling"
		} else {
			r.Task.State = "canceled"
		}
		r.Task.Progress = nil
		r.Task.Error = ""
		if err := s.persist(); err != nil {
			r.Task = before
			return Task{}, s.persistFailure(err)
		}
		if s.activeID == id && s.activeCancel != nil {
			s.activeCancel()
		}
		return cloneTask(r.Task), nil
	}
	return Task{}, errors.New("Download desconhecido.")
}
func (s *Service) continueQueue() (Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.readiness == "preparing" {
		return Snapshot{}, errors.New("Aguarde a recuperação inicial da fila.")
	}
	if s.blocked {
		return Snapshot{}, errors.New("Não é seguro continuar antes de resolver o erro informado e reiniciar o aplicativo.")
	}
	before := append([]queuedRecord(nil), s.tasks...)
	wasPaused := s.paused
	for i := range s.tasks {
		if s.tasks[i].Task.State == "interrupted" {
			s.tasks[i].Task.State = "queued"
			s.tasks[i].Task.Error = "A tentativa será reiniciada desde o início; arquivos finais existentes serão preservados."
		}
	}
	s.paused = false
	if err := s.persist(); err != nil {
		s.tasks = before
		s.paused = wasPaused
		return Snapshot{}, s.persistFailure(err)
	}
	s.signal()
	return s.snapshotLocked(), nil
}
