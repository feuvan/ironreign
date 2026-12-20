package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/egoist/mygo"
)

func setupTestUserData(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	mygo.App.SetName("IronReignTest")
	mygo.App.SetPath(mygo.PathUserData, dir)
	t.Cleanup(func() {
		mygo.App.SetPath(mygo.PathUserData, "")
	})
	return dir
}

func TestSaveServiceLifecycleAndValidation(t *testing.T) {
	setupTestUserData(t)
	svc := &SaveService{}

	// Empty initially.
	slots, err := svc.ListSlots()
	if err != nil {
		t.Fatalf("ListSlots failed: %v", err)
	}
	if len(slots) != 0 {
		t.Fatalf("expected 0 slots, got %d", len(slots))
	}

	// Reject invalid slot IDs.
	for _, badID := range []string{"", "../escape", "a/b", "slot.json", "bad space", strings.Repeat("x", 49)} {
		if err := svc.SaveSlot(badID, `{"ok":true}`); err == nil {
			t.Errorf("SaveSlot(%q) should fail validation", badID)
		}
		if _, err := svc.LoadSlot(badID); err == nil {
			t.Errorf("LoadSlot(%q) should fail validation", badID)
		}
		if err := svc.DeleteSlot(badID); err == nil {
			t.Errorf("DeleteSlot(%q) should fail validation", badID)
		}
	}

	if err := svc.SaveSlot("slot_1", "   "); err == nil {
		t.Fatal("SaveSlot with empty payload should fail")
	}

	payload := `{
		"schemaVersion": 1,
		"packId": "dayin-core",
		"scenarioId": "epic_crack",
		"worldState": {
			"year": 1,
			"month": 4,
			"day": 12,
			"protagonistId": "hero_1",
			"characters": {
				"hero_1": { "name": "沈策" }
			}
		}
	}`
	if err := svc.SaveSlot("slot_1", payload); err != nil {
		t.Fatalf("SaveSlot failed: %v", err)
	}

	slots, err = svc.ListSlots()
	if err != nil {
		t.Fatalf("ListSlots after save failed: %v", err)
	}
	if len(slots) != 1 {
		t.Fatalf("expected 1 slot, got %d", len(slots))
	}
	meta := slots[0]
	if meta.SlotID != "slot_1" || meta.PackID != "dayin-core" || meta.ScenarioID != "epic_crack" || meta.ProtagonistName != "沈策" || meta.Year != 1 || meta.Month != 4 || meta.Day != 12 {
		t.Fatalf("unexpected slot metadata: %+v", meta)
	}

	loaded, err := svc.LoadSlot("slot_1")
	if err != nil {
		t.Fatalf("LoadSlot failed: %v", err)
	}
	if loaded != payload {
		t.Fatalf("loaded payload mismatch: got %q", loaded)
	}

	if err := svc.DeleteSlot("slot_1"); err != nil {
		t.Fatalf("DeleteSlot failed: %v", err)
	}
	if err := svc.DeleteSlot("slot_1"); err != nil {
		t.Fatalf("idempotent DeleteSlot failed: %v", err)
	}
	slots, err = svc.ListSlots()
	if err != nil {
		t.Fatalf("ListSlots after delete failed: %v", err)
	}
	if len(slots) != 0 {
		t.Fatalf("expected 0 slots after delete, got %d", len(slots))
	}

	// Verify real saveLoad.ts schema (top-level playerName + worldState.playerCharId).
	realTopPayload := `{
		"schemaVersion": 1,
		"packId": "dayin-core",
		"scenarioId": "epic_crack",
		"playerName": "林渊",
		"year": 2,
		"month": 7,
		"day": 18,
		"worldState": {
			"year": 2,
			"month": 7,
			"day": 18,
			"playerCharId": "char_linyuan",
			"characters": {
				"char_linyuan": { "name": "林渊·改" }
			}
		}
	}`
	if err := svc.SaveSlot("slot_real_top", realTopPayload); err != nil {
		t.Fatalf("SaveSlot(slot_real_top) failed: %v", err)
	}

	// Also verify fallback to worldState.characters[worldState.playerCharId].name when playerName is absent.
	realFallbackPayload := `{
		"schemaVersion": 1,
		"packId": "dayin-core",
		"scenarioId": "shuffled_chaos",
		"worldState": {
			"year": 3,
			"month": 11,
			"day": 5,
			"playerCharId": "char_suwan",
			"characters": {
				"char_suwan": { "name": "苏婉" }
			}
		}
	}`
	if err := svc.SaveSlot("slot_real_fallback", realFallbackPayload); err != nil {
		t.Fatalf("SaveSlot(slot_real_fallback) failed: %v", err)
	}

	slots, err = svc.ListSlots()
	if err != nil {
		t.Fatalf("ListSlots for real payloads failed: %v", err)
	}
	byID := make(map[string]SaveSlotMeta, len(slots))
	for _, s := range slots {
		byID[s.SlotID] = s
	}
	if got := byID["slot_real_top"]; got.ProtagonistName != "林渊" || got.Year != 2 || got.Month != 7 || got.Day != 18 || got.ScenarioID != "epic_crack" {
		t.Fatalf("unexpected metadata for slot_real_top: %+v", got)
	}
	if got := byID["slot_real_fallback"]; got.ProtagonistName != "苏婉" || got.Year != 3 || got.Month != 11 || got.Day != 5 || got.ScenarioID != "shuffled_chaos" {
		t.Fatalf("unexpected metadata for slot_real_fallback: %+v", got)
	}

	// Verify metadata cache hit and invalidation upon overwrite.
	slotsCached, err := svc.ListSlots()
	if err != nil || len(slotsCached) != 2 {
		t.Fatalf("cached ListSlots failed: len=%d err=%v", len(slotsCached), err)
	}
	updatedPayload := strings.Replace(realTopPayload, `"year": 2`, `"year": 9`, -1)
	if err := svc.SaveSlot("slot_real_top", updatedPayload); err != nil {
		t.Fatalf("SaveSlot overwrite failed: %v", err)
	}
	slotsAfterUpdate, err := svc.ListSlots()
	if err != nil {
		t.Fatalf("ListSlots after overwrite failed: %v", err)
	}
	for _, s := range slotsAfterUpdate {
		if s.SlotID == "slot_real_top" && s.Year != 9 {
			t.Fatalf("expected cache invalidation to reflect Year=9, got %+v", s)
		}
	}

	if gotName := sanitizeExportDefaultName("ironreign-slot_1", "ironreign-save.json", ".json"); gotName != "ironreign-slot_1.json" {
		t.Fatalf("unexpected sanitizeExportDefaultName result: %q", gotName)
	}
	if gotName := sanitizeExportDefaultName("  ", "ironreign-save.json", ".json"); gotName != "ironreign-save.json" {
		t.Fatalf("unexpected empty sanitizeExportDefaultName fallback: %q", gotName)
	}
}

