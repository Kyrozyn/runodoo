package filestore

import (
	"archive/zip"
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestDetectFilestoreInEntries(t *testing.T) {
	// Case 1: filestore/<dbName>/<2-hex>/<file>
	res1 := detectFilestoreInEntries([]archiveEntry{
		{name: "filestore/localmesa/0a/0a1234567890", size: 100},
		{name: "filestore/localmesa/ff/ff9876543210", size: 250},
	})
	if !res1.IsOdooFilestore || res1.DetectedPath != "filestore/localmesa" || res1.DetectedDBName != "localmesa" || res1.HexBuckets != 2 {
		t.Fatalf("unexpected res1: %+v", res1)
	}

	// Case 2: Standard Odoo backup zip (dump.sql + filestore/<2-hex>/<file>)
	res2 := detectFilestoreInEntries([]archiveEntry{
		{name: "dump.sql", size: 50000},
		{name: "manifest.json", size: 500},
		{name: "filestore/1b/1babcdef", size: 400},
		{name: "filestore/2c/2cabcdef", size: 600},
	})
	if !res2.IsOdooFilestore || res2.DetectedPath != "filestore" || res2.DetectedDBName != "" || res2.FileCount != 2 {
		t.Fatalf("unexpected res2: %+v", res2)
	}

	// Case 3: Direct <2-hex>/<file> at archive root
	res3 := detectFilestoreInEntries([]archiveEntry{
		{name: "ab/ab1111", size: 50},
	})
	if !res3.IsOdooFilestore || res3.DetectedPath != "" || res3.DetectedDBName != "" {
		t.Fatalf("unexpected res3: %+v", res3)
	}
}

func TestStageAndApplyRestoreMergeAndReplace(t *testing.T) {
	tmp := t.TempDir()
	mgr := NewManager(filepath.Join(tmp, "instances"), tmp)

	// Build an in-memory zip with filestore/mydb/0a/file1
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, _ := zw.Create("filestore/mydb/0a/file1")
	_, _ = w.Write([]byte("hello-filestore"))
	_ = zw.Close()

	// Pre-populate an existing file in target DB
	if _, _, err := mgr.SaveFile("app1", "mydb", "0b", "oldfile", bytes.NewReader([]byte("old"))); err != nil {
		t.Fatal(err)
	}

	inspect, err := mgr.StageAndInspectArchive("inst1", "backup.zip", bytes.NewReader(buf.Bytes()))
	if err != nil {
		t.Fatalf("StageAndInspectArchive failed: %v", err)
	}
	if inspect.DetectedDBName != "mydb" || inspect.DetectedPath != "filestore/mydb" {
		t.Fatalf("unexpected inspect: %+v", inspect)
	}

	// Apply in merge mode -> both oldfile and file1 should exist
	res, err := mgr.ApplyStagedRestore("inst1", "app1", inspect.StagingID, "mydb", "merge")
	if err != nil {
		t.Fatalf("ApplyStagedRestore merge failed: %v", err)
	}
	if res.RestoredFiles != 1 {
		t.Fatalf("expected 1 restored file, got %d", res.RestoredFiles)
	}
	_, pOld, _, _ := mgr.ResolvePath("app1", "mydb", "0b/oldfile")
	if _, err := os.Stat(pOld); err != nil {
		t.Fatalf("expected oldfile to remain in merge mode: %v", err)
	}

	// Apply again in replace mode -> oldfile should be gone
	inspect2, err := mgr.StageAndInspectArchive("inst1", "backup.zip", bytes.NewReader(buf.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := mgr.ApplyStagedRestore("inst1", "app1", inspect2.StagingID, "mydb", "replace"); err != nil {
		t.Fatalf("ApplyStagedRestore replace failed: %v", err)
	}
	if _, err := os.Stat(pOld); !os.IsNotExist(err) {
		t.Fatalf("expected oldfile to be removed in replace mode")
	}
}

func TestResolvePathTraversalBlocked(t *testing.T) {
	tmp := t.TempDir()
	mgr := NewManager(filepath.Join(tmp, "instances"), tmp)

	if _, _, _, err := mgr.ResolvePath("app1", "../evil", ""); err == nil {
		t.Fatal("expected db traversal to fail")
	}
	if _, _, _, err := mgr.ResolvePath("app1", "mydb", "../../etc/passwd"); err == nil {
		t.Fatal("expected path traversal to fail")
	}
}
