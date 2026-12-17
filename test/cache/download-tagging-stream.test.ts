import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import vm from 'node:vm'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { stripTypeScriptTypes } from 'node:module'

const serverSource = fs.readFileSync(path.join(__dirname, '../../src/server/server.ts'), 'utf8')
const blockStart = serverSource.indexOf('if (isTaggingMode && (!rangeHeader || isFullRange)) {')
const blockEnd = serverSource.indexOf('if (!res.headersSent) {', blockStart)
assert.ok(blockStart > 0 && blockEnd > blockStart, 'failed to locate isTaggingMode block in server.ts')
const taggingBlockTs = serverSource.slice(blockStart, blockEnd)
const taggingBlockJs = stripTypeScriptTypes(`(function runTaggingBranch() {\n${taggingBlockTs}\n})`)

function createMockResponse() {
  const res = new PassThrough() as PassThrough & {
    headersSent: boolean
    statusCode: number
    responseHeaders: Record<string, any>
    writeHead: (status: number, headers?: Record<string, any>) => any
  }
  res.headersSent = false
  res.statusCode = 0
  res.responseHeaders = {}
  res.writeHead = (status: number, headers?: Record<string, any>) => {
    res.headersSent = true
    res.statusCode = status
    res.responseHeaders = { ...(headers || {}) }
    return res
  }
  return res
}

function createHarness(opts: {
  tmpDir: string
  taggerImpl: any
  preparedDownload?: { filePath: string; total: number; cleanup: () => void } | null
  taskId?: string | null
  contentLength?: number
}) {
  const cacheProgress = new Map<string, any>()
  const progressStates: string[] = []
  const trackedCacheProgress = {
    get: (k: string) => cacheProgress.get(k),
    set: (k: string, v: any) => {
      progressStates.push(v.status)
      cacheProgress.set(k, v)
    },
    delete: (k: string) => cacheProgress.delete(k),
  }

  const proxyRes = new PassThrough() as PassThrough & { headers: Record<string, any>; complete: boolean }
  proxyRes.headers = opts.contentLength ? { 'content-length': String(opts.contentLength) } : {}
  proxyRes.complete = true

  const res = createMockResponse()
  const downloadAbort = new AbortController()
  res.once('close', () => downloadAbort.abort())

  let failedErr: Error | null = null
  const proxyReq = Object.assign(new EventEmitter(), {
    destroyed: false,
    destroy() { this.destroyed = true },
  })

  const ctx = vm.createContext({
    isTaggingMode: true,
    rangeHeader: undefined,
    isFullRange: false,
    urlObj: new URL('http://localhost/api/music/download?tag=1&name=TestSong&singer=TestArtist&album=TestAlbum'),
    filename: 'TestSong.mp3',
    preparedDownload: opts.preparedDownload ?? null,
    proxyRes,
    proxyReq,
    res,
    headers: { 'Content-Type': 'audio/mpeg', 'Access-Control-Allow-Origin': '*' },
    taskId: opts.taskId ?? 'task-1',
    downloadAbort,
    fileCache: { cacheProgress: trackedCacheProgress, getCacheCover: async () => null },
    path,
    os: { tmpdir: () => opts.tmpDir },
    crypto,
    fs,
    URL,
    Date,
    Buffer,
    Uint8Array,
    setTimeout: (fn: () => void) => ({ unref() {} }),
    console: { log() {}, warn() {}, error() {} },
    MusicTagger: opts.taggerImpl,
    MetaPicture: class {},
    fetchPublicBuffer: async () => null,
    resolveDownloadLyrics: async () => '',
    lookupLocalLyrics: () => ({ exists: false }),
    musicSdk: {},
    proxyUser: 'alice',
    failProxy: (err: Error) => { failedErr = err },
  })

  const run = vm.runInContext(taggingBlockJs, ctx)
  return {
    run,
    proxyRes,
    res,
    progressStates,
    cacheProgress,
    getFailedErr: () => failedErr,
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise(r => setTimeout(r, 10))
  }
  assert.fail('Condition not met within timeout')
}

