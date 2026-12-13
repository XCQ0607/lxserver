import test, { after, mock } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CacheFolder, CacheItem } from '../../src/server/music/fileCache'

// Exercise the real index, settings and selection code against an isolated NAS
// directory. The unrelated startup temp-file sweep must not run in this fixture.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-playback-index-'))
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
const { checkCache, checkLyricCache, saveLyricCache, removeCacheFile, getCacheDir, indexManager, CACHE_ROOTS } = require('../../src/server/music/fileCache') as typeof import('../../src/server/music/fileCache')
const { selectPlaybackCache } = require('../../src/server/music/playbackCacheSelection') as typeof import('../../src/server/music/playbackCacheSelection')
const { customIndexManager, checkCustomLyricCache, saveCustomLyricCache } = require('../../src/server/music/customMusicManager') as typeof import('../../src/server/music/customMusicManager')
const { lookupLocalLyrics } = require('../../src/server/music/localLyrics') as typeof import('../../src/server/music/localLyrics')
const { hasExactUpgradeCopy } = require('../../src/server/music/cacheUpgrade') as typeof import('../../src/server/music/cacheUpgrade')
const { createLocalChangedChecker } = require('../../src/server/openlist/openlistLocalChange') as typeof import('../../src/server/openlist/openlistLocalChange')
mock.timers.reset()

const song = { id: 'tx_track', source: 'tx', name: 'A Song', singer: 'Singer A & Singer B', interval: '02:35' }
const alt = { ...song, id: 'kw_match', source: 'kw', singer: 'Singer B / Singer A', interval: '02:36' }
const fixtureAudio = 'complete audio fixture'
let counter = 0
function fixture() {
  const owner = 'user' + ++counter
  const put = (folder: CacheFolder, quality: string, filename: string, metadata: Partial<CacheItem> = {}, user = owner) => {
    const directory = getCacheDir(user, folder === 'music')
    const file = path.join(directory, filename)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, fixtureAudio)
    indexManager.update(user, {
      ...song, album: '', size: fixtureAudio.length, mtime: 0, ext: path.extname(filename).slice(1), folder, quality, filename, ...metadata,
    }, folder)
    return file
  }
  const select = (options = {}, user = owner) => selectPlaybackCache({ songs: [song], quality: 'flac', ...options }, user)
  return { owner, put, select }
}

test('one local decision prefers exact profiles, then the best eligible ready copy', async () => {
  const { owner, put, select } = fixture()
  put('cache', '320k', 'fallback.mp3')
  put('music', 'flac24bit', 'hires.flac')
  assert.equal((await select({ exactQuality: true })).exists, false)
  assert.deepEqual(await select(), {
    exists: true, folder: 'cache', filename: 'fallback.mp3', url: `/api/music/cache/file?user=${encodeURIComponent(owner)}&filename=fallback.mp3&folder=cache`,
    quality: '320k', memberIndex: 0,
  })
  assert.equal((await select({ quality: 'hires', exactQuality: true })).exists, true)
  put('cache', 'flac', 'preferred.flac')
  put('music', 'flac', 'Album/owned.flac')
  assert.equal(((await select()) as { filename?: string }).filename, 'Album/owned.flac')
  assert.equal(((await select({ excludeFiles: ['["music","Album/owned.flac"]'] })) as { filename?: string }).filename, 'preferred.flac')
})

test('an exact primary hit uses index keys without scanning and still respects folder, aliases and exclusions', async t => {
  const { owner, put, select } = fixture()
  const preferred = put('music', 'flac24bit', 'owned.flac')
  put('cache', 'hires', 'fallback.flac')
  for (const folder of ['music', 'cache'] as const) {
    t.mock.method(indexManager.getPlaybackIndex(owner, folder).index, 'values', () => {
      assert.fail('a ready exact match must not enumerate the index')
    })
  }
  const exact = { quality: 'hires', exactQuality: true }
  assert.equal(((await select(exact)) as { filename?: string }).filename, 'owned.flac')
  assert.equal(((await select({ ...exact, excludeFiles: ['["music","owned.flac"]'] })) as { filename?: string }).filename, 'fallback.flac')
  fs.unlinkSync(preferred)
  assert.equal(((await select(exact)) as { filename?: string }).filename, 'fallback.flac')
})

