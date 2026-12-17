import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import WebDAVSync from '../../src/utils/webdavSync'
import { WebdavRecovery } from '../../src/utils/webdavRecovery'
import { webdavManifestName } from '../../src/utils/webdavState'

function createMockWebdavClient(opts: {
  failMoveFor?: Set<string>
  putDelayMs?: number
  moveDelayMs?: number
  onEvent?: (event: string) => void
} = {}) {
  const remote = new Map<string, Buffer>()
  const movedCalls: Array<{ from: string; to: string }> = []
  const putCalls: string[] = []
  const deleteCalls: string[] = []

  const client = {
    createDirectory: async () => {},
    putFileContents: async (name: string, stream: any) => {
      opts.onEvent?.(`put:start:${name}`)
      if (opts.putDelayMs) await new Promise(resolve => setTimeout(resolve, opts.putDelayMs))
      const chunks: Buffer[] = []
      for await (const chunk of stream) chunks.push(chunk)
      remote.set(name, Buffer.concat(chunks))
      putCalls.push(name)
      opts.onEvent?.(`put:end:${name}`)
      return true
    },
    stat: async (name: string) => {
      if (!remote.has(name)) throw Object.assign(new Error('not found'), { status: 404 })
      return { size: remote.get(name)!.length, type: 'file' }
    },
    moveFile: async (from: string, to: string) => {
      opts.onEvent?.(`move:start:${from}->${to}`)
      if (opts.moveDelayMs) await new Promise(resolve => setTimeout(resolve, opts.moveDelayMs))
      if (opts.failMoveFor?.has(from)) {
        throw Object.assign(new Error('MOVE unsupported'), { status: 501 })
      }
      if (!remote.has(from)) throw Object.assign(new Error('missing source'), { status: 404 })
      movedCalls.push({ from, to })
      remote.set(to, remote.get(from)!)
      remote.delete(from)
      opts.onEvent?.(`move:end:${from}->${to}`)
    },
    deleteFile: async (name: string) => {
      deleteCalls.push(name)
      remote.delete(name)
    },
    getDirectoryContents: async (prefix: string) => [...remote]
      .filter(([name]) => name.startsWith(prefix))
      .map(([filename, bytes]) => ({ filename, basename: path.posix.basename(filename), type: 'file', size: bytes.length })),
    createReadStream: (name: string) => Readable.from([remote.get(name)!]),
  }

  return { client, remote, movedCalls, putCalls, deleteCalls }
}

function writeLocal(root: string, rel: string, content: string | Buffer): string {
  const full = path.join(root, rel)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content)
  return full
}

test('syncChangedFiles auto-detects same-user SHA-256 move under mirrorDeletes: false without re-uploading', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-hash-move-same-'))
  const originalGlobal = global.lx
  global.lx = { dataPath: temp, config: {}, configPath: path.join(temp, 'config.js') } as any
  t.after(() => { global.lx = originalGlobal; fs.rmSync(temp, { recursive: true, force: true }) })

  const { client, remote, movedCalls, putCalls } = createMockWebdavClient()
  const oldPath = writeLocal(temp, 'music/alice/a.flac', 'flac-audio-binary-data-12345')

  const sync = new WebDAVSync({
    enable: true,
    url: 'http://fixture.invalid',
    username: '',
    password: '',
    syncPath: '/sync',
    types: ['music'],
    mirrorDeletes: false,
  }, temp)
  ;(sync as any).client = client

  // Initial sync uploads a.flac
  await sync.syncChangedFiles()
  assert.ok(remote.has('/sync/music/alice/a.flac'))

  // Move locally into nested artist/album directory
  const newPath = path.join(temp, 'music/alice/周杰伦/叶惠美/a.flac')
  fs.mkdirSync(path.dirname(newPath), { recursive: true })
  fs.renameSync(oldPath, newPath)

  movedCalls.length = 0
  putCalls.length = 0

  await sync.syncChangedFiles()

  // Must use MOVE, not re-upload audio
  assert.ok(movedCalls.some(m => m.from === '/sync/music/alice/a.flac' && m.to === '/sync/music/alice/周杰伦/叶惠美/a.flac'))
  assert.equal(putCalls.some(p => p.includes('a.flac')), false)
  assert.equal(remote.has('/sync/music/alice/a.flac'), false)
  assert.equal(remote.has('/sync/music/alice/周杰伦/叶惠美/a.flac'), true)

  // remoteVersions and published manifest must clean old path even with mirrorDeletes: false
  const remoteVersions = (sync as any).remoteVersions
  assert.equal(remoteVersions['music/alice/a.flac'], undefined)
  assert.ok(remoteVersions['music/alice/周杰伦/叶惠美/a.flac'])

  const manifest = JSON.parse(remote.get('/sync/' + webdavManifestName)!.toString('utf8'))
  assert.equal(manifest.files['music/alice/a.flac'], undefined)
  assert.ok(manifest.files['music/alice/周杰伦/叶惠美/a.flac'])
})

