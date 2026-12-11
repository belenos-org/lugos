// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The URL reader: an absolute `http:` or `https:` URL as the WHATWG URL parser reads it, and its
//! serialisation (ADR 0027, section 5). `conformance/fixtures/urls/urls.json` holds the
//! reference's verdicts it follows.
//!
//! Same rule as lugos-core `content.rs` (M21): `domain`, `ipv4_number`, `percent_decode`,
//! `ipv6_address` and `ipv6_pieces` are copies of the core's; change both together. The scheme is
//! widened from `https` to `http` and `https`. Divergence D-55 comes first: a scheme other than
//! `http` or `https`, and a host that is not ASCII or has a label beginning `xn--` in any case
//! after percent-decoding, are refused before anything else is read.

/// Why a string is not a URL lugos reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Refused {
    /// One of D-55's two classes.
    D55,
    /// Not an absolute URL, as `URL.canParse` says.
    Invalid,
}

/// An absolute `http:` or `https:` URL, serialised as WHATWG serialises it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Url {
    /// `scheme://userinfo@host:port`, the port only when it is not the scheme's default.
    prefix: String,
    origin: String,
    path: String,
    /// The query and the fragment, each with its `?` or `#`.
    rest: String,
}

impl Url {
    /// The origin: `scheme://host`, with the port when it is not the scheme's default.
    pub(crate) fn origin(&self) -> &str {
        &self.origin
    }

    /// The whole URL.
    pub(crate) fn href(&self) -> String {
        format!("{}{}{}", self.prefix, self.path, self.rest)
    }

    /// The same URL whose path ends with `/`.
    pub(crate) fn folder(&self) -> Self {
        let slash = if self.path.ends_with('/') { "" } else { "/" };
        Self { path: format!("{}{slash}", self.path), ..self.clone() }
    }

    /// `relative` resolved against this URL's path, without its query and fragment.
    pub(crate) fn join(&self, relative: &str) -> String {
        let folder = self.path.rfind('/').map_or("/", |end| &self.path[..=end]);
        format!("{}{folder}{relative}", self.prefix)
    }
}

/// Reads `url`: D-55's classes first, then the WHATWG rules of an absolute special URL.
pub(crate) fn read(url: &str) -> Result<Url, Refused> {
    let url: String =
        url.trim_matches(|c: char| c <= ' ').chars().filter(|c| !"\t\n\r".contains(*c)).collect();
    let (scheme, rest) = url.split_once(':').ok_or(Refused::Invalid)?;
    let mut chars = scheme.chars();
    if !chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        || !chars.all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c))
    {
        return Err(Refused::Invalid);
    }
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return Err(Refused::D55);
    }
    let rest = rest.trim_start_matches(['/', '\\']);
    let end = rest.find(['/', '\\', '?', '#']).unwrap_or(rest.len());
    let (authority, tail) = rest.split_at(end);
    let (userinfo, host_port) = authority.rsplit_once('@').unwrap_or(("", authority));
    let (host, port) = match host_port.strip_prefix('[') {
        Some(ipv6) => match ipv6.split_once(']') {
            Some((address, port)) => (address, port.strip_prefix(':').unwrap_or(port)),
            None => return Err(Refused::Invalid),
        },
        None => host_port.split_once(':').unwrap_or((host_port, "")),
    };
    let decoded = percent_decode(host).ok_or(Refused::D55)?;
    if !decoded.is_ascii()
        || decoded.split('.').any(|label| label.to_ascii_lowercase().starts_with("xn--"))
    {
        return Err(Refused::D55);
    }
    let ipv6 = host_port.starts_with('[');
    if !(if ipv6 { ipv6_address(host) } else { domain(host) })
        || !port.chars().all(|c| c.is_ascii_digit())
        || !port.is_empty() && port.parse::<u16>().is_err()
    {
        return Err(Refused::Invalid);
    }
    let host = if ipv6 { format!("[{}]", ipv6_text(host)) } else { name_text(&decoded) };
    let default = if scheme == "http" { 80 } else { 443 };
    let port = match port.parse::<u16>() {
        Ok(number) if number != default => format!(":{number}"),
        _ => String::new(),
    };
    let origin = format!("{scheme}://{host}{port}");
    let userinfo = userinfo.trim_end_matches(':');
    let at = if userinfo.is_empty() { String::new() } else { format!("{userinfo}@") };
    let split = tail.find(['?', '#']).unwrap_or(tail.len());
    let path = tail[..split].replace('\\', "/");
    Ok(Url {
        prefix: format!("{scheme}://{at}{host}{port}"),
        origin,
        path: if path.is_empty() { "/".to_owned() } else { path },
        rest: tail[split..].to_owned(),
    })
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
