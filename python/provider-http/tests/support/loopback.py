# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A loopback HTTP server for the tests of `stdlib_transport()` (FR-LANG43, ADR 0018, section 6).

The one provider-http test module allowed to import network modules (`AMBIENT_NETWORK_FILES` of
`check-deps`): it listens on 127.0.0.1 only, on a port the system chooses, and lets that one target
through a nested `deny_network` instance stacked on the suite's, which refuses and records any other
attempt in its own list.
"""

import socket
import socketserver
import threading
from collections.abc import Callable, Generator
from contextlib import contextmanager
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler

from lugos.testing import NetworkDenial, deny_network

# How long the server waits for the test before it gives up, so that a failing test cannot hang.
PATIENCE = 5.0


def socket_functions() -> tuple[object, ...]:
    """Return the socket functions a denial replaces, as they stand."""
    return (
        socket.socket.connect,
        socket.socket.connect_ex,
        socket.socket.sendto,
        socket.socket.sendmsg,
        socket.create_connection,
        socket.getaddrinfo,
    )


@contextmanager
def held(proceed: threading.Event, method: str) -> Generator[list[None]]:
    """Hold every call of `HTTPConnection.<method>` (`connect` or `request`) until `proceed` is set.

    Yields the list of connects started, which the test reads to see whether the transport opened
    a second connection after an abort.
    """
    connects: list[None] = []
    connect: Callable[..., None] = HTTPConnection.connect
    request: Callable[..., None] = HTTPConnection.request

    def counted(connection: HTTPConnection) -> None:
        connects.append(None)
        connect(connection)

    held_call = counted if method == "connect" else request

    def hold(connection: HTTPConnection, *args: object, **options: object) -> None:
        proceed.wait(PATIENCE)
        held_call(connection, *args, **options)

    replaced = {"connect": counted} | {method: hold}
    originals = {"connect": connect, "request": request}
    for name, function in replaced.items():
        setattr(HTTPConnection, name, function)
    try:
        yield connects
    finally:
        for name, function in originals.items():
            setattr(HTTPConnection, name, function)


class Loopback:
    """The server, its thread, the events the tests wait on, and the nested denial."""

    def __init__(self) -> None:
        """Start serving on 127.0.0.1 and install the nested denial that lets the server through."""
        self.release = threading.Event()
        """Set by the test to let `/stream` write its second chunk."""
        self.second_written = threading.Event()
        """Set by `/stream` just before it writes its second chunk."""
        self.closed = threading.Event()
        """Set by `/slow` and `/hang` once the client has closed the connection."""
        self.events: list[bytes] = []
        """The chunks `/v1/chat/completions` streams, one per write."""
        self.requests: list[tuple[str, str, dict[str, str], bytes]] = []
        """Each request received: method, path, headers (names in lower case) and body."""
        self.functions_before = socket_functions()
        handler = type("Handler", (_Handler,), {"loopback": self})
        self._server = socketserver.ThreadingTCPServer(("127.0.0.1", 0), handler)
        self._server.daemon_threads = True
        self.port: int = self._server.server_address[1]
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        self.denial: NetworkDenial = deny_network(allow=[f"127.0.0.1:{self.port}"])

    @property
    def url(self) -> str:
        """The server's base URL."""
        return f"http://127.0.0.1:{self.port}"

    def stop(self) -> None:
        """Restore the nested denial, then stop the server."""
        self.denial.restore()
        self.release.set()
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(PATIENCE)


class _Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    # A request line that does not come within a second (a TLS handshake) closes the connection.
    timeout = 1.0
    loopback: Loopback

    def log_message(self, format: str, *args: object) -> None:
        """Write no log."""

    def _record(self, body: bytes = b"") -> None:
        headers = {name.lower(): value for name, value in self.headers.items()}
        self.loopback.requests.append((self.command, self.path, headers, body))

    def _chunk(self, data: bytes) -> None:
        self.wfile.write(f"{len(data):x}\r\n".encode() + data + b"\r\n")
        self.wfile.flush()

    def _wait_for_close(self) -> None:
        self.connection.settimeout(PATIENCE)
        try:
            while self.connection.recv(1024):
                pass
        except OSError:
            pass
        self.loopback.closed.set()

    def _status(self) -> None:
        body = b'{"error":{"message":"no"}}'
        self.send_response(int(self.path.split("/")[2]))
        self.send_header("Content-Type", "application/json")
        self.send_header("Retry-After", "7")
        self.send_header("X-Request-Id", "r-1")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self) -> None:
        """`/echo`: answer 200 with the request's body, after recording it.

        `/v1/chat/completions` streams `events` in chunks; `/status/<n>/…` answers status n.
        """
        body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        self._record(body)
        if self.path.startswith("/status/"):
            self._status()
            return
        if self.path == "/v1/chat/completions":
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            for event in self.loopback.events:
                self._chunk(event)
            self.wfile.write(b"0\r\n\r\n")
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        """`/stream`, `/status/<n>`, `/slow` and `/hang`."""
        self._record()
        if self.path == "/hang":
            self._wait_for_close()
            return
        if self.path.startswith("/status/"):
            self._status()
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        if self.path == "/slow":
            self._chunk(b"start")
            self._wait_for_close()
            return
        self._chunk(b"first")
        self.loopback.release.wait(PATIENCE)
        self.loopback.second_written.set()
        self._chunk(b"second")
        self.wfile.write(b"0\r\n\r\n")
