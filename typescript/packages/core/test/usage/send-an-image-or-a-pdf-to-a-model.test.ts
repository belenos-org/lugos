// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: ask a model about an image and a PDF: the run input is a list of parts, text, image parts
// and file parts, inline as base64 or by an https URL that the provider fetches (lugos never
// fetches it). A faulty part is refused before any model call. The input-token bound counts each
// media part as `budget.mediaTokens`, `MEDIA_TOKENS` by default: an estimate.
//
// The model is a `ModelPort` written here, which records each request; a real application passes
// a provider adapter, which maps the parts to its wire format.

import {
  type ContentPart,
  defineAgent,
  type FilePart,
  type ImagePart,
  LugosConfigError,
  MEDIA_TOKENS,
  type ModelPort,
  type ModelRequest,
  type ModelStreamPart,
  type RunInput,
  requestByteLength,
} from '@lugos/core'
import { describe, expect, expectTypeOf, it } from 'vitest'

function recordingModel(answer: string) {
  const requests: ModelRequest[] = []
  const model: ModelPort = {
    id: 'test:recording',
    async *stream(request): AsyncIterable<ModelStreamPart> {
      requests.push(request)
      yield { type: 'text-delta', delta: answer }
      yield { type: 'finish', finishReason: { unified: 'stop' } }
    },
  }
  return { model, requests }
}

/** A real 1×1 PNG, base64-encoded: `data` is padded base64, without a `data:` prefix. */
const chart: ImagePart = {
  type: 'image',
  mediaType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
}
/** A PDF by URL: the provider fetches it, so the URL persists in checkpoints and conversations. */
const report: FilePart = {
  type: 'file',
  mediaType: 'application/pdf',
  filename: 'report.pdf',
  url: 'https://files.example.test/report.pdf',
}

describe('send an image or a PDF to a model', () => {
  it('given a run input of a text part, an inline PNG and a PDF by URL, when the agent runs, then the model request holds the parts in order and the run ends; a faulty part throws LugosConfigError naming its index and rule, before any model call', async () => {
    const { model, requests } = recordingModel('Sales rise; the report agrees.')
    const agent = defineAgent({ name: 'analyst', model, budget: { maxSteps: 1 } })
    const input: RunInput = [
      { type: 'text', text: 'Does the chart match the report?' },
      chart,
      report,
    ]

    const result = await agent.run(input).result

    expect(result.output).toBe('Sales rise; the report agrees.')
    expect(requests[0]?.messages).toEqual([{ role: 'user', content: input }])
    // A string input is still one text part.
    expectTypeOf<string>().toMatchTypeOf<RunInput>()
    expectTypeOf<ImagePart | FilePart>().toMatchTypeOf<ContentPart>()
    // @ts-expect-error: SVG is not an image media type (PNG, JPEG, GIF and WebP are)
    const svg: ImagePart = { type: 'image', mediaType: 'image/svg+xml', data: 'AAAA' }

    // What a user meets most: a URL that is not https, or a part the types let through.
    const plain: ImagePart = {
      type: 'image',
      mediaType: 'image/png',
      url: 'http://example.test/a.png',
    }
    for (const [part, rule] of [
      [plain, 'run input part 1: url must be an absolute https: URL'],
      [svg, "run input part 1: an image's mediaType must be image/png"],
    ] as const) {
      const before = requests.length
      const refused = (() => {
        try {
          agent.run([{ type: 'text', text: 'Look.' }, part])
        } catch (error) {
          return error
        }
      })()
      expect(refused).toBeInstanceOf(LugosConfigError)
      expect(refused).toMatchObject({ code: 'config_invalid' })
      expect(String(refused)).toContain(rule)
      expect(requests).toHaveLength(before)
    }
  })

  it('given maxInputTokens 5,000 and an inline image, when the bound is counted, then the image counts MEDIA_TOKENS (2,000) or the budget’s mediaTokens, not the length of its base64, and a run whose estimate passes the limit stops with budget before any model call', async () => {
    const request = {
      messages: [{ role: 'user' as const, content: [chart] }],
      tools: [],
      toolChoice: 'auto' as const,
      responseFormat: { type: 'text' as const },
    }
    const withoutData = {
      ...request,
      messages: [{ role: 'user' as const, content: [{ type: 'image', mediaType: 'image/png' }] }],
    }
    const text = new TextEncoder().encode(JSON.stringify(withoutData)).length

    expect(MEDIA_TOKENS).toBe(2000)
    expect(requestByteLength(request)).toBe(text + MEDIA_TOKENS)
    expect(requestByteLength(request, { mediaTokens: 6000 })).toBe(text + 6000)

    const fits = recordingModel('A single pixel.')
    const agent = defineAgent({
      name: 'viewer',
      model: fits.model,
      budget: { maxSteps: 1, maxInputTokens: 5000 },
    })
    expect((await agent.run([chart]).result).stopReason).toBe('end')

    const heavy = recordingModel('never sent')
    const strict = defineAgent({
      name: 'viewer',
      model: heavy.model,
      budget: { maxSteps: 1, maxInputTokens: 5000, mediaTokens: 6000 },
    })
    expect((await strict.run([chart]).result).stopReason).toBe('budget')
    expect(heavy.requests).toHaveLength(0)
  })
})
