//! Fractional ordering keys (LexoRank-style).
//!
//! A key is a string over a 62-symbol alphabet (`0-9A-Za-z`) interpreted as the
//! fractional digits of a base-62 number: `"U"` = 30/62, `"UV"` = 30/62 + 31/62² …
//! Two invariants make byte-wise string order identical to numeric order:
//!   1. a key never ends with `0` (no trailing zeros),
//!   2. no key is a prefix of another key within the same sibling list.
//!
//! With those, `ORDER BY order_key` in SQLite (BINARY collation) is correct, and
//! inserting between two neighbours only ever writes the single new row.
//! The TypeScript frontend mirrors this module verbatim (`src/lib/ordering.ts`)
//! so it can create rows optimistically; the shared test vectors live in both.

use std::cmp::Ordering;

pub const ALPHABET: &[u8; 62] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const ZERO: u8 = 0;
const MAX: u8 = 61;
const MID: u8 = 30; // 'U'
/// Keys longer than this trigger a rebalance of the sibling list.
pub const MAX_KEY_LEN: usize = 12;

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum OrderError {
    #[error("invalid ordering key {0:?}")]
    InvalidKey(String),
    #[error("ordering bounds are not strictly increasing: {lower:?} >= {upper:?}")]
    Bounds { lower: String, upper: String },
}

fn digit(b: u8) -> Option<u8> {
    ALPHABET.iter().position(|&c| c == b).map(|p| p as u8)
}

pub fn is_valid(key: &str) -> bool {
    !key.is_empty() && !key.ends_with('0') && key.bytes().all(|b| digit(b).is_some())
}

pub fn validate(key: &str) -> Result<(), OrderError> {
    if is_valid(key) {
        Ok(())
    } else {
        Err(OrderError::InvalidKey(key.to_string()))
    }
}

/// The canonical first key of an empty list.
pub fn first() -> String {
    String::from_utf8(vec![ALPHABET[MID as usize]]).expect("ascii")
}

/// Smallest canonical key that sorts strictly after `a` — used when appending to the end.
pub fn ceiling(a: &str) -> String {
    String::from_utf8(ceiling_bytes(a.as_bytes())).expect("ascii")
}

fn ceiling_bytes(a: &[u8]) -> Vec<u8> {
    for i in (0..a.len()).rev() {
        let d = digit(a[i]).expect("valid key");
        if d < MAX {
            let mut out = a[..i].to_vec();
            out.push(ALPHABET[(d + 1) as usize]);
            return out;
        }
    }
    let mut out = a.to_vec();
    out.push(ALPHABET[MID as usize]);
    out
}

/// Canonical key strictly between optional bounds (`None` = open end).
pub fn between(a: Option<&str>, b: Option<&str>) -> Result<String, OrderError> {
    if let Some(k) = a {
        validate(k)?;
    }
    if let Some(k) = b {
        validate(k)?;
    }
    if let (Some(x), Some(y)) = (a, b) {
        if x >= y {
            return Err(OrderError::Bounds {
                lower: x.to_string(),
                upper: y.to_string(),
            });
        }
    }
    let bytes = mid(a.map(str::as_bytes), b.map(str::as_bytes))?;
    let key = String::from_utf8(bytes).expect("ascii");
    debug_assert!(is_valid(&key), "generated non-canonical key {key:?}");
    Ok(key)
}

