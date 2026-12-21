package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
)

var validIDPattern = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,48}$`)

const (
	maxSaveFileBytes = 32 << 20 // 32 MiB upper bound per save file
	maxPackFileBytes = 16 << 20 // 16 MiB upper bound per pack JSON file
	maxModTotalBytes = 48 << 20 // 48 MiB upper bound per imported mod bundle
)

func readBoundedFile(filePath string, maxBytes int64) ([]byte, error) {
	f, err := os.Open(filePath)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()

	if info, err := f.Stat(); err == nil && info.Size() > maxBytes {
		return nil, fmt.Errorf("file %q exceeds size limit (%d > %d bytes)", filepath.Base(filePath), info.Size(), maxBytes)
	}
	data, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxBytes {
		return nil, fmt.Errorf("file %q exceeds size limit (%d bytes)", filepath.Base(filePath), maxBytes)
	}
	return data, nil
}

func readBoundedFSFile(fsys fs.FS, relPath string, maxBytes int64) ([]byte, error) {
	f, err := fsys.Open(relPath)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()

	if info, err := f.Stat(); err == nil && info.Size() > maxBytes {
		return nil, fmt.Errorf("pack file %q exceeds size limit (%d > %d bytes)", relPath, info.Size(), maxBytes)
	}
	data, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxBytes {
		return nil, fmt.Errorf("pack file %q exceeds size limit (%d bytes)", relPath, maxBytes)
	}
	return data, nil
}

// smokeExitFn is invoked by AppService.ReportSmokeResult to terminate the app.
// Tests may override this hook to verify structured smoke reporting without exiting.
var smokeExitFn = func(ok bool) {
	go func() {
		time.Sleep(50 * time.Millisecond)
		if ok {
			mygo.App.Quit()
			return
		}
		mygo.App.Exit(1)
	}()
}

func validateID(kind, id string) error {
	if !validIDPattern.MatchString(id) {
		return fmt.Errorf("invalid %s %q: must match ^[a-zA-Z0-9_-]{1,48}$", kind, id)
	}
	return nil
}

func atomicWriteFile(destPath string, data []byte) error {
	dir := filepath.Dir(destPath)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()

	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Chmod(tmpName, 0o644); err != nil {
		return err
	}
	if err := os.Rename(tmpName, destPath); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func userDataSubdir(parts ...string) (string, error) {
	base, err := mygo.App.Path(mygo.PathUserData)
	if err != nil {
		return "", err
	}
	elems := append([]string{base}, parts...)
	return filepath.Join(elems...), nil
}

// SaveSnapshotMeta mirrors rich display metadata embedded inside SaveData.meta.
type SaveSnapshotMeta struct {
	Kind           string `json:"kind,omitempty"`
	Note           string `json:"note,omitempty"`
	ReasonKey      string `json:"reasonKey,omitempty"`
	Track          string `json:"track,omitempty"`
	LocationID     string `json:"locationId,omitempty"`
	LocationName   string `json:"locationName,omitempty"`
	OrgName        string `json:"orgName,omitempty"`
	Wealth         *int   `json:"wealth,omitempty"`
	Age            *int   `json:"age,omitempty"`
	TotalDays      *int   `json:"totalDays,omitempty"`
	PlayerCharID   string `json:"playerCharId,omitempty"`
	Gender         string `json:"gender,omitempty"`
	PortraitPreset string `json:"portraitPreset,omitempty"`
	OutfitStyle    string `json:"outfitStyle,omitempty"`
}

// SaveSlotMeta summarizes a persisted save file for SaveLoadModal.
type SaveSlotMeta struct {
	SlotID          string            `json:"slotId"`
	UpdatedAt       string            `json:"updatedAt"`
	SizeBytes       int64             `json:"sizeBytes"`
	PackID          string            `json:"packId,omitempty"`
	ScenarioID      string            `json:"scenarioId,omitempty"`
	ProtagonistName string            `json:"protagonistName,omitempty"`
	Year            int               `json:"year,omitempty"`
	Month           int               `json:"month,omitempty"`
	Day             int               `json:"day,omitempty"`
	Meta            *SaveSnapshotMeta `json:"meta,omitempty"`
}

type saveFastHeaderProbe struct {
	PackID     string            `json:"packId"`
	ScenarioID string            `json:"scenarioId"`
	PlayerName string            `json:"playerName"`
	Year       int               `json:"year"`
	Month      int               `json:"month"`
	Day        int               `json:"day"`
	Meta       *SaveSnapshotMeta `json:"meta,omitempty"`
	WorldState struct {
		Year          int    `json:"year"`
		Month         int    `json:"month"`
		Day           int    `json:"day"`
		PlayerCharID  string `json:"playerCharId"`
		ProtagonistID string `json:"protagonistId"`
	} `json:"worldState"`
}

type saveHeaderProbe struct {
	PackID     string            `json:"packId"`
	ScenarioID string            `json:"scenarioId"`
	PlayerName string            `json:"playerName"`
	Year       int               `json:"year"`
	Month      int               `json:"month"`
	Day        int               `json:"day"`
	Meta       *SaveSnapshotMeta `json:"meta,omitempty"`
	WorldState struct {
		Year          int    `json:"year"`
		Month         int    `json:"month"`
		Day           int    `json:"day"`
		PlayerCharID  string `json:"playerCharId"`
		ProtagonistID string `json:"protagonistId"`
		Characters    map[string]struct {
			Name string `json:"name"`
		} `json:"characters"`
	} `json:"worldState"`
}

type cachedDiskSlotMeta struct {
	modTimeUnixNano int64
	sizeBytes       int64
	meta            SaveSlotMeta
}

// SaveService persists multi-slot campaign saves and chronicles under PathUserData.
type SaveService struct {
	mu        sync.Mutex
	metaCache map[string]cachedDiskSlotMeta
}

// ListSlots returns metadata for all valid save slots in <UserData>/saves.
func (s *SaveService) ListSlots() ([]SaveSlotMeta, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	savesDir, err := userDataSubdir("saves")
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(savesDir)
	if err != nil {
		if os.IsNotExist(err) {
			return []SaveSlotMeta{}, nil
		}
		return nil, err
	}

	slots := make([]SaveSlotMeta, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		if strings.HasPrefix(name, ".") || !strings.HasSuffix(name, ".json") {
			continue
		}
		slotID := strings.TrimSuffix(name, ".json")
		if validateID("slotId", slotID) != nil {
			continue
		}
		fullPath := filepath.Join(savesDir, name)
		info, err := entry.Info()
		if err != nil {
			continue
		}
		modNano := info.ModTime().UnixNano()
		sizeBytes := info.Size()
		if sizeBytes > maxSaveFileBytes {
			continue
		}
		if s.metaCache != nil {
			if cached, ok := s.metaCache[slotID]; ok && cached.modTimeUnixNano == modNano && cached.sizeBytes == sizeBytes {
				slots = append(slots, cached.meta)
				continue
			}
		}
		meta := SaveSlotMeta{
			SlotID:    slotID,
			UpdatedAt: info.ModTime().UTC().Format(time.RFC3339),
			SizeBytes: sizeBytes,
		}
		if raw, err := readBoundedFile(fullPath, maxSaveFileBytes); err == nil {
			var fast saveFastHeaderProbe
			if json.Unmarshal(raw, &fast) == nil {
				meta.PackID = fast.PackID
				meta.ScenarioID = fast.ScenarioID
				meta.Year = fast.WorldState.Year
				if meta.Year == 0 {
					meta.Year = fast.Year
				}
				meta.Month = fast.WorldState.Month
				if meta.Month == 0 {
					meta.Month = fast.Month
				}
				meta.Day = fast.WorldState.Day
				if meta.Day == 0 {
					meta.Day = fast.Day
				}
				if name := strings.TrimSpace(fast.PlayerName); name != "" {
					meta.ProtagonistName = name
				}
				if fast.Meta != nil {
					meta.Meta = fast.Meta
				}
				if meta.ProtagonistName == "" && (fast.WorldState.PlayerCharID != "" || fast.WorldState.ProtagonistID != "") {
					var probe saveHeaderProbe
					if json.Unmarshal(raw, &probe) == nil {
						if probe.WorldState.PlayerCharID != "" {
							if c, ok := probe.WorldState.Characters[probe.WorldState.PlayerCharID]; ok {
								meta.ProtagonistName = strings.TrimSpace(c.Name)
							}
						}
						if meta.ProtagonistName == "" && probe.WorldState.ProtagonistID != "" {
							if c, ok := probe.WorldState.Characters[probe.WorldState.ProtagonistID]; ok {
								meta.ProtagonistName = strings.TrimSpace(c.Name)
							}
						}
					}
				}
			}
		}
		if s.metaCache == nil {
			s.metaCache = make(map[string]cachedDiskSlotMeta)
		}
		s.metaCache[slotID] = cachedDiskSlotMeta{
			modTimeUnixNano: modNano,
			sizeBytes:       sizeBytes,
			meta:            meta,
		}
		slots = append(slots, meta)
	}

	sort.Slice(slots, func(i, j int) bool {
		if slots[i].UpdatedAt != slots[j].UpdatedAt {
			return slots[i].UpdatedAt > slots[j].UpdatedAt
		}
		return slots[i].SlotID < slots[j].SlotID
	})
	return slots, nil
}

// SaveSlot atomically saves JSON payload to <UserData>/saves/<slotId>.json.
func (s *SaveService) SaveSlot(slotId string, payload string) error {
	if err := validateID("slotId", slotId); err != nil {
		return err
	}
	if strings.TrimSpace(payload) == "" {
		return errors.New("save payload cannot be empty")
	}
	if int64(len(payload)) > maxSaveFileBytes {
		return fmt.Errorf("save payload exceeds size limit (%d bytes)", maxSaveFileBytes)
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	savesDir, err := userDataSubdir("saves")
	if err != nil {
		return err
	}
	if s.metaCache != nil {
		delete(s.metaCache, slotId)
	}
	return atomicWriteFile(filepath.Join(savesDir, slotId+".json"), []byte(payload))
}

// LoadSlot reads raw JSON from <UserData>/saves/<slotId>.json.
func (s *SaveService) LoadSlot(slotId string) (string, error) {
	if err := validateID("slotId", slotId); err != nil {
		return "", err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	savesDir, err := userDataSubdir("saves")
	if err != nil {
		return "", err
	}
	data, err := readBoundedFile(filepath.Join(savesDir, slotId+".json"), maxSaveFileBytes)
	if err != nil {
		return "", err
	}
	return string(data), nil
}

// DeleteSlot removes <UserData>/saves/<slotId>.json if present.
func (s *SaveService) DeleteSlot(slotId string) error {
	if err := validateID("slotId", slotId); err != nil {
		return err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	savesDir, err := userDataSubdir("saves")
	if err != nil {
		return err
	}
	if s.metaCache != nil {
		delete(s.metaCache, slotId)
	}
	err = os.Remove(filepath.Join(savesDir, slotId+".json"))
	if os.IsNotExist(err) {
		return nil
	}
	return err
}

// ExportSaveFile opens a native save dialog and writes a JSON save backup file.
func (s *SaveService) ExportSaveFile(ctx context.Context, defaultName string, content string) (string, error) {
	safeName := sanitizeExportDefaultName(defaultName, "ironreign-save.json", ".json")

	chosen, err := mygo.Dialog.Save(mygo.SaveDialogOptions{
		Parent:      mygo.CallerWindow(ctx),
		Title:       "导出存档卷宗 · Export Save File",
		DefaultPath: safeName,
		Filters: []mygo.FileFilter{
			{Name: "Iron Reign Save", Extensions: []string{"json"}},
		},
	})
	if err != nil {
		return "", err
	}
	if chosen == "" {
		return "", nil
	}
	if err := atomicWriteFile(chosen, []byte(content)); err != nil {
		return "", err
	}
	return chosen, nil
}

func sanitizeExportDefaultName(defaultName string, fallback string, requiredExt string) string {
	trimmed := strings.TrimSpace(defaultName)
	safeName := filepath.Base(trimmed)
	if safeName == "" || safeName == "." || safeName == ".." || safeName == string(filepath.Separator) {
		return fallback
	}
	if requiredExt != "" && !strings.HasSuffix(strings.ToLower(safeName), strings.ToLower(requiredExt)) {
		safeName += requiredExt
	}
	return safeName
}

// ExportChronicle opens a native save dialog and writes the life-biography scroll.
func (s *SaveService) ExportChronicle(ctx context.Context, defaultName string, content string) (string, error) {
	safeName := sanitizeExportDefaultName(defaultName, "ironreign-chronicle.md", "")

	chosen, err := mygo.Dialog.Save(mygo.SaveDialogOptions{
		Parent:      mygo.CallerWindow(ctx),
		Title:       "导出人物列传 · Export Chronicle",
		DefaultPath: safeName,
		Filters: []mygo.FileFilter{
			{Name: "Chronicle", Extensions: []string{"md", "txt"}},
		},
	})
	if err != nil {
		return "", err
	}
	if chosen == "" {
		return "", nil
	}
	if err := atomicWriteFile(chosen, []byte(content)); err != nil {
		return "", err
	}
	return chosen, nil
}

// osExecutableFn resolves the running binary path; tests may override this hook.
var osExecutableFn = os.Executable

// renameDirFn performs directory renames during atomic mod replacement; tests may override this hook.
var renameDirFn = os.Rename

func userModsDir() (string, error) {
	return userDataSubdir("mods")
}

func isDevPackOverrideAllowed() bool {
	return mygo.IsDev() || os.Getenv("IRONREIGN_DEV_PACKS") == "1"
}

func portableModsDir() string {
	exePath, err := osExecutableFn()
	if err != nil || strings.TrimSpace(exePath) == "" {
		return ""
	}
	if resolved, err := filepath.EvalSymlinks(exePath); err == nil && strings.TrimSpace(resolved) != "" {
		exePath = resolved
	}
	return filepath.Join(filepath.Dir(exePath), "mods")
}

// PackSourceInfo describes a discovered official pack or external mod.
type PackSourceInfo struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	Version      string `json:"version"`
	Source       string `json:"source"` // "builtin" | "mod"
	ManifestJSON string `json:"manifestJson"`
}

type manifestProbe struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Version string `json:"version"`
}

type resolvedPack struct {
	info    PackSourceInfo
	fsys    fs.FS
	diskDir string
}

// PackService discovers and safely reads built-in scenario packs, external mods,
// and per-pack custom characters.
type PackService struct {
	mu              sync.Mutex
	cacheValid      bool
	cachedPacks     map[string]resolvedPack
	cachedSummaries []PackSourceInfo
}

// InvalidateCache clears cached pack discovery state so the next lookup re-scans disk.
func (p *PackService) InvalidateCache() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.invalidateCacheLocked()
}

func (p *PackService) invalidateCacheLocked() {
	p.cacheValid = false
	p.cachedPacks = nil
	p.cachedSummaries = nil
}

func readManifestFromFS(fsys fs.FS, fallbackID, source string) (PackSourceInfo, bool) {
	raw, err := readBoundedFSFile(fsys, "manifest.json", maxPackFileBytes)
	if err != nil {
		return PackSourceInfo{}, false
	}
	var probe manifestProbe
	if err := json.Unmarshal(raw, &probe); err != nil {
		return PackSourceInfo{}, false
	}
	id := strings.TrimSpace(probe.ID)
	if id == "" {
		id = fallbackID
	}
	if validateID("packId", id) != nil {
		return PackSourceInfo{}, false
	}
	name := strings.TrimSpace(probe.Name)
	if name == "" {
		name = id
	}
	version := strings.TrimSpace(probe.Version)
	if version == "" {
		version = "0.1.0"
	}
	return PackSourceInfo{
		ID:           id,
		Name:         name,
		Version:      version,
		Source:       source,
		ManifestJSON: string(raw),
	}, true
}

func scanDiskPackDir(baseDir, source string, into map[string]resolvedPack, allowOverrideBuiltin bool) {
	trimmed := strings.TrimSpace(baseDir)
	if trimmed == "" {
		return
	}
	if abs, err := filepath.Abs(trimmed); err == nil {
		trimmed = abs
	}
	entries, err := os.ReadDir(trimmed)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		dirName := entry.Name()
		if validateID("packId", dirName) != nil {
			continue
		}
		packDir := filepath.Join(trimmed, dirName)
		fsys := os.DirFS(packDir)
		info, ok := readManifestFromFS(fsys, dirName, source)
		if !ok {
			continue
		}
		if existing, exists := into[info.ID]; exists && existing.info.Source == "builtin" && !allowOverrideBuiltin {
			continue
		}
		into[info.ID] = resolvedPack{
			info:    info,
			fsys:    fsys,
			diskDir: packDir,
		}
	}
}

func (p *PackService) discoverPacks() map[string]resolvedPack {
	if p.cacheValid && p.cachedPacks != nil {
		return p.cachedPacks
	}

	packs := make(map[string]resolvedPack)

	// 1. Embedded built-in packs (always available in single-binary builds).
	if sub, err := fs.Sub(embeddedPacks, "packs"); err == nil {
		if entries, err := fs.ReadDir(sub, "."); err == nil {
			for _, entry := range entries {
				if !entry.IsDir() {
					continue
				}
				dirName := entry.Name()
				if validateID("packId", dirName) != nil {
					continue
				}
				packFS, err := fs.Sub(sub, dirName)
				if err != nil {
					continue
				}
				if info, ok := readManifestFromFS(packFS, dirName, "builtin"); ok {
					packs[info.ID] = resolvedPack{
						info: info,
						fsys: packFS,
					}
				}
			}
		}
	}

	// 2. Working-directory ./packs overrides embedded built-in packs ONLY in dev
	// or when explicitly opted in via IRONREIGN_DEV_PACKS=1.
	if isDevPackOverrideAllowed() {
		scanDiskPackDir("packs", "builtin", packs, true)
	}

	// 3. External mods directories:
	//    - relative ./mods (dev/test only)
	//    - portable <exeDir>/mods next to executable
	//    - <UserData>/mods
	//    - IRONREIGN_MODS_DIR
	scannedModDirs := make(map[string]struct{}, 4)
	scanModDirOnce := func(dir string) {
		trimmed := strings.TrimSpace(dir)
		if trimmed == "" {
			return
		}
		norm := filepath.Clean(trimmed)
		if abs, err := filepath.Abs(norm); err == nil {
			norm = abs
		}
		if _, seen := scannedModDirs[norm]; seen {
			return
		}
		scannedModDirs[norm] = struct{}{}
		scanDiskPackDir(norm, "mod", packs, false)
	}

	if mygo.IsDev() {
		scanModDirOnce("mods")
	}
	if exeMods := portableModsDir(); exeMods != "" {
		scanModDirOnce(exeMods)
	}
	if uMods, err := userModsDir(); err == nil {
		scanModDirOnce(uMods)
	}
	if envMods := strings.TrimSpace(os.Getenv("IRONREIGN_MODS_DIR")); envMods != "" {
		scanModDirOnce(envMods)
	}

	summaries := make([]PackSourceInfo, 0, len(packs))
	for _, rp := range packs {
		summaries = append(summaries, rp.info)
	}
	sort.Slice(summaries, func(i, j int) bool {
		if summaries[i].Source != summaries[j].Source {
			return summaries[i].Source == "builtin"
		}
		return summaries[i].ID < summaries[j].ID
	})

	p.cachedPacks = packs
	p.cachedSummaries = summaries
	p.cacheValid = true
	return p.cachedPacks
}

// ListPacks enumerates all built-in packs and external mods.
func (p *PackService) ListPacks() ([]PackSourceInfo, error) {
	p.mu.Lock()
	defer p.mu.Unlock()

	_ = p.discoverPacks()
	out := make([]PackSourceInfo, len(p.cachedSummaries))
	copy(out, p.cachedSummaries)
	return out, nil
}

// ListPackFiles lists all relative .json paths within a validated pack or mod.
func (p *PackService) ListPackFiles(packId string) ([]string, error) {
	if err := validateID("packId", packId); err != nil {
		return nil, err
	}

	p.mu.Lock()
	defer p.mu.Unlock()

	discovered := p.discoverPacks()
	rp, ok := discovered[packId]
	if !ok {
		return nil, fmt.Errorf("pack %q not found", packId)
	}

	files := make([]string, 0)
	err := fs.WalkDir(rp.fsys, ".", func(filePath string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() {
			return nil
		}
		if strings.HasSuffix(strings.ToLower(filePath), ".json") {
			files = append(files, path.Clean(filePath))
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	sort.Strings(files)
	return files, nil
}

func sanitizePackRelPath(relPath string) (string, error) {
	if relPath == "" {
		return "", errors.New("relPath cannot be empty")
	}
	if strings.Contains(relPath, "\x00") || strings.Contains(relPath, "\\") {
		return "", fmt.Errorf("invalid pack relative path %q", relPath)
	}
	if strings.HasPrefix(relPath, "/") || filepath.IsAbs(relPath) {
		return "", fmt.Errorf("absolute path not allowed: %q", relPath)
	}
	if len(relPath) >= 2 && relPath[1] == ':' {
		return "", fmt.Errorf("drive path not allowed: %q", relPath)
	}
	for _, seg := range strings.Split(relPath, "/") {
		if seg == ".." {
			return "", fmt.Errorf("path traversal not allowed: %q", relPath)
		}
	}
	cleaned := path.Clean(relPath)
	if cleaned == "." || cleaned == ".." || strings.HasPrefix(cleaned, "../") || !fs.ValidPath(cleaned) {
		return "", fmt.Errorf("invalid pack relative path %q", relPath)
	}
	return cleaned, nil
}

// ReadPackFile safely reads a relative file inside the specified pack or mod.
func (p *PackService) ReadPackFile(packId string, relPath string) (string, error) {
	if err := validateID("packId", packId); err != nil {
		return "", err
	}
	cleaned, err := sanitizePackRelPath(relPath)
	if err != nil {
		return "", err
	}

	p.mu.Lock()
	defer p.mu.Unlock()

	discovered := p.discoverPacks()
	rp, ok := discovered[packId]
	if !ok {
		return "", fmt.Errorf("pack %q not found", packId)
	}

	if rp.diskDir != "" {
		rootAbs, err := filepath.EvalSymlinks(rp.diskDir)
		if err != nil {
			return "", err
		}
		targetPath := filepath.Join(rootAbs, filepath.FromSlash(cleaned))
		targetReal, err := filepath.EvalSymlinks(targetPath)
		if err != nil {
			return "", err
		}
		relCheck, err := filepath.Rel(rootAbs, targetReal)
		if err != nil || relCheck == ".." || strings.HasPrefix(relCheck, ".."+string(filepath.Separator)) {
			return "", fmt.Errorf("path escapes pack root: %q", relPath)
		}
	}

	data, err := readBoundedFSFile(rp.fsys, cleaned, maxPackFileBytes)
	if err != nil {
		return "", err
	}
	return string(data), nil
}

// ImportModFiles atomically installs a validated JSON mod bundle into <UserData>/mods/<packId>.
func (p *PackService) ImportModFiles(packId string, files map[string]string) error {
	if err := validateID("packId", packId); err != nil {
		return err
	}
	manifestRaw, ok := files["manifest.json"]
	if !ok || strings.TrimSpace(manifestRaw) == "" || !json.Valid([]byte(manifestRaw)) {
		return errors.New("mod bundle must include valid manifest.json")
	}

	p.mu.Lock()
	defer p.mu.Unlock()

	discovered := p.discoverPacks()
	if existing, exists := discovered[packId]; exists && existing.info.Source == "builtin" {
		return fmt.Errorf("cannot overwrite builtin pack %q", packId)
	}

	modsRoot, err := userModsDir()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(modsRoot, 0o755); err != nil {
		return err
	}

	stageDir, err := os.MkdirTemp(modsRoot, ".import-*")
	if err != nil {
		return err
	}
	cleanupStage := true
	defer func() {
		if cleanupStage {
			_ = os.RemoveAll(stageDir)
		}
	}()

	var totalBytes int64
	for rawRel, content := range files {
		cleaned, err := sanitizePackRelPath(rawRel)
		if err != nil {
			return err
		}
		if !strings.HasSuffix(strings.ToLower(cleaned), ".json") {
			return fmt.Errorf("unsupported non-json file in mod bundle: %q", cleaned)
		}
		fileBytes := int64(len(content))
		if fileBytes > maxPackFileBytes {
			return fmt.Errorf("mod file %q exceeds %d bytes", cleaned, maxPackFileBytes)
		}
		totalBytes += fileBytes
		if totalBytes > maxModTotalBytes {
			return fmt.Errorf("mod bundle exceeds %d bytes limit", maxModTotalBytes)
		}
		if !json.Valid([]byte(content)) {
			return fmt.Errorf("invalid JSON in mod file %q", cleaned)
		}
		dest := filepath.Join(stageDir, filepath.FromSlash(cleaned))
		if err := atomicWriteFile(dest, []byte(content)); err != nil {
			return err
		}
	}

	targetDir := filepath.Join(modsRoot, packId)
	var backupDir string
	hasBackup := false

	if _, statErr := os.Stat(targetDir); statErr == nil {
		tmpBackup, err := os.MkdirTemp(modsRoot, ".backup-"+packId+"-*")
		if err != nil {
			return err
		}
		if err := os.Remove(tmpBackup); err != nil {
			_ = os.RemoveAll(tmpBackup)
			return err
		}
		backupDir = tmpBackup
		if err := renameDirFn(targetDir, backupDir); err != nil {
			return err
		}
		hasBackup = true
	} else if !os.IsNotExist(statErr) {
		return statErr
	}

	p.invalidateCacheLocked()
	if err := renameDirFn(stageDir, targetDir); err != nil {
		if hasBackup {
			if rbErr := renameDirFn(backupDir, targetDir); rbErr != nil {
				return fmt.Errorf("atomic replace mod %q failed: %w (rollback failed: %v)", packId, err, rbErr)
			}
		}
		return err
	}
	cleanupStage = false
	if hasBackup {
		_ = os.RemoveAll(backupDir)
	}
	return nil
}

// RemoveMod deletes an external mod directory from <UserData>/mods/<packId>.
func (p *PackService) RemoveMod(packId string) error {
	if err := validateID("packId", packId); err != nil {
		return err
	}

	p.mu.Lock()
	defer p.mu.Unlock()

	discovered := p.discoverPacks()
	if existing, exists := discovered[packId]; exists && existing.info.Source == "builtin" {
		return fmt.Errorf("cannot remove builtin pack %q", packId)
	}

	modsRoot, err := userModsDir()
	if err != nil {
		return err
	}
	targetDir := filepath.Join(modsRoot, packId)
	p.invalidateCacheLocked()
	return os.RemoveAll(targetDir)
}

// SaveCustomCharacters persists per-pack custom characters to <UserData>/custom_characters/<packId>.json.
func (p *PackService) SaveCustomCharacters(packId string, charsJson string) error {
	if err := validateID("packId", packId); err != nil {
		return err
	}
	if strings.TrimSpace(charsJson) == "" || !json.Valid([]byte(charsJson)) {
		return errors.New("charsJson must be valid non-empty JSON")
	}

	p.mu.Lock()
	defer p.mu.Unlock()

	dir, err := userDataSubdir("custom_characters")
	if err != nil {
		return err
	}
	return atomicWriteFile(filepath.Join(dir, packId+".json"), []byte(charsJson))
}

// LoadCustomCharacters reads per-pack custom characters, returning "[]" if absent.
func (p *PackService) LoadCustomCharacters(packId string) (string, error) {
	if err := validateID("packId", packId); err != nil {
		return "", err
	}

	p.mu.Lock()
	defer p.mu.Unlock()

	dir, err := userDataSubdir("custom_characters")
	if err != nil {
		return "", err
	}
	data, err := os.ReadFile(filepath.Join(dir, packId+".json"))
	if err != nil {
		if os.IsNotExist(err) {
			return "[]", nil
		}
		return "", err
	}
	return string(data), nil
}

// AppEnv exposes runtime environment details to the frontend.
type AppEnv struct {
	Platform    string `json:"platform"`
	AppVersion  string `json:"appVersion"`
	UserDataDir string `json:"userDataDir"`
	ModsDir     string `json:"modsDir"`
	SmokeTest   bool   `json:"smokeTest"`
}

// AppService exposes runtime diagnostics and smoke-test reporting.
type AppService struct {
	mu sync.Mutex
}

// GetEnv returns platform, version, data directories, and smoke-test flags.
func (a *AppService) GetEnv() (AppEnv, error) {
	a.mu.Lock()
	defer a.mu.Unlock()

	userDataDir, err := mygo.App.Path(mygo.PathUserData)
	if err != nil {
		return AppEnv{}, err
	}
	modsDir := strings.TrimSpace(os.Getenv("IRONREIGN_MODS_DIR"))
	if modsDir == "" {
		modsDir = filepath.Join(userDataDir, "mods")
	}
	return AppEnv{
		Platform:    runtime.GOOS + "/" + runtime.GOARCH,
		AppVersion:  appVersion,
		UserDataDir: userDataDir,
		ModsDir:     modsDir,
		SmokeTest:   os.Getenv("IRONREIGN_SMOKE_TEST") == "1",
	}, nil
}

// ReportSmokeResult logs structured smoke-test JSON and exits when in smoke-test mode.
func (a *AppService) ReportSmokeResult(ok bool, detail string) error {
	a.mu.Lock()
	defer a.mu.Unlock()

	payload, err := json.Marshal(map[string]any{
		"smokeTest": true,
		"ok":        ok,
		"detail":    detail,
	})
	if err != nil {
		return err
	}
	fmt.Println(string(payload))
	_ = os.Stdout.Sync()

	if os.Getenv("IRONREIGN_SMOKE_TEST") == "1" {
		smokeExitFn(ok)
	}
	return nil
}
