# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Refuses network access from tests (ADR 0018, section 6), as `deny-network.ts` does.

Importing this module patches nothing: only `deny_network()` replaces the socket functions. It is
one of the Python files allowed to import `socket` (`AMBIENT_NETWORK_FILES` of `check-deps`).
"""

import socket
from collections.abc import Callable, Sequence
from dataclasses import dataclass

# The functions every connection, datagram and name lookup goes through; asyncio's included.
_METHODS = ("connect", "connect_ex", "sendto", "sendmsg")
_FUNCTIONS = ("create_connection", "getaddrinfo")
# The functions as they stand before any denial, which an allowed target reaches.
_REAL: dict[str, Callable[..., object]] = {name: getattr(socket.socket, name) for name in _METHODS}
_REAL.update((name, getattr(socket, name)) for name in _FUNCTIONS)
_MISSING = object()

Address = tuple[object, ...] | str | bytes
"""A socket address, as the socket functions take it."""


@dataclass(frozen=True, slots=True, kw_only=True)
class NetworkAttempt:
    """One refused network access: the socket function, and the address it was given."""

    api: str
    target: str


def _target(address: Address) -> str:
    if isinstance(address, tuple):
        return ":".join(str(part) for part in address[:2])
    return address.decode(errors="replace") if isinstance(address, bytes) else address


class NetworkDenial:
    """An installed denial: the attempts it refused, and `restore` to undo it."""

    def __init__(self, allow: Sequence[str] = ()) -> None:
        """Install the refusals; use `deny_network`."""
        self._allow = frozenset(allow)
        self._attempts: list[NetworkAttempt] = []
        self._restored = False
        self._saved = [(name, socket.socket.__dict__.get(name, _MISSING)) for name in _METHODS]
        self._saved_functions = [(name, getattr(socket, name)) for name in _FUNCTIONS]
        refuse = self._refuse

        def connect(sock: socket.socket, address: Address) -> object:
            refuse("connect", address)
            return _REAL["connect"](sock, address)

        def connect_ex(sock: socket.socket, address: Address) -> object:
            refuse("connect_ex", address)
            return _REAL["connect_ex"](sock, address)

        def sendto(sock: socket.socket, data: bytes, *rest: Address | int) -> object:
            address = rest[-1]  # sendto(data, address) or sendto(data, flags, address)
            refuse("sendto", str(address) if isinstance(address, int) else address)
            return _REAL["sendto"](sock, data, *rest)

        def sendmsg(
            sock: socket.socket,
            buffers: Sequence[bytes],
            ancdata: Sequence[tuple[int, int, bytes]] = (),
            flags: int = 0,
            address: Address | None = None,
        ) -> object:
            if address is None:
                # A connected socket: its connection was refused already, or allowed.
                return _REAL["sendmsg"](sock, buffers, ancdata, flags)
            refuse("sendmsg", address)
            return _REAL["sendmsg"](sock, buffers, ancdata, flags, address)

        def create_connection(address: tuple[str, int], *rest: object, **named: object) -> object:
            refuse("create_connection", address)
            return _REAL["create_connection"](address, *rest, **named)

        def getaddrinfo(host: object, port: object, *rest: object, **named: object) -> object:
            refuse("getaddrinfo", (host, port))
            return _REAL["getaddrinfo"](host, port, *rest, **named)

        methods: dict[str, Callable[..., object]] = {
            "connect": connect,
            "connect_ex": connect_ex,
            "sendto": sendto,
            "sendmsg": sendmsg,
        }
        functions: dict[str, Callable[..., object]] = {
            "create_connection": create_connection,
            "getaddrinfo": getaddrinfo,
        }
        for name, method in methods.items():
            setattr(socket.socket, name, method)
        for name, function in functions.items():
            setattr(socket, name, function)
        _installed.append(self)

    @property
    def attempts(self) -> Sequence[NetworkAttempt]:
        """The attempts this denial refused, in order; a copy."""
        return tuple(self._attempts)

    def _refuse(self, api: str, address: Address) -> None:
        """Record and refuse an attempt, unless its target is allowed."""
        attempt = NetworkAttempt(api=api, target=_target(address))
        if attempt.target in self._allow:
            return
        self._attempts.append(attempt)
        raise ConnectionRefusedError(
            f"denyNetwork: {attempt.api} to {attempt.target} refused (tests run offline)"
        )

    def restore(self) -> None:
        """Put back the functions installed before this denial; a second call does nothing."""
        if self._restored:
            return
        self._restored = True
        for name, saved in self._saved:
            if saved is _MISSING:
                delattr(socket.socket, name)
            else:
                setattr(socket.socket, name, saved)
        for name, function in self._saved_functions:
            setattr(socket, name, function)
        _installed.remove(self)


_installed: list[NetworkDenial] = []


def deny_network(allow: Sequence[str] = ()) -> NetworkDenial:
    """Replace the socket functions with stand-ins that record each attempt and refuse it.

    `socket.socket.connect`, `connect_ex`, `sendto` and `sendmsg` (with an address),
    `socket.create_connection` and `socket.getaddrinfo` are replaced, so that `asyncio` connections
    are refused too. Denials stack: `restore()` puts back whatever was installed before, so
    restore them in reverse order. An attempt whose target (`host:port`, as `NetworkAttempt`
    writes it) is in `allow` is neither refused nor recorded: it reaches the functions as they
    stood before any denial, as a loopback server started by a test needs (ADR 0018, section 6).
    """
    return NetworkDenial(allow)


def suite_denial() -> NetworkDenial:
    """Return the suite-wide denial, the first one installed, installing it if there is none."""
    return _installed[0] if _installed else deny_network()
