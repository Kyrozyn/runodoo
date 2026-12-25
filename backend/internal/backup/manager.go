package backup

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/robfig/cron/v3"
	"github.com/runodoo/runodoo/internal/config"
	"github.com/runodoo/runodoo/internal/database"
	"github.com/runodoo/runodoo/internal/docker"
	"github.com/runodoo/runodoo/internal/models"
	"github.com/runodoo/runodoo/internal/store"
	"github.com/runodoo/runodoo/internal/system"
)

type Manager struct {
	cfg    *config.Config
	store  *store.Store
	docker *docker.Client
	db     *database.Manager

	mu            sync.Mutex
	cron          *cron.Cron
	jobCh         chan string
	stopCh        chan struct{}
	extHandlers   map[string]func(ctx context.Context, setStep func(string), addLog func(string)) error
	activeCancels map[string]context.CancelFunc
	attachAddons  func(ctx context.Context, inst models.OdooInstance, repoIDs []string) error
}

// SetAddonAttachHook registers a callback used after restoring addons from a backup
// to attach the restored addon repositories to the target instance and refresh odoo.conf.
func (m *Manager) SetAddonAttachHook(fn func(ctx context.Context, inst models.OdooInstance, repoIDs []string) error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.attachAddons = fn
}

func NewManager(cfg *config.Config, st *store.Store, dc *docker.Client, dbm *database.Manager) *Manager {
	return &Manager{
		cfg:           cfg,
		store:         st,
		docker:        dc,
		db:            dbm,
		cron:          cron.New(),
		jobCh:         make(chan string, 128),
		stopCh:        make(chan struct{}),
		extHandlers:   make(map[string]func(ctx context.Context, setStep func(string), addLog func(string)) error),
		activeCancels: make(map[string]context.CancelFunc),
	}
}

// StartScheduler loads all enabled BackupSchedules into the cron runner and starts the FIFO job worker.
func (m *Manager) StartScheduler() {
	now := time.Now()
	_ = m.store.Update(func(s *models.State) error {
		for i := range s.BackupJobs {
			if s.BackupJobs[i].Status == models.BackupJobQueued || s.BackupJobs[i].Status == models.BackupJobRunning || s.BackupJobs[i].Status == models.BackupJobAwaitingAction {
				if s.BackupJobs[i].CleanupZip && s.BackupJobs[i].ZipPath != "" {
					_ = os.Remove(s.BackupJobs[i].ZipPath)
				}
				s.BackupJobs[i].Status = models.BackupJobFailed
				s.BackupJobs[i].Error = "interrupted by server restart"
				s.BackupJobs[i].Step = "Interrupted"
				s.BackupJobs[i].FinishedAt = &now
			}
		}
		return nil
	})
	go m.runWorker()
	m.ReloadSchedules()
	m.cron.Start()
}

// StopScheduler stops the background cron runner and job worker.
func (m *Manager) StopScheduler() {
	m.cron.Stop()
	select {
	case <-m.stopCh:
	default:
		close(m.stopCh)
	}
}

// ReloadSchedules rebuilds cron entries from stored schedules.
func (m *Manager) ReloadSchedules() {
	m.mu.Lock()
	defer m.mu.Unlock()

	for _, entry := range m.cron.Entries() {
		m.cron.Remove(entry.ID)
	}

	st := m.store.Get()
	for _, sched := range st.BackupSchedules {
		if !sched.Enabled {
			continue
		}
		sc := sched
		_, _ = m.cron.AddFunc(sc.CronExpression, func() {
			m.runScheduledBackup(sc)
		})
	}
}

func (m *Manager) runScheduledBackup(sc models.BackupSchedule) {
	inst, ok := m.store.FindInstance(sc.InstanceID)
	if !ok {
		now := time.Now()
		_ = m.store.Update(func(s *models.State) error {
			for i := range s.BackupSchedules {
				if s.BackupSchedules[i].ID == sc.ID {
					s.BackupSchedules[i].LastRunAt = &now
					s.BackupSchedules[i].LastStatus = "error: instance not found"
					break
				}
			}
			return nil
		})
		return
	}

	if _, err := m.EnqueueBackup(inst, sc.DBName, "scheduled", sc.ID, sc.RetentionCount, sc.IncludeAddons); err != nil {
		now := time.Now()
		_ = m.store.Update(func(s *models.State) error {
			for i := range s.BackupSchedules {
				if s.BackupSchedules[i].ID == sc.ID {
					s.BackupSchedules[i].LastRunAt = &now
					s.BackupSchedules[i].LastStatus = "error: " + err.Error()
					break
				}
			}
			return nil
		})
		return
	}

	_ = m.store.Update(func(s *models.State) error {
		for i := range s.BackupSchedules {
			if s.BackupSchedules[i].ID == sc.ID {
				s.BackupSchedules[i].LastStatus = "queued"
				break
			}
		}
		return nil
	})
}

const maxPersistedJobs = 50

// EnqueueBackup adds a backup creation job to the FIFO queue and returns immediately.
func (m *Manager) EnqueueBackup(inst models.OdooInstance, dbName, source, scheduleID string, retention int, includeAddons ...bool) (*models.BackupJob, error) {
	if strings.TrimSpace(dbName) == "" {
		return nil, fmt.Errorf("database name is required")
	}
	if source == "" {
		source = "manual"
	}
	full := len(includeAddons) > 0 && includeAddons[0]
	job := models.BackupJob{
		ID:            randomID(),
		Type:          models.BackupJobCreate,
		Source:        source,
		Status:        models.BackupJobQueued,
		InstanceID:    inst.ID,
		InstanceName:  inst.Name,
		DBName:        strings.TrimSpace(dbName),
		Step:          "Queued",
		ScheduleID:    scheduleID,
		Retention:     retention,
		IncludeAddons: full,
		CreatedAt:     time.Now(),
	}
	if err := m.enqueueJob(job); err != nil {
		return nil, err
	}
	return &job, nil
}

// EnqueueRestore adds a restore job to the FIFO queue and returns immediately.
func (m *Manager) EnqueueRestore(inst models.OdooInstance, zipPath, targetDBName, source, backupID, fileName string, cleanupZip bool, opts RestoreOptions) (*models.BackupJob, error) {
	opts = opts.normalize()
	if opts.wantDB() && strings.TrimSpace(targetDBName) == "" {
		return nil, fmt.Errorf("target database name is required")
	}
	if opts.wantDB() && opts.Neutralize {
		checkCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := m.db.EnsureOdooRunning(checkCtx, inst); err != nil {
			return nil, fmt.Errorf("cannot queue restore with neutralization: %w", err)
		}
	}
	if !opts.wantDB() && !opts.wantFilestore() && !opts.wantAddons() {
		return nil, fmt.Errorf("select at least one component to restore (database, filestore, or addons)")
	}
	if source == "" {
		source = "restore"
	}
	job := models.BackupJob{
		ID:                randomID(),
		Type:              models.BackupJobRestore,
		Source:            source,
		Status:            models.BackupJobQueued,
		InstanceID:        inst.ID,
		InstanceName:      inst.Name,
		DBName:            strings.TrimSpace(targetDBName),
		BackupID:          backupID,
		FileName:          fileName,
		Step:              "Queued",
		Neutralize:        opts.Neutralize,
		RestoreDB:         opts.RestoreDB,
		RestoreFilestore:  opts.RestoreFilestore,
		RestoreAddons:     opts.RestoreAddons,
		AddonConflictMode: opts.AddonConflictMode,
		SkipIndexes:       opts.SkipIndexes,
		SkipUniqueIndexes: opts.SkipUniqueIndexes,
		ParallelJobs:      opts.ParallelJobs,
		ParallelSQL:       opts.ParallelSQL,
		ZipPath:           zipPath,
		CleanupZip:        cleanupZip,
		CreatedAt:         time.Now(),
	}
	if err := m.enqueueJob(job); err != nil {
		return nil, err
	}
	return &job, nil
}

// EnqueueNeutralize adds an asynchronous database neutralization job to the FIFO queue and returns immediately.
func (m *Manager) EnqueueNeutralize(inst models.OdooInstance, dbName string) (*models.BackupJob, error) {
	dbName = strings.TrimSpace(dbName)
	if dbName == "" {
		return nil, fmt.Errorf("database name is required")
	}
	checkCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := m.db.EnsureOdooRunning(checkCtx, inst); err != nil {
		return nil, fmt.Errorf("cannot queue neutralization: %w", err)
	}
	job := models.BackupJob{
		ID:           randomID(),
		Type:         models.BackupJobNeutralize,
		Source:       "neutralize",
		Status:       models.BackupJobQueued,
		InstanceID:   inst.ID,
		InstanceName: inst.Name,
		DBName:       dbName,
		Neutralize:   true,
		Step:         "Queued",
		CreatedAt:    time.Now(),
	}
	if err := m.enqueueJob(job); err != nil {
		return nil, err
	}
	return &job, nil
}
func (m *Manager) EnqueueDuplicate(inst models.OdooInstance, srcDB, dstDB string) (*models.BackupJob, error) {
	srcDB = strings.TrimSpace(srcDB)
	dstDB = strings.TrimSpace(dstDB)
	if srcDB == "" || dstDB == "" {
		return nil, fmt.Errorf("source and target database names are required")
	}
	if srcDB == dstDB {
		return nil, fmt.Errorf("target database name must be different from source database")
	}
	job := models.BackupJob{
		ID:           randomID(),
		Type:         models.BackupJobDuplicate,
		Source:       "duplicate",
		Status:       models.BackupJobQueued,
		InstanceID:   inst.ID,
		InstanceName: inst.Name,
		DBName:       dstDB,
		SourceDB:     srcDB,
		Step:         "Queued",
		CreatedAt:    time.Now(),
	}
	if err := m.enqueueJob(job); err != nil {
		return nil, err
	}
	return &job, nil
}

