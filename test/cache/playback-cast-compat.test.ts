import test, { after, mock } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { normalizeCastTarget } from '../../src/server/integrations/castAccess'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-playback-cast-compat-'))
const userPath = path.join(root, 'users')
fs.mkdirSync(userPath)
fs.writeFileSync(path.join(root, 'serverInfo.json'), '{"serverId":"test","version":2}')
const originalLx = global.lx
global.lx = { dataPath: root, userPath, config: { serverCacheLocation: 'data' } } as typeof global.lx
after(() => {
  global.lx = originalLx
  fs.rmSync(root, { recursive: true, force: true })
})

mock.timers.enable({ apis: ['setTimeout'] })
const { getCacheDir, indexManager } = require('../../src/server/music/fileCache') as typeof import('../../src/server/music/fileCache')
const { selectPlaybackCache } = require('../../src/server/music/playbackCacheSelection') as typeof import('../../src/server/music/playbackCacheSelection')
const { customIndexManager } = require('../../src/server/music/customMusicManager') as typeof import('../../src/server/music/customMusicManager')
mock.timers.reset()

const chromecastSource = fs.readFileSync(path.resolve(__dirname, '../../public/music/js/player/chromecast.js'), 'utf8')

function createChromecastHarness() {
  const requests: Array<{ url: string; mime: string }> = []
  let capturedTransport: any = null

  const button = {
    hidden: true,
    disabled: true,
    title: '',
    attrs: new Map<string, string>(),
    setAttribute(k: string, v: string) { this.attrs.set(k, v) },
    classList: { toggle() {} },
    addEventListener() {},
  }

  const session = {
    getVolume: () => 0.5,
    isMute: () => false,
    getCastDevice: () => ({ friendlyName: 'Living Room' }),
    getMediaSession: () => null,
    loadMedia: async () => {},
    endSession: () => {},
  }

  const castContext = {
    setOptions() {},
    addEventListener() {},
    getCurrentSession: () => session,
    requestSession: async () => {},
  }

  const playback = {
    connectRemote(transport: any) {
      capturedTransport = transport
      return { src: '', currentTime: 0, paused: true }
    },
    restoreLocal() {},
    emit() {},
  }

  const sandbox: Record<string, any> = {
    URL,
    AbortSignal,
    CustomEvent: class CustomEvent {
      type: string
      detail: any
      constructor(type: string, init?: { detail?: any }) {
        this.type = type
        this.detail = init?.detail
      }
    },
    location: { href: 'https://music.example.com/music/', origin: 'https://music.example.com' },
    navigator: { userAgent: 'Mozilla/5.0 Chrome/120.0.0.0' },
    document: {
      getElementById: (id: string) => (id === 'btn-cast' ? button : null),
      createElement: () => ({}),
      head: { appendChild() {} },
    },
    fetch: async (url: string, init?: { method?: string; body?: string }) => {
      if (url === '/api/music/cast/session' && init?.method === 'POST' && init.body) {
        const parsed = JSON.parse(init.body)
        requests.push(parsed)
        return {
          ok: true,
          json: async () => ({ id: `grant-${requests.length}`, url: `/api/music/cast/media?id=grant-${requests.length}`, mime: parsed.mime }),
        }
      }
      return { ok: true, json: async () => ({}) }
    },
    chrome: {
      cast: {
        AutoJoinPolicy: { TAB_AND_ORIGIN_SCOPED: 'tab_and_origin_scoped' },
        Image: class Image { constructor(public url: string) {} },
        media: {
          DEFAULT_MEDIA_RECEIVER_APP_ID: 'CC1AD845',
          MediaInfo: class MediaInfo { constructor(public contentId: string, public contentType: string) {} },
          MusicTrackMediaMetadata: class MusicTrackMediaMetadata {},
          LoadRequest: class LoadRequest { constructor(public media: any) {} },
        },
      },
    },
    cast: {
      framework: {
        CastContext: { getInstance: () => castContext },
        CastContextEventType: { CAST_STATE_CHANGED: 'castStateChanged', SESSION_STATE_CHANGED: 'sessionStateChanged' },
        SessionState: { SESSION_STARTED: 'SESSION_STARTED', SESSION_RESUMED: 'SESSION_RESUMED', SESSION_ENDED: 'SESSION_ENDED' },
        RemotePlayer: class RemotePlayer {
          volumeLevel = 0.5
          isMuted = false
          isPaused = true
          currentTime = 0
          duration = 180
        },
        RemotePlayerController: class RemotePlayerController {
          addEventListener() {}
          playOrPause() {}
          seek() {}
          setVolumeLevel() {}
          muteOrUnmute() {}
        },
        RemotePlayerEventType: { ANY_CHANGE: 'anyChange' },
      },
    },
  }
  sandbox.window = sandbox
  sandbox.window.LXPlayback = playback
  sandbox.window.isSecureContext = true
  sandbox.window.dispatchEvent = () => true
  sandbox.window.getUserAuthHeaders = () => ({})
  sandbox.window.getCastSong = () => ({ name: 'Test Song', singer: 'Test Artist' })

  vm.runInNewContext(chromecastSource, sandbox, { filename: 'chromecast.js' })
  assert.ok(capturedTransport, 'chromecast.js should connect CastOutput when an active session exists')

  return {
    async probeMime(source: string, song: Record<string, any> = {}) {
      sandbox.window.getCastSong = () => ({ name: 'Test', singer: 'Artist', ...song })
      capturedTransport.src = source
      const before = requests.length
      await capturedTransport.load()
      assert.equal(requests.length, before + 1)
      return requests[requests.length - 1]
    },
  }
}

