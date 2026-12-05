import { useEffect, useRef, useState } from 'react'
import { motionAllowed, onMotionChange, prefersReducedMotion } from '../lib/motion'
import type { AmplitudeSignal } from '../lib/voice-envelope'

/**
 * The orb states the brief asks for. Every one shares the same glass sphere,
 * ribbon palette and rim light; only the energy, colour temperature and the
 * auxiliary indicator change.
 */
export type OrbState = 'idle' | 'listening' | 'thinking' | 'speaking' | 'executing' | 'error'

export interface AssistantOrbProps {
  state?: OrbState
  /** 0–1, used only by `executing` to draw the progress ring. */
  progress?: number
  /** Rendered size in CSS pixels; the canvas follows the container otherwise. */
  size?: number
  /** Live speech activity. Read in the animation frame, never in React state. */
  amplitude?: AmplitudeSignal
  /** Accessible description of the current state. */
  label?: string
  className?: string
}

const TAU = Math.PI * 2

/** Two summed sines per axis: enough variety to read as organic, cheap to compute. */
function wobble(seed: number, t: number): number {
  return (
    Math.sin(t + seed) * 0.6 + Math.sin(t * 1.73 + seed * 2.1) * 0.28 + Math.sin(t * 2.51 + seed * 3.7) * 0.12
  )
}

interface Palette {
  core: string
  mid: string
  edge: string
  blue: string
  violet: string
  rim: string
  halo: [number, number, number]
}

const PALETTES: Record<OrbState, Palette> = {
  idle: {
    core: '#121a30',
    mid: '#080c18',
    edge: '#04060e',
    blue: '96, 165, 250',
    violet: '167, 139, 250',
    rim: '190, 208, 255',
    halo: [88, 120, 255],
  },
  listening: {
    core: '#16223f',
    mid: '#0a1020',
    edge: '#05070f',
    blue: '125, 190, 255',
    violet: '167, 148, 255',
    rim: '206, 228, 255',
    halo: [104, 156, 255],
  },
  thinking: {
    core: '#182046',
    mid: '#0a0f22',
    edge: '#05070f',
    blue: '110, 170, 255',
    violet: '150, 130, 255',
    rim: '198, 214, 255',
    halo: [96, 116, 255],
  },
  speaking: {
    core: '#1a2352',
    mid: '#0b1026',
    edge: '#05070f',
    blue: '125, 195, 255',
    violet: '186, 146, 255',
    rim: '226, 238, 255',
    halo: [120, 150, 255],
  },
  executing: {
    core: '#152039',
    mid: '#080d1b',
    edge: '#04060e',
    blue: '120, 175, 255',
    violet: '167, 139, 250',
    rim: '200, 216, 255',
    halo: [96, 130, 255],
  },
  error: {
    core: '#1b1c21',
    mid: '#0e0f13',
    edge: '#070709',
    blue: '148, 148, 158',
    violet: '120, 118, 130',
    rim: '176, 176, 188',
    halo: [120, 110, 96],
  },
}

/** Per-state energy: how far the ribbons travel and how fast they move. */
const ENERGY: Record<OrbState, number> = {
  idle: 0.22,
  listening: 0.46,
  thinking: 0.74,
  speaking: 0.92,
  executing: 0.42,
  error: 0.1,
}

const SPEED: Record<OrbState, number> = {
  idle: 0.34,
  listening: 0.6,
  thinking: 1.05,
  speaking: 1.25,
  executing: 0.55,
  error: 0.12,
}

/**
 * One glass sphere with flowing internal ribbons, drawn on a 2D canvas.
 *
 * Why canvas and not the supplied PNG sequence: the pack's 24 frames are
 * 512 × 512 stills, so playing them needs ~6 MB decoded and gives a 4 s loop
 * that cannot react to anything. This draws the same reference shape — glossy
 * dark sphere, cyan rim crescent, blue→violet ribbons, violet bloom low right —
 * at any size, on the GPU compositor, with the amplitude and state folded into
 * the geometry. Nothing is regenerated per React render: props are mirrored
 * into refs and read inside one requestAnimationFrame loop.
 */
