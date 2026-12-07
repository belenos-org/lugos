# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The audit sink and the options of the audit wrappers (ADR 0017, section 6).

An entry is awaited, and a sink failure is fail-closed, as `audit_failed`.
"""

import inspect
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Literal, TypeAlias

from lugos.core import Clock, LugosError

from .._domain.audit import AuditEntry, AuditFields, entry_of
from .._domain.stores import Scope

AuditSink: TypeAlias = Callable[[AuditEntry], Awaitable[None] | None]
"""Receives each entry; awaited when it returns an awaitable, and a failure is fail-closed."""


@dataclass(frozen=True, slots=True, kw_only=True)
class AuditOptions:
    """The options of the audit wrappers.

    `clock` gives each entry's `at`: it is required, as no file of this package reads the time.
    `actor` starts or resumes the runs, deletes or prunes: build the wrapper per request. With
    `content="entry"` entries hold free-text reasons, which are content; by default none.
    """

    sink: AuditSink
    clock: Clock
    actor: str | None = None
    tenant: str | None = None
    content: Literal["none", "entry"] = "none"


def audit_failed(cause: BaseException) -> LugosError:
    """Return `audit_failed`, whose `__cause__` is the sink's error."""
    error = LugosError("audit_failed", f"the audit sink refused an entry: {cause}")
    error.__cause__ = cause
    return error


async def send(options: AuditOptions, fields: AuditFields, scope: Scope | None = None) -> None:
    """Give the sink `fields` with the time, the wrapper's actor and the tenant, and await it.

    The tenant is that of `scope`, by default the wrapper's; an absent tenant names none. A sink
    failure raises `audit_failed`.
    """
    tenant = options.tenant if scope is None else scope.get("tenant")
    entry = entry_of(options.clock.now(), options.actor, tenant, fields)
    try:
        written = options.sink(entry)
        if inspect.isawaitable(written):
            await written
    except Exception as error:
        raise audit_failed(error) from error
