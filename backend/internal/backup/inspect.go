package backup

import (
	"archive/zip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/runodoo/runodoo/internal/addons"
	"github.com/runodoo/runodoo/internal/models"
)

type backupManifestAddon struct {
	Name        string `json:"name"`
	SourceType  string `json:"sourceType,omitempty"`
	GitURL      string `json:"gitUrl,omitempty"`
	GitBranch   string `json:"gitBranch,omitempty"`
	ModuleCount int    `json:"moduleCount,omitempty"`
}

type backupManifest struct {
	OdooDump   string                `json:"odoo_dump,omitempty"`
	DBName     string                `json:"db_name,omitempty"`
	Version    string                `json:"version,omitempty"`
	CreatedBy  string                `json:"created_by,omitempty"`
	Timestamp  string                `json:"timestamp,omitempty"`
	BackupMode string                `json:"backup_mode,omitempty"`
	HasAddons  bool                  `json:"has_addons,omitempty"`
	Addons     []backupManifestAddon `json:"addons,omitempty"`
}

// InspectBackupZip analyzes a backup archive (.zip, .sql, .dump, or .backup) without modifying state.
func (m *Manager) InspectBackupZip(archivePath, backupID, fileName, token string) (*models.BackupInspection, error) {
	fi, err := os.Stat(archivePath)
	if err != nil {
		return nil, fmt.Errorf("backup archive not found: %w", err)
	}
	if fileName == "" {
		fileName = filepath.Base(archivePath)
	}
	res := &models.BackupInspection{
		Token:      token,
		BackupID:   backupID,
		FileName:   fileName,
		SizeBytes:  fi.Size(),
		BackupMode: "unknown",
		Addons:     []models.BackupInspectionAddon{},
	}

	ext := strings.ToLower(filepath.Ext(archivePath))
	switch ext {
	case ".sql", ".dump", ".backup":
		res.HasDB = true
		res.DBDumpSize = fi.Size()
		res.BackupMode = "standard"
		return res, nil
	}

	zr, err := zip.OpenReader(archivePath)
	if err != nil {
		return nil, fmt.Errorf("failed opening zip archive: %w", err)
	}
	defer zr.Close()

	// Build lookup of existing addon repo names
	existingRepos := map[string]bool{}
	for _, r := range m.store.Get().AddonRepos {
		existingRepos[strings.ToLower(strings.TrimSpace(r.Name))] = true
		if r.LocalPath != "" {
			existingRepos[strings.ToLower(filepath.Base(r.LocalPath))] = true
		}
	}

	var manifest backupManifest
	manifestMeta := map[string]backupManifestAddon{}
	addonMap := map[string]*models.BackupInspectionAddon{}

	for _, f := range zr.File {
		name := filepath.ToSlash(strings.TrimPrefix(f.Name, "./"))
		if name == "" || f.FileInfo().IsDir() {
			continue
		}
		if name == "manifest.json" {
			rc, err := f.Open()
			if err == nil {
				_ = json.NewDecoder(rc).Decode(&manifest)
				_ = rc.Close()
				res.DBName = strings.TrimSpace(manifest.DBName)
				res.OdooVersion = strings.TrimSpace(manifest.Version)
				res.CreatedBy = strings.TrimSpace(manifest.CreatedBy)
				res.CreatedAt = strings.TrimSpace(manifest.Timestamp)
				for _, am := range manifest.Addons {
					key := strings.TrimSpace(am.Name)
					if key != "" {
						manifestMeta[key] = am
					}
				}
			}
			continue
		}

		size := int64(f.UncompressedSize64)
		if name == "dump.sql" || strings.HasSuffix(strings.ToLower(name), ".dump") || strings.HasSuffix(strings.ToLower(name), ".backup") {
			if !strings.Contains(name, "/") {
				res.HasDB = true
				res.DBDumpSize += size
				continue
			}
		}

		if strings.HasPrefix(name, "filestore/") {
			res.HasFilestore = true
			res.FilestoreFiles++
			res.FilestoreSize += size
			continue
		}

		if strings.HasPrefix(name, "addons/") {
			rel := strings.TrimPrefix(name, "addons/")
			parts := strings.SplitN(rel, "/", 2)
			if len(parts) < 2 || strings.TrimSpace(parts[0]) == "" {
				continue
			}
			repoName := parts[0]
			entry, ok := addonMap[repoName]
			if !ok {
				meta := manifestMeta[repoName]
				entry = &models.BackupInspectionAddon{
					Name:         repoName,
					SourceType:   meta.SourceType,
					GitURL:       meta.GitURL,
					GitBranch:    meta.GitBranch,
					AlreadyExist: existingRepos[strings.ToLower(repoName)],
				}
				addonMap[repoName] = entry
			}
			entry.FileCount++
			entry.SizeBytes += size
			if parts[1] == ".git" || strings.HasPrefix(parts[1], ".git/") {
				entry.HasGit = true
			}
			res.HasAddons = true
			res.AddonsFiles++
			res.AddonsSize += size
		}
	}

	keys := make([]string, 0, len(addonMap))
	for k := range addonMap {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		e := addonMap[k]
		if e.SourceType == "" {
			if e.HasGit {
				e.SourceType = "git"
			} else {
				e.SourceType = "zip"
			}
		}
		res.Addons = append(res.Addons, *e)
	}

	switch {
	case res.HasDB && res.HasAddons:
		res.BackupMode = "full"
	case res.HasDB:
		res.BackupMode = "standard"
	case res.HasAddons:
		res.BackupMode = "addons_only"
	case res.HasFilestore:
		res.BackupMode = "filestore_only"
	default:
		res.BackupMode = "unknown"
	}

	return res, nil
}