export function AssistantOrb({
  state = 'idle',
  progress = 0,
  size,
  amplitude,
  label,
  className,
}: AssistantOrbProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const stateRef = useRef<OrbState>(state)
  const progressRef = useRef(progress)
  const amplitudeRef = useRef<AmplitudeSignal | null>(amplitude ?? null)
  // Re-render when the motion preference changes so the loop starts or stops.
  const [, setMotionTick] = useState(0)

  stateRef.current = state
  progressRef.current = progress
  amplitudeRef.current = amplitude ?? null

  useEffect(() => onMotionChange(() => setMotionTick((tick) => tick + 1)), [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const context = canvas.getContext('2d', { alpha: true })
    if (!context) return

    let frame = 0
    let lastStamp = 0
    let lastDraw = 0
    let phase = 0
    let width = 0
    let height = 0
    let dpr = 1
    let onScreen = true
    let pageVisible = !document.hidden

    function resize(): void {
      const rect = canvas!.getBoundingClientRect()
      // A detached or zero-size orb (a closed drawer) keeps its last buffer.
      if (rect.width < 2 || rect.height < 2) return
      width = rect.width
      height = rect.height
      dpr = Math.min(2, window.devicePixelRatio || 1)
      canvas!.width = Math.round(width * dpr)
      canvas!.height = Math.round(height * dpr)
      lastDraw = 0
    }

    function sphere(now: number): void {
      const ctx = context!
      const palette = PALETTES[stateRef.current]
      const energy = ENERGY[stateRef.current]
      const level = amplitudeRef.current?.current ?? 0
      const reactive = stateRef.current === 'speaking' || stateRef.current === 'listening' ? level : 0
      const breath =
        stateRef.current === 'idle'
          ? Math.sin((now / 1000) * (TAU / 4.6)) * 0.014
          : Math.sin((now / 1000) * (TAU / 2.2)) * 0.008 * (1 + energy)
      const radius = Math.min(width, height) * 0.335 * (1 + breath + reactive * 0.1)
      const cx = width / 2
      const cy = height / 2 + Math.sin(now / 2100) * radius * 0.02
      const glow = 0.1 + energy * 0.24 + reactive * 0.3

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, width, height)
      ctx.globalCompositeOperation = 'source-over'

      // Ambient halo behind the glass.
      const halo = ctx.createRadialGradient(cx, cy, radius * 0.55, cx, cy, radius * 1.72)
      halo.addColorStop(0, `rgba(${palette.halo.join(', ')}, ${glow})`)
      halo.addColorStop(0.5, `rgba(${palette.halo.join(', ')}, ${glow * 0.4})`)
      halo.addColorStop(1, `rgba(${palette.halo.join(', ')}, 0)`)
      ctx.fillStyle = halo
      ctx.beginPath()
      ctx.arc(cx, cy, radius * 1.72, 0, TAU)
      ctx.fill()

      // Glass body: lit from the upper left, near-black at the lower right.
      const body = ctx.createRadialGradient(
        cx - radius * 0.36,
        cy - radius * 0.42,
        radius * 0.08,
        cx,
        cy,
        radius * 1.02,
      )
      body.addColorStop(0, palette.core)
      body.addColorStop(0.62, palette.mid)
      body.addColorStop(1, palette.edge)
      ctx.fillStyle = body
      ctx.beginPath()
      ctx.arc(cx, cy, radius, 0, TAU)
      ctx.fill()

      ctx.save()
      ctx.beginPath()
      ctx.arc(cx, cy, radius * 0.995, 0, TAU)
      ctx.clip()

      // Internal ribbons: four travelling bands, screen-blended.
      ctx.globalCompositeOperation = 'screen'
      for (let band = 0; band < 4; band += 1) {
        const travel = phase * (0.6 + energy) + band * 1.7
        const baseY = cy + (band - 1.5) * radius * 0.3
        const amplitude = radius * (0.14 + band * 0.035) * (0.5 + energy)
        const gradient = ctx.createLinearGradient(
          cx - radius,
          cy - radius * 0.5,
          cx + radius,
          cy + radius * 0.6,
        )
        gradient.addColorStop(0, `rgba(${palette.blue}, 0)`)
        gradient.addColorStop(0.22, `rgba(${palette.blue}, 0.85)`)
        gradient.addColorStop(0.62, `rgba(${palette.violet}, 0.8)`)
        gradient.addColorStop(0.88, `rgba(${palette.violet}, 0.45)`)
        gradient.addColorStop(1, `rgba(${palette.violet}, 0)`)

        ctx.beginPath()
        for (let step = 0; step <= 26; step += 1) {
          const x = cx - radius + (step / 26) * radius * 2
          const wave = (x - cx) / radius
          const y =
            baseY +
            Math.sin(wave * (2.1 + band * 0.42) + travel) * amplitude +
            wobble(band + 1, travel * 0.55) * amplitude * 0.32 +
            wave * radius * 0.1
          if (step === 0) ctx.moveTo(x, y)
          else ctx.lineTo(x, y)
        }
        ctx.strokeStyle = gradient
        ctx.lineCap = 'round'
        const layers: Array<[number, number]> = [
          [radius * 0.2, 0.05],
          [radius * 0.1, 0.07],
          [radius * 0.045, 0.13],
          [radius * 0.012, 0.82],
        ]
        for (const [lineWidth, alpha] of layers) {
          ctx.globalAlpha = alpha * (0.7 + energy * 0.6)
          ctx.lineWidth = lineWidth
          ctx.stroke()
        }
        ctx.globalAlpha = 1
      }

      // Violet bloom in the lower right, the second light source of the reference.
      const bloom = ctx.createRadialGradient(
        cx + radius * 0.42,
        cy + radius * 0.46,
        0,
        cx + radius * 0.42,
        cy + radius * 0.46,
        radius * 0.86,
      )
      bloom.addColorStop(0, `rgba(${palette.violet}, ${0.16 + energy * 0.16 + reactive * 0.1})`)
      bloom.addColorStop(1, `rgba(${palette.violet}, 0)`)
      ctx.fillStyle = bloom
      ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2)

      // Specular crescent along the upper left rim.
      const crescent = ctx.createLinearGradient(
        cx - radius,
        cy - radius,
        cx + radius * 0.4,
        cy - radius * 0.2,
      )
      crescent.addColorStop(0, 'rgba(255, 255, 255, 0.92)')
      crescent.addColorStop(0.35, `rgba(${palette.rim}, 0.62)`)
      crescent.addColorStop(1, `rgba(${palette.rim}, 0)`)
      ctx.globalCompositeOperation = 'lighter'
      ctx.strokeStyle = crescent
      ctx.lineWidth = radius * (0.028 + reactive * 0.016)
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.arc(cx, cy, radius * 0.962, Math.PI * 1.03, Math.PI * 1.52)
      ctx.stroke()
      ctx.lineWidth = radius * 0.012
      ctx.beginPath()
      ctx.arc(cx, cy, radius * 0.9, Math.PI * 1.12, Math.PI * 1.36)
      ctx.stroke()

      if (stateRef.current === 'error') {
        // Muted surface, one restrained amber indicator — no flashing.
        ctx.globalCompositeOperation = 'source-over'
        ctx.fillStyle = 'rgba(10, 10, 12, 0.42)'
        ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2)
      }

      ctx.restore()

      // Rim: bright glass edge that fades towards the lower right.
      const rim = ctx.createLinearGradient(cx - radius, cy - radius, cx + radius, cy + radius)
      rim.addColorStop(0, `rgba(${palette.rim}, 0.42)`)
      rim.addColorStop(0.45, `rgba(${palette.rim}, 0.12)`)
      rim.addColorStop(1, `rgba(${palette.rim}, 0.2)`)
      ctx.globalCompositeOperation = 'source-over'
      ctx.strokeStyle = rim
      ctx.lineWidth = Math.max(1, radius * 0.008)
      ctx.beginPath()
      ctx.arc(cx, cy, radius * 0.997, 0, TAU)
      ctx.stroke()

      if (stateRef.current === 'executing') {
        const ratio = Math.min(1, Math.max(0, progressRef.current))
        const ring = radius * 1.18
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)'
        ctx.lineWidth = Math.max(2, radius * 0.022)
        ctx.lineCap = 'round'
        ctx.beginPath()
        ctx.arc(cx, cy, ring, 0, TAU)
        ctx.stroke()

        if (ratio > 0) {
          const sweep = ctx.createLinearGradient(cx - ring, cy - ring, cx + ring, cy + ring)
          sweep.addColorStop(0, 'rgba(120, 175, 255, 0.95)')
          sweep.addColorStop(1, 'rgba(167, 139, 250, 0.95)')
          ctx.strokeStyle = sweep
          ctx.beginPath()
          ctx.arc(cx, cy, ring, -Math.PI / 2, -Math.PI / 2 + TAU * ratio)
          ctx.stroke()

          const angle = -Math.PI / 2 + TAU * ratio
          const dotX = cx + Math.cos(angle) * ring
          const dotY = cy + Math.sin(angle) * ring
          const dot = ctx.createRadialGradient(dotX, dotY, 0, dotX, dotY, radius * 0.1)
          dot.addColorStop(0, 'rgba(220, 235, 255, 0.95)')
          dot.addColorStop(1, 'rgba(167, 139, 250, 0)')
          ctx.fillStyle = dot
          ctx.beginPath()
          ctx.arc(dotX, dotY, radius * 0.1, 0, TAU)
          ctx.fill()
        }
      }

      if (stateRef.current === 'error') {
        const dotX = cx + radius * 0.62
        const dotY = cy + radius * 0.6
        const amber = ctx.createRadialGradient(dotX, dotY, 0, dotX, dotY, radius * 0.24)
        amber.addColorStop(0, 'rgba(251, 191, 36, 0.9)')
        amber.addColorStop(1, 'rgba(251, 146, 60, 0)')
        ctx.fillStyle = amber
        ctx.beginPath()
        ctx.arc(dotX, dotY, radius * 0.24, 0, TAU)
        ctx.fill()
        ctx.fillStyle = '#fbbf24'
        ctx.beginPath()
        ctx.arc(dotX, dotY, radius * 0.055, 0, TAU)
        ctx.fill()
      }
    }

    function loop(stamp: number): void {
      frame = requestAnimationFrame(loop)
      if (!onScreen || !pageVisible) return

      const delta = lastStamp === 0 ? 16 : Math.min(64, stamp - lastStamp)
      lastStamp = stamp
      const state = stateRef.current
      const level = amplitudeRef.current?.current ?? 0
      phase += (delta / 1000) * SPEED[state] * (0.55 + level)

      // 45 fps is enough for a slow glass orb and saves battery on phones.
      if (stamp - lastDraw < 1000 / 45) return
      lastDraw = stamp
      sphere(stamp)
    }

    function start(): void {
      if (frame) return
      lastStamp = 0
      frame = requestAnimationFrame(loop)
    }

    function stop(): void {
      if (!frame) return
      cancelAnimationFrame(frame)
      frame = 0
    }

    function sync(): void {
      const animate = motionAllowed() && onScreen && pageVisible
      if (animate) start()
      else {
        stop()
        // One static frame keeps the orb visible without any motion.
        resize()
        if (width > 1) sphere(prefersReducedMotion() ? 2600 : 1200)
      }
    }

    resize()
    const observer = new ResizeObserver(() => {
      resize()
      if (!motionAllowed()) sphere(1200)
    })
    observer.observe(canvas)

    const intersection = new IntersectionObserver(
      (entries) => {
        onScreen = entries.some((entry) => entry.isIntersecting)
        sync()
      },
      { threshold: 0.01 },
    )
    intersection.observe(canvas)

    const onVisibility = () => {
      pageVisible = !document.hidden
      sync()
    }
    document.addEventListener('visibilitychange', onVisibility)
    const unsubscribeMotion = onMotionChange(sync)
    sync()

    return () => {
      stop()
      observer.disconnect()
      intersection.disconnect()
      document.removeEventListener('visibilitychange', onVisibility)
      unsubscribeMotion()
    }
  }, [])

  const style = size ? { width: `${size}px`, height: `${size}px` } : undefined

  return (
    <div
      className={className ? `orb ${className}` : 'orb'}
      data-state={state}
      data-size={size ? 'fixed' : 'fluid'}
      style={style}
      role="img"
      aria-label={label ?? ORB_LABELS[state]}
    >
      <span className="orb-fallback" aria-hidden="true" />
      <canvas ref={canvasRef} aria-hidden="true" />
    </div>
  )
}

export const ORB_LABELS: Record<OrbState, string> = {
  idle: 'Assistant at rest',
  listening: 'Assistant listening',
  thinking: 'Assistant thinking',
  speaking: 'Assistant speaking',
  executing: 'Task running',
  error: 'Assistant unavailable',
}
