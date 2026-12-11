// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The code scenarios of the core's acceptance files (ADR 0018, section 4): hooks, middleware,
// validators, stores and request hooks are behaviour as code, so each implementation's ported
// test builds the scenario itself and reads only the expected lines. Every tool goes through
// `harness.gate`, so that the generator orders both phases of its calls.
import {
  type ApprovalAnswer,
  type Decision,
  defineAgent,
  type JsonValue,
  type Message,
  type Middleware,
  type ModelStreamPart,
  requestByteLength,
  type SavePort,
  type Tool,
  toolElicitation,
} from '@lugos/core'
import { memoryConversationStore } from '@lugos/testing'
import type { CodeScenario } from '../events.ts'
import { deferred, SCRIPTED, savePort, schema, stub, textTurn, toolTurn } from './support.ts'

const acceptance = (file: string) => `packages/core/test/acceptance/${file}.test.ts`
const unit = (file: string) => `packages/core/test/unit/${file}.test.ts`
const setup = { ids: { prefix: 'id-' }, clock: { start: 0, step: 1 } } as const

/** A middleware whose `afterModel` decides `first` on the first reply, then proceeds. */
function once(first: Decision): Middleware {
  let consulted = 0
  return { afterModel: () => (++consulted === 1 ? first : { kind: 'proceed' }) }
}

const looks = (output: JsonValue = 'seen'): Tool => ({
  name: 'look',
  description: 'Looks.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: () => output,
})