// addAddonRepoToZip recursively archives an addon repository directory including its .git/ folder.
func addAddonRepoToZip(zw *zip.Writer, repo models.AddonRepo, zipPrefix string) error {
	if repo.LocalPath == "" {
		return nil
	}
	info, err := os.Stat(repo.LocalPath)
	if err != nil || !info.IsDir() {
		return fmt.Errorf("addon path %q not found", repo.LocalPath)
	}
	return filepath.Walk(repo.LocalPath, func(path string, fi os.FileInfo, walkErr error) error {
		if walkErr != nil {
			return nil
		}
		if fi.IsDir() {
			return nil
		}
		if fi.Mode()&os.ModeSymlink != 0 {
			return nil
		}
		if !fi.Mode().IsRegular() {
			return nil
		}
		rel, err := filepath.Rel(repo.LocalPath, path)
		if err != nil {
			return nil
		}
		zipName := zipPrefix + "/" + filepath.ToSlash(rel)
		hdr, err := zip.FileInfoHeader(fi)
		if err != nil {
			return err
		}
		hdr.Name = zipName
		hdr.Method = zip.Deflate
		w, err := zw.CreateHeader(hdr)
		if err != nil {
			return err
		}
		f, err := os.Open(path)
		if err != nil {
			return err
		}
		_, err = io.Copy(w, f)
		_ = f.Close()
		return err
	})
}

func addonRepoFolderName(repo models.AddonRepo) string {
	base := strings.TrimSpace(filepath.Base(repo.LocalPath))
	if base != "" && base != "." && base != "/" {
		return base
	}
	return sanitizeAddonFolderName(repo.Name)
}