test('syncChangedFiles NEVER misclassifies cross-user identical SHA-256 as a move', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-hash-move-cross-user-'))
  const originalGlobal = global.lx
  global.lx = { dataPath: temp, config: {}, configPath: path.join(temp, 'config.js') } as any
  t.after(() => { global.lx = originalGlobal; fs.rmSync(temp, { recursive: true, force: true }) })

  const { client, remote, movedCalls, putCalls } = createMockWebdavClient()
  const sharedAudio = 'identical-song-bytes-shared-by-two-users'
  const aliceSong = writeLocal(temp, 'music/alice/song.flac', sharedAudio)

  const sync = new WebDAVSync({
    enable: true,
    url: 'http://fixture.invalid',
    username: '',
    password: '',
    syncPath: '/sync',
    types: ['music'],
    mirrorDeletes: false,
  }, temp)
  ;(sync as any).client = client

  await sync.syncChangedFiles()
  assert.ok(remote.has('/sync/music/alice/song.flac'))

  // Alice deletes her copy; Bob adds the exact same bytes
  fs.unlinkSync(aliceSong)
  writeLocal(temp, 'music/bob/song.flac', sharedAudio)

  movedCalls.length = 0
  putCalls.length = 0

  await sync.syncChangedFiles()

  // Must NOT move Alice's file to Bob
  assert.equal(movedCalls.some(m => m.from === '/sync/music/alice/song.flac'), false)
  assert.equal(remote.has('/sync/music/alice/song.flac'), true)
  assert.equal(remote.has('/sync/music/bob/song.flac'), true)
  assert.equal(putCalls.some(p => p.includes('music/bob/song.flac')), true)
})

test('syncChangedFiles falls back safely for 0-byte files and N:M ambiguous identical hashes', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-hash-move-ambiguous-'))
  const originalGlobal = global.lx
  global.lx = { dataPath: temp, config: {}, configPath: path.join(temp, 'config.js') } as any
  t.after(() => { global.lx = originalGlobal; fs.rmSync(temp, { recursive: true, force: true }) })

  const { client, remote, movedCalls } = createMockWebdavClient()
  const emptyOld = writeLocal(temp, 'music/alice/empty-old.lrc', '')
  const dup1 = writeLocal(temp, 'music/alice/dup1.flac', 'same-content-dup')
  const dup2 = writeLocal(temp, 'music/alice/dup2.flac', 'same-content-dup')

  const sync = new WebDAVSync({
    enable: true,
    url: 'http://fixture.invalid',
    username: '',
    password: '',
    syncPath: '/sync',
    types: ['music'],
    mirrorDeletes: false,
  }, temp)
  ;(sync as any).client = client

  await sync.syncChangedFiles()

  // 0-byte file deleted + 0-byte file added
  fs.unlinkSync(emptyOld)
  writeLocal(temp, 'music/alice/empty-new.lrc', '')

  // N:M ambiguous: 2 identical files deleted + 2 identical files added
  fs.unlinkSync(dup1)
  fs.unlinkSync(dup2)
  writeLocal(temp, 'music/alice/sub/dup-a.flac', 'same-content-dup')
  writeLocal(temp, 'music/alice/sub/dup-b.flac', 'same-content-dup')

  movedCalls.length = 0
  await sync.syncChangedFiles()

  // Neither 0-byte nor N:M ambiguous files should trigger direct moveFile of the audio/lrc files
  assert.equal(movedCalls.some(m => m.from === '/sync/music/alice/empty-old.lrc'), false)
  assert.equal(movedCalls.some(m => m.from === '/sync/music/alice/dup1.flac'), false)
  assert.equal(movedCalls.some(m => m.from === '/sync/music/alice/dup2.flac'), false)

  // New files were uploaded normally
  assert.equal(remote.has('/sync/music/alice/empty-new.lrc'), true)
  assert.equal(remote.has('/sync/music/alice/sub/dup-a.flac'), true)
  assert.equal(remote.has('/sync/music/alice/sub/dup-b.flac'), true)
})

