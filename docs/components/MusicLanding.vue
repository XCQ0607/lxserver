<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { withBase } from 'vitepress'
import { useMusicFilm } from './useMusicFilm'
import { useAcousticCanvas } from './useAcousticCanvas'
import './music-landing.css'

const props = defineProps<{ lang: 'zh' | 'en' }>()
const english = computed(() => props.lang === 'en')

const doc = (path: string) => {
  const [page, hash] = path.split('#')
  return withBase(`${english.value ? '/en' : ''}/${page}${page ? '.html' : ''}${hash ? `#${hash}` : ''}`)
}

// All showcase posters and static captures are .png in docs/public/showcase/
const asset = (name: string) => withBase(`/showcase/${name}.png`)

const clipNames: Record<string, string> = {
  search: 'search',
  playlists: 'playlists',
  charts: 'charts',
  mv: 'mv',
  themes: 'themes',
  'local-library': 'local-library',
  console: 'console',
}

const noMobileClip = new Set(['mv'])
const mobileShot = (image: string) => (image === 'local-library' ? asset('local-library-mobile') : '')
const clipFor = (image: string) => clipNames[image] || ''
const posterFor = (image: string) => {
  if (image === 'local-library') return asset('local-library')
  return asset(clipFor(image) ? `${clipFor(image)}-poster` : image)
}

const platforms = [
  'QQ 音乐', '网易云音乐', '酷狗音乐', '酷我音乐', '咪咕音乐',
  '汽水音乐', 'YouTube Music', 'Apple Music', 'Deezer', 'ListenBrainz',
]

const platformsEn = [
  'QQ Music', 'NetEase', 'Kugou', 'Kuwo', 'Migu',
  'Qishui', 'YouTube Music', 'Apple Music', 'Deezer', 'ListenBrainz',
]

const copy = computed(() =>
  english.value
    ? {
        skip: 'Skip to content',
        navChapters: [
          { label: 'Player', target: 0.13, act: 0 },
          { label: 'Discover', target: 0.28, act: 1 },
          { label: 'Showcase', target: 0.43, act: 2 },
          { label: 'Clients', target: 0.81, act: 3 },
          { label: 'Deploy', target: 0.94, act: 4 },
        ],
        docs: 'Docs',
        start: 'Deploy server',
        motionOn: 'Pause motion',
        motionOff: 'Resume motion',
        motionReduced: 'Reduced motion active',
        heroBadge: 'v2.2.1 · Apache-2.0 · Port 9527',
        heroTitle: 'Self-hosted music hub and multi-device sync server.',
        heroBody:
          'Run one Node.js or Docker service for your immersive Web player, 10-platform discovery radar, lossless local library, LX Music sync, and Subsonic clients.',
        heroPrimary: 'Deploy server',
        heroSecondary: 'Read documentation',
        heroFacts: [
          { value: '10', label: 'Discovery platforms' },
          { value: 'FLAC / 4K', label: 'Lossless & MV' },
          { value: '9527', label: 'Single-port hub' },
          { value: 'Subsonic', label: 'API + WebDAV + OpenList' },
        ],
        heroNote: 'Scroll to explore the continuous product tour',
        listenEyebrow: '01 · Immersive Web Player',
        listenTitle: ['Less noise.', 'Only the music.'],
        listenBody:
          'Dynamic cover ambience, word-by-word lyrics with romaji and translation, live dot-matrix spectrum, and read-through lossless caching built directly into the browser.',
        listenSpecs: ['Word-by-word lyrics', 'Dot-matrix spectrum', '4K MV playback', 'Read-through cache'],
        listenLink: 'Read Web player guide',
        discoverEyebrow: '02 · New in v2.2 — Discover & Radar',
        discoverTitle: ['Ten platforms.', 'One discovery radar.'],
        discoverBody:
          'Stream official posters, curated stations, new releases, and personalized 30-track radar mixes seeded from any song or playlist via SSE — with automatic cross-platform source matching.',
        discoverPillars: [
          { title: 'SSE streaming feed', desc: 'Progressive chunk loading across 10 music platforms.' },
          { title: 'Seed-based radar', desc: 'Generate 30-track recommendations from playlists or single tracks.' },
          { title: 'Auto source matching', desc: 'Play tracks from Qishui, YouTube Music, or Apple Music seamlessly.' },
        ],
        discoverLink: 'Explore Discover & Radar',
        libraryEyebrow: '03 · Complete Workspace',
        libraryTitle: ['One server.', 'Every view in reach.'],
        libraryIntro: 'Scroll continuously or select any module to inspect the live product interface.',
        views: [
          {
            title: 'Aggregate search across five sources.',
            short: 'Search',
            tag: '5-Source Merge',
            text: 'Search songs, artists, and albums across five platforms in one unified table. Duplicate tracks merge automatically with Master, Hi-Res, lossless, and MV badges visible at a glance.',
            link: 'Read search guide',
            path: 'guide/web-player',
            image: 'search',
            alt: 'Aggregated multi-source music search results showing platform and quality badges',
          },
          {
            title: 'Curated playlists and synced collections.',
            short: 'Playlists',
            tag: 'Cross-Platform',
            text: 'Browse trending, featured, and rising playlists across platforms. Save favourites to your personal account while playback controls remain docked at the bottom.',
            link: 'Read playlist guide',
            path: 'guide/web-player',
            image: 'playlists',
            alt: 'Curated playlist browser with spotlight banner and cover cards',
          },
          {
            title: 'Official charts updated in one place.',
            short: 'Charts',
            tag: 'Live Rankings',
            text: 'Switch between rising, new release, hip-hop, classical, electronic, and ACG charts with one click, and queue the entire chart immediately.',
            link: 'Read charts guide',
            path: 'guide/web-player',
            image: 'charts',
            alt: 'Music charts view showing ranked songs with Hi-Res and downloaded status',
          },
          {
            title: 'Full-platform 4K MV playback and download.',
            short: '4K MV',
            tag: 'Multi-Resolution',
            text: 'Watch music videos directly inside the player with resolution switching up to 4K, HLS same-origin proxy streaming, one-click MV downloads, and jump-to-original-track search.',
            link: 'Read MV playback guide',
            path: 'guide/web-player',
            image: 'mv',
            alt: 'Built-in dark cinema MV player with resolution badge, download, and original track search controls',
          },
          {
            title: 'Five colour themes and dark studio mode.',
            short: 'Themes',
            tag: 'Personalization',
            text: 'Switch between light, dark, or system appearance with five curated palettes — Emerald, Deep Blue, Warm Sun, Nebula, and Crimson — plus customizable playback visual effects.',
            link: 'Open player settings',
            path: 'guide/web-player',
            image: 'themes',
            alt: 'Player appearance settings showing dark mode and five colour themes',
          },
          {
            title: 'Lossless local library with metadata inspection.',
            short: 'Local library',
            tag: 'FLAC & OpenList',
            text: 'Inspect bitrate, sample rate, embedded covers, and lyric completeness across your local directories. Prioritize server files and OpenList cloud cache before hitting online sources.',
            link: 'Read local library guide',
            path: 'guide/subsonic-local-library',
            image: 'local-library',
            alt: 'Local music library listing lossless bitrate, sample rate, and cover or lyric status',
          },
          {
            title: 'Real-time admin console and backup centre.',
            short: 'Admin console',
            tag: 'Ops & Backups',
            text: 'Monitor live CPU and memory curves, manage isolated user accounts and connected devices, mount custom sources, and automate WebDAV or OpenList cloud backups.',
            link: 'Read sync server guide',
            path: 'guide/sync-server',
            image: 'console',
            alt: 'Dark-mode administration dashboard with real-time CPU and memory graphs',
          },
        ],
        connectEyebrow: '04 · Multi-Client Ecosystem',
        connectTitle: ['Different clients.', 'One synchronized core.'],
        connectBody:
          'Listen in any desktop or mobile browser as an installable PWA, sync playlists with LX Music clients, or connect Subsonic apps to your local and cloud library.',
        clientLabel: 'Choose a client connection',
        clients: [
          {
            name: 'Web Player & PWA',
            protocol: 'HTTP / SSE / Range',
            detail: 'Open a browser or install as a standalone app.',
            body: 'Full access to Discover Radar, 5-source search, 4K MV, immersive lyrics, local library, and read-through caching with zero extra software.',
            link: 'Read Web player guide',
            path: 'guide/web-player',
            device: 'Browser · PWA',
            preview: 'player-immersive',
            previewAlt: 'Built-in Web player in immersive lyrics mode with cover art and spectrum',
          },
          {
            name: 'LX Music Sync',
            protocol: 'WebSocket Sync',
            detail: 'Keep playlists synced across desktop and mobile.',
            body: 'Connect official LX Music desktop and mobile clients with isolated per-user accounts, automatic conflict handling, and restorable snapshot history.',
            link: 'Configure LX Music sync',
            path: 'guide/sync-server',
            device: 'Windows · macOS · Android',
            preview: 'player-library',
            previewAlt: 'Synced personal collections, favourites, ratings, and custom playlists',
          },
          {
            name: 'Subsonic Clients',
            protocol: 'Subsonic /rest API',
            detail: 'Bring Feishin, Symfonium, or your preferred player.',
            body: 'Expose your local library, OpenList cloud cache, playlists, ratings, and lyrics through the standard Subsonic protocol with optional server-side transcoding.',
            link: 'Configure Subsonic API',
            path: 'guide/subsonic-local-library',
            device: 'Feishin · Symfonium · More',
            preview: 'subsonic',
            previewAlt: 'Feishin desktop client connected to LX Sync Server via the Subsonic API',
          },
        ],
        hubName: 'LX Sync Server',
        hubSub: 'Port 9527 · Node 22+',
        storageName: 'Storage & Backup',
        storageSub: 'Local · OpenList · WebDAV',
        closingEyebrow: '05 · Self-Host in 60 Seconds',
        closingTitle: ['Deploy on your NAS,', 'server, or desktop.'],
        closingBody:
          'Start with a single Docker Compose stack, build from Node.js 22 source, or download the standalone desktop release.',
        deploy: 'Open getting started guide',
        quickCmdLabel: 'Quick start with Docker',
        copyBtn: 'Copy command',
        copiedBtn: 'Copied',
        install: [
          {
            title: 'Docker Compose',
            meta: 'Recommended for NAS & servers',
            text: 'Persist data, cache, and music volumes with automatic restarts and optional read-only NAS library mounts.',
            label: 'Read Docker guide',
            path: 'guide/getting-started#docker-compose',
          },
          {
            title: 'Node.js Source',
            meta: 'Node.js >= 22.13.0',
            text: 'Clone, build TypeScript server bundles and Tailwind assets, and run directly or under PM2.',
            label: 'Build from source',
            path: 'guide/getting-started#build-from-source',
          },
          {
            title: 'Desktop App',
            meta: 'Electron · Cross-platform',
            text: 'Manage the sync server and listen inside a dedicated desktop window with pre-built release installers.',
            label: 'Download from Releases',
            path: '',
          },
        ],
        footer: 'Self-hosted. Open source. Built for listening.',
        configuration: 'Configuration',
        api: 'API Reference',
        subsonicApi: 'Subsonic API',
        operations: 'Backup & Recovery',
        footerNote: 'Apache-2.0 License · Copyright © 2026 xcq0607 & Contributors',
      }
    : {
        skip: '跳至正文',
        navChapters: [
          { label: '沉浸播放', target: 0.13, act: 0 },
          { label: '发现雷达', target: 0.28, act: 1 },
          { label: '全貌体验', target: 0.43, act: 2 },
          { label: '多端同步', target: 0.81, act: 3 },
          { label: '快速部署', target: 0.94, act: 4 },
        ],
        docs: '文档',
        start: '开始部署',
        motionOn: '暂停动态',
        motionOff: '开启动效',
        motionReduced: '已启用减弱动态',
        heroBadge: 'v2.2.1 · Apache-2.0 · 端口 9527',
        heroTitle: '私有音乐播放与多端同步服务端。',
        heroBody:
          '部署一套 Node.js 或 Docker 服务，同时拥有沉浸式 Web 播放器、10 平台发现雷达、无损本地曲库、LX Music 歌单同步与 Subsonic 协议接入。',
        heroPrimary: '开始部署',
        heroSecondary: '阅读文档',
        heroFacts: [
          { value: '10 平台', label: '发现与衍生雷达' },
          { value: '无损 / 4K', label: 'Hi-Res 与 MV 播放' },
          { value: '9527', label: '单端口一体化服务' },
          { value: 'Subsonic', label: '兼容客户端与云端缓存' },
        ],
        heroNote: '向下滚动，进入连续产品演示',
        listenEyebrow: '01 · 沉浸式 Web 播放器',
        listenTitle: ['世界安静下来。', '只留下音乐。'],
        listenBody:
          '动态封面氛围背景、逐字同步歌词（支持罗马音与中文翻译）、点阵实时音频频谱与流式读穿无损缓存，打开浏览器即刻聆听。',
        listenSpecs: ['逐字歌词 / 罗马音', '实时点阵频谱', '全平台 4K MV', '流式读穿缓存'],
        listenLink: '查看 Web 播放器指南',
        discoverEyebrow: '02 · v2.2 全新上线 — 发现音乐与衍生雷达',
        discoverTitle: ['十平台聚合。', '一处发现雷达。'],
        discoverBody:
          '通过 SSE 流式分块加载官方海报、场景电台、新歌速递与榜单速览；按任意歌单或单曲种子一键生成 30 首个性化推荐，无内置 SDK 平台自动跨源匹配播放。',
        discoverPillars: [
          { title: 'SSE 流式分块加载', desc: '整合主流华语与海外 10 大平台推荐内容，边到边显。' },
          { title: '种子衍生雷达', desc: '支持智能、按歌单、按单曲三种模式，一键存为歌单。' },
          { title: '跨平台自动转源', desc: '汽水音乐、YouTube Music、Apple Music 曲目无缝匹配播放。' },
        ],
        discoverLink: '了解发现与衍生雷达',
        libraryEyebrow: '03 · 核心功能全貌',
        libraryTitle: ['一套服务。', '每一面，都周全。'],
        libraryIntro: '随滚动连续切换真实产品录屏，或直接点击左侧章节跳转。',
        views: [
          {
            title: '五源聚合搜索，同曲智能合并。',
            short: '多源搜索',
            tag: '5 平台聚合',
            text: '歌曲、歌手、专辑全平台检索与自动去重合并，支持拖动调整平台优先级，Master、Hi-Res、无损与 MV 徽章一眼辨识。',
            link: '查看搜索与选源说明',
            path: 'guide/web-player',
            image: 'search',
            alt: '五源聚合搜索结果界面，展示多平台标签与无损音质徽章',
          },
          {
            title: '跨平台精选歌单与个人收藏。',
            short: '歌单与收藏',
            tag: '全平台浏览',
            text: '聚合网易云、QQ、酷狗、酷我、咪咕精选歌单，支持按推荐、最热、飙升筛选；底部播放条常驻，切换页面不打断聆听。',
            link: '查看歌单功能指南',
            path: 'guide/web-player',
            image: 'playlists',
            alt: '跨平台精选歌单页面，展示焦点横幅与歌单封面网格',
          },
          {
            title: '官方排行榜速览，一键播放全部。',
            short: '排行榜',
            tag: '实时榜单',
            text: '涵盖飙升榜、新歌榜、原创榜、说唱、古典、电音与 ACG 榜单，直观标注 Hi-Res 与本地已下载状态。',
            link: '了解排行榜与发现',
            path: 'guide/web-player',
            image: 'charts',
            alt: '官方音乐排行榜界面，展示榜单切换与歌曲列表',
          },
          {
            title: '全平台 4K MV 播放、切换与下载。',
            short: 'MV 影院',
            tag: '最高 4K · HLS',
            text: '支持网易、QQ、酷狗、酷我、咪咕全平台 MV 解析与多清晰度切换，内置 HLS 同源代理播放、一键下载 MV 与反查原曲。',
            link: '查看 MV 播放说明',
            path: 'guide/web-player',
            image: 'mv',
            alt: '内置暗黑 MV 影院播放器，展示清晰度标识、下载 MV 与搜原曲按钮',
          },
          {
            title: '五大主题配色与深浅模式自由切换。',
            short: '外观主题',
            tag: '视觉定制',
            text: '内置森之韵、深海谧、暖阳愿、紫微星、绯红月五套配色与明亮/暗黑/跟随系统模式，支持自定义播放背景与视觉特效。',
            link: '查看外观与设置文档',
            path: 'guide/web-player',
            image: 'themes',
            alt: '暗黑模式外观设置界面，展示五大主题配色与布局开关',
          },
          {
            title: '无损本地曲库与元数据完整度体检。',
            short: '本地曲库',
            tag: 'FLAC & OpenList',
            text: '清晰呈现码率、采样率、封面与歌词完整度；播放时优先命中本地与 OpenList 云端曲库，让珍藏音频井然有序。',
            link: '查看本地曲库指南',
            path: 'guide/subsonic-local-library',
            image: 'local-library',
            alt: '本地音乐库页面，展示无损码率、采样率及封面歌词完整度',
          },
          {
            title: '实时监控仪表盘与云端备份中枢。',
            short: '管理后台',
            tag: '运维与备份',
            text: '实时掌握 CPU 与内存负载曲线、多账号权限与在线设备状态，统一管理自定义音源、Subsonic 配置与 WebDAV / OpenList 备份。',
            link: '查看服务端管理文档',
            path: 'guide/sync-server',
            image: 'console',
            alt: '暗黑管理控制台，展示实时 CPU 和内存曲线、在线设备与 WebDAV 状态',
          },
        ],
        connectEyebrow: '04 · 多端生态连接',
        connectTitle: ['不同客户端。', '同一份音乐资产。'],
        connectBody:
          '桌前浏览器或手机 PWA、随身 LX Music 客户端，以及习惯的 Subsonic 播放器，全部连接至你自己的服务端。',
        clientLabel: '选择客户端连接方式',
        clients: [
          {
            name: 'Web 播放器 & PWA',
            protocol: 'HTTP / SSE / Range',
            detail: '打开浏览器即刻聆听，支持安装为独立应用。',
            body: '完整集成发现雷达、五源聚合搜索、4K MV、逐字歌词、本地曲库与流式读穿缓存，无需额外安装客户端。',
            link: '查看 Web 播放器指南',
            path: 'guide/web-player',
            device: '浏览器 · PWA',
            preview: 'player-immersive',
            previewAlt: '内置 Web 播放器沉浸歌词界面，展示封面氛围与点阵频谱',
          },
          {
            name: 'LX Music 同步',
            protocol: 'WebSocket 同步',
            detail: '歌单与收藏跨设备实时同步，多账号独立隔离。',
            body: '兼容 LX Music 桌面端与移动端同步协议，支持独立账号权限管理、自动历史快照与一键回滚恢复。',
            link: '查看 LX Music 同步设置',
            path: 'guide/sync-server',
            device: '桌面端 · 移动端',
            preview: 'player-library',
            previewAlt: '跨设备同步的个人收藏、我的评分与自定义歌单列表',
          },
          {
            name: 'Subsonic 客户端',
            protocol: 'Subsonic /rest 接口',
            detail: '接入 Feishin、Symfonium 等专业音乐客户端。',
            body: '通过标准 Subsonic 协议开放本地曲库、OpenList 云端缓存、评分歌单与歌词检索，并支持服务端按需转码。',
            link: '查看 Subsonic 配置指南',
            path: 'guide/subsonic-local-library',
            device: 'Feishin · Symfonium 等',
            preview: 'subsonic',
            previewAlt: 'Feishin 桌面客户端通过 Subsonic 协议连接 LX Sync Server 实拍界面',
          },
        ],
        hubName: 'LX Sync Server',
        hubSub: '端口 9527 · Node 22+',
        storageName: '存储与云备份',
        storageSub: '本地目录 · OpenList · WebDAV',
        closingEyebrow: '05 · 一分钟自有部署',
        closingTitle: ['部署在你的 NAS、', '服务器或个人电脑。'],
        closingBody:
          '支持 Docker Compose 一键编排、Node.js 22 源码编译，以及开箱即用的跨平台桌面客户端。',
        deploy: '查看快速开始指南',
        quickCmdLabel: 'Docker 一键启动',
        copyBtn: '复制命令',
        copiedBtn: '已复制',
        install: [
          {
            title: 'Docker Compose',
            meta: '推荐 · NAS 与服务器长期运行',
            text: '持久化挂载 data、cache 与 music 目录，支持额外只读挂载已有 NAS 曲库。',
            label: '查看 Docker 部署指南',
            path: 'guide/getting-started#docker-compose',
          },
          {
            title: 'Node.js 源码运行',
            meta: 'Node.js ≥ 22.13.0',
            text: '自由定制源码，自动构建服务端产物与播放器样式，支持 PM2 守护运行。',
            label: '查看源码构建步骤',
            path: 'guide/getting-started#从源码运行',
          },
          {
            title: '桌面客户端',
            meta: 'Electron · 独立桌面窗口',
            text: '在熟悉的桌面窗口中同时管理服务端与聆听音乐，直接从 Releases 下载安装包。',
            label: '前往 GitHub Releases',
            path: '',
          },
        ],
        footer: '自己部署。自由聆听。数据归你。',
        configuration: '配置指南',
        api: 'API 参考',
        subsonicApi: 'Subsonic 协议',
        operations: '备份与恢复',
        footerNote: 'Apache-2.0 开源协议 · Copyright © 2026 xcq0607 与贡献者',
      }
)

const dockerCmd = 'docker run -d --name lx-sync -p 9527:9527 -v ./data:/server/data -v ./music:/server/music xcq0607/lxserver:latest'

const root = ref<HTMLElement>()
const canvasRef = ref<HTMLCanvasElement>()
const progress = ref(0)
const activeAct = ref(0)
const activeView = ref(0)
const activePlatformCount = ref(10)
const selectedClient = ref(0)
const manualPause = ref(false)
const systemReduced = ref(false)
const ready = ref(false)
const copied = ref(false)
const mobileMenuOpen = ref(false)

const resting = computed(() => manualPause.value || systemReduced.value)
const client = computed(() => copy.value.clients[selectedClient.value])
const platformList = computed(() => (english.value ? platformsEn : platforms))

const { requestUpdate, scrollToProgress } = useMusicFilm(
  root,
  ready,
  resting,
  systemReduced,
  { progress, activeAct, activeView, activePlatformCount },
  () => copy.value.views.length
)

useAcousticCanvas(canvasRef, progress, resting, activeAct)

async function toggleMotion() {
  manualPause.value = !manualPause.value
  await nextTick()
  window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })
  requestUpdate()
}

