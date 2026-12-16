package models

import (
	"strings"
	"sync"
	"time"
)

// StackInstallProgress tracks background installation progress and logs for
// per-instance or shared add-on stacks (e.g. pgAdmin 4, Monitoring).
type StackInstallProgress struct {
	Key        string     `json:"key"`
	Status     string     `json:"status"` // "idle", "deploying", "done", "failed"
	Logs       string     `json:"logs"`
	Error      string     `json:"error,omitempty"`
	StartedAt  *time.Time `json:"startedAt,omitempty"`
	FinishedAt *time.Time `json:"finishedAt,omitempty"`
}

// InstallTracker stores in-flight and recent StackInstallProgress keyed by target ID.
type InstallTracker struct {
	mu    sync.RWMutex
	items map[string]*StackInstallProgress
}

func NewInstallTracker() *InstallTracker {
	return &InstallTracker{items: make(map[string]*StackInstallProgress)}
}

func (t *InstallTracker) Start(key, initialLog string) (StackInstallProgress, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if cur, ok := t.items[key]; ok && cur.Status == "deploying" {
		return *cur, false
	}
	now := time.Now()
	p := &StackInstallProgress{
		Key:       key,
		Status:    "deploying",
		Logs:      initialLog,
		StartedAt: &now,
	}
	t.items[key] = p
	return *p, true
}

func (t *InstallTracker) AppendLog(key, chunk string) {
	if chunk == "" {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if p, ok := t.items[key]; ok {
		p.Logs += chunk
	}
}

func (t *InstallTracker) Finish(key string, err error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	p, ok := t.items[key]
	if !ok {
		return
	}
	now := time.Now()
	p.FinishedAt = &now
	if err != nil {
		p.Status = "failed"
		p.Error = err.Error()
		if !strings.HasSuffix(p.Logs, "\n") && p.Logs != "" {
			p.Logs += "\n"
		}
		p.Logs += "ERROR: " + err.Error() + "\n"
		return
	}
	p.Status = "done"
}

func (t *InstallTracker) Get(key string) StackInstallProgress {
	t.mu.RLock()
	defer t.mu.RUnlock()
	if p, ok := t.items[key]; ok {
		return *p
	}
	return StackInstallProgress{Key: key, Status: "idle"}
}

func (t *InstallTracker) Clear(key string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	delete(t.items, key)
}