test('syncAllFiles detects moves, skips unchanged files, and only uploads added/modified files', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-hash-move-syncall-'))
  const originalGlobal = global.lx
  global.lx = { dataPath: temp, config: {}, configPath: path.join(temp, 'config.js') } as any
  t.after(() => { global.lx = originalGlobal; fs.rmSync(temp, { recursive: true, force: true }) })

  const { client, remote, movedCalls, putCalls } = createMockWebdavClient()
  const moveSrc = writeLocal(temp, 'music/alice/move-me.flac', 'move-me-payload')
  writeLocal(temp, 'music/alice/unchanged.flac', 'unchanged-payload')

  const sync = new WebDAVSync({
    enable: true,
    url: 'http://fixture.invalid',
    username: '',
    password: '',
    syncPath: '/sync',
    types: ['music'],
    mirrorDeletes: false,
  }, temp)
  ;(sync as any).client = client

  // Initial sync
  assert.equal(await sync.syncAllFiles(), true)
  assert.ok(remote.has('/sync/music/alice/move-me.flac'))
  assert.ok(remote.has('/sync/music/alice/unchanged.flac'))

  // Move one file, keep one unchanged, add one new file
  const moveDst = path.join(temp, 'music/alice/周杰伦/move-me.flac')
  fs.mkdirSync(path.dirname(moveDst), { recursive: true })
  fs.renameSync(moveSrc, moveDst)
  writeLocal(temp, 'music/alice/brand-new.flac', 'brand-new-payload')

  movedCalls.length = 0
  putCalls.length = 0

  assert.equal(await sync.syncAllFiles(), true)

  // move-me.flac moved without re-upload
  assert.ok(movedCalls.some(m => m.from === '/sync/music/alice/move-me.flac' && m.to === '/sync/music/alice/周杰伦/move-me.flac'))
  assert.equal(remote.has('/sync/music/alice/move-me.flac'), false)
  assert.equal(remote.has('/sync/music/alice/周杰伦/move-me.flac'), true)
  assert.equal(putCalls.some(p => p.includes('move-me.flac')), false)

  // unchanged.flac skipped without re-upload
  assert.equal(putCalls.some(p => p.includes('unchanged.flac')), false)

  // brand-new.flac uploaded
  assert.equal(putCalls.some(p => p.includes('brand-new.flac')), true)
  assert.equal(remote.has('/sync/music/alice/brand-new.flac'), true)

  // Manifest must not retain zombie old path
  const manifest = JSON.parse(remote.get('/sync/' + webdavManifestName)!.toString('utf8'))
  assert.equal(manifest.files['music/alice/move-me.flac'], undefined)
  assert.ok(manifest.files['music/alice/周杰伦/move-me.flac'])
  assert.ok(manifest.files['music/alice/unchanged.flac'])
  assert.ok(manifest.files['music/alice/brand-new.flac'])
})