function jumpToAct(targetProgress: number, restId: string) {
  mobileMenuOpen.value = false
  if (resting.value || window.innerWidth < 760) {
    document.getElementById(restId)?.scrollIntoView({ behavior: 'smooth' })
  } else {
    scrollToProgress(targetProgress)
  }
}

function jumpToView(index: number) {
  const count = copy.value.views.length
  const target = 0.39 + ((index + 0.35) / count) * 0.345
  if (resting.value) {
    activeView.value = index
  } else {
    scrollToProgress(target)
  }
}

function chooseClient(index: number, focus = false) {
  selectedClient.value = (index + 3) % 3
  if (focus) {
    nextTick(() => root.value?.querySelector<HTMLButtonElement>(`#lx-tab-${selectedClient.value}`)?.focus())
  }
}

async function copyDocker() {
  try {
    await navigator.clipboard.writeText(dockerCmd)
    copied.value = true
    setTimeout(() => {
      copied.value = false
    }, 1800)
  } catch {
    copied.value = false
  }
}
</script>

<template>
  <div
    ref="root"
    class="lx-landing"
    :class="{
      'is-animated': ready && !resting,
      'is-resting': resting,
      'is-english': english,
      'is-entered': ready,
    }"
  >
    <a class="lx-skip" href="#lx-main">{{ copy.skip }}</a>

    <!-- Persistent Lightweight Ambient Acoustic Field -->
    <canvas ref="canvasRef" class="lx-ambient-canvas" aria-hidden="true"></canvas>

    <!-- Fixed Architectural Header -->
    <header class="lx-nav">
      <div class="lx-nav-inner">
        <a class="lx-brand" :href="doc('')" aria-label="LX Sync Server">
          <span class="lx-brand-mark" aria-hidden="true">
            <svg width="20" height="22" viewBox="0 0 25 28" fill="none">
              <path d="M3 25V10L14 4V20M14 15L22 11V24" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" />
              <path d="M3 19L9 16" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" />
            </svg>
          </span>
          <span class="lx-brand-name">LX Sync Server</span>
          <span class="lx-version-pill">v2.2.1</span>
        </a>

        <nav class="lx-nav-chapters" :aria-label="english ? 'Page sections' : '页面章节'">
          <button
            v-for="item in copy.navChapters"
            :key="item.label"
            type="button"
            class="lx-chapter-btn"
            :class="{ 'is-active': !resting && activeAct === item.act }"
            @click="jumpToAct(item.target, `lx-act-${item.act}`)"
          >
            {{ item.label }}
          </button>
        </nav>

        <div class="lx-nav-actions">
          <a class="lx-nav-link" :href="doc('guide/getting-started')">{{ copy.docs }}</a>
          <a
            class="lx-nav-lang"
            :href="withBase(english ? '/' : '/en/')"
            :lang="english ? 'zh-CN' : 'en'"
            :aria-label="english ? '切换为简体中文' : 'Switch to English'"
          >
            {{ english ? '中文' : 'EN' }}
          </a>
          <a class="lx-btn lx-btn--primary lx-btn--nav" :href="doc('guide/getting-started')">
            <span>{{ copy.start }}</span>
            <svg class="lx-arrow" width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M3 11L11 3M11 3H4.5M11 3V9.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </a>
          <button
            type="button"
            class="lx-menu-toggle"
            :aria-expanded="mobileMenuOpen"
            :aria-label="english ? 'Toggle menu' : '展开导航菜单'"
            @click="mobileMenuOpen = !mobileMenuOpen"
          >
            <span></span><span></span>
          </button>
        </div>
      </div>

      <!-- Continuous Scroll Progress Hairline -->
      <div class="lx-progress-rail" aria-hidden="true">
        <div class="lx-progress-fill"></div>
      </div>

      <!-- Mobile Drawer -->
      <div v-if="mobileMenuOpen" class="lx-mobile-drawer">
        <button
          v-for="item in copy.navChapters"
          :key="item.label"
          type="button"
          class="lx-mobile-link"
          @click="jumpToAct(item.target, `lx-act-${item.act}`)"
        >
          {{ item.label }}
        </button>
        <a class="lx-mobile-link" :href="doc('guide/getting-started')">{{ copy.docs }}</a>
        <a class="lx-mobile-link" :href="withBase(english ? '/' : '/en/')">{{ english ? '简体中文' : 'English' }}</a>
      </div>
    </header>

    <!-- Continuous 5-Act Native-Scroll Cinema -->
    <main
      id="lx-main"
      class="lx-film"
      data-scene="lx-continuous-cinema"
      :class="{ 'is-live': ready && !resting, 'is-rest': resting }"
    >
      <div class="lx-film-stage">
        <!-- ═══════════════════════════════════════════════════════════
             ACT 0: Hero Entrance -> Immersive Listening Focus
             ═══════════════════════════════════════════════════════════ -->
        <section id="lx-act-0" class="lx-act lx-hero" aria-labelledby="lx-hero-title">
          <div class="lx-wrap lx-hero-stage">
            <div class="lx-hero-head">
              <div class="lx-hero-left">
                <p class="lx-eyebrow lx-enter-item">{{ copy.heroBadge }}</p>
                <h1 id="lx-hero-title" class="lx-hero-title lx-enter-item">{{ copy.heroTitle }}</h1>
              </div>
              <div class="lx-hero-right lx-enter-item">
                <p class="lx-hero-body">{{ copy.heroBody }}</p>
                <div class="lx-btn-row">
                  <a class="lx-btn lx-btn--primary" :href="doc('guide/getting-started')">
                    <span>{{ copy.heroPrimary }}</span>
                    <svg class="lx-arrow" width="15" height="15" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                      <path d="M3 11L11 3M11 3H4.5M11 3V9.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
                    </svg>
                  </a>
                  <a class="lx-btn lx-btn--secondary" :href="doc('guide/web-player')">
                    <span>{{ copy.heroSecondary }}</span>
                  </a>
                </div>
              </div>
            </div>

            <div class="lx-hero-facts lx-enter-item">
              <div v-for="fact in copy.heroFacts" :key="fact.label" class="lx-fact">
                <strong>{{ fact.value }}</strong>
                <span>{{ fact.label }}</span>
              </div>
            </div>

            <!-- Real Immersive Player Frame (scrubs listening.mp4 on scroll) -->
            <div class="lx-hero-media lx-enter-media">
              <div class="lx-frame-chrome" aria-hidden="true">
                <span class="lx-dots"><i></i><i></i><i></i></span>
                <span class="lx-frame-url">localhost:9527 · NOW PLAYING</span>
                <span class="lx-eq-bars"><i></i><i></i><i></i><i></i><i></i></span>
              </div>
              <div class="lx-frame-viewport">
                <img
                  :src="asset('listening-poster')"
                  :alt="english ? 'Immersive Web player showing album cover, synchronized lyrics with romaji and translation, and dot-matrix spectrum' : '沉浸式 Web 播放器界面，展示专辑封面、逐字罗马音翻译歌词与实时点阵频谱'"
                  width="1920"
                  height="1008"
                  fetchpriority="high"
                />
                <video
                  data-film-clip="listening"
                  :poster="asset('listening-poster')"
                  preload="none"
                  muted
                  playsinline
                  disablepictureinpicture
                  aria-hidden="true"
                ></video>
              </div>
            </div>

            <p class="lx-hero-note" aria-hidden="true">
              <span class="lx-scroll-cue"></span>
              {{ copy.heroNote }}
            </p>

            <!-- Listening Narrative (appears on left as player unfolds right) -->
            <div class="lx-listen-copy">
              <p class="lx-eyebrow">{{ copy.listenEyebrow }}</p>
              <h2>
                <span v-for="line in copy.listenTitle" :key="line">{{ line }}</span>
              </h2>
              <p class="lx-body-copy">{{ copy.listenBody }}</p>
              <ul class="lx-spec-pills">
                <li v-for="spec in copy.listenSpecs" :key="spec">{{ spec }}</li>
              </ul>
              <a class="lx-text-link" :href="doc('guide/web-player')">
                <span>{{ copy.listenLink }}</span>
                <svg class="lx-arrow" width="16" height="16" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="M3 11L11 3M11 3H4.5M11 3V9.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </a>
            </div>
          </div>
        </section>

        <!-- ═══════════════════════════════════════════════════════════
             ACT 1: NEW Spotlight — Discover Music & Cross-Platform Radar
             ═══════════════════════════════════════════════════════════ -->
        <section id="lx-act-1" class="lx-act lx-discover" aria-labelledby="lx-discover-title">
          <div class="lx-radar-ring" aria-hidden="true"></div>
          <div class="lx-wrap lx-discover-grid">
            <div class="lx-discover-copy">
              <p class="lx-eyebrow">{{ copy.discoverEyebrow }}</p>
              <h2 id="lx-discover-title">
                <span v-for="line in copy.discoverTitle" :key="line">{{ line }}</span>
              </h2>
              <p class="lx-body-copy">{{ copy.discoverBody }}</p>

              <div class="lx-platform-matrix" :aria-label="english ? 'Supported discovery platforms' : '支持聚合的发现平台'">
                <span
                  v-for="(plat, idx) in platformList"
                  :key="plat"
                  class="lx-platform-chip"
                  :class="{ 'is-lit': resting || idx < activePlatformCount }"
                >
                  {{ plat }}
                </span>
              </div>

              <div class="lx-pillar-list">
                <div v-for="pillar in copy.discoverPillars" :key="pillar.title" class="lx-pillar-item">
                  <h3>{{ pillar.title }}</h3>
                  <p>{{ pillar.desc }}</p>
                </div>
              </div>

              <a class="lx-text-link" :href="doc('guide/web-player')">
                <span>{{ copy.discoverLink }}</span>
                <svg class="lx-arrow" width="16" height="16" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="M3 11L11 3M11 3H4.5M11 3V9.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </a>
            </div>

            <div class="lx-discover-stage-frame">
              <div class="lx-frame-chrome" aria-hidden="true">
                <span class="lx-dots"><i></i><i></i><i></i></span>
                <span class="lx-frame-url">localhost:9527 · /discover · SSE Stream</span>
                <span class="lx-live-tag">LIVE RADAR</span>
              </div>
              <div class="lx-frame-viewport">
                <img
                  :src="asset('discover-poster')"
                  :alt="english ? 'Discover Music page showing multi-platform banners and seed-based personalized radar recommendations' : '发现音乐页面，展示多平台精选海报与按歌单/单曲种子生成的个性化衍生雷达'"
                  width="1920"
                  height="1008"
                  loading="lazy"
                />
                <video
                  data-film-clip="discover"
                  :poster="asset('discover-poster')"
                  preload="none"
                  muted
                  playsinline
                  disablepictureinpicture
                  aria-hidden="true"
                ></video>
              </div>
            </div>
          </div>
        </section>

        <!-- ═══════════════════════════════════════════════════════════
             ACT 2: 6-Module Product Showcase Cinema
             ═══════════════════════════════════════════════════════════ -->
        <section id="lx-act-2" class="lx-act lx-collection" aria-labelledby="lx-collection-title">
          <div class="lx-wrap lx-collection-stage">
            <div class="lx-collection-head">
              <div>
                <p class="lx-eyebrow">{{ copy.libraryEyebrow }}</p>
                <h2 id="lx-collection-title">
                  <span v-for="line in copy.libraryTitle" :key="line">{{ line }}</span>
                </h2>
              </div>
              <p class="lx-body-copy lx-collection-intro">{{ copy.libraryIntro }}</p>
            </div>

            <div class="lx-collection-body">
              <div class="lx-view-rail">
                <div class="lx-view-panels">
                  <article
                    v-for="(view, i) in copy.views"
                    :key="view.image"
                    class="lx-view-copy"
                    :class="{ 'is-current': activeView === i }"
                  >
                    <span class="lx-view-tag">{{ view.tag }}</span>
                    <h3>{{ view.title }}</h3>
                    <p>{{ view.text }}</p>
                    <a class="lx-text-link" :href="doc(view.path)">
                      <span>{{ view.link }}</span>
                      <svg class="lx-arrow" width="16" height="16" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                        <path d="M3 11L11 3M11 3H4.5M11 3V9.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
                      </svg>
                    </a>
                    <picture class="lx-rest-media">
                      <source v-if="mobileShot(view.image)" media="(max-width: 759px)" :srcset="mobileShot(view.image)" />
                      <img :src="posterFor(view.image)" :alt="view.alt" width="1920" height="1008" loading="lazy" />
                    </picture>
                  </article>
                </div>

                <!-- Interactive Chapter Stepper -->
                <div class="lx-view-stepper" role="tablist" :aria-label="english ? 'Product modules' : '产品功能模块'">
                  <button
                    v-for="(view, i) in copy.views"
                    :key="view.short"
                    type="button"
                    role="tab"
                    :aria-selected="activeView === i"
                    class="lx-step-pill"
                    :class="{ 'is-current': activeView === i }"
                    @click="jumpToView(i)"
                  >
                    <span class="lx-step-num">0{{ i + 1 }}</span>
                    <span class="lx-step-name">{{ view.short }}</span>
                  </button>
                </div>
              </div>

              <!-- Unified Product Cinema Window -->
              <div class="lx-product-window">
                <div class="lx-frame-chrome" aria-hidden="true">
                  <span class="lx-dots"><i></i><i></i><i></i></span>
                  <span class="lx-frame-url">lxserver / {{ copy.views[activeView].short }}</span>
                  <span class="lx-frame-step">0{{ activeView + 1 }} / 0{{ copy.views.length }}</span>
                </div>
                <div class="lx-product-viewport">
                  <div
                    v-for="(view, i) in copy.views"
                    :key="view.image"
                    class="lx-product-shot"
                    :class="{ 'is-current': activeView === i }"
                    :aria-hidden="activeView !== i"
                  >
                    <picture>
                      <source v-if="mobileShot(view.image)" media="(max-width: 759px)" :srcset="mobileShot(view.image)" />
                      <img :src="posterFor(view.image)" :alt="view.alt" width="1920" height="1008" loading="lazy" />
                    </picture>
                    <video
                      v-if="clipFor(view.image)"
                      :data-film-clip="clipFor(view.image)"
                      :data-no-mobile-clip="noMobileClip.has(view.image) ? 'true' : undefined"
                      :poster="posterFor(view.image)"
                      preload="none"
                      muted
                      playsinline
                      disablepictureinpicture
                      aria-hidden="true"
                    ></video>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- ═══════════════════════════════════════════════════════════
             ACT 3: Multi-Client Ecosystem & Pulsing Data-Bus Diagram
             ═══════════════════════════════════════════════════════════ -->
        <section id="lx-act-3" class="lx-act lx-connect" aria-labelledby="lx-connect-title">
          <div class="lx-wrap lx-connect-inner">
            <div class="lx-connect-head">
              <div>
                <p class="lx-eyebrow">{{ copy.connectEyebrow }}</p>
                <h2 id="lx-connect-title">
                  <span v-for="line in copy.connectTitle" :key="line">{{ line }}</span>
                </h2>
              </div>
              <p class="lx-body-copy">{{ copy.connectBody }}</p>
            </div>

            <div class="lx-connect-grid">
              <div class="lx-client-picker">
                <div class="lx-client-tabs" role="tablist" :aria-label="copy.clientLabel">
                  <button
                    v-for="(item, i) in copy.clients"
                    :id="`lx-tab-${i}`"
                    :key="item.name"
                    type="button"
                    role="tab"
                    :aria-selected="selectedClient === i"
                    aria-controls="lx-client-panel"
                    :tabindex="selectedClient === i ? 0 : -1"
                    @click="chooseClient(i)"
                    @keydown.right.prevent="chooseClient(i + 1, true)"
                    @keydown.left.prevent="chooseClient(i - 1, true)"
                    @keydown.home.prevent="chooseClient(0, true)"
                    @keydown.end.prevent="chooseClient(2, true)"
                  >
                    {{ item.name }}
                  </button>
                </div>

                <div
                  id="lx-client-panel"
                  class="lx-client-panel"
                  role="tabpanel"
                  :aria-labelledby="`lx-tab-${selectedClient}`"
                  tabindex="0"
                >
                  <Transition name="lx-panel-swap" mode="out-in">
                    <div :key="selectedClient" class="lx-client-detail">
                      <span class="lx-protocol-badge">{{ client.protocol }}</span>
                      <h3>{{ client.detail }}</h3>
                      <p>{{ client.body }}</p>
                      <a class="lx-text-link" :href="doc(client.path)">
                        <span>{{ client.link }}</span>
                        <svg class="lx-arrow" width="16" height="16" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                          <path d="M3 11L11 3M11 3H4.5M11 3V9.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
                        </svg>
                      </a>
                    </div>
                  </Transition>
                </div>
              </div>

              <!-- Pulsing Signal Bus + Live Real Client Preview (incl. Feishin Subsonic) -->
              <div class="lx-arch-diagram">
                <div class="lx-bus-strip" aria-hidden="true">
                  <div class="lx-bus-node">
                    <strong>{{ copy.storageName }}</strong>
                    <span>{{ copy.storageSub }}</span>
                  </div>
                  <div class="lx-bus-wire">
                    <span class="lx-wire-pulse"></span>
                  </div>
                  <div class="lx-bus-node lx-bus-node--hub">
                    <strong>{{ copy.hubName }}</strong>
                    <span>{{ copy.hubSub }}</span>
                  </div>
                  <div class="lx-bus-wire">
                    <span class="lx-wire-pulse lx-wire-pulse--delay"></span>
                  </div>
                  <div class="lx-bus-node lx-bus-node--active">
                    <strong>{{ client.name }}</strong>
                    <span>{{ client.device }}</span>
                  </div>
                </div>

                <div class="lx-client-preview">
                  <div class="lx-frame-chrome" aria-hidden="true">
                    <span class="lx-dots"><i></i><i></i><i></i></span>
                    <span class="lx-frame-url">{{ client.name }} · {{ client.protocol }}</span>
                    <span class="lx-live-tag">{{ client.device }}</span>
                  </div>
                  <div class="lx-client-preview-stage">
                    <Transition name="lx-preview-fade" mode="out-in">
                      <img
                        :key="client.preview"
                        :src="asset(client.preview)"
                        :alt="client.previewAlt"
                        width="1920"
                        height="1008"
                        loading="lazy"
                      />
                    </Transition>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- ═══════════════════════════════════════════════════════════
             ACT 4: Deploy Anywhere + Architectural Mint Closing + Footer
             ═══════════════════════════════════════════════════════════ -->
        <section id="lx-act-4" class="lx-act lx-deploy" aria-labelledby="lx-deploy-title">
          <div class="lx-wrap lx-deploy-inner">
            <div class="lx-deploy-top">
              <div>
                <p class="lx-eyebrow lx-eyebrow--dark">{{ copy.closingEyebrow }}</p>
                <h2 id="lx-deploy-title">
                  <span v-for="line in copy.closingTitle" :key="line">{{ line }}</span>
                </h2>
              </div>
              <div class="lx-deploy-cta">
                <p>{{ copy.closingBody }}</p>
                <a class="lx-btn lx-btn--dark" :href="doc('guide/getting-started')">
                  <span>{{ copy.deploy }}</span>
                  <svg class="lx-arrow" width="16" height="16" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                    <path d="M3 11L11 3M11 3H4.5M11 3V9.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                </a>
              </div>
            </div>

            <!-- Copyable Quick-Start Terminal Strip -->
            <div class="lx-terminal-strip">
              <span class="lx-terminal-label">{{ copy.quickCmdLabel }}</span>
              <code>{{ dockerCmd }}</code>
              <button type="button" class="lx-copy-btn" @click="copyDocker">
                <svg v-if="!copied" width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <rect x="5" y="5" width="9" height="9" rx="1.8" stroke="currentColor" stroke-width="1.5" />
                  <path d="M11 5V3.5A1.5 1.5 0 009.5 2h-6A1.5 1.5 0 002 3.5v6A1.5 1.5 0 003.5 11H5" stroke="currentColor" stroke-width="1.5" />
                </svg>
                <svg v-else width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M3 8.5L6.5 12L13 4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
                <span>{{ copied ? copy.copiedBtn : copy.copyBtn }}</span>
              </button>
            </div>

            <!-- Three Linked Deployment Cards -->
            <div class="lx-install-grid">
              <a
                v-for="item in copy.install"
                :key="item.title"
                class="lx-install-card"
                :href="item.path ? doc(item.path) : 'https://github.com/XCQ0607/lxserver/releases'"
              >
                <span class="lx-install-meta">{{ item.meta }}</span>
                <h3>{{ item.title }}</h3>
                <p>{{ item.text }}</p>
                <span class="lx-install-link">
                  {{ item.label }}
                  <svg class="lx-arrow" width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                    <path d="M3 11L11 3M11 3H4.5M11 3V9.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                </span>
              </a>
            </div>
          </div>
        </section>

        <footer class="lx-footer">
          <div class="lx-wrap lx-footer-inner">
            <div class="lx-footer-top">
              <p>{{ copy.footer }}</p>
              <nav :aria-label="english ? 'Documentation links' : '文档导航'">
                <a :href="doc('guide/configuration')">{{ copy.configuration }}</a>
                <a :href="doc('api/reference')">{{ copy.api }}</a>
                <a :href="doc('api/subsonic')">{{ copy.subsonicApi }}</a>
                <a :href="doc('guide/backup-recovery')">{{ copy.operations }}</a>
                <a href="https://github.com/XCQ0607/lxserver">GitHub ↗</a>
              </nav>
            </div>
            <p class="lx-footer-wordmark" aria-hidden="true"><span>LX</span><span>SYNC</span></p>
            <div class="lx-footer-bottom">
              <span>{{ copy.footerNote }}</span>
              <button
                type="button"
                class="lx-motion-toggle"
                :aria-pressed="resting"
                :disabled="systemReduced"
                @click="toggleMotion"
              >
                <span aria-hidden="true">{{ resting ? '▶' : 'Ⅱ' }}</span>
                {{ systemReduced ? copy.motionReduced : resting ? copy.motionOff : copy.motionOn }}
              </button>
            </div>
          </div>
        </footer>
      </div>
    </main>
  </div>
</template>
