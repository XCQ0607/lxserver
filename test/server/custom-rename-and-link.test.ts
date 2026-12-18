import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-custom-fix-'))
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

const SAMPLE_DIR = 'D:\\A\\IDM\\Music'

;(globalThis as any).lx = {
  dataPath,
  userPath,
  config: {
    users: [{ name: 'testuser', enableCustomMusicDir: true, allowWriteCustomMusicDir: true, allowOperateCustomMusicDir: true, customMusicDir: customDir }],
    maxSnapshotNum: 5,
    'user.enableCustomMusicDir': true,
    serverCacheLocation: 'data',
  },
}

test('Issue #598: linkCustomSong renames audio + lrc and updates custom_index.json when renameFile is true', async (t) => {
  const sampleSrc = path.join(SAMPLE_DIR, 'Uh Uh Uh - 马思唯 - 320k.mp3')
  if (!fs.existsSync(sampleSrc)) {
    t.skip(`Sample audio not found: ${sampleSrc}`)
    return
  }

  const customMusicManager = await import('../../src/server/music/customMusicManager')
  const fileCache = await import('../../src/server/music/fileCache')
  const { setUserNamingPattern } = fileCache

  setUserNamingPattern('testuser', 'simple')

  const subDir = path.join(customDir, 'TestAlbum')
  fs.mkdirSync(subDir, { recursive: true })
  const oldRel = 'TestAlbum/old_unknown_track.mp3'
  const oldPath = path.join(customDir, oldRel)
  const oldLrcPath = path.join(customDir, 'TestAlbum/old_unknown_track.lrc')
  fs.copyFileSync(sampleSrc, oldPath)
  fs.writeFileSync(oldLrcPath, '[00:00.00]Uh Uh Uh\n', 'utf8')

  await customMusicManager.syncCustomIndex('testuser')

  const result = await customMusicManager.linkCustomSong(
    oldRel,
    {
      id: 'wy_1456789',
      songmid: '1456789',
      name: 'Uh Uh Uh',
      singer: '马思唯',
      albumName: '黑马王子',
      source: 'wy',
      interval: '03:30',
    },
    'testuser',
    { renameFile: true, writeTags: true, writeCover: true, writeLyric: true },
  )

  assert.equal(result.success, true)
  const expectedRel = 'TestAlbum/Uh Uh Uh - 马思唯 - 320k - 黑马王子.mp3'
  assert.equal(result.filename, expectedRel)
  assert.equal(fs.existsSync(oldPath), false, 'old audio file should be renamed')
  assert.equal(fs.existsSync(oldLrcPath), false, 'old lrc file should be renamed')
  assert.equal(fs.existsSync(path.join(customDir, expectedRel)), true, 'new audio file should exist')
  assert.equal(fs.existsSync(path.join(customDir, 'TestAlbum/Uh Uh Uh - 马思唯 - 320k - 黑马王子.lrc')), true, 'new lrc file should exist')

  const idx = customMusicManager.customIndexManager.load('testuser')
  assert.equal(idx.get(oldRel), undefined, 'old key should be removed from custom_index.json')
  const updated = idx.get(expectedRel)
  assert.ok(updated, 'new key should exist in custom_index.json')
  assert.equal(updated!.source, 'wy')
  assert.equal(updated!.lyricFilename, 'TestAlbum/Uh Uh Uh - 马思唯 - 320k - 黑马王子.lrc')
})

test('Issue #599: batchRenameCacheFiles reconciles custom_index.json and preserves linked platform identity', async (t) => {
  const sampleSrc = path.join(SAMPLE_DIR, '夏日尽头的我们 - 命运结构、诗岸 - flac - 夏日尽头的我们.mp3')
  if (!fs.existsSync(sampleSrc)) {
    t.skip(`Sample audio not found: ${sampleSrc}`)
    return
  }

  const fileCache = await import('../../src/server/music/fileCache')
  const customMusicManager = await import('../../src/server/music/customMusicManager')

  const sharedUser = 'shareduser'
  const sharedDir = fileCache.getCacheDir(sharedUser, true, fileCache.CACHE_ROOTS.DATA)
  ;(globalThis as any).lx.config.users.push({
    name: sharedUser,
    enableCustomMusicDir: true,
    allowWriteCustomMusicDir: true,
    allowOperateCustomMusicDir: true,
    customMusicDir: sharedDir,
  })
  fileCache.setUserCacheLocation(sharedUser, fileCache.CACHE_ROOTS.DATA)
  fileCache.setUserNamingPattern(sharedUser, 'simple')

  const oldRel = 'old_track_name.mp3'
  const oldLrcRel = 'old_track_name.lrc'
  const oldPath = path.join(sharedDir, oldRel)
  const oldLrcPath = path.join(sharedDir, oldLrcRel)
  fs.copyFileSync(sampleSrc, oldPath)
  fs.writeFileSync(oldLrcPath, '[00:00.00]夏日尽头的我们\n', 'utf8')
  const stat = fs.statSync(oldPath)

  // Seed both music_index.json and custom_index.json with linked platform identity
  fileCache.indexManager.update(sharedUser, {
    id: 'wy_889900',
    songmid: 'wy_889900',
    name: '夏日尽头的我们',
    singer: '命运结构、诗岸',
    album: '夏日尽头的我们',
    source: 'wy',
    quality: '320k',
    filename: oldRel,
    subPath: '',
    folder: 'music',
    mtime: stat.mtimeMs,
    size: stat.size,
    lyricFilename: oldLrcRel,
    hasCover: false,
    hasLyric: true,
    ext: 'mp3',
  }, 'music', fileCache.CACHE_ROOTS.DATA)

  customMusicManager.customIndexManager.set(sharedUser, oldRel, {
    id: 'wy_889900',
    songmid: '889900',
    name: '夏日尽头的我们',
    singer: '命运结构、诗岸',
    album: '夏日尽头的我们',
    source: 'wy',
    quality: '320k',
    filename: oldRel,
    subPath: '',
    folder: 'custom',
    mtime: stat.mtimeMs,
    size: stat.size,
    lyricFilename: oldLrcRel,
    hasCover: false,
    hasLyric: true,
    ext: 'mp3',
  })
  customMusicManager.customIndexManager.save(sharedUser)

  // Run batch rename ("整理已有歌曲")
  const batchRes = await fileCache.batchRenameCacheFiles(sharedUser, {
    renameFiles: true,
    applyDirTemplate: false,
    conflictStrategy: 'skip',
  })
  assert.equal(batchRes.success, true)
  assert.ok(batchRes.successCount >= 1)

  const newRel = '夏日尽头的我们 - 命运结构、诗岸 - 320k - 夏日尽头的我们.mp3'
  const newLrcRel = '夏日尽头的我们 - 命运结构、诗岸 - 320k - 夏日尽头的我们.lrc'
  assert.equal(fs.existsSync(path.join(sharedDir, newRel)), true)

  // Verify custom_index.json was synchronously reconciled via fileMutationBus
  const customIdx = customMusicManager.customIndexManager.load(sharedUser)
  assert.equal(customIdx.get(oldRel), undefined, 'old key should be removed from custom_index.json')
  const migrated = customIdx.get(newRel)
  assert.ok(migrated, 'new key should exist in custom_index.json after organize')
  assert.equal(migrated!.source, 'wy', 'linked platform source must be preserved')
  assert.equal(migrated!.id, 'wy_889900')
  assert.equal(migrated!.lyricFilename, newLrcRel)

  // Subsequent scanCustomIndex must also preserve platform identity
  await customMusicManager.syncCustomIndex(sharedUser)
  const afterScan = customMusicManager.customIndexManager.load(sharedUser).get(newRel)
  assert.ok(afterScan)
  assert.equal(afterScan!.source, 'wy')
})

