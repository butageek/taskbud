//go:build windows

package secret

import (
	"encoding/binary"
	"errors"
	"fmt"
	"syscall"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

func init() {
	checkLayout()
	store = windowsStore{}
}

// windowsStore keeps secrets as Windows Generic credentials in the Credential
// Manager, in the format the Rust `keyring` crate (3.x, windows-native) used:
//
//	TargetName       "<user>.<service>", here "taskbud:<provider>:api-key.Taskbud"
//	UserName         "<user>"
//	Type             CRED_TYPE_GENERIC
//	Persist          CRED_PERSIST_ENTERPRISE
//	CredentialBlob   the key as UTF-16, little endian, no terminator
//
// Matching it byte for byte is what makes a key saved by a Rust release
// readable, and one left behind deletable, by this build.
type windowsStore struct{}

// credential is wincred.h's CREDENTIALW: only Windows 64-bit layouts (amd64,
// arm64) are built, where it is 80 bytes; init checks.
type credential struct {
	Flags              uint32
	Type               uint32
	TargetName         *uint16
	Comment            *uint16
	LastWritten        uint64 // FILETIME, written by the system
	CredentialBlobSize uint32
	_padding           uint32 // aligns the pointer that follows
	CredentialBlob     *byte
	Persist            uint32
	AttributeCount     uint32
	Attributes         uintptr
	TargetAlias        *uint16
	UserName           *uint16
}

const (
	credTypeGeneric       uint32 = 1 // CRED_TYPE_GENERIC
	credPersistEnterprise uint32 = 3 // CRED_PERSIST_ENTERPRISE
	// credMaxBlobSize is CRED_MAX_CREDENTIAL_BLOB_SIZE (5 * 512 bytes).
	credMaxBlobSize = 5 * 512
	// comment is what the Credential Manager holds as the entry's remark.
	comment = "Saved by Taskbud"
)

var (
	advapi32        = windows.NewLazySystemDLL("advapi32.dll")
	procCredReadW   = advapi32.NewProc("CredReadW")
	procCredWriteW  = advapi32.NewProc("CredWriteW")
	procCredDeleteW = advapi32.NewProc("CredDeleteW")
	procCredFree    = advapi32.NewProc("CredFree")
)

func checkLayout() {
	if size := unsafe.Sizeof(credential{}); size != 80 {
		panic(fmt.Sprintf("CREDENTIALW is %d bytes on this build, expected 80", size))
	}
}

func (windowsStore) get(target string) (string, error) {
	name, err := windows.UTF16PtrFromString(target)
	if err != nil {
		return "", err
	}
	var p *credential
	r, _, lastErr := procCredReadW.Call(uintptr(unsafe.Pointer(name)), uintptr(credTypeGeneric), 0, uintptr(unsafe.Pointer(&p)))
	if r == 0 {
		return "", failure(lastErr)
	}
	defer procCredFree.Call(uintptr(unsafe.Pointer(p)))
	blob := unsafe.Slice(p.CredentialBlob, p.CredentialBlobSize)
	if len(blob) == 0 {
		return "", nil
	}
	// 3rd parties may write credential data with an odd number of bytes;
	// make sure not to decode those as UTF-16.
	if len(blob)%2 != 0 {
		return "", errors.New("the saved credential is not text (odd number of bytes)")
	}
	units := make([]uint16, len(blob)/2)
	for i := range units {
		units[i] = binary.LittleEndian.Uint16(blob[2*i:])
	}
	return string(utf16.Decode(units)), nil
}

func (windowsStore) set(target, user, secret string) error {
	name, err := windows.UTF16PtrFromString(target)
	if err != nil {
		return err
	}
	username, err := windows.UTF16PtrFromString(user)
	if err != nil {
		return err
	}
	remark, err := windows.UTF16PtrFromString(comment)
	if err != nil {
		return err
	}
	units := utf16.Encode([]rune(secret))
	if len(units)*2 > credMaxBlobSize {
		return errors.New(fmt.Sprintf("the key is too long (%d bytes as UTF-16, %d allowed)", len(units)*2, credMaxBlobSize))
	}
	// Password strings are stored as UTF-16, little endian: the native
	// charset for Windows strings, which keeps the entry interoperable with
	// native Windows credential APIs. No terminator, as keyring wrote it.
	blob := make([]byte, len(units)*2)
	for i, u := range units {
		binary.LittleEndian.PutUint16(blob[2*i:], u)
	}
	cred := credential{
		Type:               credTypeGeneric,
		TargetName:         name,
		Comment:            remark,
		CredentialBlobSize: uint32(len(blob)),
		Persist:            credPersistEnterprise,
		UserName:           username,
	}
	if len(blob) > 0 {
		cred.CredentialBlob = &blob[0]
	}
	if r, _, lastErr := procCredWriteW.Call(uintptr(unsafe.Pointer(&cred)), 0); r == 0 {
		return failure(lastErr)
	}
	return nil
}

func (windowsStore) delete(target string) error {
	name, err := windows.UTF16PtrFromString(target)
	if err != nil {
		return err
	}
	if r, _, lastErr := procCredDeleteW.Call(uintptr(unsafe.Pointer(name)), uintptr(credTypeGeneric), 0); r == 0 {
		return failure(lastErr)
	}
	return nil
}

// failure turns what CredReadW/CredWriteW/CredDeleteW left in GetLastError
// into an error, with the names the keyring crate used; a missing entry is
// ErrNotFound.
func failure(lastErr error) error {
	var errno syscall.Errno
	if !errors.As(lastErr, &errno) {
		return lastErr
	}
	switch errno {
	case windows.ERROR_NOT_FOUND:
		return fmt.Errorf("%w (Windows ERROR_NOT_FOUND)", ErrNotFound)
	case windows.ERROR_NO_SUCH_LOGON_SESSION:
		return errors.New("Windows ERROR_NO_SUCH_LOGON_SESSION")
	case windows.ERROR_BAD_USERNAME:
		return errors.New("Windows ERROR_BAD_USERNAME")
	case windows.ERROR_INVALID_FLAGS:
		return errors.New("Windows ERROR_INVALID_FLAGS")
	case windows.ERROR_INVALID_PARAMETER:
		return errors.New("Windows ERROR_INVALID_PARAMETER")
	}
	return fmt.Errorf("Windows error code %d", uint32(errno))
}
