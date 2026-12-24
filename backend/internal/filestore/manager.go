package filestore

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// DBFilestoreSummary describes one database's filestore directory on disk.
type DBFilestoreSummary struct {
	Name      string `json:"name"`
	Exists    bool   `json:"exists"`
	HasDB     bool   `json:"hasDb"`
	SizeBytes int64  `json:"sizeBytes"`
	FileCount int64  `json:"fileCount"`
}

// Entry represents a single file or directory inside a database filestore.
type Entry struct {
	Name    string    `json:"name"`
	Path    string    `json:"path"`
	IsDir   bool      `json:"isDir"`
	Size    int64     `json:"size"`
	ModTime time.Time `json:"modTime"`
}

// InspectResult holds auto-detection metadata for an uploaded filestore archive.
type InspectResult struct {
	StagingID       string   `json:"stagingId"`
	FileName        string   `json:"fileName"`
	ArchiveFormat   string   `json:"archiveFormat"` // "zip" | "tar.gz"
	DetectedPath    string   `json:"detectedPath"`  // prefix inside archive to strip ("" = archive root)
	DetectedDBName  string   `json:"detectedDbName"`
	IsOdooFilestore bool     `json:"isOdooFilestore"`
	HexBuckets      int      `json:"hexBuckets"`
	FileCount       int64    `json:"fileCount"`
	TotalSize       int64    `json:"totalSize"`
	SampleFiles     []string `json:"sampleFiles"`
}

// RestoreResult summarizes an applied filestore restore.
type RestoreResult struct {
	TargetDB      string `json:"targetDb"`
	Mode          string `json:"mode"`
	DetectedPath  string `json:"detectedPath"`
	RestoredFiles int64  `json:"restoredFiles"`
	RestoredBytes int64  `json:"restoredBytes"`
	TargetDir     string `json:"targetDir"`
}

type stagedUpload struct {
	id         string
	instanceID string
	filePath   string
	result     InspectResult
	createdAt  time.Time
}

// Manager manages Odoo instance filestores and staged archive restores.
type Manager struct {
	instancesDir string
	stagingDir   string

	mu     sync.Mutex
	staged map[string]*stagedUpload
}

func NewManager(instancesDir, dataDir string) *Manager {
	stDir := filepath.Join(dataDir, "tmp", "filestore-staging")
	_ = os.MkdirAll(stDir, 0o755)
	return &Manager{
		instancesDir: instancesDir,
		stagingDir:   stDir,
		staged:       make(map[string]*stagedUpload),
	}
}

func (m *Manager) filestoreRoot(instanceName string) string {
	return filepath.Join(m.instancesDir, instanceName, "data", "filestore")
}

func isValidDBName(db string) bool {
	db = strings.TrimSpace(db)
	if db == "" || db == "." || db == ".." {
		return false
	}
	if strings.ContainsAny(db, `/\:*?"<>|`) || strings.Contains(db, "..") {
		return false
	}
	return true
}

// ResolvePath safely resolves a relative path inside <instance>/data/filestore/<dbName>.
func (m *Manager) ResolvePath(instanceName, dbName, relPath string) (dbRoot string, target string, cleanRel string, err error) {
	if !isValidDBName(dbName) {
		return "", "", "", fmt.Errorf("invalid database name: %q", dbName)
	}
	dbRoot, err = filepath.Abs(filepath.Join(m.filestoreRoot(instanceName), dbName))
	if err != nil {
		return "", "", "", err
	}
	rel := strings.TrimSpace(strings.ReplaceAll(relPath, "\\", "/"))
	rel = strings.TrimPrefix(rel, "/")
	if rel == "" || rel == "." {
		return dbRoot, dbRoot, "", nil
	}
	cleaned := filepath.Clean(filepath.FromSlash(rel))
	if cleaned == "." {
		return dbRoot, dbRoot, "", nil
	}
	if cleaned == ".." || strings.HasPrefix(cleaned, ".."+string(filepath.Separator)) || filepath.IsAbs(cleaned) {
		return "", "", "", fmt.Errorf("invalid path: %q", relPath)
	}
	target, err = filepath.Abs(filepath.Join(dbRoot, cleaned))
	if err != nil {
		return "", "", "", err
	}
	if target != dbRoot && !strings.HasPrefix(target, dbRoot+string(filepath.Separator)) {
		return "", "", "", fmt.Errorf("path escapes filestore root")
	}
	return dbRoot, target, filepath.ToSlash(cleaned), nil
}

