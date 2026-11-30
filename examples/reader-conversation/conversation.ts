// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A conversation with the reader (FR-ASK8): a question about an author, a follow-up that the
// stored conversation resolves, and a follow-up whose referent nothing in it resolves, so the
// model asks the reader with a form. The model is scripted: the resolution of "his" is written
// below, so this shows the mechanism (history from the store, a question answered by a resume),
// not a model's judgement.
import type { SourceDocument } from '@lugos/rag'
import type { Turn } from '@lugos/testing'
import { ASK_TOOL, SEARCH_TOOL } from './app.ts'
import { ANSWER_TOOL } from './blocks.ts'

/** Two published articles about authors, indexed beside the golden-set corpus. */
export const authorArticles: readonly SourceDocument[] = [
  {
    documentId: 'author-of-the-month',
    text: '# Author of the month\n\nTomas Arden, born in Saltmarsh, is the author of the month. His first book, The Salt Road, came out in 2011. His second book, Harbour Lights, came out in 2016.',
    metadata: { status: 'published', title: 'Author of the month' },
  },
  {
    documentId: 'poetry-prize',
    text: '# The poetry prize\n\nThe poetry prize of the cooperative went to Lena Varga in 2023, for her collection Low Tide.',
    metadata: { status: 'published', title: 'The poetry prize' },
  },
]

/** The reader's three questions, in order. */
export const conversationQuestions = [
  'Who is the author of the month?',
  'And his second book?',
  'When did she win the prize?',
] as const

/** The form the model asks with when "she" is not in the conversation. */
export const whoForm = {
  message: 'Who do you mean by "she"?',
  requestedSchema: {
    type: 'object',
    properties: {
      author: { type: 'string', title: 'Author', description: 'The name of the author you mean.' },
    },
    required: ['author'],
  },
} as const

/** The reader's answer to the form. */
export const whoAnswer = { author: 'Lena Varga' } as const

const toolTurn = (callId: string, name: string, input: unknown): Turn => [
  { type: 'tool-call', callId, name, input: JSON.stringify(input) },
  {
    type: 'finish',
    finishReason: { unified: 'tool-calls' },
    usage: { inputTokens: 300, outputTokens: 40 },
  },
]

const card = (callId: string, text: string, passageId: string): Turn =>
  toolTurn(callId, ANSWER_TOOL, {
    blocks: [
      { type: 'paragraph', text },
      { type: 'citation', passageId },
    ],
  })

/**
 * The model's replies over the whole conversation: two for each question it answers at once,
 * one `ask` call for the third, then two after the reader's answer. The search of the second
 * question names Tomas Arden, whom only the stored first answer mentions.
 */
export const conversationScript: readonly Turn[] = [
  toolTurn('c1-search', SEARCH_TOOL, { query: 'Who is the author of the month?' }),
  card('c1-answer', 'Tomas Arden, born in Saltmarsh.', 'author-of-the-month#0'),
  toolTurn('c2-search', SEARCH_TOOL, { query: 'Tomas Arden second book' }),
  card('c2-answer', 'Harbour Lights, which came out in 2016.', 'author-of-the-month#0'),
  toolTurn('c3-ask', ASK_TOOL, whoForm),
  toolTurn('c3-search', SEARCH_TOOL, { query: 'When did Lena Varga win the poetry prize?' }),
  card('c3-answer', 'Lena Varga won it in 2023, for her collection Low Tide.', 'poetry-prize#0'),
]