export const CORE_CODE: readonly CodeScenario[] = [
  {
    driver: 'code',
    source: acceptance('abort-hooks'),
    case: 'before-tool-hangs',
    title:
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the snapshot holds the template's source text
      'given a ${name} hook that never settles, when the signal fires, then the run ends with aborted at once',
    setup,
    async run(harness) {
      const entered = deferred()
      const hook: Middleware = {
        beforeTool: () => {
          entered.resolve()
          return new Promise<never>(() => {})
        },
      }
      const controller = new AbortController()
      const agent = defineAgent({
        name: 'hooked',
        model: harness.scripted(SCRIPTED, [toolTurn([['c1', 'lookup', '{}']]), textTurn(['done'])]),
        tools: [
          harness.gate({
            ...stub('lookup'),
            description: 'Looks something up.',
            execute: () => 'found',
          }),
        ],
        middleware: [hook],
        budget: { maxSteps: 3 },
        ...harness.settings(0, 1, 'id-'),
      })
      const recorded = harness.record(agent.run('go', { signal: controller.signal }))
      await entered.promise
      controller.abort()
      await recorded
    },
  },
  {
    driver: 'code',
    source: acceptance('cancellation'),
    case: 'abort-during-a-stuck-tool',
    title:
      'FR-X1: given an abort during a model stream, during a tool (including one that ignores its signal), or before run, when the signal fires, then the model or tool signal is aborted and the run ends with aborted at once, with nothing after it, and with a signal aborted before run the model is never called',
    setup,
    async run(harness) {
      const started = deferred()
      const stuck: Tool = {
        name: 'stuck',
        description: 'Never looks at its signal.',
        inputSchema: { type: 'object' },
        effect: 'read',
        execute() {
          started.resolve()
          return new Promise(() => {})
        },
      }
      const controller = new AbortController()
      const agent = defineAgent({
        name: 'a',
        model: harness.scripted(SCRIPTED, [toolTurn([['c1', 'stuck', '{}']]), textTurn(['never'])]),
        tools: [harness.gate(stuck)],
        budget: { maxSteps: 2 },
        ...harness.settings(0, 1, 'id-'),
      })
      const recorded = harness.record(agent.run('Go', { signal: controller.signal }))
      await started.promise
      controller.abort()
      await recorded
    },
  },
  {
    driver: 'code',
    source: acceptance('middleware'),
    case: 'before-tool-deny-and-guide',
    title:
      'FR-M2: given beforeTool returns deny or guide, when a tool call arrives, then the tool does not run; a denied result or the feedback goes back to the model; the run continues',
    exact: true,
    parallel: 2,
    setup,
    async run(harness) {
      const tool = (name: string): Tool => ({ ...stub(name, 'write'), execute: () => 'done' })
      const gate: Middleware = {
        beforeTool: async (_ctx, call) =>
          call.name === 'send'
            ? { kind: 'deny', reason: 'sending is off' }
            : { kind: 'guide', feedback: 'read the cache instead' },
      }
      const agent = defineAgent({
        name: 'a',
        model: harness.scripted(SCRIPTED, [
          toolTurn([
            ['c1', 'send', '{}'],
            ['c2', 'look', '{}'],
          ]),
          textTurn(['ok']),
        ]),
        tools: [harness.gate(tool('send')), harness.gate(tool('look'))],
        middleware: [gate],
        budget: { maxSteps: 3 },
        ...harness.settings(0, 1, 'id-'),
      })
      await harness.record(agent.run('Go'))
    },
  },
  {
    driver: 'code',
    source: acceptance('per-run-model'),
    case: 'per-run-and-resume',
    title:
      "FR-MD1: given an agent whose model id is a:m, a run with a per-run model of the same id, and a resume, when they run, then each run.started carries model: 'a:m'",
    exact: true,
    setup,
    async run(harness) {
      const send: Tool = {
        ...stub('send', 'external'),
        description: 'Sends.',
        needsApproval: true,
        execute: () => 'sent',
      }
      const agent = defineAgent({
        name: 'a',
        model: harness.scripted('a:m', [textTurn(['agent'])]),
        tools: [harness.gate(send)],
        budget: { maxSteps: 3 },
        ...harness.settings(0, 1, 'id-'),
      })
      await harness.record(agent.run('Hi'))
      const paused = await harness.record(
        agent.run('Send.', { model: harness.scripted('a:m', [toolTurn([['c1', 'send', '{}']])]) }),
      )
      const state = paused.state
      const request = state?.approvals[0]
      if (state === undefined || request === undefined) throw new Error('not interrupted')
      await harness.record(
        agent.run(undefined, {
          resume: state,
          approvals: { [request.requestId]: { answer: 'approved' } },
          model: harness.scripted('a:m', [textTurn(['sent'])]),
        }),
      )
    },
  },
  {
    driver: 'code',
    source: acceptance('held-text'),
    case: 'held-after-guide',
    title:
      "FR-HT1: given streamText: 'held', a reply in three deltas calling a tool that afterModel guides, then a second reply in three deltas calling the tool, and the same agent with the default streamText, when it runs, then with 'held' no text.delta carries the first reply's text and the second reply's text comes as one text.delta with its messageId after its usage and before its tool.call; with the default each delta comes as it arrives, before its usage",
    exact: true,
    setup,
    async run(harness) {
      const replyCalling = (words: readonly string[], callId: string) => [
        ...words.map((delta) => ({ type: 'text-delta' as const, delta })),
        { type: 'tool-call' as const, callId, name: 'look', input: '{}' },
        {
          type: 'finish' as const,
          finishReason: { unified: 'tool-calls' as const },
          usage: { inputTokens: 9, outputTokens: 3 },
        },
      ]
      const agent = defineAgent({
        name: 'holder',
        model: harness.scripted(SCRIPTED, [
          replyCalling(['Guided ', 'reply ', 'text.'], 'c1'),
          replyCalling(['Kept ', 'reply ', 'text.'], 'c2'),
          textTurn(['Done.']),
        ]),
        tools: [harness.gate(looks())],
        budget: { maxSteps: 4 },
        streamText: 'held',
        middleware: [once({ kind: 'guide', feedback: 'Look again.' })],
        ...harness.settings(0, 1, 'id-'),
      })
      await harness.record(agent.run('Go.'))
    },
  },
  {
    driver: 'code',
    source: acceptance('elicitation'),
    case: 'interrupted-on-ask',
    title:
      "FR-ASK1: given a tool with elicitation and no needsApproval called with a valid input, and the same call denied by beforeTool, when they run, then the first ends interrupted with one request whose elicitation is the tool's for the validated input, with the tool call and its effect, without running execute; the second never interrupts and the model receives the denied result",
    exact: true,
    setup,
    async run(harness) {
      const requestedSchema = { type: 'object', properties: { name: { type: 'string' } } }
      const ask: Tool<{ readonly question: string }> = {
        name: 'ask',
        description: 'Asks the user.',
        inputSchema: { type: 'object', properties: { question: { type: 'string' } } },
        validate: schema(
          (value) =>
            typeof value === 'object' &&
            value !== null &&
            'question' in value &&
            typeof value.question === 'string'
              ? { question: value.question.trim() }
              : undefined,
          'question must be a string',
        ),
        effect: 'read',
        elicitation: (input) => ({ message: input.question, requestedSchema }),
        execute: (_, ctx) => ({ action: 'accept', content: ctx.answer ?? null }),
      }
      const agent = defineAgent({
        name: 'asker',
        model: harness.scripted(SCRIPTED, [
          toolTurn([['c1', 'ask', '{"question":"  Whose birthday? "}']]),
        ]),
        tools: [harness.gate(ask)],
        budget: { maxSteps: 3 },
        ...harness.settings(0, 1, 'id-'),
      })
      await harness.record(agent.run('Plan the party.'))
    },
  },
  {
    driver: 'code',
    source: acceptance('answer-channel'),
    case: 'double-answer',
    title:
      "FR-TC3: given endOn: 'answer', search and an answer tool with an output schema, and variants with maxSteps: 2, a double answer call, an answer edited on approval and a batch with a publish needing approval resumed after a JSON round trip, when each runs, then each ends with end and the answer tool's value as output, with no extra model call and no text.delta",
    parallel: 2,
    setup,
    async run(harness) {
      const second = deferred()
      const answer: Tool<{ readonly text: string }> = {
        name: 'answer',
        description: 'Answers with a card.',
        inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
        validate: schema(
          (value) =>
            typeof value === 'object' &&
            value !== null &&
            'text' in value &&
            typeof value.text === 'string'
              ? { text: value.text }
              : undefined,
          'text must be a string',
        ),
        effect: 'read',
        execute: async (input) => {
          if (input.text === 'first') await second.promise
          if (input.text === 'second') second.resolve()
          return { card: input.text }
        },
      }
      const agent = defineAgent({
        name: 'reader',
        model: harness.scripted(SCRIPTED, [
          toolTurn([
            ['c1', 'answer', '{"text":"first"}'],
            ['c2', 'answer', '{"text":"second"}'],
          ]),
        ]),
        tools: [harness.gate(answer)],
        endOn: 'answer',
        budget: { maxSteps: 4 },
        ...harness.settings(0, 1, 'id-'),
      })
      await harness.record(agent.run('Twice.'))
    },
  },
  {
    driver: 'code',
    source: acceptance('conversation'),
    case: 'second-run-of-a-conversation',
    title:
      'FR-CV1: given an agent with instructions and a conversation store, a text run, an endOn run with a JSON object output and an output schema that transforms into a Date, when a second run of the same conversation starts, then its first request holds the system message, the stored exchanges as user and assistant messages and the new input, and the store holds each run input and output, JSON values before any transform',
    exact: true,
    setup,
    async run(harness) {
      const store = memoryConversationStore()
      const agent = defineAgent({
        name: 'chat',
        instructions: 'Be brief.',
        model: harness.scripted(SCRIPTED, [textTurn(['O1']), textTurn(['O2'])]),
        budget: { maxSteps: 2 },
        ...harness.settings(0, 1, 'id-'),
      })
      const conversation = { store, id: 'c1' }
      await harness.record(agent.run('Q1', { conversation }))
      await harness.record(agent.run('Q2', { conversation }))
    },
  },
  {
    driver: 'code',
    source: acceptance('history-budget'),
    case: 'history-counts-toward-max-input-tokens',
    title:
      'FR-B2: given a conversation whose loaded history makes the request exceed maxInputTokens while the new input alone fits, when the step starts, then the history counts: maxInputTokens equal to requestByteLength of the request with its history calls the model, and one below ends the run with budget without calling the model',
    exact: true,
    setup,
    async run(harness) {
      const exchange = { runId: 'r0', input: 'Remember this.', output: 'x'.repeat(500) }
      const text = (role: 'user' | 'assistant', value: string): Message => ({
        role,
        content: [{ type: 'text', text: value }],
      })
      const withHistory = requestByteLength({
        messages: [
          text('user', exchange.input),
          text('assistant', exchange.output),
          text('user', 'Go'),
        ],
        tools: [],
        toolChoice: 'auto',
        responseFormat: { type: 'text' },
      })
      // The bound itself calls the model; one below ends with budget and no model call.
      for (const maxInputTokens of [withHistory, withHistory - 1]) {
        const store = memoryConversationStore()
        await store.append('c1', exchange)
        const agent = defineAgent({
          name: 'a',
          model: harness.scripted(SCRIPTED, [textTurn(['ok'], 10, 1)]),
          budget: { maxSteps: 1, maxInputTokens },
          ...harness.settings(0, 1, 'id-'),
        })
        await harness.record(agent.run('Go', { conversation: { store, id: 'c1' } }))
      }
    },
  },
  {
    driver: 'code',
    source: acceptance('durable-runs'),
    case: 'idempotency-keys',
    title:
      "FR-IK1: given tools that record ctx.idempotencyKey; a run whose step 1 calls two tools and step 2 one tool, through a provider double that repeats the callId c1 in both steps; a second run of the same script; a run interrupted for approval of its second call, whose state goes through a JSON round trip and resumes approved; each without durable, when they run, then the keys are <runId>:1:0, <runId>:1:1 and <runId>:2:0; the second run's keys share none with the first's; the resumed call executes with the key of its original step and index",
    parallel: 2,
    setup,
    async run(harness) {
      // Each tool returns its key, so that the fixture holds what the reference test records.
      const tool = (name: string): Tool => ({
        ...stub(name, 'write'),
        execute: (_input, ctx) => `${name}=${ctx.idempotencyKey}`,
      })
      const agent = defineAgent({
        name: 'keeper',
        model: harness.scripted(SCRIPTED, [
          toolTurn([
            ['c1', 'a', '{}'],
            ['c2', 'b', '{}'],
          ]),
          toolTurn([['c1', 'c', '{}']]),
          textTurn(['Done.']),
        ]),
        tools: ['a', 'b', 'c'].map((name) => harness.gate(tool(name))),
        budget: { maxSteps: 4 },
        ...harness.settings(0, 1, 'id-'),
      })
      await harness.record(agent.run('Go.'))
    },
  },
  {
    driver: 'code',
    source: acceptance('prepare-model'),
    case: 'pipeline-with-guide',
    title:
      "FR-CTX1: given an agent with two middlewares implementing prepareModel, the first appending a user message A, the second recording what it receives, and a beforeModel hook that returns guide once, when a run of two steps is made, then the second hook receives the first's output, the model receives the second's output, each hook's context holds runId, step, messages, usage, context and the run's signal, the guide feedback is in the messages the first hook receives, and step.started follows the pipeline",
    exact: true,
    setup,
    async run(harness) {
      const first: Middleware = {
        prepareModel: (_ctx, request) => ({
          ...request,
          messages: [...request.messages, { role: 'user', content: [{ type: 'text', text: 'A' }] }],
        }),
      }
      const second: Middleware = {
        prepareModel: async (_ctx, request) => ({
          messages: [...request.messages],
          tools: [...request.tools],
        }),
      }
      let guided = false
      const guide: Middleware = {
        beforeModel() {
          if (guided) return { kind: 'proceed' }
          guided = true
          return { kind: 'guide', feedback: 'Be brief.' }
        },
      }
      const agent = defineAgent({
        name: 'preparer',
        instructions: 'Answer.',
        model: harness.scripted(SCRIPTED, [toolTurn([['c1', 'look', '{}']]), textTurn(['Done.'])]),
        tools: [harness.gate({ ...stub('look'), execute: () => 'look done' })],
        middleware: [guide, first, second],
        budget: { maxSteps: 2 },
        ...harness.settings(0, 1, 'id-'),
      })
      await harness.record(agent.run('Look.', { context: { tenant: 't1' } }))
    },
  },
  {
    driver: 'code',
    source: acceptance('recovery'),
    case: 'begun-external-call',
    title:
      'journals an external tool call that is not idempotent like a write call: a begin save precedes its execute, a settle save follows it, and a begun entry recovers as an unknown outcome (Regression: M5 judge finding C19, 52eb82d)',
    exact: true,
    setup,
    async run(harness) {
      const notifier = (turns: readonly (readonly ModelStreamPart[])[]) =>
        defineAgent({
          name: 'notifier',
          model: harness.scripted(SCRIPTED, turns),
          tools: [harness.gate({ ...stub('notify', 'external'), execute: () => 'notify done' })],
          budget: { maxSteps: 2 },
          ...harness.settings(0, 1, 'id-'),
        })
      const port = savePort()
      await harness.record(
        notifier([toolTurn([['c1', 'notify', '{}']]), textTurn(['Sent.'])]).run('Notify.', {
          durable: port,
        }),
      )
      const reply = port.saves.find((save) => save.point === 'reply')
      if (reply === undefined || !('state' in reply)) throw new Error('no reply checkpoint')
      const recovered = savePort([{ key: `${reply.state.runId}:1:0` }])
      await harness.record(notifier([]).run(undefined, { resume: reply.state, durable: recovered }))
    },
  },
  {
    driver: 'code',
    source: acceptance('returned-ask'),
    case: 'ask-and-a-value',
    // The reference's reply also calls a carry-less ask; two asks in one batch draw their request
    // ids in the order their executions settle, and the interrupt state lists them in that order,
    // which no per-step comparison accepts: the fixture keeps one ask and the plain object.
    title:
      'FR-MI1: given a tool whose execute returns toolElicitation(e, carry) the first time and a value V built from ctx.answer and ctx.carry the second, a tool that asks with toolElicitation(e) and no carry, and a plain object with the same keys returned by another tool, when the run calls each, then is resumed approved with content after a JSON round trip of the interrupt state, then the first run ends interrupted with one request holding elicitation e, carry, the call and the effect, afterTool not consulted for the ask; the resume runs execute once more with the same callId and idempotencyKey, ctx.answer equal to content and ctx.carry equal to carry, and the model next request holds V; the carry-less ask is re-run the same way with ctx.carry undefined; the plain object is a value result, not an ask',
    parallel: 2,
    setup,
    async run(harness) {
      const dateForm = {
        message: 'Which date?',
        requestedSchema: { type: 'object', properties: { date: { type: 'string' } } },
      }
      const carry = { requestState: 'opaque-1', round: 1 }
      const tool = (name: string, execute: Tool['execute']): Tool => ({
        ...stub(name, name === 'book' ? 'external' : 'read'),
        execute,
      })
      const agent = defineAgent({
        name: 'asker',
        model: harness.scripted(SCRIPTED, [
          toolTurn([
            ['c1', 'book', '{}'],
            ['c3', 'echo', '{}'],
          ]),
          textTurn(['Booked.']),
        ]),
        tools: [
          tool('book', (_, ctx) =>
            ctx.answer === undefined
              ? toolElicitation(dateForm, carry)
              : { booked: ctx.answer, carry: ctx.carry ?? null },
          ),
          tool('echo', () => ({ elicitation: dateForm, carry })),
        ].map((each) => harness.gate(each)),
        middleware: [{ afterTool: () => ({ kind: 'proceed' }) }],
        budget: { maxSteps: 3 },
        ...harness.settings(0, 1, 'id-'),
      })
      const paused = await harness.record(agent.run('Book it.'))
      const state = paused.state
      if (state === undefined) throw new Error('the asks did not interrupt the run')
      const approvals: { [requestId: string]: ApprovalAnswer } = {}
      for (const request of state.approvals) {
        approvals[request.requestId] = { answer: 'approved', content: { date: '2026-12-24' } }
      }
      await harness.record(agent.run(undefined, { resume: state, approvals }))
    },
  },
  {
    driver: 'code',
    source: acceptance('run-handle'),
    case: 'iterated-twice',
    title:
      'FR-C3: given a run handle, when only result is awaited, it is iterated twice, or it is iterated after result drained it, then result resolves without iteration and the second and the late iteration throw',
    exact: true,
    setup,
    async run(harness) {
      const run = defineAgent({
        name: 'echo',
        model: harness.scripted(SCRIPTED, [textTurn(['ok'])]),
        budget: { maxSteps: 1 },
        ...harness.settings(0, 1, 'id-'),
      }).run('ping')
      await harness.record(run)
      // The second iteration throws the LugosError run_consumed, which ends the fixture.
      for await (const _ of run) break
    },
  },
  {
    driver: 'code',
    source: acceptance('structured-output'),
    case: 'invalid-answer',
    title:
      "FR-S1: given an agent with an output schema, when the run ends, then the request carries responseFormat: json with the schema. A valid answer gives a typed result.output; an invalid one gives run.error with code: 'output_invalid'",
    exact: true,
    setup,
    async run(harness) {
      const answerSchema = {
        type: 'object',
        properties: { answer: { type: 'number' } },
        required: ['answer'],
      }
      const isAnswer = (value: unknown) =>
        typeof value === 'object' &&
        value !== null &&
        'answer' in value &&
        typeof value.answer === 'number'
          ? { answer: value.answer }
          : undefined
      const oracle = (turns: readonly (readonly ModelStreamPart[])[]) =>
        defineAgent({
          name: 'oracle',
          model: harness.scripted(SCRIPTED, turns),
          output: { schema: answerSchema, validate: schema(isAnswer, 'answer must be a number') },
          budget: { maxSteps: 2 },
          ...harness.settings(0, 1, 'id-'),
        })
      await harness.record(oracle([textTurn(['{"answer":', ' 42}'])]).run('What is the answer?'))
      await harness.record(oracle([textTurn(['{"answer":"42"}'])]).run('What is the answer?'))
    },
  },
  {
    driver: 'code',
    source: acceptance('tool-not-offered'),
    case: 'offered-only-a',
    title:
      "FR-CTX8: given tools a and b, a hook that offers only a, and a model that calls b, then b again at the next step, then answers; the same with a durable run killed after its first reply save point and recovered; the same with no hook and a call to an absent tool c, when each runs, then both calls to b get tool_not_offered, b's execute never runs and the run goes on to end; after the recovery the first step's call to b is accepted and the next step's call is refused; a beforeTool hook that denies b keeps it from running, recovery included; without a hook, c still gets unknown_tool",
    exact: true,
    setup,
    async run(harness) {
      const onlyA: Middleware = {
        prepareModel: (_ctx, request) => ({
          ...request,
          tools: request.tools.filter((spec) => spec.name === 'a'),
        }),
      }
      const tool = (name: string): Tool => ({ ...stub(name), execute: () => `${name} done` })
      const agent = defineAgent({
        name: 'selective',
        model: harness.scripted(SCRIPTED, [
          toolTurn([['c1', 'b', '{}']]),
          toolTurn([['c2', 'b', '{}']]),
          textTurn(['Done.']),
        ]),
        tools: [harness.gate(tool('a')), harness.gate(tool('b'))],
        middleware: [onlyA],
        budget: { maxSteps: 4 },
        ...harness.settings(0, 1, 'id-'),
      })
      await harness.record(agent.run('Go.'))
    },
  },
  {
    driver: 'code',
    source: acceptance('tool-usage'),
    case: 'reported-twice',
    title:
      'FR-CTX9: given tools that report usage then return, throw, ask, report late, report invalid counts, and a needsApproval predicate that reports, when each runs in an agent, then each settled call gives one usage event holding the sum, emitted when it settles, before its tool.result or the interrupt event, the interrupted state including it; the throwing tool is charged; the late and the predicate reports are ignored; invalid counts are dropped and the usage is estimated; RunResult.usage and the next StepContext.usage include it',
    // Two calls in one reply: each usage event comes when its call settles, so their order
    // follows the executions' and the fixture compares per step.
    parallel: 2,
    setup,
    async run(harness) {
      const work: Tool = {
        name: 'work',
        description: 'Works.',
        inputSchema: { type: 'object' },
        effect: 'read',
        execute: (_input, ctx) => {
          ctx.reportUsage?.({ inputTokens: 10, outputTokens: 5 })
          ctx.reportUsage?.({ inputTokens: 1, outputTokens: 1, cachedInputTokens: 2 })
          return 'worked'
        },
      }
      const probe: Tool = {
        ...stub('probe'),
        execute: (_input, ctx) => {
          ctx.reportUsage?.({ inputTokens: 3, outputTokens: 2 })
          return 'probed'
        },
      }
      const agent = defineAgent({
        name: 'worker',
        model: harness.scripted(SCRIPTED, [
          toolTurn([
            ['c1', 'work', '{}'],
            ['c2', 'probe', '{}'],
          ]),
          textTurn(['Done.'], 20, 7),
        ]),
        tools: [harness.gate(work), harness.gate(probe)],
        budget: { maxSteps: 3 },
        ...harness.settings(0, 1, 'id-'),
      })
      await harness.record(agent.run('Work.'))
    },
  },
  {
    driver: 'code',
    source: unit('interrupt-order'),
    case: 'two-requests-in-one-batch',
    title:
      'FR-FU3: given a batch of three tool calls whose calls 0 and 2 raise a request while the tools run (two needsApproval tools, two returned asks, a needsApproval on call 0 and a returned ask on call 2), each settling in every one of the six completion orders through gated tools, when the run interrupts, then the interrupt events, approvals and pendingToolCalls list call 0 before call 2 with the first-drawn id on call 0, the state and events are byte-identical across the six orders, and a resume that answers both by id runs to its end',
    // FR-FU17: two approval requests raised while one batch's tools run, listed in tool-call
    // order with their ids in draw order, whatever the order in which the calls complete.
    exact: true,
    parallel: 3,
    setup,
    async run(harness) {
      const approve: Tool = {
        ...stub('approve', 'write'),
        needsApproval: true,
        execute: () => 'approved',
      }
      const agent = defineAgent({
        name: 'a',
        model: harness.scripted(SCRIPTED, [
          toolTurn([
            ['c0', 'approve', '{"at":0}'],
            ['c1', 'look', '{"at":1}'],
            ['c2', 'approve', '{"at":2}'],
          ]),
        ]),
        tools: [harness.gate(approve), harness.gate(looks())],
        budget: { maxSteps: 2 },
        ...harness.settings(0, 1, 'id-'),
      })
      await harness.record(agent.run('Go'))
    },
  },
  {
    driver: 'code',
    source: unit('interrupt-order'),
    case: 'two-asks-in-one-batch',
    title:
      'FR-FU3: given a batch of three tool calls whose calls 0 and 2 raise a request while the tools run (two needsApproval tools, two returned asks, a needsApproval on call 0 and a returned ask on call 2), each settling in every one of the six completion orders through gated tools, when the run interrupts, then the interrupt events, approvals and pendingToolCalls list call 0 before call 2 with the first-drawn id on call 0, the state and events are byte-identical across the six orders, and a resume that answers both by id runs to its end',
    // lugos-u48: the returned-ask batch of FR-FU3, whose three tool calls all settle in the
    // execution phase, so the generator's groupings release them together in every order: the
    // shape of M16 J-1, which the needsApproval batch above cannot reach (its requests settle in
    // the check phase, its look in the execution phase).
    exact: true,
    parallel: 3,
    setup,
    async run(harness) {
      const ask: Tool = {
        ...stub('ask'),
        execute: () =>
          toolElicitation({
            message: 'Which edition?',
            requestedSchema: { type: 'object', properties: { edition: { type: 'integer' } } },
          }),
      }
      const agent = defineAgent({
        name: 'a',
        model: harness.scripted(SCRIPTED, [
          toolTurn([
            ['c0', 'ask', '{"at":0}'],
            ['c1', 'look', '{"at":1}'],
            ['c2', 'ask', '{"at":2}'],
          ]),
        ]),
        tools: [harness.gate(ask), harness.gate(looks())],
        budget: { maxSteps: 2 },
        ...harness.settings(0, 1, 'id-'),
      })
      await harness.record(agent.run('Go'))
    },
  },
  {
    driver: 'code',
    source: unit('unsaved-usage'),
    case: 'failed-settle-save',
    title:
      'FR-FU4: given a durable run whose write tool reports usage and whose settle save is rejected, throws or is answered lost, when the execution ends, then a failed save gives the held run.started, the held usage in order, then run.error run_store_failed, with no tool result, model call or further save, and the usage events sum to RunResult.usage; a lost save gives run.error lease_lost without the held usage, as before',
    // FR-FU17: a durable run whose settle save fails while the write tool's usage is held.
    exact: true,
    setup,
    async run(harness) {
      const write: Tool = {
        ...stub('write', 'write'),
        execute: (_input, ctx) => {
          ctx.reportUsage?.({ inputTokens: 5, outputTokens: 3 })
          return 'written'
        },
      }
      const agent = defineAgent({
        name: 'writer',
        model: harness.scripted(SCRIPTED, [
          toolTurn([['c1', 'write', '{}']]),
          textTurn(['Done.'], 20, 7),
        ]),
        tools: [harness.gate(write)],
        budget: { maxSteps: 3 },
        ...harness.settings(0, 1, 'id-'),
      })
      const durable: SavePort = {
        journal: [],
        save: (save) =>
          save.point === 'settle'
            ? Promise.reject(new Error('the run store is down'))
            : Promise.resolve({ kind: 'ok' }),
      }
      await harness.record(agent.run('Write.', { durable }))
    },
  },
]
