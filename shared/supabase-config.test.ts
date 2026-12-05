import { describe, expect, it } from 'vitest'
import { resolveSupabaseConfig } from './supabase-config'

const PROJECT_URL = 'https://abcdefghijklmnop.supabase.co'
const PUBLISHABLE_KEY = 'sb_publishable_abcdefghijklmnopqrstuv'

describe('resolveSupabaseConfig', () => {
  it('treats an empty configuration as "no problem to report"', () => {
    expect(resolveSupabaseConfig(undefined, undefined)).toEqual({ ok: false, problem: null })
    expect(resolveSupabaseConfig('', '  ')).toEqual({ ok: false, problem: null })
  })

  it('accepts a real project URL and key, trimming whitespace', () => {
    const result = resolveSupabaseConfig(` ${PROJECT_URL} `, ` ${PUBLISHABLE_KEY}\n`)
    expect(result).toEqual({ ok: true, config: { url: PROJECT_URL, anonKey: PUBLISHABLE_KEY } })
  })

  it('normalises a trailing slash to the bare origin used for OAuth', () => {
    const result = resolveSupabaseConfig(`${PROJECT_URL}/`, PUBLISHABLE_KEY)
    expect(result.ok && result.config.url).toBe(PROJECT_URL)
  })

  it('rejects the example placeholder URL', () => {
    const result = resolveSupabaseConfig('https://your-project-ref.supabase.co', PUBLISHABLE_KEY)
    expect(result.ok).toBe(false)
    expect(!result.ok && result.problem).toMatch(/example value/)
  })

  it('rejects the example placeholder anon key', () => {
    const result = resolveSupabaseConfig(PROJECT_URL, 'your-anon-or-publishable-key')
    expect(result.ok).toBe(false)
    expect(!result.ok && result.problem).toMatch(/VITE_SUPABASE_ANON_KEY/)
  })

  it('reports which value is missing', () => {
    const noUrl = resolveSupabaseConfig(undefined, PUBLISHABLE_KEY)
    const noKey = resolveSupabaseConfig(PROJECT_URL, undefined)
    expect(!noUrl.ok && noUrl.problem).toMatch(/VITE_SUPABASE_URL is missing/)
    expect(!noKey.ok && noKey.problem).toMatch(/VITE_SUPABASE_ANON_KEY is missing/)
  })

  it('rejects a URL carrying a path', () => {
    const result = resolveSupabaseConfig(`${PROJECT_URL}/rest/v1`, PUBLISHABLE_KEY)
    expect(!result.ok && result.problem).toMatch(/origin only/)
  })

  it('rejects plain http for a remote host but allows loopback for local tests', () => {
    const remote = resolveSupabaseConfig('http://abc.supabase.co', PUBLISHABLE_KEY)
    expect(!remote.ok && remote.problem).toMatch(/https/)

    const loopback = resolveSupabaseConfig('http://127.0.0.1:54321', 'anon-test-key')
    expect(loopback).toEqual({
      ok: true,
      config: { url: 'http://127.0.0.1:54321', anonKey: 'anon-test-key' },
    })
  })
})
