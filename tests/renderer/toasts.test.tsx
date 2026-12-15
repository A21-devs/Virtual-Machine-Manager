import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useToasts } from '@renderer/components/Toasts'

describe('useToasts', () => {
  it('closes ok and info toasts after 3.5 s', () => {
    vi.useFakeTimers()
    const { result } = renderHook(() => useToasts())
    act(() => {
      result.current.push('ok', 'Saved')
      result.current.push('info', 'Heads up')
    })
    expect(result.current.items.map((t) => t.title)).toEqual(['Saved', 'Heads up'])
    act(() => vi.advanceTimersByTime(3499))
    expect(result.current.items).toHaveLength(2)
    act(() => vi.advanceTimersByTime(1))
    expect(result.current.items).toEqual([])
  })

  it('keeps errors until they are closed', () => {
    vi.useFakeTimers()
    const { result } = renderHook(() => useToasts())
    act(() => result.current.push('error', 'Could not start Kali'))
    act(() => vi.advanceTimersByTime(60_000))
    expect(result.current.items).toHaveLength(1)
    act(() => result.current.dismiss(result.current.items[0].id))
    expect(result.current.items).toEqual([])
  })

  it('keeps a sticky toast that is not an error (#174)', () => {
    vi.useFakeTimers()
    const { result } = renderHook(() => useToasts())
    act(() => {
      result.current.push('info', 'Moved the disk back', 'Kali can start again.', { sticky: true })
      result.current.push('ok', 'Saved')
    })
    act(() => vi.advanceTimersByTime(60_000))
    expect(result.current.items.map((t) => t.title)).toEqual(['Moved the disk back'])
  })

  it("closing a toast early doesn't close a later one when its timer runs out", () => {
    vi.useFakeTimers()
    const { result } = renderHook(() => useToasts())
    act(() => result.current.push('ok', 'First'))
    act(() => result.current.dismiss(result.current.items[0].id))
    act(() => vi.advanceTimersByTime(1000))
    act(() => result.current.push('ok', 'Second'))
    // First's timer runs out here, Second has 1 s left
    act(() => vi.advanceTimersByTime(2500))
    expect(result.current.items.map((t) => t.title)).toEqual(['Second'])
  })
})
