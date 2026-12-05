import { mkdir } from 'node:fs/promises'
import { build } from 'esbuild'

await mkdir('dist-api', { recursive: true })

await build({
  entryPoints: ['worker/index.ts'],
  outfile: 'dist-api/worker.js',
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  logLevel: 'info',
})
