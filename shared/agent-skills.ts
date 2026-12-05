export const AGENT_SKILLS = [
  {
    id: 'research',
    name: 'Research analyst',
    category: 'Research',
    description: 'Separate evidence from assumptions and make uncertainty easy to see.',
    instructions:
      'For research requests, identify the key question, distinguish supplied evidence from inference, and state what remains unknown. Use only sources available in the conversation and connected memory. Never invent citations or claim to have browsed.',
  },
  {
    id: 'software',
    name: 'Software builder',
    category: 'Development',
    description: 'Give practical coding guidance with clear checks and trade-offs.',
    instructions:
      'For software tasks, clarify the intended behavior in your reasoning, prefer small maintainable changes, identify relevant edge cases, and report only checks that actually ran. Never claim to edit or run code unless an available tool did so.',
  },
  {
    id: 'writer',
    name: 'Clear writer',
    category: 'Writing',
    description: 'Produce concise, readable writing in the requested format and voice.',
    instructions:
      'For writing tasks, follow the requested format and voice, lead with the useful point, prefer concrete language, and preserve every stated constraint. Do not add unsupported facts.',
  },
  {
    id: 'planner',
    name: 'Project planner',
    category: 'Planning',
    description: 'Turn goals into manageable steps, dependencies, and decisions.',
    instructions:
      'For planning tasks, break the goal into concrete steps, show dependencies and decisions, and distinguish proposed work from completed work. Ask only for information required to proceed safely or correctly.',
  },
  {
    id: 'phone-guide',
    name: 'Phone guide',
    category: 'Device guidance',
    description: 'Guide the user through phone tasks; direct device control is not included.',
    instructions:
      'For phone tasks, give clear step-by-step guidance and explain the effect before a sensitive setting change. You cannot see or control the phone in this web app. Never claim to tap, read, send, install, or change anything on the device.',
  },
] as const

export type AgentSkillId = (typeof AGENT_SKILLS)[number]['id']
export type AgentAccessLevel = 'chat_only' | 'ask_first'

export function findAgentSkill(id: unknown) {
  if (typeof id !== 'string') return undefined
  return AGENT_SKILLS.find((skill) => skill.id === id)
}

export function isAgentAccessLevel(value: unknown): value is AgentAccessLevel {
  return value === 'chat_only' || value === 'ask_first'
}

export function agentAccessInstructions(level: AgentAccessLevel): string {
  if (level === 'ask_first') {
    return 'Permission level: ask before actions. You may explain or draft a proposed action, but no action-execution tools or phone controls are available in this web app. Never imply that permission selection alone gave you device or account access. If an action tool becomes available in a future version, request explicit approval before using it.'
  }
  return 'Permission level: chat only. You can answer and plan, but you cannot perform external actions or control the user’s phone. Never claim an action was completed.'
}
