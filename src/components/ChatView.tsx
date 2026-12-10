import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import type { ChatMessage, NewChatAttachment, ProviderKey } from '../../shared/api-types'
import type { AgentAccessLevel } from '../../shared/agent-skills'
import { MODEL_PROVIDERS } from '../../shared/providers'
import { attachmentProblem, MAX_ATTACHMENTS, uploadChatAttachment } from '../lib/chat'
import { navigate, ROUTES } from '../lib/route'
import { AssistantOrb, type OrbState } from './AssistantOrb'
import { createSpeechEnvelope, type SpeechEnvelope } from '../lib/voice-envelope'

interface DraftAttachment extends NewChatAttachment {
  id: string
  previewUrl?: string
}

interface ChatViewProps {
  messages: ChatMessage[]
  streamText: string | null
  sending: boolean
  error: string | null
  onDismissError: () => void
  onSend: (content: string, attachments: NewChatAttachment[]) => Promise<void>
  userId: string
  providerKeys: ProviderKey[]
  platformModel: string | null
  modelBusy: boolean
  activeSkillName: string | null
  accessLevel: AgentAccessLevel
  onAccessLevelChange: (level: AgentAccessLevel) => void
  onUseProvider: (keyId: string) => void
  onUsePlatform: () => void
}

/** The browser speech API is not in TypeScript's DOM lib, so it is typed here. */
interface SpeechResultLike {
  isFinal: boolean
  readonly 0: { transcript: string }
}

interface SpeechEventLike {
  resultIndex: number
  results: ArrayLike<SpeechResultLike>
}

interface SpeechRecognitionLike {
  continuous: boolean
  interimResults: boolean
  lang: string
  start: () => void
  stop: () => void
  onresult: ((event: SpeechEventLike) => void) | null
  onerror: ((event: { error?: string }) => void) | null
  onend: (() => void) | null
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike

function speechRecognition(): SpeechRecognitionConstructor | null {
  const scope = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor
    webkitSpeechRecognition?: SpeechRecognitionConstructor
  }
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null
}

/** How far a held mic must travel up before the release locks voice mode. */
const SWIPE_UP_PIXELS = 70

/** Real starting points, filled into the composer. Nothing is sent for you. */
const SUGGESTIONS = [
  'Summarise what is in my memory files.',
  'Draft a plan for a project I describe.',
  'Explain this error and how to fix it.',
]

const ORB_TEXT: Record<OrbState, string> = {
  idle: 'Ready',
  listening: 'Listening',
  thinking: 'Thinking',
  speaking: 'Speaking',
  executing: 'Working',
  error: 'Unavailable',
}

/**
 * `text` is the usual composer: holding the mic records a turn and releasing
 * sends it, then the composer stays as it was.
 *
 * Holding the mic and swiping up locks `voice`: the same gesture sends the
 * turn, the reply is spoken aloud, and the mic reopens for the next one, so the
 * conversation runs without touching the keyboard. The ⌨ button leaves it.
 */
type ComposerMode = 'text' | 'voice'

