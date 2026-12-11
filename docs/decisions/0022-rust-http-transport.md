# ADR 0022 — A Rust HTTP transport for `provider-http`, opt-in

- **Status:** Approved by the maintainer on 2026-12-08 (decisions, 8 Dec, "Maintainer: ADR 0022 approved"): Q1 (the crates of §3) and Q2 (the gate changes of §5), as proposed. Proposed by the agent the same day (`lugos-9z3`). **Q1 amended on 2026-12-09** (decisions, 9 Dec, "Maintainer: aws-lc-rs approved"): rustls uses aws-lc-rs instead of ring (§3, `lugos-aci`). **§1 amended on 2026-12-11** (decisions, 11 Dec, "Maintainer: decisions on the review follow-ups `lugos-9tm.8`, `lugos-9tm.11` and `lugos-9tm.13`"): opt-in time limits accepted, no default (`lugos-9tm.8`).
- **Decider:** the maintainer for the dependencies, the gates and approval; the agent for the design.
- **Sources:**
  - Beads `lugos-9z3`; [ADR 0018](0018-multi-language-ports.md): §7 ("No HTTP client in lugos … a first-party adapter is a later decision with its own ADR"), §8 (the gates), §11 (the approved crates), Follow-ups ("a Rust HTTP adapter"); M15 judge N-5.
  - The code at `3cdb2045`:
    - `rust/provider-http/src/transport/http.rs`: the `HttpTransport` trait, with `send` and `sleep` returning `Send` `BoxFuture`s and a streamed `HttpBody`;
    - `rust/clippy.toml`: every `std::net` type and method disallowed;
    - `scripts/lib/licences-rust.ts`: `DENIED_CRATES` lists `ureq`, `hyper`, `reqwest`, `socket2`, `tokio` and `mio`, and `APPROVED_CRATES` is a closed list;
    - `python/provider-http/src/lugos/provider_http/_transport/stdlib.py`: Python's standard-library transport, run in a worker thread;
    - the Rust size report: `lugos-provider-http` at 2,117 non-test lines, against a target of 2,800.
  - The crates.io index, resolved on 2026-12-08 in the pinned stable image, in a scratch project outside the tree, and checked with the repository's own allow-list and closure check (`isLicenceAllowed`, `rustClosure`). Three candidates were resolved:
    - ureq 3.6.0 with its `platform-verifier`, which needs `webpki-roots` and `webpki-root-certs`, both CDLA-Permissive-2.0;
    - ureq with `native-tls`, whose OpenSSL binding crates `foreign-types` 0.3.2, `foreign-types-shared` 0.1.1 and `openssl-macros` 0.1.1 still use the legacy `MIT/Apache-2.0` syntax, and which needs `webpki-root-certs`;
    - ureq with rustls on ring and the operating system's roots through `rustls-native-certs` (§3), the only one inside the allow-list.

## Context

Rust has no HTTP client in its standard library. So a Rust caller of `lugos-provider-http` must write an `HttpTransport` before its first model call, while TypeScript has `fetch` and Python a standard-library transport. ADR 0018 deferred a first-party adapter to its own ADR, because a client with TLS and certificate roots brings a large tree whose licences must be checked.

Facts:

1. **The port is runtime-agnostic.** `send` resolves once the headers arrive, with a streamed body. `sleep` waits. Both are `Send` futures, so any executor can drive them. A blocking client run on its own thread, with its results handed back through `futures::channel`, needs no async runtime. That is how Python's transport runs `http.client` in a worker thread.
2. **The licence allow-list decides the TLS stack.** Bundled root certificates (`webpki-roots`) are CDLA-Permissive-2.0. Only the operating system's store, read by `rustls-native-certs`, keeps the tree inside the allow-list.
3. **Pinned gate tests list the packages literally** (ADR 0021, fact 2). A new crate would need window entries for them. A feature of `lugos-provider-http` needs none, and leaves the dependency graph's packages and the size table as they are.
4. **lugos opens no socket today.** The deny-list and `clippy.toml` hold that for every crate. The transport opens connections only for a model call the caller makes, through a transport the caller constructed, like Python's `stdlib.py` (FR-LANG37 lists it).

## Decision

### 1. An opt-in feature, `ureq`, of `lugos-provider-http`

`lugos-provider-http` gains the feature `ureq`, off by default. It adds the public type `UreqTransport`, which implements `HttpTransport`:

- `UreqTransport::new()` sets no timeouts.
- `UreqTransport::with_timeouts(connect, read)` sets them (`timeout_connect`, `timeout_recv_response`, `timeout_recv_body`).
- Nothing constructs it implicitly. `http_provider` still needs the caller's transport, and there is no default endpoint or provider.
- A caller without the feature compiles none of its dependencies.