test('cross-provider playback verifies the stored edition and honors source lock', async () => {
  const { put, select } = fixture()
  put('cache', 'flac', 'live.flac', { ...alt, id: 'kw_live', name: 'A Song (Live)' })
  put('cache', 'flac', 'different-artist.flac', { ...alt, id: 'kw_cover', singer: 'Singer A' })
  put('music', 'flac', 'different-duration.flac', { ...alt, id: 'kw_remaster', interval: '02:45' })
  assert.equal((await select({ songs: [song, { ...alt, id: 'kw_live' }] })).exists, false)
  put('cache', 'flac', 'matching.flac', alt)
  const member = await select({ songs: [song, alt] })
  assert.equal(member.exists && member.memberIndex, 1)
  const discovered = await select()
  assert.equal(discovered.exists && discovered.collisionSource, 'kw')
  assert.equal((await select({ songs: [song, alt], allowCrossSource: false })).exists, false)
  assert.equal((await select({ songs: [{ ...song, interval: '9'.repeat(40) }] })).exists, false)
  assert.equal((await select({ songs: [{ ...song, interval: '03:00' }] })).exists, false)
  put('music', 'flac', 'ambiguous.flac', { ...alt, id: 'kw_unverified_v2' })
  assert.equal((await select()).exists, false)
})

test('captured files are replayable for their resolved ID, not cross-catalog matches', async () => {
  const { owner, put, select } = fixture()
  put('cache', 'flac', 'captured.flac', { ...alt, readThrough: true, singer: song.singer })
  assert.equal((await select()).exists, false)
  assert.equal((await select({ songs: [song, alt] })).exists, false)
  assert.equal((await select({ songs: [alt] })).exists, true)
  assert.equal(checkCache({ ...song, quality: 'flac', exactQuality: true }, owner).exists, false)
})

test('selection ignores missing, incomplete, encrypted and out-of-scope entries without deleting them', async () => {
  const { owner, put, select } = fixture()
  const nonexistent = put('music', 'flac', 'missing.flac')
  fs.unlinkSync(nonexistent)
  const partial = put('cache', 'flac', 'partial.flac', { size: 1000 })
  put('cache', '320k', 'private.mp3', {}, 'other')
  put('music', '320k', 'encrypted.m4a', { audioContainer: 'encrypted' })
  const linked = put('music', '192k', 'external.mp3')
  const externalFile = path.join(root, 'external.mp3')
  fs.writeFileSync(externalFile, fixtureAudio)
  fs.unlinkSync(linked)
  fs.symlinkSync(externalFile, linked)
  assert.equal((await select()).exists, false)
  assert.ok(fs.statSync(partial).isFile())
  assert.ok(fs.lstatSync(linked).isSymbolicLink())
  assert.ok(indexManager.get(owner, song.id, 'music', 'flac', true))
  put('cache', '192k', 'ready.mp3')
  assert.equal(((await select()) as { filename?: string }).filename, 'ready.mp3')
  assert.equal((await select({}, 'other')).exists, true)
})

test('an empty or malformed lookup does not create account directories', async () => {
  const { owner, select } = fixture()
  assert.equal((await select()).exists, false)
  assert.equal(fs.existsSync(path.join(root, 'cache', owner)), false)
  assert.equal(fs.existsSync(path.join(root, 'music', owner)), false)
  assert.deepEqual(fs.readdirSync(userPath), [])
  await assert.rejects(() => select({ songs: Array(9).fill(song) }), TypeError)
  await assert.rejects(() => select({ songs: [{ ...song, source: '../music' }] }), TypeError)
})