export function ChatView({
  messages,
  streamText,
  sending,
  error,
  onDismissError,
  onSend,
  userId,
  providerKeys,
  platformModel,
  modelBusy,
  activeSkillName,
  accessLevel,
  onAccessLevelChange,
  onUseProvider,
  onUsePlatform,
}: ChatViewProps) {
  const [text, setText] = useState('')
  const [drafts, setDrafts] = useState<DraftAttachment[]>([])
  const [uploading, setUploading] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [listening, setListening] = useState(false)
  const [mode, setMode] = useState<ComposerMode>('text')
  const [swipeArmed, setSwipeArmed] = useState(false)
  const [speaking, setSpeaking] = useState(false)

  // Measured speech activity, read by the orb's animation frame instead of React.
  const envelopeRef = useRef<SpeechEnvelope | null>(null)
  const envelope = (envelopeRef.current ??= createSpeechEnvelope())

  const fileInput = useRef<HTMLInputElement>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const recognition = useRef<SpeechRecognitionLike | null>(null)
  // Dictation appends to the text that was in the box when the mic went down.
  const voiceBase = useRef('')
  const voiceFinal = useRef('')
  // Speech results arrive asynchronously, so the release handler reads the ref.
  const textRef = useRef('')
  const pendingSend = useRef(false)
  // Gesture state for hold-to-record and hold-swipe-up-to-lock.
  const swipeStartY = useRef<number | null>(null)
  const lockOnRelease = useRef(false)
  // Voice-to-voice loop: the reply currently being spoken, and where to restart.
  const spokenId = useRef<string | null>(null)
  const voiceModeRef = useRef(false)
  const startVoiceRef = useRef<() => void>(() => {})

  useEffect(() => {
    const element = scroller.current
    if (element) element.scrollTop = element.scrollHeight
  }, [messages, streamText])

  useEffect(() => {
    voiceModeRef.current = mode === 'voice'
  }, [mode])

  // The loop's "speak finished, listen again" callback needs the newest start.
  useEffect(() => {
    startVoiceRef.current = startVoice
  })

  useEffect(() => {
    return () => {
      recognition.current?.stop()
      window.speechSynthesis?.cancel()
    }
  }, [])

  /**
   * In voice mode, each finished reply is read aloud and then the mic reopens,
   * which is what makes the exchange voice-to-voice.
   */
  useEffect(() => {
    if (mode !== 'voice' || sending || streamText !== null) return

    const reply = [...messages].reverse().find((message) => message.role === 'assistant')
    if (!reply || reply.content.trim().length === 0 || spokenId.current === reply.id) return
    spokenId.current = reply.id

    const synth = window.speechSynthesis
    if (!synth) {
      startVoiceRef.current()
      return
    }

    synth.cancel()
    const utterance = new SpeechSynthesisUtterance(reply.content)
    utterance.lang = navigator.language || 'en-US'
    // Real playback events drive the orb: it lifts on the first syllable, pulses
    // on every spoken word and falls back to rest when speech ends.
    utterance.onstart = () => {
      setSpeaking(true)
      envelope.pulse(0.9)
    }
    utterance.onboundary = () => envelope.pulse(0.86)
    utterance.onend = () => {
      setSpeaking(false)
      envelope.reset()
      if (voiceModeRef.current) startVoiceRef.current()
    }
    utterance.onerror = () => {
      setSpeaking(false)
      envelope.reset()
    }
    synth.speak(utterance)
  }, [envelope, mode, sending, streamText, messages])

  function updateText(next: string): void {
    textRef.current = next
    setText(next)
  }

  function fillPrompt(prompt: string): void {
    updateText(prompt)
    window.setTimeout(() => textarea.current?.focus(), 0)
  }

  async function addFiles(files: File[]): Promise<void> {
    if (files.length === 0) return

    const problems: string[] = []
    let count = drafts.length
    setLocalError(null)

    for (const file of files) {
      if (count >= MAX_ATTACHMENTS) {
        problems.push(`Up to ${MAX_ATTACHMENTS} attachments per message.`)
        break
      }

      const problem = attachmentProblem(file)
      if (problem) {
        problems.push(problem)
        continue
      }

      setUploading(true)
      try {
        const uploaded = await uploadChatAttachment(userId, file)
        setDrafts((current) => [
          ...current,
          {
            id: crypto.randomUUID(),
            ...uploaded,
            previewUrl: uploaded.mimeType.startsWith('image/') ? URL.createObjectURL(file) : undefined,
          },
        ])
        count += 1
      } catch (cause) {
        problems.push(cause instanceof Error ? cause.message : `${file.name} could not be uploaded.`)
      } finally {
        setUploading(false)
      }
    }

    if (problems.length > 0) setLocalError(problems.join(' '))
  }

  function removeDraft(id: string): void {
    setDrafts((current) => {
      const target = current.find((item) => item.id === id)
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl)
      return current.filter((item) => item.id !== id)
    })
  }

  /**
   * `override` carries the dictated transcript, because the speech callback
   * closes over an older render than the one that owns `text`.
   */
  async function submit(override?: string): Promise<void> {
    const content = (override ?? text).trim()
    if (sending || uploading) return
    if (content.length === 0 && drafts.length === 0) return

    recognition.current?.stop()

    const attachments: NewChatAttachment[] = drafts.map((item) => ({
      name: item.name,
      mimeType: item.mimeType,
      sizeBytes: item.sizeBytes,
      storagePath: item.storagePath,
    }))
    const previews = drafts

    updateText('')
    setDrafts([])
    setLocalError(null)

    try {
      await onSend(content, attachments)
    } finally {
      for (const item of previews) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
      }
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void submit()
    }
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>): void {
    const files = Array.from(event.clipboardData.files)
    if (files.length === 0) return
    event.preventDefault()
    void addFiles(files)
  }

  function onDrop(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault()
    setDragging(false)
    void addFiles(Array.from(event.dataTransfer.files))
  }

  function enterVoiceMode(): void {
    // Everything already on screen counts as heard; only new replies are spoken.
    const latest = [...messages].reverse().find((message) => message.role === 'assistant')
    spokenId.current = latest?.id ?? null
    setMode('voice')
  }

  function startVoice(): void {
    if (listening || sending || uploading) return

    const Recognition = speechRecognition()
    if (!Recognition) {
      setLocalError('Voice input is not available in this browser.')
      return
    }

    const instance = new Recognition()
    instance.continuous = true
    instance.interimResults = true
    instance.lang = navigator.language || 'en-US'

    voiceBase.current = textRef.current
    voiceFinal.current = ''
    pendingSend.current = false

    instance.onresult = (event) => {
      let interim = ''
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index]
        const transcript = result?.[0]?.transcript ?? ''
        if (result?.isFinal) voiceFinal.current += transcript
        else interim += transcript
      }

      const dictated = `${voiceFinal.current}${interim}`.trim()
      const base = voiceBase.current.trim()
      updateText([base, dictated].filter((part) => part.length > 0).join(' '))
      // The recogniser has just heard a word: the listening orb ripples with it.
      envelope.pulse(0.88)
    }

    instance.onerror = (event) => {
      pendingSend.current = false
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        setLocalError('Microphone permission was denied.')
      } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
        setLocalError(`Voice input stopped (${event.error ?? 'unknown error'}).`)
      }
      setSpeaking(false)
      envelope.reset()
      setListening(false)
    }

    instance.onend = () => {
      setListening(false)
      envelope.reset()
      swipeStartY.current = null
      setSwipeArmed(false)

      const lock = lockOnRelease.current
      lockOnRelease.current = false

      // Swiping up before releasing is what switches the whole chat to voice.
      if (lock) enterVoiceMode()

      if (!pendingSend.current) return
      pendingSend.current = false
      // Releasing the mic is the turn: send what was said.
      void submit(textRef.current)
    }

    recognition.current = instance
    try {
      instance.start()
      setListening(true)
      setLocalError(null)
    } catch {
      setLocalError('Voice input could not start.')
    }
  }

  function endVoice(): void {
    if (!recognition.current) return
    pendingSend.current = true
    recognition.current.stop()
  }

  function onVoiceDown(event: ReactPointerEvent<HTMLButtonElement>): void {
    // Keep the pointer events on this button while the finger is held down.
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    swipeStartY.current = event.clientY
    lockOnRelease.current = false
    setSwipeArmed(false)
    startVoice()
  }

  function onVoiceMove(event: ReactPointerEvent<HTMLButtonElement>): void {
    if (swipeStartY.current === null || lockOnRelease.current) return
    if (swipeStartY.current - event.clientY >= SWIPE_UP_PIXELS) {
      lockOnRelease.current = true
      setSwipeArmed(true)
    }
  }

  function switchToText(): void {
    recognition.current?.stop()
    pendingSend.current = false
    lockOnRelease.current = false
    window.speechSynthesis?.cancel()
    setSpeaking(false)
    envelope.reset()
    setMode('text')
    window.setTimeout(() => textarea.current?.focus(), 0)
  }

  const banner = localError ?? error
  const empty = messages.length === 0 && streamText === null && !sending
  const voiceMode = mode === 'voice'
  const orbState: OrbState = speaking
    ? 'speaking'
    : listening
      ? 'listening'
      : sending || streamText !== null
        ? 'thinking'
        : 'idle'
  const activeKey = providerKeys.find((key) => key.active)
  const currentModel = activeKey
    ? `API key · ${MODEL_PROVIDERS.find((provider) => provider.id === activeKey.provider)?.label ?? activeKey.provider} / ${activeKey.model}`
    : platformModel
      ? `Platform · ${platformModel}`
      : 'Choose a model'

  function closeModelPicker(event: ReactMouseEvent<HTMLButtonElement>): void {
    event.currentTarget.closest('details')?.removeAttribute('open')
  }

  const micProps = {
    type: 'button' as const,
    'aria-label': 'Hold to talk',
    'aria-pressed': listening,
    title: 'Hold to talk · swipe up while holding for voice mode',
    disabled: sending || uploading,
    onContextMenu: (event: ReactMouseEvent<HTMLButtonElement>) => event.preventDefault(),
    onPointerDown: onVoiceDown,
    onPointerMove: onVoiceMove,
    onPointerUp: endVoice,
    onPointerCancel: endVoice,
  }

  return (
    <section
      className={dragging ? 'chat-main dragging' : 'chat-main'}
      onDragOver={(event) => {
        event.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
      aria-label="Conversation"
    >
      <div className="messages" ref={scroller}>
        {empty ? (
          <div className="empty-state">
            <AssistantOrb state={orbState} amplitude={envelope} className="empty-orb" />
            <h2>Ask OmniVault anything</h2>
            <p className="muted small empty-lead">
              Your assistant answers with the model you connected and can read the memory files and project
              instructions you have given it.
            </p>
            <ul className="prompt-grid">
              {SUGGESTIONS.map((prompt) => (
                <li key={prompt}>
                  <button type="button" className="prompt-card" onClick={() => fillPrompt(prompt)}>
                    {prompt}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {messages.map((message) => (
          <article key={message.id} className={`bubble ${message.role}`}>
            {message.attachments.length > 0 ? (
              <ul className="bubble-files">
                {message.attachments.map((attachment) => (
                  <li key={attachment.id}>{attachment.name}</li>
                ))}
              </ul>
            ) : null}
            {message.content.length > 0 ? <p className="bubble-text">{message.content}</p> : null}
          </article>
        ))}

        {streamText ? (
          <article className="bubble assistant streaming">
            <p className="bubble-text">{streamText}</p>
          </article>
        ) : null}

        {/* Sending clears streamText to '', so empty also means no token yet. */}
        {sending && !streamText ? (
          <article className="bubble assistant thinking">
            <p className="muted small">Thinking…</p>
          </article>
        ) : null}
      </div>

      {banner ? (
        <p className="error chat-error" role="alert">
          {banner}{' '}
          <button
            type="button"
            className="link"
            onClick={() => {
              setLocalError(null)
              onDismissError()
            }}
          >
            Dismiss
          </button>
        </p>
      ) : null}

      <div className={sending ? 'composer sending' : 'composer'}>
        {drafts.length > 0 ? (
          <ul className="chips">
            {drafts.map((draft) => (
              <li key={draft.id} className="chip">
                {draft.previewUrl ? (
                  <img className="chip-thumb" src={draft.previewUrl} alt="" />
                ) : (
                  <span className="chip-doc" aria-hidden="true">
                    ▤
                  </span>
                )}
                <span className="chip-name">{draft.name}</span>
                <button
                  type="button"
                  className="ghost chip-remove"
                  onClick={() => removeDraft(draft.id)}
                  aria-label={`Remove ${draft.name}`}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        <div className="composer-row">
          <div className={voiceMode ? 'composer-field voice-mode' : 'composer-field'}>
            <button
              type="button"
              className="ghost attach"
              onClick={() => fileInput.current?.click()}
              disabled={uploading || drafts.length >= MAX_ATTACHMENTS}
              aria-label="Attach an image or a text file"
              title="Attach an image or a text file"
            >
              {uploading ? '…' : '＋'}
            </button>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                void addFiles(Array.from(event.target.files ?? []))
                event.target.value = ''
              }}
            />

            {voiceMode ? (
              <p
                className={text.length > 0 ? 'voice-text' : 'voice-text muted'}
                role="status"
                aria-live="polite"
              >
                {text.length > 0
                  ? text
                  : listening
                    ? 'Listening…'
                    : sending || streamText !== null
                      ? 'Answering…'
                      : 'Hold the mic and talk'}
              </p>
            ) : (
              <textarea
                ref={textarea}
                value={text}
                onChange={(event) => updateText(event.target.value)}
                onKeyDown={onKeyDown}
                onPaste={onPaste}
                rows={1}
                placeholder="Message"
                aria-label="Message"
              />
            )}

            {voiceMode ? (
              <button
                {...micProps}
                className={
                  listening ? 'voice-inline recording' : swipeArmed ? 'voice-inline armed' : 'voice-inline'
                }
              >
                🎤
              </button>
            ) : (
              <button
                type="button"
                className="primary send"
                onClick={() => void submit()}
                disabled={sending || uploading || (text.trim().length === 0 && drafts.length === 0)}
              >
                {sending ? 'Sending…' : 'Send'}
              </button>
            )}
          </div>

          <div className="voice-slot">
            {voiceMode ? (
              <button
                type="button"
                className="voice"
                onClick={switchToText}
                aria-label="Switch to typing"
                title="Switch to typing"
              >
                ⌨
              </button>
            ) : (
              <button
                {...micProps}
                className={listening ? 'voice recording' : swipeArmed ? 'voice armed' : 'voice'}
              >
                🎤
              </button>
            )}

            {listening && !voiceMode ? (
              <span className={swipeArmed ? 'voice-hint armed' : 'voice-hint'} role="status">
                {swipeArmed ? 'Release for voice mode' : '↑ Swipe up for voice mode'}
              </span>
            ) : null}
          </div>
        </div>

        <div className="composer-meta">
          <span className="composer-signals">
            {activeSkillName ? <span className="agent-active-skill">Skill · {activeSkillName}</span> : null}
            {empty ? null : (
              <span className="composer-orb">
                <AssistantOrb state={orbState} size={26} amplitude={envelope} />
                <span>{ORB_TEXT[orbState]}</span>
              </span>
            )}
          </span>
          <details className="model-picker">
            <summary
              aria-label={
                currentModel === 'Choose a model'
                  ? currentModel
                  : `Current model: ${currentModel}. Choose a different model`
              }
              title={`Current model: ${currentModel}. Click to choose a different model`}
            >
              <span className="model-current">{currentModel}</span>
              <span className="model-caret" aria-hidden="true">
                ⌄
              </span>
            </summary>
            <div className="model-options">
              {providerKeys.length > 0 ? (
                <section>
                  <p className="eyebrow">API keys</p>
                  {providerKeys.map((key) => (
                    <button
                      type="button"
                      className={key.active ? 'model-option active' : 'model-option'}
                      key={key.id}
                      disabled={modelBusy || sending}
                      aria-current={key.active ? 'true' : undefined}
                      onClick={(event) => {
                        closeModelPicker(event)
                        onUseProvider(key.id)
                      }}
                    >
                      <span>
                        {MODEL_PROVIDERS.find((provider) => provider.id === key.provider)?.label ??
                          key.provider}
                      </span>
                      <small>{key.model}</small>
                    </button>
                  ))}
                </section>
              ) : null}
              {platformModel ? (
                <section>
                  <p className="eyebrow">Platform</p>
                  <button
                    type="button"
                    className={!activeKey ? 'model-option active' : 'model-option'}
                    disabled={modelBusy || sending || !activeKey}
                    aria-current={!activeKey ? 'true' : undefined}
                    onClick={(event) => {
                      closeModelPicker(event)
                      onUsePlatform()
                    }}
                  >
                    <span>OmniVault platform</span>
                    <small>{platformModel}</small>
                  </button>
                </section>
              ) : null}
              {providerKeys.length === 0 && !platformModel ? (
                <div className="model-empty">
                  <p className="muted small">No model is connected yet.</p>
                  <button type="button" className="link" onClick={() => navigate(ROUTES.models)}>
                    Add a model key
                  </button>
                </div>
              ) : null}
            </div>
          </details>
        </div>

        <div className="composer-access">
          <label htmlFor="agent-access-level">
            <span className="eyebrow">Access level</span>
            <select
              id="agent-access-level"
              aria-label="Agent access level"
              value={accessLevel}
              onChange={(event) => onAccessLevelChange(event.target.value as AgentAccessLevel)}
            >
              <option value="chat_only">Chat only</option>
              <option value="ask_first">Ask before actions</option>
              <option value="phone_control" disabled>
                Phone control · companion app required
              </option>
            </select>
          </label>
          <p className="muted smaller">
            {accessLevel === 'ask_first'
              ? 'The assistant can prepare a plan; this web app has no action or phone controls.'
              : 'No external actions or phone controls are enabled.'}
          </p>
        </div>

        <p className="muted smaller composer-hint">
          {voiceMode
            ? 'Voice mode · hold the mic to talk, release to send · replies are spoken · ⌨ to type'
            : 'Hold the mic to send a voice message · swipe up while holding for voice mode'}
        </p>
      </div>
    </section>
  )
}