// EnqueueExternalJob runs an external orchestrator callback inside the FIFO job queue.
func (m *Manager) EnqueueExternalJob(job models.BackupJob, fn func(ctx context.Context, setStep func(string), addLog func(string)) error) (*models.BackupJob, error) {
	if job.ID == "" {
		job.ID = randomID()
	}
	if job.Status == "" {
		job.Status = models.BackupJobQueued
	}
	if job.Step == "" {
		job.Step = "Queued"
	}
	if job.CreatedAt.IsZero() {
		job.CreatedAt = time.Now()
	}
	m.mu.Lock()
	m.extHandlers[job.ID] = fn
	m.mu.Unlock()

	if err := m.enqueueJob(job); err != nil {
		m.mu.Lock()
		delete(m.extHandlers, job.ID)
		m.mu.Unlock()
		return nil, err
	}
	return &job, nil
}

// ClearFinishedJobs removes completed and failed jobs from state.
func (m *Manager) ClearFinishedJobs() error {
	return m.ClearFinishedJobsForInstance("")
}

// ClearFinishedJobsForInstance removes completed/failed/cancelled jobs, optionally scoped to one instance.
func (m *Manager) ClearFinishedJobsForInstance(instanceID string) error {
	return m.store.Update(func(s *models.State) error {
		kept := make([]models.BackupJob, 0, len(s.BackupJobs))
		for _, j := range s.BackupJobs {
			isActive := j.Status == models.BackupJobQueued || j.Status == models.BackupJobRunning || j.Status == models.BackupJobAwaitingAction
			if isActive || (instanceID != "" && j.InstanceID != instanceID) {
				kept = append(kept, j)
			}
		}
		s.BackupJobs = kept
		return nil
	})
}

// DeleteJob removes a single finished/failed/cancelled backup or restore job from history.
func (m *Manager) DeleteJob(jobID string) error {
	return m.store.Update(func(s *models.State) error {
		kept := make([]models.BackupJob, 0, len(s.BackupJobs))
		found := false
		for _, j := range s.BackupJobs {
			if j.ID == jobID {
				found = true
				if j.Status == models.BackupJobQueued || j.Status == models.BackupJobRunning || j.Status == models.BackupJobAwaitingAction {
					return fmt.Errorf("cannot delete an active job; cancel it first")
				}
				continue
			}
			kept = append(kept, j)
		}
		if !found {
			return fmt.Errorf("backup job not found")
		}
		s.BackupJobs = kept
		return nil
	})
}

// ClearJobLogs clears the log lines of a finished/failed/cancelled job while keeping its history record.
func (m *Manager) ClearJobLogs(jobID string) (*models.BackupJob, error) {
	var updated models.BackupJob
	err := m.store.Update(func(s *models.State) error {
		for i := range s.BackupJobs {
			if s.BackupJobs[i].ID == jobID {
				st := s.BackupJobs[i].Status
				if st == models.BackupJobQueued || st == models.BackupJobRunning {
					return fmt.Errorf("cannot clear logs while job is still running")
				}
				s.BackupJobs[i].Logs = nil
				updated = s.BackupJobs[i]
				return nil
			}
		}
		return fmt.Errorf("backup job not found")
	})
	if err != nil {
		return nil, err
	}
	return &updated, nil
}

func (m *Manager) enqueueJob(job models.BackupJob) error {
	if err := m.store.Update(func(s *models.State) error {
		s.BackupJobs = append([]models.BackupJob{job}, s.BackupJobs...)
		if len(s.BackupJobs) > maxPersistedJobs {
			s.BackupJobs = s.BackupJobs[:maxPersistedJobs]
		}
		return nil
	}); err != nil {
		return err
	}

	select {
	case m.jobCh <- job.ID:
		return nil
	default:
		errMsg := "backup job queue is full"
		now := time.Now()
		_ = m.updateJob(job.ID, func(j *models.BackupJob) {
			j.Status = models.BackupJobFailed
			j.Error = errMsg
			j.Step = "Failed"
			j.FinishedAt = &now
		})
		return fmt.Errorf("%s", errMsg)
	}
}

func (m *Manager) runWorker() {
	for {
		select {
		case <-m.stopCh:
			return
		case jobID := <-m.jobCh:
			m.executeJob(jobID)
		}
	}
}

func (m *Manager) updateJob(jobID string, fn func(*models.BackupJob)) error {
	return m.store.Update(func(s *models.State) error {
		for i := range s.BackupJobs {
			if s.BackupJobs[i].ID == jobID {
				fn(&s.BackupJobs[i])
				break
			}
		}
		return nil
	})
}

func (m *Manager) executeJob(jobID string) {
	st := m.store.Get()
	var job *models.BackupJob
	for i := range st.BackupJobs {
		if st.BackupJobs[i].ID == jobID {
			j := st.BackupJobs[i]
			job = &j
			break
		}
	}
	if job == nil || job.Status == models.BackupJobCancelled {
		return
	}

	keepZip := false
	if job.CleanupZip && job.ZipPath != "" {
		defer func() {
			if !keepZip {
				_ = os.Remove(job.ZipPath)
			}
		}()
	}

	started := time.Now()
	_ = m.updateJob(jobID, func(j *models.BackupJob) {
		j.Status = models.BackupJobRunning
		j.StartedAt = &started
		j.Step = "Starting..."
	})

	inst, ok := m.store.FindInstance(job.InstanceID)
	if !ok {
		finished := time.Now()
		_ = m.updateJob(jobID, func(j *models.BackupJob) {
			j.Status = models.BackupJobFailed
			j.Error = "instance not found"
			j.Step = "Failed"
			j.FinishedAt = &finished
		})
		m.finishScheduleStatus(job.ScheduleID, "error: instance not found")
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 7*24*time.Hour)
	m.mu.Lock()
	m.activeCancels[jobID] = cancel
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		delete(m.activeCancels, jobID)
		m.mu.Unlock()
		cancel()
	}()

	setStep := func(step string) {
		_ = m.updateJob(jobID, func(j *models.BackupJob) {
			if j.Status == models.BackupJobCancelled {
				return
			}
			j.Step = step
		})
	}

	switch job.Type {
	case models.BackupJobCreate:
		setStep("Dumping PostgreSQL database...")
		rec, err := m.createBackupWithStep(ctx, inst, job.DBName, job.Source, setStep, job.IncludeAddons)
		if err != nil {
			m.finishJobError(jobID, ctx, err)
			m.finishScheduleStatus(job.ScheduleID, "error: "+err.Error())
			return
		}
		finished := time.Now()
		_ = m.updateJob(jobID, func(j *models.BackupJob) {
			j.Status = models.BackupJobCompleted
			j.BackupID = rec.ID
			j.FileName = rec.FileName
			j.Step = "Completed"
			j.FinishedAt = &finished
		})
		m.finishScheduleStatus(job.ScheduleID, "success")
		if job.Retention > 0 {
			m.enforceRetention(inst.ID, job.DBName, job.Retention)
		}

	case models.BackupJobRestore:
		setStep("Preparing restore...")
		onProgress := func(p restoreProgress) {
			_ = m.updateJob(jobID, func(j *models.BackupJob) {
				if j.Status == models.BackupJobCancelled {
					return
				}
				if p.Step != "" {
					j.Step = p.Step
				}
				j.TotalBytes = p.TotalBytes
				j.ProcessedBytes = p.ProcessedBytes
				j.ProgressPct = p.ProgressPct
				j.SpeedBytesPerSec = p.SpeedBytesPerSec
				j.EtaSeconds = p.EtaSeconds
				if len(p.Logs) > 0 {
					j.Logs = p.Logs
				}
			})
		}
		err := m.restoreBackupWithProgress(ctx, inst, job.ZipPath, job.DBName, RestoreOptions{
			Neutralize:        job.Neutralize,
			SkipIndexes:       job.SkipIndexes,
			SkipUniqueIndexes: job.SkipUniqueIndexes,
			ParallelJobs:      job.ParallelJobs,
			ParallelSQL:       job.ParallelSQL,
			MismatchAction:    job.MismatchAction,
			RestoreDB:         job.RestoreDB,
			RestoreFilestore:  job.RestoreFilestore,
			RestoreAddons:     job.RestoreAddons,
			AddonConflictMode: job.AddonConflictMode,
		}, onProgress)
		if err != nil {
			var mmErr *dumpVersionMismatchError
			if errors.As(err, &mmErr) {
				keepZip = true
				_ = m.updateJob(jobID, func(j *models.BackupJob) {
					j.Status = models.BackupJobAwaitingAction
					j.Step = fmt.Sprintf("Version mismatch: dump v%s vs %s â€” waiting for your choice", mmErr.ArchiveVer, mmErr.CurrentImage)
					j.DumpFormatVer = mmErr.ArchiveVer
					j.CurrentDBImage = mmErr.CurrentImage
					j.TargetDBImage = mmErr.TargetImage
					j.CanUpgradeDB = mmErr.CanUpgrade
					j.Error = ""
					j.Logs = append(j.Logs,
						fmt.Sprintf("VERSION MISMATCH: %s", mmErr.Error()),
						"Paused before modifying database. Please choose 'Convert to .sql' or 'Upgrade PostgreSQL & Wipe All Data' in the UI.",
					)
				})
				return
			}
			if errors.Is(ctx.Err(), context.Canceled) && job.DBName != "" {
				termCtx, termCancel := context.WithTimeout(context.Background(), 5*time.Second)
				m.db.TerminateDatabaseConnections(termCtx, inst, job.DBName)
				termCancel()
			}
			m.finishJobError(jobID, ctx, err)
			return
		}
		finished := time.Now()
		_ = m.updateJob(jobID, func(j *models.BackupJob) {
			j.Status = models.BackupJobCompleted
			j.Step = "Completed"
			j.ProgressPct = 100
			if j.TotalBytes > 0 {
				j.ProcessedBytes = j.TotalBytes
			}
			j.EtaSeconds = 0
			j.FinishedAt = &finished
		})

	case models.BackupJobDuplicate:
		setStep(fmt.Sprintf("Cloning '%s' to '%s'...", job.SourceDB, job.DBName))
		err := m.db.DuplicateDatabaseWithStep(ctx, inst, job.SourceDB, job.DBName, func(msg string) {
			_ = m.updateJob(jobID, func(j *models.BackupJob) {
				j.Step = msg
				j.Logs = append(j.Logs, msg)
			})
		})
		finished := time.Now()
		if err != nil {
			_ = m.updateJob(jobID, func(j *models.BackupJob) {
				j.Status = models.BackupJobFailed
				j.Error = err.Error()
				j.Step = "Failed"
				j.Logs = append(j.Logs, "ERROR: "+err.Error())
				j.FinishedAt = &finished
			})
			return
		}
		_ = m.updateJob(jobID, func(j *models.BackupJob) {
			j.Status = models.BackupJobCompleted
			j.Step = "Completed"
			j.ProgressPct = 100
			j.Logs = append(j.Logs, "Duplicate completed successfully.")
			j.FinishedAt = &finished
		})

	case models.BackupJobNeutralize:
		setStep(fmt.Sprintf("Neutralizing database '%s'...", job.DBName))
		err := m.db.NeutralizeDatabase(ctx, inst, job.DBName)
		finished := time.Now()
		if err != nil {
			_ = m.updateJob(jobID, func(j *models.BackupJob) {
				j.Status = models.BackupJobFailed
				j.Error = err.Error()
				j.Step = "Failed"
				j.Logs = append(j.Logs, "ERROR: "+err.Error())
				j.FinishedAt = &finished
			})
			return
		}
		_ = m.updateJob(jobID, func(j *models.BackupJob) {
			j.Status = models.BackupJobCompleted
			j.Step = "Completed"
			j.ProgressPct = 100
			j.Logs = append(j.Logs, "Database neutralized successfully.")
			j.FinishedAt = &finished
		})

	case models.BackupJobCreateDB:
		m.mu.Lock()
		fn := m.extHandlers[jobID]
		delete(m.extHandlers, jobID)
		m.mu.Unlock()

		addLog := func(line string) {
			line = strings.TrimSpace(line)
			if line == "" {
				return
			}
			_ = m.updateJob(jobID, func(j *models.BackupJob) {
				j.Logs = append(j.Logs, line)
				if len(j.Logs) > 400 {
					j.Logs = j.Logs[len(j.Logs)-400:]
				}
			})
		}
		var err error
		if fn == nil {
			err = fmt.Errorf("job handler missing (server restarted while job was queued)")
		} else {
			err = fn(ctx, setStep, addLog)
		}
		if err != nil {
			m.finishJobError(jobID, ctx, err)
			return
		}
		finished := time.Now()
		_ = m.updateJob(jobID, func(j *models.BackupJob) {
			j.Status = models.BackupJobCompleted
			j.Step = "Completed"
			j.ProgressPct = 100
			j.Logs = append(j.Logs, "Database created and initialized successfully.")
			j.FinishedAt = &finished
		})
	}
}

