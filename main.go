package main

import (
	"embed"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"time"

	"github.com/egoist/mygo"
)

//go:embed all:packs
var embeddedPacks embed.FS

var appVersion = "0.41.1"

func main() {
	mygo.App.SetName("IronReign")

	// Single-instance guard: two concurrent instances would race on the same
	// save directory (autosave rotation, quicksave) and corrupt progress.
	// Smoke tests are exempt so CI can launch headless instances in parallel.
	smokeTestEnv := os.Getenv("IRONREIGN_SMOKE_TEST") == "1"
	if !smokeTestEnv {
		if !mygo.App.RequestSingleInstanceLock() {
			// Arguments were forwarded to the primary instance, which focuses itself.
			return
		}
	}

	var mainWindow *mygo.Window
	if !smokeTestEnv {
		mygo.App.OnSecondInstance(func(_ []string, _ string) {
			if mainWindow == nil {
				mygo.App.Focus()
				return
			}
			if mainWindow.IsMinimized() {
				mainWindow.Restore()
			}
			mainWindow.Show()
			mainWindow.Focus()
			mygo.App.Focus()
		})
	}

	mygo.Bind(
		&SaveService{},
		&PackService{},
		&AppService{},
	)

	mygo.App.WhenReady(func() {
		smokeTest := os.Getenv("IRONREIGN_SMOKE_TEST") == "1"

		pageOpts := mygo.PageOptions{}
		if smokeTest {
			// Prevent WKWebView from throttling requestAnimationFrame and timers
			// during automated headless/non-foreground smoke verification.
			pageOpts.BackgroundThrottling = mygo.ThrottlingOff
		}

		win := mygo.NewWindow(mygo.WindowOptions{
			Title:     "Iron Reign · 铁血之治",
			URL:       "/",
			Width:     1440,
			Height:    900,
			MinWidth:  1100,
			MinHeight: 720,
			Page:      pageOpts,
		})
		mainWindow = win

		if smokeTest {
			if pg := win.Page(); pg != nil {
				pg.OnDidFailLoad(func(loadErr *mygo.LoadError) {
					payload, _ := json.Marshal(map[string]any{
						"smokeTest": true,
						"ok":        false,
						"detail":    loadErr.Error(),
					})
					fmt.Println(string(payload))
					_ = os.Stdout.Sync()
					mygo.App.Exit(1)
				})
				pg.OnRenderProcessGone(func(reason string) {
					payload, _ := json.Marshal(map[string]any{
						"smokeTest": true,
						"ok":        false,
						"detail":    "web render process gone: " + reason,
					})
					fmt.Println(string(payload))
					_ = os.Stdout.Sync()
					mygo.App.Exit(1)
				})
			}

			go func() {
				timer := time.NewTimer(15 * time.Second)
				defer timer.Stop()
				<-timer.C
				payload, _ := json.Marshal(map[string]any{
					"smokeTest": true,
					"ok":        false,
					"detail":    "smoke test watchdog timeout after 15s",
				})
				fmt.Println(string(payload))
				_ = os.Stdout.Sync()
				mygo.App.Exit(1)
			}()
		}
	})

	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}
