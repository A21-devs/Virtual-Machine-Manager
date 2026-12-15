import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// `npm run test:qemu` also runs the integration tests that boot a real (headless) VM
const withQemu = process.env.QEMU_IT === '1'

export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared'), '@renderer': resolve('src/renderer/src') } },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          include: withQemu ? ['tests/*.test.ts', 'tests/integration/**/*.test.ts'] : ['tests/*.test.ts'],
          environment: 'node',
          testTimeout: withQemu ? 60000 : 5000
        }
      },
      {
        // React components in a fake DOM, with the browser mock from mockApi.ts as window.vmm
        extends: true,
        plugins: [react()],
        test: {
          name: 'renderer',
          include: ['tests/renderer/**/*.test.tsx'],
          environment: 'jsdom',
          setupFiles: ['tests/renderer/setup.ts'],
          // the components import styles.css through App/main only, but a stray import shouldn't fail a test
          css: false,
          testTimeout: 5000
        }
      }
    ]
  }
})
