import { describe, expect, it } from 'vitest'
import { describePostgrestFailure } from './supabase-rest'

function body(payload: Record<string, unknown>): string {
  return JSON.stringify(payload)
}

describe('describePostgrestFailure', () => {
  it('names an unapplied provider migration instead of blaming the request', () => {
    const failure = describePostgrestFailure(
      400,
      body({
        code: '23514',
        message: 'new row violates check constraint "user_ai_keys_provider_check"',
        details: 'Failing row contains (…)',
      }),
    )

    expect(failure.code).toBe('23514')
    expect(failure.message).toContain('not enabled in the database yet')
    expect(failure.message).toContain('supabase/migrations/')
  })

  it('reports the constraint that rejected a value without quoting the row', () => {
    const failure = describePostgrestFailure(
      400,
      body({
        code: '23514',
        message: 'new row violates check constraint "user_ai_keys_model_check"',
        details: 'Failing row contains (abc, google, super-secret-key-value).',
      }),
    )

    expect(failure.message).toContain('user_ai_keys_model_check')
    expect(failure.message).not.toContain('super-secret-key-value')
  })

  it('recognises a duplicate, a missing parent and a missing column', () => {
    expect(describePostgrestFailure(409, body({ code: '23505' })).message).toContain('already exists')
    expect(describePostgrestFailure(409, body({ code: '23503' })).message).toContain('no longer exists')
    expect(describePostgrestFailure(400, body({ code: '23502' })).message).toContain('required field')
    expect(describePostgrestFailure(400, body({ code: '22001' })).message).toContain('too long')
    expect(describePostgrestFailure(403, body({ code: '42501' })).message).toContain('refused')
  })

  it('treats a missing table as an unrun migration', () => {
    expect(describePostgrestFailure(404, body({ code: '42P01' })).message).toContain('supabase/migrations/')
    expect(describePostgrestFailure(404, 'not json at all').message).toContain('supabase/migrations/')
  })

  it('keeps a short Postgres sentence and falls back to the status otherwise', () => {
    expect(
      describePostgrestFailure(400, body({ code: '22023', message: 'invalid input syntax' })).message,
    ).toBe('The database refused this change: invalid input syntax')

    expect(describePostgrestFailure(500, 'gateway boom')).toEqual({
      code: null,
      message: 'The database refused this change (status 500).',
    })
  })

  it('never forwards the raw body', () => {
    const raw = body({
      code: '23514',
      message: 'new row violates check constraint "user_ai_keys_provider_check"',
      details: 'Failing row contains ("v1.abc.def").',
    })
    const failure = describePostgrestFailure(400, raw)

    expect(failure.message).not.toContain('v1.abc.def')
    expect(failure.message).not.toContain('Failing row')
  })
})
