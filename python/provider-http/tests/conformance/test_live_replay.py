# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/conformance/live-replay.test.ts
"""The live smoke cases, replayed offline from the cassettes they recorded.

The cassettes are under `test/cassettes/live/<case>/`. Each test sends the exact request the live
case sent, so `record_replay` matches it, and asserts what the real API returned. The project id
in the base URL is a placeholder: the recorder redacts it from the cassette URLs. The
chat-json-schema-strict cassette is a raw request outside the adapter, kept as documentation only.
"""

import email
import email.policy
import json
import math
import struct

from lugos.core import (
    AbortController,
    Budget,
    EmbeddingRequest,
    FinishPart,
    FinishReason,
    JsonFormat,
    JsonValue,
    ModelRequest,
    ModelStreamPart,
    ReportedUsage,
    TextDeltaPart,
    TextPart,
    Tool,
    TranscriptionRequest,
    TranscriptionResponse,
    TranscriptionSegment,
    Usage,
    UserMessage,
    define_agent,
)
from lugos.provider_http import HttpProvider, http_provider
from lugos.testing import OfflineAsyncTestCase, fixed_clock, record_replay, sequential_ids

from ..support.cassettes import CASSETTES, Recording, collect, text_of
from ..support.fixtures import Recorder, read_fixture

BASE_URL = "https://api.scaleway.ai/00000000-0000-4000-8000-000000000000/v1"
CHAT_MODEL = "mistral-small-3.2-24b-instruct-2506"
EMBEDDING_MODEL = "qwen3-embedding-8b"
TRANSCRIPTION_MODEL = "whisper-large-v3"


def replay_case(name: str) -> tuple[HttpProvider, Recording]:
    """Return a provider over the live cassettes of one case, and its recording transport."""
    transport = Recording(record_replay(CASSETTES / "live" / name, "replay"))
    provider = http_provider(
        name="scaleway", base_url=BASE_URL, api_key=lambda _signal: "test", transport=transport
    )
    return provider, transport


def tone_wav(seconds: int = 1, rate: int = 16_000, frequency: int = 440) -> bytes:
    """Return one second of a 440 Hz tone, byte for byte the audio the live case sent."""
    samples = seconds * rate
    header = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        36 + samples * 2,
        b"WAVE",
        b"fmt ",
        16,
        1,
        1,
        rate,
        rate * 2,
        2,
        16,
        b"data",
        samples * 2,
    )
    # `Math.round`: halves round up.
    values = (
        math.floor(math.sin(2 * math.pi * frequency * index / rate) * 0.3 * 32_767 + 0.5)
        for index in range(samples)
    )
    return header + b"".join(struct.pack("<h", value) for value in values)


CITY_SCHEMA: dict[str, JsonValue] = {
    "type": "object",
    "properties": {"city": {"type": "string"}, "country": {"type": "string"}},
    "required": ["city", "country"],
    "additionalProperties": False,
}


async def stream_city() -> tuple[list[ModelStreamPart], Recording]:
    """Stream the json-schema case's request, exactly as the live case sent it."""
    provider, transport = replay_case("chat-json-schema")
    request = ModelRequest(
        messages=(
            UserMessage(content=(TextPart(text="Name the capital of France and its country."),)),
        ),
        response_format=JsonFormat(schema=CITY_SCHEMA),
        max_output_tokens=100,
        temperature=0,
    )
    parts = await collect(provider.chat(CHAT_MODEL).stream(request, AbortController().signal))
    return parts, transport


