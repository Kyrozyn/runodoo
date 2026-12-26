package recovery

import "testing"

func TestParseConf(t *testing.T) {
	pc := ParseConf("[options]\nadmin_passwd = secret\nworkers = 3\nlist_db = True\n\n# Additional custom directives\nlog_level = debug\n")
	if pc.Options["admin_passwd"] != "secret" || pc.Options["workers"] != "3" {
		t.Fatalf("unexpected options: %v", pc.Options)
	}
	if pc.Custom != "log_level = debug" {
		t.Fatalf("unexpected custom: %q", pc.Custom)
	}
}

func TestDetectVersion(t *testing.T) {
	cases := map[string]string{"odoo:17.0": "17", "odoo:18": "18", "registry/odoo:19.0-custom": "19", "odoo:latest": ""}
	for img, want := range cases {
		if got := string(detectVersion("", img)); got != want {
			t.Errorf("%s: got %q want %q", img, got, want)
		}
	}
	if string(detectVersion("20", "x")) != "20" {
		t.Error("label should win")
	}
}
