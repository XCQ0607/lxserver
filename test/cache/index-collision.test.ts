import nodeTest, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CacheItem } from '../../src/server/music/fileCache'

const test: typeof nodeTest = nodeTest
const suiteRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-index-collision-'))
process.once('exit', () => fs.rmSync(suiteRoot, { recursive: true, force: true }))
;(global as any).lx = { dataPath: suiteRoot, userPath: suiteRoot, config: { users: [], serverCacheLocation: 'data' } }

const {
  categorizeFiles,
  deleteSubDirectory,
  getCacheDir,
  indexManager,
  linkLocalFile,
  setUserCacheLocation,
  syncCacheIndex,
}: typeof import('../../src/server/music/fileCache') = require('../../src/server/music/fileCache')

const {
  syncCustomIndex,
}: typeof import('../../src/server/music/customMusicManager') = require('../../src/server/music/customMusicManager')

function framedMp3(bitrate = 320, seconds = 2) {
  const index = ({ 128: 9, 192: 11, 256: 13, 320: 14 } as Record<number, number>)[bitrate] ?? 14
  const frameLength = Math.floor(144_000 * bitrate / 44_100)
  const audio = Buffer.alloc(frameLength * Math.round(seconds * 44_100 / 1152))
  for (let i = 0; i < audio.length; i += frameLength) audio.set([0xff, 0xfb, index << 4, 0], i)
  return audio
}

function fixture(t: TestContext, userOverrides: Record<string, any> = {}) {
  const root = fs.mkdtempSync(path.join(suiteRoot, 'user-'))
  const username = path.basename(root)
  ;(global as any).lx = {
    dataPath: root,
    userPath: root,
    config: { users: [{ name: username, disabled: false, ...userOverrides }], serverCacheLocation: 'data' },
  }
  setUserCacheLocation(username, 'data')
  const musicDir = getCacheDir(username, true)
  t.after(() => {
    indexManager.discard(username, 'cache', 'data')
    indexManager.discard(username, 'music', 'data')
    fs.rmSync(root, { recursive: true, force: true })
  })
  return { root, username, musicDir }
}

function makeItem(overrides: Partial<CacheItem>): CacheItem {
  return {
    id: 'tx_song1',
    songmid: 'tx_song1',
    name: '心甘情愿',
    singer: '光良',
    album: '十光年',
    albumId: '',
    img: '',
    interval: '04:59',
    source: 'tx',
    quality: '320k',
    filename: '光良/十光年/心甘情愿.mp3',
    folder: 'music',
    subPath: '光良/十光年',
    mtime: Date.now(),
    size: 1024,
    ext: 'mp3',
    hasCover: false,
    hasLyric: false,
    ...overrides,
  }
}

test('Issue #577: linking a second subfolder file to the same (songId, quality) preserves both entries across syncCacheIndex', async t => {
  const { username, musicDir } = fixture(t)
  const audio = framedMp3(320, 2)

  const dir1 = path.join(musicDir, '光良', '十光年')
  const dir2 = path.join(musicDir, '光良', '2002光芒')
  fs.mkdirSync(dir1, { recursive: true })
  fs.mkdirSync(dir2, { recursive: true })

  const file1 = '光良/十光年/心甘情愿 - 光良.mp3'
  const file2 = '光良/2002光芒/09 心甘情愿.mp3'
  fs.writeFileSync(path.join(musicDir, file1), audio)
  fs.writeFileSync(path.join(musicDir, file2), audio)

  // File 1 is already indexed and linked to tx_001 (320k)
  indexManager.update(username, makeItem({
    id: 'tx_001',
    songmid: 'tx_001',
    album: '十光年',
    quality: '320k',
    filename: file1,
    subPath: '光良/十光年',
    size: audio.length,
  }), 'music')

  // Sync picks up file2 as unlinked local file
  await syncCacheIndex(username, ['music'])
  assert.equal(indexManager.getAll(username, 'music').length, 2)

  // Manually link file2 to the exact same online song (tx_001, 320k)
  const linkRes = await linkLocalFile(file2, {
    source: 'tx',
    songmid: '001',
    id: 'tx_001',
    name: '心甘情愿',
    singer: '光良',
    albumName: '光芒',
    interval: '04:59',
  }, username, 'music')
  assert.equal(linkRes.success, true)

  const afterLink = indexManager.getAll(username, 'music')
  assert.equal(afterLink.length, 2, 'both subfolder copies must remain in index immediately after link')
  assert.ok(afterLink.some(i => i.filename === file1), 'existing 十光年 copy must not be overwritten')
  assert.ok(afterLink.some(i => i.filename === linkRes.filename), 'newly linked 2002光芒 copy must exist')

  // Re-scanning disk must also preserve both entries without overwriting
  await syncCacheIndex(username, ['music'])
  const afterSync = indexManager.getAll(username, 'music')
  assert.equal(afterSync.length, 2, 'both copies must survive syncCacheIndex')
  assert.ok(afterSync.some(i => i.filename === file1))
  assert.ok(afterSync.some(i => i.filename === linkRes.filename))
})

test('syncCacheIndex preserves unlinked local files with identical basenames in different subfolders', async t => {
  const { username, musicDir } = fixture(t)
  const audio = framedMp3(320, 2)
  fs.mkdirSync(path.join(musicDir, '专辑A'), { recursive: true })
  fs.mkdirSync(path.join(musicDir, '专辑B'), { recursive: true })
  fs.writeFileSync(path.join(musicDir, '专辑A', '同名歌曲.mp3'), audio)
  fs.writeFileSync(path.join(musicDir, '专辑B', '同名歌曲.mp3'), audio)

  await syncCacheIndex(username, ['music'])
  const items = indexManager.getAll(username, 'music')
  assert.equal(items.length, 2)
  assert.deepEqual(items.map(i => i.filename).sort(), ['专辑A/同名歌曲.mp3', '专辑B/同名歌曲.mp3'])
})