// ListDatabases combines known PostgreSQL databases with filestore directories on disk.
func (m *Manager) ListDatabases(instanceName string, pgDBNames []string) ([]DBFilestoreSummary, error) {
	root := m.filestoreRoot(instanceName)
	byName := make(map[string]*DBFilestoreSummary)

	for _, name := range pgDBNames {
		if !isValidDBName(name) {
			continue
		}
		byName[name] = &DBFilestoreSummary{Name: name, HasDB: true}
	}

	if entries, err := os.ReadDir(root); err == nil {
		for _, e := range entries {
			if !e.IsDir() || !isValidDBName(e.Name()) {
				continue
			}
			s, ok := byName[e.Name()]
			if !ok {
				s = &DBFilestoreSummary{Name: e.Name(), HasDB: false}
				byName[e.Name()] = s
			}
			s.Exists = true
		}
	}

	out := make([]DBFilestoreSummary, 0, len(byName))
	for _, s := range byName {
		if s.Exists {
			dir := filepath.Join(root, s.Name)
			size, count := dirStats(dir)
			s.SizeBytes = size
			s.FileCount = count
		}
		out = append(out, *s)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

func dirStats(dir string) (totalSize int64, fileCount int64) {
	_ = filepath.WalkDir(dir, func(_ string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		fileCount++
		if info, iErr := d.Info(); iErr == nil {
			totalSize += info.Size()
		}
		return nil
	})
	return totalSize, fileCount
}

// ListDir lists entries in a filestore directory (directories first, then files, sorted by name).
func (m *Manager) ListDir(instanceName, dbName, relPath string) ([]Entry, string, error) {
	_, target, cleanRel, err := m.ResolvePath(instanceName, dbName, relPath)
	if err != nil {
		return nil, "", err
	}
	info, err := os.Stat(target)
	if err != nil {
		if os.IsNotExist(err) && cleanRel == "" {
			return []Entry{}, "", nil
		}
		return nil, "", err
	}
	if !info.IsDir() {
		return nil, "", fmt.Errorf("path is not a directory")
	}

	dirEntries, err := os.ReadDir(target)
	if err != nil {
		return nil, "", err
	}
	entries := make([]Entry, 0, len(dirEntries))
	for _, de := range dirEntries {
		fi, iErr := de.Info()
		if iErr != nil {
			continue
		}
		entryPath := de.Name()
		if cleanRel != "" {
			entryPath = cleanRel + "/" + de.Name()
		}
		entries = append(entries, Entry{
			Name:    de.Name(),
			Path:    entryPath,
			IsDir:   de.IsDir(),
			Size:    fi.Size(),
			ModTime: fi.ModTime(),
		})
	}
	sort.Slice(entries, func(i, j int) bool {
		if entries[i].IsDir != entries[j].IsDir {
			return entries[i].IsDir
		}
		return entries[i].Name < entries[j].Name
	})
	return entries, cleanRel, nil
}

// Mkdir creates a directory inside a database filestore.
func (m *Manager) Mkdir(instanceName, dbName, parentRel, name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" || name == "." || name == ".." || strings.ContainsAny(name, `/\`) {
		return "", fmt.Errorf("invalid folder name: %q", name)
	}
	joined := name
	if strings.TrimSpace(parentRel) != "" {
		joined = strings.Trim(parentRel, "/") + "/" + name
	}
	_, target, cleanRel, err := m.ResolvePath(instanceName, dbName, joined)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(target, 0o777); err != nil {
		return "", err
	}
	fixPathPerm(target, true)
	return cleanRel, nil
}

// SaveFile writes an uploaded file into a database filestore directory.
func (m *Manager) SaveFile(instanceName, dbName, dirRel, fileName string, r io.Reader) (string, int64, error) {
	fileName = filepath.Base(strings.TrimSpace(fileName))
	if fileName == "" || fileName == "." || fileName == ".." {
		return "", 0, fmt.Errorf("invalid filename")
	}
	joined := fileName
	if strings.TrimSpace(dirRel) != "" {
		joined = strings.Trim(dirRel, "/") + "/" + fileName
	}
	_, target, cleanRel, err := m.ResolvePath(instanceName, dbName, joined)
	if err != nil {
		return "", 0, err
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o777); err != nil {
		return "", 0, err
	}
	fixPathPerm(filepath.Dir(target), true)
	f, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o666)
	if err != nil {
		return "", 0, err
	}
	n, copyErr := io.Copy(f, r)
	closeErr := f.Close()
	if copyErr != nil {
		return "", n, copyErr
	}
	if closeErr != nil {
		return "", n, closeErr
	}
	fixPathPerm(target, false)
	return cleanRel, n, nil
}

