import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['worker/**/*.test.ts', 'shared/**/*.test.ts'],
    testTimeout: 20000,
  },
})
