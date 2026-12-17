import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'

const repoRoot = path.resolve(__dirname, '../..')

interface CloudOp {
  op: 'ensureDir' | 'move' | 'rename'
  dir?: string
  srcDir?: string
  dstDir?: string
  names?: string[]
  oldPath?: string
  newName?: string
  newPath?: string
}

interface HarnessState {
  temp: string
  pattern: string
  customNamingTemplate: string
  downloadDirTemplate: string
  root: string
  dirs: {
    data: { cache: string; music: string }
    root: { cache: string; music: string }
  }
  indexes: Map<string, any[]>
  rows: any[]
  attachments: any[]
  remote: Map<string, any>
  ops: CloudOp[]
  uploads: any[]
  localFileUpdates: any[]
  failMoveOnce: boolean
  busy: boolean
  offline: boolean
}

async function createHarness(
  t: test.TestContext,
  opts: {
    pattern?: string
    customNamingTemplate?: string
    downloadDirTemplate?: string
  } = {},
) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-rename-subdir-'))
  const state: HarnessState = {
    temp,
    pattern: opts.pattern || 'custom',
    customNamingTemplate: opts.customNamingTemplate || '{singer} - {name}',
    downloadDirTemplate: opts.downloadDirTemplate ?? '{singer}/{album}',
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
    indexes: new Map(),
    rows: [],
    attachments: [],
    remote: new Map(),
    ops: [],
    uploads: [],
    localFileUpdates: [],
    failMoveOnce: false,
    busy: false,
    offline: false,
  }

  for (const d of Object.values(state.dirs.data)) {
    fs.mkdirSync(d, { recursive: true })
  }

  const indexKey = (user: string, folder: string, location?: string) => `${location || 'data'}:${user}:${folder}`
  const indexManager = {
    getAll(user: string, folder: string, location?: string) {
      const key = indexKey(user, folder, location)
      if (!state.indexes.has(key)) state.indexes.set(key, [])
      return state.indexes.get(key)!
    },
    save(user: string, folder: string, location?: string) {
      const key = indexKey(user, folder, location)
      const list = state.indexes.get(key) || []
      const dir = state.dirs[(location || 'data') as 'data' | 'root'][folder as 'cache' | 'music']
      fs.writeFileSync(path.join(dir, folder === 'music' ? 'music_index.json' : 'cache_index.json'), JSON.stringify(list))
    },
    update() {
      throw new Error('should not rebuild index key')
    },
  }

  const fileCacheBoundary = `
    const fs = require('node:fs')
    const path = require('node:path')
    const s = globalThis.__renameSubdirTest
    export const CACHE_ROOTS = { ROOT: 'data', DATA: 'data' }
    export function getCacheDir(user, isMusic, location) {
      return s.dirs[location || 'data'][isMusic ? 'music' : 'cache']
    }
    export function getUserNamingPattern() { return s.pattern }
    export function getUserCustomNamingTemplate() { return s.customNamingTemplate }
    export function getUserDownloadDirTemplate() { return s.downloadDirTemplate }
    export function migrateCoverCacheOnRename() {}
    export function getSubPath(song, quality, isOnlyDownload) {
      if (!isOnlyDownload || !s.downloadDirTemplate) return ''
      return s.downloadDirTemplate
        .replace(/\\{singer\\}/g, song.singer || 'Unknown')
        .replace(/\\{album\\}/g, song.albumName || 'Unknown Album')
        .replace(/\\{quality\\}/g, quality || 'unknown')
    }
    export function getFileName(song, quality, isMusic, user, pattern) {
      const p = pattern || s.pattern
      if (p === 'custom') {
        return s.customNamingTemplate
          .replace(/\\{singer\\}/g, song.singer || 'Unknown')
          .replace(/\\{name\\}/g, song.name || 'Unknown')
          .replace(/\\{album\\}/g, song.albumName || 'Unknown Album')
      }
      if (p === 'name_singer') return song.name + ' - ' + song.singer
      return song.name + '_-_' + song.singer + '_-_' + song.source + '_-_' + song.id + '_-_' + (quality || 'unknown')
    }
    export function cleanEmptyParentDirs(filePath, rootDir) {
      const resolvedRoot = path.resolve(rootDir)
      let currentDir = path.resolve(path.dirname(filePath))
      while (currentDir !== resolvedRoot && currentDir.startsWith(resolvedRoot + path.sep)) {
        if (!fs.existsSync(currentDir)) break
        if (fs.readdirSync(currentDir).length === 0) {
          fs.rmdirSync(currentDir)
        } else {
          break
        }
        currentDir = path.dirname(currentDir)
      }
    }
    export const indexManager = globalThis.__renameSubdirIndexManager
  `

  const dbBoundary = `
    const s = globalThis.__renameSubdirTest
    const match = (sql) => ({
      get: (...a) => {
        if (sql.includes('remote_path = ?')) {
          return s.rows.find(r => r.user === a[0] && r.folder_type === a[1] && r.remote_path === a[2] && !r.deleted_at) || null
        }
        if (sql.includes('WHERE id = ?')) {
          return s.rows.find(r => r.id === a[0]) || null
        }
        return null
      },
      run: (...a) => {
        if (sql.startsWith('UPDATE openlist_backup_files')) {
          const row = s.rows.find(r => r.id === a[5])
          if (row) {
            row.local_path = a[0]
            row.remote_path = a[1]
            row.name = a[2]
            row.cache_metadata = a[3]
          }
        } else if (sql.startsWith('UPDATE openlist_local_files')) {
          s.localFileUpdates.push({ localPath: a[0], filename: a[1], user: a[3], oldLocalPath: a[4] })
        } else if (sql.startsWith('UPDATE openlist_backup_attachments')) {
          const att = s.attachments.find(x => x.id === a[3])
          if (att) {
            att.local_path = a[0]
            att.remote_path = a[1]
          }
        }
        return {}
      },
      all: () => [],
    })
    export function getBackupDb() { return { prepare: (sql) => match(sql) } }
    export function getBackupByLocalPath(user, folder, lp) {
      return s.rows.find(r => r.user === user && r.folder_type === folder && r.local_path === lp && !r.deleted_at) || null
    }
    export function listAttachments(id) {
      return s.attachments.filter(a => a.backup_file_id === id && !a.deleted_at)
    }
  `

  const clientBoundary = `
    const path = require('node:path')
    const s = globalThis.__renameSubdirTest
    export const OpenListNotFoundError = globalThis.__renameSubdirNotFoundError
    export function getClient() {
      return {
        resolveRemotePath(rel) {
          return (s.root + '/' + String(rel).replace(/^\\/+/, '')).replace(/\\/+/g, '/')
        },
        async listFilesRecursive() {
          return [...s.remote.keys()].map(p => ({ path: p, name: path.posix.basename(p), size: 1, modified: '', isDir: false }))
        },
        async getFileInfo(p) {
          if (!s.remote.has(p)) throw new OpenListNotFoundError('missing: ' + p)
          return { size: 1 }
        },
        async ensureDir(dir) {
          s.ops.push({ op: 'ensureDir', dir })
        },
        async move(srcDir, dstDir, names) {
          if (s.failMoveOnce) {
            s.failMoveOnce = false
            throw new Error('simulated cloud move failure')
          }
          s.ops.push({ op: 'move', srcDir, dstDir, names: [...names] })
          for (const name of names) {
            const from = path.posix.join(srcDir, name)
            const to = path.posix.join(dstDir, name)
            if (!s.remote.has(from)) throw new OpenListNotFoundError('missing: ' + from)
            s.remote.set(to, s.remote.get(from))
            s.remote.delete(from)
          }
        },
        async rename(oldPath, newName) {
          const next = path.posix.join(path.posix.dirname(oldPath), newName)
          if (!s.remote.has(oldPath)) throw new OpenListNotFoundError('missing: ' + oldPath)
          s.ops.push({ op: 'rename', oldPath, newName, newPath: next })
          s.remote.set(next, s.remote.get(oldPath))
          s.remote.delete(oldPath)
        },
        async upload() { s.uploads.push([...arguments]) },
      }
    }
    export function isOpenlistBusy() { return !!s.busy }
    export async function probeOpenlistConnection() {
      return s.offline ? { state: 'unavailable', message: 'offline' } : { state: 'online', message: 'ok' }
    }
  `

  const outfile = path.join(temp, 'rename-subdir.cjs')
  await build({
    stdin: { contents: "export * from './src/server/openlist/openlistRenameSync'", resolveDir: repoRoot, loader: 'ts' },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    plugins: [{
      name: 'rename-subdir-boundaries',
      setup(b) {
        b.onResolve(
          { filter: /^(@\/server\/music\/fileCache|\.\/openlistBackupDb|\.\/openlistBackup|\.\/openlistClient)$/ },
          a => ({ path: a.path, namespace: 'rb' }),
        )
        b.onLoad({ filter: /.*/, namespace: 'rb' }, a => ({
          loader: 'js',
          contents: a.path === '@/server/music/fileCache' ? fileCacheBoundary
            : a.path === './openlistBackupDb' ? dbBoundary : clientBoundary,
        }))
      },
    }],
  })

  ;(globalThis as any).__renameSubdirTest = state
  ;(globalThis as any).__renameSubdirIndexManager = indexManager
  ;(globalThis as any).__renameSubdirNotFoundError = class OpenListNotFoundError extends Error {}
  ;(globalThis as any).lx = { dataPath: path.join(temp, 'data'), config: { 'openlist.root': state.root } }

  const api = require(outfile)
  t.after(() => {
    delete (globalThis as any).__renameSubdirTest
    delete (globalThis as any).__renameSubdirIndexManager
    delete (globalThis as any).__renameSubdirNotFoundError
    delete (globalThis as any).lx
    fs.rmSync(temp, { recursive: true, force: true })
  })
  return { state, api, indexManager }
}

