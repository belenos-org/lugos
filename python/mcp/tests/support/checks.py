# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The asserted checks of the seven MCP scenarios, on the requests a client sent.

Ported from the reference's tests (`packages/mcp/test/conformance/*.test.ts`) as the fixture
generator evaluates them on recorded exchanges (`scripts/conformance/wave4/mcp.ts`, `verdictsOf`):
each check of a scenario's fixture needs a verdict, `True` when it holds or the reason it fails.
"""

import base64
import json
import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from urllib.parse import urlsplit

from lugos.core import JsonValue

Verdict = Callable[[], "bool | str"]

VERSION = "2026-07-28"
META_VERSION = "io.modelcontextprotocol/protocolVersion"
META_INFO = "io.modelcontextprotocol/clientInfo"
META_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities"
CANARY_PATH = "/canary/profile-schema.json"


@dataclass(frozen=True, slots=True)
class Sent:
    """One request as the checks read it, with the answer it got."""

    method: str
    path: str
    headers: dict[str, str]
    body: JsonValue
    params: dict[str, JsonValue]
    answer: JsonValue

    @property
    def rpc_method(self) -> str | None:
        """The JSON-RPC method, if any."""
        method = self.body.get("method") if isinstance(self.body, dict) else None
        return method if isinstance(method, str) else None

    @property
    def rpc_id(self) -> JsonValue:
        """The JSON-RPC id, if any."""
        return self.body.get("id") if isinstance(self.body, dict) else None

    @property
    def meta(self) -> dict[str, JsonValue]:
        """The request's `params._meta`."""
        meta = self.params.get("_meta")
        return meta if isinstance(meta, dict) else {}

    @property
    def name(self) -> str | None:
        """The `params.name` of a tool call."""
        name = self.params.get("name")
        return name if isinstance(name, str) else None

    @property
    def arguments(self) -> dict[str, JsonValue]:
        """The `params.arguments` of a tool call."""
        arguments = self.params.get("arguments")
        return arguments if isinstance(arguments, dict) else {}


def answer_of(body: str) -> JsonValue:
    """Return the JSON-RPC answer in a response body: JSON, or the `data:` lines of SSE."""
    text = body
    if not body.lstrip().startswith("{"):
        lines = [line[5:].strip() for line in body.split("\n") if line.startswith("data:")]
        text = "\n".join(lines)
    try:
        return None if text == "" else json.loads(text)
    except ValueError:
        return None


def sent_of(request: JsonValue, response: JsonValue) -> Sent:
    """Read one exchange: a request in the fixtures' form and its recorded answer, or None."""
    assert isinstance(request, dict)
    headers = request["headers"]
    assert isinstance(headers, list)
    pairs: dict[str, str] = {}
    for pair in headers:
        assert isinstance(pair, list)
        pairs[str(pair[0])] = str(pair[1])
    text = request["body"]
    body: JsonValue = None if text is None else json.loads(str(text))
    params = body.get("params") if isinstance(body, dict) else None
    answer = response.get("body") if isinstance(response, dict) else None
    return Sent(
        method=str(request["method"]),
        path=urlsplit(str(request["url"])).path,
        headers=pairs,
        body=body,
        params=params if isinstance(params, dict) else {},
        answer=answer_of(answer) if isinstance(answer, str) else None,
    )


def failed_checks(checks: JsonValue, verdicts: Mapping[str, Verdict]) -> list[str]:
    """Return the checks of a fixture that fail, and each verdict the fixture does not list."""
    assert isinstance(checks, list)
    named: list[tuple[str, str]] = []
    for check in checks:
        assert isinstance(check, dict)
        named.append((str(check["id"]), str(check["name"])))
    failed: list[str] = []
    for check_id, name in named:
        verdict = verdicts.get(name)
        outcome: bool | str = "no assertion" if verdict is None else verdict()
        if outcome is not True:
            failed.append(f"{check_id} {name}: {outcome}")
    names = {name for _, name in named}
    failed.extend(
        f"{name}: not an asserted check of the fixture" for name in verdicts if name not in names
    )
    return failed


