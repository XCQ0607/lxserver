import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import { backupType, scanBackupFiles, BACKUP_TYPES } from '../../src/utils/backupPolicy'
import { markRestoreDependencies, mergeRestoreDependency } from '../../src/server/backup/restoreDependencies'
import WebDAVSync from '../../src/utils/webdavSync'
import { WebdavRecovery } from '../../src/utils/webdavRecovery'
import { webdavManifestName } from '../../src/utils/webdavState'

test('backupPolicy allows normal artist/album subdirs under music/<user>/ while blocking system dirs and traversal', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-backup-subdir-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))

  const write = (rel: string, content = rel) => {
    const full = path.join(temp, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content)
  }

  // Allowed music/<user>/ subdirectories with reserved-like or dot-prefixed names
  assert.equal(backupType('music/u/Cache/song.mp3'), 'music')
  assert.equal(backupType('music/u/Logs/song.flac'), 'music')
  assert.equal(backupType('music/u/Tmp/song.mp3'), 'music')
  assert.equal(backupType('music/u/Backups/song.mp3'), 'music')
  assert.equal(backupType('music/u/周杰伦/Cache/晴天.flac'), 'music')
  assert.equal(backupType('music/u/...Baby One More Time/song.mp3'), 'music')

  // Blocked top-level system dirs, traversal, temp prefixes, illegal paths
  assert.equal(backupType('cache/u/song.mp3'), null)
  assert.equal(backupType('runtime/queue.json'), null)
  assert.equal(backupType('logs/app.json'), null)
  assert.equal(backupType('tmp/data.json'), null)
  assert.equal(backupType('backups/old.json'), null)
  assert.equal(backupType('test-evidence/run.json'), null)
  assert.equal(backupType('users/u/cache/song.mp3'), null)
  assert.equal(backupType('music/u/../cache/song.mp3'), null)
  assert.equal(backupType('music/u/./song.mp3'), null)
  assert.equal(backupType('/music/u/song.mp3'), null)
  assert.equal(backupType('music/u/C:/song.mp3'), null)
  assert.equal(backupType('music/u/temp-song.mp3'), null)
  assert.equal(backupType('music/u/lx-sync-backup-1.zip'), null)
  assert.equal(backupType('music/u/song.mp3.part'), null)

  // scanBackupFiles agrees with backupType
  write('music/u/Cache/song.mp3', 'ok-cache')
  write('music/u/Logs/album/track.flac', 'ok-logs')
  write('music/u/Tmp/demo.mp3', 'ok-tmp')
  write('music/u/Backup/live.mp3', 'ok-backup')
  write('music/u/...Ready/track.mp3', 'ok-dot')
  write('cache/u/song.mp3', 'skip-top-cache')
  write('users/u/cache/song.mp3', 'skip-user-cache')
  write('runtime/state.json', 'skip-runtime')

  const scanned = scanBackupFiles({ dataPath: temp }, BACKUP_TYPES)
  assert.equal(scanned.has('music/u/Cache/song.mp3'), true)
  assert.equal(scanned.has('music/u/Logs/album/track.flac'), true)
  assert.equal(scanned.has('music/u/Tmp/demo.mp3'), true)
  assert.equal(scanned.has('music/u/Backup/live.mp3'), true)
  assert.equal(scanned.has('music/u/...Ready/track.mp3'), true)
  assert.equal(scanned.has('cache/u/song.mp3'), false)
  assert.equal(scanned.has('users/u/cache/song.mp3'), false)
  assert.equal(scanned.has('runtime/state.json'), false)
})

