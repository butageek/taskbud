package db

import (
	"fmt"
	"strconv"
	"strings"
	"time"
)

// parseDate reads a calendar date and returns it zero-padded (`2026-1-5` →
// `2026-01-05`), reporting whether it is a real date. It accepts a year of up
// to four digits (or any length with an explicit sign) and a one- or two-digit
// month and day; anything else, and a day the month does not have, is refused.
func parseDate(s string) (string, bool) {
	rest := s
	signed := false
	negative := false
	if len(rest) > 0 && (rest[0] == '-' || rest[0] == '+') {
		signed, negative = true, rest[0] == '-'
		rest = rest[1:]
	}
	yearText := leadingDigits(rest)
	if yearText == "" || (!signed && len(yearText) > 4) {
		return "", false
	}
	year, err := strconv.Atoi(yearText)
	if err != nil || year > 262143 {
		return "", false
	}
	if negative {
		year = -year
	}
	rest = rest[len(yearText):]
	if !strings.HasPrefix(rest, "-") {
		return "", false
	}
	rest = rest[1:]
	monthText := leadingDigits(rest)
	if len(monthText) < 1 || len(monthText) > 2 {
		return "", false
	}
	month, _ := strconv.Atoi(monthText)
	rest = rest[len(monthText):]
	if !strings.HasPrefix(rest, "-") {
		return "", false
	}
	dayText := strings.TrimPrefix(rest, "-")
	if len(dayText) < 1 || len(dayText) > 2 {
		return "", false
	}
	day, err := strconv.Atoi(dayText)
	if err != nil {
		return "", false
	}
	// A real calendar date: time.Date normalizes overflow away, so compare.
	if month < 1 || month > 12 || day < 1 || day > daysIn(month, year) {
		return "", false
	}
	if year < 0 {
		return fmt.Sprintf("-%04d-%02d-%02d", -year, month, day), true
	}
	return fmt.Sprintf("%04d-%02d-%02d", year, month, day), true
}

func leadingDigits(s string) string {
	i := 0
	for i < len(s) && s[i] >= '0' && s[i] <= '9' {
		i++
	}
	return s[:i]
}

func daysIn(month, year int) int {
	// time.Date normalizes, so day 0 of the next month is its last day.
	return time.Date(year, time.Month(month+1), 0, 0, 0, 0, 0, time.UTC).Day()
}

// compareDates orders two dates by calendar value, returning -1, 0 or 1.
// It compares parsed components rather than strings so years of different
// widths (and negative years) sort correctly.
func compareDates(a, b string) int {
	ay, am, ad, aok := dateParts(a)
	by, bm, bd, bok := dateParts(b)
	if !aok || !bok {
		return strings.Compare(a, b)
	}
	switch {
	case ay != by:
		return cmpInt(ay, by)
	case am != bm:
		return cmpInt(am, bm)
	default:
		return cmpInt(ad, bd)
	}
}

func dateParts(s string) (year, month, day int, ok bool) {
	canonical, valid := parseDate(s)
	if !valid {
		return 0, 0, 0, false
	}
	i := strings.LastIndexByte(canonical, '-')
	if i < 0 {
		return 0, 0, 0, false
	}
	day, err := strconv.Atoi(canonical[i+1:])
	if err != nil {
		return 0, 0, 0, false
	}
	rest := canonical[:i]
	j := strings.LastIndexByte(rest, '-')
	if j < 0 {
		return 0, 0, 0, false
	}
	month, err = strconv.Atoi(rest[j+1:])
	if err != nil {
		return 0, 0, 0, false
	}
	year, err = strconv.Atoi(rest[:j])
	if err != nil {
		return 0, 0, 0, false
	}
	return year, month, day, true
}

func cmpInt(a, b int) int {
	switch {
	case a < b:
		return -1
	case a > b:
		return 1
	default:
		return 0
	}
}