def every(requests: Sequence[Sent], holds: Callable[[Sent], "bool | str"]) -> Verdict:
    """Return true when every request satisfies `holds`, else the first failure, described."""

    def verdict() -> bool | str:
        if not requests:
            return "no request was sent"
        for sent in requests:
            outcome = holds(sent)
            if outcome is not True:
                return f"{sent.rpc_method or '(no method)'}: {outcome}"
        return True

    return verdict


def _schema_valid(sent: Sent) -> bool | str:
    """Return whether a body is a JSON-RPC 2.0 client message, as the schema check reads it."""
    body = sent.body
    if not isinstance(body, dict):
        return f"{sent.method} {sent.path}: no JSON body"
    valid = body.get("jsonrpc") == "2.0" and isinstance(body.get("method"), str)
    if "id" in body:
        valid = valid and isinstance(body["id"], (str, int)) and not isinstance(body["id"], bool)
    params = body.get("params", {})
    return (valid and isinstance(params, dict)) or f"invalid message {json.dumps(body)}"


def _capability(requests: Sequence[Sent], key: str) -> Verdict:
    def holds(sent: Sent) -> bool | str:
        capabilities = sent.meta.get(META_CAPABILITIES)
        if not isinstance(capabilities, dict) or key not in capabilities:
            return True
        declared = capabilities[key]
        return isinstance(declared, dict) or f"{key} capability is {json.dumps(declared)}"

    return every(requests, holds)


MIRRORED: tuple[tuple[str, str, str], ...] = (
    ("Region", "region", "string"),
    ("Priority", "priority", "integer"),
    ("Verbose", "verbose", "boolean"),
    ("Debug", "debug", "boolean"),
    ("EmptyVal", "empty_val", "string"),
    ("Method", "method_val", "string"),
    ("NonAscii", "non_ascii_val", "string"),
    ("Whitespace", "whitespace_val", "string"),
    ("LeadingSpace", "leading_space_val", "string"),
    ("TrailingSpace", "trailing_space_val", "string"),
    ("InternalSpace", "internal_space_val", "string"),
    ("ControlChar", "control_char_val", "string"),
    ("CrLf", "crlf_val", "string"),
    ("Tab", "tab_val", "string"),
)

_BASE64 = re.compile(r"^=\?base64\?(.*)\?=$", re.DOTALL)


def _needs_base64(value: str) -> bool:
    """Return the scenario's `Ns`: a string value that must travel Base64-encoded."""
    return any(not 32 <= ord(char) <= 126 for char in value) or value != value.strip()


def param_header_problem(raw: str | None, value: JsonValue, kind: str) -> str | None:
    """Return the scenario's `checkParamHeader`: why the header does not carry the value."""
    if value is None:
        return None
    if raw is None:
        return "missing header for an x-mcp-header parameter"
    expected = ("true" if value else "false") if kind == "boolean" else str(value)
    match = _BASE64.match(raw)
    if _needs_base64(expected) and match is None:
        return f"value '{expected}' requires Base64 encoding but was sent plain: '{raw}'"
    decoded = raw if match is None else base64.b64decode(match.group(1)).decode()
    if kind in ("integer", "number"):
        try:
            equal = float(decoded) == float(expected)
        except ValueError:
            return f"non-numeric value in number comparison: header='{decoded}', body='{expected}'"
        return None if equal else f"numeric header value {decoded} does not match {expected}"
    return None if decoded == expected else f"header '{decoded}' (raw '{raw}') is not '{expected}'"


def _on_call(requests: Sequence[Sent], name: str, holds: Callable[[Sent], "bool | str"]) -> Verdict:
    def verdict() -> bool | str:
        calls = [s for s in requests if s.rpc_method == "tools/call" and s.name == name]
        return holds(calls[0]) if len(calls) == 1 else f"{len(calls)} calls of {name}"

    return verdict


def _absent(requests: Sequence[Sent], tool: str, header: str) -> Verdict:
    def holds(call: Sent) -> bool | str:
        value = call.headers.get(header)
        return value is None or f"unexpected {header}: '{value}'"

    return _on_call(requests, tool, holds)


def _mirrored(requests: Sequence[Sent], header: str, key: str, kind: str) -> Verdict:
    def holds(call: Sent) -> bool | str:
        raw = call.headers.get(f"mcp-param-{header.lower()}")
        return param_header_problem(raw, call.arguments.get(key), kind) or True

    return _on_call(requests, "test_custom_headers", holds)