test('restoreDependencies triggers music_index.json merge for nested music subdirectories', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-restore-deps-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))

  const localIndex = path.join(temp, 'music/u/music_index.json')
  const stagedIndex = path.join(temp, 'staged-music_index.json')
  const addedSongLocal = path.join(temp, 'music/u/周杰伦/叶惠美/晴天.flac')
  fs.mkdirSync(path.dirname(localIndex), { recursive: true })
  fs.writeFileSync(localIndex, JSON.stringify({ existing: { filename: 'old.mp3' } }))
  fs.writeFileSync(stagedIndex, JSON.stringify({
    existing: { filename: 'old.mp3' },
    song1: { filename: '周杰伦/叶惠美/晴天.flac' },
  }))

  const files: any[] = [
    { relative: 'music/u/music_index.json', local: localIndex, remote: '/sync/music/u/music_index.json', size: 100, version: 'v1', action: 'skip' },
    { relative: 'music/other/music_index.json', local: path.join(temp, 'music/other/music_index.json'), remote: '/sync/music/other/music_index.json', size: 100, version: 'v1', action: 'skip' },
    { relative: 'music/u/周杰伦/叶惠美/晴天.flac', local: addedSongLocal, remote: '/sync/music/u/周杰伦/叶惠美/晴天.flac', size: 10, version: 'missing', action: 'add' },
  ]

  markRestoreDependencies(files)
  assert.equal(files[0].action, 'merge')
  assert.equal(files[1].action, 'skip')

  mergeRestoreDependency(files[0], stagedIndex, files)
  const merged = JSON.parse(fs.readFileSync(stagedIndex, 'utf8'))
  assert.deepEqual(merged.song1, { filename: '周杰伦/叶惠美/晴天.flac' })
  assert.deepEqual(merged.existing, { filename: 'old.mp3' })
})

test('ensureRemoteDir does not cache errors, deduplicates concurrent MKCOL, and clears ancestor cache on upload failure', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-webdav-dir-'))
  const originalGlobal = global.lx
  global.lx = { dataPath: temp, config: {}, configPath: path.join(temp, 'config.js') } as any
  t.after(() => { global.lx = originalGlobal; fs.rmSync(temp, { recursive: true, force: true }) })

  let failDir = '/sync/music/u/Artist'
  const mkcolCalls: string[] = []
  const sync = new WebDAVSync({ enable: true, url: 'http://fixture.invalid', username: '', password: '', syncPath: '/sync', types: ['music'] }, temp)

  ;(sync as any).client = {
    createDirectory: async (dir: string) => {
      mkcolCalls.push(dir)
      await new Promise(resolve => setTimeout(resolve, 15))
      if (dir === failDir) {
        const err: any = new Error('Internal Server Error')
        err.status = 500
        throw err
      }
      if (dir === '/sync') {
        const err: any = new Error('Method Not Allowed')
        err.status = 405
        throw err
      }
    },
  }

  // Non-405/409 error must fail and NOT pollute ensuredDirs
  assert.equal(await sync.ensureRemoteDir('/sync/music/u/Artist/Album'), false)
  assert.equal((sync as any).ensuredDirs.has('/sync/music/u/Artist'), false)
  assert.equal((sync as any).ensuredDirs.has('/sync/music/u/Artist/Album'), false)
  // 405 on /sync was benign and cached
  assert.equal((sync as any).ensuredDirs.has('/sync'), true)

  // Recover and run concurrent ensureRemoteDir calls for the same directory
  failDir = ''
  mkcolCalls.length = 0
  const results = await Promise.all([
    sync.ensureRemoteDir('/sync/music/u/Artist/Album'),
    sync.ensureRemoteDir('/sync/music/u/Artist/Album'),
    sync.ensureRemoteDir('/sync/music/u/Artist/Album'),
  ])
  assert.deepEqual(results, [true, true, true])
  // Only one MKCOL per uncached segment despite 3 concurrent calls
  assert.deepEqual(mkcolCalls, ['/sync/music/u/Artist', '/sync/music/u/Artist/Album'])
  assert.equal((sync as any).ensuredDirs.has('/sync/music/u/Artist/Album'), true)

  // Ancestor cache invalidation on upload failure
  const localSong = path.join(temp, 'music/u/Artist/Album/song.mp3')
  fs.mkdirSync(path.dirname(localSong), { recursive: true })
  fs.writeFileSync(localSong, 'audio')
  ;(sync as any).client.putFileContents = async () => { throw new Error('upload boom') }
  ;(sync as any).client.deleteFile = async () => {}

  assert.equal(await sync.uploadFile('music/u/Artist/Album/song.mp3'), false)
  assert.equal((sync as any).ensuredDirs.has('/sync'), false)
  assert.equal((sync as any).ensuredDirs.has('/sync/music'), false)
  assert.equal((sync as any).ensuredDirs.has('/sync/music/u'), false)
  assert.equal((sync as any).ensuredDirs.has('/sync/music/u/Artist'), false)
  assert.equal((sync as any).ensuredDirs.has('/sync/music/u/Artist/Album'), false)
})