test('castAccess allows query-form /api/music/cache/file URLs and continues rejecting invalid paths', async () => {
  assert.equal(
    await normalizeCastTarget('/api/music/cache/file?user=alice&filename=a%2Fb.flac&folder=music'),
    '/api/music/cache/file?user=alice&filename=a%2Fb.flac&folder=music',
  )
  assert.equal(
    await normalizeCastTarget('/api/music/cache/file?user=alice&filename=a%2Fb.flac&folder=music&token=secret#hash'),
    '/api/music/cache/file?user=alice&filename=a%2Fb.flac&folder=music',
  )
  assert.equal(
    await normalizeCastTarget('/api/music/cache/file/alice/a.flac?folder=music'),
    '/api/music/cache/file/alice/a.flac?folder=music',
  )
  assert.equal(
    await normalizeCastTarget('/api/music/custom/file?filename=a%2Fb.flac&user=alice'),
    '/api/music/custom/file?filename=a%2Fb.flac&user=alice',
  )

  for (const invalid of [
    '/api/files/download',
    '/api/music/cache/files?user=alice',
    '/api/music/cache/file2?user=alice&filename=a.flac',
    '/api/music/cache/file/../../admin',
    '/api/music/download?url=http://127.0.0.1/secret.mp3',
  ]) {
    await assert.rejects(normalizeCastTarget(invalid))
  }
})

test('chromecast.js mimeFor detects audio MIME types from query filename, download url, and pathname', async () => {
  const harness = createChromecastHarness()

  const flacZh = await harness.probeMime(`/api/music/cache/file?filename=${encodeURIComponent('周杰伦/晴天.flac')}&folder=music`)
  assert.equal(flacZh.mime, 'audio/flac')

  const m4a = await harness.probeMime('/api/music/cache/file?filename=a%2Fb.m4a&folder=music')
  assert.equal(m4a.mime, 'audio/mp4')

  const opus = await harness.probeMime('/api/music/cache/file?filename=a%2Fb.opus&folder=music')
  assert.equal(opus.mime, 'audio/ogg')

  const wav = await harness.probeMime('/api/music/custom/file?filename=dir%2Fsub%2Ftrack.wav&user=alice')
  assert.equal(wav.mime, 'audio/wav')

  const aac = await harness.probeMime('/api/music/cache/file?filename=a%2Fb.aac&folder=cache')
  assert.equal(aac.mime, 'audio/aac')

  const downloadProxy = await harness.probeMime('/api/music/download?url=' + encodeURIComponent('https://cdn.example.com/music/song.flac?sign=123'))
  assert.equal(downloadProxy.mime, 'audio/flac')

  const pathFallback = await harness.probeMime('/api/music/cache/file/alice/song.flac?folder=music')
  assert.equal(pathFallback.mime, 'audio/flac')

  const mp3Default = await harness.probeMime('/api/music/cache/file?filename=a%2Fb.mp3&folder=music')
  assert.equal(mp3Default.mime, 'audio/mpeg')
})