func sanitizeAddonFolderName(s string) string {
	s = strings.TrimSpace(s)
	s = strings.Map(func(r rune) rune {
		switch {
		case (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == '.':
			return r
		default:
			return '-'
		}
	}, s)
	s = strings.Trim(s, "-.")
	if s == "" {
		return "addons"
	}
	return s
}

func (m *Manager) restoreAddonsFromZip(
	ctx context.Context,
	inst models.OdooInstance,
	archivePath string,
	conflictMode string,
	setStep func(string),
	addLog func(string),
) ([]string, error) {
	conflictMode = strings.ToLower(strings.TrimSpace(conflictMode))
	if conflictMode != "skip" && conflictMode != "copy" && conflictMode != "overwrite" {
		conflictMode = "overwrite"
	}

	zr, err := zip.OpenReader(archivePath)
	if err != nil {
		return nil, fmt.Errorf("failed opening backup archive for addons restore: %w", err)
	}
	defer zr.Close()

	// Parse manifest metadata if present
	var manifest backupManifest
	manifestMeta := map[string]backupManifestAddon{}
	repoFiles := map[string][]*zip.File{}
	repoHasGit := map[string]bool{}

	for _, f := range zr.File {
		name := filepath.ToSlash(strings.TrimPrefix(f.Name, "./"))
		if name == "manifest.json" {
			if rc, oErr := f.Open(); oErr == nil {
				_ = json.NewDecoder(rc).Decode(&manifest)
				_ = rc.Close()
				for _, am := range manifest.Addons {
					if strings.TrimSpace(am.Name) != "" {
						manifestMeta[strings.TrimSpace(am.Name)] = am
					}
				}
			}
			continue
		}
		if !strings.HasPrefix(name, "addons/") || f.FileInfo().IsDir() {
			continue
		}
		rel := strings.TrimPrefix(name, "addons/")
		parts := strings.SplitN(rel, "/", 2)
		if len(parts) < 2 || strings.TrimSpace(parts[0]) == "" {
			continue
		}
		repoName := sanitizeAddonFolderName(parts[0])
		if parts[1] == ".git" || strings.HasPrefix(parts[1], ".git/") {
			repoHasGit[repoName] = true
		}
		repoFiles[repoName] = append(repoFiles[repoName], f)
	}

	if len(repoFiles) == 0 {
		addLog("No addons/ directory entries found in archive — skipping addons restore.")
		return nil, nil
	}

	if err := os.MkdirAll(m.cfg.AddonsDir(), 0o755); err != nil {
		return nil, err
	}

	repoNames := make([]string, 0, len(repoFiles))
	for k := range repoFiles {
		repoNames = append(repoNames, k)
	}
	sort.Strings(repoNames)

	attachedIDs := make([]string, 0, len(repoNames))
	ts := time.Now().Format("20060102-150405")

	for _, repoName := range repoNames {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		files := repoFiles[repoName]
		meta := manifestMeta[repoName]

		// Look for existing repo by name or folder basename
		st := m.store.Get()
		var existing *models.AddonRepo
		for i := range st.AddonRepos {
			r := st.AddonRepos[i]
			if strings.EqualFold(r.Name, repoName) || strings.EqualFold(filepath.Base(r.LocalPath), repoName) {
				rc := r
				existing = &rc
				break
			}
		}

		targetFolderName := repoName
		targetPath := filepath.Join(m.cfg.AddonsDir(), targetFolderName)
		_, statErr := os.Stat(targetPath)
		dirExists := statErr == nil

		if existing != nil || dirExists {
			switch conflictMode {
			case "skip":
				setStep(fmt.Sprintf("Skipping existing addon repo '%s'...", repoName))
				addLog(fmt.Sprintf("Addon repo '%s' already exists — skipped per conflict mode.", repoName))
				if existing != nil {
					attachedIDs = append(attachedIDs, existing.ID)
				}
				continue
			case "copy":
				targetFolderName = fmt.Sprintf("%s-restored-%s", repoName, ts)
				targetPath = filepath.Join(m.cfg.AddonsDir(), targetFolderName)
				existing = nil
				setStep(fmt.Sprintf("Restoring addon repo '%s' as copy '%s'...", repoName, targetFolderName))
			case "overwrite":
				setStep(fmt.Sprintf("Overwriting addon repo '%s'...", repoName))
				cleanAddonsRoot := filepath.Clean(m.cfg.AddonsDir()) + string(os.PathSeparator)
				cleanTarget := filepath.Clean(targetPath)
				if strings.HasPrefix(cleanTarget, cleanAddonsRoot) {
					_ = os.RemoveAll(cleanTarget)
				}
			}
		} else {
			setStep(fmt.Sprintf("Restoring addon repo '%s'...", repoName))
		}

		if err := os.MkdirAll(targetPath, 0o755); err != nil {
			return nil, fmt.Errorf("failed creating addon dir %q: %w", targetPath, err)
		}
		cleanTargetPrefix := filepath.Clean(targetPath) + string(os.PathSeparator)

		for _, f := range files {
			name := filepath.ToSlash(strings.TrimPrefix(f.Name, "./"))
			rel := strings.TrimPrefix(name, "addons/")
			parts := strings.SplitN(rel, "/", 2)
			if len(parts) < 2 {
				continue
			}
			dst := filepath.Join(targetPath, filepath.FromSlash(parts[1]))
			if !strings.HasPrefix(filepath.Clean(dst), cleanTargetPrefix) {
				continue
			}
			if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
				return nil, err
			}
			rc, err := f.Open()
			if err != nil {
				return nil, err
			}
			mode := f.Mode()
			if mode == 0 {
				mode = 0o644
			}
			out, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, mode)
			if err != nil {
				_ = rc.Close()
				return nil, err
			}
			if _, err := io.Copy(out, rc); err != nil {
				_ = out.Close()
				_ = rc.Close()
				return nil, err
			}
			_ = out.Close()
			_ = rc.Close()
		}

		modules := addons.ScanModules(targetPath)
		sourceType := meta.SourceType
		if sourceType == "" {
			if repoHasGit[repoName] {
				sourceType = "git"
			} else {
				sourceType = "zip"
			}
		}
		now := time.Now()
		var repoID string
		if existing != nil {
			repoID = existing.ID
			_ = m.store.Update(func(s *models.State) error {
				for i := range s.AddonRepos {
					if s.AddonRepos[i].ID == existing.ID {
						s.AddonRepos[i].LocalPath = targetPath
						s.AddonRepos[i].Modules = modules
						if meta.GitURL != "" {
							s.AddonRepos[i].GitURL = meta.GitURL
						}
						if meta.GitBranch != "" {
							s.AddonRepos[i].GitBranch = meta.GitBranch
						}
						s.AddonRepos[i].SourceType = sourceType
						s.AddonRepos[i].UpdatedAt = now
						break
					}
				}
				return nil
			})
		} else {
			repoID = randomID()
			newRepo := models.AddonRepo{
				ID:         repoID,
				Name:       targetFolderName,
				SourceType: sourceType,
				GitURL:     meta.GitURL,
				GitBranch:  meta.GitBranch,
				LocalPath:  targetPath,
				Modules:    modules,
				CreatedAt:  now,
				UpdatedAt:  now,
			}
			_ = m.store.Update(func(s *models.State) error {
				s.AddonRepos = append(s.AddonRepos, newRepo)
				return nil
			})
		}
		attachedIDs = append(attachedIDs, repoID)
		addLog(fmt.Sprintf("Restored addon repo '%s' (%d module(s), git=%v).", targetFolderName, len(modules), repoHasGit[repoName]))
	}

	// Merge restored repo IDs into the target instance and trigger attach hook (updates odoo.conf, container binds & remote sync)
	if len(attachedIDs) > 0 {
		currentInst, ok := m.store.FindInstance(inst.ID)
		if !ok {
			currentInst = inst
		}
		seen := map[string]bool{}
		merged := make([]string, 0, len(currentInst.AddonRepoIDs)+len(attachedIDs))
		for _, id := range currentInst.AddonRepoIDs {
			if !seen[id] {
				seen[id] = true
				merged = append(merged, id)
			}
		}
		for _, id := range attachedIDs {
			if !seen[id] {
				seen[id] = true
				merged = append(merged, id)
			}
		}

		m.mu.Lock()
		hook := m.attachAddons
		m.mu.Unlock()
		if hook != nil {
			setStep("Attaching restored addons to instance...")
			if err := hook(ctx, currentInst, merged); err != nil {
				addLog(fmt.Sprintf("Warning: addons restored to disk, but failed to attach to instance: %v", err))
			} else {
				addLog(fmt.Sprintf("Attached %d addon repo(s) to instance '%s'.", len(attachedIDs), currentInst.Name))
			}
		} else {
			_ = m.store.Update(func(s *models.State) error {
				for i := range s.Instances {
					if s.Instances[i].ID == currentInst.ID {
						s.Instances[i].AddonRepoIDs = merged
						break
					}
				}
				return nil
			})
		}
	}

	return attachedIDs, nil
}
