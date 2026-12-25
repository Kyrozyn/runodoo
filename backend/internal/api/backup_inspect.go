package api

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/runodoo/runodoo/internal/backup"
	"github.com/runodoo/runodoo/internal/models"
)

type inspectedUpload struct {
	Path      string
	FileName  string
	CreatedAt time.Time
}

var (
	inspectedUploadsMu sync.Mutex
	inspectedUploads   = map[string]inspectedUpload{}
)

func pruneOldInspectedUploads() {
	cutoff := time.Now().Add(-2 * time.Hour)
	inspectedUploadsMu.Lock()
	defer inspectedUploadsMu.Unlock()
	for tok, entry := range inspectedUploads {
		if entry.CreatedAt.Before(cutoff) {
			_ = os.Remove(entry.Path)
			delete(inspectedUploads, tok)
		}
	}
}

func (s *Server) handleInspectBackup(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	st := s.store.Get()
	for _, b := range st.Backups {
		if b.ID == id {
			info, err := s.backup.InspectBackupZip(b.FilePath, b.ID, b.FileName, "")
			if err != nil {
				writeErr(w, http.StatusBadRequest, err.Error())
				return
			}
			writeJSON(w, http.StatusOK, info)
			return
		}
	}
	writeErr(w, http.StatusNotFound, "backup not found")
}

func (s *Server) handleUploadInspectBackup(w http.ResponseWriter, r *http.Request) {
	pruneOldInspectedUploads()
	if err := r.ParseMultipartForm(1024 << 20); err != nil {
		writeErr(w, http.StatusBadRequest, "failed parsing multipart upload: "+err.Error())
		return
	}
	file, hdr, err := r.FormFile("file")
	if err != nil {
		writeErr(w, http.StatusBadRequest, "file field is required")
		return
	}
	defer file.Close()

	ext := strings.ToLower(filepath.Ext(hdr.Filename))
	switch ext {
	case ".zip", ".sql", ".dump", ".backup":
	default:
		writeErr(w, http.StatusBadRequest, "unsupported file format: expected .zip, .sql, .dump, or .backup")
		return
	}

	tmp, err := os.CreateTemp("", "runodoo-inspect-*"+ext)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	tmpPath := tmp.Name()
	if _, err := io.Copy(tmp, file); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		writeErr(w, http.StatusInternalServerError, "failed saving upload: "+err.Error())
		return
	}
	_ = tmp.Close()

	b := make([]byte, 12)
	_, _ = rand.Read(b)
	token := hex.EncodeToString(b)

	info, err := s.backup.InspectBackupZip(tmpPath, "", hdr.Filename, token)
	if err != nil {
		_ = os.Remove(tmpPath)
		writeErr(w, http.StatusBadRequest, "failed analyzing backup archive: "+err.Error())
		return
	}

	inspectedUploadsMu.Lock()
	inspectedUploads[token] = inspectedUpload{
		Path:      tmpPath,
		FileName:  hdr.Filename,
		CreatedAt: time.Now(),
	}
	inspectedUploadsMu.Unlock()

	writeJSON(w, http.StatusOK, info)
}

func (s *Server) handleDiscardInspectedUpload(w http.ResponseWriter, r *http.Request) {
	token := r.PathValue("token")
	inspectedUploadsMu.Lock()
	entry, ok := inspectedUploads[token]
	if ok {
		delete(inspectedUploads, token)
	}
	inspectedUploadsMu.Unlock()
	if ok {
		_ = os.Remove(entry.Path)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleRestoreUploadedBackup(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Token             string `json:"token"`
		InstanceID        string `json:"instanceId"`
		TargetDBName      string `json:"targetDbName"`
		Neutralize        bool   `json:"neutralize"`
		SkipIndexes       bool   `json:"skipIndexes"`
		SkipUniqueIndexes bool   `json:"skipUniqueIndexes"`
		ParallelJobs      int    `json:"parallelJobs"`
		ParallelSQL       bool   `json:"parallelSql"`
		RestoreDB         *bool  `json:"restoreDb"`
		RestoreFilestore  *bool  `json:"restoreFilestore"`
		RestoreAddons     *bool  `json:"restoreAddons"`
		AddonConflictMode string `json:"addonConflictMode"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if strings.TrimSpace(body.Token) == "" {
		writeErr(w, http.StatusBadRequest, "upload token is required")
		return
	}
	inst, ok := s.store.FindInstance(body.InstanceID)
	if !ok {
		writeErr(w, http.StatusNotFound, "target instance not found")
		return
	}

	inspectedUploadsMu.Lock()
	entry, found := inspectedUploads[body.Token]
	if found {
		delete(inspectedUploads, body.Token)
	}
	inspectedUploadsMu.Unlock()
	if !found {
		writeErr(w, http.StatusNotFound, "uploaded backup session expired or not found; please re-upload the archive")
		return
	}

	job, err := s.backup.EnqueueRestore(inst, entry.Path, strings.TrimSpace(body.TargetDBName), "upload-restore", "", entry.FileName, true, backup.RestoreOptions{
		Neutralize:        body.Neutralize,
		SkipIndexes:       body.SkipIndexes,
		SkipUniqueIndexes: body.SkipUniqueIndexes,
		ParallelJobs:      body.ParallelJobs,
		ParallelSQL:       body.ParallelSQL,
		RestoreDB:         body.RestoreDB,
		RestoreFilestore:  body.RestoreFilestore,
		RestoreAddons:     body.RestoreAddons,
		AddonConflictMode: body.AddonConflictMode,
	})
	if err != nil {
		_ = os.Remove(entry.Path)
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	// Ensure models package stays referenced cleanly if refactored
	_ = models.BackupJobRestore
	writeJSON(w, http.StatusAccepted, job)
}
