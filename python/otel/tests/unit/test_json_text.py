# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""A JSON output recorded as message content is the reference's `JSON.stringify` text.

The reference writes `JSON.stringify(content)` as the text part
(`packages/otel/src/domain/spans.ts`). The expected text was written by `JSON.stringify` in the
reference's runtime (Bun), not by the code under test. The test folds events through the domain's
`spans`, as `test_fold.py` does.
"""

from lugos.core import JsonValue, RunFinished, RunStarted
from lugos.otel._domain.spans import EndOp, spans, trace_state
from lugos.testing import OfflineTestCase

OUTPUT: JsonValue = {
    "z": 1,
    "10": 1e16,
    "2": 1e-7,
    "i": 2**60,
    "n": 1.0,
    "s": "x\udc00",
    "l": [1.5, 1e300, None, float("nan")],
}
STRINGIFIED = (
    '{"2":1e-7,"10":10000000000000000,"z":1,"i":1152921504606847000,"n":1,"s":"x\\udc00",'
    '"l":[1.5,1e+300,null,null]}'
)


class JsonTextTest(OfflineTestCase):
    """The text of a recorded JSON output."""

    def test_output_text(self) -> None:
        """FR-LANG31: given a run whose JSON output holds array-index keys, integral and large
        floats, an exponent, an integer past 2**53, a lone surrogate and NaN, when it finishes with
        content recorded on spans, then the output message's text is the output's JSON.stringify
        text
        """
        state = trace_state(content="span")
        state, _ = spans(state, RunStarted(run_id="run-1", agent="reader", model="p:m"), 1000)
        _, ops = spans(state, RunFinished(stop_reason="end", output=OUTPUT), 1001)
        [end] = [op for op in ops if isinstance(op, EndOp) and op.key == "agent"]
        messages = end.attributes["gen_ai.output.messages"]
        self.assertEqual(
            messages, [{"role": "assistant", "parts": [{"type": "text", "content": STRINGIFIED}]}]
        )
