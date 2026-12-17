import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { hashBackupFile } from '../../src/utils/backupFiles'
import { OpenListNotFoundError } from '../../src/server/openlist/openlistClient'
import {
  closeBackupDb,
  ensureBackupTables,
  getBackupById,
  getBackupDb,
  getLocalFile,
  listAttachments,
  setBackupStatus,
  upsertAttachment,
  upsertBackupFile,
  upsertLocalFile,
} from '../../src/server/openlist/openlistBackupDb'

// openlistBackup 间接引入 src/user/data.ts，后者在模块初始化时读取 global.lx.dataPath 与 userPath
const bootstrapTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-move-reconcile-boot-'))
const bootstrapUsers = path.join(bootstrapTemp, 'users')
fs.mkdirSync(bootstrapUsers, { recursive: true })
if (!(globalThis as any).lx) {
  ;(globalThis as any).lx = {
    dataPath: bootstrapTemp,
    userPath: bootstrapUsers,
    config: {},
  }
}
const {
  reconcileLocalMoves,
  relocateOpenlistBackupRoot,
  resolveOpenlistCacheEntry,
} = require('../../src/server/openlist/openlistBackup') as typeof import('../../src/server/openlist/openlistBackup')
process.once('exit', () => {
  try { fs.rmSync(bootstrapTemp, { recursive: true, force: true }) } catch { /* ignore */ }
})

interface MockRemoteOp {
  op: 'ensureDir' | 'move' | 'rename' | 'upload' | 'remove'
  dir?: string
  srcDir?: string
  dstDir?: string
  names?: string[]
  oldPath?: string
  newName?: string
  newPath?: string
  remotePath?: string
}

function createMockClient(root = '/lx') {
  const remote = new Map<string, { size: number; body: string }>()
  const ops: MockRemoteOp[] = []

  const client: any = {
    remote,
    ops,
    resolveRemotePath(rel: string) {
      return `${root}/${String(rel).replace(/^\/+/, '')}`.replace(/\/+/g, '/')
    },
    async getFileInfo(p: string) {
      const entry = remote.get(p)
      if (!entry) throw new OpenListNotFoundError('missing: ' + p)
      return { size: entry.size, name: path.posix.basename(p), rawUrl: `http://mock.local/raw${p}` }
    },
    async ensureDir(dir: string) {
      ops.push({ op: 'ensureDir', dir })
    },
    async move(srcDir: string, dstDir: string, names: string[]) {
      ops.push({ op: 'move', srcDir, dstDir, names: [...names] })
      for (const name of names) {
        const from = path.posix.join(srcDir, name)
        const to = path.posix.join(dstDir, name)
        if (!remote.has(from)) throw new OpenListNotFoundError('missing: ' + from)
        if (remote.has(to)) throw new Error('target already exists: ' + to)
        remote.set(to, remote.get(from)!)
        remote.delete(from)
      }
    },
    async rename(oldPath: string, newName: string) {
      const next = path.posix.join(path.posix.dirname(oldPath), newName)
      if (!remote.has(oldPath)) throw new OpenListNotFoundError('missing: ' + oldPath)
      if (remote.has(next)) throw new Error('target already exists: ' + next)
      ops.push({ op: 'rename', oldPath, newName, newPath: next })
      remote.set(next, remote.get(oldPath)!)
      remote.delete(oldPath)
    },
    async upload(_localPath: string, remotePath: string) {
      ops.push({ op: 'upload', remotePath })
      throw new Error('should not re-upload during move reconciliation')
    },
    async remove(remotePath: string) {
      ops.push({ op: 'remove', remotePath })
      throw new Error('should not remove remote during move reconciliation')
    },
  }

  return client
}

function setupTempEnv(t: test.TestContext) {
  const prevLx = (globalThis as any).lx
  closeBackupDb()
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-move-reconcile-'))
  const dataPath = path.join(temp, 'data')
  fs.mkdirSync(dataPath, { recursive: true })
  ;(globalThis as any).lx = {
    dataPath,
    userPath: path.join(dataPath, 'users'),
    config: {
      'openlist.enable': true,
      'openlist.endpoint': 'http://mock.local',
      'openlist.token': 'tok-test',
      'openlist.root': '/lx',
      'openlist.playback.enable': true,
      'backup.openlist.types': ['music'],
    },
  }
  ensureBackupTables()
  t.after(() => {
    closeBackupDb()
    ;(globalThis as any).lx = prevLx
    fs.rmSync(temp, { recursive: true, force: true })
  })
  return { temp, dataPath }
}