test('syncMovedFiles uses MOVE, cleans remoteVersions even when mirrorDeletes is false, and supports fallback upload', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-webdav-move-'))
  const originalGlobal = global.lx
  global.lx = { dataPath: temp, config: {}, configPath: path.join(temp, 'config.js') } as any
  t.after(() => { global.lx = originalGlobal; fs.rmSync(temp, { recursive: true, force: true }) })

  // Disabled WebDAV returns zeroes immediately
  const disabled = new WebDAVSync({ enable: false, url: '', username: '', password: '', syncPath: '/sync', types: ['music'] }, temp)
  assert.deepEqual(await disabled.syncMovedFiles([{ oldRelative: 'music/u/a.flac', newRelative: 'music/u/Artist/a.flac' }]), { moved: 0, fallbackUploaded: 0, failed: 0 })

  const remote = new Map<string, Buffer>()
  const movedCalls: Array<{ from: string; to: string }> = []
  let failDirectMoveFor = ''
  const client = {
    createDirectory: async () => {},
    putFileContents: async (name: string, stream: any) => {
      const chunks: Buffer[] = []
      for await (const chunk of stream) chunks.push(chunk)
      remote.set(name, Buffer.concat(chunks))
      return true
    },
    stat: async (name: string) => {
      if (!remote.has(name)) throw Object.assign(new Error('not found'), { status: 404 })
      return { size: remote.get(name)!.length, type: 'file' }
    },
    moveFile: async (from: string, to: string) => {
      if (from === failDirectMoveFor) throw Object.assign(new Error('MOVE unsupported'), { status: 501 })
      movedCalls.push({ from, to })
      if (!remote.has(from)) throw Object.assign(new Error('missing source'), { status: 404 })
      remote.set(to, remote.get(from)!)
      remote.delete(from)
    },
    deleteFile: async (name: string) => { remote.delete(name) },
    createReadStream: (name: string) => Readable.from([remote.get(name)!]),
  }

  // Initial sync with mirrorDeletes = false
  const oldLocalA = path.join(temp, 'music/u/a.flac')
  const oldLocalB = path.join(temp, 'music/u/b.flac')
  fs.mkdirSync(path.dirname(oldLocalA), { recursive: true })
  fs.writeFileSync(oldLocalA, 'audio-a-content')
  fs.writeFileSync(oldLocalB, 'audio-b-content')

  const sync = new WebDAVSync({ enable: true, url: 'http://fixture.invalid', username: '', password: '', syncPath: '/sync', types: ['music'], mirrorDeletes: false }, temp)
  ;(sync as any).client = client
  await sync.syncChangedFiles()
  assert.ok(remote.has('/sync/music/u/a.flac'))
  assert.ok(remote.has('/sync/music/u/b.flac'))

  // Move locally into nested artist/album subdirs
  const newLocalA = path.join(temp, 'music/u/周杰伦/叶惠美/a.flac')
  const newLocalB = path.join(temp, 'music/u/周杰伦/叶惠美/b.flac')
  fs.mkdirSync(path.dirname(newLocalA), { recursive: true })
  fs.renameSync(oldLocalA, newLocalA)
  fs.renameSync(oldLocalB, newLocalB)

  // Force b.flac MOVE to fail so it exercises fallback upload + old remote delete
  failDirectMoveFor = '/sync/music/u/b.flac'
  movedCalls.length = 0

  const res = await sync.syncMovedFiles([
    { oldRelative: 'music/u/a.flac', newRelative: 'music/u/周杰伦/叶惠美/a.flac' },
    { oldRelative: 'music/u/b.flac', newRelative: 'music/u/周杰伦/叶惠美/b.flac' },
    { oldRelative: 'music/u/untracked.flac', newRelative: 'music/u/周杰伦/叶惠美/untracked.flac' },
  ])

  assert.deepEqual(res, { moved: 1, fallbackUploaded: 1, failed: 0 })
  assert.ok(movedCalls.some(c => c.from === '/sync/music/u/a.flac' && c.to === '/sync/music/u/周杰伦/叶惠美/a.flac'))
  assert.equal(remote.has('/sync/music/u/a.flac'), false)
  assert.equal(remote.has('/sync/music/u/周杰伦/叶惠美/a.flac'), true)
  assert.equal(remote.has('/sync/music/u/b.flac'), false)
  assert.equal(remote.has('/sync/music/u/周杰伦/叶惠美/b.flac'), true)

  // remoteVersions and published manifest must NOT retain old paths even with mirrorDeletes === false
  const remoteVersions = (sync as any).remoteVersions
  assert.equal(remoteVersions['music/u/a.flac'], undefined)
  assert.equal(remoteVersions['music/u/b.flac'], undefined)
  assert.ok(remoteVersions['music/u/周杰伦/叶惠美/a.flac'])
  assert.ok(remoteVersions['music/u/周杰伦/叶惠美/b.flac'])

  const manifest = JSON.parse(remote.get('/sync/' + webdavManifestName)!.toString('utf8'))
  assert.equal(manifest.files['music/u/a.flac'], undefined)
  assert.equal(manifest.files['music/u/b.flac'], undefined)
  assert.ok(manifest.files['music/u/周杰伦/叶惠美/a.flac'])
  assert.ok(manifest.files['music/u/周杰伦/叶惠美/b.flac'])
})

