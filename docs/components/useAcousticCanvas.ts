import { onBeforeUnmount, onMounted, watch, type Ref } from 'vue'

/**
 * Lightweight 2D/GPU-composited acoustic light-field background.
 * Reacts smoothly to scroll progress (0..1) and active chapter mood,
 * caps at ~30fps, pauses when hidden or in reduced-motion / resting mode.
 */
export function useAcousticCanvas(
  canvasRef: Ref<HTMLCanvasElement | undefined>,
  progressRef: Ref<number>,
  resting: Ref<boolean>,
  moodIndex: Ref<number>
) {
  let raf = 0
  let disposed = false
  let lastDraw = 0

  // Emerald / Mint / Teal / Amber-Warm / Cyan-Slate palette (zero violet/lavender)
  const palettes: [number, number, number][][] = [
    // Act 1: Hero & Immersion — Deep LX Emerald + Teal Mist
    [[16, 185, 129], [52, 211, 153], [20, 140, 122]],
    // Act 2: Discover & Radar — Radiant Mint + Cyan Pulse
    [[34, 197, 94], [45, 212, 191], [16, 185, 129]],
    // Act 3: Product Cinema — Crisp Emerald + Warm Sage
    [[22, 163, 74], [134, 239, 172], [14, 116, 144]],
    // Act 4: Ecosystem Sync — Studio Cyan-Teal + Mint Signal
    [[13, 148, 136], [52, 211, 153], [30, 136, 128]],
    // Act 5: Closing — Soft Sage Luminance
    [[74, 222, 128], [167, 243, 193], [16, 185, 129]],
  ]

  let currentRgb: [number, number, number][] = palettes[0].map(c => [...c] as [number, number, number])

  onMounted(() => {
    const canvas = canvasRef.value
    if (!canvas) return
    const ctx = canvas.getContext('2d', { alpha: true })
    if (!ctx) return

    let width = 0
    let height = 0

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.25)
      width = Math.max(320, Math.floor(window.innerWidth * 0.5))
      height = Math.max(240, Math.floor(window.innerHeight * 0.5))
      canvas.width = Math.floor(width * dpr)
      canvas.height = Math.floor(height * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }

    resize()
    window.addEventListener('resize', resize, { passive: true })

    const drawFrame = (now: number, force = false) => {
      if (disposed) return
      if (!force && now - lastDraw < 33) {
        raf = requestAnimationFrame(t => drawFrame(t))
        return
      }
      lastDraw = now

      const t = resting.value ? 0 : now * 0.00028
      const p = progressRef.value
      const targetPalette = palettes[Math.min(palettes.length - 1, Math.max(0, moodIndex.value))]

      // Smoothly interpolate ambient palette
      for (let i = 0; i < 3; i++) {
        for (let c = 0; c < 3; c++) {
          currentRgb[i][c] += (targetPalette[i][c] - currentRgb[i][c]) * (force ? 1 : 0.06)
        }
      }

      ctx.clearRect(0, 0, width, height)

      // Three slowly drifting acoustic light orbs
      const orbs = [
        {
          x: width * (0.22 + Math.sin(t + p * 4.2) * 0.14),
          y: height * (0.28 + Math.cos(t * 0.8 + p * 3.1) * 0.15),
          r: Math.max(width, height) * 0.52,
          color: currentRgb[0],
          alpha: 0.16,
        },
        {
          x: width * (0.78 + Math.cos(t * 0.9 - p * 3.8) * 0.14),
          y: height * (0.62 + Math.sin(t * 0.7 + p * 5.0) * 0.16),
          r: Math.max(width, height) * 0.46,
          color: currentRgb[1],
          alpha: 0.12,
        },
        {
          x: width * (0.5 + Math.sin(t * 1.1 + p * 6.0) * 0.18),
          y: height * (0.85 - p * 0.45),
          r: Math.max(width, height) * 0.4,
          color: currentRgb[2],
          alpha: 0.11,
        },
      ]

      for (const orb of orbs) {
        const g = ctx.createRadialGradient(orb.x, orb.y, 0, orb.x, orb.y, orb.r)
        const [r, gr, b] = orb.color.map(v => Math.round(v))
        g.addColorStop(0, `rgba(${r}, ${gr}, ${b}, ${orb.alpha})`)
        g.addColorStop(0.55, `rgba(${r}, ${gr}, ${b}, ${orb.alpha * 0.32})`)
        g.addColorStop(1, `rgba(${r}, ${gr}, ${b}, 0)`)
        ctx.fillStyle = g
        ctx.fillRect(0, 0, width, height)
      }

      // Subtle concentric acoustic wave arcs (especially luminous during Discover Radar act)
      const radarBoost = p > 0.18 && p < 0.42 ? 1 - Math.abs(p - 0.3) / 0.12 : 0.25
      const cx = width * (0.68 - p * 0.18)
      const cy = height * 0.52
      const [ar, ag, ab] = currentRgb[1].map(v => Math.round(v))
      ctx.lineWidth = 0.8
      for (let i = 0; i < 4; i++) {
        const phase = (t * 0.45 + i * 0.25 + p * 1.2) % 1
        const radius = 36 + phase * Math.min(width, height) * 0.58
        const alpha = Math.sin(phase * Math.PI) * 0.09 * radarBoost
        if (alpha > 0.004) {
          ctx.beginPath()
          ctx.arc(cx, cy, radius, 0, Math.PI * 2)
          ctx.strokeStyle = `rgba(${ar}, ${ag}, ${ab}, ${alpha.toFixed(4)})`
          ctx.stroke()
        }
      }

      if (!resting.value && !document.hidden) {
        raf = requestAnimationFrame(ts => drawFrame(ts))
      } else {
        raf = 0
      }
    }

    const start = () => {
      if (disposed || raf) return
      drawFrame(performance.now(), true)
      if (!resting.value && !document.hidden) {
        raf = requestAnimationFrame(ts => drawFrame(ts))
      }
    }

    const onVis = () => {
      if (document.hidden) {
        cancelAnimationFrame(raf)
        raf = 0
      } else {
        start()
      }
    }

    document.addEventListener('visibilitychange', onVis)
    const stopWatch = watch([resting, moodIndex], () => {
      if (resting.value) {
        cancelAnimationFrame(raf)
        raf = 0
        drawFrame(performance.now(), true)
      } else {
        start()
      }
    })

    start()

    onBeforeUnmount(() => {
      disposed = true
      cancelAnimationFrame(raf)
      stopWatch()
      window.removeEventListener('resize', resize)
      document.removeEventListener('visibilitychange', onVis)
    })
  })
}
