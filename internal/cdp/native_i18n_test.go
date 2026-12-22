package cdp

import (
	"strings"
	"testing"
)

func TestIsNativeI18nEnabled(t *testing.T) {
	t.Setenv(nativeI18nEnv, "")
	if !isNativeI18nEnabled() {
		t.Fatalf("expected enabled by default when %s is empty", nativeI18nEnv)
	}
	t.Setenv(nativeI18nEnv, "1")
	if !isNativeI18nEnabled() {
		t.Fatalf("expected enabled when %s is 1", nativeI18nEnv)
	}
	t.Setenv(nativeI18nEnv, "0")
	if isNativeI18nEnabled() {
		t.Fatalf("expected disabled when %s is 0", nativeI18nEnv)
	}
}

func TestNativeI18nRedirectScriptGuards(t *testing.T) {
	script := nativeI18nRedirectScript("http://127.0.0.1:12345")
	for _, want := range []string{
		`location.origin !== "http://127.0.0.1:12345"`,
		"__antigravityHansNativeI18nInstalled",
		`window.localStorage?.getItem("antigravityHansLang") === 'en'`,
		"/i18n/en.json",
		"/i18n/zh-CN.json",
		"res && res.ok ? res : origFetch(input, init)",
	} {
		if !strings.Contains(script, want) {
			t.Errorf("redirect script missing %q", want)
		}
	}
}
