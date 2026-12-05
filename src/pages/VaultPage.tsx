import { useCallback, useEffect, useState } from 'react'
import type {
  ChatMessage,
  ChatThread,
  KaggleQuota,
  NewChatAttachment,
  Project,
  ProviderKeysResponse,
} from '../../shared/api-types'
import { AGENT_SKILLS, type AgentAccessLevel } from '../../shared/agent-skills'
import { useAuth } from '../auth/AuthProvider'
import { AppShell } from '../components/AppShell'
import { ChatSidebar } from '../components/ChatSidebar'
import { ChatView } from '../components/ChatView'
import { ResourceIndicator } from '../components/ResourceIndicator'
import { ApiError } from '../lib/api'
import { createThread, deleteThread, listMessages, listThreads, streamReply } from '../lib/chat'
import { getKaggleConnection, getKaggleQuota } from '../lib/kaggle'
import { readAgentPreferences, saveAgentPreferences } from '../lib/agent-preferences'
import { listProjects } from '../lib/projects'
import { activatePlatformModel, activateProviderKey, listProviderKeys } from '../lib/provider'
import { navigate, ROUTES } from '../lib/route'

export function VaultPage() {
  const { me, session, error: authError, dismissError } = useAuth()
  const token = session?.access_token
  const userId = me?.user.id ?? ''

  const [agentPreferences, setAgentPreferences] = useState(() => readAgentPreferences(userId))
  const [threads, setThreads] = useState<ChatThread[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [streamText, setStreamText] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [chatError, setChatError] = useState<string | null>(null)
  const [projects, setProjects] = useState<Project[]>([])
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(() => {
    try {
      return sessionStorage.getItem('omnivault:active-project')
    } catch {
      return null
    }
  })
  const [providerData, setProviderData] = useState<ProviderKeysResponse>({
    keys: [],
    keyStorageReady: false,
    platformModel: null,
  })
  const [kaggleQuota, setKaggleQuota] = useState<KaggleQuota | null>(null)
  const [modelBusy, setModelBusy] = useState(false)

  useEffect(() => {
    setAgentPreferences(readAgentPreferences(userId))
  }, [userId])

  useEffect(() => {
    if (!token) return
    let cancelled = false

    void listThreads(token)
      .then((rows) => {
        if (cancelled) return
        setThreads(rows)
        // A successful read means any earlier "table missing" answer (PostgREST
        // schema cache right after a migration) is no longer true; do not leave
        // that banner on screen.
        setChatError(null)

        // A card on the overview can name the chat to open; the id is handed over
        // in session storage so the address stays a plain route.
        let queuedId: string | null = null
        try {
          queuedId = sessionStorage.getItem('omnivault:open-thread')
          sessionStorage.removeItem('omnivault:open-thread')
        } catch {
          queuedId = null
        }
        const queued = queuedId ? (rows.find((thread) => thread.id === queuedId) ?? null) : null

        if (queued) {
          setSelectedProjectId(queued.project_id)
          if (queued.project_id) sessionStorage.setItem('omnivault:active-project', queued.project_id)
          else sessionStorage.removeItem('omnivault:active-project')
        }

        setActiveId(
          (current) =>
            queued?.id ??
            current ??
            (selectedProjectId
              ? (rows.find((thread) => thread.project_id === selectedProjectId)?.id ?? null)
              : (rows[0]?.id ?? null)),
        )
      })
      .catch((cause: unknown) => {
        if (!cancelled) setChatError(cause instanceof Error ? cause.message : 'Could not load your chats.')
      })

    return () => {
      cancelled = true
    }
  }, [selectedProjectId, token])

  useEffect(() => {
    if (!token) return
    let cancelled = false
    void listProjects(token)
      .then((next) => {
        if (cancelled) return
        setProjects(next)
        setSelectedProjectId((current) => {
          if (current && !next.some((project) => project.id === current)) {
            sessionStorage.removeItem('omnivault:active-project')
            return null
          }
          return current
        })
      })
      .catch((cause: unknown) => {
        if (!cancelled) setChatError(cause instanceof Error ? cause.message : 'Could not load projects.')
      })
    void listProviderKeys(token)
      .then(setProviderData)
      .catch(() => undefined)
    void getKaggleConnection(token)
      .then((connection) => {
        if (cancelled) return null
        if (!connection.connected) {
          setKaggleQuota(null)
          return null
        }
        return getKaggleQuota(token)
      })
      .then((quota) => {
        if (!cancelled && quota) setKaggleQuota(quota)
      })
      .catch(() => {
        if (!cancelled) setKaggleQuota(null)
      })
    return () => {
      cancelled = true
    }
  }, [token])

  useEffect(() => {
    if (!token || !activeId) {
      setMessages([])
      return
    }

    let cancelled = false
    void listMessages(token, activeId)
      .then((rows) => {
        if (!cancelled) setMessages(rows)
      })
      .catch((cause: unknown) => {
        if (!cancelled) setChatError(cause instanceof Error ? cause.message : 'Could not load this chat.')
      })

    return () => {
      cancelled = true
    }
  }, [token, activeId])

  const send = useCallback(
    async (content: string, attachments: NewChatAttachment[]) => {
      if (!token) return

      setChatError(null)
      setSending(true)
      setStreamText('')

      // A thread made for this message only survives if the message does, so a
      // missing model key does not leave empty chats in the rail.
      let createdThreadId: string | null = null
      let assistantSaved = false

      try {
        let threadId = activeId

        if (!threadId) {
          const thread = await createThread(token, content.slice(0, 64) || 'New chat', selectedProjectId)
          createdThreadId = thread.id
          setThreads((current) => [thread, ...current])
          setActiveId(thread.id)
          threadId = thread.id
        }

        setMessages((current) => [
          ...current,
          {
            id: `pending-${crypto.randomUUID()}`,
            thread_id: threadId,
            role: 'user',
            content,
            model: null,
            created_at: new Date().toISOString(),
            attachments: attachments.map((attachment, index) => ({
              id: `pending-attachment-${index}`,
              message_id: `pending-${index}`,
              name: attachment.name,
              mime_type: attachment.mimeType,
              size_bytes: attachment.sizeBytes,
              storage_path: attachment.storagePath,
              created_at: new Date().toISOString(),
            })),
          },
        ])

        await streamReply({
          token,
          threadId,
          content,
          attachments,
          skillId:
            agentPreferences.activeSkillId &&
            agentPreferences.installedSkillIds.includes(agentPreferences.activeSkillId)
              ? agentPreferences.activeSkillId
              : null,
          accessLevel: agentPreferences.accessLevel,
          onEvent: (event) => {
            if (event.type === 'delta') {
              setStreamText((current) => (current ?? '') + event.text)
              return
            }
            if (event.type === 'done') {
              assistantSaved = true
              setMessages((current) => [...current, event.message])
              setStreamText(null)
              return
            }
            setChatError(event.message)
            setStreamText(null)
          },
        })

        // Re-read from the database so ids and attachment rows are the saved ones.
        const fresh = await listMessages(token, threadId)
        setMessages(fresh)
        void listThreads(token)
          .then(setThreads)
          .catch(() => undefined)
      } catch (cause) {
        setChatError(cause instanceof Error ? cause.message : 'The message could not be sent.')

        if (
          createdThreadId &&
          !assistantSaved &&
          cause instanceof ApiError &&
          cause.code === 'model_not_configured'
        ) {
          await deleteThread(token, createdThreadId).catch(() => undefined)
          setThreads((current) => current.filter((thread) => thread.id !== createdThreadId))
          setActiveId(null)
          setMessages([])
        }
      } finally {
        setStreamText(null)
        setSending(false)
      }
    },
    [activeId, agentPreferences, selectedProjectId, token],
  )

  function startNewChat(): void {
    setActiveId(null)
    setMessages([])
    setStreamText(null)
    setChatError(null)
  }

  async function useProvider(keyId: string): Promise<void> {
    if (!token) return
    setModelBusy(true)
    setChatError(null)
    try {
      await activateProviderKey(token, keyId)
      setProviderData(await listProviderKeys(token))
    } catch (cause) {
      setChatError(cause instanceof Error ? cause.message : 'The model could not be selected.')
    } finally {
      setModelBusy(false)
    }
  }

  async function usePlatform(): Promise<void> {
    if (!token) return
    setModelBusy(true)
    setChatError(null)
    try {
      await activatePlatformModel(token)
      setProviderData(await listProviderKeys(token))
    } catch (cause) {
      setChatError(cause instanceof Error ? cause.message : 'The platform model could not be selected.')
    } finally {
      setModelBusy(false)
    }
  }

  function selectProject(projectId: string | null): void {
    setSelectedProjectId(projectId)
    if (projectId) sessionStorage.setItem('omnivault:active-project', projectId)
    else sessionStorage.removeItem('omnivault:active-project')
    setActiveId(null)
    setMessages([])
    setStreamText(null)
    setChatError(null)
  }

  const activeProject = projects.find((project) => project.id === selectedProjectId) ?? null
  const activeSkillName =
    AGENT_SKILLS.find((skill) => skill.id === agentPreferences.activeSkillId)?.name ?? null
  const activeModel = providerData.keys.find((key) => key.active)?.model ?? providerData.platformModel
  const conversationChars =
    messages.slice(-20).reduce((total, message) => total + message.content.length, 0) +
    (streamText?.length ?? 0) +
    (activeProject?.instructions.length ?? 0)

  async function removeThread(threadId: string): Promise<void> {
    if (!token) return
    if (!window.confirm('Delete this chat and its messages?')) return

    try {
      await deleteThread(token, threadId)
      setThreads((current) => current.filter((thread) => thread.id !== threadId))
      if (threadId === activeId) {
        setActiveId(null)
        setMessages([])
      }
    } catch (cause) {
      setChatError(cause instanceof Error ? cause.message : 'The chat could not be deleted.')
    }
  }

  return (
    <AppShell
      title={activeProject?.name ?? 'Workspace'}
      variant="workspace"
      actions={
        <ResourceIndicator
          modelName={activeModel}
          conversationChars={conversationChars}
          kaggleQuota={kaggleQuota}
        />
      }
      sidebarSlot={
        <ChatSidebar
          onOpenSkills={() => navigate(ROUTES.skills)}
          threads={threads}
          activeId={activeId}
          onSelect={(threadId) => {
            setChatError(null)
            const thread = threads.find((row) => row.id === threadId)
            const projectId = thread?.project_id ?? null
            setSelectedProjectId(projectId)
            if (projectId) sessionStorage.setItem('omnivault:active-project', projectId)
            else sessionStorage.removeItem('omnivault:active-project')
            setActiveId(threadId)
          }}
          onNew={startNewChat}
          onDelete={(threadId) => void removeThread(threadId)}
          projects={projects}
          selectedProjectId={selectedProjectId}
          onSelectProject={selectProject}
          onManageProjects={() => navigate(ROUTES.projects)}
        />
      }
    >
      {authError ? (
        <p className="error app-banner" role="alert">
          {authError}{' '}
          <button type="button" className="link" onClick={dismissError}>
            Dismiss
          </button>
        </p>
      ) : null}

      <ChatView
        messages={messages}
        streamText={streamText}
        sending={sending}
        error={chatError}
        onDismissError={() => setChatError(null)}
        onSend={send}
        userId={userId}
        providerKeys={providerData.keys}
        platformModel={providerData.platformModel}
        modelBusy={modelBusy}
        activeSkillName={activeSkillName}
        accessLevel={agentPreferences.accessLevel}
        onAccessLevelChange={(accessLevel: AgentAccessLevel) => {
          const next = { ...agentPreferences, accessLevel }
          setAgentPreferences(next)
          saveAgentPreferences(userId, next)
        }}
        onUseProvider={(keyId) => void useProvider(keyId)}
        onUsePlatform={() => void usePlatform()}
      />
    </AppShell>
  )
}
