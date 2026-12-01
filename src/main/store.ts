import { existsSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { normalizeConfig, validateVmName, type VmConfig } from '@shared/config'
import type { DataPaths } from './paths'

const configFile = (paths: DataPaths, name: string) => join(paths.vms, `${name}.json`)

/**
 * A disk file for a new VM called name that nothing uses yet: not a file in the disks folder
 * (Remove keeps the disk, and a new VM must not boot an old one) and not the disk of another VM
 * that hasn't been started yet. Adds " (2)", " (3)", ... until it is free.
 */
export function freeDiskPath(diskDir: string, name: string, used: string[], exists: (p: string) => boolean = existsSync): string {
  const taken = new Set(used.map((p) => p.toLowerCase()))
  for (let i = 1; ; i++) {
    const p = join(diskDir, i === 1 ? `${name}.qcow2` : `${name} (${i}).qcow2`)
    if (!taken.has(p.toLowerCase()) && !exists(p)) return p
  }
}

/**
 * The QEMU log of the VM called name. Only a name that belongs to a real VM is accepted, the
 * name comes from the renderer and would otherwise reach outside the logs folder.
 */
export function logFile(logsDir: string, vms: VmConfig[], name: string): string {
  const cfg = vms.find((c) => c.name === name)
  if (!cfg) throw new Error(`No VM called "${name}"`)
  return join(logsDir, `${cfg.name}.log`)
}

/**
 * Moves a VM's QEMU log along with a rename, so the Log tab keeps showing it. A log already
 * under the new name was left by a removed VM and gets replaced. Names that aren't valid VM
 * names are ignored, they can't have a log and could point outside the logs folder.
 */
export function moveLog(logsDir: string, from: string, to: string): void {
  if (validateVmName(from) || validateVmName(to) || from === to) return
  const src = join(logsDir, `${from}.log`)
  // renameSync replaces an existing target on Windows, and a case-only rename is the same file
  if (existsSync(src)) renameSync(src, join(logsDir, `${to}.log`))
}

/** Deletes a removed VM's log, so a new VM given the same name doesn't show it */
export function deleteLog(logsDir: string, name: string): void {
  if (validateVmName(name)) return
  const f = join(logsDir, `${name}.log`)
  if (existsSync(f)) unlinkSync(f)
}

export function listConfigs(paths: DataPaths): VmConfig[] {
  return readdirSync(paths.vms)
    .filter((f) => f.toLowerCase().endsWith('.json'))
    .flatMap((f) => {
      try {
        // the legacy app wrote UTF-8 with a BOM, strip it before parsing
        const text = readFileSync(join(paths.vms, f), 'utf8').replace(/^﻿/, '')
        return [normalizeConfig(JSON.parse(text), paths.disks)]
      } catch {
        return [] // one broken file shouldn't hide every other VM
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** a config file for this name is there already, ignoring case like Windows does */
function taken(paths: DataPaths, name: string): boolean {
  const file = `${name}.json`.toLowerCase()
  return existsSync(paths.vms) && readdirSync(paths.vms).some((f) => f.toLowerCase() === file)
}

export function saveConfig(paths: DataPaths, cfg: VmConfig, previousName?: string): VmConfig {
  const err = validateVmName(cfg.name)
  if (err) throw new Error(err)
  const clean = normalizeConfig(cfg, paths.disks)
  const renamed = Boolean(previousName) && previousName !== clean.name
  if (renamed && validateVmName(previousName!)) throw new Error(`No VM called "${previousName}"`)
  // kali -> Kali is the same file on Windows: it isn't taken by another VM, and the old file
  // must not be deleted afterwards, renaming the temp file over it already gave it the new case
  const caseOnly = renamed && previousName!.toLowerCase() === clean.name.toLowerCase()
  const target = configFile(paths, clean.name)
  if (renamed && !caseOnly && existsSync(target)) {
    throw new Error(`A VM called "${clean.name}" already exists`)
  }
  // a new VM. On Windows kali.json is Kali.json, writing it would replace that VM's settings
  if (!previousName && taken(paths, clean.name)) {
    throw new Error(`A VM called "${clean.name}" already exists`)
  }
  // write to a temp file first so a crash never leaves a half-written config
  const tmp = `${target}.tmp`
  writeFileSync(tmp, JSON.stringify(clean, null, 2), 'utf8')
  renameSync(tmp, target)
  if (renamed && !caseOnly) {
    const old = configFile(paths, previousName!)
    if (existsSync(old)) unlinkSync(old)
  }
  return clean
}

export function deleteConfig(paths: DataPaths, name: string): void {
  if (validateVmName(name)) throw new Error(`No VM called "${name}"`)
  const f = configFile(paths, name)
  if (existsSync(f)) unlinkSync(f)
}
