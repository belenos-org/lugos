// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Record and replay of HTTP exchanges as JSON cassettes (ADR 0002, section 9).

use crate::canonical::canonical;
use crate::cassette::{
    Cassette, CassetteBody, CassetteFormField, CassetteRequest, CassetteResponse,
};
use crate::http::{Fetch, HttpRequest as Whole, HttpResponse as WholeResponse, find, through};
use crate::secrets::{REDACTED, redact, redact_url};
use crate::sha256::sha256;
use futures::future::{self, BoxFuture, FutureExt};
use futures::stream;
use lugos_core::{BoxError, HttpRequest, HttpResponse, HttpTransport};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

/// Whether `record_replay` serves cassettes or writes them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Mode {
    /// Serve the cassettes of the folder.
    #[default]
    Replay,
    /// Send each request through `transport` and write its exchange.
    Record,
}

/// The options of [`record_replay`]: start from `RecordReplayOptions::default()` and assign fields.
#[derive(Clone, Default)]
#[non_exhaustive]
pub struct RecordReplayOptions {
    /// The folder of cassette files, one JSON file per exchange.
    pub dir: PathBuf,
    /// Replay or record.
    pub mode: Mode,
    /// Record mode only: the transport that reaches the real service. Rust has no ambient
    /// transport, so record mode without one (or `fetch`) rejects every request.
    pub transport: Option<Arc<dyn HttpTransport>>,
    /// Record mode only, when `transport` is `None`: the same, as a [`Fetch`].
    #[deprecated(note = "use transport")]
    pub fetch: Option<Arc<dyn Fetch>>,
    /// More header names to redact, without case, besides `authorization`, `api-key`,
    /// `x-api-key`, token and cookie headers.
    pub redact_headers: Vec<String>,
}

/// What a transport remembers between requests.
#[derive(Default)]
struct State {
    /// The folder's cassettes, read at the first replayed request, each with whether it was used.
    loaded: Option<Result<Vec<(Cassette, bool)>, String>>,
    /// How many exchanges were recorded.
    count: usize,
}

/// An `HttpTransport` backed by the cassettes of a folder; see [`record_replay`].
#[derive(Clone)]
pub struct RecordReplay {
    options: Arc<RecordReplayOptions>,
    state: Arc<Mutex<State>>,
}

/// Returns an `HttpTransport` backed by cassettes in `options.dir`. Replay serves the first unused
/// cassette whose method, URL and normalized body match, and rejects when none does. A JSON body
/// matches with its keys sorted, other text as is, and a multipart body part by part whatever its
/// boundary, a file part by its name, media type, size and SHA-256 digest; its bytes are never
/// written; a response's body arrives as one chunk. Record sends each request through
/// `options.transport` and writes its exchange, with secret headers (and `options.redact_headers`),
/// the URL's userinfo and the values of its `key`, `api_key`, `api-key`, `access_token` and `token`
/// query parameters, and key-like values redacted. `sleep` returns at once. Nothing happens until
/// the returned future is polled; dropping it abandons the request.
///
/// ```
/// use futures::executor::block_on;
/// use lugos_core::{HttpRequest, HttpTransport};
/// use lugos_testing::{RecordReplayOptions, record_replay};
///
/// let mut options = RecordReplayOptions::default();
/// options.dir = "no/such/folder".into();
/// let url = "https://api.example.invalid/v1/models".to_owned();
/// let request = HttpRequest { method: "GET".into(), url, ..Default::default() };
/// let error = block_on(record_replay(options).send(request)).unwrap_err();
/// assert_eq!(
///     error.to_string(),
///     "recordReplay: no cassette in no/such/folder matches GET https://api.example.invalid/v1/models"
/// );
/// ```
pub fn record_replay(options: RecordReplayOptions) -> RecordReplay {
    RecordReplay { options: Arc::new(options), state: Arc::default() }
}

impl HttpTransport for RecordReplay {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let this = self.clone();
        Box::pin(async move {
            let WholeResponse { status, headers, body } = this.exchange(request).await?;
            Ok(HttpResponse { status, headers, body: Box::pin(stream::once(future::ok(body))) })
        })
    }

    fn sleep(&self, _: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

impl Fetch for RecordReplay {
    fn fetch(&self, request: Whole) -> BoxFuture<'static, Result<WholeResponse, BoxError>> {
        through(self, request)
    }
}

