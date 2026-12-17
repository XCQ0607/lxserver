import nodeTest, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CacheItem } from '../../src/server/music/fileCache'

const test: typeof nodeTest = nodeTest
const suiteRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-naming-template-'))
process.once('exit', () => fs.rmSync(suiteRoot, { recursive: true, force: true }))
;(global as any).lx = { dataPath: suiteRoot, userPath: suiteRoot, config: { users: [], serverCacheLocation: 'data' } }

const {
  CACHE_NAMING_PATTERNS,
  DEFAULT_CUSTOM_NAMING_TEMPLATE,
  MAX_SEGMENT_BYTES,
  READ_THROUGH_STAGING_DIR,
  batchRenameCacheFiles,
  categorizeFiles,
  cleanEmptyParentDirs,
  clearAllCache,
  clearLyricCache,
  createSubDirectory,
  deleteSubDirectory,
  extractTemplateContext,
  getCacheCover,
  getCacheDir,
  getFileName,
  getSubPath,
  getUserCustomNamingTemplate,
  getUserDownloadDirTemplate,
  indexManager,
  invalidateUserCacheLocations,
  renameSubDirectory,
  renderFileNameTemplate,
  renderSubDirTemplate,
  sanitizePathSegment,
  setNamingPattern,
  setUserCacheLocation,
  setUserCustomNamingTemplate,
  setUserDownloadDirTemplate,
  setUserNamingPattern,
  truncateUtf8Bytes,
  validateDirTemplate,
  validateNamingTemplate,
}: typeof import('../../src/server/music/fileCache') = require('../../src/server/music/fileCache')

const { remasterStaging }: typeof import('../../src/server/task/remasterStaging') = require('../../src/server/task/remasterStaging')
const { getUserSpace }: typeof import('../../src/user') = require('../../src/user')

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

  t.after(() => {
    indexManager.discard(username, 'cache', 'data')
    indexManager.discard(username, 'music', 'data')
    invalidateUserCacheLocations()
    fs.rmSync(root, { recursive: true, force: true })
  })

  return { root, username, musicDir, cacheDir }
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

test('template rendering supports {var}, %var%, case transforms, fallbacks, and conditional blocks', () => {
  const ctx = extractTemplateContext({
    name: '晴天',
    singer: '周杰伦',
    albumName: '叶惠美',
    source: 'tx',
    track: 3,
    year: 2003,
    id: '0039MnYb0qxYhV',
  }, 'flac')

  assert.equal(
    renderFileNameTemplate('[{track} - ]{name} - %singer% ({$upper:quality}) ({$lowersource})', ctx),
    '03 - 晴天 - 周杰伦 (FLAC) (tx)',
  )

  const ctxNoAlbum = extractTemplateContext({
    name: '孤勇者',
    singer: '陈奕迅',
    source: 'wy',
    id: '1901371647',
  }, '320k')

  // Conditional block omitted when all variables inside are empty; fallback used when primary is empty
  assert.equal(
    renderFileNameTemplate('[{track} - ]{name} - {albumName|单曲} ({$upperquality})', ctxNoAlbum),
    '孤勇者 - 单曲 (320K)',
  )

  // Subdir empty-segment folding
  assert.equal(renderSubDirTemplate('{singer}/{albumName}', ctx), '周杰伦/叶惠美')
  assert.equal(renderSubDirTemplate('{singer}/{albumName}', ctxNoAlbum), '陈奕迅')

  // Template validation
  assert.equal(validateNamingTemplate('{name} - {singer}').valid, true)
  assert.equal(validateNamingTemplate('{singer}/{name}').valid, false)
  assert.equal(validateDirTemplate('').valid, true)
  assert.equal(validateDirTemplate('{singer}/{albumName}').valid, true)
  assert.equal(validateDirTemplate('../escape').valid, false)
  assert.equal(validateDirTemplate('/abs/path').valid, false)
})

