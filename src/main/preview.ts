import { createHash } from 'node:crypto'

/** The preview box is at most 380 CSS px wide (.summary in styles.css). 960 covers it at 250% display scaling. */
export const PREVIEW_WIDTH = 960

/** turns a full-size PNG screendump into the data URL the preview shows */
export type PreviewScaler = (png: Buffer) => string

/**
 * The live preview asks for the screen every 2 s. QEMU only does full-size PNGs, 1-3 MB for a
 * 1080p guest, and all of that went over IPC as base64 for a box 380 px wide. This scales it
 * down once in the main process, and remembers the last picture per VM by the PNG's hash: an
 * idle screen gives the same bytes, so it skips the scaling and hands back the very same string,
 * which React doesn't re-render for.
 */
export class PreviewCache {
  private last = new Map<string, { hash: string; url: string }>()

  constructor(private readonly scale: PreviewScaler) {}

  get(name: string, png: Buffer): string {
    const hash = createHash('sha1').update(png).digest('hex')
    const hit = this.last.get(name)
    if (hit?.hash === hash) return hit.url
    const url = this.scale(png)
    this.last.set(name, { hash, url })
    return url
  }

  /** the VM is off, its last picture isn't needed */
  forget(name: string): void {
    this.last.delete(name)
  }
}
