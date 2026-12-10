// Package paths is the on-disk layout of one helper run: a private directory
// the app creates per chat and passes as BH_HOME.
package paths

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// Home is BH_HOME, or a private directory under the system temp dir.
func Home() string {
	if raw := os.Getenv("BH_HOME"); raw != "" {
		return filepath.Clean(raw)
	}
	return filepath.Join(os.TempDir(), "ytimesy-browser-tools-"+itoa(os.Getuid()))
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b []byte
	for ; n > 0; n /= 10 {
		b = append([]byte{byte('0' + n%10)}, b...)
	}
	return string(b)
}

// EnsurePrivateDir creates dir (owner only) and returns it.
func EnsurePrivateDir(dir string) string {
	_, err := os.Stat(dir)
	existed := err == nil
	_ = os.MkdirAll(dir, 0o700)
	if !existed && runtime.GOOS != "windows" {
		_ = os.Chmod(dir, 0o700)
	}
	return dir
}

// RuntimeDir holds the daemon socket.
func RuntimeDir() string { return EnsurePrivateDir(filepath.Join(Home(), "r")) }

// TmpDir holds the daemon log and screenshots.
func TmpDir() string { return EnsurePrivateDir(filepath.Join(Home(), "t")) }

// Disabled reports whether an environment value turns a feature off.
func Disabled(v string) bool {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "0", "false", "no", "off":
		return true
	}
	return false
}

// WriteFileAtomic replaces path with data via a temporary file in the same
// directory, so readers never see a partial file.
func WriteFileAtomic(path string, data []byte, perm os.FileMode) error {
	f, err := os.CreateTemp(filepath.Dir(path), filepath.Base(path)+".*.tmp")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(f.Name()) }()
	_, err = f.Write(data)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Chmod(f.Name(), perm)
	}
	if err == nil {
		err = os.Rename(f.Name(), path)
	}
	return err
}