func writeTestMod(t *testing.T, baseDir, packID, name string, files map[string]string) string {
	t.Helper()
	packDir := filepath.Join(baseDir, packID)
	if err := os.MkdirAll(filepath.Join(packDir, "events"), 0o755); err != nil {
		t.Fatal(err)
	}
	manifest := map[string]any{
		"id":         packID,
		"name":       name,
		"version":    "1.2.3",
		"eventFiles": []string{"events/custom.json"},
	}
	rawManifest, _ := json.Marshal(manifest)
	if err := os.WriteFile(filepath.Join(packDir, "manifest.json"), rawManifest, 0o644); err != nil {
		t.Fatal(err)
	}
	for rel, content := range files {
		target := filepath.Join(packDir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(target, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return packDir
}

func TestPackServiceModsTraversalAndCustomChars(t *testing.T) {
	userData := setupTestUserData(t)
	userMods := filepath.Join(userData, "mods")
	envMods := t.TempDir()
	t.Setenv("IRONREIGN_MODS_DIR", envMods)

	writeTestMod(t, userMods, "mod-alpha", "Alpha Mod", map[string]string{
		"events/custom.json": `{"events":[{"id":"e1"}]}`,
		"narrative.json":     `{"templates":{"hello":"天下大势"}}`,
	})
	modBetaDir := writeTestMod(t, envMods, "mod-beta", "Beta Mod", map[string]string{
		"events/custom.json": `{"events":[{"id":"e2"}]}`,
	})

	// Create an outside secret file and a symlink inside mod-beta trying to escape.
	secretFile := filepath.Join(t.TempDir(), "secret.json")
	if err := os.WriteFile(secretFile, []byte(`{"secret":true}`), 0o644); err != nil {
		t.Fatal(err)
	}
	_ = os.Symlink(secretFile, filepath.Join(modBetaDir, "escape.json"))

	svc := &PackService{}

	packs, err := svc.ListPacks()
	if err != nil {
		t.Fatalf("ListPacks failed: %v", err)
	}
	var ids []string
	for _, p := range packs {
		ids = append(ids, p.ID+":"+p.Source)
	}
	if !slices.Contains(ids, "mod-alpha:mod") || !slices.Contains(ids, "mod-beta:mod") {
		t.Fatalf("expected both external mods in ListPacks, got %v", ids)
	}

	files, err := svc.ListPackFiles("mod-alpha")
	if err != nil {
		t.Fatalf("ListPackFiles failed: %v", err)
	}
	expectedFiles := []string{"events/custom.json", "manifest.json", "narrative.json"}
	if !slices.Equal(files, expectedFiles) {
		t.Fatalf("ListPackFiles mismatch: got %v, want %v", files, expectedFiles)
	}

	ev, err := svc.ReadPackFile("mod-alpha", "events/custom.json")
	if err != nil {
		t.Fatalf("ReadPackFile failed: %v", err)
	}
	if !strings.Contains(ev, `"e1"`) {
		t.Fatalf("unexpected ReadPackFile content: %s", ev)
	}

	// Reject invalid packIds and traversal attempts.
	for _, badPack := range []string{"", "../mod-alpha", "mod/alpha", "mod.alpha", strings.Repeat("a", 49)} {
		if _, err := svc.ListPackFiles(badPack); err == nil {
			t.Errorf("ListPackFiles(%q) should fail", badPack)
		}
		if _, err := svc.ReadPackFile(badPack, "manifest.json"); err == nil {
			t.Errorf("ReadPackFile(%q) should fail", badPack)
		}
		if err := svc.SaveCustomCharacters(badPack, "[]"); err == nil {
			t.Errorf("SaveCustomCharacters(%q) should fail", badPack)
		}
		if _, err := svc.LoadCustomCharacters(badPack); err == nil {
			t.Errorf("LoadCustomCharacters(%q) should fail", badPack)
		}
	}

	for _, badRel := range []string{"", "..", "../manifest.json", "events/../../secret.json", "/etc/passwd", `events\custom.json`, "C:/secret.json", "."} {
		if _, err := svc.ReadPackFile("mod-alpha", badRel); err == nil {
			t.Errorf("ReadPackFile traversal %q should fail", badRel)
		}
	}

	if _, err := svc.ReadPackFile("mod-beta", "escape.json"); err == nil {
		t.Fatal("ReadPackFile should reject symlink escaping pack root")
	}

	// Per-pack custom character isolation.
	if got, err := svc.LoadCustomCharacters("mod-alpha"); err != nil || got != "[]" {
		t.Fatalf("expected empty custom chars [], got %q (err=%v)", got, err)
	}
	if err := svc.SaveCustomCharacters("mod-alpha", "not-json"); err == nil {
		t.Fatal("SaveCustomCharacters should reject invalid JSON")
	}
	charsJSON := `[{"id":"custom_1","name":"陆青衣"}]`
	if err := svc.SaveCustomCharacters("mod-alpha", charsJSON); err != nil {
		t.Fatalf("SaveCustomCharacters failed: %v", err)
	}
	gotAlpha, err := svc.LoadCustomCharacters("mod-alpha")
	if err != nil || gotAlpha != charsJSON {
		t.Fatalf("LoadCustomCharacters(mod-alpha) mismatch: got %q, err=%v", gotAlpha, err)
	}
	gotBeta, err := svc.LoadCustomCharacters("mod-beta")
	if err != nil || gotBeta != "[]" {
		t.Fatalf("custom characters leaked across packs: mod-beta got %q, err=%v", gotBeta, err)
	}
}

func TestAppServiceEnvAndSmokeResult(t *testing.T) {
	userData := setupTestUserData(t)
	customMods := filepath.Join(t.TempDir(), "custom-mods")
	t.Setenv("IRONREIGN_MODS_DIR", customMods)
	t.Setenv("IRONREIGN_SMOKE_TEST", "1")

	svc := &AppService{}
	env, err := svc.GetEnv()
	if err != nil {
		t.Fatalf("GetEnv failed: %v", err)
	}
	if env.UserDataDir != userData || env.ModsDir != customMods || !env.SmokeTest || env.AppVersion != appVersion {
		t.Fatalf("unexpected AppEnv: %+v", env)
	}

	origExit := smokeExitFn
	t.Cleanup(func() { smokeExitFn = origExit })

	var exitedWith *bool
	smokeExitFn = func(ok bool) {
		exitedWith = &ok
	}

	if err := svc.ReportSmokeResult(true, "window and ipc verified"); err != nil {
		t.Fatalf("ReportSmokeResult failed: %v", err)
	}
	if exitedWith == nil || !*exitedWith {
		t.Fatalf("expected smokeExitFn(true) to be called, got %v", exitedWith)
	}
}

func TestPackServiceImportRemoveModAndBoundedReads(t *testing.T) {
	userData := setupTestUserData(t)
	packSvc := &PackService{}

	// Builtin packs cannot be overwritten or removed.
	if err := packSvc.ImportModFiles("dayin-core", map[string]string{
		"manifest.json": `{"id":"dayin-core","name":"Hijack","version":"9.9.9"}`,
	}); err == nil {
		t.Fatal("expected ImportModFiles to reject overwriting builtin pack")
	}
	if err := packSvc.RemoveMod("dayin-core"); err == nil {
		t.Fatal("expected RemoveMod to reject removing builtin pack")
	}

	// Valid external mod import with nested events/ and i18n/ relative paths.
	modFiles := map[string]string{
		"manifest.json":       `{"id":"mod-imported","name":"Imported Scroll","version":"0.2.0","eventFiles":["events/mod_evt.json"]}`,
		"events/mod_evt.json": `{"events":[]}`,
		"i18n/en.json":        `{"manifest":{"name":"Imported Scroll EN"}}`,
	}
	if err := packSvc.ImportModFiles("mod-imported", modFiles); err != nil {
		t.Fatalf("ImportModFiles failed: %v", err)
	}

	listedFiles, err := packSvc.ListPackFiles("mod-imported")
	if err != nil {
		t.Fatalf("ListPackFiles(mod-imported) failed: %v", err)
	}
	if !slices.Equal(listedFiles, []string{"events/mod_evt.json", "i18n/en.json", "manifest.json"}) {
		t.Fatalf("unexpected imported mod files: %v", listedFiles)
	}

	if err := packSvc.RemoveMod("mod-imported"); err != nil {
		t.Fatalf("RemoveMod(mod-imported) failed: %v", err)
	}
	if _, err := packSvc.ListPackFiles("mod-imported"); err == nil {
		t.Fatal("expected removed mod to no longer exist")
	}

	// Bounded read helper rejects files exceeding maxBytes.
	oversized := filepath.Join(userData, "oversized.json")
	if err := os.WriteFile(oversized, []byte(strings.Repeat("a", 256)), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := readBoundedFile(oversized, 128); err == nil {
		t.Fatal("expected readBoundedFile to reject file exceeding maxBytes")
	}
}
