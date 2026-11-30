// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A closed catalogue written for lugos, valid payloads that use every supported common type, and
// planted payloads that each break exactly one rule. The oracle files load the same document.
import type { JsonValue } from '@lugos/core'

type Json = { [key: string]: JsonValue }

const common = (name: string): Json => ({ $ref: `common_types.json#/$defs/${name}` })

export type ComponentSchema = {
  type: 'object'
  allowedParents?: string[]
  allowedChildren?: string[]
  properties: Json
  required: string[]
  additionalProperties: false
}

export function component(
  name: string,
  nesting: { allowedParents?: string[]; allowedChildren?: string[] },
  properties: Json,
  required: readonly string[],
): ComponentSchema {
  return {
    type: 'object',
    ...nesting,
    properties: { component: { const: name }, ...properties },
    required: ['component', ...required],
    additionalProperties: false,
  }
}

export const CATALOG_ID = 'urn:lugos:test:reader'

type Name = 'Card' | 'Heading' | 'Text' | 'Button' | 'Group' | 'Badge'

/** Card is the root; Group nests in itself; Badge declares no allowed parents. */
export function catalogComponents(): Record<Name, ComponentSchema> {
  return {
    Card: component(
      'Card',
      { allowedParents: ['Surface'], allowedChildren: ['Heading', 'Text', 'Button', 'Group'] },
      { title: common('DynamicString'), children: common('ChildList') },
      ['children'],
    ),
    Heading: component(
      'Heading',
      { allowedParents: ['Card'] },
      { text: common('DynamicString'), level: { type: 'integer', enum: [1, 2, 3] } },
      ['text'],
    ),
    Text: component(
      'Text',
      { allowedParents: ['Card', 'Group', 'Button'] },
      {
        text: common('DynamicString'),
        variant: { type: 'string', enum: ['body', 'caption'], description: 'Style.' },
      },
      ['text'],
    ),
    Button: component(
      'Button',
      { allowedParents: ['Card'] },
      { child: common('ComponentId'), action: common('Action'), primary: { type: 'boolean' } },
      ['child', 'action'],
    ),
    Group: component(
      'Group',
      { allowedParents: ['Surface', 'Card', 'Group'] },
      { children: common('ChildList'), tags: { type: 'array', items: { type: 'string' } } },
      ['children'],
    ),
    Badge: component(
      'Badge',
      {},
      {
        count: common('DataBinding'),
        tone: { oneOf: [{ const: 'info' }, { const: 'warn' }] },
        meta: {
          type: 'object',
          properties: { note: { type: 'string' }, weight: { type: 'number' } },
          additionalProperties: false,
        },
      },
      ['count'],
    ),
  }
}

/** The catalogue document, with the given components (by default, the test catalogue's). */
export function catalogDocument(components: Json = catalogComponents()): Json {
  return {
    catalogId: CATALOG_ID,
    protocolVersion: '1.0',
    title: 'Reader answer catalogue',
    components,
    functions: {},
  }
}

/** The components of a valid surface: every supported common type and implicit property. */
export function validComponents(): Json[] {
  return [
    {
      id: 'root',
      component: 'Card',
      title: 'Opening hours',
      children: ['heading', 'body', 'confirm', 'details'],
      '@accessibility': {
        label: 'Answer',
        description: { '@path': '/summary' },
        live: 'polite',
        hidden: false,
      },
      '@metadata': { extensions: { trace_id: 'abc', données: { n: [1, 2, null] } } },
    },
    { id: 'heading', component: 'Heading', text: { '@path': '/title' }, level: 2 },
    { id: 'body', component: 'Text', text: 'The harbour opens at 8:00.', variant: 'body' },
    {
      id: 'confirm',
      component: 'Button',
      child: 'confirm_label',
      primary: true,
      action: {
        event: {
          name: 'confirm',
          userMessage: { '@path': '/confirmText' },
          context: { label: 'hours', count: 2, urgent: true, documentId: { '@path': '/id' } },
        },
      },
    },
    {
      id: 'confirm_label',
      component: 'Text',
      text: 'Confirm',
      '@accessibility': { hidden: { '@path': '/hidden' } },
    },
    { id: 'details', component: 'Group', children: ['count', 'note'], tags: ['hours'] },
    {
      id: 'count',
      component: 'Badge',
      count: { '@path': '/count' },
      tone: 'info',
      meta: { note: 'n', weight: 1.5 },
    },
    { id: 'note', component: 'Text', text: 'Note', '@accessibility': { label: 'Note' } },
  ]
}

