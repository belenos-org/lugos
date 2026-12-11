// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/a2a/test/usage/connect-to-a-remote-agent.test.ts
//!
//! Task: connect to a remote A2A agent and get one tool for it. `connect_a2a` reads the agent's
//! card once, at `<url>/.well-known/agent-card.json`, and returns an `A2aConnection` holding the
//! tool and the card. The remote agent here is a transport answering requests in process; an
//! application passes its own `HttpTransport` and the agent's real URL.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_a2a::{
    A2aCardInfo, A2aConnection, A2aEndpoint, A2aError, A2aOptions, A2aSkill, Headers, connect_a2a,
};
use lugos_core::{BoxError, Effect, HttpRequest, HttpResponse, HttpTransport, Tool};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use support::{header_of, respond, respond_json};

/// The card a remote agent publishes. Its name is free text, so the tool needs a name of its own.
fn weather_card() -> Value {
    json!({
        "name": "Weather Agent",
        "description": "Answers questions about the weather.",
        "version": "1.2.0",
        "supportedInterfaces": [
            { "url": "http://agent.test/a2a", "protocolBinding": "JSONRPC", "protocolVersion": "1.0" },
        ],
        "skills": [
            { "id": "forecast", "name": "Forecast", "description": "Gives the forecast for a city." },
            { "id": "alerts", "name": "Alerts", "description": "Lists the weather alerts of a region." },
        ],
    })
}

/// A transport that serves `card` at any request and records each request it received.
struct Serving {
    card: Value,
    received: Mutex<Vec<HttpRequest>>,
}

impl Serving {
    fn new(card: Value) -> Arc<Self> {
        Arc::new(Self { card, received: Mutex::default() })
    }

    fn received(&self) -> Vec<HttpRequest> {
        self.received.lock().expect("unpoisoned").clone()
    }
}

