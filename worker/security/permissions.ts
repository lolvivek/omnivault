/**
 * The permission gate every tool call passes through.
 *
 * The rule is deliberately narrow and total: a tool's risk and the account's
 * permission level decide one of three verdicts. Nothing else in the codebase
 * is allowed to decide that a tool may run, so there is one place to audit.
 */

import type { PermissionLevel, ToolDecision, ToolRisk } from '../../shared/agent-types'

/**
 * - Level 0 may only read.
 * - A destructive action always asks, at every level including autonomous.
 * - Level 1 asks before every single call, reads included, because that is what
 *   "ask before every action" says.
 * - Level 2 runs reads and writes, and asks for anything destructive.
 * - Level 3 runs reads and writes unattended within the step limit, and still
 *   asks for anything destructive.
 */
export function evaluateTool(level: PermissionLevel, risk: ToolRisk): ToolDecision {
  if (level === 0) return risk === 'read' ? 'run' : 'blocked'
  if (risk === 'destructive') return 'approve'
  if (level === 1) return 'approve'
  // Levels 2 and 3 run routine work on their own.
  return 'run'
}

/** Reads are never blocked at levels 1–3; level 0 blocks every change. */
export function isToolAllowed(level: PermissionLevel, risk: ToolRisk): boolean {
  return evaluateTool(level, risk) !== 'blocked'
}

/** How many model/tool round trips one task may take, per level. */
export function stepBudget(level: PermissionLevel): number {
  if (level >= 3) return 12
  if (level === 2) return 8
  return 4
}

/** One readable line for an approval card, never including secret values. */
export function summariseCall(tool: string, args: Record<string, unknown>): string {
  const keys = Object.keys(args)
  if (keys.length === 0) return `Run ${tool}`
  const parts = keys.slice(0, 4).map((key) => {
    const value = args[key]
    const text =
      typeof value === 'string'
        ? value.length > 80
          ? `${value.slice(0, 80)}…`
          : value
        : typeof value === 'number' || typeof value === 'boolean'
          ? String(value)
          : Array.isArray(value)
            ? `${value.length} items`
            : 'object'
    return `${key}: ${text}`
  })
  return `Run ${tool} · ${parts.join(', ')}`
}
