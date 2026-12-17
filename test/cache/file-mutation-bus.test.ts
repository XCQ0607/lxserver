import nodeTest, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CacheItem } from '../../src/server/music/fileCache'
import type { FileMutationEvent } from '../../src/server/music/fileMutationBus'

const test: typeof nodeTest = nodeTest
const suiteRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-file-mutation-bus-'))
process.once('exit', () => fs.rmSync(suiteRoot, { recursive: true, force: true }))
;(global as any).lx = { dataPath: suiteRoot, userPath: suiteRoot, config: { users: [], serverCacheLocation: 'data' } }

const {
  CACHE_NAMING_PATTERNS,
  batchRenameCacheFiles,
  categorizeFiles,
  checkCache,
  clearAllCache,
  deleteSubDirectory,
  getCacheCover,
  getCacheDir,
  getCoverCacheDir,
  getSubPath,
  indexManager,
  invalidateUserCacheLocations,
  migrateCoverCacheOnRename,
  removeCacheFile,
  renameSubDirectory,
  setUserCacheLocation,
  setUserDownloadDirTemplate,
  setUserNamingPattern,
  switchFolder,
}: typeof import('../../src/server/music/fileCache') = require('../../src/server/music/fileCache')

const {
  onFileMutation,
  clearFileMutationListeners,
}: typeof import('../../src/server/music/fileMutationBus') = require('../../src/server/music/fileMutationBus')

const JPEG_HEADER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])

function createFixture(t: TestContext, configOverrides: Record<string, any> = {}) {
  const root = fs.mkdtempSync(path.join(suiteRoot, 'user-'))
  const username = path.basename(root)
  ;(global as any).lx = {
    dataPath: root,
    userPath: root,
    config: {
      users: [{ name: username, disabled: false }],
      serverCacheLocation: 'data',
      ...configOverrides,
    },
  }
  invalidateUserCacheLocations()
  setUserCacheLocation(username, 'data')
  const musicDir = getCacheDir(username, true)
  const cacheDir = getCacheDir(username, false)

  const events: FileMutationEvent[] = []
  const unsubscribe = onFileMutation(event => {
    events.push(event)
  })

  t.after(() => {
    unsubscribe()
    clearFileMutationListeners()
    indexManager.discard(username, 'cache', 'data')
    indexManager.discard(username, 'music', 'data')
    invalidateUserCacheLocations()
    fs.rmSync(root, { recursive: true, force: true })
  })

  return { root, username, musicDir, cacheDir, events }
}

function makeItem(overrides: Partial<CacheItem> = {}): CacheItem {
  return {
    id: 'tx_song1',
    songmid: 'tx_song1',
    name: '晴天',
    singer: '周杰伦',
    album: '叶惠美',
    albumId: '',
    img: '',
    interval: '04:29',
    source: 'tx',
    quality: 'flac',
    filename: '晴天 - 周杰伦.flac',
    folder: 'music',
    subPath: '',
    mtime: Date.now(),
    size: 1024,
    ext: 'flac',
    hasCover: false,
    hasLyric: false,
    ...overrides,
  }
}