/// `None` lower bound = −∞, `None` upper bound = +∞. Empty slices are legitimate
/// (sub-)keys meaning "nothing after the shared prefix".
fn mid(a: Option<&[u8]>, b: Option<&[u8]>) -> Result<Vec<u8>, OrderError> {
    let empty: &[u8] = &[];
    let (a, b) = match (a, b) {
        (None, b) => (empty, b),
        (Some(a), None) => return Ok(ceiling_bytes(a)),
        (Some(a), Some(b)) => (a, Some(b)),
    };
    let b = b.unwrap_or(empty);
    let n = a.len().max(b.len());
    for i in 0..n {
        let da = a.get(i).and_then(|&c| digit(c)).unwrap_or(ZERO);
        let db = b.get(i).and_then(|&c| digit(c)).unwrap_or(ZERO);
        if da == db {
            continue;
        }
        if da > db {
            return Err(OrderError::Bounds {
                lower: String::from_utf8_lossy(a).into_owned(),
                upper: String::from_utf8_lossy(b).into_owned(),
            });
        }
        let mut out = b[..i].to_vec();
        if db - da > 1 {
            out.push(ALPHABET[((da + db) / 2) as usize]);
            return Ok(out);
        }
        // Adjacent digits: descend one level under `da`, staying just above `a`.
        // Anything under `prefix + da` sorts before `prefix + db`, so the upper
        // bound for the remainder is unbounded.
        out.push(ALPHABET[da as usize]);
        let rest_a: &[u8] = if a.len() > i + 1 { &a[i + 1..] } else { &[] };
        out.extend_from_slice(&ceiling_bytes(rest_a));
        return Ok(out);
    }
    if a.is_empty() && b.is_empty() {
        return Ok(vec![ALPHABET[MID as usize]]);
    }
    Err(OrderError::Bounds {
        lower: String::from_utf8_lossy(a).into_owned(),
        upper: String::from_utf8_lossy(b).into_owned(),
    })
}

/// `true` when `a < key < b` under the canonical ordering (open ends allowed).
pub fn is_between(key: &str, a: Option<&str>, b: Option<&str>) -> bool {
    is_valid(key)
        && a.map(|a| a.as_bytes() < key.as_bytes()).unwrap_or(true)
        && b.map(|b| key.as_bytes() < b.as_bytes()).unwrap_or(true)
}

/// `n` evenly spaced canonical keys (used to rebalance a sibling list).
pub fn evenly_spaced(n: usize) -> Vec<String> {
    let mut out = Vec::with_capacity(n);
    if n == 0 {
        return out;
    }
    let mut len = 1usize;
    while 62usize.pow(len as u32) < 4 * n {
        len += 1;
    }
    let space = 62usize.pow(len as u32);
    for i in 0..n {
        let mut value = ((2 * i + 1) * space) / (2 * n);
        loop {
            let mut digits = Vec::with_capacity(len);
            for p in (0..len).rev() {
                digits.push(ALPHABET[value / 62usize.pow(p as u32) % 62]);
            }
            if *digits.last().unwrap() != ALPHABET[ZERO as usize] {
                out.push(String::from_utf8(digits).expect("ascii"));
                break;
            }
            value -= 1;
        }
    }
    out
}