// Delete removes a file, subdirectory, or entire database filestore.
func (m *Manager) Delete(instanceName, dbName, relPath string) error {
	_, target, _, err := m.ResolvePath(instanceName, dbName, relPath)
	if err != nil {
		return err
	}
	if _, err := os.Stat(target); os.IsNotExist(err) {
		return nil
	}
	return os.RemoveAll(target)
}

// StreamDirAsZip streams a filestore directory as a ZIP archive to w.
func (m *Manager) StreamDirAsZip(dirPath string, w io.Writer) error {
	zw := zip.NewWriter(w)
	defer zw.Close()

	return filepath.Walk(dirPath, func(p string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() {
			return err
		}
		rel, err := filepath.Rel(dirPath, p)
		if err != nil {
			return err
		}
		hdr, err := zip.FileInfoHeader(info)
		if err != nil {
			return err
		}
		hdr.Name = filepath.ToSlash(rel)
		hdr.Method = zip.Deflate
		ew, err := zw.CreateHeader(hdr)
		if err != nil {
			return err
		}
		f, err := os.Open(p)
		if err != nil {
			return err
		}
		_, copyErr := io.Copy(ew, f)
		f.Close()
		return copyErr
	})
}

// StageAndInspectArchive saves an uploaded .zip / .tar.gz / .tgz archive to staging
// and automatically detects the Odoo filestore root path and database name inside it.
func (m *Manager) StageAndInspectArchive(instanceID, origName string, r io.Reader) (*InspectResult, error) {
	m.cleanupExpiredStaging()

	format, err := detectArchiveFormat(origName)
	if err != nil {
		return nil, err
	}
	_ = os.MkdirAll(m.stagingDir, 0o755)
	stagingID := randomHex(8)
	ext := ".zip"
	if format == "tar.gz" {
		ext = ".tar.gz"
	}
	stagePath := filepath.Join(m.stagingDir, "stage-"+stagingID+ext)
	f, err := os.OpenFile(stagePath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return nil, err
	}
	if _, err := io.Copy(f, r); err != nil {
		f.Close()
		_ = os.Remove(stagePath)
		return nil, err
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(stagePath)
		return nil, err
	}

	entries, err := listArchiveEntries(stagePath, format)
	if err != nil {
		_ = os.Remove(stagePath)
		return nil, fmt.Errorf("failed reading archive: %w", err)
	}

	res := detectFilestoreInEntries(entries)
	res.StagingID = stagingID
	res.FileName = filepath.Base(origName)
	res.ArchiveFormat = format

	m.mu.Lock()
	m.staged[stagingID] = &stagedUpload{
		id:         stagingID,
		instanceID: instanceID,
		filePath:   stagePath,
		result:     res,
		createdAt:  time.Now(),
	}
	m.mu.Unlock()

	return &res, nil
}

// DiscardStaging removes a previously staged archive (e.g., when user cancels restore).
func (m *Manager) DiscardStaging(instanceID, stagingID string) {
	m.mu.Lock()
	st, ok := m.staged[stagingID]
	if ok && st.instanceID == instanceID {
		delete(m.staged, stagingID)
	} else {
		ok = false
	}
	m.mu.Unlock()
	if ok {
		_ = os.Remove(st.filePath)
	}
}

