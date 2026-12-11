// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The syntax rules of content parts (ADR 0025 §6, ADR 0026 §3): lugos checks syntax only. It
//! never decodes the bytes, sniffs them, caps their size or fetches a URL: limits are the
//! provider's. The checks are written with `std` alone; `conformance/fixtures/media/parts.json`
//! holds the reference's verdicts they follow.

use super::messages::UserPart;

const IMAGE_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/// The first problem of a run input's parts (`place` is `run input`) or of tool content (`tool
/// content`), naming the part and its rule. Tool content is inline only: a URL there is one the
/// provider would fetch for a tool.
pub(crate) fn parts_problem(parts: &[UserPart], place: &str) -> Option<String> {
    if parts.is_empty() {
        return Some(format!("{place}: a list of parts must not be empty"));
    }
    parts.iter().enumerate().find_map(|(index, part)| {
        let (media_type, filename, data, url) = match part {
            UserPart::Image(image) => (&image.media_type, &None, &image.data, &image.url),
            UserPart::File(file) => (&file.media_type, &file.filename, &file.data, &file.url),
            UserPart::Text { .. } => return None,
        };
        if place == "tool content" && url.is_some() {
            return Some(format!("tool content is inline only: part {index} holds a url"));
        }
        let rule = match part {
            UserPart::Image(_) if !IMAGE_TYPES.contains(&media_type.as_str()) => format!(
                "an image's mediaType must be image/png, image/jpeg, image/gif or image/webp, not {media_type}"
            ),
            UserPart::File(_) if media_type != "application/pdf" => {
                format!("a file's mediaType must be application/pdf, not {media_type}")
            }
            _ => source_rule(filename, data, url)?.to_owned(),
        };
        Some(format!("{place} part {index}: {rule}"))
    })
}

/// The rule a media part's filename and source break, if any.
fn source_rule(
    filename: &Option<String>,
    data: &Option<String>,
    url: &Option<String>,
) -> Option<&'static str> {
    match (data, url) {
        _ if filename.as_deref() == Some("") => Some("filename must not be empty"),
        (Some(_), Some(_)) => Some("a part holds exactly one of data and url, not both"),
        (None, None) => Some("a part holds exactly one of data and url, not neither"),
        (Some(data), None) => (!base64(data)).then_some(
            "data must be padded base64 (RFC 4648 §4) with no whitespace and no data: prefix",
        ),
        (None, Some(url)) => url_rule(url),
    }
}

/// Padded base64 of RFC 4648 §4: no whitespace, no URL-safe alphabet, no data URL prefix.
fn base64(data: &str) -> bool {
    let body = data.strip_suffix("==").or_else(|| data.strip_suffix('=')).unwrap_or(data);
    !data.is_empty()
        && data.len() % 4 == 0
        && body.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'+' || byte == b'/')
}

/// An absolute `https:` URL without userinfo, which would persist and travel with the request. As
/// the WHATWG URL parser reads it: surrounding spaces and controls trimmed, tabs and newlines
/// removed, the scheme in any case, any slashes or backslashes before the authority, a host that
/// is a bracketed IPv6 address or a name `domain` accepts, and a port of digits.
fn url_rule(url: &str) -> Option<&'static str> {
    let url: String =
        url.trim_matches(|c: char| c <= ' ').chars().filter(|c| !"\t\n\r".contains(*c)).collect();
    let absolute = Some("url must be an absolute https: URL");
    let rest = match url.split_once(':') {
        Some((scheme, rest)) if scheme.eq_ignore_ascii_case("https") => rest,
        _ => return absolute,
    };
    let rest = rest.trim_start_matches(['/', '\\']);
    let authority = rest.split(['/', '\\', '?', '#']).next().unwrap_or_default();
    let (userinfo, host_port) = authority.rsplit_once('@').unwrap_or(("", authority));
    let (host_read, port) = match host_port.strip_prefix('[') {
        // After the bracket, nothing or a colon and the port: `[::1]80` is no URL.
        Some(ipv6) => match ipv6.split_once(']') {
            Some((address, "")) => (ipv6_address(address), ""),
            Some((address, port)) => match port.strip_prefix(':') {
                Some(port) => (ipv6_address(address), port),
                None => return absolute,
            },
            None => return absolute,
        },
        None => {
            let (name, port) = host_port.split_once(':').unwrap_or((host_port, ""));
            (domain(name), port)
        }
    };
    if !host_read
        || !port.chars().all(|c| c.is_ascii_digit())
        || !port.is_empty() && port.parse::<u16>().is_err()
    {
        return absolute;
    }
    (!userinfo.is_empty() && userinfo != ":").then_some("url must hold no user or password")
}

/// Whether the WHATWG URL parser reads `host` as a name: percent-decoded as UTF-8, no forbidden
/// code point, no empty `xn--` label, and an IPv4 address when its last label is a number. UTS 46
/// is not applied (divergence D-54).
fn domain(host: &str) -> bool {
    let Some(name) = percent_decode(host) else { return false };
    let forbidden = |c: char| c.is_ascii_control() || " #%/:<>?@[\\]^|".contains(c);
    let mut labels: Vec<&str> = name.split('.').collect();
    if name.is_empty()
        || name.contains(forbidden)
        || labels.iter().any(|label| label.eq_ignore_ascii_case("xn--"))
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