test('外部 fs.renameSync 后 reconcileLocalMoves 按 SHA-256 零重传对账，同步附件与三表，排除共享封面', async t => {
  const { dataPath } = setupTempEnv(t)
  const cl = createMockClient('/lx')
  const musicDir = path.join(dataPath, 'music', 'alice')
  fs.mkdirSync(musicDir, { recursive: true })

  const oldAudio = path.join(musicDir, 'old_song.flac')
  const oldLrc = path.join(musicDir, 'old_song.lrc')
  const coverJpg = path.join(musicDir, 'cover.jpg')
  const audioContent = 'flac-unique-audio-bytes-0001'
  const lrcContent = '[00:01.00]晴天歌词'
  fs.writeFileSync(oldAudio, audioContent)
  fs.writeFileSync(oldLrc, lrcContent)
  fs.writeFileSync(coverJpg, 'shared-cover-bytes')

  const audioHash = hashBackupFile(oldAudio)
  const audioSize = fs.statSync(oldAudio).size
  const oldRemote = cl.resolveRemotePath('alice/music/old_song.flac')
  const oldLrcRemote = cl.resolveRemotePath('alice/music/old_song.lrc')
  const coverRemote = cl.resolveRemotePath('alice/music/cover.jpg')
  cl.remote.set(oldRemote, { size: audioSize, body: audioContent })
  cl.remote.set(oldLrcRemote, { size: Buffer.byteLength(lrcContent), body: lrcContent })
  cl.remote.set(coverRemote, { size: 18, body: 'shared-cover-bytes' })

  const row = upsertBackupFile({
    user: 'alice',
    folderType: 'music',
    localPath: oldAudio,
    remotePath: oldRemote,
    size: audioSize,
    source: 'tx',
    songmid: 'tx_001',
    quality: 'flac',
    mode: 'sync',
    status: 'verified',
    cacheMetadata: JSON.stringify({ filename: 'old_song.flac', subPath: '', lyricFilename: 'old_song.lrc' }),
  })
  setBackupStatus(row.id, 'verified', { size: audioSize, localHash: audioHash, localMtime: fs.statSync(oldAudio).mtimeMs })
  upsertLocalFile({ user: 'alice', source: 'tx', folderType: 'music', localPath: oldAudio })
  const lrcAtt = upsertAttachment({
    backupFileId: row.id,
    user: 'alice',
    folderType: 'music',
    localPath: oldLrc,
    remotePath: oldLrcRemote,
    category: 'lyric',
    size: Buffer.byteLength(lrcContent),
    status: 'verified',
  })
  const coverAtt = upsertAttachment({
    backupFileId: row.id,
    user: 'alice',
    folderType: 'music',
    localPath: coverJpg,
    remotePath: coverRemote,
    category: 'image',
    size: 18,
    status: 'verified',
  })

  // 模拟 NAS / 外部工具将音频与歌词整理到子目录并改名（共享 cover.jpg 留原地）
  const newSubDir = path.join(musicDir, '周杰伦', '叶惠美')
  fs.mkdirSync(newSubDir, { recursive: true })
  const newAudio = path.join(newSubDir, '周杰伦 - 晴天.flac')
  const newLrc = path.join(newSubDir, '周杰伦 - 晴天.lrc')
  fs.renameSync(oldAudio, newAudio)
  fs.renameSync(oldLrc, newLrc)

  const res = await reconcileLocalMoves(cl, 'alice', 'music', musicDir)
  assert.deepEqual(res, { moved: 1, skipped: 0, failed: 0 })

  // 零上传、零删除，仅元数据 ensureDir + move/rename
  assert.equal(cl.ops.filter((o: MockRemoteOp) => o.op === 'upload').length, 0)
  assert.equal(cl.ops.filter((o: MockRemoteOp) => o.op === 'remove').length, 0)
  assert.ok(cl.ops.some((o: MockRemoteOp) => o.op === 'ensureDir'))
  assert.ok(cl.ops.some((o: MockRemoteOp) => o.op === 'move'))

  const expectedRemote = '/lx/alice/music/周杰伦/叶惠美/周杰伦 - 晴天.flac'
  const expectedLrcRemote = '/lx/alice/music/周杰伦/叶惠美/周杰伦 - 晴天.lrc'
  assert.ok(cl.remote.has(expectedRemote), 'cloud audio moved to new remote path')
  assert.ok(!cl.remote.has(oldRemote), 'old cloud audio path removed after move')
  assert.ok(cl.remote.has(expectedLrcRemote), 'cloud .lrc attachment moved to new remote path')
  assert.ok(cl.remote.has(coverRemote), 'shared cover.jpg must stay untouched')

  // 验证 SQLite 三张表原子更新
  const updatedRow = getBackupById(row.id)!
  assert.equal(updatedRow.local_path, newAudio)
  assert.equal(updatedRow.remote_path, expectedRemote)
  assert.equal(updatedRow.name, '周杰伦 - 晴天.flac')
  const meta = JSON.parse(updatedRow.cache_metadata || '{}')
  assert.equal(meta.subPath, '周杰伦/叶惠美')
  assert.equal(meta.filename, '周杰伦/叶惠美/周杰伦 - 晴天.flac')
  assert.equal(meta.lyricFilename, '周杰伦/叶惠美/周杰伦 - 晴天.lrc')

  assert.equal(getLocalFile('alice', oldAudio), null)
  const newLocalRow = getLocalFile('alice', newAudio)
  assert.ok(newLocalRow)
  assert.equal(newLocalRow.filename, '周杰伦 - 晴天.flac')

  const atts = listAttachments(row.id)
  const updatedLrc = atts.find(a => a.id === lrcAtt.id)!
  const untouchedCover = atts.find(a => a.id === coverAtt.id)!
  assert.equal(updatedLrc.local_path, newLrc)
  assert.equal(updatedLrc.remote_path, expectedLrcRemote)
  assert.equal(untouchedCover.local_path, coverJpg)
  assert.equal(untouchedCover.remote_path, coverRemote)
})

