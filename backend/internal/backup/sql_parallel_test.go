package backup

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBuildSQLTuningPreamble(t *testing.T) {
	p := buildSQLTuningPreamble(4, 16384)
	if !strings.Contains(p, "SET synchronous_commit = off;") {
		t.Fatalf("missing synchronous_commit: %s", p)
	}
	if !strings.Contains(p, "SET maintenance_work_mem = '1024MB';") {
		t.Fatalf("expected 1024MB cap for 16GB host, got: %s", p)
	}
	if !strings.Contains(p, "SET max_parallel_maintenance_workers = ") {
		t.Fatalf("missing max_parallel_maintenance_workers: %s", p)
	}

	lowRAM := buildSQLTuningPreamble(1, 512)
	if !strings.Contains(lowRAM, "SET maintenance_work_mem = '128MB';") {
		t.Fatalf("expected 128MB floor for 512MB host, got: %s", lowRAM)
	}
}

func TestScanSQLSectionsStandardPGDump(t *testing.T) {
	sql := strings.Join([]string{
		"-- PostgreSQL database dump",
		"SET statement_timeout = 0;",
		"SET standard_conforming_strings = on;",
		"SELECT pg_catalog.set_config('search_path', '', false);",
		"",
		"CREATE TABLE public.a (id integer NOT NULL);",
		"CREATE TABLE public.b (id integer NOT NULL);",
		"",
		"COPY public.a (id) FROM stdin;",
		"1",
		"2",
		`\.`,
		"",
		"COPY public.b (id) FROM stdin;",
		"10",
		"20",
		`\.`,
		"",
		"SELECT pg_catalog.setval('public.a_id_seq', 2, true);",
		"ALTER TABLE ONLY public.a ADD CONSTRAINT a_pkey PRIMARY KEY (id);",
		"CREATE INDEX idx_b_id ON public.b USING btree (id);",
		"",
	}, "\n")

	p := filepath.Join(t.TempDir(), "dump.sql")
	if err := os.WriteFile(p, []byte(sql), 0o644); err != nil {
		t.Fatal(err)
	}

	plan, err := scanSQLSections(p)
	if err != nil {
		t.Fatalf("scanSQLSections failed: %v", err)
	}
	if !plan.canParallelize {
		t.Fatalf("expected standard multi-table dump to be parallelizable")
	}
	if len(plan.copyBlocks) != 2 {
		t.Fatalf("expected 2 COPY blocks, got %d", len(plan.copyBlocks))
	}
	if plan.copyBlocks[0].table != "public.a" || plan.copyBlocks[1].table != "public.b" {
		t.Fatalf("unexpected tables: %+v", plan.copyBlocks)
	}
	raw := []byte(sql)
	blk0 := string(raw[plan.copyBlocks[0].start:plan.copyBlocks[0].end])
	if !strings.HasPrefix(blk0, "COPY public.a") || !strings.HasSuffix(strings.TrimSpace(blk0), `\.`) {
		t.Fatalf("unexpected blk0 slice:\n%s", blk0)
	}
	post := string(raw[plan.postStart:])
	if !strings.Contains(post, "ADD CONSTRAINT a_pkey") || !strings.Contains(post, "CREATE INDEX idx_b_id") {
		t.Fatalf("unexpected post slice:\n%s", post)
	}
	if !strings.Contains(plan.dumpPreamble, "standard_conforming_strings") {
		t.Fatalf("expected dumpPreamble to contain SET lines, got: %s", plan.dumpPreamble)
	}
}

func TestScanSQLSectionsFallbackNonStandard(t *testing.T) {
	// INSERT-only SQL cannot be split by COPY blocks
	sql := "CREATE TABLE t (id int);\nINSERT INTO t VALUES (1);\nINSERT INTO t VALUES (2);\n"
	p := filepath.Join(t.TempDir(), "inserts.sql")
	if err := os.WriteFile(p, []byte(sql), 0o644); err != nil {
		t.Fatal(err)
	}
	plan, err := scanSQLSections(p)
	if err != nil {
		t.Fatal(err)
	}
	if plan.canParallelize {
		t.Fatalf("expected INSERT-only SQL to fall back (canParallelize=false)")
	}
}
