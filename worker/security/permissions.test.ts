import { describe, expect, it } from 'vitest'
import { evaluateTool, isToolAllowed, stepBudget, summariseCall } from './permissions'
import type { PermissionLevel } from '../../shared/agent-types'

describe('evaluateTool', () => {
  it('lets level 0 read but blocks every change', () => {
    expect(evaluateTool(0, 'read')).toBe('run')
    expect(evaluateTool(0, 'write')).toBe('blocked')
    expect(evaluateTool(0, 'destructive')).toBe('blocked')
  })

  it('asks before every call at level 1, reads included', () => {
    expect(evaluateTool(1, 'read')).toBe('approve')
    expect(evaluateTool(1, 'write')).toBe('approve')
    expect(evaluateTool(1, 'destructive')).toBe('approve')
  })

  it('runs routine work at level 2 and still asks for destructive work', () => {
    expect(evaluateTool(2, 'read')).toBe('run')
    expect(evaluateTool(2, 'write')).toBe('run')
    expect(evaluateTool(2, 'destructive')).toBe('approve')
  })

  it('behaves the same at level 3: autonomy never covers a destructive action', () => {
    expect(evaluateTool(3, 'read')).toBe('run')
    expect(evaluateTool(3, 'write')).toBe('run')
    expect(evaluateTool(3, 'destructive')).toBe('approve')
  })

  it('agrees with isToolAllowed', () => {
    const levels: PermissionLevel[] = [0, 1, 2, 3]
    const risks = ['read', 'write', 'destructive'] as const
    for (const level of levels) {
      for (const risk of risks) {
        expect(isToolAllowed(level, risk)).toBe(evaluateTool(level, risk) !== 'blocked')
      }
    }
  })
})

describe('stepBudget', () => {
  it('grows with autonomy', () => {
    expect(stepBudget(0)).toBe(4)
    expect(stepBudget(1)).toBe(4)
    expect(stepBudget(2)).toBe(8)
    expect(stepBudget(3)).toBe(12)
  })
})

describe('summariseCall', () => {
  it('names the tool and its arguments', () => {
    expect(summariseCall('save_memory', { title: 'Colour', importance: 3 })).toBe(
      'Run save_memory · title: Colour, importance: 3',
    )
  })

  it('truncates a long value instead of dumping it', () => {
    const summary = summariseCall('save_memory', { body: 'x'.repeat(200) })
    expect(summary.length).toBeLessThan(130)
    expect(summary).toContain('…')
  })

  it('describes a call with no arguments', () => {
    expect(summariseCall('list_tasks', {})).toBe('Run list_tasks')
  })

  it('summarises arrays and objects without expanding them', () => {
    expect(summariseCall('t', { ids: [1, 2, 3], meta: { a: 1 } })).toBe('Run t · ids: 3 items, meta: object')
  })
})
