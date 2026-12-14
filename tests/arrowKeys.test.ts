import { describe, expect, it } from 'vitest'
import { arrowIndex } from '../src/renderer/src/util'

describe('arrowIndex', () => {
  it('moves one step with the arrow keys', () => {
    expect(arrowIndex('ArrowDown', 1, 4)).toBe(2)
    expect(arrowIndex('ArrowRight', 1, 4)).toBe(2)
    expect(arrowIndex('ArrowUp', 1, 4)).toBe(0)
    expect(arrowIndex('ArrowLeft', 1, 4)).toBe(0)
  })

  it('goes to the ends with Home and End', () => {
    expect(arrowIndex('Home', 2, 4)).toBe(0)
    expect(arrowIndex('End', 0, 4)).toBe(3)
  })

  it('stops at the ends of a list, goes round in a radio group', () => {
    expect(arrowIndex('ArrowDown', 3, 4)).toBe(3)
    expect(arrowIndex('ArrowUp', 0, 4)).toBe(0)
    expect(arrowIndex('ArrowRight', 3, 4, { wrap: true })).toBe(0)
    expect(arrowIndex('ArrowLeft', 0, 4, { wrap: true })).toBe(3)
  })

  it('leaves Left and Right alone in a vertical list', () => {
    expect(arrowIndex('ArrowLeft', 1, 4, { vertical: true })).toBeNull()
    expect(arrowIndex('ArrowRight', 1, 4, { vertical: true })).toBeNull()
    expect(arrowIndex('ArrowDown', 1, 4, { vertical: true })).toBe(2)
  })

  it('ignores other keys, so Tab and Enter keep working', () => {
    expect(arrowIndex('Tab', 1, 4)).toBeNull()
    expect(arrowIndex('Enter', 1, 4)).toBeNull()
    expect(arrowIndex('a', 1, 4)).toBeNull()
  })

  it('picks an end when nothing is chosen, and does nothing in an empty group', () => {
    expect(arrowIndex('ArrowDown', -1, 4)).toBe(0)
    expect(arrowIndex('ArrowUp', -1, 4)).toBe(3)
    expect(arrowIndex('ArrowDown', 0, 0)).toBeNull()
  })
})
