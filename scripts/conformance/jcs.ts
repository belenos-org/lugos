// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The cases of `conformance/fixtures/jcs.json` (ADR 0018, section 3; FR-LANG3). Each `canonical`
// text is written by hand from RFC 8785 (its examples of sections 3.2.2.3 and 3.2.3) and from
// ECMAScript's Number::toString, never computed by a canonicalizer, so that the fixture judges
// every canonicalizer, the reference's included. `input` is JSON text whose key order, spacing
// and number spelling the canonical text normalises.

export type JcsCase = { readonly name: string; readonly input: string; readonly canonical: string }

export const JCS_CASES: readonly JcsCase[] = [
  {
    name: 'RFC 8785 section 3.2.2.3: numbers, a string with escapes, literals',
    input:
      '{\n  "numbers": [333333333.33333329, 1E30, 4.50, 2e-3, 0.000000000000000000000000001],\n  "string": "\\u20ac$\\u000F\\u000aA\'\\u0042\\u0022\\u005c\\\\\\"\\/",\n  "literals": [null, true, false]\n}',
    canonical:
      '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"\u20ac$\\u000f\\nA\'B\\"\\\\\\\\\\"/"}',
  },
  {
    name: 'RFC 8785 section 3.2.3: keys sorted by UTF-16 code units',
    input:
      '{\n  "\\u20ac": "Euro Sign",\n  "\\r": "Carriage Return",\n  "\\ufb33": "Hebrew Letter Dalet With Dagesh",\n  "1": "One",\n  "\\ud83d\\ude00": "Emoji: Grinning Face",\n  "\\u0080": "Control",\n  "\\u00f6": "Latin Small Letter O With Diaeresis"\n}',
    canonical:
      '{"\\r":"Carriage Return","1":"One","\u0080":"Control","\u00f6":"Latin Small Letter O With Diaeresis","\u20ac":"Euro Sign","\ud83d\ude00":"Emoji: Grinning Face","\ufb33":"Hebrew Letter Dalet With Dagesh"}',
  },
  { name: '1e20 is written in full', input: '1e20', canonical: '100000000000000000000' },
  { name: '1e21 is written with an exponent', input: '1e21', canonical: '1e+21' },
  { name: '1e-7 is written with an exponent', input: '1e-7', canonical: '1e-7' },
  { name: '1e-6 is written in full', input: '0.000001', canonical: '0.000001' },
  { name: '-0 is written 0', input: '-0', canonical: '0' },
  {
    name: '0.1 + 0.2 keeps its shortest round-trip digits',
    input: '0.30000000000000004',
    canonical: '0.30000000000000004',
  },
  { name: '100.0 is written as an integer', input: '100.0', canonical: '100' },
  { name: '2^53 is written in full', input: '9007199254740992', canonical: '9007199254740992' },
  { name: 'the smallest subnormal', input: '5e-324', canonical: '5e-324' },
  {
    name: 'the largest finite double',
    input: '1.7976931348623157e308',
    canonical: '1.7976931348623157e+308',
  },
  {
    name: 'U+2028 and U+2029 stay unescaped',
    input: '"a\\u2028b\\u2029c"',
    canonical: '"a\u2028b\u2029c"',
  },
  {
    name: 'control characters use the short escapes or \\u00xx in lower case',
    input: '"\\u0008\\u0009\\u000a\\u000c\\u000d\\u001f\\u007f"',
    canonical: '"\\b\\t\\n\\f\\r\\u001f\u007f"',
  },
  {
    name: 'keys out of order are sorted, at every depth; arrays keep their order',
    input: '{ "b": [ { "z": 1, "y": 2 }, 3 ], "a": { "d": null, "c": "x" } }',
    canonical: '{"a":{"c":"x","d":null},"b":[{"y":2,"z":1},3]}',
  },
  {
    name: 'a key outside the Basic Multilingual Plane sorts by its surrogates, before U+E000',
    input: '{ "\\uff61": 1, "\\ue000": 3, "\\ud83d\\ude00": 2 }',
    canonical: '{"\ud83d\ude00":2,"\ue000":3,"\uff61":1}',
  },
  {
    name: 'integer-like keys sort as strings, not as numbers',
    input: '{ "a": 3, "9": 2, "10": 1 }',
    canonical: '{"10":1,"9":2,"a":3}',
  },
  { name: 'empty containers', input: '{ "a": [], "b": {} }', canonical: '{"a":[],"b":{}}' },
  {
    name: 'integers and negative numbers',
    input: '[0, -1, 42, -1.5, 1.0e2]',
    canonical: '[0,-1,42,-1.5,100]',
  },
]
