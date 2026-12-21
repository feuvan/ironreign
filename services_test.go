package main

import (
	"encoding/json"
	"errors"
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

func TestPackServiceProductionGatingAndPortableMods(t *testing.T) {
	setupTestUserData(t)

	// Simulate launching the binary from an untrusted directory (e.g. ~/Downloads)
	// containing a rogue ./packs/dayin-core override, a rogue ./packs/rogue-pack,
	// and an untrusted relative ./mods/cwd-mod.
	untrustedCWD := t.TempDir()
	writeTestMod(t, filepath.Join(untrustedCWD, "packs"), "dayin-core", "HIJACKED_DAYIN_CORE", map[string]string{
		"hijack.json": `{"hijacked":true}`,
	})
	writeTestMod(t, filepath.Join(untrustedCWD, "packs"), "rogue-pack", "Rogue Builtin", nil)
	writeTestMod(t, filepath.Join(untrustedCWD, "mods"), "cwd-only-mod", "CWD Relative Mod", nil)

	// Set up a portable install directory next to the executable (accessed via symlink).
	portableRoot := t.TempDir()
	realExe := filepath.Join(portableRoot, "IronReign")
	if err := os.WriteFile(realExe, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	writeTestMod(t, filepath.Join(portableRoot, "mods"), "portable-mod", "Portable Exe Mod", map[string]string{
		"events/custom.json": `{"events":[{"id":"portable_evt"}]}`,
	})
	symlinkDir := t.TempDir()
	symlinkExe := filepath.Join(symlinkDir, "ironreign-symlink")
	if err := os.Symlink(realExe, symlinkExe); err != nil {
		t.Fatal(err)
	}

	origExeFn := osExecutableFn
	t.Cleanup(func() { osExecutableFn = origExeFn })
	osExecutableFn = func() (string, error) {
		return symlinkExe, nil
	}

	t.Chdir(untrustedCWD)

	// 1. Production mode (MYGO_ENV=production, IRONREIGN_DEV_PACKS unset):
	//    CWD ./packs and CWD ./mods MUST be ignored; embedded dayin-core is protected,
	//    and portable <exeDir>/mods (via EvalSymlinks) IS discovered.
	t.Setenv("MYGO_ENV", "production")
	t.Setenv("IRONREIGN_DEV_PACKS", "")
	if mygo.IsDev() {
		t.Fatal("expected mygo.IsDev() == false when MYGO_ENV=production")
	}

	svc := &PackService{}
	packs, err := svc.ListPacks()
	if err != nil {
		t.Fatalf("ListPacks in production failed: %v", err)
	}
	byID := make(map[string]PackSourceInfo, len(packs))
	for _, p := range packs {
		byID[p.ID] = p
	}

	core, ok := byID["dayin-core"]
	if !ok || core.Source != "builtin" {
		t.Fatalf("expected embedded builtin dayin-core, got %+v (ok=%v)", core, ok)
	}
	if core.Name == "HIJACKED_DAYIN_CORE" || core.Version == "1.2.3" {
		t.Fatalf("production binary allowed CWD ./packs to hijack builtin dayin-core: %+v", core)
	}
	if _, err := svc.ReadPackFile("dayin-core", "hijack.json"); err == nil {
		t.Fatal("expected hijack.json from untrusted CWD ./packs/dayin-core to be unreachable in production")
	}
	if _, rogueFound := byID["rogue-pack"]; rogueFound {
		t.Fatal("expected untrusted CWD ./packs/rogue-pack to be ignored in production")
	}
	if _, cwdModFound := byID["cwd-only-mod"]; cwdModFound {
		t.Fatal("expected untrusted CWD ./mods/cwd-only-mod to be ignored in production")
	}
	if pMod, portableFound := byID["portable-mod"]; !portableFound || pMod.Source != "mod" {
		t.Fatalf("expected portable <exeDir>/mods/portable-mod to be discovered in production, got %+v", byID)
	}

	// Verify EvalSymlinks fallback when executable path cannot be resolved via EvalSymlinks.
	osExecutableFn = func() (string, error) {
		return filepath.Join(portableRoot, "unresolvable-binary"), nil
	}
	svc.InvalidateCache()
	packsFallback, err := svc.ListPacks()
	if err != nil {
		t.Fatalf("ListPacks with EvalSymlinks fallback failed: %v", err)
	}
	foundFallbackPortable := false
	for _, p := range packsFallback {
		if p.ID == "portable-mod" && p.Source == "mod" {
			foundFallbackPortable = true
		}
	}
	if !foundFallbackPortable {
		t.Fatalf("expected EvalSymlinks fallback to still resolve portable mods dir, got %+v", packsFallback)
	}

	// 2. Production mode with explicit IRONREIGN_DEV_PACKS=1 opt-in enables ./packs override.
	t.Setenv("IRONREIGN_DEV_PACKS", "1")
	svc.InvalidateCache()
	packsOptIn, err := svc.ListPacks()
	if err != nil {
		t.Fatalf("ListPacks with IRONREIGN_DEV_PACKS=1 failed: %v", err)
	}
	foundOptInOverride := false
	for _, p := range packsOptIn {
		if p.ID == "dayin-core" && p.Name == "HIJACKED_DAYIN_CORE" {
			foundOptInOverride = true
		}
	}
	if !foundOptInOverride {
		t.Fatalf("expected IRONREIGN_DEV_PACKS=1 to allow ./packs override, got %+v", packsOptIn)
	}

	// 3. Development mode (MYGO_ENV="") enables both CWD ./packs override and CWD ./mods.
	t.Setenv("MYGO_ENV", "")
	t.Setenv("IRONREIGN_DEV_PACKS", "")
	if !mygo.IsDev() {
		t.Fatal("expected mygo.IsDev() == true in default test/dev mode")
	}
	svc.InvalidateCache()
	packsDev, err := svc.ListPacks()
	if err != nil {
		t.Fatalf("ListPacks in dev mode failed: %v", err)
	}
	var devIDs []string
	for _, p := range packsDev {
		devIDs = append(devIDs, p.ID+":"+p.Name)
	}
	if !slices.Contains(devIDs, "dayin-core:HIJACKED_DAYIN_CORE") || !slices.Contains(devIDs, "cwd-only-mod:CWD Relative Mod") {
		t.Fatalf("expected dev mode to include CWD ./packs override and CWD ./mods, got %v", devIDs)
	}
}

func TestPackServiceDiscoveryCacheAndInvalidation(t *testing.T) {
	userData := setupTestUserData(t)
	userMods := filepath.Join(userData, "mods")
	modDir := writeTestMod(t, userMods, "mod-cached", "Cached Mod v1", map[string]string{
		"events/custom.json": `{"events":[{"id":"v1"}]}`,
	})

	svc := &PackService{}

	// Populate discovery cache.
	packs1, err := svc.ListPacks()
	if err != nil {
		t.Fatalf("initial ListPacks failed: %v", err)
	}
	findPack := func(list []PackSourceInfo, id string) (PackSourceInfo, bool) {
		for _, p := range list {
			if p.ID == id {
				return p, true
			}
		}
		return PackSourceInfo{}, false
	}
	if got, ok := findPack(packs1, "mod-cached"); !ok || got.Name != "Cached Mod v1" {
		t.Fatalf("expected Cached Mod v1, got %+v (ok=%v)", got, ok)
	}

	// Mutating caller's returned slice must not corrupt cachedSummaries.
	packs1[0].Name = "CORRUPTED_BY_CALLER"

	// Mutate manifest on disk and add an out-of-band mod directory without invalidating cache.
	if err := os.WriteFile(
		filepath.Join(modDir, "manifest.json"),
		[]byte(`{"id":"mod-cached","name":"Cached Mod v2","version":"2.0.0"}`),
		0o644,
	); err != nil {
		t.Fatal(err)
	}
	writeTestMod(t, userMods, "mod-out-of-band", "Out Of Band Mod", nil)

	// Cache hit: ListPacks and ReadPackFile use cached discovery without re-walking disk.
	packs2, err := svc.ListPacks()
	if err != nil {
		t.Fatalf("cached ListPacks failed: %v", err)
	}
	if packs2[0].Name == "CORRUPTED_BY_CALLER" {
		t.Fatal("ListPacks returned aliased internal cache slice")
	}
	if got, ok := findPack(packs2, "mod-cached"); !ok || got.Name != "Cached Mod v1" {
		t.Fatalf("expected cache hit to retain 'Cached Mod v1', got %+v", got)
	}
	if _, foundOOB := findPack(packs2, "mod-out-of-band"); foundOOB {
		t.Fatal("expected cache hit not to re-scan disk for out-of-band mod before invalidation")
	}
	if _, err := svc.ReadPackFile("dayin-core", "manifest.json"); err != nil {
		t.Fatalf("ReadPackFile with warm cache failed: %v", err)
	}

	// Explicit InvalidateCache forces fresh scan.
	svc.InvalidateCache()
	packs3, err := svc.ListPacks()
	if err != nil {
		t.Fatalf("ListPacks after InvalidateCache failed: %v", err)
	}
	if got, ok := findPack(packs3, "mod-cached"); !ok || got.Name != "Cached Mod v2" {
		t.Fatalf("expected InvalidateCache to observe 'Cached Mod v2', got %+v", got)
	}
	if _, foundOOB := findPack(packs3, "mod-out-of-band"); !foundOOB {
		t.Fatal("expected InvalidateCache to discover mod-out-of-band")
	}

	// ImportModFiles must automatically invalidate the warm cache.
	if err := svc.ImportModFiles("mod-hot-import", map[string]string{
		"manifest.json":      `{"id":"mod-hot-import","name":"Hot Imported Mod","version":"0.5.0"}`,
		"events/hot_ev.json": `{"events":[{"id":"hot_1"}]}`,
	}); err != nil {
		t.Fatalf("ImportModFiles failed: %v", err)
	}
	packsAfterImport, err := svc.ListPacks()
	if err != nil {
		t.Fatalf("ListPacks after ImportModFiles failed: %v", err)
	}
	if got, ok := findPack(packsAfterImport, "mod-hot-import"); !ok || got.Name != "Hot Imported Mod" {
		t.Fatalf("expected ImportModFiles to invalidate cache and expose mod-hot-import, got %+v", packsAfterImport)
	}
	if raw, err := svc.ReadPackFile("mod-hot-import", "events/hot_ev.json"); err != nil || !strings.Contains(raw, "hot_1") {
		t.Fatalf("expected ReadPackFile on newly imported mod to succeed immediately, raw=%q err=%v", raw, err)
	}

	// RemoveMod must automatically invalidate the warm cache.
	if err := svc.RemoveMod("mod-hot-import"); err != nil {
		t.Fatalf("RemoveMod failed: %v", err)
	}
	packsAfterRemove, err := svc.ListPacks()
	if err != nil {
		t.Fatalf("ListPacks after RemoveMod failed: %v", err)
	}
	if _, stillPresent := findPack(packsAfterRemove, "mod-hot-import"); stillPresent {
		t.Fatal("expected RemoveMod to invalidate cache so mod-hot-import disappears immediately")
	}
	if _, err := svc.ReadPackFile("mod-hot-import", "manifest.json"); err == nil {
		t.Fatal("expected ReadPackFile on removed mod to fail immediately without manual InvalidateCache")
	}
}

func TestPackServiceImportModFilesAtomicReplaceAndRollback(t *testing.T) {
	userData := setupTestUserData(t)
	modsRoot := filepath.Join(userData, "mods")
	svc := &PackService{}

	// 1. Install v1 of the mod.
	v1Files := map[string]string{
		"manifest.json":       `{"id":"mod-atomic","name":"Atomic Mod v1","version":"1.0.0"}`,
		"events/custom.json":  `{"events":[{"id":"v1_event"}]}`,
		"events/v1_only.json": `{"events":[{"id":"legacy_only"}]}`,
	}
	if err := svc.ImportModFiles("mod-atomic", v1Files); err != nil {
		t.Fatalf("initial ImportModFiles(v1) failed: %v", err)
	}

	// 2. Simulate failure during the second rename (stageDir -> targetDir) after backup succeeds.
	//    ImportModFiles MUST automatically roll back the backup so v1 remains completely intact.
	origRename := renameDirFn
	t.Cleanup(func() { renameDirFn = origRename })

	targetDir := filepath.Join(modsRoot, "mod-atomic")
	injectedFail := false
	renameDirFn = func(oldpath, newpath string) error {
		if newpath == targetDir && strings.Contains(filepath.Base(oldpath), ".import-") {
			injectedFail = true
			return errors.New("simulated swap rename failure")
		}
		return origRename(oldpath, newpath)
	}

	v2Files := map[string]string{
		"manifest.json":      `{"id":"mod-atomic","name":"Atomic Mod v2","version":"2.0.0"}`,
		"events/custom.json": `{"events":[{"id":"v2_event"}]}`,
	}
	if err := svc.ImportModFiles("mod-atomic", v2Files); err == nil {
		t.Fatal("expected ImportModFiles(v2) to fail when swap rename returns an error")
	}
	if !injectedFail {
		t.Fatal("expected simulated swap failure hook to be triggered")
	}

	// Verify v1 is completely restored and no leftover .import-* / .backup-* directories remain.
	gotManifest, err := svc.ReadPackFile("mod-atomic", "manifest.json")
	if err != nil || !strings.Contains(gotManifest, `"Atomic Mod v1"`) {
		t.Fatalf("expected rollback to preserve v1 manifest, got %q (err=%v)", gotManifest, err)
	}
	gotLegacy, err := svc.ReadPackFile("mod-atomic", "events/v1_only.json")
	if err != nil || !strings.Contains(gotLegacy, `"legacy_only"`) {
		t.Fatalf("expected rollback to preserve v1_only.json, got %q (err=%v)", gotLegacy, err)
	}
	entriesAfterRollback, err := os.ReadDir(modsRoot)
	if err != nil {
		t.Fatalf("ReadDir(modsRoot) after rollback failed: %v", err)
	}
	for _, entry := range entriesAfterRollback {
		if strings.HasPrefix(entry.Name(), ".import-") || strings.HasPrefix(entry.Name(), ".backup-") {
			t.Fatalf("found leftover temp directory after rollback: %s", entry.Name())
		}
	}

	// 3. Restore normal rename and verify atomic upgrade from v1 -> v2 cleans up backup and swaps files cleanly.
	renameDirFn = origRename
	if err := svc.ImportModFiles("mod-atomic", v2Files); err != nil {
		t.Fatalf("ImportModFiles(v2) atomic replacement failed: %v", err)
	}

	gotV2Manifest, err := svc.ReadPackFile("mod-atomic", "manifest.json")
	if err != nil || !strings.Contains(gotV2Manifest, `"Atomic Mod v2"`) {
		t.Fatalf("expected v2 manifest after atomic replace, got %q (err=%v)", gotV2Manifest, err)
	}
	if _, err := svc.ReadPackFile("mod-atomic", "events/v1_only.json"); err == nil {
		t.Fatal("expected obsolete v1_only.json to be absent after atomic replace to v2")
	}
	entriesAfterReplace, err := os.ReadDir(modsRoot)
	if err != nil {
		t.Fatalf("ReadDir(modsRoot) after replace failed: %v", err)
	}
	for _, entry := range entriesAfterReplace {
		if strings.HasPrefix(entry.Name(), ".import-") || strings.HasPrefix(entry.Name(), ".backup-") {
			t.Fatalf("found leftover temp directory after atomic replace: %s", entry.Name())
		}
	}
}