// ApplyStagedRestore extracts the auto-detected filestore from a staged archive into
// <instance>/data/filestore/<targetDB>, using either "merge" (default) or "replace".
func (m *Manager) ApplyStagedRestore(instanceID, instanceName, stagingID, targetDB, mode string) (*RestoreResult, error) {
	if !isValidDBName(targetDB) {
		return nil, fmt.Errorf("invalid target database name: %q", targetDB)
	}
	mode = strings.ToLower(strings.TrimSpace(mode))
	if mode == "" {
		mode = "merge"
	}
	if mode != "merge" && mode != "replace" {
		return nil, fmt.Errorf("invalid restore mode %q (expected merge or replace)", mode)
	}

	m.mu.Lock()
	st, ok := m.staged[stagingID]
	if ok && st.instanceID == instanceID {
		delete(m.staged, stagingID)
	} else {
		ok = false
	}
	m.mu.Unlock()
	if !ok {
		return nil, fmt.Errorf("staged filestore upload not found or expired — please upload the archive again")
	}
	defer os.Remove(st.filePath)

	dbRoot, _, _, err := m.ResolvePath(instanceName, targetDB, "")
	if err != nil {
		return nil, err
	}
	if mode == "replace" {
		if err := os.RemoveAll(dbRoot); err != nil {
			return nil, fmt.Errorf("failed clearing existing filestore: %w", err)
		}
	}
	if err := os.MkdirAll(dbRoot, 0o777); err != nil {
		return nil, err
	}

	files, bytes, err := extractFilestoreFromArchive(st.filePath, st.result.ArchiveFormat, st.result.DetectedPath, dbRoot)
	if err != nil {
		return nil, err
	}
	_, _, _ = m.FixPermissions(instanceName, targetDB)
	return &RestoreResult{
		TargetDB:      targetDB,
		Mode:          mode,
		DetectedPath:  st.result.DetectedPath,
		RestoredFiles: files,
		RestoredBytes: bytes,
		TargetDir:     "/var/lib/odoo/filestore/" + targetDB,
	}, nil
}

func (m *Manager) cleanupExpiredStaging() {
	cutoff := time.Now().Add(-2 * time.Hour)
	var expired []string
	m.mu.Lock()
	for id, st := range m.staged {
		if st.createdAt.Before(cutoff) {
			expired = append(expired, st.filePath)
			delete(m.staged, id)
		}
	}
	m.mu.Unlock()
	for _, p := range expired {
		_ = os.Remove(p)
	}
}

type archiveEntry struct {
	name  string
	size  int64
	isDir bool
}

func detectArchiveFormat(fileName string) (string, error) {
	lower := strings.ToLower(strings.TrimSpace(fileName))
	switch {
	case strings.HasSuffix(lower, ".zip"):
		return "zip", nil
	case strings.HasSuffix(lower, ".tar.gz"), strings.HasSuffix(lower, ".tgz"):
		return "tar.gz", nil
	default:
		return "", fmt.Errorf("unsupported archive format: expected .zip, .tar.gz, or .tgz")
	}
}

func listArchiveEntries(archivePath, format string) ([]archiveEntry, error) {
	if format == "zip" {
		zr, err := zip.OpenReader(archivePath)
		if err != nil {
			return nil, err
		}
		defer zr.Close()
		out := make([]archiveEntry, 0, len(zr.File))
		for _, f := range zr.File {
			out = append(out, archiveEntry{
				name:  normalizeArchivePath(f.Name),
				size:  int64(f.UncompressedSize64),
				isDir: f.FileInfo().IsDir() || strings.HasSuffix(f.Name, "/"),
			})
		}
		return out, nil
	}

	f, err := os.Open(archivePath)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	gr, err := gzip.NewReader(f)
	if err != nil {
		return nil, err
	}
	defer gr.Close()
	tr := tar.NewReader(gr)
	var out []archiveEntry
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		out = append(out, archiveEntry{
			name:  normalizeArchivePath(hdr.Name),
			size:  hdr.Size,
			isDir: hdr.Typeflag == tar.TypeDir,
		})
	}
	return out, nil
}

