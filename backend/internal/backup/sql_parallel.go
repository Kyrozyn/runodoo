package backup

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"strings"
)

type copyBlock struct {
	start int64
	end   int64
	table string
}

type sqlSectionPlan struct {
	canParallelize bool
	dumpPreamble   string
	preEnd         int64
	copyBlocks     []copyBlock
	midStatements  string
	postStart      int64
	totalBytes     int64
}

// buildSQLTuningPreamble returns safe session-level PostgreSQL GUCs (all USERSET)
// to accelerate psql restores without altering global server configuration.
func buildSQLTuningPreamble(jobs int, totalRAMMB int64) string {
	jobs = resolveParallelJobs(jobs)
	maintMB := totalRAMMB / 8
	if maintMB < 128 {
		maintMB = 128
	}
	if maintMB > 1024 {
		maintMB = 1024
	}
	return fmt.Sprintf(
		"SET synchronous_commit = off;\nSET work_mem = '64MB';\nSET maintenance_work_mem = '%dMB';\nSET max_parallel_maintenance_workers = %d;\n",
		maintMB,
		jobs,
	)
}

// scanSQLSections performs a single streaming pass over a plain SQL dump file
// using byte offsets (zero table data buffered in RAM) to check if it follows a
// standard multi-table pg_dump COPY layout suitable for parallel table loading.
func scanSQLSections(path string) (*sqlSectionPlan, error) {
	fi, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	plan := &sqlSectionPlan{
		totalBytes: fi.Size(),
	}

	br := bufio.NewReaderSize(f, 256*1024)
	var offset int64
	var preambleBuf strings.Builder
	var midBuf strings.Builder
	inPreamble := true
	inCopy := false
	var curCopy copyBlock
	seenFirstCopy := false
	betweenCopyInvalid := false

	for {
		line, readErr := br.ReadString('\n')
		if len(line) > 0 {
			lineStart := offset
			offset += int64(len(line))
			trimmed := strings.TrimSpace(line)

			if inCopy {
				if trimmed == `\.` {
					curCopy.end = offset
					plan.copyBlocks = append(plan.copyBlocks, curCopy)
					inCopy = false
				}
			} else {
				if inPreamble && !seenFirstCopy {
					upper := strings.ToUpper(trimmed)
					if strings.HasPrefix(upper, "CREATE ") ||
						strings.HasPrefix(upper, "ALTER ") ||
						strings.HasPrefix(upper, "DROP ") ||
						strings.HasPrefix(upper, "COPY ") {
						inPreamble = false
					} else if strings.HasPrefix(upper, "SET ") ||
						strings.HasPrefix(upper, "SELECT PG_CATALOG.SET_CONFIG(") {
						preambleBuf.WriteString(line)
					}
				}

				if isCopyFromStdinLine(trimmed) {
					if !seenFirstCopy {
						seenFirstCopy = true
						plan.preEnd = lineStart
					}
					inCopy = true
					curCopy = copyBlock{
						start: lineStart,
						table: extractCopyTableName(trimmed),
					}
				} else if seenFirstCopy && trimmed != "" && !strings.HasPrefix(trimmed, "--") {
					upper := strings.ToUpper(trimmed)
					if strings.HasPrefix(upper, "SET ") ||
						strings.HasPrefix(upper, "SELECT PG_CATALOG.SETVAL(") ||
						strings.HasPrefix(upper, "SELECT PG_CATALOG.SET_CONFIG(") {
						midBuf.WriteString(line)
					} else {
						// Reached post-data (e.g. ALTER TABLE / CREATE INDEX / GRANT / etc.)
						// If another COPY appears after this, layout is not cleanly splittable.
						if plan.postStart == 0 {
							plan.postStart = lineStart
						}
					}
				}
			}

			// If a COPY appeared after post-data statements already started, mark unsplittable.
			if inCopy && plan.postStart > 0 {
				betweenCopyInvalid = true
				break
			}
		}

		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			return nil, readErr
		}
	}

	if inCopy || betweenCopyInvalid || !seenFirstCopy || len(plan.copyBlocks) < 2 || plan.preEnd <= 0 {
		plan.canParallelize = false
		return plan, nil
	}

	if plan.postStart == 0 {
		plan.postStart = plan.copyBlocks[len(plan.copyBlocks)-1].end
	}
	plan.dumpPreamble = preambleBuf.String()
	plan.midStatements = midBuf.String()
	plan.canParallelize = true
	return plan, nil
}

func isCopyFromStdinLine(trimmed string) bool {
	upper := strings.ToUpper(trimmed)
	return strings.HasPrefix(upper, "COPY ") && strings.HasSuffix(upper, "FROM STDIN;")
}

func extractCopyTableName(trimmed string) string {
	rest := strings.TrimSpace(trimmed[len("COPY "):])
	for i := 0; i < len(rest); i++ {
		if rest[i] == ' ' || rest[i] == '(' {
			return rest[:i]
		}
	}
	return rest
}

type progressHookReader struct {
	r      io.Reader
	onRead func(int64)
}

func (p *progressHookReader) Read(b []byte) (int, error) {
	n, err := p.r.Read(b)
	if n > 0 && p.onRead != nil {
		p.onRead(int64(n))
	}
	return n, err
}