test('serial task queue runs concurrent syncChangedFiles and syncMovedFiles in order without dropping syncMovedFiles', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-hash-move-queue-'))
  const originalGlobal = global.lx
  global.lx = { dataPath: temp, config: {}, configPath: path.join(temp, 'config.js') } as any
  t.after(() => { global.lx = originalGlobal; fs.rmSync(temp, { recursive: true, force: true }) })

  const events: string[] = []
  const { client, remote } = createMockWebdavClient({
    putDelayMs: 30,
    moveDelayMs: 20,
    onEvent: e => events.push(e),
  })

  const fileA = writeLocal(temp, 'music/alice/a.flac', 'audio-a-initial')
  const fileB = writeLocal(temp, 'music/alice/b.flac', 'audio-b-initial')

  const sync = new WebDAVSync({
    enable: true,
    url: 'http://fixture.invalid',
    username: '',
    password: '',
    syncPath: '/sync',
    types: ['music'],
    mirrorDeletes: false,
  }, temp)
  ;(sync as any).client = client

  // Seed initial baseline
  await sync.syncChangedFiles()

  // Now modify a.flac (so syncChangedFiles has real async upload work)
  // and keep b.flac ready to be moved via explicit syncMovedFiles
  fs.writeFileSync(fileA, 'audio-a-updated-v2')
  const fileBNew = path.join(temp, 'music/alice/Artist/b.flac')
  fs.mkdirSync(path.dirname(fileBNew), { recursive: true })
  fs.renameSync(fileB, fileBNew)

  // Re-create b.flac at old path? No — let's test explicit syncMovedFiles queued behind a slow syncChangedFiles:
  // Put a slow async initClient() to also exercise TOCTOU elimination!
  ;(sync as any).client = null
  const origInit = sync.initClient.bind(sync)
  ;(sync as any).initClient = async () => {
    events.push('init:start')
    await new Promise(resolve => setTimeout(resolve, 25))
    ;(sync as any).client = client
    events.push('init:end')
    return true
  }
  void origInit

  // Also test an unrelated explicit move target that syncChangedFiles wouldn't auto-move (e.g. local moved AFTER syncChangedFiles starts)
  const fileC = writeLocal(temp, 'music/alice/c.flac', 'audio-c-initial')
  await sync.syncChangedFiles()
  events.length = 0

  // Modify a.flac so syncChangedFiles takes ~30ms to upload
  fs.writeFileSync(fileA, 'audio-a-updated-v3')

  // Fire syncChangedFiles() and duplicate syncChangedFiles() and explicit syncMovedFiles() concurrently!
  const beforePuts = events.filter(e => e.startsWith('put:start:') && e.includes('a.flac')).length
  const pChanged1 = sync.syncChangedFiles()
  const pChanged2 = sync.syncChangedFiles() // should coalesce with pChanged1

  // Move c.flac locally and immediately fire syncMovedFiles while syncChangedFiles is still in flight
  const fileCNew = path.join(temp, 'music/alice/Artist/c.flac')
  fs.renameSync(fileC, fileCNew)
  const pMoved = sync.syncMovedFiles([{ oldRelative: 'music/alice/c.flac', newRelative: 'music/alice/Artist/c.flac' }])

  const [, , moveRes] = await Promise.all([pChanged1, pChanged2, pMoved])

  // Duplicate syncChangedFiles must have coalesced (only 1 upload of a.flac)
  const afterPuts = events.filter(e => e.startsWith('put:start:') && e.includes('a.flac')).length
  assert.equal(afterPuts - beforePuts, 1)

  // syncMovedFiles must NOT have been silently dropped!
  // Either syncChangedFiles auto-moved it or syncMovedFiles moved it;
  // in this case c.flac was moved after scan or before scan — let's verify final remote state is consistent AND test explicit move of a file moved after syncChangedFiles finishes scan:
  assert.equal(remote.has('/sync/music/alice/Artist/c.flac'), true)
  assert.equal(remote.has('/sync/music/alice/c.flac'), false)
  assert.equal(moveRes.failed, 0)

  // Now explicitly test queueing where syncChangedFiles is actively running an upload when syncMovedFiles is called
  const fileD = writeLocal(temp, 'music/alice/d.flac', 'audio-d-initial')
  await sync.syncChangedFiles()
  fs.writeFileSync(fileA, 'audio-a-updated-v4')

  const order: string[] = []
  let resolvePutGate!: () => void
  const putGate = new Promise<void>(resolve => { resolvePutGate = resolve })
  const origPut = client.putFileContents
  let gatedOnce = false
  client.putFileContents = async (name: string, stream: any) => {
    if (!gatedOnce && name.includes('a.flac')) {
      gatedOnce = true
      order.push('changed:uploading-a')
      await putGate
    }
    return origPut(name, stream)
  }

  const p1 = sync.syncChangedFiles().then(() => order.push('changed:done'))
  // Wait a tick so p1 has scanned files (d.flac still at old path) and paused inside upload of a.flac
  await new Promise(resolve => setTimeout(resolve, 20))

  // Now move d.flac locally and call syncMovedFiles while p1 is mid-upload
  const fileDNew = path.join(temp, 'music/alice/Artist/d.flac')
  fs.renameSync(fileD, fileDNew)
  const p2 = sync.syncMovedFiles([{ oldRelative: 'music/alice/d.flac', newRelative: 'music/alice/Artist/d.flac' }]).then(res => {
    order.push('moved:done')
    return res
  })

  // Release p1
  resolvePutGate()
  const [, moveResultD] = await Promise.all([p1, p2])

  assert.deepEqual(order, ['changed:uploading-a', 'changed:done', 'moved:done'])
  assert.deepEqual(moveResultD, { moved: 1, fallbackUploaded: 0, failed: 0 })
  assert.equal(remote.has('/sync/music/alice/d.flac'), false)
  assert.equal(remote.has('/sync/music/alice/Artist/d.flac'), true)
})

