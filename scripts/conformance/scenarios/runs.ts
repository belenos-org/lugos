// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The run cases of ADR 0018, section 5: a durable run written by one process and resumed,
// recovered or reloaded by another. Case 1 is answered three ways and case 3 killed at three
// save points, so each gets one folder per variant.
import type { RunScenario, RunSetup, RunTool } from '../runs.ts'
import { textTurn, toolTurn } from './support.ts'

const INTERRUPT = 'packages/core/test/acceptance/interrupt-resume.test.ts'
const KILL = 'packages/hitl/test/acceptance/kill-points.test.ts'
const KILL_TITLE =
  "FR-KP1: given the scenario with the harness and a desk with runs; N the number of boundaries of the uncrashed run, when for each n from 1 to N, killAt(n) kills the first process, the clock passes expiresAt, and a second process acts on desk.resumeOptions as ADR 0008, section 11, says, answering any unknown-outcome request approved (one sweep) or denied (another), then every command type the scenario issues but emit, and the before and after boundaries of every save and of publish's execute, are among the kill points; for every n: at most one effect per key; publish.execute at most once, or twice only after an approved unknown-outcome request; one exchange for the run; the outcome equals the uncrashed outcome, read from the recovered run's terminal event, from RunEnd when resumeOptions answered ended (nothing runs then), or from the restarted run when it answered missing (no effect had happened); with a denied unknown outcome the run still ends end after a model request holding tool_outcome_unknown; the usage summed over all executions' usage events is at least the uncrashed run's and estimated exactly when a model call was lost; the record ends ended; denyNetwork records 0 attempts"

const tool = (name: string, effect: RunTool['effect'], needsApproval?: true): RunTool => ({
  name,
  description: `The ${name} tool.`,
  inputSchema: { type: 'object' },
  effect,
  ...(needsApproval && { needsApproval }),
})

/** The two processes' fixed parts: clocks, id prefixes and lease owners. */
const FIRST = {
  clock: { start: 0, step: 1 },
  ids: { prefix: 'w-' },
  lease: { owner: 'first-process', clock: { start: 1000, step: 1 } },
} as const
/** The second process starts after the first one's lease has expired. */
const SECOND = {
  clock: { start: 0, step: 1 },
  ids: { prefix: 'r-' },
  lease: { owner: 'second-process', clock: { start: 100_000, step: 1 } },
} as const

const common = {
  agent: { name: 'publisher', budget: { maxSteps: 4 } },
  model: 'test:scripted',
  lease: { ms: 60_000 },
} as const

const lookupAndPublish = toolTurn([
  ['c1', 'lookup', '{}'],
  ['c2', 'publish', '{"post":"draft"}'],
])
const LOOKUP = { c1: { value: { draft: 'hello' } } } as const
const PUBLISHED = { c2: { value: { url: '/posts/1' } } } as const

/** Case 1: publish needs approval; the second process answers it. */
function approval(
  name: string,
  title: string,
  answer: RunSetup['resume']['answers'][number][string],
  reply: string,
  source = INTERRUPT,
): RunScenario {
  return {
    source,
    case: `approval-${name}`,
    title,
    setup: {
      ...common,
      tools: [tool('lookup', 'read'), tool('publish', 'write', true)],
      write: { ...FIRST, input: 'Publish my draft.', turns: [lookupAndPublish], calls: LOOKUP },
      resume: {
        ...SECOND,
        turns: [textTurn([reply])],
        calls: PUBLISHED,
        answers: [{ c2: answer }],
      },
    },
  }
}

/** Case 3: the first process dies after its first save at `point`; the lease expires. */
function kill(point: 'created' | 'model' | 'reply'): RunScenario {
  const all = [lookupAndPublish, textTurn(['Published.'])]
  return {
    source: KILL,
    case: `kill-after-${point}`,
    title: KILL_TITLE,
    setup: {
      ...common,
      tools: [tool('lookup', 'read'), tool('publish', 'write')],
      write: {
        ...FIRST,
        input: 'Publish my draft.',
        turns: all,
        calls: { ...LOOKUP, ...PUBLISHED },
        kill: point,
      },
      resume: {
        ...SECOND,
        // A reply checkpoint keeps the model's reply: the second process asks for the next one.
        turns: point === 'reply' ? all.slice(1) : all,
        calls: { ...LOOKUP, ...PUBLISHED },
        answers: [{}],
      },
    },
  }
}