func normalizeArchivePath(raw string) string {
	s := strings.ReplaceAll(raw, "\\", "/")
	s = strings.TrimPrefix(s, "./")
	s = strings.TrimPrefix(s, "/")
	s = path.Clean(s)
	if s == "." {
		return ""
	}
	return s
}

func isTwoCharHex(s string) bool {
	if len(s) != 2 {
		return false
	}
	for i := 0; i < 2; i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

// detectFilestoreInEntries inspects archive entries to locate the Odoo filestore root
// (parent directory containing 2-char hex bucket folders 00..ff) and infer DB name if present.
func detectFilestoreInEntries(entries []archiveEntry) InspectResult {
	type bucketStats struct {
		buckets map[string]struct{}
		files   int64
		size    int64
		samples []string
	}
	candidates := make(map[string]*bucketStats)

	for _, e := range entries {
		if e.isDir || e.name == "" {
			continue
		}
		parts := strings.Split(e.name, "/")
		if len(parts) < 2 {
			continue
		}
		// Match .../<2-hex>/<filename>
		bucket := strings.ToLower(parts[len(parts)-2])
		if !isTwoCharHex(bucket) {
			continue
		}
		prefix := strings.Join(parts[:len(parts)-2], "/")
		st, ok := candidates[prefix]
		if !ok {
			st = &bucketStats{buckets: make(map[string]struct{})}
			candidates[prefix] = st
		}
		st.buckets[bucket] = struct{}{}
		st.files++
		st.size += e.size
		if len(st.samples) < 5 {
			st.samples = append(st.samples, bucket+"/"+parts[len(parts)-1])
		}
	}

	if len(candidates) > 0 {
		bestPrefix := ""
		var best *bucketStats
		for pfx, st := range candidates {
			if best == nil || st.files > best.files || (st.files == best.files && len(st.buckets) > len(best.buckets)) {
				bestPrefix = pfx
				best = st
			}
		}
		detectedDB := inferDBNameFromPrefix(bestPrefix)
		return InspectResult{
			DetectedPath:    bestPrefix,
			DetectedDBName:  detectedDB,
			IsOdooFilestore: true,
			HexBuckets:      len(best.buckets),
			FileCount:       best.files,
			TotalSize:       best.size,
			SampleFiles:     best.samples,
		}
	}

	// Fallback: no hex buckets detected — inspect top-level folder if uniform
	var totalFiles, totalSize int64
	var samples []string
	topDirs := make(map[string]struct{})
	for _, e := range entries {
		if e.isDir || e.name == "" {
			continue
		}
		totalFiles++
		totalSize += e.size
		if len(samples) < 5 {
			samples = append(samples, e.name)
		}
		parts := strings.Split(e.name, "/")
		if len(parts) > 1 {
			topDirs[parts[0]] = struct{}{}
		} else {
			topDirs[""] = struct{}{}
		}
	}
	fallbackPrefix := ""
	if len(topDirs) == 1 {
		for k := range topDirs {
			fallbackPrefix = k
		}
	}
	return InspectResult{
		DetectedPath:    fallbackPrefix,
		DetectedDBName:  inferDBNameFromPrefix(fallbackPrefix),
		IsOdooFilestore: false,
		FileCount:       totalFiles,
		TotalSize:       totalSize,
		SampleFiles:     samples,
	}
}

func inferDBNameFromPrefix(prefix string) string {
	if prefix == "" {
		return ""
	}
	parts := strings.Split(prefix, "/")
	last := parts[len(parts)-1]
	lower := strings.ToLower(last)
	// Generic wrapper names are not database names
	switch lower {
	case "filestore", "data", "odoo", "backup", "backups", "files", ".":
		return ""
	}
	if isValidDBName(last) {
		return last
	}
	return ""
}

func extractFilestoreFromArchive(archivePath, format, prefix, dstRoot string) (int64, int64, error) {
	prefixSlash := ""
	if prefix != "" {
		prefixSlash = strings.Trim(prefix, "/") + "/"
	}

	var count, totalBytes int64

	writeEntry := func(rawName string, r io.Reader) error {
		norm := normalizeArchivePath(rawName)
		if norm == "" {
			return nil
		}
		rel := norm
		if prefixSlash != "" {
			if !strings.HasPrefix(norm, prefixSlash) {
				return nil
			}
			rel = strings.TrimPrefix(norm, prefixSlash)
		}
		if rel == "" {
			return nil
		}
		cleaned := filepath.Clean(filepath.FromSlash(rel))
		if cleaned == "." || cleaned == ".." || strings.HasPrefix(cleaned, ".."+string(filepath.Separator)) || filepath.IsAbs(cleaned) {
			return nil
		}
		dstPath := filepath.Join(dstRoot, cleaned)
		if !strings.HasPrefix(dstPath, dstRoot+string(filepath.Separator)) {
			return nil
		}
		if err := os.MkdirAll(filepath.Dir(dstPath), 0o777); err != nil {
			return err
		}
		out, err := os.OpenFile(dstPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o666)
		if err != nil {
			return err
		}
		n, copyErr := io.Copy(out, r)
		closeErr := out.Close()
		if copyErr != nil {
			return copyErr
		}
		if closeErr != nil {
			return closeErr
		}
		count++
		totalBytes += n
		return nil
	}

	if format == "zip" {
		zr, err := zip.OpenReader(archivePath)
		if err != nil {
			return 0, 0, err
		}
		defer zr.Close()
		for _, f := range zr.File {
			if f.FileInfo().IsDir() || strings.HasSuffix(f.Name, "/") {
				continue
			}
			rc, err := f.Open()
			if err != nil {
				return count, totalBytes, err
			}
			wErr := writeEntry(f.Name, rc)
			rc.Close()
			if wErr != nil {
				return count, totalBytes, wErr
			}
		}
		return count, totalBytes, nil
	}

	f, err := os.Open(archivePath)
	if err != nil {
		return 0, 0, err
	}
	defer f.Close()
	gr, err := gzip.NewReader(f)
	if err != nil {
		return 0, 0, err
	}
	defer gr.Close()
	tr := tar.NewReader(gr)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return count, totalBytes, err
		}
		if hdr.Typeflag != tar.TypeReg {
			continue
		}
		if err := writeEntry(hdr.Name, tr); err != nil {
			return count, totalBytes, err
		}
	}
	return count, totalBytes, nil
}