test('webdavRecovery detects duplicateSongConflicts in missing strategy and skips them by default to prevent duplicates', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-webdav-dup-skip-'))
  const originalGlobal = global.lx
  global.lx = { dataPath: temp, config: {}, configPath: path.join(temp, 'config.js') } as any
  t.after(() => { global.lx = originalGlobal; fs.rmSync(temp, { recursive: true, force: true }) })

  // Local has migrated nested path for song_1
  const localIndex = path.join(temp, 'music/alice/music_index.json')
  const localSong1 = path.join(temp, 'music/alice/周杰伦/叶惠美/晴天.flac')
  fs.mkdirSync(path.dirname(localSong1), { recursive: true })
  fs.writeFileSync(localSong1, 'local-song-1')
  fs.writeFileSync(localIndex, JSON.stringify({
    song_1: { filename: '周杰伦/叶惠美/晴天.flac' },
  }))

  // Remote old flat backup has song_1 at flat path AND song_2 (genuinely missing locally)
  const remote = new Map<string, Buffer>()
  const remoteSong1 = Buffer.from('remote-song-1')
  const remoteSong2 = Buffer.from('remote-song-2')
  const remoteIndex = Buffer.from(JSON.stringify({
    song_1: { filename: '晴天.flac' },
    song_2: { filename: '七里香.flac' },
  }))
  remote.set('/sync/music/alice/晴天.flac', remoteSong1)
  remote.set('/sync/music/alice/七里香.flac', remoteSong2)
  remote.set('/sync/music/alice/music_index.json', remoteIndex)
  const manifest = {
    schema: 1,
    files: {
      'music/alice/晴天.flac': { size: remoteSong1.length, hash: crypto.createHash('sha256').update(remoteSong1).digest('hex') },
      'music/alice/七里香.flac': { size: remoteSong2.length, hash: crypto.createHash('sha256').update(remoteSong2).digest('hex') },
      'music/alice/music_index.json': { size: remoteIndex.length, hash: crypto.createHash('sha256').update(remoteIndex).digest('hex') },
    },
  }
  remote.set('/sync/' + webdavManifestName, Buffer.from(JSON.stringify(manifest)))

  const client = {
    getDirectoryContents: async (prefix: string) => [...remote]
      .filter(([name]) => name.startsWith(prefix))
      .map(([filename, bytes]) => ({ filename, basename: path.posix.basename(filename), type: 'file', size: bytes.length })),
    createReadStream: (name: string) => Readable.from([remote.get(name)!]),
  }

  const ctx = { dataPath: temp, config: {}, client, types: ['music'] as any, syncPath: '/sync', backupPath: '/zip', identity: 'dup-skip-test' }
  const recovery = new WebdavRecovery()

  // Default behavior (skipDuplicateSongIds defaults to true)
  const preview = await recovery.prepare(ctx, { mode: 'files', strategy: 'missing' })
  assert.deepEqual(preview.duplicateSongConflicts, [
    { relative: 'music/alice/晴天.flac', existingFilename: '周杰伦/叶惠美/晴天.flac', songId: 'song_1' },
  ])
  assert.ok(preview.warnings.some(w => w.includes('已自动跳过 1 个重复曲目条目')))

  const song1Item = preview.files.find(f => f.path === 'music/alice/晴天.flac')
  const song2Item = preview.files.find(f => f.path === 'music/alice/七里香.flac')
  assert.equal(song1Item?.action, 'skip')
  assert.equal(song2Item?.action, 'add')
  assert.equal(preview.added, 1)

  // Executing restore must NOT write duplicate flat 晴天.flac, but MUST restore missing 七里香.flac
  const result = await recovery.execute(ctx, preview.token)
  assert.deepEqual(result.errors, [])
  assert.equal(fs.existsSync(path.join(temp, 'music/alice/晴天.flac')), false)
  assert.equal(fs.existsSync(path.join(temp, 'music/alice/周杰伦/叶惠美/晴天.flac')), true)
  assert.equal(fs.existsSync(path.join(temp, 'music/alice/七里香.flac')), true)

  // Explicit opt-out: skipDuplicateSongIds: false keeps conflicting entry as 'add' while still reporting conflicts
  const previewNoSkip = await recovery.prepare(ctx, { mode: 'files', strategy: 'missing', skipDuplicateSongIds: false })
  assert.deepEqual(previewNoSkip.duplicateSongConflicts, [
    { relative: 'music/alice/晴天.flac', existingFilename: '周杰伦/叶惠美/晴天.flac', songId: 'song_1' },
  ])
  assert.equal(previewNoSkip.files.find(f => f.path === 'music/alice/晴天.flac')?.action, 'add')
  recovery.discard(previewNoSkip.token)
})
