# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The otel fixtures (ADR 0018, section 13; FR-LANG30, FR-LANG31, FR-LANG33).

Each file of `conformance/fixtures/otel/` holds a run and its trace options as data (`setup`),
then the span tree, the instruments and the measurements the reference recorded through a
hand-written tracer and meter. The run is rebuilt from `setup`, traced through the recording
tracer and meter of `tests/support/recording.py`, and its records compared as canonical JSON.
"""

import json
import tomllib
from collections.abc import Callable, Mapping
from pathlib import Path

from lugos.core import JsonValue
from lugos.otel import Prompt, traced_agent
from lugos.testing import OfflineAsyncTestCase, canonical, fixed_clock

from ..support.recording import RecordingMeter, RecordingTracer, collect, span_json
from ..support.runs import agent_of, as_int, as_object, as_str

OTEL = Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "otel"
LOCKS = Path(__file__).resolve().parents[3]


def _attributes(value: JsonValue) -> Mapping[str, str | int | float | bool]:
    attributes: dict[str, str | int | float | bool] = {}
    for key, each in as_object(value).items():
        if not isinstance(each, (str, int, float, bool)):
            raise AssertionError(f"expected an attribute value, got {each!r}")
        attributes[key] = each
    return attributes


def _constant(
    attributes: Mapping[str, str | int | float | bool],
) -> Callable[[Mapping[str, object]], Mapping[str, str | int | float | bool]]:
    return lambda _options: attributes


def closure(lock: str, name: str) -> set[str]:
    """Return the packages `name` needs at run time in a uv.lock, itself included."""
    packages: JsonValue = tomllib.loads(lock)["package"]
    assert isinstance(packages, list)
    needs: dict[str, list[str]] = {}
    for package in map(as_object, packages):
        listed = package.get("dependencies", [])
        assert isinstance(listed, list)
        needs[as_str(package["name"])] = [as_str(as_object(each)["name"]) for each in listed]
    found: set[str] = set()
    left = [name]
    while left:
        current = left.pop()
        if current not in found:
            found.add(current)
            left += needs[current] if current in needs else []
    return found


class OtelFixturesTest(OfflineAsyncTestCase):
    """Every otel fixture is reproduced through the structural tracer and meter."""

    async def test_fixtures(self) -> None:
        """FR-LANG33: given each otel fixture's run and trace options, when the run is traced
        through a hand-written recording tracer and meter, then the span trees (parent links,
        times, attributes and statuses), the instruments and the measurements equal the fixture
        """
        names = sorted(path.name for path in OTEL.iterdir())
        self.assertEqual(
            names, ["model-stream-cut.json", "tool-error-with-content.json", "tool-then-text.json"]
        )
        for name in names:
            with self.subTest(fixture=name):
                fixture = as_object(json.loads((OTEL / name).read_text("utf-8")))
                setup = as_object(json.loads(as_str(fixture["setup"])))
                run, options = as_object(setup["run"]), as_object(setup["trace"])
                clock = as_object(options["clock"])
                prompt = options.get("prompt")
                given = options.get("runAttributes")
                tracer, meter = RecordingTracer(), RecordingMeter()
                agent = traced_agent(
                    agent_of(run),
                    tracer=tracer,
                    clock=fixed_clock(as_int(clock["start"]), as_int(clock["step"])),
                    content="span" if options.get("content") == "span" else "none",
                    agent_id=None if "agentId" not in options else as_str(options["agentId"]),
                    prompt=None
                    if prompt is None
                    else Prompt(
                        name=as_str(as_object(prompt)["name"]),
                        version=as_str(as_object(prompt)["version"]),
                    ),
                    run_attributes=None if given is None else _constant(_attributes(given)),
                    meter=meter if options["meter"] is True else None,
                )
                await collect(agent.run(as_str(run["input"])))

                spans = [span_json(span) for span in tracer.spans]
                self.assertEqual(canonical(spans), fixture["spans"])
                instruments: list[JsonValue] = [
                    {
                        "name": each.name,
                        "kind": each.kind,
                        "unit": each.unit,
                        "buckets": None if each.buckets is None else list(each.buckets),
                    }
                    for each in meter.created
                ]
                self.assertEqual(canonical(instruments), fixture["instruments"])
                measurements: list[JsonValue] = [
                    {"name": each.name, "value": each.value, "attributes": dict(each.attributes)}
                    for each in meter.measurements
                ]
                self.assertEqual(canonical(measurements), fixture["measurements"])

    def test_no_opentelemetry_package(self) -> None:
        """FR-LANG33: given python/uv.lock, when the closure of lugos-otel is read, then it holds no
        OpenTelemetry package: the tracer and meter are the caller's, through structural protocols.
        FastAPI brings opentelemetry-api to lugos-fastapi alone (ADR 0029, section 9)
        """
        lock = (LOCKS / "uv.lock").read_text("utf-8")
        self.assertEqual(closure(lock, "lugos-otel"), {"lugos-otel", "lugos-core"})
        planted = lock.replace(
            'name = "lugos-core"\nversion',
            'name = "lugos-core"\ndependencies = [{ name = "opentelemetry-api" }]\nversion',
        )
        self.assertIn("opentelemetry-api", closure(planted, "lugos-otel"))