/// Compare two canonical keys the way SQLite's BINARY collation does.
pub fn cmp(a: &str, b: &str) -> Ordering {
    a.as_bytes().cmp(b.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bt(a: Option<&str>, b: Option<&str>) -> String {
        between(a, b).expect("key")
    }

    /// `a < k < b` under byte-wise ordering.
    fn between_ok(a: &str, k: &str, b: &str) -> bool {
        (a.as_bytes() < k.as_bytes()) && (k.as_bytes() < b.as_bytes())
    }

    #[test]
    fn first_key() {
        assert_eq!(bt(None, None), "U");
    }

    #[test]
    fn appends_are_strictly_increasing_and_short() {
        // Each character of length buys ~31 appends before the key grows again.
        let mut keys = vec![bt(None, None)];
        for _ in 0..300 {
            let next = bt(keys.last().map(String::as_str), None);
            assert!(is_valid(&next));
            assert!(
                keys.last().unwrap() < &next,
                "{} >= {}",
                keys.last().unwrap(),
                next
            );
            keys.push(next);
        }
        assert!(
            keys.iter().all(|k| k.len() <= 10),
            "300 appends should stay short: {}",
            keys.last().unwrap()
        );
        let sorted = {
            let mut s = keys.clone();
            s.sort();
            s
        };
        assert_eq!(sorted, keys, "string order must equal generation order");
    }

    #[test]
    fn prepends_are_strictly_decreasing_and_bounded() {
        // Prepending tightens the gap faster (each digit level lasts ~4 prepends);
        // the DB layer rebalances once a key exceeds MAX_KEY_LEN.
        let mut keys = vec![bt(None, None)];
        for _ in 0..40 {
            let prev = bt(None, Some(keys.first().unwrap()));
            assert!(is_valid(&prev));
            assert!(&prev < keys.first().unwrap());
            keys.insert(0, prev);
        }
        assert!(
            keys.iter().all(|k| k.len() <= MAX_KEY_LEN),
            "{}",
            keys.first().unwrap()
        );
        let mut sorted = keys.clone();
        sorted.sort();
        assert_eq!(sorted, keys);
    }

    #[test]
    fn midpoint_always_lands_between() {
        let (a, b) = ("U", "V");
        let m = bt(Some(a), Some(b));
        assert_eq!(m, "UU");
        assert!(between_ok(a, &m, b));

        let m2 = bt(Some(a), Some(&m));
        assert_eq!(m2, "UF");
        assert!(between_ok(a, &m2, &m));

        let m3 = bt(Some(&m), Some(b));
        assert_eq!(m3, "UV");
        assert!(between_ok(&m, &m3, b));
    }

    #[test]
    fn random_insertion_keeps_order() {
        let mut keys = vec![bt(None, None)];
        let mut seed: u64 = 0x9E3779B97F4A7C15;
        let mut rnd = move || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        for _ in 0..2000 {
            let pos = (rnd() as usize) % (keys.len() + 1);
            let a = if pos == 0 {
                None
            } else {
                Some(keys[pos - 1].as_str())
            };
            let b = if pos == keys.len() {
                None
            } else {
                Some(keys[pos].as_str())
            };
            let k = bt(a, b);
            assert!(is_valid(&k));
            if let (Some(a), Some(b)) = (a, b) {
                assert!(between_ok(a, &k, b), "{a} < {k} < {b}");
            }
            keys.insert(pos, k);
        }
        let mut sorted = keys.clone();
        sorted.sort();
        sorted.dedup();
        assert_eq!(sorted.len(), keys.len(), "all keys unique");
        assert!(
            keys.iter().all(|k| k.len() <= 8),
            "max len {}",
            keys.iter().map(|k| k.len()).max().unwrap()
        );
    }

    #[test]
    fn ceiling_is_the_smallest_key_after() {
        assert_eq!(ceiling("U"), "V");
        assert_eq!(ceiling("Uy"), "Uz");
        assert_eq!(ceiling("Uz"), "V");
        assert_eq!(ceiling("z"), "zU");
        assert_eq!(ceiling(""), "U");
    }

    #[test]
    fn rejects_bad_input() {
        assert!(between(Some("B"), Some("A")).is_err());
        assert!(between(Some("A"), Some("A")).is_err());
        assert!(between(Some("A0"), None).is_err(), "trailing zero");
        assert!(between(None, Some("")).is_err());
        assert!(!is_valid("U0"));
        assert!(!is_valid(""));
        assert!(!is_valid("U*"));
    }

    #[test]
    fn evenly_spaced_is_sorted_and_spread() {
        let keys = evenly_spaced(200);
        let mut sorted = keys.clone();
        sorted.sort();
        assert_eq!(sorted, keys);
        assert!(keys.iter().all(|k| is_valid(k)));
        assert!(keys.windows(2).all(|w| w[0] < w[1]));
        for pair in keys.windows(2) {
            let m = bt(Some(&pair[0]), Some(&pair[1]));
            assert!(
                between_ok(&pair[0], &m, &pair[1]),
                "no room between {} and {}",
                pair[0],
                pair[1]
            );
        }
    }

    #[test]
    fn shared_vectors_with_frontend() {
        // Keep in sync with src/lib/ordering.test.ts
        assert_eq!(bt(None, None), "U");
        assert_eq!(bt(Some("U"), None), "V");
        assert_eq!(bt(None, Some("U")), "F");
        assert_eq!(bt(Some("U"), Some("V")), "UU");
        assert_eq!(bt(Some("UU"), Some("V")), "UV");
        assert_eq!(bt(Some("U"), Some("UU")), "UF");
        assert_eq!(bt(Some("y"), None), "z");
        assert_eq!(bt(Some("z"), None), "zU");
        assert_eq!(bt(Some("A"), Some("B1")), "AU");
        assert_eq!(bt(Some("A1"), Some("B")), "A2");
        assert_eq!(bt(Some("Am"), Some("B5")), "An");
        assert_eq!(bt(Some("Az"), Some("B")), "AzU");
    }
}