impl HttpTransport for Serving {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        self.received.lock().expect("unpoisoned").push(request);
        future::ready(Ok(respond_json(200, &self.card))).boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

/// A transport that answers every request with `status` and `text`.
struct Answering {
    status: u16,
    text: &'static str,
}

impl HttpTransport for Answering {
    fn send(&self, _request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        future::ready(Ok(respond(self.status, self.text, "text/plain"))).boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

/// A transport whose every request fails, as an unreachable host does.
struct Failing;

impl HttpTransport for Failing {
    fn send(&self, _request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let error: BoxError = "getaddrinfo ENOTFOUND agent.test".into();
        future::ready(Err(error)).boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

/// What a case sets on the options.
type Configure = Box<dyn FnOnce(&mut A2aOptions)>;

/// Connects to `url` through `transport`, with the options `configure` sets.
fn connect(
    url: &str,
    transport: Arc<dyn HttpTransport>,
    configure: impl FnOnce(&mut A2aOptions),
) -> Result<A2aConnection, A2aError> {
    let mut options: A2aOptions = A2aOptions::new(url, transport);
    configure(&mut options);
    block_on(connect_a2a(options))
}

/// The message of a `config_invalid` refusal.
fn config_invalid(refused: Result<A2aConnection, A2aError>) -> String {
    match refused {
        Err(A2aError::ConfigInvalid(message)) => message,
        Err(other) => panic!("expected config_invalid, got {other}"),
        Ok(_) => panic!("expected config_invalid, got a connection"),
    }
}

/// Each skill as its name and description.
fn skills(skills: &[A2aSkill]) -> Vec<(&str, Option<&str>)> {
    skills.iter().map(|skill| (skill.name.as_str(), skill.description.as_deref())).collect()
}

/// An endpoint as its URL, protocol version and tenant.
fn endpoint(endpoint: &A2aEndpoint) -> (&str, &str, Option<&str>) {
    (endpoint.url.as_str(), endpoint.protocol_version.as_str(), endpoint.tenant.as_deref())
}

/// FR-A2A1: given a server with a two-skill card and one under a path, when connectA2a connects
/// with a name, without, with a.b, and to the second without, then the first gives an external tool
/// from its card after one GET with headers, bad names reject, and the second’s tool has the card’s
/// name
#[test]
fn connect_with_a_name() {
    let remote = Serving::new(weather_card());
    let reads = Arc::new(AtomicUsize::new(0));

    // Credentials: read at each request, the card's included.
    let counted = Arc::clone(&reads);
    let headers: Headers = Arc::new(move || {
        counted.fetch_add(1, Ordering::SeqCst);
        vec![
            ("Authorization".to_owned(), "Bearer test-token".to_owned()),
            ("X-Tenant-Hint".to_owned(), "blue".to_owned()),
        ]
    });
    let connection: A2aConnection = connect("http://agent.test", remote.clone(), |options| {
        options.headers = Some(headers);
        options.name = Some("weather".to_owned());
    })
    .expect("connected");

    let tool: &Arc<dyn Tool> = &connection.tool;
    let spec = tool.spec();
    assert_eq!(spec.name, "weather");
    assert_eq!(
        spec.description,
        [
            "Answers questions about the weather.",
            "Skills:",
            "- Forecast: Gives the forecast for a city.",
            "- Alerts: Lists the weather alerts of a region.",
        ]
        .join("\n")
    );
    // The model sends one string and nothing else; A2A skills have no input schema of their own.
    assert_eq!(
        Value::Object(spec.input_schema),
        json!({
            "type": "object",
            "properties": {
                "message": { "type": "string", "description": "The message to send to the remote agent" },
            },
            "required": ["message"],
            "additionalProperties": false,
        })
    );
    // A2A declares no effect: the tool is external, the strictest effect, and not idempotent.
    assert_eq!(tool.effect(), Effect::External);
    assert!(!tool.idempotent());
    // The remote agent checks the message itself: there is no validate, so any input passes as is.
    assert_eq!(tool.validate(json!({ "city": 1 })), Ok(json!({ "city": 1 })));
    let transport: Arc<dyn HttpTransport> = remote.clone(); // any HttpTransport the application builds
    assert!(Arc::ptr_eq(&transport, &(remote.clone() as Arc<dyn HttpTransport>)));

    // The card types are non-exhaustive: compared field by field.
    let card: &A2aCardInfo = &connection.card;
    assert_eq!(card.name, "Weather Agent");
    assert_eq!(card.description.as_deref(), Some("Answers questions about the weather."));
    assert_eq!(card.version.as_deref(), Some("1.2.0"));
    assert_eq!(endpoint(&card.endpoint), ("http://agent.test/a2a", "1.0", None));
    assert_eq!(
        skills(&card.skills),
        [
            ("Forecast", Some("Gives the forecast for a city.")),
            ("Alerts", Some("Lists the weather alerts of a region.")),
        ]
    );

    // One request: the card, with your headers and the A2A version; the callback read once.
    let received = remote.received();
    let lines: Vec<String> =
        received.iter().map(|each| format!("{} {}", each.method, each.url)).collect();
    assert_eq!(lines, ["GET http://agent.test/.well-known/agent-card.json"]);
    let card_request = &received[0];
    assert_eq!(
        header_of(&card_request.headers, "Authorization").as_deref(),
        Some("Bearer test-token")
    );
    assert_eq!(header_of(&card_request.headers, "X-Tenant-Hint").as_deref(), Some("blue"));
    assert_eq!(header_of(&card_request.headers, "A2A-Version").as_deref(), Some("1.0"));
    assert_eq!(reads.load(Ordering::SeqCst), 1);

    // A free-text card name needs the name option; lugos never rewrites a name.
    let unnamed = config_invalid(connect("http://agent.test", remote.clone(), |_| {}));
    assert!(unnamed.contains("Weather Agent"), "{unnamed}");
    let dotted = config_invalid(connect("http://agent.test", remote.clone(), |options| {
        options.name = Some("a.b".to_owned());
    }));
    assert!(dotted.contains("a.b"), "{dotted}");

    // An agent under a path, whose card name is a valid tool name: no name option needed.
    let mut pathed_card = weather_card();
    pathed_card["name"] = json!("weather_agent");
    pathed_card["supportedInterfaces"] = json!([{
        "url": "http://agent.test/agents/weather/a2a",
        "protocolBinding": "JSONRPC",
        "protocolVersion": "1.0",
    }]);
    let pathed = Serving::new(pathed_card);
    // No trailing slash: the card is still read under it.
    let second =
        connect("http://agent.test/agents/weather", pathed.clone(), |_| {}).expect("connected");
    let urls: Vec<String> = pathed.received().into_iter().map(|each| each.url).collect();
    assert_eq!(urls, ["http://agent.test/agents/weather/.well-known/agent-card.json"]);
    assert_eq!(second.tool.spec().name, "weather_agent");
}

/// given a card with several interfaces, no description, a skill with an empty name and one without
/// a description, when connectA2a connects with a URL object, then the first JSON-RPC 1.0 interface
/// is selected, the empty-named skill is skipped, and the other is listed by name alone
#[test]
fn interfaces() {
    let remote = Serving::new(json!({
        "name": "weather",
        "supportedInterfaces": [
            { "url": "http://agent.test/rest", "protocolBinding": "HTTP+JSON", "protocolVersion": "1.0" },
            {
                "url": "http://agent.test/a2a",
                "protocolBinding": "JSONRPC",
                "protocolVersion": "1.0.1", // a patch version of A2A 1.0 is accepted
                "tenant": "team-blue",
            },
            { "url": "http://agent.test/a2a-backup", "protocolBinding": "JSONRPC", "protocolVersion": "1.0" },
        ],
        "skills": [
            { "id": "forecast", "name": "Forecast", "description": "Gives the forecast for a city." },
            { "id": "hidden", "name": "", "description": "A skill the model never sees." },
            { "id": "alerts", "name": "Alerts" },
        ],
    }));
    // Rust takes the URL as a string: there is no URL object to pass.
    let connection = connect("http://agent.test", remote, |_| {}).expect("connected");
    assert_eq!(
        endpoint(&connection.card.endpoint),
        ("http://agent.test/a2a", "1.0.1", Some("team-blue"))
    );
    assert_eq!(
        skills(&connection.card.skills),
        [("Forecast", Some("Gives the forecast for a city.")), ("Alerts", None)]
    );
    assert_eq!(
        connection.tool.spec().description,
        ["Skills:", "- Forecast: Gives the forecast for a city.", "- Alerts"].join("\n")
    );
}

/// given a card that cannot be read or offers no JSON-RPC interface at A2A 1.0, when connectA2a
/// connects, then it rejects with LugosError code a2a_unavailable
#[test]
fn unavailable() {
    let with_interface =
        |entry: Value| json!({ "name": "weather", "supportedInterfaces": [entry] });
    let unusable: Vec<(&str, Arc<dyn HttpTransport>)> = vec![
        ("a 404", Arc::new(Answering { status: 404, text: "Not Found" })),
        ("a transport that fails", Arc::new(Failing)),
        (
            "an HTTP+JSON interface only",
            Serving::new(with_interface(json!({
                "url": "http://agent.test/rest", "protocolBinding": "HTTP+JSON", "protocolVersion": "1.0",
            }))),
        ),
        (
            "a JSON-RPC interface at 0.3",
            Serving::new(with_interface(json!({
                "url": "http://agent.test/a2a", "protocolBinding": "JSONRPC", "protocolVersion": "0.3",
            }))),
        ),
        (
            "a relative interface URL",
            Serving::new(with_interface(json!({
                "url": "/a2a", "protocolBinding": "JSONRPC", "protocolVersion": "1.0",
            }))),
        ),
    ];
    for (label, transport) in unusable {
        let refused = connect("http://agent.test", transport, |_| {}).err().expect(label);
        assert!(matches!(refused, A2aError::Unavailable(_)), "{label}: {refused}");
        assert_eq!(refused.code(), "a2a_unavailable", "{label}");
    }
}

/// given invalid options, when connectA2a is called, then it rejects with LugosConfigError before
/// any request
#[test]
fn invalid_options() {
    let remote = Serving::new(weather_card());
    let url = "http://agent.test";
    let invalid: Vec<(&str, &str, Configure)> = vec![
        // One tool call may ask for input at most max_rounds times: a positive integer.
        (
            "max_rounds 0",
            url,
            Box::new(|options| {
                options.name = Some("weather".to_owned());
                options.max_rounds = 0;
            }),
        ),
        ("a URL that is not absolute", "agent.test", Box::new(|_| {})),
        // An origin is scheme://host:port, without a path.
        (
            "an origins entry with a path",
            url,
            Box::new(|options| {
                options.name = Some("weather".to_owned());
                options.origins = vec!["https://api.agent.test/a2a".to_owned()];
            }),
        ),
    ];
    // No transport has no Rust counterpart: `A2aOptions::new` requires one, so it cannot be omitted.
    for (label, at, configure) in invalid {
        let refused = connect(at, remote.clone(), configure).err().expect(label);
        assert!(matches!(refused, A2aError::ConfigInvalid(_)), "{label}: {refused}");
    }
    assert!(remote.received().is_empty());
}
