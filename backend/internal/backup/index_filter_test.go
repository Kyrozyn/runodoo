package backup

import (
	"io"
	"strings"
	"testing"
)

func TestFilteredSQLReader(t *testing.T) {
	sqlInput := strings.Join([]string{
		"CREATE TABLE public.res_partner (id integer NOT NULL, name text);",
		"COPY public.res_partner (id, name) FROM stdin;",
		"1\tCREATE INDEX fake_inside_copy ON public.foo (bar);",
		"2\tCREATE UNIQUE INDEX fake_uniq_inside_copy ON public.foo (bar);",
		`\.`,
		"ALTER TABLE ONLY public.res_partner ADD CONSTRAINT res_partner_pkey PRIMARY KEY (id);",
		"CREATE INDEX res_partner_name_idx ON public.res_partner USING btree (name);",
		"CREATE INDEX CONCURRENTLY multi_line_idx ON public.res_partner",
		"    USING btree (id);",
		"CREATE UNIQUE INDEX res_partner_uniq_idx ON public.res_partner USING btree (id, name);",
		"",
	}, "\n")

	t.Run("skip regular only", func(t *testing.T) {
		var skipped int64
		outBytes, err := io.ReadAll(newFilteredSQLReader(strings.NewReader(sqlInput), true, false, func(n int64) {
			skipped = n
		}))
		if err != nil {
			t.Fatalf("read error: %v", err)
		}
		out := string(outBytes)
		if skipped != 2 {
			t.Fatalf("expected 2 skipped indexes, got %d", skipped)
		}
		if strings.Contains(out, "res_partner_name_idx") || strings.Contains(out, "multi_line_idx") {
			t.Fatalf("regular indexes were not filtered:\n%s", out)
		}
		if !strings.Contains(out, "res_partner_uniq_idx") {
			t.Fatalf("unique index should be preserved:\n%s", out)
		}
		if !strings.Contains(out, "fake_inside_copy") || !strings.Contains(out, "res_partner_pkey") {
			t.Fatalf("COPY data and PRIMARY KEY must be preserved:\n%s", out)
		}
	})

	t.Run("skip all indexes", func(t *testing.T) {
		var skipped int64
		outBytes, err := io.ReadAll(newFilteredSQLReader(strings.NewReader(sqlInput), true, true, func(n int64) {
			skipped = n
		}))
		if err != nil {
			t.Fatalf("read error: %v", err)
		}
		out := string(outBytes)
		if skipped != 3 {
			t.Fatalf("expected 3 skipped indexes, got %d", skipped)
		}
		if strings.Contains(out, "res_partner_uniq_idx") || strings.Contains(out, "res_partner_name_idx") {
			t.Fatalf("all indexes should be filtered:\n%s", out)
		}
		if !strings.Contains(out, "fake_uniq_inside_copy") || !strings.Contains(out, "res_partner_pkey") {
			t.Fatalf("COPY data and PRIMARY KEY must be preserved:\n%s", out)
		}
	})
}

func TestFilterPGRestoreTOC(t *testing.T) {
	schema := `
CREATE INDEX res_partner_name_idx ON public.res_partner USING btree (name);
CREATE UNIQUE INDEX res_partner_uniq_idx ON public.res_partner USING btree (id);
`
	toc := strings.Join([]string{
		"; Archive created at 2026-12-16",
		"100; 1259 101 TABLE public res_partner odoo",
		"101; 0 101 TABLE DATA public res_partner odoo",
		"102; 2606 102 CONSTRAINT public res_partner res_partner_pkey odoo",
		"103; 1259 103 INDEX public res_partner_name_idx odoo",
		"104; 1259 104 INDEX public res_partner_uniq_idx odoo",
	}, "\n")

	uniq := extractUniqueIndexNames(schema)
	if !uniq["res_partner_uniq_idx"] || uniq["res_partner_name_idx"] {
		t.Fatalf("unexpected unique index map: %+v", uniq)
	}

	filteredReg, skippedReg := filterPGRestoreTOC(toc, uniq, true, false)
	if skippedReg != 1 {
		t.Fatalf("expected 1 skipped regular index, got %d", skippedReg)
	}
	if strings.Contains(filteredReg, "res_partner_name_idx") || !strings.Contains(filteredReg, "res_partner_uniq_idx") || !strings.Contains(filteredReg, "res_partner_pkey") {
		t.Fatalf("unexpected filtered TOC (regular only):\n%s", filteredReg)
	}

	filteredAll, skippedAll := filterPGRestoreTOC(toc, uniq, true, true)
	if skippedAll != 2 {
		t.Fatalf("expected 2 skipped indexes, got %d", skippedAll)
	}
	if strings.Contains(filteredAll, "res_partner_uniq_idx") || !strings.Contains(filteredAll, "res_partner_pkey") {
		t.Fatalf("unexpected filtered TOC (all):\n%s", filteredAll)
	}
}

func TestSuggestTargetPGImage(t *testing.T) {
	cases := []struct {
		ver  string
		cur  string
		want string
	}{
		{"1.16", "postgres:16-alpine", "postgres:17-alpine"},
		{"1.17", "postgres:16-alpine", "postgres:18-alpine"},
		{"1.16", "postgres:17-alpine", "postgres:18-alpine"},
		{"", "postgres:16-alpine", "postgres:17-alpine"},
	}
	for _, tc := range cases {
		if got := suggestTargetPGImage(tc.ver, tc.cur); got != tc.want {
			t.Fatalf("suggestTargetPGImage(%q, %q) = %q, want %q", tc.ver, tc.cur, got, tc.want)
		}
	}
}

func TestResolveParallelJobs(t *testing.T) {
	maxCPU := resolveParallelJobs(0)
	if maxCPU < 1 {
		t.Fatalf("expected at least 1 CPU, got %d", maxCPU)
	}
	if got := resolveParallelJobs(-2); got != maxCPU {
		t.Fatalf("expected negative requested jobs to default to %d, got %d", maxCPU, got)
	}
	if got := resolveParallelJobs(1); got != 1 {
		t.Fatalf("expected 1 job, got %d", got)
	}
	if got := resolveParallelJobs(maxCPU + 10); got != maxCPU {
		t.Fatalf("expected clamped %d jobs, got %d", maxCPU, got)
	}
}
