import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-sync-link-'))
const dataPath = path.join(tmpRoot, 'data')
const userPath = path.join(tmpRoot, 'users')
const customDir = path.join(tmpRoot, 'custom-music')
const cwdRoot = path.join(tmpRoot, 'cwd')
fs.mkdirSync(dataPath, { recursive: true })
fs.mkdirSync(userPath, { recursive: true })
fs.mkdirSync(customDir, { recursive: true })
fs.mkdirSync(cwdRoot, { recursive: true })
fs.writeFileSync(path.join(dataPath, 'serverInfo.json'), JSON.stringify({ serverId: 'test', version: 2 }))

const origCwd = process.cwd()
process.chdir(cwdRoot)

;(globalThis as any).lx = {
  dataPath,
  userPath,
  config: {
    users: [{ name: 'linkuser', enableCustomMusicDir: true, customMusicDir: customDir }],
    maxSnapshotNum: 5,
    'user.enableCustomMusicDir': true,
    serverCacheLocation: 'root',
  },
}

test('customTargetDir download copies cached music + lrc into customDir and returns contained path', async () => {
  const fileCache = await import('../../src/server/music/fileCache')
  const { CACHE_ROOTS, indexManager, downloadAndCache, getCacheDir, setUserCacheLocation } = fileCache

  setUserCacheLocation('linkuser', CACHE_ROOTS.ROOT)
  const rootMusicDir = getCacheDir('linkuser', true, CACHE_ROOTS.ROOT)
  const existingRel = 'SingerA - SongA.mp3'
  const existingPath = path.join(rootMusicDir, existingRel)
  const existingLrc = path.join(rootMusicDir, 'SingerA - SongA.lrc')
  fs.writeFileSync(existingPath, Buffer.from('ID3dummy-audio-payload'))
  fs.writeFileSync(existingLrc, '[00:00.00]Hello Lyric\n', 'utf8')

  indexManager.update('linkuser', {
    id: 'wy_12345',
    songmid: 'wy_12345',
    name: 'SongA',
    singer: 'SingerA',
    album: 'AlbumA',
    source: 'wy',
    quality: '320k',
    filename: existingRel,
    subPath: '',
    folder: 'music',
    mtime: Date.now(),
    size: 22,
    lyricFilename: 'SingerA - SongA.lrc',
    hasCover: false,
    hasLyric: true,
    ext: 'mp3',
  }, 'music', CACHE_ROOTS.ROOT)

  const playlistDir = path.join(customDir, 'MyPlaylist')
  fs.mkdirSync(playlistDir, { recursive: true })
  let completed: { filename: string; subPath: string; lyricFilename?: string; fullPath: string } | null = null

  await downloadAndCache(
    { id: 'wy_12345', songmid: 'wy_12345', name: 'SongA', singer: 'SingerA', source: 'wy', albumName: 'AlbumA' },
    'http://127.0.0.1:9/never-called.mp3',
    '320k',
    'linkuser',
    undefined,
    true,
    true,
    false,
    {
      customTargetDir: playlistDir,
      subPathOverride: '',
      onComplete: (info) => { completed = info },
    }
  )

  assert.ok(completed, 'onComplete should be invoked')
  const relToCustom = path.relative(customDir, completed!.fullPath).replace(/\\/g, '/')
  assert.ok(!relToCustom.startsWith('..') && !path.isAbsolute(relToCustom), `path should stay inside customDir, got: ${relToCustom}`)
  assert.equal(fs.existsSync(completed!.fullPath), true, 'audio file should be copied into customDir')
  const expectedLrc = completed!.fullPath.replace(/\.[^.]+$/, '.lrc')
  assert.equal(fs.existsSync(expectedLrc), true, 'lyric file should be copied alongside audio in customDir')
})

test('syncCacheIndex borrows linked platform metadata from secondary root when current root index is missing', async () => {
  const fileCache = await import('../../src/server/music/fileCache')
  const { CACHE_ROOTS, indexManager, getCacheDir, setUserCacheLocation, syncCacheIndex } = fileCache

  // Record exists in ROOT index, while physical file is in DATA without DATA index entry
  setUserCacheLocation('linkuser', CACHE_ROOTS.ROOT)
  indexManager.update('linkuser', {
    id: 'tx_998877',
    songmid: 'tx_998877',
    name: '晴天',
    singer: '周杰伦',
    album: '叶惠美',
    source: 'tx',
    quality: '320k',
    filename: 'SyncList/周杰伦 - 晴天.mp3',
    subPath: 'SyncList',
    folder: 'music',
    mtime: Date.now(),
    size: 20,
    hasCover: false,
    hasLyric: false,
    ext: 'mp3',
  }, 'music', CACHE_ROOTS.ROOT)

  setUserCacheLocation('linkuser', CACHE_ROOTS.DATA)
  const dataMusicDir = getCacheDir('linkuser', true, CACHE_ROOTS.DATA)
  const targetDir = path.join(dataMusicDir, 'SyncList')
  fs.mkdirSync(targetDir, { recursive: true })
  fs.writeFileSync(path.join(targetDir, '周杰伦 - 晴天.mp3'), Buffer.from('dummy-mp3-data'))

  await syncCacheIndex('linkuser', ['music'])

  const items = indexManager.getAll('linkuser', 'music', CACHE_ROOTS.DATA)
  const synced = items.find(i => i.filename === 'SyncList/周杰伦 - 晴天.mp3')
  assert.ok(synced, 'scanned file should be indexed')
  assert.equal(synced!.source, 'tx', 'source should be borrowed from secondary root instead of falling back to local')
  assert.equal(synced!.id, 'tx_998877')
  assert.equal(synced!.name, '晴天')
  assert.equal(synced!.singer, '周杰伦')
})

test.after(() => {
  process.chdir(origCwd)
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch { }
})