test('reconcileLocalMoves 遇到同 SHA-256 歧义多副本保守跳过，绝不误移', async t => {
  const { dataPath } = setupTempEnv(t)
  const cl = createMockClient('/lx')
  const musicDir = path.join(dataPath, 'music', 'bob')
  fs.mkdirSync(path.join(musicDir, 'dir1'), { recursive: true })
  fs.mkdirSync(path.join(musicDir, 'dir2'), { recursive: true })

  const dupContent = 'identical-audio-payload-for-ambiguity-test'
  const oldA = path.join(musicDir, 'dir1', 'same.mp3')
  const oldB = path.join(musicDir, 'dir2', 'same.mp3')
  fs.writeFileSync(oldA, dupContent)
  fs.writeFileSync(oldB, dupContent)
  const dupHash = hashBackupFile(oldA)
  const dupSize = fs.statSync(oldA).size

  for (const [rel, lp] of [['dir1/same.mp3', oldA], ['dir2/same.mp3', oldB]] as const) {
    const rp = cl.resolveRemotePath(`bob/music/${rel}`)
    cl.remote.set(rp, { size: dupSize, body: dupContent })
    const r = upsertBackupFile({
      user: 'bob',
      folderType: 'music',
      localPath: lp,
      remotePath: rp,
      size: dupSize,
      mode: 'sync',
      status: 'verified',
    })
    setBackupStatus(r.id, 'verified', { size: dupSize, localHash: dupHash, localMtime: fs.statSync(lp).mtimeMs })
  }

  // 两份相同 hash 且相同 basename 的文件都被移到了新目录，无法唯一消歧
  fs.mkdirSync(path.join(musicDir, 'new1'), { recursive: true })
  fs.mkdirSync(path.join(musicDir, 'new2'), { recursive: true })
  fs.renameSync(oldA, path.join(musicDir, 'new1', 'same.mp3'))
  fs.renameSync(oldB, path.join(musicDir, 'new2', 'same.mp3'))

  const res = await reconcileLocalMoves(cl, 'bob', 'music', musicDir)
  assert.equal(res.moved, 0)
  assert.equal(res.skipped, 2)
  assert.equal(res.failed, 0)
  assert.equal(cl.ops.length, 0, 'ambiguous duplicates must not touch cloud')
  assert.ok(cl.remote.has('/lx/bob/music/dir1/same.mp3'))
  assert.ok(cl.remote.has('/lx/bob/music/dir2/same.mp3'))
})