test('跨子目录 plan 与 apply：严格先 ensureDir 再 move 再 rename，同步更新 subPath、附件与清理空目录', async t => {
  const { state, api, indexManager } = await createHarness(t, {
    pattern: 'custom',
    customNamingTemplate: '{singer} - {name}',
    downloadDirTemplate: '{singer}/{album}',
  })

  const musicDir = state.dirs.data.music
  const oldSub = 'OldFolder'
  const oldRel = `${oldSub}/旧歌名.mp3`
  const oldLrcRel = `${oldSub}/旧歌名.lrc`
  const oldLocal = path.join(musicDir, oldRel)
  const oldLrcLocal = path.join(musicDir, oldLrcRel)
  fs.mkdirSync(path.dirname(oldLocal), { recursive: true })
  fs.writeFileSync(oldLocal, 'audio-data')
  fs.writeFileSync(oldLrcLocal, '[00:00.00]lyric')

  indexManager.getAll('user1', 'music', 'data').push({
    id: 'tx_100',
    songmid: 'tx_100',
    name: '晴天',
    singer: '周杰伦',
    album: '叶惠美',
    source: 'tx',
    quality: 'flac',
    ext: 'mp3',
    subPath: oldSub,
    filename: oldRel,
    lyricFilename: oldLrcRel,
    folder: 'music',
    size: 10,
    mtime: Date.now(),
  })

  const oldRemote = '/lx/user1/music/OldFolder/旧歌名.mp3'
  const oldLrcRemote = '/lx/user1/music/OldFolder/旧歌名.lrc'
  state.remote.set(oldRemote, 'audio')
  state.remote.set(oldLrcRemote, 'lyric')

  state.rows.push({
    id: 1,
    user: 'user1',
    folder_type: 'music',
    local_path: oldLocal,
    remote_path: oldRemote,
    name: '旧歌名.mp3',
    cache_metadata: JSON.stringify({ filename: oldRel, subPath: oldSub, lyricFilename: oldLrcRel }),
    deleted_at: null,
  })
  state.attachments.push({
    id: 11,
    backup_file_id: 1,
    user: 'user1',
    folder_type: 'music',
    local_path: oldLrcLocal,
    remote_path: oldLrcRemote,
    deleted_at: null,
  })

  // 1) 预览
  const plan = await api.planCacheRename({ folder: 'music', applyDirTemplate: true })
  assert.equal(plan.scanned, 1)
  assert.equal(plan.ready, 1)
  assert.equal(plan.namingPatterns.user1, 'custom')
  assert.deepEqual(plan.namingDetails.user1, {
    pattern: 'custom',
    customNamingTemplate: '{singer} - {name}',
    downloadDirTemplate: '{singer}/{album}',
  })

  const planItem = plan.items[0]
  assert.equal(planItem.oldSubPath, 'OldFolder')
  assert.equal(planItem.newSubPath, '周杰伦/叶惠美')
  assert.equal(planItem.newFilename, '周杰伦/叶惠美/周杰伦 - 晴天.mp3')
  assert.equal(planItem.newLyricFilename, '周杰伦/叶惠美/周杰伦 - 晴天.lrc')
  assert.equal(planItem.attachments.length, 1)
  assert.equal(planItem.attachments[0].newRemotePath, '/lx/user1/music/周杰伦/叶惠美/周杰伦 - 晴天.lrc')

  // 2) 执行
  const result = await api.applyCacheRename({ folder: 'music', applyDirTemplate: true })
  assert.equal(result.renamed, 1)
  assert.equal(result.failed, 0)
  assert.equal(result.cloudRenamed, 2)
  assert.equal(result.dbUpdated, 1)
  assert.equal(state.uploads.length, 0)

  // 验证云端操作顺序：音频先 ensureDir -> move -> rename，附件同样 ensureDir -> move -> rename
  assert.deepEqual(state.ops, [
    { op: 'ensureDir', dir: '/lx/user1/music/周杰伦/叶惠美' },
    { op: 'move', srcDir: '/lx/user1/music/OldFolder', dstDir: '/lx/user1/music/周杰伦/叶惠美', names: ['旧歌名.mp3'] },
    {
      op: 'rename',
      oldPath: '/lx/user1/music/周杰伦/叶惠美/旧歌名.mp3',
      newName: '周杰伦 - 晴天.mp3',
      newPath: '/lx/user1/music/周杰伦/叶惠美/周杰伦 - 晴天.mp3',
    },
    { op: 'ensureDir', dir: '/lx/user1/music/周杰伦/叶惠美' },
    { op: 'move', srcDir: '/lx/user1/music/OldFolder', dstDir: '/lx/user1/music/周杰伦/叶惠美', names: ['旧歌名.lrc'] },
    {
      op: 'rename',
      oldPath: '/lx/user1/music/周杰伦/叶惠美/旧歌名.lrc',
      newName: '周杰伦 - 晴天.lrc',
      newPath: '/lx/user1/music/周杰伦/叶惠美/周杰伦 - 晴天.lrc',
    },
  ])

  // 本地文件与空父目录清理
  const newLocal = path.join(musicDir, '周杰伦/叶惠美/周杰伦 - 晴天.mp3')
  const newLrcLocal = path.join(musicDir, '周杰伦/叶惠美/周杰伦 - 晴天.lrc')
  assert.ok(fs.existsSync(newLocal))
  assert.ok(fs.existsSync(newLrcLocal))
  assert.ok(!fs.existsSync(oldLocal))
  assert.ok(!fs.existsSync(path.join(musicDir, oldSub)), 'empty old parent dir should be removed')
  assert.ok(fs.existsSync(musicDir), 'scope root dir must remain')

  // 索引与 DB metadata 中的 subPath 同步更新
  const savedIdx = indexManager.getAll('user1', 'music', 'data')[0]
  assert.equal(savedIdx.filename, '周杰伦/叶惠美/周杰伦 - 晴天.mp3')
  assert.equal(savedIdx.subPath, '周杰伦/叶惠美')
  assert.equal(savedIdx.lyricFilename, '周杰伦/叶惠美/周杰伦 - 晴天.lrc')

  const savedMeta = JSON.parse(state.rows[0].cache_metadata)
  assert.equal(savedMeta.filename, '周杰伦/叶惠美/周杰伦 - 晴天.mp3')
  assert.equal(savedMeta.subPath, '周杰伦/叶惠美')
  assert.equal(state.rows[0].remote_path, '/lx/user1/music/周杰伦/叶惠美/周杰伦 - 晴天.mp3')
  assert.equal(state.attachments[0].remote_path, '/lx/user1/music/周杰伦/叶惠美/周杰伦 - 晴天.lrc')

  // moves 列表供上层联动 WebDAV
  assert.equal(result.moves.length, 1)
  assert.equal(result.moves[0].oldFilename, oldRel)
  assert.equal(result.moves[0].newFilename, '周杰伦/叶惠美/周杰伦 - 晴天.mp3')
})

