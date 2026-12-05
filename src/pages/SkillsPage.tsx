import { useEffect, useState } from 'react'
import { AGENT_SKILLS, type AgentSkillId } from '../../shared/agent-skills'
import { useAuth } from '../auth/AuthProvider'
import { AppShell } from '../components/AppShell'
import { readAgentPreferences, saveAgentPreferences, type AgentPreferences } from '../lib/agent-preferences'

export function SkillsPage() {
  const { me } = useAuth()
  const userId = me?.user.id ?? ''
  const [preferences, setPreferences] = useState<AgentPreferences>(() => readAgentPreferences(userId))

  useEffect(() => {
    setPreferences(readAgentPreferences(userId))
  }, [userId])

  function update(next: AgentPreferences): void {
    setPreferences(next)
    saveAgentPreferences(userId, next)
  }

  function install(skillId: AgentSkillId): void {
    const installedSkillIds = preferences.installedSkillIds.includes(skillId)
      ? preferences.installedSkillIds
      : [...preferences.installedSkillIds, skillId]
    update({ ...preferences, installedSkillIds, activeSkillId: skillId })
  }

  function activate(skillId: AgentSkillId | null): void {
    update({ ...preferences, activeSkillId: skillId })
  }

  function remove(skillId: AgentSkillId): void {
    update({
      ...preferences,
      installedSkillIds: preferences.installedSkillIds.filter((id) => id !== skillId),
      activeSkillId: preferences.activeSkillId === skillId ? null : preferences.activeSkillId,
    })
  }

  return (
    <AppShell title="Skills" back>
      <div className="settings-page skills-page">
        <section>
          <p className="eyebrow">Agent skills</p>
          <h1>Choose how your assistant works</h1>
          <p className="muted">
            Install a built-in skill to add focused instructions to future messages. Skills are saved in this
            browser for your account; they do not grant access to your phone or other apps.
          </p>
        </section>

        <section className="card agent-skill-library" aria-label="Available skills">
          <div className="card-head">
            <h2>Skill library</h2>
            <span className="muted smaller">{preferences.installedSkillIds.length} installed</span>
          </div>
          <div className="agent-skill-list">
            {AGENT_SKILLS.map((skill) => {
              const installed = preferences.installedSkillIds.includes(skill.id)
              const active = preferences.activeSkillId === skill.id

              return (
                <article className="agent-skill-card" key={skill.id}>
                  <div className="agent-skill-copy">
                    <div className="agent-skill-title">
                      <h3>{skill.name}</h3>
                      <span className="pill">{skill.category}</span>
                      {active ? <span className="pill ok">Active</span> : null}
                    </div>
                    <p className="muted small">{skill.description}</p>
                  </div>
                  <div className="agent-skill-actions">
                    {!installed ? (
                      <button type="button" className="primary" onClick={() => install(skill.id)}>
                        Install and use
                      </button>
                    ) : active ? (
                      <button type="button" className="secondary" onClick={() => activate(null)}>
                        Turn off
                      </button>
                    ) : (
                      <button type="button" className="secondary" onClick={() => activate(skill.id)}>
                        Use skill
                      </button>
                    )}
                    {installed ? (
                      <button type="button" className="ghost danger" onClick={() => remove(skill.id)}>
                        Remove
                      </button>
                    ) : null}
                  </div>
                </article>
              )
            })}
          </div>
          <div className="agent-phone-note">
            <p className="eyebrow">Phone control</p>
            <p className="muted small">
              This browser app can guide you through phone tasks, but it cannot tap or read your device.
              Direct control needs an OmniVault companion app and explicit operating-system permission.
            </p>
          </div>
        </section>
      </div>
    </AppShell>
  )
}