test('playbackCacheSelection outputs reverse-proxy-safe query URLs for nested subdirectories across music, cache, and custom', async t => {
  const owner = 'nested_user'
  const fixtureAudio = 'complete audio fixture'

  const writeCache = (folder: 'music' | 'cache', id: string, quality: string, rel: string) => {
    const dir = getCacheDir(owner, folder === 'music')
    const full = path.join(dir, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, fixtureAudio)
    indexManager.update(owner, {
      id,
      songmid: id,
      name: '晴天',
      singer: '周杰伦',
      album: '叶惠美',
      interval: '04:29',
      source: 'tx',
      quality,
      filename: rel,
      folder,
      size: fixtureAudio.length,
      mtime: Date.now(),
      ext: path.extname(rel).slice(1),
    }, folder)
  }

  const musicRel = '周杰伦/叶惠美/晴天.flac'
  writeCache('music', 'tx_nested_music', 'flac', musicRel)
  const musicHit = await selectPlaybackCache({
    songs: [{ id: 'tx_nested_music', source: 'tx', name: '晴天', singer: '周杰伦', interval: '04:29' }],
    quality: 'flac',
    exactQuality: true,
  }, owner)
  assert.equal(musicHit.exists, true)
  if (musicHit.exists) {
    assert.equal(musicHit.url, `/api/music/cache/file?user=${encodeURIComponent(owner)}&filename=${encodeURIComponent(musicRel)}&folder=music`)
    assert.equal(new URL(musicHit.url, 'https://local.invalid').pathname, '/api/music/cache/file')
    assert.equal(await normalizeCastTarget(musicHit.url), musicHit.url)
  }

  const cacheRel = 'Artist/Album/Disc1/track.mp3'
  writeCache('cache', 'tx_nested_cache', '320k', cacheRel)
  const cacheHit = await selectPlaybackCache({
    songs: [{ id: 'tx_nested_cache', source: 'tx', name: '晴天', singer: '周杰伦', interval: '04:29' }],
    quality: '320k',
    exactQuality: true,
  }, owner)
  assert.equal(cacheHit.exists, true)
  if (cacheHit.exists) {
    assert.equal(cacheHit.url, `/api/music/cache/file?user=${encodeURIComponent(owner)}&filename=${encodeURIComponent(cacheRel)}&folder=cache`)
    assert.equal(new URL(cacheHit.url, 'https://local.invalid').pathname, '/api/music/cache/file')
    assert.equal(await normalizeCastTarget(cacheHit.url), cacheHit.url)
  }

  const customDir = path.join(root, 'custom_nested')
  const customRel = 'Lossless/2003/周杰伦 - 晴天.flac'
  fs.mkdirSync(path.dirname(path.join(customDir, customRel)), { recursive: true })
  fs.writeFileSync(path.join(customDir, customRel), fixtureAudio)
  const prevUsers = global.lx.config.users
  global.lx.config.users = [
    ...(Array.isArray(prevUsers) ? prevUsers : []),
    { name: owner, enableCustomMusicDir: true, customMusicDir: customDir } as any,
  ]
  t.after(() => {
    global.lx.config.users = prevUsers
  })
  customIndexManager.set(owner, customRel, {
    id: 'nestedcustom1',
    songmid: 'nestedcustom1',
    name: '晴天',
    singer: '周杰伦',
    album: '叶惠美',
    interval: '04:29',
    source: 'tx',
    quality: 'flac',
    filename: customRel,
    folder: 'custom',
    mtime: Date.now(),
    size: fixtureAudio.length,
    ext: 'flac',
  })
  customIndexManager.save(owner)

  const customHit = await selectPlaybackCache({
    songs: [{ id: 'tx_nestedcustom1', source: 'tx', name: '晴天', singer: '周杰伦', interval: '04:29' }],
    quality: 'flac',
    exactQuality: true,
  }, owner)
  assert.equal(customHit.exists, true)
  if (customHit.exists) {
    assert.equal(customHit.url, `/api/music/custom/file?filename=${encodeURIComponent(customRel)}&user=${encodeURIComponent(owner)}`)
    assert.equal(new URL(customHit.url, 'https://local.invalid').pathname, '/api/music/custom/file')
    const normalizedCustom = new URL(await normalizeCastTarget(customHit.url), 'https://local.invalid')
    assert.equal(normalizedCustom.pathname, '/api/music/custom/file')
    assert.equal(normalizedCustom.searchParams.get('filename'), customRel)
    assert.equal(normalizedCustom.searchParams.get('user'), owner)
  }
})
