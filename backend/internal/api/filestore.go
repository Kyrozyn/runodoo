package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

func (s *Server) handleFilestoreDatabases(w http.ResponseWriter, r *http.Request) {
	inst, ok := s.store.FindInstance(r.PathValue("id"))
	if !ok {
		writeErr(w, http.StatusNotFound, "instance not found")
		return
	}
	var pgNames []string
	if dbs, err := s.db.ListInstanceDatabases(r.Context(), inst); err == nil {
		for _, d := range dbs {
			pgNames = append(pgNames, d.Name)
		}
	}
	list, err := s.filestore.ListDatabases(inst.Name, pgNames)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleFilestoreList(w http.ResponseWriter, r *http.Request) {
	inst, ok := s.store.FindInstance(r.PathValue("id"))
	if !ok {
		writeErr(w, http.StatusNotFound, "instance not found")
		return
	}
	dbName := strings.TrimSpace(r.URL.Query().Get("db"))
	relPath := r.URL.Query().Get("path")
	entries, cleanRel, err := s.filestore.ListDir(inst.Name, dbName, relPath)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"db":      dbName,
		"path":    cleanRel,
		"entries": entries,
	})
}

func (s *Server) handleFilestoreMkdir(w http.ResponseWriter, r *http.Request) {
	inst, ok := s.store.FindInstance(r.PathValue("id"))
	if !ok {
		writeErr(w, http.StatusNotFound, "instance not found")
		return
	}
	var body struct {
		DB   string `json:"db"`
		Path string `json:"path"`
		Name string `json:"name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request body")
		return
	}
	created, err := s.filestore.Mkdir(inst.Name, body.DB, body.Path, body.Name)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"ok": true, "path": created})
}

func (s *Server) handleFilestoreUpload(w http.ResponseWriter, r *http.Request) {
	inst, ok := s.store.FindInstance(r.PathValue("id"))
	if !ok {
		writeErr(w, http.StatusNotFound, "instance not found")
		return
	}
	if err := r.ParseMultipartForm(256 << 20); err != nil {
		writeErr(w, http.StatusBadRequest, "failed parsing multipart upload: "+err.Error())
		return
	}
	dbName := strings.TrimSpace(r.FormValue("db"))
	dirRel := r.FormValue("path")

	files := r.MultipartForm.File["files"]
	if len(files) == 0 {
		files = r.MultipartForm.File["file"]
	}
	if len(files) == 0 {
		writeErr(w, http.StatusBadRequest, "no files provided")
		return
	}

	var uploaded int
	var totalBytes int64
	for _, hdr := range files {
		f, err := hdr.Open()
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		_, n, err := s.filestore.SaveFile(inst.Name, dbName, dirRel, hdr.Filename, f)
		f.Close()
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		uploaded++
		totalBytes += n
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"uploaded":   uploaded,
		"totalBytes": totalBytes,
	})
}

func (s *Server) handleFilestoreDownload(w http.ResponseWriter, r *http.Request) {
	inst, ok := s.store.FindInstance(r.PathValue("id"))
	if !ok {
		writeErr(w, http.StatusNotFound, "instance not found")
		return
	}
	dbName := strings.TrimSpace(r.URL.Query().Get("db"))
	relPath := r.URL.Query().Get("path")
	_, target, cleanRel, err := s.filestore.ResolvePath(inst.Name, dbName, relPath)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	info, err := os.Stat(target)
	if err != nil {
		writeErr(w, http.StatusNotFound, "filestore path not found")
		return
	}
	if !info.IsDir() {
		w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", filepath.Base(target)))
		http.ServeFile(w, r, target)
		return
	}
	zipName := dbName + "-filestore.zip"
	if cleanRel != "" {
		zipName = filepath.Base(target) + ".zip"
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", zipName))
	_ = s.filestore.StreamDirAsZip(target, w)
}

func (s *Server) handleFilestoreDelete(w http.ResponseWriter, r *http.Request) {
	inst, ok := s.store.FindInstance(r.PathValue("id"))
	if !ok {
		writeErr(w, http.StatusNotFound, "instance not found")
		return
	}
	dbName := strings.TrimSpace(r.URL.Query().Get("db"))
	relPath := r.URL.Query().Get("path")
	if err := s.filestore.Delete(inst.Name, dbName, relPath); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleFilestoreInspect(w http.ResponseWriter, r *http.Request) {
	inst, ok := s.store.FindInstance(r.PathValue("id"))
	if !ok {
		writeErr(w, http.StatusNotFound, "instance not found")
		return
	}
	if err := r.ParseMultipartForm(1024 << 20); err != nil {
		writeErr(w, http.StatusBadRequest, "failed parsing archive upload: "+err.Error())
		return
	}
	file, hdr, err := r.FormFile("file")
	if err != nil {
		writeErr(w, http.StatusBadRequest, "file field is required")
		return
	}
	defer file.Close()

	res, err := s.filestore.StageAndInspectArchive(inst.ID, hdr.Filename, file)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleFilestoreRestoreApply(w http.ResponseWriter, r *http.Request) {
	inst, ok := s.store.FindInstance(r.PathValue("id"))
	if !ok {
		writeErr(w, http.StatusNotFound, "instance not found")
		return
	}
	var body struct {
		StagingID string `json:"stagingId"`
		TargetDB  string `json:"targetDb"`
		Mode      string `json:"mode"` // "merge" | "replace"
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request body")
		return
	}
	res, err := s.filestore.ApplyStagedRestore(inst.ID, inst.Name, body.StagingID, body.TargetDB, body.Mode)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleFilestoreDiscardStaging(w http.ResponseWriter, r *http.Request) {
	inst, ok := s.store.FindInstance(r.PathValue("id"))
	if !ok {
		writeErr(w, http.StatusNotFound, "instance not found")
		return
	}
	s.filestore.DiscardStaging(inst.ID, r.PathValue("stagingId"))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleFilestoreFixPermissions(w http.ResponseWriter, r *http.Request) {
	inst, ok := s.store.FindInstance(r.PathValue("id"))
	if !ok {
		writeErr(w, http.StatusNotFound, "instance not found")
		return
	}
	var body struct {
		DB string `json:"db"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	dirs, files, err := s.filestore.FixPermissions(inst.Name, body.DB)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"dirsFixed":  dirs,
		"filesFixed": files,
	})
}
