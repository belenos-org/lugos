// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The delay before a retry: the server's `Retry-After`, else exponential backoff with jitter.

const BASE_DELAY_MS: f64 = 500.0;
const MAX_BACKOFF_MS: f64 = 8000.0;
const MAX_RETRY_AFTER_MS: f64 = 60_000.0;

/// Whether `text` is digits, optionally followed by a dot and digits.
fn is_seconds(text: &str) -> bool {
    let (whole, fraction) = text.split_once('.').unwrap_or((text, "0"));
    let digits = |part: &str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit());
    digits(whole) && digits(fraction)
}

/// `value` rounded half up, as ECMAScript's `Math.round` rounds a non-negative number.
fn rounded(value: f64) -> u64 {
    (value + 0.5).floor() as u64
}

/// Milliseconds to wait before retry number `attempt` (0 for the first retry). A `Retry-After` in
/// seconds, up to 60 s, is honoured as is; otherwise the delay is 0.5 s doubled per attempt, capped
/// at 8 s, minus up to 25 % of jitter drawn from `random` (a number in [0, 1)).
pub fn retry_delay(attempt: u32, retry_after: Option<&str>, random: f64) -> u64 {
    let seconds = retry_after.map(str::trim).filter(|text| is_seconds(text));
    if let Some(milliseconds) =
        seconds.and_then(|text| text.parse::<f64>().ok()).map(|s| s * 1000.0)
    {
        if milliseconds <= MAX_RETRY_AFTER_MS {
            return rounded(milliseconds);
        }
    }
    let backoff = (BASE_DELAY_MS * 2f64.powi(attempt.min(16) as i32)).min(MAX_BACKOFF_MS);
    rounded(backoff * (1.0 - 0.25 * random))
}
