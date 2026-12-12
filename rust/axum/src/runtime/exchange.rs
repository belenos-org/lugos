// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! One exchange: axum's request and response as those of `lugos-core`, and back.

use axum::body::{Body, Bytes};
use axum::extract::State;
use axum::http::uri::{Authority, Uri};
use axum::http::{Error, HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use lugos_ag_ui::Serve;
use lugos_core::{AbortSignal, HttpRequest, HttpResponse};

/// The URL as a hook reads it: the path as the client sent it, still encoded, below the prefix the
/// router is nested under, with its query. A `Host` that is no authority is left out, so that what
/// it holds is never read as a path.
fn url_of(uri: &Uri, headers: &HeaderMap) -> String {
    let path = uri.path_and_query().map_or("/", |path| path.as_str());
    let host = headers.get(header::HOST).and_then(|host| host.to_str().ok());
    let host = uri.authority().cloned().or_else(|| host?.parse::<Authority>().ok());
    let scheme = uri.scheme_str().unwrap_or("http");
    host.map_or_else(|| path.to_owned(), |host| format!("{scheme}://{host}{path}"))
}

/// Every header, a repeated one once per value. A value's bytes are read as ISO 8859-1, as Fetch
/// and ASGI servers read them, so that none is lost.
fn headers_of(headers: &HeaderMap) -> Vec<(String, String)> {
    let text = |value: &HeaderValue| value.as_bytes().iter().copied().map(char::from).collect();
    headers.iter().map(|(name, value)| (name.as_str().to_owned(), text(value))).collect()
}

/// A header of a response, with the bytes [`headers_of`] would read back. A character outside
/// ISO 8859-1 becomes a control character, which the value refuses.
fn header_of(name: &str, value: &str) -> Result<(HeaderName, HeaderValue), Error> {
    let bytes: Vec<u8> = value.chars().map(|each| u8::try_from(each).unwrap_or(0)).collect();
    Ok((HeaderName::from_bytes(name.as_bytes())?, HeaderValue::from_bytes(&bytes)?))
}

/// The response as axum sends it. Its body is the one lugos gave: axum drops it when the client
/// leaves, which is how lugos knows. Nothing here runs the work, which lives in `spawn`.
fn response_of(response: HttpResponse) -> Result<Response, Error> {
    let HttpResponse { status, headers, body } = response;
    let mut built = Response::new(Body::from_stream(body));
    *built.status_mut() = StatusCode::from_u16(status)?;
    for (name, value) in headers {
        let (name, value) = header_of(&name, &value)?;
        built.headers_mut().append(name, value);
    }
    Ok(built)
}

/// Serves one request of either route. axum reads the body first, within its limit, so a body
/// above it runs nothing.
pub(super) async fn exchange(
    State(serve): State<Serve>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    // axum sends `HEAD` to a `GET` route and drops the body of the answer.
    let method = if method == Method::HEAD { Method::GET } else { method };
    let request = HttpRequest {
        method: method.as_str().to_owned(),
        url: url_of(&uri, &headers),
        headers: headers_of(&headers),
        body: body.into(),
    };
    let response = serve(request, AbortSignal::default()).await;
    // A hook may return any status or header: one that HTTP cannot carry is a failure.
    let failed = (StatusCode::INTERNAL_SERVER_ERROR, "The request could not be completed.");
    response_of(response).unwrap_or_else(|_| failed.into_response())
}
