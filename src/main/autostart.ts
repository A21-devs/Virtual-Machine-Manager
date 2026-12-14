import type { VmConfig } from '@shared/config'
import type { AutostartIssue, StartResult } from '@shared/ipc'

/**
 * Starts every VM marked for auto-start, one after another so they don't all fight
 * over the disk at once. A VM that fails doesn't stop the rest. What the user has to hear
 * about (VMs that didn't start, ones that started with a warning) goes to onIssue as soon as
 * that VM is done, not after the last one, and is returned as well.
 */
export async function runAutostart(
  configs: VmConfig[],
  startVm: (name: string, resume: boolean) => Promise<StartResult>,
  onIssue: (issue: AutostartIssue) => void = () => undefined
): Promise<AutostartIssue[]> {
  const issues: AutostartIssue[] = []
  const report = (issue: AutostartIssue) => {
    issues.push(issue)
    onIssue(issue)
  }
  for (const cfg of configs.filter((c) => c.autostart)) {
    try {
      const r = await startVm(cfg.name, cfg.resumeLast)
      if (r.warning) report({ name: cfg.name, warning: r.warning })
    } catch (e) {
      report({ name: cfg.name, error: e instanceof Error ? e.message : String(e) })
    }
  }
  return issues
}
