// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Writes the synthetic cassettes of FR-NET1, offline: `bun examples/reader-conversation/write-cassettes.ts <dir>`.
// The provider's responses are written here by hand, in the chat-completions wire format; the
// request bodies are the ones the example sends. `recordReplay` writes each exchange with its
// secret headers redacted. No real service is called: the fetch it records from is the function
// below, passed explicitly.
import { openAICompatible } from '@lugos/provider-openai-compatible'
import {
  fixedClock,
  hashEmbedder,
  memoryVectorPort,
  recordReplay,
  sequentialIds,
} from '@lugos/testing'
import { librarySearch, readerAgent, readerApp } from './app.ts'
import { ask } from './client.ts'

const MODEL = 'reader-model'

const chunk = (fields: object) =>
  `data: ${JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 7258118400, model: MODEL, ...fields })}\n\n`

const choice = (delta: object, finishReason: string | null) => ({
  choices: [{ index: 0, delta, logprobs: null, finish_reason: finishReason }],
  usage: null,
})

const end = (prompt: number, completion: number) => {
  const usage = chunk({
    choices: [],
    usage: {
      prompt_tokens: prompt,
      completion_tokens: completion,
      total_tokens: prompt + completion,
    },
  })
  return `${usage}data: [DONE]\n\n`
}

const toolCall = (id: string, name: string, input: object, prompt: number, completion: number) =>
  chunk(choice({ role: 'assistant', content: null }, null)) +
  chunk(
    choice(
      {
        tool_calls: [
          { index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(input) } },
        ],
      },
      null,
    ),
  ) +
  chunk(choice({}, 'tool_calls')) +
  end(prompt, completion)

const text = (content: string, prompt: number, completion: number) =>
  chunk(choice({ role: 'assistant', content: '' }, null)) +
  chunk(choice({ content }, null)) +
  chunk(choice({}, 'stop')) +
  end(prompt, completion)

/** The provider's three replies: search, show the answer citing the passage, then close. */
const replies = [
  toolCall('call_search', 'search', { query: 'How many days does a loan last?' }, 310, 18),
  toolCall(
    'call_answer',
    'answer',
    {
      blocks: [
        { type: 'paragraph', text: '21 days.' },
        { type: 'citation', passageId: 'loans#0' },
      ],
    },
    640,
    36,
  ),
  text('The answer is on the card.', 820, 8),
]

const dir = process.argv[2]
if (dir === undefined) throw new Error('usage: write-cassettes.ts <dir>')

let next = 0
const handWritten = async () =>
  new Response(replies[next++], {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  })

const provider = openAICompatible({
  name: 'example',
  baseURL: 'https://inference.example.invalid/v1',
  apiKey: () => 'placeholder',
  fetch: recordReplay({ dir, mode: 'record', fetch: handWritten }),
  maxRetries: 0,
})
const search = await librarySearch({
  embedder: hashEmbedder({ dimensions: 256 }),
  vectors: memoryVectorPort(),
})
const app = readerApp(
  readerAgent({
    model: provider.chat(MODEL),
    search,
    clock: fixedClock(Date.UTC(2200, 0, 1)),
    ids: sequentialIds('net-'),
  }),
)
const seen = await ask(app, 'How many days does a loan last?', 'net1')
console.log(seen.failure?.message ?? `${next} exchanges written to ${dir}: ${seen.answer}`)
