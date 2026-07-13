import { describe, it, expect } from 'vitest'
import { isStableClass, isStableId } from '../../src/content/lib/stability'

describe('isStableClass', () => {
  it.each(['cta', 'pricing-card', 'btn-primary', 'nav__item', 'text-red-500'])(
    'accepts semantic/utility class %s', (c) => expect(isStableClass(c)).toBe(true))

  it.each(['css-1x2y3z', '_button_x8f2k_1', 'sc-bdVaJa', 'jsx-2903486213', 'emotion-0',
           'MuiButton-root-x9d2f1', 'svelte-1a2b3c'])(
    'rejects hashed class %s', (c) => expect(isStableClass(c)).toBe(false))
})

describe('isStableId', () => {
  it.each(['main-nav', 'pricing', 'submit-button'])(
    'accepts semantic id %s', (id) => expect(isStableId(id)).toBe(true))

  it.each(['ember123', 'radix-:r1:', ':r5:', 'react-select-2-input', 'downshift-0-item-3',
           'a1b2c3d4e5f6'])(
    'rejects generated id %s', (id) => expect(isStableId(id)).toBe(false))
})
