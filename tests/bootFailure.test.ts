import { describe, expect, it } from 'vitest'
import { bootFailure } from '../src/main/vmRunner'

describe('bootFailure', () => {
  it('passes QEMU stderr through, or the exit code when there is none', () => {
    expect(bootFailure('  qemu: could not open disk \n', 1, false)).toBe('qemu: could not open disk')
    expect(bootFailure('', 1, false)).toBe('QEMU exited with code 1')
  })

  it('points at the Sound setting when the audio backend failed', () => {
    const msg = bootFailure("qemu-system-x86_64.exe: -audiodev dsound,id=snd0: Could not init `dsound' audio driver", 1, true)
    expect(msg).toMatch(/Turn off Sound on the Hardware tab/)
    expect(msg).toMatch(/Could not init `dsound'/)
  })

  it('leaves audio errors alone when sound is off', () => {
    // only reachable through extra args, the user put the audio device there themselves
    expect(bootFailure('audio: no driver', 1, false)).toBe('audio: no driver')
  })
})
