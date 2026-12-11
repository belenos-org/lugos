// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The URL reader (ADR 0027, section 5): the WHATWG reading of an `http:` or `https:` URL and its
//! serialisation, with `std` alone. Same rule as lugos-core content.rs (M21), and the same
//! serialisation as lugos-a2a's url.rs (`name_text`, `ipv6_text`, `encoded`, `userinfo_text`,
//! `path_text`, `rest_text`, M22 T9); change them together: lugos-a2a's
//! `tests/unit_url_copies.rs` fails when they differ. The verdicts and the URLs sent follow
//! `conformance/fixtures/urls/urls.json`, the reference's, except D-55's two classes: a host that is
//! not ASCII or has an `xn--` label after percent-decoding, and a scheme other than `http` and
//! `https`, both refused.

/// The URL lugos-mcp sends to, as WHATWG serialises `url`, or `None` when it does not read it:
/// surrounding spaces and controls trimmed, tabs and newlines removed, the scheme `http` or `https`
/// in any case, any slashes or backslashes before the authority, any userinfo, a host that is a
/// bracketed IPv6 address or an ASCII name `domain` accepts without an `xn--` label, and a port of
/// digits after a colon. With `media`, the core's media rule instead: `https` alone, and no
/// userinfo.
pub(crate) fn serialised(url: &str, media: bool) -> Option<String> {
    let url: String =
        url.trim_matches(|c: char| c <= ' ').chars().filter(|c| !"\t\n\r".contains(*c)).collect();
    let (scheme, rest) = url.split_once(':')?;
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "https" && (media || scheme != "http") {
        return None;
    }
    let rest = rest.trim_start_matches(['/', '\\']);
    let (authority, tail) = rest.split_at(rest.find(['/', '\\', '?', '#']).unwrap_or(rest.len()));
    let (userinfo, host_port) = authority.rsplit_once('@').unwrap_or(("", authority));
    if media && !userinfo.is_empty() && userinfo != ":" {
        return None;
    }
    let (host, port, ipv6) = match host_port.strip_prefix('[') {
        // After the bracket, nothing or a colon and the port: `[::1]80` is no URL.
        Some(ipv6) => match ipv6.split_once(']')? {
            (address, "") => (address, "", true),
            (address, port) => (address, port.strip_prefix(':')?, true),
        },
        None => {
            let (name, port) = host_port.split_once(':').unwrap_or((host_port, ""));
            (name, port, false)
        }
    };
    if !(if ipv6 { ipv6_address(host) } else { domain(host) })
        || !port.chars().all(|c| c.is_ascii_digit())
        || !port.is_empty() && port.parse::<u16>().is_err()
    {
        return None;
    }
    let host =
        if ipv6 { format!("[{}]", ipv6_text(host)) } else { name_text(&percent_decode(host)?) };
    let port = match port.parse::<u16>() {
        Ok(number) if number != if scheme == "http" { 80 } else { 443 } => format!(":{number}"),
        _ => String::new(),
    };
    let userinfo = userinfo_text(userinfo);
    let split = tail.find(['?', '#']).unwrap_or(tail.len());
    Some(format!(
        "{scheme}://{userinfo}{host}{port}{}{}",
        path_text(&tail[..split]),
        rest_text(&tail[split..])
    ))
}

/// `part` with each control, each code point above `~` and each one of `set` percent-encoded as
/// UTF-8, as WHATWG encodes a path, a query or a fragment.
fn encoded(part: &str, set: &str) -> String {
    let mut text = String::new();
    for c in part.chars() {
        if c <= '\u{1f}' || c >= '\u{7f}' || set.contains(c) {
            let mut bytes = [0; 4];
            c.encode_utf8(&mut bytes)
                .bytes()
                .for_each(|byte| text.push_str(&format!("%{byte:02X}")));
        } else {
            text.push(c);
        }
    }
    text
}

/// A userinfo as WHATWG serialises it, with its `@`: the user, and `:` and the password when there
/// is one, each encoded.
fn userinfo_text(userinfo: &str) -> String {
    let (user, password) = userinfo.split_once(':').unwrap_or((userinfo, ""));
    let set = " \"#<>?^`{}/:;=@[\\]|";
    let password =
        if password.is_empty() { String::new() } else { format!(":{}", encoded(password, set)) };
    let text = format!("{}{password}", encoded(user, set));
    if text.is_empty() { text } else { format!("{text}@") }
}