class LiveReplayTest(OfflineAsyncTestCase):
    """live cassettes, replayed offline."""

    async def test_chat_tool(self) -> None:
        """given the live chat-tool cassettes, when the agent runs, then it calls get_weather with
        the recorded input, ends with the recorded answer and sums the usage of both model calls
        """
        provider, transport = replay_case("chat-tool")
        inputs: list[JsonValue] = []

        def execute(input: JsonValue, _ctx: object) -> JsonValue:
            inputs.append(input)
            return {"condition": "light rain", "temperatureC": 9}

        get_weather = Tool[JsonValue](
            name="get_weather",
            description="The current weather in a city. The only source of weather data.",
            input_schema={
                "type": "object",
                "properties": {"city": {"type": "string"}},
                "required": ["city"],
            },
            effect="read",
            execute=execute,
        )
        header, expected = read_fixture("live-replay/chat-tool.jsonl")
        setup = header["setup"]
        assert isinstance(setup, dict)
        clock, ids = setup["clock"], setup["ids"]
        assert isinstance(clock, dict) and isinstance(ids, dict)
        start, step, prefix = clock["start"], clock["step"], ids["prefix"]
        assert isinstance(start, int) and isinstance(step, int) and isinstance(prefix, str)
        agent = define_agent(
            name="live-smoke",
            instructions="You have no weather knowledge of your own: always call get_weather "
            "before answering. Answer in one short sentence.",
            model=provider.chat(CHAT_MODEL),
            tools=[get_weather],
            budget=Budget(max_steps=3, max_output_tokens=200),
            clock=fixed_clock(start, step),
            ids=sequential_ids(prefix),
        )
        self.assertEqual((start, prefix), (1795996800000, "live-"))

        recorder = Recorder()
        run = agent.run("What is the weather in Paris right now?", signal=AbortController().signal)
        result = await recorder.record(run)
        self.assertEqual(recorder.canonical(), expected)  # FR-LANG9: the event fixture

        self.assertEqual(len(transport.sent), 2)
        self.assertIsNone(result.error)
        self.assertEqual(result.stop_reason, "end")
        # The arguments arrived in two fragments, `{"city": "Paris"` then `}`.
        self.assertEqual(inputs, [{"city": "Paris"}])
        results = [line for line in recorder.lines if isinstance(line, dict)]
        self.assertEqual(sum(line.get("type") == "tool.result" for line in results), 1)
        self.assertEqual(
            result.output, "The weather in Paris is light rain with a temperature of 9°C."
        )
        # Each model call reported usage in a final chunk with no choices: 105 + 146 and 12 + 16.
        self.assertEqual(result.usage, Usage(input_tokens=251, output_tokens=28))

    async def test_json_schema_usage(self) -> None:
        """FR-P1: given the live chat-json-schema cassette, with usage in a final chunk, when it is
        streamed, then text deltas, the last reported usage and the mapped finish reason come out
        """
        parts, _ = await stream_city()

        self.assertGreater(sum(isinstance(part, TextDeltaPart) for part in parts), 1)
        self.assertEqual(
            parts[-1],
            FinishPart(
                finish_reason=FinishReason(unified="stop", raw="stop"),
                usage=ReportedUsage(input_tokens=12, output_tokens=15),
            ),
        )

    async def test_json_schema_body(self) -> None:
        """FR-P3: given responseFormat json and the live chat-json-schema cassette, when the request
        is sent, then its body contains response_format { type: 'json_schema', … } and
        stream_options.include_usage, and the reply is JSON with the required keys
        """
        parts, transport = await stream_city()

        [sent] = transport.sent
        assert isinstance(sent.body, dict)
        self.assertEqual(
            sent.body["response_format"],
            {"type": "json_schema", "json_schema": {"name": "output", "schema": CITY_SCHEMA}},
        )
        self.assertEqual(
            (sent.body["stream"], sent.body["stream_options"]), (True, {"include_usage": True})
        )
        self.assertEqual(json.loads(text_of(parts)), {"city": "Paris", "country": "France"})

    async def test_embeddings(self) -> None:
        """FR-P7: given the live embeddings cassette, when embed runs, then two vectors of 4,096
        dimensions come out in input order
        """
        provider, transport = replay_case("embeddings")
        response = await provider.embedding(EMBEDDING_MODEL).embed(
            EmbeddingRequest(values=("The cat sleeps on the sofa.", "Le chat dort sur le canapé.")),
            AbortController().signal,
        )

        self.assertEqual(len(transport.sent), 1)
        self.assertEqual([len(vector) for vector in response.embeddings], [4096, 4096])
        self.assertTrue(
            all(math.isfinite(value) for vector in response.embeddings for value in vector)
        )
        self.assertEqual(response.usage, ReportedUsage(input_tokens=18))

        # Input order: the vector at position i is the one the API returned with `index: i`.
        [path] = (CASSETTES / "live" / "embeddings").glob("001-*.json")
        cassette = json.loads(path.read_text("utf-8"))
        data = json.loads(cassette["response"]["body"])["data"]
        by_index = {entry["index"]: tuple(entry["embedding"]) for entry in data}
        self.assertEqual(len(data), 2)
        self.assertEqual(list(response.embeddings), [by_index[0], by_index[1]])

    async def test_transcription(self) -> None:
        """FR-P8: given the live transcription cassette, when transcribe runs, then a multipart body
        with file and model is sent, and the text, the language and the returned segments come out
        """
        provider, transport = replay_case("transcription")
        response = await provider.transcription(TRANSCRIPTION_MODEL).transcribe(
            TranscriptionRequest(audio=tone_wav(), media_type="audio/wav"),
            AbortController().signal,
        )

        [sent] = transport.sent
        content_type = sent.headers.get("content-type", "")
        self.assertRegex(content_type, r"^multipart/form-data; ?boundary=")
        message = email.message_from_bytes(
            f"Content-Type: {content_type}\r\n\r\n".encode() + sent.raw, policy=email.policy.HTTP
        )
        fields = {
            part.get_param("name", header="content-disposition"): part
            for part in message.iter_parts()
        }
        self.assertEqual(fields["model"].get_content().strip(), TRANSCRIPTION_MODEL)
        self.assertEqual(fields["response_format"].get_content().strip(), "verbose_json")
        self.assertIsNotNone(fields["file"].get_filename())
        self.assertEqual(
            response,
            TranscriptionResponse(
                text=".",
                language="en",
                segments=(TranscriptionSegment(start=0, end=1, text="."),),
            ),
        )
