# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The network attempts of the deny_network tests, and what they read of `socket`.

The one test module allowed to import `socket` (`AMBIENT_NETWORK_FILES` of `check-deps`), as the
reference's tests of `denyNetwork` call `fetch` and `WebSocket`: every attempt here is refused.
"""

import asyncio
import socket

# The targets of the attempts: TEST-NET-1 (RFC 5737), which no test may reach anyway.
HOST = "192.0.2.1"
PORT = 80
TARGET = f"{HOST}:{PORT}"


def tcp_connect() -> None:
    """Open a TCP connection."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.connect((HOST, PORT))


def tcp_connect_ex() -> int:
    """Open a TCP connection with `connect_ex`."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        return sock.connect_ex((HOST, PORT))


def udp_sendto() -> None:
    """Send a UDP datagram with `sendto`."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.sendto(b"ping", (HOST, PORT))


def udp_sendmsg() -> None:
    """Send a UDP datagram with `sendmsg`."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.sendmsg([b"ping"], [], 0, (HOST, PORT))


def create_connection() -> None:
    """Open a TCP connection with `socket.create_connection`."""
    socket.create_connection((HOST, PORT), timeout=1).close()


def resolve(host: str = "example.invalid", port: int = 443) -> None:
    """Look a name up."""
    socket.getaddrinfo(host, port)


def listener() -> socket.socket:
    """Return a TCP socket listening on 127.0.0.1, on a port the system chose."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen()
    return sock


def loopback_connect(port: int) -> None:
    """Open a TCP connection to `port` on 127.0.0.1, then close it."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.connect(("127.0.0.1", port))


def unix_connect(path: bytes) -> None:
    """Connect to a Unix socket given as bytes."""
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
        sock.connect(path)


async def open_connection() -> None:
    """Open a TCP connection with `asyncio.open_connection`."""
    await asyncio.open_connection(HOST, PORT)


def socket_functions() -> tuple[object, ...]:
    """Return the functions a denial replaces, as they stand."""
    return (
        socket.socket.connect,
        socket.socket.connect_ex,
        socket.socket.sendto,
        socket.socket.sendmsg,
        socket.create_connection,
        socket.getaddrinfo,
    )


def defines_connect() -> bool:
    """Whether `socket.socket` defines `connect` itself, rather than inheriting it."""
    return "connect" in vars(socket.socket)


def forget_connect() -> None:
    """Remove `connect` from `socket.socket`, which then inherits it, as before any denial."""
    delattr(socket.socket, "connect")
