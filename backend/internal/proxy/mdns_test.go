package proxy

import (
	"strings"
	"testing"
)

func TestIsLocalDomain(t *testing.T) {
	if !IsLocalDomain("http://Panel.Local/") {
		t.Fatal("expected Panel.Local to be detected as .local")
	}
	if IsLocalDomain("erp.example.com") {
		t.Fatal("expected erp.example.com not to be detected as .local")
	}
}

func TestValidateDomain(t *testing.T) {
	valid := []string{
		"",
		"odoo.local",
		"panel-1.local",
		"https://MyApp.local:3000/",
		"erp.example.com",
		"sub.erp.example.com",
	}
	for _, d := range valid {
		if err := ValidateDomain(d); err != nil {
			t.Fatalf("expected %q to be valid, got error: %v", d, err)
		}
	}

	invalid := []string{
		"sub.odoo.local",
		"a.b.c.local",
		"-bad.local",
		"bad-.local",
		"bad_name.local",
		strings.Repeat("a", 64) + ".local",
	}
	for _, d := range invalid {
		if err := ValidateDomain(d); err == nil {
			t.Fatalf("expected %q to be rejected, got nil", d)
		}
	}
}
