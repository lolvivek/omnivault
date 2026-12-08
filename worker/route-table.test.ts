import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { isRegisteredRoute } from './app'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** The modules that call the API, and so define what the server must serve. */
const CLIENTS = ['src/lib/api.ts', 'src/lib/chat.ts', 'src/lib/storage-engine.ts']

/** A path parameter is always an account, thread, task or file id. */
const SAMPLE_ID = '11111111-1111-4111-8111-111111111111'

/**
 * Reads the `/api/...` literals out of a client module and fills in the parts
 * that a variable supplies.
 *
 * The storage API once shipped with the pages calling routes the server had
 * never registered: every request answered 404, and nothing caught it because
 * the server's own route list and the dispatch chain were checked separately.
 * This test compares the paths the client asks for with the one route table.
 */
function requestPaths(file: string): string[] {
  const source = readFileSync(join(ROOT, file), 'utf8')
  const paths: string[] = []

  for (const match of source.matchAll(/(['"`])(\/api\/[^'"`]*)\1/g)) {
    const pathname = match[2].split('?')[0]
    const filled = pathname
      // `${accountId}` after a slash is a path parameter.
      .replace(/(?<=\/)\$\{[^}]*\}/g, SAMPLE_ID)
      // `${query}` glued to the path is a query string already dropped above.
      .replace(/\$\{[^}]*\}/g, '')
    paths.push(filled)
  }

  return paths
}

describe('route table', () => {
  it('serves every path the client sources request', () => {
    const missing: string[] = []
    for (const file of CLIENTS) {
      for (const path of requestPaths(file)) {
        if (!isRegisteredRoute(path)) missing.push(`${path} (${file})`)
      }
    }

    expect(
      missing,
      'Register the path in the ROUTES table in worker/app.ts, or stop calling it from the client.',
    ).toEqual([])
  })
})
