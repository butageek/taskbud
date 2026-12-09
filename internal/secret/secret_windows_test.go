//go:build windows

package secret

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"testing"
	"time"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

// utf16le is s as the CredentialBlob: UTF-16 code units, little endian, no
// terminator.
func utf16le(s string) []byte {
	units := utf16.Encode([]rune(s))
	out := make([]byte, len(units)*2)
	for i, u := range units {
		binary.LittleEndian.PutUint16(out[2*i:], u)
	}
	return out
}

// The store must speak the format the Rust `keyring` crate wrote: this is the
// proof, against the real Credential Manager (it runs in the Windows CI job).
func TestWindowsCredentialMatchesTheKeyringFormat(t *testing.T) {
	provider := fmt.Sprintf("test-%d", time.Now().UnixNano())
	target, user := TargetName(provider), UserName(provider)
	var s windowsStore
	defer func() {
		if err := s.delete(target); err != nil && !errors.Is(err, ErrNotFound) {
			t.Errorf("cleanup: %v", err)
		}
	}()

	if _, err := s.get(target); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a missing entry reads as ErrNotFound, got %v", err)
	}
	if err := s.delete(target); !errors.Is(err, ErrNotFound) {
		t.Fatalf("deleting a missing entry is ErrNotFound, got %v", err)
	}

	// Non-ASCII proves the blob is UTF-16 and not UTF-8.
	secret := "sk-tëst-秘密-" + provider
	if err := s.set(target, user, secret); err != nil {
		t.Fatalf("set: %v", err)
	}

	// Read the raw credential the way keyring's extract_credential did.
	name, err := windows.UTF16PtrFromString(target)
	if err != nil {
		t.Fatal(err)
	}
	var p *credential
	if r, _, lastErr := procCredReadW.Call(uintptr(unsafe.Pointer(name)), uintptr(credTypeGeneric), 0, uintptr(unsafe.Pointer(&p))); r == 0 {
		t.Fatalf("CredReadW: %v", failure(lastErr))
	}
	defer procCredFree.Call(uintptr(unsafe.Pointer(p)))
	if got := windows.UTF16PtrToString(p.TargetName); got != target {
		t.Errorf("TargetName = %q, want %q", got, target)
	}
	if got := windows.UTF16PtrToString(p.UserName); got != user {
		t.Errorf("UserName = %q, want %q", got, user)
	}
	if p.Type != credTypeGeneric || p.Persist != credPersistEnterprise || p.Flags != 0 || p.AttributeCount != 0 {
		t.Errorf("Type=%d Persist=%d Flags=%d AttributeCount=%d, want 1 3 0 0", p.Type, p.Persist, p.Flags, p.AttributeCount)
	}
	blob := unsafe.Slice(p.CredentialBlob, p.CredentialBlobSize)
	if !bytes.Equal(blob, utf16le(secret)) {
		t.Errorf("CredentialBlob = %x, want %x", blob, utf16le(secret))
	}

	got, err := s.get(target)
	if err != nil || got != secret {
		t.Fatalf("get = %q, %v", got, err)
	}

	// set replaces; delete removes.
	if err := s.set(target, user, "second"); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.get(target); got != "second" {
		t.Fatalf("after overwrite = %q", got)
	}
	if err := s.delete(target); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if _, err := s.get(target); !errors.Is(err, ErrNotFound) {
		t.Fatalf("after delete: %v", err)
	}
}