impl RecordReplay {
    async fn exchange(&self, request: HttpRequest) -> Result<WholeResponse, String> {
        let url = redact_url(&request.url);
        let body = match multipart(&request) {
            Some(multipart) => CassetteBody::Multipart { multipart },
            None => {
                CassetteBody::Text(redact(&normalize_text(&String::from_utf8_lossy(&request.body))))
            }
        };
        let key = redact(&normalize(&body));
        let options = &self.options;
        if options.mode == Mode::Replay {
            let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            let cassettes = state.loaded.get_or_insert_with(|| load(&options.dir));
            let cassettes = cassettes.as_mut().map_err(|error| error.clone())?;
            let found = cassettes.iter_mut().find(|(cassette, used)| {
                !used
                    && cassette.request.method == request.method
                    && redact_url(&cassette.request.url) == url
                    && redact(&normalize(&cassette.request.body)) == key
            });
            let Some((cassette, used)) = found else {
                let (dir, method) = (options.dir.display(), &request.method);
                return Err(format!("recordReplay: no cassette in {dir} matches {method} {url}"));
            };
            *used = true;
            let CassetteResponse { status, headers, body } = cassette.response.clone();
            let headers = headers.into_iter().collect();
            return Ok(WholeResponse { status, headers, body: body.into() });
        }
        let count = {
            let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            state.count += 1;
            state.count
        };
        let name = format!("{count:03}-{}{}", request.method, pathname(&request.url));
        let secret: Vec<String> =
            options.redact_headers.iter().map(|name| name.to_lowercase()).collect();
        let request_headers = headers_of(&request.headers, false, &secret);
        let HttpRequest { method, url: target, headers, body: bytes } = request;
        let whole = Whole { method: method.clone(), url: target, headers, body: bytes };
        let upstream = match (&options.transport, &options.fetch) {
            (Some(transport), _) => through(transport.as_ref(), whole).await,
            (None, Some(fetch)) => fetch.fetch(whole).await,
            (None, None) => Err("recordReplay: record mode needs options.transport".into()),
        };
        let upstream = upstream.map_err(|error| error.to_string())?;
        let headers = headers_of(&upstream.headers, true, &secret);
        let (status, text) = (upstream.status, redact(&upstream.text()));
        let response = CassetteResponse { status, headers: headers.clone(), body: text };
        let request = CassetteRequest { method, url, headers: request_headers, body };
        write(&options.dir, &name, &Cassette { request, response })
            .map_err(|error| error.to_string())?;
        Ok(WholeResponse { headers: headers.into_iter().collect(), ..upstream })
    }
}

/// Reads every `.json` file of `dir`, in name order; a missing folder holds none.
fn load(dir: &Path) -> Result<Vec<(Cassette, bool)>, String> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Ok(Vec::new()) };
    let mut paths: Vec<PathBuf> = entries
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .collect();
    paths.sort();
    paths
        .iter()
        .map(|path| {
            let text = std::fs::read_to_string(path).map_err(|error| error.to_string())?;
            let cassette = serde_json::from_str(&text)
                .map_err(|_| format!("recordReplay: {} is not a cassette", path.display()))?;
            Ok((cassette, false))
        })
        .collect()
}

/// Writes `cassette` as `<dir>/<name>.json`, its name lowercased with every run of characters
/// other than letters and digits made one `-`.
fn write(dir: &Path, name: &str, cassette: &Cassette) -> std::io::Result<()> {
    let mut file = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            file.push(c);
        } else if !file.ends_with('-') {
            file.push('-');
        }
    }
    let file = format!("{}.json", file.trim_end_matches('-'));
    std::fs::create_dir_all(dir)?;
    std::fs::write(dir.join(file), format!("{}\n", serde_json::to_string_pretty(cassette)?))
}

/// The path of an absolute URL, without its query or fragment.
fn pathname(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let path = rest.find('/').map_or("/", |at| &rest[at..]);
    path.split(['?', '#']).next().unwrap_or("/")
}

/// The headers to record, names lowercased: secret ones redacted whole, key-like values redacted
/// in the others; on a response, without the encoding and length headers a replay must not apply
/// again.
fn headers_of(
    headers: &[(String, String)],
    response: bool,
    secret: &[String],
) -> BTreeMap<String, String> {
    let mut recorded = BTreeMap::new();
    for (name, value) in headers {
        let name = name.to_lowercase();
        if response
            && ["content-encoding", "content-length", "transfer-encoding"].contains(&name.as_str())
        {
            continue;
        }
        let hidden = ["authorization", "api-key", "auth-token", "cookie"]
            .iter()
            .any(|word| name.contains(word))
            || secret.contains(&name);
        let value = if hidden { REDACTED.to_owned() } else { redact(value) };
        recorded
            .entry(name)
            .and_modify(|held: &mut String| {
                held.push_str(", ");
                held.push_str(&value);
            })
            .or_insert(value);
    }
    recorded
}