const DATA_MODEL: Json = {
  title: 'Harbour',
  summary: 'Opening hours of the harbour',
  confirmText: 'I confirm',
  id: 7,
  hidden: false,
  count: 3,
}

/** A payload: the messages of `a2ui_operations`. */
export function surface(components: JsonValue[], extra: Json = {}, version = '1.0'): Json[] {
  return [
    {
      version,
      createSurface: {
        surfaceId: 'answer',
        catalogId: CATALOG_ID,
        components,
        dataModel: DATA_MODEL,
        ...extra,
      },
    },
  ]
}

function edited(edit: (byId: (id: string) => Json, components: Json[]) => void): Json[] {
  const components = validComponents()
  const byId = (id: string): Json => {
    const found = components.find((item) => item.id === id)
    if (found === undefined) throw new Error(`no component ${id}`)
    return found
  }
  edit(byId, components)
  return surface(components)
}

/** Each valid payload, by name. */
export function validPayloads(): { name: string; payload: JsonValue[] }[] {
  return [
    { name: 'every common type, userMessage as a binding', payload: surface(validComponents()) },
    {
      name: 'userMessage as a literal',
      payload: edited((byId) => {
        byId('confirm').action = {
          event: { name: 'confirm', userMessage: 'Confirmed', context: { n: 1 } },
        }
      }),
    },
  ]
}

export type Planted = {
  rule: string
  /** A protocol rule, which the oracle also checks; otherwise an M3 restriction. */
  protocol: boolean
  code: 'VALIDATION_FAILED' | 'UNALLOWED_PARENT' | 'UNALLOWED_CHILD'
  path: string
  payload: JsonValue[]
}

const at = (index: number, rest = ''): string => `/0/createSurface/components/${index}${rest}`