**Amended 11 Dec (opt-in time limits in every language; no default)** (decisions, 11 Dec, "Maintainer: decisions on the review follow-ups `lugos-9tm.8`, `lugos-9tm.11` and `lugos-9tm.13`", answer "8: yes"; finding SDK-01 of `docs/context/review-2026-12-11.md`). The default stays: `UreqTransport::new()` and `Default` set no timeout, as Python's `stdlib_transport()` and the reference's `fetch` set none, and no lugos default bounds a model call (the row "M15 T9a" of 4 Dec: the caller's signal bounds an exchange). What changes:
- **Delivered, opt-in:** the reference's `httpProvider` takes a time-to-first-byte limit `timeoutMs` (the wait for the response headers of each attempt) and an idle limit `idleTimeoutMs` (each wait for the next chunk of a model call's streamed reply), and Python's `http_provider` takes `timeout_ms` and `idle_timeout_ms`; each ends the attempt as a retryable `ProviderError` of status 0 and is measured with the provider's `sleep`. They change files the pin record covers, so they land in the reference window the maintainer opened for the review's follow-ups (ADR 0020 §1; decisions, 11 Dec, "Maintainer: lugos-9tm reference window"; `lugos-9tm.8`). Rust's counterpart stays `UreqTransport::with_timeouts`.
- **Documented now:** `UreqTransport::new()` waits for ever, and its rustdoc and the crate's README say so, pointing to `with_timeouts`; the core, provider-http and mcp READMEs of each language show how to bound a run with its signal (Python gains `timeout_signal(ms)` in `lugos.core`, the counterpart of the platform's `AbortSignal.timeout`), and Python's `connect_mcp` and `connect_a2a` take a `signal` (divergence D-57).

### 2. How it runs

- **`send`** spawns a `std::thread` named `lugos-http`, which sends the request with ureq.
  - ureq is configured so that a non-2xx status is a response, not an error (`http_status_as_error(false)`).
  - Redirects are not followed (`max_redirects(0)`, `max_redirects_will_error(false)`): a redirect comes back as its response.
  - TLS uses rustls with aws-lc-rs's provider (ring's until the amendment of 2026-12-09), given explicitly (`unversioned_rustls_crypto_provider`, so no process-wide default is installed), and the system's roots, read once by `rustls_native_certs::load_native_certs` into `RootCerts::Specific`.
  - The thread sends the status and headers through a `oneshot`, then streams the body in chunks of 64 KiB through a bounded `mpsc` (capacity 4).
- **`sleep`** spawns a thread that sleeps, then completes a `oneshot`.
- **Dropping the future or the body** closes the channel, and the thread stops at its next send. A blocking connect or read cannot be interrupted, so it ends at the configured timeout, or when the peer answers. The rustdoc says so. Python's transport differs here: it shuts the socket down.
- **No `unsafe`, no `std::net`:** ureq opens the sockets.

### 3. The dependencies (Q1)

These crates are added for the feature only, at these exact versions. Their own dependencies are allowed at any version, as `APPROVED_CRATES` does today:

- `ureq` 3.6.0, `default-features = false`, `features = ["rustls-no-provider"]`;
- `rustls` 0.23.48, `default-features = false`, `features = ["aws_lc_rs", "prefer-post-quantum", "std", "tls12"]` (`["ring", "std", "tls12"]` until the amendment below);
- `rustls-native-certs` 0.8.5.

The resolved closure has 42 crates. 23 of them build on Linux; the other 19 are for Windows, macOS or WASI targets only. Every licence is inside the allow-list:

- MIT OR Apache-2.0 for most of them;
- `ring` 0.17.14: Apache-2.0 AND ISC;
- `rustls-webpki` and `untrusted`: ISC;
- `subtle`: BSD-3-Clause.

The other facts about the closure:

- **MSRV:** every crate's `rust-version` is at most 1.85.
- **Build time:** the only build-time dependency is `cc` (MIT OR Apache-2.0), because `ring` compiles C and assembly with the image's C compiler.
- **Not in the tree:** no async runtime, no `hyper`, no `reqwest`, no `tokio`, no `socket2`.
- **Trust store:** on Linux the roots come from the system store (`openssl-probe` finds it). A system without one has no roots: the transport then fails its TLS handshakes with the TLS error.

**Amended 9 Dec (Q1: aws-lc-rs instead of ring)** (decisions, 9 Dec, "(agent) `lugos-aci`: aws-lc-rs measured" and "Maintainer: aws-lc-rs approved"). rustls 0.23.48 deprecates ring's provider because ring has no post-quantum key exchange, and a later rustls may drop it. With `aws_lc_rs` and `prefer-post-quantum`, the handshake offers the hybrid `X25519MLKEM768` first.
- **Crates:** the feature's tree (`cargo tree --target all -e normal,build`) goes from 79 to 76 crates. It gains `aws-lc-rs` 1.19.0, `aws-lc-sys` 0.47.0, `cmake`, `dunce`, `fs_extra`, `jobserver` and `pkg-config`, which `APPROVED_CRATES` lists at any version. It loses `ring` and the Windows 0.52 crates from the build. `ring` stays in the lockfile as an optional dependency of `rustls-webpki`, and in `APPROVED_CRATES`.
- **Licences:** each one is inside the allow-list. `aws-lc-sys` 0.47.0 is `ISC AND (Apache-2.0 OR ISC) AND Apache-2.0 AND MIT AND BSD-3-Clause AND (Apache-2.0 OR ISC OR MIT) AND (Apache-2.0 OR ISC OR MIT-0)`. `dunce` is `CC0-1.0 OR MIT-0 OR Apache-2.0`, which passes through Apache-2.0.
- **Build:** `aws-lc-sys` compiles AWS-LC with `cc` and the image's C compiler. On Linux x86_64 it calls no `cmake` binary and needs no NASM, which is for Windows only. A debug build of the crate with the feature, from an empty target directory, takes 7.5 s in `RUST_MSRV_IMAGE` instead of 4.6 s, and 6.8 s in `RUST_STABLE_IMAGE` instead of 4.3 s (32 cores). With 4 cores it takes 9.7 s instead of 5.1 s.