test('path sanitization handles AC/DC, colons, dot segments, Windows reserved names, trailing dots, and UTF-8 truncation', () => {
  assert.equal(sanitizePathSegment('AC/DC'), 'AC_DC')
  assert.equal(sanitizePathSegment('Part 1: Live'), 'Part 1_ Live')
  assert.equal(sanitizePathSegment('..'), '')
  assert.equal(sanitizePathSegment('.'), '')
  assert.equal(sanitizePathSegment('CON'), '_CON')
  assert.equal(sanitizePathSegment('nul'), '_nul')
  assert.equal(sanitizePathSegment('LPT9'), '_LPT9')
  assert.equal(sanitizePathSegment('.hidden.'), 'hidden')
  assert.equal(sanitizePathSegment('Song Title... '), 'Song Title')

  // UTF-8 byte truncation never splits multibyte CJK or emoji surrogate pairs
  const longCjk = '中'.repeat(80) // 240 UTF-8 bytes
  const truncatedCjk = truncateUtf8Bytes(longCjk, 180)
  assert.equal(Buffer.byteLength(truncatedCjk, 'utf8'), 180)
  assert.equal(truncatedCjk.length, 60)

  const emojis = '🎵'.repeat(20) // 80 UTF-8 bytes, 40 UTF-16 code units
  const truncatedEmoji = truncateUtf8Bytes(emojis, 10) // fits 2 emojis = 8 bytes
  assert.equal(truncatedEmoji, '🎵🎵')
  assert.equal(Buffer.byteLength(truncatedEmoji, 'utf8'), 8)

  // Subdir template sanitizes AC/DC as single segment rather than splitting into AC / DC
  const ctxAcDc = extractTemplateContext({ name: 'Back In Black', singer: 'AC/DC', albumName: 'Back:In:Black...' }, 'flac')
  assert.equal(renderSubDirTemplate('{singer}/{albumName}', ctxAcDc), 'AC_DC/Back_In_Black')
})

test('user template settings precedence and getSubPath boundary (music only, never cache)', t => {
  const { root, username } = createFixture(t, {
    'cache.customNamingTemplate': '{singer} - {name}',
    'cache.downloadDirTemplate': '{singer}/{albumName}',
  })

  // Falls back to global config when user settings.json has no overrides
  assert.equal(getUserCustomNamingTemplate(username), '{singer} - {name}')
  assert.equal(getUserDownloadDirTemplate(username), '{singer}/{albumName}')

  const song = { id: 'tx_1', name: '晴天', singer: '周杰伦', albumName: '叶惠美', source: 'tx' }
  // Critical boundary: !isOnlyDownload ALWAYS returns ''
  assert.equal(getSubPath(song, 'flac', false, username), '')
  assert.equal(getSubPath(song, 'flac', true, username), '周杰伦/叶惠美')

  // Explicit '' in user settings.json means flat (must NOT fall back to global downloadDirTemplate)
  const userSettingsDir = getUserSpace(username).dataManage.userDir
  fs.mkdirSync(userSettingsDir, { recursive: true })
  fs.writeFileSync(path.join(userSettingsDir, 'settings.json'), JSON.stringify({
    serverCacheCustomNamingTemplate: '{name} ({$upper:quality})',
    serverDownloadDirTemplate: '',
  }))
  invalidateUserCacheLocations()

  assert.equal(getUserCustomNamingTemplate(username), '{name} ({$upper:quality})')
  assert.equal(getUserDownloadDirTemplate(username), '')
  assert.equal(getSubPath(song, 'flac', true, username), '')

  // Remaster staging passthrough
  const stageUser = remasterStaging.create(username, CACHE_NAMING_PATTERNS.CUSTOM, '{singer}_{name}', '{singer}')
  t.after(() => { try { remasterStaging.release(stageUser) } catch { } })
  assert.equal(getUserCustomNamingTemplate(stageUser), '{singer}_{name}')
  assert.equal(getUserDownloadDirTemplate(stageUser), '{singer}')
  assert.equal(getSubPath(song, 'flac', true, stageUser), '周杰伦')
  assert.equal(getSubPath(song, 'flac', false, stageUser), '')

  // setNamingPattern clears user template caches
  setUserCustomNamingTemplate(username, '{name}')
  setUserDownloadDirTemplate(username, '{albumName}')
  assert.equal(getUserCustomNamingTemplate(username), '{name}')
  assert.equal(getUserDownloadDirTemplate(username), '{albumName}')
  setNamingPattern(CACHE_NAMING_PATTERNS.SIMPLE)
  assert.equal(getUserCustomNamingTemplate(username), '{name} ({$upper:quality})')
  assert.equal(getUserDownloadDirTemplate(username), '')
})