test('switchFolder supports music -> cache flattening with collision suffix, orphan lrc, cover cleanup, and cache -> music dir template', async t => {
  const { username, musicDir, cacheDir, events } = createFixture(t)
  setUserDownloadDirTemplate(username, '{singer}/{album}')

  // 1. music -> cache with subPath, manualSubPath, orphan .lrc, and existing filename collision in cache root
  const subFileRel = '周杰伦/叶惠美/晴天.flac'
  const subFilePath = path.join(musicDir, subFileRel)
  const subLrcPath = path.join(musicDir, '周杰伦/叶惠美/晴天.lrc')
  fs.mkdirSync(path.dirname(subFilePath), { recursive: true })
  fs.writeFileSync(subFilePath, 'audio-from-music')
  fs.writeFileSync(subLrcPath, '[00:00.00]晴天歌词')

  // Pre-create colliding file in cache root
  const collidingPath = path.join(cacheDir, '晴天.flac')
  fs.writeFileSync(collidingPath, 'existing-cache-audio')

  // Seed cover cache for subFileRel
  const crypto = require('node:crypto')
  const oldStats = fs.statSync(subFilePath)
  const oldHash = crypto.createHash('md5').update(`${subFileRel}:${oldStats.size}:${oldStats.mtimeMs}`).digest('hex')
  const coverDir = getCoverCacheDir(username)
  fs.writeFileSync(path.join(coverDir, `${oldHash}.bin`), JPEG_HEADER)
  fs.writeFileSync(path.join(coverDir, `${oldHash}.mime`), 'image/jpeg')

  indexManager.update(username, makeItem({
    id: 'tx_flat_1',
    songmid: 'tx_flat_1',
    filename: subFileRel,
    subPath: '周杰伦/叶惠美',
    manualSubPath: true,
    folder: 'music',
    hasLyric: false,
    lyricFilename: undefined,
  }), 'music')

  const resToCache = await switchFolder([subFileRel], username)
  assert.equal(resToCache.successCount, 1)
  assert.equal(resToCache.failCount, 0)

  const expectedCacheName = '晴天 (tx_flat_1).flac'
  const expectedCacheLrc = '晴天 (tx_flat_1).lrc'
  assert.ok(fs.existsSync(path.join(cacheDir, expectedCacheName)), 'audio flattened into cache root with (id) suffix')
  assert.ok(fs.existsSync(path.join(cacheDir, expectedCacheLrc)), 'orphan .lrc flattened into cache root')
  assert.ok(!fs.existsSync(subFilePath), 'old music file removed')
  assert.ok(!fs.existsSync(path.join(musicDir, '周杰伦')), 'empty parent dirs cleaned up')
  assert.ok(!fs.existsSync(path.join(coverDir, `${oldHash}.bin`)), 'old cover_cache hash cleaned after migration')

  const movedToCacheItem = indexManager.getAll(username, 'cache').find(i => i.id === 'tx_flat_1')!
  assert.ok(movedToCacheItem)
  assert.equal(movedToCacheItem.filename, expectedCacheName)
  assert.equal(movedToCacheItem.subPath, '')
  assert.equal(movedToCacheItem.manualSubPath, false)
  assert.equal(movedToCacheItem.lyricFilename, expectedCacheLrc)
  assert.equal(movedToCacheItem.hasLyric, true)

  const musicToCacheEvt = events.find(e => e.source === 'switchFolder' && e.folder === 'music' && e.targetFolder === 'cache')
  assert.ok(musicToCacheEvt, 'switchFolder music->cache emitted mutation event')
  assert.equal(musicToCacheEvt.kind, 'moved')
  assert.ok(musicToCacheEvt.items.some(i => i.oldFilename === subFileRel && i.newFilename === expectedCacheName && !i.isLyric))
  assert.ok(musicToCacheEvt.items.some(i => i.oldFilename === '周杰伦/叶惠美/晴天.lrc' && i.newFilename === expectedCacheLrc && i.isLyric === true))

  // 2. cache -> music applies user's downloadDirTemplate
  events.length = 0
  const cacheSongName = '稻香.flac'
  const cacheLrcName = '稻香.lrc'
  fs.writeFileSync(path.join(cacheDir, cacheSongName), 'audio-from-cache')
  fs.writeFileSync(path.join(cacheDir, cacheLrcName), '[00:00.00]稻香歌词')
  indexManager.update(username, makeItem({
    id: 'tx_promote_2',
    songmid: 'tx_promote_2',
    name: '稻香',
    singer: '周杰伦',
    album: '魔杰座',
    filename: cacheSongName,
    lyricFilename: cacheLrcName,
    hasLyric: true,
    subPath: '',
    folder: 'cache',
  }), 'cache')

  const resToMusic = await switchFolder([cacheSongName], username)
  assert.equal(resToMusic.successCount, 1)
  assert.equal(resToMusic.failCount, 0)

  const expectedMusicRel = '周杰伦/魔杰座/稻香 - 周杰伦 - flac - 魔杰座.flac'
  const expectedMusicLrcRel = '周杰伦/魔杰座/稻香 - 周杰伦 - flac - 魔杰座.lrc'
  assert.ok(fs.existsSync(path.join(musicDir, expectedMusicRel)), 'audio moved into templated music subdir')
  assert.ok(fs.existsSync(path.join(musicDir, expectedMusicLrcRel)), 'lyric moved into templated music subdir')
  assert.ok(!fs.existsSync(path.join(cacheDir, cacheSongName)))

  const promotedItem = indexManager.getAll(username, 'music').find(i => i.id === 'tx_promote_2')!
  assert.ok(promotedItem)
  assert.equal(promotedItem.filename, expectedMusicRel)
  assert.equal(promotedItem.subPath, '周杰伦/魔杰座')
  assert.equal(promotedItem.lyricFilename, expectedMusicLrcRel)

  const cacheToMusicEvt = events.find(e => e.source === 'switchFolder' && e.folder === 'cache' && e.targetFolder === 'music')
  assert.ok(cacheToMusicEvt, 'switchFolder cache->music emitted mutation event')
  assert.equal(cacheToMusicEvt.kind, 'moved')
  assert.ok(cacheToMusicEvt.items.some(i => i.oldFilename === cacheSongName && i.newFilename === expectedMusicRel && !i.isLyric))
  assert.ok(cacheToMusicEvt.items.some(i => i.oldFilename === cacheLrcName && i.newFilename === expectedMusicLrcRel && i.isLyric === true))
})

