import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MODEL_PROVIDERS } from './providers'

/**
 * The database has its own list of allowed providers, and the app has the
 * catalog above. When they drifted, adding Claude and Gemini to the catalog
 * without applying the matching migration made every such key fail with a CHECK
 * violation — so the two lists are compared here instead of in production.
 */
const MIGRATIONS = join(process.cwd(), 'supabase', 'migrations')

function latestProviderConstraint(): string {
  const files = readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith('.sql'))
    .sort()

  let list = ''
  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS, file), 'utf8')
    const match = /user_ai_keys_provider_check[\s\S]{0,240}?check \(provider in \(([^)]*)\)\)/i.exec(sql)
    if (match?.[1]) list = match[1]
  }
  return list
}

describe('user_ai_keys provider constraint', () => {
  it('is declared by a migration', () => {
    expect(latestProviderConstraint()).not.toBe('')
  })

  it('accepts every provider the catalog offers', () => {
    const list = latestProviderConstraint()
    for (const provider of MODEL_PROVIDERS) {
      expect(list).toContain(`'${provider.id}'`)
    }
  })

  it('offers no provider the database would refuse', () => {
    const list = latestProviderConstraint()
    const allowed = [...list.matchAll(/'([a-z-]+)'/g)].map((match) => match[1])
    expect(allowed.length).toBeGreaterThan(0)
    for (const id of allowed) {
      expect(MODEL_PROVIDERS.some((provider) => provider.id === id)).toBe(true)
    }
  })
})