/// A text body as it matches: JSON with sorted keys and no whitespace, other text as is.
fn normalize_text(text: &str) -> String {
    serde_json::from_str::<Value>(text).map_or_else(|_| text.to_owned(), |value| canonical(&value))
}

/// The text two bodies match on; a multipart form by its parts, sorted by name.
fn normalize(body: &CassetteBody) -> String {
    match body {
        CassetteBody::Text(text) => normalize_text(text),
        CassetteBody::Multipart { multipart } => {
            let mut fields = multipart.clone();
            fields.sort_by(|a, b| field_name(a).cmp(field_name(b)));
            let value = serde_json::to_value(fields).unwrap_or(Value::Null);
            format!("multipart {}", canonical(&value))
        }
    }
}

fn field_name(field: &CassetteFormField) -> &str {
    match field {
        CassetteFormField::Value { name, .. } | CassetteFormField::File { name, .. } => name,
    }
}

/// Whether the character before byte `at` of `text` is a word character.
fn after_word(text: &str, at: usize) -> bool {
    text[..at].chars().next_back().is_some_and(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// The boundary of a `multipart/form-data` content type.
fn boundary(content_type: &str) -> Option<&str> {
    let lower = content_type.to_ascii_lowercase();
    let rest = lower.strip_prefix("multipart/form-data")?;
    let offset = content_type.len() - rest.trim_start().len();
    lower[offset..].starts_with(';').then_some(())?;
    lower.rmatch_indices("boundary=").find_map(|(at, key)| {
        let value = content_type[at + key.len()..].trim_start_matches('"');
        let value = &value[..value.find(['"', ';']).unwrap_or(value.len())];
        (at > offset && !after_word(&lower, at) && !value.is_empty()).then_some(value)
    })
}

/// The first index of `needle` in `bytes` from `from`.
fn index_of(bytes: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    bytes.get(from..)?.windows(needle.len()).position(|window| window == needle).map(|at| at + from)
}

/// The value of `key="…"` in a part's head, without case, after a word boundary.
fn quoted(head: &str, key: &str) -> Option<String> {
    let lower = head.to_ascii_lowercase();
    let pattern = format!("{key}=\"");
    lower.match_indices(&pattern).find_map(|(at, _)| {
        let value = &head[at + pattern.len()..];
        value.find('"').filter(|_| !after_word(&lower, at)).map(|end| value[..end].to_owned())
    })
}

/// The media type a part's head states.
fn media_type(head: &str) -> String {
    let line = head.split(['\r', '\n']).find(|line| {
        line.get(..13).is_some_and(|prefix| prefix.eq_ignore_ascii_case("content-type:"))
    });
    line.map(|line| line[13..].trim().to_owned()).unwrap_or_default()
}

/// The parts of a multipart/form-data body, read from its bytes so that each part keeps the media
/// type it was sent with; `None` for any other body, or a malformed one.
fn multipart(request: &HttpRequest) -> Option<Vec<CassetteFormField>> {
    let boundary = boundary(find(&request.headers, "content-type")?)?;
    // A leading CRLF lets the first boundary match the same delimiter as the others.
    let bytes = [b"\r\n".as_slice(), &request.body].concat();
    let delimiter = format!("\r\n--{boundary}").into_bytes();
    let mut fields = Vec::new();
    let mut at = index_of(&bytes, &delimiter, 0);
    while let Some(found) = at {
        let start = found + delimiter.len();
        if bytes.get(start..start + 2) == Some(b"--") {
            return Some(fields);
        }
        let end = index_of(&bytes, &delimiter, start)?;
        let split = index_of(&bytes, b"\r\n\r\n", start).filter(|&split| split <= end)?;
        let head = String::from_utf8_lossy(&bytes[start..split]);
        let content = &bytes[split + 4..end];
        let name = quoted(&head, "name").unwrap_or_default();
        fields.push(match quoted(&head, "filename") {
            None => {
                CassetteFormField::Value { name, value: redact(&String::from_utf8_lossy(content)) }
            }
            Some(filename) => CassetteFormField::File {
                name,
                filename: redact(&filename),
                media_type: media_type(&head),
                size: content.len() as u64,
                sha256: sha256(content),
            },
        });
        at = Some(end);
    }
    None
}
