import test, { after, mock } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-subsonic-relocate-'))
const userPath = path.join(root, 'users')
fs.mkdirSync(userPath, { recursive: true })
fs.writeFileSync(path.join(root, 'serverInfo.json'), '{"serverId":"test","version":2}')

const users: Array<{ name: string; enableCustomMusicDir?: boolean; customMusicDir?: string }> = []
const originalLx = global.lx
global.lx = {
  dataPath: root,
  userPath,
  config: {
    serverCacheLocation: 'data',
    users,
  },
} as unknown as typeof global.lx

after(() => {
  global.lx = originalLx
  fs.rmSync(root, { recursive: true, force: true })
})

mock.timers.enable({ apis: ['setTimeout'] })
const { getLocalTracks, relocateLocalTracks } = require('../../src/server/music/subsonicLocal') as typeof import('../../src/server/music/subsonicLocal')
const { readSubsonicData } = require('../../src/server/music/subsonicStore') as typeof import('../../src/server/music/subsonicStore')
const { syncCustomIndex, checkCustomAudioCache, customIndexManager } = require('../../src/server/music/customMusicManager') as typeof import('../../src/server/music/customMusicManager')
const { AutoLinkQueue, itemKey } = require('../../src/server/task/autoLinkQueue') as typeof import('../../src/server/task/autoLinkQueue')
mock.timers.reset()

let userSeq = 0
function createUserWithCustomDir() {
  const username = `relocate_user_${++userSeq}`
  const customDir = path.join(root, `custom_${username}`)
  fs.mkdirSync(customDir, { recursive: true })
  fs.mkdirSync(path.join(userPath, username), { recursive: true })
  users.push({ name: username, enableCustomMusicDir: true, customMusicDir: customDir })
  return { username, customDir }
}

test('relocateLocalTracks preserves local_uuid, deletes old key, and invalidates catalog cache', async () => {
  const { username, customDir } = createUserWithCustomDir()
  const oldRel = '周杰伦/晴天.mp3'
  const newRel = '周杰伦/叶惠美/晴天.mp3'
  const oldAbs = path.join(customDir, '周杰伦', '晴天.mp3')
  const newAbs = path.join(customDir, '周杰伦', '叶惠美', '晴天.mp3')

  fs.mkdirSync(path.dirname(oldAbs), { recursive: true })
  fs.writeFileSync(oldAbs, Buffer.alloc(1024, 1))

  // Initial scan populates subsonic.json localRegistry and warms the 60s catalog cache
  const initialTracks = await getLocalTracks(username, true)
  assert.equal(initialTracks.length, 1)
  const originalId = initialTracks[0].id
  assert.ok(originalId.startsWith('local_'))

  const oldReal = fs.realpathSync(oldAbs)
  assert.ok(readSubsonicData(username).localRegistry?.tracks[oldReal])

  // Move file on disk to a deeper subdirectory and update custom index
  fs.mkdirSync(path.dirname(newAbs), { recursive: true })
  fs.renameSync(oldAbs, newAbs)
  await syncCustomIndex(username)

  // Relocate registry entry
  const movedCount = relocateLocalTracks(username, customDir, [
    { oldFilename: oldRel, newFilename: newRel },
  ])
  assert.equal(movedCount, 1)

  const newReal = fs.realpathSync(newAbs)
  const registryTracks = readSubsonicData(username).localRegistry?.tracks ?? {}
  assert.equal(registryTracks[oldReal], undefined, 'old resolved key should be deleted')
  assert.ok(registryTracks[newReal], 'new resolved key should exist')
  assert.equal(registryTracks[newReal].id, originalId, 'local_uuid should be preserved')
  assert.equal(registryTracks[newReal].filename, newRel)

  // Immediate non-forced getLocalTracks should reflect the new path without waiting 60s
  const refreshedTracks = await getLocalTracks(username, false)
  assert.equal(refreshedTracks.length, 1)
  assert.equal(refreshedTracks[0].id, originalId)
  assert.equal(refreshedTracks[0].filename, newRel)

  // Also verify Windows-style backslash paths work in moves
  const thirdRelPosix = '华语/周杰伦/晴天.mp3'
  const thirdAbs = path.join(customDir, '华语', '周杰伦', '晴天.mp3')
  fs.mkdirSync(path.dirname(thirdAbs), { recursive: true })
  fs.renameSync(newAbs, thirdAbs)
  await syncCustomIndex(username)

  const movedWinCount = relocateLocalTracks(username, customDir, [
    { oldFilename: '周杰伦\\叶惠美\\晴天.mp3', newFilename: '华语\\周杰伦\\晴天.mp3' },
  ])
  assert.equal(movedWinCount, 1)
  const thirdReal = fs.realpathSync(thirdAbs)
  const registryAfterWin = readSubsonicData(username).localRegistry?.tracks ?? {}
  assert.equal(registryAfterWin[newReal], undefined)
  assert.equal(registryAfterWin[thirdReal]?.id, originalId)
  assert.equal(registryAfterWin[thirdReal]?.filename, thirdRelPosix)
})