/** One planted payload per rule, each breaking exactly that rule. */
export function plantedPayloads(): Planted[] {
  const failed = 'VALIDATION_FAILED' as const
  const base = surface(validComponents())[0] ?? {}
  return [
    {
      rule: 'unknown component',
      protocol: true,
      code: failed,
      path: at(8, '/component'),
      payload: edited((byId, all) => {
        byId('details').children = ['count', 'note', 'picture']
        all.push({ id: 'picture', component: 'Image', url: 'harbour.png' })
      }),
    },
    {
      rule: 'unknown property',
      protocol: true,
      code: failed,
      path: at(2, '/color'),
      payload: edited((byId) => {
        byId('body').color = 'red'
      }),
    },
    {
      rule: 'missing required property',
      protocol: true,
      code: failed,
      path: at(2, '/text'),
      payload: edited((byId) => {
        delete byId('body').text
      }),
    },
    {
      rule: 'wrong value type',
      protocol: true,
      code: failed,
      path: at(2, '/text'),
      payload: edited((byId) => {
        byId('body').text = 42
      }),
    },
    {
      rule: 'version other than "1.0"',
      protocol: true,
      code: failed,
      path: '/0/version',
      payload: surface(validComponents(), {}, '0.9'),
    },
    {
      rule: 'theme in createSurface',
      protocol: true,
      code: failed,
      path: '/0/createSurface/theme',
      payload: surface(validComponents(), { theme: { primaryColor: '#000000' } }),
    },
    {
      rule: 'an extra envelope key',
      protocol: true,
      code: failed,
      path: '/0/note',
      payload: [{ ...base, note: 'extra' }],
    },
    {
      rule: 'no root',
      protocol: true,
      code: failed,
      path: '/0/createSurface/components',
      payload: edited((byId) => {
        byId('root').id = 'main'
      }),
    },
    {
      rule: 'duplicate id',
      protocol: true,
      code: failed,
      path: at(8, '/id'),
      payload: edited((_, all) => {
        all.push({ id: 'body', component: 'Text', text: 'Again.' })
      }),
    },
    {
      rule: 'id answer-card',
      protocol: true,
      code: failed,
      path: at(2, '/id'),
      payload: edited((byId) => {
        byId('root').children = ['heading', 'answer-card', 'confirm', 'details']
        byId('body').id = 'answer-card'
      }),
    },
    {
      rule: 'dangling child',
      protocol: true,
      code: failed,
      path: at(5, '/children/2'),
      payload: edited((byId) => {
        byId('details').children = ['count', 'note', 'ghost']
      }),
    },
    {
      rule: 'orphan',
      protocol: true,
      code: failed,
      path: at(8),
      payload: edited((_, all) => {
        all.push({ id: 'lost', component: 'Text', text: 'Nobody holds me.' })
      }),
    },
    {
      rule: 'cycle root → a → b → a whose parents are all allowed',
      protocol: true,
      code: failed,
      path: at(9, '/children/0'),
      payload: edited((byId, all) => {
        byId('details').children = ['count', 'note', 'a']
        all.push(
          { id: 'a', component: 'Group', children: ['b'] },
          { id: 'b', component: 'Group', children: ['a'] },
        )
      }),
    },
    {
      rule: 'a child under a parent its allowedParents excludes',
      protocol: true,
      code: 'UNALLOWED_PARENT',
      path: at(8),
      payload: edited((byId, all) => {
        byId('details').children = ['count', 'note', 'subheading']
        all.push({ id: 'subheading', component: 'Heading', text: 'Details' })
      }),
    },
    {
      rule: "a child its parent's allowedChildren excludes",
      protocol: true,
      code: 'UNALLOWED_CHILD',
      path: at(0, '/children/4'),
      payload: edited((byId, all) => {
        byId('root').children = ['heading', 'body', 'confirm', 'details', 'stray']
        all.push({ id: 'stray', component: 'Badge', count: { '@path': '/count' } })
      }),
    },
    {
      rule: "a catalogId other than the catalogue's",
      protocol: true,
      code: failed,
      path: '/0/createSurface/catalogId',
      payload: surface(validComponents(), { catalogId: 'urn:other:catalogue' }),
    },
    {
      rule: 'a function call',
      protocol: true,
      code: failed,
      path: at(2, '/text'),
      payload: edited((byId) => {
        byId('body').text = { '@call': 'uppercase', args: { value: 'hours' } }
      }),
    },
    {
      rule: 'a per-component @catalogId',
      protocol: false,
      code: failed,
      path: at(2, '/@catalogId'),
      payload: edited((byId) => {
        byId('body')['@catalogId'] = CATALOG_ID
      }),
    },
    {
      rule: 'a callRendererFunction message',
      protocol: false,
      code: failed,
      path: '/0/callRendererFunction',
      payload: [
        { version: '1.0', callRendererFunction: { functionCallId: 'f1', call: { '@call': 'x' } } },
      ],
    },
    {
      rule: 'an updateComponents message',
      protocol: false,
      code: failed,
      path: '/0/updateComponents',
      payload: [
        {
          version: '1.0',
          updateComponents: {
            surfaceId: 'answer',
            components: [{ id: 'body', component: 'Text', text: 'x' }],
          },
        },
      ],
    },
    {
      rule: 'a binding written { path }',
      protocol: false,
      code: failed,
      path: at(2, '/text'),
      payload: edited((byId) => {
        byId('body').text = { path: '/summary' }
      }),
    },
  ]
}
