import { readRatingPreferences, saveRatingPreferences } from './rating/ratingPreferences'
import { readSubsonicPreferences, saveSubsonicPreferences } from './music/subsonicPreferences'
import { ratingVersion, readRatingTasks, retryRatingTasks, ratingIdentityDetails, listRatingItems, readRatings, resolveRatingId, resolveStoredRatingId, writeRating } from './rating/ratingService'
import { getOpenlistRuntimeStatus, getOpenlistConnection, probeOpenlistConnection, verifyPending } from './openlist/openlistBackup'
import * as webdavRestoreTasks from './backup/webdavRestoreTasks'
import { lookupLocalLyrics } from './music/localLyrics'
import { resolveDownloadLyrics, resolveSongLyricData, normalizeLyricScript, convertLyricPayloadScript, convertLyricTextScript } from './music/downloadLyrics'
import { getVerifiedAudioSize } from './music/audioProbe'
import { downloadInRanges } from './music/parallelDownload'
import { selectPlaybackCache } from './music/playbackCacheSelection'
import { attachReadThroughCapture, canCaptureReadThrough } from './music/readThroughCapture'
import { publishReadThrough } from './music/publishReadThrough'
import { loadOfficialRadios, saveOfficialRadios } from './music/officialRadios'
import { buildLyrics } from '../utils/lrcTool'
import { resolveOpenlistCacheEntry } from './openlist/openlistBackup'
import http, { type IncomingMessage } from 'node:http'
import { resolveCollectionUser } from './auth/collectionAccess'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import url from 'node:url'
import { WebSocketServer, WebSocket } from 'ws'
import { registerLocalSyncEvent, callObj, sync } from './sync'
import { authCode, authConnect } from './auth/auth'
import { getAddress, sendStatus, decryptMsg, encryptMsg, getIP } from '@/utils/tools'
import { createCpuMonitor, getMemoryStats } from '@/utils/cpuMonitor'
import { accessLog, startupLog, syncLog, loginLog, tokenLog } from '@/utils/log4js'
import {
  File,
  SYNC_CODE,
  SYNC_CLOSE_CODE,
} from '@/constants'
import { getUserSpace, releaseUserSpace, getUserName, getServerId, getUserDirname, getUserConfig, migrateUserData, renameUserSpace, finishRenameUserSpace, updateAllUserSnapshotDirs } from '@/user'
import { scopeDislikeRules, parseDislikeRules, splitSingers } from '@/modules/dislike/match'
import { encodeAlbumRule } from '@/modules/dislike/utils'
import { normalizeText } from '@/server/utils/songVersion'
import { invalidateDislikeCache } from '@/server/utils/dislikeCache'
import { invalidateSubsonicPlaylistCache, syncRatingsToDislike, syncDislikesToRating, readSubsonicMeta, readScrobbles } from '@/server/integrations/subsonic'
import { getFfmpegStatus, ensureFfmpegBinary } from '@/server/utils/ffmpeg'
import { exportRatingBackup, createRatingSnapshot, saveRatingImport, listRatingSnapshots, readRatingSnapshot, restoreRatingSnapshot, deleteRatingSnapshot, normalizeRatingMeta, isValidSnapshotId } from './rating/ratingSnapshot'
import { createMsg2call } from 'message2call'
import { handleFileManager } from './integrations/fileManager'
import {
  getDiscoverOverview,
  streamDiscoverOverview,
  getSceneTracks,
  getDiscoverPlaylistDetail,
  exploreDiscoverSection,
  recommendFromSeeds,
  convertSingleSong,
  getToplistPreviews,
  normalizeSourceList,
} from './discover/discoverService'
import { normalizeConvertOrder } from './discover/songConverter'
import { getSongMvs, getMvPlayDetail, checkSongsMv, proxyMvMedia } from './music/mvService'
import formidable from 'formidable'
// @ts-ignore
import musicSdkRaw from '@/modules/utils/musicSdk/index.js'
const musicSdk = musicSdkRaw as any
import { initUserApis, unloadUserApis, callUserApiGetMusicUrl, isSourceSupported, getLoadedApis, getLoadedApisCount } from './sources/userApi'
import { startVerifyScheduler, runSyncNow, listBackups, startOpenlistMetadata, openlistMetadataStatus, cancelMetadata, retryBackup, deleteOpenlistBackups, registerFileCacheSyncHook, restoreOpenlistData, triggerBackfillUploadDelete, requestEventSync, relocateOpenlistBackupRoot } from '@/server/openlist/openlistBackup'
import { softDeleteLocalFileByPath } from '@/server/openlist/openlistBackupDb'
import { getOpenlistRecoveryHistory, startOpenlistRestore, listRestoreTasks, cancelRestoreTask, rollbackRestoreTask, deleteRestoreTask } from '@/server/openlist/openlistBackup'
import { planCacheRename, applyCacheRename } from '@/server/openlist/openlistRenameSync'
import { prepareOpenlistIntegrity, startOpenlistIntegrity, integrityStatus, cancelIntegrity } from '@/server/openlist/openlistBackup'
import { onFileMutation, type FileMutationEvent } from './music/fileMutationBus'
import { relocateLocalTracks, invalidateLocalCatalog } from './music/subsonicLocal'
import { BACKUP_TYPE_INFO, getBackupTypes, normalizeBackupTypes, isCloudBackupRunning } from '@/utils/backupPolicy'
import { OpenListClient } from '@/server/openlist/openlistClient'

/** 快照备份的三类目录；检测口径与 public/app.js 的导入识别保持一致 */
type SnapshotKind = 'list' | 'dislike' | 'rating'
const isSnapshotObject = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

const detectSnapshotKind = (parsed: unknown): SnapshotKind => {
  if (!isSnapshotObject(parsed)) return 'list'
  if (parsed.type === 'lxRating_v1') return 'rating'
  if (Array.isArray(parsed.defaultList) || Array.isArray(parsed.userList)) return 'list'
  if (Array.isArray(parsed.dislikeList)) return 'dislike'
  if (isSnapshotObject(parsed.ratings)) return 'rating'
  return 'list'
}

/** 落雪音乐离线备份 playList_v2 转回服务端内部歌单快照结构 */
const toInternalListSnapshot = (parsed: unknown): string | null => {
  if (!isSnapshotObject(parsed) || parsed.type !== 'playList_v2' || !Array.isArray(parsed.data)) return null
  const defaultList = parsed.data.find((l: any) => l?.id === 'default')?.list || []
  const loveList = parsed.data.find((l: any) => l?.id === 'love')?.list || []
  const userList = parsed.data.filter((l: any) => l?.id !== 'default' && l?.id !== 'love')
  return JSON.stringify({ defaultList, loveList, userList })
}

async function validateOpenListConfig(newConfig: any): Promise<void> {
  const c: any = global.lx.config
  const enable = newConfig['openlist.enable'] !== undefined ? !!newConfig['openlist.enable'] : !!c['openlist.enable']
  if (!enable) return
  const endpoint = newConfig['openlist.endpoint'] !== undefined ? newConfig['openlist.endpoint'] : (c['openlist.endpoint'] || '')
  const username = newConfig['openlist.username'] !== undefined ? newConfig['openlist.username'] : (c['openlist.username'] || '')
  const password = newConfig['openlist.password'] !== undefined ? newConfig['openlist.password'] : (c['openlist.password'] || '')
  const token = newConfig['openlist.token'] !== undefined ? newConfig['openlist.token'] : (c['openlist.token'] || '')
  const root = newConfig['openlist.root'] !== undefined ? newConfig['openlist.root'] : (c['openlist.root'] || '/lx_music')
  if (!endpoint) throw new Error('OpenList 地址(endpoint)不能为空')
  const cl = new OpenListClient({ endpoint, username, password, token, root })
  try {
    await cl.testConnection()
  } catch (e: any) {
    throw new Error('OpenList 账号校验失败：' + (e?.message || e))
  }
  const rawUB = newConfig['openlist.userBackups'] !== undefined ? newConfig['openlist.userBackups'] : c['openlist.userBackups']
  let ub: any[] = []
  if (rawUB) {
    try { ub = typeof rawUB === 'string' ? JSON.parse(rawUB) : rawUB } catch { ub = [] }
  }
  const users: any[] = c.users || []
  for (const e of ub) {
    if (!e || !e.enabled) continue
    if (!users.find((u: any) => u.name === e.user)) throw new Error(`OpenList 同步配置中的用户「${e.user}」不存在`)
    for (const d of [e.downloadDir, e.cacheDir]) {
      if (!d) continue
      if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) throw new Error(`OpenList 同步目录不存在或无权限：${d}`)
      fs.accessSync(d, fs.constants.R_OK)
    }
  }
}

/** 配置保存/文件生成后，防抖触发一次 OpenList 同步（后台执行，不阻塞请求响应） */
let pendingOpenlistSyncTimer: NodeJS.Timeout | null = null
function scheduleOpenlistSync(): void {
  if (pendingOpenlistSyncTimer) clearTimeout(pendingOpenlistSyncTimer)
  pendingOpenlistSyncTimer = setTimeout(() => {
    pendingOpenlistSyncTimer = null
    // 事件同步带最小间隔与脏标记合并；手动按钮与定时同步直接走 runSyncNow，不受节流。
    requestEventSync()
  }, 8000)
}
import * as customSourceHandlers from './sources/customSourceHandlers'
import { deleteUserSourceFiles } from './sources/userSourceCleanup'
import * as fileCache from './music/fileCache'
import { withCacheBrowseLocation } from './music/cacheBrowseLocation'
import { remasterStaging } from './task/remasterStaging'
import * as customMusicManager from './music/customMusicManager'
import * as serverDownloadQueue from './task/serverDownloadQueue'
import { canUpgradeForAccount, isSameUpgradeTier, requestedProviderQuality } from './music/cacheUpgrade'
import * as remasterQueue from './task/remasterQueue'
import { AutoLinkQueue } from './task/autoLinkQueue'
import { identifyLocalSong } from './utils/identify'

const autoLinkQueue = new AutoLinkQueue(() => path.join(global.lx.dataPath, 'runtime'), {
  list: async (username, custom) => custom
    ? (await customMusicManager.getCustomMusicList(username)).map(item => ({ ...item, folder: 'custom' }))
    : await fileCache.getCacheList(username),
  identify: async (username, item) => {
    const dir = item.folder === 'custom' ? customMusicManager.getCustomMusicDir(username) : fileCache.getCacheDir(username, item.folder === 'music')
    if (!dir) return []
    const root = fs.realpathSync(dir)
    const file = fs.realpathSync(path.resolve(root, item.filename))
    const relative = path.relative(root, file)
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Invalid music file path')
    return await identifyLocalSong(file)
  },
  search: async (keyword, source, options) => {
    const extProvider = getExtendedSearchProvider(source)
    if (extProvider?.searchSongs) {
      const result = await extProvider.searchSongs(keyword, 1, 10, {
        username: options?.username,
        appleCountry: options?.appleCountry || 'us',
      })
      const list = Array.isArray(result?.list) ? result.list : []
      return list.map((r: any) => ({
        ...r,
        songmid: r.songmid || r.songId || (r.id ? String(r.id).replace(new RegExp(`^${source}_`), '') : ''),
      }))
    }
    const result = await musicSdk[source].musicSearch.search(keyword, 1, 10)
    return Array.isArray(result) ? result : result?.list || []
  },
  link: async (username, item, match, writeOptions) => {
    if (item.folder === 'custom') {
      if (!getUserConfig(username)?.allowWriteCustomMusicDir) throw new Error('管理员未允许写入自定义目录')
      return await customMusicManager.linkCustomSong(item.filename, match, username, writeOptions)
    }
    return await fileCache.linkLocalFile(item.filename, match, username, item.folder, writeOptions)
  },
})
import * as scheduler from './task/scheduler'
import { getUpdatedListIds, removeUpdatedListId } from './task/networkListTask'
import { setSongResolver, loadUserData, saveUserData, getSyncDownloadData, saveSyncDownloadData, getPinnedLeaderboards, savePinnedLeaderboards, getNamingPresets, saveNamingPresets, getPlatformTemplates, savePlatformTemplates, getQishuiProfile, saveQishuiProfile, getUserSyncProgress, triggerUserSync, cancelUserSync, getUserSyncStorageLocation, isUserSyncRunning, migrateSyncStorage, reorganizeSyncDownloadFiles } from './task/syncDownloadTask'
import {
  applyCachedSingerEnrichment,
  cacheSingerDetailResult,
  getExtendedSearchProvider,
  listExtendedSearchSources,
} from './search'
import {
  sanitizeQishuiProfile,
  verifyAndRefreshQishuiProfile,
  startQishuiQrLogin,
  checkQishuiQrLogin,
  cancelQishuiQrLogin,
  regenerateQishuiDeviceId,
  setCustomQishuiDeviceId,
  reportQishuiLike,
  reportQishuiDislike,
  fetchQishuiUserPlaylists,
  fetchQishuiCarPlaylistDetail,
  fetchQishuiLikedSongs,
  fetchQishuiRecentPlayed,
  searchQishui,
  fetchQishuiArtistDetailAndTracks,
  resolveQishuiShare,
  editQishuiPlaylistTracks,
  matchSongsToQishui,
} from './discover/qishuiClient'
import { convertSongsBatchKeepFailed } from './discover/songConverter'
import { getDownloadQualityCandidates } from './music/downloadQuality'
import crypto from 'node:crypto'
import { parseCookies, resolveContainedPath, resolvePublicUrl, fetchPublicBuffer } from './auth/security'
import { createCastHandler } from './integrations/castAccess'
import { getBuildInfo } from './utils/buildInfo'
import {
  checkReleaseUpdate,
  getUpdateState,
  startDownloadUpdate,
  openDownloadedInstaller,
  applyServerZipUpdate,
} from './updater/index'
import { coverThumbnail } from './media/coverThumbnail'
import { proxyCoverImage, rewriteDiscoverCovers } from './media/coverProxy'
import needle from 'needle'
import { clearProxyHostCache, getProxyAgent } from '../modules/utils/proxy.js'
const { MusicTagger, MetaPicture } = require('music-tag-native')

/** 当前生效的 dislike 匹配选项，下发给前端保证前后端判定一致 */
const dislikeMatchOptions = () => ({
  crossSource: global.lx.config['subsonic.dislikeCrossSource'] === true,
  duetMode: (global.lx.config['subsonic.dislikeDuetMode'] || 'any') as 'any' | 'all' | 'primary',
  normalizeName: global.lx.config['subsonic.dislikeNormalizeName'] !== false,
  requireSinger: global.lx.config['subsonic.dislikeRequireSinger'] !== false,
})

/** 把 dislike 规则集转成可 JSON 序列化的结构（Set/Map → Array，同时聚合 dislike/library 下的 albums 和 artists） */
const serializeDislikeRules = (rules: string, username?: string) => {
  const parsed = parseDislikeRules(rules)
  if (username) {
    try {
      const uDir = getUserDirname(username)
      const dLibDir = path.join(global.lx.userPath, uDir, 'dislike', 'library')
      // Merge disliked albums from library/albums.json
      const albumsFile = path.join(dLibDir, 'albums.json')
      if (fs.existsSync(albumsFile)) {
        const albumsArr = JSON.parse(fs.readFileSync(albumsFile, 'utf8'))
        if (Array.isArray(albumsArr)) {
          for (const x of albumsArr) {
            const scoped = scopeDislikeRules(parsed, x.source)
            const albumName = normalizeText(String(x.name || ''))
            if (!albumName) continue
            let sSet = scoped.albums.get(albumName)
            if (!sSet) {
              sSet = new Set<string>()
              scoped.albums.set(albumName, sSet)
            }
            const singers = splitSingers(x.artistName)
            for (const s of singers) sSet.add(s)
          }
        }
      }
      // Merge disliked artists from library/artists.json
      const artistsFile = path.join(dLibDir, 'artists.json')
      if (fs.existsSync(artistsFile)) {
        const artistsArr = JSON.parse(fs.readFileSync(artistsFile, 'utf8'))
        if (Array.isArray(artistsArr)) {
          for (const x of artistsArr) {
            const scoped = scopeDislikeRules(parsed, x.source)
            const singerName = normalizeText(String(x.name || ''))
            if (singerName) scoped.singerNames.add(singerName)
          }
        }
      }
    } catch (e: any) {
      console.warn('[黑名单] 合并黑名单规则失败:', e.message)
    }
  }
  return {
    scoped: parsed.scoped ? Object.fromEntries([...parsed.scoped].map(([source, rules]) => [source, { exact: [...rules.exact], musicNames: [...rules.musicNames], singerNames: [...rules.singerNames], albums: [...rules.albums].map(([albumName, singers]) => ({ albumName, singers: [...singers] })) }])) : {},
    exact: Array.from(parsed.exact),
    musicNames: Array.from(parsed.musicNames),
    singerNames: Array.from(parsed.singerNames),
    albums: Array.from(parsed.albums.entries()).map(([albumName, singers]) => ({
      albumName,
      singers: Array.from(singers),
    })),
  }
}

// ===== Player Session Store =====
const playerSessions = new Map<string, { createdAt: number, user?: string | null }>()
const SESSION_TTL = 24 * 60 * 60 * 1000 // 24小时
const SESSION_COOKIE_NAME = 'lx_player_session'

// 收藏歌手列表头像补全：内存缓存（避免每次刷新重复请求音源）
const artistPicCache = new Map<string, string>()
const artistPicInFlight = new Map<string, Promise<string | null>>()
function extractArtistPic(d: any): string | null {
  if (!d || typeof d !== 'object') return null
  return d.avatar || d.img || d.pic || d.picUrl || d.picture || d.image || d.cover || null
}

// 收藏专辑列表封面补全：内存缓存（best-effort：取专辑歌曲列表首曲 img）
const albumPicCache = new Map<string, string>()
const albumPicInFlight = new Map<string, Promise<string | null>>()
function extractAlbumPic(d: any): string | null {
  const first = d?.list?.[0]
  const candidates = [first?.img, first?.meta?.img, d?.info?.img, d?.img, d?.pic, d?.cover, d?.coverUrl]
  for (const v of candidates) if (typeof v === 'string' && v) return v
  return null
}

// 进程级共享信号量：限制整个服务同时向音源回源拉取专辑/歌手详情的并发数，防止限流
const MEDIA_METADATA_FETCH_MAX_CONCURRENCY = 5
let activeMediaMetadataFetches = 0
const mediaMetadataWaiters: Array<() => void> = []

function acquireMediaMetadataSlot(): Promise<void> {
  return new Promise<void>((resolve) => {
    if (activeMediaMetadataFetches < MEDIA_METADATA_FETCH_MAX_CONCURRENCY) {
      activeMediaMetadataFetches++
      resolve()
    } else {
      mediaMetadataWaiters.push(resolve)
    }
  })
}

function releaseMediaMetadataSlot() {
  activeMediaMetadataFetches = Math.max(0, activeMediaMetadataFetches - 1)
  const next = mediaMetadataWaiters.shift()
  if (next) {
    activeMediaMetadataFetches++
    next()
  }
}

/** 进程级共享的专辑封面拉取：带全局并发限制与 In-flight Promise 复用 */
async function fetchAlbumPicShared(source: string, id: string | number): Promise<string | null> {
  const key = `${source}::${id}`
  const cached = albumPicCache.get(key)
  if (cached) return cached

  if (albumPicInFlight.has(key)) {
    return albumPicInFlight.get(key)!
  }

  const promise = (async () => {
    await acquireMediaMetadataSlot()
    try {
      if (albumPicCache.has(key)) return albumPicCache.get(key) || null
      const detail = await musicSdk[source]?.extendDetail?.getAlbumSongs?.(String(id))
      const pic = extractAlbumPic(detail) || null
      if (pic) albumPicCache.set(key, pic)
      return pic
    } catch {
      return null
    } finally {
      releaseMediaMetadataSlot()
      albumPicInFlight.delete(key)
    }
  })()

  albumPicInFlight.set(key, promise)
  return promise
}

/** 进程级共享的歌手头像拉取：带全局并发限制与 In-flight Promise 复用 */
async function fetchArtistPicShared(source: string, id: string | number): Promise<string | null> {
  const key = `${source}::${id}`
  const cached = artistPicCache.get(key)
  if (cached) return cached

  if (artistPicInFlight.has(key)) {
    return artistPicInFlight.get(key)!
  }

  const promise = (async () => {
    await acquireMediaMetadataSlot()
    try {
      if (artistPicCache.has(key)) return artistPicCache.get(key) || null
      const detail = await musicSdk[source]?.extendDetail?.getArtistDetail?.(String(id))
      const pic = extractArtistPic(detail) || null
      if (pic) artistPicCache.set(key, pic)
      return pic
    } catch {
      return null
    } finally {
      releaseMediaMetadataSlot()
      artistPicInFlight.delete(key)
    }
  })()

  artistPicInFlight.set(key, promise)
  return promise
}

/** 生成随机 sessionId */
const generateSessionId = () => crypto.randomBytes(32).toString('hex')

/** 判断请求是否处于 HTTPS 安全上下文 (直接 TLS 或经过反向代理 TLS) */
const isHttpsRequest = (req: IncomingMessage): boolean => {
  if ((req.socket as any)?.encrypted || (req.connection as any)?.encrypted) return true
  const fwdProto = req.headers['x-forwarded-proto']
  if (fwdProto) {
    const protoStr = Array.isArray(fwdProto) ? fwdProto[0] : fwdProto
    if (protoStr.split(',')[0].trim().toLowerCase() === 'https') return true
  }
  return false
}

/** 生成 Player Session Cookie 响应头 (仅在 HTTPS 下附加 Secure 标记，避免 HTTP 环境下 Cookie 被现代浏览器丢弃) */
const buildSessionCookieHeader = (req: IncomingMessage, sessionId: string, maxAge: number): string => {
  const secureAttr = isHttpsRequest(req) ? '; Secure' : ''
  return `${SESSION_COOKIE_NAME}=${sessionId}; HttpOnly; Path=/; SameSite=Lax${secureAttr}; Max-Age=${maxAge}`
}

/** 检查请求是否携带有效的 Player Session Cookie 或有效的用户凭证 */
const checkPlayerAuth = (req: IncomingMessage): boolean => {
  if (!global.lx.config['player.enableAuth']) return true // 未开启认证，直接放行
  const cookies = parseCookies(req.headers['cookie'])
  const sessionId = cookies[SESSION_COOKIE_NAME]
  if (sessionId) {
    const session = playerSessions.get(sessionId)
    if (session && (!session.user || global.lx.config.users.some(u => u.name === session.user)) && Date.now() - session.createdAt <= SESSION_TTL) {
      return true
    }
    if (session) playerSessions.delete(sessionId)
  }
  // Safari / Token 备选鉴权: 若 Cookie 丢失但请求中携带了有效的用户 Token
  const user = verifyUserAuth(req)
  if (user) return true
  return false
}

/** 定期清理过期 Session（每小时） */
setInterval(() => {
  const now = Date.now()
  for (const [id, session] of playerSessions) {
    if (now - session.createdAt > SESSION_TTL) playerSessions.delete(id)
  }
}, 60 * 60 * 1000)
// ===== End Player Session Store =====

// ===== User Session Token Store =====
interface UserToken {
  token: string
  name: string
  createdAt: number
  expiresAt: number | null
  lastUsed?: number
  disabled?: boolean
}

interface UserTokenConfig {
  enabled: boolean
  tokens: UserToken[]
}

/** 用户 Token 存储：token → { username, createdAt } */
const userSessions = new Map<string, { username: string; createdAt: number }>()
const USER_SESSION_TTL = 7 * 24 * 60 * 60 * 1000 // 7天

/** 持久化 Token 快速查找缓存：token → username */
const persistentTokens = new Map<string, string>()

/** 持久化 Token 元数据缓存：token → token 对象（含 disabled/expiresAt/lastUsed）*/
const persistentTokenMeta = new Map<string, { name: string; token: string; disabled?: boolean; expiresAt?: number; lastUsed?: number }>()

/** lastUsed 防抖写盘队列：username → debounce timer */
const persistentTokenSaveQueue = new Map<string, ReturnType<typeof setTimeout>>()

/** 触发防抖写盘，10s 内的高频更新只写一次 */
const scheduleSaveTokenConfig = (username: string) => {
  if (persistentTokenSaveQueue.has(username)) clearTimeout(persistentTokenSaveQueue.get(username)!)
  const timer = setTimeout(() => {
    persistentTokenSaveQueue.delete(username)
    // 从内存重建完整 config 并写盘
    const tokens: any[] = []
    for (const [, meta] of persistentTokenMeta) {
      if (persistentTokens.get(meta.token) === username) {
        tokens.push({ ...meta })
      }
    }
    // 同时保留已过期/禁用的 token（从文件读取合并）
    const existing = getUserTokenConfig(username)
    const existingNonActive = existing.tokens.filter(t => !persistentTokenMeta.has(t.token))
    const merged = [...existingNonActive, ...tokens]
    const config: UserTokenConfig = { ...existing, tokens: merged }
    try {
      const data = loadUserData(username)
      data.token = config
      saveUserData(username, data)
    } catch (err) {
      console.error('[凭证管理] 写盘失败:', err)
    }
  }, 10_000)
  persistentTokenSaveQueue.set(username, timer)
}

const getUserTokenConfig = (username: string): UserTokenConfig => {
  const token = loadUserData(username).token
  if (token && typeof token === 'object') {
    return {
      enabled: Boolean(token.enabled),
      tokens: Array.isArray(token.tokens) ? token.tokens : [],
    }
  }
  return { enabled: false, tokens: [] }
}

const saveUserTokenConfig = (username: string, config: UserTokenConfig) => {
  const data = loadUserData(username)
  data.token = config
  saveUserData(username, data)

  // 更新内存缓存（清理该用户旧条目）
  for (const [tk, name] of persistentTokens.entries()) {
    if (name === username) {
      persistentTokens.delete(tk)
      persistentTokenMeta.delete(tk)
    }
  }
  // 写入新的有效 token
  if (config.enabled) {
    for (const t of config.tokens) {
      if (!t.expiresAt || t.expiresAt > Date.now()) {
        persistentTokens.set(t.token, username)
        persistentTokenMeta.set(t.token, {
          name: t.name,
          token: t.token,
          disabled: t.disabled ?? false,
          expiresAt: t.expiresAt ?? undefined,
          lastUsed: t.lastUsed,
        })
      }
    }
  }
}

// 初始化加载所有用户的持久化 Token
setTimeout(() => {
  if (global.lx.config && global.lx.config.users) {
    global.lx.config.users.forEach((u: any) => saveUserTokenConfig(u.name, getUserTokenConfig(u.name)))
  }
}, 5000)

/**
 * 验证请求中的用户 Token（x-user-token header）。
 * 1. 优先验证内存 Session Token（网页登陆产生）
 * 2. 其次验证持久化 API Token（管理面板产生，需开启账户 Token 功能）
 * 返回已验证的用户名，或 null 表示未认证。
 */
export const verifyUserAuth = (req: IncomingMessage): string | null => {
  const token = req.headers['x-user-token'] as string
  if (token) {
    // 1. Session Token 验证
    const session = userSessions.get(token)
    if (session && global.lx.config.users.some(u => u.name === session.username) && Date.now() - session.createdAt <= USER_SESSION_TTL) {
      return session.username
    }

    // 2. 持久化 API Token 验证（全程走内存，不读磁盘）
    const persistentUsername = persistentTokens.get(token)
    if (persistentUsername && global.lx.config.users.some(u => u.name === persistentUsername)) {
      const meta = persistentTokenMeta.get(token)
      if (meta) {
        // 检查是否被禁用
        if (meta.disabled) {
          tokenLog.warn(`User ${persistentUsername} attempted to use DISABLED token: ${meta.name}`)
          return null
        }
        // 检查有效期
        if (!meta.expiresAt || meta.expiresAt > Date.now()) {
          // 仅更新内存中的 lastUsed，通过防抖延迟批量写盘
          meta.lastUsed = Date.now()
          scheduleSaveTokenConfig(persistentUsername)

          // 记录 Token 日志
          const ip = getIP(req)
          const masked = `${meta.token.slice(0, 6)}...${meta.token.slice(-4)}`
          tokenLog.info(`API Token [${meta.name}] (${masked}) used by ${persistentUsername} from ${ip} to access ${new URL(req.url || '/', 'http://localhost').pathname}`)

          return persistentUsername
        } else {
          // 已过期，从内存缓存移除
          persistentTokens.delete(token)
          persistentTokenMeta.delete(token)
        }
      }
    }

    return null // Token 存在但无效/过期
  }

  // 后端所有用户名密码明文校验逻辑
  /*
  const username = req.headers['x-user-name'] as string
  const password = req.headers['x-user-password'] as string
  if (username && password) {
    const user = global.lx.config.users.find((u: any) => u.name === username && u.password === password)
    if (user) return username
  }
  */

  return null
}

const revokeUserSessions = (username: string) => {
  for (const [token, session] of userSessions) if (session.username === username) userSessions.delete(token)
  for (const [token, session] of playerSessions) if (session.user === username) playerSessions.delete(token)
  for (const [token, owner] of persistentTokens) {
    if (owner === username) { persistentTokens.delete(token); persistentTokenMeta.delete(token) }
  }
  const stored = getUserTokenConfig(username)
  if (stored.enabled || stored.tokens.length) saveUserTokenConfig(username, { enabled: false, tokens: [] })
  const timer = persistentTokenSaveQueue.get(username)
  if (timer) clearTimeout(timer)
  persistentTokenSaveQueue.delete(username)
}

// Cookie fallback is restricted to read-only native media requests, not mutation APIs.
const verifyMediaUserAuth = (req: IncomingMessage): string | null => {
  const verified = verifyUserAuth(req)
  if (verified || req.headers['x-user-token']) return verified
  if (req.method !== 'GET' && req.method !== 'HEAD') return null
  const session = playerSessions.get(parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME])
  return session?.user && Date.now() - session.createdAt <= SESSION_TTL &&
    global.lx.config.users.some(u => u.name === session.user) ? session.user : null
}

const getCacheRequestUsername = (req: IncomingMessage): string | null => {
  const verified = verifyUserAuth(req)
  if (verified) return verified
  const requested = (req.headers['x-user-name'] as string) || ''
  if (!requested || requested === 'default' || requested === 'open' || requested === '_open') return '_open'
  return verifyUserAuth(req)
}

/** 定期清理过期用户 Token（每小时） */
setInterval(() => {
  const now = Date.now()
  // 清理内存 Session
  for (const [token, session] of userSessions) {
    if (now - session.createdAt > USER_SESSION_TTL) userSessions.delete(token)
  }
  // 清理加载到内存的过期 API Token（直接走内存 meta，不读磁盘）
  for (const [token, meta] of persistentTokenMeta) {
    if (meta.expiresAt && meta.expiresAt <= now) {
      persistentTokens.delete(token)
      persistentTokenMeta.delete(token)
    }
  }
}, 60 * 60 * 1000)
// ===== End User Session Token Store =====


const getMime = (filename: string) => {
  const ext = path.extname(filename).toLowerCase()
  const mimeTypes: Record<string, string> = {
    '.txt': 'text/plain',
    '.js': 'application/javascript',
    '.json': 'application/json',
    '.html': 'text/html',
    '.css': 'text/css',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.pdf': 'application/pdf',
    '.zip': 'application/zip',
    '.mp3': 'audio/mpeg',
    '.mp4': 'video/mp4',
  }
  return mimeTypes[ext] || 'application/octet-stream'
}

/**
 * 规范化歌曲信息，确保收藏列表中的 meta 属性在根节点也可用
 * 解决 SDK 无法识别收藏歌曲音质的问题
 */
const normalizeSongInfo = (songInfo: any) => {
  if (!songInfo) return songInfo
  const meta = songInfo.meta || {}

  // 1. 处理音质信息 (types / _types)
  if (!songInfo.types && meta) {
    songInfo.types = meta.qualitys || meta.types
  }
  if (!songInfo._types && meta) {
    songInfo._types = meta._qualitys || meta._types
  }

  // 2. 处理基础字段备用根节点映射
  if (!songInfo.albumName && meta.albumName) songInfo.albumName = meta.albumName
  if (!songInfo.albumId && meta.albumId) songInfo.albumId = meta.albumId
  if (!songInfo.img && meta.picUrl) songInfo.img = meta.picUrl
  if (!songInfo.name && meta.name) songInfo.name = meta.name
  if (!songInfo.singer && meta.singer) songInfo.singer = meta.singer
  if (!songInfo.source && meta.source) songInfo.source = meta.source
  if (!songInfo.interval && meta.interval) songInfo.interval = meta.interval

  // 3. 处理通用 ID 转换 (id -> songmid)
  if (!songInfo.songmid) {
    if (meta.songmid) {
      songInfo.songmid = meta.songmid
    } else if (meta.songId) {
      songInfo.songmid = meta.songId
    } else if (songInfo.id) {
      const sourcePrefix = `${songInfo.source}_`
      if (typeof songInfo.id === 'string' && songInfo.id.startsWith(sourcePrefix)) {
        songInfo.songmid = songInfo.id.slice(sourcePrefix.length)
      } else {
        songInfo.songmid = songInfo.id
      }
    }
  }

  // 4. 针对各平台 SDK 所需的特定字段进行补全
  switch (songInfo.source) {
    case 'wy': // 网易
      if (!songInfo.id && meta.songId) songInfo.id = Number(meta.songId)
      if (!songInfo.songmid && songInfo.id) songInfo.songmid = String(songInfo.id)
      break

    case 'kg': // 酷狗
      if (!songInfo.hash && meta.hash) songInfo.hash = meta.hash
      // 兼容某些 SDK 可能需要的 songmid 格式 (数字_哈希 或 仅哈Hash)
      break

    case 'tx': // 腾讯
      if (!songInfo.strMediaMid && meta.strMediaMid) songInfo.strMediaMid = meta.strMediaMid
      if (!songInfo.albumMid && meta.albumMid) songInfo.albumMid = meta.albumMid
      // 只有当 meta 中的 songId 是纯数字时才回填至 root.songId（保持数字类型），否则保持 undefined 触发 SDK 自动获取
      const metaSongId = String(meta.songId || '')
      if (/^\d+$/.test(metaSongId)) {
        songInfo.songId = Number(metaSongId)
      }
      break

    case 'mg': // 咪咕
      if (!songInfo.copyrightId && meta.copyrightId) songInfo.copyrightId = meta.copyrightId
      if (!songInfo.lrcUrl && meta.lrcUrl) songInfo.lrcUrl = meta.lrcUrl
      if (!songInfo.mrcUrl && meta.mrcUrl) songInfo.mrcUrl = meta.mrcUrl
      if (!songInfo.trcUrl && meta.trcUrl) songInfo.trcUrl = meta.trcUrl
      if (!songInfo.songId) songInfo.songId = songInfo.songmid
      break

    case 'kw': // 酷我
      // 已在步骤 3 中通用处理
      break
  }

  return songInfo
}

let status: LX.Sync.Status = {
  status: false,
  message: '',
  address: [],
  // code: '',
  devices: [],
}

let host = 'http://localhost'
const sseClients = new Set<http.ServerResponse>()
// 音乐解析进度 SSE 专属通道: requestId -> response
const musicProgressClients = new Map<string, http.ServerResponse>()

// const codeTools: {
//   timeout: NodeJS.Timer | null
//   start: () => void
//   stop: () => void
// } = {
//   timeout: null,
//   start() {
//     this.stop()
//     this.timeout = setInterval(() => {
//       void generateCode()
//     }, 60 * 3 * 1000)
//   },
//   stop() {
//     if (!this.timeout) return
//     clearInterval(this.timeout)
//     this.timeout = null
//   },
// }

const checkDuplicateClient = (newSocket: LX.Socket) => {
  for (const client of [...wss!.clients]) {
    if (client === newSocket || client.keyInfo.clientId != newSocket.keyInfo.clientId) continue
    syncLog.info('duplicate client', client.userInfo.name, client.keyInfo.deviceName)
    client.isReady = false
    for (const name of Object.keys(client.moduleReadys) as Array<keyof LX.Socket['moduleReadys']>) {
      client.moduleReadys[name] = false
    }
    client.close(SYNC_CLOSE_CODE.normal)
  }
}

const handleConnection = async (socket: LX.Socket, request: IncomingMessage) => {
  const queryData = new URL(request.url as string, host).searchParams
  const clientId = queryData.get('i')

  //   // if (typeof socket.handshake.query.i != 'string') return socket.disconnect(true)
  const userName = getUserName(clientId)
  if (!userName) {
    socket.close(SYNC_CLOSE_CODE.failed)
    return
  }
  const userSpace = getUserSpace(userName)
  const keyInfo = userSpace.dataManage.getClientKeyInfo(clientId)
  if (!keyInfo) {
    socket.close(SYNC_CLOSE_CODE.failed)
    return
  }
  const user = global.lx.config.users.find(u => u.name == userName)
  if (!user) {
    socket.close(SYNC_CLOSE_CODE.failed)
    return
  }
  keyInfo.lastConnectDate = Date.now()
  userSpace.dataManage.saveClientKeyInfo(keyInfo)
  //   // socket.lx_keyInfo = keyInfo
  socket.keyInfo = keyInfo
  socket.userInfo = user

  checkDuplicateClient(socket)

  try {
    await sync(socket)
  } catch (err) {
    // console.log(err)
    syncLog.warn(err)
    socket.close(SYNC_CLOSE_CODE.failed)
    return
  }
  status.devices.push(keyInfo)
  // handleConnection(io, socket)
  sendStatus(status)
  socket.onClose(() => {
    status.devices.splice(status.devices.findIndex(k => k.clientId == keyInfo.clientId), 1)
    sendStatus(status)
  })

  // console.log('connection', keyInfo.deviceName)
  accessLog.info('connection', user.name, keyInfo.deviceName)
  // console.log(socket.handshake.query)

  socket.isReady = true
}

const handleUnconnection = (userName: string) => {
  // console.log('unconnection')
  releaseUserSpace(userName)
}

const authConnection = (req: http.IncomingMessage, callback: (err: string | null | undefined, success: boolean) => void) => {
  // console.log(req.headers)
  // // console.log(req.auth)
  // console.log(req._query.authCode)
  authConnect(req).then(() => {
    callback(null, true)
  }).catch(err => {
    // console.log('WebSocket auth failed:', err.message)
    callback(null, false) // <--- 修改为传递 null, false
  })
}

let wss: LX.SocketServer | null

function noop() { }
function onSocketError(err: Error) {
  console.error(err)
}

const saveUsers = () => {
  const usersJsonPath = path.join(global.lx.dataPath, 'users.json')
  try {
    fs.writeFileSync(usersJsonPath, JSON.stringify(global.lx.config.users.map(u => ({
      name: u.name,
      password: u.password,
      maxSnapshotNum: u.maxSnapshotNum,
      'list.addMusicLocationType': u['list.addMusicLocationType'],
      enableCustomMusicDir: u.enableCustomMusicDir,
      customMusicDir: u.customMusicDir,
      allowOperateCustomMusicDir: u.allowOperateCustomMusicDir,
      allowWriteCustomMusicDir: u.allowWriteCustomMusicDir,
      enableAutoDownload: u.enableAutoDownload,
      disabled: u.disabled,
    })), null, 2))
    if (typeof global.lx.saveConfig === 'function') {
      global.lx.saveConfig()
    }
    return true
  } catch (err) {
    console.error('[用户管理] 保存 users.json 失败:', err)
    return false
  }
}

/** [新增] 服务器内部热重载数据 */
export const reloadServerData = async (strict = false) => {
  if (strict) for (const user of global.lx.config.users || []) releaseUserSpace(user.name, true)
  startupLog.info('Hot-reloading server data (users and config)...')

  // 1. 重新加载配置文件 (必须先加载基础配置)
  const configPath = global.lx.configPath || process.env.CONFIG_PATH || path.join(global.lx.dataPath, 'config.js')
  if (fs.existsSync(configPath)) {
    try {
      delete require.cache[require.resolve(configPath)]
      const rootConfig = require(configPath)

      // 合并除 users 以外的配置项
      for (const key of Object.keys(rootConfig)) {
        if (key !== 'users') {
          (global.lx.config as any)[key] = rootConfig[key]
        }
      }

      // 如果有 WebDAV 同步实例，手动同步其配置
      if (global.lx.webdavSync) {
        global.lx.webdavSync.updateConfig({
          enable: global.lx.config['webdav.enable'],
          url: global.lx.config['webdav.url'],
          username: global.lx.config['webdav.username'],
          password: global.lx.config['webdav.password'],
          syncPath: global.lx.config['webdav.syncPath'],
          backupPath: global.lx.config['webdav.backupPath'],
          retentionCount: global.lx.config['webdav.retentionCount'],
          retentionDays: global.lx.config['webdav.retentionDays'],
          interval: global.lx.config['sync.interval'],
          backupInterval: global.lx.config['sync.backupInterval'],
          types: getBackupTypes('webdav', global.lx.config as any),
          mirrorDeletes: global.lx.config['backup.webdav.mirrorDeletes'],
        })
      }
      // 刷新缓存位置映射，使 _open 等未自定义位置的用户回退到最新的全局 serverCacheLocation
      fileCache.invalidateUserCacheLocations()
      global.lx.rescheduleConfigBackup?.()
      startupLog.info(`Config re-loaded and merged from ${configPath}.`)
    } catch (err: any) {
      startupLog.error('Failed to reload config file:', err.message)
      if (strict) throw err
    }
  }

  // 2. 重新加载 users.json (users.json 权重更高，会覆盖 config.js 中的 users)
  const usersJsonPath = path.join(global.lx.dataPath, 'users.json')
  if (fs.existsSync(usersJsonPath)) {
    try {
      const usersRaw = fs.readFileSync(usersJsonPath, 'utf-8')
      const users = JSON.parse(usersRaw)
      if (Array.isArray(users)) {
        global.lx.config.users = users.map(u => ({
          ...u,
          dataPath: path.join(global.lx.userPath, getUserDirname(u.name))
        }))

        // 确保新加载的所有用户目录存在
        for (const user of global.lx.config.users) {
          if (!fs.existsSync(user.dataPath)) {
            fs.mkdirSync(user.dataPath, { recursive: true })
          }
        }
        startupLog.info(`Reloaded ${global.lx.config.users.length} users from users.json`)
      }
    } catch (err: any) {
      startupLog.error('Failed to reload users.json:', err.message)
      if (strict) throw err
    }
  }

  // 3. 重新初始化 User APIs (解决脚本源实时生效问题)
  try {
    await initUserApis()
    startupLog.info('User APIs re-initialized.')
  } catch (err: any) {
    startupLog.error('Failed to re-init user APIs:', err.message)
    if (strict) throw err
  }

  startVerifyScheduler()
  return true
}

const checkAndCreateDir = (p: string) => {
  try {
    if (!fs.existsSync(p)) {
      fs.mkdirSync(p, { recursive: true })
    }
  } catch (e: any) {
    if (e.code !== 'EEXIST') {
      console.error(`[系统] 创建目录失败 (${p}):`, e.message)
    }
  }
}

const readBody = async (req: IncomingMessage, maxBytes = Infinity) => await new Promise<string>((resolve, reject) => {
  const chunks: any[] = []
  let bytes = 0
  req.on('data', chunk => {
    bytes += Buffer.byteLength(chunk)
    if (bytes <= maxBytes) chunks.push(chunk)
    else if (chunks.length || bytes - Buffer.byteLength(chunk) <= maxBytes) {
      chunks.length = 0
      reject(Object.assign(new Error('Request body too large'), { status: 413 }))
    }
  })
  req.on('end', () => {
    resolve(Buffer.concat(chunks).toString('utf-8'))
  })
  req.on('error', reject)
})

// Opaque, short-lived capture intent, not a media authorization credential.
// Only a resolved named-account URL can request writes; allowlists and media
// auth are unchanged. Keep it in memory and never persist provider URLs.
type ReadThroughOffer = {
  owner: string; url: string; song: any; expires: number; cacheDir?: string; stagingDir?: string
}
const readThroughOffers = new Map<string, ReadThroughOffer>()
// Keep a small ceiling on concurrent filesystem checks. Do not reuse a stale
// "empty" verdict between songs, and do not hold playback for a slow NAS.
const readThroughDirectoryChecks = new Set<string>()
const readThroughEnabled = () => process.env.LX_READ_THROUGH_CACHE !== '0'
const issueReadThroughOffer = async (owner: string, audioUrl: string, song: any) => {
  if (!readThroughEnabled() ||
    !owner || ['.', '..', 'open', '_open', 'default'].includes(owner) || /[\\/:\0]/.test(owner) ||
    !global.lx.config.users.some(user => user.name === owner && !user.disabled) || !song.name || !song.singer || !song.interval || !/^https?:\/\//i.test(audioUrl) || audioUrl.length > 4096 ||
    !['tx', 'wy', 'kw', 'kg', 'mg'].includes(song.source)) return undefined
  const metadata = fileCache.extractSongMetadata(song)
  if (!metadata.id || metadata.id.length > 200 || [metadata.name, metadata.singer, metadata.album, metadata.interval]
    .some(value => typeof value !== 'string' || value.length > 512)) return undefined
  const nativeIds = fileCache.extractNativeIds(song)
  if (nativeIds && Object.values(nativeIds).some(value => value.length > 512)) return undefined
  const rawMediaMid = song.strMediaMid ?? song.meta?.strMediaMid
  if (metadata.source === 'tx' && (typeof rawMediaMid !== 'string' || !rawMediaMid || rawMediaMid.length > 512)) return undefined
  const now = Date.now()
  for (const [key, entry] of readThroughOffers) if (entry.expires <= now) readThroughOffers.delete(key)
  if (readThroughOffers.size >= 128 || readThroughDirectoryChecks.size >= 16 ||
    readThroughDirectoryChecks.has(owner) || Array.from(readThroughOffers.values()).some(entry => entry.owner === owner)) return undefined
  const cacheDir = fileCache.getCacheDir(owner, false, undefined, false)
  const stagingDir = path.join(cacheDir, fileCache.READ_THROUGH_STAGING_DIR)
  readThroughDirectoryChecks.add(owner)
  const checked = (async () => {
    try {
      await fs.promises.mkdir(cacheDir, { recursive: true })
      if (!(await fs.promises.lstat(cacheDir)).isDirectory()) return false
      try { await fs.promises.mkdir(stagingDir, { mode: 0o700 }) }
      catch (error: any) { if (error.code !== 'EEXIST') return false }
      const stage = await fs.promises.lstat(stagingDir)
      if (!stage.isDirectory() || (process.platform !== 'win32' && (stage.mode & 0o077) !== 0)) return false
      const handle = await fs.promises.opendir(stagingDir)
      try { return !await handle.read() }
      finally { await handle.close() }
    } catch { return false }
  })()
  let checkTimer: ReturnType<typeof setTimeout> | undefined
  try {
    const ready = await Promise.race([checked, new Promise<false>(resolve => {
      checkTimer = setTimeout(() => resolve(false), 50)
    })])
    if (!ready || cacheDir !== fileCache.getCacheDir(owner, false, undefined, false)) return undefined
  } finally {
    clearTimeout(checkTimer)
    // An outstanding filesystem operation still consumes its slot after timeout.
    void checked.then(() => readThroughDirectoryChecks.delete(owner))
  }
  const key = crypto.randomBytes(16).toString('hex')
  readThroughOffers.set(key, {
    owner, url: audioUrl, expires: Date.now() + 2 * 60_000, cacheDir, stagingDir,
    song: { id: metadata.id, source: metadata.source, name: metadata.name, singer: metadata.singer,
      albumName: metadata.album, interval: metadata.interval, meta: nativeIds },
  })
  return key
}

const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / Math.pow(1024, index)).toFixed(2)} ${units[index]}`
}

const getAudioRemoteSize = async (audioUrl: string): Promise<number | null> => {
  if (!/^https?:\/\//i.test(audioUrl)) return null

  const urlObj = new URL(audioUrl)
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Referer': urlObj.origin,
  }
  const options = {
    follow_max: 5,
    response_timeout: 8000,
    read_timeout: 8000,
    headers,
    // 音质探测抓的是音乐平台的音频地址，归 music 分类
    agent: await getProxyAgent(audioUrl, 'music'),
  }

  try {
    const resp = await needle('head', audioUrl, null, options)
    const size = getVerifiedAudioSize(resp.statusCode || 0, resp.headers || {})
    if (size) return size
  } catch (e: any) {
    console.warn(`[音质探测] HEAD 请求探测文件大小失败: ${e.message}`)
  }

  try {
    const resp = await needle('get', audioUrl, null, {
      ...options,
      headers: {
        ...headers,
        Range: 'bytes=0-0',
      },
    })
    return getVerifiedAudioSize(resp.statusCode || 0, resp.headers || {})
  } catch (e: any) {
    console.warn(`[音质探测] Range 分段探测文件大小失败: ${e.message}`)
  }

  return null
}

const AUTO_SOURCE_ORDER = ['wy', 'tx', 'kw', 'kg', 'mg']
const SOURCE_MATCH_CACHE_TTL = 60_000
const sourceMatchCache = new Map<string, { expiresAt: number, promise: Promise<any[]> }>()

const normalizeSongMatchText = (value: unknown) => String(value || '')
  .toLowerCase()
  .replace(/[（(\[].*?[）)\]]/g, '')
  .replace(/[\s\p{P}\p{S}]/gu, '')

const normalizeSongNameText = (value: unknown) => String(value || '')
  .toLowerCase()
  .replace(/[\s\p{P}\p{S}]/gu, '')

const splitSingerNames = (value: unknown) => String(value || '')
  .toLowerCase()
  .split(/[、，,&；;|/+]/)
  .map(normalizeSongMatchText)
  .filter(Boolean)

const isSingerMatch = (candidateSinger: unknown, targetSinger: unknown) => {
  const candidateText = normalizeSongMatchText(candidateSinger)
  const targetText = normalizeSongMatchText(targetSinger)
  if (!targetText) return true
  if (!candidateText) return false
  if (candidateText.includes(targetText) || targetText.includes(candidateText)) return true

  const candidateParts = splitSingerNames(candidateSinger)
  const targetParts = splitSingerNames(targetSinger)
  return candidateParts.some(candidatePart => targetParts.some(targetPart => (
    candidatePart.includes(targetPart) || targetPart.includes(candidatePart)
  )))
}

const getSongDurationSeconds = (value: unknown) => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 10000 ? Math.round(value / 1000) : Math.round(value)
  }

  const text = String(value || '').trim()
  if (!text) return 0
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const parsed = Number(text)
    return parsed > 10000 ? Math.round(parsed / 1000) : Math.round(parsed)
  }

  const parts = text.split(':').map(Number)
  if (parts.some(part => !Number.isFinite(part))) return 0
  if (parts.length === 2) return Math.round(parts[0] * 60 + parts[1])
  if (parts.length === 3) return Math.round(parts[0] * 3600 + parts[1] * 60 + parts[2])
  return 0
}

const VERSION_CONFLICT_PATTERNS: Array<{ tag: string; regex: RegExp }> = [
  { tag: 'live', regex: /\b(?:live|现场|演唱会|concert|unplugged)\b/i },
  { tag: 'dj', regex: /\b(?:dj|remix|mix|电音|串烧|慢摇|mashup)\b/i },
  { tag: 'instrumental', regex: /(?:伴奏|纯音乐|卡拉ok|\b(?:instrumental|karaoke|off\s*vocal)\b)/i },
  { tag: 'cover', regex: /(?:翻唱|\b(?:cover|tribute)\b)/i },
  { tag: 'speed', regex: /\b(?:sped\s*up|nightcore|slowed|reverb)\b/i },
]

const extractVersionTags = (name: unknown): Set<string> => {
  const text = String(name || '')
  const tags = new Set<string>()
  for (const { tag, regex } of VERSION_CONFLICT_PATTERNS) {
    if (regex.test(text)) tags.add(tag)
  }
  return tags
}

const hasVersionTagMismatch = (candidateName: unknown, targetName: unknown): boolean => {
  const cTags = extractVersionTags(candidateName)
  const tTags = extractVersionTags(targetName)
  for (const t of cTags) if (!tTags.has(t)) return true
  for (const t of tTags) if (!cTags.has(t)) return true
  return false
}

const getSongMatchScore = (candidate: any, target: any, strictMatch = false) => {
  const candidateName = normalizeSongNameText(candidate?.name)
  const targetName = normalizeSongNameText(target?.name)
  if (!candidateName || !targetName) return -1
  if (strictMatch) {
    if (candidateName !== targetName) return -1
    if (hasVersionTagMismatch(candidate?.name, target?.name)) return -1
  } else {
    if (!candidateName.includes(targetName) && !targetName.includes(candidateName)) return -1
  }
  if (!isSingerMatch(candidate?.singer, target?.singer)) return -1

  const candidateDuration = getSongDurationSeconds(candidate?.interval)
  const targetDuration = getSongDurationSeconds(target?.interval)
  let durationScore = 0
  if (candidateDuration > 0 && targetDuration > 0) {
    const durationDiff = Math.abs(candidateDuration - targetDuration)
    const maxDiff = strictMatch ? 4 : 8
    if (durationDiff > maxDiff) return -1
    durationScore = 8 - durationDiff
  }

  const nameScore = candidateName === targetName ? 20 : 10
  const candidateAlbum = normalizeSongMatchText(candidate?.albumName)
  const targetAlbum = normalizeSongMatchText(target?.albumName)
  const albumScore = candidateAlbum && targetAlbum && candidateAlbum === targetAlbum ? 3 : 0
  return nameScore + durationScore + albumScore
}

const findServerSourceMatches = async (songInfo: any, username: string, strictMatch = false) => {
  if (!songInfo?.name || !songInfo?.singer) return []

  const cacheKey = [
    username,
    songInfo.source,
    normalizeSongMatchText(songInfo.name),
    normalizeSongMatchText(songInfo.singer),
    getSongDurationSeconds(songInfo.interval),
    strictMatch ? 'strict' : 'normal',
  ].join(':')
  const now = Date.now()
  const cached = sourceMatchCache.get(cacheKey)
  if (cached && cached.expiresAt > now) return cached.promise

  for (const [key, value] of sourceMatchCache) {
    if (value.expiresAt <= now) sourceMatchCache.delete(key)
  }

  const searchSources = AUTO_SOURCE_ORDER.filter(source => (
    source !== songInfo.source && isSourceSupported(source, username) && musicSdk[source]?.musicSearch?.search
  ))
  const query = `${songInfo.name} ${songInfo.singer}`
  const search = Promise.all(searchSources.map(async source => {
    try {
      const searchData = await musicSdk[source].musicSearch.search(query, 1, 20)
      const list = Array.isArray(searchData?.list) ? searchData.list : []
      return list.map((item: any) => ({ ...item, source }))
    } catch (err: any) {
      console.warn(`[自动换源] 搜索 ${source} 失败: ${err?.message || err}`)
      return []
    }
  })).then(resultGroups => resultGroups.flat()
    .map(candidate => ({ candidate, score: getSongMatchScore(candidate, songInfo, strictMatch) }))
    .filter(item => item.score >= 0)
    .sort((a, b) => b.score - a.score)
    .map(item => item.candidate))

  // SDK searches are not all abortable. Bound the shared cache promise and evict
  // only this entry on timeout, so one stalled provider cannot poison later calls.
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<any[]>(resolve => {
    timer = setTimeout(() => {
      if (sourceMatchCache.get(cacheKey)?.promise === promise) sourceMatchCache.delete(cacheKey)
      resolve([])
    }, 5000)
  })
  const promise = Promise.race([search, timeout]).finally(() => clearTimeout(timer))
  sourceMatchCache.set(cacheKey, { expiresAt: now + SOURCE_MATCH_CACHE_TTL, promise })
  return promise
}

interface ServerSongResolveResult {
  url: string
  quality: string
  songInfo: any
  requestedSource?: string
  downloadSource?: string
  sourceName?: string
}

export interface ServerSongResolvePolicy {
  allowQualityFallback?: boolean
  sourceFallbackMode?: 'auto' | 'original_only' | 'preferred_order'
  preferredFallbackSources?: string[]
  fallbackPriority?: 'quality_first' | 'source_first'
  strictMatch?: boolean
}

const resolveServerSong = async (
  rawSongInfo: any,
  requestedQuality: string,
  username: string,
  allowQualityFallbackOrPolicy: boolean | ServerSongResolvePolicy,
): Promise<ServerSongResolveResult> => {
  const policy: ServerSongResolvePolicy = typeof allowQualityFallbackOrPolicy === 'boolean'
    ? { allowQualityFallback: allowQualityFallbackOrPolicy }
    : (allowQualityFallbackOrPolicy || {})
  const allowQualityFallback = policy.allowQualityFallback !== false
  const sourceFallbackMode = policy.sourceFallbackMode || 'auto'
  const fallbackPriority = policy.fallbackPriority || 'quality_first'
  const strictMatch = policy.strictMatch === true
  const preferredOrder = Array.isArray(policy.preferredFallbackSources)
    ? policy.preferredFallbackSources.map(s => String(s || '').trim()).filter(Boolean)
    : []

  const originalSong = normalizeSongInfo({ ...rawSongInfo })
  if (!originalSong?.source) throw new Error('Missing song source')

  const qualities = allowQualityFallback
    ? getDownloadQualityCandidates(requestedQuality)
    : [requestedQuality]
  const errors: string[] = []
  let downgradedFallback: ServerSongResolveResult | null = null
  // Once the original attempt ends, all alternative search/resolution shares one budget.
  let alternativeDeadline = 0
  let alternativeExpired = false
  const withinBudget = async <T>(work: () => Promise<T>): Promise<T> => {
    if (!alternativeDeadline) return work()
    if (alternativeExpired || Date.now() >= alternativeDeadline) throw new Error('Alternative source deadline exceeded')
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([work(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          alternativeExpired = true
          reject(new Error('Alternative source deadline exceeded'))
        }, Math.max(0, alternativeDeadline - Date.now()))
      })])
    } finally {
      clearTimeout(timer)
    }
  }

  const tryCandidates = async (quality: string, rawCandidates: any[]) => {
    for (const rawCandidate of rawCandidates) {
      if (alternativeExpired || (alternativeDeadline && Date.now() >= alternativeDeadline)) return null
      const candidate = normalizeSongInfo({ ...rawCandidate })
      const source = candidate?.source
      if (!source || !isSourceSupported(source, username)) continue

      try {
        const result = await withinBudget(() => callUserApiGetMusicUrl(source, candidate, quality, username, undefined, true))
        if (!result?.url) throw new Error('audio source returned no URL')
        const resolved = {
          url: result.url,
          quality: result.type || quality,
          songInfo: candidate,
          requestedSource: originalSong.source,
          downloadSource: fileCache.detectDownloadSource(result.url, source),
          sourceName: result.sourceName,
        }
        if (result.isLossyDowngrade) {
          downgradedFallback ??= resolved
          continue
        }
        return resolved
      } catch (err: any) {
        errors.push(`${source}/${quality}: ${err?.message || 'resolve failed'}`)
      }
    }
    return null
  }

  const originalResult = await tryCandidates(requestedQuality, [originalSong])
  if (originalResult) return originalResult

  // 1) 同平台降音质优先（或禁止跨平台换源时）：先尝试原平台的降级音质
  if (allowQualityFallback && (sourceFallbackMode === 'original_only' || fallbackPriority === 'source_first')) {
    for (const quality of qualities.slice(1)) {
      const sameSourceFallback = await tryCandidates(quality, [originalSong])
      if (sameSourceFallback) return sameSourceFallback
    }
  }

  if (sourceFallbackMode === 'original_only') {
    if (downgradedFallback) return downgradedFallback
    const strictSuffix = allowQualityFallback ? '' : `（严格目标音质 ${requestedQuality}，已禁止降级）`
    throw new Error(`已限制仅原平台(${originalSong.source})下载${strictSuffix}：${errors.join('; ') || '无可用音源'}`)
  }

  alternativeDeadline = Date.now() + 8000
  let matches: any[] = []
  try {
    matches = await withinBudget(() => findServerSourceMatches(originalSong, username, strictMatch))
  } catch (err: any) {
    errors.push(err?.message || 'Alternative source search failed')
  }

  if (sourceFallbackMode === 'preferred_order') {
    if (preferredOrder.length === 0) {
      matches = []
    } else {
      const rankMap = new Map(preferredOrder.map((src, idx) => [src, idx]))
      matches = matches
        .filter(m => rankMap.has(String(m?.source || '')))
        .sort((a, b) => (rankMap.get(String(a?.source || '')) ?? 999) - (rankMap.get(String(b?.source || '')) ?? 999))
    }
  }

  const switchedResult = await tryCandidates(requestedQuality, matches)
  if (switchedResult) return switchedResult

  for (const quality of qualities.slice(1)) {
    const candidates = fallbackPriority === 'source_first' ? matches : [originalSong, ...matches]
    const fallbackResult = await tryCandidates(quality, candidates)
    if (fallbackResult) return fallbackResult
  }

  if (downgradedFallback) return downgradedFallback
  throw new Error(`No downloadable source found (${errors.join('; ')})`)
}

const isPathInside = (child: string, parent: string): boolean => {
  const resolvedParent = path.resolve(parent)
  const resolvedChild = path.resolve(child)
  if (resolvedChild === resolvedParent) return true
  const withSep = resolvedParent.endsWith(path.sep) ? resolvedParent : resolvedParent + path.sep
  return resolvedChild.startsWith(withSep)
}

const serveStatic = (req: IncomingMessage, res: http.ServerResponse, filePath: string, contentType = getMime(filePath)) => {
  // Prevent path traversal: ensure the resolved file path stays within staticPath
  if (!isPathInside(filePath, global.lx.staticPath)) {
    res.writeHead(403)
    res.end('Forbidden')
    return
  }

  try {
    const stats = fs.statSync(filePath)
    const mtime = stats.mtime.getTime()
    const etag = `W/"${stats.size}-${mtime}"`
    const lastModified = stats.mtime.toUTCString()

    // Check Cache Validity (Conditional Requests)
    if (req.headers['if-none-match'] === etag || req.headers['if-modified-since'] === lastModified) {
      res.writeHead(304)
      res.end()
      return
    }

    fs.readFile(filePath, (err, content) => {
      if (err) {
        if (err.code === 'ENOENT') {
          res.writeHead(404)
          res.end('Not Found')
        } else {
          res.writeHead(500)
          res.end('Server Error')
        }
      } else {
        res.writeHead(200, {
          'Content-Type': contentType,
          'ETag': etag,
          'Last-Modified': lastModified,
          'Cache-Control': 'no-cache, must-revalidate', // Force browser to revalidate every time
          'Pragma': 'no-cache',
          'Expires': '0',
        })
        res.end(content, 'utf-8')
      }
    })
  } catch (err: any) {
    if (err.code === 'ENOENT') {
      res.writeHead(404)
      res.end('Not Found')
    } else {
      res.writeHead(500)
      res.end('Server Error')
    }
  }
}

const handleCastRequest = createCastHandler(req => {
  const headers: IncomingMessage['headers'] = {}
  for (const key of ['cookie', 'x-user-name', 'x-user-token', 'x-frontend-auth']) {
    if (typeof req.headers[key] === 'string') headers[key] = req.headers[key]
  }
  const saved = { headers, url: '/api/music/cast/session', socket: req.socket } as IncomingMessage
  const allowed = () => {
    if (headers['x-frontend-auth'] && headers['x-frontend-auth'] === global.lx.config['admin.password']) return true
    const user = verifyUserAuth(saved)
    if (headers['x-user-token'] && !user) return false
    if (global.lx.config['player.enableAuth'] && !checkPlayerAuth(saved)) return false
    return !global.lx.config['user.enablePublicRestriction'] || !!user ||
      (!!global.lx.config['player.enableAuth'] && checkPlayerAuth(saved))
  }
  if (!allowed()) return null
  const sessionId = parseCookies(headers.cookie)[SESSION_COOKIE_NAME]
  const session = sessionId ? playerSessions.get(sessionId) : undefined
  const validSession = session && Date.now() - session.createdAt <= SESSION_TTL ? session : undefined
  return { owner: verifyUserAuth(saved) || validSession?.user || (validSession ? sessionId : 'public'), headers, valid: allowed }
})

const cpuMonitor = createCpuMonitor()

const handleStartServer = async (port = 9527, ip = '0.0.0.0') => await new Promise((resolve, reject) => {
  remasterStaging.initialize()
  const httpServer = http.createServer(async (req, res) => {
    try {
    // CORS 跨域处理
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, DELETE, PATCH, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', '*')
    res.setHeader('Access-Control-Allow-Private-Network', 'true')

    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    const ip = getIP(req)
    if (await handleCastRequest(req, res)) return
    // Cast requests may resolve to a local media URL; scope the final resource.
    return await withCacheBrowseLocation(req.url || '/', async () => {
    const urlObj = new URL(req.url ?? '', `http://${req.headers.host}`)
    accessLog.info(`${req.method} ${urlObj.pathname} from ${ip}`)
    const pathname = urlObj.pathname
    if (global.lx.restoreMaintenance && !pathname.startsWith('/api/openlist/restore') && !pathname.startsWith('/api/webdav/restore') && !['/api/health', '/api/restart', '/api/admin/verify', '/api/config', '/api/status', '/api/backup/status'].includes(pathname) && (pathname.startsWith('/api/') || !['GET', 'HEAD'].includes(req.method || ''))) {
      res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '5' })
      res.end(JSON.stringify({ error: '恢复已进入维护状态，请重启服务后继续操作' })); return
    }
    if (global.lx.restoreMaintenance && pathname === '/api/config' && req.method !== 'GET') {
      res.writeHead(503); res.end('恢复维护期间不能保存配置，请先重启服务'); return
    }

    // 读取路径配置（每次请求都重新读取，保存后立刻生效）
    const normalizePath = (p: string) => (p || '').replace(/\/+$/, '')
    const playerPath = global.lx.config['player.path'] ?? '/'
    const adminPath = global.lx.config['admin.path'] ?? '/admin'
    // [修复] Subsonic 访问路径可配置；此前这里只排除写死的 /rest/，
    // 而本段判断先于下方的 Subsonic 路由执行，导致自定义 subsonic.path 会被当成播放器请求、后端接口整个失效。
    const subsonicPath = normalizePath(global.lx.config['subsonic.path'] || '/rest') || '/rest'
    const isSubsonicRequest = pathname === subsonicPath || pathname.startsWith(subsonicPath + '/')
    if (global.lx.restoreMaintenance && isSubsonicRequest) { res.writeHead(503); res.end('恢复维护中，请重启服务'); return }

    // [修复] 判断是否为 LX 同步客户端协议路由 (如 /hello, /id, /ah 以及 /<username>/hello, /<username>/ah 等)
    const isSyncProtocolRequest = /^\/([^/]+\/)?(hello|id|ah)$/.test(pathname)

    // 映射播放器逻辑 (无论是自定义路径还是前端硬编码的 /music/)
    const isPlayerRequest = (playerPath === '/' || playerPath === '')
      ? (pathname === '/' || (!pathname.startsWith('/api/') && !isSyncProtocolRequest && pathname !== '/js/config.js' && !isSubsonicRequest && (adminPath === '' || (pathname !== adminPath && !pathname.startsWith(adminPath + '/')))))
      : (pathname.startsWith(playerPath + '/') || pathname === playerPath)

    // [新增] 根静态资源 (icon.svg / favicon.ico / manifest.json)
    if (pathname === '/icon.svg' || pathname === '/favicon.ico' || pathname === '/manifest.json') {
      const filePath = path.join(global.lx.staticPath, pathname.slice(1))
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        serveStatic(req, res, filePath)
        return
      }
    }

    // [新增] 映射管理后台逻辑
    const isAdminRequest = adminPath && (pathname.startsWith(adminPath + '/') || pathname === adminPath)

    if (isAdminRequest) {
      if (pathname === adminPath) {
        res.writeHead(301, { 'Location': pathname + '/' })
        res.end()
        return
      }
      const subPath = pathname.slice(adminPath.length)
      let targetPath = ''
      if (subPath === '/' || subPath === '') {
        targetPath = 'index.html'
      } else {
        targetPath = subPath.startsWith('/') ? subPath.slice(1) : subPath
      }
      const filePath = path.join(global.lx.staticPath, targetPath)
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        serveStatic(req, res, filePath)
        return
      }
    }

    const isLegacyPlayerAsset = playerPath !== '/music' && (
      pathname.startsWith('/music/assets/') ||
      pathname.startsWith('/music/css/') ||
      pathname.startsWith('/music/js/') ||
      pathname.startsWith('/music/fonts/') ||
      pathname.startsWith('/music/img/') ||
      pathname === '/music/manifest.json' ||
      pathname === '/music/sw.js' ||
      pathname === '/music/about.md'
    )

    if (isPlayerRequest || isLegacyPlayerAsset) {
      const activePrefix = isPlayerRequest ? playerPath : '/music'
      const normalizedPrefix = (activePrefix === '/' || activePrefix === '') ? '' : activePrefix.replace(/\/+$/, '')
      // 白名单：登录页、静态资源无需认证
      const isLoginPage = pathname === `${normalizedPrefix}/login` || pathname === `${normalizedPrefix}/login.html`
      const isPublicAsset = pathname.startsWith(`${normalizedPrefix}/assets/`) ||
        pathname.startsWith(`${normalizedPrefix}/css/`) ||
        pathname.startsWith(`${normalizedPrefix}/js/`) ||
        pathname.startsWith(`${normalizedPrefix}/fonts/`) ||
        pathname.startsWith(`${normalizedPrefix}/img/`) ||
        pathname === `${normalizedPrefix}/manifest.json` ||
        pathname === `${normalizedPrefix}/sw.js` ||
        isLegacyPlayerAsset

      // 认证检查
      if (!isLoginPage && !isPublicAsset && global.lx.config['player.enableAuth']) {
        if (!checkPlayerAuth(req)) {
          res.writeHead(302, { 'Location': `${normalizedPrefix}/login` })
          res.end()
          return
        }
      }

      // 规范化物理路径
      let targetPath = pathname
      // 将请求路径中的前缀映射到真实的 /music 物理目录
      if (pathname === activePrefix && activePrefix !== '/') {
        res.writeHead(301, { 'Location': pathname + '/' })
        res.end()
        return
      }

      // [PWA 适配] 动态生成播放器的 manifest.json，自动匹配当前 playerPath
      if (pathname === `${normalizedPrefix}/manifest.json` || (isLegacyPlayerAsset && pathname === '/music/manifest.json')) {
        const manifestFilePath = path.join(global.lx.staticPath, 'music', 'manifest.json')
        try {
          const raw = fs.readFileSync(manifestFilePath, 'utf-8')
          const manifest = JSON.parse(raw)
          // 规范化当前播放器的 base URL（必须以 / 结尾）
          const effectivePlayerBase = (playerPath === '/' || playerPath === '') ? '/' : `${playerPath.replace(/\/+$/, '')}/`
          manifest.start_url = effectivePlayerBase
          manifest.scope = effectivePlayerBase
          // 图标使用相对于当前有效根路径或者播放器物理路径的地址
          if (Array.isArray(manifest.icons)) {
            manifest.icons = manifest.icons.map((icon: any) => ({
              ...icon,
              src: icon.src ? (icon.src.startsWith('http') ? icon.src : `${effectivePlayerBase}${icon.src.replace(/^\.\//, '')}`) : icon.src
            }))
          }
          res.writeHead(200, {
            'Content-Type': 'application/manifest+json; charset=utf-8',
            'Cache-Control': 'no-cache, no-store, must-revalidate',
          })
          res.end(JSON.stringify(manifest, null, 2))
          return
        } catch { }
      }

      const subPath = pathname.slice(normalizedPrefix.length)
      if (subPath === '/' || subPath === '') {
        targetPath = 'music/index.html'
      } else if (isLoginPage) {
        targetPath = 'music/login.html'
      } else {
        // [优化] 如果根路径是播放器，且请求已经包含 /music/ 前缀，则不再重复叠加
        if ((activePrefix === '/' || activePrefix === '') && subPath.startsWith('/music/')) {
          targetPath = subPath.slice(1)
        } else {
          targetPath = path.posix.join('music', subPath.startsWith('/') ? subPath.slice(1) : subPath)
        }
      }

      // DSP impulse data is fetched by JavaScript, not offered as downloadable audio.
      const impulse = /^music\/assets\/medias\/filters\/([a-z0-9_-]+)\.ir$/.exec(targetPath)
      if (impulse) {
        res.setHeader('X-Content-Type-Options', 'nosniff')
        serveStatic(req, res, path.join(global.lx.staticPath, 'music/assets/medias/filters', `${impulse[1]}.wav`), 'application/octet-stream')
        return
      }
      const filePath = path.join(global.lx.staticPath, targetPath)
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        serveStatic(req, res, filePath)
        return
      }
    }

    // [动态配置注入] 优先拦截 /js/config.js 请求，确保后端配置能注入到前端 window.CONFIG
    if (pathname === '/js/config.js') {
      const { version, buildHash } = getBuildInfo(global.lx.staticPath)

      // 构造前端配置 暴露给前端
      const frontendConfig = {
        version,
        buildHash,
        serverName: global.lx.config.serverName,
        disableTelemetry: global.lx.config.disableTelemetry || false,
        'proxy.enabled': global.lx.config['proxy.enabled'],
        'user.enablePath': global.lx.config['user.enablePath'],
        'user.enableRoot': global.lx.config['user.enableRoot'],
        'user.enablePublicRestriction': global.lx.config['user.enablePublicRestriction'] || false,
        'user.enablePublicNonAdminBrowserDownload': global.lx.config['user.enablePublicNonAdminBrowserDownload'] ?? true,
        'user.enablePublicNonAdminServerCache': global.lx.config['user.enablePublicNonAdminServerCache'] ?? false,
        'user.enableLoginCacheRestriction': global.lx.config['user.enableLoginCacheRestriction'] || false,
        'user.enableCacheSizeLimit': global.lx.config['user.enableCacheSizeLimit'] || false,
        'user.cacheSizeLimit': global.lx.config['user.cacheSizeLimit'] || 2000,
        maxSnapshotNum: global.lx.config.maxSnapshotNum,
        'list.addMusicLocationType': global.lx.config['list.addMusicLocationType'],
        'player.name': global.lx.config['player.name'] || 'LX Music Web',
        'player.enableAuth': global.lx.config['player.enableAuth'] || false,
        port: global.lx.config.port,
        bindIP: global.lx.config.bindIP,
        'admin.path': global.lx.config['admin.path'] ?? '/admin',
        'player.path': global.lx.config['player.path'] ?? '/',
      }

      const configJs = `window.CONFIG = ${JSON.stringify(frontendConfig, null, 2)};`
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
      })
      res.end(configJs)
      return
    }

    // [管理界面]
    const effectiveAdminPath = adminPath || '/'
    const isAdminPath = (pathname === effectiveAdminPath || pathname === effectiveAdminPath + '/' || pathname === effectiveAdminPath + '/index.html')

    if (isAdminPath) {
      const rootHtmlPath = path.join(global.lx.staticPath, 'index.html')
      if (fs.existsSync(rootHtmlPath)) {
        serveStatic(req, res, rootHtmlPath)
        return
      }
    }

    // 注意：如果设置了 adminPath，则不允许通过 / 直接访问后台资源文件，除非它是公共资源
    if (!pathname.startsWith('/api/')) {
      const generalFilePath = path.join(global.lx.staticPath, pathname)
      // 禁止绕过 adminPath 直接访问后台 index.html
      if (pathname === '/' || pathname === '/index.html') {
        if (adminPath !== '' && playerPath !== '/') {
          res.writeHead(404)
          res.end('Not Found')
          return
        }
      }

      if (fs.existsSync(generalFilePath) && fs.statSync(generalFilePath).isFile()) {
        serveStatic(req, res, generalFilePath)
        return
      }
    }

    // [Subsonic API]
    const subsonicEnable = global.lx.config['subsonic.enable']
    if (subsonicEnable && isSubsonicRequest) {
      const { subsonicHandler } = require('./integrations/subsonic')
      return subsonicHandler.handleRequest(req, res, urlObj)
    }


    if (pathname.startsWith('/api/')) {
      if (pathname === '/api/health' && (req.method === 'GET' || req.method === 'HEAD')) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        res.end(req.method === 'HEAD' ? undefined : '{"status":"ok"}')
        return
      }


      if (pathname === '/api/login' && req.method === 'POST') {
        void readBody(req).then(body => {
          try {
            const { password } = JSON.parse(body)
            if (password === global.lx.config['admin.password']) {
              loginLog.info(`Admin login success from ${ip}`)
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: true }))
            } else {
              loginLog.warn(`Admin login failed from ${ip}`)
              res.writeHead(401, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false }))
            }
          } catch (e) {
            res.writeHead(400)
            res.end('Bad Request')
          }
        })
        return
      }



      // [新增] 获取服务器状态
      if (pathname === '/api/backup/status' && req.method === 'GET') {
        if (req.headers['x-frontend-auth'] !== global.lx.config['admin.password']) { res.writeHead(401); res.end('Unauthorized'); return }
        try {
          const config = global.lx.config
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify({ success: true, maintenance: global.lx.restoreMaintenance === true,
            webdav: config['webdav.enable'] ? global.lx.webdavSync?.getRuntimeStatus() : null,
            openlist: config['openlist.enable'] ? getOpenlistRuntimeStatus() : null }))
        } catch (error: any) { res.writeHead(500); res.end(JSON.stringify({ success: false, message: error.message })) }
        return
      }

      if (pathname === '/api/status' && req.method === 'GET') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        const {
          totalMemory: totalMem,
          freeMemory: freeMem,
          processRss,
          systemMemoryUsage,
          processMemoryUsage,
        } = getMemoryStats()
        const { cpuUsage, processCpuUsage } = cpuMonitor.sample()

        const status = {
          users: global.lx.config.users.length,
          devices: wss?.clients.size ?? 0,
          uptime: process.uptime(),
          memory: processRss,
          totalMemory: totalMem,
          freeMemory: freeMem,
          systemMemoryUsage,
          processMemoryUsage,
          cpuUsage,
          processCpuUsage,
          osUptime: os.uptime(),
          cpus: os.cpus().length,
          cpuModel: os.cpus()[0]?.model || 'Unknown',
          cpuSpeed: os.cpus()[0]?.speed || 0,
          isWebDAVConfigured: !!(global.lx.config['webdav.url'] && global.lx.config['webdav.url'].trim() !== '' && global.lx.config['webdav.enable']),
          restoreMaintenance: global.lx.restoreMaintenance === true,
          sourcesCount: getLoadedApisCount ? getLoadedApisCount() : 0,
          nodeVersion: process.version,
          platform: `${os.type()} ${os.arch()}`,
        }

        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          'Pragma': 'no-cache',
          'Expires': '0'
        })
        res.end(JSON.stringify(status))
        return
      }

      if (pathname === '/api/dashboard/overview' && req.method === 'GET') {
        if (req.headers['x-frontend-auth'] !== global.lx.config['admin.password']) { res.writeHead(401); res.end('Unauthorized'); return }
        const cfg: any = global.lx.config
        const now = Date.now()
        const HOURS = 12
        const buckets = Array.from({ length: HOURS }, (_, k) => ({ t: now - (HOURS - 1 - k) * 3600000, info: 0, warn: 0, error: 0 }))
        const totals = { info: 0, warn: 0, error: 0 }
        const recent: Array<{ time: string, level: string, msg: string }> = []
        try {
          const file = path.join(global.lx.logPath, 'app.log')
          const fd = fs.openSync(file, 'r')
          const size = fs.fstatSync(fd).size
          const len = Math.min(size, 512 * 1024)
          const buf = Buffer.alloc(len)
          fs.readSync(fd, buf, 0, len, size - len)
          fs.closeSync(fd)
          for (const line of buf.toString('utf8').split(/\r?\n/)) {
            const m = line.match(/^\[([^\]]+)\]\s+\[?(INFO|WARN|WARNING|ERROR)\]?\s+(.*)$/)
            if (!m) continue
            const lv = m[2] === 'ERROR' ? 'error' : m[2] === 'INFO' ? 'info' : 'warn'
            const ts = new Date(m[1]).getTime()
            if (Number.isNaN(ts) || now - ts > 24 * 3600000) continue
            totals[lv as 'info']++
            const idx = HOURS - 1 - Math.floor((now - ts) / 3600000)
            if (idx >= 0 && idx < HOURS) (buckets[idx] as any)[lv]++
            if (lv !== 'info') { recent.push({ time: m[1], level: lv, msg: m[3].slice(0, 200) }); if (recent.length > 8) recent.shift() }
          }
        } catch { /* log file may not exist */ }
        let disk: any = null
        try {
          const s: any = (fs as any).statfsSync(global.lx.dataPath)
          disk = { total: s.blocks * s.bsize, free: s.bavail * s.bsize }
        } catch { /* statfs unsupported */ }
        const mu = process.memoryUsage()
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        res.end(JSON.stringify({
          success: true,
          logs: { totals, buckets: buckets.map(b => ({ t: b.t, info: b.info, warn: b.warn, error: b.error })), recent: recent.reverse() },
          disk,
          heap: { used: mu.rss, total: os.totalmem(), external: mu.external },
          services: {
            webdav: !!cfg['webdav.enable'], openlist: !!cfg['openlist.enable'],
            publicFavorites: !!cfg['user.enablePublicFavorites'], maintenance: global.lx.restoreMaintenance === true,
          },
          node: process.version, pid: process.pid,
        }))
        return
      }
      if (pathname === '/api/users') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }
        if (req.method === 'GET') {
          // 统计各个用户的在线同步设备数 (通过 WebSocket 活跃客户端)
          const onlineUserDeviceCounts: Record<string, number> = {}
          if (wss) {
            for (const client of (wss.clients as Set<any>)) {
              const uName = client.userInfo?.name
              if (uName && client.readyState === 1) {
                onlineUserDeviceCounts[uName] = (onlineUserDeviceCounts[uName] || 0) + 1
              }
            }
          }

          // 修改：返回包含在线状态、密码及自定义目录配置的用户列表
          const users = global.lx.config.users.map(u => ({
            name: u.name,
            password: u.password,
            enableCustomMusicDir: u.enableCustomMusicDir ?? false,
            customMusicDir: u.customMusicDir || '',
            allowOperateCustomMusicDir: u.allowOperateCustomMusicDir ?? false,
            allowWriteCustomMusicDir: u.allowWriteCustomMusicDir ?? false,
            enableAutoDownload: u.enableAutoDownload ?? false,
            disabled: u.disabled ?? false,
            online: (onlineUserDeviceCounts[u.name] || 0) > 0,
            onlineDevices: onlineUserDeviceCounts[u.name] || 0,
          }))
          if (global.lx.config['user.enablePublicFavorites']) {
            users.unshift({ name: '_open', password: '', enableCustomMusicDir: false, customMusicDir: '', allowOperateCustomMusicDir: false, allowWriteCustomMusicDir: false, enableAutoDownload: false, disabled: false, online: false, onlineDevices: 0 })
          }
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-cache, no-store, must-revalidate'
          })
          res.end(JSON.stringify(users))
          return
        }
        if (req.method === 'POST') {
          void readBody(req).then(body => {
            try {
              const { name, password } = JSON.parse(body)
              if (!name || !password) {
                res.writeHead(400)
                res.end('Missing name or password')
                return
              }
              if (global.lx.config.users.some(u => u.name === name)) {
                res.writeHead(409)
                res.end('User already exists')
                return
              }

              // eslint-disable-next-line @typescript-eslint/no-var-requires
              const { getUserDirname } = require('@/user')
              const dataPath = path.join(global.lx.userPath, getUserDirname(name))
              checkAndCreateDir(dataPath)

              global.lx.config.users.push({
                name,
                password,
                dataPath,
              })
              saveUsers()

              res.writeHead(200)
              res.end(JSON.stringify({ success: true }))
            } catch (e) {
              res.writeHead(500)
              res.end('Server Error')
            }
          })
          return
        }
        if (req.method === 'PUT') {
          void readBody(req).then(body => {
            try {
              const { name, newName, password, enableCustomMusicDir, customMusicDir, allowOperateCustomMusicDir, allowWriteCustomMusicDir, enableAutoDownload, disabled } = JSON.parse(body)
              if (!name) {
                res.writeHead(400)
                res.end('Missing required fields')
                return
              }
              const userIdx = global.lx.config.users.findIndex(u => u.name === name)
              if (userIdx === -1) {
                res.writeHead(404)
                res.end('User not found')
                return
              }

              const user = global.lx.config.users[userIdx]

              const handleFinalUpdate = () => {
                const oldEnabled = !!user.enableCustomMusicDir
                const oldCustomDir = (user.customMusicDir || '').trim()

                if (password) {
                  revokeUserSessions(user.name)
                  user.password = password
                }
                if (enableCustomMusicDir !== undefined) user.enableCustomMusicDir = !!enableCustomMusicDir
                if (customMusicDir !== undefined) {
                  const trimmedMusicDir = String(customMusicDir).trim()
                  if (trimmedMusicDir) {
                    if (/[<>"|?*]/.test(trimmedMusicDir)) {
                      res.writeHead(422, { 'Content-Type': 'application/json' })
                      res.end(JSON.stringify({ success: false, error: '自定义音乐目录包含非法字符 (< > " | ? *)' }))
                      return
                    }
                    try {
                      fs.mkdirSync(trimmedMusicDir, { recursive: true })
                      fs.accessSync(trimmedMusicDir, fs.constants.R_OK)
                    } catch (e: any) {
                      res.writeHead(422, { 'Content-Type': 'application/json' })
                      res.end(JSON.stringify({ success: false, error: `自定义音乐目录无效或无法访问 (${trimmedMusicDir}): ${e.message || e}` }))
                      return
                    }
                  }
                  user.customMusicDir = trimmedMusicDir
                }
                if (allowOperateCustomMusicDir !== undefined) user.allowOperateCustomMusicDir = !!allowOperateCustomMusicDir
                if (allowWriteCustomMusicDir !== undefined) user.allowWriteCustomMusicDir = !!allowWriteCustomMusicDir
                if (enableAutoDownload !== undefined) user.enableAutoDownload = !!enableAutoDownload
                if (disabled !== undefined) user.disabled = !!disabled
                saveUsers()

                // 检测是否需要自动迁移该用户的同步下载歌曲
                try {
                  const newEnabled = !!user.enableCustomMusicDir
                  const newCustomDir = (user.customMusicDir || '').trim()
                  const syncData = getSyncDownloadData(user.name)

                  if (syncData.storageLocation === 'custom') {
                    if (oldEnabled && !newEnabled) {
                      // 关闭了自定义目录：自动将文件从旧自定义目录迁回根目录 (root)
                      console.log(`[用户管理] 用户 ${user.name} 自定义目录已被禁用，正在将同步歌曲从 ${oldCustomDir} 迁回根目录...`)
                      migrateSyncStorage(user.name, 'root', { overrideOldCustomDir: oldCustomDir })
                    } else if (newEnabled && oldCustomDir && newCustomDir && oldCustomDir !== newCustomDir) {
                      // 更改了自定义目录路径：自动将文件从旧自定义目录迁移到新自定义目录
                      console.log(`[用户管理] 用户 ${user.name} 自定义目录路径发生变更 (${oldCustomDir} -> ${newCustomDir})，正在迁移同步歌曲...`)
                      migrateSyncStorage(user.name, 'custom', { overrideOldCustomDir: oldCustomDir, overrideNewCustomDir: newCustomDir })
                    }
                  }
                } catch (migErr: any) {
                  console.error(`[用户管理] 用户 ${user.name} 自动迁移同步歌曲失败:`, migErr.message || migErr)
                }

                res.writeHead(200, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: true }))
              }

              if (newName && newName !== name) {
                if (global.lx.config.users.some(u => u.name === newName)) {
                  res.writeHead(409)
                  res.end('New username already exists')
                  return
                }

                console.log(`[用户管理] 正在重命名用户 ${name} 为 ${newName}...`)

                // 1. 断开该用户的连接
                if (wss) {
                  for (const client of wss.clients) {
                    if (client.userInfo?.name === name) client.close(SYNC_CLOSE_CODE.normal)
                  }
                }

                // 2. 释放内存中的用户空间 (清除缓存) 并锁定，防止重命名期间被重新初始化
                revokeUserSessions(name)
                renameUserSpace(name)

                // 3. 稍作延迟等待 Socket 释放和可能的异步操作完成 (Windows 友好)
                // 增加到 500ms 以确保稳定性
                setTimeout(() => {
                  try {
                    // 4. 迁移物理数据
                    migrateUserData(name, newName)

                    // 5. 更新内存中的用户信息 (全局配置)
                    user.name = newName

                    handleFinalUpdate()
                  } catch (err: any) {
                    console.error(`[用户管理] 迁移用户数据失败: ${err.message}`)
                    res.writeHead(500)
                    res.end(err.message || 'Data Migration Failed')
                  } finally {
                    // 无论成功失败，都解除锁定
                    finishRenameUserSpace(name)
                  }
                }, 500)
              } else {
                handleFinalUpdate()
              }
            } catch (e) {
              console.error('[用户管理] 重命名用户发生异常:', e)
              res.writeHead(500)
              res.end('Server Error')
            }
          })
          return
        }
        if (req.method === 'DELETE') {
          void readBody(req).then(body => {
            try {
              // 修改：同时支持单个 name 和批量 names，以及 deleteData 参数
              const { name, names, deleteData } = JSON.parse(body)
              const targets = names || (name ? [name] : [])

              if (targets.length === 0) {
                res.writeHead(400)
                res.end('Missing name or names')
                return
              }

              let deletedCount = 0
              const deletedUsers: { name: string, dataPath?: string }[] = []

              for (const targetName of targets) {
                const idx = global.lx.config.users.findIndex(u => u.name === targetName)
                if (idx !== -1) {
                  const user = global.lx.config.users[idx]

                  // 保存用户数据路径（如果需要删除）
                  console.log(`[用户管理] 删除数据选项: ${deleteData}, 用户数据路径: ${user.dataPath}`)
                  if (deleteData) {
                    deletedUsers.push({ name: targetName, dataPath: user.dataPath })
                  } else {
                    console.log(`[用户管理] 跳过删除用户 ${targetName} 的数据目录 (deleteData=${deleteData}, 数据目录存在=${!!user.dataPath})`)
                  }

                  // 断开该用户的连接
                  if (wss) {
                    for (const client of wss.clients) {
                      if (client.userInfo?.name === targetName) client.close(SYNC_CLOSE_CODE.normal)
                    }
                  }
                  revokeUserSessions(targetName)
                  releaseUserSpace(targetName, true)
                  unloadUserApis(targetName)
                  global.lx.config.users.splice(idx, 1)
                  deletedCount++
                }
              }

              if (deletedCount > 0) {
                saveUsers()

                // 如果需要删除数据文件夹
                if (deleteData && deletedUsers.length > 0) {
                  console.log(`[用户管理] 正在清理 ${deletedUsers.length} 个用户的数据目录...`)
                  for (const user of deletedUsers) {
                    try {
                      deleteUserSourceFiles(user.name)
                    } catch (err) {
                      console.error(`[用户管理] 删除用户 ${user.name} 的音源目录失败:`, err)
                    }
                    try {
                      if (!user.dataPath) continue
                      console.log(`[用户管理] 检查并清理目录: ${user.dataPath}`)
                      if (fs.existsSync(user.dataPath)) {
                        fs.rmSync(user.dataPath, { recursive: true, force: true })
                        console.log(`[用户管理] 已删除用户数据目录: ${user.dataPath}`)
                      } else {
                        console.log(`[用户管理] 数据目录不存在: ${user.dataPath}`)
                      }
                    } catch (err) {
                      console.error(`[用户管理] 删除用户 ${user.name} 的数据目录失败:`, err)
                      // 继续删除其他用户，不中断流程
                    }
                  }
                } else {
                  console.log('[用户管理] 无需删除物理数据目录 (未勾选删除数据)')
                }

                res.writeHead(200)
                res.end(JSON.stringify({ success: true, deletedCount }))
              } else {
                res.writeHead(404)
                res.end('User not found')
              }
            } catch (e) {
              res.writeHead(500)
              res.end('Server Error')
            }
          })
          return
        }
      }

      if (pathname === '/api/data' && req.method === 'GET') {
        const auth = req.headers['x-frontend-auth']
        const isAdminAuth = auth === global.lx.config['admin.password']
        const userParam = urlObj.searchParams.get('user')

        if (!userParam) {
          res.writeHead(400)
          res.end('Missing user param')
          return
        }

        // 鉴权逻辑：管理员 或 公共用户 或 具名用户(需 Token)
        let verifiedUser: string | null = null
        if (isAdminAuth) {
          verifiedUser = userParam // 管理员信任 userParam
        } else if (userParam === 'default' || userParam === '_open') {
          verifiedUser = '_open'
        } else {
          verifiedUser = verifyUserAuth(req)
          if (!verifiedUser || verifiedUser !== userParam) {
            res.writeHead(403)
            res.end('Forbidden: User mismatch or unauthorized')
            return
          }
        }

        const userSpace = getUserSpace(verifiedUser)
        void userSpace.listManage.getListData().then(async data => {
          let albums = []
          let artists = []
          let dislikeAlbums = []
          let dislikeArtists = []
          try {
            const userDirname = getUserDirname(verifiedUser)
            const libraryPath = path.join(global.lx.userPath, userDirname, 'library')
            const albumsPath = path.join(libraryPath, 'albums.json')
            const artistsPath = path.join(libraryPath, 'artists.json')

            const dislikeLibraryPath = path.join(global.lx.userPath, userDirname, 'dislike', 'library')
            const dislikeAlbumsPath = path.join(dislikeLibraryPath, 'albums.json')
            const dislikeArtistsPath = path.join(dislikeLibraryPath, 'artists.json')

            if (await fs.promises.stat(albumsPath).then(() => true).catch(() => false)) albums = JSON.parse(await fs.promises.readFile(albumsPath, 'utf8'))
            if (await fs.promises.stat(artistsPath).then(() => true).catch(() => false)) artists = JSON.parse(await fs.promises.readFile(artistsPath, 'utf8'))
            if (await fs.promises.stat(dislikeAlbumsPath).then(() => true).catch(() => false)) dislikeAlbums = JSON.parse(await fs.promises.readFile(dislikeAlbumsPath, 'utf8'))
            if (await fs.promises.stat(dislikeArtistsPath).then(() => true).catch(() => false)) dislikeArtists = JSON.parse(await fs.promises.readFile(dislikeArtistsPath, 'utf8'))
          } catch (err) {
            console.error(err)
          }

          const dislikeList = (await userSpace.dislikeManage.getDislikeRules()).dislikeList
          await require('./music/subsonicLocal').getLocalTracks(verifiedUser)
          const ratingMeta = readSubsonicMeta(verifiedUser)
          const ratingItems = listRatingItems(verifiedUser)
          const activeRatings = Object.fromEntries(ratingItems.filter(x => !x.dormant).map(x => [x.id, x.rating]))
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-cache, no-store, must-revalidate'
          })
          res.end(JSON.stringify({ ...data, albums, artists, dislikeAlbums, dislikeArtists, dislikeList, userRatings: activeRatings, storedRatings: ratingMeta.ratings, ratingOrigins: ratingMeta.ratingOrigins || {}, ratingItems, ratingSyncPending: readRatingTasks(verifiedUser) }))
        }).catch(err => {
          res.writeHead(500)
          res.end(err.message)
        })
        return
      }
      // 获取快照列表
      if (pathname === '/api/data/snapshots' && req.method === 'GET') {
        const auth = req.headers['x-frontend-auth']
        const isAdminAuth = auth === global.lx.config['admin.password']
        const userParam = urlObj.searchParams.get('user')

        if (!userParam) {
          res.writeHead(400)
          res.end('Missing user param')
          return
        }

        // 鉴权逻辑
        let verifiedUser: string | null = null
        if (isAdminAuth) {
          verifiedUser = userParam
        } else if (userParam === 'default' || userParam === '_open') {
          verifiedUser = '_open'
        } else {
          verifiedUser = verifyUserAuth(req)
          if (!verifiedUser || verifiedUser !== userParam) {
            res.writeHead(403)
            res.end('Forbidden')
            return
          }
        }

        const userSpace = getUserSpace(verifiedUser)
        try {
          const listSnaps = await userSpace.listManage.getSnapshotList()
          const dislikeSnaps = userSpace.dislikeManage ? await userSpace.dislikeManage.snapshotDataManage.getSnapshotListWithMeta() : []
          const ratingSnaps = await listRatingSnapshots(verifiedUser)
          const list = [
            ...listSnaps.map(s => ({ ...s, kind: 'list' })),
            ...dislikeSnaps.map(s => ({ ...s, kind: 'dislike' })),
            ...ratingSnaps.map(s => ({ ...s, kind: 'rating' })),
          ].sort((a, b) => (b.time || 0) - (a.time || 0))
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-cache, no-store, must-revalidate'
          })
          res.end(JSON.stringify(list))
        } catch (err: any) {
          res.writeHead(500)
          res.end(err.message)
        }
        return
      }

      // 下载快照数据
      if (pathname === '/api/data/snapshot' && req.method === 'GET') {
        const auth = req.headers['x-frontend-auth']
        const isAdminAuth = auth === global.lx.config['admin.password']
        const userParam = urlObj.searchParams.get('user')

        if (!userParam) {
          res.writeHead(400)
          res.end('Missing user param')
          return
        }

        let verifiedUser: string | null = null
        if (isAdminAuth) {
          verifiedUser = userParam
        } else if (userParam === 'default' || userParam === '_open') {
          verifiedUser = '_open'
        } else {
          verifiedUser = verifyUserAuth(req)
          if (!verifiedUser || verifiedUser !== userParam) {
            res.writeHead(403)
            res.end('Forbidden')
            return
          }
        }

        const userSpace = getUserSpace(verifiedUser)
        const id = urlObj.searchParams.get('id')
        if (!id) {
          res.writeHead(400)
          res.end('Missing id')
          return
        }
        try {
          const kind = urlObj.searchParams.get('kind')
          if (kind && kind !== 'list' && kind !== 'dislike' && kind !== 'rating') throw new Error('Invalid snapshot kind')
          let data: any
          if (kind === 'rating') {
            // 评分快照严格隔离读取，避免与歌单 / 不喜欢目录中的同名 id 串数据
            data = await readRatingSnapshot(verifiedUser, id)
          } else {
            data = kind === 'dislike' ? null : await userSpace.listManage.getSnapshot(id)
            if (!data && kind !== 'list' && userSpace.dislikeManage) {
              data = await userSpace.dislikeManage.snapshotDataManage.getSnapshot(id)
            }
          }
          if (!data) {
            res.writeHead(404)
            res.end('Not Found')
            return
          }
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-cache, no-store, must-revalidate'
          })
          res.end(JSON.stringify(data))
        } catch (err: any) {
          res.writeHead(500)
          res.end(err.message)
        }
        return
      }

      // 恢复快照
      if (pathname === '/api/data/restore-snapshot' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        const isAdminAuth = auth === global.lx.config['admin.password']
        const userParam = urlObj.searchParams.get('user')

        if (!userParam) {
          res.writeHead(400)
          res.end('Missing user param')
          return
        }

        let verifiedUser: string | null = null
        if (isAdminAuth) {
          verifiedUser = userParam
        } else if (userParam === 'default' || userParam === '_open') {
          verifiedUser = '_open'
        } else {
          verifiedUser = verifyUserAuth(req)
          if (!verifiedUser || verifiedUser !== userParam) {
            res.writeHead(403)
            res.end('Forbidden')
            return
          }
        }

        const userSpace = getUserSpace(verifiedUser)
        try {
          const body = await readBody(req)
          const { id, kind } = JSON.parse(body)
          if (!id) throw new Error('Missing id')

          if (kind && kind !== 'list' && kind !== 'dislike' && kind !== 'rating') throw new Error('Invalid snapshot kind')
          if (kind === 'rating') {
            await restoreRatingSnapshot(verifiedUser, id)
            // Subsonic 每次非轻量请求都会重新预读 subsonic-meta.json，评星缓存随之刷新
            invalidateSubsonicPlaylistCache()
          } else if (kind === 'dislike' && userSpace.dislikeManage) {
            await userSpace.dislikeManage.restoreSnapshot(id)
            invalidateDislikeCache(verifiedUser)
          } else {
            await userSpace.listManage.restoreSnapshot(id)
            invalidateSubsonicPlaylistCache()
          }

          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true }))
        } catch (err: any) {
          res.writeHead(500)
          res.end(err.message)
        }
        return
      }

      // [新增] Batch Remove Songs from List (User Auth)
      if (pathname === '/api/music/user/list/remove' && req.method === 'POST') {
        const username = verifyUserAuth(req)
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: '需要用户认证' }))
          return
        }

        void readBody(req).then(async body => {
          try {
            const { listId, songIds } = JSON.parse(body)

            if (!listId || !Array.isArray(songIds)) {
              res.writeHead(400)
              res.end('参数错误:需要listId和songIds数组')
              return
            }

            console.log(`[用户接口] 批量删除请求: 用户=${username}, 列表=${listId}, 删除歌曲数=${songIds.length}`)
            console.log(`[用户接口] 待删除歌曲ID:`, songIds)

            const userSpace = getUserSpace(username)

            // Get list before deletion
            const listBefore = await userSpace.listManage.listDataManage.getListMusics(listId)
            console.log(`[用户接口] 删除前列表歌曲数: ${listBefore.length}`)

            // Remove songs from the list
            const affectedLists = await userSpace.listManage.listDataManage.listMusicRemove(listId, songIds)
            console.log(`[用户接口] 受影响的列表:`, affectedLists)

            // Get list after deletion  
            const listAfter = await userSpace.listManage.listDataManage.getListMusics(listId)
            console.log(`[用户接口] 删除后列表歌曲数: ${listAfter.length}`)

            // Create new snapshot to persist changes
            const newSnapshotKey = await userSpace.listManage.createSnapshot()
            console.log(`[用户接口] 批量删除成功,已创建新快照: ${newSnapshotKey}`)

            res.writeHead(200)
            res.end('删除成功')
          } catch (err: any) {
            console.error('[用户接口] 批量删除失败:', err)
            res.writeHead(500)
            res.end(err.message || '删除失败')
          }
        })
        return
      }

      // [新增] Reorder Songs in List (User Auth)
      if (pathname === '/api/music/user/list/reorder' && req.method === 'POST') {
        const username = verifyUserAuth(req)
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: '需要用户认证' }))
          return
        }

        void readBody(req).then(async body => {
          try {
            const { listId, orderedSongIds } = JSON.parse(body)

            if (!listId || !Array.isArray(orderedSongIds)) {
              res.writeHead(400)
              res.end('参数错误:需要listId和orderedSongIds数组')
              return
            }

            console.log(`[用户接口] 歌单重排请求: 用户=${username}, 列表=${listId}, 歌曲数=${orderedSongIds.length}`)

            const userSpace = getUserSpace(username)

            // Get current full song objects
            const currentList = await userSpace.listManage.listDataManage.getListMusics(listId)

            // Build ordered list from IDs, preserving song objects
            const songMap = new Map<string, LX.Music.MusicInfo>()
            for (const song of currentList) songMap.set(song.id, song)

            const reorderedList = orderedSongIds
              .map((id: string) => songMap.get(id))
              .filter(Boolean) as LX.Music.MusicInfo[]

            // Append any songs not in orderedSongIds (safety net)
            const orderedSet = new Set<string>(orderedSongIds)
            for (const song of currentList) {
              if (!orderedSet.has(song.id)) reorderedList.push(song)
            }

            await userSpace.listManage.listDataManage.listMusicOverwrite(listId, reorderedList)

            // Create new snapshot to persist changes
            const newSnapshotKey = await userSpace.listManage.createSnapshot()
            console.log(`[用户接口] 歌单重排成功,已创建新快照: ${newSnapshotKey}`)

            res.writeHead(200)
            res.end('重排成功')
          } catch (err: any) {
            console.error('[用户接口] 歌单重排失败:', err)
            res.writeHead(500)
            res.end(err.message || '重排失败')
          }
        })
        return
      }

      // [新增] Batch Add Songs to List (User Auth)
      if (pathname === '/api/music/user/list/add' && req.method === 'POST') {
        const username = verifyUserAuth(req)
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: '需要用户认证' }))
          return
        }

        void readBody(req).then(async body => {
          try {
            const { listId, musicInfos, location } = JSON.parse(body)

            if (!listId || !Array.isArray(musicInfos)) {
              res.writeHead(400)
              res.end('参数错误:需要listId和musicInfos数组')
              return
            }

            console.log(`[用户接口] 批量添加请求: 用户=${username}, 列表=${listId}, 添加歌曲数=${musicInfos.length}`)

            const userSpace = getUserSpace(username)

            // Add songs to the list
            const addMusicLocationType = location === 'top' || location === 'bottom'
              ? location
              : getUserConfig(username)['list.addMusicLocationType']
            await userSpace.listManage.listDataManage.listMusicAdd(listId, musicInfos, addMusicLocationType)

            // Create new snapshot to persist changes
            const newSnapshotKey = await userSpace.listManage.createSnapshot()
            console.log(`[用户接口] 批量添加成功,已创建新快照: ${newSnapshotKey}`)

            res.writeHead(200)
            res.end('添加成功')
          } catch (err: any) {
            console.error('[用户接口] 批量添加失败:', err)
            res.writeHead(500)
            res.end(err.message || '添加失败')
          }
        })
        return
      }



      // [新增] 删除快照 API
      if (pathname === '/api/data/delete-snapshot' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        const isAdminAuth = auth === global.lx.config['admin.password']
        const userParam = urlObj.searchParams.get('user')

        if (!userParam) {
          res.writeHead(400)
          res.end('Missing user param')
          return
        }

        let verifiedUser: string | null = null
        if (isAdminAuth) {
          verifiedUser = userParam
        } else if (userParam === 'default' || userParam === '_open') {
          verifiedUser = '_open'
        } else {
          verifiedUser = verifyUserAuth(req)
          if (!verifiedUser || verifiedUser !== userParam) {
            res.writeHead(403)
            res.end('Forbidden')
            return
          }
        }

        const userSpace = getUserSpace(verifiedUser)
        try {
          const body = await readBody(req)
          const { id, kind } = JSON.parse(body)
          if (!id) throw new Error('Missing id')

          if (kind && kind !== 'list' && kind !== 'dislike' && kind !== 'rating') throw new Error('Invalid snapshot kind')
          if (kind === 'rating') {
            if (!await deleteRatingSnapshot(verifiedUser, id)) throw new Error('快照不存在')
          } else if (kind === 'dislike') {
            if (!userSpace.dislikeManage || !await userSpace.dislikeManage.snapshotDataManage.getSnapshot(id)) throw new Error('快照不存在')
            await userSpace.dislikeManage.snapshotDataManage.removeSnapshot(id)
          } else if (await userSpace.listManage.getSnapshot(id)) {
            await userSpace.listManage.removeSnapshot(id)
          } else if (!kind && userSpace.dislikeManage && await userSpace.dislikeManage.snapshotDataManage.getSnapshot(id)) {
            await userSpace.dislikeManage.snapshotDataManage.removeSnapshot(id)
          } else {
            throw new Error('快照不存在')
          }

          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true }))
        } catch (err: any) {
          res.writeHead(500)
          res.end(err.message)
        }
        return
      }
      // [新增] 上传快照 API
      if (pathname === '/api/data/upload-snapshot' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        const isAdminAuth = auth === global.lx.config['admin.password']
        const userParam = urlObj.searchParams.get('user')
        const time = parseInt(urlObj.searchParams.get('time') || '0')
        const filename = urlObj.searchParams.get('filename')
        const restore = urlObj.searchParams.get('restore') === '1'

        if (!userParam) {
          res.writeHead(400)
          res.end('Missing user param')
          return
        }

        let verifiedUser: string | null = null
        if (isAdminAuth) {
          verifiedUser = userParam
        } else if (userParam === 'default' || userParam === '_open') {
          verifiedUser = '_open'
        } else {
          verifiedUser = verifyUserAuth(req)
          if (!verifiedUser || verifiedUser !== userParam) {
            res.writeHead(403)
            res.end('Forbidden')
            return
          }
        }

        if (!filename) {
          res.writeHead(400)
          res.end('Missing filename param')
          return
        }

        const userSpace = getUserSpace(verifiedUser)

        try {
          const body = await readBody(req)
          let parsed: unknown = null
          try { parsed = JSON.parse(body) } catch { /* 非 JSON 按原生歌单快照导入 */ }

          // 三类备份分流到各自目录：歌单 / 不喜欢 / 我的评分，与前端导入识别口径一致
          const kind: SnapshotKind = detectSnapshotKind(parsed)
          const ratingMeta = kind === 'rating' ? normalizeRatingMeta(parsed) : null
          const convertedList = kind === 'list' ? toInternalListSnapshot(parsed) : null
          const finalData = ratingMeta ? JSON.stringify(ratingMeta) : (convertedList || body)

          // 文件名会直接拼进快照目录，统一拒绝路径分隔符与上跳片段
          let name = filename
          if (name.startsWith('snapshot_')) name = name.substring(9)
          if (!isValidSnapshotId(name)) throw new Error('Invalid snapshot id')

          // 「导入并恢复」：先把导入前状态存成系统快照，再落盘并立即恢复
          let safetySnapshot = false
          if (restore) {
            if (kind === 'rating') await createRatingSnapshot(verifiedUser)
            else if (kind === 'dislike') {
              if (!userSpace.dislikeManage) throw new Error('不喜欢管理未启用')
              await userSpace.dislikeManage.createSnapshot()
            } else await userSpace.listManage.createSnapshot()
            safetySnapshot = true
          }

          if (kind === 'rating') {
            await saveRatingImport(verifiedUser, name, ratingMeta!, time)
          } else if (kind === 'dislike') {
            if (!userSpace.dislikeManage) throw new Error('不喜欢管理未启用')
            await userSpace.dislikeManage.saveSnapshotWithTime(name, finalData, time)
          } else {
            await userSpace.listManage.saveSnapshotWithTime(name, finalData, time)
          }

          if (restore) {
            if (kind === 'rating') {
              await restoreRatingSnapshot(verifiedUser, name)
              invalidateSubsonicPlaylistCache()
            } else if (kind === 'dislike') {
              if (!userSpace.dislikeManage) throw new Error('不喜欢管理未启用')
              await userSpace.dislikeManage.restoreSnapshot(name)
              invalidateDislikeCache(verifiedUser)
            } else {
              await userSpace.listManage.restoreSnapshot(name)
              invalidateSubsonicPlaylistCache()
            }
          }

          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, kind, restored: restore, safetySnapshot }))
        } catch (err: any) {
          res.writeHead(500)
          res.end(err.message)
        }
        return
      }

      // [新增] Subsonic 评分 / 不喜欢 联动补数据（仅管理员从配置页手动触发）
      if (pathname === '/api/subsonic/sync-link' && req.method === 'POST') {
        if (req.headers['x-frontend-auth'] !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        try {
          const { user, direction, preview, reconcile } = JSON.parse(await readBody(req))
          if (!user || typeof user !== 'string') throw new Error('Missing user')
          if (direction !== 'ratingToDislike' && direction !== 'dislikeToRating') throw new Error('Invalid direction')
          const enabled = direction === 'ratingToDislike'
            ? global.lx.config['subsonic.linkRatingToDislike']
            : true
          if (!enabled) throw new Error('联动开关未开启，请先在配置中开启并保存')
          const known = user === '_open' || global.lx.config.users.some((u: any) => u.name === user)
          if (!known) throw new Error('用户不存在')
          const result = direction === 'ratingToDislike'
            ? (reconcile === true ? await require('./integrations/subsonic').subsonicHandler.reconcileRatingDislikes(user, preview !== false) : await syncRatingsToDislike(user, preview === true))
            : await syncDislikesToRating(user, preview === true)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(result))
        } catch (err: any) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(err.message)
        }
        return
      }

      // [新增] User Login Verification
      if (pathname === '/api/user/verify' && req.method === 'POST') {
        void readBody(req).then(body => {
          try {
            const { username, password } = JSON.parse(body)
            if (!username || !password) {
              res.writeHead(400)
              res.end('Missing username or password')
              return
            }
            const user = global.lx.config.users.find(u => u.name === username && u.password === password)
            if (user && user.disabled) {
              loginLog.warn(`User login blocked (disabled): ${username} from ${ip}`)
              res.writeHead(403, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: '该用户已被禁用' }))
            } else if (user) {
              loginLog.info(`User login success: ${username} from ${ip}`)
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: true }))
            } else {
              loginLog.warn(`User login failed: ${username} from ${ip}`)
              res.writeHead(401, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: 'Invalid credentials' }))
            }
          } catch (e) {
            res.writeHead(400)
            res.end('Bad Request')
          }
        })
        return
      }

      // [新增] 用户登录 - 颁发 Token（替代明文密码传输）
      if (pathname === '/api/user/login' && req.method === 'POST') {
        void readBody(req).then(body => {
          try {
            const { username, password } = JSON.parse(body)
            if (!username || !password) {
              res.writeHead(400, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: 'Missing username or password' }))
              return
            }
            const user = global.lx.config.users.find((u: any) => u.name === username && u.password === password)
            if (user && user.disabled) {
              loginLog.warn(`User login blocked (disabled): ${username} from ${ip}`)
              res.writeHead(403, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: '该用户已被禁用' }))
            } else if (user) {
              const token = generateSessionId()
              userSessions.set(token, { username, createdAt: Date.now() })
              loginLog.info(`User token issued: ${username} from ${ip}`)
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: true, token, username }))
            } else {
              loginLog.warn(`User login failed: ${username} from ${ip}`)
              res.writeHead(401, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: 'Invalid credentials' }))
            }
          } catch (e) {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Bad Request' }))
          }
        })
        return
      }

      // [新增] 用户登出 - 注销 Token
      if (pathname === '/api/user/logout' && req.method === 'POST') {
        const token = req.headers['x-user-token'] as string
        if (token) userSessions.delete(token)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: true }))
        return
      }

      // [新增] Token 有效性检查
      if (pathname === '/api/user/auth/verify' && req.method === 'GET') {
        const username = verifyUserAuth(req)
        const valid = !!username
        let enableCustomMusicDir = false
        let allowOperateCustomMusicDir = false
        let allowWriteCustomMusicDir = false
        let enableAutoDownload = false
        if (username) {
          const user = global.lx.config.users.find(u => u.name === username)
          // 全局总开关 user.enableCustomMusicDir 必须为 true，才读取用户自身配置
          const globalSwitch = !!global.lx.config['user.enableCustomMusicDir']
          if (user && globalSwitch) {
            enableCustomMusicDir = !!user.enableCustomMusicDir
            allowOperateCustomMusicDir = !!user.allowOperateCustomMusicDir
            allowWriteCustomMusicDir = !!user.allowWriteCustomMusicDir
          }
          if (user) {
            enableAutoDownload = !!user.enableAutoDownload
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ valid, username: username || null, enableCustomMusicDir, allowOperateCustomMusicDir, allowWriteCustomMusicDir, enableAutoDownload }))
        return
      }

      // [新增] Get User List (User Auth)
      // [新增] Get User List (User Auth)
      if (pathname === '/api/user/list' && req.method === 'GET') {
        const targetUserParam = urlObj.searchParams.get('user')
        const reqUsername = (req.headers['x-user-name'] as string) || targetUserParam || ''
        const auth = req.headers['x-frontend-auth']
        const isAdmin = !!(auth && auth === global.lx.config['admin.password'])
        const verified = verifyUserAuth(req)
        const canAccessOpen = !!global.lx.config['user.enablePublicFavorites'] && (
          global.lx.config['user.enablePublicNonAdminAccess'] || isAdmin || !!verified
        )
        const requested = targetUserParam === '_open' ? '_open' : reqUsername
        const username = resolveCollectionUser(requested, verified, isAdmin, canAccessOpen, false)


        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }

        const userSpace = getUserSpace(username)
        void userSpace.listManage.getListData().then(data => {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-cache, no-store, must-revalidate'
          })
          res.end(JSON.stringify(data))
        }).catch(err => {
          res.writeHead(500)
          res.end(err.message)
        })
        return
      }

      // [新增] Update User List (User Auth) - Full Restore/Overwrite
      if (pathname === '/api/user/list' && req.method === 'POST') {
        const targetUserParam = urlObj.searchParams.get('user')
        const reqUsername = (req.headers['x-user-name'] as string) || targetUserParam || ''
        const auth = req.headers['x-frontend-auth']
        const isAdmin = !!(auth && auth === global.lx.config['admin.password'])
        const verified = verifyUserAuth(req)
        const canAccessOpen = !!global.lx.config['user.enablePublicFavorites'] && (
          global.lx.config['user.enablePublicNonAdminAccess'] || isAdmin || !!verified
        )
        const requested = targetUserParam === '_open' ? '_open' : reqUsername
        const username = resolveCollectionUser(requested, verified, isAdmin, canAccessOpen, true)


        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }

        void readBody(req).then(async body => {
          try {
            const listData = JSON.parse(body)
            const userSpace = getUserSpace(username!)
            // Restore ensures consistency with the provided snapshot
            await userSpace.listManage.listDataManage.restore(listData)
            // Create a snapshot after update
            await userSpace.listManage.createSnapshot()

            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true }))
          } catch (err: any) {
            res.writeHead(500)
            res.end(err.message)
          }
        })
        return
      }

      // [新增] 用户 Library API — 收藏歌手 & 收藏专辑
      const getLibUsername = (req: any): string | null => {
        const url = new URL(req.url || '', 'http://localhost')
        const userParam = url.searchParams.get('user') || ''
        const reqUsername = (req.headers['x-user-name'] as string) || userParam
        const auth = req.headers['x-frontend-auth']
        const isAdmin = !!(auth && auth === global.lx.config['admin.password'])

        const verified = verifyUserAuth(req)
        const canAccessOpen = !!global.lx.config['user.enablePublicFavorites'] && (
          global.lx.config['user.enablePublicNonAdminAccess'] || isAdmin || !!verified
        )
        const requested = userParam === '_open' ? '_open' : reqUsername
        return resolveCollectionUser(requested, verified, isAdmin, canAccessOpen, req.method !== 'GET')
      }

      // GET /api/user/library/artists  — 读取收藏歌手列表（自动补全缺失头像 picUrl）
      if (pathname === '/api/user/library/artists' && req.method === 'GET') {
        const username = getLibUsername(req)
        if (!username) { res.writeHead(401); res.end('Unauthorized'); return }
        const userDirname = getUserDirname(username)
        const libDir = path.join(global.lx.userPath, userDirname, 'library')
        if (!fs.existsSync(libDir)) fs.mkdirSync(libDir, { recursive: true })
        const filePath = path.join(libDir, 'artists.json')
        try {
          if (!fs.existsSync(filePath)) {
            res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('[]'); return
          }
          let arr: any[] = JSON.parse(fs.readFileSync(filePath, 'utf-8'))
          if (!Array.isArray(arr)) arr = []
          // [修复] 对没有可用 picUrl 的歌手，实时从音源拉取头像并补全（带内存缓存，单条失败不影响整体）
          // [稳健] 进程级共享并发队列与 In-flight Promise 复用，避免多请求并发/重复击穿音源接口
          const needFetch = arr.filter((a: any) => a && a.id != null && a.source &&
            !(a.picUrl && /^https?:\/\//.test(String(a.picUrl))))
          let changed = false
          if (needFetch.length) {
            await Promise.all(needFetch.map(async (a: any) => {
              try {
                const pic = await fetchArtistPicShared(a.source, a.id)
                if (pic) { a.picUrl = pic; changed = true }
              } catch (e) { /* 忽略单个歌手的拉取失败 */ }
            }))
            // 将补全后的 picUrl 持久化回文件：每个歌手最多实时查一次，之后永久生效（重启也不再查询）
            if (changed) {
              try { fs.writeFileSync(filePath, JSON.stringify(arr, null, 2), 'utf-8') } catch { /* ignore */ }
            }
          }
          res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(arr))
        } catch (e: any) { res.writeHead(500); res.end(e.message) }
        return
      }

      // POST /api/user/library/artists  — 完整覆盖写入收藏歌手列表
      if (pathname === '/api/user/library/artists' && req.method === 'POST') {
        const username = getLibUsername(req)
        if (!username) { res.writeHead(401); res.end('Unauthorized'); return }
        void readBody(req).then(body => {
          try {
            const parsed = JSON.parse(body)
            if (!Array.isArray(parsed)) throw new Error('Expected an array')
            const userDirname = getUserDirname(username)
            const libDir = path.join(global.lx.userPath, userDirname, 'library')
            if (!fs.existsSync(libDir)) fs.mkdirSync(libDir, { recursive: true })
            const filePath = path.join(libDir, 'artists.json')
            // 反向同步：对比旧数据计算增量，回写 Subsonic 星标
            let oldArr: any[] = []
            try { if (fs.existsSync(filePath)) oldArr = JSON.parse(fs.readFileSync(filePath, 'utf8')) } catch { /* ignore */ }
            const keyOf = (x: any) => `${x.source}::${String(x.id)}`
            const oldKeys = new Set(oldArr.map(keyOf))
            const newKeys = new Set(parsed.map(keyOf))
            const added = parsed.filter((x: any) => !oldKeys.has(keyOf(x)))
            const removed = oldArr.filter((x: any) => !newKeys.has(keyOf(x)))
            fs.writeFileSync(filePath, JSON.stringify(parsed, null, 2), 'utf-8')

            // [Mutual Exclusivity] Remove newly liked artists from the dislike list
            const dislikeLibDir = path.join(global.lx.userPath, userDirname, 'dislike', 'library')
            const dislikeFilePath = path.join(dislikeLibDir, 'artists.json')
            if (added.length > 0 && fs.existsSync(dislikeFilePath)) {
              try {
                let dislikeArr: any[] = JSON.parse(fs.readFileSync(dislikeFilePath, 'utf8'))
                if (Array.isArray(dislikeArr)) {
                  const addedKeys = new Set(added.map(keyOf))
                  const newDislikeArr = dislikeArr.filter(x => !addedKeys.has(keyOf(x)))
                  if (newDislikeArr.length !== dislikeArr.length) {
                    fs.writeFileSync(dislikeFilePath, JSON.stringify(newDislikeArr, null, 2), 'utf-8')
                  }
                }
              } catch { /* ignore */ }
            }


            try {
              const { syncNativeLibraryToSubsonic } = require('./integrations/subsonic')
              syncNativeLibraryToSubsonic(username, 'artists',
                added.map((a: any) => ({ id: String(a.id), source: a.source, name: a.name })),
                removed.map((a: any) => ({ id: String(a.id), source: a.source, name: a.name })))
            } catch (e: any) { console.error('[音乐库] 反向同步 Subsonic 星标失败:', e) }
            res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: true }))
          } catch (e: any) { res.writeHead(400); res.end(e.message) }
        })
        return
      }

      // GET /api/user/library/albums  — 读取收藏专辑列表
      if (pathname === '/api/user/library/albums' && req.method === 'GET') {
        const username = getLibUsername(req)
        if (!username) { res.writeHead(401); res.end('Unauthorized'); return }
        const userDirname = getUserDirname(username)
        const libDir = path.join(global.lx.userPath, userDirname, 'library')
        if (!fs.existsSync(libDir)) fs.mkdirSync(libDir, { recursive: true })
        const filePath = path.join(libDir, 'albums.json')
        try {
          if (!fs.existsSync(filePath)) {
            res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('[]'); return
          }
          let arr: any[] = JSON.parse(fs.readFileSync(filePath, 'utf-8'))
          if (!Array.isArray(arr)) arr = []
          // [修复] 对没有可用 picUrl 的专辑，实时从音源拉取封面并补全（best-effort，带内存缓存，单条失败不影响整体）
          // [稳健] 进程级共享并发队列与 In-flight Promise 复用，避免多请求并发/重复击穿音源接口
          const needFetch = arr.filter((a: any) => a && a.id != null && a.source &&
            !(a.picUrl && /^https?:\/\//.test(String(a.picUrl))))
          let changed = false
          if (needFetch.length) {
            await Promise.all(needFetch.map(async (a: any) => {
              try {
                const pic = await fetchAlbumPicShared(a.source, a.id)
                if (pic) { a.picUrl = pic; changed = true }
              } catch (e) { /* 忽略单个专辑的拉取失败 */ }
            }))
            // 将补全后的 picUrl 持久化回文件：每个专辑最多实时查一次，之后永久生效（重启也不再查询）
            if (changed) {
              try { fs.writeFileSync(filePath, JSON.stringify(arr, null, 2), 'utf-8') } catch { /* ignore */ }
            }
          }
          res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(arr))
        } catch (e: any) { res.writeHead(500); res.end(e.message) }
        return
      }

      // POST /api/user/library/albums  — 完整覆盖写入收藏专辑列表
      if (pathname === '/api/user/library/albums' && req.method === 'POST') {
        const username = getLibUsername(req)
        if (!username) { res.writeHead(401); res.end('Unauthorized'); return }
        void readBody(req).then(body => {
          try {
            const parsed = JSON.parse(body)
            if (!Array.isArray(parsed)) throw new Error('Expected an array')
            const userDirname = getUserDirname(username)
            const libDir = path.join(global.lx.userPath, userDirname, 'library')
            if (!fs.existsSync(libDir)) fs.mkdirSync(libDir, { recursive: true })
            const filePath = path.join(libDir, 'albums.json')
            // 反向同步：对比旧数据计算增量，回写 Subsonic 星标
            let oldArr: any[] = []
            try { if (fs.existsSync(filePath)) oldArr = JSON.parse(fs.readFileSync(filePath, 'utf8')) } catch { /* ignore */ }
            const keyOf = (x: any) => `${x.source}::${String(x.id)}`
            const oldKeys = new Set(oldArr.map(keyOf))
            const newKeys = new Set(parsed.map(keyOf))
            const added = parsed.filter((x: any) => !oldKeys.has(keyOf(x)))
            const removed = oldArr.filter((x: any) => !newKeys.has(keyOf(x)))
            fs.writeFileSync(filePath, JSON.stringify(parsed, null, 2), 'utf-8')

            // [Mutual Exclusivity] Remove newly liked albums from the dislike list
            const dislikeLibDir = path.join(global.lx.userPath, userDirname, 'dislike', 'library')
            const dislikeFilePath = path.join(dislikeLibDir, 'albums.json')
            if (added.length > 0 && fs.existsSync(dislikeFilePath)) {
              try {
                let dislikeArr: any[] = JSON.parse(fs.readFileSync(dislikeFilePath, 'utf8'))
                if (Array.isArray(dislikeArr)) {
                  const addedKeys = new Set(added.map(keyOf))
                  const newDislikeArr = dislikeArr.filter(x => !addedKeys.has(keyOf(x)))
                  if (newDislikeArr.length !== dislikeArr.length) {
                    fs.writeFileSync(dislikeFilePath, JSON.stringify(newDislikeArr, null, 2), 'utf-8')
                  }
                }
              } catch { /* ignore */ }
            }

            try {
              const { syncNativeLibraryToSubsonic } = require('./integrations/subsonic')
              syncNativeLibraryToSubsonic(username, 'albums',
                added.map((a: any) => ({ id: String(a.id), source: a.source, name: a.name })),
                removed.map((a: any) => ({ id: String(a.id), source: a.source, name: a.name })))
            } catch (e: any) { console.error('[音乐库] 反向同步 Subsonic 星标失败:', e) }
            res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: true }))
          } catch (e: any) { res.writeHead(400); res.end(e.message) }
        })
        return
      }

      // --- DISLIKE LIBRARY ENDPOINTS ---

      // GET /api/user/dislike/library/artists
      if (pathname === '/api/user/dislike/library/artists' && req.method === 'GET') {
        const username = getLibUsername(req)
        if (!username) { res.writeHead(401); res.end('Unauthorized'); return }
        const userDirname = getUserDirname(username)
        const libDir = path.join(global.lx.userPath, userDirname, 'dislike', 'library')
        if (!fs.existsSync(libDir)) fs.mkdirSync(libDir, { recursive: true })
        const filePath = path.join(libDir, 'artists.json')
        try {
          if (!fs.existsSync(filePath)) {
            res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('[]'); return
          }
          let arr: any[] = JSON.parse(fs.readFileSync(filePath, 'utf-8'))
          if (!Array.isArray(arr)) arr = []
          res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(arr))
        } catch (e: any) { res.writeHead(500); res.end(e.message) }
        return
      }

      // POST /api/user/dislike/library/artists
      if (pathname === '/api/user/dislike/library/artists' && req.method === 'POST') {
        const username = getLibUsername(req)
        if (!username) { res.writeHead(401); res.end('Unauthorized'); return }
        void readBody(req).then(async (body) => {
          try {
            const parsed = JSON.parse(body)
            if (!Array.isArray(parsed)) throw new Error('Expected an array')
            const userDirname = getUserDirname(username)
            const libDir = path.join(global.lx.userPath, userDirname, 'dislike', 'library')
            if (!fs.existsSync(libDir)) fs.mkdirSync(libDir, { recursive: true })
            const filePath = path.join(libDir, 'artists.json')

            // Add dislikeRule if missing
            parsed.forEach((x: any) => {
              if (!x.dislikeRule) x.dislikeRule = `@${String(x.name)}`
            })

            let oldArr: any[] = []
            try { if (fs.existsSync(filePath)) oldArr = JSON.parse(fs.readFileSync(filePath, 'utf8')) } catch { /* ignore */ }
            const keyOf = (x: any) => `${x.source}::${String(x.id)}`
            const oldKeys = new Set(oldArr.map(keyOf))
            const newKeys = new Set(parsed.map(keyOf))
            const added = parsed.filter((x: any) => !oldKeys.has(keyOf(x)))
            const removed = oldArr.filter((x: any) => !newKeys.has(keyOf(x)))

            fs.writeFileSync(filePath, JSON.stringify(parsed, null, 2), 'utf-8')

            // [Mutual Exclusivity] Remove newly disliked artists from the liked list
            const likeLibDir = path.join(global.lx.userPath, userDirname, 'library')
            const likeFilePath = path.join(likeLibDir, 'artists.json')
            if (added.length > 0 && fs.existsSync(likeFilePath)) {
              try {
                let likeArr: any[] = JSON.parse(fs.readFileSync(likeFilePath, 'utf8'))
                if (Array.isArray(likeArr)) {
                  const addedKeys = new Set(added.map(keyOf))
                  const newLikeArr = likeArr.filter(x => !addedKeys.has(keyOf(x)))
                  if (newLikeArr.length !== likeArr.length) {
                    fs.writeFileSync(likeFilePath, JSON.stringify(newLikeArr, null, 2), 'utf-8')
                  }
                }
              } catch { /* ignore */ }
            }

            const { invalidateDislikeCache } = require('./utils/dislikeCache')
            invalidateDislikeCache(username)

            res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: true }))
          } catch (e: any) { res.writeHead(400); res.end(e.message) }
        })
        return
      }

      // GET /api/user/dislike/library/albums
      if (pathname === '/api/user/dislike/library/albums' && req.method === 'GET') {
        const username = getLibUsername(req)
        if (!username) { res.writeHead(401); res.end('Unauthorized'); return }
        const userDirname = getUserDirname(username)
        const libDir = path.join(global.lx.userPath, userDirname, 'dislike', 'library')
        if (!fs.existsSync(libDir)) fs.mkdirSync(libDir, { recursive: true })
        const filePath = path.join(libDir, 'albums.json')
        try {
          if (!fs.existsSync(filePath)) {
            res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('[]'); return
          }
          let arr: any[] = JSON.parse(fs.readFileSync(filePath, 'utf-8'))
          if (!Array.isArray(arr)) arr = []
          res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(arr))
        } catch (e: any) { res.writeHead(500); res.end(e.message) }
        return
      }

      // POST /api/user/dislike/library/albums
      if (pathname === '/api/user/dislike/library/albums' && req.method === 'POST') {
        const username = getLibUsername(req)
        if (!username) { res.writeHead(401); res.end('Unauthorized'); return }
        void readBody(req).then(async (body) => {
          try {
            const parsed = JSON.parse(body)
            if (!Array.isArray(parsed)) throw new Error('Expected an array')
            const userDirname = getUserDirname(username)
            const libDir = path.join(global.lx.userPath, userDirname, 'dislike', 'library')
            if (!fs.existsSync(libDir)) fs.mkdirSync(libDir, { recursive: true })
            const filePath = path.join(libDir, 'albums.json')

            // Add dislikeRule if missing
            parsed.forEach((x: any) => {
              if (!x.dislikeRule) x.dislikeRule = `!${String(x.name)}@${String(x.artistName || '')}`
            })

            let oldArr: any[] = []
            try { if (fs.existsSync(filePath)) oldArr = JSON.parse(fs.readFileSync(filePath, 'utf8')) } catch { /* ignore */ }
            const keyOf = (x: any) => `${x.source}::${String(x.id)}`
            const oldKeys = new Set(oldArr.map(keyOf))
            const newKeys = new Set(parsed.map(keyOf))
            const added = parsed.filter((x: any) => !oldKeys.has(keyOf(x)))
            const removed = oldArr.filter((x: any) => !newKeys.has(keyOf(x)))

            fs.writeFileSync(filePath, JSON.stringify(parsed, null, 2), 'utf-8')

            // [Mutual Exclusivity] Remove newly disliked albums from the liked list
            const likeLibDir = path.join(global.lx.userPath, userDirname, 'library')
            const likeFilePath = path.join(likeLibDir, 'albums.json')
            if (added.length > 0 && fs.existsSync(likeFilePath)) {
              try {
                let likeArr: any[] = JSON.parse(fs.readFileSync(likeFilePath, 'utf8'))
                if (Array.isArray(likeArr)) {
                  const addedKeys = new Set(added.map(keyOf))
                  const newLikeArr = likeArr.filter(x => !addedKeys.has(keyOf(x)))
                  if (newLikeArr.length !== likeArr.length) {
                    fs.writeFileSync(likeFilePath, JSON.stringify(newLikeArr, null, 2), 'utf-8')
                  }
                }
              } catch { /* ignore */ }
            }

            const { invalidateDislikeCache } = require('./utils/dislikeCache')
            invalidateDislikeCache(username)

            res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: true }))
          } catch (e: any) { res.writeHead(400); res.end(e.message) }
        })
        return
      }

      // ─── 同步下载 API ─────────────────────────────────────────────────────
      // GET /api/user/sync-download/status  查询当前用户同步下载配置 + 歌单列表 + 进度
      if (pathname === '/api/user/sync-download/status' && req.method === 'GET') {
        const reqUsername = req.headers['x-user-name'] as string
        const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === '_open'
        let username: string | null = null
        if (isPublic) {
          username = '_open'
        } else {
          username = verifyUserAuth(req)
        }
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        try {
          const userSpace = getUserSpace(username)
          const listData = await userSpace.listManage.getListData()
          const syncData = getSyncDownloadData(username)
          const progress = getUserSyncProgress(username)
          // 检查是否开启了自动更新网络歌单
          const settingsPath = path.join(userSpace.dataManage.userDir, File.userSettingsJSON)
          let autoUpdateNetworkList = false
          if (fs.existsSync(settingsPath)) {
            try { autoUpdateNetworkList = JSON.parse(fs.readFileSync(settingsPath, 'utf-8')).autoUpdateNetworkList === true } catch { }
          }
          // 获取调度器网络歌单任务状态，以便提供准确的下次触发时间
          const taskStatus = scheduler.getSchedulerStatus()
          const networkTask = taskStatus.find(t => t.id === 'network_list_autocheck')
          const nextSyncTime = (autoUpdateNetworkList && networkTask?.enabled) ? (networkTask.nextRunTime || null) : null

          const getSongCoverUrl = (song: any): string => {
            if (!song) return ''
            return song.img ||
              song.pic ||
              song.picUrl ||
              song.meta?.picUrl ||
              song.meta?.pic ||
              song.meta?.albumPic ||
              song.meta?.cover ||
              song.album?.picUrl ||
              song.album?.pic ||
              song.album?.img ||
              song.otherSource?.meta?.picUrl ||
              ''
          }

          const playlists = (listData?.userList ?? []).map((l: any) => {
            let cover = l.Album || l.album || l.cover || l.pic || l.picUrl || ''
            if (!cover && Array.isArray(l.list) && l.list.length > 0) {
              for (const song of l.list) {
                const sCover = getSongCoverUrl(song)
                if (sCover) {
                  cover = sCover
                  break
                }
              }
            }
            return {
              id: l.id,
              name: l.name,
              cover: cover || null,
              source: l.source || null,
              songCount: Array.isArray(l.list) ? l.list.length : 0,
              isNetwork: !!l.sourceListId,
              syncConfig: syncData.playlists[l.id] ?? { enabled: false, lastSyncTime: null, failedSongs: [] },
            }
          })
          const storageLocation = getUserSyncStorageLocation(username)
          // 检查该用户是否启用了自定义音乐目录
          const globalCustSwitch = !!global.lx.config['user.enableCustomMusicDir']
          const userCustCfg = global.lx.config.users?.find((u: any) => u.name === username)
          const hasCustomDir = globalCustSwitch && !!userCustCfg?.enableCustomMusicDir && !!userCustCfg?.customMusicDir
          const availableLocations: string[] = ['root', 'data']
          if (hasCustomDir) availableLocations.push('custom')

          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({
            success: true,
            data: {
              autoUpdateNetworkList,
              nextSyncTime,
              storageLocation,
              availableLocations,
              syncDownload: {
                enabled: syncData.enabled,
                preferredQuality: syncData.preferredQuality || '320k',
                downloadLyric: syncData.downloadLyric !== false, // 默认 true
                embedLyric: syncData.embedLyric !== false,       // 默认 true
                applyDirTemplate: syncData.applyDirTemplate === true, // 默认 false
                skipExisting: syncData.skipExisting === true, // 默认 false
                allowQualityFallback: syncData.allowQualityFallback !== false, // 默认 true
                sourceFallbackMode: syncData.sourceFallbackMode || 'auto', // 默认 'auto'
                preferredFallbackSources: Array.isArray(syncData.preferredFallbackSources) ? syncData.preferredFallbackSources : ['tx', 'wy', 'kg', 'kw', 'mg'],
                fallbackPriority: syncData.fallbackPriority || 'quality_first', // 默认 'quality_first'
                strictMatch: syncData.strictMatch === true, // 默认 false
                requestDelayMs: typeof syncData.requestDelayMs === 'number' ? syncData.requestDelayMs : 0, // 默认 0
                lastSyncTime: syncData.lastSyncTime,
                lastSyncResult: syncData.lastSyncResult,
              },
              playlists,
              progress,
            }
          }))
        } catch (e: any) { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, message: e.message })) }
        return
      }

      // PUT /api/user/sync-download/settings  保存同步下载配置
      if (pathname === '/api/user/sync-download/settings' && req.method === 'PUT') {
        const reqUsername = req.headers['x-user-name'] as string
        const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === '_open'
        let username: string | null = null
        if (isPublic) {
          if (global.lx.config['user.enablePublicRestriction']) {
            const auth = req.headers['x-frontend-auth']
            if (auth !== global.lx.config['admin.password']) {
              res.writeHead(403, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: '权限不足：公共用户受限模式下需要管理员权限' }))
              return
            }
          }
          username = '_open'
        } else {
          username = verifyUserAuth(req)
        }
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        void readBody(req).then(async body => {
          try {
            const payload = JSON.parse(body)
            const syncData = getSyncDownloadData(username!)
            if (typeof payload.enabled === 'boolean') syncData.enabled = payload.enabled
            if (typeof payload.preferredQuality === 'string' && ['128k', '320k', 'flac', 'flac24bit'].includes(payload.preferredQuality)) {
              syncData.preferredQuality = payload.preferredQuality
            }
            if (typeof payload.downloadLyric === 'boolean') syncData.downloadLyric = payload.downloadLyric
            if (typeof payload.embedLyric === 'boolean') syncData.embedLyric = payload.embedLyric
            if (typeof payload.applyDirTemplate === 'boolean') syncData.applyDirTemplate = payload.applyDirTemplate
            if (typeof payload.skipExisting === 'boolean') syncData.skipExisting = payload.skipExisting
            if (typeof payload.allowQualityFallback === 'boolean') syncData.allowQualityFallback = payload.allowQualityFallback
            if (typeof payload.sourceFallbackMode === 'string' && ['auto', 'original_only', 'preferred_order'].includes(payload.sourceFallbackMode)) {
              syncData.sourceFallbackMode = payload.sourceFallbackMode
            }
            if (Array.isArray(payload.preferredFallbackSources)) {
              const allowedSources = new Set(['kw', 'kg', 'tx', 'wy', 'mg'])
              syncData.preferredFallbackSources = Array.from(new Set(
                payload.preferredFallbackSources
                  .map((s: any) => String(s || '').trim())
                  .filter((s: string) => allowedSources.has(s))
              ))
            }
            if (typeof payload.fallbackPriority === 'string' && ['quality_first', 'source_first'].includes(payload.fallbackPriority)) {
              syncData.fallbackPriority = payload.fallbackPriority
            }
            if (typeof payload.strictMatch === 'boolean') syncData.strictMatch = payload.strictMatch
            if (typeof payload.requestDelayMs === 'number' && [0, 500, 1000, 2000].includes(payload.requestDelayMs)) {
              syncData.requestDelayMs = payload.requestDelayMs
            }
            if (payload.playlists && typeof payload.playlists === 'object') {
              for (const [id, cfg] of Object.entries(payload.playlists) as any) {
                if (!syncData.playlists[id]) {
                  syncData.playlists[id] = { enabled: false, lastSyncTime: null, failedSongs: [] }
                }
                if (typeof cfg.enabled === 'boolean') syncData.playlists[id].enabled = cfg.enabled
              }
            }
            saveSyncDownloadData(username!, syncData)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true }))
          } catch (e: any) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, message: e.message })) }
        })
        return
      }

      // POST /api/user/sync-download/retry-song  单曲允许换源重试
      if (pathname === '/api/user/sync-download/retry-song' && req.method === 'POST') {
        const reqUsername = req.headers['x-user-name'] as string
        const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === '_open'
        let username: string | null = null
        if (isPublic) {
          if (global.lx.config['user.enablePublicRestriction']) {
            const auth = req.headers['x-frontend-auth']
            if (auth !== global.lx.config['admin.password']) {
              res.writeHead(403, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: '权限不足：公共用户受限模式下需要管理员权限' }))
              return
            }
          }
          username = '_open'
        } else {
          username = verifyUserAuth(req)
        }
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        void readBody(req).then(async body => {
          try {
            const payload = body ? JSON.parse(body) : {}
            const playlistId = String(payload.playlistId || '').trim()
            const songId = String(payload.songId || '').trim()
            if (!playlistId || !songId) {
              res.writeHead(400, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: '缺少 playlistId 或 songId' }))
              return
            }
            const { retrySingleFailedSong } = await import('./task/syncDownloadTask.js')
            const result = await retrySingleFailedSong(username!, playlistId, songId)
            res.writeHead(result.success ? 200 : 400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify(result))
          } catch (e: any) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: e?.message || '重试失败' }))
          }
        })
        return
      }

      // POST /api/user/sync-download/reorganize  实时按开关重组已同步歌单目录（应用子目录模板 / 恢复歌单平铺）
      if (pathname === '/api/user/sync-download/reorganize' && req.method === 'POST') {
        const reqUsername = req.headers['x-user-name'] as string
        const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === '_open'
        let username: string | null = null
        if (isPublic) {
          if (global.lx.config['user.enablePublicRestriction']) {
            const auth = req.headers['x-frontend-auth']
            if (auth !== global.lx.config['admin.password']) {
              res.writeHead(403, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: '权限不足：公共用户受限模式下需要管理员权限' }))
              return
            }
          }
          username = '_open'
        } else {
          username = verifyUserAuth(req)
        }
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        let body = ''
        req.on('data', chunk => { body += chunk })
        req.on('end', async () => {
          try {
            const payload = body ? JSON.parse(body) : {}
            const syncData = getSyncDownloadData(username!)
            if (payload.onlyIfEnabled && !syncData.applyDirTemplate) {
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: true, moved: 0, skipped: 0, failed: 0, message: '未开启同步歌单子目录模板' }))
              return
            }
            if (payload.fromNamingApply && !syncData.enabled && syncData.storageLocation !== 'custom' && Object.keys(syncData.playlists || {}).length === 0) {
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: true, moved: 0, skipped: 0, failed: 0, message: '未启用同步下载' }))
              return
            }
            const applyDir = typeof payload.applyDirTemplate === 'boolean'
              ? payload.applyDirTemplate
              : Boolean(syncData.applyDirTemplate)
            const renameFiles = payload.renameFiles === true
            const result = await reorganizeSyncDownloadFiles(username!, applyDir, { renameFiles })
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, ...result }))
          } catch (e: any) {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: e?.message || '重组同步歌单目录失败' }))
          }
        })
        return
      }

      // POST /api/user/sync-download/trigger  手动触发同步
      if (pathname === '/api/user/sync-download/trigger' && req.method === 'POST') {
        const reqUsername = req.headers['x-user-name'] as string
        const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === '_open'
        let username: string | null = null
        if (isPublic) {
          if (global.lx.config['user.enablePublicRestriction']) {
            const auth = req.headers['x-frontend-auth']
            if (auth !== global.lx.config['admin.password']) {
              res.writeHead(403, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: '权限不足：公共用户受限模式下需要管理员权限' }))
              return
            }
          }
          username = '_open'
        } else {
          username = verifyUserAuth(req)
        }
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        try {
          const targetPlId = urlObj.searchParams.get('playlistId') || undefined
          const result = await triggerUserSync(username, targetPlId)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, ...result }))
        } catch (e: any) { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, message: e.message })) }
        return
      }

      // POST /api/user/sync-download/cancel  取消/暂停当前同步
      if ((pathname === '/api/user/sync-download/cancel' || pathname === '/api/user/sync-download/pause') && req.method === 'POST') {
        const reqUsername = req.headers['x-user-name'] as string
        const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === '_open'
        let username: string | null = null
        if (isPublic) {
          username = '_open'
        } else {
          username = verifyUserAuth(req)
        }
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        const cancelled = cancelUserSync(username)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: true, cancelled, message: cancelled ? '已暂停同步' : '当前无正在进行的同步' }))
        return
      }

      // GET /api/user/sync-download/progress  轮询实时进度
      if (pathname === '/api/user/sync-download/progress' && req.method === 'GET') {
        const reqUsername = req.headers['x-user-name'] as string
        const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === '_open'
        let username: string | null = null
        if (isPublic) {
          username = '_open'
        } else {
          username = verifyUserAuth(req)
        }
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: true, data: getUserSyncProgress(username) }))
        return
      }

      // POST /api/user/sync-download/migrate-storage  迁移存储位置
      if (pathname === '/api/user/sync-download/migrate-storage' && req.method === 'POST') {
        const reqUsername = req.headers['x-user-name'] as string
        const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === '_open'
        let username: string | null = null
        if (isPublic) {
          username = '_open'
        } else {
          username = verifyUserAuth(req)
        }
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        void readBody(req).then(async body => {
          try {
            const { newLocation } = JSON.parse(body)
            if (!['root', 'data', 'custom'].includes(newLocation)) {
              res.writeHead(400, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: '无效的存储位置，仅支持 root / data / custom' }))
              return
            }
            // 同步运行中不允许切换
            if (isUserSyncRunning(username!)) {
              res.writeHead(409, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: '同步任务正在运行中，请先暂停同步再切换存储位置' }))
              return
            }
            // 如果选择 custom，验证该用户有自定义目录配置
            if (newLocation === 'custom') {
              const globalCustSwitch = !!global.lx.config['user.enableCustomMusicDir']
              const userCustCfg = global.lx.config.users?.find((u: any) => u.name === username)
              const hasCustomDir = globalCustSwitch && !!userCustCfg?.enableCustomMusicDir && !!userCustCfg?.customMusicDir
              if (!hasCustomDir) {
                res.writeHead(400, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: false, message: '该用户未配置自定义音乐目录' }))
                return
              }
            }

            let migrateResult: { moved: number; skipped: number; errors: number; message: string }

            // migrateSyncStorage 已支持全部三种方向（root↔data、root/data↔custom）
            migrateResult = await migrateSyncStorage(username!, newLocation as 'root' | 'data' | 'custom')

            // 保存新 storageLocation 到 data.json
            const syncData = getSyncDownloadData(username!)
            syncData.storageLocation = newLocation as 'root' | 'data' | 'custom'
            saveSyncDownloadData(username!, syncData)

            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, ...migrateResult }))
          } catch (e: any) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: e.message }))
          }
        })
        return
      }
      // ─────────────────────────────────────────────────────────────────────


      // [新增] Get User Settings (User Auth)
      if (pathname === '/api/user/settings' && req.method === 'GET') {
        const reqUsername = req.headers['x-user-name'] as string
        const isPublic = !reqUsername || reqUsername === 'default'
        let resolvedUsername: string | null = null

        if (isPublic && global.lx.config['user.enablePublicRestriction']) {
          resolvedUsername = '_open' // 公开受限用户允许访问 _open 空间
        } else {
          resolvedUsername = verifyUserAuth(req)
          if (!resolvedUsername) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
        }

        const userSpace = getUserSpace(resolvedUsername)
        const settingsPath = path.join(userSpace.dataManage.userDir, File.userSettingsJSON)

        if (fs.existsSync(settingsPath)) {
          const settingsData = fs.readFileSync(settingsPath, 'utf8')
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(settingsData)
        } else {
          // Return empty object instead of 404 to avoid console error on fresh installs
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end('{}')
        }
        return
      }

      // [新增] Update User Settings (User Auth)
      if (pathname === '/api/user/settings' && req.method === 'POST') {
        const reqUsername = req.headers['x-user-name'] as string
        const isPublic = !reqUsername || reqUsername === 'default'
        let resolvedUsername: string | null = null

        if (isPublic) {
          // 公开用户：若开启了限制，需要管理员密码
          if (global.lx.config['user.enablePublicRestriction']) {
            const auth = req.headers['x-frontend-auth']
            if (auth !== global.lx.config['admin.password']) {
              res.writeHead(403, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, error: '权限不足：公共用户保存设置受限，请先验证管理员身份。' }))
              return
            }
          }
          resolvedUsername = '_open'
        } else {
          resolvedUsername = verifyUserAuth(req)
          if (!resolvedUsername) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
        }

        void readBody(req).then(body => {
          try {
            const userSpace = getUserSpace(resolvedUsername!)
            const settingsPath = path.join(userSpace.dataManage.userDir, File.userSettingsJSON)

            let settings = JSON.parse(body)

            // [核心逻辑] 如果是受限的公开用户，仅允许保存白名单内的设置项
            if (resolvedUsername === '_open' && global.lx.config['user.enablePublicRestriction']) {
              const restrictedSettings: any = {}
              const allowedKeys = ['preferLocalLyrics', 'enableServerCache', 'enableServerLyricCache', 'serverCacheLocation', 'serverCacheNamingPattern', 'serverCacheCustomNamingTemplate', 'serverDownloadDirTemplate', 'downloadConcurrency', 'enableRemaster', 'preferredQuality', 'enableOnlyDownloadMode', 'enablePublicSources', 'embedLyricToFile', 'preferServerCache']
              allowedKeys.forEach(key => {
                if (settings[key] !== undefined) restrictedSettings[key] = settings[key]
              })
              settings = restrictedSettings
            }

            if (settings.serverCacheCustomNamingTemplate !== undefined) {
              const rawCustomTpl = String(settings.serverCacheCustomNamingTemplate ?? '')
              if (rawCustomTpl.trim() !== '' || settings.serverCacheNamingPattern === fileCache.CACHE_NAMING_PATTERNS.CUSTOM) {
                const validation = fileCache.validateNamingTemplate(rawCustomTpl)
                if (!validation.valid) {
                  res.writeHead(400, { 'Content-Type': 'application/json' })
                  res.end(JSON.stringify({ success: false, error: validation.error || '自定义文件名模板无效', message: validation.error || '自定义文件名模板无效' }))
                  return
                }
              }
            }
            if (settings.serverDownloadDirTemplate !== undefined) {
              const validation = fileCache.validateDirTemplate(settings.serverDownloadDirTemplate)
              if (!validation.valid) {
                res.writeHead(400, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: false, error: validation.error || '保存路径模板无效', message: validation.error || '保存路径模板无效' }))
                return
              }
            }

            fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf8')

            if (settings.serverCacheLocation !== undefined) {
              fileCache.setUserCacheLocation(resolvedUsername!, settings.serverCacheLocation)
            }
            if (settings.serverCacheNamingPattern !== undefined) {
              fileCache.setUserNamingPattern(resolvedUsername!, settings.serverCacheNamingPattern)
            }
            if (settings.serverCacheCustomNamingTemplate !== undefined) {
              fileCache.setUserCustomNamingTemplate(resolvedUsername!, settings.serverCacheCustomNamingTemplate)
            }
            if (settings.serverDownloadDirTemplate !== undefined) {
              fileCache.setUserDownloadDirTemplate(resolvedUsername!, settings.serverDownloadDirTemplate)
            }

            // 如果更新了网络歌单自动检测设置，同步更新后台任务调度器
            if (settings.networkListAutoCheckInterval !== undefined || settings.autoUpdateNetworkList !== undefined) {
              const taskConfig: { intervalMs?: number; enabled?: boolean } = {}
              if (settings.networkListAutoCheckInterval !== undefined) {
                const ms = scheduler.parseIntervalMs(settings.networkListAutoCheckInterval)
                if (ms) taskConfig.intervalMs = ms
              }
              if (settings.autoUpdateNetworkList !== undefined) {
                taskConfig.enabled = !!settings.autoUpdateNetworkList
              }
              scheduler.updateTaskConfig('network_list_autocheck', taskConfig)
            }

            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true }))
          } catch (err: any) {
            res.writeHead(400)
            res.end('Invalid JSON data')
          }
        })
        return
      }

      // [核心路由记录] Token 管理相关 API
      // 1. 获取/更新 Token 配置 (开启状态及列表)
      if (pathname === '/api/user/token/config') {
        const username = verifyUserAuth(req)
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }

        if (req.method === 'GET') {
          const config = getUserTokenConfig(username)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({
            success: true,
            config: {
              enabled: config.enabled,
              tokens: config.tokens
            }
          }))
        } else if (req.method === 'POST') {
          void readBody(req).then(body => {
            try {
              const { enabled } = JSON.parse(body)
              const config = getUserTokenConfig(username)
              const newEnabled = !!enabled

              // 只有状态发生物理改变（从 True 到 False 或反之）时才处理
              if (config.enabled !== newEnabled) {
                config.enabled = newEnabled
                saveUserTokenConfig(username, config) // 这里内部会自动更新内存缓存逻辑
                tokenLog.info(`User ${username} ${newEnabled ? 'enabled' : 'disabled'} persistent token auth`)
              }

              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: true }))
            } catch (e) {
              res.writeHead(400)
              res.end('Invalid Body')
            }
          })
        }
        return
      }

      // 3. 生成新 Token
      if (pathname === '/api/user/token/add' && req.method === 'POST') {
        const username = verifyUserAuth(req)
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }

        void readBody(req).then(body => {
          try {
            const { name, expireDays, expiresAt } = JSON.parse(body)
            const config = getUserTokenConfig(username)
            const newTokenValue = `lx_tk_${crypto.randomBytes(16).toString('hex')}`
            const newToken: UserToken = {
              name: name || '未命名 Token',
              token: newTokenValue,
              createdAt: Date.now(),
              expiresAt: (expiresAt !== undefined && expiresAt !== null) ? expiresAt : (expireDays ? Date.now() + (expireDays * 24 * 60 * 60 * 1000) : null),
              lastUsed: undefined
            }
            config.tokens.push(newToken)
            saveUserTokenConfig(username, config)
            tokenLog.info(`User ${username} generated a new token: ${name}`)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, token: newTokenValue }))
          } catch (e: any) {
            res.writeHead(400)
            res.end(e.message)
          }
        })
        return
      }

      // 3. 删除 Token
      if (pathname === '/api/user/token/remove' && req.method === 'POST') {
        const username = verifyUserAuth(req)
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }

        void readBody(req).then(body => {
          try {
            const { token, tokenMasked } = JSON.parse(body)
            // 优先使用完整 Token 删除，兼容旧的 tokenMasked
            const target = token || tokenMasked
            if (!target) {
              res.writeHead(400)
              res.end('Missing token identifier')
              return
            }

            const config = getUserTokenConfig(username)
            const initialCount = config.tokens.length

            config.tokens = config.tokens.filter(t => {
              if (target.startsWith('lx_tk_')) {
                return t.token !== target
              }
              // 回退：使用脱敏串匹配
              const m = `${t.token.slice(0, 6)}...${t.token.slice(-4)}`
              return m !== target
            })

            if (config.tokens.length !== initialCount) {
              saveUserTokenConfig(username, config)
              tokenLog.info(`User ${username} removed a token identifier: ${target.length > 20 ? target.slice(0, 10) + '...' : target}`)
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: true }))
            } else {
              // 注意：这里返回 404 表明没找到，前端会显示删除失败
              res.writeHead(404, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: 'Token not found' }))
            }
          } catch (e: any) {
            res.writeHead(400)
            res.end(e.message)
          }
        })
        return
      }

      // 4. 更新 Token 信息 (名称/有效期)
      if (pathname === '/api/user/token/update' && req.method === 'POST') {
        const username = verifyUserAuth(req)
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }

        void readBody(req).then(body => {
          try {
            const { tokenMasked, name, expireDays, expiresAt } = JSON.parse(body)
            const config = getUserTokenConfig(username)
            const tokenItem = config.tokens.find(t => {
              const masked = `${t.token.slice(0, 6)}...${t.token.slice(-4)}`
              return masked === tokenMasked
            })

            if (tokenItem) {
              if (name !== undefined) tokenItem.name = name
              if (expiresAt !== undefined) {
                tokenItem.expiresAt = expiresAt
              } else if (expireDays !== undefined) {
                tokenItem.expiresAt = expireDays ? Date.now() + (expireDays * 24 * 60 * 60 * 1000) : null
              }
              saveUserTokenConfig(username, config)
              tokenLog.info(`User ${username} updated token config: ${tokenMasked}`)
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: true }))
            } else {
              res.writeHead(404)
              res.end('Token not found')
            }
          } catch (e: any) {
            res.writeHead(400)
            res.end(e.message)
          }
        })
        return
      }

      // 5. 切换 Token 启用/禁用状态
      if (pathname === '/api/user/token/toggle' && req.method === 'POST') {
        const username = verifyUserAuth(req)
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }

        void readBody(req).then(body => {
          try {
            const { tokenMasked, disabled } = JSON.parse(body)
            const config = getUserTokenConfig(username)
            const tokenItem = config.tokens.find(t => {
              const masked = `${t.token.slice(0, 6)}...${t.token.slice(-4)}`
              return masked === tokenMasked
            })

            if (tokenItem) {
              tokenItem.disabled = !!disabled
              saveUserTokenConfig(username, config)
              tokenLog.info(`User ${username} ${disabled ? 'disabled' : 'enabled'} token: ${tokenMasked}`)
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: true }))
            } else {
              res.writeHead(404, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: 'Token not found' }))
            }
          } catch (e: any) {
            res.writeHead(400)
            res.end(e.message)
          }
        })
        return
      }

      // 5. 获取特定 Token 的审计日志
      if (pathname === '/api/user/token/logs' && req.method === 'GET') {
        const username = verifyUserAuth(req)
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }

        const tokenMaskedRaw = urlObj.searchParams.get('tokenMasked')
        const tokenMasked = tokenMaskedRaw ? decodeURIComponent(tokenMaskedRaw).trim() : ''

        if (!tokenMasked) {
          res.writeHead(400)
          res.end('Missing tokenMasked')
          return
        }

        try {
          // [路径修正] 直接指向根目录 logs/token.log (不依赖 global.lx.dataPath 下的 logs)
          const logPath = path.join(process.cwd(), 'logs', 'token.log')
          let logs: string[] = []
          if (fs.existsSync(logPath)) {
            const content = fs.readFileSync(logPath, 'utf8')
            logs = content.split('\n')
              .filter(line => line.trim().includes(tokenMasked))
              .reverse()
              .slice(0, 50)
          }
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, logs }))
        } catch (e) {
          res.writeHead(500)
          res.end('Error reading logs')
        }
        return
      }

      // [新增] Get User Sound Effects (User Auth)
      if (pathname === '/api/user/sound-effects' && req.method === 'GET') {
        const username = verifyUserAuth(req)
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }

        const soundEffects = loadUserData(username).soundEffects
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(soundEffects && typeof soundEffects === 'object' ? soundEffects : {}))
        return
      }

      // [后台任务] 获取所有后台定时任务状态
      if ((pathname === '/api/tasks/status' || pathname === '/api/music/tasks/status') && req.method === 'GET') {
        const reqUsername = req.headers['x-user-name'] as string
        const isPublic = !reqUsername || reqUsername === 'default'

        if (!isPublic && !verifyUserAuth(req)) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }

        const tasks = scheduler.getSchedulerStatus()
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: true, tasks }))
        return
      }

      // [后台任务] 手动触发后台定时任务执行
      if ((pathname === '/api/tasks/trigger' || pathname === '/api/music/tasks/trigger') && req.method === 'POST') {
        const reqUsername = req.headers['x-user-name'] as string
        const isPublic = !reqUsername || reqUsername === 'default'

        if (isPublic) {
          if (global.lx.config['user.enablePublicRestriction']) {
            const auth = req.headers['x-frontend-auth']
            if (auth !== global.lx.config['admin.password']) {
              res.writeHead(403, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: '权限不足：受限模式下需要管理员权限' }))
              return
            }
          }
        } else {
          if (!verifyUserAuth(req)) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
        }

        let taskId = urlObj.searchParams.get('id') || 'network_list_autocheck'
        if (taskId === 'sync_download') taskId = 'sync_download_task'
        void scheduler.executeTask(taskId).then(result => {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(result))
        }).catch(err => {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: err.message }))
        })
        return
      }

      // [后台任务] 通用任务用户数据接口（内存临时，重启后自动清除）
      // GET  /api/tasks/user-data?task=<taskId>  → 返回当前用户该任务的状态数据
      // POST /api/tasks/user-data?task=<taskId>  → 更新（如清除红点）
      if ((pathname === '/api/tasks/user-data' || pathname === '/api/music/tasks/user-data') &&
        (req.method === 'GET' || req.method === 'POST')) {
        const reqUsername = req.headers['x-user-name'] as string
        const isPublic = !reqUsername || reqUsername === 'default'
        let targetUser = '_open'
        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (verified) targetUser = verified
        }

        const taskId = urlObj.searchParams.get('task') || ''

        // 目前支持的任务类型：network_list_autocheck, sync_download_task
        if (taskId === 'network_list_autocheck') {
          if (req.method === 'GET') {
            const updatedListIds = getUpdatedListIds(targetUser)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, updatedListIds }))
            return
          }

          if (req.method === 'POST') {
            void readBody(req).then(body => {
              try {
                let clearId = ''
                if (typeof body === 'string') {
                  try { clearId = JSON.parse(body).listId || JSON.parse(body).id || '' } catch { clearId = body.trim() }
                } else if (body && typeof body === 'object') {
                  clearId = (body as any).listId || (body as any).id || ''
                }
                if (clearId) removeUpdatedListId(targetUser, clearId)
                const updatedListIds = getUpdatedListIds(targetUser)
                res.writeHead(200, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: true, updatedListIds }))
              } catch (err: any) {
                res.writeHead(500, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: false, message: err.message }))
              }
            })
            return
          }
        }

        if (taskId === 'sync_download_task' || taskId === 'sync_download') {
          if (req.method === 'GET') {
            const syncData = getSyncDownloadData(targetUser)
            const progress = getUserSyncProgress(targetUser)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, syncData, progress }))
            return
          }

          if (req.method === 'POST') {
            void readBody(req).then(async body => {
              try {
                let action = ''
                if (typeof body === 'string') {
                  try { action = JSON.parse(body).action || '' } catch { }
                } else if (body && typeof body === 'object') {
                  action = (body as any).action || ''
                }
                if (action === 'trigger') {
                  const result = await triggerUserSync(targetUser)
                  res.writeHead(200, { 'Content-Type': 'application/json' })
                  res.end(JSON.stringify({ success: true, ...result }))
                } else {
                  res.writeHead(200, { 'Content-Type': 'application/json' })
                  res.end(JSON.stringify({ success: true }))
                }
              } catch (err: any) {
                res.writeHead(500, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: false, message: err.message }))
              }
            })
            return
          }
        }

        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: false, message: '未知任务或不支持的操作' }))
        return
      }

      // [新增] Update User Sound Effects (User Auth)
      if (pathname === '/api/user/sound-effects' && req.method === 'POST') {
        const username = verifyUserAuth(req)
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }

        void readBody(req).then(body => {
          try {
            const parsed = JSON.parse(body)
            const data = loadUserData(username)
            data.soundEffects = parsed
            saveUserData(username, data)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true }))
          } catch (err: any) {
            res.writeHead(400)
            res.end('Invalid JSON data')
          }
        })
        return
      }

      // Background matching uses the same authentication as manual linking.
      if (pathname.startsWith('/api/music/auto-link/')) {
        const username = verifyUserAuth(req)
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        try {
          let data: any
          if (pathname === '/api/music/auto-link/status' && req.method === 'GET') {
            data = autoLinkQueue.status(username, Number(urlObj.searchParams.get('offset') || 0), Number(urlObj.searchParams.get('limit') || 200))
          } else if (pathname === '/api/music/auto-link/cancel' && req.method === 'POST') {
            data = autoLinkQueue.cancel(username)
          } else if (pathname === '/api/music/auto-link/candidates' && req.method === 'GET') {
            data = await autoLinkQueue.candidates(username, urlObj.searchParams.get('custom') === 'true')
          } else if (pathname === '/api/music/auto-link/start' && req.method === 'POST') {
            const body = JSON.parse(await readBody(req))
            const custom = body.custom === true
            if (custom && !getUserConfig(username)?.allowWriteCustomMusicDir) throw new Error('管理员未允许写入自定义目录')
            data = await autoLinkQueue.start(username, body.keys, body.sources, custom, urlObj.searchParams.get('browseLocation') || fileCache.getUserCacheLocation(username), body.concurrency, body.appleCountry, body.allowCrossLangDomestic, body.allowCrossLangExtended, body.writeOptions)
          } else {
            res.writeHead(404, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Not Found' }))
            return
          }
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, data }))
        } catch (e: any) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: e.message || '智能检测请求失败' }))
        }
        return
      }

      // Local music remaster APIs use the same account access rules as other cache operations.
      if (pathname.startsWith('/api/music/remaster/')) {
        const username = getCacheRequestUsername(req)
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        if (pathname === '/api/music/remaster/start' && req.method === 'POST') {
          try {
            const body = JSON.parse(await readBody(req))
            const explicitIsCustomDir = body?.isCustomDir === undefined ? undefined : Boolean(body?.isCustomDir)

            if (explicitIsCustomDir) {
              const userCfg = getUserConfig(username)
              if (!userCfg?.allowOperateCustomMusicDir) {
                res.writeHead(403, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: false, message: '管理员未允许操作自定义目录中的文件' }))
                return
              }
            }

            const data = await remasterQueue.start(username, String(body?.targetQuality || ''), body?.filenames, explicitIsCustomDir)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, data }))
          } catch (err: any) {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: err?.message || '启动洗版失败' }))
          }
          return
        }

        if (pathname === '/api/music/remaster/status' && req.method === 'GET') {
          const offset = Number(urlObj.searchParams.get('offset') || 0)
          const limit = Number(urlObj.searchParams.get('limit') || 200)
          const data = remasterQueue.getStatus(username, offset, limit)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, data }))
          return
        }

        if (pathname === '/api/music/remaster/cancel' && req.method === 'POST') {
          const cancelled = remasterQueue.cancel(username)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, data: { cancelled } }))
          return
        }

        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: false, message: 'Not Found' }))
        return
      }

      // [新增] File Cache APIs
      // 1. Config Cache Location
      if (pathname === '/api/music/cache/config' && req.method === 'POST') {
        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const isPublic = !reqUsername || reqUsername === '_open' || reqUsername === 'default'
        let username = '_open'

        // 具名用户必须通过 Token（或兼容密码）验证身份
        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }

        void readBody(req).then(async body => {
          try {
            const { location, namingPattern, customNamingTemplate, downloadDirTemplate, resetToSystemDefault } = JSON.parse(body)
            let updated = false

            const userSpace = getUserSpace(username)
            const settingsPath = path.join(userSpace.dataManage.userDir, File.userSettingsJSON)
            let userSettings: any = {}
            if (fs.existsSync(settingsPath)) {
              try {
                userSettings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
              } catch (e) { }
            }

            if (resetToSystemDefault === true) {
              if (isPublic && global.lx.config['user.enablePublicRestriction']) {
                const auth = req.headers['x-frontend-auth']
                if (auth !== global.lx.config['admin.password']) {
                  res.writeHead(403, { 'Content-Type': 'application/json' })
                  res.end(JSON.stringify({ success: false, error: '权限不足：公共用户重置命名或目录模板受限，请输入管理员密码。' }))
                  return
                }
              }
              delete userSettings.serverCacheNamingPattern
              delete userSettings.serverCacheCustomNamingTemplate
              delete userSettings.serverDownloadDirTemplate
              fs.writeFileSync(settingsPath, JSON.stringify(userSettings, null, 2), 'utf8')
              fileCache.invalidateUserCacheLocations()
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({
                success: true,
                reset: true,
                effective: {
                  namingPattern: fileCache.getUserNamingPattern(username),
                  customNamingTemplate: fileCache.getUserCustomNamingTemplate(username),
                  downloadDirTemplate: fileCache.getUserDownloadDirTemplate(username),
                },
              }))
              return
            }

            if (customNamingTemplate !== undefined) {
              const rawCustomTpl = String(customNamingTemplate ?? '')
              const effectivePattern = namingPattern || userSettings.serverCacheNamingPattern || fileCache.getUserNamingPattern(username)
              if (rawCustomTpl.trim() !== '' || effectivePattern === fileCache.CACHE_NAMING_PATTERNS.CUSTOM) {
                const validation = fileCache.validateNamingTemplate(rawCustomTpl)
                if (!validation.valid) {
                  res.writeHead(400, { 'Content-Type': 'application/json' })
                  res.end(JSON.stringify({ success: false, error: validation.error || '自定义文件名模板无效', message: validation.error || '自定义文件名模板无效' }))
                  return
                }
              }
            }

            if (downloadDirTemplate !== undefined) {
              const validation = fileCache.validateDirTemplate(downloadDirTemplate)
              if (!validation.valid) {
                res.writeHead(400, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: false, error: validation.error || '保存路径模板无效', message: validation.error || '保存路径模板无效' }))
                return
              }
            }

            // 公开用户受限时，修改任意缓存位置/命名/目录模板均需管理员密码
            const hasTemplateChange = Boolean(namingPattern) || customNamingTemplate !== undefined || downloadDirTemplate !== undefined
            if (hasTemplateChange && isPublic && global.lx.config['user.enablePublicRestriction']) {
              const auth = req.headers['x-frontend-auth']
              if (auth !== global.lx.config['admin.password']) {
                res.writeHead(403, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: false, error: '权限不足：公共用户修改命名或目录模板受限，请输入管理员密码。' }))
                return
              }
            }

            if (location) {
              if (location !== fileCache.getUserCacheLocation(username)) {
                // 公开用户：需要管理员密码才能修改
                if (isPublic && global.lx.config['user.enablePublicRestriction']) {
                  const auth = req.headers['x-frontend-auth']
                  if (auth !== global.lx.config['admin.password']) {
                    res.writeHead(403, { 'Content-Type': 'application/json' })
                    res.end(JSON.stringify({ success: false, error: '权限不足：公共用户修改缓存位置受限，请输入管理员密码。' }))
                    return
                  }
                }
                fileCache.setUserCacheLocation(username, location)
                userSettings.serverCacheLocation = location
                updated = true
              }
            }

            if (namingPattern) {
              const normalizedNamingPattern = fileCache.setUserNamingPattern(username, namingPattern)
              userSettings.serverCacheNamingPattern = normalizedNamingPattern
              updated = true
            }

            if (customNamingTemplate !== undefined) {
              const normalizedCustomTpl = fileCache.setUserCustomNamingTemplate(username, customNamingTemplate)
              userSettings.serverCacheCustomNamingTemplate = normalizedCustomTpl
              updated = true
            }

            if (downloadDirTemplate !== undefined) {
              const normalizedDirTpl = fileCache.setUserDownloadDirTemplate(username, downloadDirTemplate)
              userSettings.serverDownloadDirTemplate = normalizedDirTpl
              updated = true
            }

            if (updated) {
              fs.writeFileSync(settingsPath, JSON.stringify(userSettings, null, 2), 'utf8')
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: true }))
            } else {
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: true, message: 'No changes' }))
            }
          } catch (e) {
            res.writeHead(500)
            res.end('Error')
          }
        })
        return
      }

      // 1.045 User Custom Naming & Directory Template Presets (stored in data.json)
      if (pathname === '/api/music/naming-presets' && (req.method === 'GET' || req.method === 'POST' || req.method === 'DELETE')) {
        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const isPublic = !reqUsername || reqUsername === '_open' || reqUsername === 'default'
        let username = '_open'
        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }

        if (req.method === 'GET') {
          try {
            const presets = getNamingPresets(username)
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
            res.end(JSON.stringify({ success: true, presets }))
          } catch (err: any) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: err?.message || '读取自定义预设失败' }))
          }
          return
        }

        if (isPublic && global.lx.config['user.enablePublicRestriction']) {
          const auth = req.headers['x-frontend-auth']
          if (auth !== global.lx.config['admin.password']) {
            res.writeHead(403, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: '权限不足：公共用户管理自定义模板预设受限，请输入管理员密码。' }))
            return
          }
        }

        void readBody(req).then(body => {
          try {
            const payload = body ? JSON.parse(body) : {}
            if (req.method === 'DELETE') {
              const targetId = String(payload.id || urlObj.searchParams.get('id') || '').trim()
              if (!targetId) {
                res.writeHead(400, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: false, message: '缺少预设 ID' }))
                return
              }
              const current = getNamingPresets(username)
              const next = current.filter(item => item.id !== targetId)
              const saved = saveNamingPresets(username, next)
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: true, presets: saved }))
              return
            }

            // POST: create or update preset
            const type = payload.type === 'filename' ? 'filename' : (payload.type === 'dir' ? 'dir' : '')
            if (!type) {
              res.writeHead(400, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: '无效的预设类型（需为 dir 或 filename）' }))
              return
            }
            const name = String(payload.name ?? '').trim().slice(0, 40)
            if (!name) {
              res.writeHead(400, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: '请输入预设名称' }))
              return
            }
            const rawTpl = String(payload.template ?? '')
            const validation = type === 'dir'
              ? fileCache.validateDirTemplate(rawTpl)
              : fileCache.validateNamingTemplate(rawTpl)
            if (!validation.valid) {
              res.writeHead(400, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: validation.error || '模板格式无效' }))
              return
            }
            const normalizedTpl = type === 'dir'
              ? fileCache.normalizeDownloadDirTemplate(rawTpl)
              : fileCache.normalizeCustomNamingTemplate(rawTpl)

            const current = getNamingPresets(username)
            const now = Date.now()
            const existingId = typeof payload.id === 'string' && payload.id.trim() ? payload.id.trim() : ''
            let presetId = existingId || `preset_${now}_${Math.random().toString(36).slice(2, 7)}`
            const next = [...current]
            const idx = existingId
              ? next.findIndex(item => item.id === existingId)
              : next.findIndex(item => item.type === type && item.name === name)

            if (idx >= 0) {
              presetId = next[idx].id
              next[idx] = {
                ...next[idx],
                name,
                type,
                template: normalizedTpl,
                updatedAt: now,
              }
            } else {
              if (next.length >= 60) {
                res.writeHead(400, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: false, message: '自定义预设数量已达上限（60 个），请先删除不需要的预设' }))
                return
              }
              next.unshift({
                id: presetId,
                name,
                type,
                template: normalizedTpl,
                createdAt: now,
                updatedAt: now,
              })
            }

            const saved = saveNamingPresets(username, next)
            const savedItem = saved.find(item => item.id === presetId)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, preset: savedItem, presets: saved }))
          } catch (err: any) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: err?.message || '保存自定义预设失败' }))
          }
        })
        return
      }

      // 1.046 Per-Platform Naming & Directory Template Overrides (stored in data.json)
      if (pathname === '/api/music/naming-platform-templates' && (req.method === 'GET' || req.method === 'POST')) {
        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const isPublic = !reqUsername || reqUsername === '_open' || reqUsername === 'default'
        let username = '_open'
        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }

        if (req.method === 'GET') {
          try {
            const platformTemplates = getPlatformTemplates(username)
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
            res.end(JSON.stringify({ success: true, platformTemplates }))
          } catch (err: any) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: err?.message || '读取分平台模板失败' }))
          }
          return
        }

        if (isPublic && global.lx.config['user.enablePublicRestriction']) {
          const auth = req.headers['x-frontend-auth']
          if (auth !== global.lx.config['admin.password']) {
            res.writeHead(403, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: '权限不足：公共用户修改分平台模板受限，请输入管理员密码。' }))
            return
          }
        }

        void readBody(req).then(body => {
          try {
            const payload = body ? JSON.parse(body) : {}
            const rawMap = payload.platformTemplates && typeof payload.platformTemplates === 'object'
              ? payload.platformTemplates
              : {}
            const allowedPlatforms = new Set(['tx', 'wy', 'kg', 'kw', 'mg', 'bd', 'qishui', 'local'])
            const cleaned: Record<string, any> = {}
            const now = Date.now()

            for (const [k, raw] of Object.entries(rawMap)) {
              const key = String(k || '').trim().toLowerCase()
              if (!allowedPlatforms.has(key) || !raw || typeof raw !== 'object') continue
              const cfg = raw as any
              const enabled = cfg.enabled === true
              const pattern = cfg.namingPattern ? fileCache.normalizeNamingPattern(cfg.namingPattern) : undefined
              const customTpl = cfg.customNamingTemplate !== undefined ? String(cfg.customNamingTemplate) : undefined
              const dirTpl = cfg.downloadDirTemplate !== undefined ? String(cfg.downloadDirTemplate) : undefined

              if (enabled) {
                if (pattern === fileCache.CACHE_NAMING_PATTERNS.CUSTOM && customTpl !== undefined) {
                  const v = fileCache.validateNamingTemplate(customTpl)
                  if (!v.valid) {
                    res.writeHead(400, { 'Content-Type': 'application/json' })
                    res.end(JSON.stringify({ success: false, message: `[${fileCache.getPlatformDisplayName(key)}] ${v.error}` }))
                    return
                  }
                }
                if (dirTpl !== undefined) {
                  const v = fileCache.validateDirTemplate(dirTpl)
                  if (!v.valid) {
                    res.writeHead(400, { 'Content-Type': 'application/json' })
                    res.end(JSON.stringify({ success: false, message: `[${fileCache.getPlatformDisplayName(key)}] ${v.error}` }))
                    return
                  }
                }
              }

              cleaned[key] = {
                enabled,
                ...(pattern ? { namingPattern: pattern } : {}),
                ...(customTpl !== undefined ? { customNamingTemplate: fileCache.normalizeCustomNamingTemplate(customTpl) } : {}),
                ...(dirTpl !== undefined ? { downloadDirTemplate: fileCache.normalizeDownloadDirTemplate(dirTpl) } : {}),
                updatedAt: now,
              }
            }

            const saved = savePlatformTemplates(username, cleaned)
            fileCache.setUserPlatformTemplates(username, saved)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, platformTemplates: saved }))
          } catch (err: any) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: err?.message || '保存分平台模板失败' }))
          }
        })
        return
      }

      // 1.047 Real Downloaded Songs Preview Samples for Naming Template Studio
      if (pathname === '/api/music/naming-preview-samples' && req.method === 'GET') {
        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const isPublic = !reqUsername || reqUsername === '_open' || reqUsername === 'default'
        let username = '_open'
        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }
        try {
          const displayUser = username === '_open' ? '用户' : username
          const syncData = getSyncDownloadData(username)
          const syncEnabled = Boolean(syncData.enabled)
          const syncStorageLocation = syncData.storageLocation || 'data'
          const syncApplyDirTemplate = Boolean(syncData.applyDirTemplate)

          // 解析已配置同步歌单的目录名集合
          const playlistFolderSet = new Set<string>()
          const playlistsMap = syncData.playlists || {}
          for (const pl of Object.values(playlistsMap) as any[]) {
            const raw = String(pl?.subPath || pl?.folderName || pl?.name || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
            if (raw) playlistFolderSet.add(raw)
          }
          const configuredPlaylistIds = new Set<string>(Object.keys(playlistsMap))
          if (configuredPlaylistIds.size > 0) {
            try {
              const userSpace = getUserSpace(username)
              const listData = await userSpace.listManage.getListData()
              for (const l of (listData?.userList ?? [])) {
                if (configuredPlaylistIds.has(l.id)) {
                  const dirName = String(l.name || l.id)
                    .replace(/[\\/:*?"<>|]/g, '_')
                    .replace(/\s+/g, ' ')
                    .trim()
                    .substring(0, 80)
                    .replace(/^\/+|\/+$/g, '')
                  if (dirName) playlistFolderSet.add(dirName)
                }
              }
            } catch { /* ignore */ }
          }
          const sortedPlaylistFolders = Array.from(playlistFolderSet).sort((a, b) => b.length - a.length)

          const matchPlaylistFolder = (subPath?: string, filename?: string): string => {
            const cleanSub = String(
              subPath || (filename && filename.includes('/') ? filename.slice(0, filename.lastIndexOf('/')) : '')
            ).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
            if (!cleanSub) return ''
            return sortedPlaylistFolders.find(pf => cleanSub === pf || cleanSub.startsWith(pf + '/')) || ''
          }

          const pickDiverseSamples = (items: any[], maxCount = 8) => {
            const sorted = [...items].sort((a, b) => (b.mtime || 0) - (a.mtime || 0))
            const picked: any[] = []
            const seenBuckets = new Set<string>()
            for (const item of sorted) {
              const src = String(item.source || 'local').toLowerCase()
              const pf = matchPlaylistFolder(item.subPath, item.filename)
              const bucket = `${src}::${pf}`
              if (!seenBuckets.has(bucket)) {
                seenBuckets.add(bucket)
                picked.push(item)
                if (picked.length >= maxCount) break
              }
            }
            for (const item of sorted) {
              if (picked.length >= maxCount) break
              if (!picked.includes(item)) picked.push(item)
            }
            return picked
          }

          const mapSampleItem = (item: any, idx: number, rootKey: 'root' | 'data' | 'custom', rootLabel: string) => {
            const playlistFolder = matchPlaylistFolder(item.subPath, item.filename)
            const coverUrl = item.hasCover && item.filename
              ? (rootKey === 'custom'
                ? `/api/music/custom/cover?filename=${encodeURIComponent(item.filename)}&user=${encodeURIComponent(username)}`
                : `/api/music/cache/cover?filename=${encodeURIComponent(item.filename)}&location=${encodeURIComponent(rootKey)}&user=${encodeURIComponent(username)}`)
              : (item.img || '')
            return {
              key: `${rootKey}_${idx}`,
              isReal: true,
              storageRootKey: rootKey,
              storageRootLabel: rootLabel,
              isPlaylistSong: Boolean(playlistFolder),
              playlistFolder,
              label: `${item.name || '未知'} · ${item.singer || '未知'}`,
              platformBadge: item.source || 'local',
              currentFilename: item.filename || '',
              currentSubPath: item.subPath || '',
              coverUrl,
              song: {
                id: item.id,
                songmid: item.songmid || item.id,
                name: item.name,
                singer: item.singer,
                albumName: item.album || '',
                albumArtist: item.albumArtist || item.singer || '',
                albumId: item.albumId || '',
                source: item.source || 'local',
                platform: fileCache.getPlatformDisplayName(item.source || 'local'),
                sourceName: item.sourceName || fileCache.getPlatformDisplayName(item.source || 'local'),
                quality: item.quality || 'flac',
                interval: item.interval || '',
                track: item.track ?? '',
                disc: item.disc ?? '',
                year: item.year ?? '',
                genre: item.genre ?? '',
                language: item.language ?? '',
                company: item.company ?? '',
                bitrate: item.bitrate ?? '',
                sampleRate: item.sampleRate ?? '',
                bitDepth: item.bitDepth ?? '',
                ext: (item.ext || 'flac').replace(/^\./, ''),
              },
              ext: (item.ext || 'flac').replace(/^\./, ''),
            }
          }

          const rootMusic = fileCache.indexManager.getAll(username, 'music', fileCache.CACHE_ROOTS.ROOT, false) || []
          const dataMusic = fileCache.indexManager.getAll(username, 'music', fileCache.CACHE_ROOTS.DATA, false) || []

          let customDir = customMusicManager.getCustomMusicDir(username) || ''
          if (!customDir && syncStorageLocation === 'custom' && syncData.lastCustomMusicDir) {
            customDir = syncData.lastCustomMusicDir
          }
          let customMusic: any[] = []
          if (customDir && fs.existsSync(customDir)) {
            customMusic = customMusicManager.customIndexManager.getAll(username) || []
            if (customMusic.length === 0) {
              const idxPath = path.join(customDir, 'custom_index.json')
              if (fs.existsSync(idxPath)) {
                try {
                  const raw = JSON.parse(fs.readFileSync(idxPath, 'utf-8'))
                  customMusic = Object.values(raw || {})
                } catch { /* ignore */ }
              }
            }
          }

          const rootLabel = `music/${displayUser}`
          const dataLabel = `data/music/${displayUser}`
          const customBase = customDir ? path.basename(path.resolve(customDir)) : ''
          const customLabel = customBase ? `自定义目录 (${customBase})` : '自定义目录'

          const pickedRoot = pickDiverseSamples(rootMusic, 8).map((it, i) => mapSampleItem(it, i, 'root', rootLabel))
          const pickedData = pickDiverseSamples(dataMusic, 8).map((it, i) => mapSampleItem(it, i, 'data', dataLabel))
          const pickedCustom = (syncEnabled || syncStorageLocation === 'custom' || customMusic.length > 0)
            ? pickDiverseSamples(customMusic, 8).map((it, i) => mapSampleItem(it, i, 'custom', customLabel))
            : []

          const samples = [...pickedRoot, ...pickedData, ...pickedCustom]
          const roots: Array<{
            key: 'root' | 'data' | 'custom'
            label: string
            totalCount: number
            sampleCount: number
            isSyncTarget: boolean
            customDirPath?: string
          }> = [
            {
              key: 'root',
              label: rootLabel,
              totalCount: rootMusic.length,
              sampleCount: pickedRoot.length,
              isSyncTarget: syncEnabled && syncStorageLocation === 'root',
            },
            {
              key: 'data',
              label: dataLabel,
              totalCount: dataMusic.length,
              sampleCount: pickedData.length,
              isSyncTarget: syncEnabled && syncStorageLocation === 'data',
            },
          ]
          if (syncEnabled && syncStorageLocation === 'custom' || customMusic.length > 0 || Boolean(customDir)) {
            roots.push({
              key: 'custom',
              label: customLabel,
              totalCount: customMusic.length,
              sampleCount: pickedCustom.length,
              isSyncTarget: syncEnabled && syncStorageLocation === 'custom',
              customDirPath: customDir || undefined,
            })
          }

          const totalMusicCount = rootMusic.length + dataMusic.length + customMusic.length
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify({
            success: true,
            totalMusicCount,
            samples,
            roots,
            syncInfo: {
              enabled: syncEnabled,
              storageLocation: syncStorageLocation,
              applyDirTemplate: syncApplyDirTemplate,
              playlistFolders: sortedPlaylistFolders,
            },
          }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: err?.message || '读取真实曲库示例失败' }))
        }
        return
      }

      // 1.05 Get Real Cache & Download Directories
      if (pathname === '/api/music/cache/directories' && req.method === 'GET') {
        const parsedUrl = url.parse(req.url || '', true)
        const locationQuery = (parsedUrl.query.location as string) || undefined
        const onlyDownloadQuery = parsedUrl.query.onlyDownload === 'true' || parsedUrl.query.onlyDownload === '1'

        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const isPublic = !reqUsername || reqUsername === '_open' || reqUsername === 'default'
        let username = '_open'

        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }

        const effectiveLocation = locationQuery || fileCache.getUserCacheLocation(username)
        const cacheDir = fileCache.getCacheDir(username, false, effectiveLocation)
        const downloadDir = fileCache.getCacheDir(username, true, effectiveLocation)

        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({
          success: true,
          data: {
            username,
            location: effectiveLocation,
            isOnlyDownloadMode: onlyDownloadQuery,
            isSameDirectory: !onlyDownloadQuery,
            cacheDirectory: cacheDir,
            downloadDirectory: onlyDownloadQuery ? downloadDir : cacheDir,
            rawDownloadDirectory: downloadDir,
            rootType: effectiveLocation === 'data' ? 'DATA_PATH (WebDAV同步)' : '运行目录 (仅本地)',
            isWebDAVSynced: effectiveLocation === 'data'
          }
        }))
        return
      }

      // 1.1 Sync Cache Index
      if (pathname === '/api/music/cache/sync' && req.method === 'POST') {
        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const isPublic = !reqUsername || reqUsername === '_open' || reqUsername === 'default'
        let username = '_open'

        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }

        try {
          await fileCache.syncCacheIndex(username)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, message: 'Sync completed' }))
        } catch (e) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Sync failed: ' + (e as any).message }))
        }
        return
      }

      // 1.1-B Get Subdirectories
      if (pathname === '/api/music/cache/subdirs' && req.method === 'GET') {
        const reqUsername = (req.headers['x-user-name'] as string) || urlObj.searchParams.get('user') || ''
        const isPublic = !reqUsername || reqUsername === '_open' || reqUsername === 'default'
        let username = '_open'

        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }
        const folder = (urlObj.searchParams.get('folder') as 'cache' | 'music') || 'music'
        const subdirs = fileCache.getSubDirectories(username, folder)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: true, data: subdirs }))
        return
      }

      // 1.1-C Create Subdirectory
      if (pathname === '/api/music/cache/mkdir' && req.method === 'POST') {
        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const isPublic = !reqUsername || reqUsername === '_open' || reqUsername === 'default'
        let username = '_open'

        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }
        void readBody(req).then(body => {
          try {
            const { folder, subPath } = JSON.parse(body)
            if (!folder || !subPath) {
              res.writeHead(400)
              res.end('Missing params')
              return
            }
            const success = fileCache.createSubDirectory(username, folder, subPath)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success }))
          } catch (e) {
            res.writeHead(500)
            res.end('Error')
          }
        })
        return
      }

      // 1.1-D Categorize Files
      if (pathname === '/api/music/cache/categorize' && req.method === 'POST') {
        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const isPublic = !reqUsername || reqUsername === '_open' || reqUsername === 'default'
        let username = '_open'

        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }
        void readBody(req).then(async body => {
          try {
            const { filenames, subPath } = JSON.parse(body)
            if (!Array.isArray(filenames)) {
              res.writeHead(400)
              res.end('Missing params')
              return
            }
            const result = await fileCache.categorizeFiles(filenames, subPath, username)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, ...result }))
          } catch (e) {
            res.writeHead(500)
            res.end('Error')
          }
        })
        return
      }

      // 1.1-E Rename Subdirectory
      if (pathname === '/api/music/cache/subdirs/rename' && req.method === 'POST') {
        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const auth = req.headers['x-frontend-auth']
        const isAdmin = !!(auth && auth === global.lx.config['admin.password'])
        const isPublic = !reqUsername || reqUsername === '_open' || reqUsername === 'default'
        let username = '_open'

        if (isPublic) {
          if (!isAdmin) {
            res.writeHead(403, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: '权限不足：修改公共本地分类需要验证管理员权限。' }))
            return
          }
        } else {
          const verified = verifyUserAuth(req)
          if (!verified) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }

        void readBody(req).then(body => {
          try {
            const { folder = 'music', oldSubPath, newSubPath } = JSON.parse(body)
            if (!oldSubPath || !newSubPath) {
              res.writeHead(400, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: '缺少参数' }))
              return
            }
            const result = fileCache.renameSubDirectory(username, folder, oldSubPath.trim(), newSubPath.trim())
            res.writeHead(result.success ? 200 : 400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify(result))
          } catch (e: any) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: e?.message || 'Server error' }))
          }
        })
        return
      }

      // 检查文件夹是否有效
      if (pathname === '/api/utils/check-dir' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        void readBody(req).then(body => {
          try {
            const { dirPath } = JSON.parse(body)
            if (!dirPath || typeof dirPath !== 'string' || !dirPath.trim()) {
              res.writeHead(400, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: '请输入路径' }))
              return
            }
            const absolutePath = path.resolve(dirPath.trim())
            if (!fs.existsSync(absolutePath)) {
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: '目录不存在，请检查路径是否正确' }))
              return
            }
            const stat = fs.statSync(absolutePath)
            if (!stat.isDirectory()) {
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: '指定路径不是一个有效的目录' }))
              return
            }
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, message: '目录可用', path: absolutePath }))
          } catch (e: any) {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: e?.message || '检测目录发生错误' }))
          }
        })
        return
      }

      // 1.1-F Delete Subdirectory
      if (pathname === '/api/music/cache/subdirs/delete' && req.method === 'POST') {
        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const auth = req.headers['x-frontend-auth']
        const isAdmin = !!(auth && auth === global.lx.config['admin.password'])
        const isPublic = !reqUsername || reqUsername === '_open' || reqUsername === 'default'
        let username = '_open'

        if (isPublic) {
          if (!isAdmin) {
            res.writeHead(403, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: '权限不足：删除公共本地分类需要验证管理员权限。' }))
            return
          }
        } else {
          const verified = verifyUserAuth(req)
          if (!verified) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }

        void readBody(req).then(body => {
          try {
            const { folder = 'music', subPath, deleteSongs = false } = JSON.parse(body)
            if (!subPath) {
              res.writeHead(400, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: '缺少 subPath 参数' }))
              return
            }
            const result = fileCache.deleteSubDirectory(username, folder, subPath.trim(), !!deleteSongs)
            res.writeHead(result.success ? 200 : 400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify(result))
          } catch (e: any) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: e?.message || 'Server error' }))
          }
        })
        return
      }

      // 1.2 Batch Rename Cache Files
      if (pathname === '/api/music/cache/rename' && req.method === 'POST') {
        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const isPublic = !reqUsername || reqUsername === '_open' || reqUsername === 'default'
        let username = '_open'

        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }

        try {
          let applyDirTemplate = false
          let preserveManualSubPath = true
          let renameFiles = true
          let dryRun = false
          let conflictStrategy: 'suffix' | 'skip' = 'skip'
          try {
            const rawBody = await readBody(req, 64 * 1024)
            if (rawBody && rawBody.trim()) {
              const parsed = JSON.parse(rawBody)
              if (parsed && typeof parsed === 'object') {
                if (typeof parsed.applyDirTemplate === 'boolean') applyDirTemplate = parsed.applyDirTemplate
                if (typeof parsed.preserveManualSubPath === 'boolean') preserveManualSubPath = parsed.preserveManualSubPath
                if (typeof parsed.renameFiles === 'boolean') renameFiles = parsed.renameFiles
                if (typeof parsed.dryRun === 'boolean') dryRun = parsed.dryRun
                if (parsed.conflictStrategy === 'suffix' || parsed.conflictStrategy === 'skip') conflictStrategy = parsed.conflictStrategy
              }
            }
          } catch {
            // Optional body; ignore empty/invalid JSON and use defaults
          }

          if (dryRun === true) {
            const plan = await planCacheRename({
              user: username,
              cloud: false,
              applyDirTemplate,
              preserveManualSubPath,
              renameFiles,
              conflictStrategy,
              limit: 50,
            })
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({
              success: true,
              dryRun: true,
              conflictStrategy,
              scanned: plan.scanned,
              ready: plan.ready,
              unchanged: plan.unchanged,
              conflicts: plan.conflicts,
              conflictResolvedCount: plan.conflictResolvedCount || 0,
              conflictGroups: plan.conflictGroups || [],
              missing: plan.missing,
              truncated: plan.truncated,
              items: plan.items,
            }))
            return
          }

          let result: any
          if (global.lx.config['openlist.enable']) {
            const r: any = await (applyCacheRename as any)({
              user: username,
              applyDirTemplate,
              preserveManualSubPath,
              renameFiles,
              conflictStrategy,
            })
            result = {
              success: true,
              successCount: r.renamed,
              skipCount: r.skipped,
              conflictCount: r.conflicts || 0,
              failCount: r.failed || 0,
              cloudRenamed: r.cloudRenamed,
              dbUpdated: r.dbUpdated,
            }
          } else {
            const batchResult = await fileCache.batchRenameCacheFiles(username, {
              applyDirTemplate,
              preserveManualSubPath,
              renameFiles,
              conflictStrategy,
            })
            result = { ...batchResult, success: true }
          }
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(result))
        } catch (e) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Rename failed: ' + (e as any).message }))
        }
        return
      }

      // One authenticated, local-only decision for a bounded set of recording IDs.
      if (pathname === '/api/music/cache/select' && req.method === 'POST') {
        const requestedOwner = req.headers['x-user-name']
        const verified = verifyUserAuth(req)
        const named = requestedOwner && !['open', '_open', 'default'].includes(String(requestedOwner))
        if (((req.headers['x-user-token'] || named) && !verified) || (named && requestedOwner !== verified) ||
          (verified && (verified === '.' || verified === '..' || /[\\/:\0]/.test(verified) ||
            !global.lx.config.users.some(user => user.name === verified && !user.disabled))) ||
          (!verified && !checkPlayerAuth(req))) {
          res.writeHead(401, { 'Cache-Control': 'no-store' }); res.end(); return
        }
        const owner = verified || '_open'
        if (!verified && global.lx.config['user.enablePublicRestriction'] &&
          !global.lx.config['user.enablePublicNonAdminLocalMusic'] &&
          !(req.headers['x-frontend-auth'] && req.headers['x-frontend-auth'] === global.lx.config['admin.password'])) {
          // This visitor may still play public streams. Do not expose indexed files.
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' })
          res.end(JSON.stringify({ exists: false })); return
        }
        try {
          const body = await readBody(req, 24 * 1024)
          if (res.destroyed || res.writableEnded) return
          const result = await selectPlaybackCache(JSON.parse(body), owner)
          if (res.destroyed || res.writableEnded) return
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' })
          res.end(JSON.stringify(result))
        } catch (error: any) {
          if (!res.destroyed && !res.writableEnded) {
            const status = error.status === 413 ? 413 : error instanceof TypeError || error instanceof SyntaxError ? 400 : 500
            res.writeHead(status, { 'Cache-Control': 'no-store' }); res.end()
          }
        }
        return
      }

      // 2. Check Cache
      if (pathname === '/api/music/cache/check' && req.method === 'GET') {
        const name = urlObj.searchParams.get('name')
        const singer = urlObj.searchParams.get('singer')
        const source = urlObj.searchParams.get('source')
        const songmid = urlObj.searchParams.get('songmid')
        const songId = urlObj.searchParams.get('songId')
        const quality = urlObj.searchParams.get('quality')
        const exactQuality = urlObj.searchParams.get('exactQuality') === '1' || urlObj.searchParams.get('exactQuality') === 'true'

        if (!name || !singer || !source || (!songmid && !songId)) {
          res.writeHead(400)
          res.end('Missing params')
          return
        }

        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === 'open' || reqUsername === '_open'
        let username = '_open'

        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified || verified !== reqUsername) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }

        const interval = urlObj.searchParams.get('interval') || undefined
        const includeOpenlist = urlObj.searchParams.get('includeOpenlist') === '1'
        const openlistOnly = includeOpenlist && urlObj.searchParams.get('openlistOnly') === '1'
        let result: any = openlistOnly ? { exists: false } :
          fileCache.checkCache({ name, singer, source, songmid, songId, quality, exactQuality, interval }, username)
        if (!result.exists && includeOpenlist) {
          const id = fileCache.normalizeSongId({ source, songmid, id: songId })
          const albumName = urlObj.searchParams.get('albumName') || urlObj.searchParams.get('album') || undefined
          const song = { source, songmid, id, name, singer, ...(albumName ? { albumName } : {}) }
          const q = quality || '128k'
          const playbackSignal = AbortSignal.timeout(4000)
          for (const folder of ['music', 'cache'] as const) {
            const openlistBase = fileCache.getFileName(song, q, folder === 'music', username)
            const openlistSubPath = (folder === 'music' && typeof fileCache.getSubPath === 'function')
              ? fileCache.getSubPath(song, q, true, username)
              : ''
            const openlistTarget = openlistSubPath ? `${openlistSubPath}/${openlistBase}` : openlistBase
            const hit = await resolveOpenlistCacheEntry(username, folder, openlistTarget, { id, source, quality: q }, playbackSignal)
            if (hit) { result = { exists: true, url: hit.url, filename: hit.filename, quality: hit.quality, folder, origin: 'openlist' }; break }
          }
        }
        if (result && result.exists && result.url && result.origin !== 'openlist' && username !== '_open' && username !== 'default') {
          const token = req.headers['x-user-token']
          if (token) {
            const sep = result.url.includes('?') ? '&' : '?'
            result.url += `${sep}token=${encodeURIComponent(token as string)}`
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(result))
        return
      }

      // Persistent server download queue. These tasks continue after the browser closes.
      if (pathname === '/api/music/cache/queue' && req.method === 'GET') {
        const username = getCacheRequestUsername(req)
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        const id = urlObj.searchParams.get('id') || undefined
        res.end(JSON.stringify({ success: true, data: serverDownloadQueue.list(username, { id, includeUpgrades: false }) }))
        return
      }

      if (pathname === '/api/music/cache/queue' && req.method === 'POST') {
        const username = getCacheRequestUsername(req)
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        const auth = req.headers['x-frontend-auth']
        const isPublic = username === '_open'
        const isAdmin = auth === global.lx.config['admin.password'] || username === 'admin'
        const enablePublicRestriction = global.lx.config['user.enablePublicRestriction']
        const isServerCacheAllowed = global.lx.config['user.enablePublicNonAdminServerCache'] !== false

        if (enablePublicRestriction && !isServerCacheAllowed && isPublic && !isAdmin) {
          res.writeHead(403, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: '权限限制：非管理员服务器缓存已被禁用' }))
          return
        }

        void readBody(req, 2 * 1024 * 1024).then(body => {
          try {
            const { tasks, namingPattern, concurrency } = JSON.parse(body)
            if (!Array.isArray(tasks) || tasks.length === 0) throw new Error('Missing tasks')
            if (tasks.some(task => task?.cacheUpgrade === true)) {
              if (isPublic || !canUpgradeForAccount(username)) {
                res.writeHead(403, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: false, message: 'Cache upgrades require a supported authenticated account' }))
                return
              }
              if (tasks.length !== 1 || concurrency !== undefined || namingPattern !== undefined) {
                throw new Error('Invalid cache upgrade request')
              }
            }
            if (concurrency !== undefined) serverDownloadQueue.setConcurrency(username, concurrency)
            if (namingPattern) {
              if (!isPublic || req.headers['x-frontend-auth'] === global.lx.config['admin.password']) {
                fileCache.setUserNamingPattern(username, namingPattern)
              }
            }
            const queued = serverDownloadQueue.enqueue(username, tasks)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, data: queued }))
          } catch (err: any) {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: err.message || 'Invalid queue request' }))
          }
        }, (err: any) => {
          res.writeHead(err?.status === 413 ? 413 : 400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Invalid queue request body' }))
        })
        return
      }

      if (pathname === '/api/music/cache/queue/concurrency' && req.method === 'POST') {
        const username = getCacheRequestUsername(req)
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        void readBody(req).then(body => {
          try {
            const { concurrency } = JSON.parse(body)
            const savedConcurrency = serverDownloadQueue.setConcurrency(username, concurrency)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, data: { concurrency: savedConcurrency } }))
          } catch (err: any) {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: err.message || 'Invalid concurrency' }))
          }
        })
        return
      }

      if (pathname === '/api/music/cache/queue/resume' && req.method === 'POST') {
        const username = getCacheRequestUsername(req)
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        void readBody(req).then(body => {
          try {
            const { id, all } = JSON.parse(body)
            if (all !== true && !id) throw new Error('Missing queue task id')
            serverDownloadQueue.resume(username, all ? undefined : id)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true }))
          } catch (err: any) {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: err.message }))
          }
        })
        return
      }

      if (pathname === '/api/music/cache/queue/remove' && req.method === 'POST') {
        const username = getCacheRequestUsername(req)
        if (!username) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        void readBody(req).then(body => {
          try {
            const options = JSON.parse(body)
            if (!options || (options.all !== true && options.completed !== true && !options.id)) throw new Error('Missing queue removal option')
            serverDownloadQueue.remove(username, options)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true }))
          } catch (err: any) {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: err.message }))
          }
        })
        return
      }

      // 3. Trigger Download
      if (pathname === '/api/music/cache/download' && req.method === 'POST') {
        void readBody(req).then(body => {
          try {
            const { songInfo, url, quality, enableOnlyDownloadMode, namingPattern, cacheLyric, embedLyric, requestedSource, downloadSource, sourceName } = JSON.parse(body)
            if (!songInfo || !url) {
              res.writeHead(400)
              res.end('Missing params')
              return
            }

            // Fire and forget (background download) with Abort support
            const reqUsername = (req.headers['x-user-name'] as string) || ''
            const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === 'open' || reqUsername === '_open'
            let username = '_open'

            if (!isPublic) {
              const verified = verifyUserAuth(req)
              if (!verified) {
                res.writeHead(401, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
                return
              }
              username = verified
            }

            const auth = req.headers['x-frontend-auth']
            const isAdmin = auth === global.lx.config['admin.password'] || username === 'admin'
            const enablePublicRestriction = global.lx.config['user.enablePublicRestriction']
            const isServerCacheAllowed = global.lx.config['user.enablePublicNonAdminServerCache'] !== false

            if (enablePublicRestriction && !isServerCacheAllowed && isPublic && !isAdmin) {
              res.writeHead(403, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: '权限限制：非管理员服务器缓存已被禁用' }))
              return
            }
            if (namingPattern) {
              if (!isPublic || isAdmin) {
                fileCache.setUserNamingPattern(username, namingPattern)
              }
            }
            const songKey = fileCache.normalizeSongId(songInfo) + '_' + (quality || 'unknown')

            console.log(`[文件缓存] 注册下载任务: ${songKey} (用户: "${username}")`)

            const controller = new AbortController()
            let userTasks = fileCache.activeTasks.get(username)
            if (!userTasks) {
              userTasks = []
              fileCache.activeTasks.set(username, userTasks)
            }
            userTasks.push({ songKey, controller })

            void fileCache.downloadAndCache(songInfo, url, quality, username, controller.signal, !!enableOnlyDownloadMode, cacheLyric !== false, embedLyric !== false, {
              requestedSource: requestedSource || songInfo.source,
              downloadSource,
              sourceName,
            })
              .then(() => console.log(`[文件缓存] 已成功下载 ${songInfo.name} (用户: ${username || '_open'})`))
              .catch((err: any) => {
                if (err.message === 'Aborted') {
                  console.log(`[文件缓存] 任务已取消: ${songInfo.name}`)
                } else {
                  console.error(`[文件缓存] 下载歌曲失败 (${songInfo.name}):`, err)
                }
              })
              .finally(() => {
                // Cleanup active task
                const tasks = fileCache.activeTasks.get(username)
                if (tasks) {
                  const idx = tasks.findIndex(t => t.songKey === songKey)
                  if (idx !== -1) {
                    tasks.splice(idx, 1)
                    console.log(`[文件缓存] 清理已完成任务: ${songKey} (用户: "${username}")`)
                  }
                }
              })

            res.writeHead(200)
            res.end(JSON.stringify({ success: true, message: 'Download started' }))
          } catch (e) {
            res.writeHead(500)
            res.end('Error')
          }
        })
        return
      }

      // [New] Stop Cache Task
      if (pathname === '/api/music/cache/stop' && req.method === 'POST') {
        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === 'open' || reqUsername === '_open'
        let username = '_open'

        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified || verified !== reqUsername) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }
        void readBody(req).then(body => {
          try {
            const { songKey, queueId, all } = JSON.parse(body)
            if (all) {
              fileCache.stopUserTasks(username)
              serverDownloadQueue.pause(username)
              console.log(`[文件缓存] 已停止用户 ${username} 的所有下载任务`)
            } else if (queueId) {
              serverDownloadQueue.pause(username, queueId)
              console.log(`[文件缓存] 已暂停队列任务 ${queueId} (用户: ${username})`)
            } else if (songKey) {
              fileCache.stopUserTasks(username, songKey)
              console.log(`[文件缓存] 已停止任务 ${songKey} (用户: ${username})`)
            }
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true }))
          } catch (e: any) {
            res.writeHead(400)
            res.end(e.message)
          }
        })
        return
      }

      // 4. Serve Cached File
      if (pathname === '/api/music/cache/file' || pathname.startsWith('/api/music/cache/file/')) {
        let reqUsername = '_open'
        let decodedFilename = ''
        const queryFilename = urlObj.searchParams.get('filename')
        try {
          if (queryFilename) {
            reqUsername = urlObj.searchParams.get('user') || (req.headers['x-user-name'] as string) || '_open'
            decodedFilename = queryFilename.replace(/\\/g, '/')
          } else if (pathname.startsWith('/api/music/cache/file/')) {
            const rawTail = pathname.slice('/api/music/cache/file/'.length)
            const parts = rawTail.split('/').filter(Boolean)
            if (parts.length > 0) {
              const decodedParts = parts.map(seg => decodeURIComponent(seg))
              const firstSeg = decodedParts[0]
              const headerUser = (req.headers['x-user-name'] as string) || ''
              const hasNamedHeaderUser = Boolean(headerUser && headerUser !== '_open' && headerUser !== 'default' && headerUser !== 'open')
              const knownUsers = new Set((global.lx?.config?.users || []).map((u: any) => u?.name).filter(Boolean))
              if (firstSeg === '_open') {
                reqUsername = '_open'
                decodedFilename = decodedParts.slice(1).join('/')
              } else if (
                decodedParts.length > 1 &&
                !hasNamedHeaderUser &&
                !knownUsers.has(firstSeg) &&
                firstSeg !== 'default' &&
                firstSeg !== 'open'
              ) {
                reqUsername = '_open'
                decodedFilename = decodedParts.join('/')
              } else if (
                decodedParts.length > 1 &&
                hasNamedHeaderUser &&
                firstSeg !== headerUser &&
                !knownUsers.has(firstSeg)
              ) {
                reqUsername = headerUser
                decodedFilename = decodedParts.join('/')
              } else if (decodedParts.length > 1) {
                reqUsername = firstSeg
                decodedFilename = decodedParts.slice(1).join('/')
              } else {
                reqUsername = headerUser || '_open'
                decodedFilename = decodedParts[0]
              }
              decodedFilename = decodedFilename.replace(/\\/g, '/')
            }
          }
        } catch {
          res.writeHead(400)
          res.end('Invalid path encoding')
          return
        }

        if (decodedFilename) {
          let username = '_open'
          const isPublic = !reqUsername || reqUsername === '_open' || reqUsername === 'default' || reqUsername === 'open'

          if (!isPublic) {
            const urlToken = urlObj.searchParams.get('token')
            if (urlToken && !req.headers['x-user-token']) {
              (req.headers as any)['x-user-token'] = urlToken
            }
            if (reqUsername && !req.headers['x-user-name']) {
              (req.headers as any)['x-user-name'] = reqUsername
            }
            const verified = verifyMediaUserAuth(req)
            if (!verified || verified !== reqUsername) {
              res.writeHead(401)
              res.end('Unauthorized')
              return
            }
            username = verified
          }
          const folderParam = urlObj.searchParams.get('folder')
          if (folderParam === 'custom') {
            customMusicManager.serveCustomFile(req, res, decodedFilename, username)
            return
          }
          const requestedFolder = folderParam === 'cache' || folderParam === 'music' ? folderParam as fileCache.CacheFolder : undefined
          fileCache.serveCacheFile(req, res, decodedFilename, username, requestedFolder)
          return
        }
      }

      // 5. Get Cache Statistics
      if (pathname === '/api/music/cache/stats' && req.method === 'GET') {
        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === 'open' || reqUsername === '_open'
        let username = '_open'

        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified || verified !== reqUsername) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }
        try {
          const stats = await fileCache.getCacheStats(username)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, data: stats }))
        } catch (e: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: e.message || 'Failed to get cache stats' }))
        }
        return
      }

      if (pathname === '/api/music/cache/clear' && req.method === 'POST') {
        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === 'open' || reqUsername === '_open'
        let username = '_open'

        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified || verified !== reqUsername) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }
        try {
          const result = fileCache.clearAllCache(username)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, data: result }))
        } catch (e: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: e.message || 'Failed to clear cache' }))
        }
        return
      }

      if (pathname === '/api/music/cache/lyric/clear' && req.method === 'POST') {
        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === 'open' || reqUsername === '_open'
        let username = '_open'

        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified || verified !== reqUsername) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }
        try {
          const result = fileCache.clearLyricCache(username)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, data: result }))
        } catch (e: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: e.message || 'Failed to clear lyric cache' }))
        }
        return
      }

      // 6.5 未引用歌词（孤儿 .lrc）扫描与删除
      if (pathname === '/api/music/cache/lyric/orphans' && req.method === 'GET') {
        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === 'open' || reqUsername === '_open'
        let username = '_open'

        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified || verified !== reqUsername) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }
        try {
          const data = fileCache.listOrphanLyrics(username)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, data }))
        } catch (e: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: e.message || 'Failed to list orphan lyrics' }))
        }
        return
      }

      if (pathname === '/api/music/cache/lyric/orphans/delete' && req.method === 'POST') {
        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === 'open' || reqUsername === '_open'
        let username = '_open'

        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified || verified !== reqUsername) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }
        void readBody(req).then(body => {
          try {
            const payload = JSON.parse(body)
            const rawItems = Array.isArray(payload.items) ? payload.items : []
            if (rawItems.length === 0) throw new Error('Missing items')
            const items = rawItems.map((item: any) => {
              if (typeof item === 'string') return { filename: item }
              if (!item || typeof item.filename !== 'string') throw new Error('Invalid item')
              if (item.folder !== undefined && item.folder !== 'cache' && item.folder !== 'music') throw new Error('Invalid folder')
              return { filename: item.filename, folder: item.folder }
            })
            const result = fileCache.deleteOrphanLyrics(items, username)
            accessLog.info(`orphan lyrics deleted user=${username} count=${result.deletedCount} failures=${result.failures.length}`)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: result.failures.length === 0, data: result }))
          } catch (e: any) {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: e.message || 'Bad Request' }))
          }
        })
        return
      }

      // 7. Get Cache Progress
      if (pathname === '/api/music/cache/progress' && req.method === 'GET') {
        const ids = urlObj.searchParams.get('ids')?.split(',') || []
        // Native downloads also authenticate with the player session cookie.
        // Resolve the same owner here as /api/music/download.
        const cookieSession = playerSessions.get(parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME])
        const cookieOwner = cookieSession && Date.now() - cookieSession.createdAt <= SESSION_TTL && global.lx.config.users.some(u => u.name === cookieSession.user) ? cookieSession.user : null
        const owner = verifyUserAuth(req) || cookieOwner || getCacheRequestUsername(req)
        if (!owner) { res.writeHead(401); res.end('Unauthorized'); return }
        const progress: any = {}
        ids.forEach(id => {
          const value = fileCache.cacheProgress.get(fileCache.getProgressKey(id, owner))
          if (value) progress[id] = value
        })
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: true, data: progress }))
        return
      }

      // 7. Get Detailed Cache List
      if (pathname === '/api/music/cache/list' && req.method === 'GET') {
        const targetUserParam = urlObj.searchParams.get('user')
        const reqUsername = targetUserParam || (req.headers['x-user-name'] as string) || ''
        const auth = req.headers['x-frontend-auth']
        const isAdmin = !!(auth && auth === global.lx.config['admin.password'])
        const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === '_open' || targetUserParam === '_open'
        let username = '_open'

        if (isPublic) {
          const enablePublicNonAdminLocalMusic = !!global.lx.config['user.enablePublicNonAdminLocalMusic']
          const verified = verifyUserAuth(req)
          if (!enablePublicNonAdminLocalMusic && !isAdmin && !verified) {
            res.writeHead(403, {
              'Content-Type': 'application/json',
              'Cache-Control': 'no-cache, no-store, must-revalidate',
            })
            res.end(JSON.stringify({ success: false, message: '您没有权限查看此目录，请联系管理员设置' }))
            return
          }
          username = '_open'
        } else {
          const verified = verifyUserAuth(req)
          if (!verified) {
            res.writeHead(401, {
              'Content-Type': 'application/json',
              'Cache-Control': 'no-cache, no-store, must-revalidate',
            })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }
        void fileCache.getCacheList(username).then(list => {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-cache, no-store, must-revalidate',
          })
          res.end(JSON.stringify({ success: true, data: list }))
        }).catch(err => {
          res.writeHead(500)
          res.end(err.message)
        })
        return
      }

      // 8. Get Cache Cover
      if (pathname === '/api/music/cache/cover' && req.method === 'GET') {
        const reqUsername = (req.headers['x-user-name'] as string) || urlObj.searchParams.get('user') || ''
        const isPublic = !reqUsername || reqUsername === '_open' || reqUsername === 'default' || reqUsername === 'open'
        let username = '_open'

        if (!isPublic) {
          // Legacy API clients may still send a query token; browsers use session cookies.
          const urlToken = urlObj.searchParams.get('token')
          if (urlToken && !req.headers['x-user-token']) {
            (req.headers as any)['x-user-token'] = urlToken
          }
          const verified = verifyMediaUserAuth(req)
          if (!verified) {
            res.writeHead(401)
            res.end('Unauthorized')
            return
          }
          username = verified
        }
        const filename = urlObj.searchParams.get('filename')
        if (!filename) {
          res.writeHead(400)
          res.end('Missing filename')
          return
        }
        const coverFolder = urlObj.searchParams.get('folder')
        const preferredCoverFolder = coverFolder === 'music' || coverFolder === 'cache' ? coverFolder : undefined
        const originalCover = (coverFolder === 'custom'
          ? await customMusicManager.getCustomCover(filename, username)
          : await fileCache.getCacheCover(filename, username, preferredCoverFolder)) as any
        const cover = originalCover?.data && urlObj.searchParams.has('size') ? await coverThumbnail(originalCover, urlObj.searchParams.get('size')) : originalCover
        if (cover && cover.data) {
          res.writeHead(200, {
            'Content-Type': cover.mime || 'image/jpeg',
            'Cache-Control': 'private, max-age=86400'
          })
          res.end(cover.data)
        } else {
          // Fallback to logo or 404
          res.writeHead(404)
          res.end('Not Found')
        }
        return
      }

      // 9. Remove Cache File (Single or Batch)
      if (pathname === '/api/music/cache/remove' && req.method === 'POST') {
        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const auth = req.headers['x-frontend-auth']
        const isAdmin = !!(auth && auth === global.lx.config['admin.password'])
        const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === '_open'
        let username = '_open'

        if (isPublic) {
          if (!isAdmin) {
            res.writeHead(403, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: '权限不足：删除公共本地歌曲需要验证管理员权限。' }))
            return
          }
        } else {
          const verified = verifyUserAuth(req)
          if (!verified) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }
        void readBody(req).then(body => {
          try {
            const payload = JSON.parse(body)
            const legacyFilenames = payload.filenames
            const rawItems = Array.isArray(payload.items)
              ? payload.items
              : (legacyFilenames ? (Array.isArray(legacyFilenames) ? legacyFilenames : [legacyFilenames]) : [])
            if (rawItems.length === 0) throw new Error('Missing items')

            const deleteItems: Array<{ filename: string; folder?: fileCache.CacheFolder }> = rawItems.map((item: any) => {
              if (typeof item === 'string') return { filename: item }
              if (!item || typeof item.filename !== 'string') throw new Error('Invalid delete item')
              if (item.folder !== undefined && item.folder !== 'cache' && item.folder !== 'music') {
                throw new Error('Invalid folder')
              }
              return { filename: item.filename, folder: item.folder }
            })

            let deletedCount = 0
            const failures: Array<{ filename: string; folder?: fileCache.CacheFolder; message: string }> = []
            for (const item of deleteItems) {
              try {
                const result = fileCache.removeCacheFile(item.filename, username, item.folder)
                if (result.deleted) {
                  deletedCount++
                  accessLog.info(`music file deleted user=${username} folder=${result.folder} filename=${JSON.stringify(item.filename)}`)
                } else {
                  failures.push({ ...item, message: 'File not found' })
                }
              } catch (error: any) {
                failures.push({ ...item, message: error?.message || 'Delete failed' })
                accessLog.warn(`music file delete rejected user=${username} folder=${item.folder || 'unspecified'} filename=${JSON.stringify(item.filename)} reason=${JSON.stringify(error?.message || 'Delete failed')}`)
              }
            }

            const success = failures.length === 0
            const statusCode = success ? 200 : (deletedCount > 0 ? 207 : 409)
            res.writeHead(statusCode, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({
              success,
              deletedCount,
              failedCount: failures.length,
              failures,
              message: success ? undefined : failures[0]?.message,
            }))
          } catch (e: any) {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: e.message }))
          }
        })
        return
      }

      // ===== [新增] Custom Music APIs (独立于 cache/music) =====
      // A. 获取自定义目录歌曲列表
      if (pathname === '/api/music/custom/list' && (req.method === 'GET' || req.method === 'POST')) {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        const userCfg = getUserConfig(verified)
        void (async () => {
          // Capture before reading the list so a concurrent save can only cause an extra refresh.
          const version = `${customMusicManager.getCustomMusicVersion(verified)}:${!!userCfg?.allowOperateCustomMusicDir}:${!!userCfg?.allowWriteCustomMusicDir}`
          if (req.method === 'GET') return {
            version,
            data: urlObj.searchParams.get('versionOnly') === '1' ? undefined : await customMusicManager.getCustomMusicList(verified)
          }
          const { filenames } = JSON.parse(await readBody(req))
          if (!Array.isArray(filenames) || filenames.some(name => typeof name !== 'string')) throw new Error('Invalid filenames')
          return { version, data: await customMusicManager.getCustomMusicList(verified, filenames) }
        })().then(snapshot => {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-cache, no-store, must-revalidate',
          })
          res.end(JSON.stringify({
            success: true,
            ...snapshot,
            allowOperateCustomMusicDir: !!userCfg?.allowOperateCustomMusicDir,
            allowWriteCustomMusicDir: !!userCfg?.allowWriteCustomMusicDir
          }))
        }).catch(err => {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: err.message }))
        })
        return
      }

      // B. 强制重新同步自定义目录
      if (pathname === '/api/music/custom/sync' && req.method === 'POST') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        void customMusicManager.syncCustomIndex(verified).then(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, message: 'Sync completed' }))
        }).catch(err => {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: err.message }))
        })
        return
      }

      // C. 流式播放自定义音频文件（支持深层子目录相对路径）
      if (pathname === '/api/music/custom/file' || pathname.startsWith('/api/music/custom/file/')) {
        let rawFilename = urlObj.searchParams.get('filename')
        let reqUsername = urlObj.searchParams.get('user') || ''

        if (!rawFilename && pathname.startsWith('/api/music/custom/file/')) {
          const rest = pathname.substring('/api/music/custom/file/'.length)
          try {
            rawFilename = decodeURIComponent(rest)
          } catch (e) {
            rawFilename = rest
          }
        }

        if (rawFilename) {
          const urlToken = urlObj.searchParams.get('token')
          if (urlToken && !req.headers['x-user-token']) {
            (req.headers as any)['x-user-token'] = urlToken
          }
          if (reqUsername && !req.headers['x-user-name']) {
            (req.headers as any)['x-user-name'] = reqUsername
          }
          const verified = verifyMediaUserAuth(req)
          const namedUser = reqUsername && !['open', '_open', 'default'].includes(reqUsername)
          if (!verified || (namedUser && verified !== reqUsername)) {
            res.writeHead(401)
            res.end('Unauthorized')
            return
          }
          customMusicManager.serveCustomFile(req, res, rawFilename, verified)
          return
        }
        res.writeHead(400)
        res.end('Missing filename')
        return
      }

      // D. 获取自定义目录封面
      if (pathname === '/api/music/custom/cover' && req.method === 'GET') {
        const reqUsername = (req.headers['x-user-name'] as string) || urlObj.searchParams.get('user') || ''
        const urlToken = urlObj.searchParams.get('token')
        if (urlToken && !req.headers['x-user-token']) {
          (req.headers as any)['x-user-token'] = urlToken
        }
        if (reqUsername && !req.headers['x-user-name']) {
          (req.headers as any)['x-user-name'] = reqUsername
        }
        const verified = verifyMediaUserAuth(req)
        if (!verified) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }
        const filename = urlObj.searchParams.get('filename')
        if (!filename) {
          res.writeHead(400)
          res.end('Missing filename')
          return
        }
        const originalCover = await customMusicManager.getCustomCover(filename, verified)
        const cover = originalCover?.data && urlObj.searchParams.has('size') ? await coverThumbnail(originalCover, urlObj.searchParams.get('size')) : originalCover
        if (cover && cover.data) {
          res.writeHead(200, {
            'Content-Type': cover.mime || 'image/jpeg',
            'Cache-Control': 'private, max-age=86400',
          })
          res.end(cover.data)
        } else {
          res.writeHead(404)
          res.end('Not Found')
        }
        return
      }

      // E. 删除自定义目录中的歌曲（受 allowOperateCustomMusicDir 限制）
      if (pathname === '/api/music/custom/remove' && req.method === 'POST') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        const userCfg = getUserConfig(verified)
        if (!userCfg?.allowOperateCustomMusicDir) {
          res.writeHead(403, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: '管理员未允许操作或删除自定义目录中的文件' }))
          return
        }

        void readBody(req).then(body => {
          try {
            const payload = JSON.parse(body)
            const rawItems = Array.isArray(payload.items)
              ? payload.items
              : (payload.filenames ? (Array.isArray(payload.filenames) ? payload.filenames : [payload.filenames]) : [])

            let deletedCount = 0
            try {
              for (const item of rawItems) {
                const filename = typeof item === 'string' ? item : item?.filename
                if (filename && customMusicManager.removeCustomFile(filename, verified, false)) {
                  deletedCount++
                }
              }
            } finally {
              if (deletedCount) customMusicManager.customIndexManager.save(verified)
            }
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, deletedCount }))
          } catch (e: any) {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: e.message }))
          }
        })
        return
      }

      // F. 手动关联自定义目录歌曲
      if (pathname === '/api/music/custom/link' && req.method === 'POST') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        const userCfg = getUserConfig(verified)
        if (!userCfg?.allowWriteCustomMusicDir) {
          res.writeHead(403, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: '管理员未允许操作自定义目录中的文件' }))
          return
        }

        void readBody(req).then(async body => {
          try {
            const { filename, songInfo, writeOptions } = JSON.parse(body)
            if (!filename || !songInfo) {
              res.writeHead(400, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: 'Missing params' }))
              return
            }

            const result = await customMusicManager.linkCustomSong(filename, songInfo, verified, writeOptions)
            const finalResult = convertLyricPayloadScript(result, normalizeLyricScript(songInfo.lyricScript))
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify(finalResult))
          } catch (e: any) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: e.message || 'Linking failed' }))
          }
        })
        return
      }

      // G. 批量补全自定义目录元信息（封面与ID3）
      if (pathname === '/api/music/custom/updateMetadata' && req.method === 'POST') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }

        const userCfg = getUserConfig(verified)
        if (!userCfg?.allowWriteCustomMusicDir) {
          res.writeHead(403, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: '管理员未允许写入自定义目录中的歌曲文件' }))
          return
        }

        void readBody(req).then(async body => {
          try {
            const { filenames } = JSON.parse(body)
            if (!filenames) throw new Error('Missing filenames')
            const fileList = Array.isArray(filenames) ? filenames : [filenames]
            const result = await customMusicManager.batchUpdateMetadata(fileList, verified)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, ...result }))
          } catch (e: any) {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: e.message }))
          }
        })
        return
      }

      // H-GET. 读取自定义目录音频文件内嵌歌词（供播放时使用）
      if (pathname === '/api/music/custom/embedLyric' && req.method === 'GET') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        const filename = urlObj.searchParams.get('filename') || ''
        if (!filename) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Missing filename' }))
          return
        }
        try {
          const customDir = customMusicManager.getCustomMusicDir(verified)
          if (!customDir) throw new Error('未配置自定义目录')
          // 安全检查：防止路径穿越
          const filePath = resolveContainedPath(customDir, filename)
          if (!fs.existsSync(filePath)) {
            res.writeHead(404, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: '文件不存在' }))
            return
          }
          const { MusicTagger: MT } = require('music-tag-native')
          const tagger = new MT()
          tagger.loadPath(filePath)
          const lrc = convertLyricTextScript(tagger.lyrics || '', normalizeLyricScript(urlObj.searchParams.get('lyricScript')))
          tagger.dispose()
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, lrc }))
        } catch (e: any) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: e.message || '读取内嵌歌词失败' }))
        }
        return
      }

      // H. 批量将歌词嵌入自定义目录音频标签 (USLT)
      if (pathname === '/api/music/custom/embedLyric' && req.method === 'POST') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }

        const userCfg = getUserConfig(verified)
        if (!userCfg?.allowWriteCustomMusicDir) {
          res.writeHead(403, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: '管理员未允许写入自定义目录中的歌曲文件' }))
          return
        }

        void readBody(req).then(async body => {
          try {
            const { filenames } = JSON.parse(body)
            if (!filenames || !Array.isArray(filenames)) throw new Error('Missing filenames')
            const result = await customMusicManager.batchEmbedLyric(filenames, verified)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, ...result }))
          } catch (e: any) {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: e.message }))
          }
        })
        return
      }
      // ===== [结束] Custom Music APIs =====

      // [New] Batch Move Files between folders
      if (pathname === '/api/music/cache/move' && req.method === 'POST') {
        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const isPublic = !reqUsername || reqUsername === 'default'
        let username = '_open'

        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified) {
            res.writeHead(401)
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }

        void readBody(req).then(async body => {
          try {
            const { filenames } = JSON.parse(body)
            if (!filenames) throw new Error('Missing filenames')
            const fileList = Array.isArray(filenames) ? filenames : [filenames]

            const result = await fileCache.switchFolder(fileList, username)

            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, ...result }))
          } catch (e: any) {
            res.writeHead(400)
            res.end(e.message)
          }
        })
        return
      }

      // [New] WebDAV/Base Location switch
      if (pathname === '/api/music/cache/switch-base' && req.method === 'POST') {
        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const isPublic = !reqUsername || reqUsername === 'default'
        let username = '_open'

        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified) {
            res.writeHead(401)
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }

        void readBody(req).then(async body => {
          try {
            const { filenames } = JSON.parse(body)
            if (!filenames) throw new Error('Missing filenames')
            const fileList = Array.isArray(filenames) ? filenames : [filenames]

            const result = await fileCache.switchBaseLocation(fileList, username)

            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, ...result }))
          } catch (e: any) {
            res.writeHead(400)
            res.end(e.message)
          }
        })
        return
      }



      // 10. Update Metadata (Batch)
      if (pathname === '/api/music/cache/updateMetadata' && req.method === 'POST') {
        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === 'open' || reqUsername === '_open'
        let username = '_open'

        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified || verified !== reqUsername) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }
        void readBody(req).then(async body => {
          try {
            const { filenames } = JSON.parse(body)
            if (!filenames) throw new Error('Missing filenames')

            const fileList = Array.isArray(filenames) ? filenames : [filenames]
            const result = await fileCache.batchUpdateMetadata(fileList, username)

            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, ...result }))
          } catch (e: any) {
            res.writeHead(400)
            res.end(e.message)
          }
        })
        return
      }

      // [新增-GET] 读取本地缓存音频文件内嵌歌词（供播放时使用）
      if (pathname === '/api/music/cache/embedLyric' && req.method === 'GET') {
        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === 'open' || reqUsername === '_open'
        let username = '_open'
        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }
        const filename = urlObj.searchParams.get('filename') || ''
        const folderParam = urlObj.searchParams.get('folder')
        if (!filename) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Missing filename' }))
          return
        }
        try {
          let filePath = ''
          if (folderParam === 'custom') {
            const customDir = customMusicManager.getCustomMusicDir(username)
            if (customDir) {
              const candidate = resolveContainedPath(customDir, filename)
              if (fs.existsSync(candidate)) filePath = candidate
            }
          } else {
            const folders: Array<'cache' | 'music'> = (folderParam === 'cache' || folderParam === 'music') ? [folderParam] : ['cache', 'music']
            for (const loc of fileCache.getCacheLocations(username)) {
              for (const f of folders) {
                const dir = fileCache.getCacheDir(username, f === 'music', loc, false)
                const candidate = resolveContainedPath(dir, filename)
                if (fs.existsSync(candidate)) {
                  filePath = candidate
                  break
                }
              }
              if (filePath) break
            }
          }
          if (!filePath) {
            res.writeHead(404, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: '文件不存在' }))
            return
          }
          const { MusicTagger: MT } = require('music-tag-native')
          const tagger = new MT()
          try {
            tagger.loadPath(filePath)
            const lrc = convertLyricTextScript(tagger.lyrics || '', normalizeLyricScript(urlObj.searchParams.get('lyricScript')))
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, lrc }))
          } finally {
            try { tagger.dispose() } catch { }
          }
        } catch (e: any) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: e.message || '读取内嵌歌词失败' }))
        }
        return
      }

      // [新增] Embed Lyric into Audio File Tags (USLT)
      if (pathname === '/api/music/cache/embedLyric' && req.method === 'POST') {
        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === 'open' || reqUsername === '_open'
        let username = '_open'

        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified || verified !== reqUsername) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }

        void readBody(req).then(async body => {
          try {
            const { filenames } = JSON.parse(body)
            if (!filenames || !Array.isArray(filenames)) throw new Error('Missing filenames')

            let successCount = 0
            let skippedCount = 0
            let failCount = 0
            const details: any[] = []

            for (const filename of filenames) {
              let filePath = ''
              let foundDir = ''

              // 在双根目录的 cache 和 music 中安全查找文件
              for (const loc of fileCache.getCacheLocations(username)) {
                for (const f of ['cache', 'music'] as const) {
                  const dir = fileCache.getCacheDir(username, f === 'music', loc, false)
                  try {
                    const candidate = resolveContainedPath(dir, filename)
                    if (fs.existsSync(candidate)) {
                      filePath = candidate
                      foundDir = dir
                      break
                    }
                  } catch { /* reject traversal */ }
                }
                if (filePath) break
              }

              if (!filePath) {
                details.push({ filename, status: 'fail', reason: '文件不存在' })
                failCount++
                continue
              }

              try {
                const indexItem = fileCache.getIndexItemByFilename(filename, username) as any
                if (indexItem?.metadataWritable === false) {
                  details.push({ filename, status: 'fail', reason: indexItem.embedLyricError || indexItem.metadataError || '当前音频容器不支持嵌入歌词，外置歌词文件仍可正常使用' })
                  failCount++
                  continue
                }

                // 检查是否已有 USLT 歌词（已有则跳过）
                const { MusicTagger: MT } = require('music-tag-native')
                let checkTagger: any
                let existingLyrics = ''
                try {
                  checkTagger = new MT()
                  checkTagger.loadPath(filePath)
                  existingLyrics = checkTagger.lyrics || ''
                } catch (checkError: any) {
                  const unsupportedStatus = fileCache.getAudioMetadataUnsupportedStatus(filePath)
                  fileCache.setIndexEmbedLyric(filename, username, false, {
                    audioContainer: unsupportedStatus.audioContainer,
                    metadataWritable: false,
                    metadataError: unsupportedStatus.error,
                    embedLyricError: unsupportedStatus.error,
                  })
                  details.push({ filename, status: 'fail', reason: unsupportedStatus.error || '当前音频容器不支持嵌入歌词，外置歌词文件仍可正常使用' })
                  failCount++
                  continue
                } finally {
                  try { if (checkTagger) checkTagger.dispose() } catch (e) { }
                }

                if (existingLyrics && existingLyrics.trim().length > 10) {
                  details.push({ filename, status: 'skipped', reason: '已有歌词标签' })
                  skippedCount++
                  continue
                }

                // 从索引中获取 songInfo（索引条目本身就包含 source/songmid 等字段）
                const songInfo = indexItem

                // 优先读同名 .lrc 文件
                const ext = path.extname(filename)
                const baseName = filename.slice(0, filename.length - ext.length)
                const lrcFilename = baseName + '.lrc'
                const lrcPath = resolveContainedPath(foundDir, lrcFilename)

                let lyricText: string | null = null

                if (fs.existsSync(lrcPath)) {
                  lyricText = fs.readFileSync(lrcPath, 'utf8')
                  console.log(`[嵌入歌词] 正在使用本地 .lrc 文件: ${filename}`)
                } else if (songInfo && songInfo.source && songInfo.source !== 'unknown' && songInfo.source !== 'local') {
                  // 没有 .lrc 文件，尝试通过 SDK 获取
                  const lyricFetcherFn = fileCache.getLyricFetcher()
                  if (lyricFetcherFn) {
                    lyricText = await lyricFetcherFn(songInfo, username)
                  }
                  if (lyricText) {
                    console.log(`[嵌入歌词] 从音源获取到歌词: ${filename}`)
                  }
                }

                if (!lyricText) {
                  details.push({ filename, status: 'fail', reason: '无法获取歌词' })
                  failCount++
                  continue
                }

                const embedResult = fileCache.embedLyricsIntoFile(filePath, lyricText)
                fileCache.setIndexEmbedLyric(filename, username, embedResult.hasEmbedLyric, {
                  audioContainer: embedResult.audioContainer,
                  metadataWritable: embedResult.metadataWritable,
                  metadataError: embedResult.metadataWritable ? undefined : embedResult.error,
                  embedLyricError: embedResult.error,
                })
                if (!embedResult.success) {
                  details.push({ filename, status: 'fail', reason: embedResult.error || '歌词标签写入后校验失败，外置歌词文件仍可正常使用' })
                  failCount++
                  continue
                }

                details.push({ filename, status: 'success' })
                successCount++
                console.log(`[嵌入歌词] 歌词已成功写入文件: ${filename}`)
              } catch (itemErr: any) {
                details.push({ filename, status: 'fail', reason: itemErr.message || '未知错误' })
                failCount++
              }
            }

            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, successCount, skippedCount, failCount, details }))
          } catch (e: any) {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: e.message }))
          }
        })
        return
      }

      // 11. Link Unindexed Local File
      if (pathname === '/api/music/cache/link' && req.method === 'POST') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }

        void readBody(req).then(async body => {
          try {
            const { filename, songInfo, folder, writeOptions } = JSON.parse(body)
            if (!filename || !songInfo) {
              res.writeHead(400)
              res.end('Missing params')
              return
            }

            const result = await fileCache.linkLocalFile(filename, songInfo, verified, folder === 'music' || folder === 'cache' ? folder : undefined, writeOptions)
            const finalResult = convertLyricPayloadScript(result, normalizeLyricScript(songInfo.lyricScript))
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify(finalResult))
          } catch (e: any) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: e.message || 'Linking failed' }))
          }
        })
        return
      }

      // 12. Identify Local File (AcoustID)
      if (pathname === '/api/music/identify' && req.method === 'POST') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }

        void readBody(req).then(async body => {
          try {
            const { filename, folder } = JSON.parse(body)
            if (!filename) {
              res.writeHead(400)
              res.end('Missing filename')
              return
            }

            const { identifyLocalSong } = require('./utils/identify')
            const username = verified

            let filePath = ''
            if (folder === 'custom') {
              const customDir = customMusicManager.getCustomMusicDir(username)
              if (!customDir) {
                res.writeHead(404, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: false, message: 'Directory not found' }))
                return
              }
              filePath = resolveContainedPath(customDir, filename)
            } else {
              for (const loc of fileCache.getCacheLocations(username)) {
                const dir = fileCache.getCacheDir(username, folder === 'music', loc, false)
                const candidate = resolveContainedPath(dir, filename)
                if (fs.existsSync(candidate)) {
                  filePath = candidate
                  break
                }
              }
            }

            if (!filePath || !fs.existsSync(filePath)) {
              throw new Error('文件不存在: ' + filename)
            }

            const results = await identifyLocalSong(filePath)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, results }))
          } catch (e: any) {
            console.error('[歌曲识别] 识别发生异常:', e.message)
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: e.message || 'Identification failed' }))
          }
        })
        return
      }



      // [New] Fetch Lyrics
      if (pathname === '/api/music/lyric' && req.method === 'GET') {
        const songInfo: any = Object.fromEntries(urlObj.searchParams)
        if (!songInfo.source || !(songInfo.songmid || songInfo.songId || songInfo.id)) {
          res.writeHead(400); res.end('Missing source or songmid'); return
        }
        const owner = verifyUserAuth(req) || '_open'
        try {
          const rawResult = await resolveSongLyricData(songInfo, owner, lookupLocalLyrics, musicSdk,
            urlObj.searchParams.get('preferLocal') !== '0', false, urlObj.searchParams.get('publicLyricFallback') !== '0')
          const result = convertLyricPayloadScript(rawResult, normalizeLyricScript(urlObj.searchParams.get('lyricScript')))
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' })
          res.end(JSON.stringify(result))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'text/plain' })
          res.end(err.message || 'Failed to fetch lyric')
        }
        return
      }

      // [新增] File Cache Lyric APIs
      if (pathname === '/api/music/cache/lyric' && req.method === 'GET') {
        const source = urlObj.searchParams.get('source')
        const songmid = urlObj.searchParams.get('songmid') || urlObj.searchParams.get('songId') || urlObj.searchParams.get('id')
        const songId = urlObj.searchParams.get('songId') || urlObj.searchParams.get('id')

        const reqUsername = (req.headers['x-user-name'] as string) || ''
        const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === 'open' || reqUsername === '_open'
        let username = '_open'

        if (!isPublic) {
          const verified = verifyUserAuth(req)
          if (!verified || verified !== reqUsername) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          username = verified
        }

        if ((!source || (!songmid && !songId)) && !urlObj.searchParams.get('filename')) {
          res.writeHead(400)
          res.end('Missing source or songmid')
          return
        }

        const name = urlObj.searchParams.get('name') || ''
        const singer = urlObj.searchParams.get('singer') || ''
        const rawFilename = urlObj.searchParams.get('filename')
        const explicitFolder = urlObj.searchParams.get('folder')
        let result: { exists: boolean; content?: any } = { exists: false }
        try {
          if (rawFilename && !explicitFolder) {
            for (const f of ['cache', 'music', 'custom'] as const) {
              result = lookupLocalLyrics({ source, songmid, id: songId, name, singer, filename: rawFilename, folder: f, includeEmbedded: true }, username)
              if (result.exists) break
            }
          } else {
            result = lookupLocalLyrics({ source, songmid, id: songId, name, singer, filename: rawFilename, folder: explicitFolder || 'cache', includeEmbedded: true }, username)
          }
        }
        catch { res.writeHead(400); res.end(JSON.stringify({ success: false, message: '本地歌词路径无效' })); return }
        if (result.exists) {
          const converted = convertLyricPayloadScript(result.content, normalizeLyricScript(urlObj.searchParams.get('lyricScript')))
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, data: converted }))
        } else {
          res.writeHead(404, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Not found in cache' }))
        }
        return
      }

      if (pathname === '/api/music/cache/lyric' && req.method === 'POST') {
        void readBody(req).then(body => {
          try {
            const { songInfo, lyricsObj, enableOnlyDownloadMode } = JSON.parse(body)
            const reqUsername = (req.headers['x-user-name'] as string) || ''
            const isPublic = !reqUsername || reqUsername === 'default' || reqUsername === 'open' || reqUsername === '_open'
            let username = '_open'

            if (!isPublic) {
              const verified = verifyUserAuth(req)
              if (!verified) {
                res.writeHead(401, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
                return
              }
              username = verified
            }

            if (!songInfo || !lyricsObj) {
              res.writeHead(400)
              res.end('Missing parameters')
              return
            }

            let success = false
            if (songInfo?.folder === 'custom') {
              success = customMusicManager.saveCustomLyricCache(songInfo, lyricsObj, username)
            } else {
              success = fileCache.saveLyricCache(songInfo, lyricsObj, username, !!enableOnlyDownloadMode)
              if (!success) {
                // 如果在常规缓存没找到，尝试在自定义目录匹配
                success = customMusicManager.saveCustomLyricCache(songInfo, lyricsObj, username)
              }
            }
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success }))
          } catch (e: any) {
            res.writeHead(500)
            res.end('Server internal error')
          }
        })
        return
      }

      // [新增] 封面图片代理 API（复用 coverProxy 内存缓存、并发限流、重试与智能代理）
      if (pathname === '/api/music/cover' && req.method === 'GET') {
        const proxyToken = urlObj.searchParams.get('token')
        if (proxyToken && !req.headers['x-user-token']) req.headers['x-user-token'] = proxyToken
        const proxyAdmin = req.headers['x-frontend-auth'] === global.lx.config['admin.password']
        const cookieSession = playerSessions.get(parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME])
        const cookieOwner = cookieSession && Date.now() - cookieSession.createdAt <= SESSION_TTL && global.lx.config.users.some(u => u.name === cookieSession.user) ? cookieSession.user : null
        const proxyUser = verifyUserAuth(req) || cookieOwner
        if (!proxyAdmin && ((global.lx.config['player.enableAuth'] && !checkPlayerAuth(req)) ||
            (global.lx.config['user.enablePublicRestriction'] && !proxyUser && !(global.lx.config['player.enableAuth'] && checkPlayerAuth(req))))) {
          res.writeHead(401); res.end('Unauthorized'); return
        }
        const coverUrl = urlObj.searchParams.get('url') || ''
        const sizeParam = Number(urlObj.searchParams.get('size') || 0)
        if (!coverUrl || !/^https?:\/\//i.test(coverUrl)) {
          res.writeHead(400); res.end('Invalid url param'); return
        }
        await proxyCoverImage(res, coverUrl, Number.isFinite(sizeParam) && sizeParam > 0 ? sizeParam : 0)
        return
      }

      // [新增] Download Proxy API
      if (pathname === '/api/music/download' && (req.method === 'GET' || req.method === 'HEAD')) {
        const proxyToken = urlObj.searchParams.get('token')
        if (proxyToken && !req.headers['x-user-token']) req.headers['x-user-token'] = proxyToken
        const proxyAdmin = req.headers['x-frontend-auth'] === global.lx.config['admin.password']
        const cookieSession = playerSessions.get(parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME])
        const cookieOwner = cookieSession && Date.now() - cookieSession.createdAt <= SESSION_TTL && global.lx.config.users.some(u => u.name === cookieSession.user) ? cookieSession.user : null
        const proxyUser = verifyUserAuth(req) || cookieOwner
        if (!proxyAdmin && ((global.lx.config['player.enableAuth'] && !checkPlayerAuth(req)) ||
            (global.lx.config['user.enablePublicRestriction'] && !proxyUser && !(global.lx.config['player.enableAuth'] && checkPlayerAuth(req))))) {
          res.writeHead(401); res.end('Unauthorized'); return
        }

        const urlStr = urlObj.searchParams.get('url')
        const rawFilename = urlObj.searchParams.get('filename') || 'download.mp3'
        const filename = path.basename(rawFilename.replace(/\\/g, '/')) || 'download.mp3'
        const isInline = urlObj.searchParams.get('inline') === '1'
        const proxyLabel = filename === 'cover.jpg' ? '封面代理' : '下载代理'

        if (!urlStr) {
          res.writeHead(400)
          res.end('Missing url param')
          return
        }

        try {
          const isTaggingMode = urlObj.searchParams.get('tag') === '1'
          const rawTaskId = urlObj.searchParams.get('taskId')
          const taskId = rawTaskId ? fileCache.getProgressKey(rawTaskId, proxyUser || '_open') : null
          const downloadAbort = new AbortController()
          res.once('close', () => downloadAbort.abort())
          let preparedDownload: Awaited<ReturnType<typeof downloadInRanges>> = null
          let progressBytes = 0, progressTime = Date.now()
          const updateDownloadProgress = (received: number, total: number) => {
            if (!taskId) return
            const now = Date.now()
            const elapsed = (now - progressTime) / 1000
            const speed = elapsed > 0 ? Math.max(0, (received - progressBytes) / elapsed) : 0
            if (elapsed < 0.5 && received !== total) return
            progressBytes = received; progressTime = now
            fileCache.cacheProgress.set(taskId, { progress: Math.min(99, Math.round(received / total * 100)), status: 'downloading', total, received, speed, updatedAt: now })
          }
          console.log(`[${proxyLabel}] 正在获取${filename === 'cover.jpg' ? '封面图片' : '媒体流'} (写入标签: ${isTaggingMode}, 任务ID: ${taskId})`)

          // 使用原生 http/https 模块以获得最高的流媒体转发性能
          const http = require('http')
          const https = require('https')

          if (req.method === 'GET' && isTaggingMode && !isInline && (!req.headers.range || req.headers.range === 'bytes=0-')) {
            if (taskId) fileCache.cacheProgress.set(taskId, { progress: 0, status: 'downloading', total: 0, received: 0, speed: 0, updatedAt: Date.now() })
            try {
              preparedDownload = await downloadInRanges(urlStr, { signal: downloadAbort.signal, progress: updateDownloadProgress })
            } catch { return }
            if (downloadAbort.signal.aborted) { preparedDownload?.cleanup(); return }
          }

          // Manual redirect handling for maximum control and stability
          const doFetch = async (targetUrl: string, attempt: number) => {
            if (attempt > 5) {
              console.error(`[${proxyLabel}] 触发过多重定向，已终止`)
              if (!res.headersSent) {
                res.writeHead(502)
                res.end('Too Many Redirects')
              }
              return
            }

            try {
              const { url: parsedUrl, address, family } = await resolvePublicUrl(targetUrl)
              if (res.destroyed || res.writableEnded) { preparedDownload?.cleanup(); return }
              const options: any = {
                method: req.method,
                lookup: (_host: string, opts: any, callback: any) => opts.all ? callback(null, [{ address, family }]) : callback(null, address, family),
                agent: false,
                headers: {
                  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                  'Referer': parsedUrl.origin
                }
              }

              // 转发 Range 请求头，以支持播放器的快进和拖拽
              if (req.headers['range']) {
                options.headers['Range'] = req.headers['range']
              }

              const lib = parsedUrl.protocol === 'https:' ? https : http

              const failProxy = (err: Error) => {
                if (taskId) {
                  const previous = fileCache.cacheProgress.get(taskId)
                  fileCache.cacheProgress.set(taskId, { ...previous, progress: previous?.progress || 0, status: 'error', speed: 0, errorMsg: `下载连接中断：${(err as any).code || err.message}`, updatedAt: Date.now() })
                  setTimeout(() => fileCache.cacheProgress.delete(taskId), 30000)
                }
                if (res.destroyed || res.writableEnded) return
                if (res.headersSent) res.destroy(err)
                else { res.writeHead(502); res.end('Request Error') }
              }
              let proxyReq: any
              const handleResponse = (proxyRes: any) => {
                // The timeout protects connection/headers, not paused or backpressured audio.
                proxyReq?.setTimeout(0)
                proxyRes.once('error', failProxy)
                proxyRes.once('aborted', () => failProxy(new Error('Upstream response aborted')))
                // 处理重定向
                if ([301, 302, 303, 307, 308].includes(proxyRes.statusCode)) {
                  const location = proxyRes.headers.location
                  if (location) {
                    const nextUrl = location.startsWith('http') ? location : new URL(location, targetUrl).href
                    proxyRes.resume()
                    void doFetch(nextUrl, attempt + 1)
                    return
                  }
                }

                // 处理最终响应
                if (isTaggingMode && ![200, 206].includes(proxyRes.statusCode)) {
                  proxyRes.resume()
                  failProxy(new Error(`上游返回 HTTP ${proxyRes.statusCode}`))
                  return
                }
                let contentType = (req as any).castContentType || proxyRes.headers['content-type'] || 'application/octet-stream'
                // Some audio CDNs label M4A bytes as form data. Safari needs a media MIME type.
                // Only repair generic labels on successful responses; preserve explicit error documents.
                const mediaTypes: Record<string, string> = {
                  m4a: 'audio/mp4', mp4: 'audio/mp4', mp3: 'audio/mpeg', flac: 'audio/flac',
                  aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', ape: 'audio/ape',
                }
                const upstreamType = contentType.split(';')[0].trim().toLowerCase()
                if (proxyRes.statusCode >= 200 && proxyRes.statusCode < 300 &&
                    ['application/octet-stream', 'binary/octet-stream', 'application/x-www-form-urlencoded'].includes(upstreamType)) {
                  const extension = parsedUrl.pathname.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase()
                  if (extension && mediaTypes[extension]) contentType = mediaTypes[extension]
                }
                if (contentType.includes('audio/') || contentType.includes('video/')) {
                  contentType = contentType.split(';')[0].trim()
                }

                const headers: Record<string, string | string[] | undefined> = {
                  'Content-Type': contentType,
                  'Access-Control-Allow-Origin': '*',
                }

                if (proxyRes.headers['content-length']) headers['Content-Length'] = proxyRes.headers['content-length']
                if (proxyRes.headers['accept-ranges']) headers['Accept-Ranges'] = proxyRes.headers['accept-ranges']
                if (proxyRes.headers['content-range']) headers['Content-Range'] = proxyRes.headers['content-range']

                if (!isInline) {
                  headers['Content-Disposition'] = `attachment; filename="${encodeURIComponent(path.basename(filename))}"`
                }

                // [Unified metadata] Tagging support for browser download
                // NOTE: Local fetch from browser often sends Range: bytes=0- for full download
                const rangeHeader = req.headers['range']
                const isFullRange = rangeHeader === 'bytes=0-'

                if (isTaggingMode && (!rangeHeader || isFullRange)) {
                  const songName = urlObj.searchParams.get('name') || ''
                  const artist = urlObj.searchParams.get('singer') || ''
                  const album = urlObj.searchParams.get('album') || ''
                  const imageUrl = urlObj.searchParams.get('pic') || ''
                  // [新增] 浏览器下载歌词嵌入参数
                  const embedLyric = urlObj.searchParams.get('lyric') === '1'
                  const lyricSource = urlObj.searchParams.get('source') || ''
                  const lyricSongmid = urlObj.searchParams.get('songmid') || ''
                  const lyricHash = urlObj.searchParams.get('hash') || ''
                  const lyricInterval = urlObj.searchParams.get('interval') || ''

                  let received = preparedDownload?.total || 0
                  const total = parseInt(proxyRes.headers['content-length'] as string || '0', 10)
                  let lastSpeedAt = Date.now()
                  let lastSpeedBytes = 0
                  let currentSpeed = 0

                  if (taskId && !preparedDownload) {
                    fileCache.cacheProgress.set(taskId, { progress: 0, status: 'downloading', total, received: 0, speed: 0, updatedAt: Date.now() })
                  }

                  // Use filename extension for temp file so MusicTagger can identify container format
                  const ext = path.extname(filename) || '.mp3'
                  let tempPath = path.join(os.tmpdir(), `lx_tag_${Date.now()}_${crypto.randomBytes(8).toString('hex')}${ext}`)
                  const cleanupTemp = () => {
                    if (!tempPath) return
                    const p = tempPath
                    tempPath = ''
                    fs.unlink(p, () => { })
                  }

                  const streamFileToResponse = (filePath: string, onComplete: () => void): boolean => {
                    if (res.destroyed || res.headersSent) return false
                    const fileSize = fs.statSync(filePath).size
                    headers['Content-Length'] = fileSize.toString()
                    res.writeHead(200, headers)
                    const readStream = fs.createReadStream(filePath)
                    let finalized = false
                    const finalize = () => {
                      if (finalized) return
                      finalized = true
                      onComplete()
                    }
                    readStream.once('close', finalize)
                    readStream.once('error', (streamErr: any) => {
                      console.warn('[下载代理] 流式回传音频失败:', streamErr?.message || streamErr)
                      if (!readStream.destroyed) readStream.destroy()
                      if (!res.destroyed) res.destroy(streamErr)
                    })
                    res.once('close', () => {
                      if (!readStream.destroyed) readStream.destroy()
                    })
                    readStream.pipe(res)
                    return true
                  }

                  const runTagging = async () => {
                    if (res.destroyed || res.writableEnded || downloadAbort.signal.aborted) {
                      cleanupTemp()
                      preparedDownload?.cleanup()
                      return
                    }
                    if (taskId) {
                      fileCache.cacheProgress.set(taskId, { progress: 100, status: 'tagging', total, received, speed: 0, updatedAt: Date.now() })
                    }
                    const finishProgress = () => {
                      if (!taskId) return
                      fileCache.cacheProgress.set(taskId, { progress: 100, status: 'finished', total: total || received, received, speed: 0, updatedAt: Date.now() })
                      setTimeout(() => fileCache.cacheProgress.delete(taskId), 30000)
                    }
                    let tagger: any = null
                    let handedOffToResponse = false
                    try {
                      if (preparedDownload) {
                        fs.copyFileSync(preparedDownload.filePath, tempPath)
                      } else if (received < 100) {
                        throw new Error('File too small, possibly invalid')
                      }

                      tagger = new MusicTagger()
                      tagger.loadPath(tempPath)
                      if (songName) tagger.title = songName
                      if (artist) tagger.artist = artist
                      if (album) tagger.album = album

                      if (imageUrl) {
                        try {
                          let imgBuf: Buffer | null = null
                          let imgMime = 'image/jpeg'
                          let resolvedImageUrl = imageUrl
                          if (/^https?:\/\//i.test(resolvedImageUrl)) {
                            try {
                              const parsedImageUrl = new URL(resolvedImageUrl)
                              if (
                                parsedImageUrl.pathname.startsWith('/api/music/cache/cover') ||
                                parsedImageUrl.pathname.startsWith('/api/music/custom/cover')
                              ) {
                                resolvedImageUrl = `${parsedImageUrl.pathname}${parsedImageUrl.search}`
                              }
                            } catch { /* ignore invalid URL */ }
                          }
                          if (/^https?:\/\//i.test(resolvedImageUrl)) {
                            imgBuf = await fetchPublicBuffer(resolvedImageUrl)
                          } else if (resolvedImageUrl.startsWith('/api/music/cache/cover?')) {
                            // Read through the authenticated cache accessor; never trust Host for a loopback fetch.
                            const coverUrl = new URL(resolvedImageUrl, 'http://localhost')
                            const coverFolderParam = coverUrl.searchParams.get('folder')
                            const preferredCoverFolder = coverFolderParam === 'music' || coverFolderParam === 'cache' ? coverFolderParam : undefined
                            const cover = await fileCache.getCacheCover(coverUrl.searchParams.get('filename') || '', proxyUser || '_open', preferredCoverFolder)
                            if (cover) {
                              imgBuf = cover.data
                              if (cover.mime) imgMime = cover.mime
                            }
                          } else if (resolvedImageUrl.startsWith('/api/music/custom/cover?')) {
                            const coverUrl = new URL(resolvedImageUrl, 'http://localhost')
                            const cover = await customMusicManager.getCustomCover(coverUrl.searchParams.get('filename') || '', proxyUser || '_open')
                            if (cover) {
                              imgBuf = cover.data
                              if (cover.mime) imgMime = cover.mime
                            }
                          }

                          if (imgBuf && imgBuf.length > 0) {
                            try {
                              // music-tag-native signature: (mime, data, type)
                              tagger.pictures = [new MetaPicture(imgMime, new Uint8Array(imgBuf), 'Cover')]
                            } catch (picErr) {
                              console.warn('[下载代理] 封面标签创建失败:', picErr)
                            }
                          }
                        } catch (e: any) {
                          console.warn('[下载代理] 获取或嵌入封面失败:', imageUrl, e.message)
                        }
                      }
                      // [新增] 嵌入歌词 USLT 标签：SDK 返回 { promise, cancel }，必须 await .promise
                      let expectedLyrics = ''
                      if (embedLyric) {
                        try {
                          expectedLyrics = await resolveDownloadLyrics({
                            source: lyricSource,
                            songmid: lyricSongmid,
                            name: songName,
                            singer: artist,
                            hash: lyricHash,
                            interval: lyricInterval,
                            copyrightId: urlObj.searchParams.get('copyrightId') || '',
                            albumId: urlObj.searchParams.get('albumId') || '',
                            lrcUrl: urlObj.searchParams.get('lrcUrl') || '',
                            mrcUrl: urlObj.searchParams.get('mrcUrl') || '',
                            trcUrl: urlObj.searchParams.get('trcUrl') || '',
                          }, proxyUser || '_open', lookupLocalLyrics, musicSdk)
                          tagger.lyrics = expectedLyrics
                        } catch (e: any) {
                          console.warn('[下载代理] 歌词嵌入失败:', lyricSource, lyricSongmid, e.message || e)
                        }
                      }
                      tagger.save()
                      console.log('[下载代理] 音频元数据标签保存成功:', songName)
                      tagger.dispose()
                      tagger = null

                      if (expectedLyrics) {
                        const verification = new MusicTagger()
                        try {
                          verification.loadPath(tempPath)
                          if (verification.lyrics !== expectedLyrics) throw new Error('歌词标签写入后校验失败')
                        } finally { verification.dispose() }
                      }

                      handedOffToResponse = streamFileToResponse(tempPath, () => {
                        cleanupTemp()
                        preparedDownload?.cleanup()
                      })
                      finishProgress()
                    } catch (e: any) {
                      console.warn('[下载代理] 标签处理失败，返回原始音频:', e.message || e)
                      if (tagger) {
                        tagger.dispose()
                        tagger = null
                      }
                      const fallbackPath = preparedDownload ? preparedDownload.filePath : tempPath
                      if (fallbackPath && fs.existsSync(fallbackPath)) {
                        if (preparedDownload) cleanupTemp()
                        handedOffToResponse = streamFileToResponse(fallbackPath, () => {
                          cleanupTemp()
                          preparedDownload?.cleanup()
                        })
                      }
                      finishProgress()
                    } finally {
                      if (tagger) tagger.dispose()
                      if (!handedOffToResponse) {
                        cleanupTemp()
                        preparedDownload?.cleanup()
                      }
                    }
                  }

                  if (preparedDownload) {
                    proxyRes.resume()
                    proxyRes.once('end', () => { void runTagging() })
                    return
                  }

                  const writeStream = fs.createWriteStream(tempPath)
                  let writeAborted = false
                  let writeFinished = false
                  const abortTempWrite = () => {
                    if (writeAborted) return
                    writeAborted = true
                    proxyRes.unpipe(writeStream)
                    if (!writeStream.destroyed) writeStream.destroy()
                    if (writeStream.closed) cleanupTemp()
                  }
                  const onClientClose = () => {
                    if (!writeFinished) abortTempWrite()
                  }
                  res.once('close', onClientClose)
                  proxyRes.once('error', abortTempWrite)
                  proxyRes.once('aborted', abortTempWrite)
                  writeStream.once('error', (writeErr: any) => {
                    abortTempWrite()
                    if (!proxyRes.destroyed) proxyRes.destroy()
                    if (proxyReq && !proxyReq.destroyed) proxyReq.destroy()
                    failProxy(writeErr)
                  })
                  writeStream.once('finish', () => {
                    writeFinished = true
                  })
                  writeStream.once('close', () => {
                    res.removeListener('close', onClientClose)
                    if (writeAborted || !writeFinished || (typeof proxyRes.complete === 'boolean' && !proxyRes.complete)) {
                      cleanupTemp()
                      return
                    }
                    void runTagging()
                  })
                  proxyRes.on('data', (c: any) => {
                    received += c.length
                    if (taskId) {
                      const now = Date.now()
                      if (now - lastSpeedAt >= 1000) {
                        currentSpeed = Math.max(0, (received - lastSpeedBytes) / ((now - lastSpeedAt) / 1000))
                        lastSpeedAt = now
                        lastSpeedBytes = received
                      }
                      const progress = total > 0 ? Math.round((received / total) * 100) : 0
                      fileCache.cacheProgress.set(taskId, { progress, status: 'downloading', total, received, speed: currentSpeed, updatedAt: now })
                    }
                  })
                  proxyRes.pipe(writeStream)
                  return
                }

                if (!res.headersSent) {
                  res.writeHead(proxyRes.statusCode || 200, headers)
                  const offerId = urlObj.searchParams.get('capture')
                  const captureRange = req.headers.range
                  if (readThroughEnabled() && isInline && !isTaggingMode && !taskId &&
                    req.method === 'GET' && req.headers['sec-fetch-dest'] === 'audio' &&
                    (!captureRange || captureRange === 'bytes=0-') &&
                    offerId && /^[a-f0-9]{32}$/.test(offerId) && canCaptureReadThrough(proxyRes)) {
                    const offer = readThroughOffers.get(offerId)
                    if (offer?.cacheDir && offer.stagingDir && offer.owner === proxyUser && offer.url === urlStr &&
                      offer.expires > Date.now()) {
                      const controller = new AbortController()
                      const cancel = () => { if (!res.writableFinished) controller.abort() }
                      const detach = () => res.removeListener('close', cancel)
                      res.once('close', cancel)
                      const cacheDir = offer.cacheDir
                      const capturing = attachReadThroughCapture(proxyRes, {
                        stagingDir: offer.stagingDir,
                        signal: controller.signal,
                        async publish({ tempPath, bytes, signal }) {
                          try {
                            if (!readThroughEnabled() ||
                              !global.lx.config.users.some(user => user.name === offer.owner && !user.disabled) ||
                              cacheDir !== fileCache.getCacheDir(offer.owner, false)) return
                            await publishReadThrough(tempPath, bytes, offer.song, offer.owner, cacheDir, signal)
                          } finally { detach() }
                        },
                      })
                      if (capturing) readThroughOffers.delete(offerId)
                      else detach()
                    }
                  }
                  proxyRes.pipe(res)
                }
              }

              if (preparedDownload) {
                const stream: any = fs.createReadStream(preparedDownload.filePath)
                stream.statusCode = 200
                stream.headers = { 'content-type': 'application/octet-stream', 'content-length': String(preparedDownload.total) }
                stream.once('error', () => preparedDownload?.cleanup())
                res.once('close', () => {
                  stream.destroy()
                  if (stream.closed) preparedDownload?.cleanup()
                  else stream.once('close', () => preparedDownload?.cleanup())
                })
                handleResponse(stream)
                return
              }
              proxyReq = lib.request(targetUrl, options, handleResponse)

              proxyReq.on('error', (err: any) => {
                console.error(`[${proxyLabel}] 请求异常:`, err)
                failProxy(err)
              })

              // 如果客户端（浏览器）中止了请求（例如：用户拖拽进度条、切换歌曲等），应该立刻销毁上游的下载请求，防止持续占用服务器下行带宽
              res.once('close', () => {
                if (!proxyReq.destroyed) {
                  proxyReq.destroy()
                }
              })

              proxyReq.setTimeout(30000, () => proxyReq.destroy(new Error('Upstream timeout')))
              proxyReq.end()

            } catch (err: any) {
              preparedDownload?.cleanup()
              if (taskId) {
                fileCache.cacheProgress.set(taskId, { progress: 0, status: 'error', speed: 0, errorMsg: `下载失败：${err.code || err.message}`, updatedAt: Date.now() })
                setTimeout(() => fileCache.cacheProgress.delete(taskId), 30000)
              }
              if (err.code === 'ERR_PRIVATE_UPSTREAM') {
                console.warn(`[${proxyLabel}] 已拒绝受限地址: ${err.hostname} -> ${err.addresses.join(', ')}`)
              } else console.error(`[${proxyLabel}] 代理请求捕获异常:`, err)
              if (!res.headersSent) {
                res.writeHead(500)
                res.end('Invalid or unavailable upstream URL')
              }
            }
          }

          // Start the fetch process
          doFetch(urlStr, 0)

        } catch (err: any) {
          console.error(`[${proxyLabel}] 发生错误:`, err)
          res.writeHead(500)
          res.end('Server Error')
        }
        return
      }

      if (pathname === '/api/data/delete-playlist' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }


        void readBody(req).then(async body => {
          try {
            const { username, playlistId } = JSON.parse(body)

            // 检查用户是否存在
            if (!global.lx.config.users.some(u => u.name === username)) {
              res.writeHead(404)
              res.end('User not found')
              return
            }

            const userSpace = getUserSpace(username)
            const listManage = userSpace.listManage

            // 删除歌单
            await listManage.listDataManage.userListsRemove([playlistId])
            // 创建快照
            await listManage.createSnapshot()

            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true }))
          } catch (err: any) {
            res.writeHead(500)
            res.end(err.message)
          }
        })
        return
      }

      // 删除歌曲
      if (pathname === '/api/data/delete-song' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        void readBody(req).then(async body => {
          try {
            const { username, playlistId, songIndex } = JSON.parse(body)

            // 检查用户是否存在
            if (!global.lx.config.users.some(u => u.name === username)) {
              res.writeHead(404)
              res.end('User not found')
              return
            }

            const userSpace = getUserSpace(username)
            const listManage = userSpace.listManage
            const listData = await listManage.getListData()

            // 获取歌单
            const playlist = listData.userList.find((list: any) => list.id === playlistId)

            if (!playlist) {
              res.writeHead(404)
              res.end('Playlist not found')
              return
            }

            if (!playlist.list || songIndex >= playlist.list.length) {
              res.writeHead(404)
              res.end('Song not found')
              return
            }

            const songInfo = playlist.list[songIndex]
            // 从歌单中删除歌曲
            await listManage.listDataManage.listMusicRemove(playlistId, [songInfo.id])
            // 创建快照
            await listManage.createSnapshot()

            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true }))
          } catch (err: any) {
            res.writeHead(500)
            res.end(err.message)
          }
        })
        return
      }
      // 重命名歌单
      if (pathname === '/api/data/rename-playlist' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        void readBody(req).then(async body => {
          try {
            const { username, playlistId, newName } = JSON.parse(body)

            // 检查用户是否存在
            if (!global.lx.config.users.some(u => u.name === username)) {
              res.writeHead(404)
              res.end('User not found')
              return
            }

            const userSpace = getUserSpace(username)
            const listManage = userSpace.listManage
            const listData = await listManage.getListData()

            // 查找歌单
            const playlist = listData.userList.find((list: any) => list.id === playlistId)

            if (!playlist) {
              res.writeHead(404)
              res.end('Playlist not found')
              return
            }

            // 更新歌单信息
            await listManage.listDataManage.userListsUpdate([{
              id: playlist.id,
              name: newName,
              source: playlist.source,
              sourceListId: playlist.sourceListId,
              locationUpdateTime: playlist.locationUpdateTime
            }])
            // 创建快照
            await listManage.createSnapshot()

            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true }))
          } catch (err: any) {
            res.writeHead(500)
            res.end(err.message)
          }
        })
        return
      }

      // 批量删除歌曲
      if (pathname === '/api/data/batch-delete-songs' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        void readBody(req).then(async body => {
          try {
            const { username, playlistId, songIndices } = JSON.parse(body)

            // 检查用户是否存在
            if (!global.lx.config.users.some(u => u.name === username)) {
              res.writeHead(404)
              res.end('User not found')
              return
            }

            const userSpace = getUserSpace(username)
            const listManage = userSpace.listManage
            const listData = await listManage.getListData()

            // 获取歌单
            const playlist = listData.userList.find((list: any) => list.id === playlistId)

            if (!playlist) {
              res.writeHead(404)
              res.end('Playlist not found')
              return
            }

            // 获取要删除的歌曲ID列表
            const songIds = songIndices.map((index: number) => {
              if (playlist.list && playlist.list[index]) {
                const id = playlist.list[index].id
                return id
              }
              return null
            }).filter((id: any) => id !== null)

            if (songIds.length === 0) {
              res.writeHead(400)
              res.end('No valid songs selected')
              return
            }

            // 批量删除
            await listManage.listDataManage.listMusicRemove(playlistId, songIds)
            // 创建快照
            await listManage.createSnapshot()

            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true }))
          } catch (err: any) {
            res.writeHead(500)
            res.end(err.message)
          }
        })
        return
      }

      // [新增] Web播放器公共配置 API (无需鉴权)
      if (pathname === '/api/music/config' && req.method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-cache'
        })
        res.end(JSON.stringify({
          'player.name': global.lx.config['player.name'] || 'LX Music Web',
          'player.enableAuth': global.lx.config['player.enableAuth'] || false,
          'user.enablePublicRestriction': global.lx.config['user.enablePublicRestriction'] || false,
          'user.enablePublicFavorites': global.lx.config['user.enablePublicFavorites'] || false,
          'user.enablePublicNonAdminAccess': global.lx.config['user.enablePublicNonAdminAccess'] || false,
          'user.enablePublicNonAdminLocalMusic': global.lx.config['user.enablePublicNonAdminLocalMusic'] || false,
          'user.enablePublicNonAdminBrowserDownload': global.lx.config['user.enablePublicNonAdminBrowserDownload'] ?? true,
          'user.enablePublicNonAdminServerCache': global.lx.config['user.enablePublicNonAdminServerCache'] ?? false,
          'subsonic.addToDefaultList': global.lx.config['subsonic.addToDefaultList'] ?? true,
          'proxy.cover.auto': global.lx.config['proxy.cover.auto'] !== false,
          systemNamingDefaults: {
            namingPattern: global.lx.config['cache.namingPattern'] || 'simple',
            customNamingTemplate: global.lx.config['cache.customNamingTemplate'] || '{name} - {singer}',
            downloadDirTemplate: global.lx.config['cache.downloadDirTemplate'] || '',
            platformTemplates: global.lx.config['cache.platformTemplates'] || {},
          },
        }))
        return
      }

      // [新增] Web播放器认证 API（颁发 HttpOnly Cookie Session，支持用户账号登录 / 播放器访问密码双模式）
      if (pathname === '/api/music/auth' && req.method === 'POST') {
        void readBody(req).then(body => {
          try {
            const { password, username, mode } = JSON.parse(body)
            const correctPlayerPassword = global.lx.config['player.password'] || ''
            const isPlayerMode = mode === 'player' || (!username && mode !== 'user')

            // 1. 播放器访问密码模式（无账号访客进入）
            if (isPlayerMode) {
              if (correctPlayerPassword && password === correctPlayerPassword) {
                const sessionId = generateSessionId()
                playerSessions.set(sessionId, { createdAt: Date.now(), user: null })
                loginLog.info(`Player guest login success from ${ip}`)
                res.writeHead(200, {
                  'Content-Type': 'application/json',
                  'Set-Cookie': buildSessionCookieHeader(req, sessionId, SESSION_TTL / 1000)
                })
                res.end(JSON.stringify({
                  success: true,
                  mode: 'player',
                  username: null,
                  token: null
                }))
                return
              } else {
                loginLog.warn(`Player guest login failed from ${ip}`)
                res.writeHead(200, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: false, message: '播放器访问密码错误' }))
                return
              }
            }

            // 2. 用户账号登录模式
            const matchedUser = (global.lx.config.users || []).find((u: any) => u.name === username && u.password === password)
            if (matchedUser && matchedUser.disabled) {
              loginLog.warn(`Player login blocked (disabled): ${username} from ${ip}`)
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: '该用户已被禁用' }))
            } else if (matchedUser) {
              const sessionId = generateSessionId()
              playerSessions.set(sessionId, { createdAt: Date.now(), user: matchedUser.name })
              loginLog.info(`Player login success (${matchedUser.name}) from ${ip}`)
              const userToken = generateSessionId()
              userSessions.set(userToken, { username: matchedUser.name, createdAt: Date.now() })
              res.writeHead(200, {
                'Content-Type': 'application/json',
                'Set-Cookie': buildSessionCookieHeader(req, sessionId, SESSION_TTL / 1000)
              })
              res.end(JSON.stringify({
                success: true,
                mode: 'user',
                username: matchedUser.name,
                token: userToken
              }))
            } else {
              loginLog.warn(`Player user login failed (${username || 'unknown'}) from ${ip}`)
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: '账号或密码错误' }))
            }
          } catch (err: any) {
            res.writeHead(500)
            res.end(JSON.stringify({ success: false, error: err.message }))
          }
        })
        return
      }

      // [新增] Web播放器登出 API（清除 Session Cookie）
      if (pathname === '/api/music/auth/logout' && req.method === 'POST') {
        const cookies = parseCookies(req.headers['cookie'])
        const sessionId = cookies[SESSION_COOKIE_NAME]
        if (sessionId) playerSessions.delete(sessionId)
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': buildSessionCookieHeader(req, '', 0)
        })
        res.end(JSON.stringify({ success: true }))
        return
      }

      // [新增] Web播放器认证状态检查 API
      if (pathname === '/api/music/auth/verify' && req.method === 'GET') {
        const user = verifyUserAuth(req)
        const isValid = checkPlayerAuth(req) && (!req.headers['x-user-token'] || !!user)
        let sessionUser: string | null = null
        const responseHeaders: Record<string, string> = {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-cache'
        }
        if (isValid) {
          // 若当前请求没有有效 Session Cookie（例如通过 x-user-token 凭据静默恢复），
          // 则立即补发 Session Cookie，确保随后跳转页面能够顺利通过文档级路由认证
          const cookies = parseCookies(req.headers['cookie'])
          const sessionId = cookies[SESSION_COOKIE_NAME]
          const existingSession = sessionId ? playerSessions.get(sessionId) : null
          if (!existingSession || Date.now() - existingSession.createdAt > SESSION_TTL ||
            (user && existingSession.user !== user)) {
            const newSessionId = generateSessionId()
            playerSessions.set(newSessionId, { createdAt: Date.now(), user: user || null })
            responseHeaders['Set-Cookie'] = buildSessionCookieHeader(req, newSessionId, SESSION_TTL / 1000)
            sessionUser = user || null
          } else {
            sessionUser = existingSession.user || null
          }
        }
        res.writeHead(200, responseHeaders)
        res.end(JSON.stringify({ valid: isValid, user: sessionUser }))
        return
      }

      // [新增] 列出扩展搜索源能力与可用状态
      if (pathname === '/api/music/search/sources' && req.method === 'GET') {
        try {
          const verified = verifyUserAuth(req) || undefined
          const appleCountry = urlObj.searchParams.get('appleCountry') || 'us'
          const extended = await listExtendedSearchSources({ username: verified, appleCountry })
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify({
            playable: ['wy', 'tx', 'kg', 'kw', 'mg'],
            extended,
          }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: err?.message || 'Failed to list search sources', code: 500 }))
        }
        return
      }

      // [新增] 音乐搜索 API
      if (pathname === '/api/music/search' && req.method === 'GET') {
        const name = urlObj.searchParams.get('name') || ''
        const singer = urlObj.searchParams.get('singer') || ''
        const source = urlObj.searchParams.get('source') || 'kw'
        const type = urlObj.searchParams.get('type') || 'song' // 新增 type 参数: song, singer, album, playlist
        const limit = parseInt(urlObj.searchParams.get('limit') || '20')
        const page = parseInt(urlObj.searchParams.get('page') || '1')
        const appleCountry = urlObj.searchParams.get('appleCountry') || 'us'
        // 调用方显式要了 N 条时只取够 N 条（如本地音乐匹配一首歌），不传就是取该平台全量
        const requestedLimit = urlObj.searchParams.get('limit') ? parseInt(urlObj.searchParams.get('limit') || '0') : 0

        if (!name) {
          res.writeHead(400); res.end('Missing name'); return
        }

        try {
          const extProvider = !musicSdk[source] ? getExtendedSearchProvider(source) : null
          if (!musicSdk[source] && !extProvider) {
            throw new Error(`Source ${source} is not supported`)
          }

          if (extProvider) {
            const verified = verifyUserAuth(req) || undefined
            const ctx = { username: verified, appleCountry }
            let extResult: any
            if (type === 'song') {
              if (!extProvider.searchSongs) throw new Error(`Source ${source} does not support song search`)
              extResult = await extProvider.searchSongs(name, page, requestedLimit > 0 ? requestedLimit : 30, ctx)
            } else if (type === 'singer') {
              if (!extProvider.searchSingers) throw new Error(`Source ${source} does not support singer search`)
              extResult = await extProvider.searchSingers(name, page, limit, ctx)
              if (Array.isArray(extResult?.list)) {
                applyCachedSingerEnrichment(extResult.list, source, appleCountry)
              }
            } else if (type === 'album') {
              if (!extProvider.searchAlbums) throw new Error(`Source ${source} does not support album search`)
              extResult = await extProvider.searchAlbums(name, page, limit, ctx)
            } else {
              throw new Error(`Source ${source} does not support ${type} search`)
            }
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify(rewriteDiscoverCovers(extResult, source)))
            return
          }

          // 搜索结果统一成对象返回：list 是去重后的条目，total/allPage 是平台自报值（可能不可信），
          // fetchedPages 是本次实际取到的页数，hasMore 表示被页数墙或预算截断、还有数据没取到。
          let result: any
          if (type === 'song') {
            const api = musicSdk[source].musicSearch
            // 调用方显式带了 limit 时，走「第 page 页、每页 limit 条」的传统分页（本地音乐的在线匹配靠它翻页）；
            // 不带 limit 才是搜索界面的用法：按各源 musicSearch.js 里实测出的 limit 取全量。
            const singlePage = requestedLimit > 0
            const startPage = singlePage ? page : 1
            const pageSize: number = singlePage
              ? Math.min(requestedLimit, api.limit || 20)
              : (api.limit || 20)
            const startedAt = Date.now()
            const first: any = await api.search(name, startPage, pageSize)
            const firstList: any[] = (first && first.list) || []
            const rawTotal = first && typeof first.total === 'number' && first.total > 0 ? first.total : firstList.length
            const rawAllPage = first && typeof first.allPage === 'number' && first.allPage > 0
              ? first.allPage
              : Math.ceil(rawTotal / pageSize)
            // 平台自报的 total/allPage 不可全信（tx 报 45206 条 = 754 页，实测取不到那么多），
            // 所以取数上限是「allPage 推算 + 页数墙 + 条数预算 + 时间预算」四重收紧，而不是照 total 硬翻页。
            const SEARCH_PAGE_CAP = 60
            const SEARCH_MAX_ITEMS = 4000
            const SEARCH_MAX_MS = 15000
            const capPages = singlePage ? startPage : Math.max(1, Math.min(
              Number.isFinite(rawAllPage) ? rawAllPage : 1,
              SEARCH_PAGE_CAP
            ))

            const seen = new Set<string>()
            const allSongs: any[] = []
            const pushItems = (pageList: any[]): number => {
              // 返回本页贡献的新条目数（0 表示整页都是已见过的 → 平台已开始回绕）
              let fresh = 0
              for (const item of pageList) {
                const key = `${source}_${item.id ?? item.songmid ?? item.mid ?? item.hash ?? item.copyrightId ?? item.strMediaMid ?? `${item.name || ''}-${item.singer || ''}`}`
                if (seen.has(key)) continue
                seen.add(key)
                allSongs.push(item)
                fresh++
              }
              return fresh
            }
            pushItems(firstList)

            // 必须串行翻页：2026-10-09 实测并发（3 路）取 kw 同一关键词三次只拿回 3000/2000/2000 条
            // （串行是 3045 条），tx 并发 60 页只回 240 条 —— 平台在快速连发时会返回重复或漂移的页。
            let fetchedPages = startPage
            let stopReason = 'all-pages'
            for (let p = startPage + 1; p <= capPages; p++) {
              if (Date.now() - startedAt > SEARCH_MAX_MS) { stopReason = 'time-budget'; break }
              if (allSongs.length >= SEARCH_MAX_ITEMS) { stopReason = 'item-budget'; break }
              let pageData: any
              try {
                pageData = await api.search(name, p, pageSize)
              } catch (e) {
                // 平台自己的页数墙（kg 的 try max num 等）：撞到就到此为止
                stopReason = 'page-wall'
                break
              }
              const pageList: any[] = (pageData && pageData.list) || []
              fetchedPages = p
              if (pageList.length === 0) { stopReason = 'empty-page'; break }
              if (pushItems(pageList) === 0) { stopReason = 'repeat-page'; break }
            }
            if (singlePage) {
              stopReason = 'single-page'
            } else if (fetchedPages < capPages && stopReason === 'all-pages') {
              stopReason = 'page-cap'
            }

            const list = requestedLimit > 0 ? allSongs.slice(0, requestedLimit) : allSongs
            // 取完一整轮（empty-page/repeat-page/all-pages）就不算还有剩，别用「条数 < 平台报的 total」误判：
            // kw 报 3600 条里本身就含跨页重复，串行取到第 18 页也只有 3045 条新内容。
            const finished = stopReason === 'empty-page' || stopReason === 'repeat-page' || stopReason === 'all-pages'
            result = {
              list,
              total: rawTotal,
              allPage: rawAllPage,
              pageSize,
              fetchedPages,
              stopReason,
              hasMore: singlePage ? firstList.length >= pageSize : !finished,
              source,
            }
          } else if (type === 'singer') {
            if (!musicSdk[source].extendSearch || !musicSdk[source].extendSearch.searchSinger) {
              throw new Error(`Source ${source} does not support singer search`)
            }
            const searchData = await musicSdk[source].extendSearch.searchSinger(name, page, limit)
            const list = searchData.list || []
            applyCachedSingerEnrichment(list, source)
            const allPage = searchData.allPage || 1
            result = { list, total: searchData.total || 0, allPage, pageSize: limit, fetchedPages: page, hasMore: list.length > 0 && page < allPage, source }
          } else if (type === 'album') {
            if (!musicSdk[source].extendSearch || !musicSdk[source].extendSearch.searchAlbum) {
              throw new Error(`Source ${source} does not support album search`)
            }
            const searchData = await musicSdk[source].extendSearch.searchAlbum(name, page, limit)
            const list = searchData.list || []
            const allPage = searchData.allPage || 1
            result = { list, total: searchData.total || 0, allPage, pageSize: limit, fetchedPages: page, hasMore: list.length > 0 && page < allPage, source }
          } else if (type === 'playlist') {
            if (!musicSdk[source].extendSearch || !musicSdk[source].extendSearch.searchPlaylist) {
              throw new Error(`Source ${source} does not support playlist search`)
            }
            const searchData = await musicSdk[source].extendSearch.searchPlaylist(name, page, limit)
            result = { list: searchData.list || [], total: searchData.total || 0, allPage: searchData.allPage || 1, pageSize: limit, fetchedPages: page, source }
          } else {
            throw new Error(`Invalid search type: ${type}`)
          }

          fs.appendFileSync(path.join(process.cwd(), 'debug.txt'), `[Search] Source: ${source}, Type: ${type}, Query: ${name}, FetchedPages: ${result.fetchedPages}, Returned: ${result.list.length}, PlatformTotal: ${result.total}\n`)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(result))
        } catch (err: any) {
          fs.appendFileSync(path.join(process.cwd(), 'debug.txt'), `[Search Error] ${err.message}\n${err.stack}\n`)
          console.error(err)
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: err.message, code: 500 }))
        }
        return
      }

      // [新增] 搜索提示 (TipSearch) API
      if (pathname === '/api/music/tipSearch' && req.method === 'GET') {
        const name = urlObj.searchParams.get('name') || ''
        const source = urlObj.searchParams.get('source') || 'kw'
        if (!name) {
          res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('[]'); return
        }
        try {
          if (!musicSdk[source] || !musicSdk[source].tipSearch) {
            res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('[]'); return
          }
          // SDK modules keep a requestObj; isolate it so one user's typing does
          // not cancel another user's in-flight suggestions for the same source.
          const tipApi = { ...musicSdk[source].tipSearch, requestObj: null }
          const tips = await tipApi.search(name)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(tips || []))
        } catch (err: any) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end('[]')
        }
        return
      }

      // [新增] 获取歌手详情 API
      if (pathname === '/api/music/artistDetail' && req.method === 'GET') {
        const id = urlObj.searchParams.get('id')
        const source = urlObj.searchParams.get('source') || 'wy'
        const appleCountry = urlObj.searchParams.get('appleCountry') || 'us'
        if (!id) {
          res.writeHead(400); res.end('Missing id'); return
        }
        try {
          const extProvider = !musicSdk[source] ? getExtendedSearchProvider(source) : null
          const data = extProvider?.getArtistDetail
            ? rewriteDiscoverCovers(await extProvider.getArtistDetail(id, { username: verifyUserAuth(req) || undefined, appleCountry }), source)
            : await musicSdk[source].extendDetail.getArtistDetail(id)
          cacheSingerDetailResult(source, id, data, appleCountry)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(data))
        } catch (err: any) {
          res.writeHead(500); res.end(err.message)
        }
        return
      }

      // [新增] 获取歌手专辑列表 API
      if (pathname === '/api/music/artistAlbums' && req.method === 'GET') {
        const id = urlObj.searchParams.get('id')
        const source = urlObj.searchParams.get('source') || 'wy'
        const page = parseInt(urlObj.searchParams.get('page') || '1')
        const appleCountry = urlObj.searchParams.get('appleCountry') || 'us'
        if (!id) {
          res.writeHead(400); res.end('Missing id'); return
        }
        try {
          const extProvider = !musicSdk[source] ? getExtendedSearchProvider(source) : null
          const data = extProvider
            ? (extProvider.getArtistAlbums
                ? rewriteDiscoverCovers(await extProvider.getArtistAlbums(id, page, 50, { username: verifyUserAuth(req) || undefined, appleCountry }), source)
                : { source, list: [], total: 0 })
            : await musicSdk[source].extendDetail.getArtistAlbums(id, page)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(data))
        } catch (err: any) {
          res.writeHead(500); res.end(err.message)
        }
        return
      }

      // 歌手歌曲短时内存缓存（5 分钟 TTL，最多 50 条）
      const ARTIST_SONGS_CACHE_TTL = 5 * 60 * 1000
      const getCachedArtistSongs = (key: string) => {
        const g = globalThis as any
        const cache: Map<string, { data: any[]; expiresAt: number }> = g.__lxArtistSongsCache || (g.__lxArtistSongsCache = new Map())
        const hit = cache.get(key)
        if (!hit) return null
        if (Date.now() > hit.expiresAt) {
          cache.delete(key)
          return null
        }
        return hit.data
      }
      const setCachedArtistSongs = (key: string, data: any[]) => {
        if (!Array.isArray(data) || data.length === 0) return
        const g = globalThis as any
        const cache: Map<string, { data: any[]; expiresAt: number }> = g.__lxArtistSongsCache || (g.__lxArtistSongsCache = new Map())
        if (cache.size >= 50) {
          const oldestKey = cache.keys().next().value
          if (oldestKey !== undefined) cache.delete(oldestKey)
        }
        cache.set(key, { data, expiresAt: Date.now() + ARTIST_SONGS_CACHE_TTL })
      }

      const fetchArtistSongsPageWithRetry = async (source: string, id: string, page: number, pageSize: number, order: string, maxRetries = 3) => {
        let lastErr: any
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
          try {
            return await musicSdk[source].extendDetail.getArtistSongs(id, page, pageSize, order)
          } catch (err: any) {
            lastErr = err
            if (attempt < maxRetries) {
              const backoff = 500 * (attempt + 1) + Math.floor(Math.random() * 250)
              await new Promise(resolve => setTimeout(resolve, backoff))
            }
          }
        }
        throw lastErr
      }

      const fetchAllArtistSongsConcurrent = async (
        source: string,
        id: string,
        order: string,
        maxPages: number,
        onEvent?: (evt: { type: 'chunk' | 'progress' | 'warning'; [key: string]: any }) => void,
        isClosed?: () => boolean,
      ) => {
        const PAGE_SIZE = 100
        const CONCURRENCY = 5
        onEvent?.({
          type: 'progress',
          message: '正在加载歌手歌曲 (第 1 页)...',
          loaded: 0,
          total: 0,
          page: 1,
          maxPages,
          percent: 5,
        })
        const firstData = await fetchArtistSongsPageWithRetry(source, id, 1, PAGE_SIZE, order, 3)
        if (isClosed?.()) return { list: [], total: 0, partial: false, failedPages: [] as number[], warning: '' }
        const firstList: any[] = firstData?.list || []
        const knownTotal = Number(firstData?.total) || 0
        const targetTotal = knownTotal > 0 ? Math.min(knownTotal, maxPages * PAGE_SIZE) : 0

        if (firstList.length > 0) {
          onEvent?.({
            type: 'chunk',
            list: firstList,
            loaded: firstList.length,
            total: targetTotal || firstList.length,
            page: 1,
            percent: targetTotal > 0 ? Math.min(100, Math.round((firstList.length / targetTotal) * 100)) : 100,
          })
        }

        if (firstList.length < PAGE_SIZE || (knownTotal > 0 && firstList.length >= knownTotal) || maxPages <= 1) {
          return { list: firstList, total: knownTotal || firstList.length, partial: false, failedPages: [] as number[], warning: '' }
        }

        // 若平台未返回 total，则顺序探测后续页；若已知 total，则 2..totalPages 并发 5 拉取
        if (knownTotal <= 0) {
          let allSongs = [...firstList]
          let partial = false
          const failedPages: number[] = []
          let warning = ''
          for (let p = 2; p <= maxPages; p++) {
            if (isClosed?.()) break
            try {
              const data = await fetchArtistSongsPageWithRetry(source, id, p, PAGE_SIZE, order, 3)
              const pageList: any[] = data?.list || []
              allSongs = allSongs.concat(pageList)
              if (pageList.length > 0) {
                onEvent?.({ type: 'chunk', list: pageList, loaded: allSongs.length, total: allSongs.length, page: p, percent: Math.min(95, Math.round((p / maxPages) * 100)) })
              }
              onEvent?.({ type: 'progress', message: `正在加载歌手歌曲 (第 ${p} 页 · 已获取 ${allSongs.length} 首)`, loaded: allSongs.length, total: allSongs.length, page: p, maxPages, percent: Math.min(95, Math.round((p / maxPages) * 100)) })
              if (pageList.length < PAGE_SIZE) break
            } catch (err: any) {
              partial = true
              failedPages.push(p)
              warning = `第 ${p} 页拉取受限（${err?.message || '网络异常'}），已保留已加载的 ${allSongs.length} 首歌曲`
              onEvent?.({ type: 'warning', message: warning, failedPages, loaded: allSongs.length, total: allSongs.length })
              break
            }
          }
          return { list: allSongs, total: allSongs.length, partial, failedPages, warning }
        }

        const totalPages = Math.min(maxPages, Math.ceil(knownTotal / PAGE_SIZE))
        const remainingPages = Array.from({ length: totalPages - 1 }, (_, i) => i + 2)
        const pageResults = new Map<number, any[]>()
        pageResults.set(1, firstList)
        let nextToFlush = 2
        let loadedCount = firstList.length
        let partial = false
        const failedPages: number[] = []
        let warning = ''
        let cursor = 0

        onEvent?.({
          type: 'progress',
          message: `正在并发加载歌手歌曲 (${loadedCount} / ${targetTotal} 首)`,
          loaded: loadedCount,
          total: targetTotal,
          page: 1,
          maxPages: totalPages,
          percent: Math.min(99, Math.round((loadedCount / targetTotal) * 100)),
        })

        const worker = async () => {
          while (cursor < remainingPages.length) {
            if (isClosed?.()) return
            const p = remainingPages[cursor++]
            try {
              const data = await fetchArtistSongsPageWithRetry(source, id, p, PAGE_SIZE, order, 3)
              if (isClosed?.()) return
              const pageList: any[] = data?.list || []
              pageResults.set(p, pageList)
              loadedCount += pageList.length
              const pct = Math.min(100, Math.round((loadedCount / targetTotal) * 100))
              while (pageResults.has(nextToFlush)) {
                const chunkList = pageResults.get(nextToFlush)!
                nextToFlush += 1
                if (chunkList.length > 0) {
                  onEvent?.({ type: 'chunk', list: chunkList, loaded: loadedCount, total: targetTotal, page: nextToFlush - 1, percent: pct })
                }
              }
              onEvent?.({
                type: 'progress',
                message: `正在并发加载歌手歌曲 (${Math.min(loadedCount, targetTotal)} / ${targetTotal} 首)`,
                loaded: Math.min(loadedCount, targetTotal),
                total: targetTotal,
                page: p,
                maxPages: totalPages,
                percent: pct,
              })
            } catch (err: any) {
              partial = true
              failedPages.push(p)
              pageResults.set(p, [])
              if (!warning) {
                warning = `部分分页（第 ${p} 页）拉取受限，已保留其余已加载歌曲`
                onEvent?.({ type: 'warning', message: warning, failedPages, loaded: loadedCount, total: targetTotal })
              }
            }
          }
        }

        await Promise.all(Array.from({ length: Math.min(CONCURRENCY, remainingPages.length) }, () => worker()))
        failedPages.sort((a, b) => a - b)
        if (failedPages.length > 0) {
          warning = `第 ${failedPages.join(', ')} 页拉取受限，已保留其余 ${loadedCount} 首歌曲`
        }
        const orderedSongs: any[] = []
        for (let p = 1; p <= totalPages; p++) {
          const items = pageResults.get(p)
          if (items && items.length) orderedSongs.push(...items)
        }
        return { list: orderedSongs, total: knownTotal || orderedSongs.length, partial, failedPages, warning }
      }

      // [新增] 获取歌手歌曲 SSE 流式进度 API（并发拉取 + 边拉边渲染 + 单页重试 + 断页保底）
      if (pathname === '/api/music/artistSongs/stream' && req.method === 'GET') {
        const id = urlObj.searchParams.get('id')
        const source = urlObj.searchParams.get('source') || 'wy'
        const order = urlObj.searchParams.get('order') || 'hot'
        const appleCountry = urlObj.searchParams.get('appleCountry') || 'us'
        if (!id) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Missing id' }))
          return
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          'Connection': 'keep-alive',
          'Access-Control-Allow-Origin': '*',
          'X-Accel-Buffering': 'no',
        })
        let closed = false
        req.on('close', () => {
          closed = true
        })
        const sendEvent = (event: string, payload: any) => {
          if (closed || res.writableEnded || res.destroyed) return
          try {
            res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)
          } catch {}
        }
        const cacheKey = `${source}:${id}:${order}:${appleCountry}`
        const cached = getCachedArtistSongs(cacheKey)
        if (cached) {
          sendEvent('progress', {
            type: 'progress',
            message: `已命中缓存 (${cached.length} 首)`,
            loaded: cached.length,
            total: cached.length,
            percent: 100,
          })
          sendEvent('done', { list: cached, total: cached.length, cached: true, partial: false })
          if (!closed && !res.writableEnded) res.end()
          return
        }

        try {
          const extProvider = !musicSdk[source] ? getExtendedSearchProvider(source) : null
          if (extProvider) {
            sendEvent('stage', { message: '正在获取歌手歌曲...' })
            const data = extProvider.getArtistSongs
              ? await extProvider.getArtistSongs(id, 1, 100, order, { username: verifyUserAuth(req) || undefined, appleCountry })
              : { source, list: [], total: 0 }
            const list = rewriteDiscoverCovers(data.list || [], source)
            setCachedArtistSongs(cacheKey, list)
            sendEvent('done', { list, total: Number(data.total) || list.length, partial: false })
            return
          }
          if (!musicSdk[source]?.extendDetail?.getArtistSongs) {
            throw new Error(`Source ${source} does not support artistSongs`)
          }

          const configuredMaxPages = Number((global.lx.config as any)?.['artist.maxFetchPages'])
          const MAX_PAGES = Number.isFinite(configuredMaxPages) && configuredMaxPages > 0
            ? Math.min(Math.floor(configuredMaxPages), 100)
            : 20

          const result = await fetchAllArtistSongsConcurrent(
            source,
            id,
            order,
            MAX_PAGES,
            evt => sendEvent(evt.type, evt),
            () => closed,
          )

          if (!result.partial && !closed) {
            setCachedArtistSongs(cacheKey, result.list)
          }
          sendEvent('done', result)
        } catch (err: any) {
          console.error(`[歌手歌曲] 流式获取失败:`, err)
          sendEvent('error', { error: err?.message || '获取歌手歌曲失败' })
        } finally {
          if (!closed && !res.writableEnded) res.end()
        }
        return
      }

      // [新增] 获取歌手歌曲指定失败页重拉 API
      if (pathname === '/api/music/artistSongs/retryPages' && req.method === 'GET') {
        const id = urlObj.searchParams.get('id')
        const source = urlObj.searchParams.get('source') || 'wy'
        const order = urlObj.searchParams.get('order') || 'hot'
        const pagesParam = urlObj.searchParams.get('pages') || ''
        const pages = pagesParam.split(',').map(s => parseInt(s.trim(), 10)).filter(n => Number.isFinite(n) && n >= 1)
        if (!id || pages.length === 0) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Missing id or pages' }))
          return
        }
        try {
          if (!musicSdk[source]?.extendDetail?.getArtistSongs) {
            throw new Error(`Source ${source} does not support artistSongs`)
          }
          const PAGE_SIZE = 100
          const pageResults = new Map<number, any[]>()
          const stillFailed: number[] = []
          let cursor = 0
          const worker = async () => {
            while (cursor < pages.length) {
              const p = pages[cursor++]
              try {
                const data = await fetchArtistSongsPageWithRetry(source, id, p, PAGE_SIZE, order, 3)
                pageResults.set(p, data?.list || [])
              } catch {
                stillFailed.push(p)
              }
            }
          }
          await Promise.all(Array.from({ length: Math.min(3, pages.length) }, () => worker()))
          stillFailed.sort((a, b) => a - b)
          const list: any[] = []
          for (const p of pages) {
            const items = pageResults.get(p)
            if (items && items.length) list.push(...items)
          }
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ list, failedPages: stillFailed, partial: stillFailed.length > 0 }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: err?.message || '重试失败' }))
        }
        return
      }

      // [新增] 获取歌手歌曲 API（并发拉取全部，前端分页）
      if (pathname === '/api/music/artistSongs' && req.method === 'GET') {
        const id = urlObj.searchParams.get('id')
        const source = urlObj.searchParams.get('source') || 'wy'
        const order = urlObj.searchParams.get('order') || 'hot'
        const appleCountry = urlObj.searchParams.get('appleCountry') || 'us'
        if (!id) {
          res.writeHead(400); res.end('Missing id'); return
        }
        try {
          const cacheKey = `${source}:${id}:${order}:${appleCountry}`
          const cached = getCachedArtistSongs(cacheKey)
          if (cached) {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify(cached))
            return
          }
          const extProvider = !musicSdk[source] ? getExtendedSearchProvider(source) : null
          if (extProvider) {
            const data = extProvider.getArtistSongs
              ? await extProvider.getArtistSongs(id, 1, 100, order, { username: verifyUserAuth(req) || undefined, appleCountry })
              : { source, list: [], total: 0 }
            const list = rewriteDiscoverCovers(data.list || [], source)
            setCachedArtistSongs(cacheKey, list)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify(list))
            return
          }
          const configuredMaxPages = Number((global.lx.config as any)?.['artist.maxFetchPages'])
          const MAX_PAGES = Number.isFinite(configuredMaxPages) && configuredMaxPages > 0
            ? Math.min(Math.floor(configuredMaxPages), 100)
            : 20
          const result = await fetchAllArtistSongsConcurrent(source, id, order, MAX_PAGES)
          if (!result.partial) setCachedArtistSongs(cacheKey, result.list)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(result.list))
        } catch (err: any) {
          res.writeHead(500); res.end(err.message)
        }
        return
      }

      // [新增] 批量获取歌手作品指纹（前 15 首歌名与专辑名），用于聚合搜索重名歌手消歧
      if (pathname === '/api/music/singerFingerprints' && req.method === 'POST') {
        void readBody(req).then(async body => {
          try {
            const parsed = JSON.parse(body || '{}')
            const rawSingers = Array.isArray(parsed?.singers) ? parsed.singers : []
            const targets: Array<{ key: string; source: string; id: string }> = []
            const seenKeys = new Set<string>()
            const verified = verifyUserAuth(req) || undefined
            const appleCountry = String(parsed?.appleCountry || 'us')
            for (const item of rawSingers) {
              const source = String(item?.source || '').trim()
              const id = String(item?.id || '').trim()
              const hasSdk = Boolean(musicSdk[source]?.extendDetail?.getArtistSongs)
              const hasExt = Boolean(!hasSdk && getExtendedSearchProvider(source)?.getArtistSongs)
              if (!source || !id || (!hasSdk && !hasExt)) continue
              const key = `${source}:${id}`
              if (seenKeys.has(key)) continue
              seenKeys.add(key)
              targets.push({ key, source, id })
              if (targets.length >= 80) break
            }

            const cacheStore: Map<string, { songs: string[]; albums: string[]; ts: number }> =
              (globalThis as any).__lxSingerFingerprintCache ||
              ((globalThis as any).__lxSingerFingerprintCache = new Map())
            const TTL_MS = 10 * 60 * 1000
            const now = Date.now()
            const fingerprints: Record<string, { songs: string[]; albums: string[] }> = {}
            const missing: typeof targets = []

            for (const t of targets) {
              const cached = cacheStore.get(t.key)
              if (cached && now - cached.ts < TTL_MS) {
                fingerprints[t.key] = { songs: cached.songs, albums: cached.albums }
              } else {
                missing.push(t)
              }
            }

            const CONCURRENCY = 8
            let cursor = 0
            const worker = async () => {
              while (cursor < missing.length) {
                const current = missing[cursor++]
                try {
                  const extProvider = !musicSdk[current.source]?.extendDetail?.getArtistSongs
                    ? getExtendedSearchProvider(current.source)
                    : null
                  const data: any = await Promise.race([
                    extProvider?.getArtistSongs
                      ? extProvider.getArtistSongs(current.id, 1, 15, 'hot', { username: verified, appleCountry })
                      : musicSdk[current.source].extendDetail.getArtistSongs(current.id, 1, 15, 'hot'),
                    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3500)),
                  ])
                  const list: any[] = Array.isArray(data?.list) ? data.list : (Array.isArray(data) ? data : [])
                  const songs: string[] = []
                  const albums: string[] = []
                  const seenS = new Set<string>()
                  const seenA = new Set<string>()
                  for (const s of list) {
                    const sName = String(s?.name || '').trim()
                    if (sName && !seenS.has(sName) && songs.length < 15) {
                      seenS.add(sName)
                      songs.push(sName)
                    }
                    const aName = String(s?.albumName || s?.meta?.albumName || s?.album || '').trim()
                    if (aName && !seenA.has(aName) && albums.length < 10) {
                      seenA.add(aName)
                      albums.push(aName)
                    }
                  }
                  const entry = { songs, albums, ts: Date.now() }
                  if (cacheStore.size > 500) {
                    const firstKey = cacheStore.keys().next().value
                    if (firstKey) cacheStore.delete(firstKey)
                  }
                  cacheStore.set(current.key, entry)
                  fingerprints[current.key] = { songs, albums }
                } catch {
                  // 超时或失败时跳过该歌手指纹，由前端保持未合并状态
                }
              }
            }
            await Promise.all(Array.from({ length: Math.min(CONCURRENCY, missing.length) }, () => worker()))

            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ fingerprints }))
          } catch (err: any) {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: err?.message || 'Invalid request' }))
          }
        })
        return
      }

      // [新增] 获取专辑歌曲 API
      if (pathname === '/api/music/albumSongs' && req.method === 'GET') {
        const id = urlObj.searchParams.get('id')
        const source = urlObj.searchParams.get('source') || 'wy'
        const appleCountry = urlObj.searchParams.get('appleCountry') || 'us'
        if (!id) {
          res.writeHead(400); res.end('Missing id'); return
        }
        try {
          const extProvider = !musicSdk[source] ? getExtendedSearchProvider(source) : null
          const data = extProvider?.getAlbumSongs
            ? rewriteDiscoverCovers(await extProvider.getAlbumSongs(id, { username: verifyUserAuth(req) || undefined, appleCountry }), source)
            : await musicSdk[source].extendDetail.getAlbumSongs(id)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(data))
        } catch (err: any) {
          res.writeHead(500); res.end(err.message)
        }
        return
      }

      // [新增] 发现页流式聚合 API（每个模块就绪即推送，实现渐进式渲染）
      if (pathname === '/api/music/discover/stream' && req.method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'X-Accel-Buffering': 'no',
        })
        try {
          const sectionsParam = urlObj.searchParams.get('sections') || ''
          const sections = sectionsParam ? sectionsParam.split(',').map(s => s.trim()).filter(Boolean) : undefined
          const meta = await streamDiscoverOverview({
            songSources: urlObj.searchParams.has('songSources')
              ? normalizeSourceList(urlObj.searchParams.get('songSources'), ['kg', 'tx', 'wy', 'qishui'])
              : undefined,
            playlistSources: urlObj.searchParams.has('playlistSources')
              ? normalizeSourceList(urlObj.searchParams.get('playlistSources'), ['tx', 'wy', 'kg', 'kw', 'qishui'])
              : undefined,
            albumSources: urlObj.searchParams.has('albumSources')
              ? normalizeSourceList(urlObj.searchParams.get('albumSources'), ['wy'])
              : undefined,
            sceneSources: urlObj.searchParams.has('sceneSources')
              ? normalizeSourceList(urlObj.searchParams.get('sceneSources'), ['qishui', 'tx'])
              : undefined,
            toplistSources: urlObj.searchParams.has('toplistSources')
              ? normalizeSourceList(urlObj.searchParams.get('toplistSources'), ['wy', 'tx'])
              : undefined,
            mvSources: urlObj.searchParams.has('mvSources')
              ? normalizeSourceList(urlObj.searchParams.get('mvSources'), ['wy', 'tx', 'kw'])
              : undefined,
            podcastSources: urlObj.searchParams.has('podcastSources')
              ? normalizeSourceList(urlObj.searchParams.get('podcastSources'), ['wy', 'kg'])
              : undefined,
            convertOrder: urlObj.searchParams.has('convertOrder')
              ? normalizeConvertOrder(urlObj.searchParams.get('convertOrder'))
              : undefined,
            autoConvert: urlObj.searchParams.get('autoConvert') !== '0',
            refresh: urlObj.searchParams.get('refresh') === '1',
            appleCountry: urlObj.searchParams.get('appleCountry') || undefined,
            sections,
            username: verifyUserAuth(req) || undefined,
          }, (key, data) => {
            if (!res.writableEnded) res.write(JSON.stringify({ key, data: rewriteDiscoverCovers(data) }) + '\n')
          })
          if (!res.writableEnded) res.write(JSON.stringify({ key: '_done', data: meta }) + '\n')
        } catch (err: any) {
          if (!res.writableEnded) res.write(JSON.stringify({ key: '_error', error: err.message }) + '\n')
        }
        res.end()
        return
      }

      // [新增] 发现页聚合 API（多源推荐歌曲 / 推荐歌单 / 新碟 / 场景电台）
      if (pathname === '/api/music/discover' && req.method === 'GET') {
        try {
          const data = await getDiscoverOverview({
            songSources: urlObj.searchParams.has('songSources')
              ? normalizeSourceList(urlObj.searchParams.get('songSources'), ['kg', 'tx', 'wy', 'qishui'])
              : undefined,
            playlistSources: urlObj.searchParams.has('playlistSources')
              ? normalizeSourceList(urlObj.searchParams.get('playlistSources'), ['tx', 'wy', 'kg', 'kw', 'qishui'])
              : undefined,
            albumSources: urlObj.searchParams.has('albumSources')
              ? normalizeSourceList(urlObj.searchParams.get('albumSources'), ['wy'])
              : undefined,
            sceneSources: urlObj.searchParams.has('sceneSources')
              ? normalizeSourceList(urlObj.searchParams.get('sceneSources'), ['qishui', 'tx'])
              : undefined,
            toplistSources: urlObj.searchParams.has('toplistSources')
              ? normalizeSourceList(urlObj.searchParams.get('toplistSources'), ['wy', 'tx'])
              : undefined,
            mvSources: urlObj.searchParams.has('mvSources')
              ? normalizeSourceList(urlObj.searchParams.get('mvSources'), ['wy', 'tx', 'kw'])
              : undefined,
            podcastSources: urlObj.searchParams.has('podcastSources')
              ? normalizeSourceList(urlObj.searchParams.get('podcastSources'), ['wy', 'kg'])
              : undefined,
            convertOrder: urlObj.searchParams.has('convertOrder')
              ? normalizeConvertOrder(urlObj.searchParams.get('convertOrder'))
              : undefined,
            autoConvert: urlObj.searchParams.get('autoConvert') !== '0',
            refresh: urlObj.searchParams.get('refresh') === '1',
            appleCountry: urlObj.searchParams.get('appleCountry') || undefined,
            username: verifyUserAuth(req) || undefined,
          })
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(rewriteDiscoverCovers(data)))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: err.message, code: 500 }))
        }
        return
      }

      // [新增] 发现页场景电台 / 偏好流 API
      if (pathname === '/api/music/discover/scene' && req.method === 'GET') {
        try {
          const pref = urlObj.searchParams.get('preference')
          const data = await getSceneTracks({
            sceneId: urlObj.searchParams.get('sceneId') || undefined,
            preference: pref === 'fresh' ? 'fresh' : (pref === 'familiar' ? 'familiar' : undefined),
            count: Number(urlObj.searchParams.get('count') || 20),
            playedIds: (urlObj.searchParams.get('playedIds') || '').split(',').map(s => s.trim()).filter(Boolean),
            page: Number(urlObj.searchParams.get('page') || 1),
            convertOrder: urlObj.searchParams.has('convertOrder')
              ? normalizeConvertOrder(urlObj.searchParams.get('convertOrder'))
              : undefined,
            autoConvert: urlObj.searchParams.get('autoConvert') !== '0',
            username: verifyUserAuth(req) || undefined,
          })
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(rewriteDiscoverCovers(data)))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: err.message, code: 500 }))
        }
        return
      }

      // [新增] 发现页歌单详情 API（含汽水音乐自动转源）
      if (pathname === '/api/music/discover/playlist' && req.method === 'GET') {
        const source = urlObj.searchParams.get('source') || ''
        const id = urlObj.searchParams.get('id') || ''
        if (!source || !id) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Missing source or id', code: 400 }))
          return
        }
        try {
          const data = await getDiscoverPlaylistDetail(source, id, {
            page: Number(urlObj.searchParams.get('page') || 1),
            convertOrder: urlObj.searchParams.has('convertOrder')
              ? normalizeConvertOrder(urlObj.searchParams.get('convertOrder'))
              : undefined,
            autoConvert: urlObj.searchParams.get('autoConvert') !== '0',
          })
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(rewriteDiscoverCovers(data)))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: err.message, code: 500 }))
        }
        return
      }

      // [新增] 歌曲关联 MV 列表（支持一首歌曲多个 MV）
      if (pathname === '/api/music/mv/list' && req.method === 'GET') {
        const source = urlObj.searchParams.get('source') || ''
        if (!source) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Missing source', code: 400 }))
          return
        }
        try {
          let mvList: any = undefined
          const rawMvList = urlObj.searchParams.get('mvList')
          if (rawMvList) {
            try { mvList = JSON.parse(rawMvList) } catch { /* ignore */ }
          }
          const list = await getSongMvs({
            source,
            songmid: urlObj.searchParams.get('songmid') || undefined,
            name: urlObj.searchParams.get('name') || undefined,
            singer: urlObj.searchParams.get('singer') || undefined,
            mvId: urlObj.searchParams.get('mvId') || undefined,
            mvList,
          })
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ code: 200, list }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: err.message, code: 500 }))
        }
        return
      }

      // [新增] 获取指定 MV 播放地址（默认最高画质 + 全清晰度）
      if (pathname === '/api/music/mv/url' && req.method === 'GET') {
        const source = urlObj.searchParams.get('source') || ''
        const id = urlObj.searchParams.get('id') || ''
        if (!source || !id) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Missing source or id', code: 400 }))
          return
        }
        try {
          const detail = await getMvPlayDetail(source, id)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ code: 200, detail }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: err.message, code: 500 }))
        }
        return
      }

      // [新增] MV HLS / 媒体流同源代理（解决咪咕等 m3u8 跨域 CORS 限制）
      if (pathname === '/api/music/mv/proxy' && req.method === 'GET') {
        const targetUrl = urlObj.searchParams.get('url') || ''
        if (!targetUrl) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Missing url', code: 400 }))
          return
        }
        try {
          const proxied = await proxyMvMedia(targetUrl, req.headers.range)
          res.writeHead(proxied.status, proxied.headers)
          if (!proxied.body) {
            res.end()
            return
          }
          if (Buffer.isBuffer(proxied.body)) {
            res.end(proxied.body)
            return
          }
          const { Readable } = await import('node:stream')
          Readable.fromWeb(proxied.body as any).pipe(res)
        } catch (err: any) {
          if (!res.headersSent) {
            res.writeHead(502, { 'Content-Type': 'application/json' })
          }
          res.end(JSON.stringify({ error: err.message, code: 502 }))
        }
        return
      }

      // [新增] 批量检测歌曲是否存在 MV
      if (pathname === '/api/music/mv/check' && req.method === 'POST') {
        try {
          const parsed = JSON.parse(await readBody(req, 512 * 1024) || '{}')
          const result = await checkSongsMv(Array.isArray(parsed?.songs) ? parsed.songs : [])
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ code: 200, result }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: err.message, code: 500 }))
        }
        return
      }

      // [新增] 发现页各平台 API 参数化探索接口（QQ语种/网易云精品标签/新碟地区/酷狗刷歌流）
      if (pathname === '/api/music/discover/explore' && req.method === 'GET') {
        const kind = urlObj.searchParams.get('kind') || ''
        if (!kind) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Missing explore kind', code: 400 }))
          return
        }
        try {
          const data = await exploreDiscoverSection({
            kind,
            type: urlObj.searchParams.get('type') || undefined,
            cat: urlObj.searchParams.get('cat') || undefined,
            cateId: urlObj.searchParams.get('cateId') || undefined,
            area: urlObj.searchParams.get('area') || undefined,
            source: urlObj.searchParams.get('source') || undefined,
            page: urlObj.searchParams.get('page') || undefined,
            limit: urlObj.searchParams.get('limit') || undefined,
            offset: urlObj.searchParams.get('offset') || undefined,
            id: urlObj.searchParams.get('id') || undefined,
            initial: urlObj.searchParams.get('initial') || undefined,
            appleCountry: urlObj.searchParams.get('appleCountry') || undefined,
            username: verifyUserAuth(req) || undefined,
            autoConvert: urlObj.searchParams.get('autoConvert') !== '0',
          })
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(rewriteDiscoverCovers(data)))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: err.message, code: 500 }))
        }
        return
      }

      // [新增] 基于用户歌单或选定歌曲生成推荐歌单 API
      if (pathname === '/api/music/discover/recommend' && req.method === 'POST') {
        try {
          const parsed = JSON.parse(await readBody(req, 1024 * 1024) || '{}')
          const data = await recommendFromSeeds(parsed.seeds || [], {
            sources: parsed.sources,
            convertOrder: parsed.convertOrder,
            limit: parsed.limit,
            excludeIds: parsed.excludeIds,
            username: verifyUserAuth(req) || undefined,
          })
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(rewriteDiscoverCovers(data)))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: err.message, code: 500 }))
        }
        return
      }

      // [新增] 单曲跨平台转换 API（用于汽水音乐及扩展搜索源，支持可选本地 NAS 曲库兜底）
      if (pathname === '/api/music/discover/convert' && req.method === 'POST') {
        try {
          const verified = verifyUserAuth(req) || undefined
          const parsed = JSON.parse(await readBody(req, 256 * 1024) || '{}')
          if (!parsed.song?.name) {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: 'Missing song.name', code: 400 }))
            return
          }
          const converted = await convertSingleSong(parsed.song, parsed.convertOrder, Boolean(parsed.skipCache), {
            username: verified,
            fallbackLocal: parsed.fallbackLocal !== false,
            matchOptions: parsed.matchOptions,
          })
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ song: rewriteDiscoverCovers(converted) }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: err.message, code: 500 }))
        }
        return
      }

      // [新增] 榜单卡片前 3 首预览曲目按需批量补全 API
      if (pathname === '/api/music/discover/toplist-previews' && req.method === 'POST') {
        try {
          const parsed = JSON.parse(await readBody(req, 128 * 1024) || '{}')
          const previews = await getToplistPreviews(Array.isArray(parsed.items) ? parsed.items : [])
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ previews: rewriteDiscoverCovers(previews) }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: err.message, code: 500 }))
        }
        return
      }

      // [新增] 汽水音乐用户画像、匿名设备与扫码登录管理 API
      if (pathname === '/api/music/qishui/profile' && req.method === 'GET') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        const shouldVerify = urlObj.searchParams.get('verify') === '1'
        const profile = shouldVerify
          ? await verifyAndRefreshQishuiProfile(verified)
          : sanitizeQishuiProfile(getQishuiProfile(verified))
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        res.end(JSON.stringify({ success: true, profile }))
        return
      }

      if (pathname === '/api/music/qishui/profile' && req.method === 'POST') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        try {
          const body = JSON.parse(await readBody(req, 32 * 1024) || '{}')
          const current = getQishuiProfile(verified)
          const enabled = typeof body.enabled === 'boolean' ? body.enabled : current.enabled
          if (!enabled) {
            const saved = saveQishuiProfile(verified, {
              enabled: false,
              mode: 'anonymous',
              reportPreference: false,
            })
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, profile: sanitizeQishuiProfile(saved) }))
            return
          }
          const clearCredential = body.clearCredential === true
          const hasStoredCred = Boolean(current.credential) && !clearCredential
          const nextMode = body.mode === 'account' && hasStoredCred
            ? 'account'
            : (body.mode === 'anonymous' ? 'anonymous' : (hasStoredCred ? current.mode : 'anonymous'))
          const nextDeviceId = current.deviceId || (await import('node:crypto')).randomBytes(8).readBigUInt64BE().toString().slice(0, 19).padStart(19, '1')
          const saved = saveQishuiProfile(verified, {
            enabled: true,
            mode: nextMode,
            reportPreference: typeof body.reportPreference === 'boolean'
              ? (nextMode === 'account' ? body.reportPreference : false)
              : (nextMode === 'account' ? current.reportPreference : false),
            deviceId: nextDeviceId,
            ...(!clearCredential && current.credential ? { credential: current.credential } : {}),
          })
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, profile: sanitizeQishuiProfile(saved) }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: err.message || '保存汽水配置失败' }))
        }
        return
      }

      if (pathname === '/api/music/qishui/device/regenerate' && req.method === 'POST') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        try {
          const profile = regenerateQishuiDeviceId(verified)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, profile }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: err.message || '重新生成匿名 ID 失败' }))
        }
        return
      }

      if (pathname === '/api/music/qishui/device/custom' && req.method === 'POST') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        try {
          const body = JSON.parse(await readBody(req, 16 * 1024) || '{}')
          const profile = setCustomQishuiDeviceId(verified, String(body.deviceId || ''))
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, profile }))
        } catch (err: any) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: err.message || '保存自定义设备 ID 失败' }))
        }
        return
      }

      if (pathname === '/api/music/qishui/auth/qr/start' && req.method === 'POST') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        try {
          const qr = await startQishuiQrLogin(verified)
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify({ success: true, ...qr }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: err.message || '获取二维码失败' }))
        }
        return
      }

      if (pathname === '/api/music/qishui/auth/qr/check' && req.method === 'GET') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        const key = urlObj.searchParams.get('key') || ''
        if (!key) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Missing key' }))
          return
        }
        try {
          const status = await checkQishuiQrLogin(verified, key)
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify({ success: true, ...status }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: err.message || '检查扫码状态失败' }))
        }
        return
      }

      if (pathname === '/api/music/qishui/auth/qr/cancel' && req.method === 'POST') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        try {
          const body = JSON.parse(await readBody(req, 16 * 1024) || '{}')
          if (body.key) cancelQishuiQrLogin(verified, String(body.key))
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true }))
        } catch {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true }))
        }
        return
      }

      if (pathname === '/api/music/qishui/auth/logout' && req.method === 'POST') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        const current = getQishuiProfile(verified)
        const saved = saveQishuiProfile(verified, {
          enabled: current.enabled,
          mode: 'anonymous',
          reportPreference: false,
          ...(current.deviceId ? { deviceId: current.deviceId } : {}),
        })
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: true, profile: sanitizeQishuiProfile(saved) }))
        return
      }

      if (pathname === '/api/music/qishui/feedback' && req.method === 'POST') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        try {
          const body = JSON.parse(await readBody(req, 16 * 1024) || '{}')
          const trackId = String(body.trackId || '').trim()
          const action = String(body.action || '').trim()
          if (!trackId || !['like', 'unlike', 'dislike', 'undislike'].includes(action)) {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Invalid feedback params' }))
            return
          }
          if (action === 'like' || action === 'unlike') {
            await reportQishuiLike(verified, trackId, action === 'like')
          } else {
            await reportQishuiDislike(verified, trackId, action === 'dislike')
          }
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: err.message || '上报汽水喜好失败' }))
        }
        return
      }

      // [新增] 汽水专栏：我的歌单 / 我喜欢 / 最近播放 / 歌单详情 / 搜索 / 歌手 / 分享解析
      if (pathname === '/api/music/qishui/playlists' && req.method === 'GET') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        try {
          const list = await fetchQishuiUserPlaylists(verified)
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify({ success: true, list }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: err.message || '获取汽水歌单失败' }))
        }
        return
      }

      if (pathname === '/api/music/qishui/liked' && req.method === 'GET') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        try {
          const rawCount = urlObj.searchParams.get('count') || '50'
          const loadAll = rawCount === 'all' || urlObj.searchParams.get('all') === '1'
          const count = Math.min(Math.max(Number(rawCount) || 50, 1), 100)
          const cursor = urlObj.searchParams.get('cursor') || '0'
          const autoConvert = urlObj.searchParams.get('autoConvert') !== '0'
          const convertOrder = urlObj.searchParams.has('convertOrder')
            ? normalizeConvertOrder(urlObj.searchParams.get('convertOrder'))
            : undefined
          const result = await fetchQishuiLikedSongs(verified, { count, cursor, all: loadAll })
          const list = autoConvert && result.list.length
            ? await convertSongsBatchKeepFailed(result.list, convertOrder, 6, result.list.length)
            : result.list
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify({ success: true, ...result, list }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: err.message || '获取汽水我喜欢失败' }))
        }
        return
      }

      if (pathname === '/api/music/qishui/recent' && req.method === 'GET') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        try {
          const rawCount = urlObj.searchParams.get('count') || '50'
          const loadAll = rawCount === 'all' || urlObj.searchParams.get('all') === '1'
          const count = Math.min(Math.max(Number(rawCount) || 50, 1), 100)
          const cursor = urlObj.searchParams.get('cursor') || ''
          const autoConvert = urlObj.searchParams.get('autoConvert') !== '0'
          const convertOrder = urlObj.searchParams.has('convertOrder')
            ? normalizeConvertOrder(urlObj.searchParams.get('convertOrder'))
            : undefined
          const result = await fetchQishuiRecentPlayed(verified, { count, cursor, all: loadAll })
          const list = autoConvert && result.list.length
            ? await convertSongsBatchKeepFailed(result.list, convertOrder, 6, result.list.length)
            : result.list
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify({ success: true, ...result, list }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: err.message || '获取汽水最近播放失败' }))
        }
        return
      }

      if (pathname === '/api/music/qishui/playlist/detail' && req.method === 'GET') {
        const verified = verifyUserAuth(req) || undefined
        const id = urlObj.searchParams.get('id') || ''
        if (!id) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Missing id' }))
          return
        }
        try {
          const ownerId = urlObj.searchParams.get('ownerId') || ''
          const cursor = urlObj.searchParams.get('cursor') || '0'
          const rawCount = urlObj.searchParams.get('count') || '50'
          const loadAll = rawCount === 'all' || urlObj.searchParams.get('all') === '1'
          const count = Math.min(Math.max(Number(rawCount) || 50, 1), 100)
          const autoConvert = urlObj.searchParams.get('autoConvert') !== '0'
          const convertOrder = urlObj.searchParams.has('convertOrder')
            ? normalizeConvertOrder(urlObj.searchParams.get('convertOrder'))
            : undefined
          const result = await fetchQishuiCarPlaylistDetail(id, { ownerId, cursor, count, username: verified, all: loadAll })
          const list = autoConvert && result.list.length
            ? await convertSongsBatchKeepFailed(result.list, convertOrder, 6, result.list.length)
            : result.list
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify({ success: true, ...result, list }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: err.message || '获取汽水歌单详情失败' }))
        }
        return
      }

      if (pathname === '/api/music/qishui/search' && req.method === 'GET') {
        const verified = verifyUserAuth(req) || undefined
        const q = urlObj.searchParams.get('q') || ''
        const type = urlObj.searchParams.get('type') === 'playlist' ? 'playlist' : 'track'
        const cursor = Number(urlObj.searchParams.get('cursor') || 0)
        const autoConvert = urlObj.searchParams.get('autoConvert') !== '0'
        const convertOrder = urlObj.searchParams.has('convertOrder')
          ? normalizeConvertOrder(urlObj.searchParams.get('convertOrder'))
          : undefined
        try {
          const result = await searchQishui(q, { type, cursor, username: verified })
          const tracks = autoConvert && result.tracks.length
            ? await convertSongsBatchKeepFailed(result.tracks, convertOrder, 5, result.tracks.length)
            : result.tracks
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, ...result, tracks }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: err.message || '汽水搜索失败' }))
        }
        return
      }

      if (pathname === '/api/music/qishui/artist' && req.method === 'GET') {
        const verified = verifyUserAuth(req) || undefined
        const id = urlObj.searchParams.get('id') || ''
        if (!id) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Missing id' }))
          return
        }
        try {
          const autoConvert = urlObj.searchParams.get('autoConvert') !== '0'
          const convertOrder = urlObj.searchParams.has('convertOrder')
            ? normalizeConvertOrder(urlObj.searchParams.get('convertOrder'))
            : undefined
          const result = await fetchQishuiArtistDetailAndTracks(id, verified)
          const tracks = autoConvert && result.tracks.length
            ? await convertSongsBatchKeepFailed(result.tracks, convertOrder, 5, result.tracks.length)
            : result.tracks
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, ...result, tracks }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: err.message || '获取汽水歌手失败' }))
        }
        return
      }

      if (pathname === '/api/music/qishui/share/resolve' && req.method === 'POST') {
        const verified = verifyUserAuth(req) || undefined
        try {
          const body = JSON.parse(await readBody(req, 32 * 1024) || '{}')
          const input = String(body.input || '').trim()
          const autoConvert = body.autoConvert !== false
          const convertOrder = body.convertOrder ? normalizeConvertOrder(body.convertOrder) : undefined
          const resolved = await resolveQishuiShare(input, verified)
          if (resolved.type === 'track' && resolved.track && autoConvert) {
            const [converted] = await convertSongsBatchKeepFailed([resolved.track], convertOrder, 1, 1)
            if (converted) resolved.track = converted
          } else if (resolved.type === 'playlist' && resolved.playlist?.list?.length && autoConvert) {
            resolved.playlist.list = await convertSongsBatchKeepFailed(resolved.playlist.list, convertOrder, 5, resolved.playlist.list.length)
          }
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, ...resolved }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: err.message || '解析汽水分享链接失败' }))
        }
        return
      }

      if (pathname === '/api/music/qishui/playlist/edit' && req.method === 'POST') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        try {
          const body = JSON.parse(await readBody(req, 32 * 1024) || '{}')
          const playlistId = String(body.playlistId || '').trim()
          const trackIds = Array.isArray(body.trackIds) ? body.trackIds.map(String) : []
          const operation = body.operation === 'remove' ? 'remove' : 'add'
          const isLiked = body.isLiked === true
          await editQishuiPlaylistTracks(verified, playlistId, trackIds, operation, isLiked)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: err.message || '修改汽水歌单失败' }))
        }
        return
      }

      if (pathname === '/api/music/qishui/match' && req.method === 'POST') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        try {
          const body = JSON.parse(await readBody(req, 512 * 1024) || '{}')
          const songs = Array.isArray(body.songs) ? body.songs : []
          const result = await matchSongsToQishui(songs, verified)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, ...result }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: err.message || '匹配汽水曲库失败' }))
        }
        return
      }

      // [新增] 音乐解析进度 SSE 端点 (无需登录, 用 requestId 区分)
      if (pathname === '/api/music/progress' && req.method === 'GET') {
        const reqId = urlObj.searchParams.get('reqId')
        if (!reqId) {
          res.writeHead(400)
          res.end('Missing reqId')
          return
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          'Connection': 'keep-alive',
          'Access-Control-Allow-Origin': '*',
          'X-Accel-Buffering': 'no', // 关键：禁用 Nginx 等代理的缓冲
        })
        res.write('retry: 3000\n\n')
        musicProgressClients.set(reqId, res)
        req.on('close', () => {
          musicProgressClients.delete(reqId)
        })
        return
      }

      // [新增] 音乐 URL API
      if (pathname === '/api/music/url' && req.method === 'POST') {
        const clientUsername = req.headers['x-user-name'] as string | undefined

        // 鉴权逻辑：如果提供了具名用户，必须通过 Token 或密码验证
        let verifiedUsername = 'open' // userApi 中公开用户标识为 'open'
        if (clientUsername && clientUsername !== 'default' && clientUsername !== 'open' && clientUsername !== '_open') {
          const verified = verifyUserAuth(req)
          if (!verified || verified !== clientUsername) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          verifiedUsername = verified
        }

        const clientId = req.headers['x-client-id'] as string | undefined
        const reqId = req.headers['x-req-id'] as string | undefined

        void readBody(req).then(async body => {
          // 辅助：通过 SSE 推送进度（内置竞态重试，最多等 600ms 让 SSE 连接就绪）
          let sseFailed = false
          const pushProgress = async (attempt: any, retries = 10): Promise<void> => {
            if (!reqId || sseFailed) return
            if (musicProgressClients.has(reqId)) {
              musicProgressClients.get(reqId)!.write(`data: ${JSON.stringify(attempt)}\n\n`)
              return
            }
            if (retries > 0) {
              await new Promise(r => setTimeout(r, 300))
              await pushProgress(attempt, retries - 1)
            } else {
              sseFailed = true
              console.warn(`[进度推送] 经过多次重试未找到 ReqId: ${reqId} (当前已注册 ${musicProgressClients.size} 个客户端)`)
            }
          }

          try {
            let { songInfo, quality, enableAutoSwitchApiSource, excludeApiSources, requestReadThrough } = JSON.parse(body)
            songInfo = normalizeSongInfo(songInfo)
            // console.log('[歌曲播放] 歌曲信息:', JSON.stringify(songInfo, null, 2))
            if (!songInfo || !songInfo.source) {
              throw new Error('Invalid songInfo')
            }
            const source = songInfo.source
            let result: any

            // custom（自定义目录）歌曲的音频只存在于本站，没有任何可替换的外部音源。
            // 前端在音频加载失败后会把这首歌回退到本接口换取播放地址，若这里按「平台源」处理
            // 就会抛 PLATFORM_SOURCE_UNAVAILABLE，前端据此认定该曲无解并自动切歌。
            // 因此对已带本地直链的 custom 歌曲，直接原样回传该直链。
            const isCustomReq = source === 'custom' || songInfo._isCustomDir || songInfo.folder === 'custom'
            const customLocalUrl = isCustomReq &&
              typeof songInfo.url === 'string' && songInfo.url.startsWith('/api/music/custom/file')
              ? songInfo.url
              : null
            if (customLocalUrl) {
              console.log(`[歌曲播放] custom 目录歌曲直接回传本地直链 (请求ID: ${reqId || '无'})`)
              result = { url: customLocalUrl, source, quality: quality || '320k' }
            } else if (isCustomReq && verifiedUsername && verifiedUsername !== '_open') {
              const customHit = customMusicManager.checkCustomAudioCache({ ...songInfo, quality }, verifiedUsername)
              if (customHit.exists && customHit.url) {
                result = { url: customHit.url, source, quality: customHit.quality || quality || '320k' }
              }
            }

            let customSourceError: string | null = null
            let customSourceErrorCode: string | undefined
            let attempts: any[] = []
            if (!result) {
              if (isSourceSupported(source, verifiedUsername)) {
                try {
                  console.log(`[歌曲播放] 使用自定义源解析: ${source} (请求ID: ${reqId || '无'}, 用户: ${verifiedUsername})`)

                  const userApiResult = await callUserApiGetMusicUrl(
                    source, songInfo, quality || '128k', verifiedUsername,
                    (attempt) => { void pushProgress(attempt) },
                    enableAutoSwitchApiSource !== false,
                    excludeApiSources
                  )
                  result = userApiResult
                  attempts = userApiResult.attempts || []
                } catch (userApiError: any) {
                  console.error(`[歌曲播放] 自定义源解析失败:`, userApiError.message)
                  customSourceError = userApiError.message
                  customSourceErrorCode = userApiError.errorCode
                  attempts = userApiError.attempts || []
                  // 不抛出错误，继续尝试内置源
                }
              } else {
                // isSourceSupported = false: 无任何自定义源支持此平台，立即通知前端
                const hasAvailableSource = getLoadedApis().some(api =>
                  Object.keys(api.sources || {}).some(platform => isSourceSupported(platform, verifiedUsername)))
                const err: any = new Error(hasAvailableSource
                  ? `未找到支持 ${source} 平台的自定义源，请在设置中添加或启用相关源`
                  : '暂无可用音源，请在设置中添加或启用自定义源')
                err.errorCode = hasAvailableSource ? 'PLATFORM_SOURCE_UNAVAILABLE' : 'NO_AVAILABLE_SOURCE'
                // 配置问题由请求响应统一提示，不再额外推送一条 SSE 错误。
                throw err
              }
            }

            // 自定义源失败则直接报错（内置 SDK 无独立解析能力，回退无意义）
            if (!result) {
              const errMsg = customSourceError || `未找到支持 ${source} 平台的自定义源，请在设置中添加或启用相关源`
              const err: any = new Error(errMsg)
              if (customSourceErrorCode) err.errorCode = customSourceErrorCode
              err.attempts = attempts
              throw err
            }

            // 合并解析尝试记录到响应（前端可用于诊断）
            if (attempts.length > 0) result.attempts = attempts

            // [Fix] Server-side Mixed Content handling & Redirect Resolution
            // If the upstream URL is HTTP, rewrite it to use our secure proxy OR resolve it if it's a redirect
            if (result && result.url) {
              // 1. Resolve Redirects (301, 302, 307, etc.) to get direct link
              try {
                // Only try to resolve if it looks like a remote URL and is not already resolved
                if (!result.redirectResolved && result.url.startsWith('http')) {
                  // console.log(`[歌曲播放] 正在解析重定向: ${songInfo.name} (${quality})`);

                  const checkRedirect = async (u: string, depth: number = 0): Promise<string> => {
                    if (depth > 3) return u // Max depth 3
                    try {
                      const resp = await needle('head', u, null, {
                        follow_max: 0,
                        response_timeout: 4000, // Increase timeout slightly
                        read_timeout: 4000,
                        // 解析的是音乐平台链接，归 music 分类
                        agent: await getProxyAgent(u, 'music'),
                        headers: {
                          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                          'Referer': new URL(u).origin
                        }
                      })
                      if (resp.statusCode && [301, 302, 303, 307, 308].includes(resp.statusCode) && resp.headers.location) {
                        let nextUrl = resp.headers.location
                        if (!nextUrl.startsWith('http')) {
                          try { nextUrl = new URL(nextUrl, u).href } catch (e) { }
                        }
                        // console.log(`[歌曲播放] 解析重定向 [${resp.statusCode}]: ${u.substring(0, 50)}... -> ${nextUrl.substring(0, 50)}...`)
                        return checkRedirect(nextUrl, depth + 1)
                      }
                      // If error status but not redirect, return original
                      if (resp.statusCode !== undefined && resp.statusCode >= 400) {
                        console.warn(`[歌曲播放] 重定向探测返回异常状态码 ${resp.statusCode}，使用原始链接`);
                        return u;
                      }
                    } catch (e: any) {
                      console.warn(`[歌曲播放] HEAD 校验重定向失败: ${e.message}`);
                    }
                    return u
                  }

                  const finalUrl = await checkRedirect(result.url)
                  if (finalUrl !== result.url) {
                    result.url = finalUrl
                  }
                  // console.log(`[歌曲播放] 最终解析音频链接: ${result.url.substring(0, 100)}...`);
                }
              } catch (e) {
                console.error('[歌曲播放] 解析重定向发生异常:', e)
              }

              // 2. Mixed Content Handling (Optional Proxy) implementation details handled by frontend now
              // But we can keep the log for debugging
              if (result.url.startsWith('http://')) {
                // console.log(`[歌曲播放] 提示: 音频链接为 HTTP 协议: ${result.url}`)
              }

              result.requestedSource = songInfo.source
              result.downloadSource = fileCache.detectDownloadSource(result.url, songInfo.source)
              if (requestReadThrough === true) result.readThrough = await issueReadThroughOffer(verifiedUsername, result.url, songInfo)
            }

            res.writeHead(200, { 'Content-Type': 'application/json', ...(result.readThrough ? { 'Cache-Control': 'private, no-store' } : {}) })
            res.end(JSON.stringify(result))
          } catch (err: any) {
            console.error('[歌曲播放] 音频地址解析失败:', err.message)
            // [Fix] Return 500 but with specific error JSON to let frontend show detailed toast
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: err.message, code: 500, errorCode: err.errorCode, attempts: err.attempts }))
          }
        })
        return
      }

      // [新增] 音质真实大小 API
      if (pathname === '/api/music/quality/size' && req.method === 'POST') {
        const clientUsername = req.headers['x-user-name'] as string | undefined

        let verifiedUsername = 'open'
        if (clientUsername && clientUsername !== 'default' && clientUsername !== 'open' && clientUsername !== '_open') {
          const verified = verifyUserAuth(req)
          if (!verified || verified !== clientUsername) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          verifiedUsername = verified
        }

        void readBody(req).then(async body => {
          try {
            let { songInfo, quality } = JSON.parse(body)
            songInfo = normalizeSongInfo(songInfo)
            if (!songInfo || !songInfo.source || !quality) {
              throw new Error('Invalid quality size request')
            }

            const result = await resolveServerSong(songInfo, quality, verifiedUsername, false)
            if (result.quality !== quality) throw new Error('音源返回的音质与请求音质不一致')
            const bytes = await getAudioRemoteSize(result.url)
            if (!bytes) throw new Error('无法读取真实文件大小')

            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({
              success: true,
              quality,
              bytes,
              size: formatBytes(bytes),
              type: result.quality,
              source: fileCache.detectDownloadSource(result.url, result.downloadSource || result.songInfo?.source),
              sourceName: result.sourceName,
            }))
          } catch (err: any) {
            console.error('[音质探测] 获取文件大小失败:', err.message)
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, error: err.message, code: 500 }))
          }
        })
        return
      }

      // [新增] 歌词 API
      if (pathname === '/api/music/lyric' && req.method === 'POST') {
        void readBody(req).then(async body => {
          try {
            let { songInfo } = JSON.parse(body)
            songInfo = normalizeSongInfo(songInfo)
            if (!songInfo || !songInfo.source) {
              throw new Error('Invalid songInfo')
            }
            const source = songInfo.source
            const allowPublicFallback = songInfo.publicLyricFallback !== false
            let result: any = null
            if (musicSdk[source]?.getLyric) {
              try {
                const request = musicSdk[source].getLyric(songInfo)
                result = await (request.promise || request)
              } catch { /* fallback below */ }
            }
            if (!(result?.lyric || result?.lrc)?.trim() && allowPublicFallback) {
              const { fetchExtendedLyric } = await import('./discover/extendedLyrics.js')
              result = await fetchExtendedLyric(songInfo)
            }
            if (!(result?.lyric || result?.lrc)?.trim()) {
              throw new Error(`Source ${source} not supported`)
            }
            const finalResult = convertLyricPayloadScript(result, normalizeLyricScript(songInfo.lyricScript))
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify(finalResult))
          } catch (err: any) {
            console.error(err)
            res.writeHead(500)
            res.end(err.message)
          }
        })
        return
      }

      // [新增] 热搜 API
      if (pathname === '/api/music/hotSearch' && req.method === 'GET') {
        const source = urlObj.searchParams.get('source') || 'mg'

        try {
          // 检查是否支持热搜
          if (!musicSdk[source] || !musicSdk[source].hotSearch) {
            res.writeHead(404, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: '该音源不支持热搜功能' }))
            return
          }

          // console.log(`[热搜服务] 获取热搜: source=${source}`)
          const result = await musicSdk[source].hotSearch.getList()

          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'public, max-age=300' // 5分钟缓存
          })
          res.end(JSON.stringify(result))
        } catch (err: any) {
          console.error('[热搜服务] 获取热搜失败:', err.message)
          // Return empty array instead of 500 to keep UI stable
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify([]))
        }
        return
      }

      // [新增] 歌单分类标签 API
      if (pathname === '/api/music/songList/tags' && req.method === 'GET') {
        const source = urlObj.searchParams.get('source') || 'wy'
        try {
          if (!musicSdk[source] || !musicSdk[source].songList) {
            throw new Error(`Source ${source} does not support songList`)
          }
          const result = await musicSdk[source].songList.getTags()
          const sortList = musicSdk[source].songList.sortList
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ...result, sortList }))
        } catch (err: any) {
          console.error(`[歌单服务] 获取歌单分类标签失败:`, err)
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: err.message || '获取歌单标签失败' }))
        }
        return
      }
      // [新增] 歌单列表 API
      if (pathname === '/api/music/songList/list' && req.method === 'GET') {
        const source = urlObj.searchParams.get('source') || 'wy'
        const tagId = urlObj.searchParams.get('tagId') || ''
        const sortId = urlObj.searchParams.get('sortId') || 'hot'
        const page = parseInt(urlObj.searchParams.get('page') || '1')
        try {
          if (!musicSdk[source] || !musicSdk[source].songList) {
            throw new Error(`Source ${source} does not support songList`)
          }
          const result = await musicSdk[source].songList.getList(sortId, tagId, page)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(result))
        } catch (err: any) {
          console.error(`[歌单服务] 获取歌单列表失败:`, err)
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: err.message || '获取歌单列表失败' }))
        }
        return
      }
      // 歌单详情短时内存缓存（5 分钟 TTL，最多 50 条）
      const SONG_LIST_CACHE_TTL = 5 * 60 * 1000
      const getCachedSongListDetail = (key: string) => {
        const g = globalThis as any
        const cache: Map<string, { data: any; expiresAt: number }> = g.__lxSongListDetailCache || (g.__lxSongListDetailCache = new Map())
        const hit = cache.get(key)
        if (!hit) return null
        if (Date.now() > hit.expiresAt) {
          cache.delete(key)
          return null
        }
        return hit.data
      }
      const setCachedSongListDetail = (key: string, data: any) => {
        if (!data || !Array.isArray(data.list) || data.list.length === 0) return
        const g = globalThis as any
        const cache: Map<string, { data: any; expiresAt: number }> = g.__lxSongListDetailCache || (g.__lxSongListDetailCache = new Map())
        if (cache.size >= 50) {
          const oldestKey = cache.keys().next().value
          if (oldestKey !== undefined) cache.delete(oldestKey)
        }
        cache.set(key, { data, expiresAt: Date.now() + SONG_LIST_CACHE_TTL })
      }

      // [新增] 歌单详情 SSE 流式进度 API
      if (pathname === '/api/music/songList/detail/stream' && req.method === 'GET') {
        const source = urlObj.searchParams.get('source') || 'wy'
        const id = urlObj.searchParams.get('id')
        const page = parseInt(urlObj.searchParams.get('page') || '1')
        if (!id) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Missing id' }))
          return
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          'Connection': 'keep-alive',
          'Access-Control-Allow-Origin': '*',
          'X-Accel-Buffering': 'no',
        })
        let closed = false
        req.on('close', () => {
          closed = true
        })
        const sendEvent = (event: string, payload: any) => {
          if (closed || res.writableEnded || res.destroyed) return
          try {
            res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)
          } catch {}
        }
        const cacheKey = `${source}:${id}:${page}`
        const cached = getCachedSongListDetail(cacheKey)
        if (cached) {
          if (cached.info) {
            sendEvent('meta', { type: 'meta', source, total: cached.total ?? cached.list?.length ?? 0, info: cached.info })
          }
          sendEvent('progress', { type: 'progress', stage: 'done', message: '已命中缓存，加载完成', loaded: cached.list?.length ?? 0, total: cached.total ?? cached.list?.length ?? 0, percent: 100 })
          sendEvent('done', { ...cached, cached: true })
          if (!closed && !res.writableEnded) res.end()
          return
        }
        try {
          if (!musicSdk[source] || !musicSdk[source].songList) {
            throw new Error(`Source ${source} does not support songList`)
          }
          sendEvent('stage', { type: 'stage', stage: 'resolving', message: '正在连接平台解析歌单...' })
          const onProgress = (evt: any) => {
            if (!evt || closed) return
            if (evt.type === 'chunk' && Array.isArray(evt.list)) {
              sendEvent('chunk', {
                ...evt,
                list: evt.list.map(normalizeSongInfo),
              })
              return
            }
            sendEvent(evt.type || 'progress', evt)
          }
          const result = await musicSdk[source].songList.getListDetail(id, page, { onProgress })
          if (result && result.list) {
            result.list = result.list.map(normalizeSongInfo)
          }
          setCachedSongListDetail(cacheKey, result)
          sendEvent('done', result)
        } catch (err: any) {
          console.error(`[歌单服务] 流式获取歌单详情失败:`, err)
          sendEvent('error', { error: err?.message || '获取歌单详情失败' })
        } finally {
          if (!closed && !res.writableEnded) res.end()
        }
        return
      }

      // [新增] 歌单详情 API
      if (pathname === '/api/music/songList/detail' && req.method === 'GET') {
        const source = urlObj.searchParams.get('source') || 'wy'
        const id = urlObj.searchParams.get('id')
        const page = parseInt(urlObj.searchParams.get('page') || '1')
        if (!id) {
          res.writeHead(400)
          res.end('Missing id')
          return
        }
        try {
          if (!musicSdk[source] || !musicSdk[source].songList) {
            throw new Error(`Source ${source} does not support songList`)
          }
          const cacheKey = `${source}:${id}:${page}`
          const cached = getCachedSongListDetail(cacheKey)
          const result = cached || await musicSdk[source].songList.getListDetail(id, page)
          if (!cached && result && result.list) {
            result.list = result.list.map(normalizeSongInfo)
            setCachedSongListDetail(cacheKey, result)
          }
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(result))
        } catch (err: any) {
          console.error(`[歌单服务] 获取歌单详情失败:`, err)
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: err.message || '获取歌单详情失败' }))
        }
        return
      }
      // [新增] 歌单搜索 API
      if (pathname === '/api/music/songList/search' && req.method === 'GET') {
        const source = urlObj.searchParams.get('source') || 'wy'
        const text = urlObj.searchParams.get('text')
        const page = Math.max(1, parseInt(urlObj.searchParams.get('page') || '1') || 1)
        const rawLimit = parseInt(urlObj.searchParams.get('limit') || '20') || 20
        const limit = Math.min(100, Math.max(1, rawLimit))
        if (!text) {
          res.writeHead(400)
          res.end('Missing text')
          return
        }
        try {
          if (!musicSdk[source] || !musicSdk[source].songList) {
            throw new Error(`Source ${source} does not support songList`)
          }
          const result = await musicSdk[source].songList.search(text, page, limit)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(result))
        } catch (err: any) {
          console.error(`[歌单服务] 搜索歌单失败:`, err)
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: err.message || '搜索歌单失败' }))
        }
        return
      }

      // [新增] 获取用户歌单 API
      if (pathname === '/api/music/songList/userPlaylist' && req.method === 'GET') {
        const source = urlObj.searchParams.get('source') || 'tx'
        const uid = urlObj.searchParams.get('uid')
        const page = parseInt(urlObj.searchParams.get('page') || '1')
        if (!uid) {
          res.writeHead(400)
          res.end('Missing uid')
          return
        }
        try {
          if (!musicSdk[source] || !musicSdk[source].userPlaylist) {
            throw new Error(`Source ${source} does not support userPlaylist`)
          }
          const result = await musicSdk[source].userPlaylist.getList(uid, page)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(result))
        } catch (err: any) {
          console.error(`[用户歌单] 获取用户歌单失败:`, err)
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: err.message || '获取用户歌单失败' }))
        }
        return
      }

      // [新增] 排行榜 - 获取/切换用户固定榜单 (写入 data.json)
      if (pathname === '/api/music/leaderboard/pins' && req.method === 'GET') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        try {
          const list = getPinnedLeaderboards(verified)
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify({ success: true, list }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: err.message || '获取固定榜单失败' }))
        }
        return
      }

      if (pathname === '/api/music/leaderboard/pin' && req.method === 'POST') {
        void readBody(req).then(async body => {
          const verified = verifyUserAuth(req)
          if (!verified) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          try {
            const payload = JSON.parse(body || '{}')
            const source = String(payload.source || '').trim()
            const bangid = String(payload.bangid || '').trim()
            const name = String(payload.name || '').trim()
            if (!source || !bangid) {
              res.writeHead(400, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, message: 'Missing source or bangid' }))
              return
            }
            const current = getPinnedLeaderboards(verified)
            const idx = current.findIndex(item => item.source === source && String(item.bangid) === bangid)
            const shouldPin = typeof payload.pinned === 'boolean' ? payload.pinned : idx === -1
            let next = [...current]
            if (shouldPin) {
              const entry = {
                source,
                bangid,
                name: name || (idx >= 0 ? current[idx].name : bangid),
                pinnedAt: Date.now(),
              }
              if (idx >= 0) {
                next[idx] = entry
              } else {
                next.unshift(entry)
              }
            } else if (idx >= 0) {
              next.splice(idx, 1)
            }
            savePinnedLeaderboards(verified, next)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, pinned: shouldPin, list: next }))
          } catch (err: any) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: err.message || '更新固定榜单失败' }))
          }
        })
        return
      }

      // [新增] 排行榜 - 获取榜单列表 API
      if (pathname === '/api/music/leaderboard/boards' && req.method === 'GET') {
        const source = urlObj.searchParams.get('source') || 'kg'
        try {
          if (!musicSdk[source] || !musicSdk[source].leaderboard) {
            throw new Error(`Source ${source} does not support leaderboard`)
          }
          const result = await musicSdk[source].leaderboard.getBoards()
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'public, max-age=600'
          })
          res.end(JSON.stringify(result))
        } catch (err: any) {
          console.error(`[排行榜] 获取排行榜列表失败:`, err)
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: err.message || '获取排行榜列表失败' }))
        }
        return
      }

      // [新增] 排行榜 - 获取榜单内歌曲 API
      if (pathname === '/api/music/leaderboard/list' && req.method === 'GET') {
        const source = urlObj.searchParams.get('source') || 'kg'
        const bangid = urlObj.searchParams.get('bangid')
        const page = parseInt(urlObj.searchParams.get('page') || '1')
        if (!bangid) {
          res.writeHead(400); res.end('Missing bangid'); return
        }
        try {
          if (!musicSdk[source] || !musicSdk[source].leaderboard) {
            throw new Error(`Source ${source} does not support leaderboard`)
          }
          const result = await musicSdk[source].leaderboard.getList(bangid, page)
          if (result && result.list) {
            result.list = result.list.map(normalizeSongInfo)
          }
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(result))
        } catch (err: any) {
          console.error(`[排行榜] 获取排行榜歌曲失败:`, err)
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: err.message || '获取排行榜歌曲失败' }))
        }
        return
      }

      // [新增] 评论 API
      if (pathname === '/api/music/comment' && req.method === 'POST') {
        void readBody(req).then(async body => {
          try {
            let { songInfo, type, page, limit, replyId, cursor } = JSON.parse(body)
            songInfo = normalizeSongInfo(songInfo)
            if (!songInfo || !songInfo.source) {
              console.warn('[评论服务] 无效的请求参数:', body)
              throw new Error('Invalid songInfo')
            }
            const source = songInfo.source
            console.log(`[评论服务] 请求评论: ${source} - ${songInfo.name} - ${type} - 第 ${page} 页`)

            if (!musicSdk[source] || !musicSdk[source].comment) {
              console.warn(`[评论服务] 音源 ${source} 不支持评论功能`)
              throw new Error(`Source ${source} not supported for comments`)
            }

            const method = type === 'reply' ? 'getReplyComment' : (type === 'hot' ? 'getHotComment' : 'getComment')
            console.log(`[评论服务] 歌曲: ${songInfo.name}, ID: ${songInfo.songmid}, 音源: ${source}`)

            if (!musicSdk[source].comment[method]) {
              console.warn(`[评论服务] 方法 ${method} 不被音源 ${source} 支持`)
              throw new Error(`Method ${method} not supported for source ${source}`)
            }

            const result = type === 'reply'
              ? await musicSdk[source].comment.getReplyComment(songInfo, replyId, page, limit, cursor)
              : await musicSdk[source].comment[method](songInfo, page, limit)
            console.log(`[评论服务] 获取成功: ${source} - 共找到 ${result.comments?.length} 条评论`)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({
              ...result,
              replySupported: Boolean(musicSdk[source].comment.getReplyComment),
            }))
          } catch (err: any) {
            console.error('[评论服务] 获取评论发生异常:', err.message)
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: err.message, code: 500 }))
          }
        })
        return
      }

      // [新增] dislike 规则 API
      // 与 Subsonic 评分联动共用同一份 lx-music 原生规则，保证各端一致：
      //   GET  /api/music/dislike        返回已解析的规则集（歌曲 / 歌手 / 专辑）
      //   POST /api/music/dislike/add     body: { type, name?, singer?, source?, albumId? }
      //   POST /api/music/dislike/remove  body: 同上
      if (pathname === '/api/data/rating-sync' && (req.method === 'GET' || req.method === 'POST')) {
        res.setHeader('Content-Type','application/json'); res.setHeader('Cache-Control','no-store')
        if (req.headers['x-frontend-auth'] !== global.lx.config['admin.password']) {res.writeHead(401);res.end(JSON.stringify({error:'Unauthorized'}));return}
        try {
          const user = new URL(req.url || '/', 'http://localhost').searchParams.get('user') || ''
          if (user !== '_open' && !global.lx.config.users.some(u=>u.name===user)) throw Error('用户不存在')
          const result = req.method === 'POST' ? await retryRatingTasks(user) : {pending:readRatingTasks(user),version:ratingVersion(user)}
          res.end(JSON.stringify(result))
        } catch(e:any){res.writeHead(400);res.end(JSON.stringify({error:e.message}))}
        return
      }

      if (pathname === '/api/music/rating-preferences' && (req.method === 'GET' || req.method === 'POST')) {
        const user = verifyUserAuth(req)
        res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store')
        if (!user) { res.writeHead(401); res.end(JSON.stringify({ error: '请先登录本地账号' })); return }
        try {
          const preference = req.method === 'GET' ? readRatingPreferences(user) : saveRatingPreferences(user, JSON.parse(await readBody(req)).dislikeAutoRating)
          res.end(JSON.stringify(preference))
        } catch (e: any) { res.writeHead(400); res.end(JSON.stringify({ error: e.message })) }
        return
      }

      if (pathname === '/api/music/subsonic-preferences' && (req.method === 'GET' || req.method === 'POST')) {
        const user = verifyUserAuth(req)
        res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store')
        if (!user) { res.writeHead(401); res.end(JSON.stringify({ error: '请先登录本地账号' })); return }
        const permissionEnabled = global.lx.config['subsonic.addToDefaultList'] !== false
        if (req.method === 'POST' && !permissionEnabled) {
          res.writeHead(403)
          res.end(JSON.stringify({ error: '管理员未开启播放加入列表权限' }))
          return
        }
        try {
          const preference = req.method === 'GET'
            ? readSubsonicPreferences(user)
            : saveSubsonicPreferences(user, JSON.parse(await readBody(req)).addToDefaultList)
          res.end(JSON.stringify({ ...preference, permissionEnabled }))
        } catch (e: any) { res.writeHead(400); res.end(JSON.stringify({ error: e.message })) }
        return
      }

      if (pathname === '/api/music/ratings' && (req.method === 'GET' || req.method === 'POST')) {
        const user = verifyUserAuth(req)
        if (!user) { res.writeHead(401); res.end(JSON.stringify({ error: '请先登录本地账号' })); return }
        try {
          res.setHeader('Content-Type', 'application/json')
          res.setHeader('Cache-Control', 'no-store')
          if (req.method === 'GET') {
            const meta = readRatings(user)
            for (const id of Object.keys(meta.ratings)) { if (id.startsWith('local_') && await resolveStoredRatingId(user, id) !== id) { delete meta.ratings[id]; if (meta.ratingOrigins) delete meta.ratingOrigins[id] } }
            const songs = listRatingItems(user).filter(item => Object.hasOwn(meta.ratings, item.id))
            res.end(JSON.stringify({ version: ratingVersion(user), pending: readRatingTasks(user), ratings: meta.ratings, origins: meta.ratingOrigins || {}, songs })); return
          }
          const body = JSON.parse(await readBody(req))
          if (body.operation === 'version') { res.end(JSON.stringify({ version: ratingVersion(user) })); return }
          if (body.operation === 'retryFailed') { res.end(JSON.stringify(await retryRatingTasks(user))); return }
          if (body.operation === 'exportBackup') { res.end(JSON.stringify(exportRatingBackup(user))); return }
          if (body.operation === 'resolve') {
            if (!Array.isArray(body.songs) || body.songs.length > 100) throw new Error('Too many songs')
            const meta = readRatings(user)
            const entries = await Promise.all(body.songs.map(async (song: any) => {
              try { const identity = await ratingIdentityDetails(user, song, body.includeDetails === true); return { ...identity, rating: meta.ratings[identity.id] || 0 } }
              catch (e: any) { return { id: null, rating: 0, error: e.message } }
            }))
            res.end(JSON.stringify({ entries, version: ratingVersion(user) })); return
          }
          const rating = body.rating
          if (!Number.isInteger(rating) || rating < 0 || rating > 5) throw new Error('评分必须为0至5的整数')
          const requestedId = await resolveRatingId(user, body.song)
          const saved = await writeRating(user, requestedId, rating, 'web', body.song)
          const id = saved.id
          let linkWarning
          try { await require('./integrations/subsonic').subsonicHandler.applyRatingLink(user, id, rating, body.song) }
          catch { linkWarning = '评分已保存，但不喜欢联动失败，可重试或手动补齐' }
          invalidateSubsonicPlaylistCache()
          res.end(JSON.stringify({ id, rating, warning: linkWarning || saved.snapshotWarning }))
        } catch (err: any) { res.writeHead(400); res.end(JSON.stringify({ error: err.message })) }
        return
      }

      if (pathname === '/api/music/dislike' && req.method === 'GET') {
        const verified = verifyUserAuth(req)
        if (!verified) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
          return
        }
        void getUserSpace(verified).dislikeManage.getDislikeRules().then(rules => {
          const dm = getUserSpace(verified).dislikeManage
          const rulesString = dm.dislikeDataManage.getDislikeRulesString()
          const data: any = serializeDislikeRules(rulesString, verified)
          data.dislikeList = dm.dislikeDataManage.dislikeRules.dislikeList || []
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify({ success: true, data, options: dislikeMatchOptions() }))
        }).catch((err: any) => {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: err.message }))
        })
        return
      }

      if ((pathname === '/api/music/dislike/add' || pathname === '/api/music/dislike/remove') && req.method === 'POST') {
        void readBody(req).then(async body => {
          const verified = verifyUserAuth(req)
          if (!verified) {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: 'Unauthorized' }))
            return
          }
          try {
            const isAdd = pathname === '/api/music/dislike/add'
            let payload = JSON.parse(body || '{}')
            const type = String(payload.type || 'song')
            if (type === 'song' && (payload.isLocal || payload._localFilename)) {
              const effectiveId = await resolveRatingId(verified, payload)
              const local = require('./music/subsonicLocal')
              const tracks = await local.getLocalTracks(verified, false, payload._localLocation)
              const track = tracks.find((item: any) => local.localRatingId(item) === effectiveId)
              payload = { ...payload, id: effectiveId, source: effectiveId.startsWith('local_') ? 'local' : effectiveId.split('_')[0], name: track?.title || payload.name, singer: track?.artist || payload.singer }
            }
            const name = String(payload.name || '')
            const singer = String(payload.singer || '')
            const source = String(payload.source || '')
            const id = String(payload.id || '')
            const albumId = String(payload.albumId || '')
            const pic = String(payload.pic || '')
            const interval = String(payload.interval || '')
            const meta = payload.meta || {}

            const dm = getUserSpace(verified).dislikeManage

            let removeKeys: Set<string> = new Set()
            if (type === 'album') {
              const albumName = String(payload.albumName || '')
              if (!albumName) {
                res.writeHead(400, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: false, message: 'Missing albumName' }))
                return
              }
              const singers = splitSingers(singer)
              if (isAdd) await dm.dislikeDataManage.addDislikeAlbums(singers.map(s => ({ albumName, singer: s, source, provenance: { channel: 'web', at: Date.now() } })))
              else for (const s of singers) {
                removeKeys.add(encodeAlbumRule(normalizeText(albumName), s))
                removeKeys.add(normalizeText(encodeAlbumRule(albumName, s)))
              }
            } else if (type === 'singer') {
              if (!singer) {
                res.writeHead(400, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: false, message: 'Missing singer' }))
                return
              }
              if (isAdd) await dm.dislikeDataManage.addDislikeInfo([{ name: '', singer, source, dislikeRule: '', provenance: { channel: 'web', at: Date.now() } }])
              else removeKeys.add(`@${normalizeText(singer)}`)
            } else {
              if (!name) {
                res.writeHead(400, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: false, message: 'Missing name' }))
                return
              }
              if (isAdd) {
                const { type, ...songData } = payload
                songData.dislikeRule = ''
                songData.provenance = { channel: 'web', at: Date.now() }
                songData.reasons = [songData.provenance]
                await dm.dislikeDataManage.addDislikeInfo([songData])
              } else {
                if (singer) {
                  removeKeys.add(`${name}@${singer}`.toLowerCase())
                  removeKeys.add(`${normalizeText(name)}@${normalizeText(singer)}`.toLowerCase())
                }
                removeKeys.add(name.toLowerCase())
                removeKeys.add(normalizeText(name).toLowerCase())
              }
            }

            let ratingWarning: string | undefined
            let ratingResult: string | undefined
            const dislikeAutoRating = readRatingPreferences(verified).dislikeAutoRating
            if (type === 'song' && dislikeAutoRating && id && source) {
              try {
                const subId = await resolveRatingId(verified, payload)
                const hadRating = readRatings(verified).ratings[subId] > 0
                const { syncDislikeToRating } = require('./integrations/subsonic')
                await syncDislikeToRating(verified, subId, isAdd ? 1 : 0, payload)
                ratingResult = !isAdd ? 'unchanged' : hadRating ? 'existing' : 'supplemented'
              } catch (e) {
                console.error('[黑名单 API] 评分回写失败:', e)
                ratingWarning = '不喜欢操作已保存，但补分或评分快照未完成，可重试或在后台补分'
                ratingResult = 'failed'
              }
            }

            if (!isAdd && removeKeys.size > 0) {
              for (const rule of removeKeys) await dm.dislikeDataManage.removeDislikeInfo(rule, source || undefined)
            }

            await dm.createSnapshot()
            invalidateDislikeCache(verified)
            const rules = await dm.getDislikeRules()
            const finalRulesString = dm.dislikeDataManage.getDislikeRulesString()
            const data: any = serializeDislikeRules(finalRulesString, verified)
            data.dislikeList = dm.dislikeDataManage.dislikeRules.dislikeList || []
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
            res.end(JSON.stringify({ success: true, data, options: dislikeMatchOptions(), warning: ratingWarning, ratingResult }))
          } catch (err: any) {
            console.error('[黑名单 API] 处理异常:', err?.message)
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: err.message }))
          }
        })
        return
      }

      // [新增] 封面 API (备用)

      // [新增] 自定义源管理 API
      // 注：此处不再进行全局强制鉴权，鉴权逻辑已下放到 customSourceHandlers 中，
      // 以便根据请求体中的 username 字段判断是否需要校验管理员密码。

      // [新增] 管理员身份验证接口
      if (pathname === '/api/admin/verify' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth === global.lx.config['admin.password']) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true }))
        } else {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: '管理员密码验证失败' }))
        }
        return
      }

      if (pathname === '/api/custom-source/validate' && req.method === 'POST') {
        return customSourceHandlers.handleValidate(req, res)
      }

      // 所有自定义源修改接口通用鉴权 (如果是公开访问限制模式，则必须登录)
      if (pathname.startsWith('/api/custom-source/') && req.method === 'POST' && pathname !== '/api/custom-source/validate') {
        if (global.lx.config['user.enablePublicRestriction']) {
          const auth = req.headers['x-frontend-auth']
          const isAdmin = auth === global.lx.config['admin.password']
          const user = verifyUserAuth(req)
          if (!isAdmin && !user) {
            res.writeHead(403, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, error: '当前系统已开启访问限制，管理操作请登录后重试。' }))
            return
          }
        }
      }

      if (pathname === '/api/custom-source/import' && req.method === 'POST') {
        return customSourceHandlers.handleImport(req, res)
      }
      if (pathname === '/api/custom-source/upload' && req.method === 'POST') {
        return customSourceHandlers.handleUpload(req, res)
      }
      if (pathname === '/api/custom-source/update' && req.method === 'POST') {
        return customSourceHandlers.handleUpdate(req, res)
      }
      if (pathname === '/api/custom-source/check-updates' && req.method === 'POST') {
        return customSourceHandlers.handleCheckUpdates(req, res)
      }
      if (pathname === '/api/custom-source/list' && req.method === 'GET') {
        const username = urlObj.searchParams.get('username') || 'default'

        // 鉴权逻辑：如果开启了页面公开访问限制
        if (global.lx.config['user.enablePublicRestriction']) {
          const auth = req.headers['x-frontend-auth']
          const isAdmin = auth === global.lx.config['admin.password']
          const user = verifyUserAuth(req)
          if (!isAdmin && !user) {
            res.writeHead(403, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, error: '当前系统已开启公开访问限制，请登录后重试。' }))
            return
          }
        }

        return customSourceHandlers.handleList(req, res, username)
      }
      if (pathname === '/api/custom-source/toggle' && req.method === 'POST') {
        return customSourceHandlers.handleToggle(req, res)
      }
      if (pathname === '/api/custom-source/delete' && req.method === 'POST') {
        return customSourceHandlers.handleDelete(req, res)
      }

      if (pathname === '/api/custom-source/reorder' && req.method === 'POST') {
        return customSourceHandlers.handleReorder(req, res)
      }
      if (pathname === '/api/custom-source/update-platforms' && req.method === 'POST') {
        return customSourceHandlers.handleUpdatePlatforms(req, res)
      }

      // VueFinder: scoped storage roots, header auth and media sessions.
      if (pathname === '/api/files' || pathname.startsWith('/api/files/')) {
        const fmAction = pathname.slice('/api/files'.length).replace(/^\//, '')
        const isWriteAction = req.method === 'POST' && ['rename', 'delete', 'move', 'copy', 'upload', 'save', 'unarchive', 'create-file', 'create-folder'].includes(fmAction)
        let responseText = ''
        const requestBodyChunks: Buffer[] = []
        let requestBodyBytes = 0
        if (isWriteAction) {
          const origEnd = res.end.bind(res)
          res.end = ((chunk?: any, encoding?: any, cb?: any) => {
            if (typeof chunk === 'string') responseText += chunk
            else if (Buffer.isBuffer(chunk)) responseText += chunk.toString('utf8')
            return origEnd(chunk, encoding, cb)
          }) as any
          if (fmAction !== 'upload') {
            const origAsyncIter = req[Symbol.asyncIterator].bind(req)
            ;(req as any)[Symbol.asyncIterator] = async function* () {
              for await (const chunk of origAsyncIter()) {
                const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
                if (requestBodyBytes < 512 * 1024) {
                  requestBodyChunks.push(buf)
                  requestBodyBytes += buf.length
                }
                yield chunk
              }
            }
          }
        }
        const fmRoots = {
          root: path.resolve(process.cwd()),
          data: path.resolve(global.lx.dataPath),
        }
        await handleFileManager(req, res, fmRoots, global.lx.config['admin.password'])
        if (isWriteAction && res.statusCode >= 200 && res.statusCode < 300) {
          setImmediate(() => {
            try {
              const virtualPaths = new Set<string>()
              const collectPath = (val: unknown) => {
                if (typeof val === 'string' && /^(?:root|data):\/\//i.test(val)) {
                  virtualPaths.add(val)
                }
              }
              collectPath(urlObj.searchParams.get('path'))
              collectPath(urlObj.searchParams.get('destination'))
              const parsedRes = responseText ? (() => { try { return JSON.parse(responseText) } catch { return null } })() : null
              collectPath(parsedRes?.dirname)
              if (Array.isArray(parsedRes?.deleted)) {
                for (const d of parsedRes.deleted) collectPath(d?.path)
              }
              if (requestBodyChunks.length > 0) {
                const rawReqText = Buffer.concat(requestBodyChunks).toString('utf8')
                let parsedReq: any = null
                try { parsedReq = JSON.parse(rawReqText) } catch {
                  const pathMatch = /"path"\s*:\s*"((?:root|data):\/\/[^"]+)"/i.exec(rawReqText)
                  if (pathMatch) collectPath(pathMatch[1])
                }
                if (parsedReq && typeof parsedReq === 'object') {
                  collectPath(parsedReq.path)
                  collectPath(parsedReq.destination)
                  collectPath(parsedReq.item)
                  if (Array.isArray(parsedReq.sources)) {
                    for (const s of parsedReq.sources) collectPath(s)
                  }
                  if (Array.isArray(parsedReq.items)) {
                    for (const it of parsedReq.items) {
                      collectPath(typeof it === 'string' ? it : it?.path)
                    }
                  }
                }
              }
              if (virtualPaths.size === 0) return

              const resolveVirtualToAbs = (vp: string): string | null => {
                const m = /^(root|data):\/\/(.*)$/i.exec(vp)
                if (!m) return null
                const base = m[1].toLowerCase() === 'data' ? fmRoots.data : fmRoots.root
                const rel = m[2].replace(/^\/+/, '')
                return path.resolve(base, rel)
              }
              const pathsOverlap = (a: string, b: string): boolean => {
                const normA = path.resolve(a)
                const normB = path.resolve(b)
                const relAB = path.relative(normA, normB)
                const relBA = path.relative(normB, normA)
                const bInsideA = !relAB || (!relAB.startsWith('..') && !path.isAbsolute(relAB))
                const aInsideB = !relBA || (!relBA.startsWith('..') && !path.isAbsolute(relBA))
                return bInsideA || aInsideB
              }

              const allUsers = new Set<string>(['_open'])
              for (const u of (global.lx?.config?.users || [])) {
                if (u?.name) allUsers.add(u.name)
              }

              const cacheFoldersByUser = new Map<string, Set<'cache' | 'music'>>()
              const customUsersToSync = new Set<string>()
              const addCacheFolder = (u: string, folder: 'cache' | 'music') => {
                let set = cacheFoldersByUser.get(u)
                if (!set) {
                  set = new Set()
                  cacheFoldersByUser.set(u, set)
                }
                set.add(folder)
              }

              for (const vp of virtualPaths) {
                const match = /^(?:root|data):\/\/(cache|music)(?:\/([^/]+))?/i.exec(vp)
                const isStorageRoot = /^(?:root|data):\/\/?$/i.test(vp)
                if (match || isStorageRoot) {
                  const folders: Array<'cache' | 'music'> = match
                    ? [match[1].toLowerCase() as 'cache' | 'music']
                    : ['cache', 'music']
                  const userSeg = match?.[2]
                  if (userSeg) {
                    if (userSeg === '_open' || userSeg === 'default') {
                      for (const f of folders) addCacheFolder('_open', f)
                    } else {
                      const matchedUser = (global.lx?.config?.users || []).find(
                        (u: any) => u?.name === userSeg || getUserDirname(u?.name) === userSeg
                      )
                      const targetUser = matchedUser?.name || userSeg
                      for (const f of folders) addCacheFolder(targetUser, f)
                    }
                  } else {
                    for (const u of allUsers) {
                      for (const f of folders) addCacheFolder(u, f)
                    }
                  }
                }

                const absPath = resolveVirtualToAbs(vp)
                if (absPath) {
                  for (const u of allUsers) {
                    const cacheDir = fileCache.getCacheDir(u, false, undefined, false)
                    const musicDir = fileCache.getCacheDir(u, true, undefined, false)
                    if (cacheDir && pathsOverlap(absPath, cacheDir)) addCacheFolder(u, 'cache')
                    if (musicDir && pathsOverlap(absPath, musicDir)) addCacheFolder(u, 'music')
                    const customDir = customMusicManager.getCustomMusicDir(u)
                    if (customDir && pathsOverlap(absPath, customDir)) customUsersToSync.add(u)
                  }
                }
              }

              const invalidatedUsers = new Set<string>()
              for (const [u, folders] of cacheFoldersByUser.entries()) {
                void fileCache.syncCacheIndex(u, Array.from(folders)).catch(() => {})
                invalidatedUsers.add(u)
              }
              for (const u of customUsersToSync) {
                void customMusicManager.syncCustomIndex(u).catch(() => {})
                invalidatedUsers.add(u)
              }
              for (const u of invalidatedUsers) {
                invalidateLocalCatalog(u)
              }
            } catch { /* ignore post-write sync error */ }
          })
        }
        return
      }

      // Configuration API
      if (pathname === '/api/config') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        if (req.method === 'GET') {
          const subsonicFfmpegStatus = await getFfmpegStatus()
          const config = {
            serverName: global.lx.config.serverName,
            'debug.enabled': global.lx.config['debug.enabled'] || false,
            maxSnapshotNum: global.lx.config.maxSnapshotNum,
            'list.addMusicLocationType': global.lx.config['list.addMusicLocationType'],
            'proxy.enabled': global.lx.config['proxy.enabled'],
            'proxy.header': global.lx.config['proxy.header'],
            'user.enablePath': global.lx.config['user.enablePath'],
            'user.enableRoot': global.lx.config['user.enableRoot'],
            'user.enablePublicRestriction': global.lx.config['user.enablePublicRestriction'],
            'user.enablePublicNonAdminLocalMusic': global.lx.config['user.enablePublicNonAdminLocalMusic'],
            'user.enablePublicNonAdminBrowserDownload': global.lx.config['user.enablePublicNonAdminBrowserDownload'] ?? true,
            'user.enablePublicNonAdminServerCache': global.lx.config['user.enablePublicNonAdminServerCache'] ?? false,
            'user.enablePublicFavorites': global.lx.config['user.enablePublicFavorites'],
            'user.enablePublicNonAdminAccess': global.lx.config['user.enablePublicNonAdminAccess'],
            'user.enableCustomMusicDir': global.lx.config['user.enableCustomMusicDir'] ?? false,
            'user.enableLoginCacheRestriction': global.lx.config['user.enableLoginCacheRestriction'],
            'user.enableCacheSizeLimit': global.lx.config['user.enableCacheSizeLimit'],
            'user.cacheSizeLimit': global.lx.config['user.cacheSizeLimit'],
            'cache.maxAgeDays': typeof global.lx.config['cache.maxAgeDays'] !== 'undefined' ? global.lx.config['cache.maxAgeDays'] : 14,
            'cache.unplayedMaxAgeDays': typeof global.lx.config['cache.unplayedMaxAgeDays'] !== 'undefined' ? global.lx.config['cache.unplayedMaxAgeDays'] : 7,
            'cache.namingPattern': global.lx.config['cache.namingPattern'] || 'simple',
            'cache.customNamingTemplate': global.lx.config['cache.customNamingTemplate'] ?? '',
            'cache.downloadDirTemplate': global.lx.config['cache.downloadDirTemplate'] ?? '',
            'cache.platformTemplates': global.lx.config['cache.platformTemplates'] ?? {},
            'admin.password': global.lx.config['admin.password'],
            'player.name': global.lx.config['player.name'] || 'LX Music Web',
            'player.enableAuth': global.lx.config['player.enableAuth'] || false,
            'player.password': global.lx.config['player.password'] || '',
            'webdav.enable': global.lx.config['webdav.enable'] ?? false,
            'webdav.url': global.lx.config['webdav.url'] || '',
            'webdav.username': global.lx.config['webdav.username'] || '',
            'webdav.password': global.lx.config['webdav.password'] || '',
            'webdav.syncPath': global.lx.config['webdav.syncPath'] || '/lx-sync',
            'webdav.backupPath': global.lx.config['webdav.backupPath'] || '/lx-sync-backups',
            'webdav.retentionCount': global.lx.config['webdav.retentionCount'] ?? 5,
            'webdav.retentionDays': global.lx.config['webdav.retentionDays'] ?? 0,
            'sync.interval': global.lx.config['sync.interval'] || 60,
            'sync.backupInterval': global.lx.config['sync.backupInterval'] || 24,
            'webdav.excludeCache': global.lx.config['webdav.excludeCache'] ?? false,
            'webdav.excludeMusic': global.lx.config['webdav.excludeMusic'] ?? false,
            'backup.webdav.types': getBackupTypes('webdav', global.lx.config as any),
            'backup.openlist.types': getBackupTypes('openlist', global.lx.config as any),
            'backup.webdav.mirrorDeletes': global.lx.config['backup.webdav.mirrorDeletes'] === true,
            'backup.webdav.restoreOnStartup': global.lx.config['backup.webdav.restoreOnStartup'] === true,
            backupTypeInfo: BACKUP_TYPE_INFO,
            'proxy.all.enabled': global.lx.config['proxy.all.enabled'] || false,
            'proxy.all.address': global.lx.config['proxy.all.address'] || '',
            'proxy.all.auto': global.lx.config['proxy.all.auto'] !== false,
            'proxy.cover.auto': global.lx.config['proxy.cover.auto'] !== false,
            // 三类细分代理：enabled 为 undefined 表示「沿用上面的统一开关」
            'proxy.music.enabled': global.lx.config['proxy.music.enabled'],
            'proxy.music.address': global.lx.config['proxy.music.address'] || '',
            'proxy.customSource.enabled': global.lx.config['proxy.customSource.enabled'],
            'proxy.customSource.address': global.lx.config['proxy.customSource.address'] || '',
            'proxy.app.enabled': global.lx.config['proxy.app.enabled'],
            'proxy.app.address': global.lx.config['proxy.app.address'] || '',
            'admin.path': global.lx.config['admin.path'] ?? '/music',
            'player.path': global.lx.config['player.path'] ?? '/',
            'subsonic.enable': global.lx.config['subsonic.enable'] ?? true,
            'subsonic.path': global.lx.config['subsonic.path'] ?? '/rest',
            'subsonic.radioSource': global.lx.config['subsonic.radioSource'] ?? 'shared',
            'subsonic.publicBaseUrl': global.lx.config['subsonic.publicBaseUrl'] ?? '',
            'subsonic.standalone': global.lx.config['subsonic.standalone'] ?? false,
            'subsonic.port': global.lx.config['subsonic.port'] ?? 0,
            'subsonic.enableDebug': global.lx.config['subsonic.enableDebug'] ?? false,
            'subsonic.onlineSearch': global.lx.config['subsonic.onlineSearch'] ?? true,
            'subsonic.onlineSearchMode': global.lx.config['subsonic.onlineSearchMode'] ?? 'fallback',
            'subsonic.onlineSearchSources': global.lx.config['subsonic.onlineSearchSources'] ?? 'wy,tx,kw,kg,mg',
            'subsonic.localPlaylist': global.lx.config['subsonic.localPlaylist'] ?? true,
            'subsonic.customPlaylist': global.lx.config['subsonic.customPlaylist'] ?? true,
            'subsonic.cachePlaylist': global.lx.config['subsonic.cachePlaylist'] ?? false,
            'subsonic.publicLeaderboards': global.lx.config['subsonic.publicLeaderboards'] ?? false,
            'subsonic.leaderboardSource': global.lx.config['subsonic.leaderboardSource'] ?? 'tx',
            'subsonic.sharedListMode': global.lx.config['subsonic.sharedListMode'] ?? 'leaderboard',
            'subsonic.sharedListSort': global.lx.config['subsonic.sharedListSort'] ?? 'hot',
            'subsonic.dislikeRating': global.lx.config['subsonic.dislikeRating'] ?? 1,
            'subsonic.ratingPlaylists': global.lx.config['subsonic.ratingPlaylists'] ?? true,
            'subsonic.linkRatingToDislike': global.lx.config['subsonic.linkRatingToDislike'] ?? false,
            'subsonic.hideDisliked': global.lx.config['subsonic.hideDisliked'] ?? true,
            'subsonic.dislikeCrossSource': global.lx.config['subsonic.dislikeCrossSource'] ?? false,
            'subsonic.dislikeNoRecommend': global.lx.config['subsonic.dislikeNoRecommend'] ?? true,
            'subsonic.dislikeDuetMode': global.lx.config['subsonic.dislikeDuetMode'] ?? 'any',
            'subsonic.dislikeNormalizeName': global.lx.config['subsonic.dislikeNormalizeName'] ?? true,
            'subsonic.dislikeRequireSinger': global.lx.config['subsonic.dislikeRequireSinger'] ?? true,
            'subsonic.lyricTranslation': global.lx.config['subsonic.lyricTranslation'] ?? true,
            'subsonic.cacheOnPlay': global.lx.config['subsonic.cacheOnPlay'] ?? false,
            'subsonic.addToDefaultList': global.lx.config['subsonic.addToDefaultList'] ?? true,
            // 未显式配置时默认否：下载只投递给客户端，服务器不落盘、不占缓存、不触发备份。
            'subsonic.saveDownload': global.lx.config['subsonic.saveDownload'] ?? false,
            'subsonic.playCacheFirst': global.lx.config['subsonic.playCacheFirst'] ?? false,
            'subsonic.playCacheFirstUseOpenlist': global.lx.config['subsonic.playCacheFirstUseOpenlist'] ?? false,
            'subsonic.openlistDelivery': global.lx.config['subsonic.openlistDelivery'] || 'direct',
            'subsonic.quality.enabled': global.lx.config['subsonic.quality.enabled'] ?? true,
            'subsonic.quality.priority': global.lx.config['subsonic.quality.priority'] ?? 'flac,320k,128k',
            'subsonic.source.priority': global.lx.config['subsonic.source.priority'] ?? 'kw,tx,wy,mg,kg',
            'subsonic.source.crossPlatform': global.lx.config['subsonic.source.crossPlatform'] ?? true,
            'subsonic.source.autoSwitchCustom': global.lx.config['subsonic.source.autoSwitchCustom'] ?? true,
            'subsonic.transcode.enabled': global.lx.config['subsonic.transcode.enabled'] === true,
            'subsonic.transcode.format': global.lx.config['subsonic.transcode.format'] || 'mp3',
            'subsonic.transcode.maxConcurrent': global.lx.config['subsonic.transcode.maxConcurrent'] ?? 2,
            'singer.sourcePriority': (global.lx.config['singer.sourcePriority'] || ['tx', 'wy']).join(','),
            'artist.maxFetchPages': global.lx.config['artist.maxFetchPages'] ?? 20,
            'system.allowUnsafeVM': global.lx.config['system.allowUnsafeVM'] || false,
            'configBackup.enable': global.lx.config['configBackup.enable'] ?? true,
            'configBackup.retentionDays': global.lx.config['configBackup.retentionDays'] ?? 7,
            'configBackup.intervalHours': global.lx.config['configBackup.intervalHours'] ?? 24,
            'configBackup.scheduleTime': global.lx.config['configBackup.scheduleTime'] ?? '00:00',
            'configBackup.dir': global.lx.config['configBackup.dir'] ?? '',
            'snapshot.backupPath': global.lx.config['snapshot.backupPath'] ?? '',
            openlistRestoreVersion: 2,
            'openlist.playback.enable': global.lx.config['openlist.playback.enable'] === true,
            'openlist.enable': global.lx.config['openlist.enable'] ?? false,
            'openlist.endpoint': global.lx.config['openlist.endpoint'] || '',
            'openlist.username': global.lx.config['openlist.username'] || '',
            'openlist.password': global.lx.config['openlist.password'] || '',
            'openlist.token': global.lx.config['openlist.token'] || '',
            'openlist.root': global.lx.config['openlist.root'] || '/lx_music',
            'openlist.verifyInterval': global.lx.config['openlist.verifyInterval'] || 5,
            'openlist.syncInterval': global.lx.config['openlist.syncInterval'] || 60,
            'openlist.historyRetentionDays': global.lx.config['openlist.historyRetentionDays'] || 7,
            'openlist.userBackups': global.lx.config['openlist.userBackups'] || '[]',
            'openlist.includeNonAudio': global.lx.config['openlist.includeNonAudio'] === true,
            'openlist.onlyPlayed': global.lx.config['openlist.onlyPlayed'] === true,
            'openlist.onlyPlayedCompleted': global.lx.config['openlist.onlyPlayedCompleted'] === true,
            'openlist.externalUrl': global.lx.config['openlist.externalUrl'] || global.lx.config['openlist.endpoint'] || '',
            'openlist.signExpireHours': global.lx.config['openlist.signExpireHours'] ?? 6,
            'openlist.backupSystemConfig': global.lx.config['openlist.backupSystemConfig'] === true,
            subsonicPortConflict: global.lx.subsonicPortConflict || null,
            restoreMaintenance: global.lx.restoreMaintenance === true,
            configFilePath: global.lx.configPath || process.env.CONFIG_PATH || path.join(global.lx.dataPath, 'config.js'),
          }
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-cache, no-store, must-revalidate'
          })
          res.end(JSON.stringify({ ...config, subsonicFfmpegStatus }))
          return
        }

        if (req.method === 'POST') {
          void readBody(req).then(async (body) => {
            try {
              const newConfig = JSON.parse(body)
              for (const destination of ['webdav', 'openlist'] as const) {
                const key = `backup.${destination}.types` as const
                if (newConfig[key] !== undefined) {
                  try { newConfig[key] = normalizeBackupTypes(newConfig[key]) }
                  catch (e: any) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: e.message })); return }
                }
              }
              const isWebdavRelatedKey = (key: string) =>
                key.startsWith('webdav.') ||
                key.startsWith('backup.webdav.') ||
                key.startsWith('sync.') ||
                key === 'snapshot.backupPath'
              const webdavKeysSubmitted = Object.keys(newConfig).filter(k => newConfig[k] !== undefined && isWebdavRelatedKey(k))
              const prevWebdavSnapshot: Record<string, string> = {}
              for (const key of webdavKeysSubmitted) {
                prevWebdavSnapshot[key] = JSON.stringify((global.lx.config as any)[key])
              }
              if (newConfig['backup.webdav.types'] !== undefined) global.lx.config['backup.webdav.types'] = newConfig['backup.webdav.types']
              if (newConfig['backup.openlist.types'] !== undefined) global.lx.config['backup.openlist.types'] = newConfig['backup.openlist.types']
              if (newConfig['backup.webdav.mirrorDeletes'] !== undefined) global.lx.config['backup.webdav.mirrorDeletes'] = newConfig['backup.webdav.mirrorDeletes'] === true
              if (newConfig['backup.webdav.restoreOnStartup'] !== undefined) global.lx.config['backup.webdav.restoreOnStartup'] = newConfig['backup.webdav.restoreOnStartup'] === true
              if (newConfig.serverName !== undefined) global.lx.config.serverName = newConfig.serverName
              if (newConfig['debug.enabled'] !== undefined) global.lx.config['debug.enabled'] = newConfig['debug.enabled']
              if (newConfig.maxSnapshotNum !== undefined) global.lx.config.maxSnapshotNum = parseInt(newConfig.maxSnapshotNum)
              if (newConfig['list.addMusicLocationType'] !== undefined) global.lx.config['list.addMusicLocationType'] = newConfig['list.addMusicLocationType']
              if (newConfig['proxy.enabled'] !== undefined) global.lx.config['proxy.enabled'] = newConfig['proxy.enabled']
              if (newConfig['proxy.header'] !== undefined) global.lx.config['proxy.header'] = newConfig['proxy.header']
              if (newConfig['user.enablePath'] !== undefined) global.lx.config['user.enablePath'] = newConfig['user.enablePath']
              // 新增：处理 user.enableRoot
              if (newConfig['user.enableRoot'] !== undefined) global.lx.config['user.enableRoot'] = newConfig['user.enableRoot']
              if (newConfig['user.enablePublicRestriction'] !== undefined) global.lx.config['user.enablePublicRestriction'] = newConfig['user.enablePublicRestriction']
              if (newConfig['user.enablePublicNonAdminLocalMusic'] !== undefined) global.lx.config['user.enablePublicNonAdminLocalMusic'] = newConfig['user.enablePublicNonAdminLocalMusic']
              if (newConfig['user.enablePublicNonAdminBrowserDownload'] !== undefined) global.lx.config['user.enablePublicNonAdminBrowserDownload'] = newConfig['user.enablePublicNonAdminBrowserDownload']
              if (newConfig['user.enablePublicNonAdminServerCache'] !== undefined) global.lx.config['user.enablePublicNonAdminServerCache'] = newConfig['user.enablePublicNonAdminServerCache']
              if (newConfig['user.enablePublicFavorites'] !== undefined) global.lx.config['user.enablePublicFavorites'] = newConfig['user.enablePublicFavorites']
              if (newConfig['user.enablePublicNonAdminAccess'] !== undefined) global.lx.config['user.enablePublicNonAdminAccess'] = newConfig['user.enablePublicNonAdminAccess']
              if (newConfig['user.enableCustomMusicDir'] !== undefined) global.lx.config['user.enableCustomMusicDir'] = newConfig['user.enableCustomMusicDir']
              if (newConfig['user.enableLoginCacheRestriction'] !== undefined) global.lx.config['user.enableLoginCacheRestriction'] = newConfig['user.enableLoginCacheRestriction']
              if (newConfig['user.enableCacheSizeLimit'] !== undefined) global.lx.config['user.enableCacheSizeLimit'] = newConfig['user.enableCacheSizeLimit']
              if (newConfig['user.cacheSizeLimit'] !== undefined) global.lx.config['user.cacheSizeLimit'] = parseInt(newConfig['user.cacheSizeLimit']) || 2000
              if (newConfig['cache.maxAgeDays'] !== undefined) global.lx.config['cache.maxAgeDays'] = Math.max(0, parseInt(newConfig['cache.maxAgeDays']) || 0)
              if (newConfig['cache.unplayedMaxAgeDays'] !== undefined) global.lx.config['cache.unplayedMaxAgeDays'] = Math.max(0, parseInt(newConfig['cache.unplayedMaxAgeDays']) || 0)
              let cacheNamingConfigChanged = false
              if (newConfig['cache.namingPattern'] !== undefined) {
                global.lx.config['cache.namingPattern'] = fileCache.setNamingPattern(newConfig['cache.namingPattern'])
                cacheNamingConfigChanged = true
              }
              if (newConfig['cache.customNamingTemplate'] !== undefined) {
                const rawCustomTpl = String(newConfig['cache.customNamingTemplate'] ?? '')
                const effectivePattern = newConfig['cache.namingPattern'] !== undefined
                  ? global.lx.config['cache.namingPattern']
                  : global.lx.config['cache.namingPattern']
                if (rawCustomTpl.trim() !== '' || effectivePattern === fileCache.CACHE_NAMING_PATTERNS.CUSTOM) {
                  const validation = fileCache.validateNamingTemplate(rawCustomTpl)
                  if (!validation.valid) {
                    res.writeHead(400, { 'Content-Type': 'application/json' })
                    res.end(JSON.stringify({ success: false, error: validation.error || '自定义文件名模板无效' }))
                    return
                  }
                }
                global.lx.config['cache.customNamingTemplate'] = fileCache.normalizeCustomNamingTemplate(rawCustomTpl)
                cacheNamingConfigChanged = true
              }
              if (newConfig['cache.downloadDirTemplate'] !== undefined) {
                const rawDirTpl = String(newConfig['cache.downloadDirTemplate'] ?? '')
                const validation = fileCache.validateDirTemplate(rawDirTpl)
                if (!validation.valid) {
                  res.writeHead(400, { 'Content-Type': 'application/json' })
                  res.end(JSON.stringify({ success: false, error: validation.error || '保存路径模板无效' }))
                  return
                }
                global.lx.config['cache.downloadDirTemplate'] = fileCache.normalizeDownloadDirTemplate(rawDirTpl)
                cacheNamingConfigChanged = true
              }
              if (newConfig['cache.platformTemplates'] !== undefined) {
                let rawPlat = newConfig['cache.platformTemplates']
                if (typeof rawPlat === 'string') {
                  try { rawPlat = JSON.parse(rawPlat) } catch { rawPlat = {} }
                }
                const allowedPlatforms = new Set(['tx', 'wy', 'kg', 'kw', 'mg', 'bd', 'qishui', 'local'])
                const cleanedPlat: Record<string, any> = {}
                if (rawPlat && typeof rawPlat === 'object') {
                  for (const [k, v] of Object.entries(rawPlat as Record<string, any>)) {
                    const key = String(k || '').trim().toLowerCase()
                    if (!allowedPlatforms.has(key) || !v || typeof v !== 'object') continue
                    const enabled = Boolean(v.enabled)
                    const entry: Record<string, any> = { enabled }
                    if (v.namingPattern !== undefined) entry.namingPattern = fileCache.normalizeNamingPattern(v.namingPattern)
                    if (v.customNamingTemplate !== undefined) {
                      const rawC = String(v.customNamingTemplate ?? '')
                      if (enabled && entry.namingPattern === fileCache.CACHE_NAMING_PATTERNS.CUSTOM) {
                        const cv = fileCache.validateNamingTemplate(rawC)
                        if (!cv.valid) {
                          res.writeHead(400, { 'Content-Type': 'application/json' })
                          res.end(JSON.stringify({ success: false, error: `平台 ${key} 命名模板无效: ${cv.error}` }))
                          return
                        }
                      }
                      entry.customNamingTemplate = fileCache.normalizeCustomNamingTemplate(rawC)
                    }
                    if (v.downloadDirTemplate !== undefined) {
                      const rawD = String(v.downloadDirTemplate ?? '')
                      if (enabled && rawD.trim()) {
                        const dv = fileCache.validateDirTemplate(rawD)
                        if (!dv.valid) {
                          res.writeHead(400, { 'Content-Type': 'application/json' })
                          res.end(JSON.stringify({ success: false, error: `平台 ${key} 目录模板无效: ${dv.error}` }))
                          return
                        }
                      }
                      entry.downloadDirTemplate = fileCache.normalizeDownloadDirTemplate(rawD)
                    }
                    cleanedPlat[key] = entry
                  }
                }
                global.lx.config['cache.platformTemplates'] = cleanedPlat
                cacheNamingConfigChanged = true
              }
              if (cacheNamingConfigChanged) {
                fileCache.invalidateUserCacheLocations()
              }
              if (newConfig['system.allowUnsafeVM'] !== undefined) global.lx.config['system.allowUnsafeVM'] = newConfig['system.allowUnsafeVM']

              let warning = ''

              // 校验：至少开启一种模式
              if (!global.lx.config['user.enablePath'] && !global.lx.config['user.enableRoot']) {
                // 如果都关闭了，强制开启根路径（或者报错，这里建议强制开启并警告）
                global.lx.config['user.enableRoot'] = true
                warning = '必须至少开启一种连接方式，已自动开启“根路径”模式。'
              }

              // 校验：如果开启了根路径，检查密码重复
              if (global.lx.config['user.enableRoot']) {
                const passwords = global.lx.config.users.map(u => u.password)
                if (new Set(passwords).size !== passwords.length) {
                  warning = warning ? warning + '\n' : ''
                  warning += '检测到重复密码！开启“根路径”模式要求所有用户密码唯一，否则可能导致连接错误。'
                }
              }
              if (newConfig['admin.password'] !== undefined) global.lx.config['admin.password'] = newConfig['admin.password']

              // Web播放器配置
              if (newConfig['player.name'] !== undefined) global.lx.config['player.name'] = newConfig['player.name']
              if (newConfig['player.enableAuth'] !== undefined) global.lx.config['player.enableAuth'] = newConfig['player.enableAuth']
              if (newConfig['player.password'] !== undefined) global.lx.config['player.password'] = newConfig['player.password']

              // WebDAV 配置
              if (newConfig['webdav.enable'] !== undefined) global.lx.config['webdav.enable'] = newConfig['webdav.enable']
              if (newConfig['webdav.url'] !== undefined) global.lx.config['webdav.url'] = newConfig['webdav.url']
              if (newConfig['webdav.username'] !== undefined) global.lx.config['webdav.username'] = newConfig['webdav.username']
              if (newConfig['webdav.password'] !== undefined) global.lx.config['webdav.password'] = newConfig['webdav.password']
              if (newConfig['webdav.syncPath'] !== undefined) global.lx.config['webdav.syncPath'] = newConfig['webdav.syncPath']
              if (newConfig['webdav.backupPath'] !== undefined) global.lx.config['webdav.backupPath'] = newConfig['webdav.backupPath']
              if (newConfig['webdav.retentionCount'] !== undefined) global.lx.config['webdav.retentionCount'] = Math.max(1, Math.min(1000, Math.floor(Number(newConfig['webdav.retentionCount']) || 5)))
              if (newConfig['webdav.retentionDays'] !== undefined) global.lx.config['webdav.retentionDays'] = Math.max(0, Math.min(3650, Math.floor(Number(newConfig['webdav.retentionDays']) || 0)))
              if (newConfig['sync.interval'] !== undefined) global.lx.config['sync.interval'] = parseInt(newConfig['sync.interval'])
              if (newConfig['sync.backupInterval'] !== undefined) global.lx.config['sync.backupInterval'] = parseInt(newConfig['sync.backupInterval']) || 24
              if (newConfig['webdav.excludeCache'] !== undefined) global.lx.config['webdav.excludeCache'] = !!newConfig['webdav.excludeCache']
              if (newConfig['webdav.excludeMusic'] !== undefined) global.lx.config['webdav.excludeMusic'] = !!newConfig['webdav.excludeMusic']
              const validateAndCleanProxy = (addr: any) => {
                if (!addr || typeof addr !== 'string') return ''
                const trimmed = addr.trim()
                if (!trimmed) return ''
                try {
                  const parsed = new URL(trimmed)
                  if (['http:', 'https:', 'socks:', 'socks4:', 'socks5:'].includes(parsed.protocol)) return trimmed
                  return ''
                } catch {
                  return ''
                }
              }

              if (newConfig['proxy.all.enabled'] !== undefined) global.lx.config['proxy.all.enabled'] = newConfig['proxy.all.enabled']
              if (newConfig['proxy.all.address'] !== undefined) global.lx.config['proxy.all.address'] = validateAndCleanProxy(newConfig['proxy.all.address'])
              if (newConfig['proxy.all.auto'] !== undefined) global.lx.config['proxy.all.auto'] = !!newConfig['proxy.all.auto']
              if (newConfig['proxy.cover.auto'] !== undefined) global.lx.config['proxy.cover.auto'] = !!newConfig['proxy.cover.auto']
              clearProxyHostCache()
                // 细分代理：null 表示「沿用统一开关」(写回 undefined，序列化时省略)
                ; (['music', 'customSource', 'app'] as const).forEach(cat => {
                  const cfg: any = global.lx.config
                  const kEnabled = `proxy.${cat}.enabled`
                  const kAddress = `proxy.${cat}.address`
                  if (newConfig[kEnabled] !== undefined) {
                    cfg[kEnabled] = newConfig[kEnabled] === null ? undefined : !!newConfig[kEnabled]
                  }
                  if (newConfig[kAddress] !== undefined) {
                    cfg[kAddress] = newConfig[kAddress] === null ? '' : validateAndCleanProxy(newConfig[kAddress])
                  }
                })

              if (newConfig['admin.path'] !== undefined || newConfig['player.path'] !== undefined) {
                const adminPath = (newConfig['admin.path'] !== undefined ? newConfig['admin.path'] : (global.lx.config['admin.path'] ?? '/admin'))
                const playerPath = (newConfig['player.path'] !== undefined ? newConfig['player.path'] : (global.lx.config['player.path'] ?? '/'))
                const normalizedAdmin = adminPath.replace(/\/+$/, '')
                const normalizedPlayer = playerPath.replace(/\/+$/, '')

                if (normalizedPlayer !== '' && !normalizedPlayer.startsWith('/')) {
                  res.writeHead(422, { 'Content-Type': 'application/json' })
                  res.end(JSON.stringify({ success: false, error: '播放器路径必须以 / 开头或为空（代表根路径）' }))
                  return
                }
                if (normalizedAdmin !== '' && !normalizedAdmin.startsWith('/')) {
                  res.writeHead(422, { 'Content-Type': 'application/json' })
                  res.end(JSON.stringify({ success: false, error: '后台路径必须以 / 开头或为空' }))
                  return
                }
                if ((normalizedAdmin || '/') === (normalizedPlayer || '/')) {
                  res.writeHead(422, { 'Content-Type': 'application/json' })
                  res.end(JSON.stringify({ success: false, error: '后台管理路径与播放器路径不能相同' }))
                  return
                }
                if (normalizedAdmin.startsWith('/api') || normalizedPlayer.startsWith('/api')) {
                  res.writeHead(422, { 'Content-Type': 'application/json' })
                  res.end(JSON.stringify({ success: false, error: '路径不能以 /api 开头' }))
                  return
                }
                global.lx.config['admin.path'] = normalizedAdmin
                global.lx.config['player.path'] = normalizedPlayer
              }

              // [路径合法性校验] 校验配置备份目录与歌单快照路径
              const validateDirectoryPath = (rawPath: string, fieldName: string): string => {
                const trimmed = rawPath.trim()
                if (!trimmed) return ''
                // 检查系统非法字符 (如 < > " | ? *)
                if (/[<>"|?*]/.test(trimmed)) {
                  throw new Error(`${fieldName} 包含非法字符 (< > " | ? *)`)
                }
                const resolved = path.isAbsolute(trimmed) ? trimmed : path.join(global.lx.dataPath, trimmed)
                // 尝试创建目录检测有效性与写入权限
                try {
                  fs.mkdirSync(resolved, { recursive: true })
                  fs.accessSync(resolved, fs.constants.W_OK)
                } catch (e: any) {
                  throw new Error(`${fieldName} 路径无效或无写入权限 (${resolved}): ${e.message || e}`)
                }
                return trimmed
              }

              if (newConfig['configBackup.dir'] !== undefined) {
                try {
                  global.lx.config['configBackup.dir'] = validateDirectoryPath(String(newConfig['configBackup.dir']), '配置备份目录')
                } catch (err: any) {
                  res.writeHead(422, { 'Content-Type': 'application/json' })
                  res.end(JSON.stringify({ success: false, error: err.message }))
                  return
                }
              }

              // [OpenList 配置] 仅当本次提交含 openlist 字段时才做连通性校验；
              // 校验失败不再阻断保存（配置照存），仅作为 warning 提示，避免 OpenList 临时不可达时所有配置都保存不了
              const hasOpenlistChange = Object.keys(newConfig).some(k => k === 'openlist.enable' || k.startsWith('openlist.'))
              if (hasOpenlistChange) {
                try {
                  await validateOpenListConfig(newConfig)
                } catch (ve: any) {
                  warning = (warning ? warning + '；' : '') + 'OpenList 配置校验未通过（已保存，但同步可能因不可达而失败）：' + (ve?.message || ve)
                }
              }
              if (newConfig['openlist.playback.enable'] !== undefined) global.lx.config['openlist.playback.enable'] = newConfig['openlist.playback.enable'] === true
              if (newConfig['openlist.enable'] !== undefined) global.lx.config['openlist.enable'] = newConfig['openlist.enable']
              if (newConfig['openlist.endpoint'] !== undefined) global.lx.config['openlist.endpoint'] = newConfig['openlist.endpoint']
              if (newConfig['openlist.username'] !== undefined) global.lx.config['openlist.username'] = newConfig['openlist.username']
              if (newConfig['openlist.password'] !== undefined) global.lx.config['openlist.password'] = newConfig['openlist.password']
              if (newConfig['openlist.token'] !== undefined) global.lx.config['openlist.token'] = newConfig['openlist.token']
              if (newConfig['openlist.root'] !== undefined) global.lx.config['openlist.root'] = newConfig['openlist.root']
              if (newConfig['openlist.verifyInterval'] !== undefined) global.lx.config['openlist.verifyInterval'] = parseInt(newConfig['openlist.verifyInterval']) || 5
              if (newConfig['openlist.syncInterval'] !== undefined) global.lx.config['openlist.syncInterval'] = parseInt(newConfig['openlist.syncInterval']) || 60
              if (newConfig['openlist.historyRetentionDays'] !== undefined) global.lx.config['openlist.historyRetentionDays'] = Math.min(3650, Math.max(1, Math.floor(Number(newConfig['openlist.historyRetentionDays']) || 7)))
              if (newConfig['openlist.userBackups'] !== undefined) global.lx.config['openlist.userBackups'] = newConfig['openlist.userBackups']
              if (newConfig['openlist.includeNonAudio'] !== undefined) global.lx.config['openlist.includeNonAudio'] = newConfig['openlist.includeNonAudio']
              if (newConfig['openlist.onlyPlayed'] !== undefined) global.lx.config['openlist.onlyPlayed'] = newConfig['openlist.onlyPlayed'] === true
              if (newConfig['openlist.onlyPlayedCompleted'] !== undefined) global.lx.config['openlist.onlyPlayedCompleted'] = newConfig['openlist.onlyPlayedCompleted'] === true
              if (newConfig['openlist.externalUrl'] !== undefined) global.lx.config['openlist.externalUrl'] = String(newConfig['openlist.externalUrl']).replace(/[\\/]+$/, '')
              // 0 允许（=不过期），上限 30 天，避免误填永久凭据
              if (newConfig['openlist.signExpireHours'] !== undefined) global.lx.config['openlist.signExpireHours'] = Math.min(720, Math.max(0, Math.floor(Number(newConfig['openlist.signExpireHours']) || 0)))
              if (newConfig['openlist.backupSystemConfig'] !== undefined) global.lx.config['openlist.backupSystemConfig'] = newConfig['openlist.backupSystemConfig']

              if (newConfig['snapshot.backupPath'] !== undefined) {
                try {
                  global.lx.config['snapshot.backupPath'] = validateDirectoryPath(String(newConfig['snapshot.backupPath']), '歌单快照备份路径')
                } catch (err: any) {
                  res.writeHead(422, { 'Content-Type': 'application/json' })
                  res.end(JSON.stringify({ success: false, error: err.message }))
                  return
                }
              }

              // 新增：Subsonic 配置保存逻辑
              if (newConfig['subsonic.enable'] !== undefined) global.lx.config['subsonic.enable'] = newConfig['subsonic.enable']
              if (newConfig['subsonic.path'] !== undefined) {
                global.lx.config['subsonic.path'] = newConfig['subsonic.path'].replace(/\/+$/, '') || '/rest'
              }
              if (newConfig['subsonic.radioSource'] !== undefined) {
                const rs = String(newConfig['subsonic.radioSource']).trim().toLowerCase()
                if (['shared', 'user', 'both'].includes(rs)) global.lx.config['subsonic.radioSource'] = rs as 'shared' | 'user' | 'both'
              }
              if (newConfig['subsonic.standalone'] !== undefined) global.lx.config['subsonic.standalone'] = !!newConfig['subsonic.standalone']
              if (newConfig['subsonic.port'] !== undefined) {
                const port = parseInt(newConfig['subsonic.port'], 10)
                global.lx.config['subsonic.port'] = !isNaN(port) && port >= 0 && port <= 65535 ? port : 0
              }
              if (newConfig['subsonic.enableDebug'] !== undefined) global.lx.config['subsonic.enableDebug'] = newConfig['subsonic.enableDebug']
              // [本地配置备份] configBackup 配置
              let configBackupChanged = false
              if (newConfig['configBackup.enable'] !== undefined) { global.lx.config['configBackup.enable'] = !!newConfig['configBackup.enable']; configBackupChanged = true }
              if (newConfig['configBackup.retentionDays'] !== undefined) {
                const rd = Number(newConfig['configBackup.retentionDays'])
                global.lx.config['configBackup.retentionDays'] = Number.isFinite(rd) && rd > 0 ? Math.floor(rd) : 7
                configBackupChanged = true
              }
              if (newConfig['configBackup.intervalHours'] !== undefined) {
                const ih = parseInt(newConfig['configBackup.intervalHours'])
                global.lx.config['configBackup.intervalHours'] = Number.isFinite(ih) && ih >= 1 && ih <= 8760 ? Math.floor(ih) : 24
                configBackupChanged = true
              }
              if (newConfig['configBackup.scheduleTime'] !== undefined) {
                const st = String(newConfig['configBackup.scheduleTime']).trim()
                global.lx.config['configBackup.scheduleTime'] = /^([01]?\d|2[0-3]):[0-5]\d$/.test(st) ? st : ''
                configBackupChanged = true
              }
              if (configBackupChanged) global.lx.rescheduleConfigBackup?.()
              if (newConfig['subsonic.onlineSearch'] !== undefined) global.lx.config['subsonic.onlineSearch'] = newConfig['subsonic.onlineSearch']
              if (newConfig['subsonic.onlineSearchMode'] !== undefined) global.lx.config['subsonic.onlineSearchMode'] = newConfig['subsonic.onlineSearchMode']
              if (newConfig['subsonic.onlineSearchSources'] !== undefined) global.lx.config['subsonic.onlineSearchSources'] = newConfig['subsonic.onlineSearchSources']
              if (typeof newConfig['subsonic.localPlaylist'] === 'boolean') global.lx.config['subsonic.localPlaylist'] = newConfig['subsonic.localPlaylist']
              if (typeof newConfig['subsonic.customPlaylist'] === 'boolean') global.lx.config['subsonic.customPlaylist'] = newConfig['subsonic.customPlaylist']
              if (typeof newConfig['subsonic.cachePlaylist'] === 'boolean') global.lx.config['subsonic.cachePlaylist'] = newConfig['subsonic.cachePlaylist']
              if (newConfig['subsonic.publicLeaderboards'] !== undefined) global.lx.config['subsonic.publicLeaderboards'] = newConfig['subsonic.publicLeaderboards']
              if (newConfig['subsonic.leaderboardSource'] !== undefined) {
                const s = String(newConfig['subsonic.leaderboardSource']).trim().toLowerCase()
                if (['tx', 'wy', 'kg', 'kw', 'mg'].includes(s)) global.lx.config['subsonic.leaderboardSource'] = s
              }
              if (newConfig['subsonic.sharedListMode'] !== undefined) {
                const m = String(newConfig['subsonic.sharedListMode']).trim().toLowerCase()
                if (['leaderboard', 'playlist', 'both'].includes(m)) global.lx.config['subsonic.sharedListMode'] = m as any
              }
              if (newConfig['subsonic.sharedListSort'] !== undefined) {
                const st = String(newConfig['subsonic.sharedListSort']).trim().toLowerCase()
                if (['hot', 'new'].includes(st)) global.lx.config['subsonic.sharedListSort'] = st as any
              }
              if (newConfig['subsonic.dislikeRating'] !== undefined) global.lx.config['subsonic.dislikeRating'] = Number(newConfig['subsonic.dislikeRating'])
              if (typeof newConfig['subsonic.ratingPlaylists'] === 'boolean') global.lx.config['subsonic.ratingPlaylists'] = newConfig['subsonic.ratingPlaylists']
              if (newConfig['subsonic.hideDisliked'] !== undefined) global.lx.config['subsonic.hideDisliked'] = !!newConfig['subsonic.hideDisliked']
              if (newConfig['subsonic.dislikeCrossSource'] !== undefined) global.lx.config['subsonic.dislikeCrossSource'] = !!newConfig['subsonic.dislikeCrossSource']
              if (newConfig['subsonic.dislikeNoRecommend'] !== undefined) global.lx.config['subsonic.dislikeNoRecommend'] = !!newConfig['subsonic.dislikeNoRecommend']
              if (newConfig['subsonic.dislikeDuetMode'] !== undefined) {
                const dm = String(newConfig['subsonic.dislikeDuetMode']).trim().toLowerCase()
                if (['any', 'all', 'primary'].includes(dm)) global.lx.config['subsonic.dislikeDuetMode'] = dm as any
              }
              if (newConfig['subsonic.dislikeNormalizeName'] !== undefined) global.lx.config['subsonic.dislikeNormalizeName'] = !!newConfig['subsonic.dislikeNormalizeName']
              if (newConfig['subsonic.dislikeRequireSinger'] !== undefined) global.lx.config['subsonic.dislikeRequireSinger'] = !!newConfig['subsonic.dislikeRequireSinger']
              if (newConfig['subsonic.linkRatingToDislike'] !== undefined) global.lx.config['subsonic.linkRatingToDislike'] = !!newConfig['subsonic.linkRatingToDislike']
              if (newConfig['subsonic.recommendPoolSize'] !== undefined) global.lx.config['subsonic.recommendPoolSize'] = Number(newConfig['subsonic.recommendPoolSize'])
              if (newConfig['subsonic.lyricTranslation'] !== undefined) global.lx.config['subsonic.lyricTranslation'] = newConfig['subsonic.lyricTranslation']
              if (newConfig['subsonic.cacheOnPlay'] !== undefined) global.lx.config['subsonic.cacheOnPlay'] = newConfig['subsonic.cacheOnPlay']
              if (newConfig['subsonic.addToDefaultList'] !== undefined) global.lx.config['subsonic.addToDefaultList'] = newConfig['subsonic.addToDefaultList'] === true
              if (newConfig['subsonic.saveDownload'] !== undefined) global.lx.config['subsonic.saveDownload'] = newConfig['subsonic.saveDownload'] === true
              if (newConfig['subsonic.playCacheFirst'] !== undefined) global.lx.config['subsonic.playCacheFirst'] = newConfig['subsonic.playCacheFirst']
              if (newConfig['subsonic.playCacheFirstUseOpenlist'] !== undefined) global.lx.config['subsonic.playCacheFirstUseOpenlist'] = newConfig['subsonic.playCacheFirstUseOpenlist']
              if (newConfig['subsonic.openlistDelivery'] !== undefined) global.lx.config['subsonic.openlistDelivery'] = newConfig['subsonic.openlistDelivery']
              if (hasOpenlistChange && global.lx.config['openlist.enable']) {
                const raw = global.lx.config['openlist.userBackups']
                let rules: any[] = []
                try { rules = typeof raw === 'string' ? JSON.parse(raw) : raw || [] } catch { /* 校验警告已返回 */ }
                const udRules = Array.isArray(rules) ? rules.filter(r => r?.enabled && (global.lx.config['backup.openlist.types'] === undefined || r.backupCache === true || r.backupDownload === true) && r.mode === 'upload-delete') : []
                if (udRules.length) {
                  // 保存为 upload-delete 时，对存量本地文件触发一次性迁移（异步，不阻塞保存响应）
                  for (const r of udRules) void triggerBackfillUploadDelete(r.user).catch(err => console.warn('[OpenList] 存量缓存迁移失败:', err?.message || err))
                }
              }
              if (newConfig['subsonic.quality.enabled'] !== undefined) global.lx.config['subsonic.quality.enabled'] = !!newConfig['subsonic.quality.enabled']
              if (newConfig['subsonic.quality.priority'] !== undefined) global.lx.config['subsonic.quality.priority'] = String(newConfig['subsonic.quality.priority'])
              if (newConfig['subsonic.source.priority'] !== undefined) global.lx.config['subsonic.source.priority'] = String(newConfig['subsonic.source.priority'])
              if (newConfig['subsonic.source.crossPlatform'] !== undefined) global.lx.config['subsonic.source.crossPlatform'] = !!newConfig['subsonic.source.crossPlatform']
              if (newConfig['subsonic.source.autoSwitchCustom'] !== undefined) global.lx.config['subsonic.source.autoSwitchCustom'] = !!newConfig['subsonic.source.autoSwitchCustom']
              if (newConfig['subsonic.transcode.enabled'] !== undefined) {
                global.lx.config['subsonic.transcode.enabled'] = !!newConfig['subsonic.transcode.enabled']
              }
              if (newConfig['subsonic.transcode.format'] !== undefined) {
                const tf = String(newConfig['subsonic.transcode.format'] || 'mp3').trim().toLowerCase()
                global.lx.config['subsonic.transcode.format'] = (tf === 'mp3' || tf === 'opus' || tf === 'aac') ? tf : 'mp3'
              }
              if (newConfig['subsonic.transcode.maxConcurrent'] !== undefined) {
                const mc = Number(newConfig['subsonic.transcode.maxConcurrent'])
                global.lx.config['subsonic.transcode.maxConcurrent'] = Number.isFinite(mc) && mc >= 1
                  ? Math.min(Math.floor(mc), 16)
                  : 2
              }
              if (global.lx.config['subsonic.transcode.enabled'] === true) {
                void ensureFfmpegBinary()
              }
              if (newConfig['singer.sourcePriority'] !== undefined) {
                const priority = String(newConfig['singer.sourcePriority']).split(',').filter(s => s === 'tx' || s === 'wy') as Array<'tx' | 'wy'>
                if (priority.length > 0) global.lx.config['singer.sourcePriority'] = priority
              }
              if (newConfig['artist.maxFetchPages'] !== undefined) {
                const maxPages = Number(newConfig['artist.maxFetchPages'])
                global.lx.config['artist.maxFetchPages'] = Number.isFinite(maxPages) && maxPages > 0
                  ? Math.min(Math.floor(maxPages), 100)
                  : 20
              }

              // 更新 WebDAVSync 配置
              if (global.lx.webdavSync && Object.keys(newConfig).some(key => key.startsWith('webdav.') || key.startsWith('backup.webdav.') || key.startsWith('sync.'))) {
                global.lx.webdavSync.updateConfig({
                  enable: global.lx.config['webdav.enable'],
                  url: global.lx.config['webdav.url'],
                  username: global.lx.config['webdav.username'],
                  password: global.lx.config['webdav.password'],
                  syncPath: global.lx.config['webdav.syncPath'],
                  backupPath: global.lx.config['webdav.backupPath'],
                  retentionCount: global.lx.config['webdav.retentionCount'],
                  retentionDays: global.lx.config['webdav.retentionDays'],
                  interval: global.lx.config['sync.interval'],
                  backupInterval: global.lx.config['sync.backupInterval'],
                  excludeCache: global.lx.config['webdav.excludeCache'],
                  excludeMusic: global.lx.config['webdav.excludeMusic'],
                  types: getBackupTypes('webdav', global.lx.config as any),
                  mirrorDeletes: global.lx.config['backup.webdav.mirrorDeletes'],
                })
              }

              // 所有系统配置统一由 saveConfig 写入，避免两份字段清单漂移。
              if (typeof global.lx?.saveConfig === 'function') {
                global.lx.saveConfig()
              }
              if (['user.enableCacheSizeLimit', 'user.cacheSizeLimit', 'cache.maxAgeDays', 'cache.unplayedMaxAgeDays'].some(key => newConfig[key] !== undefined)) {
                setImmediate(() => void fileCache.cleanupAllCaches())
              }

              // 动态热迁移所有活跃用户空间的快照目录
              if (newConfig['snapshot.backupPath'] !== undefined) {
                updateAllUserSnapshotDirs(global.lx.config['snapshot.backupPath'])
              }

              // 触发一次 WebDAV 同步检查（仅当 WebDAV 相关配置实际发生变化且已启用时）
              const webdavConfigActuallyChanged = webdavKeysSubmitted.some(
                key => JSON.stringify((global.lx.config as any)[key]) !== prevWebdavSnapshot[key]
              )
              if (webdavConfigActuallyChanged && global.lx.config['webdav.enable'] && global.lx.webdavSync && global.lx.webdavSync.isConfigured()) {
                void global.lx.webdavSync.syncChangedFiles().catch((err: any) => {
                  console.warn('[WebDAV] 配置变更后同步检查失败:', err?.message || err)
                })
              }

              // 配置保存后：若启用 OpenList 同步，后台（防抖）触发一次同步
              startVerifyScheduler()
              if (global.lx.config['openlist.enable']) {
                scheduleOpenlistSync()
              }

              res.writeHead(200)
              res.end(JSON.stringify({ success: true, warning }))
            } catch (e) {
              res.writeHead(500)
              res.end('Server Error')
            }
          })
          return
        }
      }

      // [配置备份管理 API] 获取备份列表及状态
      if (pathname === '/api/config/backups' && req.method === 'GET') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: 'Unauthorized' }))
          return
        }

        try {
          const backupDir = global.lx.getConfigBackupDir ? global.lx.getConfigBackupDir() : path.join(global.lx.dataPath, 'backups')
          const list: Array<{ name: string, size: number, time: number, type: 'auto' | 'manual' }> = []

          if (fs.existsSync(backupDir)) {
            const files = fs.readdirSync(backupDir)
            for (const file of files) {
              if (!/^config-.*\.js$/.test(file)) continue
              const fp = path.join(backupDir, file)
              try {
                const stat = fs.statSync(fp)
                const isManual = file.startsWith('config-manual-')

                // 优先从文件名解析精确时间戳
                let timestamp = 0
                const manualMatch = file.match(/^config-manual-(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(\d{2})(?:-\d+)?\.js$/)
                const autoMatch = file.match(/^config-(\d{4})-(\d{2})-(\d{2})(?:-(\d{2})(\d{2}))?\.js$/)

                if (manualMatch) {
                  const [, y, m, d, h, min, s] = manualMatch
                  timestamp = new Date(Number(y), Number(m) - 1, Number(d), Number(h), Number(min), Number(s)).getTime()
                } else if (autoMatch) {
                  // 带时分后缀的文件解析为精确时刻；否则使用文件修改时间以展示具体时刻
                  if (autoMatch[4] !== undefined) {
                    const [, y, m, d, h, min] = autoMatch
                    timestamp = new Date(Number(y), Number(m) - 1, Number(d), Number(h), Number(min), 0).getTime()
                  } else {
                    timestamp = stat.mtimeMs || stat.birthtimeMs || 0
                  }
                }

                if (!timestamp) {
                  timestamp = Math.max(stat.birthtimeMs || 0, stat.mtimeMs || 0)
                }

                list.push({
                  name: file,
                  size: stat.size,
                  time: timestamp,
                  type: isManual ? 'manual' : 'auto',
                })
              } catch { }
            }
          }

          // 按时间倒序排序（从新到旧）
          list.sort((a, b) => b.time - a.time)

          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-cache, no-store, must-revalidate',
          })
          res.end(JSON.stringify({
            success: true,
            backupDir,
            autoBackupEnabled: global.lx.config['configBackup.enable'] !== false,
            retentionDays: global.lx.config['configBackup.retentionDays'] || 7,
            intervalHours: global.lx.config['configBackup.intervalHours'] || 24,
            scheduleTime: global.lx.config['configBackup.scheduleTime'] ?? '00:00',
            nextBackupAt: global.lx.nextConfigBackupAt || 0,
            lastBackupAt: global.lx.lastConfigBackupAt || 0,
            lastError: global.lx.lastConfigBackupError || null,
            list,
          }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: err.message }))
        }
        return
      }

      // [配置备份管理 API] 手动立即备份
      if (pathname === '/api/config/backup-now' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: 'Unauthorized' }))
          return
        }

        try {
          if (typeof global.lx.backupConfigNow === 'function') {
            const result = global.lx.backupConfigNow()
            if (result.success) {
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: true, filename: result.filename }))
            } else {
              res.writeHead(500, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, error: result.error || 'Backup failed' }))
            }
          } else {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, error: 'backupConfigNow is not available' }))
          }
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: err.message }))
        }
        return
      }

      // [配置备份管理 API] 下载指定备份文件
      // [OpenList 同步 API] 连接测试（不保存配置，仅校验）
      if (pathname === '/api/openlist/test' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: 'Unauthorized' }))
          return
        }
        void readBody(req).then(async (body) => {
          try {
            const cfg = JSON.parse(body || '{}')
            const endpoint = cfg.endpoint || global.lx.config['openlist.endpoint'] || ''
            const username = cfg.username ?? (global.lx.config['openlist.username'] || '')
            const password = cfg.password ?? (global.lx.config['openlist.password'] || '')
            const token = cfg.token ?? (global.lx.config['openlist.token'] || '')
            const root = cfg.root || global.lx.config['openlist.root'] || '/lx_music'
            if (!endpoint) {
              res.writeHead(422, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, error: 'OpenList 地址不能为空' }))
              return
            }
            const cl = new OpenListClient({ endpoint, username, password, token, root })
            await cl.testConnection()
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, ok: true }))
          } catch (e: any) {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, ok: false, error: e?.message || String(e) }))
          }
        })
        return
      }

      // [切换命名格式后同步存量文件名] preview=只读预览，apply=手动执行
      if (pathname === '/api/openlist/cache/rename' && req.method === 'POST') {
        if (req.headers['x-frontend-auth'] !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, error: 'Unauthorized' })); return
        }
        void (async () => {
          try {
            const body = JSON.parse(await readBody(req) || '{}')
            const options = {
              user: typeof body.user === 'string' && body.user ? body.user : undefined,
              folder: body.folder === 'cache' || body.folder === 'music' ? body.folder : undefined,
              limit: body.limit === undefined ? undefined : Number(body.limit),
              cloud: body.cloud === false ? false : undefined,
              applyDirTemplate: body.applyDirTemplate === true,
              preserveManualSubPath: body.preserveManualSubPath !== false,
              renameFiles: body.renameFiles !== false,
            }
            if (body.mode === 'apply') {
              const result = await applyCacheRename(options)
              res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: true, ...result }))
            } else {
              const result = await planCacheRename(options)
              res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: true, ...result }))
            }
          } catch (e: any) {
            res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, error: e?.message || String(e) }))
          }
        })()
        return
      }

      if (pathname === '/api/openlist/restore/history' || pathname === '/api/openlist/restore/jobs' || pathname.startsWith('/api/openlist/restore/jobs/')) {
        if (req.headers['x-frontend-auth'] !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Unauthorized' })); return
        }
        void (async () => {
          try {
            let result: any
            if (pathname.endsWith('/history') && req.method === 'GET') result = await getOpenlistRecoveryHistory()
            else if (pathname.endsWith('/jobs') && req.method === 'GET') result = { tasks: listRestoreTasks(), maintenance: global.lx.restoreMaintenance === true }
            else if (pathname.endsWith('/jobs/start') && req.method === 'POST') {
              const options = JSON.parse(await readBody(req) || '{}')
              if (!options.planToken) throw new Error('请先扫描预览')
              result = { taskId: startOpenlistRestore(options) }
            } else {
              const match = /^\/api\/openlist\/restore\/jobs\/([0-9a-f-]{36})(?:\/(cancel|resume|rollback))?$/.exec(pathname)
              if (!match) throw new Error('恢复任务路径无效')
              const [, id, action] = match
              if (req.method === 'DELETE' && !action) { deleteRestoreTask(id); result = {} }
              else if (req.method === 'POST' && action === 'cancel') { cancelRestoreTask(id); result = {} }
              else if (req.method === 'POST' && action === 'resume') result = { taskId: startOpenlistRestore({}, id) }
              else if (req.method === 'POST' && action === 'rollback') result = rollbackRestoreTask(id)
              else throw new Error('不支持的恢复任务操作')
            }
            res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: true, ...result }))
          } catch (e: any) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, error: e.message })) }
        })()
        return
      }

      // [OpenList 同步 API] 手动触发同步（upload/download/sync 全量）
      if (pathname === '/api/openlist/restore' && req.method === 'POST') {
        if (req.headers['x-frontend-auth'] !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, error: 'Unauthorized' })); return
        }
        void readBody(req).then(body => restoreOpenlistData(JSON.parse(body || '{}'))).then(result => {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: result.errors.length === 0 && result.scanned > 0, ...result, restartRequired: !result.preview && (result.restored > 0 || global.lx.restoreMaintenance === true) }))
        }).catch((e: any) => {
          res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, error: e.message }))
        })
        return
      }

      if (pathname === '/api/openlist/sync' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: 'Unauthorized' }))
          return
        }
        void readBody(req).then(async (body) => {
          try {
            const cfg = JSON.parse(body || '{}')
            const summary = await runSyncNow({ user: cfg.user, folder: cfg.folder })
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: summary.errors.length === 0, summary }))
          } catch (e: any) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, error: e?.message || String(e) }))
          }
        })
        return
      }

      // [OpenList 同步 API] 备份/同步状态列表
      if (pathname === '/api/openlist/integrity' || pathname.startsWith('/api/openlist/integrity/')) {
        if (req.headers['x-frontend-auth'] !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Unauthorized' })); return
        }
        void (async () => {
          try {
            let result: any
            if (pathname === '/api/openlist/integrity' && req.method === 'GET') result = integrityStatus()
            else if (pathname === '/api/openlist/integrity/preview' && req.method === 'POST') result = prepareOpenlistIntegrity(JSON.parse(await readBody(req) || '{}'))
            else if (pathname === '/api/openlist/integrity/start' && req.method === 'POST') result = startOpenlistIntegrity(JSON.parse(await readBody(req) || '{}').token)
            else if (pathname === '/api/openlist/integrity/cancel' && req.method === 'POST') { cancelIntegrity(); result = { stopped: true } }
            else { res.writeHead(404); res.end(); return }
            res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: true, ...result }))
          } catch (e: any) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: e.message })) }
        })()
        return
      }
      if (pathname === '/api/openlist/connection') {
        if (req.headers['x-frontend-auth'] !== global.lx.config['admin.password']) {
          res.writeHead(401); res.end(); return
        }
        if (!['GET', 'POST'].includes(req.method || '')) { res.writeHead(405); res.end(); return }
        void (async () => {
          try {
            const connection = req.method === 'POST' ? await probeOpenlistConnection() : getOpenlistConnection()
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, connection }))
            if (req.method === 'POST' && connection.state === 'online') void verifyPending()
          } catch { res.writeHead(500); res.end(JSON.stringify({ error: '连接探测失败' })) }
        })()
        return
      }
      if (['/api/openlist/metadata', '/api/openlist/metadata/start', '/api/openlist/metadata/cancel'].includes(pathname)) {
        if (req.headers['x-frontend-auth'] !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Unauthorized' })); return
        }
        void (async () => {
          try {
            let result: any
            if (pathname === '/api/openlist/metadata' && req.method === 'GET') result = openlistMetadataStatus()
            else if (pathname === '/api/openlist/metadata/start' && req.method === 'POST') result = await startOpenlistMetadata(JSON.parse(await readBody(req) || '{}'))
            else if (pathname === '/api/openlist/metadata/cancel' && req.method === 'POST') { cancelMetadata(); result = { stopped: true } }
            else { res.writeHead(405); res.end(); return }
            res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: true, ...result }))
          } catch (error: any) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: error.message })) }
        })()
        return
      }
      if (pathname === '/api/openlist/backups' && req.method === 'GET') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: 'Unauthorized' }))
          return
        }
        try {
          const list = listBackups()
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, list, connection: getOpenlistConnection() }))
        } catch (e: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: e?.message || String(e) }))
        }
        return
      }

      // [OpenList 同步 API] 单文件手动重试
      if (pathname === '/api/openlist/retry' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: 'Unauthorized' }))
          return
        }
        void readBody(req).then(async (body) => {
          try {
            const cfg = JSON.parse(body || '{}')
            const id = Number(cfg.id)
            if (!id) {
              res.writeHead(422, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, error: '缺少 id' }))
              return
            }
            const rb = await retryBackup(id)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: rb.ok, message: rb.message || '' }))
          } catch (e: any) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, error: e?.message || String(e) }))
          }
        })
        return
      }

      // [OpenList 同步 API] 批量软删除备份记录（级联附件，deleted_at 软删除）
      if (pathname === '/api/openlist/delete' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: 'Unauthorized' }))
          return
        }
        void readBody(req).then(async (body) => {
          try {
            const cfg = JSON.parse(body || '{}')
            const ids = Array.isArray(cfg.ids) ? cfg.ids.map((x: any) => Number(x)).filter((x: number) => x > 0) : []
            if (!ids.length) {
              res.writeHead(422, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, error: '缺少有效的 id 列表' }))
              return
            }
            const r = await deleteOpenlistBackups(ids)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, deleted: r.deleted, remoteRemoved: r.remoteRemoved, remoteFailed: r.remoteFailed }))
          } catch (e: any) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, error: e?.message || String(e) }))
          }
        })
        return
      }

      // [OpenList 同步 API] 批量重试备份记录（对选中的失败/异常项逐一提交重试）
      if (pathname === '/api/openlist/retry-batch' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: 'Unauthorized' }))
          return
        }
        void readBody(req).then(async (body) => {
          try {
            const cfg = JSON.parse(body || '{}')
            const ids = Array.isArray(cfg.ids) ? cfg.ids.map((x: any) => Number(x)).filter((x: number) => x > 0) : []
            if (!ids.length) {
              res.writeHead(422, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, error: '缺少有效的 id 列表' }))
              return
            }
            let ok = 0
            let fail = 0
            for (const id of ids) {
              try {
                const rb = await retryBackup(id)
                if (rb && rb.ok) ok++
                else fail++
              } catch { fail++ }
            }
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, retried: ok, failed: fail }))
          } catch (e: any) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, error: e?.message || String(e) }))
          }
        })
        return
      }

      if (pathname === '/api/config/backups/download' && req.method === 'GET') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        const fileName = urlObj.searchParams.get('file')
        if (!fileName || !/^config-.*\.js$/.test(fileName) || fileName.includes('/') || fileName.includes('\\')) {
          res.writeHead(400)
          res.end('Invalid file name')
          return
        }

        const backupDir = global.lx.getConfigBackupDir ? global.lx.getConfigBackupDir() : path.join(global.lx.dataPath, 'backups')
        const filePath = path.join(backupDir, fileName)

        if (!fs.existsSync(filePath)) {
          res.writeHead(404)
          res.end('File not found')
          return
        }

        try {
          const content = fs.readFileSync(filePath)
          res.writeHead(200, {
            'Content-Type': 'application/javascript; charset=utf-8',
            'Content-Disposition': `attachment; filename="${fileName}"`,
            'Content-Length': content.length,
          })
          res.end(content)
        } catch (err: any) {
          res.writeHead(500)
          res.end(err.message)
        }
        return
      }

      // [配置备份管理 API] 删除指定备份文件
      if (pathname.startsWith('/api/config/backups/') && req.method === 'DELETE') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: 'Unauthorized' }))
          return
        }

        const fileName = decodeURIComponent(pathname.replace('/api/config/backups/', '')).trim()
        if (!fileName || !/^config-.*\.js$/.test(fileName) || fileName.includes('/') || fileName.includes('\\')) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: 'Invalid file name' }))
          return
        }

        const backupDir = global.lx.getConfigBackupDir ? global.lx.getConfigBackupDir() : path.join(global.lx.dataPath, 'backups')
        const filePath = path.join(backupDir, fileName)

        if (!fs.existsSync(filePath)) {
          res.writeHead(404, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: 'File not found' }))
          return
        }

        try {
          fs.unlinkSync(filePath)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: err.message }))
        }
        return
      }

      // [配置备份管理 API] 从备份文件还原配置
      if (pathname === '/api/config/backups/restore' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: 'Unauthorized' }))
          return
        }

        void readBody(req).then(async body => {
          try {
            const { fileName } = JSON.parse(body)
            if (!fileName || !/^config-.*\.js$/.test(fileName) || fileName.includes('/') || fileName.includes('\\')) {
              res.writeHead(400, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, error: 'Invalid file name' }))
              return
            }

            const backupDir = global.lx.getConfigBackupDir ? global.lx.getConfigBackupDir() : path.join(global.lx.dataPath, 'backups')
            const filePath = path.join(backupDir, fileName)

            if (!fs.existsSync(filePath)) {
              res.writeHead(404, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: false, error: 'Backup file not found' }))
              return
            }

            // 先自动备份一份当前的 config.js 防止回滚失误
            if (typeof global.lx.backupConfigNow === 'function') {
              const beforeRestore = global.lx.backupConfigNow()
              if (!beforeRestore.success) throw new Error(beforeRestore.error || '无法保存恢复前的配置，已取消恢复')
            }

            // 复制备份文件覆盖当前 config.js
            const activeConfigPath = global.lx.configPath || path.join(global.lx.dataPath, 'config.js')
            fs.copyFileSync(filePath, activeConfigPath)

            // 执行服务器热重载数据
            await reloadServerData()

            // 同步 snapshot 目录更新
            if (global.lx.config['snapshot.backupPath'] !== undefined) {
              updateAllUserSnapshotDirs(global.lx.config['snapshot.backupPath'])
            }

            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, message: `已成功从 ${fileName} 还原配置并热加载生效！` }))
          } catch (err: any) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, error: err.message }))
          }
        })
        return
      }

      // Test Proxy API
      if (pathname === '/api/config/test-proxy' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        void readBody(req).then(async body => {
          try {
            const { address } = JSON.parse(body)
            if (!address) throw new Error('Missing address')

            const url = new URL(address)
            const options: any = {
              timeout: 10000,
              headers: {
                'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/110.0.0.0 Safari/537.36'
              }
            }

            if (url.protocol === 'http:' || url.protocol === 'https:') {
              options.proxy = address
            } else if (url.protocol.startsWith('socks')) {
              const { SocksProxyAgent } = await import('socks-proxy-agent')
              options.agent = new SocksProxyAgent(address)
            } else {
              throw new Error('Unsupported protocol: ' + url.protocol)
            }

            console.log(`[代理测试] 正在通过代理 ${address} 测试连接 baidu.com...`)
            const startTime = Date.now()
            needle.get('https://www.baidu.com', options, (err: Error | null, resp: any) => {
              const duration = Date.now() - startTime
              if (err) {
                console.error('[代理测试] 连接失败:', err.message)
                res.writeHead(200, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: false, message: err.message }))
              } else {
                console.log(`[代理测试] 测试成功: 状态码 ${resp.statusCode} (耗时 ${duration}ms)`)
                res.writeHead(200, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: true, message: `连接成功 (状态码: ${resp.statusCode}, 耗时: ${duration}ms)` }))
              }
            })
          } catch (err: any) {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, message: err.message }))
          }
        })
        return
      }

      // Logs API
      if (pathname === '/api/logs' && req.method === 'GET') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        const logType = urlObj.searchParams.get('type') || 'app'
        const lines = parseInt(urlObj.searchParams.get('lines') || '100')
        const logFile = path.join(global.lx.logPath, `${logType}.log`)

        fs.readFile(logFile, 'utf-8', (err, content) => {
          if (err) {
            res.writeHead(404)
            res.end('Log file not found')
            return
          }
          const logLines = content.split('\n').slice(-lines)
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-cache, no-store, must-revalidate'
          })
          res.end(JSON.stringify({ logs: logLines }))
        })
        return
      }

      // Stats API
      if (pathname === '/api/stats' && req.method === 'GET') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        const stats = {
          users: global.lx.config.users.length,
          connectedDevices: status.devices.length,
          serverStatus: status.status,
          uptime: process.uptime(),
          memoryUsage: process.memoryUsage(),
        }
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-cache, no-store, must-revalidate'
        })
        res.end(JSON.stringify(stats))
        return
      }

      // WebDAV Test Connection API
      if (pathname === '/api/webdav/test' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        const webdavSync = global.lx.webdavSync
        if (!webdavSync) {
          res.writeHead(500)
          res.end(JSON.stringify({ success: false, message: 'WebDAV not initialized' }))
          return
        }

        void webdavSync.testConnection().then((result: any) => {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(result))
        })
        return
      }

      // WebDAV Sync File API
      if (pathname === '/api/webdav/sync-file' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        void readBody(req).then(async body => {
          try {
            const { action, path: filePath } = JSON.parse(body)
            const webdavSync = global.lx.webdavSync

            if (!webdavSync) {
              res.writeHead(500)
              res.end(JSON.stringify({ success: false, message: 'WebDAV not initialized' }))
              return
            }

            let success = false
            if (action === 'upload') {
              success = await webdavSync.uploadFile(filePath)
            } else if (action === 'download') {
              success = await webdavSync.downloadFile(filePath)
            }

            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success }))
          } catch (err: any) {
            res.writeHead(500)
            res.end(JSON.stringify({ success: false, message: err.message }))
          }
        })
        return
      }

      // WebDAV Backup API
      if (pathname === '/api/webdav/backup' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        const webdavSync = global.lx.webdavSync
        if (!webdavSync) {
          res.writeHead(500)
          res.end(JSON.stringify({ success: false, message: 'WebDAV not initialized' }))
          return
        }

        void readBody(req).then((body) => {
          const { force } = JSON.parse(body || '{}')
          void webdavSync.uploadBackup(force).then((success: boolean) => {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success }))
          })
        })
        return
      }
      // WebDAV Sync All Files API
      if (pathname === '/api/webdav/sync' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        const webdavSync = global.lx.webdavSync
        if (!webdavSync) {
          res.writeHead(500)
          res.end(JSON.stringify({ success: false, message: 'WebDAV not initialized' }))
          return
        }

        void webdavSync.syncAllFiles().then((success: boolean) => {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success }))
        })
        return
      }

      // WebDAV Backups List API
      if (pathname === '/api/webdav/backups' && req.method === 'GET') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        const webdavSync = global.lx.webdavSync
        if (!webdavSync) {
          res.writeHead(500)
          res.end(JSON.stringify({ success: false, message: 'WebDAV not initialized', backups: [] }))
          return
        }

        void webdavSync.getBackupList().then((backups: any[]) => {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-cache, no-store, must-revalidate'
          })
          res.end(JSON.stringify({ success: true, backups }))
        }).catch((err: any) => {
          res.writeHead(500)
          res.end(JSON.stringify({ success: false, message: err.message, backups: [] }))
        })
        return
      }

      // WebDAV Delete Backup API
      if (pathname === '/api/webdav/backup' && req.method === 'DELETE') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        const webdavSync = global.lx.webdavSync
        if (!webdavSync) {
          res.writeHead(500)
          res.end(JSON.stringify({ success: false, message: 'WebDAV not initialized' }))
          return
        }

        let body = ''
        req.on('data', chunk => {
          body += chunk.toString()
        })
        req.on('end', () => {
          try {
            const data = body ? JSON.parse(body) : {}
            const filename = data.filename
            if (!filename) {
              res.writeHead(400)
              res.end(JSON.stringify({ success: false, message: 'Filename is required' }))
              return
            }

            void webdavSync.deleteBackupFile(filename).then((success: boolean) => {
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success }))
            }).catch((err: any) => {
              res.writeHead(500)
              res.end(JSON.stringify({ success: false, message: err.message }))
            })
          } catch (err: any) {
            res.writeHead(400)
            res.end(JSON.stringify({ success: false, message: 'Invalid JSON' }))
          }
        })
        return
      }

      if (pathname.startsWith('/api/webdav/restore/tasks')) {
        if (req.headers['x-frontend-auth'] !== global.lx.config['admin.password']) { res.writeHead(401); res.end('Unauthorized'); return }
        try {
          res.setHeader('Content-Type', 'application/json')
          const match = pathname.match(/^\/api\/webdav\/restore\/tasks\/([0-9a-f-]{36})(\/rollback)?$/)
          if (pathname === '/api/webdav/restore/tasks' && req.method === 'GET') res.end(JSON.stringify({ success: true, tasks: webdavRestoreTasks.listRestoreTasks() }))
          else if (match && !global.lx.webdavSync?.isBusy && !isCloudBackupRunning()) {
            if (match[2] && req.method === 'POST') res.end(JSON.stringify({ success: true, ...webdavRestoreTasks.rollbackRestoreTask(match[1]) }))
            else if (!match[2] && req.method === 'DELETE') { webdavRestoreTasks.deleteRestoreTask(match[1]); res.end(JSON.stringify({ success: true })) }
            else throw new Error('不支持的恢复操作')
          } else throw new Error('请等待当前任务完成，或检查恢复记录地址')
        } catch (error: any) { res.writeHead(400); res.end(JSON.stringify({ success: false, message: error.message })) }
        return
      }

      // WebDAV Restore API
      if (pathname === '/api/webdav/restore' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        const webdavSync = global.lx.webdavSync
        if (!webdavSync) {
          res.writeHead(500)
          res.end(JSON.stringify({ success: false, message: 'WebDAV not initialized' }))
          return
        }

        void readBody(req).then(async (body) => {
          const payload = JSON.parse(body || '{}')
          res.setHeader('Content-Type', 'application/json')
          if (payload.cancel === true && typeof payload.token === 'string') {
            webdavSync.discardRestorePreview(payload.token)
            res.end(JSON.stringify({ success: true }))
          } else if (payload.preview === true) {
            const preview = await webdavSync.previewRestore({ mode: payload.mode, targetFilename: payload.targetFilename, strategy: payload.strategy, keepCopies: payload.keepCopies })
            res.end(JSON.stringify({ success: true, ...preview }))
          } else {
            if (typeof payload.token !== 'string') throw new Error('请先预览恢复范围，再确认恢复')
            const success = await webdavSync.restorePlanned(payload.token)
            res.end(JSON.stringify({ success, ...webdavSync.lastRestoreResult, restartRequired: global.lx.restoreMaintenance === true, message: success ? '恢复完成，请重启服务加载数据' : webdavSync.lastRestoreResult?.errors?.join('；') || '恢复失败' }))
          }
        }).catch((error: any) => {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: error.message }))
        })
        return
      }

      // WebDAV Logs API
      if (pathname === '/api/webdav/logs' && req.method === 'GET') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        const webdavSync = global.lx.webdavSync
        if (!webdavSync) {
          res.writeHead(404)
          res.end(JSON.stringify({ logs: [] }))
          return
        }

        const logs = webdavSync.getSyncLogs()
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-cache, no-store, must-revalidate'
        })
        res.end(JSON.stringify({ logs }))
        return
      }
      // WebDAV Progress SSE API
      if (pathname === '/api/webdav/progress' && req.method === 'GET') {
        const auth = req.headers['x-frontend-auth'] || urlObj.searchParams.get('auth')
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
        })
        res.write('retry: 5000\n\n')

        const client = res
        sseClients.add(client)

        // 定时发送 SSE 心跳保活
        const heartbeatTimer = setInterval(() => {
          try {
            client.write(': heartbeat\n\n')
          } catch {
            clearInterval(heartbeatTimer)
          }
        }, 15000)

        req.on('close', () => {
          clearInterval(heartbeatTimer)
          sseClients.delete(client)
        })
        return
      }
      // [新增] 本地备份下载 API
      if (pathname === '/api/backup/download' && req.method === 'GET') {
        const auth = req.headers['x-frontend-auth'] || urlObj.searchParams.get('auth')
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401); res.end('Unauthorized'); return
        }

        try {
          const webdavSync = global.lx.webdavSync
          if (!webdavSync) throw new Error('Backup system not initialized')

          const zipName = await webdavSync.createBackup()
          if (!zipName) throw new Error('Backup creation failed')

          const zipPath = path.join(global.lx.dataPath, zipName)
          if (!fs.existsSync(zipPath)) throw new Error('ZIP file not found')

          res.writeHead(200, {
            'Content-Type': 'application/zip',
            'Content-Disposition': `attachment; filename="${zipName}"`,
          })
          const readStream = fs.createReadStream(zipPath)
          readStream.pipe(res)
          readStream.on('close', () => { void fs.promises.rm(zipPath, { force: true }).catch(() => {}) })
          readStream.on('error', (err) => res.destroy(err))
          res.on('close', () => readStream.destroy())
        } catch (err: any) {
          res.writeHead(500); res.end(err.message)
        }
        return
      }

      // [新增] 本地备份还原 API
      if (pathname === '/api/backup/upload' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401); res.end('Unauthorized'); return
        }

        const form = formidable({ multiples: false, uploadDir: os.tmpdir() })
        form.parse(req, async (err: any, fields: any, files: any) => {
          if (err) {
            res.writeHead(500); res.end('Upload failed: ' + err.message); return
          }
          // formidable v3 字段返回可能是数组
          let file = files.backup || files.file || Object.values(files)[0]
          if (Array.isArray(file)) file = file[0]

          if (!file || !file.filepath) {
            res.writeHead(400); res.end('No ZIP file uploaded'); return
          }

          try {
            const webdavSync = global.lx.webdavSync
            if (!webdavSync) throw new Error('Restore system not initialized')

            const restored = await webdavSync.restoreLocalBackup(file.filepath)

            // 删除临时上传的文件
            if (fs.existsSync(file.filepath)) fs.unlinkSync(file.filepath)

            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, restored, restartRequired: true, message: '已恢复所选类型；请重启服务完整加载数据。' }))
          } catch (restoreErr: any) {
            console.error('[数据备份] 本地还原异常:', restoreErr)
            res.writeHead(500); res.end('Restore failed: ' + restoreErr.message)
          } finally {
            if (fs.existsSync(file.filepath)) fs.unlinkSync(file.filepath)
          }
        })
        return
      }

      // [新增] 管理重载 API
      if (pathname === '/api/admin/reload' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401); res.end('Unauthorized'); return
        }

        try {
          await reloadServerData()
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, message: 'Server data reloaded from disk' }))
        } catch (err: any) {
          res.writeHead(500); res.end(err.message)
        }
        return
      }

      // 管理员维护的共享电台配置：所有用户可见，数据仅来自运行时 data/official-radios.json
      if (pathname === '/api/admin/official-radios' && (req.method === 'GET' || req.method === 'PUT')) {
        if (req.headers['x-frontend-auth'] !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: 'Unauthorized' })); return
        }
        if (req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify(loadOfficialRadios(), null, 2))
          return
        }
        try {
          const chunks: Buffer[] = []
          for await (const c of req) chunks.push(c as Buffer)
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf-8'))
          if (!parsed || !Array.isArray(parsed.stations)) {
            res.writeHead(400); res.end(JSON.stringify({ error: 'stations 必须是数组' })); return
          }
          const normalizedStations: any[] = []
          for (const s of parsed.stations) {
            if (!s || typeof s.id !== 'string' || typeof s.name !== 'string' || typeof s.streamUrl !== 'string') {
              res.writeHead(400); res.end(JSON.stringify({ error: '每个电台必须有 id/name/streamUrl 字符串字段' })); return
            }
            const streamUrl = s.streamUrl.trim()
            if (!/^https?:\/\//i.test(streamUrl)) {
              res.writeHead(400); res.end(JSON.stringify({ error: `「${s.name}」流地址必须是 http(s):// 开头` })); return
            }
            // group/homepageUrl/coverArt 均为可选字符串字段；传数字等类型会破坏后台渲染(.replace)，一律拒绝
            for (const field of ['group', 'homepageUrl', 'coverArt'] as const) {
              if (s[field] !== undefined && s[field] !== null && typeof s[field] !== 'string') {
                res.writeHead(400); res.end(JSON.stringify({ error: `「${s.name}」的 ${field} 必须是字符串` })); return
              }
            }
            normalizedStations.push({
              ...s,
              id: s.id.trim(),
              name: s.name.trim(),
              streamUrl,
              group: typeof s.group === 'string' ? s.group.trim() : '',
              homepageUrl: typeof s.homepageUrl === 'string' ? s.homepageUrl.trim() : '',
              coverArt: typeof s.coverArt === 'string' ? s.coverArt.trim() : '',
            })
          }
          // 按归一化后的 ID 查重，与实际写盘的 ID 保持一致（避免 "a" 与 " a " 同时写入）
          const seenIds = new Set<string>()
          for (const s of normalizedStations) {
            if (seenIds.has(s.id)) {
              res.writeHead(400); res.end(JSON.stringify({ error: `ID 重复: ${s.id}` })); return
            }
            seenIds.add(s.id)
          }
          saveOfficialRadios({ version: parsed.version ?? 1, source: parsed.source, stations: normalizedStations })
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ success: true, count: normalizedStations.length }))
        } catch (err: any) {
          res.writeHead(400); res.end(JSON.stringify({ error: err.message || 'JSON 解析失败' }))
        }
        return
      }

      // System Update APIs (Admin Auth Required)
      if (pathname === '/api/update/check' && req.method === 'GET') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: 'Unauthorized' }))
          return
        }
        try {
          const force = urlObj.searchParams.get('force') === '1'
          const data = await checkReleaseUpdate(force)
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify({ success: true, data, state: getUpdateState() }))
        } catch (err: any) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: err?.message || '检查更新失败' }))
        }
        return
      }

      if (pathname === '/api/update/status' && req.method === 'GET') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: 'Unauthorized' }))
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        res.end(JSON.stringify({ success: true, state: getUpdateState() }))
        return
      }

      if (pathname === '/api/update/download' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: 'Unauthorized' }))
          return
        }
        try {
          const state = await startDownloadUpdate()
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, state }))
        } catch (err: any) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: err?.message || '启动下载失败' }))
        }
        return
      }

      if (pathname === '/api/update/apply' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: 'Unauthorized' }))
          return
        }
        try {
          const state = await applyServerZipUpdate()
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, state }))
        } catch (err: any) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: err?.message || '应用更新失败' }))
        }
        return
      }

      if (pathname === '/api/update/open-installer' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, error: 'Unauthorized' }))
          return
        }
        let rawBody = ''
        req.on('data', (chunk) => {
          rawBody += chunk
          if (rawBody.length > 64 * 1024) req.destroy()
        })
        req.on('end', () => {
          try {
            const body = rawBody ? JSON.parse(rawBody) : {}
            const action = body?.action === 'launch' ? 'launch' : 'folder'
            const result = openDownloadedInstaller(action)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true, ...result }))
          } catch (err: any) {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: false, error: err?.message || '打开安装包失败' }))
          }
        })
        return
      }

      // Restart Server API
      if (pathname === '/api/restart' && req.method === 'POST') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: true, message: 'Server restarting...' }))

        // 延迟1秒后重启
        setTimeout(() => {
          console.log('[系统管理] 收到管理员指令，服务正在重启...')
          // 尝试通过更新文件时间戳触发 nodemon 重启
          const entryFile = path.join(process.cwd(), 'src', 'index.ts')
          try {
            if (fs.existsSync(entryFile)) {
              const time = new Date()
              fs.utimesSync(entryFile, time, time)
            } else {
              process.exit(0)
            }
          } catch (err) {
            console.error('[系统管理] 触发热重启失败，正在强制退出进程:', err)
            process.exit(0)
          }
        }, 1000)

        return
      }
      // File Management - List Files
      if (pathname === '/api/files' && req.method === 'GET') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        const dirPath = urlObj.searchParams.get('path') || ''
        const fullPath = path.join(global.lx.dataPath, dirPath)

        // 安全检查：确保路径在 dataPath 内
        if (!fullPath.startsWith(global.lx.dataPath)) {
          res.writeHead(403)
          res.end('Forbidden')
          return
        }

        try {
          const items = fs.readdirSync(fullPath).map(name => {
            const itemPath = path.join(fullPath, name)
            const stat = fs.statSync(itemPath)
            return {
              name,
              path: path.relative(global.lx.dataPath, itemPath),
              isDirectory: stat.isDirectory(),
              size: stat.size,
              mtime: stat.mtime.getTime(),
            }
          })
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-cache, no-store, must-revalidate'
          })
          res.end(JSON.stringify({ items }))
        } catch (err: any) {
          res.writeHead(500)
          res.end(JSON.stringify({ error: err.message }))
        }
        return
      }

      // File Management - Download File
      if (pathname === '/api/files/download' && req.method === 'GET') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        const filePath = urlObj.searchParams.get('path') || ''
        const fullPath = path.join(global.lx.dataPath, filePath)

        if (!fullPath.startsWith(global.lx.dataPath)) {
          res.writeHead(403)
          res.end('Forbidden')
          return
        }

        try {
          const content = fs.readFileSync(fullPath)
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': `attachment; filename="${path.basename(fullPath)}"`,
          })
          res.end(content)
        } catch (err) {
          res.writeHead(404)
          res.end('File not found')
        }
        return
      }

      // File Management - Create/Update File
      if (pathname === '/api/files' && (req.method === 'POST' || req.method === 'PUT')) {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        void readBody(req).then(body => {
          try {
            const { path: filePath, content, isDirectory } = JSON.parse(body)
            const fullPath = path.join(global.lx.dataPath, filePath)

            if (!fullPath.startsWith(global.lx.dataPath)) {
              res.writeHead(403)
              res.end('Forbidden')
              return
            }

            if (isDirectory) {
              fs.mkdirSync(fullPath, { recursive: true })
            } else {
              const dir = path.dirname(fullPath)
              if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true })
              }
              fs.writeFileSync(fullPath, content || '')
            }

            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true }))
          } catch (err: any) {
            res.writeHead(500)
            res.end(JSON.stringify({ success: false, message: err.message }))
          }
        })
        return
      }

      // File Management - Delete File
      if (pathname === '/api/files' && req.method === 'DELETE') {
        const auth = req.headers['x-frontend-auth']
        if (auth !== global.lx.config['admin.password']) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }

        void readBody(req).then(body => {
          try {
            const { path: filePath } = JSON.parse(body)
            const fullPath = path.join(global.lx.dataPath, filePath)

            if (!fullPath.startsWith(global.lx.dataPath)) {
              res.writeHead(403)
              res.end('Forbidden')
              return
            }

            const stat = fs.statSync(fullPath)
            if (stat.isDirectory()) {
              fs.rmSync(fullPath, { recursive: true })
            } else {
              fs.unlinkSync(fullPath)
            }

            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ success: true }))
          } catch (err: any) {
            res.writeHead(500)
            res.end(JSON.stringify({ success: false, message: err.message }))
          }
        })
        return
      }

    }

    const endUrl = `/${req.url?.split('/').at(-1) ?? ''}`
    let code
    let msg
    switch (endUrl) {
      case '/hello':
        // 新增：如果禁用了根路径，且当前访问的是根路径 (例如 /hello 而不是 /user/hello)，则拒绝
        if (!global.lx.config['user.enableRoot']) {
          const parts = pathname.split('/').filter(p => p)
          // parts.length <= 1 说明没有用户名部分，只有 'hello'
          if (parts.length <= 1) {
            code = 403
            msg = 'Root access disabled'
            break
          }
        }
        code = 200
        msg = SYNC_CODE.helloMsg
        break
      case '/id':
        // 新增：同上，对 /id 接口也进行同样的检查
        if (!global.lx.config['user.enableRoot']) {
          const parts = pathname.split('/').filter(p => p)
          if (parts.length <= 1) {
            code = 403
            msg = 'Root access disabled'
            break
          }
        }

        code = 200
        msg = SYNC_CODE.idPrefix + getServerId()
        break
      case '/ah':
        let targetUserName

        // 1. 尝试匹配用户路径 /<userName>/ah
        if (global.lx.config['user.enablePath']) {
          const parts = pathname.split('/').filter(p => p)
          // parts 应该是 ['username', 'ah']
          if (parts.length > 1 && parts[parts.length - 1] === 'ah') {
            targetUserName = decodeURIComponent(parts[parts.length - 2])
          }
        }

        // 2. 如果没有匹配到用户名（说明是访问的根路径 /ah，或者 URL 格式不对）
        if (!targetUserName) {
          // 如果未开启根路径模式，则拒绝访问
          if (!global.lx.config['user.enableRoot']) {
            res.writeHead(403)
            res.end('Access denied: Root path access is disabled. Please use /<username>/ah')
            return
          }
          // 如果开启了根路径，targetUserName 保持 undefined，authCode 会遍历尝试所有用户
        }

        // 将 targetUserName 传递给 authCode
        void authCode(req, res, global.lx.config.users, targetUserName)
        break
      default:
        // 如果设置了独立后台路径，兜底拦截根目录访问请求
        if (global.lx.config['admin.path'] && (pathname === '/' || pathname === '/index.html')) {
          code = 404
          msg = 'Not Found'
          break
        }

        // Serve static files
        // If root, serve index.html
        let filePath = path.join(process.cwd(), 'public', pathname === '/' ? 'index.html' : pathname)
        // Prevent directory traversal
        if (!filePath.startsWith(path.join(process.cwd(), 'public'))) {
          code = 403
          msg = 'Forbidden'
          break
        }

        // Check if file exists, if not fall back to 404 handled by serveStatic or check original logic
        if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
          serveStatic(req, res, filePath)
          return
        }

        code = 404
        msg = 'Not Found'
        break
    }
    if (!code) return
    res.writeHead(code)
    res.end(msg)
    })
    } catch (error) {
      if (!res.headersSent) { res.writeHead(400); res.end('Bad Request') }
      else res.destroy()
    }
  })

  wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
  }) as unknown as LX.SocketServer
  global.lx.pauseForRestore = () => {
    scheduler.stopScheduler()
    for (const client of wss?.clients || []) client.close(1013, '数据恢复维护中，请重启服务')
  }

  // WebDAV Sync Progress & Log Broadcast
  if (global.lx.webdavSync) {
    // 移除旧的监听器以防重复添加
    global.lx.webdavSync.removeAllListeners('progress')
    global.lx.webdavSync.removeAllListeners('log')

    global.lx.webdavSync.on('progress', (data: any) => {
      // Broadcast to WebSocket clients
      if (wss) {
        const msg = JSON.stringify({ type: 'webdav_progress', data })
        for (const client of wss.clients) {
          if (client.readyState === WebSocket.OPEN) {
            client.send(msg)
          }
        }
      }
      // Broadcast to SSE clients
      const sseMsg = `data: ${JSON.stringify(data)}\n\n`
      for (const client of sseClients) {
        client.write(sseMsg)
      }
    })

    global.lx.webdavSync.on('log', (log: any) => {
      const data = { type: 'sync_log', log }
      if (wss) {
        const msg = JSON.stringify({ type: 'webdav_log', data })
        for (const client of wss.clients) {
          if (client.readyState === WebSocket.OPEN) {
            client.send(msg)
          }
        }
      }
      const sseMsg = `data: ${JSON.stringify(data)}\n\n`
      for (const client of sseClients) {
        client.write(sseMsg)
      }
    })
  }

  wss.on('connection', function (socket: any, request) {
    if (global.lx.restoreMaintenance) { socket.close(1013, '恢复维护中，请重启服务'); return }
    socket.isReady = false
    socket.moduleReadys = {
      list: false,
      dislike: false,
    }
    socket.feature = {
      list: false,
      dislike: false,
    }
    socket.on('pong', () => {
      socket.isAlive = true
    })

    // const events = new Map<keyof ActionsType, Array<(err: Error | null, data: LX.Sync.ActionSyncType[keyof LX.Sync.ActionSyncType]) => void>>()
    // const events = new Map<keyof LX.Sync.ActionSyncType, Array<(err: Error | null, data: LX.Sync.ActionSyncType[keyof LX.Sync.ActionSyncType]) => void>>()
    // let events: Partial<{ [K in keyof LX.Sync.ActionSyncType]: Array<(data: LX.Sync.ActionSyncType[K]) => void> }> = {}
    let closeEvents: Array<(err: Error) => (void | Promise<void>)> = []
    let disconnected = false
    const msg2call = createMsg2call<LX.Sync.ClientSyncActions>({
      funcsObj: callObj,
      timeout: 120 * 1000,
      sendMessage(data: any) {
        if (disconnected) throw new Error('disconnected')
        void encryptMsg(socket.keyInfo, JSON.stringify(data)).then((data: string) => {
          // console.log('sendData', eventName)
          socket.send(data)
        }).catch(err => {
          syncLog.error('encrypt message error:', err)
          syncLog.error(err.message)
          socket.close(SYNC_CLOSE_CODE.failed)
        })
      },
      onCallBeforeParams(rawArgs: any[]) {
        return [socket, ...rawArgs]
      },
      onError(error: Error, path: string[], groupName: string | null) {
        const name = groupName ?? ''
        const userName = socket.userInfo?.name ?? ''
        const deviceName = socket.keyInfo?.deviceName ?? ''
        syncLog.error(`sync call ${userName} ${deviceName} ${name} ${path.join('.')} error:`, error)
        // if (groupName == null) return
        // // TODO
        // socket.close(SYNC_CLOSE_CODE.failed)
      },
    })
    socket.remote = msg2call.remote
    socket.remoteQueueList = msg2call.createQueueRemote('list')
    socket.remoteQueueDislike = msg2call.createQueueRemote('dislike')
    socket.addEventListener('message', ({ data }: any) => {
      if (typeof data != 'string') return
      void decryptMsg(socket.keyInfo, data).then((data) => {
        let syncData: any
        try {
          syncData = JSON.parse(data)
        } catch (err) {
          syncLog.error('parse message error:', err)
          socket.close(SYNC_CLOSE_CODE.failed)
          return
        }
        msg2call.message(syncData)
      }).catch(err => {
        syncLog.error('decrypt message error:', err)
        syncLog.error(err.message)
        socket.close(SYNC_CLOSE_CODE.failed)
      })
    })
    socket.addEventListener('close', () => {
      const err = new Error('closed')
      try {
        for (const handler of closeEvents) void handler(err)
      } catch (err: any) {
        syncLog.error(err?.message)
      }
      closeEvents = []
      disconnected = true
      msg2call.destroy()
      if (socket.isReady) {
        accessLog.info('deconnection', socket.userInfo.name, socket.keyInfo.deviceName)
        // events = {}
        if (!status.devices.map(d => getUserName(d.clientId)).filter(n => n == socket.userInfo.name).length) handleUnconnection(socket.userInfo.name)
      } else {
        const queryData = new URL(request.url as string, host).searchParams
        accessLog.info('deconnection', queryData.get('i'))
      }
    })
    socket.onClose = function (handler: typeof closeEvents[number]) {
      closeEvents.push(handler)
      return () => {
        closeEvents.splice(closeEvents.indexOf(handler), 1)
      }
    }
    socket.broadcast = function (handler: any) {
      if (!wss) return
      for (const client of wss.clients) handler(client)
    }

    void handleConnection(socket, request)
  })

  httpServer.on('upgrade', function upgrade(request, socket, head) {
    socket.addListener('error', onSocketError)

    // 调用全局定义的 authConnection (在文件顶部约113行已经定义过)
    authConnection(request, (err, success) => {
      // 如果报错或者 success 为 false，则拒绝连接
      if (err || !success) {
        // console.log('Auth failed', err)
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
        socket.destroy()
        return
      }

      socket.removeListener('error', onSocketError)

      // 鉴权通过，升级协议
      // 强制删除压缩扩展头，防止 permessage-deflate 协商导致 "RSV1 must be clear" 错误
      delete request.headers['sec-websocket-extensions']
      wss?.handleUpgrade(request, socket, head, function done(ws) {
        wss?.emit('connection', ws, request)
      })
    })
  })

  const interval = setInterval(() => {
    wss?.clients.forEach(socket => {
      if (socket.isAlive == false) {
        syncLog.info('alive check false:', socket.userInfo.name, socket.keyInfo.deviceName)
        socket.terminate()
        return
      }

      socket.isAlive = false
      socket.ping(noop)
      if (socket.keyInfo.isMobile) socket.send('ping', noop)
    })
  }, 30000)

  wss?.on('close', function close() {
    clearInterval(interval)
  })

  httpServer.on('error', error => {
    console.log(error)
    reject(error)
  })

  httpServer.on('listening', () => {
    const addr = httpServer.address()
    // console.log(addr)
    if (!addr) {
      reject(new Error('address is null'))
      return
    }
    const bind = typeof addr == 'string' ? `pipe ${addr}` : `port ${addr.port}`
    startupLog.info(`Listening on ${ip} ${bind}`)
    resolve(null)
    void registerLocalSyncEvent(wss as LX.SocketServer)
  })

  host = `http://${ip.includes(':') ? `[${ip}]` : ip}:${port}`
  httpServer.listen(port, ip)
  // 启动 OpenList 校验调度器（按 openlist.verifyInterval 周期校验远端可用性）
  startVerifyScheduler()
})

// [Subsonic 独立端口] 在独立监听端口上只暴露 Subsonic API。
// 鉴权复用 subsonic 自身 verifyAuth（subsonic.ts 内部实现）——只有携带合法 Subsonic 凭据(用户/密码/token)的请求才会被处理，
// 未通过鉴权的请求一律返回错误，从而实现「只允许 Subsonic 用户通过」。
const startSubsonicStandaloneServer = () => {
  const subEnabled = global.lx.config['subsonic.enable'] !== false
  const subPort = global.lx.config['subsonic.port']
  // subsonic.standalone 为独立开关；旧配置缺失此键时按默认值(关闭)处理
  const subStandalone = global.lx.config['subsonic.standalone'] ?? false
  if (!subEnabled || !subStandalone || !(typeof subPort === 'number' && subPort > 0)) return

  // 不绑定特定 IP：监听所有网卡，访问控制交由防火墙处理
  const subBindIP = '0.0.0.0'
  const subServer = http.createServer(async (req, res) => {
    if (global.lx.restoreMaintenance) { res.writeHead(503); res.end('恢复维护中，请重启服务'); return }
    // 与主端口一致的 CORS 头，兼容跨域 Subsonic 客户端
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, PATCH, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', '*')
    res.setHeader('Access-Control-Allow-Private-Network', 'true')

    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    try {
      const { subsonicHandler } = require('./integrations/subsonic')
      const urlObj = new URL(req.url ?? '', `http://${req.headers.host}`)

      // [路由守卫] 仅允许 /rest/{method} 形式的 Subsonic API 调用，其余路径一律 404。
      // 真正的 Subsonic 客户端请求形如 /rest/ping.view，会正常进入处理方法；
      // 浏览器裸访问（/、/rest、/rest/ 等）及爬虫请求返回「像资源不存在」的 404：
      // 只给状态码、不附带任何服务器说明文案，避免暴露「这是一个服务器 / 服务在响应」的特征。
      if (!/^\/rest\/.+/.test(urlObj.pathname)) {
        res.writeHead(404)
        res.end()
        return
      }

      // 直接交给 subsonic 处理；handleRequest 内部 verifyAuth 只会放行通过 Subsonic 鉴权的用户
      await subsonicHandler.handleRequest(req, res, urlObj)
    } catch (err: any) {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Internal Server Error')
      }
    }
  })

  subServer.on('error', (err: any) => {
    global.lx.subsonicPortConflict = {
      port: subPort,
      error: err.code === 'EADDRINUSE' ? `端口 ${subPort} 已被占用` : (err.message || '端口绑定失败'),
      time: Date.now(),
    }
    startupLog.error(`Subsonic standalone server failed on ${subBindIP}:${subPort}: ${err.message}`)
    console.error('[Subsonic] 独立服务发生异常:', err)
  })

  subServer.listen(subPort, subBindIP, () => {
    global.lx.subsonicPortConflict = undefined
    startupLog.info(`Subsonic standalone server listening on ${subBindIP}:${subPort}`)
    console.log(`[Subsonic] 独立服务已监听: http://${subBindIP}:${subPort}`)
  })
}

// const handleStopServer = async() => new Promise<void>((resolve, reject) => {
//   if (!wss) return
//   for (const client of wss.clients) client.close(SYNC_CLOSE_CODE.normal)
//   unregisterLocalSyncEvent()
//   wss.close()
//   wss = null
//   httpServer.close((err) => {
//     if (err) {
//       reject(err)
//       return
//     }
//     resolve()
//   })
// })

// export const stopServer = async() => {
//   codeTools.stop()
//   if (!status.status) {
//     status.status = false
//     status.message = ''
//     status.address = []
//     status.code = ''
//     sendStatus(status)
//     return
//   }
//   console.log('stoping sync server...')
//   await handleStopServer().then(() => {
//     console.log('sync server stoped')
//     status.status = false
//     status.message = ''
//     status.address = []
//     status.code = ''
//   }).catch(err => {
//     console.log(err)
//     status.message = err.message
//   }).finally(() => {
//     sendStatus(status)
//   })
// }

let fileMutationSubscribersRegistered = false

const registerFileMutationSubscribers = (): void => {
  if (fileMutationSubscribersRegistered) return
  fileMutationSubscribersRegistered = true

  const isSameDir = (a: string, b: string): boolean => {
    const normA = path.resolve(a)
    const normB = path.resolve(b)
    return process.platform === 'win32'
      ? normA.toLowerCase() === normB.toLowerCase()
      : normA === normB
  }

  // 1. Subsonic 订阅者
  onFileMutation((event: FileMutationEvent) => {
    if (event.kind === 'moved' || event.kind === 'replaced') {
      if (event.source !== 'openlistRenameSync') {
        const crossedRoot = Boolean(event.targetDir && !isSameDir(event.dir, event.targetDir))
        if (!crossedRoot) {
          const audioMoves = event.items
            .filter(item => !item.isLyric && item.oldFilename && item.newFilename)
            .map(item => ({ oldFilename: item.oldFilename!, newFilename: item.newFilename! }))
          if (audioMoves.length > 0) {
            try {
              relocateLocalTracks(event.username, event.dir, audioMoves)
            } catch (err: any) {
              console.warn(`[FileMutationBus] Subsonic 本地曲目迁移失败 (${event.source || event.kind}):`, err?.message || err)
            }
          }
        }
        invalidateLocalCatalog(event.username)
      }
      return
    }
    if (event.kind === 'deleted' || event.kind === 'location_switched') {
      invalidateLocalCatalog(event.username)
    }
  })

  // 2. OpenList 订阅者
  onFileMutation((event: FileMutationEvent) => {
    if (!global.lx?.config?.['openlist.enable']) return
    if (
      event.kind === 'location_switched' &&
      event.targetDir &&
      (event.folder === 'cache' || event.folder === 'music')
    ) {
      try {
        relocateOpenlistBackupRoot(event.username, event.folder, event.dir, event.targetDir)
      } catch (err: any) {
        console.warn('[FileMutationBus] OpenList 备份根路径重定位失败:', err?.message || err)
      }
      return
    }
    if (event.kind === 'deleted' && event.source !== 'clearAllCache') {
      for (const item of event.items) {
        if (item.oldLocalPath) {
          try {
            softDeleteLocalFileByPath(item.oldLocalPath)
          } catch (err: any) {
            console.warn('[FileMutationBus] OpenList 软删除本地文件记录失败:', err?.message || err)
          }
        }
      }
      return
    }
    if (event.kind === 'replaced') {
      const lxAny = global.lx as any
      const folderType = event.folder === 'music' ? 'music' : event.folder === 'cache' ? 'cache' : null
      let notifiedFileCached = false
      for (const item of event.items) {
        if (item.oldLocalPath && item.oldLocalPath !== item.newLocalPath) {
          try {
            softDeleteLocalFileByPath(item.oldLocalPath)
          } catch (err: any) {
            console.warn('[FileMutationBus] OpenList 替换旧文件软删除失败:', err?.message || err)
          }
        }
        if (item.newLocalPath && !item.isLyric && folderType) {
          if (lxAny?.fileCachedUploadListeners?.length) {
            for (const fn of lxAny.fileCachedUploadListeners) {
              try {
                fn({
                  user: event.username || '_open',
                  folderType,
                  localPath: item.newLocalPath,
                  meta: { origin: 'local' },
                })
              } catch (err: any) {
                console.warn('[FileMutationBus] fileCachedUploadListener error:', err?.message || err)
              }
            }
          }
          if (!notifiedFileCached && lxAny?.fileCachedListeners?.length) {
            notifiedFileCached = true
            const info = { username: event.username || '_open', quality: 'unknown', dir: event.targetDir || event.dir }
            for (const fn of lxAny.fileCachedListeners) {
              try {
                fn(info)
              } catch (err: any) {
                console.warn('[FileMutationBus] fileCachedListener error:', err?.message || err)
              }
            }
          }
        }
      }
    }
  })

  // 3. WebDAV 订阅者
  onFileMutation((event: FileMutationEvent) => {
    if (event.kind !== 'moved') return
    if (!global.lx?.config?.['webdav.enable'] || !global.lx?.webdavSync || typeof global.lx.webdavSync.syncMovedFiles !== 'function') {
      return
    }
    const dataRoot = path.resolve(global.lx.dataPath)
    const toRelativeInData = (p?: string): string | null => {
      if (!p) return null
      const resolved = path.resolve(p)
      const rel = path.relative(dataRoot, resolved)
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null
      return rel.replace(/\\/g, '/')
    }
    const webdavMoves: Array<{ oldRelative: string; newRelative: string }> = []
    for (const item of event.items) {
      const oldRelative = toRelativeInData(item.oldLocalPath)
      const newRelative = toRelativeInData(item.newLocalPath)
      if (oldRelative && newRelative && oldRelative !== newRelative) {
        webdavMoves.push({ oldRelative, newRelative })
      }
    }
    if (webdavMoves.length > 0) {
      void global.lx.webdavSync.syncMovedFiles(webdavMoves).catch((err: any) => {
        console.warn(`[FileMutationBus] WebDAV 移动同步失败 (${event.source || event.kind}):`, err?.message || err)
      })
    }
  })
}

export const startServer = async (port: number, ip: string) => {
  // 注册 OpenList 自动同步钩子（供配置保存 / 下载落盘等处调用）
  ;(global.lx as any).scheduleOpenlistSync = scheduleOpenlistSync
  // 订阅 fileCache 的通用「文件落盘」事件，落盘即触发防抖同步（与 fileCache 解耦）
  registerFileCacheSyncHook()
  // 注册统一的 fileMutationBus 下游订阅者（Subsonic / OpenList / WebDAV，幂等只注册一次）
  registerFileMutationSubscribers()
  // Initialize file cache settings from global config
  if (global.lx.config) {
    if (global.lx.config.serverCacheLocation) fileCache.setCacheLocation(global.lx.config.serverCacheLocation)
    global.lx.config['cache.namingPattern'] = fileCache.setNamingPattern(global.lx.config['cache.namingPattern'])
    if (global.lx.config['cache.customNamingTemplate'] !== undefined) {
      global.lx.config['cache.customNamingTemplate'] = fileCache.normalizeCustomNamingTemplate(global.lx.config['cache.customNamingTemplate'])
    }
    if (global.lx.config['cache.downloadDirTemplate'] !== undefined) {
      global.lx.config['cache.downloadDirTemplate'] = fileCache.normalizeDownloadDirTemplate(global.lx.config['cache.downloadDirTemplate'])
    }

    // Background sync cache index for active users
    if (global.lx.config.users) {
      for (const user of global.lx.config.users) {
        void fileCache.syncCacheIndex(user.name)
      }
    }
  }

  // [新增] 注入歌词获取钩子：用于服务器缓存时自动嵌入 USLT 标签
  // SDK 的 getLyric() 返回 { promise, cancel }，必须 await .promise
  fileCache.setLyricFetcher(async (songInfo: any, owner = '_open') => {
    try {
      const result = await resolveSongLyricData(songInfo, owner, lookupLocalLyrics, musicSdk)
      return buildLyrics(result)
    } catch (e: any) {
      console.warn('[Lyric] Download lyric lookup failed:', songInfo.source, songInfo.songmid || songInfo.id, e.message || e)
      return null
    }
  })

  // if (status.status) await handleStopServer()

  startupLog.info(`starting sync server in ${process.env.NODE_ENV == 'production' ? 'production' : 'development'}`)
  let appVersion = 'unknown'
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'))
    if (pkg && pkg.version) appVersion = String(pkg.version)
  } catch { }
  startupLog.info(`LX Music Server version: v${appVersion}`)
  const proxyEnabled = global.lx.config['proxy.all.enabled']
  const proxyAddress = global.lx.config['proxy.all.address']
  console.log(`[网络代理] 音乐 SDK 代理状态: ${proxyEnabled ? `已启用 (${proxyAddress})` : '未启用'}`)
  startupLog.info(`Music SDK Proxy: ${proxyEnabled ? `Enabled (${proxyAddress})` : 'Disabled'}`)
  try {
    await musicSdk.init()
    startupLog.info('musicSdk initialized')
  } catch (err) {
    startupLog.error('musicSdk init failed:', err)
  }

  // 初始化自定义源
  try {
    console.log('[服务] 正在初始化自定义源...')
    // 修改：不传参数，默认加载 open + 所有用户源
    await initUserApis()
    console.log('[服务] 自定义源初始化完成')
  } catch (err: any) {
    console.error('[服务] 初始化自定义源失败:', err.message)
  }

  // [Fix] 服务启动时从 _open 用户 settings.json 读取 serverCacheLocation 并预初始化 fileCache，
  // 避免前端初始化同步时因服务端内存状态（默认 'root'）与持久化设置不一致而触发权限检查返回 403
  try {
    const openUserSpace = getUserSpace('_open')
    const settingsPath = path.join(openUserSpace.dataManage.userDir, File.userSettingsJSON)
    if (fs.existsSync(settingsPath)) {
      const savedSettings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
      if (savedSettings.serverCacheLocation) {
        fileCache.setUserCacheLocation('_open', savedSettings.serverCacheLocation)
        console.log(`[缓存] 从配置恢复服务器缓存路径: ${savedSettings.serverCacheLocation}`)
      }
      if (savedSettings.serverCacheNamingPattern) {
        const normalizedNamingPattern = fileCache.setUserNamingPattern('_open', savedSettings.serverCacheNamingPattern)
        console.log(`[缓存] 从配置恢复缓存文件命名模式: ${normalizedNamingPattern}`)
      }
      if (savedSettings.serverCacheCustomNamingTemplate !== undefined) {
        fileCache.setUserCustomNamingTemplate('_open', savedSettings.serverCacheCustomNamingTemplate)
      }
      if (savedSettings.serverDownloadDirTemplate !== undefined) {
        fileCache.setUserDownloadDirTemplate('_open', savedSettings.serverDownloadDirTemplate)
      }
    }
  } catch (err: any) {
    console.warn('[缓存] 恢复缓存设置失败:', err.message)
  }

  serverDownloadQueue.initialize(async (task, signal) => {
    const apiUsername = task.username === '_open' ? 'open' : task.username
    if (task.cacheUpgrade) {
      signal.throwIfAborted()
      // Use only the provider and identity chosen by the foreground player.
      // The normal queue stays free to switch sources or fall back in quality.
      const songInfo = normalizeSongInfo({ ...task.songInfo })
      if (!canUpgradeForAccount(task.username) || !isSourceSupported(songInfo.source, apiUsername)) {
        throw new Error('Selected catalog is not available for this account')
      }
      const quality = requestedProviderQuality(songInfo.source, task.requestedQuality)
      const resolved = await callUserApiGetMusicUrl(songInfo.source, songInfo, quality,
        apiUsername, undefined, task.enableAutoSwitchApiSource !== false)
      signal.throwIfAborted()
      if (!resolved?.url || !isSameUpgradeTier(resolved.type, task.requestedQuality)) {
        throw new Error('Provider did not return the requested upgrade profile')
      }
      return { url: resolved.url, quality: resolved.type, requestedSource: songInfo.source,
        downloadSource: fileCache.detectDownloadSource(resolved.url, songInfo.source), sourceName: resolved.sourceName }
    }
    const songInfo = normalizeSongInfo(task.songInfo)
    const resolved = await resolveServerSong(songInfo, task.requestedQuality, apiUsername, true)
    return {
      url: resolved.url,
      quality: resolved.quality,
      songInfo: resolved.songInfo,
      requestedSource: resolved.requestedSource,
      downloadSource: resolved.downloadSource,
      sourceName: resolved.sourceName,
    }
  })

  // 注入同步下载引擎的 resolver（低耦合：由此处唯一注入）
  setSongResolver(async (songInfo, quality, username, policy) => {
    const apiUsername = username === '_open' ? 'open' : username
    const resolved = await resolveServerSong(normalizeSongInfo(songInfo), quality, apiUsername, policy ?? true)
    return {
      url: resolved.url,
      quality: resolved.quality,
      songInfo: resolved.songInfo,
    }
  })

  remasterQueue.initialize(async (songInfo, requestedQuality, username) => {
    const apiUsername = username === '_open' ? 'open' : username
    const resolved = await resolveServerSong(songInfo, requestedQuality, apiUsername, true)
    return {
      url: resolved.url,
      quality: resolved.quality,
    }
  })

  await handleStartServer(port, ip).then(async () => {
    // console.log('sync server started')
    status.status = true
    status.message = ''
    if (!global.lx.restoreMaintenance) scheduler.startScheduler()
    status.address = ip == '0.0.0.0' ? getAddress() : [ip]

    // [Subsonic 独立端口] 主端口就绪后启动（独立端口失败不影响主服务）
    startSubsonicStandaloneServer()



    // void generateCode()
    // codeTools.start()
  }).catch(err => {
    console.error('[服务] 启动同步服务异常:', err)
    status.status = false
    status.message = err.message
    status.address = []
    // status.code = ''
  })
  // .finally(() => {
  //   sendStatus(status)
  // })
}

export const getStatus = (): LX.Sync.Status => status

// export const generateCode = async() => {
//   status.code = handleGenerateCode()
//   sendStatus(status)
//   return status.code
// }

export const getDevices = async (userName: string) => {
  const userSpace = getUserSpace(userName)
  return userSpace.getDecices()
}

export const removeDevice = async (userName: string, clientId: string) => {
  if (wss) {
    for (const client of wss.clients) {
      if (client.userInfo?.name == userName && client.keyInfo?.clientId == clientId) client.close(SYNC_CLOSE_CODE.normal)
    }
  }
  const userSpace = getUserSpace(userName)
  await userSpace.removeDevice(clientId)
}

// 缓存滚动清理需要知道哪些播放缓存「从未播放」，据此提前淘汰预加载/试听文件。
// 由 subsonic 播放历史提供（起播与完成都算播放过，避免误删听了半首的歌），fileCache 侧通过钩子读取，避免循环依赖。
;(global.lx as any).getPlayedSongIds = (username: string) => {
  try {
    const list = readScrobbles(username)
    // 没有任何播放记录时返回 null：说明该用户不走 Subsonic 播放上报，不据此加速清理
    if (!list.length) return null
    return new Set(list.map(entry => entry.id))
  } catch {
    return null
  }
}

// Cache-only expiration and size sweeps share backup and index protection.
setTimeout(() => void fileCache.cleanupAllCaches(), 10000)
setInterval(() => void fileCache.cleanupAllCaches(), 12 * 60 * 60 * 1000)