test('same-subPath collision detection and conflict suffix preservation under UTF-8 truncation', t => {
  const { username } = createFixture(t)
  setUserNamingPattern(username, CACHE_NAMING_PATTERNS.CUSTOM)
  setUserCustomNamingTemplate(username, '{name} - {singer}')
  setUserDownloadDirTemplate(username, '{albumName}')

  // Seed existing item in subPath 'AlbumA'
  indexManager.update(username, makeItem({
    id: 'tx_100',
    songmid: 'tx_100',
    name: '同名歌',
    singer: '歌手A',
    album: 'AlbumA',
    quality: 'flac',
    filename: 'AlbumA/同名歌 - 歌手A.flac',
    subPath: 'AlbumA',
  }), 'music')

  // Different subPath ('AlbumB') -> NO collision suffix
  const diffSubName = getFileName(
    { id: 'tx_200', songmid: 'tx_200', name: '同名歌', singer: '歌手A', albumName: 'AlbumB', source: 'tx' },
    'flac',
    true,
    username,
  )
  assert.equal(diffSubName, '同名歌 - 歌手A')

  // Same subPath (case-insensitive 'albuma') -> appends conflict suffix
  const sameSubName = getFileName(
    { id: 'tx_200', songmid: 'tx_200', name: '同名歌', singer: '歌手A', albumName: 'albuma', source: 'tx' },
    'flac',
    true,
    username,
  )
  assert.equal(sameSubName, '同名歌 - 歌手A (tx_200)')

  // Very long CJK title with collision: body is truncated BEFORE appending suffix so suffix is NEVER truncated
  const veryLongTitle = '超长标题测试'.repeat(20) // 360 UTF-8 bytes
  indexManager.update(username, makeItem({
    id: 'tx_long1',
    songmid: 'tx_long1',
    name: veryLongTitle,
    singer: '歌手B',
    album: 'AlbumC',
    quality: 'flac',
    filename: `AlbumC/${renderFileNameTemplate('{name} - {singer}', extractTemplateContext({ name: veryLongTitle, singer: '歌手B' }))}.flac`,
    subPath: 'AlbumC',
  }), 'music')

  const longCollision = getFileName(
    { id: 'tx_long2', songmid: 'tx_long2', name: veryLongTitle, singer: '歌手B', albumName: 'AlbumC', source: 'tx' },
    'flac',
    true,
    username,
  )
  assert.ok(longCollision.endsWith(' (tx_long2)'), `expected suffix preserved, got: ${longCollision}`)
  assert.ok(Buffer.byteLength(longCollision, 'utf8') <= MAX_SEGMENT_BYTES)
})

