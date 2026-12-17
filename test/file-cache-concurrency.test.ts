import nodeTest, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const test: typeof nodeTest = nodeTest
const suiteRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-file-cache-concurrency-'))
process.once('exit', () => fs.rmSync(suiteRoot, { recursive: true, force: true }))
;(global as any).lx = { dataPath: suiteRoot, userPath: suiteRoot, config: { users: [], serverCacheLocation: 'data' } }

const { MusicTagger } = require('music-tag-native')
const {
  MAX_COVER_BYTES,
  createDownloadSemaphore,
  downloadAndCache,
  getCacheDir,
  getDownloadConcurrencyStats,
  getLyricFetcher,
  getMaxConcurrentDownloads,
  indexManager,
  parseMaxConcurrentDownloads,
  setLyricFetcher,
  setUserCacheLocation,
}: typeof import('../src/server/music/fileCache') = require('../src/server/music/fileCache')

function framedMp3(bitrate = 128, seconds = 2) {
  const index = ({ 128: 9, 192: 11, 256: 13, 320: 14 } as Record<number, number>)[bitrate]
  const frameLength = Math.floor(144_000 * bitrate / 44_100)
  const audio = Buffer.alloc(frameLength * Math.round(seconds * 44_100 / 1152))
  for (let i = 0; i < audio.length; i += frameLength) audio.set([0xff, 0xfb, index << 4, 0], i)
  return audio
}

// 1x1 valid PNG (68 bytes)
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f8cfc000000301010018dd8d' +
  'b00000000049454e44ae426082',
  'hex',
)

async function startServer(t: TestContext, handler: (req: http.IncomingMessage, res: http.ServerResponse) => void) {
  const server = http.createServer(handler)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const addr = server.address() as { port: number }
  return `http://127.0.0.1:${addr.port}`
}

function makeUserFixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(suiteRoot, 'user-'))
  const username = path.basename(root)
  ;(global as any).lx = {
    dataPath: root,
    userPath: root,
    config: { users: [{ name: username, disabled: false }], serverCacheLocation: 'data' },
  }
  setUserCacheLocation(username, 'data')
  const cacheDir = getCacheDir(username, false)
  t.after(() => {
    indexManager.discard(username, 'cache', 'data')
    indexManager.discard(username, 'music', 'data')
    fs.rmSync(root, { recursive: true, force: true })
  })
  return { root, username, cacheDir }
}

test('parseMaxConcurrentDownloads clamps to [1, 8] and defaults to 2', t => {
  const prev = process.env.LX_MAX_CONCURRENT_CACHE_DOWNLOADS
  t.after(() => {
    if (prev === undefined) delete process.env.LX_MAX_CONCURRENT_CACHE_DOWNLOADS
    else process.env.LX_MAX_CONCURRENT_CACHE_DOWNLOADS = prev
  })

  assert.equal(parseMaxConcurrentDownloads(undefined), 2)
  assert.equal(parseMaxConcurrentDownloads(''), 2)
  assert.equal(parseMaxConcurrentDownloads('abc'), 2)
  assert.equal(parseMaxConcurrentDownloads('0'), 1)
  assert.equal(parseMaxConcurrentDownloads('-3'), 1)
  assert.equal(parseMaxConcurrentDownloads('1'), 1)
  assert.equal(parseMaxConcurrentDownloads('5'), 5)
  assert.equal(parseMaxConcurrentDownloads('8'), 8)
  assert.equal(parseMaxConcurrentDownloads('99'), 8)

  delete process.env.LX_MAX_CONCURRENT_CACHE_DOWNLOADS
  assert.equal(getMaxConcurrentDownloads(), 2)
  process.env.LX_MAX_CONCURRENT_CACHE_DOWNLOADS = '4'
  assert.equal(getMaxConcurrentDownloads(), 4)
  process.env.LX_MAX_CONCURRENT_CACHE_DOWNLOADS = '20'
  assert.equal(getMaxConcurrentDownloads(), 8)
})

