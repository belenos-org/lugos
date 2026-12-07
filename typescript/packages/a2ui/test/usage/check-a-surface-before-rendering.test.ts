// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: check A2UI messages against the catalogue before a renderer sees them, and read the
// errors. The guide prints three errors without asserting them:
// https://github.com/belenos-org/lugos/blob/main/docs/guides/a2ui.md#failure-cases
import { type A2uiError, type A2uiErrorCode, checkMessages, readCatalog } from '@lugos/a2ui'
import type { JsonValue } from '@lugos/core'
import { describe, expect, expectTypeOf, it } from 'vitest'

const common = (name: string) => ({ $ref: `common_types.json#/$defs/${name}` })

// A card at the top holds texts, a button and groups; a button holds only its Text label.
const catalog = readCatalog({
  catalogId: 'example.com:hours',
  components: {
    Card: {
      allowedParents: ['Surface'],
      allowedChildren: ['Text', 'Button', 'Group'],
      properties: {
        component: { const: 'Card' },
        title: common('DynamicString'),
        children: common('ChildList'),
      },
      required: ['component', 'children'],
    },
    Text: {
      allowedParents: ['Card', 'Button', 'Group'],
      properties: { component: { const: 'Text' }, text: common('DynamicString') },
      required: ['component', 'text'],
    },
    Icon: {
      allowedParents: ['Card', 'Button'],
      properties: { component: { const: 'Icon' }, name: { type: 'string' } },
      required: ['component', 'name'],
    },
    Button: {
      allowedParents: ['Card'],
      allowedChildren: ['Text'],
      properties: {
        component: { const: 'Button' },
        child: common('ComponentId'),
        action: common('Action'),
      },
      required: ['component', 'child', 'action'],
    },
    Group: {
      allowedParents: ['Card', 'Group'],
      properties: { component: { const: 'Group' }, children: common('ChildList') },
      required: ['component', 'children'],
    },
  },
})

/** The a2ui_operations list of one surface, as a tool's render would build it. */
const surface = (components: JsonValue[]): JsonValue[] => [
  {
    version: '1.0',
    createSurface: {
      surfaceId: 'hours',
      catalogId: 'example.com:hours',
      components,
      dataModel: { title: 'Opening hours', day: 'monday' },
    },
  },
]

