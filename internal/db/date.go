package db

import (
	"fmt"
	"strconv"
	"strings"
	"time"
)

// parseDate reads a calendar date and returns it zero-padded (`2026-1-5` →
// `2026-01-05`), reporting whether it is a real date. It accepts what the Rust
// original's chrono `%Y-%m-%d` accepted: a year of up to four digits, or of
// any length with a sign, and a month and a day of one or two digits; anything
// else, and a day the month does not have, is refused.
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
