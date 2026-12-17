import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-sync-skip-'))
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
  },
}

const waitForSyncIdle = async (isRunningFn: (u: string) => boolean, username: string) => {
  for (let i = 0; i < 200; i++) {
    if (!isRunningFn(username)) return
    await new Promise(r => setTimeout(r, 25))
  }
  throw new Error('Timed out waiting for sync to finish')
}

test('syncDownload skips downgraded songs on subsequent syncs, respects skipExisting, and preserves alt-source songs', async t => {
  // Start a tiny local HTTP server to serve dummy audio bytes
  const audioPayload = Buffer.alloc(4096, 0x41)
  const server = http.createServer((_req, res) => {
    res.writeHead(200, {
      'Content-Type': 'audio/mpeg',
      'Content-Length': String(audioPayload.length),
    })
    res.end(audioPayload)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const port = (server.address() as any).port
  const dummyUrl = `http://127.0.0.1:${port}/song.mp3`

  const { getUserSpace, getUserDirname } = await import('../../src/user')
  const {
    setSongResolver,
    saveSyncDownloadData,
    getSyncDownloadData,
    triggerUserSync,
    isUserSyncRunning,
  } = await import('../../src/server/task/syncDownloadTask')

  const userDir = path.join(userPath, getUserDirname('testuser'))
  fs.mkdirSync(userDir, { recursive: true })
  fs.writeFileSync(
    path.join(userDir, 'settings.json'),
    JSON.stringify({
      customMusicDir: customDir,
      serverCacheLocation: 'custom',
      serverCacheNamingPattern: 'custom',
      serverCacheCustomNamingTemplate: '{name} - {singer}',
    }),
  )

  const resolvedCalls: Array<{ id: string; quality: string }> = []
  setSongResolver(async (songInfo, quality) => {
    const id = `${songInfo.source}_${songInfo.songmid}`
    resolvedCalls.push({ id, quality })
    if (id === 'kw_alt1') {
      // Simulate cross-platform alternative source fallback
      return {
        url: dummyUrl,
        quality: '320k',
        songInfo: { ...songInfo, source: 'kg', songmid: 'kg_alt1_target', id: 'kg_alt1_target' },
      }
    }
    // Simulate quality downgrade: requested flac, source only returns 320k
    return {
      url: dummyUrl,
      quality: '320k',
      songInfo,
    }
  })

  const userSpace = getUserSpace('testuser')
  const song1 = { id: 'kw_1', songmid: '1', source: 'kw', name: 'Song One', singer: 'Artist A' }
  const songAlt = { id: 'kw_alt1', songmid: 'alt1', source: 'kw', name: 'Alt Song', singer: 'Artist B' }
  await userSpace.listManage.listDataManage.listDataOverwrite({
    defaultList: [],
    loveList: [],
    userList: [
      {
        id: 'pl_1',
        name: 'MyPlaylist',
        source: 'kw',
        list: [song1, songAlt],
      },
    ],
  })

  saveSyncDownloadData('testuser', {
    enabled: true,
    preferredQuality: 'flac',
    storageLocation: 'custom',
    lastCustomMusicDir: customDir,
    downloadLyric: false,
    embedLyric: false,
    skipExisting: false,
    playlists: {
      pl_1: { enabled: true, lastSyncTime: null, failedSongs: [] },
    },
    lastSyncTime: null,
    lastSyncResult: null,
  })

  // 1. First sync: downloads both songs (both downgraded to 320k, songAlt resolved as kg_kg_alt1_target)
  await triggerUserSync('testuser')
  await waitForSyncIdle(isUserSyncRunning, 'testuser')
  assert.equal(resolvedCalls.length, 2)

  // 2. Second sync with NO changes: neither song should trigger _resolver, nor should songAlt be deleted
  resolvedCalls.length = 0
  await triggerUserSync('testuser')
  await waitForSyncIdle(isUserSyncRunning, 'testuser')
  assert.equal(resolvedCalls.length, 0, 'Expected 0 resolver calls on second sync when nothing changed')

  const afterSecond = getSyncDownloadData('testuser')
  assert.match(afterSecond.lastSyncResult || '', /增加 0 首，减少 0 首，失败 0 首/)

  // 3. Add a new song and enable skipExisting + change preferredQuality to flac24bit:
  //    Only the new song should be resolved; existing songs must be skipped!
  const song2 = { id: 'kw_2', songmid: '2', source: 'kw', name: 'Song Two', singer: 'Artist C' }
  await userSpace.listManage.listDataManage.listDataOverwrite({
    defaultList: [],
    loveList: [],
    userList: [
      {
        id: 'pl_1',
        name: 'MyPlaylist',
        source: 'kw',
        list: [song1, songAlt, song2],
      },
    ],
  })

  const cfg3 = getSyncDownloadData('testuser')
  cfg3.preferredQuality = 'flac24bit'
  cfg3.skipExisting = true
  saveSyncDownloadData('testuser', cfg3)

  resolvedCalls.length = 0
  await triggerUserSync('testuser')
  await waitForSyncIdle(isUserSyncRunning, 'testuser')
  assert.deepEqual(
    resolvedCalls,
    [{ id: 'kw_2', quality: 'flac24bit' }],
    'Expected only the newly added song to call _resolver when skipExisting is true',
  )
})