test('semaphore enforces concurrency limit, supports abort while queued, and releases slots safely', async () => {
  const sem = createDownloadSemaphore(() => 2)

  // Already-aborted signal rejects immediately without taking a slot
  const preAborted = new AbortController()
  preAborted.abort()
  await assert.rejects(sem.acquire(preAborted.signal), /Aborted/)
  assert.deepEqual(sem.getStats(), { active: 0, queued: 0, limit: 2 })

  // Acquire 2 slots (at capacity)
  const release1 = await sem.acquire()
  const release2 = await sem.acquire()
  assert.deepEqual(sem.getStats(), { active: 2, queued: 0, limit: 2 })

  // Queue waiter 3 (will be aborted while waiting) and waiter 4 (will succeed after release)
  const ac3 = new AbortController()
  const p3 = sem.acquire(ac3.signal)
  const p4 = sem.acquire()
  assert.deepEqual(sem.getStats(), { active: 2, queued: 2, limit: 2 })

  // Abort waiter 3 -> rejects immediately and is removed from wait queue (no leak)
  ac3.abort()
  await assert.rejects(p3, /Aborted/)
  assert.deepEqual(sem.getStats(), { active: 2, queued: 1, limit: 2 })

  // Release slot 1 -> waiter 4 acquires it; duplicate release1() is idempotent
  release1()
  release1()
  const release4 = await p4
  assert.deepEqual(sem.getStats(), { active: 2, queued: 0, limit: 2 })

  // Release remaining slots
  release2()
  release4()
  assert.deepEqual(sem.getStats(), { active: 0, queued: 0, limit: 2 })

  // Stress test: 6 tasks with limit 2 never exceed peak 2, even when one throws
  let running = 0
  let peak = 0
  const results = await Promise.allSettled(
    Array.from({ length: 6 }, async (_, idx) => {
      const release = await sem.acquire()
      try {
        running++
        peak = Math.max(peak, running)
        await new Promise(resolve => setTimeout(resolve, 15))
        if (idx === 2) throw new Error('simulated failure')
      } finally {
        running--
        release()
      }
    }),
  )
  assert.equal(peak, 2)
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 5)
  assert.equal(results.filter(r => r.status === 'rejected').length, 1)
  assert.deepEqual(sem.getStats(), { active: 0, queued: 0, limit: 2 })
})