test('clearAllCache and clearLyricCache clean subdirectories recursively while preserving root and .lx-read-through', t => {
  const { username, musicDir, cacheDir } = createFixture(t)

  // Setup nested music & lyric files + .lx-read-through staging file
  const subMusicDir = path.join(musicDir, '周杰伦', '叶惠美')
  fs.mkdirSync(subMusicDir, { recursive: true })
  const audioFile = path.join(subMusicDir, '晴天.flac')
  const lrcFile = path.join(subMusicDir, '晴天.lrc')
  fs.writeFileSync(audioFile, Buffer.alloc(256, 1))
  fs.writeFileSync(lrcFile, '[00:00.00]晴天')

  const lrcOnlyDir = path.join(musicDir, 'OnlyLyrics')
  fs.mkdirSync(lrcOnlyDir, { recursive: true })
  fs.writeFileSync(path.join(lrcOnlyDir, 'solo.lrc'), '[00:00.00]solo')

  const stagingDir = path.join(cacheDir, READ_THROUGH_STAGING_DIR)
  fs.mkdirSync(stagingDir, { recursive: true })
  const stagingFile = path.join(stagingDir, 'active.part')
  fs.writeFileSync(stagingFile, 'staging-data')

  indexManager.update(username, makeItem({
    filename: '周杰伦/叶惠美/晴天.flac',
    subPath: '周杰伦/叶惠美',
    lyricFilename: '周杰伦/叶惠美/晴天.lrc',
    hasLyric: true,
  }), 'music')

  // clearLyricCache removes all nested .lrc files and removes now-empty OnlyLyrics dir
  const lrcRes = clearLyricCache(username)
  assert.equal(lrcRes.deletedCount, 2)
  assert.equal(fs.existsSync(lrcFile), false)
  assert.equal(fs.existsSync(lrcOnlyDir), false)
  assert.equal(fs.existsSync(audioFile), true)
  assert.equal(fs.existsSync(stagingFile), true)

  // clearAllCache removes remaining nested audio files and empty subdirs, preserving root & .lx-read-through
  const allRes = clearAllCache(username)
  assert.equal(allRes.deletedCount, 1)
  assert.equal(fs.existsSync(audioFile), false)
  assert.equal(fs.existsSync(path.join(musicDir, '周杰伦')), false)
  assert.equal(fs.existsSync(musicDir), true)
  assert.equal(fs.existsSync(stagingDir), true)
  assert.equal(fs.existsSync(stagingFile), true)

  // cleanEmptyParentDirs does not delete .lx-read-through even when empty
  fs.unlinkSync(stagingFile)
  cleanEmptyParentDirs(stagingFile, cacheDir)
  assert.equal(fs.existsSync(stagingDir), true)
})

