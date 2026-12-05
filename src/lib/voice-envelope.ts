/**
 * The orb's reactive states are driven by measured speech activity, not a fixed
 * loop.
 *
 * Why an envelope and not an AnalyserNode: the assistant speaks through
 * `speechSynthesis`, whose output is routed straight to the system mixer. The
 * browser exposes no MediaStream for it, so it cannot be attached to a Web Audio
 * graph. What the browser does report is the real progress of the utterance:
 * `onstart`, `onboundary` (one event per spoken word or sentence, with its
 * character offset) and `onend`. Those events arrive at speech pace, so this
 * envelope — pulse on each event, exponential decay between them — follows the
 * actual output, and it falls silent the moment speech stops.
 *
 * Dictation is measured the same way from recognition results, which fire as the
 * recogniser hears each word.
 *
 * `current` is read by the orb's requestAnimationFrame loop, never by React, so
 * a loud reply does not re-render the conversation.
 */
export interface AmplitudeSignal {
  /** 0–1, sampled by the renderer. Safe to read at any frequency. */
  readonly current: number
}

export interface SpeechEnvelope extends AmplitudeSignal {
  /** Records one real speech event. `strength` is 0–1. */
  pulse(strength?: number): void
  /** Drops to rest immediately, e.g. when speech is cancelled. */
  reset(): void
}

interface EnvelopeOptions {
  /** Seconds for the level to fall to 1/e after the last event. */
  decay?: number
}

export function createSpeechEnvelope({ decay = 0.28 }: EnvelopeOptions = {}): SpeechEnvelope {
  let value = 0
  let sampledAt = 0

  return {
    get current(): number {
      const now = performance.now()
      const elapsed = Math.max(0, (now - sampledAt) / 1000)
      sampledAt = now
      value *= Math.exp(-elapsed / decay)
      if (value < 0.002) value = 0
      return Math.min(1, value)
    },
    pulse(strength = 0.8) {
      const now = performance.now()
      const elapsed = Math.max(0, (now - sampledAt) / 1000)
      sampledAt = now
      value = Math.min(1, Math.max(value * Math.exp(-elapsed / decay), strength))
    },
    reset() {
      value = 0
      sampledAt = performance.now()
    },
  }
}

/** A never-moving signal, used when a state has no microphone or speech. */
export const SILENT: AmplitudeSignal = { current: 0 }