test('跨目录不改名仅执行 ensureDir + move，不触发多余 rename', async t => {
  const { state, api, indexManager } = await createHarness(t, {
    pattern: 'custom',
    customNamingTemplate: '{singer} - {name}',
    downloadDirTemplate: '{singer}/{album}',
  })

  const musicDir = state.dirs.data.music
  const baseName = '周杰伦 - 稻香.mp3'
  const oldLocal = path.join(musicDir, baseName)
  fs.writeFileSync(oldLocal, 'audio-data')

  indexManager.getAll('user1', 'music', 'data').push({
    id: 'tx_200',
    songmid: 'tx_200',
    name: '稻香',
    singer: '周杰伦',
    album: '魔杰座',
    source: 'tx',
    quality: '320k',
    ext: 'mp3',
    subPath: '',
    filename: baseName,
    folder: 'music',
  })

  const oldRemote = `/lx/user1/music/${baseName}`
  state.remote.set(oldRemote, 'audio')

  const result = await api.applyCacheRename({ folder: 'music', applyDirTemplate: true })
  assert.equal(result.renamed, 1)
  assert.equal(result.failed, 0)
  assert.deepEqual(state.ops, [
    { op: 'ensureDir', dir: '/lx/user1/music/周杰伦/魔杰座' },
    { op: 'move', srcDir: '/lx/user1/music', dstDir: '/lx/user1/music/周杰伦/魔杰座', names: [baseName] },
  ])
  assert.ok(state.remote.has('/lx/user1/music/周杰伦/魔杰座/周杰伦 - 稻香.mp3'))
})

