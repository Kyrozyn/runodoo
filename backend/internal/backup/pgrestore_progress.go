package backup

import (
	"fmt"
	"strings"
	"sync"
)

type restorePhase uint8

const (
	phasePre restorePhase = iota
	phaseData
	phasePost
)

// pgRestoreTracker tracks pg_restore verbose progress accurately by phase
// (Pre-data DDL, Table Data, Post-data Constraints/Indexes) using the TOC item IDs
// from `pg_restore -l`, eliminating double-counting and equal-weight DDL skew.
type pgRestoreTracker struct {
	mu          sync.Mutex
	parallel    bool
	itemPhase   map[string]restorePhase
	seen        map[string]struct{}
	preTotal    int64
	dataTotal   int64
	postTotal   int64
	preDone     int64
	dataDone    int64
	postDone    int64
	activePhase restorePhase
}

func newPGRestoreTracker(tocOut string, parallel bool) *pgRestoreTracker {
	t := &pgRestoreTracker{
		parallel:  parallel,
		itemPhase: make(map[string]restorePhase),
		seen:      make(map[string]struct{}),
	}
	for _, rawLine := range strings.Split(tocOut, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, ";") {
			continue
		}
		id, desc, ok := parseTOCLine(line)
		if !ok {
			continue
		}
		ph := classifyTOCDesc(desc)
		t.itemPhase[id] = ph
		switch ph {
		case phasePre:
			t.preTotal++
		case phaseData:
			t.dataTotal++
		case phasePost:
			t.postTotal++
		}
	}
	return t
}

func parseTOCLine(line string) (id string, desc string, ok bool) {
	semi := strings.IndexByte(line, ';')
	if semi <= 0 {
		return "", "", false
	}
	id = strings.TrimSpace(line[:semi])
	rest := strings.TrimSpace(line[semi+1:])
	// Format after ';': "<tableoid> <oid> <DESC> <schema> <name> <owner>"
	fields := strings.Fields(rest)
	if len(fields) < 3 {
		return "", "", false
	}
	desc = strings.Join(fields[2:], " ")
	return id, desc, true
}

func classifyTOCDesc(desc string) restorePhase {
	upper := strings.ToUpper(strings.TrimSpace(desc))
	switch {
	case strings.HasPrefix(upper, "TABLE DATA"),
		strings.HasPrefix(upper, "BLOB "),
		strings.HasPrefix(upper, "BLOBS"),
		strings.HasPrefix(upper, "BLOB DATA"):
		return phaseData
	case strings.HasPrefix(upper, "CONSTRAINT"),
		strings.HasPrefix(upper, "FK CONSTRAINT"),
		strings.HasPrefix(upper, "INDEX"),
		strings.HasPrefix(upper, "TRIGGER"),
		strings.HasPrefix(upper, "EVENT TRIGGER"),
		strings.HasPrefix(upper, "RULE"),
		strings.HasPrefix(upper, "POLICY"),
		strings.HasPrefix(upper, "ACL"),
		strings.HasPrefix(upper, "SEQUENCE SET"),
		strings.HasPrefix(upper, "MATERIALIZED VIEW DATA"),
		strings.HasPrefix(upper, "STATISTICS"),
		strings.HasPrefix(upper, "PUBLICATION TABLE"):
		return phasePost
	default:
		return phasePre
	}
}

// ObserveLine inspects a single verbose output line from pg_restore.
// In parallel mode (-j > 1), items are counted when `finished item <ID>` is logged
// (while `launching item <ID>` advances activePhase so the UI shows the current phase immediately).
// In single-job mode (-j 1), items are counted on `processing item <ID>`.
func (t *pgRestoreTracker) ObserveLine(line string) {
	id, desc, isLaunch, isDone := parsePGRestoreVerboseLine(line, t.parallel)
	if id == "" {
		return
	}

	t.mu.Lock()
	defer t.mu.Unlock()

	ph, ok := t.itemPhase[id]
	if !ok {
		ph = classifyTOCDesc(desc)
	}
	if ph > t.activePhase {
		t.activePhase = ph
	}
	if isLaunch && !isDone {
		return
	}
	if _, already := t.seen[id]; already {
		return
	}
	t.seen[id] = struct{}{}

	switch ph {
	case phasePre:
		t.preDone++
	case phaseData:
		t.dataDone++
	case phasePost:
		t.postDone++
	}
}

func parsePGRestoreVerboseLine(line string, parallel bool) (id, desc string, isLaunch, isDone bool) {
	if idx := strings.Index(line, "finished item "); idx >= 0 {
		rest := strings.TrimSpace(line[idx+len("finished item "):])
		fields := strings.Fields(rest)
		if len(fields) >= 1 {
			return fields[0], strings.Join(fields[1:], " "), false, true
		}
	}
	if idx := strings.Index(line, "launching item "); idx >= 0 {
		rest := strings.TrimSpace(line[idx+len("launching item "):])
		fields := strings.Fields(rest)
		if len(fields) >= 1 {
			return fields[0], strings.Join(fields[1:], " "), true, false
		}
	}
	if idx := strings.Index(line, "processing item "); idx >= 0 {
		rest := strings.TrimSpace(line[idx+len("processing item "):])
		fields := strings.Fields(rest)
		if len(fields) >= 1 {
			if parallel {
				return fields[0], strings.Join(fields[1:], " "), true, false
			}
			return fields[0], strings.Join(fields[1:], " "), false, true
		}
	}
	return "", "", false, false
}

// Snapshot returns a human-readable phase label and a weighted progress percentage in [0, 99].
func (t *pgRestoreTracker) Snapshot(prefix string) (string, float64) {
	t.mu.Lock()
	defer t.mu.Unlock()

	// Base weights: Schema/DDL 10%, Table Data 70%, Constraints & Indexes 19% (total 99%)
	type phaseStat struct {
		weight float64
		done   int64
		total  int64
	}
	stats := []phaseStat{
		{weight: 10, done: t.preDone, total: t.preTotal},
		{weight: 70, done: t.dataDone, total: t.dataTotal},
		{weight: 19, done: t.postDone, total: t.postTotal},
	}

	var activeWeight float64
	for _, s := range stats {
		if s.total > 0 {
			activeWeight += s.weight
		}
	}

	var pct float64
	if activeWeight > 0 {
		for _, s := range stats {
			if s.total <= 0 {
				continue
			}
			r := float64(s.done) / float64(s.total)
			if r > 1 {
				r = 1
			}
			pct += (s.weight / activeWeight) * 99.0 * r
		}
	}
	if pct > 99 {
		pct = 99
	}

	var label string
	switch t.activePhase {
	case phaseData:
		if t.dataTotal > 0 {
			label = fmt.Sprintf("Loading table data (%d / %d tables)...", t.dataDone, t.dataTotal)
		} else {
			label = "Loading table data..."
		}
	case phasePost:
		if t.postTotal > 0 {
			label = fmt.Sprintf("Building constraints & indexes (%d / %d items)...", t.postDone, t.postTotal)
		} else {
			label = "Building constraints & indexes..."
		}
	default:
		if t.preTotal > 0 {
			label = fmt.Sprintf("Restoring schema / DDL (%d / %d items)...", t.preDone, t.preTotal)
		} else {
			label = "Restoring PostgreSQL dump (pg_restore)..."
		}
	}

	if prefix != "" {
		label = prefix + ": " + label
	}
	return label, pct
}
