package backup

import (
	"bufio"
	"io"
	"runtime"
	"strconv"
	"strings"
)

// RestoreOptions controls optional behaviors during database restore.
type RestoreOptions struct {
	Neutralize        bool
	SkipIndexes       bool   // skip non-unique CREATE INDEX
	SkipUniqueIndexes bool   // skip CREATE UNIQUE INDEX (implies SkipIndexes)
	ParallelJobs      int    // 0 = all host CPU cores; used by pg_restore -j & SQL tuning/splitter
	ParallelSQL       bool   // split standard pg_dump .sql COPY blocks across N parallel psql connections
	MismatchAction    string // "", "convert", "upgrade"
	RestoreDB         *bool  // nil defaults to true
	RestoreFilestore  *bool  // nil defaults to true
	RestoreAddons     *bool  // nil defaults to false
	AddonConflictMode string // "overwrite", "skip", "copy"
}

func (o RestoreOptions) wantDB() bool {
	if o.RestoreDB == nil {
		return true
	}
	return *o.RestoreDB
}

func (o RestoreOptions) wantFilestore() bool {
	if o.RestoreFilestore == nil {
		return true
	}
	return *o.RestoreFilestore
}

func (o RestoreOptions) wantAddons() bool {
	if o.RestoreAddons == nil {
		return false
	}
	return *o.RestoreAddons
}

// resolveParallelJobs clamps the requested pg_restore -j count to [1, runtime.NumCPU()],
// defaulting to all available host CPU cores when requested <= 0.
func resolveParallelJobs(requested int) int {
	maxCPU := runtime.NumCPU()
	if maxCPU < 1 {
		maxCPU = 1
	}
	if requested <= 0 || requested > maxCPU {
		return maxCPU
	}
	return requested
}

func (o RestoreOptions) normalize() RestoreOptions {
	if o.SkipUniqueIndexes {
		o.SkipIndexes = true
	}
	return o
}

// newFilteredSQLReader wraps r and filters out CREATE INDEX and/or CREATE UNIQUE INDEX
// statements outside of COPY ... FROM stdin; data blocks.
func newFilteredSQLReader(r io.Reader, skipRegular, skipUnique bool, onSkipped func(int64)) io.Reader {
	if skipUnique {
		skipRegular = true
	}
	if !skipRegular && !skipUnique {
		return r
	}

	pr, pw := io.Pipe()
	go func() {
		defer pw.Close()
		br := bufio.NewReaderSize(r, 64*1024)
		var (
			inCopy       bool
			skippingStmt bool
			skippedCount int64
		)

		for {
			line, err := br.ReadString('\n')
			if len(line) > 0 {
				trimmed := strings.TrimSpace(line)
				upper := strings.ToUpper(trimmed)

				if inCopy {
					if trimmed == `\.` {
						inCopy = false
					}
					if _, wErr := io.WriteString(pw, line); wErr != nil {
						_ = pw.CloseWithError(wErr)
						return
					}
				} else if skippingStmt {
					if strings.HasSuffix(trimmed, ";") {
						skippingStmt = false
					}
				} else if strings.HasPrefix(upper, "COPY ") && strings.HasSuffix(upper, "FROM STDIN;") {
					inCopy = true
					if _, wErr := io.WriteString(pw, line); wErr != nil {
						_ = pw.CloseWithError(wErr)
						return
					}
				} else if shouldSkipSQLIndexLine(upper, skipRegular, skipUnique) {
					skippedCount++
					if !strings.HasSuffix(trimmed, ";") {
						skippingStmt = true
					}
				} else {
					if _, wErr := io.WriteString(pw, line); wErr != nil {
						_ = pw.CloseWithError(wErr)
						return
					}
				}
			}
			if err != nil {
				if onSkipped != nil {
					onSkipped(skippedCount)
				}
				if err != io.EOF {
					_ = pw.CloseWithError(err)
				}
				return
			}
		}
	}()
	return pr
}

func shouldSkipSQLIndexLine(upperTrimmed string, skipRegular, skipUnique bool) bool {
	if skipUnique && (strings.HasPrefix(upperTrimmed, "CREATE UNIQUE INDEX ") || strings.HasPrefix(upperTrimmed, "CREATE UNIQUE INDEX CONCURRENTLY ")) {
		return true
	}
	if skipRegular && (strings.HasPrefix(upperTrimmed, "CREATE INDEX ") || strings.HasPrefix(upperTrimmed, "CREATE INDEX CONCURRENTLY ")) {
		return true
	}
	return false
}

// extractUniqueIndexNames parses schema-only SQL (e.g. from `pg_restore -s`)
// and returns the set of unique index names created by CREATE UNIQUE INDEX.
func extractUniqueIndexNames(schemaSQL string) map[string]bool {
	names := make(map[string]bool)
	for _, rawLine := range strings.Split(schemaSQL, "\n") {
		trimmed := strings.TrimSpace(rawLine)
		upper := strings.ToUpper(trimmed)
		var rest string
		switch {
		case strings.HasPrefix(upper, "CREATE UNIQUE INDEX CONCURRENTLY "):
			rest = strings.TrimSpace(trimmed[len("CREATE UNIQUE INDEX CONCURRENTLY "):])
		case strings.HasPrefix(upper, "CREATE UNIQUE INDEX "):
			rest = strings.TrimSpace(trimmed[len("CREATE UNIQUE INDEX "):])
		default:
			continue
		}
		if strings.HasPrefix(strings.ToUpper(rest), "IF NOT EXISTS ") {
			rest = strings.TrimSpace(rest[len("IF NOT EXISTS "):])
		}
		fields := strings.Fields(rest)
		if len(fields) == 0 {
			continue
		}
		name := strings.Trim(fields[0], `"`)
		if idx := strings.LastIndex(name, "."); idx >= 0 {
			name = strings.Trim(name[idx+1:], `"`)
		}
		if name != "" {
			names[name] = true
		}
	}
	return names
}

// filterPGRestoreTOC filters `pg_restore -l` output to omit INDEX entries according
// to skipRegular / skipUnique, returning the filtered TOC and the count of skipped indexes.
func filterPGRestoreTOC(toc string, uniqueNames map[string]bool, skipRegular, skipUnique bool) (string, int) {
	if skipUnique {
		skipRegular = true
	}
	if !skipRegular && !skipUnique {
		return toc, 0
	}

	var out strings.Builder
	skipped := 0
	for _, line := range strings.Split(toc, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, ";") {
			out.WriteString(line)
			out.WriteByte('\n')
			continue
		}
		fields := strings.Fields(trimmed)
		if len(fields) >= 6 && fields[3] == "INDEX" {
			idxName := strings.Trim(fields[5], `"`)
			isUnique := uniqueNames != nil && uniqueNames[idxName]
			if (isUnique && skipUnique) || (!isUnique && skipRegular) {
				skipped++
				continue
			}
		}
		out.WriteString(line)
		out.WriteByte('\n')
	}
	return out.String(), skipped
}

// suggestTargetPGImage recommends a PostgreSQL Alpine image for a newer dump format
// or when the current container image is already on PG 17+.
func suggestTargetPGImage(archiveVer, currentImage string) string {
	var major, minor int
	if parts := strings.Split(strings.TrimSpace(archiveVer), "."); len(parts) == 2 {
		major, _ = strconv.Atoi(parts[0])
		minor, _ = strconv.Atoi(parts[1])
	}
	if major > 1 || (major == 1 && minor >= 17) || strings.Contains(currentImage, ":17") {
		return "postgres:18-alpine"
	}
	return "postgres:17-alpine"
}
