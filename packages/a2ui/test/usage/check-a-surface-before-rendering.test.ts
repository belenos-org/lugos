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
  it('given a surface that uses bindings, an action with context values of every kind, accessibility and extensions, when checkMessages checks it, then it returns no error', () => {
    const errors = checkMessages(
      catalog,
      surface([
        {
          id: 'root',
          component: 'Card',
          title: { '@path': '/title' },
          children: ['hours', 'confirm'],
          '@metadata': { extensions: { trace_id: 'abc' } },
        },
        {
          id: 'hours',
          component: 'Text',
          text: 'Open from 8:00.',
          '@accessibility': { label: 'Hours', live: 'assertive', hidden: false },
        },
        {
          id: 'confirm',
          component: 'Button',
          child: 'confirm_label',
          action: {
            event: {
              name: 'confirm',
              userMessage: 'I confirm',
              context: { day: { '@path': '/day' }, guests: 2, urgent: true, note: 'window' },
            },
          },
        },
        { id: 'confirm_label', component: 'Text', text: 'Confirm' },
      ]),
    )
    expectTypeOf(errors).toEqualTypeOf<A2uiError[]>()
    expect(errors).toEqual([])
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

    // @ts-expect-error: the codes are A2UI's own three.
    const unknown: A2uiErrorCode = 'NOT_FOUND'
    expect(unknown).toBe('NOT_FOUND')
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
})
