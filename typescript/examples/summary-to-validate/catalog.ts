// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The approval surface's closed A2UI catalogue (ADR 0006, sections 6 and 7): a card holding
// texts, text fields bound to the data model, and buttons whose action is an event. The
// application ships it as a JSON value; nothing is ever fetched.
import { readCatalog } from '@lugos/a2ui'

export const CATALOG_ID = 'urn:lugos:example:summary-to-validate'

const common = (name: string) => ({ $ref: `common_types.json#/$defs/${name}` })

/** The catalogue document, in the A2UI v1.0 catalogue format, limited to the supported scope. */
export const catalogDocument = {
  catalogId: CATALOG_ID,
  protocolVersion: '1.0',
  title: 'Summary to validate',
  components: {
    ApprovalCard: {
      type: 'object',
      allowedParents: ['Surface'],
      allowedChildren: ['Text', 'TextField', 'Button'],
      properties: { component: { const: 'ApprovalCard' }, children: common('ChildList') },
      required: ['component', 'children'],
      additionalProperties: false,
    },
    Text: {
      type: 'object',
      allowedParents: ['ApprovalCard'],
      properties: { component: { const: 'Text' }, text: common('DynamicString') },
      required: ['component', 'text'],
      additionalProperties: false,
    },
    TextField: {
      type: 'object',
      allowedParents: ['ApprovalCard'],
      properties: {
        component: { const: 'TextField' },
        label: common('DynamicString'),
        value: common('DataBinding'),
      },
      required: ['component', 'label', 'value'],
      additionalProperties: false,
    },
    Button: {
      type: 'object',
      allowedParents: ['ApprovalCard'],
      properties: {
        component: { const: 'Button' },
        label: common('DynamicString'),
        action: common('Action'),
      },
      required: ['component', 'label', 'action'],
      additionalProperties: false,
    },
  },
  functions: {},
}

export const catalog = readCatalog(catalogDocument)