test('file verification yields while filesystem work is pending and still selects the same ready file', async t => {
  const { put, select } = fixture()
  put('music', 'flac', 'ready.flac')
  const originalStat = fs.promises.stat.bind(fs.promises)
  let release!: () => void
  let started!: () => void
  const entered = new Promise<void>(resolve => { started = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  t.mock.method(fs.promises, 'stat', async (...args: Parameters<typeof fs.promises.stat>) => {
    started()
    await gate
    return originalStat(...args)
  })
  let settled = false
  const pending = select({ exactQuality: true }).then(result => { settled = true; return result })
  await entered
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  release()
  assert.equal((await pending as { filename?: string }).filename, 'ready.flac')
})


test('a truncated duration bucket cannot make an ambiguous provider recording look unique', async () => {
  const { put, select } = fixture()
  // Primary-provider rows fill the retained bucket but are skipped during
  // discovery. A second alternate-provider ID is hidden past the truncation.
  put('cache', 'flac', 'eligible.flac', { ...alt, id: 'kw_candidate', interval: '02:36' })
  for (let i = 0; i < 32; i++) {
    put('cache', `custom${i}`, `filler${i}.mp3`, { ...alt, source: 'tx', id: `tx_filler${i}`, interval: '02:36' })
  }
  put('cache', 'flac', 'ambiguous.flac', { ...alt, id: 'kw_hidden', interval: '02:36' })
  assert.equal((await select()).exists, false)
})

test('checkCache, selectPlaybackCache and lyric lookup fall back to secondary cache root (root vs data)', async t => {
  const owner = `dual_root_user_${process.pid}_${++counter}`
  const secondaryMusicDir = getCacheDir(owner, true, CACHE_ROOTS.ROOT, true)
  t.after(() => {
    indexManager.discard(owner, 'music', CACHE_ROOTS.ROOT)
    indexManager.discard(owner, 'cache', CACHE_ROOTS.ROOT)
    fs.rmSync(secondaryMusicDir, { recursive: true, force: true })
  })

  const audioFile = path.join(secondaryMusicDir, 'secondary.mp3')
  const lyricFile = path.join(secondaryMusicDir, 'secondary.lrc')
  fs.writeFileSync(audioFile, fixtureAudio)
  fs.writeFileSync(lyricFile, '\uFEFF[00:01.00]Rap intro line\n')
  indexManager.update(owner, {
    ...song,
    songmid: 'track',
    album: '',
    size: fixtureAudio.length,
    mtime: 0,
    ext: 'mp3',
    folder: 'music',
    quality: '320k',
    filename: 'secondary.mp3',
    hasLyric: true,
    lyricFilename: 'secondary.lrc',
  }, 'music', CACHE_ROOTS.ROOT)

  // Active serverCacheLocation is 'data', yet files in 'root' (/server/music/<user>) must be hit.
  const exactHit = checkCache({ source: 'tx', songmid: 'track', id: 'tx_track', quality: '320k', exactQuality: true }, owner, false)
  assert.equal(exactHit.exists, true)
  assert.equal(exactHit.folder, 'music')
  assert.equal(exactHit.filename, 'secondary.mp3')
  assert.equal(exactHit.path, audioFile)

  const selected = await selectPlaybackCache({ songs: [song], quality: '320k', exactQuality: true }, owner)
  assert.equal(selected.exists, true)
  if (selected.exists) {
    assert.equal(selected.folder, 'music')
    assert.equal(selected.filename, 'secondary.mp3')
  }

  const lrcHit = checkLyricCache({ source: 'tx', songmid: 'track', id: 'tx_track' }, owner)
  assert.equal(lrcHit.exists, true)
  assert.match(lrcHit.content?.lyric || '', /Rap intro line/)

  const byFile = lookupLocalLyrics({ filename: 'secondary.mp3', folder: 'music' }, owner)
  assert.equal(byFile.exists, true)
  assert.match(byFile.content?.lyric || '', /Rap intro line/)
})

test('checkCache, selectPlaybackCache and custom lyric helpers support linked songs in custom music directory', async t => {
  const owner = `custom_dir_user_${++counter}`
  const customDir = path.join(root, `custom_${owner}`)
  fs.mkdirSync(path.join(customDir, 'sub'), { recursive: true })
  const audioRel = 'sub/有何不可.mp3'
  const lyricRel = 'sub/有何不可.lrc'
  const audioFull = path.join(customDir, audioRel)
  const lyricFull = path.join(customDir, lyricRel)
  fs.writeFileSync(audioFull, fixtureAudio)
  fs.writeFileSync(lyricFull, '[00:00.50]许嵩对白版本\n')

  const otherAudioRel = 'other.mp3'
  fs.writeFileSync(path.join(customDir, otherAudioRel), fixtureAudio)

  const prevUsers = global.lx.config.users
  global.lx.config.users = [
    ...(Array.isArray(prevUsers) ? prevUsers : []),
    { name: owner, enableCustomMusicDir: true, customMusicDir: customDir } as any,
  ]
  t.after(() => {
    global.lx.config.users = prevUsers
  })

  // Store unprefixed id (as linkCustomSong does) for tx song, plus same numeric id on a different source (wy).
  customIndexManager.set(owner, audioRel, {
    id: '001abc',
    songmid: '001abc',
    name: '有何不可',
    singer: '许嵩',
    album: '自定义',
    interval: '04:01',
    source: 'tx',
    quality: '320k',
    filename: audioRel,
    folder: 'custom',
    mtime: Date.now(),
    size: fixtureAudio.length,
    ext: 'mp3',
    hasLyric: true,
    lyricFilename: lyricRel,
  })
  customIndexManager.set(owner, otherAudioRel, {
    id: 'wy_001abc',
    songmid: '001abc',
    name: 'Other Song',
    singer: 'Other',
    album: '',
    interval: '03:00',
    source: 'wy',
    quality: '320k',
    filename: otherAudioRel,
    folder: 'custom',
    mtime: Date.now(),
    size: fixtureAudio.length,
    ext: 'mp3',
  })
  customIndexManager.save(owner)

  // 1. checkCache (used by Subsonic handleStream & /api/music/cache/check)
  const hit = checkCache({ source: 'tx', songmid: '001abc', id: 'tx_001abc', quality: '320k', exactQuality: true }, owner, false)
  assert.equal(hit.exists, true)
  assert.equal(hit.folder, 'custom')
  assert.equal(hit.filename, audioRel)
  assert.equal(hit.url, `/api/music/custom/file?filename=${encodeURIComponent(audioRel)}&user=${encodeURIComponent(owner)}`)

  // Exact quality mismatch should not hit
  const miss = checkCache({ source: 'tx', songmid: '001abc', id: 'tx_001abc', quality: 'flac', exactQuality: true }, owner, false)
  assert.equal(miss.exists, false)

  // 2. selectPlaybackCache (used by Web Player /api/music/cache/select)
  const webHit = await selectPlaybackCache({
    songs: [{ id: 'tx_001abc', source: 'tx', name: '有何不可', singer: '许嵩', interval: '04:01' }],
    quality: '320k',
    exactQuality: true,
  }, owner)
  assert.equal(webHit.exists, true)
  if (webHit.exists) {
    assert.equal(webHit.folder, 'custom')
    assert.equal(webHit.filename, audioRel)
    assert.equal(webHit.url, `/api/music/custom/file?filename=${encodeURIComponent(audioRel)}&user=${encodeURIComponent(owner)}`)
  }

  // Exclusion of custom file must be honored
  const excluded = await selectPlaybackCache({
    songs: [{ id: 'tx_001abc', source: 'tx', name: '有何不可', singer: '许嵩', interval: '04:01' }],
    quality: '320k',
    exactQuality: true,
    excludeFiles: [JSON.stringify(['custom', audioRel])],
  }, owner)
  assert.equal(excluded.exists, false)

  // 3. checkCustomLyricCache handles both prefixed & unprefixed IDs under strictIdentity
  const lrcPrefixed = checkCustomLyricCache({ id: 'tx_001abc', songmid: '001abc', source: 'tx', strictIdentity: true }, owner)
  assert.equal(lrcPrefixed.exists, true)
  assert.match(lrcPrefixed.content?.lyric || '', /许嵩对白版本/)

  const lrcUnprefixed = checkCustomLyricCache({ id: '001abc', source: 'tx', strictIdentity: true }, owner)
  assert.equal(lrcUnprefixed.exists, true)

  // 4. saveCustomLyricCache does not cross-match a different platform sharing the same mid
  const saved = saveCustomLyricCache({ source: 'kg', id: '001abc', songmid: '001abc' }, { lyric: '[00:00.00]wrong' }, owner)
  assert.equal(saved, false)
  assert.match(fs.readFileSync(lyricFull, 'utf8'), /许嵩对白版本/)

  // 5. checkCache with includeCustom: false skips custom dir (prevents downloadAndCacheImpl short-circuiting)
  const noCustomHit = checkCache({ source: 'tx', songmid: '001abc', id: 'tx_001abc', quality: '320k', exactQuality: true, includeCustom: false }, owner, false)
  assert.equal(noCustomHit.exists, false)

  // 6. cacheUpgrade.hasExactUpgradeCopy detects linked custom dir copy
  assert.equal(hasExactUpgradeCopy({ source: 'tx', songmid: '001abc', id: 'tx_001abc' }, '320k', owner), true)
  assert.equal(hasExactUpgradeCopy({ source: 'tx', songmid: '001abc', id: 'tx_001abc' }, 'flac', owner), false)
})

test('saveLyricCache, removeCacheFile, cacheUpgrade and openlistLocalChange handle secondary root and ENOENT safely', async t => {
  const owner = `secondary_ops_user_${process.pid}_${++counter}`
  const secondaryMusicDir = getCacheDir(owner, true, CACHE_ROOTS.ROOT, true)
  t.after(() => {
    indexManager.discard(owner, 'music', CACHE_ROOTS.ROOT)
    indexManager.discard(owner, 'cache', CACHE_ROOTS.ROOT)
    fs.rmSync(secondaryMusicDir, { recursive: true, force: true })
  })

  const audioFile = path.join(secondaryMusicDir, 'sec-upgrade.flac')
  fs.writeFileSync(audioFile, fixtureAudio)
  indexManager.update(owner, {
    ...song,
    songmid: 'track',
    album: '',
    size: fixtureAudio.length,
    mtime: 0,
    ext: 'flac',
    folder: 'music',
    quality: 'flac',
    filename: 'sec-upgrade.flac',
  }, 'music', CACHE_ROOTS.ROOT)

  // hasExactUpgradeCopy finds secondary-root file
  assert.equal(hasExactUpgradeCopy(song, 'flac', owner), true)

  // saveLyricCache writes .lrc alongside secondary-root audio and updates secondary-root index
  const saved = saveLyricCache({ ...song, quality: 'flac' }, { lyric: '[00:01.00]Secondary root lyric' }, owner, true)
  assert.equal(saved, true)
  assert.equal(fs.existsSync(path.join(secondaryMusicDir, 'sec-upgrade.lrc')), true)
  const updated = indexManager.get(owner, 'tx_track', 'music', 'flac', true, CACHE_ROOTS.ROOT, false)
  assert.equal(updated?.hasLyric, true)

  // removeCacheFile removes audio, .lrc and index entry from secondary root
  const removed = removeCacheFile('sec-upgrade.flac', owner, 'music')
  assert.equal(removed.deleted, true)
  assert.equal(fs.existsSync(audioFile), false)
  assert.equal(fs.existsSync(path.join(secondaryMusicDir, 'sec-upgrade.lrc')), false)

  // openlistLocalChange catches ENOENT race instead of crashing sync loop
  const detector = createLocalChangedChecker({
    exists: () => true,
    stat: () => { const err: any = new Error('gone'); err.code = 'ENOENT'; throw err },
    hash: () => '',
  })
  assert.equal(detector.changed({ local_path: '/tmp/vanished.mp3', size: 10, local_mtime: 1, local_hash: 'abc' }), false)
})