export const RUN_SCENARIOS: readonly RunScenario[] = [
  approval(
    'approved',
    'FR-I2: given the state is serialized to JSON, then resume runs with approved on a new agent instance, when the run resumes, then run.started has the original runId. From the approved tool call tool.result onward, the events equal those of a run approved without interruption (ids compared after normalisation)',
    { answer: 'approved' },
    'Published.',
  ),
  approval(
    'edited',
    'FR-I4: given an approved answer with an edited input, valid then invalid, when the run resumes, then the tool runs with the edited input and the model receives { editedInput, output }; an invalid edit gives an error result with code input_invalid',
    { answer: 'approved', input: { post: 'edited' } },
    'Published the edit.',
    'packages/core/test/acceptance/answers-and-tool-errors.test.ts',
  ),
  approval(
    'denied',
    'FR-I3: given the same resume with denied, when the run resumes, then a denied result goes back to the model',
    { answer: 'denied', reason: 'not today' },
    'Not published.',
  ),
  {
    // Case 2: a tool asks the user; the second process answers and the tool runs again.
    source: 'packages/core/test/acceptance/elicitation.test.ts',
    case: 'elicitation',
    title:
      'FR-ASK2: given the interrupted elicitation, a run interrupted by a tool approval and a tool without elicitation whose input holds an answer key, when they resume with content, input, no content, decline, or content and cancel on the approval, and the last tool is called, then content reaches ctx.answer once and the tool value goes to the model, the misfit answers throw LugosConfigError, the decline gives a denied result without running the tool, and the last tool sees no answer',
    setup: {
      ...common,
      tools: [tool('greet', 'read')],
      write: {
        ...FIRST,
        input: 'Greet me.',
        turns: [toolTurn([['c1', 'greet', '{}']])],
        calls: {
          c1: {
            elicitation: {
              message: 'What is your name?',
              requestedSchema: {
                type: 'object',
                properties: { name: { type: 'string' } },
                required: ['name'],
              },
            },
            carry: { asked: 1 },
          },
        },
      },
      resume: {
        ...SECOND,
        turns: [textTurn(['Hello, Ada.'])],
        calls: { c1: { value: 'Ada greeted' } },
        answers: [{ c1: { answer: 'approved', content: { name: 'Ada' } } }],
      },
    },
  },
  kill('created'),
  kill('model'),
  kill('reply'),
  {
    // Case 4: the first process dies during publish: its entry has a begin and no settle.
    source: 'packages/core/test/acceptance/recovery.test.ts',
    case: 'unknown-outcome',
    title:
      "FR-IK5: given the checkpoint of FR-IK4 with publish's entry without outcome; the same where publish declares idempotent: true, when they are resumed, then the first ends interrupted with one request whose outcomeUnknown.key is the entry's key, whose effect is write and whose call is publish's; execute did not run. Resumed approved (after a JSON round trip), publish executes once with the same key, its begin carrying attempt equal to the request's requestId; resumed denied with a reason, the model receives the tool error tool_outcome_unknown with that reason and execute never runs; resumed approved with an input, run throws LugosConfigError. The idempotent variant never interrupts and executes once with the same key",
    setup: {
      ...common,
      tools: [tool('lookup', 'read'), tool('publish', 'write')],
      write: {
        ...FIRST,
        input: 'Publish my draft.',
        turns: [lookupAndPublish],
        calls: { ...LOOKUP, ...PUBLISHED },
        kill: 'begin',
      },
      resume: {
        ...SECOND,
        turns: [textTurn(['Not published.'])],
        calls: LOOKUP,
        // The recovery asks whether publish may run again; the second round denies it.
        answers: [{}, { c2: { answer: 'denied', reason: 'check the site first' } }],
      },
    },
  },
  {
    // Case 5: a conversation run interrupted, then resumed: its exchange is appended once.
    source: 'packages/core/test/acceptance/conversation.test.ts',
    case: 'conversation',
    title:
      'FR-CV2: given runs with a conversation that end denied, aborted, max_steps, budget, run.error or interrupted then resumed, and runs aborted during or before their append, when they finish, then only runs ending with end append, the resume appends under the original id after one load, an abort during the append still ends with end and an abort before it ends with aborted and no append',
    setup: {
      ...common,
      tools: [tool('publish', 'write', true)],
      conversation: {
        id: 'thread-1',
        history: [{ runId: 'earlier-1', input: 'Draft a post.', output: 'Drafted.' }],
      },
      write: {
        ...FIRST,
        input: 'Publish it.',
        turns: [toolTurn([['c2', 'publish', '{"post":"draft"}']])],
        calls: {},
      },
      resume: {
        ...SECOND,
        turns: [textTurn(['Published.'])],
        calls: PUBLISHED,
        answers: [{ c2: { answer: 'approved' } }],
      },
    },
  },
  {
    // Case 6: the run is aborted while publish executes; publish settles after the run ended.
    source: 'packages/core/test/acceptance/cancellation.test.ts',
    case: 'abort-during-write',
    title:
      'FR-X1: given an abort during a model stream, during a tool (including one that ignores its signal), or before run, when the signal fires, then the model or tool signal is aborted and the run ends with aborted at once, with nothing after it, and with a signal aborted before run the model is never called',
    setup: {
      ...common,
      tools: [tool('publish', 'write')],
      write: {
        ...FIRST,
        input: 'Publish my draft.',
        turns: [toolTurn([['c1', 'publish', '{"post":"draft"}']])],
        calls: { c1: { value: { url: '/posts/1' }, abort: true } },
      },
      // Reloading the ended record: the store refuses the lease and nothing runs.
      resume: { ...SECOND, turns: [], calls: {}, answers: [{}] },
    },
  },
]
