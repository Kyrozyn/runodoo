package models

import (
	"errors"
	"testing"
)

func TestInstallTrackerLifecycle(t *testing.T) {
	tr := NewInstallTracker()

	if got := tr.Get("inst-1"); got.Status != "idle" {
		t.Fatalf("expected idle before start, got %q", got.Status)
	}

	prog, started := tr.Start("inst-1", "$ install\n")
	if !started || prog.Status != "deploying" {
		t.Fatalf("expected started deploying, got started=%v status=%q", started, prog.Status)
	}

	// Duplicate start while deploying must be rejected.
	if _, ok := tr.Start("inst-1", "$ dup\n"); ok {
		t.Fatalf("expected duplicate start to fail while deploying")
	}

	tr.AppendLog("inst-1", "pulling image...\n")
	if got := tr.Get("inst-1"); got.Logs != "$ install\npulling image...\n" {
		t.Fatalf("unexpected logs: %q", got.Logs)
	}

	tr.Finish("inst-1", errors.New("boom"))
	got := tr.Get("inst-1")
	if got.Status != "failed" || got.Error != "boom" {
		t.Fatalf("expected failed/boom, got %q/%q", got.Status, got.Error)
	}

	// Starting again after failure must succeed.
	if _, ok := tr.Start("inst-1", "$ retry\n"); !ok {
		t.Fatalf("expected start after failure to succeed")
	}
	tr.Finish("inst-1", nil)
	if got := tr.Get("inst-1"); got.Status != "done" || got.Error != "" {
		t.Fatalf("expected done, got %q/%q", got.Status, got.Error)
	}

	tr.Clear("inst-1")
	if got := tr.Get("inst-1"); got.Status != "idle" {
		t.Fatalf("expected idle after clear, got %q", got.Status)
	}
}