describe('check a surface before rendering', () => {
  it('given a surface that uses bindings, a non-ASCII id, an action with context values of every kind, accessibility and extensions, when checkMessages checks it, then it returns no error; with the smallest catalogue, one Text with a string text, a text that is not a string is the only error', () => {
    const errors = checkMessages(
      catalog,
      surface([
        {
          id: 'root',
          component: 'Card',
          title: { '@path': '/title' },
          children: ['hours', 'café', 'confirm'],
          '@metadata': { extensions: { trace_id: 'abc' } },
        },
        {
          id: 'hours',
          component: 'Text',
          text: 'Open from 8:00.',
          '@accessibility': { label: { '@path': '/title' }, live: 'assertive', hidden: false },
        },
        // Ids are Unicode identifiers: a letter or _ first, then letters, digits or _.
        { id: 'café', component: 'Text', text: 'Coffee from 7:00.' },
        {
          id: 'confirm',
          component: 'Button',
          child: 'confirm_label',
          action: {
            event: {
              name: 'confirm',
              userMessage: { '@path': '/title' },
              context: { day: { '@path': '/day' }, guests: 2, urgent: true, note: 'window' },
            },
          },
        },
        { id: 'confirm_label', component: 'Text', text: 'Confirm' },
      ]),
    )
    expectTypeOf(errors).toEqualTypeOf<A2uiError[]>()
    expect(errors).toEqual([])

    // The smallest catalogue: one Text component with a string text property. allowedParents,
    // allowedChildren and the common types are optional; an empty list of errors means valid.
    const texts = readCatalog({
      catalogId: 'example.com:texts',
      components: {
        Text: {
          properties: { component: { const: 'Text' }, text: { type: 'string' } },
          required: ['component', 'text'],
        },
      },
    })
    const message = (text: JsonValue): JsonValue[] => [
      {
        version: '1.0',
        createSurface: {
          surfaceId: 'hello',
          catalogId: 'example.com:texts',
          components: [{ id: 'root', component: 'Text', text }],
        },
      },
    ]
    expect(checkMessages(texts, message('Hello.'))).toEqual([])
    expect(checkMessages(texts, message(42))).toMatchObject([
      { code: 'VALIDATION_FAILED', surfaceId: 'hello', path: '/0/createSurface/components/0/text' },
    ])
  })

  it('given surfaces that each break one rule of the catalogue or of the tree, when checkMessages checks each, then it returns that error with its A2UI code, the surface id and a JSON Pointer to the faulty place', () => {
    const at = (index: number, rest = '') => `/0/createSurface/components/${index}${rest}`
    const root = (...children: string[]) => ({ id: 'root', component: 'Card', children })
    const cases: { rule: string; components: JsonValue[]; code: A2uiErrorCode; path: string }[] = [
      {
        rule: 'a component the catalogue does not declare',
        components: [root('map'), { id: 'map', component: 'Map', url: 'harbour.png' }],
        code: 'VALIDATION_FAILED',
        path: at(1, '/component'),
      },
      {
        rule: 'a missing required property',
        components: [root('hours'), { id: 'hours', component: 'Text' }],
        code: 'VALIDATION_FAILED',
        path: at(1, '/text'),
      },
      {
        rule: 'an extension key that is not an identifier',
        components: [{ ...root(), '@metadata': { extensions: { 'trace-id': 'abc' } } }],
        code: 'VALIDATION_FAILED',
        path: at(0, '/@metadata/extensions/trace-id'),
      },
      {
        rule: 'an id that starts with a digit',
        components: [root('1st'), { id: '1st', component: 'Text', text: 'Open from 8:00.' }],
        code: 'VALIDATION_FAILED',
        path: at(1, '/id'),
      },
      {
        rule: 'an entry that is not a component',
        components: [root(), 'Open from 8:00.'],
        code: 'VALIDATION_FAILED',
        path: at(1),
      },
      {
        rule: 'a binding written { path } instead of { "@path" }',
        components: [root('hours'), { id: 'hours', component: 'Text', text: { path: '/title' } }],
        code: 'VALIDATION_FAILED',
        path: at(1, '/text'),
      },
      {
        rule: '@metadata holding anything but extensions',
        components: [{ ...root(), '@metadata': { trace: 'abc' } }],
        code: 'VALIDATION_FAILED',
        path: at(0, '/@metadata/trace'),
      },
      {
        rule: 'a component without an id',
        components: [root(), { component: 'Text', text: 'Open from 8:00.' }],
        code: 'VALIDATION_FAILED',
        path: at(1, '/id'),
      },
      {
        rule: 'no component with the id root',
        components: [{ id: 'main', component: 'Card', children: [] }],
        code: 'VALIDATION_FAILED',
        path: '/0/createSurface/components',
      },
      {
        rule: 'two components with the same id',
        components: [
          root('hours'),
          { id: 'hours', component: 'Text', text: 'Open from 8:00.' },
          { id: 'hours', component: 'Text', text: 'Closed on Sunday.' },
        ],
        code: 'VALIDATION_FAILED',
        path: at(2, '/id'),
      },
      {
        rule: 'a component no parent holds',
        components: [root(), { id: 'lost', component: 'Text', text: 'Nobody holds me.' }],
        code: 'VALIDATION_FAILED',
        path: at(1),
      },
      {
        rule: 'a cycle of children',
        components: [
          root('more'),
          { id: 'more', component: 'Group', children: ['again'] },
          { id: 'again', component: 'Group', children: ['more'] },
        ],
        code: 'VALIDATION_FAILED',
        path: at(2, '/children/0'),
      },
      {
        rule: 'a child reference to no component',
        components: [root('hours', 'ghost'), { id: 'hours', component: 'Text', text: 'Hi' }],
        code: 'VALIDATION_FAILED',
        path: at(0, '/children/1'),
      },
      {
        rule: 'an action event without a name',
        components: [
          root('go'),
          { id: 'go', component: 'Button', child: 'label', action: { event: {} } },
          { id: 'label', component: 'Text', text: 'Go' },
        ],
        code: 'VALIDATION_FAILED',
        path: at(1, '/action/event/name'),
      },
      {
        rule: "a child its parent's allowedChildren excludes",
        components: [
          root('go'),
          { id: 'go', component: 'Button', child: 'arrow', action: { event: { name: 'go' } } },
          { id: 'arrow', component: 'Icon', name: 'arrow' },
        ],
        code: 'UNALLOWED_CHILD',
        path: at(1, '/child'),
      },
      {
        rule: 'a child under a parent its allowedParents excludes',
        components: [
          root('more'),
          { id: 'more', component: 'Group', children: ['go'] },
          { id: 'go', component: 'Button', child: 'label', action: { event: { name: 'go' } } },
          { id: 'label', component: 'Text', text: 'Go' },
        ],
        code: 'UNALLOWED_PARENT',
        path: at(2),
      },
    ]
    const found = cases.map(({ rule, components }) => ({
      rule,
      errors: checkMessages(catalog, surface(components)).map(({ code, surfaceId, path }) => ({
        code,
        surfaceId,
        path,
      })),
    }))
    expect(found).toEqual(
      cases.map(({ rule, code, path }) => ({ rule, errors: [{ code, surfaceId: 'hours', path }] })),
    )

    // The codes are A2UI's own three.
    expectTypeOf<'NOT_FOUND'>().not.toMatchTypeOf<A2uiErrorCode>()
  })

  it('given a2ui_operations lists that are not exactly one createSurface message, when checkMessages checks each, then it returns VALIDATION_FAILED errors whose paths name the faulty message or field', () => {
    const components = [{ id: 'root', component: 'Card', children: [] }]
    const createSurface = { surfaceId: 'hours', catalogId: 'example.com:hours', components }
    const message = { version: '1.0', createSurface }
    const cases: { list: JsonValue[]; paths: string[] }[] = [
      { list: [message, message], paths: [''] },
      { list: ['createSurface'], paths: ['/0'] },
      { list: [{ ...message, version: '0.9' }], paths: ['/0/version'] },
      {
        list: [
          { version: '1.0', createSurface: { ...createSurface, catalogId: 'example.com:menu' } },
        ],
        paths: ['/0/createSurface/catalogId'],
      },
      { list: [{ version: '1.0' }], paths: ['/0/createSurface'] },
      {
        list: [{ version: '1.0', createSurface: { catalogId: 'example.com:hours', components } }],
        paths: ['/0/createSurface/surfaceId'],
      },
      {
        // theme belongs to A2UI's createSurface, but lugos refuses it.
        list: [{ version: '1.0', createSurface: { ...createSurface, theme: { primary: '#000' } } }],
        paths: ['/0/createSurface/theme'],
      },
      {
        list: [{ version: '1.0', createSurface: { surfaceId: 'hours' } }],
        paths: ['/0/createSurface/catalogId', '/0/createSurface/components'],
      },
    ]
    for (const { list, paths } of cases) {
      const errors = checkMessages(catalog, list)
      expect(errors.map((error) => error.path)).toEqual(paths)
      expect(errors.every((error) => error.code === 'VALIDATION_FAILED')).toBe(true)
    }
  })

  it('given a dataModel holding Infinity, a Date, or values nested past the bound of 64 levels, when checkMessages checks each, then it returns VALIDATION_FAILED at the place of the value that is not JSON data', () => {
    const withData = (dataModel: { [key: string]: unknown }): unknown[] => [
      {
        version: '1.0',
        createSurface: {
          surfaceId: 'hours',
          catalogId: 'example.com:hours',
          components: [{ id: 'root', component: 'Card', children: [] }],
          dataModel,
        },
      },
    ]
    const paths = (dataModel: { [key: string]: unknown }) =>
      checkMessages(catalog, withData(dataModel)).map(({ code, path }) => ({ code, path }))
    // A render that computes a value or copies a Date writes data a client cannot parse.
    expect(paths({ open: 8 / 0 })).toEqual([
      { code: 'VALIDATION_FAILED', path: '/0/createSurface/dataModel/open' },
    ])
    expect(paths({ day: new Date(0) })).toEqual([
      { code: 'VALIDATION_FAILED', path: '/0/createSurface/dataModel/day' },
    ])

    // The bound counts from the tool output { a2ui_operations }, where dataModel sits 4 levels
    // down: 60 more levels inside it are accepted; with 61, the value 64 levels down is refused.
    const nested = (levels: number) => {
      let value: unknown = 'leaf'
      for (let level = 1; level < levels; level += 1) value = { next: value }
      return { next: value }
    }
    expect(paths(nested(60))).toEqual([])
    expect(paths(nested(61))).toEqual([
      { code: 'VALIDATION_FAILED', path: `/0/createSurface/dataModel${'/next'.repeat(60)}` },
    ])
  })
})
