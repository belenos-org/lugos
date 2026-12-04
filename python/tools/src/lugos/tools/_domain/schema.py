# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A tool's input schema: the JSON Schema the model sees and the validator the core runs."""

from dataclasses import dataclass
from typing import Generic, TypeVar

from lugos.core import JsonSchema, Validator

_Input = TypeVar("_Input", covariant=True)


@dataclass(frozen=True, slots=True, kw_only=True)
class ToolInputSchema(Generic[_Input]):
    """A tool's input: the JSON Schema the model sees, given as is, and the validator of its input.

    `validate` gets the parsed input and gives `execute` its value, of type `_Input`.
    """

    schema: JsonSchema
    validate: Validator[_Input]
