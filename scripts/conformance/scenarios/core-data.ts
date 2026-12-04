// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The data scenarios of the core's acceptance files (ADR 0018, section 4): each describes a whole
// run in the closed vocabulary of `events.schema.json`, which every implementation's data-driven
// runner reads. Each reproduces the scenario of the reference entry its title names.
import type { DataScenario } from '../events.ts'
import { CORE_SETTINGS, SCRIPTED, stub, textTurn, toolTurn } from './support.ts'

const acceptance = (file: string) => `packages/core/test/acceptance/${file}.test.ts`

export const CORE_DATA: readonly DataScenario[] = [
  {
    driver: 'data',
    source: acceptance('text-run'),
    case: 'streamed-text',
    title:
      'FR-C1: given an agent whose model streams text, when run is iterated, then events arrive as run.started, step.started, text.delta…, usage, run.finished { end } and result.output is the concatenated text',
    exact: true,
    setup: {
      agent: { name: 'greeter', instructions: 'Greet the user.', budget: { maxSteps: 1 } },
      model: { id: SCRIPTED, turns: [textTurn(['Hello', ', ', 'world'], 12, 3)] },
      tools: [],
      ...CORE_SETTINGS,
      input: 'Hi',
    },
  },
  {
    driver: 'data',
    source: acceptance('tool-loop'),
    case: 'parallel-ranked',
    title:
      'FR-T2: given one model reply returns 3 tool calls with maxParallelTools: 2, when the tools run, then at most 2 run at the same time and tool.result events follow call order, even when completion order differs',
    setup: {
      agent: { name: 'a', budget: { maxSteps: 2 }, maxParallelTools: 2 },
      model: {
        id: SCRIPTED,
        turns: [
          toolTurn([
            ['call-a', 'a', '{}'],
            ['call-b', 'b', '{}'],
            ['call-c', 'c', '{}'],
          ]),
          textTurn(['done']),
        ],
      },
      // a finishes last (after c), b first: completion order is b, c, a.
      tools: [
        { ...stub('a'), calls: { 'call-a': { value: 'a', rank: 3 } } },
        { ...stub('b'), calls: { 'call-b': { value: 'b', rank: 1 } } },
        { ...stub('c'), calls: { 'call-c': { value: 'c', rank: 2 } } },
      ],
      ...CORE_SETTINGS,
      input: 'Go',
    },
  },
  {
    driver: 'data',
    source: acceptance('interrupt-resume'),
    case: 'approved',
    title:
      'FR-I2: given the state is serialized to JSON, then resume runs with approved on a new agent instance, when the run resumes, then run.started has the original runId. From the approved tool call tool.result onward, the events equal those of a run approved without interruption (ids compared after normalisation)',
    setup: {
      agent: { name: 'mailer', budget: { maxSteps: 3 } },
      model: {
        id: SCRIPTED,
        turns: [
          toolTurn([
            ['c1', 'send', '{"to":"ops"}'],
            ['c2', 'look', '{}'],
          ]),
          textTurn(['Sent.']),
        ],
      },
      tools: [
        { ...stub('send', 'external'), needsApproval: true, calls: { c1: { value: 'send done' } } },
        { ...stub('look'), needsApproval: false, calls: { c2: { value: 'look done' } } },
      ],
      clock: { start: 0, step: 1 },
      ids: { prefix: 'run-' },
      input: 'Mail ops.',
      resume: { answers: { c1: { answer: 'approved' } } },
    },
  },
  {
    driver: 'data',
    source: acceptance('answers-and-tool-errors'),
    case: 'denied-with-reason',
    title:
      'FR-I5: given a denied answer with a reason, when the run resumes, then the tool result sent to the model contains that reason',
    exact: true,
    setup: {
      agent: { name: 'mailer', budget: { maxSteps: 3 } },
      model: {
        id: SCRIPTED,
        turns: [toolTurn([['c1', 'send', '{"to":"ops"}']]), textTurn(['Done.'])],
      },
      tools: [
        {
          name: 'send',
          description: 'Sends a mail.',
          inputSchema: { type: 'object', properties: { to: { type: 'string' } } },
          effect: 'external',
          needsApproval: true,
          calls: { c1: { value: 'sent to ops' } },
        },
      ],
      ...CORE_SETTINGS,
      input: 'Mail ops.',
      resume: { answers: { c1: { answer: 'denied', reason: 'Ops is on holiday.' } } },
    },
  },
  {
    driver: 'data',
    source: acceptance('budgets'),
    case: 'usage-summed',
    title:
      'FR-B4: given any model, when each model call ends, then a usage event carries its tokens and RunResult.usage is their sum',
    exact: true,
    setup: {
      agent: { name: 'a', budget: { maxSteps: 2 } },
      model: {
        id: SCRIPTED,
        turns: [toolTurn([['c1', 'look', '{}']]), textTurn(['ok'], 20, 7)],
      },
      tools: [
        {
          name: 'look',
          description: 'Looks.',
          inputSchema: { type: 'object' },
          effect: 'read',
          calls: { c1: { value: 'seen' } },
        },
      ],
      ...CORE_SETTINGS,
      input: 'Go',
    },
  },
  {
    driver: 'data',
    source: acceptance('configuration'),
    case: 'duplicate-tool-names',
    title:
      'FR-MD2: given defineAgent with two tools named publish, and with distinct names, when the agents are defined, then the first throws LugosConfigError naming publish and the second is defined',
    exact: true,
    setup: {
      agent: { name: 'a', budget: { maxSteps: 1 } },
      model: { id: SCRIPTED, turns: [] },
      tools: [
        { ...stub('publish', 'external'), calls: {} },
        { ...stub('look', 'external'), calls: {} },
        { ...stub('publish', 'external'), calls: {} },
      ],
      ...CORE_SETTINGS,
      input: 'Go',
    },
  },
  {
    driver: 'data',
    source: acceptance('incomplete-replies'),
    case: 'finish-length',
    title:
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the snapshot holds the template's source text
      'given a reply whose finish reason is ${reason}, when the stream ends, then the run ends with run.error model_incomplete naming the reason, the reply is charged and its tool call does not run',
    exact: true,
    setup: {
      agent: { name: 'cut', budget: { maxSteps: 3 } },
      model: {
        id: SCRIPTED,
        turns: [
          [
            { type: 'text-delta', delta: 'Partial' },
            { type: 'tool-call', callId: 'c1', name: 'lookup', input: '{}' },
            {
              type: 'finish',
              finishReason: { unified: 'length' },
              usage: { inputTokens: 7, outputTokens: 3 },
            },
          ],
        ],
      },
      tools: [
        {
          name: 'lookup',
          description: 'Looks something up.',
          inputSchema: { type: 'object' },
          effect: 'read',
          calls: { c1: { value: 'found' } },
        },
      ],
      ...CORE_SETTINGS,
      input: 'go',
    },
  },
  {
    driver: 'data',
    source: acceptance('long-run'),
    case: 'max-steps',
    // The reference runs 10,000 steps; the fixture runs 25, which exercises the same loop.
    title:
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the snapshot holds the template's source text
      'given a model that calls a tool at every step, when the run lasts ${steps} steps, then it ends with max_steps and exactly one terminal event',
    exact: true,
    setup: {
      agent: { name: 'long', budget: { maxSteps: 25 } },
      model: {
        id: 'test:looping',
        turns: Array.from({ length: 25 }, () => toolTurn([['c', 'noop', '{}']])),
      },
      tools: [
        {
          name: 'noop',
          description: 'Does nothing.',
          inputSchema: { type: 'object' },
          effect: 'read',
          calls: { c: { value: null } },
        },
      ],
      ...CORE_SETTINGS,
      input: 'go',
    },
  },
  {
    driver: 'data',
    source: acceptance('usage-details'),
    case: 'cached-input-summed',
    title:
      'FR-RES1: given two usages with detail counts, two without, and a run whose two model calls report cachedInputTokens 4 and none, when addUsage sums them and the run ends, then each detail is summed when either side has it, absent when neither has, and RunResult.usage and StepContext.usage hold cachedInputTokens 4 without being estimated',
    exact: true,
    setup: {
      agent: { name: 'reader', budget: { maxSteps: 3 } },
      model: {
        id: SCRIPTED,
        turns: [
          toolTurn([['c1', 'look', '{}']], {
            inputTokens: 10,
            outputTokens: 5,
            cachedInputTokens: 4,
          }),
          textTurn(['Done.'], 20, 3),
        ],
      },
      tools: [{ ...stub('look'), calls: { c1: { value: 'seen' } } }],
      ...CORE_SETTINGS,
      input: 'Look.',
    },
  },
  {
    driver: 'data',
    source: acceptance('cancellation'),
    case: 'abort-during-stream',
    title:
      'FR-X1: given an abort during a model stream, during a tool (including one that ignores its signal), or before run, when the signal fires, then the model or tool signal is aborted and the run ends with aborted at once, with nothing after it, and with a signal aborted before run the model is never called',
    exact: true,
    setup: {
      agent: { name: 'a', budget: { maxSteps: 1 } },
      model: { id: SCRIPTED, turns: [textTurn(['Hel', 'lo'])] },
      tools: [],
      ...CORE_SETTINGS,
      input: 'Go',
      abortAfter: 3,
    },
  },
  {
    driver: 'data',
    source: acceptance('provider-data'),
    case: 'kept-out-of-events',
    title:
      'FR-PD1: given a scripted model whose first reply is a provider-data part (source: s/p:m, data: { sig: x }), text and a tool call, then a final text, when the agent runs, then the second model call history holds the assistant message with the provider-data part first, then the text, then the tool call, data deep-equal to what was streamed; no event carries it',
    exact: true,
    setup: {
      agent: { name: 'reader', budget: { maxSteps: 4 } },
      model: {
        id: SCRIPTED,
        turns: [
          [
            { type: 'provider-data', source: 's/p:m', data: { sig: 'x' } },
            { type: 'text-delta', delta: 'Looking.' },
            { type: 'tool-call', callId: 'c1', name: 'lookup', input: '{}' },
            { type: 'finish', finishReason: { unified: 'tool-calls' } },
          ],
          textTurn(['Done.']),
        ],
      },
      tools: [
        { ...stub('lookup'), needsApproval: false, calls: { c1: { value: 'lookup done' } } },
        { ...stub('send', 'external'), needsApproval: true, calls: {} },
      ],
      ...CORE_SETTINGS,
      input: 'Look it up.',
    },
  },
]