test('共享封面 cover.jpg / folder.png / front.webp 不随单曲移动或改名', async t => {
  const { state, api, indexManager } = await createHarness(t, {
    pattern: 'custom',
    customNamingTemplate: '{singer} - {name}',
    downloadDirTemplate: '{singer}/{album}',
  })

  const musicDir = state.dirs.data.music
  const oldLocal = path.join(musicDir, 'cover.mp3')
  const coverLocal = path.join(musicDir, 'cover.jpg')
  const folderLocal = path.join(musicDir, 'folder.png')
  const frontLocal = path.join(musicDir, 'front.webp')
  const lrcLocal = path.join(musicDir, 'cover.lrc')
  fs.writeFileSync(oldLocal, 'audio')
  fs.writeFileSync(coverLocal, 'jpg')
  fs.writeFileSync(folderLocal, 'png')
  fs.writeFileSync(frontLocal, 'webp')
  fs.writeFileSync(lrcLocal, 'lrc')

  indexManager.getAll('user1', 'music', 'data').push({
    id: 'tx_300',
    songmid: 'tx_300',
    name: 'CoverSong',
    singer: 'ArtistA',
    album: 'AlbumA',
    source: 'tx',
    quality: '320k',
    ext: 'mp3',
    subPath: '',
    filename: 'cover.mp3',
    folder: 'music',
  })

  const oldRemote = '/lx/user1/music/cover.mp3'
  const coverRemote = '/lx/user1/music/cover.jpg'
  const folderRemote = '/lx/user1/music/folder.png'
  const frontRemote = '/lx/user1/music/front.webp'
  const lrcRemote = '/lx/user1/music/cover.lrc'
  state.remote.set(oldRemote, 'audio')
  state.remote.set(coverRemote, 'jpg')
  state.remote.set(folderRemote, 'png')
  state.remote.set(frontRemote, 'webp')
  state.remote.set(lrcRemote, 'lrc')

  state.rows.push({
    id: 2,
    user: 'user1',
    folder_type: 'music',
    local_path: oldLocal,
    remote_path: oldRemote,
    name: 'cover.mp3',
    cache_metadata: JSON.stringify({ filename: 'cover.mp3' }),
    deleted_at: null,
  })
  state.attachments.push(
    { id: 21, backup_file_id: 2, user: 'user1', folder_type: 'music', local_path: coverLocal, remote_path: coverRemote, deleted_at: null },
    { id: 22, backup_file_id: 2, user: 'user1', folder_type: 'music', local_path: folderLocal, remote_path: folderRemote, deleted_at: null },
    { id: 23, backup_file_id: 2, user: 'user1', folder_type: 'music', local_path: frontLocal, remote_path: frontRemote, deleted_at: null },
    { id: 24, backup_file_id: 2, user: 'user1', folder_type: 'music', local_path: lrcLocal, remote_path: lrcRemote, deleted_at: null },
  )

  const plan = await api.planCacheRename({ folder: 'music', applyDirTemplate: true })
  assert.equal(plan.items[0].attachments.length, 0, 'even when song stem is cover, cover.lrc/cover.jpg are excluded by shared cover guard')

  // 再测试普通歌名 + 同 stem .lrc + 共享 cover.jpg
  state.rows.length = 0
  state.attachments.length = 0
  indexManager.getAll('user1', 'music', 'data').length = 0
  const normalLocal = path.join(musicDir, 'old_track.mp3')
  const normalLrcLocal = path.join(musicDir, 'old_track.lrc')
  fs.writeFileSync(normalLocal, 'audio')
  fs.writeFileSync(normalLrcLocal, 'lrc')
  indexManager.getAll('user1', 'music', 'data').push({
    id: 'tx_301',
    songmid: 'tx_301',
    name: 'Track1',
    singer: 'ArtistB',
    album: 'AlbumB',
    source: 'tx',
    quality: '320k',
    ext: 'mp3',
    subPath: '',
    filename: 'old_track.mp3',
    folder: 'music',
  })
  state.remote.set('/lx/user1/music/old_track.mp3', 'audio')
  state.remote.set('/lx/user1/music/old_track.lrc', 'lrc')
  state.rows.push({
    id: 3,
    user: 'user1',
    folder_type: 'music',
    local_path: normalLocal,
    remote_path: '/lx/user1/music/old_track.mp3',
    name: 'old_track.mp3',
    cache_metadata: JSON.stringify({ filename: 'old_track.mp3' }),
    deleted_at: null,
  })
  state.attachments.push(
    { id: 31, backup_file_id: 3, user: 'user1', folder_type: 'music', local_path: coverLocal, remote_path: coverRemote, deleted_at: null },
    { id: 32, backup_file_id: 3, user: 'user1', folder_type: 'music', local_path: normalLrcLocal, remote_path: '/lx/user1/music/old_track.lrc', deleted_at: null },
  )

  const plan2 = await api.planCacheRename({ folder: 'music', applyDirTemplate: true })
  assert.equal(plan2.items[0].attachments.length, 1)
  assert.equal(plan2.items[0].attachments[0].id, 32)

  const res = await api.applyCacheRename({ folder: 'music', applyDirTemplate: true })
  assert.equal(res.renamed, 1)
  assert.ok(fs.existsSync(coverLocal), 'shared cover.jpg must stay in original local directory')
  assert.ok(state.remote.has(coverRemote), 'shared cover.jpg must stay in original remote directory')
  assert.equal(state.attachments.find(a => a.id === 31).remote_path, coverRemote)
  assert.equal(state.attachments.find(a => a.id === 32).remote_path, '/lx/user1/music/ArtistB/AlbumB/ArtistB - Track1.lrc')
})

