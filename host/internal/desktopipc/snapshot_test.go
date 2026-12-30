package desktopipc

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"unicode/utf8"

	"dwnl/host/internal/contracts"
)

func TestCompactSnapshotWith200FullSizeTasks(t *testing.T) {
	for _, description := range []string{strings.Repeat("x", 4096), strings.Repeat("<", 4096), strings.Repeat("😀", 1024)} {
		t.Run(fmt.Sprint(len(description), "-", description[:1]), func(t *testing.T) {
			tasks := make([]map[string]any, 200)
			postID := strings.Repeat("r", 120)
			requestID := func(i int) string { return fmt.Sprintf("%s-%d", postID, 101+i) }
			for i := range tasks {
				tasks[i] = map[string]any{"id": fmt.Sprintf("task-%d", i), "requestId": requestID(i), "postId": postID, "position": 100, "container": "jpg", "url": "https://www.youtube.com/shorts/" + strings.Repeat("v", 4000), "title": description, "mode": "video", "state": "failed", "createdAt": "2026-10-19T12:00:00Z", "error": description, "completedFile": map[string]any{"path": strings.Repeat("p", 4096)}}
			}
			source := map[string]any{"version": "0.2.0", "readiness": "ready", "capabilities": contracts.Capabilities{Video: true}, "dependencies": []contracts.Dependency{}, "destination": contracts.Destination{DestinationID: "destination", Label: `C:\Downloads`}, "paused": true, "tasks": tasks, "error": description, "legacyHistory": []any{map[string]any{"large": strings.Repeat("h", 500000)}}, "startAtLogin": true}
			original, _ := json.Marshal(source)
			if len(original) <= contracts.MaxMessageBytes {
				t.Fatal("fixture does not exceed native limit")
			}
			for _, method := range []string{"snapshot", "continue", "settings"} {
				response := Handle(context.Background(), func(context.Context, string, json.RawMessage) (any, error) { return source, nil }, Request{Version: Version, ID: "volume", Method: method})
				if response.Error != nil {
					t.Fatal(response.Error)
				}
				encoded, err := json.Marshal(response)
				if err != nil {
					t.Fatal(err)
				}
				if len(encoded) > contracts.MaxMessageBytes {
					t.Fatalf("%s snapshot has %d bytes", method, len(encoded))
				}
				var wire struct {
					Result map[string]json.RawMessage `json:"result"`
				}
				if err = json.Unmarshal(encoded, &wire); err != nil {
					t.Fatal(err)
				}
				if _, ok := wire.Result["legacyHistory"]; ok {
					t.Fatal("legacy history leaked into compact snapshot")
				}
				var rows []map[string]any
				if err = json.Unmarshal(wire.Result["tasks"], &rows); err != nil {
					t.Fatal(err)
				}
				if len(rows) != 200 {
					t.Fatal("task receipts were removed")
				}
				for i, row := range rows {
					if row["requestId"] != requestID(i) || row["postId"] != postID || row["position"] != 100.0 || row["container"] != "jpg" || row["state"] != "failed" || row["mode"] != "video" || row["createdAt"] != "2026-10-19T12:00:00Z" || row["url"] != "" {
						t.Fatalf("extension-required fields missing: %+v", row)
					}
					if _, ok := row["completedFile"]; ok {
						t.Fatal("file receipt leaked")
					}
					for _, field := range []string{"title", "error"} {
						text := row[field].(string)
						b, _ := json.Marshal(text)
						if len(b) > 512 || !utf8.ValidString(text) {
							t.Fatal("description exceeds wire bound")
						}
					}
				}
				if string(wire.Result["startAtLogin"]) != "true" {
					t.Fatal("setting lost")
				}
			}
			after, _ := json.Marshal(source)
			if string(original) != string(after) {
				t.Fatal("projection mutated full app state")
			}
		})
	}
}

func TestCompactProjectionAppliesToTaskReceipts(t *testing.T) {
	for _, method := range []string{"enqueue", "cancel"} {
		full := map[string]any{"title": strings.Repeat("x", 4096), "url": "https://www.youtube.com/shorts/source", "completedFile": map[string]any{"path": "C:/Downloads/one.mp4"}}
		response := Handle(context.Background(), func(context.Context, string, json.RawMessage) (any, error) { return full, nil }, Request{Method: method, ID: method})
		data, _ := json.Marshal(response.Result)
		var row map[string]any
		if err := json.Unmarshal(data, &row); err != nil {
			t.Fatal(err)
		}
		if row["url"] != "" || row["completedFile"] != nil || len(row["title"].(string)) > 512 {
			t.Fatalf("%s receipt crossed the browser boundary unprojected: %s", method, data)
		}
	}
}

func TestCompactProjectionAppliesToEveryItemOfAPost(t *testing.T) {
	tasks := make([]map[string]any, 100)
	for i := range tasks {
		tasks[i] = map[string]any{"id": fmt.Sprintf("task-%d", i), "title": strings.Repeat("<", 4096), "url": "https://www.instagram.com/p/" + strings.Repeat("v", 2000), "postId": "post", "position": i + 1, "completedFile": map[string]any{"path": strings.Repeat("p", 4096)}}
	}
	response := Handle(context.Background(), func(context.Context, string, json.RawMessage) (any, error) {
		return map[string]any{"tasks": tasks}, nil
	}, Request{Version: Version, Method: "enqueueItems", ID: "post"})
	data, _ := json.Marshal(response)
	var wire struct {
		Result struct {
			Tasks []map[string]any `json:"tasks"`
		} `json:"result"`
	}
	if err := json.Unmarshal(data, &wire); err != nil || len(data) > contracts.MaxMessageBytes || len(wire.Result.Tasks) != 100 {
		t.Fatalf("%d tasks in %d bytes: %v", len(wire.Result.Tasks), len(data), err)
	}
	for i, row := range wire.Result.Tasks {
		if row["url"] != "" || row["completedFile"] != nil || len(row["title"].(string)) > 512 || row["postId"] != "post" || row["position"] != float64(i+1) {
			t.Fatalf("item crossed the browser boundary unprojected: %v", row)
		}
	}
}

func TestWireTextBoundsInvalidUTF8(t *testing.T) {
	for n := 80; n <= 180; n++ {
		value := strings.Repeat("\xff", n)
		encoded, _ := json.Marshal(wireText(value))
		if len(encoded) > 512 {
			t.Fatalf("%d invalid bytes encoded to %d bytes", n, len(encoded))
		}
	}
}
