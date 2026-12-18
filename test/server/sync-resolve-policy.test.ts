import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-sync-policy-'))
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
    users: [{ name: 'policyuser', enableCustomMusicDir: true, allowWriteCustomMusicDir: true, customMusicDir: customDir }],
    maxSnapshotNum: 5,
    'user.enableCustomMusicDir': true,
    serverCacheLocation: 'data',
  },
}

test('retrySingleFailedSong overrides strict policy to auto fallback and removes song from failedSongs', async () => {
  const { getUserSpace } = await import('../../src/user')
  const fileCache = await import('../../src/server/music/fileCache')
  const { setSongResolver, getSyncDownloadData, saveSyncDownloadData, retrySingleFailedSong } = await import('../../src/server/task/syncDownloadTask')

  const sampleSrc = 'D:\\A\\IDM\\Music\\Uh Uh Uh - 马思唯 - 320k.mp3'
  const payload = fs.existsSync(sampleSrc) ? fs.readFileSync(sampleSrc) : Buffer.from('ID3dummy-audio-data')

  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': String(payload.length) })
    res.end(payload)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as any).port

  try {
    const userSpace = getUserSpace('policyuser')
    await userSpace.listManage.listDataManage.listDataOverwrite({
      defaultList: [],
      loveList: [],
      userList: [
        {
          id: 'pl-policy-1',
          name: 'PolicyList',
          source: 'wy',
          list: [
            { id: 'wy_111', songmid: '111', name: 'TestTrack', singer: 'TestArtist', source: 'wy', albumName: 'TestAlbum' },
          ],
        } as any,
      ],
    })

    const syncData = getSyncDownloadData('policyuser')
    syncData.enabled = true
    syncData.preferredQuality = 'flac'
    syncData.storageLocation = 'data'
    syncData.sourceFallbackMode = 'original_only'
    syncData.allowQualityFallback = false
    syncData.playlists['pl-policy-1'] = {
      enabled: true,
      lastSyncTime: Date.now(),
      failedSongs: [{
        id: 'wy_111',
        name: 'TestTrack',
        singer: 'TestArtist',
        reason: '已限制仅原平台(wy)下载（严格目标音质 flac，已禁止降级）',
        category: 'strict_quality',
        source: 'wy',
      }],
    }
    saveSyncDownloadData('policyuser', syncData)

    let receivedPolicy: any = null
    setSongResolver(async (songInfo, _quality, _username, policy) => {
      receivedPolicy = policy
      return {
        url: `http://127.0.0.1:${port}/song.mp3`,
        quality: '320k',
        songInfo: { ...songInfo, source: 'tx', id: 'tx_222', songmid: '222' },
      }
    })

    const res = await retrySingleFailedSong('policyuser', 'pl-policy-1', 'wy_111')
    assert.equal(res.success, true)
    assert.equal(res.remainingFailedCount, 0)
    assert.equal(receivedPolicy?.sourceFallbackMode, 'auto')
    assert.equal(receivedPolicy?.allowQualityFallback, true)
    assert.equal(receivedPolicy?.strictMatch, false)

    const after = getSyncDownloadData('policyuser')
    assert.equal(after.playlists['pl-policy-1'].failedSongs.length, 0)
    assert.equal(after.playlists['pl-policy-1'].altSongIds?.['wy_111'], 'tx_222')
    assert.equal(after.playlists['pl-policy-1'].resolvedQualities?.['wy_111'], 'flac')

    fileCache.setUserCacheLocation('policyuser', fileCache.CACHE_ROOTS.DATA)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('linkCustomSong keeps original filename when renameFile is false', async (t) => {
  const sampleSrc = 'D:\\A\\IDM\\Music\\07 (李志) 梵高先生.mp3'
  if (!fs.existsSync(sampleSrc)) {
    t.skip(`Sample audio not found: ${sampleSrc}`)
    return
  }
  const customMusicManager = await import('../../src/server/music/customMusicManager')
  const rel = 'keep_this_name.mp3'
  const fullPath = path.join(customDir, rel)
  fs.copyFileSync(sampleSrc, fullPath)

  await customMusicManager.syncCustomIndex('policyuser')
  const res = await customMusicManager.linkCustomSong(
    rel,
    { id: 'wy_555', songmid: '555', name: '梵高先生', singer: '李志', source: 'wy' },
    'policyuser',
    { renameFile: false, writeTags: true, writeCover: false, writeLyric: false },
  )
  assert.equal(res.success, true)
  assert.equal(res.filename, rel)
  assert.equal(fs.existsSync(fullPath), true)
  const item = customMusicManager.customIndexManager.load('policyuser').get(rel)
  assert.equal(item?.source, 'wy')
  assert.equal(item?.name, '梵高先生')
})

test.after(() => {
  process.chdir(origCwd)
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch { }
})
