import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-sync-reorg-'))
const dataPath = path.join(tmpRoot, 'data')
const userPath = path.join(tmpRoot, 'users')
const customDir = path.join(tmpRoot, 'custom-music')
fs.mkdirSync(dataPath, { recursive: true })
fs.mkdirSync(userPath, { recursive: true })
fs.mkdirSync(customDir, { recursive: true })
fs.writeFileSync(path.join(dataPath, 'serverInfo.json'), JSON.stringify({ serverId: 'test', version: 2 }))

;(globalThis as any).lx = {
  dataPath,
  userPath,
  config: {
    users: [{ name: 'testuser', enableCustomMusicDir: true, customMusicDir: customDir }],
    maxSnapshotNum: 5,
    'list.addMusicLocationType': 'top',
    'user.enableCustomMusicDir': true,
    'cache.downloadDirTemplate': '{platform}/{singer}/{albumName|单曲}',
  },
}

test('reorganizeSyncDownloadFiles resolves playlist folder names from userSpace.listManage and reorganizes custom dir', async () => {
  const { getUserSpace, getUserDirname } = await import('../../src/user')
  const { saveSyncDownloadData, reorganizeSyncDownloadFiles } = await import('../../src/server/task/syncDownloadTask')

  const userDir = path.join(userPath, getUserDirname('testuser'))
  fs.mkdirSync(userDir, { recursive: true })
  fs.writeFileSync(
    path.join(userDir, 'settings.json'),
    JSON.stringify({
      customMusicDir: customDir,
      serverCacheLocation: 'custom',
      serverCacheNamingPattern: 'custom',
      serverCacheCustomNamingTemplate: '{name} - {singer}',
      serverDownloadDirTemplate: '{platform}/{singer}/{albumName|单曲}',
    }),
  )

  const userSpace = getUserSpace('testuser')
  await userSpace.listManage.listDataManage.listDataOverwrite({
    defaultList: [],
    loveList: [],
    userList: [
      {
        id: 'wy_playlist_1',
        name: 'China系列电音-徐梦圆',
        source: 'wy',
        sourceListId: '123',
        list: [],
      },
    ],
  })

  saveSyncDownloadData('testuser', {
    enabled: true,
    playlists: {
      wy_playlist_1: {
        enabled: true,
        lastSyncTime: Date.now(),
        failedSongs: [],
      },
    },
    preferredQuality: '320k',
    storageLocation: 'custom',
    lastCustomMusicDir: customDir,
    applyDirTemplate: true,
  })

  const playlistDir = path.join(customDir, 'China系列电音-徐梦圆')
  fs.mkdirSync(playlistDir, { recursive: true })
  fs.writeFileSync(path.join(playlistDir, 'CHINA-韵 - 徐梦圆 - 320k - CHINA-韵.mp3'), 'dummy-mp3')
  fs.writeFileSync(path.join(playlistDir, 'CHINA-韵 - 徐梦圆 - 320k - CHINA-韵.lrc'), '[00:00.00]test')

  const indexData = {
    'China系列电音-徐梦圆/CHINA-韵 - 徐梦圆 - 320k - CHINA-韵.mp3': {
      id: 'wy_1479211467',
      songmid: 'wy_1479211467',
      name: 'CHINA-韵',
      singer: '徐梦圆',
      album: 'CHINA-韵',
      quality: '320k',
      filename: 'China系列电音-徐梦圆/CHINA-韵 - 徐梦圆 - 320k - CHINA-韵.mp3',
      folder: 'custom',
      subPath: 'China系列电音-徐梦圆',
      source: 'wy',
      ext: 'mp3',
      hasLyric: true,
      lyricFilename: 'China系列电音-徐梦圆/CHINA-韵 - 徐梦圆 - 320k - CHINA-韵.lrc',
    },
  }
  fs.writeFileSync(path.join(customDir, 'custom_index.json'), JSON.stringify(indexData))

  // 1) 应用子目录模板整理
  const applyRes = await reorganizeSyncDownloadFiles('testuser', true)
  assert.equal(applyRes.moved, 1, JSON.stringify(applyRes))
  assert.equal(applyRes.failed, 0)

  const expectedRel = 'China系列电音-徐梦圆/网易云音乐/徐梦圆/CHINA-韵/CHINA-韵 - 徐梦圆 - 320k - CHINA-韵.mp3'
  const expectedLrcRel = 'China系列电音-徐梦圆/网易云音乐/徐梦圆/CHINA-韵/CHINA-韵 - 徐梦圆 - 320k - CHINA-韵.lrc'
  assert.equal(fs.existsSync(path.join(customDir, expectedRel)), true)
  assert.equal(fs.existsSync(path.join(customDir, expectedLrcRel)), true)
  assert.equal(fs.existsSync(path.join(playlistDir, 'CHINA-韵 - 徐梦圆 - 320k - CHINA-韵.mp3')), false)

  const savedAfterApply = JSON.parse(fs.readFileSync(path.join(customDir, 'custom_index.json'), 'utf8'))
  assert.ok(savedAfterApply[expectedRel])
  assert.equal(savedAfterApply[expectedRel].subPath, 'China系列电音-徐梦圆/网易云音乐/徐梦圆/CHINA-韵')
  assert.equal(savedAfterApply[expectedRel].lyricFilename, expectedLrcRel)

  // 2) 关闭开关恢复平铺
  const flatRes = await reorganizeSyncDownloadFiles('testuser', false)
  assert.equal(flatRes.moved, 1)
  assert.equal(flatRes.failed, 0)
  assert.equal(fs.existsSync(path.join(playlistDir, 'CHINA-韵 - 徐梦圆 - 320k - CHINA-韵.mp3')), true)
  assert.equal(fs.existsSync(path.join(playlistDir, 'CHINA-韵 - 徐梦圆 - 320k - CHINA-韵.lrc')), true)
  assert.equal(fs.existsSync(path.join(customDir, 'China系列电音-徐梦圆/网易云音乐')), false)

  // 3) 开启 renameFiles 按命名模板重命名文件（即使平铺也生效）
  const renameRes = await reorganizeSyncDownloadFiles('testuser', false, { renameFiles: true })
  assert.equal(renameRes.moved, 1)
  assert.equal(renameRes.failed, 0)
  assert.equal(fs.existsSync(path.join(playlistDir, 'CHINA-韵 - 徐梦圆.mp3')), true)
  assert.equal(fs.existsSync(path.join(playlistDir, 'CHINA-韵 - 徐梦圆.lrc')), true)
})