test('relocateOpenlistBackupRoot 原子迁移三张表（含统一数据备份）local_path 前缀', t => {
  const { temp, dataPath } = setupTempEnv(t)
  const oldMusicDir = path.join(temp, 'root', 'music', 'charlie')
  const newMusicDir = path.join(dataPath, 'music', 'charlie')
  const otherUserDir = path.join(temp, 'root', 'music', 'dave')

  const oldAudio = path.join(oldMusicDir, 'Artist', 'track.flac')
  const oldLrc = path.join(oldMusicDir, 'Artist', 'track.lrc')
  const otherAudio = path.join(otherUserDir, 'other.flac')
  fs.mkdirSync(path.dirname(oldAudio), { recursive: true })
  fs.mkdirSync(otherUserDir, { recursive: true })
  fs.writeFileSync(oldAudio, 'audio')
  fs.writeFileSync(oldLrc, 'lyric')
  fs.writeFileSync(otherAudio, 'other')

  const row = upsertBackupFile({
    user: 'charlie',
    folderType: 'music',
    localPath: oldAudio,
    remotePath: '/lx/charlie/music/Artist/track.flac',
    status: 'verified',
  })
  upsertLocalFile({ user: 'charlie', folderType: 'music', localPath: oldAudio })
  const att = upsertAttachment({
    backupFileId: row.id,
    user: 'charlie',
    folderType: 'music',
    localPath: oldLrc,
    remotePath: '/lx/charlie/music/Artist/track.lrc',
    category: 'lyric',
    status: 'verified',
  })
  const unifiedRow = upsertBackupFile({
    user: '_system',
    folderType: 'data',
    localPath: oldAudio,
    remotePath: '/lx/_data/music/charlie/Artist/track.flac',
    name: 'music/charlie/Artist/track.flac',
    status: 'verified',
  })
  const otherRow = upsertBackupFile({
    user: 'dave',
    folderType: 'music',
    localPath: otherAudio,
    remotePath: '/lx/dave/music/other.flac',
    status: 'verified',
  })

  const relocated = relocateOpenlistBackupRoot('charlie', 'music', oldMusicDir, newMusicDir)
  assert.equal(relocated, 2, 'should relocate both user music row and unified _system/data row')

  const expectedNewAudio = path.join(newMusicDir, 'Artist', 'track.flac')
  const expectedNewLrc = path.join(newMusicDir, 'Artist', 'track.lrc')
  assert.equal(getBackupById(row.id)!.local_path, expectedNewAudio)
  assert.equal(getBackupById(unifiedRow.id)!.local_path, expectedNewAudio)
  assert.equal(getBackupById(otherRow.id)!.local_path, otherAudio, 'other user row must remain untouched')
  assert.equal(getLocalFile('charlie', oldAudio), null)
  assert.ok(getLocalFile('charlie', expectedNewAudio))
  assert.equal(listAttachments(row.id).find(a => a.id === att.id)!.local_path, expectedNewLrc)

  const db = getBackupDb()
  const countOld = (db.prepare('SELECT COUNT(*) AS c FROM openlist_backup_files WHERE local_path = ?').get(oldAudio) as any).c
  assert.equal(countOld, 0)
})

