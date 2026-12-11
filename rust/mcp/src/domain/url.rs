// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The URL reader (ADR 0027, section 5): the WHATWG reading of an `http:` or `https:` URL, with
//! `std` alone. Same rule as lugos-core content.rs (M21); change both together. The verdicts follow
//! `conformance/fixtures/urls/urls.json`, the reference's, except D-55's two classes: a host that is
//! not ASCII or has an `xn--` label after percent-decoding, and a scheme other than `http` and
//! `https`, both refused.

/// Whether lugos-mcp sends to `url`: surrounding spaces and controls trimmed, tabs and newlines
/// removed, the scheme `http` or `https` in any case, any slashes or backslashes before the
/// authority, any userinfo, a host that is a bracketed IPv6 address or an ASCII name `domain`
/// accepts without an `xn--` label, and a port of digits. With `media`, the core's media rule
/// instead: `https` alone, and no userinfo.
pub(crate) fn valid_url(url: &str, media: bool) -> bool {
    let url: String =
        url.trim_matches(|c: char| c <= ' ').chars().filter(|c| !"\t\n\r".contains(*c)).collect();
    let rest = match url.split_once(':') {
        Some((scheme, rest))
            if scheme.eq_ignore_ascii_case("https")
                || !media && scheme.eq_ignore_ascii_case("http") =>
        {
            rest
        }
        _ => return false,
    };
    let rest = rest.trim_start_matches(['/', '\\']);
    let authority = rest.split(['/', '\\', '?', '#']).next().unwrap_or_default();
    let (userinfo, host_port) = authority.rsplit_once('@').unwrap_or(("", authority));
    if media && !userinfo.is_empty() && userinfo != ":" {
        return false;
    }
    let (host_read, port) = match host_port.strip_prefix('[') {
        Some(ipv6) => match ipv6.split_once(']') {
            Some((address, port)) => {
                (ipv6_address(address), port.strip_prefix(':').unwrap_or(port))
            }
            None => return false,
        },
        None => {
            let (name, port) = host_port.split_once(':').unwrap_or((host_port, ""));
            (domain(name), port)
        }
    };
    host_read
        && port.chars().all(|c| c.is_ascii_digit())
        && (port.is_empty() || port.parse::<u16>().is_ok())
}

/// Whether the WHATWG URL parser reads `host` as a name, and it is ASCII without an `xn--` label
/// (D-55): percent-decoded as UTF-8, no forbidden code point, and an IPv4 address when its last
/// label is a number.
fn domain(host: &str) -> bool {
    let Some(name) = percent_decode(host) else { return false };
    let forbidden = |c: char| c.is_ascii_control() || " #%/:<>?@[\\]^|".contains(c);
    let mut labels: Vec<&str> = name.split('.').collect();
    let international =
        |label: &&str| label.get(..4).is_some_and(|start| start.eq_ignore_ascii_case("xn--"));
    if name.is_empty()
        || !name.is_ascii()
        || name.contains(forbidden)
        || labels.iter().any(international)
    {
        return false;
    }
    if labels.len() > 1 && labels.last() == Some(&"") {
        labels.pop();
    }
    let last = labels.last().copied().unwrap_or_default();
    let digits = !last.is_empty() && last.bytes().all(|byte| byte.is_ascii_digit());
    if !digits && ipv4_number(last).is_none() {
        return true;
    }
    let numbers: Vec<u64> = labels.iter().filter_map(|part| ipv4_number(part)).collect();
    match (numbers.split_last(), u32::try_from(labels.len())) {
        (Some((last, head)), Ok(count)) if numbers.len() == labels.len() && count <= 4 => {
            head.iter().all(|number| *number <= 255) && *last < 256u64.pow(5 - count)
        }
        _ => false,
    }
}

/// An IPv4 address part as WHATWG reads it: decimal, `0x` hexadecimal or `0` octal; a part too
/// large for `u64` is still a number, read as `u64::MAX`, which no address allows.
fn ipv4_number(part: &str) -> Option<u64> {
    let (radix, digits) = match part.get(..2) {
        Some("0x" | "0X") => (16, &part[2..]),
        Some(_) if part.starts_with('0') => (8, &part[1..]),
        _ => (10, part),
    };
    if part.is_empty() || !digits.chars().all(|c| c.is_digit(radix)) {
        return None;
    }
    Some(if digits.is_empty() { 0 } else { u64::from_str_radix(digits, radix).unwrap_or(u64::MAX) })
}

/// `host` with each `%` and two hex digits decoded, if the bytes are UTF-8.
fn percent_decode(host: &str) -> Option<String> {
    let (mut bytes, mut rest) = (Vec::new(), host.as_bytes());
    while let Some((&byte, tail)) = rest.split_first() {
        match tail {
            [high, low, more @ ..]
                if byte == b'%' && high.is_ascii_hexdigit() && low.is_ascii_hexdigit() =>
            {
                bytes.push(u8::from_str_radix(std::str::from_utf8(&[*high, *low]).ok()?, 16).ok()?);
                rest = more;
            }
            _ => {
                bytes.push(byte);
                rest = tail;
            }
        }
    }
    String::from_utf8(bytes).ok()
}

/// Whether the WHATWG URL parser reads `address` as an IPv6 address: at most one `::`, eight
/// pieces of one to four hex digits or fewer around it, the last two may be a dotted IPv4 address.
fn ipv6_address(address: &str) -> bool {
    match address.split_once("::") {
        Some((head, tail)) => matches!(
            (ipv6_pieces(head, false), ipv6_pieces(tail, true)),
            (Some(head), Some(tail)) if head + tail <= 7
        ),
        None => ipv6_pieces(address, true) == Some(8),
    }
}

/// The number of 16-bit pieces `part` holds, or `None` if one is not valid.
fn ipv6_pieces(part: &str, last: bool) -> Option<usize> {
    let octet = |octet: &str| {
        let digits = !octet.is_empty() && octet.bytes().all(|byte| byte.is_ascii_digit());
        digits && (octet.len() == 1 || !octet.starts_with('0')) && octet.parse::<u8>().is_ok()
    };
    let pieces: Vec<&str> = if part.is_empty() { Vec::new() } else { part.split(':').collect() };
    let mut count = 0;
    for (index, piece) in pieces.iter().enumerate() {
        count += if last && index + 1 == pieces.len() && piece.contains('.') {
            let octets: Vec<&str> = piece.split('.').collect();
            (octets.len() == 4 && octets.iter().all(|each| octet(each))).then_some(2)?
        } else {
            (piece.len() <= 4 && !piece.is_empty() && piece.bytes().all(|b| b.is_ascii_hexdigit()))
                .then_some(1)?
        };
    }
    Some(count)
}