func (m *Manager) finishJobError(jobID string, ctx context.Context, err error) {
	finished := time.Now()
	isCancelled := errors.Is(ctx.Err(), context.Canceled) || errors.Is(err, context.Canceled)
	_ = m.updateJob(jobID, func(j *models.BackupJob) {
		if isCancelled || j.Status == models.BackupJobCancelled {
			j.Status = models.BackupJobCancelled
			j.Step = "Cancelled"
			j.Error = "cancelled by user"
			j.Logs = append(j.Logs, "CANCELLED: stopped by user")
			j.FinishedAt = &finished
			return
		}
		j.Status = models.BackupJobFailed
		j.Error = err.Error()
		j.Step = "Failed"
		j.Logs = append(j.Logs, "ERROR: "+err.Error())
		j.FinishedAt = &finished
	})
}

// CancelJob force-cancels a queued or running backup/restore job.
func (m *Manager) CancelJob(jobID string) (*models.BackupJob, error) {
	st := m.store.Get()
	var found *models.BackupJob
	for i := range st.BackupJobs {
		if st.BackupJobs[i].ID == jobID {
			cp := st.BackupJobs[i]
			found = &cp
			break
		}
	}
	if found == nil {
		return nil, fmt.Errorf("backup job not found")
	}
	if found.Status != models.BackupJobQueued && found.Status != models.BackupJobRunning && found.Status != models.BackupJobAwaitingAction {
		return nil, fmt.Errorf("job is already %s", found.Status)
	}

	if found.Status == models.BackupJobQueued || found.Status == models.BackupJobAwaitingAction {
		now := time.Now()
		if found.CleanupZip && found.ZipPath != "" {
			_ = os.Remove(found.ZipPath)
		}
		_ = m.updateJob(jobID, func(j *models.BackupJob) {
			j.Status = models.BackupJobCancelled
			j.Step = "Cancelled"
			j.Error = "cancelled by user"
			j.Logs = append(j.Logs, "CANCELLED: stopped by user")
			j.FinishedAt = &now
		})
	} else {
		m.mu.Lock()
		cancelFn := m.activeCancels[jobID]
		m.mu.Unlock()
		_ = m.updateJob(jobID, func(j *models.BackupJob) {
			j.Step = "Cancelling..."
			j.Logs = append(j.Logs, "Cancelling job...")
		})
		if cancelFn != nil {
			cancelFn()
		}
		if found.Type == models.BackupJobRestore && found.DBName != "" {
			if inst, ok := m.store.FindInstance(found.InstanceID); ok {
				go func() {
					termCtx, termCancel := context.WithTimeout(context.Background(), 5*time.Second)
					defer termCancel()
					m.db.TerminateDatabaseConnections(termCtx, inst, found.DBName)
				}()
			}
		}
	}

	st = m.store.Get()
	for i := range st.BackupJobs {
		if st.BackupJobs[i].ID == jobID {
			cp := st.BackupJobs[i]
			return &cp, nil
		}
	}
	return found, nil
}

// ResolveMismatch resumes a paused restore job after the user chooses "convert" or "upgrade".
func (m *Manager) ResolveMismatch(jobID, action, confirmInstanceName string) (*models.BackupJob, error) {
	action = strings.TrimSpace(action)
	if action != "convert" && action != "upgrade" {
		return nil, fmt.Errorf("invalid action %q (expected 'convert' or 'upgrade')", action)
	}

	st := m.store.Get()
	var found *models.BackupJob
	for i := range st.BackupJobs {
		if st.BackupJobs[i].ID == jobID {
			cp := st.BackupJobs[i]
			found = &cp
			break
		}
	}
	if found == nil {
		return nil, fmt.Errorf("backup job not found")
	}
	if found.Status != models.BackupJobAwaitingAction {
		return nil, fmt.Errorf("job is not awaiting version mismatch decision (status: %s)", found.Status)
	}
	if action == "upgrade" {
		if !found.CanUpgradeDB {
			return nil, fmt.Errorf("PostgreSQL version upgrade is only available for dedicated PostgreSQL containers")
		}
		if strings.TrimSpace(confirmInstanceName) != found.InstanceName {
			return nil, fmt.Errorf("confirmation failed: instance name does not match '%s'", found.InstanceName)
		}
	}

	stepMsg := "Queued (converting dump to SQL)..."
	logMsg := "User chose: Convert dump to .sql and restore via psql."
	if action == "upgrade" {
		stepMsg = fmt.Sprintf("Queued (upgrading PostgreSQL to %s)...", found.TargetDBImage)
		logMsg = fmt.Sprintf("User chose: Wipe all data and upgrade PostgreSQL to %s.", found.TargetDBImage)
	}

	_ = m.updateJob(jobID, func(j *models.BackupJob) {
		j.MismatchAction = action
		j.Status = models.BackupJobQueued
		j.Error = ""
		j.Step = stepMsg
		j.Logs = append(j.Logs, logMsg)
	})

	select {
	case m.jobCh <- jobID:
	default:
		now := time.Now()
		_ = m.updateJob(jobID, func(j *models.BackupJob) {
			j.Status = models.BackupJobFailed
			j.Error = "backup job queue is full"
			j.Step = "Failed"
			j.FinishedAt = &now
		})
		return nil, fmt.Errorf("backup job queue is full")
	}

	st = m.store.Get()
	for i := range st.BackupJobs {
		if st.BackupJobs[i].ID == jobID {
			cp := st.BackupJobs[i]
			return &cp, nil
		}
	}
	return found, nil
}

func (m *Manager) finishScheduleStatus(scheduleID, status string) {
	if scheduleID == "" {
		return
	}
	now := time.Now()
	_ = m.store.Update(func(s *models.State) error {
		for i := range s.BackupSchedules {
			if s.BackupSchedules[i].ID == scheduleID {
				s.BackupSchedules[i].LastRunAt = &now
				s.BackupSchedules[i].LastStatus = status
				break
			}
		}
		return nil
	})
}