test('Issue #599 edge case: reconcileCustomIndexOnMove handles parent customDir, subdir move, legacy key, and filename-only events', async () => {
  const fileCache = await import('../../src/server/music/fileCache')
  const customMusicManager = await import('../../src/server/music/customMusicManager')

  const parentUser = 'parentcustomuser'
  const childUser = 'childmusicuser'
  const childDir = fileCache.getCacheDir(childUser, true, fileCache.CACHE_ROOTS.DATA)
  const parentCustomDir = path.dirname(childDir) // parent directory containing childUser/

  ;(globalThis as any).lx.config.users.push({
    name: parentUser,
    enableCustomMusicDir: true,
    allowWriteCustomMusicDir: true,
    allowOperateCustomMusicDir: true,
    customMusicDir: parentCustomDir,
  })

  const oldSubFile = path.join(childDir, 'raw_song.mp3')
  const newSubDir = path.join(childDir, '周杰伦', '叶惠美')
  fs.mkdirSync(newSubDir, { recursive: true })
  const newSubFile = path.join(newSubDir, '晴天.mp3')
  const newSubLrc = path.join(newSubDir, '晴天.lrc')
  fs.writeFileSync(newSubFile, Buffer.from('moved-audio-bytes'))
  fs.writeFileSync(newSubLrc, '[00:00.00]晴天\n', 'utf8')

  const oldCustomRel = `${childUser}/raw_song.mp3`
  const newCustomRel = `${childUser}/周杰伦/叶惠美/晴天.mp3`
  const newCustomLrcRel = `${childUser}/周杰伦/叶惠美/晴天.lrc`

  // Seed legacy key (key !== filename) in parent user's custom_index.json
  customMusicManager.customIndexManager.set(parentUser, 'tx_777_320k', {
    id: 'tx_777',
    songmid: '777',
    name: '晴天',
    singer: '周杰伦',
    album: '叶惠美',
    source: 'tx',
    quality: '320k',
    filename: oldCustomRel,
    subPath: childUser,
    folder: 'custom',
    mtime: 1000,
    size: 10,
    hasCover: false,
    hasLyric: false,
    ext: 'mp3',
  })
  customMusicManager.customIndexManager.save(parentUser)

  // Emit filename-only mutation event (no oldLocalPath/newLocalPath)
  const migrated = customMusicManager.reconcileCustomIndexOnMove({
    kind: 'moved',
    username: childUser,
    folder: 'music',
    dir: childDir,
    source: 'categorizeFiles',
    items: [{
      oldFilename: 'raw_song.mp3',
      newFilename: '周杰伦/叶惠美/晴天.mp3',
      oldSubPath: '',
      newSubPath: '周杰伦/叶惠美',
    }],
  })

  assert.equal(migrated, 1)
  const idx = customMusicManager.customIndexManager.load(parentUser)
  assert.equal(idx.get('tx_777_320k'), undefined, 'legacy key should be removed')
  const entry = idx.get(newCustomRel)
  assert.ok(entry, 'entry should be migrated to new custom relative path')
  assert.equal(entry!.source, 'tx')
  assert.equal(entry!.id, 'tx_777')
  assert.equal(entry!.subPath, `${childUser}/周杰伦/叶惠美`)
  assert.equal(entry!.hasLyric, true)
  assert.equal(entry!.lyricFilename, newCustomLrcRel)
  assert.equal(entry!.size, fs.statSync(newSubFile).size)
})

test.after(() => {
  process.chdir(origCwd)
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch { }
})
