package ordering

import (
	"errors"
	"math/rand/v2"
	"slices"
	"testing"
)

func bt(t *testing.T, a, b string) string {
	t.Helper()
	k, err := Between(a, b)
	if err != nil {
		t.Fatalf("Between(%q, %q): %v", a, b, err)
	}
	return k
}

// betweenOK reports a < k < b under byte-wise ordering.
func betweenOK(a, k, b string) bool { return a < k && k < b }

func TestFirstKey(t *testing.T) {
	if got := bt(t, "", ""); got != "U" {
		t.Fatalf("first key = %q, want U", got)
	}
}

func TestAppendsAreStrictlyIncreasingAndShort(t *testing.T) {
	// Each character of length buys ~31 appends before the key grows again.
	keys := []string{bt(t, "", "")}
	for range 300 {
		next := bt(t, keys[len(keys)-1], "")
		if !IsValid(next) {
			t.Fatalf("appended key %q is not valid", next)
		}
		if keys[len(keys)-1] >= next {
			t.Fatalf("%s >= %s", keys[len(keys)-1], next)
		}
		keys = append(keys, next)
	}
	for _, k := range keys {
		if len(k) > 10 {
			t.Fatalf("300 appends should stay short: %s", keys[len(keys)-1])
		}
	}
	sorted := slices.Clone(keys)
	slices.Sort(sorted)
	if !slices.Equal(sorted, keys) {
		t.Fatal("string order must equal generation order")
	}
}

func TestPrependsAreStrictlyDecreasingAndBounded(t *testing.T) {
	// Prepending tightens the gap faster (each digit level lasts ~4 prepends);
	// the DB layer rebalances once a key exceeds MaxKeyLen.
	keys := []string{bt(t, "", "")}
	for range 40 {
		prev := bt(t, "", keys[0])
		if !IsValid(prev) {
			t.Fatalf("prepended key %q is not valid", prev)
		}
		if prev >= keys[0] {
			t.Fatalf("%s >= %s", prev, keys[0])
		}
		keys = append([]string{prev}, keys...)
	}
	for _, k := range keys {
		if len(k) > MaxKeyLen {
			t.Fatalf("key too long: %s", keys[0])
		}
	}
	sorted := slices.Clone(keys)
	slices.Sort(sorted)
	if !slices.Equal(sorted, keys) {
		t.Fatal("string order must equal generation order")
	}
}

func TestMidpointAlwaysLandsBetween(t *testing.T) {
	a, b := "U", "V"
	m := bt(t, a, b)
	if m != "UU" || !betweenOK(a, m, b) {
		t.Fatalf("midpoint of U..V = %q", m)
	}

	m2 := bt(t, a, m)
	if m2 != "UF" || !betweenOK(a, m2, m) {
		t.Fatalf("midpoint of U..UU = %q", m2)
	}

	m3 := bt(t, m, b)
	if m3 != "UV" || !betweenOK(m, m3, b) {
		t.Fatalf("midpoint of UU..V = %q", m3)
	}
}

func TestRandomInsertionKeepsOrder(t *testing.T) {
	keys := []string{bt(t, "", "")}
	rnd := rand.New(rand.NewPCG(0x9E3779B97F4A7C15, 0))
	for range 2000 {
		pos := rnd.IntN(len(keys) + 1)
		a, b := "", ""
		if pos > 0 {
			a = keys[pos-1]
		}
		if pos < len(keys) {
			b = keys[pos]
		}
		k := bt(t, a, b)
		if !IsValid(k) {
			t.Fatalf("inserted key %q is not valid", k)
		}
		if a != "" && b != "" && !betweenOK(a, k, b) {
			t.Fatalf("%s < %s < %s", a, k, b)
		}
		keys = slices.Insert(keys, pos, k)
	}
	sorted := slices.Clone(keys)
	slices.Sort(sorted)
	sorted = slices.Compact(sorted)
	if len(sorted) != len(keys) {
		t.Fatal("all keys unique")
	}
	longest := 0
	for _, k := range keys {
		longest = max(longest, len(k))
	}
	if longest > 8 {
		t.Fatalf("max len %d", longest)
	}
}