test('CacheIndexManager.remove with exact quality does not bulk-delete other qualities on miss', t => {
  const { username } = fixture(t)
  indexManager.update(username, makeItem({ id: 'tx_q', quality: '320k', filename: 'a.mp3' }), 'music')
  indexManager.update(username, makeItem({ id: 'tx_q', quality: '128k', filename: 'b.mp3' }), 'music')

  // Removing a non-existent quality must return false and leave existing qualities untouched
  const removed = indexManager.remove(username, 'tx_q', 'music', 'flac')
  assert.equal(removed, false)
  assert.equal(indexManager.getAll(username, 'music').length, 2)
})

test('CacheIndexManager.removeByFilename deletes only the target copy and get() still finds the remaining sibling', t => {
  const { username } = fixture(t)
  indexManager.update(username, makeItem({ id: 'tx_dup', quality: '320k', filename: 'A/song.mp3', subPath: 'A' }), 'music')
  indexManager.update(username, makeItem({ id: 'tx_dup', quality: '320k', filename: 'B/song.mp3', subPath: 'B' }), 'music')
  assert.equal(indexManager.getAll(username, 'music').length, 2)

  // Remove the primary key entry (A/song.mp3)
  assert.equal(indexManager.removeByFilename(username, 'A/song.mp3', 'music'), true)
  const remaining = indexManager.getAll(username, 'music')
  assert.equal(remaining.length, 1)
  assert.equal(remaining[0].filename, 'B/song.mp3')

  // Exact get() should still find the disambiguated sibling B/song.mp3
  assert.equal(indexManager.get(username, 'tx_dup', 'music', '320k', true)?.filename, 'B/song.mp3')
})

test('categorizeFiles and deleteSubDirectory(deleteSongs=false) skip conflicting targets instead of overwriting physical files', async t => {
  const { username, musicDir } = fixture(t)
  fs.mkdirSync(path.join(musicDir, 'target'), { recursive: true })

  // Existing file in target/ and root
  fs.writeFileSync(path.join(musicDir, 'target', 'dup.mp3'), Buffer.from('TARGET_ORIGINAL'))
  fs.writeFileSync(path.join(musicDir, 'dup.mp3'), Buffer.from('ROOT_ORIGINAL'))

  indexManager.update(username, makeItem({ id: 'tx_1', quality: '320k', filename: 'target/dup.mp3', subPath: 'target' }), 'music')
  indexManager.update(username, makeItem({ id: 'tx_2', quality: '320k', filename: 'dup.mp3', subPath: '' }), 'music')

  // Moving dup.mp3 into target/ must skip without overwriting target/dup.mp3
  const catRes = await categorizeFiles(['dup.mp3'], 'target', username)
  assert.equal(catRes.failCount, 1)
  assert.equal(fs.readFileSync(path.join(musicDir, 'target', 'dup.mp3'), 'utf-8'), 'TARGET_ORIGINAL')
  assert.equal(fs.readFileSync(path.join(musicDir, 'dup.mp3'), 'utf-8'), 'ROOT_ORIGINAL')

  // Deleting target/ with deleteSongs=false must skip moving target/dup.mp3 onto root dup.mp3 and keep target/ alive
  const delRes = deleteSubDirectory(username, 'music', 'target', false)
  assert.equal(delRes.success, true)
  assert.equal(fs.readFileSync(path.join(musicDir, 'dup.mp3'), 'utf-8'), 'ROOT_ORIGINAL')
  assert.equal(fs.readFileSync(path.join(musicDir, 'target', 'dup.mp3'), 'utf-8'), 'TARGET_ORIGINAL')
})

test('customMusicManager scanCustomIndex does not borrow root-level linked metadata by basename across subfolders', async t => {
  const customDir = fs.mkdtempSync(path.join(suiteRoot, 'custom-dir-'))
  t.after(() => fs.rmSync(customDir, { recursive: true, force: true }))
  const { username } = fixture(t, { enableCustomMusicDir: true, customMusicDir: customDir })
  fs.mkdirSync(path.join(customDir, 'OtherAlbum'), { recursive: true })

  const audio = framedMp3(320, 2)
  fs.writeFileSync(path.join(customDir, '心甘情愿.mp3'), audio)
  fs.writeFileSync(path.join(customDir, 'OtherAlbum', '心甘情愿.mp3'), audio)

  // Seed a music_index.json inside customDir linking ONLY the root file
  fs.writeFileSync(path.join(customDir, 'music_index.json'), JSON.stringify({
    'tx_root_320k': {
      id: 'tx_root',
      songmid: 'tx_root',
      source: 'tx',
      name: '心甘情愿',
      singer: '光良',
      album: '十光年',
      filename: '心甘情愿.mp3',
      quality: '320k',
    },
  }))

  const items = await syncCustomIndex(username)
  const rootItem = items.find(i => i.filename === '心甘情愿.mp3')
  const subItem = items.find(i => i.filename === 'OtherAlbum/心甘情愿.mp3')

  assert.equal(rootItem?.id, 'tx_root')
  assert.equal(rootItem?.source, 'tx')
  assert.notEqual(subItem?.id, 'tx_root', 'subfolder file must not inherit root song id by basename')
  assert.equal(subItem?.source, 'custom')
})