test('deleteSubDirectory(false) rescues orphan .lrc, clears manualSubPath, avoids fake lyricFilename, and emits moved event', t => {
  const { username, musicDir, events } = createFixture(t)

  const subDir = path.join(musicDir, '收藏夹')
  fs.mkdirSync(subDir, { recursive: true })
  const audio1 = path.join(subDir, '七里香.flac')
  const orphanLrc1 = path.join(subDir, '七里香.lrc')
  const extraOrphanLrc = path.join(subDir, '未索引歌词.lrc')
  const audio2 = path.join(subDir, '夜曲.mp3')
  fs.writeFileSync(audio1, 'audio-1')
  fs.writeFileSync(orphanLrc1, '[00:00.00]七里香')
  fs.writeFileSync(extraOrphanLrc, '[00:00.00]孤儿')
  fs.writeFileSync(audio2, 'audio-2')

  indexManager.update(username, makeItem({
    id: 'tx_d1',
    songmid: 'tx_d1',
    name: '七里香',
    filename: '收藏夹/七里香.flac',
    subPath: '收藏夹',
    manualSubPath: true,
    hasLyric: false,
    lyricFilename: undefined,
  }), 'music')

  // Song 2 has a stale lyricFilename pointing to a non-existent .lrc
  indexManager.update(username, makeItem({
    id: 'tx_d2',
    songmid: 'tx_d2',
    name: '夜曲',
    filename: '收藏夹/夜曲.mp3',
    subPath: '收藏夹',
    manualSubPath: true,
    hasLyric: true,
    lyricFilename: '收藏夹/夜曲.lrc',
    ext: 'mp3',
  }), 'music')

  const res = deleteSubDirectory(username, 'music', '收藏夹', false)
  assert.equal(res.success, true)
  assert.equal(res.action, 'moved_to_root')
  assert.equal(res.affectedCount, 2)

  assert.ok(fs.existsSync(path.join(musicDir, '七里香.flac')))
  assert.ok(fs.existsSync(path.join(musicDir, '七里香.lrc')), 'sibling orphan .lrc rescued to root')
  assert.ok(fs.existsSync(path.join(musicDir, '未索引歌词.lrc')), 'unindexed orphan .lrc rescued before rmSync')
  assert.ok(fs.existsSync(path.join(musicDir, '夜曲.mp3')))
  assert.ok(!fs.existsSync(subDir), 'subdirectory removed after rescue')

  const item1 = indexManager.getAll(username, 'music').find(i => i.id === 'tx_d1')!
  const item2 = indexManager.getAll(username, 'music').find(i => i.id === 'tx_d2')!
  assert.equal(item1.manualSubPath, false)
  assert.equal(item1.subPath, '')
  assert.equal(item1.lyricFilename, '七里香.lrc')
  assert.equal(item2.manualSubPath, false)
  assert.equal(item2.subPath, '')
  assert.equal(item2.lyricFilename, undefined, 'missing .lrc must not produce a fake lyricFilename')
  assert.equal(item2.hasLyric, false)

  const evt = events.find(e => e.source === 'deleteSubDirectory' && e.kind === 'moved')
  assert.ok(evt)
  assert.ok(evt.items.some(i => i.oldFilename === '收藏夹/七里香.flac' && i.newFilename === '七里香.flac'))
  assert.ok(evt.items.some(i => i.oldFilename === '收藏夹/未索引歌词.lrc' && i.newFilename === '未索引歌词.lrc' && i.isLyric === true))
})

