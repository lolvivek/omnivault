import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { MODEL_PROVIDERS } from './providers'

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '..', 'supabase', 'migrations')

/**
 * The catalog in `providers.ts` and the CHECK constraint on `user_ai_keys` are
 * the same list written twice, once in TypeScript and once in SQL. They drifted
 * twice: the database kept rejecting keys for a provider the API had already
 * started offering, which reached the user as a failed save with no useful
 * reason. A migration cannot import the catalog, so this test reads the newest
 * constraint out of the migrations and compares the two sets instead.
 */
function constrainedProviders(): string[] {
  const files = readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith('.sql'))
    .sort()

  let newest: string[] | null = null
  const constraint = /check\s*\(\s*provider\s+in\s*\(([^)]*)\)\s*\)/gi

  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS, file), 'utf8')
    // Storage providers have their own column and their own constraint.
    if (!sql.includes('user_ai_keys')) continue
    for (const match of sql.matchAll(constraint)) {
      newest = [...match[1].matchAll(/'([^']+)'/g)].map((quoted) => quoted[1])
    }
  }

  if (!newest) {
    throw new Error('No CHECK constraint for user_ai_keys.provider found in supabase/migrations.')
  }
  return newest
}

describe('model provider catalog', () => {
  it('matches the CHECK constraint the database enforces', () => {
    const catalog = MODEL_PROVIDERS.map((provider) => provider.id).sort()
    const constraint = constrainedProviders().sort()

    expect(
      constraint,
      'Add a migration that widens user_ai_keys_provider_check, or remove the entry from shared/providers.ts.',
    ).toEqual(catalog)
  })
})