test('isTaggingMode does not buffer whole audio in memory via chunks/Buffer.concat/readFileSync', () => {
  assert.equal(taggingBlockTs.includes('Buffer.concat'), false)
  assert.equal(taggingBlockTs.includes('fs.readFileSync'), false)
  assert.equal(taggingBlockTs.includes('fs.writeFileSync'), false)
  assert.equal(taggingBlockTs.includes('fs.createWriteStream'), true)
  assert.equal(taggingBlockTs.includes('fs.createReadStream'), true)
})

test('streams upstream to temp file, tags in place, streams tagged audio to client, and cleans up temp file afterwards', async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tag-stream-ok-'))
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

  const payload = Buffer.alloc(64 * 1024, 0x41)
  const tagSuffix = Buffer.from('::TAGGED::')
  let loadedPath = ''
  let disposed = false

  class FakeTagger {
    title = ''
    artist = ''
    album = ''
    loadPath(p: string) { loadedPath = p }
    save() {
      assert.equal(this.title, 'TestSong')
      assert.equal(this.artist, 'TestArtist')
      fs.appendFileSync(loadedPath, tagSuffix)
    }
    dispose() { disposed = true }
  }

  const h = createHarness({ tmpDir, taggerImpl: FakeTagger, contentLength: payload.length })
  h.run()

  const receivedChunks: Buffer[] = []
  const resEnded = new Promise<void>(resolve => {
    h.res.on('data', c => receivedChunks.push(c))
    h.res.once('end', resolve)
  })

  h.proxyRes.write(payload.subarray(0, 16 * 1024))
  h.proxyRes.write(payload.subarray(16 * 1024))
  h.proxyRes.end()

  await resEnded
  const body = Buffer.concat(receivedChunks)
  const expected = Buffer.concat([payload, tagSuffix])

  assert.equal(h.res.statusCode, 200)
  assert.equal(h.res.responseHeaders['Content-Length'], String(expected.length))
  assert.deepEqual(body, expected)
  assert.equal(disposed, true)
  assert.ok(h.progressStates.includes('downloading'))
  assert.ok(h.progressStates.includes('tagging'))
  assert.equal(h.progressStates[h.progressStates.length - 1], 'finished')
  await waitFor(() => fs.readdirSync(tmpDir).length === 0)
})

test('falls back to streaming original temp file when tagging fails, and cleans up afterwards', async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tag-stream-fallback-'))
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

  const payload = Buffer.alloc(8 * 1024, 0x55)
  let disposed = false

  class FailingTagger {
    loadPath() {}
    save() { throw new Error('corrupt container') }
    dispose() { disposed = true }
  }

  const h = createHarness({ tmpDir, taggerImpl: FailingTagger, contentLength: payload.length })
  h.run()

  const receivedChunks: Buffer[] = []
  const resEnded = new Promise<void>(resolve => {
    h.res.on('data', c => receivedChunks.push(c))
    h.res.once('end', resolve)
  })

  h.proxyRes.end(payload)
  await resEnded

  assert.equal(h.res.statusCode, 200)
  assert.equal(h.res.responseHeaders['Content-Length'], String(payload.length))
  assert.deepEqual(Buffer.concat(receivedChunks), payload)
  assert.equal(disposed, true)
  assert.equal(h.progressStates[h.progressStates.length - 1], 'finished')
  await waitFor(() => fs.readdirSync(tmpDir).length === 0)
})

test('aborts temp write and removes partial temp file when client closes early', async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tag-stream-abort-'))
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

  let taggerCalled = false
  class NeverCalledTagger {
    loadPath() { taggerCalled = true }
    save() { taggerCalled = true }
    dispose() {}
  }

  const h = createHarness({ tmpDir, taggerImpl: NeverCalledTagger, contentLength: 1024 * 1024 })
  h.run()

  h.proxyRes.write(Buffer.alloc(4096, 0x77))
  await waitFor(() => fs.readdirSync(tmpDir).length === 1)

  h.res.destroy()
  h.proxyRes.destroy()

  await waitFor(() => fs.readdirSync(tmpDir).length === 0)
  assert.equal(taggerCalled, false)
})