test('batchRenameCacheFiles supports applyDirTemplate, preserveManualSubPath, system cache skips, orphan lyrics, and case-only rename', async t => {
  const { username, musicDir, cacheDir } = createFixture(t)

  // 1. Music song (auto) with orphan .lrc in old flat root
  const song1Old = path.join(musicDir, 'old-song1.mp3')
  const song1LrcOld = path.join(musicDir, 'old-song1.lrc')
  fs.writeFileSync(song1Old, Buffer.alloc(128, 2))
  fs.writeFileSync(song1LrcOld, '[00:00.00]lyric1')
  indexManager.update(username, makeItem({
    id: 'tx_1',
    songmid: 'tx_1',
    name: '晴天',
    singer: '周杰伦',
    album: '叶惠美',
    quality: '320k',
    filename: 'old-song1.mp3',
    subPath: '',
    ext: 'mp3',
    hasLyric: false,
    lyricFilename: undefined,
  }), 'music')

  // 2. Music song manually categorized via categorizeFiles -> manualSubPath = true
  const song2Old = path.join(musicDir, 'manual-song.mp3')
  fs.writeFileSync(song2Old, Buffer.alloc(128, 3))
  indexManager.update(username, makeItem({
    id: 'tx_2',
    songmid: 'tx_2',
    name: '稻香',
    singer: '周杰伦',
    album: '魔杰座',
    quality: '320k',
    filename: 'manual-song.mp3',
    subPath: '',
    ext: 'mp3',
  }), 'music')
  const catRes = await categorizeFiles(['manual-song.mp3'], 'MyFavorites', username)
  assert.equal(catRes.successCount, 1)
  const catItem = indexManager.getAll(username, 'music').find(i => i.id === 'tx_2')
  assert.equal(catItem?.manualSubPath, true)

  // 3. Music song for Windows case-only rename
  const caseDir = path.join(musicDir, 'ArtistC', 'AlbumC')
  fs.mkdirSync(caseDir, { recursive: true })
  const caseOld = path.join(caseDir, 'hello - artistc.mp3')
  fs.writeFileSync(caseOld, Buffer.alloc(128, 4))
  indexManager.update(username, makeItem({
    id: 'tx_3',
    songmid: 'tx_3',
    name: 'Hello',
    singer: 'ArtistC',
    album: 'AlbumC',
    quality: '320k',
    filename: 'ArtistC/AlbumC/hello - artistc.mp3',
    subPath: 'ArtistC/AlbumC',
    ext: 'mp3',
  }), 'music')

  // 4. Cache system-managed files (must be skipped)
  const rtFile = path.join(cacheDir, 'lx-readthrough-0123456789abcdef0123456789abcdef.flac')
  const upFile = path.join(cacheDir, 'lx-upgrade-0123456789abcdef0123456789abcdef.flac')
  fs.writeFileSync(rtFile, Buffer.alloc(64, 5))
  fs.writeFileSync(upFile, Buffer.alloc(64, 6))
  indexManager.update(username, makeItem({
    id: 'tx_rt',
    songmid: 'tx_rt',
    name: 'RT Song',
    singer: 'RT Singer',
    folder: 'cache',
    filename: path.basename(rtFile),
    ext: 'flac',
    readThrough: true,
  }), 'cache')
  indexManager.update(username, makeItem({
    id: 'tx_up',
    songmid: 'tx_up',
    name: 'UP Song',
    singer: 'UP Singer',
    folder: 'cache',
    filename: path.basename(upFile),
    ext: 'flac',
  }), 'cache')

  setUserNamingPattern(username, CACHE_NAMING_PATTERNS.CUSTOM)
  setUserCustomNamingTemplate(username, '{name} - {singer}')
  setUserDownloadDirTemplate(username, '{singer}/{albumName}')

  const res = await batchRenameCacheFiles(username, { applyDirTemplate: true, preserveManualSubPath: true })
  assert.equal(res.success, true)
  assert.equal(res.failCount, 0)
  assert.equal(res.successCount, 3)
  assert.equal(res.skipCount, 2) // rtFile + upFile skipped
  assert.equal(res.moves.length, 3)

  // Verify song 1 moved to 周杰伦/叶惠美/晴天 - 周杰伦.mp3 along with orphan .lrc
  const item1 = indexManager.getAll(username, 'music').find(i => i.id === 'tx_1')!
  assert.equal(item1.filename, '周杰伦/叶惠美/晴天 - 周杰伦.mp3')
  assert.equal(item1.subPath, '周杰伦/叶惠美')
  assert.equal(item1.lyricFilename, '周杰伦/叶惠美/晴天 - 周杰伦.lrc')
  assert.equal(item1.hasLyric, true)
  assert.equal(fs.existsSync(path.join(musicDir, item1.filename)), true)
  assert.equal(fs.existsSync(path.join(musicDir, item1.lyricFilename!)), true)

  // Verify song 2 preserved manualSubPath 'MyFavorites' while renaming file base
  const item2 = indexManager.getAll(username, 'music').find(i => i.id === 'tx_2')!
  assert.equal(item2.filename, 'MyFavorites/稻香 - 周杰伦.mp3')
  assert.equal(item2.subPath, 'MyFavorites')
  assert.equal(fs.existsSync(path.join(musicDir, item2.filename)), true)

  // Verify song 3 case-only rename updated exact filename on disk
  const item3 = indexManager.getAll(username, 'music').find(i => i.id === 'tx_3')!
  assert.equal(item3.filename, 'ArtistC/AlbumC/Hello - ArtistC.mp3')
  assert.ok(fs.readdirSync(caseDir).includes('Hello - ArtistC.mp3'))

  // Verify cache system files were untouched
  assert.equal(fs.existsSync(rtFile), true)
  assert.equal(fs.existsSync(upFile), true)
})

