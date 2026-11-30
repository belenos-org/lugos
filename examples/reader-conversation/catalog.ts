// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The reader conversation's closed A2UI catalogue (ADR 0006, sections 6 and 7): an answer card
// holding paragraphs and citations, or an abstention. The application ships it as a JSON value;
// nothing is ever fetched.
import { readCatalog } from '@lugos/a2ui'

export const CATALOG_ID = 'urn:lugos:example:reader-conversation'

const dynamicString = { $ref: 'common_types.json#/$defs/DynamicString' }

/** The catalogue document, in the A2UI v1.0 catalogue format, limited to the supported scope. */
export const catalogDocument = {
  catalogId: CATALOG_ID,
  protocolVersion: '1.0',
  title: 'Reader conversation',
  components: {
    AnswerCard: {
      type: 'object',
      allowedParents: ['Surface'],
      allowedChildren: ['Paragraph', 'Citation', 'Abstention'],
      properties: {
        component: { const: 'AnswerCard' },
        children: { $ref: 'common_types.json#/$defs/ChildList' },
      },
      required: ['component', 'children'],
      additionalProperties: false,
    },
    Paragraph: {
      type: 'object',
      allowedParents: ['AnswerCard'],
      properties: { component: { const: 'Paragraph' }, text: dynamicString },
      required: ['component', 'text'],
      additionalProperties: false,
    },
    Citation: {
      type: 'object',
      allowedParents: ['AnswerCard'],
      properties: {
        component: { const: 'Citation' },
        passageId: { type: 'string', description: 'The id of a retrieved passage.' },
      },
      required: ['component', 'passageId'],
      additionalProperties: false,
    },
    Abstention: {
      type: 'object',
      allowedParents: ['AnswerCard'],
      properties: { component: { const: 'Abstention' }, text: dynamicString },
      required: ['component', 'text'],
      additionalProperties: false,
    },
  },
  functions: {},
}

export const catalog = readCatalog(catalogDocument)
