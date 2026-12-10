import { describe, expect, it } from 'vitest'
import { PreviewCache } from '../src/main/preview'

function counting() {
  const calls: string[] = []
  const cache = new PreviewCache((png) => {
    calls.push(png.toString())
    return `data:image/jpeg;base64,${Buffer.from(`small ${png.toString()} ${calls.length}`).toString('base64')}`
  })
  return { cache, calls }
}

describe('live preview cache', () => {
  it('scales a new picture and hands back the very same string for the same bytes', () => {
    const { cache, calls } = counting()
    const a = cache.get('Kali', Buffer.from('frame 1'))
    const b = cache.get('Kali', Buffer.from('frame 1'))
    expect(b).toBe(a)
    expect(calls).toEqual(['frame 1'])
  })

  it('scales again when the screen changed', () => {
    const { cache, calls } = counting()
    const a = cache.get('Kali', Buffer.from('frame 1'))
    const b = cache.get('Kali', Buffer.from('frame 2'))
    expect(b).not.toBe(a)
    expect(calls).toEqual(['frame 1', 'frame 2'])
  })

  it('keeps one picture per VM, two VMs with the same screen are both scaled once', () => {
    const { cache, calls } = counting()
    cache.get('Kali', Buffer.from('boot'))
    cache.get('Debian', Buffer.from('boot'))
    cache.get('Kali', Buffer.from('boot'))
    expect(calls).toHaveLength(2)
  })

  it('forgets a VM that was turned off', () => {
    const { cache, calls } = counting()
    cache.get('Kali', Buffer.from('frame 1'))
    cache.forget('Kali')
    cache.get('Kali', Buffer.from('frame 1'))
    expect(calls).toHaveLength(2)
  })
})