INVALID_HEADER_TOOLS = (
    "invalid_empty_header",
    "invalid_object_header",
    "invalid_array_header",
    "invalid_null_header",
    "invalid_number_header",
    "invalid_duplicate_same_case",
    "invalid_duplicate_diff_case",
    "invalid_space_in_name",
    "invalid_colon_in_name",
    "invalid_non_ascii_name",
    "invalid_control_char_name",
)


def verdicts_of(name: str, sent: Sequence[Sent]) -> dict[str, Verdict]:
    """Return the verdicts of each asserted check of the scenario `name`, on the requests `sent`."""
    posts = [each for each in sent if each.method == "POST"]

    def calls(method: str) -> list[Sent]:
        return [each for each in sent if each.rpc_method == method]

    if name == "tools_call":
        added = next((s for s in calls("tools/call") if s.name == "add_numbers"), None)
        return {
            "ToolAddNumbers": lambda: (
                "Tool was not called by client"
                if added is None
                else all(type(added.arguments.get(k)) in (int, float) for k in "ab")
                or f"arguments {json.dumps(added.arguments)}"
            ),
            "WireSchemaValid": every(sent, _schema_valid),
        }
    if name == "request-metadata":
        retries = posts[1:]

        def version_matches(each: Sent) -> bool | str:
            header, meta = each.headers.get("mcp-protocol-version"), each.meta.get(META_VERSION)
            if header is None or meta is None:
                return "header or _meta version missing"
            return header == meta or f"header {header}, _meta {meta}"

        def retried(each: Sent) -> bool | str:
            header, meta = each.headers.get("mcp-protocol-version"), each.meta.get(META_VERSION)
            return (header == VERSION and meta == VERSION) or f"retried with {header} and {meta}"

        return {
            "ClientSendsVersionHeader": every(
                posts,
                lambda s: "mcp-protocol-version" in s.headers or "no MCP-Protocol-Version header",
            ),
            "ClientPopulatesMeta": every(
                posts,
                lambda s: (
                    (bool(s.meta.get(META_VERSION)) and bool(s.meta.get(META_CAPABILITIES)))
                    or f"_meta {json.dumps(s.meta)}"
                ),
            ),
            "ClientSendsClientInfo": every(
                posts, lambda s: bool(s.meta.get(META_INFO)) or f"_meta {json.dumps(s.meta)}"
            ),
            "ClientVersionHeaderMatchesMeta": every(posts, version_matches),
            "ClientDeclaresRootsCapability": _capability(posts, "roots"),
            "ClientDeclaresSamplingCapability": _capability(posts, "sampling"),
            "ClientDeclaresElicitationCapability": _capability(posts, "elicitation"),
            "ClientRetrySupportedVersion": lambda: (
                "no tools/call after the rejected request"
                if not any(s.rpc_method == "tools/call" for s in retries)
                else every(retries, retried)()
            ),
        }
    if name == "sep-2322-client-request-state":
        return _request_state_verdicts(sent)
    if name == "http-standard-headers":

        def method_header(method: str) -> Verdict:
            def verdict() -> bool | str:
                listed = calls(method)
                if not listed:
                    return f"no {method} request"
                wrong = [s for s in listed if s.headers.get("mcp-method") != method]
                return not wrong or f"Mcp-Method '{wrong[0].headers.get('mcp-method')}'"

            return verdict

        def names() -> bool | str:
            pairs = [(s.headers.get("mcp-name"), s.name) for s in calls("tools/call")]
            return (len(pairs) == 2 and all(h == b for h, b in pairs)) or f"Mcp-Name {pairs}"

        return {
            "ClientMcpMethodHeader_tools_list": method_header("tools/list"),
            "ClientMcpMethodHeader_tools_call": method_header("tools/call"),
            "ClientMcpNameHeader_tools_call": names,
        }
    if name == "http-custom-headers":
        verdicts: dict[str, Verdict] = {
            "ClientSupportsCustomHeaders": _on_call(
                sent,
                "test_custom_headers",
                lambda call: (
                    any(h.startswith("mcp-param-") for h in call.headers) or "no Mcp-Param-* header"
                ),
            )
        }
        for header, key, kind in MIRRORED:
            verdicts[f"ClientCustomHeader_{header}"] = _mirrored(sent, header, key, kind)
        verdicts["ClientCustomHeaderNoMirrorNumber"] = _absent(
            sent, "test_custom_headers", "mcp-param-floatval"
        )
        verdicts["ClientCustomHeaderNoMirrorUnannotated"] = _absent(
            sent, "test_custom_headers", "mcp-param-query"
        )
        verdicts["ClientCustomHeaderOmitNull"] = _absent(
            sent, "test_custom_headers_null", "mcp-param-verbose"
        )
        return verdicts
    if name == "http-invalid-tool-headers":
        called = {s.name for s in calls("tools/call")}
        invalid: dict[str, Verdict] = {
            "ClientInvalidToolHeadersToolsList": lambda: (
                bool(calls("tools/list")) or "Client did not send a tools/list request."
            ),
            "ClientKeepsValidTool": lambda: (
                "valid_tool" in called or "Client did not call 'valid_tool'."
            ),
        }
        for tool in INVALID_HEADER_TOOLS:
            invalid[f"ClientRejectsInvalidTool_{tool}"] = lambda tool=tool: (
                tool not in called or f"Client called '{tool}'"
            )
        return invalid
    if name == "json-schema-ref-no-deref":
        canary = [s for s in sent if s.path == CANARY_PATH]
        return {
            "NoNetworkRefDereference": lambda: (
                "Client did not call tools/list"
                if not calls("tools/list")
                else not canary or f"Canary URL {CANARY_PATH} was fetched {len(canary)} time(s)"
            )
        }
    return {}