test('保留 manualSubPath（默认 preserveManualSubPath=true），显式 false 时允许重算目录', async t => {
  const { state, api, indexManager } = await createHarness(t, {
    pattern: 'custom',
    customNamingTemplate: '{singer} - {name}',
    downloadDirTemplate: '{singer}/{album}',
  })

  const musicDir = state.dirs.data.music
  const manualRel = 'MyManual/Favorite/old.mp3'
  const manualLocal = path.join(musicDir, manualRel)
  fs.mkdirSync(path.dirname(manualLocal), { recursive: true })
  fs.writeFileSync(manualLocal, 'audio')

  indexManager.getAll('user1', 'music', 'data').push({
    id: 'tx_400',
    songmid: 'tx_400',
    name: '七里香',
    singer: '周杰伦',
    album: '七里香',
    source: 'tx',
    quality: 'flac',
    ext: 'mp3',
    subPath: 'MyManual/Favorite',
    manualSubPath: true,
    filename: manualRel,
    folder: 'music',
  })

  const planKeep = await api.planCacheRename({ folder: 'music', applyDirTemplate: true, cloud: false })
  assert.equal(planKeep.items[0].oldSubPath, 'MyManual/Favorite')
  assert.equal(planKeep.items[0].newSubPath, 'MyManual/Favorite')
  assert.equal(planKeep.items[0].newFilename, 'MyManual/Favorite/周杰伦 - 七里香.mp3')

  const planOverride = await api.planCacheRename({
    folder: 'music',
    applyDirTemplate: true,
    preserveManualSubPath: false,
    cloud: false,
  })
  assert.equal(planOverride.items[0].newSubPath, '周杰伦/七里香')
  assert.equal(planOverride.items[0].newFilename, '周杰伦/七里香/周杰伦 - 七里香.mp3')
})