test('customMusicManager preserves nested lyricFilename, guards basename fallback, and uses query-param URL', async () => {
  const { username, customDir } = createUserWithCustomDir()

  // Seed a root music_index.json with two linked entries: one unique basename, one duplicated across subdirs
  fs.writeFileSync(path.join(customDir, 'music_index.json'), JSON.stringify({
    '晴天.mp3': {
      id: 'tx_qingtian',
      songmid: 'tx_qingtian',
      source: 'tx',
      name: '晴天',
      singer: '周杰伦',
      album: '叶惠美',
      filename: '晴天.mp3',
    },
    '同名歌.mp3': {
      id: 'wy_duplicate',
      songmid: 'wy_duplicate',
      source: 'wy',
      name: '同名歌',
      singer: '歌手甲',
      album: '专辑甲',
      filename: '同名歌.mp3',
    },
  }))

  // Nested file with matching .lrc + unique basename
  const nestedSong = path.join(customDir, '周杰伦', '叶惠美', '晴天.mp3')
  const nestedLrc = path.join(customDir, '周杰伦', '叶惠美', '晴天.lrc')
  fs.mkdirSync(path.dirname(nestedSong), { recursive: true })
  fs.writeFileSync(nestedSong, Buffer.alloc(512, 2))
  fs.writeFileSync(nestedLrc, '[00:01.00]故事的小黄花\n')

  // Two files in different subdirectories sharing the same basename
  const dupA = path.join(customDir, '专辑A', '同名歌.mp3')
  const dupB = path.join(customDir, '专辑B', '同名歌.mp3')
  fs.mkdirSync(path.dirname(dupA), { recursive: true })
  fs.mkdirSync(path.dirname(dupB), { recursive: true })
  fs.writeFileSync(dupA, Buffer.alloc(512, 3))
  fs.writeFileSync(dupB, Buffer.alloc(512, 4))

  await syncCustomIndex(username)
  const index = customIndexManager.load(username)

  const qingtian = index.get('周杰伦/叶惠美/晴天.mp3')
  assert.ok(qingtian, 'nested track should be indexed')
  assert.equal(qingtian.hasLyric, true)
  assert.equal(qingtian.lyricFilename, '周杰伦/叶惠美/晴天.lrc', 'lyricFilename must retain full relative path')
  assert.equal(qingtian.source, 'tx', 'unique basename should allow linkedInfoMap fallback')
  assert.equal(qingtian.songmid, 'tx_qingtian')

  const itemA = index.get('专辑A/同名歌.mp3')
  const itemB = index.get('专辑B/同名歌.mp3')
  assert.ok(itemA && itemB)
  assert.equal(itemA.source, 'custom', 'duplicate basename must NOT borrow root linked info')
  assert.equal(itemB.source, 'custom', 'duplicate basename must NOT borrow root linked info')

  // checkCustomAudioCache should return query-param URL instead of encoded path segment
  const cacheHit = checkCustomAudioCache({
    id: 'tx_qingtian',
    songmid: 'tx_qingtian',
    source: 'tx',
    name: '晴天',
    singer: '周杰伦',
  }, username)
  assert.equal(cacheHit.exists, true)
  assert.equal(
    cacheHit.url,
    `/api/music/custom/file?filename=${encodeURIComponent('周杰伦/叶惠美/晴天.mp3')}&user=${encodeURIComponent(username)}`,
  )
})

test('autoLinkQueue strips subdirectory prefixes when falling back to item.filename', async () => {
  const searchedKeywords: string[] = []
  const item = {
    filename: '周杰伦/叶惠美/01 - 晴天.mp3',
    folder: 'custom',
    name: '未知歌曲',
    singer: '未知歌手',
    interval: '04:29',
  }
  const queue = new AutoLinkQueue(() => root, {
    list: async () => [item],
    identify: async () => [],
    search: async (keyword) => {
      searchedKeywords.push(keyword)
      return []
    },
    link: async () => undefined,
  })

  const state = await queue.start('alice', [itemKey(item)], ['tx'], true, 'data', 1)
  assert.equal(state.total, 1)

  for (let i = 0; i < 50; i++) {
    const current = queue.status('alice')
    if (current.status !== 'running') break
    await new Promise(resolve => setTimeout(resolve, 20))
  }

  assert.deepEqual(searchedKeywords, ['晴天'])
})