// fixPathPerm applies unmasked permissions (0777 for dirs, 0666 for files) and best-effort
// odoo container ownership (101:101) so the Odoo process can always stat/read/write filestore files.
func fixPathPerm(p string, isDir bool) {
	if isDir {
		_ = os.Chmod(p, 0o777)
	} else {
		_ = os.Chmod(p, 0o666)
	}
	_ = os.Chown(p, 101, 101)
}

// FixPermissions recursively fixes permissions and ownership for a database filestore
// (or the entire instance filestore if dbName is empty), including parent data/filestore dirs.
func (m *Manager) FixPermissions(instanceName, dbName string) (dirsFixed int64, filesFixed int64, err error) {
	dataDir := filepath.Join(m.instancesDir, instanceName, "data")
	fsRoot := m.filestoreRoot(instanceName)

	if _, sErr := os.Stat(dataDir); sErr == nil {
		fixPathPerm(dataDir, true)
	}
	if _, sErr := os.Stat(fsRoot); sErr == nil {
		fixPathPerm(fsRoot, true)
	}

	target := fsRoot
	if strings.TrimSpace(dbName) != "" {
		_, resolved, _, rErr := m.ResolvePath(instanceName, dbName, "")
		if rErr != nil {
			return 0, 0, rErr
		}
		target = resolved
	}
	if _, sErr := os.Stat(target); os.IsNotExist(sErr) {
		return 0, 0, nil
	}

	err = filepath.WalkDir(target, func(p string, d os.DirEntry, wErr error) error {
		if wErr != nil {
			return nil
		}
		if d.IsDir() {
			fixPathPerm(p, true)
			dirsFixed++
		} else {
			fixPathPerm(p, false)
			filesFixed++
		}
		return nil
	})
	return dirsFixed, filesFixed, err
}

func randomHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
