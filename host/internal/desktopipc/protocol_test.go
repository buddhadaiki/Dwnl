package desktopipc

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
)

func TestDecodeBoundaries(t *testing.T) {
	for _, s := range []string{`{"version":2,"id":"one","method":"snapshot","payload":{}}`, `{"version":2,"id":"job-1","method":"enqueue","payload":{}}`, `{"version":2,"id":"job-2","method":"enqueueItems","payload":{}}`} {
		if _, e := Decode([]byte(s)); e != nil {
			t.Fatal(e)
		}
	}
	for _, s := range []string{`{"version":1,"id":"one","method":"snapshot","payload":{}}`, `{"version":2,"id":"../one","method":"snapshot","payload":{}}`, `{"version":2,"id":"one","method":"exec","payload":{}}`, `{"version":2,"id":"one","method":"snapshot","payload":null}`, `{"version":2,"id":"one","method":"snapshot","payload":{},"extra":1}`, `{"version":2,"id":"one","method":"snapshot","payload":{}} {}`} {
		if _, e := Decode([]byte(s)); e == nil {
			t.Fatalf("accepted %s", s)
		}
	}
}
func TestErrorNeverReturnsSuccess(t *testing.T) {
	r := Handle(context.Background(), func(context.Context, string, json.RawMessage) (any, error) { return "partial", errors.New("falha") }, Request{ID: "one"})
	if r.Result != nil || r.Error == nil || r.ID != "one" {
		t.Fatal(r)
	}
}

func TestHandlerSeesTheRequestID(t *testing.T) {
	seen := ""
	Handle(context.Background(), func(ctx context.Context, _ string, _ json.RawMessage) (any, error) {
		seen = RequestID(ctx)
		return nil, nil
	}, Request{ID: "panel-1", Method: "openApp"})
	if seen != "panel-1" {
		t.Fatalf("request id = %q", seen)
	}
	if RequestID(context.Background()) != "" {
		t.Fatal("a context outside the pipe carries no request id")
	}
}

func TestHistoryEditsValidateLocallyButCannotRunOverIPC(t *testing.T) {
	for _, message := range []string{
		`{"version":2,"id":"archive","method":"archiveHistory","payload":{}}`,
		`{"version":2,"id":"archive-one","method":"archiveHistory","payload":{"id":"task"}}`,
		`{"version":2,"id":"rename","method":"renameTask","payload":{"id":"task","title":"Novo"}}`,
	} {
		req, err := Decode([]byte(message))
		if err != nil {
			t.Fatal(err)
		}
		called := false
		response := Handle(context.Background(), func(context.Context, string, json.RawMessage) (any, error) { called = true; return nil, nil }, req)
		if called || response.Error == nil || response.Error.Code != "APP_ONLY" {
			t.Fatalf("%s escaped local app boundary: %+v", req.Method, response)
		}
	}
}
