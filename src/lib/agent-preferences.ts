import {
  AGENT_SKILLS,
  isAgentAccessLevel,
  type AgentAccessLevel,
  type AgentSkillId,
} from '../../shared/agent-skills'

export interface AgentPreferences {
  installedSkillIds: AgentSkillId[]
  activeSkillId: AgentSkillId | null
  accessLevel: AgentAccessLevel
}

const DEFAULT_PREFERENCES: AgentPreferences = {
  installedSkillIds: [],
  activeSkillId: null,
  accessLevel: 'chat_only',
}

function storageKey(userId: string): string {
  return `omnivault:agent-preferences:${userId}`
}

export function readAgentPreferences(userId: string): AgentPreferences {
  if (!userId) return DEFAULT_PREFERENCES
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey(userId)) ?? 'null')
    if (!stored || typeof stored !== 'object') return DEFAULT_PREFERENCES

    const value = stored as Record<string, unknown>
    const knownIds = new Set<string>(AGENT_SKILLS.map((skill) => skill.id))
    const installedSkillIds = Array.isArray(value.installedSkillIds)
      ? value.installedSkillIds.filter((id): id is AgentSkillId => typeof id === 'string' && knownIds.has(id))
      : []
    const activeSkillId =
      typeof value.activeSkillId === 'string' &&
      installedSkillIds.includes(value.activeSkillId as AgentSkillId)
        ? (value.activeSkillId as AgentSkillId)
        : null

    return {
      installedSkillIds,
      activeSkillId,
      accessLevel: isAgentAccessLevel(value.accessLevel) ? value.accessLevel : 'chat_only',
    }
  } catch {
    return DEFAULT_PREFERENCES
  }
}

export function saveAgentPreferences(userId: string, preferences: AgentPreferences): void {
  if (!userId) return
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(preferences))
  } catch {
    // The agent still works with default chat-only preferences if storage is unavailable.
  }
}
