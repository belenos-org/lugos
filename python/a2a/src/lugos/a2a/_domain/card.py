# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The pure rules of the agent card (ADR 0011, section 7).

What lugos reads from the card, which interface it selects, which origin that interface may be
on, and the tool's name.
"""

import re
from collections.abc import Sequence
from dataclasses import dataclass
from typing import TypeGuard
from urllib.parse import SplitResult, urlsplit

from lugos.core import JsonValue, LugosConfigError, LugosError

JsonRecord = dict[str, JsonValue]


@dataclass(frozen=True, slots=True, kw_only=True)
class A2aEndpoint:
    """The JSON-RPC 1.0 interface lugos selected: every message goes there."""

    url: str
    protocol_version: str
    tenant: str | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class A2aSkill:
    """One skill of the card, as untrusted text."""

    name: str
    description: str | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class A2aCardInfo:
    """What the remote agent's card declares, as lugos read it at connection."""

    name: str
    endpoint: A2aEndpoint
    skills: tuple[A2aSkill, ...] = ()
    description: str | None = None
    version: str | None = None


def is_record(value: object) -> TypeGuard[JsonRecord]:
    """Whether `value` is a JSON object."""
    return isinstance(value, dict)


def text(value: object) -> str | None:
    """Return a non-empty string, else None."""
    return value if isinstance(value, str) and value != "" else None


NAME = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")
"""The names a model can call, the rule of MCP tool names."""
_DEFAULT_PORTS = {"http": 80, "https": 443, "ws": 80, "wss": 443}


def unavailable(message: str) -> LugosError:
    """Return the error of an agent lugos cannot use."""
    return LugosError("a2a_unavailable", message)


def split(url: object) -> SplitResult | None:
    """Return an absolute URL's parts (a scheme and a host), else None."""
    if not isinstance(url, str):
        return None
    try:
        parts = urlsplit(url)
        _ = parts.port
    except ValueError:
        return None
    return parts if parts.scheme and parts.hostname else None


def origin_of(parts: SplitResult) -> str:
    """Return the origin of an absolute URL: its scheme, host and port other than the default."""
    host = parts.hostname or ""
    host = f"[{host}]" if ":" in host else host
    port = parts.port
    shown = "" if port is None or _DEFAULT_PORTS.get(parts.scheme) == port else f":{port}"
    return f"{parts.scheme}://{host}{shown}"


def is_origin(entry: str) -> bool:
    """Whether `entry` is an origin, `scheme://host[:port]` without a path."""
    parts = split(entry)
    return parts is not None and origin_of(parts) == entry


def _is_json_rpc_10(entry: JsonValue) -> TypeGuard[JsonRecord]:
    """Tell a JSON-RPC interface at A2A 1.0; a patch number is ignored."""
    if not is_record(entry) or entry.get("protocolBinding") != "JSONRPC":
        return False
    version = entry.get("protocolVersion")
    return isinstance(version, str) and re.match(r"1\.0(\.|\Z)", version) is not None


def read_card(card: JsonValue, at: str) -> A2aCardInfo:
    """Return the card as lugos uses it; raise `a2a_unavailable` when it is not valid for lugos."""
    name = text(card.get("name")) if is_record(card) else None
    if not is_record(card) or name is None:
        raise unavailable(f"the agent card at {at} is not a JSON object with a name")
    interfaces = card.get("supportedInterfaces")
    if not isinstance(interfaces, list):
        raise unavailable(f"the agent card at {at} has no supportedInterfaces")
    selected = next((entry for entry in interfaces if _is_json_rpc_10(entry)), None)
    if selected is None:
        raise unavailable(f"the agent card at {at} declares no JSON-RPC interface at A2A 1.0")
    url = selected.get("url")
    if not isinstance(url, str) or split(url) is None:
        raise unavailable(f"the agent card at {at} declares an interface URL that is not absolute")
    skills: list[A2aSkill] = []
    listed = card.get("skills")
    for skill in listed if isinstance(listed, list) else []:
        skill_name = text(skill.get("name")) if is_record(skill) else None
        if is_record(skill) and skill_name is not None:
            skills.append(A2aSkill(name=skill_name, description=text(skill.get("description"))))
    return A2aCardInfo(
        name=name,
        description=text(card.get("description")),
        version=text(card.get("version")),
        endpoint=A2aEndpoint(
            url=url,
            protocol_version=str(selected.get("protocolVersion")),
            tenant=text(selected.get("tenant")),
        ),
        skills=tuple(skills),
    )


def check_origin(endpoint: str, base: SplitResult, origins: Sequence[str]) -> None:
    """Refuse an endpoint off the card's origin that the caller did not list."""
    parts = split(endpoint)
    origin = origin_of(parts) if parts is not None else "null"
    if origin != origin_of(base) and origin not in origins:
        raise LugosConfigError(
            f"the agent card's endpoint is on {origin}, not {origin_of(base)}:"
            " list it in origins to allow it"
        )


def check_name(name: str) -> str:
    """Refuse a tool name a model cannot call: lugos never rewrites a name."""
    if NAME.fullmatch(name) is None:
        raise LugosConfigError(
            f'the A2A tool name "{name}" does not match {NAME.pattern}:'
            " give one with the name option"
        )
    return name


def describe(card: A2aCardInfo) -> str:
    """Return the card's description followed by each skill's name and description."""
    lines = [
        f"- {skill.name}" + ("" if skill.description is None else f": {skill.description}")
        for skill in card.skills
    ]
    return "\n".join([card.description or "", *(["Skills:", *lines] if lines else [])]).strip()