/// A path as WHATWG serialises it: `\` read as `/`, the dot segments `.` and `..` (also
/// percent-encoded) removed, each other segment encoded.
fn path_text(path: &str) -> String {
    let segments: Vec<&str> = path.get(1..).unwrap_or_default().split(['/', '\\']).collect();
    let mut kept: Vec<String> = Vec::new();
    for (index, segment) in segments.iter().enumerate() {
        let dots = segment.to_ascii_lowercase().replace("%2e", ".");
        if dots == ".." {
            kept.pop();
        }
        if dots == "." || dots == ".." {
            if index + 1 == segments.len() {
                kept.push(String::new());
            }
            continue;
        }
        kept.push(encoded(segment, " \"#<>?^`{}"));
    }
    format!("/{}", kept.join("/"))
}

/// The query and the fragment, each with its `?` or `#`, encoded as WHATWG encodes them.
fn rest_text(rest: &str) -> String {
    let (query, fragment) = rest.split_at(rest.find('#').unwrap_or(rest.len()));
    format!("{}{}", encoded(query, " \"#<>'"), encoded(fragment, " \"<>`"))
}

/// A name lower-cased, or an IPv4 address in dotted decimal; `domain` has accepted it.
fn name_text(name: &str) -> String {
    let mut labels: Vec<&str> = name.split('.').collect();
    if labels.len() > 1 && labels.last() == Some(&"") {
        labels.pop();
    }
    let last = labels.last().copied().unwrap_or_default();
    let digits = !last.is_empty() && last.bytes().all(|byte| byte.is_ascii_digit());
    if !digits && ipv4_number(last).is_none() {
        return name.to_ascii_lowercase();
    }
    let numbers: Vec<u64> = labels.iter().filter_map(|part| ipv4_number(part)).collect();
    let (last, head) = numbers.split_last().unwrap_or((&0, &[]));
    let address =
        head.iter().enumerate().fold(*last, |sum, (index, byte)| sum + (byte << (8 * (3 - index))));
    let bytes = u32::try_from(address).unwrap_or_default().to_be_bytes();
    format!("{}.{}.{}.{}", bytes[0], bytes[1], bytes[2], bytes[3])
}
/// An IPv6 address compressed and lower-cased, as WHATWG serialises it; `ipv6_address` has
/// accepted it.
fn ipv6_text(address: &str) -> String {
    let values = |part: &str| -> Vec<u16> {
        let pieces = part.split(':').filter(|piece| !piece.is_empty());
        pieces
            .flat_map(|piece| {
                let octets: Vec<u16> = piece.split('.').filter_map(|x| x.parse().ok()).collect();
                let octet = |index: usize| octets.get(index).copied().unwrap_or_default();
                if piece.contains('.') {
                    vec![(octet(0) << 8) | octet(1), (octet(2) << 8) | octet(3)]
                } else {
                    vec![u16::from_str_radix(piece, 16).unwrap_or_default()]
                }
            })
            .collect()
    };
    let mut pieces = match address.split_once("::") {
        Some((head, tail)) => {
            let (mut head, tail) = (values(head), values(tail));
            head.resize(8 - tail.len(), 0);
            head.extend(tail);
            head
        }
        None => values(address),
    };
    pieces.resize(8, 0);
    let (mut best, mut run) = ((0, 0), (0, 0));
    for (index, piece) in pieces.iter().enumerate() {
        run = if *piece == 0 { (run.0, run.1 + 1) } else { (index + 1, 0) };
        if run.1 > best.1 {
            best = run;
        }
    }
    let mut text = String::new();
    let mut index = 0;
    while index < 8 {
        if best.1 > 1 && index == best.0 {
            text.push_str(if index == 0 { "::" } else { ":" });
            index += best.1;
            continue;
        }
        text.push_str(&format!("{:x}", pieces[index]));
        if index < 7 {
            text.push(':');
        }
        index += 1;
    }
    text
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