test('getSubPath renders {bitrate}, {sampleRate}, {bitDepth}, and {ext} from inspection', t => {
  const { username } = createFixture(t)
  const songInfo = { name: '青花瓷', singer: '周杰伦', albumName: '我很忙', source: 'tx' }
  const subPath = getSubPath(
    songInfo,
    'flac24bit',
    true,
    username,
    '{singer}/{ext}/{bitrate}_{sampleRate}_{bitDepth}',
    {
      bitrate: 1411,
      sampleRate: 96000,
      bitDepth: 24,
      extension: '.flac',
      audioContainer: 'flac',
    },
  )
  assert.equal(subPath, '周杰伦/flac/1411_96000_24')
})

test('categorizeFiles, renameSubDirectory, batchRenameCacheFiles, and removeCacheFile emit standardized FileMutationEvents', async t => {
  const { username, musicDir, events } = createFixture(t)
  setUserNamingPattern(username, CACHE_NAMING_PATTERNS.SINGER_NAME)
  setUserDownloadDirTemplate(username, '{singer}')

  // Seed audio + orphan .lrc in music root
  const initialAudio = path.join(musicDir, 'orig.flac')
  const initialLrc = path.join(musicDir, 'orig.lrc')
  fs.writeFileSync(initialAudio, 'audio-data-test')
  fs.writeFileSync(initialLrc, '[00:00.00]test')
  indexManager.update(username, makeItem({
    id: 'tx_bus_1',
    songmid: 'tx_bus_1',
    name: '晴天',
    singer: '周杰伦',
    filename: 'orig.flac',
    subPath: '',
    hasLyric: true,
    lyricFilename: 'orig.lrc',
  }), 'music')

  // Verify checkCache emits reverse-proxy-safe query URL
  const cacheHit = checkCache({ id: 'tx_bus_1', name: '晴天', singer: '周杰伦', source: 'tx', quality: 'flac' }, username)
  assert.equal(cacheHit.exists, true)
  assert.equal(cacheHit.filename, 'orig.flac')
  assert.equal(
    cacheHit.url,
    `/api/music/cache/file?user=${encodeURIComponent(username)}&filename=${encodeURIComponent('orig.flac')}&folder=music`,
  )

  // 1. categorizeFiles
  events.length = 0
  const catRes = await categorizeFiles(['orig.flac'], '歌单A', username)
  assert.equal(catRes.successCount, 1)
  const catEvt = events.find(e => e.source === 'categorizeFiles')
  assert.ok(catEvt)
  assert.equal(catEvt.kind, 'moved')
  assert.equal(catEvt.folder, 'music')
  assert.ok(catEvt.items.some(i => i.oldFilename === 'orig.flac' && i.newFilename === '歌单A/orig.flac' && !i.isLyric))
  assert.ok(catEvt.items.some(i => i.oldFilename === 'orig.lrc' && i.newFilename === '歌单A/orig.lrc' && i.isLyric === true))

  // 2. renameSubDirectory
  events.length = 0
  const renDirRes = renameSubDirectory(username, 'music', '歌单A', '歌单B')
  assert.equal(renDirRes.success, true)
  const renDirEvt = events.find(e => e.source === 'renameSubDirectory')
  assert.ok(renDirEvt)
  assert.equal(renDirEvt.kind, 'moved')
  assert.ok(renDirEvt.items.some(i => i.oldFilename === '歌单A/orig.flac' && i.newFilename === '歌单B/orig.flac' && !i.isLyric))
  assert.ok(renDirEvt.items.some(i => i.oldFilename === '歌单A/orig.lrc' && i.newFilename === '歌单B/orig.lrc' && i.isLyric === true))

  // 3. batchRenameCacheFiles
  events.length = 0
  const batchRes = await batchRenameCacheFiles(username, { applyDirTemplate: true, preserveManualSubPath: false })
  assert.equal(batchRes.success, true)
  assert.equal(batchRes.successCount, 1)
  const batchEvt = events.find(e => e.source === 'batchRenameCacheFiles')
  assert.ok(batchEvt)
  assert.equal(batchEvt.kind, 'moved')
  assert.equal(batchEvt.folder, 'music')
  assert.ok(batchEvt.items.some(i => i.oldFilename === '歌单B/orig.flac' && i.newFilename === '周杰伦/周杰伦 - 晴天.flac' && !i.isLyric))
  assert.ok(batchEvt.items.some(i => i.oldFilename === '歌单B/orig.lrc' && i.newFilename === '周杰伦/周杰伦 - 晴天.lrc' && i.isLyric === true))

  // 4. removeCacheFile
  events.length = 0
  const remRes = removeCacheFile('周杰伦/周杰伦 - 晴天.flac', username, 'music')
  assert.equal(remRes.deleted, true)
  const remEvt = events.find(e => e.source === 'removeCacheFile')
  assert.ok(remEvt)
  assert.equal(remEvt.kind, 'deleted')
  assert.equal(remEvt.folder, 'music')
  assert.ok(remEvt.items.some(i => i.oldFilename === '周杰伦/周杰伦 - 晴天.flac' && !i.isLyric))
  assert.ok(remEvt.items.some(i => i.oldFilename === '周杰伦/周杰伦 - 晴天.lrc' && i.isLyric === true))
})