test('subdirectory operations reject path traversal and normalize cover filenames', async t => {
  const { username, musicDir } = createFixture(t)

  assert.throws(() => createSubDirectory(username, 'music', '../escape'), /Path traversal/)
  assert.throws(() => renameSubDirectory(username, 'music', '../a', 'b'), /Path traversal/)
  assert.throws(() => deleteSubDirectory(username, 'music', '../a', false), /Path traversal/)
  await assert.rejects(() => categorizeFiles(['a.mp3'], '../escape', username), /Path traversal/)

  // getCacheCover normalizes backslashes without throwing
  const sub = path.join(musicDir, 'Sub')
  fs.mkdirSync(sub, { recursive: true })
  fs.writeFileSync(path.join(sub, 'track.mp3'), Buffer.alloc(16, 0))
  const cover = await getCacheCover('Sub\\track.mp3', username)
  assert.equal(cover, null)
})

test('platform display name, year normalization, interval/albumId fields, and fallback validation', () => {
  // NetEase ms timestamp -> 4-digit year, platform name auto-mapped from source
  const ctxWy = extractTemplateContext({
    name: '晴天',
    singer: '周杰伦',
    albumName: '叶惠美',
    albumId: '18905',
    source: 'wy',
    interval: '04:29',
    publishTime: 1059580800000, // 2003-07-31 UTC
    id: 'wy_186016',
  }, 'flac', {
    track: 3,
    disc: 1,
    genre: 'Pop',
    albumArtist: '周杰伦',
  })

  assert.equal(renderSubDirTemplate('{platform}/{year}/{albumName}', ctxWy), '网易云音乐/2003/叶惠美')
  assert.equal(renderFileNameTemplate('[{track} - ]{name} - {sourceName} ({interval}) - {albumId}', ctxWy), '03 - 晴天 - 网易云音乐 (04_29) - 18905')

  // ISO date string -> 4-digit year, custom sourceName overrides platform name while {platform} stays Chinese platform name
  const ctxTx = extractTemplateContext({
    name: '七里香',
    singer: '周杰伦',
    source: 'tx',
    sourceName: '星海音源',
    date: '2004-08-03',
    id: 'tx_004Z8Ihr0JIu5s',
  }, 'flac')
  assert.equal(renderSubDirTemplate('{platform}/{sourceName}/{year}', ctxTx), 'QQ音乐/星海音源/2004')

  // Validation must NOT emit false illegal-char warning for pipe fallback syntax {album|未知专辑}
  const fallbackVal = validateNamingTemplate('{name} - {album|未知专辑}')
  assert.equal(fallbackVal.valid, true)
  assert.equal(fallbackVal.warnings.length, 0)
})

test('user custom naming presets persist to per-user data.json', t => {
  const { username } = createFixture(t)
  const { getNamingPresets, saveNamingPresets, loadUserData }: typeof import('../../src/server/task/syncDownloadTask') = require('../../src/server/task/syncDownloadTask')

  assert.deepEqual(getNamingPresets(username), [])

  const saved = saveNamingPresets(username, [
    { id: 'p1', name: '歌手/年份-专辑', type: 'dir', template: '{singer}/[{year} - ]{albumName|单曲}', createdAt: 1700000000000 },
    { id: 'p2', name: '音轨-歌名', type: 'filename', template: '[{track} - ]{name}', createdAt: 1700000000001 },
  ])
  assert.equal(saved.length, 2)
  assert.equal(getNamingPresets(username).length, 2)
  assert.equal(getNamingPresets(username)[0].name, '歌手/年份-专辑')

  // Verify it is actually stored in data.json under namingPresets
  const rawUserData = loadUserData(username)
  assert.ok(Array.isArray(rawUserData.namingPresets))
  assert.equal(rawUserData.namingPresets.length, 2)
})

