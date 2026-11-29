import { nextTick, onBeforeUnmount, onMounted, type Ref } from 'vue'
import { withBase } from 'vitepress'

export interface FilmState {
  progress: Ref<number>
  activeAct: Ref<number>
  activeView: Ref<number>
  activePlatformCount: Ref<number>
}

/**
 * Continuous native-scroll cinema timeline across 5 seamless acts:
 *  Act 0 (0.00 - 0.21): Hero Entrance -> Immersive Listening Focus (listening.mp4)
 *  Act 1 (0.21 - 0.38): Discover Music & Cross-Platform Radar (discover.mp4)
 *  Act 2 (0.38 - 0.76): 6-Module Product Showcase Cinema (search, playlists, charts, themes, local, console)
 *  Act 3 (0.76 - 0.89): Multi-Client Ecosystem & Live Data-Bus Diagram
 *  Act 4 (0.89 - 1.00): Deploy Anywhere & Architectural Mint Climax + Footer
 *
 * Pure native scroll — zero wheel interception, zero scroll-jacking, instant reduced-motion fallback.
 */
export function useMusicFilm(
  root: Ref<HTMLElement | undefined>,
  ready: Ref<boolean>,
  resting: Ref<boolean>,
  systemReduced: Ref<boolean>,
  state: FilmState,
  viewCount: () => number
) {
  let dispose = () => {}
  let refresh = () => {}
  let scrollToProgressFn = (_targetProgress: number) => {}

  onMounted(() => {
    const el = root.value
    if (!el) return

    const find = (selector: string) => el.querySelector<HTMLElement>(selector)
    const film = find('.lx-film')
    const hero = find('.lx-hero')
    const discover = find('.lx-discover')
    const collection = find('.lx-collection')
    const connect = find('.lx-connect')
    const deploy = find('.lx-deploy')
    const footer = find('.lx-footer')

    if (!film || !hero || !discover || !collection || !connect || !deploy || !footer) return

    const heroHeader = find('.lx-hero-head')
    const heroFacts = find('.lx-hero-facts')
    const heroMedia = find('.lx-hero-media')
    const heroNote = find('.lx-hero-note')
    const listenCopy = find('.lx-listen-copy')

    const discoverCopy = find('.lx-discover-copy')
    const discoverStage = find('.lx-discover-stage-frame')
    const discoverRadar = find('.lx-radar-ring')

    const collectionHead = find('.lx-collection-head')
    const productWindow = find('.lx-product-window')
    const panels = [...el.querySelectorAll<HTMLElement>('.lx-view-copy')]
    const shots = [...el.querySelectorAll<HTMLElement>('.lx-product-shot')]
    const videos = [...el.querySelectorAll<HTMLVideoElement>('video[data-film-clip]')]
    const connectDiagram = find('.lx-arch-diagram')

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    systemReduced.value = reduced.matches

    let disposed = false
    let frame = 0
    const listeners: (() => void)[] = []

    const listenTo = (target: EventTarget, event: string, handler: EventListener) => {
      target.addEventListener(event, handler)
      listeners.push(() => target.removeEventListener(event, handler))
    }

    const clamp = (n: number) => Math.max(0, Math.min(1, n))
    const smooth = (n: number) => {
      const x = clamp(n)
      return x * x * (3 - 2 * x)
    }

    const paint = (node: HTMLElement | null, alpha: number, transform = '') => {
      if (!node) return
      node.style.opacity = `${alpha.toFixed(4)}`
      node.style.visibility = alpha < 0.02 ? 'hidden' : 'visible'
      node.style.transform = transform
    }

    const stage = (node: HTMLElement, alpha: number, transform = '') => {
      paint(node, alpha, transform)
      node.inert = alpha < 0.4
    }

    const clearInlineStyles = () => {
      const all = [
        hero, discover, collection, connect, deploy, footer,
        heroHeader, heroFacts, heroMedia, heroNote, listenCopy,
        discoverCopy, discoverStage, discoverRadar,
        collectionHead, productWindow, connectDiagram,
        ...panels, ...shots,
      ]
      all.forEach(node => {
        if (!node) return
        node.style.opacity = ''
        node.style.visibility = ''
        node.style.transform = ''
        node.style.clipPath = ''
        node.inert = false
      })
    }

    const saveData = Boolean(
      (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData
    )

    const loadClip = (video: HTMLVideoElement) => {
      if (saveData || video.dataset.failed || video.hasAttribute('src')) return
      const mobile = window.innerWidth < 760 && video.dataset.noMobileClip !== 'true'
      video.muted = true
      video.preload = 'auto'
      video.src = withBase(`/showcase/${video.dataset.filmClip}${mobile ? '-mobile' : ''}.mp4`)
      video.load()
    }

    const scrub = (name: string, fraction: number) => {
      const video = videos.find(v => v.dataset.filmClip === name)
      if (!video) return
      loadClip(video)
      if (!Number.isFinite(video.duration) || !video.duration || video.seeking || video.readyState < 1) return
      const desired = clamp(fraction) * Math.max(0, video.duration - 0.06)
      const delta = desired - video.currentTime
      if (Math.abs(delta) > 0.025) {
        video.currentTime += Math.abs(delta) < 0.12 ? delta : delta * 0.35
      }
    }

    const update = () => {
      frame = 0
      if (disposed) return

      if (resting.value) {
        clearInlineStyles()
        videos.forEach(v => v.pause())
        el.style.setProperty('--film-progress', '0')
        el.classList.remove('is-closing')
        return
      }

      const mobile = window.innerWidth < 760
      if (mobile) {
        clearInlineStyles()
        const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight)
        const mp = clamp(window.scrollY / maxScroll)
        state.progress.value = mp
        el.style.setProperty('--film-progress', mp.toFixed(5))
        return
      }
      const rect = film.getBoundingClientRect()
      const scrollable = Math.max(1, rect.height - window.innerHeight)
      const p = clamp(-rect.top / scrollable)
      state.progress.value = p
      el.style.setProperty('--film-progress', p.toFixed(5))

      // Determine active act for ambient shader & nav indicator
      if (p < 0.21) state.activeAct.value = 0
      else if (p < 0.38) state.activeAct.value = 1
      else if (p < 0.76) state.activeAct.value = 2
      else if (p < 0.89) state.activeAct.value = 3
      else state.activeAct.value = 4

      // ───────────────────────────────────────────────────────────────
      // ACT 0 (0.00 -> 0.21): Hero Opening -> Immersive Listening
      // ───────────────────────────────────────────────────────────────
      const h = clamp(p / 0.19)
      const entry = smooth(h / 0.48)
      const immersion = smooth((h - 0.34) / 0.42)
      const heroExit = smooth((p - 0.175) / 0.05)

      stage(hero, 1 - heroExit, `translate3d(0,${(-heroExit * 10).toFixed(2)}vh,0) scale(${(1 - heroExit * 0.05).toFixed(4)})`)
      paint(heroHeader, 1 - smooth(h / 0.32), `translate3d(0,${(-h * 140).toFixed(1)}px,0)`)
      if (heroHeader) heroHeader.inert = h > 0.32
      paint(heroFacts, 1 - smooth(h / 0.25), `translate3d(0,${(-h * 70).toFixed(1)}px,0)`)
      paint(heroNote, 1 - entry)

      const listenAlpha = smooth((immersion - 0.2) / 0.5) * (1 - smooth((p - 0.165) / 0.035))
      paint(listenCopy, listenAlpha, `translate3d(0,${((1 - immersion) * 44).toFixed(1)}px,0)`)
      if (listenCopy) listenCopy.inert = listenAlpha < 0.45

      paint(
        heroMedia,
        1,
        `translate3d(${(immersion * 32).toFixed(2)}%,${(-entry * 24 - immersion * 5).toFixed(2)}vh,0) scale(${(1 + entry * 0.06 - immersion * 0.05).toFixed(4)}) rotateX(${((1 - entry) * 9).toFixed(2)}deg) rotateY(${(-immersion * 6).toFixed(2)}deg)`
      )
      if (p < 0.24) scrub('listening', clamp(p / 0.2))

      // ───────────────────────────────────────────────────────────────
      // ACT 1 (0.20 -> 0.38): Discover Music & Cross-Platform Radar (NEW!)
      // ───────────────────────────────────────────────────────────────
      const dIn = smooth((p - 0.195) / 0.045)
      const dOut = smooth((p - 0.355) / 0.045)
      const dLocal = clamp((p - 0.21) / 0.15)
      stage(
        discover,
        dIn * (1 - dOut),
        `translate3d(0,${((1 - dIn) * 8 - dOut * 8).toFixed(2)}vh,0) scale(${(0.95 + dIn * 0.05 - dOut * 0.05).toFixed(4)})`
      )
      paint(discoverCopy, dIn * (1 - dOut), `translate3d(${((1 - dIn) * -28).toFixed(1)}px,0,0)`)
      paint(
        discoverStage,
        dIn * (1 - dOut),
        `perspective(1800px) translate3d(${((1 - dIn) * 32).toFixed(1)}px,${(-Math.sin(dLocal * Math.PI) * 10).toFixed(1)}px,0) rotateY(${(mobile ? 0 : 4 - dLocal * 8).toFixed(2)}deg)`
      )
      paint(discoverRadar, dIn * (1 - dOut), `scale(${(0.75 + dLocal * 0.45).toFixed(3)}) rotate(${(dLocal * 90).toFixed(1)}deg)`)
      state.activePlatformCount.value = Math.min(10, Math.max(1, Math.ceil(dLocal * 11)))
      if (p > 0.16 && p < 0.41) scrub('discover', dLocal)

      // ───────────────────────────────────────────────────────────────
      // ACT 2 (0.37 -> 0.76): 6-Module Product Showcase Cinema
      // ───────────────────────────────────────────────────────────────
      const cIn = smooth((p - 0.365) / 0.045)
      const cOut = smooth((p - 0.735) / 0.045)
      stage(
        collection,
        cIn * (1 - cOut),
        `translate3d(0,${((1 - cIn) * 9 - cOut * 7).toFixed(2)}vh,0) scale(${(0.96 + cIn * 0.04 - cOut * 0.07).toFixed(4)})`
      )

      const c = clamp((p - 0.39) / 0.345)
      const count = viewCount()
      const position = c * count
      const index = Math.min(count - 1, Math.floor(position))
      const local = c === 1 ? 1 : position - index
      state.activeView.value = index

      const textIn = index === 0 ? 1 : smooth(local / 0.22)
      const textOut = index === count - 1 ? 0 : smooth((local - 0.82) / 0.18)

      panels.forEach((panel, i) => {
        const alpha = i === index ? textIn * (1 - textOut) * (1 - smooth(cOut / 0.65)) : 0
        paint(panel, alpha, `translate3d(0,${((1 - alpha) * 18).toFixed(1)}px,0)`)
        panel.inert = i !== index || cIn < 0.75 || cOut > 0.25
      })

      paint(collectionHead, cIn * (1 - smooth(cOut / 0.65)))
      paint(
        productWindow,
        1,
        `perspective(1800px) rotateY(${(mobile ? 0 : -3.5 + c * 7).toFixed(2)}deg) translate3d(0,${(-Math.sin(c * Math.PI) * 12).toFixed(1)}px,0)`
      )

      shots.forEach((shot, i) => {
        const reveal = i === 0 ? 1 : clamp((position - i + 0.16) / 0.32)
        shot.style.clipPath = `inset(${((1 - reveal) * 100).toFixed(2)}% 0 0 0)`
        shot.style.transform = `scale(${(1 + (i === index ? (1 - local) * 0.025 : 0)).toFixed(4)})`
      })

      if (p > 0.34 && p < 0.78) {
        const activeShot = shots[index]
        const clip = activeShot?.querySelector<HTMLVideoElement>('video')
        if (clip && clip.dataset.filmClip) scrub(clip.dataset.filmClip, local)
        for (const neighbour of [index - 1, index + 1]) {
          const next = shots[neighbour]?.querySelector<HTMLVideoElement>('video')
          if (next) loadClip(next)
        }
      }

      // ───────────────────────────────────────────────────────────────
      // ACT 3 (0.75 -> 0.89): Multi-Client Ecosystem & Data-Bus Diagram
      // ───────────────────────────────────────────────────────────────
      const connIn = smooth((p - 0.75) / 0.045)
      const connOut = smooth((p - 0.865) / 0.04)
      stage(
        connect,
        connIn * (1 - connOut),
        `translate3d(0,${((1 - connIn) * 12 - connOut * 10).toFixed(2)}vh,0) scale(${(0.95 + connIn * 0.05).toFixed(4)})`
      )
      const diagIn = smooth((p - 0.77) / 0.04)
      paint(connectDiagram, diagIn, `translate3d(${((1 - diagIn) * 24).toFixed(1)}px,0,0)`)
      connectDiagram?.classList.toggle('is-in-view', p > 0.74 && p < 0.91)

      // ───────────────────────────────────────────────────────────────
      // ACT 4 (0.88 -> 1.00): Deploy Anywhere & Architectural Closing
      // ───────────────────────────────────────────────────────────────
      const closing = smooth((p - 0.88) / 0.065)
      stage(deploy, closing, `translate3d(0,${((1 - closing) * 18).toFixed(2)}vh,0)`)
      stage(footer, smooth((p - 0.935) / 0.04), `translate3d(0,${((1 - closing) * 32).toFixed(1)}px,0)`)
      el.classList.toggle('is-closing', p > 0.91)
    }

    refresh = () => {
      if (!disposed && !frame) frame = requestAnimationFrame(update)
    }

    scrollToProgressFn = (targetProgress: number) => {
      if (resting.value) return
      const rect = film.getBoundingClientRect()
      const topAbs = window.scrollY + rect.top
      const scrollable = Math.max(1, rect.height - window.innerHeight)
      window.scrollTo({
        top: Math.round(topAbs + clamp(targetProgress) * scrollable),
        behavior: 'smooth',
      })
    }

    videos.forEach(video => {
      listenTo(video, 'loadedmetadata', refresh)
      listenTo(video, 'loadeddata', () => {
        video.classList.add('has-frame')
        refresh()
      })
      listenTo(video, 'seeked', () => {
        video.classList.add('has-frame')
        refresh()
      })
      listenTo(video, 'error', () => {
        video.dataset.failed = 'true'
        video.classList.remove('has-frame')
      })
    })

    const reducedChanged = () => {
      systemReduced.value = reduced.matches
      nextTick(refresh)
    }
    reduced.addEventListener('change', reducedChanged)
    window.addEventListener('scroll', refresh, { passive: true })
    window.addEventListener('resize', refresh, { passive: true })

    ready.value = true
    nextTick(refresh)

    dispose = () => {
      disposed = true
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', refresh)
      window.removeEventListener('resize', refresh)
      reduced.removeEventListener('change', reducedChanged)
      listeners.forEach(remove => remove())
      videos.forEach(video => {
        video.pause()
        video.removeAttribute('src')
        video.load()
      })
    }
  })

  onBeforeUnmount(() => dispose())

  return {
    requestUpdate: () => refresh(),
    scrollToProgress: (p: number) => scrollToProgressFn(p),
  }
}