test('downloadAndCache enforces global concurrency cap, deduplicates same key, and cancels queued abort', async t => {
  const prevLimit = process.env.LX_MAX_CONCURRENT_CACHE_DOWNLOADS
  const prevFetcher = getLyricFetcher()
  process.env.LX_MAX_CONCURRENT_CACHE_DOWNLOADS = '2'
  setLyricFetcher(async () => null)
  t.after(() => {
    if (prevLimit === undefined) delete process.env.LX_MAX_CONCURRENT_CACHE_DOWNLOADS
    else process.env.LX_MAX_CONCURRENT_CACHE_DOWNLOADS = prevLimit
    if (prevFetcher) setLyricFetcher(prevFetcher)
  })

  const { username } = makeUserFixture(t)
  const audio = framedMp3(128, 2)
  let inFlight = 0
  let peakInFlight = 0
  const hitPaths: string[] = []
  const gates: Array<() => void> = []

  const baseUrl = await startServer(t, (req, res) => {
    hitPaths.push(req.url || '')
    inFlight++
    peakInFlight = Math.max(peakInFlight, inFlight)
    const finish = () => {
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': String(audio.length) })
      res.end(audio)
    }
    res.once('close', () => {
      inFlight--
    })
    if (req.url?.startsWith('/slow')) {
      gates.push(finish)
    } else {
      setTimeout(finish, 20)
    }
  })

  // Start 2 slow downloads (occupies both slots) + 1 same-key joiner + 1 queued-and-aborted + 2 queued normal downloads
  const song1 = { source: 'tx', id: 'tx_c1', name: 'Song 1', singer: 'Artist', interval: '0:02' }
  const song2 = { source: 'tx', id: 'tx_c2', name: 'Song 2', singer: 'Artist', interval: '0:02' }
  const song3 = { source: 'tx', id: 'tx_c3', name: 'Song 3', singer: 'Artist', interval: '0:02' }
  const song4 = { source: 'tx', id: 'tx_c4', name: 'Song 4', singer: 'Artist', interval: '0:02' }

  const p1 = downloadAndCache(song1, `${baseUrl}/slow/1`, '128k', username, undefined, false, false, false)
  const p1Dup = downloadAndCache(song1, `${baseUrl}/slow/1`, '128k', username, undefined, false, false, false)
  const p2 = downloadAndCache(song2, `${baseUrl}/slow/2`, '128k', username, undefined, false, false, false)

  const ac3 = new AbortController()
  const p3 = downloadAndCache(song3, `${baseUrl}/fast/3`, '128k', username, ac3.signal, false, false, false)
  const p4 = downloadAndCache(song4, `${baseUrl}/fast/4`, '128k', username, undefined, false, false, false)

  // Wait until the 2 slow requests have reached the upstream server
  for (let i = 0; i < 50 && gates.length < 2; i++) {
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(gates.length, 2)
  assert.equal(inFlight, 2)
  assert.equal(getDownloadConcurrencyStats().active, 2)
  assert.equal(getDownloadConcurrencyStats().queued, 2) // song3 & song4 queued; p1Dup deduplicated via downloadJobs

  // Abort song3 while queued -> immediately rejects and never touches upstream
  ac3.abort()
  await assert.rejects(p3, /Aborted/)
  assert.equal(getDownloadConcurrencyStats().queued, 1)

  // Release both slow downloads -> song4 proceeds and completes
  while (gates.length > 0) gates.shift()!()
  await Promise.all([p1, p1Dup, p2, p4])

  assert.equal(peakInFlight, 2)
  assert.equal(hitPaths.filter(p => p === '/slow/1').length, 1, 'same-key downloadJobs must deduplicate upstream request')
  assert.equal(hitPaths.filter(p => p === '/fast/3').length, 0, 'aborted queued download must not hit upstream')
  assert.equal(hitPaths.filter(p => p === '/fast/4').length, 1)
  assert.deepEqual(getDownloadConcurrencyStats(), { active: 0, queued: 0, limit: 2 })
})

test('downloadAndCacheImpl writes metadata, cover and lyrics in a single MusicTagger save without redundant reloads', async t => {
  const prevFetcher = getLyricFetcher()
  const lyricText = '[00:01.00]Single pass lyric line one\n[00:02.00]Single pass lyric line two'
  let lyricFetchCount = 0
  setLyricFetcher(async () => {
    lyricFetchCount++
    return lyricText
  })
  t.after(() => {
    if (prevFetcher) setLyricFetcher(prevFetcher)
  })

  const { username, cacheDir } = makeUserFixture(t)
  const audio = framedMp3(128, 2)
  const baseUrl = await startServer(t, (req, res) => {
    if (req.url === '/audio') {
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': String(audio.length) })
      res.end(audio)
      return
    }
    if (req.url === '/cover.png') {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(TINY_PNG.length) })
      res.end(TINY_PNG)
      return
    }
    res.writeHead(404)
    res.end()
  })

  // Spy on MusicTagger.prototype.loadPath and save for files in cacheDir
  const origLoadPath = MusicTagger.prototype.loadPath
  const origSave = MusicTagger.prototype.save
  let finalLoadPathCalls = 0
  let totalLoadPathCalls = 0
  let saveCalls = 0
  const trackedInstances = new WeakSet<object>()
  MusicTagger.prototype.loadPath = function (this: any, filePath: string) {
    if (typeof filePath === 'string' && path.resolve(filePath).startsWith(path.resolve(cacheDir))) {
      totalLoadPathCalls++
      if (!filePath.endsWith('.tmp')) finalLoadPathCalls++
      trackedInstances.add(this)
    }
    return origLoadPath.apply(this, arguments as any)
  }
  MusicTagger.prototype.save = function (this: any) {
    if (trackedInstances.has(this)) {
      saveCalls++
    }
    return origSave.apply(this, arguments as any)
  }
  t.after(() => {
    MusicTagger.prototype.loadPath = origLoadPath
    MusicTagger.prototype.save = origSave
  })

  const song = {
    source: 'tx',
    id: 'tx_single_pass',
    name: 'Single Pass Song',
    singer: 'Single Pass Artist',
    albumName: 'Single Pass Album',
    interval: '0:02',
    img: `${baseUrl}/cover.png`,
  }

  await downloadAndCache(song, `${baseUrl}/audio`, '128k', username, undefined, false, true, true)

  // Key assertions: single save(), 2 loadPath() on finalPath (1 write + 1 verify), 1 inspect on .tmp, single lyric fetch
  assert.equal(saveCalls, 1, `expected exactly 1 MusicTagger.save(), got ${saveCalls}`)
  assert.equal(finalLoadPathCalls, 2, `expected 2 MusicTagger.loadPath() on finalPath (1 write + 1 verify), got ${finalLoadPathCalls}`)
  assert.equal(totalLoadPathCalls, 3, `expected 3 total MusicTagger.loadPath() (1 inspect + 1 write + 1 verify), got ${totalLoadPathCalls}`)
  assert.equal(lyricFetchCount, 1, `expected _lyricFetcher to be called once, got ${lyricFetchCount}`)

  // Verify index metadata
  const item = indexManager.get(username, 'tx_single_pass', 'cache', '128k', true)
  assert.ok(item, 'cache index item should exist')
  assert.equal(item.metadataWritable, true)
  assert.equal(item.hasCover, true)
  assert.equal(item.coverType, 'embedded')
  assert.equal(item.hasEmbedLyric, true)
  assert.equal(item.hasLyric, true)
  assert.ok(item.lyricFilename, 'external .lrc should also be recorded')

  // Independently verify embedded tags and external .lrc on disk
  const audioPath = path.join(cacheDir, item.filename)
  const lrcPath = path.join(cacheDir, item.lyricFilename!)
  assert.ok(fs.existsSync(lrcPath))
  assert.ok(fs.readFileSync(lrcPath, 'utf8').includes('Single pass lyric line one'))

  const reader = new MusicTagger()
  try {
    origLoadPath.call(reader, audioPath)
    assert.equal(reader.title, 'Single Pass Song')
    assert.equal(reader.artist, 'Single Pass Artist')
    assert.equal(reader.album, 'Single Pass Album')
    assert.ok(reader.pictures && reader.pictures.length > 0, 'cover picture should be embedded')
    assert.ok(reader.lyrics && reader.lyrics.includes('Single pass lyric line one'), 'lyrics should be embedded')
  } finally {
    reader.dispose()
  }
})

