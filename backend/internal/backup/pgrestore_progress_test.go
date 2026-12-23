package backup

import (
	"strings"
	"testing"
)

func TestPGRestoreTrackerSingleJobNoDoubleCount(t *testing.T) {
	toc := strings.Join([]string{
		"; Archive created",
		"1; 1259 100 TABLE public a odoo",
		"2; 0 0 COMMENT public COLUMN a.id odoo",
		"3; 0 100 TABLE DATA public a odoo",
		"4; 0 101 TABLE DATA public b odoo",
		"5; 2606 200 CONSTRAINT public a a_pkey odoo",
		"6; 1259 201 INDEX public idx_a odoo",
	}, "\n")

	tr := newPGRestoreTracker(toc, false)
	if tr.preTotal != 2 || tr.dataTotal != 2 || tr.postTotal != 2 {
		t.Fatalf("unexpected totals: pre=%d data=%d post=%d", tr.preTotal, tr.dataTotal, tr.postTotal)
	}

	// pg_restore -v prints both "processing item" and "creating" for each DDL item
	tr.ObserveLine("pg_restore: processing item 1 TABLE a")
	tr.ObserveLine(`pg_restore: creating TABLE "public.a"`)
	tr.ObserveLine("pg_restore: processing item 2 COMMENT COLUMN a.id")
	tr.ObserveLine(`pg_restore: creating COMMENT "public.COLUMN a.id"`)

	step, pct := tr.Snapshot("")
	if pct < 9.5 || pct > 10.5 {
		t.Fatalf("expected ~10%% after finishing all DDL (not 99%%!), got %.2f%% (%s)", pct, step)
	}

	// Finish 1 of 2 data tables -> 10% + 35% = 45%
	tr.ObserveLine("pg_restore: processing item 3 TABLE DATA a")
	step, pct = tr.Snapshot("")
	if !strings.Contains(step, "Loading table data (1 / 2 tables)") {
		t.Fatalf("unexpected step: %s", step)
	}
	if pct < 44.5 || pct > 45.5 {
		t.Fatalf("expected ~45%% after 1/2 tables, got %.2f%%", pct)
	}

	// Duplicate line must not double-count
	tr.ObserveLine("pg_restore: processing item 3 TABLE DATA a")
	_, pct2 := tr.Snapshot("")
	if pct2 != pct {
		t.Fatalf("expected deduplication, got %.2f%% vs %.2f%%", pct2, pct)
	}
}

func TestPGRestoreTrackerParallelMode(t *testing.T) {
	toc := strings.Join([]string{
		"1; 1259 100 TABLE public a odoo",
		"2; 0 100 TABLE DATA public a odoo",
		"3; 1259 200 INDEX public idx_a odoo",
	}, "\n")

	tr := newPGRestoreTracker(toc, true)
	tr.ObserveLine("pg_restore: finished item 1 TABLE a")
	tr.ObserveLine("pg_restore: launching item 2 TABLE DATA a")

	step, pct := tr.Snapshot("")
	if !strings.Contains(step, "Loading table data (0 / 1 tables)") {
		t.Fatalf("expected data phase label while launching, got: %s", step)
	}
	if pct < 9.5 || pct > 10.5 {
		t.Fatalf("expected ~10%% while table 2 is still running, got %.2f%%", pct)
	}

	tr.ObserveLine("pg_restore: finished item 2 TABLE DATA a")
	_, pct = tr.Snapshot("")
	if pct < 79.5 || pct > 80.5 {
		t.Fatalf("expected ~80%% after table data finishes, got %.2f%%", pct)
	}

	tr.ObserveLine("pg_restore: finished item 3 INDEX idx_a")
	step, pct = tr.Snapshot("")
	if !strings.Contains(step, "Building constraints & indexes (1 / 1 items)") {
		t.Fatalf("unexpected post step: %s", step)
	}
	if pct != 99 {
		t.Fatalf("expected 99%% cap after all items finish, got %.2f%%", pct)
	}
}