test('shared frontend LxNamingTemplate token parser/serializer round-trips cleanly', () => {
  const vm = require('node:vm')
  const scriptPath = path.resolve(__dirname, '../../public/js/naming-template.js')
  const code = fs.readFileSync(scriptPath, 'utf8')
  const sandbox: any = { window: {} }
  vm.runInNewContext(code, sandbox)
  const engine = sandbox.window.LxNamingTemplate
  assert.ok(engine)

  // Directory template round-trip
  const dirTpl = '{platform}/{singer}/[{year} - ]{albumName|单曲}'
  const dirTokens = engine.parseTemplateToTokens(dirTpl, true)
  assert.equal(dirTokens.filter((t: any) => t.type === 'sep').length, 2)
  assert.equal(engine.serializeTokensToTemplate(dirTokens, true), dirTpl)

  // Filename template round-trip with fallback, case transform, and conditional omit
  const fileTpl = '[{track} - ]{name} - {singer}[ ({$upper:quality})]'
  const fileTokens = engine.parseTemplateToTokens(fileTpl, false)
  assert.equal(engine.serializeTokensToTemplate(fileTokens, false), fileTpl)

  // Verify empty & kw_partial preview samples exist in PREVIEW_SAMPLE_MAP
  assert.ok(engine.PREVIEW_SAMPLE_MAP.standard)
  assert.ok(engine.PREVIEW_SAMPLE_MAP.special)
  assert.ok(engine.PREVIEW_SAMPLE_MAP.empty)
  assert.ok(engine.PREVIEW_SAMPLE_MAP.kw_partial)

  // Verify suggestPresetName produces human-readable label
  assert.equal(engine.suggestPresetName('{singer}/{albumName|单曲}', true), '歌手/专辑')
  assert.equal(engine.getFieldPlatformStatus('language', 'tx'), 'all')
  assert.equal(engine.getFieldPlatformStatus('language', 'kg'), 'partial')
})

test('language/company fields, bracket balance validation, and per-platform template overrides', t => {
  const { username } = createFixture(t)
  const { savePlatformTemplates, getPlatformTemplates }: typeof import('../../src/server/task/syncDownloadTask') = require('../../src/server/task/syncDownloadTask')
  const { setUserPlatformTemplates }: typeof import('../../src/server/music/fileCache') = require('../../src/server/music/fileCache')

  // language & company rendering
  const ctx = extractTemplateContext({
    name: '晴天',
    singer: '周杰伦',
    albumName: '叶惠美',
    source: 'tx',
    language: '国语',
    company: '杰威尔音乐',
    year: '2003-07-31',
    track: 3,
  }, 'flac')
  assert.equal(renderSubDirTemplate('{language}/{company}/{year}', ctx), '国语/杰威尔音乐/2003')

  // Bracket/brace balance checks & strict unknown-variable rejection
  assert.equal(validateNamingTemplate('{name - {singer}').valid, false)
  assert.equal(validateNamingTemplate('[{track} - {name}').valid, false)
  assert.equal(validateDirTemplate('{singer/{albumName}').valid, false)
  assert.equal(validateDirTemplate('{singer}/{albumNamkjje|单曲}').valid, false)
  assert.equal(validateNamingTemplate('{name} - {badVar}').valid, false)

  // Default templates
  setUserNamingPattern(username, CACHE_NAMING_PATTERNS.CUSTOM)
  setUserCustomNamingTemplate(username, '{name} - {singer}')
  setUserDownloadDirTemplate(username, '{singer}')

  // Enable per-platform override for 'tx' only (persisted in data.json)
  const saved = savePlatformTemplates(username, {
    tx: {
      enabled: true,
      namingPattern: 'custom',
      customNamingTemplate: '[{track} - ]{name} ({language})',
      downloadDirTemplate: '{platform}/{year}/{albumName}',
    },
    wy: {
      enabled: false,
      downloadDirTemplate: 'should-not-apply',
    },
  })
  setUserPlatformTemplates(username, saved)
  assert.equal(getPlatformTemplates(username).tx.enabled, true)

  const txSong = { id: 'tx_1', name: '晴天', singer: '周杰伦', albumName: '叶惠美', source: 'tx', year: '2003', track: 3, language: '国语' }
  const wySong = { id: 'wy_1', name: '晴天', singer: '周杰伦', albumName: '叶惠美', source: 'wy', year: '2003', track: 3 }

  // TX uses platform override; WY inherits default
  assert.equal(getSubPath(txSong, 'flac', true, username), 'QQ音乐/2003/叶惠美')
  assert.equal(getFileName(txSong, 'flac', true, username), '03 - 晴天 (国语)')
  assert.equal(getSubPath(wySong, 'flac', true, username), '周杰伦')
  assert.equal(getFileName(wySong, 'flac', true, username), '晴天 - 周杰伦')
})