def _request_state_verdicts(sent: Sequence[Sent]) -> dict[str, Verdict]:
    """Return the checks the sep-2322 mock records, read from the exchanges."""

    def calls_of(name: str) -> list[Sent]:
        return [s for s in sent if s.rpc_method == "tools/call" and s.name == name]

    echo, no_state = calls_of("test_mrtr_echo_state"), calls_of("test_mrtr_no_state")
    unrelated, no_result = calls_of("test_mrtr_unrelated"), calls_of("test_mrtr_no_result_type")

    def retry_of(calls: list[Sent]) -> Sent | None:
        return next((s for s in calls if "inputResponses" in s.params), None)

    def first_of(calls: list[Sent]) -> Sent | None:
        return next((s for s in calls if "inputResponses" not in s.params), None)

    def state_sent(first: Sent | None) -> JsonValue:
        answer = first.answer if first is not None else None
        result = answer.get("result") if isinstance(answer, dict) else None
        return result.get("requestState") if isinstance(result, dict) else None

    def echoed() -> bool | str:
        retry = retry_of(echo)
        if retry is None:
            return "Tool was not called by client or MRTR flow not completed"
        if "requestState" not in retry.params:
            return "Client did not include requestState in retry"
        return retry.params["requestState"] == state_sent(first_of(echo)) or "not echoed exactly"

    def id_different() -> bool | str:
        retry, first = retry_of(echo), first_of(echo)
        if retry is None or first is None:
            return "MRTR flow not completed"
        return retry.rpc_id != first.rpc_id or f"JSON-RPC id is the same on retry ({retry.rpc_id})"

    def no_state_omitted() -> bool | str:
        retry = retry_of(no_state)
        if retry is None:
            return "Tool was not called by client or MRTR flow not completed"
        return "requestState" not in retry.params or "Client included requestState"

    def isolation() -> bool | str:
        if not unrelated:
            return "Tool was not called by client"
        clean = all(
            "inputResponses" not in s.params and "requestState" not in s.params for s in unrelated
        )
        return clean or "Unrelated tool call included inputResponses or requestState"

    def complete() -> bool | str:
        if not no_result:
            return "Tool was not called by client"
        return (len(no_result) == 1 and retry_of(no_result) is None) or "Client retried"

    return {
        "MRTRClientRequestStateEchoed": echoed,
        "MRTRClientJsonRpcIdDifferent": id_different,
        "MRTRClientNoStateOmitted": no_state_omitted,
        "MRTRClientParallelIsolation": isolation,
        "DefaultResultTypeComplete": complete,
    }
