// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Tool-only answer mode and held text, served (ADR 0007): FR-TC7 and FR-HT3, through the
// package's entry point and the official client. Each test checks the very body the client
// read, frame by frame, so that a sentinel cannot hide in a frame the client drops.
import type { Agent } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { aguiHandler } from '../../src/index.ts'
import { type Frame, type Handler, parseFrames, runClient, typesOf } from '../support/client.ts'
import { reply, scripted, tool } from '../support/runs.ts'

const IDS = { threadId: 't1', runId: 'r1' }

/**
 * The agent served with the same input every time, and the client's run with the frames of the
 * body it read: the handler's response is cloned before the client reads it.
 */
async function clientRun(agent: Agent) {
  const handler = aguiHandler({ agent, start: () => ({ input: 'Question' }) })
  const bodies: Promise<string>[] = []
  const recording: Handler = async (request) => {
    const response = await handler(request)
    bodies.push(response.clone().text())
    return response
  }
  const client = await runClient(recording, IDS)
  const text = (await Promise.all(bodies)).join('')
  return { client, text, frames: parseFrames(text) }
}

const isText = (frame: Frame) => frame.type.startsWith('TEXT_MESSAGE_')

describe('FR-TC7', () => {
  const ANSWER_SENTINEL = 'SENTINEL-answer-text-5c1e'
  const ONLY_SENTINEL = 'SENTINEL-text-only-93fa'
  const ANSWER = { title: 'Final answer', sources: ['doc-1'] }

  const answering = () =>
    scripted(
      [
        reply([], [{ callId: 'call-search', name: 'search', input: '{"q":"x"}' }]),
        reply(
          ['Here is ', `${ANSWER_SENTINEL} `, 'the answer.'],
          [{ callId: 'call-answer', name: 'answer', input: '{"title":"Final answer"}' }],
        ),
      ],
      { tools: [tool('search', { hits: 1 }), tool('answer', ANSWER)], endOn: 'answer' },
    ).agent

  const textOnly = () =>
    scripted([reply(['Just ', `${ONLY_SENTINEL} `, 'text.'])], {
      tools: [tool('search', { hits: 1 }), tool('answer', ANSWER)],
      endOn: 'answer',
    }).agent

  it("FR-TC7: given an agent with endOn: 'answer', served: a run whose replies call search, then call answer with text holding a sentinel alongside the call; a run whose model replies with text only, holding a sentinel, when the client runs each, then no frame of either stream is a TEXT_MESSAGE_* event and neither sentinel appears in any frame; the first stream ends with RUN_FINISHED outcome success and result equal to the answer tool's value; the second ends with RUN_ERROR code tool_call_missing; the client completes both", async () => {
    const first = await clientRun(answering())
    const second = await clientRun(textOnly())

    for (const { frames, text, client } of [first, second]) {
      expect(frames.filter(isText)).toEqual([])
      expect(text).not.toContain(ANSWER_SENTINEL)
      expect(text).not.toContain(ONLY_SENTINEL)
      expect(typesOf(client.events)).toEqual(typesOf(frames))
    }

    expect(typesOf(first.frames).filter((type) => type === 'TOOL_CALL_START')).toHaveLength(2)
    expect(first.frames.at(-1)).toMatchObject({
      type: 'RUN_FINISHED',
      outcome: { type: 'success' },
      result: ANSWER,
    })
    expect(first.client.result).toEqual(ANSWER)

    expect(second.frames.at(-1)).toMatchObject({ type: 'RUN_ERROR', code: 'tool_call_missing' })
    expect(second.client.events.at(-1)).toMatchObject({
      type: 'RUN_ERROR',
      code: 'tool_call_missing',
    })
  })
})

describe('FR-HT3', () => {
  const GUIDED_SENTINEL = 'SENTINEL-guided-reply-7d20'

  /** The `'held'` run of FR-HT1, with a sentinel in the guided reply's text. */
  const heldRun = () => {
    let guided = false
    return scripted(
      [
        reply(
          ['Guided ', `${GUIDED_SENTINEL} `, 'text.'],
          [{ callId: 'call-1', name: 'look', input: '{}' }],
        ),
        reply(['Kept ', 'reply ', 'text.'], [{ callId: 'call-2', name: 'look', input: '{}' }]),
        reply(['Done.']),
      ],
      {
        tools: [tool('look', { seen: true })],
        streamText: 'held',
        middleware: [
          {
            afterModel: () => {
              if (guided) return { kind: 'proceed' }
              guided = true
              return { kind: 'guide', feedback: 'Look again.' }
            },
          },
        ],
      },
    ).agent
  }

  /** The frames from the `STEP_STARTED` of `step` up to the next `STEP_STARTED`. */
  const stepOf = (frames: readonly Frame[], step: number) => {
    const at = frames.findIndex(
      (frame) => frame.type === 'STEP_STARTED' && frame.stepName === `step-${step}`,
    )
    const next = frames.findIndex((frame, index) => index > at && frame.type === 'STEP_STARTED')
    return at === -1 ? [] : frames.slice(at, next === -1 ? undefined : next)
  }

  it("FR-HT3: given the 'held' run of FR-HT1, with a sentinel in the guided reply's text, served, when the client runs it, then the guided reply opens no TEXT_MESSAGE_START and no CUSTOM lugos.discarded is sent; the sentinel appears in no frame; the second reply's text comes as one TEXT_MESSAGE_START, one TEXT_MESSAGE_CONTENT and one TEXT_MESSAGE_END, before its TOOL_CALL_START; the client completes the stream", async () => {
    const { client, text, frames } = await clientRun(heldRun())

    const guided = stepOf(frames, 1)
    expect(typesOf(guided)).toContain('CUSTOM')
    expect(guided.filter(isText)).toEqual([])
    expect(
      frames.filter((frame) => frame.type === 'CUSTOM' && frame.name === 'lugos.discarded'),
    ).toEqual([])
    expect(text).not.toContain(GUIDED_SENTINEL)

    const second = stepOf(frames, 2)
    const kept = second.filter(isText)
    expect(typesOf(kept)).toEqual([
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_END',
    ])
    expect(kept[1]).toMatchObject({ delta: 'Kept reply text.' })
    const call = second.findIndex(
      (frame) => frame.type === 'TOOL_CALL_START' && frame.toolCallId === 'call-2',
    )
    const end = second.findIndex((frame) => frame.type === 'TEXT_MESSAGE_END')
    expect(end).toBeGreaterThan(-1)
    expect(call).toBeGreaterThan(end)

    expect(typesOf(client.events)).toEqual(typesOf(frames))
    expect(client.result).toBe('Done.')
  })
})