test('batchRenameCacheFiles and planCacheRename support conflictStrategy suffix vs skip', async t => {
  const { username, musicDir } = createFixture(t)
  const { planCacheRename }: typeof import('../../src/server/openlist/openlistRenameSync') = require('../../src/server/openlist/openlistRenameSync')
  const { closeBackupDb }: typeof import('../../src/server/openlist/openlistBackupDb') = require('../../src/server/openlist/openlistBackupDb')
  t.after(() => { try { closeBackupDb() } catch { } })

  setUserNamingPattern(username, CACHE_NAMING_PATTERNS.CUSTOM)
  setUserCustomNamingTemplate(username, '{name} - {singer}')
  setUserDownloadDirTemplate(username, '{singer}/{albumName}')

  const f1 = '我不难过 - 孙燕姿 - flac - 未完成 (kw_95769).flac'
  const f2 = '我不难过 - 孙燕姿 - flac - 未完成 (wy_287398).flac'
  fs.writeFileSync(path.join(musicDir, f1), Buffer.from('kw-audio'))
  fs.writeFileSync(path.join(musicDir, f2), Buffer.from('wy-audio'))
  indexManager.update(username, makeItem({ id: 'kw_95769', songmid: 'kw_95769', name: '我不难过', singer: '孙燕姿', album: '未完成', source: 'kw', quality: 'flac', filename: f1 }), 'music')
  indexManager.update(username, makeItem({ id: 'wy_287398', songmid: 'wy_287398', name: '我不难过', singer: '孙燕姿', album: '未完成', source: 'wy', quality: 'flac', filename: f2 }), 'music')

  // 1. Dry-run with skip: detects 1 conflict group containing 2 songs
  const skipPlan = await planCacheRename({ user: username, cloud: false, applyDirTemplate: true, renameFiles: true, conflictStrategy: 'skip' })
  assert.equal(skipPlan.conflicts, 2)
  assert.equal(skipPlan.conflictGroups?.length, 1)
  assert.equal(skipPlan.conflictGroups?.[0].items.length, 2)

  // 2. Dry-run with suffix: resolves both conflicts cleanly with (ID) suffix
  const suffixPlan = await planCacheRename({ user: username, cloud: false, applyDirTemplate: true, renameFiles: true, conflictStrategy: 'suffix' })
  assert.equal(suffixPlan.conflicts, 0)
  assert.equal(suffixPlan.ready, 2)
  assert.equal(suffixPlan.conflictResolvedCount, 2)
  assert.ok(suffixPlan.items.some(i => i.newFilename === '孙燕姿/未完成/我不难过 - 孙燕姿 (kw_95769).flac'))
  assert.ok(suffixPlan.items.some(i => i.newFilename === '孙燕姿/未完成/我不难过 - 孙燕姿 (wy_287398).flac'))

  // 3. Execute batchRenameCacheFiles with conflictStrategy: 'suffix' -> 2 success, 0 fail, 0 conflict
  const res = await batchRenameCacheFiles(username, { applyDirTemplate: true, renameFiles: true, conflictStrategy: 'suffix' })
  assert.equal(res.successCount, 2)
  assert.equal(res.failCount, 0)
  assert.equal(res.conflictCount, 0)
  try { closeBackupDb() } catch { }
})