test('resolveOpenlistCacheEntry 在 music 模式下纳入 _system/data 记录并将 hires 与 flac24bit 视为等价音质', async t => {
  const { dataPath } = setupTempEnv(t)
  const musicDir = path.join(dataPath, 'music', 'eve')
  fs.mkdirSync(musicDir, { recursive: true })
  const localFile = path.join(musicDir, '周杰伦 - 晴天.flac')
  fs.writeFileSync(localFile, 'hi-res-audio-bytes')

  const remotePath = '/lx/_data/music/eve/周杰伦 - 晴天.flac'
  const row = upsertBackupFile({
    user: '_system',
    folderType: 'data',
    localPath: localFile,
    remotePath,
    name: 'music/eve/周杰伦 - 晴天.flac',
    source: 'tx',
    songmid: 'tx_hires_01',
    quality: 'flac24bit',
    status: 'verified',
  })
  setBackupStatus(row.id, 'verified', { size: 18, localHash: hashBackupFile(localFile) })

  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => new Response(JSON.stringify({
    code: 200,
    data: { size: 18, name: '周杰伦 - 晴天.flac', raw_url: 'https://cdn.mock/hires.flac' },
  }), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch
  t.after(() => { globalThis.fetch = originalFetch })

  const resolved = await resolveOpenlistCacheEntry('eve', 'music', 'other-base-name', {
    id: 'tx_hires_01',
    source: 'tx',
    quality: 'hires',
  })
  assert.ok(resolved, 'should resolve _system/data music entry via hires <-> flac24bit equivalence')
  assert.equal(resolved!.url, 'https://cdn.mock/hires.flac')
  assert.equal(resolved!.quality, 'flac24bit')
})

test('openlistRenameSync 跨目录+改名遇到目标目录已存在同名旧 oldBase 时通过源目录中转/临时名成功完成，并移动孤儿 .lrc 与发射 fileMutationBus', async t => {
  const repoRoot = path.resolve(__dirname, '../..')
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-rename-conflict-'))
  const state: any = {
    temp,
    pattern: 'custom',
    customNamingTemplate: '{singer} - {name}',
    downloadDirTemplate: '{singer}/{album}',
    root: '/lx',
    dirs: {
      data: {
        cache: path.join(temp, 'data', 'cache', 'user1'),
        music: path.join(temp, 'data', 'music', 'user1'),
      },
      root: {
        cache: path.join(temp, 'data', 'cache', 'user1'),
        music: path.join(temp, 'data', 'music', 'user1'),
      },
    },
    indexes: new Map<string, any[]>(),
    rows: [] as any[],
    attachments: [] as any[],
    remote: new Map<string, any>(),
    ops: [] as any[],
    busy: false,
  }
  fs.mkdirSync(state.dirs.data.cache, { recursive: true })
  fs.mkdirSync(state.dirs.data.music, { recursive: true })

  const indexKey = (user: string, folder: string, location?: string) => `${location || 'data'}:${user}:${folder}`
  const indexManager = {
    getAll(user: string, folder: string, location?: string) {
      const k = indexKey(user, folder, location)
      if (!state.indexes.has(k)) state.indexes.set(k, [])
      return state.indexes.get(k)!
    },
    save() {},
  }

  const fileCacheBoundary = `
    const s = globalThis.__renameConflictTest
    export const CACHE_ROOTS = { ROOT: 'data', DATA: 'data' }
    export function getCacheDir(user, isMusic, location) { return s.dirs[location || 'data'][isMusic ? 'music' : 'cache'] }
    export function getUserNamingPattern() { return s.pattern }
    export function getUserCustomNamingTemplate() { return s.customNamingTemplate }
    export function getUserDownloadDirTemplate() { return s.downloadDirTemplate }
    export function migrateCoverCacheOnRename() {}
    export function getSubPath(song) { return song.singer + '/' + song.albumName }
    export function getFileName(song) { return song.singer + ' - ' + song.name }
    export const indexManager = globalThis.__renameConflictIndexManager
  `
  const dbBoundary = `
    const s = globalThis.__renameConflictTest
    const match = (sql) => ({
      get: (...a) => {
        if (sql.includes('remote_path = ?')) return s.rows.find(r => r.user === a[0] && r.folder_type === a[1] && r.remote_path === a[2] && !r.deleted_at) || null
        if (sql.includes('WHERE id = ?')) return s.rows.find(r => r.id === a[0]) || null
        return null
      },
      run: (...a) => {
        if (sql.startsWith('UPDATE openlist_backup_files')) {
          const row = s.rows.find(r => r.id === a[5])
          if (row) { row.local_path = a[0]; row.remote_path = a[1]; row.name = a[2]; row.cache_metadata = a[3] }
        }
        return {}
      },
      all: () => [],
    })
    export function getBackupDb() { return { prepare: (sql) => match(sql) } }
    export function getBackupByLocalPath(user, folder, lp) {
      return s.rows.find(r => r.user === user && r.folder_type === folder && r.local_path === lp && !r.deleted_at) || null
    }
    export function listAttachments(id) { return s.attachments.filter(a => a.backup_file_id === id && !a.deleted_at) }
  `
  const clientBoundary = `
    const path = require('node:path')
    const s = globalThis.__renameConflictTest
    export const OpenListNotFoundError = globalThis.__renameConflictNotFoundError
    export function getClient() {
      return {
        resolveRemotePath(rel) { return (s.root + '/' + String(rel).replace(/^\\/+/, '')).replace(/\\/+/g, '/') },
        async listFilesRecursive() { return [...s.remote.keys()].map(p => ({ path: p, name: path.posix.basename(p), size: 1, modified: '', isDir: false })) },
        async getFileInfo(p) { if (!s.remote.has(p)) throw new OpenListNotFoundError('missing: ' + p); return { size: 1 } },
        async ensureDir(dir) { s.ops.push({ op: 'ensureDir', dir }) },
        async move(srcDir, dstDir, names) {
          s.ops.push({ op: 'move', srcDir, dstDir, names: [...names] })
          for (const name of names) {
            const from = path.posix.join(srcDir, name)
            const to = path.posix.join(dstDir, name)
            if (!s.remote.has(from)) throw new OpenListNotFoundError('missing: ' + from)
            if (s.remote.has(to)) throw new Error('cloud move conflict: ' + to)
            s.remote.set(to, s.remote.get(from))
            s.remote.delete(from)
          }
        },
        async rename(oldPath, newName) {
          const next = path.posix.join(path.posix.dirname(oldPath), newName)
          if (!s.remote.has(oldPath)) throw new OpenListNotFoundError('missing: ' + oldPath)
          if (s.remote.has(next)) throw new Error('cloud rename conflict: ' + next)
          s.ops.push({ op: 'rename', oldPath, newName, newPath: next })
          s.remote.set(next, s.remote.get(oldPath))
          s.remote.delete(oldPath)
        },
      }
    }
    export function isOpenlistBusy() { return false }
    export async function probeOpenlistConnection() { return { state: 'online', message: 'ok' } }
  `

  const outfile = path.join(temp, 'rename-conflict.cjs')
  await build({
    stdin: {
      contents: `
        export * from './src/server/openlist/openlistRenameSync'
        export { onFileMutation, clearFileMutationListeners } from './src/server/music/fileMutationBus'
      `,
      resolveDir: repoRoot,
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    plugins: [{
      name: 'rename-conflict-boundaries',
      setup(b) {
        b.onResolve(
          { filter: /^(@\/server\/music\/fileCache|\.\/openlistBackupDb|\.\/openlistBackup|\.\/openlistClient)$/ },
          a => ({ path: a.path, namespace: 'rc' }),
        )
        b.onLoad({ filter: /.*/, namespace: 'rc' }, a => ({
          loader: 'js',
          contents: a.path === '@/server/music/fileCache' ? fileCacheBoundary
            : a.path === './openlistBackupDb' ? dbBoundary : clientBoundary,
        }))
      },
    }],
  })

  ;(globalThis as any).__renameConflictTest = state
  ;(globalThis as any).__renameConflictIndexManager = indexManager
  ;(globalThis as any).__renameConflictNotFoundError = class OpenListNotFoundError extends Error {}
  const prevLx = (globalThis as any).lx
  ;(globalThis as any).lx = { dataPath: path.join(temp, 'data'), config: { 'openlist.root': state.root } }

  const api = require(outfile)
  const emittedEvents: any[] = []
  const unsub = api.onFileMutation((ev: any) => emittedEvents.push(ev))
  t.after(() => {
    unsub()
    api.clearFileMutationListeners()
    delete (globalThis as any).__renameConflictTest
    delete (globalThis as any).__renameConflictIndexManager
    delete (globalThis as any).__renameConflictNotFoundError
    ;(globalThis as any).lx = prevLx
    fs.rmSync(temp, { recursive: true, force: true })
  })

  const musicDir = state.dirs.data.music
  const oldLocal = path.join(musicDir, 'OldDir', 'track.mp3')
  const orphanLrc = path.join(musicDir, 'OldDir', 'track.lrc')
  fs.mkdirSync(path.dirname(oldLocal), { recursive: true })
  fs.writeFileSync(oldLocal, 'audio-bytes')
  fs.writeFileSync(orphanLrc, '[00:00.00]orphan lyric')

  // 注意：索引中故意不填 lyricFilename，验证孤儿 .lrc 自动识别与移动
  indexManager.getAll('user1', 'music', 'data').push({
    id: 'tx_900',
    songmid: 'tx_900',
    name: '晴天',
    singer: '周杰伦',
    album: '叶惠美',
    source: 'tx',
    quality: '320k',
    ext: 'mp3',
    subPath: 'OldDir',
    filename: 'OldDir/track.mp3',
    folder: 'music',
  })

  const oldRemote = '/lx/user1/music/OldDir/track.mp3'
  const dstDirRemote = '/lx/user1/music/周杰伦/叶惠美'
  // 制造双重冲突：
  // 1) 目标目录已存在同名旧 oldBase（/lx/user1/music/周杰伦/叶惠美/track.mp3）
  // 2) 源目录也已存在同名 newBase（/lx/user1/music/OldDir/周杰伦 - 晴天.mp3）
  // 迫使走源目录唯一临时名 `.lx-mv-<8hex>.mp3` -> move -> 目标目录 rename！
  state.remote.set(oldRemote, 'source-audio')
  state.remote.set(`${dstDirRemote}/track.mp3`, 'legacy-blocking-file')
  state.remote.set('/lx/user1/music/OldDir/周杰伦 - 晴天.mp3', 'old-dir-blocking-file')

  state.rows.push({
    id: 90,
    user: 'user1',
    folder_type: 'music',
    local_path: oldLocal,
    remote_path: oldRemote,
    name: 'track.mp3',
    cache_metadata: JSON.stringify({ filename: 'OldDir/track.mp3', subPath: 'OldDir' }),
    deleted_at: null,
  })

  const result = await api.applyCacheRename({ folder: 'music', applyDirTemplate: true })
  assert.equal(result.renamed, 1)
  assert.equal(result.conflicts, 0, 'must resolve mid-path collision via staged temp name instead of reporting conflict')
  assert.equal(result.failed, 0)

  const expectedRemote = `${dstDirRemote}/周杰伦 - 晴天.mp3`
  assert.equal(state.remote.get(expectedRemote), 'source-audio')
  assert.equal(state.remote.get(`${dstDirRemote}/track.mp3`), 'legacy-blocking-file', 'existing oldBase in dstDir must remain intact')
  assert.equal(state.remote.get('/lx/user1/music/OldDir/周杰伦 - 晴天.mp3'), 'old-dir-blocking-file', 'existing newBase in oldDir must remain intact')

  // 验证走了 .lx-mv-<8hex>.mp3 临时名序列：rename(temp) -> ensureDir -> move(temp) -> rename(newBase)
  assert.equal(state.ops.length, 4)
  assert.equal(state.ops[0].op, 'rename')
  assert.match(state.ops[0].newName, /^\.lx-mv-[0-9a-f]{8}\.mp3$/)
  assert.equal(state.ops[1].op, 'ensureDir')
  assert.equal(state.ops[2].op, 'move')
  assert.deepEqual(state.ops[2].names, [state.ops[0].newName])
  assert.equal(state.ops[3].op, 'rename')
  assert.equal(state.ops[3].newName, '周杰伦 - 晴天.mp3')

  // 验证孤儿 .lrc 已跟随移动到新目录并改名
  const expectedNewLrc = path.join(musicDir, '周杰伦', '叶惠美', '周杰伦 - 晴天.lrc')
  assert.ok(fs.existsSync(expectedNewLrc), 'orphan .lrc should be moved alongside audio')
  assert.ok(!fs.existsSync(orphanLrc))

  // 验证 fileMutationBus 收到包含音频与 .lrc 的 moved 事件
  assert.equal(emittedEvents.length, 1)
  assert.equal(emittedEvents[0].kind, 'moved')
  assert.equal(emittedEvents[0].source, 'openlistRenameSync')
  assert.equal(emittedEvents[0].username, 'user1')
  assert.equal(emittedEvents[0].folder, 'music')
  assert.equal(emittedEvents[0].items.length, 2)
  assert.ok(emittedEvents[0].items.some((i: any) => !i.isLyric && i.newFilename === '周杰伦/叶惠美/周杰伦 - 晴天.mp3'))
  assert.ok(emittedEvents[0].items.some((i: any) => i.isLyric && i.newFilename === '周杰伦/叶惠美/周杰伦 - 晴天.lrc'))
})
