package app

import (
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"math"
	"os"
	"path/filepath"

	"github.com/egoist/mygo"
)

// WindowStates is mygo's WindowStateStore for the main window (its
// WindowOptions.StateKey): mygo's window-state.json in the data directory,
// beside settings.json — where the Tauri releases kept their
// .window-state.json, which it reads until mygo has written a file of its
// own, so after an upgrade the window opens where the last release left it.
type WindowStates struct {
	// Dir is the data directory.
	Dir string
	// ScaleOf returns the scale factor of the display a rectangle given in
	// the screen's pixels is on: mygo.Screen in production. It is needed
	// only to read the Tauri file, whose bounds are in pixels.
	ScaleOf func(r mygo.Rectangle) float64
}

const (
	windowStateFile = "window-state.json"
	// tauriStateFile is what tauri-plugin-window-state wrote.
	tauriStateFile = ".window-state.json"
)

// LoadWindowStates returns mygo's states, else the Tauri releases', else
// none.
func (s WindowStates) LoadWindowStates() (map[string]mygo.WindowState, error) {
	data, err := os.ReadFile(filepath.Join(s.Dir, windowStateFile))
	if err == nil {
		var states map[string]mygo.WindowState
		if err := json.Unmarshal(data, &states); err != nil {
			return nil, err // a damaged file is ignored, and replaced by the next save
		}
		return states, nil
	}
	if !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	data, err = os.ReadFile(filepath.Join(s.Dir, tauriStateFile))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	} else if err != nil {
		return nil, err
	}
	scaleOf := s.ScaleOf
	if scaleOf == nil {
		scaleOf = func(mygo.Rectangle) float64 { return 1 }
	}
	states, err := tauriStates(data, scaleOf)
	if err != nil {
		// A file of another program's that cannot be read is not ours to
		// report: the window gets its options.
		log.Printf("%s is unreadable (%v); the window opens with its defaults", tauriStateFile, err)
		return nil, nil
	}
	return states, nil
}

// SaveWindowStates writes the states atomically, through a temporary file
// renamed over the old one.
func (s WindowStates) SaveWindowStates(states map[string]mygo.WindowState) error {
	data, err := json.MarshalIndent(states, "", "  ")
	if err != nil {
		return err
	}
	path := filepath.Join(s.Dir, windowStateFile)
	if err := os.WriteFile(path+".tmp", data, 0o644); err != nil {
		return err
	}
	if err := os.Rename(path+".tmp", path); err != nil {
		_ = os.Remove(path + ".tmp")
		return err
	}
	return nil
}

// tauriState is tauri-plugin-window-state's WindowState: the window's normal
// bounds — inner size and outer position — in the screen's pixels, and its
// flags. A maximized window keeps the bounds it had before.
type tauriState struct {
	Width      int32 `json:"width"`
	Height     int32 `json:"height"`
	X          int32 `json:"x"`
	Y          int32 `json:"y"`
	Maximized  bool  `json:"maximized"`
	FullScreen bool  `json:"fullscreen"`
}

// tauriStates converts the Tauri releases' file into mygo's states. The
// bounds stay in pixels (which mygo on Windows restores exactly), and gain
// their DIPs, which give the restored window its size on that display.
func tauriStates(data []byte, scaleOf func(mygo.Rectangle) float64) (map[string]mygo.WindowState, error) {
	var old map[string]tauriState
	if err := json.Unmarshal(data, &old); err != nil {
		return nil, err
	}
	states := make(map[string]mygo.WindowState, len(old))
	for key, t := range old {
		pixels := mygo.Rectangle{X: int(t.X), Y: int(t.Y), Width: int(t.Width), Height: int(t.Height)}
		scale := scaleOf(pixels)
		if scale <= 0 {
			scale = 1
		}
		states[key] = mygo.WindowState{
			X:           dip(pixels.X, scale),
			Y:           dip(pixels.Y, scale),
			Width:       dip(pixels.Width, scale),
			Height:      dip(pixels.Height, scale),
			Maximized:   t.Maximized,
			FullScreen:  t.FullScreen,
			PixelX:      pixels.X,
			PixelY:      pixels.Y,
			PixelWidth:  pixels.Width,
			PixelHeight: pixels.Height,
		}
	}
	return states, nil
}

func dip(px int, scale float64) int { return int(math.Round(float64(px) / scale)) }

// ScreenScale is ScaleOf with mygo.Screen: the scale of the display a
// rectangle in pixels is most on. mygo places its displays in the screen's
// pixels divided by the smallest scale among them, so that is the coordinate
// system to look the rectangle up in.
func ScreenScale(r mygo.Rectangle) float64 {
	displays := mygo.Screen.Displays()
	if len(displays) == 0 {
		return 1
	}
	smallest := displays[0].ScaleFactor
	for _, d := range displays[1:] {
		smallest = math.Min(smallest, d.ScaleFactor)
	}
	if smallest <= 0 {
		return 1
	}
	in := mygo.Rectangle{
		X:      dip(r.X, smallest),
		Y:      dip(r.Y, smallest),
		Width:  dip(r.Width, smallest),
		Height: dip(r.Height, smallest),
	}
	if scale := mygo.Screen.DisplayMatching(in).ScaleFactor; scale > 0 {
		return scale
	}
	return smallest
}