func TestCeilingIsTheSmallestKeyAfter(t *testing.T) {
	for _, c := range [][2]string{
		{"U", "V"}, {"Uy", "Uz"}, {"Uz", "V"}, {"z", "zU"}, {"", "U"},
	} {
		if got := Ceiling(c[0]); got != c[1] {
			t.Errorf("Ceiling(%q) = %q, want %q", c[0], got, c[1])
		}
	}
}

func TestRejectsBadInput(t *testing.T) {
	if _, err := Between("B", "A"); err == nil {
		t.Error("Between(B, A) should fail")
	}
	if _, err := Between("A", "A"); err == nil {
		t.Error("Between(A, A) should fail")
	}
	if _, err := Between("A0", ""); err == nil {
		t.Error("trailing zero should fail")
	}
	var invalid InvalidKeyError
	if _, err := Between("A0", ""); !errors.As(err, &invalid) || invalid.Key != "A0" {
		t.Errorf("Between(A0, none) error = %v", err)
	}
	var bounds BoundsError
	if _, err := Between("B", "A"); !errors.As(err, &bounds) || bounds.Lower != "B" || bounds.Upper != "A" {
		t.Errorf("Between(B, A) error = %v", err)
	}
	for _, bad := range []string{"", "A0", "U0", "U*"} {
		if IsValid(bad) {
			t.Errorf("IsValid(%q) should be false", bad)
		}
		if err := Validate(bad); err == nil {
			t.Errorf("Validate(%q) should fail", bad)
		}
	}
	if !IsValid("U") || !IsValid("aZ9") {
		t.Error("canonical keys are valid")
	}
	if err := Validate("U"); err != nil {
		t.Errorf("Validate(U) = %v", err)
	}
}

func TestEvenlySpacedIsSortedAndSpread(t *testing.T) {
	keys := EvenlySpaced(200)
	sorted := slices.Clone(keys)
	slices.Sort(sorted)
	if !slices.Equal(sorted, keys) {
		t.Fatal("evenly spaced keys must be sorted")
	}
	for i, k := range keys {
		if !IsValid(k) {
			t.Fatalf("key %d (%q) is not valid", i, k)
		}
		if i > 0 && keys[i-1] >= k {
			t.Fatalf("keys %d and %d are not increasing", i-1, i)
		}
	}
	for i := 1; i < len(keys); i++ {
		m := bt(t, keys[i-1], keys[i])
		if !betweenOK(keys[i-1], m, keys[i]) {
			t.Fatalf("no room between %s and %s", keys[i-1], keys[i])
		}
	}
	if n := len(EvenlySpaced(0)); n != 0 {
		t.Fatalf("EvenlySpaced(0) returned %d keys", n)
	}
	// One key per sibling, all distinct, for sizes that need more digits.
	for _, n := range []int{1, 31, 32, 1000, 5000} {
		ks := EvenlySpaced(n)
		unique := slices.Clone(ks)
		slices.Sort(unique)
		unique = slices.Compact(unique)
		if len(ks) != n || len(unique) != n {
			t.Errorf("EvenlySpaced(%d): %d keys, %d unique", n, len(ks), len(unique))
		}
	}
}

func TestCmpMatchesStringOrder(t *testing.T) {
	if Cmp("U", "V") >= 0 || Cmp("V", "U") <= 0 || Cmp("U", "U") != 0 {
		t.Fatal("Cmp must order like byte-wise string comparison")
	}
}

// SharedVectorsWithFrontend keeps the vectors in sync with
// src/lib/ordering.test.ts: the TS port must behave like this package.
func TestSharedVectorsWithFrontend(t *testing.T) {
	for _, c := range []struct{ a, b, want string }{
		{"", "", "U"},
		{"U", "", "V"},
		{"", "U", "F"},
		{"U", "V", "UU"},
		{"UU", "V", "UV"},
		{"U", "UU", "UF"},
		{"y", "", "z"},
		{"z", "", "zU"},
		{"A", "B1", "AU"},
		{"A1", "B", "A2"},
		{"Am", "B5", "An"},
		{"Az", "B", "AzU"},
	} {
		if got := bt(t, c.a, c.b); got != c.want {
			t.Errorf("Between(%q, %q) = %q, want %q", c.a, c.b, got, c.want)
		}
	}
}