test('downloadAndCacheImpl abandons oversized cover by Content-Length and by streamed bytes without OOM', async t => {
  const prevFetcher = getLyricFetcher()
  setLyricFetcher(async () => null)
  t.after(() => {
    if (prevFetcher) setLyricFetcher(prevFetcher)
  })

  const { username } = makeUserFixture(t)
  const audio = framedMp3(128, 2)
  let streamedBytesSent = 0
  let streamAbortedByClient = false

  const baseUrl = await startServer(t, (req, res) => {
    if (req.url === '/audio') {
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': String(audio.length) })
      res.end(audio)
      return
    }
    if (req.url === '/cover-huge-header.jpg') {
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Content-Length': String(MAX_COVER_BYTES + 1024),
      })
      res.write(Buffer.alloc(1024))
      return
    }
    if (req.url === '/cover-huge-stream.jpg') {
      // No Content-Length header; stream chunks totaling > MAX_COVER_BYTES
      res.writeHead(200, { 'Content-Type': 'image/jpeg' })
      const chunk = Buffer.alloc(512 * 1024, 0xaa)
      const totalTarget = MAX_COVER_BYTES + 20 * 1024 * 1024
      const pushMore = () => {
        if (res.destroyed || res.writableEnded || req.destroyed) {
          streamAbortedByClient = true
          return
        }
        if (streamedBytesSent >= totalTarget) {
          res.end()
          return
        }
        streamedBytesSent += chunk.length
        const ok = res.write(chunk)
        if (ok) setTimeout(pushMore, 2)
        else res.once('drain', pushMore)
      }
      res.once('close', () => {
        if (streamedBytesSent < totalTarget) streamAbortedByClient = true
      })
      pushMore()
      return
    }
    res.writeHead(404)
    res.end()
  })

  // Case 1: Rejected by Content-Length
  const song1 = {
    source: 'tx',
    id: 'tx_huge_cover_hdr',
    name: 'Huge Cover Header',
    singer: 'Artist',
    interval: '0:02',
    img: `${baseUrl}/cover-huge-header.jpg`,
  }
  await downloadAndCache(song1, `${baseUrl}/audio`, '128k', username, undefined, false, false, false)
  const item1 = indexManager.get(username, 'tx_huge_cover_hdr', 'cache', '128k', true)
  assert.ok(item1)
  assert.notEqual(item1.coverType, 'embedded')
  assert.notEqual(item1.coverType, 'cached')

  // Case 2: Rejected mid-stream when accumulated bytes exceed MAX_COVER_BYTES
  const song2 = {
    source: 'tx',
    id: 'tx_huge_cover_stream',
    name: 'Huge Cover Stream',
    singer: 'Artist',
    interval: '0:02',
    img: `${baseUrl}/cover-huge-stream.jpg`,
  }
  await downloadAndCache(song2, `${baseUrl}/audio`, '128k', username, undefined, false, false, false)
  // Give the server socket one I/O turn to observe the client's TCP FIN/RST from imgReq.destroy()
  for (let i = 0; i < 30 && !streamAbortedByClient; i++) {
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  const item2 = indexManager.get(username, 'tx_huge_cover_stream', 'cache', '128k', true)
  assert.ok(item2)
  assert.notEqual(item2.coverType, 'embedded')
  assert.notEqual(item2.coverType, 'cached')
  assert.ok(streamAbortedByClient, `client should destroy cover stream once MAX_COVER_BYTES is exceeded (sent ${streamedBytesSent})`)
})
