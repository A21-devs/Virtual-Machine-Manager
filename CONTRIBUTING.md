# Contributing

Thanks for wanting to help. Bug reports, small fixes and features from the issue list are all welcome.

## Setup

You need Windows 10/11, Node.js 24+ and (for running real VMs) QEMU for Windows.

```bash
npm install
npx install-electron --no   # downloads the Electron binary if npm skipped it
npm run dev                 # the app
npm run dev:web             # the UI alone in a browser with a fake backend, no QEMU needed
```

`npm run dev:web` serves the UI at http://localhost:5199 with three made-up VMs (Kali, Parrot Home, Windows 11) from `src/renderer/src/mockApi.ts`. Some states only come up when something has gone wrong, so the mock can show them from a query parameter instead:

- `?held=<VM name>` shows that VM as held because its disk isn't back, like after a failed linked clone: Power on is disabled with the reason, and the red startup note with its Show in folder button appears. For example http://localhost:5199/?held=Kali
- `?clonefail` makes every linked clone fail the way it does when the source's disk can't be moved back: the clone dialog shows the error with a Show in folder button, and the source VM is held afterwards.
- `?full` makes the free space check refuse every Save state and session profile of a running VM, so the toast with Save anyway shows. Save anyway goes through.

If you add a switch like this to the mock, list it here too.

## Before you open a PR

- `npm run typecheck` and `npm test` pass
- if you touched how QEMU is started or talked to, run `npm run test:qemu` too (boots a tiny VM, needs QEMU)
- UI changes: add a before/after screenshot to the PR (`npm run dev:web` is the quickest way to get one)
- keep PRs small and about one thing. Link the issue with `Closes #N`

## Ground rules

- Never commit VM data (disks, ISOs). `.gitignore` already blocks the usual extensions.
- Tests must not touch a real `%USERPROFILE%\VMs`. Use a temp folder.
- Everything the renderer can do goes through `src/preload`. Don't turn on `nodeIntegration`.

## Where to start

Issues labelled [first issue](https://github.com/A21-devs/Virtual-Machine-Manager/labels/first%20issue) are small and don't need much context. Comment on one if you're picking it up so nobody doubles up.
