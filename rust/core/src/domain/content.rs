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
/// is a bracketed IPv6 address or holds no forbidden code point, and a port of digits.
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
    let (host, port) = match host_port.strip_prefix('[') {
        Some(ipv6) => match ipv6.split_once(']') {
            Some((address, port))
                if address.chars().all(|c| c.is_ascii_hexdigit() || ":.".contains(c)) =>
            {
                (address, port.strip_prefix(':').unwrap_or(port))
            }
            _ => return absolute,
        },
        None => host_port.split_once(':').unwrap_or((host_port, "")),
    };
    let forbidden = |c: char| c.is_ascii_control() || " #%/:<>?@[\\]^|".contains(c);
    if host.is_empty()
        || host.contains(forbidden) && !host_port.starts_with('[')
        || !port.chars().all(|c| c.is_ascii_digit())
        || !port.is_empty() && port.parse::<u16>().is_err()
    {
        return absolute;
    }
    (!userinfo.is_empty() && userinfo != ":").then_some("url must hold no user or password")
}