test('跳过 cache 中的 readThrough 与 lx-upgrade-* 系统文件，且云端 move 失败时不改动本地与 DB', async t => {
  const { state, api, indexManager } = await createHarness(t, {
    pattern: 'custom',
    customNamingTemplate: '{singer} - {name}',
    downloadDirTemplate: '{singer}/{album}',
  })

  const cacheDir = state.dirs.data.cache
  const musicDir = state.dirs.data.music
  fs.writeFileSync(path.join(cacheDir, 'rt.mp3'), 'rt')
  fs.writeFileSync(path.join(cacheDir, 'lx-upgrade-123.mp3'), 'sys')

  indexManager.getAll('user1', 'cache', 'data').push(
    {
      id: 'rt_1', name: 'RT', singer: 'S', source: 'tx', quality: '128k', ext: 'mp3',
      filename: 'rt.mp3', readThrough: true, folder: 'cache',
    },
    {
      id: 'upg_1', name: 'Upgrade', singer: 'S', source: 'tx', quality: '128k', ext: 'mp3',
      filename: 'lx-upgrade-123.mp3', folder: 'cache',
    },
  )

  const oldLocal = path.join(musicDir, 'fail_song.mp3')
  fs.writeFileSync(oldLocal, 'audio')
  indexManager.getAll('user1', 'music', 'data').push({
    id: 'tx_500', name: '夜的第七章', singer: '周杰伦', album: '依然范特西',
    source: 'tx', quality: '320k', ext: 'mp3', subPath: '', filename: 'fail_song.mp3', folder: 'music',
  })
  const oldRemote = '/lx/user1/music/fail_song.mp3'
  state.remote.set(oldRemote, 'audio')
  state.rows.push({
    id: 5,
    user: 'user1',
    folder_type: 'music',
    local_path: oldLocal,
    remote_path: oldRemote,
    name: 'fail_song.mp3',
    cache_metadata: JSON.stringify({ filename: 'fail_song.mp3', subPath: '' }),
    deleted_at: null,
  })

  const plan = await api.planCacheRename({ applyDirTemplate: true })
  assert.equal(plan.scanned, 1, 'readThrough and lx-upgrade-* must be skipped')

  state.failMoveOnce = true
  const res = await api.applyCacheRename({ folder: 'music', applyDirTemplate: true })
  assert.equal(res.renamed, 0)
  assert.equal(res.failed, 1)
  assert.ok(fs.existsSync(oldLocal), 'local file must remain untouched when cloud move fails')
  assert.equal(state.rows[0].local_path, oldLocal, 'DB row must remain untouched when cloud move fails')
  assert.equal(indexManager.getAll('user1', 'music', 'data')[0].filename, 'fail_song.mp3')
})

