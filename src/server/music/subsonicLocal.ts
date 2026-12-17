import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type http from 'node:http'
import { getUserDirname } from '@/user'
import { getCacheList, getCacheDir, getUserCacheLocation, syncCacheIndex } from './fileCache'
import { getCustomMusicDir, getCustomMusicList, syncCustomIndex } from './customMusicManager'
import { withCacheBrowseLocation } from './cacheBrowseLocation'
import { readSubsonicData, withSubsonicLock, writeSubsonicData } from './subsonicStore'

const { MusicTagger } = require('music-tag-native')
const hash = (value: string) => crypto.createHash('sha256').update(value).digest('hex').slice(0, 32)
export const isLocalSong = (id: string) => id.startsWith('local_')
export const isLocalEntity = (id: string) => /^(local_|lalb_|lart_)/.test(id)
const mime: Record<string, string> = { mp3: 'audio/mpeg', flac: 'audio/flac', m4a: 'audio/mp4', mp4: 'audio/mp4', ogg: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', ape: 'audio/x-ape' }

export interface LocalTrack {
  id: string
  root: string
  filename: string
  size: number
  mtime: number
  title: string
  artist: string
  album: string
  albumArtist: string
  albumId: string
  artistId: string
  duration: number
  suffix: string
  contentType: string
  bitRate: number
  samplingRate: number
  bitDepth: number
  track: number
  discNumber: number
  year: number
  genre: string
  platformId?: string
}
interface Registry { tracks: Record<string, LocalTrack> }
export interface LocalPlaylist { name: string; ids: string[]; created: string; changed: string; standalone: boolean }
interface UserState { playlists: Record<string, LocalPlaylist>; starred: Record<string, string> }
const catalogRevisions = new Map<string, number>()
const catalogs = new Map<string, { key: string; at: number; tracks: LocalTrack[] }>()
const scans = new Map<string, { scanning: boolean; count: number; error?: string }>()
const pending = new Map<string, Promise<LocalTrack[]>>()

export function readLocalState(user: string): UserState {
  return readSubsonicData(user).localState ?? { playlists: {}, starred: {} }
}
export async function editLocalState<T>(user: string, fn: (state: UserState) => Promise<T> | T): Promise<T> {
  return withSubsonicLock(user, async () => {
    const state = readSubsonicData(user).localState ?? { playlists: {}, starred: {} }
    const result = await fn(state)
    const latest = readSubsonicData(user)
    latest.localState = state
    writeSubsonicData(user, latest)
    return result
  })
}

/** Resolve symlinks as well as '..'; every access stays within the selected root. */
export function localFile(track: Pick<LocalTrack, 'root' | 'filename'>): string | null {
  try {
    const root = fs.realpathSync(track.root)
    const file = fs.realpathSync(path.resolve(root, track.filename))
    const relative = path.relative(root, file)
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null
    return fs.statSync(file).isFile() ? file : null
  } catch { return null }
}
const duration = (value: unknown) => {
  const parts = String(value || '0').split(':').map(Number)
  return parts.every(Number.isFinite) ? parts.reduce((a, b) => a * 60 + b, 0) : 0
}

/** Main roots follow persistent user settings; browsing overrides never affect this catalog. */
const customScanTimes = new Map<string, { root: string; at: number }>()
export function getLocalTracks(user: string, force = false, browseLocation?: string, customIndexOnly = false): Promise<LocalTrack[]> {
  return withCacheBrowseLocation('/rest/', () => {
    const location = browseLocation || getUserCacheLocation(user)
    const custom = getCustomMusicDir(user)
    const key = JSON.stringify([catalogRevisions.get(user) || 0, location, custom, getCacheDir(user, false, location), getCacheDir(user, true, location)])
    const cached = catalogs.get(user)
    // 30 秒过期太短：重建要扫全库，属于纯重复劳动，放宽到 60 秒减半重建次数。
    if (!force && cached?.key === key && Date.now() - cached.at < 60_000) return Promise.resolve(cached.tracks)
    const pendingKey = `${user}:${key}`
    const existing = pending.get(pendingKey)
    if (existing) return existing
    const task = withCacheBrowseLocation(`/api/music/cache/list?browseLocation=${location}`, async () => {
      scans.set(user, { scanning: true, count: cached?.tracks.length || 0 })
      try {
        if (force) await syncCacheIndex(user)
        const items: Array<{ item: any; root: string }> = (await getCacheList(user)).map(item => ({
          item, root: getCacheDir(user, item.folder === 'music', location),
        }))
        if (custom) {
          const lastScan = customScanTimes.get(user)
          // Catalog expiry must not scan the entire custom directory every 30 seconds.
          // Retain periodic discovery of externally changed files; explicit scans bypass it.
          const shouldScan = !customIndexOnly && (force || lastScan?.root !== custom || Date.now() - lastScan.at >= 5 * 60_000)
          const customItems = shouldScan ? await syncCustomIndex(user) : await getCustomMusicList(user)
          if (shouldScan) customScanTimes.set(user, { root: custom, at: Date.now() })
          for (const item of customItems) items.push({ item, root: custom })
          if (getCustomMusicDir(user) !== custom) throw new Error('Custom music directory changed during scan; retry the request')
        }
        const registry: Registry = readSubsonicData(user).localRegistry ?? { tracks: {} }
        const tracks: LocalTrack[] = []
        const seen = new Set<string>()
        // 曲库缓存每 30 秒过期重建一次，而上一版对每个文件都做 realpathSync×2 + statSync，
        // 5000+ 首时是数百毫秒的同步阻塞（期间所有请求都被卡住）。这里按 (root, filename)
        // 复用上次解析出的真实路径：元数据未变化时完全跳过系统调用。
        const resolvedByPath = new Map<string, string>()
        for (const [resolvedPath, known] of Object.entries(registry.tracks)) {
          resolvedByPath.set(`${known.root}\u0000${known.filename}`, resolvedPath)
        }
        let dirty = false
        for (const { item, root } of items) {
          const knownResolved = resolvedByPath.get(`${root}\u0000${item.filename}`)
          const known = knownResolved ? registry.tracks[knownResolved] : undefined
          const reusable = !!knownResolved && !!known && known.mtime === item.mtime && known.size === item.size
          const resolved = reusable ? knownResolved : localFile({ root, filename: item.filename })
          if (!resolved || seen.has(resolved)) continue
          seen.add(resolved)
          const old = registry.tracks[resolved]
          let track: LocalTrack
          const rawPlatformId = item.source === 'tx' ? item.songmid || item.id : item.id || item.songmid
          const platformId = ['wy', 'tx', 'kw', 'kg', 'mg', 'bd'].includes(item.source) && rawPlatformId ? (String(rawPlatformId).startsWith(item.source + '_') ? String(rawPlatformId) : `${item.source}_${rawPlatformId}`) : undefined
          if (old && old.mtime === item.mtime && old.size === item.size) {
            if (old.root !== root || old.filename !== item.filename || old.platformId !== platformId) dirty = true
            track = { ...old, root, filename: item.filename, platformId }
          } else {
            dirty = true
            track = {
              id: old?.id || `local_${crypto.randomUUID()}`, root, filename: item.filename,
              size: item.size, mtime: item.mtime, title: item.name, artist: item.singer || '未知歌手',
              album: item.album || '未知专辑', albumArtist: item.singer || '未知歌手',
              albumId: '', artistId: '', duration: duration(item.interval), suffix: item.ext,
              contentType: mime[item.ext] || 'application/octet-stream', bitRate: item.bitrate || 0,
              samplingRate: item.sampleRate || 0, bitDepth: item.bitDepth || 0,
              track: 0, discNumber: 0, year: 0, genre: '', platformId,
            }
            let tag: any
            try {
              tag = new MusicTagger()
              tag.loadPath(resolved)
              track.title = tag.title || track.title
              track.artist = tag.artist || track.artist
              track.album = tag.album || track.album
              track.duration = tag.duration ? tag.duration / 1000 : track.duration
              track.bitRate = tag.bitRate || track.bitRate
              track.samplingRate = tag.sampleRate || track.samplingRate
              track.bitDepth = tag.bitDepth || track.bitDepth
              track.albumArtist = tag.albumArtist || track.artist
              track.track = tag.trackNumber || 0
              track.discNumber = tag.discNumber || 0
              track.year = tag.year || 0
              track.genre = tag.genre || ''
            } catch { /* Existing scanner metadata remains usable. */ }
            finally { tag?.dispose() }
          }
          track.artistId = `lart_${hash(track.albumArtist.trim().toLowerCase())}`
          // Keep editions in different directories separate, including unknown albums.
          track.albumId = `lalb_${hash(JSON.stringify([path.dirname(resolved), track.album, track.albumArtist]))}`
          registry.tracks[resolved] = track
          tracks.push(track)
        }
        require('../rating/ratingService').migrateLinkedRatings(user, undefined, tracks)
        // 没有元数据变化就不要每 30 秒重写 3MB+ 的 registry（序列化 + 落盘同样是同步开销）。
        if (dirty) {
          await withSubsonicLock(user, async () => {
            const data = readSubsonicData(user)
            data.localRegistry = registry
            writeSubsonicData(user, data)
          })
        }
        catalogs.set(user, { key, tracks, at: Date.now() })
        scans.set(user, { scanning: false, count: tracks.length })
        return tracks
      } catch (err: any) {
        scans.set(user, { scanning: false, count: cached?.tracks.length || 0, error: err.message })
        throw err
      } finally { pending.delete(pendingKey) }
    })
    pending.set(pendingKey, task)
    return task
  })
}
export const getLocalScanStatus = (user: string) => scans.get(user) || { scanning: false, count: 0 }
export async function findLocalTrack(user: string, id: string) {
  return (await getLocalTracks(user)).find(track => track.id === id)
}
export function localMusic(track: LocalTrack): LX.Music.MusicInfo {
  return { id: track.id, name: track.title, singer: track.artist, source: 'local', interval: String(track.duration),
    meta: { albumName: track.album, localTrack: track } } as any
}
export function localSong(track: LocalTrack, user: string, state = readLocalState(user)) {
  const { root, filename, platformId, mtime, ...data } = track
  return { ...data, duration: Math.floor(track.duration), name: track.title, parent: track.albumId, isDir: false, isVideo: false, type: 'music',
    coverArt: track.id, path: filename.replace(/\\/g, '/'), created: new Date(mtime).toISOString(),
    comment: platformId ? 'NAS 本地 · 已关联在线平台' : 'NAS 本地 · 未关联在线平台',
    lxStorage: 'local', lxLinked: !!platformId,
    ...(state.starred[track.id] ? { starred: state.starred[track.id] } : {}),
  }
}
export function localAlbums(tracks: LocalTrack[]) {
  const groups = new Map<string, LocalTrack[]>()
  for (const track of tracks) {
    if (!groups.has(track.albumId)) groups.set(track.albumId, [])
    groups.get(track.albumId)!.push(track)
  }
  return [...groups].map(([id, songs]) => ({ id, name: songs[0].album, title: songs[0].album,
    artist: songs[0].albumArtist, artistId: songs[0].artistId, coverArt: songs[0].id,
    songCount: songs.length, duration: Math.floor(songs.reduce((n, t) => n + t.duration, 0)),
    year: songs[0].year, genre: songs[0].genre, isDir: true,
    created: new Date(songs.reduce((time, t) => Math.max(time, t.mtime), 0)).toISOString(),
  }))
}
export function localArtists(tracks: LocalTrack[]) {
  const groups = new Map<string, LocalTrack[]>()
  for (const track of tracks) {
    if (!groups.has(track.artistId)) groups.set(track.artistId, [])
    groups.get(track.artistId)!.push(track)
  }
  return [...groups].map(([id, songs]) => ({ id, name: songs[0].albumArtist,
    albumCount: new Set(songs.map(t => t.albumId)).size, songCount: songs.length, coverArt: songs[0].id }))
}
export function localLyrics(track: LocalTrack): string {
  const file = localFile(track)
  if (!file) return ''
  const lyric = track.filename.replace(/\.[^.]+$/, '.lrc')
  const lyricFile = localFile({ root: track.root, filename: lyric })
  if (lyricFile) {
    const text = fs.readFileSync(lyricFile, 'utf8').replace(/^\uFEFF/, '')
    if (text.trim()) return text
  }
  let tag: any
  try { tag = new MusicTagger(); tag.loadPath(file); return tag.lyrics || '' }
  catch { return '' } finally { tag?.dispose() }
}
export function localCover(track: LocalTrack): { data: Buffer; mime: string } | null {
  const file = localFile(track)
  if (!file) return null
  let tag: any
  try {
    tag = new MusicTagger(); tag.loadPath(file)
    const picture = tag.pictures?.find((p: any) => p.data?.length)
    if (picture) return { data: Buffer.from(picture.data), mime: picture.mimeType || 'image/jpeg' }
  } catch { /* Try an adjacent cover image. */ } finally { tag?.dispose() }
  for (const name of ['cover.jpg', 'folder.jpg', 'cover.png', 'folder.png']) {
    const cover = localFile({ root: track.root, filename: path.join(path.dirname(track.filename), name) })
    if (cover) return { data: fs.readFileSync(cover), mime: name.endsWith('.png') ? 'image/png' : 'image/jpeg' }
  }
  return null
}

export function serveLocalTrack(req: http.IncomingMessage, res: http.ServerResponse, track: LocalTrack, download: boolean) {
  const file = localFile(track)
  if (!file) { res.writeHead(404); res.end(); return }
  const size = fs.statSync(file).size
  let start = 0, end = size - 1
  if (req.headers.range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range)
    if (match && (match[1] || match[2])) {
      if (!match[1]) start = Math.max(0, size - Number(match[2]))
      else { start = Number(match[1]); if (match[2]) end = Math.min(end, Number(match[2])) }
    } else start = -1
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` }); res.end(); return
    }
  }
  if (download) res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`)
  res.setHeader('Content-Type', track.contentType)
  res.setHeader('Accept-Ranges', 'bytes')
  res.setHeader('Content-Length', Math.max(0, end - start + 1))
  if (req.headers.range) res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`)
  res.statusCode = req.headers.range ? 206 : 200
  if (req.method === 'HEAD' || size === 0) { res.end(); return }
  const stream = fs.createReadStream(file, { start, end })
  stream.on('error', () => res.destroy())
  res.on('close', () => stream.destroy())
  stream.pipe(res)
}

/** Preserve local entries when the online playlist is replaced; append newly synced online IDs. */
export function mergeLocalPlaylist(online: string[], overlay?: LocalPlaylist): string[] {
  if (!overlay) return online
  if (overlay.standalone) return overlay.ids
  const present = new Set(online)
  const ids = overlay.ids.filter(id => isLocalSong(id) || present.has(id))
  const seen = new Set(ids)
  return [...ids, ...online.filter(id => !seen.has(id))]
}

/** 关联后评分以在线身份为准；未关联时保留本地身份。 */
export const localRatingId = (track: Pick<LocalTrack, 'id' | 'platformId'>): string => track.platformId || track.id
export function invalidateLocalCatalog(user: string): void { catalogs.delete(user); catalogRevisions.set(user, (catalogRevisions.get(user) || 0) + 1) }

/** 缓存关联可能改名；保留原本地ID和旧定位别名，读取评分时仍以最新在线ID为准。 */
export function updateLocalTrackLink(user: string, root: string, oldFilename: string, filename: string, platformId: string): void {
  const data = readSubsonicData(user)
  const registry: Registry = data.localRegistry ?? { tracks: {} }
  const actualRoot = fs.realpathSync(root)
  const oldPath = path.resolve(actualRoot, oldFilename)
  const newPath = localFile({ root, filename })
  if (!newPath || !oldPath.startsWith(actualRoot + path.sep)) throw new Error('Invalid local rating relocation')
  const previous = registry.tracks[oldPath]
  if (previous) {
    const track = { ...previous, root: actualRoot, filename, platformId }
    for (const [key, item] of Object.entries(registry.tracks)) if (item.id === track.id) registry.tracks[key] = track
    registry.tracks[newPath] = track
    data.localRegistry = registry
    writeSubsonicData(user, data)
  }
  invalidateLocalCatalog(user)
}

/** 批量移动/重命名本地文件后迁移 registry 键，保留原 local_uuid 并立即失效目录缓存。 */
export function relocateLocalTracks(
  username: string,
  rootDir: string,
  moves: Array<{ oldFilename: string; newFilename: string }>,
): number {
  if (!username || !rootDir || !Array.isArray(moves) || moves.length === 0) return 0
  const normalizedRoot = path.resolve(rootDir)
  let actualRoot = normalizedRoot
  try {
    actualRoot = fs.realpathSync(rootDir)
  } catch { /* Root may not exist in mock/test environments; fall back to lexical path. */ }

  const contains = (parent: string, child: string) =>
    child !== parent && child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep)
  const normalizeRel = (filename: string) => filename.replace(/\\/g, '/').replace(/^\/+/, '')

  const data = readSubsonicData(username)
  const registry: Registry = data.localRegistry ?? { tracks: {} }
  let relocated = 0

  for (const move of moves) {
    if (!move?.oldFilename || !move?.newFilename) continue
    const oldRel = normalizeRel(move.oldFilename)
    const newRel = normalizeRel(move.newFilename)
    if (!oldRel || !newRel) continue

    const oldResolvedActual = path.resolve(actualRoot, oldRel)
    const oldResolvedLexical = path.resolve(normalizedRoot, oldRel)
    if (!contains(actualRoot, oldResolvedActual) && !contains(normalizedRoot, oldResolvedLexical)) continue

    let oldKey: string | null = null
    if (contains(actualRoot, oldResolvedActual) && registry.tracks[oldResolvedActual]) {
      oldKey = oldResolvedActual
    } else if (actualRoot !== normalizedRoot && contains(normalizedRoot, oldResolvedLexical) && registry.tracks[oldResolvedLexical]) {
      oldKey = oldResolvedLexical
    }
    if (!oldKey) continue

    const newCandidate = path.resolve(actualRoot, newRel)
    if (!contains(actualRoot, newCandidate)) continue
    let newResolved: string | null = null
    if (fs.existsSync(newCandidate)) {
      newResolved = localFile({ root: actualRoot, filename: newRel })
    } else {
      newResolved = newCandidate
    }
    if (!newResolved || newResolved === oldKey) continue

    const previous = registry.tracks[oldKey]
    const updatedTrack: LocalTrack = {
      ...previous,
      root: previous.root || rootDir,
      filename: newRel,
      albumId: `lalb_${hash(JSON.stringify([path.dirname(newResolved), previous.album, previous.albumArtist]))}`,
    }
    registry.tracks[newResolved] = updatedTrack
    delete registry.tracks[oldKey]
    relocated++
  }

  if (relocated > 0) {
    data.localRegistry = registry
    writeSubsonicData(username, data)
  }
  invalidateLocalCatalog(username)
  return relocated
}
