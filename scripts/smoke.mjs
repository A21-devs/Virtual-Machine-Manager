// Starts the real Electron app hidden (VMM_SMOKE=1) against an empty temp data folder and
// checks it reports SMOKE OK. Usage: node scripts/smoke.mjs [path to a packaged .exe]
// Without an exe it runs the dev build in out/ through the electron package.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const exe = process.argv[2]
const root = mkdtempSync(join(tmpdir(), 'vmm-smoke-'))
const env = { ...process.env, VMM_SMOKE: '1', VMM_DATA_ROOT: root }
delete env.ELECTRON_RUN_AS_NODE

const [cmd, args] = exe ? [exe, []] : [createRequire(import.meta.url)('electron'), ['.']]
const child = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
let out = ''
child.stdout.on('data', (d) => (out += d))
child.stderr.on('data', (d) => (out += d))

const timer = setTimeout(() => {
  console.error('Smoke test timed out after 60 s')
  child.kill()
}, 60_000)

const cleanUp = () => {
  clearTimeout(timer)
  rmSync(root, { recursive: true, force: true })
}

// a wrong exe path: spawn reports it here and 'exit' never comes
child.on('error', (e) => {
  cleanUp()
  console.error(`Couldn't start ${cmd}: ${e.message}`)
  process.exit(1)
})

child.on('exit', (code) => {
  cleanUp()
  const line = out.split(/\r?\n/).find((l) => l.startsWith('SMOKE '))
  console.log(line ?? out.trim())
  process.exit(code === 0 && line?.startsWith('SMOKE OK') ? 0 : 1)
})
