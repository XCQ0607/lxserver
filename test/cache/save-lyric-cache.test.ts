import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { stripTypeScriptTypes } from 'node:module'

const fileCacheSource = fs.readFileSync(path.join(__dirname, '../../src/server/music/fileCache.ts'), 'utf8')
const saveLyricStart = fileCacheSource.indexOf('export const saveLyricCache =')
const saveLyricEnd = fileCacheSource.indexOf('const QUALITY_TOKENS =')
const saveLyricFnSource = stripTypeScriptTypes(
  fileCacheSource.slice(saveLyricStart, saveLyricEnd).replace('export const saveLyricCache =', 'const saveLyricCache =')
)

function createSaveLyricHarness(rootDir: string) {
  const indexes = new Map<string, Map<string, any>>()
  const savedFolders: string[] = []
  const getCacheDir = (user: string, isMusic = false) => path.join(rootDir, isMusic ? 'music' : 'cache', user)
  const ensureDir = (user: string, isMusic = false) => {
    const dir = getCacheDir(user, isMusic)
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }
  const getKey = (user: string, folder: 'cache' | 'music') => `${user}:${folder}`
  const indexManager = {
    get(user: string, songId: string, folder: 'cache' | 'music', quality?: string, exact = false) {
      const idx = indexes.get(getKey(user, folder)) || new Map()
      if (quality) {
        const hit = idx.get(`${songId}_${quality}`)
        if (hit) return hit
        if (exact) return undefined
      }
      const prefix = `${songId}_`
      for (const [k, item] of idx.entries()) {
        if (k === songId || k.startsWith(prefix)) return item
      }
      return undefined
    },
    save(_user: string, folder: 'cache' | 'music') {
      savedFolders.push(folder)
    },
  }

  const context: any = {
    fs,
    path,
    console: { log: () => {}, error: console.error },
    normalizeSongId: (song: any) => `${song.source}_${song.songmid || song.id}`,
    getCacheDir,
    ensureDir,
    getFileName: (song: any, quality: string) => `${song.name} - ${song.singer} - ${quality}`,
    buildLyrics: (lrc: any) => lrc.lyric || '',
    checkAndCleanupCache: () => {},
    indexManager,
    global: {},
  }
  vm.createContext(context)
  vm.runInContext(`${saveLyricFnSource}\nglobal.saveLyricCache = saveLyricCache`, context)

  return {
    indexes,
    savedFolders,
    getKey,
    getCacheDir,
    saveLyricCache: context.global.saveLyricCache as (
      songInfo: any,
      lyricsObj: any,
      username?: string,
      isOnlyDownload?: boolean
    ) => boolean,
  }
}

test('saveLyricCache respects explicit cache folder even when only-download mode is enabled and music has another quality', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-save-lrc-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const harness = createSaveLyricHarness(root)
  const cacheDir = harness.getCacheDir('admin', false)
  const musicDir = harness.getCacheDir('admin', true)
  fs.mkdirSync(cacheDir, { recursive: true })
  fs.mkdirSync(musicDir, { recursive: true })

  const cacheAudio = 'Grand Escape - RADWIMPS - 320k.mp3'
  const musicAudio = 'Grand Escape - RADWIMPS - flac.flac'
  fs.writeFileSync(path.join(cacheDir, cacheAudio), 'mp3')
  fs.writeFileSync(path.join(musicDir, musicAudio), 'flac')

  harness.indexes.set(
    harness.getKey('admin', 'cache'),
    new Map([['wy_1378491296_320k', { id: 'wy_1378491296', quality: '320k', filename: cacheAudio, hasLyric: false }]])
  )
  harness.indexes.set(
    harness.getKey('admin', 'music'),
    new Map([['wy_1378491296_flac', { id: 'wy_1378491296', quality: 'flac', filename: musicAudio, hasLyric: false }]])
  )

  const ok = harness.saveLyricCache(
    { id: 'wy_1378491296', songmid: '1378491296', source: 'wy', name: 'Grand Escape', singer: 'RADWIMPS', quality: '320k', folder: 'cache' },
    { lyric: '[00:00.00]test' },
    'admin',
    true
  )

  assert.equal(ok, true)
  assert.equal(fs.existsSync(path.join(cacheDir, 'Grand Escape - RADWIMPS - 320k.lrc')), true)
  assert.equal(fs.existsSync(path.join(musicDir, 'Grand Escape - RADWIMPS - flac.lrc')), false)
  assert.equal(harness.indexes.get(harness.getKey('admin', 'cache'))!.get('wy_1378491296_320k').hasLyric, true)
  assert.equal(harness.indexes.get(harness.getKey('admin', 'music'))!.get('wy_1378491296_flac').hasLyric, false)
  assert.deepEqual(harness.savedFolders, ['cache'])
})

test('saveLyricCache prefers exact quality match in cache over fallback quality in music when folder is omitted', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-save-lrc-exact-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const harness = createSaveLyricHarness(root)
  const cacheDir = harness.getCacheDir('admin', false)
  const musicDir = harness.getCacheDir('admin', true)
  fs.mkdirSync(cacheDir, { recursive: true })
  fs.mkdirSync(musicDir, { recursive: true })

  const cacheAudio = 'Grand Escape - RADWIMPS - 320k.mp3'
  const musicAudio = 'Grand Escape - RADWIMPS - flac.flac'
  fs.writeFileSync(path.join(cacheDir, cacheAudio), 'mp3')
  fs.writeFileSync(path.join(musicDir, musicAudio), 'flac')

  harness.indexes.set(
    harness.getKey('admin', 'cache'),
    new Map([['wy_1378491296_320k', { id: 'wy_1378491296', quality: '320k', filename: cacheAudio, hasLyric: false }]])
  )
  harness.indexes.set(
    harness.getKey('admin', 'music'),
    new Map([['wy_1378491296_flac', { id: 'wy_1378491296', quality: 'flac', filename: musicAudio, hasLyric: false }]])
  )

  const ok = harness.saveLyricCache(
    { id: 'wy_1378491296', songmid: '1378491296', source: 'wy', name: 'Grand Escape', singer: 'RADWIMPS', quality: '320k' },
    { lyric: '[00:00.00]test' },
    'admin',
    true
  )

  assert.equal(ok, true)
  assert.equal(fs.existsSync(path.join(cacheDir, 'Grand Escape - RADWIMPS - 320k.lrc')), true)
  assert.equal(fs.existsSync(path.join(musicDir, 'Grand Escape - RADWIMPS - flac.lrc')), false)
  assert.deepEqual(harness.savedFolders, ['cache'])
})