### 4. Tests, offline

- **Integration test** `tests/conformance_ureq_transport.rs`, built with `--features ureq`. It serves the provider-http cassettes from a loopback HTTP/1.1 server on `127.0.0.1`, written in the test file. Loopback is reachable in the `--network=none` containers. The test drives `http_provider` with `UreqTransport` and checks the same request bytes and results as the cassette tests.
- **Further cases:** a streamed SSE body read chunk by chunk; a 429 with `retry-after`, followed by the retry; a dropped body that ends the thread; and a refused connection, which becomes an `Err`.
- **TLS:** it is not exercised offline. The handshake is rustls's, and the configuration is built once in `new()`, which a unit test checks with no network call.

### 5. Gates (Q2)

- **`licences-rust.ts`:**
  - `ureq`, `ureq-proto`, `rustls` and `rustls-native-certs` join `APPROVED_CRATES` at the versions of §3.
  - `ureq` leaves `DENIED_CRATES` for one dependent only: a new check fails if any crate other than `lugos-provider-http` depends on `ureq`, or if that crate depends on it without `optional = true`.
  - The rest of the deny-list stays.
- **`dependency-graph.json`:** `@lugos/provider-http`'s `rust` list gains `ureq`, `rustls` and `rustls-native-certs`, and `check-deps` reads optional dependencies as allowed only under a feature.
- **`std::net` stays disallowed in every crate:**
  - The loopback server of the §4 test file needs `TcpListener` and `TcpStream`. The file carries `#![allow(clippy::disallowed_types, clippy::disallowed_methods)]`, and `check-deps`'s text scan allows `std::net` in that one file, named in its list, as FR-LANG37 lists Python's test helpers.
  - Any other use still fails.
- **The stages:**
  - `rs-check` runs Clippy a second time with `--features ureq`.
  - `rs-test` and `rs-test-latest` run the provider-http tests with `--features ureq`, and the coverage counts them.
  - `install`'s `cargo fetch --locked` already fetches optional dependencies.
  - `rs-pack` packs the crate with the feature declared, and verifies it with default features.
- **The SBOM:** a crate's SBOM follows normal dependencies, optional ones included, and the `lugos:closure` note gains "optional dependencies are listed whether or not their feature is enabled".

### 6. Size

About 250 lines go into `src/transport/ureq.rs`. That puts provider-http near 2,370 of its 2,800 lines, so no target changes.

## Alternatives rejected

- **A new crate, `lugos-http`:** cleaner for the deny-list, but every pinned gate test that lists packages would need a window entry (fact 3), and it has no TypeScript counterpart in the dependency graph.
- **`reqwest` or `hyper`:** they need `tokio`, a runtime that would choose for the caller (ADR 0018 §7).
- **`curl`:** libcurl's licence is `curl`, outside the allow-list.
- **Bundled roots (`webpki-roots`):** CDLA-Permissive-2.0.
- **`native-tls` (OpenSSL on Linux):** its binding crates use a licence syntax the gate refuses, and it links a system library.
- **Writing HTTP/1.1 over `std::net` with rustls:** fewer crates, but chunked encoding, keep-alive and proxies would be hand-written and owned by lugos.

## Consequences

- **Found in implementation (8 Dec):** rustls 0.23.48 deprecates `rustls::crypto::ring::default_provider`, ring's only constructor, because ring has no post-quantum key exchange. The transport calls it under `#[allow(deprecated)]`, and its handshakes use the classical groups. `aws-lc-rs` 1.19.0 would offer the hybrid `X25519MLKEM768`, and its licences pass the allow-list (`aws-lc-sys` 0.47.0: `ISC AND (Apache-2.0 OR ISC) AND Apache-2.0 AND MIT AND BSD-3-Clause AND (Apache-2.0 OR ISC OR MIT) AND (Apache-2.0 OR ISC OR MIT-0)`). Switching to it changes Q1's dependencies, so it is a follow-up for the maintainer (`lugos-aci`). Done on 9 Dec: Q1 amended (§3), and the `#[allow(deprecated)]` is gone.

- A Rust caller adds `features = ["ureq"]` and passes `UreqTransport::new()`.
- The default build and its dependency tree are unchanged.
- `scripts/check-licences.ts` covers 46 more locked packages, and the crate's SBOM lists the optional closure.
- The README's "write your own transport" section stays, for callers who bring their own runtime's client.