test('getCacheCover respects preferredFolder when same filename exists in both cache and music', async t => {
  const { username, musicDir, cacheDir } = createFixture(t)
  const crypto = require('node:crypto')
  const name = 'same.flac'
  const cachePath = path.join(cacheDir, name)
  const musicPath = path.join(musicDir, name)
  fs.writeFileSync(cachePath, 'c')
  fs.writeFileSync(musicPath, 'mm-music-longer')

  const cacheStats = fs.statSync(cachePath)
  const musicStats = fs.statSync(musicPath)
  const coverDir = getCoverCacheDir(username)

  const cacheCover = Buffer.concat([JPEG_HEADER, Buffer.from('CACHE')])
  const musicCover = Buffer.concat([JPEG_HEADER, Buffer.from('MUSIC')])
  const cacheHash = crypto.createHash('md5').update(`${name}:${cacheStats.size}:${cacheStats.mtimeMs}`).digest('hex')
  const musicHash = crypto.createHash('md5').update(`${name}:${musicStats.size}:${musicStats.mtimeMs}`).digest('hex')

  fs.writeFileSync(path.join(coverDir, `${cacheHash}.bin`), cacheCover)
  fs.writeFileSync(path.join(coverDir, `${cacheHash}.mime`), 'image/jpeg')
  fs.writeFileSync(path.join(coverDir, `${musicHash}.bin`), musicCover)
  fs.writeFileSync(path.join(coverDir, `${musicHash}.mime`), 'image/jpeg')

  const fromCache = await getCacheCover(name, username, 'cache')
  const fromMusic = await getCacheCover(name, username, 'music')
  assert.ok(fromCache?.data.equals(cacheCover))
  assert.ok(fromMusic?.data.equals(musicCover))

  // Verify clearAllCache cleans cover_cache too
  clearAllCache(username)
  assert.ok(!fs.existsSync(path.join(coverDir, `${cacheHash}.bin`)))
  assert.ok(!fs.existsSync(path.join(coverDir, `${musicHash}.bin`)))
})