test('同步统一数据备份记录（_system / data）：云端 _data/... 同步移动改名并更新 DB 行', async t => {
  const { state, api, indexManager } = await createHarness(t, {
    pattern: 'custom',
    customNamingTemplate: '{singer} - {name}',
    downloadDirTemplate: '{singer}/{album}',
  })

  const musicDir = state.dirs.data.music
  const oldLocal = path.join(musicDir, 'legacy.mp3')
  fs.writeFileSync(oldLocal, 'audio')
  indexManager.getAll('user1', 'music', 'data').push({
    id: 'tx_600',
    songmid: 'tx_600',
    name: '以父之名',
    singer: '周杰伦',
    album: '叶惠美',
    source: 'tx',
    quality: 'flac',
    ext: 'mp3',
    subPath: '',
    filename: 'legacy.mp3',
    folder: 'music',
  })

  const oldDataName = 'music/user1/legacy.mp3'
  const oldDataRemote = `/lx/_data/${oldDataName}`
  state.remote.set(oldDataRemote, 'audio-data')
  state.rows.push({
    id: 60,
    user: '_system',
    folder_type: 'data',
    local_path: oldLocal,
    remote_path: oldDataRemote,
    name: oldDataName,
    cache_metadata: '',
    deleted_at: null,
  })

  const res = await api.applyCacheRename({ folder: 'music', applyDirTemplate: true })
  assert.equal(res.renamed, 1)
  assert.equal(res.failed, 0)
  assert.equal(res.cloudRenamed, 1)
  assert.equal(res.dbUpdated, 1)

  const expectedDataName = 'music/user1/周杰伦/叶惠美/周杰伦 - 以父之名.mp3'
  const expectedDataRemote = `/lx/_data/${expectedDataName}`
  const expectedLocal = path.join(musicDir, '周杰伦/叶惠美/周杰伦 - 以父之名.mp3')
  assert.ok(state.remote.has(expectedDataRemote))
  assert.ok(!state.remote.has(oldDataRemote))
  assert.equal(state.rows[0].local_path, expectedLocal)
  assert.equal(state.rows[0].remote_path, expectedDataRemote)
  assert.equal(state.rows[0].name, expectedDataName)
})