test('webdavRecovery warns when missing-only preview detects same songId at different music paths', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-webdav-dup-warn-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))

  // Local has migrated nested path
  const localIndex = path.join(temp, 'music/u/music_index.json')
  const localSong = path.join(temp, 'music/u/周杰伦/叶惠美/晴天.flac')
  fs.mkdirSync(path.dirname(localSong), { recursive: true })
  fs.writeFileSync(localSong, 'local-audio')
  fs.writeFileSync(localIndex, JSON.stringify({
    song_1: { filename: '周杰伦/叶惠美/晴天.flac' },
  }))

  // Remote old backup has flat path for the same songId
  const remote = new Map<string, Buffer>()
  const remoteSongBuf = Buffer.from('remote-audio')
  const remoteIndexBuf = Buffer.from(JSON.stringify({
    song_1: { filename: '晴天.flac' },
  }))
  remote.set('/sync/music/u/晴天.flac', remoteSongBuf)
  remote.set('/sync/music/u/music_index.json', remoteIndexBuf)
  const manifest = {
    schema: 1,
    files: {
      'music/u/晴天.flac': { size: remoteSongBuf.length, hash: crypto.createHash('sha256').update(remoteSongBuf).digest('hex') },
      'music/u/music_index.json': { size: remoteIndexBuf.length, hash: crypto.createHash('sha256').update(remoteIndexBuf).digest('hex') },
    },
  }
  remote.set('/sync/' + webdavManifestName, Buffer.from(JSON.stringify(manifest)))

  const client = {
    getDirectoryContents: async (prefix: string) => [...remote]
      .filter(([name]) => name.startsWith(prefix))
      .map(([filename, bytes]) => ({ filename, basename: path.posix.basename(filename), type: 'file', size: bytes.length })),
    createReadStream: (name: string) => Readable.from([remote.get(name)!]),
  }

  const recovery = new WebdavRecovery()
  const preview = await recovery.prepare(
    { dataPath: temp, config: {}, client, types: ['music'], syncPath: '/sync', backupPath: '/zip', identity: 'dup-test' },
    { mode: 'files', strategy: 'missing' },
  )

  assert.ok(preview.warnings.some(w => w.includes('检测到旧备份中存在与本地不同路径的同名/同 ID 曲目，继续仅恢复缺失可能会在磁盘产生双份文件')))
  recovery.discard(preview.token)
})
