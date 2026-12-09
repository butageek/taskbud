// Package ordering implements fractional ordering keys (LexoRank-style).
//
// A key is a string over a 62-symbol alphabet (`0-9A-Za-z`) interpreted as the
// fractional digits of a base-62 number: "U" = 30/62, "UV" = 30/62 + 31/62² …
// Two invariants make byte-wise string order identical to numeric order:
//  1. a key never ends with `0` (no trailing zeros),
//  2. no key is a prefix of another key within the same sibling list.
//
// With those, `ORDER BY order_key` in SQLite (BINARY collation) is correct, and
// inserting between two neighbours only ever writes the single new row.
// The TypeScript frontend mirrors this package verbatim (`src/lib/ordering.ts`)
// so it can create rows optimistically; the shared test vectors live in both.
//
// This is a 1:1 port of the former Rust `core/src/ordering.rs`.
package ordering

import (
	"bytes"
	"fmt"
	"strings"
)

// Alphabet is the 62 symbols a key is made of, in order.
const Alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

// MaxKeyLen is the key length past which a sibling list is rebalanced.
const MaxKeyLen = 12

const (
	zero     byte = 0
	maxDigit byte = 61
	midDigit byte = 30 // 'U'
)

// InvalidKeyError reports a key that is not canonical.
type InvalidKeyError struct{ Key string }

func (e InvalidKeyError) Error() string {
	return fmt.Sprintf("invalid ordering key %s", debugString(e.Key))
}

// BoundsError reports ordering bounds that are not strictly increasing.
type BoundsError struct{ Lower, Upper string }

func (e BoundsError) Error() string {
	return fmt.Sprintf("ordering bounds are not strictly increasing: %s >= %s", debugString(e.Lower), debugString(e.Upper))
}

// debugString formats s the way Rust's `{:?}` did in the error messages.
func debugString(s string) string { return fmt.Sprintf("%q", s) }

func digit(b byte) (byte, bool) {
	i := strings.IndexByte(Alphabet, b)
	if i < 0 {
		return 0, false
	}
	return byte(i), true
}

// IsValid reports whether key is canonical.
func IsValid(key string) bool {
	if key == "" || strings.HasSuffix(key, "0") {
		return false
	}
	for i := 0; i < len(key); i++ {
		if _, ok := digit(key[i]); !ok {
			return false
		}
	}
	return true
}

// Validate returns an error when key is not canonical.
func Validate(key string) error {
	if IsValid(key) {
		return nil
	}
	return InvalidKeyError{Key: key}
}

// First is the canonical first key of an empty list.
func First() string { return string(Alphabet[midDigit]) }

// Ceiling is the smallest canonical key that sorts strictly after a — used
// when appending to the end. It panics when a is not a valid key.
func Ceiling(a string) string { return string(ceilingBytes([]byte(a))) }

func ceilingBytes(a []byte) []byte {
	for i := len(a) - 1; i >= 0; i-- {
		d, ok := digit(a[i])
		if !ok {
			panic(fmt.Sprintf("valid key: %q is not one of the alphabet", a))
		}
		if d < maxDigit {
			out := append([]byte(nil), a[:i]...)
			return append(out, Alphabet[d+1])
		}
	}
	out := append([]byte(nil), a...)
	return append(out, Alphabet[midDigit])
}

// Between returns the canonical key strictly between optional bounds: an
// empty bound is an open end.
func Between(a, b string) (string, error) {
	if a != "" {
		if err := Validate(a); err != nil {
			return "", err
		}
	}
	if b != "" {
		if err := Validate(b); err != nil {
			return "", err
		}
	}
	if a != "" && b != "" && a >= b {
		return "", BoundsError{Lower: a, Upper: b}
	}
	var lower, upper []byte
	if a != "" {
		lower = []byte(a)
	}
	if b != "" {
		upper = []byte(b)
	}
	key, err := mid(lower, upper)
	if err != nil {
		return "", err
	}
	if !IsValid(string(key)) { // what the Rust original debug_asserted
		panic(fmt.Sprintf("generated non-canonical key %q", key))
	}
	return string(key), nil
}

// mid finds a key between two (sub-)keys: a is the lower bound (−∞ when
// empty), b the upper bound (+∞ when empty). Empty slices are legitimate
// (sub-)keys meaning "nothing after the shared prefix".
func mid(a, b []byte) ([]byte, error) {
	if len(b) == 0 {
		return ceilingBytes(a), nil
	}
	n := max(len(a), len(b))
	for i := 0; i < n; i++ {
		da, db := digitAt(a, i), digitAt(b, i)
		if da == db {
			continue
		}
		if da > db {
			return nil, BoundsError{Lower: string(a), Upper: string(b)}
		}
		out := append([]byte(nil), b[:i]...)
		if db-da > 1 {
			return append(out, Alphabet[(da+db)/2]), nil
		}
		// Adjacent digits: descend one level under `da`, staying just above `a`.
		// Anything under `prefix + da` sorts before `prefix + db`, so the upper
		// bound for the remainder is unbounded.
		out = append(out, Alphabet[da])
		var restA []byte
		if len(a) > i+1 {
			restA = a[i+1:]
		}
		return append(out, ceilingBytes(restA)...), nil
	}
	return nil, BoundsError{Lower: string(a), Upper: string(b)}
}

// digitAt reads position i of key as a digit; past the end (or outside the
// alphabet) it is zero, as a missing fractional digit is.
func digitAt(key []byte, i int) byte {
	if i < len(key) {
		if d, ok := digit(key[i]); ok {
			return d
		}
	}
	return zero
}

// IsBetween reports whether a < key < b under the canonical ordering (open
// ends allowed).
func IsBetween(key, a, b string) bool {
	return IsValid(key) &&
		(a == "" || a < key) &&
		(b == "" || key < b)
}

// EvenlySpaced returns n evenly spaced canonical keys (used to rebalance a
// sibling list).
func EvenlySpaced(n int) []string {
	out := make([]string, 0, n)
	if n == 0 {
		return out
	}
	count := int64(n)
	length := int64(1)
	for pow62(length) < 4*count {
		length++
	}
	space := pow62(length)
	for i := int64(0); i < count; i++ {
		value := (2*i + 1) * space / (2 * count)
		for {
			var digits []byte
			for p := length - 1; p >= 0; p-- {
				digits = append(digits, Alphabet[(value/pow62(p))%62])
			}
			// A trailing zero is not canonical: step back one value.
			if digits[len(digits)-1] != Alphabet[zero] {
				out = append(out, string(digits))
				break
			}
			value--
		}
	}
	return out
}

// pow62 returns 62^e for the small exponents EvenlySpaced uses.
func pow62(e int64) int64 {
	var v int64 = 1
	for ; e > 0; e-- {
		v *= 62
	}
	return v
}

// Cmp compares two canonical keys the way SQLite's BINARY collation does: -1,
// 0 or 1.
func Cmp(a, b string) int { return bytes.Compare([]byte(a), []byte(b)) }