// CreateBackup produces a standard Odoo-compatible .zip containing dump.sql, filestore/, and manifest.json.
func (m *Manager) CreateBackup(ctx context.Context, inst models.OdooInstance, dbName, source string) (*models.BackupRecord, error) {
	return m.createBackupWithStep(ctx, inst, dbName, source, nil)
}

func (m *Manager) createBackupWithStep(ctx context.Context, inst models.OdooInstance, dbName, source string, onStep func(string), includeAddons ...bool) (*models.BackupRecord, error) {
	fullBackup := len(includeAddons) > 0 && includeAddons[0]
	if dbName == "" {
		return nil, fmt.Errorf("database name is required")
	}
	if source == "" {
		source = "manual"
	}
	step := func(msg string) {
		if onStep != nil {
			onStep(msg)
		}
	}

	if err := os.MkdirAll(m.cfg.BackupsDir(), 0o755); err != nil {
		return nil, err
	}

	ts := time.Now().Format("20060102-150405")
	fileName := fmt.Sprintf("%s_%s_%s.zip", inst.Name, dbName, ts)
	zipPath := filepath.Join(m.cfg.BackupsDir(), fileName)

	tmpDir, err := os.MkdirTemp("", "runodoo-backup-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(tmpDir)

	// 1. Dump PostgreSQL database to dump.sql
	step("Dumping PostgreSQL database...")
	dumpPath := filepath.Join(tmpDir, "dump.sql")
	dumpFile, err := os.Create(dumpPath)
	if err != nil {
		return nil, err
	}
	step("Restoring SQL dump...")
	pgUser, pgPass := m.db.AdminCredsForInstance(inst)
	err = m.docker.ExecStream(ctx, inst.DBContainerName, []string{
		"pg_dump", "--no-owner", "-U", pgUser, dbName,
	}, []string{"PGPASSWORD=" + pgPass}, dumpFile)
	dumpFile.Close()
	if err != nil {
		return nil, fmt.Errorf("pg_dump failed: %w", err)
	}

	// 2. Build zip archive
	step("Creating ZIP archive (dump + filestore)...")
	zf, err := os.Create(zipPath)
	if err != nil {
		return nil, err
	}
	zw := zip.NewWriter(zf)

	if err := addFileToZip(zw, dumpPath, "dump.sql"); err != nil {
		zw.Close()
		zf.Close()
		_ = os.Remove(zipPath)
		return nil, err
	}

	// Collect attached addon repos if full backup requested
	var attachedAddons []models.AddonRepo
	var addonManifest []backupManifestAddon
	var addonNames []string
	if fullBackup && len(inst.AddonRepoIDs) > 0 {
		repoByID := map[string]models.AddonRepo{}
		for _, r := range m.store.Get().AddonRepos {
			repoByID[r.ID] = r
		}
		seenFolder := map[string]bool{}
		for _, id := range inst.AddonRepoIDs {
			r, ok := repoByID[id]
			if !ok || r.LocalPath == "" {
				continue
			}
			folder := addonRepoFolderName(r)
			if seenFolder[folder] {
				continue
			}
			seenFolder[folder] = true
			attachedAddons = append(attachedAddons, r)
			addonNames = append(addonNames, folder)
			addonManifest = append(addonManifest, backupManifestAddon{
				Name:        folder,
				SourceType:  r.SourceType,
				GitURL:      r.GitURL,
				GitBranch:   r.GitBranch,
				ModuleCount: len(r.Modules),
			})
		}
	}

	backupMode := "standard"
	if fullBackup {
		backupMode = "full"
	}

	// Add manifest.json
	manifestPayload := map[string]any{
		"odoo_dump":   "1",
		"db_name":     dbName,
		"version":     string(inst.Version) + ".0",
		"created_by":  "RunOdoo",
		"timestamp":   time.Now().UTC().Format(time.RFC3339),
		"backup_mode": backupMode,
		"has_addons":  len(attachedAddons) > 0,
	}
	if len(addonManifest) > 0 {
		manifestPayload["addons"] = addonManifest
	}
	manifestBytes, _ := json.MarshalIndent(manifestPayload, "", "  ")
	mw, _ := zw.Create("manifest.json")
	_, _ = mw.Write(manifestBytes)

	// Add filestore if present
	hasFilestore := false
	fsDir := filepath.Join(m.cfg.InstancesDir(), inst.Name, "data", "filestore", dbName)
	if info, err := os.Stat(fsDir); err == nil && info.IsDir() {
		hasFilestore = true
		_ = filepath.Walk(fsDir, func(path string, fi os.FileInfo, err error) error {
			if err != nil || fi.IsDir() {
				return nil
			}
			rel, err := filepath.Rel(fsDir, path)
			if err != nil {
				return nil
			}
			return addFileToZip(zw, path, "filestore/"+filepath.ToSlash(rel))
		})
	}

	hasAddons := false
	if fullBackup && len(attachedAddons) > 0 {
		for _, repo := range attachedAddons {
			folder := addonRepoFolderName(repo)
			step(fmt.Sprintf("Archiving addon repo '%s' (including .git)...", folder))
			if err := addAddonRepoToZip(zw, repo, "addons/"+folder); err == nil {
				hasAddons = true
			}
		}
	}

	if err := zw.Close(); err != nil {
		zf.Close()
		_ = os.Remove(zipPath)
		return nil, err
	}
	zf.Close()

	fi, _ := os.Stat(zipPath)
	rec := models.BackupRecord{
		ID:           randomID(),
		InstanceID:   inst.ID,
		InstanceName: inst.Name,
		DBName:       dbName,
		FileName:     fileName,
		FilePath:     zipPath,
		SizeBytes:    fi.Size(),
		HasFilestore: hasFilestore,
		HasAddons:    hasAddons,
		AddonNames:   addonNames,
		BackupMode:   backupMode,
		Source:       source,
		CreatedAt:    time.Now(),
	}

	if err := m.store.Update(func(s *models.State) error {
		s.Backups = append([]models.BackupRecord{rec}, s.Backups...)
		return nil
	}); err != nil {
		return nil, err
	}
	return &rec, nil
}

type restoreProgress struct {
	Step             string
	TotalBytes       int64
	ProcessedBytes   int64
	ProgressPct      float64
	SpeedBytesPerSec float64
	EtaSeconds       int64
	Logs             []string
}

type dumpVersionMismatchError struct {
	ArchiveVer   string
	CurrentImage string
	TargetImage  string
	CanUpgrade   bool
}

func (e *dumpVersionMismatchError) Error() string {
	return fmt.Sprintf("dump format v%s is unsupported by %s (recommended: %s)", e.ArchiveVer, e.CurrentImage, e.TargetImage)
}

// RestoreBackup restores a .zip, .sql, or .dump/.backup file into targetDBName.
func (m *Manager) RestoreBackup(ctx context.Context, inst models.OdooInstance, archivePath, targetDBName string) error {
	return m.restoreBackupWithProgress(ctx, inst, archivePath, targetDBName, RestoreOptions{}, nil)
}

func (m *Manager) restoreBackupWithProgress(ctx context.Context, inst models.OdooInstance, archivePath, targetDBName string, opts RestoreOptions, onProgress func(restoreProgress)) error {
	opts = opts.normalize()
	wantDB := opts.wantDB()
	wantFilestore := opts.wantFilestore()
	wantAddons := opts.wantAddons()
	if !wantDB && !wantFilestore && !wantAddons {
		return fmt.Errorf("select at least one component to restore (database, filestore, or addons)")
	}
	if wantDB && targetDBName == "" {
		return fmt.Errorf("target database name is required")
	}
	if wantDB && opts.Neutralize {
		if err := m.db.EnsureOdooRunning(ctx, inst); err != nil {
			return fmt.Errorf("cannot start restore with neutralization: %w", err)
		}
	}

	var (
		logMu   sync.Mutex
		logBuf  []string
		curProg restoreProgress
	)
	addLog := func(line string) {
		line = strings.TrimSpace(line)
		if line == "" {
			return
		}
		logMu.Lock()
		logBuf = append(logBuf, line)
		if len(logBuf) > 120 {
			logBuf = logBuf[len(logBuf)-120:]
		}
		logMu.Unlock()
	}
	emit := func(step string, total, processed int64, pct, speed float64, eta int64) {
		if onProgress == nil {
			return
		}
		logMu.Lock()
		logsCopy := make([]string, len(logBuf))
		copy(logsCopy, logBuf)
		logMu.Unlock()
		curProg = restoreProgress{
			Step:             step,
			TotalBytes:       total,
			ProcessedBytes:   processed,
			ProgressPct:      pct,
			SpeedBytesPerSec: speed,
			EtaSeconds:       eta,
			Logs:             logsCopy,
		}
		onProgress(curProg)
	}
	setStep := func(msg string) {
		addLog(msg)
		emit(msg, curProg.TotalBytes, curProg.ProcessedBytes, curProg.ProgressPct, curProg.SpeedBytesPerSec, curProg.EtaSeconds)
	}

	ext := strings.ToLower(filepath.Ext(archivePath))
	if ext == "" {
		ext = ".zip"
	}

	var tmpDir, sqlSourcePath, dumpSourcePath, srcFS string
	switch ext {
	case ".zip":
		var err error
		tmpDir, err = os.MkdirTemp("", "runodoo-restore-*")
		if err != nil {
			return err
		}
		defer os.RemoveAll(tmpDir)

		setStep("Extracting backup archive...")
		if err := extractZipSafe(archivePath, tmpDir); err != nil {
			return err
		}
		sqlSourcePath = filepath.Join(tmpDir, "dump.sql")
		if wantDB {
			if _, err := os.Stat(sqlSourcePath); err != nil {
				return fmt.Errorf("backup archive does not contain dump.sql")
			}
		}
		srcFS = filepath.Join(tmpDir, "filestore")

		// Selective restore without database: only filestore and/or addons
		if !wantDB {
			if wantFilestore && srcFS != "" {
				if info, err := os.Stat(srcFS); err == nil && info.IsDir() {
					if targetDBName == "" {
						return fmt.Errorf("target database name is required to restore filestore")
					}
					setStep("Restoring filestore...")
					dstFS := filepath.Join(m.cfg.InstancesDir(), inst.Name, "data", "filestore", targetDBName)
					_ = os.RemoveAll(dstFS)
					_ = os.MkdirAll(dstFS, 0o777)
					_ = copyDir(srcFS, dstFS)
				} else {
					addLog("No filestore/ directory found in archive — skipping filestore restore.")
				}
			}
			if wantAddons {
				if _, err := m.restoreAddonsFromZip(ctx, inst, archivePath, opts.AddonConflictMode, setStep, addLog); err != nil {
					return err
				}
			}
			return nil
		}
	case ".sql":
		sqlSourcePath = archivePath
	case ".dump", ".backup":
		dumpSourcePath = archivePath
	default:
		return fmt.Errorf("unsupported restore format %q (expected .zip, .sql, .dump, or .backup)", ext)
	}

	recreateTargetDB := func() error {
		// Recreate target database cleanly (DropDatabase also removes any old filestore)
		setStep("Recreating target database...")
		_ = m.db.DropDatabase(ctx, inst, targetDBName)
		if err := m.db.CreateDatabase(ctx, inst, targetDBName); err != nil {
			return fmt.Errorf("failed creating target database: %w", err)
		}
		return nil
	}

	getCurrentDBImage := func() string {
		if inst.DBContainerName != "" {
			if insp, iErr := m.docker.InspectContainer(ctx, inst.DBContainerName); iErr == nil && strings.TrimSpace(insp.Config.Image) != "" {
				return strings.TrimSpace(insp.Config.Image)
			}
		}
		if strings.TrimSpace(inst.DBImage) != "" {
			return strings.TrimSpace(inst.DBImage)
		}
		return "postgres:16-alpine"
	}

	pgUser, pgPass := m.db.AdminCredsForInstance(inst)
	pgEnv := []string{"PGPASSWORD=" + pgPass}

	runSQLStdin := func(path string) error {
		fi, err := os.Stat(path)
		if err != nil {
			return err
		}
		totalBytes := fi.Size()
		jobs := resolveParallelJobs(opts.ParallelJobs)
		sysInfo := system.CollectSystemInfo(m.cfg.DataDir, m.cfg.Port, true, "")
		tuningPreamble := buildSQLTuningPreamble(jobs, sysInfo.TotalRAMMB)

		execPSQLStream := func(runCtx context.Context, r io.Reader, out io.Writer) (int, error) {
			return m.docker.ExecWithStdin(runCtx, inst.DBContainerName, []string{
				"psql", "-U", pgUser, "-d", targetDBName,
			}, pgEnv, r, out, out)
		}

		// Level 3: Optional Parallel SQL Splitter for standard multi-table pg_dump files
		if opts.ParallelSQL && jobs > 1 {
			setStep("Scanning SQL dump structure for parallel restore...")
			plan, scanErr := scanSQLSections(path)
			if scanErr == nil && plan.canParallelize {
				addLog(fmt.Sprintf("Parallel SQL Splitter: detected %d COPY table block(s); running with %d parallel psql connections + session tuning.", len(plan.copyBlocks), jobs))

				var totalProcessed atomic.Int64
				started := time.Now()
				doneCh := make(chan struct{})
				go func() {
					ticker := time.NewTicker(1 * time.Second)
					defer ticker.Stop()
					for {
						select {
						case <-doneCh:
							return
						case <-ticker.C:
							read := totalProcessed.Load()
							elapsed := time.Since(started).Seconds()
							var speed, pct float64
							var eta int64
							if elapsed > 0.2 {
								speed = float64(read) / elapsed
							}
							if totalBytes > 0 {
								pct = float64(read) * 100 / float64(totalBytes)
								if pct > 99 {
									pct = 99
								}
								if speed > 0 && read < totalBytes {
									eta = int64(float64(totalBytes-read) / speed)
								}
							}
							emit(curProg.Step, totalBytes, read, pct, speed, eta)
						}
					}
				}()
				defer close(doneCh)

				// Phase 1: Pre-data (schema/DDL) sequentially
				setStep("Restoring SQL schema / pre-data (Phase 1/3)...")
				preFile, err := os.Open(path)
				if err != nil {
					return err
				}
				preCR := &countingReader{r: io.NewSectionReader(preFile, 0, plan.preEnd)}
				var preOut bytes.Buffer
				preLW := &lineLogWriter{onLine: addLog}
				preMW := io.MultiWriter(&preOut, preLW)
				code, err := execPSQLStream(ctx, io.MultiReader(strings.NewReader(tuningPreamble), preCR), preMW)
				preFile.Close()
				preLW.Flush()
				totalProcessed.Add(preCR.n.Load())
				if err != nil {
					return err
				}
				if code != 0 {
					return fmt.Errorf("psql pre-data restore failed (exit %d): %s", code, strings.TrimSpace(preOut.String()))
				}

				// Phase 2: Data COPY blocks in parallel (largest tables first)
				setStep(fmt.Sprintf("Restoring %d table(s) in parallel (%d connections, Phase 2/3)...", len(plan.copyBlocks), jobs))
				blocks := append([]copyBlock(nil), plan.copyBlocks...)
				sort.Slice(blocks, func(i, j int) bool {
					return (blocks[i].end - blocks[i].start) > (blocks[j].end - blocks[j].start)
				})

				workerCtx, cancelWorkers := context.WithCancel(ctx)
				defer cancelWorkers()

				workCh := make(chan copyBlock)
				var firstErr error
				var errMu sync.Mutex
				var wg sync.WaitGroup

				workerCount := jobs
				if workerCount > len(blocks) {
					workerCount = len(blocks)
				}
				for w := 0; w < workerCount; w++ {
					wg.Add(1)
					go func() {
						defer wg.Done()
						wf, oErr := os.Open(path)
						if oErr != nil {
							errMu.Lock()
							if firstErr == nil {
								firstErr = oErr
								cancelWorkers()
							}
							errMu.Unlock()
							return
						}
						defer wf.Close()

						for blk := range workCh {
							if workerCtx.Err() != nil {
								return
							}
							sec := io.NewSectionReader(wf, blk.start, blk.end-blk.start)
							bcr := &countingReader{r: sec}
							var prev int64
							reader := io.MultiReader(
								strings.NewReader(tuningPreamble+plan.dumpPreamble),
								&progressHookReader{r: bcr, onRead: func(n int64) {
									cur := bcr.n.Load()
									delta := cur - prev
									prev = cur
									if delta > 0 {
										totalProcessed.Add(delta)
									}
								}},
							)
							var wOut bytes.Buffer
							wLW := &lineLogWriter{onLine: addLog}
							wMW := io.MultiWriter(&wOut, wLW)
							wCode, wErr := execPSQLStream(workerCtx, reader, wMW)
							wLW.Flush()
							if wErr != nil || wCode != 0 {
								errMu.Lock()
								if firstErr == nil {
									if wErr != nil {
										firstErr = fmt.Errorf("parallel COPY %s failed: %w", blk.table, wErr)
									} else {
										firstErr = fmt.Errorf("parallel COPY %s failed (exit %d): %s", blk.table, wCode, strings.TrimSpace(wOut.String()))
									}
									cancelWorkers()
								}
								errMu.Unlock()
								return
							}
						}
					}()
				}

			feedLoop:
				for _, blk := range blocks {
					select {
					case <-workerCtx.Done():
						break feedLoop
					case workCh <- blk:
					}
				}
				close(workCh)
				wg.Wait()
				if firstErr != nil {
					return firstErr
				}

				// Phase 3: Post-data (setval, constraints, indexes) with parallel maintenance workers
				setStep(fmt.Sprintf("Restoring constraints & indexes (max_parallel_maintenance_workers=%d, Phase 3/3)...", jobs))
				postFile, err := os.Open(path)
				if err != nil {
					return err
				}
				postLen := totalBytes - plan.postStart
				var postReader io.Reader = io.NewSectionReader(postFile, plan.postStart, postLen)
				if opts.SkipIndexes || opts.SkipUniqueIndexes {
					addLog("Filtering index statements from SQL post-data...")
					postReader = newFilteredSQLReader(postReader, opts.SkipIndexes, opts.SkipUniqueIndexes, func(n int64) {
						addLog(fmt.Sprintf("Skipped %d index statement(s) from SQL dump.", n))
					})
				}
				postCR := &countingReader{r: postReader}
				var postPrev int64
				trackedPost := &progressHookReader{r: postCR, onRead: func(_ int64) {
					cur := postCR.n.Load()
					delta := cur - postPrev
					postPrev = cur
					if delta > 0 {
						totalProcessed.Add(delta)
					}
				}}
				var postOut bytes.Buffer
				postLW := &lineLogWriter{onLine: addLog}
				postMW := io.MultiWriter(&postOut, postLW)
				postStream := io.MultiReader(
					strings.NewReader(tuningPreamble+plan.dumpPreamble+plan.midStatements),
					trackedPost,
				)
				code, err = execPSQLStream(ctx, postStream, postMW)
				postFile.Close()
				postLW.Flush()
				emit("Restoring SQL dump (parallel complete)", totalBytes, totalBytes, 100, curProg.SpeedBytesPerSec, 0)
				if err != nil {
					return err
				}
				if code != 0 {
					return fmt.Errorf("psql post-data restore failed (exit %d): %s", code, strings.TrimSpace(postOut.String()))
				}
				return nil
			}
			addLog("SQL file is not a standard multi-table pg_dump layout; falling back to standard psql with session tuning.")
		}

		// Level 1: Standard psql with session-level tuning preamble
		f, err := os.Open(path)
		if err != nil {
			return err
		}
		defer f.Close()

		addLog(fmt.Sprintf("Applying psql session tuning (synchronous_commit=off, max_parallel_maintenance_workers=%d).", jobs))
		var sqlReader io.Reader = f
		if opts.SkipIndexes || opts.SkipUniqueIndexes {
			addLog("Filtering index statements from SQL dump...")
			sqlReader = newFilteredSQLReader(f, opts.SkipIndexes, opts.SkipUniqueIndexes, func(n int64) {
				addLog(fmt.Sprintf("Skipped %d index statement(s) from SQL dump.", n))
			})
		}
		cr := &countingReader{r: sqlReader}
		started := time.Now()
		doneCh := make(chan struct{})
		go func() {
			ticker := time.NewTicker(1 * time.Second)
			defer ticker.Stop()
			for {
				select {
				case <-doneCh:
					return
				case <-ticker.C:
					read := cr.n.Load()
					elapsed := time.Since(started).Seconds()
					var speed float64
					var eta int64
					var pct float64
					if elapsed > 0.2 {
						speed = float64(read) / elapsed
					}
					if totalBytes > 0 {
						pct = float64(read) * 100 / float64(totalBytes)
						if pct > 99 {
							pct = 99
						}
						if speed > 0 && read < totalBytes {
							eta = int64(float64(totalBytes-read) / speed)
						}
					}
					emit("Restoring SQL dump (psql)...", totalBytes, read, pct, speed, eta)
				}
			}
		}()

		var outBuf bytes.Buffer
		lw := &lineLogWriter{onLine: addLog}
		mw := io.MultiWriter(&outBuf, lw)
		setStep("Restoring SQL dump (psql)...")
		code, err := execPSQLStream(ctx, io.MultiReader(strings.NewReader(tuningPreamble), cr), mw)
		close(doneCh)
		lw.Flush()
		emit(curProg.Step, totalBytes, cr.n.Load(), curProg.ProgressPct, curProg.SpeedBytesPerSec, curProg.EtaSeconds)
		if err != nil {
			return err
		}
		if code != 0 {
			return fmt.Errorf("psql restore failed (exit %d): %s", code, strings.TrimSpace(outBuf.String()))
		}
		return nil
	}

	if dumpSourcePath != "" {
		archiveVer := detectPGDumpVersion(dumpSourcePath)
		if archiveVer != "" {
			setStep(fmt.Sprintf("Detected PostgreSQL dump format v%s", archiveVer))
		}
		currentImg := getCurrentDBImage()
		targetImg := suggestTargetPGImage(archiveVer, currentImg)

		queryTargetDBSize := func() int64 {
			qCtx, qCancel := context.WithTimeout(ctx, 2*time.Second)
			defer qCancel()
			out, code, err := m.docker.Exec(qCtx, inst.DBContainerName, []string{
				"psql", "-U", pgUser, "-d", "postgres", "-At", "-c",
				fmt.Sprintf("SELECT COALESCE(pg_database_size('%s'), 0);", strings.ReplaceAll(targetDBName, "'", "''")),
			}, pgEnv)
			if err != nil || code != 0 {
				return 0
			}
			n, _ := strconv.ParseInt(strings.TrimSpace(out), 10, 64)
			return n
		}

		convertWithNewerPG := func(compatImage, workDir, hostWorkDir, fileName string, totalBytes int64) error {
			if !m.docker.ImageExists(ctx, compatImage) {
				setStep("Pulling " + compatImage + " for newer dump compatibility...")
				if err := m.docker.PullImageWithProgress(ctx, compatImage, addLog); err != nil {
					return fmt.Errorf("failed pulling %s: %w", compatImage, err)
				}
			}

			// Inspect TOC using compatImage for phase-weighted progress
			tocLogs, tocExit, _ := m.docker.RunOneShot(ctx, docker.CreateContainerSpec{
				Name:  "runodoo-pgtoc-" + randomID(),
				Image: compatImage,
				Binds: []string{hostWorkDir + ":/work"},
				Cmd:   []string{"pg_restore", "-l", "/work/" + fileName},
			})

			// Level 2: Run pg_restore -j directly over the Docker network
			// (avoids writing a huge .sql file and keeps full multi-core parallelism). Fall back to SQL conversion on error.
			{
				jobs := resolveParallelJobs(opts.ParallelJobs)
				directArgs := []string{
					"pg_restore", "-v", "--no-owner", "--no-privileges",
					"-h", inst.DBContainerName, "-p", "5432",
					"-U", pgUser, "-d", targetDBName,
				}
				if jobs > 1 {
					directArgs = append(directArgs, "-j", strconv.Itoa(jobs))
				}
				directTOC := tocLogs
				var directTOCPath string
				if tocExit == 0 && tocLogs != "" && (opts.SkipIndexes || opts.SkipUniqueIndexes) {
					var uniqueNames map[string]bool
					if !opts.SkipUniqueIndexes {
						sOut, sCode, sErr := m.docker.RunOneShot(ctx, docker.CreateContainerSpec{
							Name:  "runodoo-pgschema-" + randomID(),
							Image: compatImage,
							Binds: []string{hostWorkDir + ":/work"},
							Cmd:   []string{"pg_restore", "-s", "/work/" + fileName},
						})
						if sErr == nil && sCode == 0 {
							uniqueNames = extractUniqueIndexNames(sOut)
						}
					}
					filteredTOC, skipped := filterPGRestoreTOC(tocLogs, uniqueNames, opts.SkipIndexes, opts.SkipUniqueIndexes)
					if skipped > 0 {
						tocFileName := "runodoo_compat_toc_" + randomID() + ".lst"
						directTOCPath = filepath.Join(workDir, tocFileName)
						if wErr := os.WriteFile(directTOCPath, []byte(filteredTOC), 0o600); wErr == nil {
							defer os.Remove(directTOCPath)
							directArgs = append(directArgs, "-L", "/work/"+tocFileName)
							directTOC = filteredTOC
							addLog(fmt.Sprintf("Skipping %d index(es) from compat pg_restore TOC.", skipped))
						}
					}
				}
				directTracker := newPGRestoreTracker(directTOC, jobs > 1)
				directArgs = append(directArgs, "/work/"+fileName)

				addLog(fmt.Sprintf("Attempting direct parallel pg_restore (%d job(s)) via %s -> %s...", jobs, compatImage, inst.DBContainerName))
				setStep(fmt.Sprintf("Restoring dump directly via %s (%d core(s))...", compatImage, jobs))
				dcid, dErr := m.docker.CreateContainer(ctx, docker.CreateContainerSpec{
					Name:          "runodoo-pgrestore-direct-" + randomID(),
					Image:         compatImage,
					Network:       m.cfg.DockerNetwork,
					Env:           pgEnv,
					RestartPolicy: "no",
					Binds:         []string{hostWorkDir + ":/work"},
					Cmd:           directArgs,
				})
				if dErr == nil {
					defer func() {
						_ = m.docker.RemoveContainer(context.Background(), dcid, true)
					}()
					if sErr := m.docker.StartContainer(ctx, dcid); sErr == nil {
						type dWaitResult struct {
							code int
							err  error
						}
						dWaitCh := make(chan dWaitResult, 1)
						go func() {
							for {
								select {
								case <-ctx.Done():
									dWaitCh <- dWaitResult{code: -1, err: ctx.Err()}
									return
								case <-time.After(500 * time.Millisecond):
									insp, iErr := m.docker.InspectContainer(ctx, dcid)
									if iErr != nil {
										dWaitCh <- dWaitResult{code: -1, err: iErr}
										return
									}
									if !insp.State.Running {
										dWaitCh <- dWaitResult{code: insp.State.ExitCode, err: nil}
										return
									}
								}
							}
						}()
						dStarted := time.Now()
						dSeen := 0
						dTick := 0
						var lastDBSize int64
						dTicker := time.NewTicker(1 * time.Second)
						pollDirect := func() {
							logs, lErr := m.docker.ContainerLogs(ctx, dcid, 500000)
							if lErr == nil && logs != "" {
								lines := strings.Split(logs, "\n")
								if len(lines) > dSeen {
									for _, l := range lines[dSeen:] {
										addLog(l)
										directTracker.ObserveLine(l)
									}
									dSeen = len(lines)
								}
							}
							if dTick%3 == 0 {
								if sz := queryTargetDBSize(); sz > 0 {
									lastDBSize = sz
								}
							}
							dTick++
							elapsed := time.Since(dStarted).Seconds()
							stepLabel, pct := directTracker.Snapshot(fmt.Sprintf("Direct pg_restore (%d core)", jobs))
							var speed float64
							var eta int64
							if elapsed > 0.5 && lastDBSize > 0 {
								speed = float64(lastDBSize) / elapsed
							}
							if pct > 1 && pct < 99 && elapsed > 1 {
								eta = int64(elapsed * (100 - pct) / pct)
							}
							emit(stepLabel, totalBytes, lastDBSize, pct, speed, eta)
						}
						var dwr dWaitResult
					directLoop:
						for {
							select {
							case dwr = <-dWaitCh:
								pollDirect()
								break directLoop
							case <-dTicker.C:
								pollDirect()
							}
						}
						dTicker.Stop()
						if dwr.err == nil && dwr.code == 0 {
							emit("Direct parallel pg_restore complete", totalBytes, totalBytes, 100, curProg.SpeedBytesPerSec, 0)
							return nil
						}
						if ctx.Err() != nil {
							return ctx.Err()
						}
						addLog(fmt.Sprintf("Direct parallel pg_restore exited with code %d; recreating DB and falling back to .sql conversion...", dwr.code))
						if rErr := recreateTargetDB(); rErr != nil {
							return rErr
						}
					}
				}
			}

			convertedSQLName := "runodoo_converted_" + randomID() + ".sql"
			convertedHostSQLPath := filepath.Join(workDir, convertedSQLName)
			defer os.Remove(convertedHostSQLPath)

			setStep("Converting newer dump format to SQL using " + compatImage + "...")
			cid, err := m.docker.CreateContainer(ctx, docker.CreateContainerSpec{
				Name:          "runodoo-pgrestore-" + randomID(),
				Image:         compatImage,
				RestartPolicy: "no",
				Binds:         []string{hostWorkDir + ":/work"},
				Cmd:           []string{"pg_restore", "-v", "--no-owner", "--no-privileges", "-f", "/work/" + convertedSQLName, "/work/" + fileName},
			})
			if err != nil {
				return fmt.Errorf("compat pg_restore create failed: %w", err)
			}
			defer func() {
				_ = m.docker.RemoveContainer(context.Background(), cid, true)
			}()

			if err := m.docker.StartContainer(ctx, cid); err != nil {
				return fmt.Errorf("compat pg_restore start failed: %w", err)
			}

			type waitResult struct {
				code int
				err  error
			}
			waitCh := make(chan waitResult, 1)
			go func() {
				// Poll container until it exits (RunOneShot pattern via InspectContainer)
				for {
					select {
					case <-ctx.Done():
						waitCh <- waitResult{code: -1, err: ctx.Err()}
						return
					case <-time.After(500 * time.Millisecond):
						insp, iErr := m.docker.InspectContainer(ctx, cid)
						if iErr != nil {
							waitCh <- waitResult{code: -1, err: iErr}
							return
						}
						if !insp.State.Running {
							waitCh <- waitResult{code: insp.State.ExitCode, err: nil}
							return
						}
					}
				}
			}()

			convStarted := time.Now()
			seenLogLines := 0
			convTracker := newPGRestoreTracker(tocLogs, false)
			ticker := time.NewTicker(1 * time.Second)
			defer ticker.Stop()

			pollConversionProgress := func() {
				logs, lErr := m.docker.ContainerLogs(ctx, cid, 500000)
				if lErr == nil && logs != "" {
					lines := strings.Split(logs, "\n")
					if len(lines) > seenLogLines {
						for _, l := range lines[seenLogLines:] {
							addLog(l)
							convTracker.ObserveLine(l)
						}
						seenLogLines = len(lines)
					}
				}
				elapsed := time.Since(convStarted).Seconds()
				stepLabel, pct := convTracker.Snapshot("Converting dump to SQL (" + compatImage + ")")
				var writtenBytes, eta int64
				var speed float64
				if st, sErr := os.Stat(convertedHostSQLPath); sErr == nil {
					writtenBytes = st.Size()
				}
				if elapsed > 0.5 && writtenBytes > 0 {
					speed = float64(writtenBytes) / elapsed
				}
				if pct > 1 && pct < 99 && elapsed > 1 {
					eta = int64(elapsed * (100 - pct) / pct)
				}
				emit(stepLabel, totalBytes, writtenBytes, pct, speed, eta)
			}

			var wr waitResult
		convLoop:
			for {
				select {
				case wr = <-waitCh:
					pollConversionProgress()
					break convLoop
				case <-ticker.C:
					pollConversionProgress()
				}
			}

			if wr.err != nil {
				return fmt.Errorf("compat pg_restore failed: %w", wr.err)
			}
			if wr.code != 0 {
				finalLogs, _ := m.docker.ContainerLogs(ctx, cid, 200)
				return fmt.Errorf("compat pg_restore failed (exit %d): %s", wr.code, strings.TrimSpace(finalLogs))
			}
			return runSQLStdin(convertedHostSQLPath)
		}

			fi, err := os.Stat(dumpSourcePath)
			if err != nil {
				return err
			}
			totalBytes := fi.Size()

			if opts.MismatchAction == "upgrade" {
				if inst.DBMode != models.DBModeDedicated {
					return fmt.Errorf("PostgreSQL version upgrade is only supported for dedicated PostgreSQL containers")
				}
				setStep(fmt.Sprintf("Wiping all data & upgrading %s to %s...", inst.DBContainerName, targetImg))
				if err := m.db.RecreateDedicatedPostgresWithImage(ctx, inst, targetImg, addLog); err != nil {
					return err
				}
				if updatedInst, ok := m.store.FindInstance(inst.ID); ok {
					inst = updatedInst
				}
			}

			var pgHostTempDir, pgBindHostDir string
			if inst.DBMode == models.DBModeShared {
				pgHostTempDir = filepath.Join(m.cfg.DataDir, "postgres-shared")
				pgBindHostDir = filepath.Join(m.cfg.HostDataDir, "postgres-shared")
			} else {
				pgHostTempDir = filepath.Join(m.cfg.InstancesDir(), inst.Name, "pgdata")
				pgBindHostDir = filepath.Join(m.cfg.HostInstancesDir(), inst.Name, "pgdata")
			}
			tmpFileName := "runodoo_restore_" + randomID() + ext
			hostDataPath := filepath.Join(pgHostTempDir, tmpFileName)
			pgContainerTempPath := "/var/lib/postgresql/data/" + tmpFileName

			setStep("Staging dump file...")
			if err := copyFile(dumpSourcePath, hostDataPath); err != nil {
				return err
			}
			defer os.Remove(hostDataPath)

			// Inspect TOC for phase-weighted progress & version compatibility check
			tocOut, tocCode, tocErr := m.docker.Exec(ctx, inst.DBContainerName, []string{
				"pg_restore", "-l", pgContainerTempPath,
			}, pgEnv)

			if tocErr == nil && tocCode != 0 && strings.Contains(tocOut, "unsupported version") {
				if opts.MismatchAction == "" {
					return &dumpVersionMismatchError{
						ArchiveVer:   archiveVer,
						CurrentImage: currentImg,
						TargetImage:  targetImg,
						CanUpgrade:   inst.DBMode == models.DBModeDedicated,
					}
				}
				if err := recreateTargetDB(); err != nil {
					return err
				}
				if err := convertWithNewerPG(targetImg, pgHostTempDir, pgBindHostDir, tmpFileName, totalBytes); err != nil {
					return err
				}
			} else {
				if opts.MismatchAction == "upgrade" {
					setStep(fmt.Sprintf("Creating target database '%s'...", targetDBName))
					if err := m.db.CreateDatabase(ctx, inst, targetDBName); err != nil {
						return fmt.Errorf("failed creating target database: %w", err)
					}
				} else {
					if err := recreateTargetDB(); err != nil {
						return err
					}
				}

				jobs := resolveParallelJobs(opts.ParallelJobs)
				pgRestoreArgs := []string{"pg_restore", "--no-owner", "-v", "-U", pgUser, "-d", targetDBName}
				if jobs > 1 {
					pgRestoreArgs = append(pgRestoreArgs, "-j", strconv.Itoa(jobs))
				}
				addLog(fmt.Sprintf("Running pg_restore with %d parallel job(s) (host CPU: %d core(s)).", jobs, runtime.NumCPU()))

				activeTOC := ""
				if tocErr == nil && tocCode == 0 {
					activeTOC = tocOut
				}
				if tocErr == nil && tocCode == 0 && (opts.SkipIndexes || opts.SkipUniqueIndexes) {
					var uniqueNames map[string]bool
					if !opts.SkipUniqueIndexes {
						schemaOut, schemaCode, schemaErr := m.docker.Exec(ctx, inst.DBContainerName, []string{
							"pg_restore", "-s", pgContainerTempPath,
						}, pgEnv)
						if schemaErr == nil && schemaCode == 0 {
							uniqueNames = extractUniqueIndexNames(schemaOut)
						}
					}
					filteredTOC, skipped := filterPGRestoreTOC(tocOut, uniqueNames, opts.SkipIndexes, opts.SkipUniqueIndexes)
					if skipped > 0 {
						tocName := "runodoo_toc_" + randomID() + ".lst"
						hostTOCPath := filepath.Join(pgHostTempDir, tocName)
						if wErr := os.WriteFile(hostTOCPath, []byte(filteredTOC), 0o600); wErr == nil {
							defer os.Remove(hostTOCPath)
							pgRestoreArgs = append(pgRestoreArgs, "-L", "/var/lib/postgresql/data/"+tocName)
							activeTOC = filteredTOC
							addLog(fmt.Sprintf("Skipping %d index(es) from pg_restore TOC.", skipped))
						}
					}
				}
				pgRestoreArgs = append(pgRestoreArgs, pgContainerTempPath)

				tracker := newPGRestoreTracker(activeTOC, jobs > 1)
				started := time.Now()
				doneCh := make(chan struct{})
				go func() {
					ticker := time.NewTicker(1 * time.Second)
					defer ticker.Stop()
					tickCount := 0
					var lastDBSize int64
					for {
						select {
						case <-doneCh:
							return
						case <-ticker.C:
							if tickCount%3 == 0 {
								if sz := queryTargetDBSize(); sz > 0 {
									lastDBSize = sz
								}
							}
							tickCount++
							elapsed := time.Since(started).Seconds()
							stepLabel, pct := tracker.Snapshot("")
							var speed float64
							var eta int64
							if elapsed > 0.5 && lastDBSize > 0 {
								speed = float64(lastDBSize) / elapsed
							}
							if pct > 1 && pct < 99 && elapsed > 1 {
								eta = int64(elapsed * (100 - pct) / pct)
							}
							emit(stepLabel, totalBytes, lastDBSize, pct, speed, eta)
						}
					}
				}()

				var outBuf bytes.Buffer
				lw := &lineLogWriter{
					onLine: func(line string) {
						addLog(line)
						tracker.ObserveLine(line)
					},
				}
				mw := io.MultiWriter(&outBuf, lw)

				setStep("Restoring PostgreSQL dump (pg_restore)...")
				code, err := m.docker.ExecStreamCombined(ctx, inst.DBContainerName, pgRestoreArgs, pgEnv, mw)
				close(doneCh)
				lw.Flush()
				if finalSz := queryTargetDBSize(); finalSz > 0 {
					curProg.ProcessedBytes = finalSz
				}
				emit(curProg.Step, totalBytes, curProg.ProcessedBytes, curProg.ProgressPct, curProg.SpeedBytesPerSec, curProg.EtaSeconds)
				if err != nil {
					return err
				}
				outStr := outBuf.String()
				if code != 0 && strings.Contains(outStr, "unsupported version") {
					if opts.MismatchAction == "" {
						return &dumpVersionMismatchError{
							ArchiveVer:   archiveVer,
							CurrentImage: currentImg,
							TargetImage:  targetImg,
							CanUpgrade:   inst.DBMode == models.DBModeDedicated,
						}
					}
					if err := convertWithNewerPG(targetImg, pgHostTempDir, pgBindHostDir, tmpFileName, totalBytes); err != nil {
						return err
					}
				} else if code != 0 && strings.Contains(outStr, "text format dump") {
					setStep("Detected plain SQL dump; restoring via psql...")
					if err := runSQLStdin(dumpSourcePath); err != nil {
						return err
					}
				} else if code != 0 {
					return fmt.Errorf("pg_restore failed (exit %d): %s", code, strings.TrimSpace(outStr))
				}
			}
	} else {
		if err := recreateTargetDB(); err != nil {
			return err
		}
		if err := runSQLStdin(sqlSourcePath); err != nil {
			return err
		}
	}

	// Transfer ownership of restored objects to instance's DB user
	setStep("Reassigning database object ownership...")
	reassignSQL := fmt.Sprintf(`DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE 'ALTER TABLE public.' || quote_ident(r.tablename) || ' OWNER TO ' || quote_ident('%s');
  END LOOP;
  FOR r IN SELECT sequence_name FROM information_schema.sequences WHERE sequence_schema = 'public' LOOP
    EXECUTE 'ALTER SEQUENCE public.' || quote_ident(r.sequence_name) || ' OWNER TO ' || quote_ident('%s');
  END LOOP;
END$$;`, inst.DBUser, inst.DBUser)
	_, _, _ = m.docker.Exec(ctx, inst.DBContainerName, []string{
		"psql", "-U", pgUser, "-d", targetDBName, "-c", reassignSQL,
	}, pgEnv)

	// Restore filestore if included in backup (.zip) and selected
	if wantFilestore && srcFS != "" {
		if info, err := os.Stat(srcFS); err == nil && info.IsDir() {
			setStep("Restoring filestore...")
			dstFS := filepath.Join(m.cfg.InstancesDir(), inst.Name, "data", "filestore", targetDBName)
			_ = os.RemoveAll(dstFS)
			_ = os.MkdirAll(dstFS, 0o777)
			_ = copyDir(srcFS, dstFS)
		}
	}

	// Restore addons if included in backup (.zip) and selected
	if wantAddons && ext == ".zip" {
		if _, err := m.restoreAddonsFromZip(ctx, inst, archivePath, opts.AddonConflictMode, setStep, addLog); err != nil {
			return fmt.Errorf("database restored, but addons restore failed: %w", err)
		}
	}

	if opts.Neutralize {
		setStep("Neutralizing database...")
		if err := m.db.NeutralizeDatabase(ctx, inst, targetDBName); err != nil {
			return fmt.Errorf("database restored, but neutralization failed: %w", err)
		}
	}
	return nil
}

func countTOCItems(tocOut string) int64 {
	var total int64
	for _, l := range strings.Split(tocOut, "\n") {
		trimmed := strings.TrimSpace(l)
		if trimmed != "" && !strings.HasPrefix(trimmed, ";") {
			total++
		}
	}
	return total
}

func isPGRestoreProgressLine(line string) bool {
	return strings.Contains(line, "processing item") ||
		strings.Contains(line, "creating ") ||
		strings.Contains(line, "processing data for table") ||
		strings.Contains(line, "executing ")
}

func detectPGDumpVersion(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	var hdr [8]byte
	if _, err := io.ReadFull(f, hdr[:]); err != nil {
		return ""
	}
	if string(hdr[:5]) != "PGDMP" {
		return ""
	}
	return fmt.Sprintf("%d.%d", hdr[5], hdr[6])
}

type countingReader struct {
	r io.Reader
	n atomic.Int64
}

func (c *countingReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	if n > 0 {
		c.n.Add(int64(n))
	}
	return n, err
}

type lineLogWriter struct {
	buf    bytes.Buffer
	onLine func(string)
}

func (w *lineLogWriter) Write(p []byte) (int, error) {
	w.buf.Write(p)
	for {
		idx := bytes.IndexByte(w.buf.Bytes(), '\n')
		if idx < 0 {
			break
		}
		line := string(w.buf.Next(idx + 1))
		if w.onLine != nil {
			w.onLine(line)
		}
	}
	return len(p), nil
}

func (w *lineLogWriter) Flush() {
	if w.buf.Len() > 0 {
		line := w.buf.String()
		w.buf.Reset()
		if w.onLine != nil {
			w.onLine(line)
		}
	}
}

func extractZipSafe(zipPath, tmpDir string) error {
	r, err := zip.OpenReader(zipPath)
	if err != nil {
		return fmt.Errorf("invalid backup zip: %w", err)
	}
	defer r.Close()

	absTmp, err := filepath.Abs(tmpDir)
	if err != nil {
		return err
	}
	tmpPrefix := absTmp + string(os.PathSeparator)
	for _, f := range r.File {
		if f.Name == "" || filepath.IsAbs(f.Name) {
			continue
		}
		cleaned := filepath.Clean(filepath.FromSlash(strings.ReplaceAll(f.Name, "\\", "/")))
		if cleaned == "." || filepath.IsAbs(cleaned) || cleaned == ".." || strings.HasPrefix(cleaned, ".."+string(os.PathSeparator)) {
			continue
		}
		target, err := filepath.Abs(filepath.Join(absTmp, cleaned))
		if err != nil || !strings.HasPrefix(target, tmpPrefix) {
			continue
		}
		if f.FileInfo().IsDir() {
			_ = os.MkdirAll(target, 0o755)
			continue
		}
		_ = os.MkdirAll(filepath.Dir(target), 0o755)
		rc, err := f.Open()
		if err != nil {
			return err
		}
		out, err := os.Create(target)
		if err != nil {
			rc.Close()
			return err
		}
		_, err = io.Copy(out, rc)
		rc.Close()
		out.Close()
		if err != nil {
			return err
		}
	}
	return nil
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

// DeleteBackup removes a backup file and its state record.
func (m *Manager) DeleteBackup(id string) error {
	var filePath string
	err := m.store.Update(func(s *models.State) error {
		filtered := make([]models.BackupRecord, 0, len(s.Backups))
		found := false
		for _, b := range s.Backups {
			if b.ID == id {
				filePath = b.FilePath
				found = true
				continue
			}
			filtered = append(filtered, b)
		}
		if !found {
			return fmt.Errorf("backup not found")
		}
		s.Backups = filtered
		return nil
	})
	if err != nil {
		return err
	}
	if filePath != "" {
		_ = os.Remove(filePath)
	}
	return nil
}

func (m *Manager) enforceRetention(instanceID, dbName string, keep int) {
	st := m.store.Get()
	var matching []models.BackupRecord
	for _, b := range st.Backups {
		if b.InstanceID == instanceID && b.DBName == dbName && b.Source == "scheduled" {
			matching = append(matching, b)
		}
	}
	sort.Slice(matching, func(i, j int) bool {
		return matching[i].CreatedAt.After(matching[j].CreatedAt)
	})
	for i := keep; i < len(matching); i++ {
		_ = m.DeleteBackup(matching[i].ID)
	}
}

func addFileToZip(zw *zip.Writer, srcPath, zipName string) error {
	f, err := os.Open(srcPath)
	if err != nil {
		return err
	}
	defer f.Close()
	w, err := zw.Create(zipName)
	if err != nil {
		return err
	}
	_, err = io.Copy(w, f)
	return err
}

func copyDir(src, dst string) error {
	return filepath.Walk(src, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		if info.IsDir() {
			return os.MkdirAll(target, 0o777)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		return os.WriteFile(target, data, 0o666)
	})
}

func randomID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
