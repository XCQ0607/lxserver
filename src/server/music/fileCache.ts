import { AsyncLocalStorage } from 'node:async_hooks'
import { collectCacheMediaAsync, cleanupCacheDirectory, CacheUsageGuard } from './cacheCleanup'
import { withRatingIdentityLock } from '../rating/ratingIdentityLock'
import { beginCloudBackup, isCloudRestoreRunning } from '@/utils/backupPolicy'
import { resolveContainedPath } from '../auth/security'
import { serveFile } from '../http/serveFile'
import { getCacheBrowseLocation } from './cacheBrowseLocation'
import { isRemasterStage, remasterStaging } from '../task/remasterStaging'



import fs from 'fs'
import type { Stats } from 'fs'
import path from 'path'
import http from 'http'
import https from 'https'
import crypto from 'crypto'
import { PassThrough } from 'stream'
const { MusicTagger, MetaPicture } = require('music-tag-native')

/**
 * OpenList 同步/下载回填缓存索引的对外封装。
 * 供 openlistBackup 在「下载/双向同步」把远端文件落到本地后登记为缓存条目，
 * 以及在「删除本地文件」时注销缓存条目，使应用能正确识别本地文件是否存在。
 */
export function registerOpenListCacheFile(username: string, item: any, folder: 'cache' | 'music'): void {
  indexManager.update(username, item, folder)
}

export function unregisterOpenListCacheFile(username: string, songId: string, folder: 'cache' | 'music', quality?: string): void {
  indexManager.remove(username, songId, folder, quality)
}
import { buildLyrics, parseLyrics } from '../../utils/lrcTool'
import { formatPlayTime } from '../../utils/common'
import { getUserDirname, getUserSpace } from '../../user'

// --- Cache Naming Patterns ---
// 常量与归一化函数抽出到无副作用模块，便于灾备解析等只读工具按配置复用；
// 这里原样重新导出，既有 import 路径与行为保持不变。
import { CACHE_NAMING_PATTERNS, normalizeNamingPattern } from './cacheNamingPattern'
export { CACHE_NAMING_PATTERNS, normalizeNamingPattern } from './cacheNamingPattern'

let currentNamingPattern = CACHE_NAMING_PATTERNS.SIMPLE
const userNamingPatternMap = new Map<string, string>()

export const setNamingPattern = (pattern: unknown) => {
    currentNamingPattern = normalizeNamingPattern(pattern)
    // 仅更新全局回退值，清空缓存映射以使未自定义用户继承新全局值，绝不覆盖用户已保存的个性化设置
    userNamingPatternMap.clear()
    return currentNamingPattern
}

export const getNamingPattern = () => currentNamingPattern

export const getUserNamingPattern = (username?: string): string => {
    if (isRemasterStage(username)) return remasterStaging.get(username!).namingPattern
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    if (userNamingPatternMap.has(normalizedUsername)) {
        return userNamingPatternMap.get(normalizedUsername)!
    }
    try {
        const userSpace = getUserSpace(normalizedUsername)
        const settingsPath = path.join(userSpace.dataManage.userDir, 'settings.json')
        if (fs.existsSync(settingsPath)) {
            const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
            if (settings && settings.serverCacheNamingPattern) {
                const pat = normalizeNamingPattern(settings.serverCacheNamingPattern)
                userNamingPatternMap.set(normalizedUsername, pat)
                return pat
            }
        }
    } catch (e) { }

    const fallback = normalizeNamingPattern(global.lx?.config?.['cache.namingPattern'] || currentNamingPattern)
    userNamingPatternMap.set(normalizedUsername, fallback)
    return fallback
}

export const setUserNamingPattern = (username: string | undefined, pattern: unknown): string => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const normalizedPattern = normalizeNamingPattern(pattern)
    userNamingPatternMap.set(normalizedUsername, normalizedPattern)
    if (normalizedUsername === '_open') {
        currentNamingPattern = normalizedPattern
    }
    return normalizedPattern
}

// Define the two possible cache roots
export const CACHE_ROOTS = {
    DATA: 'data', // inside global.lx.dataPath (synced)
    ROOT: 'root'  // relative to process.cwd() (not synced)
}

let currentCacheLocation = CACHE_ROOTS.ROOT
const userCacheLocationMap = new Map<string, string>()
const CACHE_LIST_SYNC_TTL = 30 * 1000
const cacheListSyncState: Map<string, { lastSync: number, pending?: Promise<void> }> = new Map()

export const getUserCacheLocation = (username?: string): string => {
    if (isRemasterStage(username)) return CACHE_ROOTS.ROOT
    const browseLocation = getCacheBrowseLocation()
    if (browseLocation) return browseLocation
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    if (userCacheLocationMap.has(normalizedUsername)) {
        return userCacheLocationMap.get(normalizedUsername)!
    }
    try {
        const settingsPath = path.join(global.lx.userPath, getUserDirname(normalizedUsername), 'settings.json')
        if (fs.existsSync(settingsPath)) {
            const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
            if (settings && (settings.serverCacheLocation === CACHE_ROOTS.DATA || settings.serverCacheLocation === CACHE_ROOTS.ROOT)) {
                userCacheLocationMap.set(normalizedUsername, settings.serverCacheLocation)
                return settings.serverCacheLocation
            }
        }
    } catch (e) { }

    const fallback = global.lx?.config?.serverCacheLocation || currentCacheLocation
    userCacheLocationMap.set(normalizedUsername, fallback)
    return fallback
}

export const getCacheLocations = (username?: string): string[] => {
    const primary = getUserCacheLocation(username)
    if (isRemasterStage(username) || getCacheBrowseLocation()) return [primary]
    const secondary = primary === CACHE_ROOTS.DATA ? CACHE_ROOTS.ROOT : CACHE_ROOTS.DATA
    return [primary, secondary]
}

export const invalidateUserCacheLocations = (): void => {
    userCacheLocationMap.clear()
    userNamingPatternMap.clear()
    currentCacheLocation = global.lx?.config?.serverCacheLocation || CACHE_ROOTS.ROOT
    currentNamingPattern = normalizeNamingPattern(global.lx?.config?.['cache.namingPattern'] || CACHE_NAMING_PATTERNS.SIMPLE)
}

export const setUserCacheLocation = (username: string | undefined, location: unknown): string => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    if (location === CACHE_ROOTS.DATA || location === CACHE_ROOTS.ROOT) {
        userCacheLocationMap.set(normalizedUsername, location)
        if (normalizedUsername === '_open') {
            currentCacheLocation = location
        }
        return location
    }
    return getUserCacheLocation(normalizedUsername)
}

// Helper to get actual directory path
// [Unified Enhancement] Cache Progress Tracker
export const cacheProgress: Map<string, { progress: number; status: string; total?: number; received?: number; speed?: number; updatedAt?: number; errorMsg?: string }> = new Map()

export const getProgressKey = (songKey: string, username?: string) => JSON.stringify([username && username !== 'default' ? username : '_open', songKey])
const cacheUsageGuard = new CacheUsageGuard()
const cacheWriteScope = new AsyncLocalStorage<Map<string, () => void>>()
const protectCachePath = (file: string) => {
    const scope = cacheWriteScope.getStore()
    const resolved = path.resolve(file)
    if (scope && !scope.has(resolved)) scope.set(resolved, cacheUsageGuard.acquire(file))
}
const DEFAULT_MAX_CONCURRENT_DOWNLOADS = 2
const MIN_CONCURRENT_DOWNLOADS = 1
const MAX_CONCURRENT_DOWNLOADS_LIMIT = 8
const MAX_COVER_BYTES = 10 * 1024 * 1024
const parseMaxConcurrentDownloads = (raw?: string): number => {
    const parsed = Number.parseInt(String(raw ?? ''), 10)
    if (!Number.isFinite(parsed)) return DEFAULT_MAX_CONCURRENT_DOWNLOADS
    return Math.min(MAX_CONCURRENT_DOWNLOADS_LIMIT, Math.max(MIN_CONCURRENT_DOWNLOADS, parsed))
}
const getMaxConcurrentDownloads = (): number => parseMaxConcurrentDownloads(
    typeof process !== 'undefined' ? process.env?.LX_MAX_CONCURRENT_CACHE_DOWNLOADS : undefined,
)
const createDownloadSemaphore = (getLimit: () => number) => {
    let active = 0
    const waiters: Array<{
        resolve: (release: () => void) => void
        reject: (err: Error) => void
        cleanup: () => void
    }> = []

    const createRelease = () => {
        let released = false
        return () => {
            if (released) return
            released = true
            active = Math.max(0, active - 1)
            drain()
        }
    }

    const drain = () => {
        const limit = getLimit()
        while (active < limit && waiters.length > 0) {
            const next = waiters.shift()!
            next.cleanup()
            active++
            next.resolve(createRelease())
        }
    }

    const acquire = (signal?: AbortSignal): Promise<() => void> => {
        if (signal?.aborted) return Promise.reject(new Error('Aborted'))
        const limit = getLimit()
        if (active < limit) {
            active++
            return Promise.resolve(createRelease())
        }
        return new Promise<() => void>((resolve, reject) => {
            const onAbort = () => {
                const idx = waiters.indexOf(entry)
                if (idx !== -1) waiters.splice(idx, 1)
                cleanup()
                reject(new Error('Aborted'))
            }
            const cleanup = () => {
                if (signal) signal.removeEventListener('abort', onAbort)
            }
            const entry = { resolve, reject, cleanup }
            waiters.push(entry)
            if (signal) {
                signal.addEventListener('abort', onAbort, { once: true })
                if (signal.aborted) onAbort()
            }
        })
    }

    return {
        acquire,
        getStats: () => ({ active, queued: waiters.length, limit: getLimit() }),
    }
}
const downloadSemaphore = createDownloadSemaphore(getMaxConcurrentDownloads)
const downloadJobs = new Map<string, { promise: Promise<void>; signature: string }>()
export {
    MAX_COVER_BYTES,
    parseMaxConcurrentDownloads,
    getMaxConcurrentDownloads,
    createDownloadSemaphore,
}
export const getDownloadConcurrencyStats = () => downloadSemaphore.getStats()
const expireProgress = (key: string) => {
    const value = cacheProgress.get(key)
    setTimeout(() => { if (cacheProgress.get(key) === value) cacheProgress.delete(key) }, 30000).unref()
}


// [New] Active Cache Tasks Tracker: username -> [ { songKey, controller } ]
export const activeTasks: Map<string, Array<{ songKey: string, controller: AbortController }>> = new Map()

// [新增] 歌词获取钩子：由 server.ts 在启动时注入，避免 fileCache 直接依赖 musicSdk
// 调用时会通过 /api/music/lyric 接口逻辑（先查本地 .lrc 缓存，再去源站）获取歌词文本
type LyricFetcher = (songInfo: any, username?: string) => Promise<string | null>
let _lyricFetcher: LyricFetcher | null = null
export const setLyricFetcher = (fn: LyricFetcher) => { _lyricFetcher = fn }

export const getCacheDir = (username?: string, isOnlyDownload?: boolean, location?: string, createDirectory = true) => {
    if (isRemasterStage(username)) return remasterStaging.directory(username!, isOnlyDownload ? 'music' : 'cache')
    const userDirName = (username && username !== '_open' && username !== 'default') ? username : '_open'

    const folderName = isOnlyDownload ? 'music' : 'cache'
    const loc = location || getUserCacheLocation(userDirName)
    let baseDir = ''
    if (loc === CACHE_ROOTS.DATA) {
        baseDir = path.join(global.lx.dataPath, folderName)
    } else {
        baseDir = path.join(process.cwd(), folderName)
    }

    const fullPath = path.join(baseDir, userDirName)
    if (createDirectory && !fs.existsSync(fullPath)) {
        fs.mkdirSync(fullPath, { recursive: true })
    }
    return fullPath
}

export const getCoverCacheDir = (username: string) => {
    if (isRemasterStage(username)) return remasterStaging.directory(username, 'covers')
    const baseDir = path.join(global.lx.dataPath, 'runtime', 'cover_cache')
    const userDirName = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const fullPath = path.join(baseDir, userDirName)
    if (!fs.existsSync(fullPath)) {
        fs.mkdirSync(fullPath, { recursive: true })
    }
    return fullPath
}

// --- Cache Index Manager ---
export interface CacheItem {
    id: string
    songmid?: string
    name: string
    singer: string
    album: string
    albumId?: string
    img?: string
    interval?: string
    source: string
    requestedSource?: string
    downloadSource?: string
    sourceName?: string
    origin?: 'openlist' | 'platform' | 'local'
    quality: string
    filename: string
    folder: string // 'cache' or 'music'
    subPath?: string // [New] Relative path within the folder (e.g. 'Pop/2024')
    mtime: number
    size: number
    lyricFilename?: string
    ext: string
    hasCover?: boolean
    coverType?: 'embedded' | 'cached' | 'remote' | 'none'
    hasLyric?: boolean
    hasEmbedLyric?: boolean
    audioContainer?: string
    metadataWritable?: boolean
    metadataError?: string
    embedLyricError?: string
    coverCheckedVersion?: number
    coverCheckedMtime?: number
    coverCheckedSize?: number
    bitrate?: number
    sampleRate?: number
    bitDepth?: number
    // Capture identity is bound to the resolved provider ID. Its names and
    // duration are not independently verified cross-provider metadata.
    readThrough?: true
    // 各平台原生标识（tx 的 mid/strMediaMid、kg 的 hash、wy 的 songId 等），
    // 规范化 ID 无法反推它们，缺了就没法从缓存条目还原出可解析的歌曲对象
    nativeIds?: Record<string, string>
}

export type CacheFolder = 'cache' | 'music'

export const READ_THROUGH_CACHE_FILENAME = /^lx-readthrough-[a-f0-9]{32}\.(?:mp3|flac)$/
const CACHE_UPGRADE_FILENAME = /^lx-upgrade-[a-f0-9]{32}\.(?:mp3|flac)$/
export const READ_THROUGH_STAGING_DIR = '.lx-read-through'

export interface RemoveCacheFileResult {
    deleted: boolean
    folder?: CacheFolder
}

export interface DownloadProvenance {
    requestedSource?: string
    downloadSource?: string
    sourceName?: string
    /** 用户显式发起的下载（而非播放预加载/探测）。备份侧据此跳过「仅播放过才上传」的过滤。 */
    explicitDownload?: boolean
}

class CacheIndexManager {
    private indexes: Map<string, Map<string, CacheItem>> = new Map() // "location:username:folder" -> (songId -> CacheItem)
    private playbackRevisions = new WeakMap<ReadonlyMap<string, CacheItem>, number>()

    private getIndexFile(username: string, folder: 'cache' | 'music', location?: string, createDirectory = true) {
        const userDir = getCacheDir(username, folder === 'music', location, createDirectory)
        const fileName = folder === 'music' ? 'music_index.json' : 'cache_index.json'
        return path.join(userDir, fileName)
    }

    private getKey(username: string, folder: 'cache' | 'music', location?: string) {
        const loc = isRemasterStage(username) ? CACHE_ROOTS.ROOT : location || getUserCacheLocation(username)
        return `${loc}:${username}:${folder}`
    }

    load(username: string, folder: 'cache' | 'music', location?: string, createDirectory = true) {
        const loc = location || getUserCacheLocation(username)
        const key = this.getKey(username, folder, loc)
        const cached = this.indexes.get(key)
        if (cached) return cached
        if (isRemasterStage(username)) {
            const index = new Map(Object.entries(remasterStaging.readIndex(username, folder)))
            this.indexes.set(key, index)
            return index
        }
        const file = this.getIndexFile(username, folder, loc, createDirectory)
        if (fs.existsSync(file)) {
            try {
                const data = JSON.parse(fs.readFileSync(file, 'utf-8'))
                this.indexes.set(key, new Map(Object.entries(data)))
            } catch (e) {
                this.indexes.set(key, new Map())
            }
        } else {
            this.indexes.set(key, new Map())
        }
        return this.indexes.get(key)!
    }

    save(username: string, folder: 'cache' | 'music', location?: string) {
        const loc = location || getUserCacheLocation(username)
        const key = this.getKey(username, folder, loc)
        const index = this.indexes.get(key)
        if (!index) return

        this.playbackRevisions.set(index, (this.playbackRevisions.get(index) || 0) + 1)
        if (global.lx?.restoreMaintenance) return

        if (isRemasterStage(username)) {
            remasterStaging.writeIndex(username, folder, Object.fromEntries(index))
            return
        }

        const file = this.getIndexFile(username, folder, loc)
        const temp = `${file}.${crypto.randomBytes(8).toString('hex')}.tmp`
        try {
            const data = Object.fromEntries(index)
            fs.writeFileSync(temp, JSON.stringify(data))
            fs.renameSync(temp, file)
        } catch (e) {
            try { fs.unlinkSync(temp) } catch { /* ignore */ }
            console.error(`[缓存索引] 保存索引文件失败 (${key}):`, e)
        }
    }

    private makeDisambiguatedKey(index: Map<string, CacheItem>, baseKey: string, filename: string, reservedKeys?: Set<string>): string {
        const digest = crypto.createHash('sha256').update(filename).digest('hex')
        for (let len = 8; len <= digest.length; len += 4) {
            const candidate = `${baseKey}#${digest.slice(0, len)}`
            const existing = index.get(candidate)
            if (!reservedKeys?.has(candidate) && (!existing || existing.filename === filename)) {
                return candidate
            }
        }
        let seq = 1
        while (true) {
            const candidate = `${baseKey}#${digest.slice(0, 8)}_${seq++}`
            const existing = index.get(candidate)
            if (!reservedKeys?.has(candidate) && (!existing || existing.filename === filename)) {
                return candidate
            }
        }
    }

    resolveEntryKey(index: Map<string, CacheItem>, baseKey: string, filename: string, oldKey?: string, reservedKeys?: Set<string>): string {
        if (oldKey && (oldKey === baseKey || oldKey.startsWith(`${baseKey}#`)) && !reservedKeys?.has(oldKey)) {
            const existingAtOld = index.get(oldKey)
            if (!existingAtOld || existingAtOld.filename === filename) return oldKey
        }
        const existingAtBase = index.get(baseKey)
        if (!reservedKeys?.has(baseKey) && (!existingAtBase || existingAtBase.filename === filename)) {
            return baseKey
        }
        return this.makeDisambiguatedKey(index, baseKey, filename, reservedKeys)
    }

    get(username: string, songId: string, folder: 'cache' | 'music', quality?: string, exact: boolean = false, location?: string, createDirectory = true) {
        const key = this.getKey(username, folder, location)
        const index = this.indexes.get(key) || this.load(username, folder, location, createDirectory)
        if (quality) {
            const exactKey = `${songId}_${quality}`
            const item = index.get(exactKey)
            if (item) return item
            const exactPrefix = `${exactKey}#`
            for (const [k, candidate] of index.entries()) {
                if (k.startsWith(exactPrefix)) return candidate
            }
            // exact 模式：精确匹配失败则不 fallback，直接返回 undefined
            if (exact) return undefined
        }
        // Fallback: 非精确模式下扫描同 ID 的任意质量
        const prefix = `${songId}_`
        for (const [k, item] of index.entries()) {
            if (k === songId || k.startsWith(prefix)) return item
        }
        return undefined
    }

    // Keep the read-through path distinct from ordinary downloads: a completed
    // capture may add a variant or atomically repair metadata for a missing,
    // empty or truncated same-key cache file. Never overwrite/delete media,
    // and never replace an entry whose existing file remains usable.
    publishNew(username: string, item: CacheItem, folder: CacheFolder, location?: string,
        { replaceUnavailable = true }: { replaceUnavailable?: boolean } = {}): boolean {
        if (isRemasterStage(username) || isCloudRestoreRunning()) return false
        const loc = location || getUserCacheLocation(username)
        const index = this.load(username, folder, loc, false)
        const itemKey = `${item.id}_${item.quality}`
        const previous = index.get(itemKey)
        if (previous) {
            if (!replaceUnavailable) return false
            try {
                const directory = getCacheDir(username, folder === 'music', loc, false)
                const oldPath = resolveContainedPath(directory, previous.filename)
                const old = fs.lstatSync(oldPath)
                if (!old.isFile() || (old.size > 0 && (!previous.size || old.size >= previous.size))) return false
            } catch (error: any) {
                // Only proven missing files can be repaired. Permission/path errors fail closed.
                if (error.code !== 'ENOENT') return false
            }
        }

        const file = this.getIndexFile(username, folder, loc, false)
        let temp: string | undefined
        try {
            let stat: Stats | undefined
            try { stat = fs.lstatSync(file) } catch (error: any) {
                if (error.code !== 'ENOENT') throw error
            }
            if (stat) {
                // load() accepts an empty map on corruption. Do not silently
                // persist that fallback over the old on-disk index.
                if (!stat.isFile()) return false
                if (index.size === 0 && stat.size > 0) {
                    const disk = JSON.parse(fs.readFileSync(file, 'utf8'))
                    if (!disk || typeof disk !== 'object' || Array.isArray(disk) ||
                        Object.keys(disk).some(key => !index.has(key) || !disk[key] || typeof disk[key] !== 'object' || Array.isArray(disk[key]))) return false
                }
            }

            const snapshot = Object.fromEntries(index)
            snapshot[itemKey] = item
            const name = `${file}.${crypto.randomBytes(16).toString('hex')}.tmp`
            const fd = fs.openSync(name, 'wx', stat ? stat.mode & 0o777 : 0o600)
            temp = name
            try {
                fs.writeFileSync(fd, JSON.stringify(snapshot))
                fs.fsyncSync(fd)
            } finally {
                fs.closeSync(fd)
            }
            fs.renameSync(temp, file)
            temp = undefined
            index.set(itemKey, item)
            this.playbackRevisions.set(index, (this.playbackRevisions.get(index) || 0) + 1)
            return true
        } catch {
            return false
        } finally {
            if (temp) try { fs.unlinkSync(temp) } catch { /* only clean our own temp file */ }
        }
    }

    update(username: string, item: CacheItem, folder: 'cache' | 'music', location?: string) {
        const key = this.getKey(username, folder, location)
        const index = this.indexes.get(key) || this.load(username, folder, location)
        const baseKey = `${item.id}_${item.quality || 'unknown'}`
        let existingKey: string | undefined
        if (item.filename) {
            for (const [k, candidate] of index.entries()) {
                if (candidate.filename === item.filename) {
                    existingKey = k
                    break
                }
            }
        }
        const targetKey = item.filename
            ? this.resolveEntryKey(index, baseKey, item.filename, existingKey)
            : baseKey
        if (existingKey && existingKey !== targetKey) {
            index.delete(existingKey)
        }
        index.set(targetKey, item)
        this.save(username, folder, location)
    }

    removeByFilename(username: string, filename: string, folder: 'cache' | 'music', location?: string) {
        const key = this.getKey(username, folder, location)
        const index = this.indexes.get(key) || this.load(username, folder, location)
        let deleted = false
        for (const [k, item] of Array.from(index.entries())) {
            if (item.filename === filename) {
                index.delete(k)
                deleted = true
            }
        }
        if (deleted) this.save(username, folder, location)
        return deleted
    }

    remove(username: string, songId: string, folder: 'cache' | 'music', quality?: string, location?: string) {
        const key = this.getKey(username, folder, location)
        const index = this.indexes.get(key) || this.load(username, folder, location)
        if (quality) {
            const exactKey = `${songId}_${quality}`
            const exactPrefix = `${exactKey}#`
            let deleted = index.delete(exactKey)
            for (const k of Array.from(index.keys())) {
                if (k.startsWith(exactPrefix)) {
                    index.delete(k)
                    deleted = true
                }
            }
            if (deleted) this.save(username, folder, location)
            return deleted
        }
        // Legacy or bulk remove by ID
        let deleted = false
        const prefix = `${songId}_`
        for (const k of Array.from(index.keys())) {
            if (k === songId || k.startsWith(prefix)) {
                index.delete(k)
                deleted = true
            }
        }
        if (deleted) this.save(username, folder, location)
        return deleted
    }

    getAll(username: string, folder: 'cache' | 'music', location?: string, createDirectory = true) {
        return Array.from((this.indexes.get(this.getKey(username, folder, location)) || this.load(username, folder, location, createDirectory)).values())
    }

    getPlaybackIndex(username: string, folder: CacheFolder, location?: string) {
        const loc = location || getUserCacheLocation(username)
        const index: ReadonlyMap<string, CacheItem> = this.load(username, folder, loc, false)
        return { index, revision: this.playbackRevisions.get(index) || 0, directory: getCacheDir(username, folder === 'music', loc, false) }
    }

    discard(username: string, folder: 'cache' | 'music', location?: string) {
        this.indexes.delete(this.getKey(username, folder, location))
    }
}

export const indexManager = new CacheIndexManager()

const COVER_CHECK_VERSION = 4

const getCoverCacheHash = (filename: string, stats?: Stats) => {
    const version = stats ? `${stats.size}:${stats.mtimeMs}` : ''
    return crypto.createHash('md5').update(`${filename}:${version}`).digest('hex')
}

const getCoverCachePaths = (filename: string, username: string, stats?: Stats) => {
    const hash = getCoverCacheHash(filename, stats)
    const coverCacheDir = getCoverCacheDir(username)
    return {
        binPath: path.join(coverCacheDir, `${hash}.bin`),
        mimePath: path.join(coverCacheDir, `${hash}.mime`),
    }
}

const detectImageMime = (data: Buffer | Uint8Array) => {
    const buffer = Buffer.from(data)
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg'
    if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
    if (buffer.length >= 6 && ['GIF87a', 'GIF89a'].includes(buffer.subarray(0, 6).toString('ascii'))) return 'image/gif'
    if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
    if (buffer.length >= 2 && buffer.subarray(0, 2).toString('ascii') === 'BM') return 'image/bmp'
    return null
}

const readCoverCache = (filename: string, username: string, stats?: Stats) => {
    try {
        const { binPath, mimePath } = getCoverCachePaths(filename, username, stats)
        if (!fs.existsSync(binPath) || !fs.existsSync(mimePath)) return null
        const data = fs.readFileSync(binPath)
        const mime = detectImageMime(data)
        if (mime) return { data, mime }
    } catch (e) { }
    return null
}

const hasCachedCover = (filename: string, username: string, stats?: Stats) => {
    return !!readCoverCache(filename, username, stats)
}

/**
 * 重命名音频时迁移外部封面缓存：缓存文件名由「原文件名 + 原 stats」哈希得出，
 * 改名后必须按新文件名与新 stats 重写，否则封面丢失。仅操作缓存，不改音频文件。
 */
export const migrateCoverCacheOnRename = (
    oldFilename: string, newFilename: string, username: string,
    oldStats?: Stats, newStats?: Stats,
) => {
    if (oldFilename === newFilename) return
    const cover = readCoverCache(oldFilename, username, oldStats)
    if (cover) writeCoverCache(newFilename, username, cover.data, cover.mime, newStats)
}

const writeCoverCache = (filename: string, username: string, data: Buffer | Uint8Array, mime: string, stats?: Stats) => {
    const coverData = Buffer.from(data)
    const detectedMime = detectImageMime(coverData)
    if (!detectedMime) return false
    const { binPath, mimePath } = getCoverCachePaths(filename, username, stats)
    fs.writeFileSync(binPath, coverData)
    fs.writeFileSync(mimePath, detectedMime || mime || 'image/jpeg')
    return true
}

const resolveCacheRelativePath = (dir: string, filename: string) => {
    const root = path.resolve(dir)
    const resolved = path.resolve(root, filename)
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
        return null
    }
    return resolved
}

const hasValidPictureData = (picture: any) => {
    if (!picture || !picture.data) return false
    try {
        return !!detectImageMime(Buffer.from(picture.data))
    } catch (e) {
        return false
    }
}

const hasValidEmbeddedCover = (pictures: any) => {
    return Array.isArray(pictures) && pictures.some(hasValidPictureData)
}

const isPlaceholderCoverUrl = (url: any) => {
    return typeof url === 'string' && /\/T002R\d+x\d+M000\.jpg(?:$|\?)/.test(url)
}

const hasUsableRemoteCover = (url: any) => typeof url === 'string' && /^https?:\/\//i.test(url) && !isPlaceholderCoverUrl(url)

const detectAudioContainer = (filePath: string) => {
    try {
        const fd = fs.openSync(filePath, 'r')
        const buffer = Buffer.alloc(16)
        const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, 0)
        fs.closeSync(fd)
        const head = buffer.subarray(0, bytesRead)
        if (head.subarray(0, 3).toString('ascii') === 'ID3' || (head.length >= 2 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0)) return 'mp3'
        if (head.subarray(0, 4).toString('ascii') === 'fLaC') return 'flac'
        if (head.subarray(0, 4).toString('ascii') === 'OggS') return 'ogg'
        if (head.subarray(0, 4).toString('ascii') === 'RIFF' && head.subarray(8, 12).toString('ascii') === 'WAVE') return 'wav'
        if (head.length >= 12 && head.subarray(4, 8).toString('ascii') === 'ftyp') return 'mp4'
        if (head.subarray(0, 4).toString('ascii') === 'MAC ') return 'ape'
        if (head[0] === 0x7b) return 'encrypted'
        return 'unknown'
    } catch (e) {
        return 'unknown'
    }
}

const getMetadataUnsupportedMessage = (container: string) => (
    container === 'encrypted'
        ? '音频为加密或非标准容器，无法写入封面和歌词标签'
        : '当前音频容器不支持写入封面和歌词标签'
)

export const getAudioMetadataUnsupportedStatus = (filePath: string) => {
    const audioContainer = detectAudioContainer(filePath)
    return {
        audioContainer,
        metadataWritable: false,
        error: getMetadataUnsupportedMessage(audioContainer),
    }
}

const readEmbeddedTagState = (filePath: string): { hasEmbeddedCover: boolean; hasEmbedLyric: boolean } => {
    let tagger: any
    try {
        tagger = new MusicTagger()
        tagger.loadPath(filePath)
        const hasEmbeddedCover = hasValidEmbeddedCover(tagger.pictures)
        const lyricsInTag = tagger.lyrics
        const hasEmbedLyric = !!(lyricsInTag && lyricsInTag.trim().length > 10)
        return { hasEmbeddedCover, hasEmbedLyric }
    } catch (e) {
        return { hasEmbeddedCover: false, hasEmbedLyric: false }
    } finally {
        try { if (tagger) tagger.dispose() } catch (e) { }
    }
}

const readEmbeddedCoverState = (filePath: string) => {
    let tagger: any
    try {
        tagger = new MusicTagger()
        tagger.loadPath(filePath)
        return hasValidEmbeddedCover(tagger.pictures)
    } catch (e) {
        return false
    } finally {
        try { if (tagger) tagger.dispose() } catch (e) { }
    }
}

export const embedLyricsIntoFile = (filePath: string, lyricText: string) => {
    const audioContainer = detectAudioContainer(filePath)
    let tagger: any
    try {
        tagger = new MusicTagger()
        tagger.loadPath(filePath)
        tagger.lyrics = lyricText
        tagger.save()
    } catch (e: any) {
        return {
            success: false,
            hasEmbedLyric: false,
            audioContainer,
            metadataWritable: false,
            error: getMetadataUnsupportedMessage(audioContainer),
        }
    } finally {
        try { if (tagger) tagger.dispose() } catch (e) { }
    }

    let verifyTagger: any
    try {
        verifyTagger = new MusicTagger()
        verifyTagger.loadPath(filePath)
        const embeddedLyrics = verifyTagger.lyrics
        const hasEmbedLyric = !!(embeddedLyrics && embeddedLyrics.trim().length > 10)
        return {
            success: hasEmbedLyric,
            hasEmbedLyric,
            audioContainer,
            metadataWritable: true,
            error: hasEmbedLyric ? undefined : '歌词标签写入后校验失败，已保留外置歌词文件',
        }
    } catch (e: any) {
        return {
            success: false,
            hasEmbedLyric: false,
            audioContainer,
            metadataWritable: false,
            error: getMetadataUnsupportedMessage(audioContainer),
        }
    } finally {
        try { if (verifyTagger) verifyTagger.dispose() } catch (e) { }
    }
}

// Ensure directory exists
const ensureDir = (username?: string, isOnlyDownload?: boolean) => {
    const dir = getCacheDir(username, isOnlyDownload)
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true })
    }
    return dir
}

// Safe rename: try rename, fall back to copy+unlink if rename fails (cross-device, permissions, etc.)
const safeRenameSync = (src: string, dst: string) => {
    try {
        fs.renameSync(src, dst)
        return true
    } catch (err) {
        try {
            fs.copyFileSync(src, dst)
            fs.unlinkSync(src)
            return true
        } catch (err2) {
            throw err // keep original error context
        }
    }
}

/**
 * 规范化歌曲 ID：确保带上 source 前缀，与索引中的 Key 保持一致
 */
export const normalizeSongId = (songInfo: any): string => {
    let id = String(songInfo.songmid || songInfo.songId || songInfo.id || '')
    const source = songInfo.source || 'unknown'
    if (id && !id.includes('_') && source !== 'unknown') {
        id = `${source}_${id}`
    }
    return id
}

/**
 * Extract rich metadata from Lx songInfo object
 */
// 各平台解析音源时要用的原生标识字段；normalizeSongId 会把它们统一成 "source_原生ID"，
// 反向拆不出来，所以缓存/下载条目落索引时必须原样留一份
const NATIVE_ID_KEYS = ['hash', 'hashMid', 'mid', 'strMediaMid', 'songId', 'songmid', 'sid',
    'copyrightId', 'mediaMid', 'albumMid', 'albumId', 'singerId', 'otherSource']

export const extractNativeIds = (songInfo: any): Record<string, string> | undefined => {
    if (!songInfo) return undefined
    const meta = songInfo.meta || {}
    const out: Record<string, string> = {}
    for (const key of NATIVE_ID_KEYS) {
        const value = songInfo[key] !== undefined && songInfo[key] !== null && songInfo[key] !== ''
            ? songInfo[key]
            : (meta[key] !== undefined && meta[key] !== null && meta[key] !== '' ? meta[key] : null)
        if (value !== null) out[key] = String(value)
    }
    return Object.keys(out).length > 0 ? out : undefined
}

export const extractSongMetadata = (songInfo: any) => {
    const meta = songInfo.meta || {}
    const id = normalizeSongId(songInfo)
    return {
        id: id,
        name: songInfo.name || meta.songName || 'Unknown',
        singer: songInfo.singer || meta.singerName || 'Unknown',
        album: songInfo.albumName || meta.albumName ||
            (typeof songInfo.album === 'string' ? songInfo.album : songInfo.album?.name) || '',
        albumId: String(songInfo.albumId || meta.albumId || ''),
        img: songInfo.img || meta.picUrl || '',
        interval: songInfo.interval || meta.interval || '',
        source: songInfo.source || 'unknown'
    }
}

/**
 * Detect quality tag from bitrate and file metadata
 */
const detectQualityFromBitrate = (bitrate: number | undefined, ext: string, tagger?: any): LX.Quality => {
    const nativeQuality = String(tagger?.quality || '').toLowerCase()
    const isLossless = ext === '.flac' || ext === '.wav' || ext === '.ape' || nativeQuality === 'sq' || nativeQuality === 'hires'
    const br = bitrate || 0 // Already in kbps from music-tag-native

    if (isLossless) {
        const bitDepth = tagger?.bitDepth || 16
        const sampleRate = tagger?.sampleRate || 44100

        if (br > 4500 || sampleRate > 96000) return 'master' as LX.Quality
        if (br > 1000 || bitDepth > 16 || sampleRate > 48000) return 'flac24bit'
        return 'flac'
    }

    // Lossy formats (mp3, m4a, etc.)
    if (br >= 240) return '320k'
    if (br >= 170) return '192k'
    return '128k'
}

const losslessQualitySet = new Set(['flac', 'flac24bit', 'hires', 'atmos', 'atmos_plus', 'master', 'ape', 'wav'])

const isClearlyLossyAudio = (container: string, tagger?: any) => {
    const nativeQuality = String(tagger?.quality || '').toLowerCase()
    return nativeQuality === 'hq' || container === 'mp3' || container === 'ogg'
}

const resolveInspectedQuality = (requestedQuality: string | undefined, detectedQuality: string, container: string, tagger?: any) => {
    if (isClearlyLossyAudio(container, tagger)) return detectedQuality
    if (requestedQuality && losslessQualitySet.has(requestedQuality)) return requestedQuality
    return detectedQuality
}

const needsQualityCorrection = (quality: string | undefined, container: string) => (
    !!quality && losslessQualitySet.has(quality) && (container === 'mp3' || container === 'ogg')
)

export const parseDurationSeconds = (value: unknown): number => {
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
    if (parts.some(p => !Number.isFinite(p))) return 0
    if (parts.length === 2) return Math.round(parts[0] * 60 + parts[1])
    if (parts.length === 3) return Math.round(parts[0] * 3600 + parts[1] * 60 + parts[2])
    return 0
}

const inspectAudioFile = (filePath: string, requestedQuality?: string) => {
    const audioContainer = detectAudioContainer(filePath)
    const ext = audioContainer === 'unknown' || audioContainer === 'encrypted'
        ? path.extname(filePath).toLowerCase()
        : `.${audioContainer === 'mp4' ? 'm4a' : audioContainer}`
    let tagger: any
    try {
        tagger = new MusicTagger()
        tagger.loadPath(filePath)
        const bitrate = Number(tagger.bitRate) || undefined
        const detectedQuality = detectQualityFromBitrate(bitrate, ext, tagger)
        const duration = Number(tagger.duration) || undefined
        return {
            audioContainer,
            extension: ext,
            quality: resolveInspectedQuality(requestedQuality, detectedQuality, audioContainer, tagger),
            bitrate,
            sampleRate: Number(tagger.sampleRate) || undefined,
            bitDepth: Number(tagger.bitDepth) || undefined,
            duration,
        }
    } catch (e) {
        const detectedQuality = detectQualityFromBitrate(undefined, ext)
        return {
            audioContainer,
            extension: ext,
            quality: needsQualityCorrection(requestedQuality, audioContainer) ? detectedQuality : (requestedQuality || detectedQuality),
            bitrate: undefined,
            sampleRate: undefined,
            bitDepth: undefined,
            duration: undefined,
        }
    } finally {
        try { if (tagger) tagger.dispose() } catch (e) { }
    }
}

export const detectDownloadSource = (rawUrl: string, fallbackSource?: string) => {
    let value = String(rawUrl || '').toLowerCase()
    try { value = decodeURIComponent(value) } catch (e) { }

    const sourcePatterns: Array<[string, RegExp]> = [
        ['kw', /(?:^|[./])(?:kuwo\.cn|kuwo\.com)(?:[/:?]|$)/],
        ['wy', /(?:^|[./])(?:music\.126\.net|music\.163\.com|163yun\.com)(?:[/:?]|$)/],
        ['tx', /(?:^|[./])(?:qqmusic\.qq\.com|music\.tc\.qq\.com|stream\.qqmusic\.qq\.com)(?:[/:?]|$)/],
        ['kg', /(?:^|[./])(?:kugou\.com|kugou\.net)(?:[/:?]|$)/],
        ['mg', /(?:^|[./])(?:migu\.cn|miguvideo\.com|cmvideo\.cn)(?:[/:?]|$)/],
    ]
    for (const [source, pattern] of sourcePatterns) {
        if (pattern.test(value)) return source
    }
    return fallbackSource || undefined
}

// Generate consistent filename based on pattern with collision handling
export const getFileName = (songInfo: any, quality?: string, isOnlyDownload?: boolean, username?: string, namingPattern?: string) => {
    const sanitizeFilename = (str: any) => String(str || '').replace(/[\\/:*?"<>|]/g, '_')

    const id = normalizeSongId(songInfo)
    const source = songInfo.source || 'unknown'
    const q = quality || songInfo.quality || 'unknown'
    const nameStr = sanitizeFilename(songInfo.name || 'Unknown')
    const singerStr = sanitizeFilename(songInfo.singer || 'Unknown')
    const albumValue = songInfo.albumName || songInfo.meta?.albumName ||
        (typeof songInfo.album === 'string' ? songInfo.album : songInfo.album?.name) ||
        'Unknown Album'
    const albumStr = sanitizeFilename(albumValue)

    const pattern = namingPattern ? normalizeNamingPattern(namingPattern) : getUserNamingPattern(username)

    let baseName = ''
    if (pattern === CACHE_NAMING_PATTERNS.SIMPLE) {
        baseName = `${nameStr} - ${singerStr} - ${sanitizeFilename(q)} - ${albumStr}`
    } else if (pattern === CACHE_NAMING_PATTERNS.SINGER_NAME_QUALITY_ALBUM) {
        baseName = `${singerStr} - ${nameStr} - ${sanitizeFilename(q)} - ${albumStr}`
    } else if (pattern === CACHE_NAMING_PATTERNS.SINGER_NAME) {
        baseName = `${singerStr} - ${nameStr}`
    } else if (pattern === CACHE_NAMING_PATTERNS.NAME_SINGER) {
        baseName = `${nameStr} - ${singerStr}`
    } else {
        // Default/Standard: {Name}_-_{Singer}_-_{Source}_-_{ID}_-_{Quality}
        baseName = `${nameStr}_-_${singerStr}_-_${sanitizeFilename(source)}_-_${sanitizeFilename(id)}_-_${sanitizeFilename(q)}`
    }

    // --- Collision Handling ---
    // Only apply suffix logic if we have a username and it's not the standard pattern (which is already unique)
    if (username && pattern !== CACHE_NAMING_PATTERNS.STANDARD) {
        const folder: 'cache' | 'music' = isOnlyDownload ? 'music' : 'cache'
        const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
        const existingItems = indexManager.getAll(normalizedUsername, folder)

        const normalizedName = nameStr.toLowerCase()
        const normalizedSinger = singerStr.toLowerCase()
        const normalizedQuality = sanitizeFilename(q).toLowerCase()
        const normalizedAlbum = albumStr.toLowerCase()

        // The album is part of the simple filename, so different album editions do not collide.
        const conflict = existingItems.find(item => {
            // 只要不是同一个文件（ID 不同，或者 ID 相同但音质不同），就有可能冲突
            const isDifferentFile = normalizeSongId(item) !== id || item.quality !== q
            if (!isDifferentFile) return false

            const itemNormalizedName = sanitizeFilename(item.name || 'Unknown').toLowerCase()
            const itemNormalizedSinger = sanitizeFilename(item.singer || 'Unknown').toLowerCase()

            if (pattern === CACHE_NAMING_PATTERNS.SINGER_NAME || pattern === CACHE_NAMING_PATTERNS.NAME_SINGER) {
                // 对于仅包含“歌手-歌名”的模式，只要歌手和歌名一样，必定产生同名文件冲突
                return itemNormalizedName === normalizedName && itemNormalizedSinger === normalizedSinger
            } else {
                // 对于包含音质和专辑的模式，还要判断这些字段是否也完全相同
                const itemNormalizedQuality = sanitizeFilename(item.quality || 'unknown').toLowerCase()
                const itemNormalizedAlbum = sanitizeFilename(item.album || 'Unknown Album').toLowerCase()
                return itemNormalizedName === normalizedName &&
                    itemNormalizedSinger === normalizedSinger &&
                    itemNormalizedQuality === normalizedQuality &&
                    itemNormalizedAlbum === normalizedAlbum
            }
        })

        if (conflict) {
            // The normalized ID already includes the source prefix when needed.
            baseName += ` (${sanitizeFilename(id || source || 'duplicate')})`
        }
    }

    if (baseName.length > 200) baseName = baseName.substring(0, 200)
    return baseName
}

// Helper to sanitize for URL/Path
const sanitize = (str: any) => String(str || '').replace(/[\\/:*?"<>|]/g, '_')

// --- Public APIs ---

/**
 * Sync disk files with index database
 */
export const syncCacheIndex = async (username?: string, roots: Array<'cache' | 'music'> = ['cache', 'music']) => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    void cleanupStaleTempFiles(normalizedUsername)
    const extensions = ['.mp3', '.flac', '.m4a', '.ogg', '.opus', '.aac', '.wav', '.ape']

    for (const folder of roots) {
        const index = indexManager.load(normalizedUsername, folder)

        let updated = false
        const existingKeysInIndex = new Set(index.keys())
        const foundKeysOnDisk = new Set<string>()

        // Pre-build a filename to Item map within this folder for fast lookup
        const filenameToItemMap = new Map<string, { key: string, item: CacheItem }>()
        for (const [key, item] of index.entries()) {
            filenameToItemMap.set(item.filename, { key, item })
        }
        const dir = getCacheDir(normalizedUsername, folder === 'music')
        if (!fs.existsSync(dir)) continue

        // [Unified Enhancement] Recursive file walker (asynchronous)
        const getAllFilesAsync = async (dirPath: string, base: string = dirPath): Promise<string[]> => {
            const acc: string[] = []
            try {
                const exists = await fs.promises.access(dirPath).then(() => true).catch(() => false)
                if (!exists) return acc
                const entries = await fs.promises.readdir(dirPath, { withFileTypes: true })
                for (const entry of entries) {
                    const fullPath = path.join(dirPath, entry.name)
                    if (entry.isDirectory()) {
                        if (folder === 'cache' && dirPath === base && entry.name === READ_THROUGH_STAGING_DIR) continue
                        const subFiles = await getAllFilesAsync(fullPath, base)
                        acc.push(...subFiles)
                    } else {
                        acc.push(path.relative(base, fullPath).replace(/\\/g, '/'))
                    }
                }
            } catch (e) {
                console.error(`[文件缓存] 遍历目录失败 (${dirPath}):`, e)
            }
            return acc
        }

        const files = await getAllFilesAsync(dir)
        for (const file of files) {
            if (file === 'cache_index.json' || file === 'music_index.json') continue
            const ext = path.extname(file).toLowerCase()
            if (!extensions.includes(ext)) continue
            // A crash between link and index publication can leave a reserved
            // orphan. Do not import it as an unrelated local recording.
            if (folder === 'cache' && (READ_THROUGH_CACHE_FILENAME.test(file) || CACHE_UPGRADE_FILENAME.test(file)) && !filenameToItemMap.has(file)) continue

            const filePath = path.join(dir, file)
            let stats: Stats
            try { stats = await fs.promises.stat(filePath) } catch (error: any) {
                if (['ENOENT', 'ENOTDIR'].includes(error.code)) continue
                throw error
            }

            // Try to find if this file is already known in index by its filename
            let existingEntry = filenameToItemMap.get(file)
            let existing = existingEntry?.item
            let oldKey = existingEntry?.key

            let songId = existing?.id || ''
            let songName = existing?.name || ''
            let singer = existing?.singer || ''
            let source = existing?.source || ''
            let quality = existing?.quality || ''
            let album = existing?.album || ''
            let hasCover = existing?.hasCover || false

            // subPath calculation: the directory part of the relative path
            const subPath = path.dirname(file) === '.' ? '' : path.dirname(file).replace(/\\/g, '/')
            const fileNameOnly = path.basename(file)

            const nameWithoutExt = path.basename(fileNameOnly, ext)

            if (!existing) {
                // 先尝试从标准防碰撞命名格式解析 (Name_-_Singer_-_Source_-_ID_-_Quality)
                const segments = nameWithoutExt.split('_-_')
                if (segments.length >= 5) {
                    songName = segments[0]
                    singer = segments[1]
                    source = segments[2]
                    songId = segments[3]
                    quality = segments[4]
                } else {
                    // 非标准格式（如未关联本地文件 / 简单命名），默认先标记为 local
                    source = 'local'
                    songId = nameWithoutExt
                }
            }

            if (!songId) continue
            // Normalize ID
            const normalizedId = songId.includes('_') ? songId : `${source || 'local'}_${songId}`

            // Always check for companion lyric file
            const lrcFile = file.substring(0, file.length - ext.length) + '.lrc'
            const hasLyricOnDisk = await fs.promises.access(path.join(dir, lrcFile)).then(() => true).catch(() => false)

            let finalQuality = quality || 'unknown'

            const needsCoverCheck = !existing ||
                existing.coverCheckedVersion !== COVER_CHECK_VERSION ||
                existing.coverCheckedMtime !== stats.mtimeMs ||
                existing.coverCheckedSize !== stats.size ||
                existing.hasCover === undefined ||
                (existing.coverType === 'cached' && !hasCachedCover(file, normalizedUsername, stats))
            const currentAudioContainer = existing?.audioContainer || detectAudioContainer(filePath)
            const qualityCorrectionNeeded = !!existing && needsQualityCorrection(existing.quality, currentAudioContainer)

            // Update or add to index if anything changed (size, mtime, lyric status, or cover status)
            if (!existing || existing.size !== stats.size || existing.hasLyric !== hasLyricOnDisk || needsCoverCheck || !existing.interval || existing.quality === 'unknown' || !existing.bitrate || qualityCorrectionNeeded) {
                if (existing) {
                    existing.size = stats.size
                    existing.mtime = stats.mtimeMs
                    existing.hasLyric = hasLyricOnDisk
                    existing.lyricFilename = hasLyricOnDisk ? lrcFile : undefined

                    if (existing.subPath !== subPath) {
                        existing.subPath = subPath
                        updated = true
                    }

                    const needsMetaInspection = !existing.interval || existing.quality === 'unknown' || !existing.bitrate || existing.hasEmbedLyric === undefined || existing.metadataWritable === undefined || qualityCorrectionNeeded
                    let sharedTagger: any = null
                    let sharedTaggerFailed = false
                    if (needsCoverCheck || needsMetaInspection) {
                        try {
                            sharedTagger = new MusicTagger()
                            sharedTagger.loadPath(filePath)
                        } catch {
                            sharedTaggerFailed = true
                            try { sharedTagger?.dispose() } catch { }
                            sharedTagger = null
                        }
                    }

                    try {
                        if (needsCoverCheck) {
                            const hasEmbeddedCover = !sharedTaggerFailed && sharedTagger
                                ? hasValidEmbeddedCover(sharedTagger.pictures)
                                : false
                            const hasExternalCover = !hasEmbeddedCover && hasCachedCover(file, normalizedUsername, stats)
                            const coverType: CacheItem['coverType'] = hasEmbeddedCover
                                ? 'embedded'
                                : hasExternalCover
                                    ? 'cached'
                                    : hasUsableRemoteCover(existing.img)
                                        ? 'remote'
                                        : 'none'
                            const actualHasCover = coverType !== 'none'
                            if (existing.hasCover !== actualHasCover) updated = true
                            existing.hasCover = actualHasCover
                            existing.coverType = coverType
                            existing.coverCheckedVersion = COVER_CHECK_VERSION
                            existing.coverCheckedMtime = stats.mtimeMs
                            existing.coverCheckedSize = stats.size
                        }

                        // If interval or quality/bitrate is missing/unknown, or hasEmbedLyric not yet detected, try to extract it
                        if (needsMetaInspection) {
                            if (!sharedTaggerFailed && sharedTagger) {
                                try {
                                    // 若为 local 未关联文件，元数据优先校准歌名歌手
                                    if (existing.source === 'local' || !existing.source) {
                                        if (sharedTagger.title) existing.name = sharedTagger.title
                                        if (sharedTagger.artist) existing.singer = sharedTagger.artist
                                        if (sharedTagger.album) existing.album = sharedTagger.album
                                    }
                                    const dur = sharedTagger.duration
                                    if (dur && !existing.interval) existing.interval = formatPlayTime(dur / 1000)
                                    existing.bitrate = sharedTagger.bitRate
                                    existing.sampleRate = sharedTagger.sampleRate
                                    existing.bitDepth = sharedTagger.bitDepth
                                    if (!existing.quality || existing.quality === 'unknown' || qualityCorrectionNeeded) {
                                        const detectedQuality = detectQualityFromBitrate(sharedTagger.bitRate, ext, sharedTagger)
                                        existing.quality = resolveInspectedQuality(existing.quality, detectedQuality, currentAudioContainer, sharedTagger)
                                    }
                                    // [新增] 检测是否已嵌入歌词 USLT 标签
                                    if (existing.hasEmbedLyric === undefined) {
                                        const lyricsInTag = sharedTagger.lyrics
                                        existing.hasEmbedLyric = !!(lyricsInTag && lyricsInTag.trim().length > 10)
                                    }
                                    existing.audioContainer = currentAudioContainer
                                    existing.metadataWritable = true
                                    existing.metadataError = undefined
                                } catch (e: any) {
                                    existing.audioContainer = currentAudioContainer
                                    existing.metadataWritable = false
                                    existing.metadataError = getMetadataUnsupportedMessage(existing.audioContainer)
                                    existing.hasEmbedLyric = false
                                }
                            } else {
                                existing.audioContainer = currentAudioContainer
                                existing.metadataWritable = false
                                existing.metadataError = getMetadataUnsupportedMessage(existing.audioContainer)
                                existing.hasEmbedLyric = false
                            }
                            updated = true
                        }
                    } finally {
                        try { if (sharedTagger) sharedTagger.dispose() } catch (e) { }
                    }
                    if (existing.size !== stats.size || existing.hasLyric !== hasLyricOnDisk) updated = true
                    finalQuality = existing.quality
                } else {
                    // (New file logic remains same but uses hasLyricOnDisk)
                    let interval = ''
                    let bitrate: number | undefined
                    let sampleRate: number | undefined
                    let bitDepth: number | undefined
                    let hasEmbedLyric = false
                    let metadataWritable = false
                    let metadataError: string | undefined
                    const audioContainer = detectAudioContainer(filePath)

                    try {
                        const tagger = new MusicTagger()
                        tagger.loadPath(filePath)
                        // ① 优先从 ID3 读取元数据
                        if (tagger.title) songName = tagger.title
                        if (tagger.artist) singer = tagger.artist
                        if (tagger.album) album = tagger.album
                        if (hasValidEmbeddedCover(tagger.pictures)) hasCover = true

                        const dur = tagger.duration
                        interval = dur ? formatPlayTime(dur / 1000) : ''

                        bitrate = tagger.bitRate
                        sampleRate = tagger.sampleRate
                        bitDepth = tagger.bitDepth
                        finalQuality = detectQualityFromBitrate(tagger.bitRate, ext, tagger)

                        // [新增] 检测是否已嵌入歌词 USLT 标签
                        const lyricsInTag = tagger.lyrics
                        hasEmbedLyric = !!(lyricsInTag && lyricsInTag.trim().length > 10)
                        metadataWritable = true

                        tagger.dispose()
                    } catch (e: any) {
                        metadataError = getMetadataUnsupportedMessage(audioContainer)
                    }

                    // ② 若 ID3 元数据缺失，尝试从文件名解析兜底
                    if (!songName || !singer) {
                        const segmentsShort = nameWithoutExt.split(' - ')
                        if (segmentsShort.length >= 2) {
                            if (!songName) songName = segmentsShort[0]
                            if (!singer) singer = segmentsShort[1]
                            if (!album && segmentsShort.length > 3) album = segmentsShort.slice(3).join(' - ')
                        }
                    }

                    const hasExternalCover = !hasCover && hasCachedCover(file, normalizedUsername, stats)
                    if (hasExternalCover) hasCover = true
                    const coverType: CacheItem['coverType'] = hasCover && !hasExternalCover
                        ? 'embedded'
                        : hasExternalCover
                            ? 'cached'
                            : 'none'
                    hasCover = coverType !== 'none'

                    const item: CacheItem = {
                        id: normalizedId,
                        songmid: normalizedId,
                        name: songName || nameWithoutExt || 'Unknown',
                        singer: singer || 'Unknown',
                        album: album || '',
                        albumId: '',
                        img: '',
                        interval: interval,
                        source: source || 'local',
                        quality: finalQuality as any,
                        filename: file,
                        folder: folder as any,
                        subPath,
                        mtime: stats.mtimeMs,
                        size: stats.size,
                        lyricFilename: hasLyricOnDisk ? lrcFile : undefined,
                        ext: ext.replace('.', ''),
                        hasCover: hasCover,
                        coverType,
                        hasLyric: hasLyricOnDisk,
                        hasEmbedLyric,
                        audioContainer,
                        metadataWritable,
                        metadataError,
                        coverCheckedVersion: COVER_CHECK_VERSION,
                        coverCheckedMtime: stats.mtimeMs,
                        coverCheckedSize: stats.size,
                        bitrate: bitrate,
                        sampleRate: sampleRate,
                        bitDepth: bitDepth
                    }
                    existing = item
                }
                updated = true
            }

            // Cleanup may have removed this file while metadata/lyrics were being inspected.
            if (!fs.existsSync(filePath)) continue
            const baseKey = `${normalizedId}_${finalQuality || 'unknown'}`
            const compositeKey = typeof indexManager.resolveEntryKey === 'function'
                ? indexManager.resolveEntryKey(index, baseKey, file, oldKey, foundKeysOnDisk)
                : (() => {
                    if (oldKey && (oldKey === baseKey || oldKey.startsWith(`${baseKey}#`)) && !foundKeysOnDisk.has(oldKey)) {
                        const existingAtOld = index.get(oldKey)
                        if (!existingAtOld || existingAtOld.filename === file) return oldKey
                    }
                    const existingAtBase = index.get(baseKey)
                    if (!foundKeysOnDisk.has(baseKey) && (!existingAtBase || existingAtBase.filename === file)) {
                        return baseKey
                    }
                    let seq = 1
                    while (foundKeysOnDisk.has(`${baseKey}#${seq}`) || (index.has(`${baseKey}#${seq}`) && index.get(`${baseKey}#${seq}`)?.filename !== file)) {
                        seq++
                    }
                    return `${baseKey}#${seq}`
                })()
            foundKeysOnDisk.add(compositeKey)

            if (oldKey && oldKey !== compositeKey) {
                index.delete(oldKey)
                index.set(compositeKey, existing!)
                updated = true
            } else if (!oldKey || index.get(compositeKey) !== existing) {
                index.set(compositeKey, existing!)
                updated = true
            }

            // Yield control back to Node.js event loop
            await new Promise(resolve => setImmediate(resolve))
        }

        // Remove deleted files from index
        for (const key of existingKeysInIndex) {
            if (!foundKeysOnDisk.has(key)) {
                index.delete(key)
                updated = true
            }
        }

        if (updated) {
            indexManager.save(normalizedUsername, folder)
        }
    }

    const userLoc = getUserCacheLocation(normalizedUsername)
    const syncKey = `${userLoc}:${normalizedUsername}`
    const syncState = cacheListSyncState.get(syncKey) || { lastSync: 0 }
    syncState.lastSync = Date.now()
    cacheListSyncState.set(syncKey, syncState)
}

/**
 * Get detailed cache list for a user (indexed)
 */
export const getCacheList = async (username?: string) => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'

    // Keep indexed metadata aligned with disk. This also repairs stale hasCover values
    // from older indexes where the cover endpoint may already return 404.
    const cacheDir = getCacheDir(normalizedUsername, false)
    const musicDir = getCacheDir(normalizedUsername, true)
    const hasCacheIndex = fs.existsSync(path.join(cacheDir, 'cache_index.json'))
    const hasMusicIndex = fs.existsSync(path.join(musicDir, 'music_index.json'))

    const userLoc = getUserCacheLocation(normalizedUsername)
    const syncKey = `${userLoc}:${normalizedUsername}`
    const syncState = cacheListSyncState.get(syncKey) || { lastSync: 0 }
    const mustSync = !hasCacheIndex || !hasMusicIndex
    const shouldSync = mustSync || Date.now() - syncState.lastSync > CACHE_LIST_SYNC_TTL

    if (shouldSync) {
        if (!syncState.pending) {
            syncState.pending = syncCacheIndex(normalizedUsername)
                .then(() => { syncState.lastSync = Date.now() })
                .finally(() => { syncState.pending = undefined })
            cacheListSyncState.set(syncKey, syncState)
        }
        await syncState.pending
    }

    const cacheItems = indexManager.getAll(normalizedUsername, 'cache')
    const musicItems = indexManager.getAll(normalizedUsername, 'music')
    const items = [...cacheItems, ...musicItems]

    return items.map(item => ({
        ...item,
        songInfo: {
            id: item.id,
            songmid: item.songmid || item.id,
            name: item.name,
            singer: item.singer,
            source: item.source,
            quality: item.quality,
            albumName: item.album,
            albumId: item.albumId,
            img: item.img,
            interval: item.interval,
            type: item.quality, // Compatibility
            types: {} // To be filled if needed
        },
        hasLyric: item.hasLyric || !!item.lyricFilename
    }))
}

/**
 * Batch rename existing files to the user's configured naming pattern
 */
export const batchRenameCacheFiles = async (username: string | undefined) => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const folders: Array<'cache' | 'music'> = ['cache', 'music']

    let successCount = 0
    let failCount = 0
    let skipCount = 0

    for (const folder of folders) {
        const index = indexManager.load(normalizedUsername, folder)
        const items = Array.from(index.values())
        let folderUpdated = false

        for (const item of items) {
            const songInfo = {
                id: item.id,
                songmid: item.songmid || item.id,
                name: item.name,
                singer: item.singer,
                source: item.source,
                quality: item.quality,
                albumName: item.album,
                albumId: item.albumId,
                img: item.img,
                interval: item.interval
            }

            const newBaseName = getFileName(songInfo, item.quality, folder === 'music', normalizedUsername)
            const subPath = item.subPath || ''
            const newFilename = subPath ? path.join(subPath, `${newBaseName}.${item.ext}`).replace(/\\/g, '/') : `${newBaseName}.${item.ext}`

            if (newFilename === item.filename) {
                skipCount++
                continue
            }

            const dir = getCacheDir(normalizedUsername, folder === 'music')
            const oldPath = path.join(dir, item.filename)
            const newPath = path.join(dir, newFilename)

            try {
                if (fs.existsSync(oldPath)) {
                    if (!fs.existsSync(newPath)) {
                        const targetDir = path.dirname(newPath)
                        if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true })
                        const oldStats = fs.statSync(oldPath)
                        const externalCover = readCoverCache(item.filename, normalizedUsername, oldStats)
                        fs.renameSync(oldPath, newPath)

                        if (item.lyricFilename) {
                            const oldLrcPath = path.join(dir, item.lyricFilename)
                            const newLrcFilename = subPath ? path.join(subPath, `${newBaseName}.lrc`).replace(/\\/g, '/') : `${newBaseName}.lrc`
                            const newLrcPath = path.join(dir, newLrcFilename)
                            if (fs.existsSync(oldLrcPath)) {
                                fs.renameSync(oldLrcPath, newLrcPath)
                                item.lyricFilename = newLrcFilename
                            }
                        }

                        item.filename = newFilename
                        if (externalCover) {
                            writeCoverCache(newFilename, normalizedUsername, externalCover.data, externalCover.mime, fs.statSync(newPath))
                            item.coverType = 'cached'
                            item.hasCover = true
                        }
                        successCount++
                        folderUpdated = true
                    } else {
                        failCount++
                    }
                } else {
                    failCount++
                }
            } catch (e) {
                console.error(`[文件缓存] 批量重命名文件失败 (${folder}/${item.filename}):`, e)
                failCount++
            }
        }

        if (folderUpdated) {
            indexManager.save(normalizedUsername, folder)
        }
    }

    return { success: true, successCount, failCount, skipCount }
}

/**
 * Batch update ID3 metadata (title, artist, album, cover) from index to physical files
 */
export const batchUpdateMetadata = async (filenames: string[], username: string | undefined) => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    let successCount = 0
    let failCount = 0

    const allItems = [
        ...indexManager.getAll(normalizedUsername, 'cache'),
        ...indexManager.getAll(normalizedUsername, 'music')
    ]

    for (const filename of filenames) {
        const item = allItems.find(i => i.filename === filename)
        if (!item) {
            failCount++
            continue
        }

        const dir = getCacheDir(normalizedUsername, item.folder === 'music')
        const filePath = path.join(dir, item.filename)

        if (!fs.existsSync(filePath)) {
            failCount++
            continue
        }

        try {
            let imageBuffer: Buffer | undefined
            let imageMime = 'image/jpeg'
            const imageUrl = item.img
            if (imageUrl && imageUrl.startsWith('http') && !isPlaceholderCoverUrl(imageUrl)) {
                const chunks: Buffer[] = []
                const p = imageUrl.startsWith('https') ? https : http
                imageBuffer = await new Promise<Buffer>((resolveI, rejectI) => {
                    const req = p.get(imageUrl, ires => {
                        if ((ires.statusCode || 500) >= 400) {
                            ires.resume()
                            rejectI(new Error(`Cover status: ${ires.statusCode}`))
                            return
                        }
                        imageMime = String(ires.headers['content-type'] || 'image/jpeg').split(';')[0]
                        ires.on('data', c => chunks.push(c))
                        ires.on('end', () => resolveI(Buffer.concat(chunks)))
                        ires.on('error', rejectI)
                    })
                    req.on('error', rejectI)
                    setTimeout(() => { req.destroy(); rejectI(new Error('Timeout')) }, 8000)
                }).catch(() => undefined)
            }

            let tagger: any
            let taggerError: any
            try {
                tagger = new MusicTagger()
                tagger.loadPath(filePath)
                tagger.title = item.name || 'Unknown'
                tagger.artist = item.singer || 'Unknown'
                if (item.album) tagger.album = item.album
                if (imageBuffer && imageBuffer.length > 0) {
                    tagger.pictures = [new MetaPicture(imageMime, new Uint8Array(imageBuffer), 'Cover')]
                }
                tagger.save()
            } catch (e) {
                taggerError = e
            } finally {
                try { if (tagger) tagger.dispose() } catch (e) { }
            }

            const stats = fs.statSync(filePath)
            const hasEmbeddedCover = readEmbeddedCoverState(filePath)
            let hasCover = hasEmbeddedCover || hasCachedCover(item.filename, normalizedUsername, stats)
            if (!hasCover && imageBuffer?.length) {
                hasCover = writeCoverCache(item.filename, normalizedUsername, imageBuffer, imageMime, stats)
                if (taggerError) {
                    console.warn(`[文件缓存] 无法向音频写入标签信息 (${filename})，已转存为外置封面缓存`)
                }
            }
            if (taggerError && !hasCover) throw taggerError
            item.hasCover = hasCover
            item.coverType = hasEmbeddedCover ? 'embedded' : hasCover ? 'cached' : hasUsableRemoteCover(item.img) ? 'remote' : 'none'
            item.metadataWritable = !taggerError
            item.audioContainer = detectAudioContainer(filePath)
            item.metadataError = taggerError ? getMetadataUnsupportedMessage(item.audioContainer) : undefined
            item.coverCheckedVersion = COVER_CHECK_VERSION
            item.coverCheckedMtime = stats.mtimeMs
            item.coverCheckedSize = stats.size
            item.mtime = stats.mtimeMs
            item.size = stats.size

            indexManager.update(normalizedUsername, item, item.folder as 'cache' | 'music')
            successCount++
        } catch (e) {
            console.error(`[文件缓存] 更新元数据标签失败 (${filename}):`, e)
            failCount++
        }
    }

    return { successCount, failCount }
}

/**
 * Link an unindexed local file to a specific online song identity
 */
export const linkLocalFile = (oldFilename: string, songInfo: any, username: string | undefined, targetFolder?: string) => withRatingIdentityLock(username || '_open', () => linkLocalFileUnlocked(oldFilename, songInfo, username, targetFolder))
const linkLocalFileUnlocked = async (oldFilename: string, songInfo: any, username: string | undefined, targetFolder?: string) => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'

    // Find the item in all possible folders
    const allItems = [
        ...indexManager.getAll(normalizedUsername, 'cache'),
        ...indexManager.getAll(normalizedUsername, 'music')
    ]
    const item = allItems.find(i => i.filename === oldFilename && (!targetFolder || i.folder === targetFolder))
    if (!item) throw new Error('File not found in index')

    const folder = item.folder as 'cache' | 'music'
    const dir = getCacheDir(normalizedUsername, folder === 'music')
    const oldPath = path.join(dir, item.filename)
    if (!fs.existsSync(oldPath)) throw new Error('Physical file not found')

    // Prepare new metadata from songInfo
    const metadata = extractSongMetadata(songInfo)
    const newId = metadata.id
    const quality = item.quality || 'unknown'
    const ext = item.ext ? `.${item.ext}` : path.extname(oldFilename)

    // Generate new filename based on pattern (preserving subPath)
    const newBaseName = getFileName(songInfo, quality, folder === 'music', normalizedUsername)
    const subPath = item.subPath || ''
    const newFilename = subPath ? path.join(subPath, newBaseName + ext).replace(/\\/g, '/') : newBaseName + ext
    const newPath = path.join(dir, newFilename)

    // Check collision
    if (newFilename !== oldFilename && fs.existsSync(newPath)) {
        throw new Error('Target filename already exists on disk')
    }

    // 1. Rename physical file
    if (newFilename !== oldFilename) {
        fs.renameSync(oldPath, newPath)
        // Also rename lyrics if exists
        if (item.lyricFilename) {
            const oldLrcPath = path.join(dir, item.lyricFilename)
            const newLrcFilename = subPath ? path.join(subPath, newBaseName + '.lrc').replace(/\\/g, '/') : newBaseName + '.lrc'
            const newLrcPath = path.join(dir, newLrcFilename)
            if (fs.existsSync(oldLrcPath)) {
                fs.renameSync(oldLrcPath, newLrcPath)
                item.lyricFilename = newLrcFilename
            }
        }
    }

    // 2. Update Index
    // Remove old entry strictly by old filename so sibling files sharing (id, quality) are untouched
    indexManager.removeByFilename(normalizedUsername, oldFilename, folder)

    // Update item properties
    item.id = newId
    item.songmid = newId
    item.name = metadata.name
    item.singer = metadata.singer
    item.album = metadata.album
    item.albumId = metadata.albumId
    item.img = metadata.img
    item.source = metadata.source
    item.filename = newFilename
    item.mtime = Date.now()

    // Add back to index with new identity
    indexManager.update(normalizedUsername, item, folder)

    // 3. Post-link processing: Update ID3 tags and cover
    require('./subsonicLocal').updateLocalTrackLink(normalizedUsername, dir, oldFilename, newFilename, newId)
    await batchUpdateMetadata([newFilename], normalizedUsername)
    require('./subsonicLocal').invalidateLocalCatalog(normalizedUsername)

    await require('./subsonicLocal').getLocalTracks(normalizedUsername)
    return {
        success: true,
        filename: newFilename,
        id: newId,
        metadata
    }
}


const downloadCoverImage = async (imageUrl: string, redirects = 0): Promise<{ data: Buffer; mime: string } | null> => {
    if (!hasUsableRemoteCover(imageUrl) || redirects > 3) return null
    return await new Promise((resolve) => {
        const client = imageUrl.startsWith('https:') ? https : http
        const req = client.get(imageUrl, response => {
            const statusCode = response.statusCode || 500
            if (statusCode >= 300 && statusCode < 400 && response.headers.location) {
                response.resume()
                const redirectedUrl = new URL(response.headers.location, imageUrl).toString()
                void downloadCoverImage(redirectedUrl, redirects + 1).then(resolve)
                return
            }
            if (statusCode >= 400) {
                response.resume()
                resolve(null)
                return
            }
            const chunks: Buffer[] = []
            let received = 0
            response.on('data', chunk => {
                const buffer = Buffer.from(chunk)
                received += buffer.length
                if (received <= 20 * 1024 * 1024) chunks.push(buffer)
            })
            response.on('end', () => {
                if (received > 20 * 1024 * 1024) {
                    resolve(null)
                    return
                }
                const data = Buffer.concat(chunks)
                const mime = detectImageMime(data)
                resolve(mime ? { data, mime } : null)
            })
            response.on('error', () => resolve(null))
        })
        req.on('error', () => resolve(null))
        req.setTimeout(10000, () => {
            req.destroy()
            resolve(null)
        })
    })
}

const setIndexCoverState = (filename: string, username: string, coverType: CacheItem['coverType'], stats?: Stats, location?: string) => {
    for (const folder of ['cache', 'music'] as const) {
        const item = indexManager.getAll(username, folder, location, false).find(candidate => candidate.filename === filename)
        if (!item) continue
        item.coverType = coverType
        item.hasCover = coverType !== 'none'
        item.coverCheckedVersion = COVER_CHECK_VERSION
        if (stats) {
            item.coverCheckedMtime = stats.mtimeMs
            item.coverCheckedSize = stats.size
        }
        indexManager.save(username, folder, location)
        return item
    }
    return null
}

/**
 * Get cover image for a cached file
 */
export const getCacheCover = async (filename: string, username?: string) => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const userLoc = getUserCacheLocation(normalizedUsername)

    const locations = [
        userLoc,
        userLoc === CACHE_ROOTS.DATA ? CACHE_ROOTS.ROOT : CACHE_ROOTS.DATA
    ]
    const roots: Array<'cache' | 'music'> = ['cache', 'music']

    for (const loc of locations) {
        for (const folder of roots) {
            const dir = getCacheDir(normalizedUsername, folder === 'music', loc, false)
            const filePath = resolveCacheRelativePath(dir, filename) // [Fix] Allow subfolders safely

            if (filePath && fs.existsSync(filePath)) {
                let stats: Stats | undefined
                try {
                    stats = fs.statSync(filePath)
                    const cachedCover = readCoverCache(filename, normalizedUsername, stats)
                    if (cachedCover) {
                        setIndexCoverState(filename, normalizedUsername, 'cached', stats, loc)
                        return cachedCover
                    }
                } catch (e) {
                    console.error(`[文件缓存] 读取封面缓存失败 (${filename}):`, e)
                }

                let tagger: any
                try {
                    tagger = new MusicTagger()
                    tagger.loadPath(filePath)
                    const pics = tagger.pictures
                    const pic = Array.isArray(pics) ? pics.find(hasValidPictureData) : null
                    if (pic) {
                        const mime = pic.mimeType || 'image/jpeg'
                        const data = Buffer.from(pic.data)
                        writeCoverCache(filename, normalizedUsername, data, mime, stats)
                        setIndexCoverState(filename, normalizedUsername, 'embedded', stats, loc)
                        return { data, mime: detectImageMime(data) || mime }
                    }
                } catch (e) {
                    // console.error(`[文件缓存] 读取音频内嵌封面标签失败 (${filename}):`, e)
                } finally {
                    try { if (tagger) tagger.dispose() } catch (e) { }
                }

                const item = [...indexManager.getAll(normalizedUsername, 'cache', loc, false), ...indexManager.getAll(normalizedUsername, 'music', loc, false)]
                    .find(candidate => candidate.filename === filename)
                if (item && hasUsableRemoteCover(item.img)) {
                    const remoteCover = await downloadCoverImage(item.img!)
                    if (remoteCover && writeCoverCache(filename, normalizedUsername, remoteCover.data, remoteCover.mime, stats)) {
                        setIndexCoverState(filename, normalizedUsername, 'cached', stats, loc)
                        return remoteCover
                    }
                }

                setIndexCoverState(filename, normalizedUsername, 'none', stats, loc)
            }
        }
    }
    return null
}

/**
 * 递归安全清理空文件夹（不会删除根目录 baseDir）
 */
export const cleanEmptyParentDirs = (filePath: string, baseDir: string) => {
    try {
        const resolvedBase = path.resolve(baseDir)
        let currentDir = path.resolve(path.dirname(filePath))

        while (currentDir !== resolvedBase && currentDir.startsWith(resolvedBase + path.sep)) {
            if (fs.existsSync(currentDir)) {
                const entries = fs.readdirSync(currentDir)
                if (entries.length === 0) {
                    try {
                        fs.rmdirSync(currentDir)
                        if (global.lx?.config?.['debug.enabled']) {
                            console.log(`[文件缓存] [Debug] 已清理空歌单目录: ${currentDir}`)
                        }
                    } catch (rmErr) {
                        break
                    }
                } else {
                    // 当前目录非空，无需继续向上清理
                    break
                }
            } else {
                break
            }
            currentDir = path.dirname(currentDir)
        }
    } catch (e) {
        if (global.lx?.config?.['debug.enabled']) {
            console.warn(`[文件缓存] [Debug] 清理空目录失败:`, e)
        }
    }
}

/**
 * Remove a specific cache file
 */
export const removeCacheFile = (filename: string, username?: string, requestedFolder?: CacheFolder, location?: string): RemoveCacheFileResult => {
    if (!filename || typeof filename !== 'string') throw new Error('Invalid filename')
    if (requestedFolder && requestedFolder !== 'cache' && requestedFolder !== 'music') throw new Error('Invalid folder')

    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const candidateFolders: CacheFolder[] = requestedFolder ? [requestedFolder] : ['cache', 'music']
    const candidateLocations = location ? [location] : getCacheLocations(normalizedUsername)
    const matches: Array<{ folder: CacheFolder; loc: string; dir: string; filePath: string }> = []
    for (const loc of candidateLocations) {
        for (const folder of candidateFolders) {
            const dir = getCacheDir(normalizedUsername, folder === 'music', loc, false)
            const filePath = resolveCacheRelativePath(dir, filename)
            if (filePath && fs.existsSync(filePath)) matches.push({ folder, loc, dir, filePath })
        }
    }

    // Older clients only sent a filename. Keep that format safe when the file has
    // a unique location, but never guess if cache and download both contain it.
    if (!requestedFolder && matches.length > 1) {
        throw new Error(`Ambiguous file location for ${filename}; folder is required`)
    }
    if (matches.length === 0) return { deleted: false }

    const { folder, loc, dir, filePath } = matches[0]
    let coverCacheHash = ''
    try {
        coverCacheHash = getCoverCacheHash(filename, fs.statSync(filePath))
    } catch (e) { }

    try {
        fs.unlinkSync(filePath)
    } catch (e: any) {
        if (e?.code !== 'ENOENT') throw e
    }
    const folderName = folder === 'music' ? '下载目录(music)' : '缓存目录(cache)'
    console.log(`[文件缓存] 已从 ${folderName} 删除: ${filename}`)

    const ext = path.extname(filename)
    if (ext !== '.lrc') {
        const baseWithoutExt = filename.substring(0, filename.length - ext.length)
        const lrcPath = resolveCacheRelativePath(dir, baseWithoutExt + '.lrc')
        if (lrcPath && fs.existsSync(lrcPath)) {
            try {
                fs.unlinkSync(lrcPath)
            } catch (e: any) {
                if (e?.code !== 'ENOENT') throw e
            }
        }
    }

    // 删除音频与歌词后，清理可能变空的父级歌单分类目录
    cleanEmptyParentDirs(filePath, dir)

    const items = indexManager.getAll(normalizedUsername, folder, loc, false)
    const item = items.find(i => i.filename === filename)
    if (item) indexManager.removeByFilename(normalizedUsername, item.filename, folder, loc)

    // Cover cache is shared by filename. Preserve it while the same relative file
    // still exists in any other folder or cache root.
    let hasCounterpart = false
    for (const checkLoc of getCacheLocations(normalizedUsername)) {
        for (const checkFolder of ['cache', 'music'] as const) {
            if (checkLoc === loc && checkFolder === folder) continue
            const otherDir = getCacheDir(normalizedUsername, checkFolder === 'music', checkLoc, false)
            const otherPath = resolveCacheRelativePath(otherDir, filename)
            if (otherPath && fs.existsSync(otherPath)) {
                hasCounterpart = true
                break
            }
        }
        if (hasCounterpart) break
    }
    if (!hasCounterpart) {
        try {
            const coverCacheDir = getCoverCacheDir(normalizedUsername)
            const hashes = [coverCacheHash, crypto.createHash('md5').update(filename).digest('hex')].filter(Boolean)
            for (const hash of hashes) {
                const binPath = path.join(coverCacheDir, `${hash}.bin`)
                const mimePath = path.join(coverCacheDir, `${hash}.mime`)
                if (fs.existsSync(binPath)) fs.unlinkSync(binPath)
                if (fs.existsSync(mimePath)) fs.unlinkSync(mimePath)
            }
        } catch (e) { }
    }

    return { deleted: true, folder }
}

export const setCacheLocation = (location: string) => {
    if (location === CACHE_ROOTS.DATA || location === CACHE_ROOTS.ROOT) {
        currentCacheLocation = location
        console.log(`[文件缓存] 基础缓存根路径设置为: ${location}`)
    }
}

export const getCacheLocation = () => currentCacheLocation

// 24bit 无损在不同平台上叫 hires 或 flac24bit，是同一档音质
const HIRES_QUALITY_NAMES = new Set(['hires', 'flac24bit'])
export const isSameQualityTier = (a: string, b: string) =>
    a === b || (HIRES_QUALITY_NAMES.has(a) && HIRES_QUALITY_NAMES.has(b))
// 与 quality 同档的其他叫法
export const sameTierQualities = (quality: string): string[] =>
    HIRES_QUALITY_NAMES.has(quality) ? [...HIRES_QUALITY_NAMES].filter(name => name !== quality) : []

export const checkCache = (songInfo: any, username?: string, isLyricCheck: boolean = false) => {
    try {
        const id = normalizeSongId(songInfo)
        const quality = songInfo.quality || 'unknown'
        const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
        const locations = getCacheLocations(normalizedUsername)

        // 1. Search by exact ID and Quality (Primary Check, across primary & secondary cache roots)
        // exactQuality=true 时：精确匹配，不允许 fallback 到不同音质
        const useExact = !!songInfo.exactQuality
        // 同一音质的下载文件优先于缓存副本；任意音质的兜底仍保持缓存目录优先，避免高音质被降级
        const lookupOrder: Array<{ folder: 'cache' | 'music'; anyQuality: boolean }> = [
            { folder: 'music', anyQuality: false },
            { folder: 'cache', anyQuality: false },
            { folder: 'cache', anyQuality: true },
            { folder: 'music', anyQuality: true }
        ]
        for (const { folder, anyQuality } of lookupOrder) {
            const exact = !anyQuality || useExact
            for (const loc of locations) {
                // 精确查找时，同一档音质的另一种叫法（hires / flac24bit）也算命中
                const cached = indexManager.get(normalizedUsername, id, folder, quality, exact, loc, false) ||
                    (exact ? sameTierQualities(quality).map(alias => indexManager.get(normalizedUsername, id, folder, alias, true, loc, false)).find(Boolean) : undefined)
                if (cached && (!cached.readThrough || cached.source === songInfo.source)) {
                    // 二次校验：exactQuality 模式下确保音质匹配
                    if (useExact && quality && !isSameQualityTier(cached.quality, quality)) continue
                    const dir = getCacheDir(normalizedUsername, folder === 'music', loc, false)
                    const fileName = isLyricCheck ? cached.lyricFilename : cached.filename
                    if (!fileName) continue
                    const filePath = path.join(dir, fileName)
                    if (fs.existsSync(filePath)) {
                        // [防投毒] 如果已知期望时长 > 60s，且缓存记录的时长/文件大小明显属于试听片段，忽略并清理脏缓存
                        const expectedSec = parseDurationSeconds(songInfo.interval || songInfo.meta?.interval)
                        if (expectedSec > 60 && !isLyricCheck) {
                            const cachedDurSec = parseDurationSeconds(cached.interval)
                            const isCachedTeaser = (cachedDurSec > 0 && (cachedDurSec < 60 || cachedDurSec < expectedSec * 0.5)) ||
                                (cached.size && cached.size < 750 * 1024 && expectedSec > 120 && cached.quality === '128k')
                            if (isCachedTeaser) {
                                console.warn(`[文件缓存] 命中损坏的试听片段缓存 (${cached.filename})，予以忽略并剔除`)
                                indexManager.removeByFilename(normalizedUsername, cached.filename, folder, loc)
                                try { fs.unlinkSync(filePath) } catch { }
                                continue
                            }
                        }
                        return {
                            exists: true,
                            path: filePath,
                            filename: fileName,
                            foundIn: normalizedUsername,
                            quality: cached.quality,
                            folder: folder,
                            url: `/api/music/cache/file/${encodeURIComponent(normalizedUsername)}/${encodeURIComponent(fileName)}?folder=${folder}`
                        }
                    } else {
                        // Stale index entry, cleanup
                        if (!isLyricCheck) indexManager.removeByFilename(normalizedUsername, cached.filename, folder, loc)
                    }
                }
            }
        }

        // 1b. Search linked audio in Custom Music Directory (exact ID match beats cross-source naming collisions)
        if (!isLyricCheck && songInfo.includeCustom !== false && normalizedUsername !== '_open') {
            try {
                const { checkCustomAudioCache } = require('./customMusicManager') as typeof import('./customMusicManager')
                const customHit = checkCustomAudioCache(songInfo, normalizedUsername)
                if (customHit.exists) return customHit
            } catch { /* ignore when customMusicManager is unavailable in isolated tests */ }
        }

        // 2. Search for Naming Collisions (Same Name + Singer + Quality, but different ID)
        const targetName = String(songInfo.name || '').toLowerCase()
        const targetSinger = String(songInfo.singer || '').toLowerCase()
        const collisions: Array<{ item: CacheItem; loc: string }> = []
        for (const loc of locations) {
            for (const folder of ['cache', 'music'] as const) {
                for (const item of indexManager.load(normalizedUsername, folder, loc, false).values()) {
                    if (item.id !== id &&
                        !item.readThrough &&
                        item.name.toLowerCase() === targetName &&
                        item.singer.toLowerCase() === targetSinger &&
                        isSameQualityTier(item.quality, quality) &&
                        (!isLyricCheck || item.hasLyric)) {
                        collisions.push({ item, loc })
                    }
                }
            }
        }
        const collisionFileExists = ({ item, loc }: { item: CacheItem; loc: string }) => !isLyricCheck && !!item.filename &&
            fs.existsSync(path.join(getCacheDir(normalizedUsername, item.folder === 'music', loc, false), item.filename))
        // 同名记录可能不止一条：优先选文件还在、且时长与请求一致的那条，其次是文件还在的
        const wantedSec = parseDurationSeconds(songInfo.interval || songInfo.meta?.interval)
        const sameLength = ({ item }: { item: CacheItem }) => {
            const have = parseDurationSeconds(item.interval)
            return wantedSec > 0 && have > 0 && Math.abs(wantedSec - have) <= 3
        }
        const playable = collisions.filter(collisionFileExists)
        const collisionEntry = playable.find(sameLength) || playable[0] || collisions[0]

        if (collisionEntry) {
            const collision = collisionEntry.item
            // 同名同歌手但来自别的平台：附上文件地址和时长，由调用方判断是否就是同一首歌
            const collisionFolder: 'cache' | 'music' = collision.folder === 'music' ? 'music' : 'cache'
            const collisionFile = isLyricCheck ? '' : collision.filename
            const collisionExists = collisionFileExists(collisionEntry)
            return {
                exists: true,
                isCollision: true,
                interval: collision.interval,
                url: collisionExists ? `/api/music/cache/file/${encodeURIComponent(normalizedUsername)}/${encodeURIComponent(collisionFile)}?folder=${collisionFolder}` : undefined,
                collisionSource: collision.source,
                collisionSongmid: collision.songmid,
                filename: isLyricCheck ? collision.lyricFilename : collision.filename,
                quality: collision.quality,
                foundIn: normalizedUsername,
                folder: collision.folder
            }
        }

        // 3. Fallback for non-exact (only if requested)
        if (!songInfo.exactQuality && !isLyricCheck) {
            const folderTypes: Array<'cache' | 'music'> = ['cache', 'music']
            for (const loc of locations) {
                for (const folder of folderTypes) {
                    const cachedAny = indexManager.get(normalizedUsername, id, folder, undefined, false, loc, false)
                    if (cachedAny && (!cachedAny.readThrough || cachedAny.source === songInfo.source)) {
                        const dir = getCacheDir(normalizedUsername, folder === 'music', loc, false)
                        const fileName = cachedAny.filename
                        const filePath = path.join(dir, fileName)
                        if (fs.existsSync(filePath)) {
                            const expectedSec = parseDurationSeconds(songInfo.interval || songInfo.meta?.interval)
                            if (expectedSec > 60) {
                                const cachedDurSec = parseDurationSeconds(cachedAny.interval)
                                const isCachedTeaser = (cachedDurSec > 0 && (cachedDurSec < 60 || cachedDurSec < expectedSec * 0.5)) ||
                                    (cachedAny.size && cachedAny.size < 750 * 1024 && expectedSec > 120 && cachedAny.quality === '128k')
                                if (isCachedTeaser) {
                                    console.warn(`[文件缓存] 命中损坏的试听片段缓存 (${cachedAny.filename})，予以忽略并剔除`)
                                    indexManager.removeByFilename(normalizedUsername, cachedAny.filename, folder, loc)
                                    try { fs.unlinkSync(filePath) } catch { }
                                    continue
                                }
                            }
                            return {
                                exists: true,
                                path: filePath,
                                filename: fileName,
                                foundIn: normalizedUsername,
                                quality: cachedAny.quality,
                                folder: folder,
                                url: `/api/music/cache/file/${encodeURIComponent(normalizedUsername)}/${encodeURIComponent(fileName)}?folder=${folder}`
                            }
                        }
                    }
                }
            }
        }

    } catch (e) {
        console.error('[文件缓存] 检查缓存状态异常:', e)
    }

    return { exists: false }
}

export const readCachedEmbeddedLyrics = (songInfo: any, username?: string) => {
    const owner = username && username !== 'default' ? username : '_open'
    const id = normalizeSongId(songInfo)
    const locations = getCacheLocations(owner)
    for (const loc of locations) {
        for (const folder of ['cache', 'music'] as const) {
            const item = indexManager.get(owner, id, folder, songInfo.quality, false, loc, false)
            if (!item) continue
            let tagger: any
            try {
                const file = resolveContainedPath(getCacheDir(owner, folder === 'music', loc, false), item.filename)
                tagger = new MusicTagger()
                tagger.loadPath(file)
                const lyric = tagger.lyrics
                if (lyric?.trim()) return { exists: true, content: parseLyrics(lyric) }
            } catch { /* Try the next exact-ID file. */ }
            finally { try { tagger?.dispose() } catch {} }
        }
    }
    return { exists: false }
}

export const checkLyricCache = (songInfo: any, username?: string) => {
    const id = normalizeSongId(songInfo)
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const locations: Array<string | undefined> = typeof getCacheLocations === 'function' ? getCacheLocations(normalizedUsername) : [undefined]

    // Check index first (across primary & secondary cache roots)
    const folderTypes: Array<'cache' | 'music'> = ['cache', 'music']
    for (const loc of locations) {
        for (const folder of folderTypes) {
            const index = typeof indexManager.load === 'function'
                ? indexManager.load(normalizedUsername, folder, loc, false)
                : new Map<string, CacheItem>()
            const candidates: CacheItem[] = []
            if (songInfo.quality) {
                const exact = index.get(`${id}_${songInfo.quality}`)
                if (exact) candidates.push(exact)
            }
            const prefix = `${id}_`
            for (const [k, item] of index.entries()) {
                if ((k === id || k.startsWith(prefix)) && !candidates.includes(item)) {
                    candidates.push(item)
                }
            }
            if (!candidates.length && typeof indexManager.get === 'function') {
                const fallbackItem = indexManager.get(normalizedUsername, id, folder, songInfo.quality, false, loc, false)
                if (fallbackItem) candidates.push(fallbackItem)
            }
            for (const cached of candidates) {
                if (cached && cached.hasLyric && cached.lyricFilename) {
                    const dir = getCacheDir(normalizedUsername, folder === 'music', loc, false)
                    const lrcPath = path.join(dir, cached.lyricFilename)
                    if (fs.existsSync(lrcPath)) {
                        return {
                            exists: true,
                            path: lrcPath,
                            content: parseLyrics(fs.readFileSync(lrcPath, 'utf-8').replace(/^\uFEFF/, '')),
                            filename: cached.lyricFilename
                        }
                    }
                }
            }
        }
    }

    // [Fix] Index-based name+singer fallback for the simple naming pattern
    // When the lrc filename does not contain a song ID, match by name + singer from the index
    if (!songInfo.strictIdentity && songInfo.name && songInfo.singer) {
        const targetName = String(songInfo.name).toLowerCase()
        const targetSinger = String(songInfo.singer).toLowerCase()
        for (const loc of locations) {
            for (const folder of folderTypes) {
                const allItems = indexManager.getAll(normalizedUsername, folder, loc, false)
                const matched = allItems.find(item =>
                    item.hasLyric &&
                    item.lyricFilename &&
                    item.name.toLowerCase() === targetName &&
                    item.singer.toLowerCase() === targetSinger
                )
                if (matched && matched.lyricFilename) {
                    const dir = getCacheDir(normalizedUsername, folder === 'music', loc, false)
                    const lrcPath = path.join(dir, matched.lyricFilename)
                    if (fs.existsSync(lrcPath)) {
                        return {
                            exists: true,
                            path: lrcPath,
                            content: parseLyrics(fs.readFileSync(lrcPath, 'utf-8').replace(/^\uFEFF/, '')),
                            filename: matched.lyricFilename
                        }
                    }
                }
            }
        }
    }

    // Physical scan fallback (for standard naming pattern: Name_-_Singer_-_Source_-_ID_-_Quality)
    // Skip for local/custom tracks and avoid recursive subdirectory walks on the hot path.
    if (songInfo.source === 'local' || songInfo.source === 'custom') return { exists: false }

    const roots = ['cache', 'music']
    const basePaths = locations.flatMap(loc => roots.map(folder => getCacheDir(normalizedUsername, folder === 'music', loc, false)))
    const cleanId = (sid: string) => String(sid || '').replace(/^(tx|mg|wy|kg|kw|bd)_/, '')
    const targetCleanId = cleanId(id)

    for (const dirPath of basePaths) {
        if (!fs.existsSync(dirPath)) continue
        const entries = fs.readdirSync(dirPath, { withFileTypes: true })
        for (const entry of entries) {
            if (!entry.isFile() || !entry.name.endsWith('.lrc')) continue
            const filePath = path.join(dirPath, entry.name)
            const fileNameWithoutExt = entry.name.substring(0, entry.name.lastIndexOf('.'))
            const segments = fileNameWithoutExt.split('_-_')
            if (segments.length >= 2) {
                if ((songInfo.strictIdentity || (segments.length >= 3 && songInfo.source)) && segments[segments.length - 3] !== songInfo.source) continue
                const fileId = segments[segments.length - 2]
                const fileCleanId = cleanId(fileId)
                if (fileId === id || fileCleanId === id || fileId === targetCleanId || fileCleanId === targetCleanId) {
                    return {
                        exists: true,
                        path: filePath,
                        content: parseLyrics(fs.readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, '')),
                        filename: entry.name
                    }
                }
            }
        }
    }

    return { exists: false }
}

export const saveLyricCache = (songInfo: any, lyricsObj: any, username?: string, isOnlyDownload?: boolean) => {
    try {
        let baseName: string
        let quality = songInfo.quality || 'unknown'
        let dir: string

        const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
        const id = normalizeSongId(songInfo)
        const explicitFolder: 'cache' | 'music' | null =
            (songInfo?.folder === 'cache' || songInfo?.folder === 'music') ? songInfo.folder : null
        const preferredFolders: Array<'cache' | 'music'> = explicitFolder
            ? [explicitFolder]
            : (isOnlyDownload ? ['music', 'cache'] : ['cache', 'music'])

        const locations: Array<string | undefined> = typeof getCacheLocations === 'function' ? getCacheLocations(normalizedUsername) : [undefined]

        const findCachedAudio = (folder: 'cache' | 'music', exact: boolean) => {
            for (const loc of locations) {
                const cached = indexManager.get(normalizedUsername, id, folder, songInfo.quality, exact, loc, false)
                if (!cached?.filename) continue
                const root = getCacheDir(normalizedUsername, folder === 'music', loc, false)
                const filePath = path.join(root, cached.filename)
                if (!fs.existsSync(filePath)) continue
                return {
                    exists: true,
                    path: filePath,
                    quality: cached.quality,
                    folder,
                    location: loc,
                    filename: cached.filename
                }
            }
            return null
        }

        let audioResult: any = { exists: false }
        if (songInfo.quality) {
            for (const folder of preferredFolders) {
                const matched = findCachedAudio(folder, true)
                if (matched) {
                    audioResult = matched
                    break
                }
            }
        }
        if (!audioResult.exists) {
            for (const folder of preferredFolders) {
                const matched = findCachedAudio(folder, false)
                if (matched) {
                    audioResult = matched
                    break
                }
            }
        }

        if (audioResult.exists && audioResult.path) {
            // If audio exists, save lyric in the same folder
            dir = path.dirname(audioResult.path)
            quality = audioResult.quality || quality
            baseName = path.basename(audioResult.path, path.extname(audioResult.path))
        } else {
            // 音质尚未确定且本地无同名音频：此时写出的文件名只能兜底成 unknown，
            // 而索引配对按同名 basename 进行，这份文件永远无人引用（孤儿），故不落盘
            if (!songInfo.quality) {
                console.log(`[文件缓存] 音质未确定且音频未缓存，跳过歌词落盘: ${id}`)
                return false
            }
            const targetOnlyDownload = explicitFolder ? explicitFolder === 'music' : isOnlyDownload
            dir = ensureDir(username, targetOnlyDownload)
            baseName = getFileName(songInfo, songInfo.quality, targetOnlyDownload, username)
        }

        const lyricFile = baseName + '.lrc'
        const finalPath = path.join(dir, lyricFile)

        const formattedLrc = buildLyrics(lyricsObj)
        if (!formattedLrc) {
            console.log(`[文件缓存] 歌词内容为空 (${baseName})，跳过保存`)
            return false
        }

        fs.writeFileSync(finalPath, formattedLrc, { encoding: 'utf-8' })
        console.log(`[文件缓存] 歌词已成功保存至: ${finalPath}`)

        // Update index — use normalizeSongId to ensure the ID has source prefix, matching index keys
        const foldersToUpdate: Array<'cache' | 'music'> = audioResult.exists && audioResult.folder
            ? [audioResult.folder]
            : preferredFolders
        for (const folder of foldersToUpdate) {
            const targetLoc = audioResult.exists ? audioResult.location : undefined
            const existing = indexManager.get(normalizedUsername, id, folder, quality, !!audioResult.exists, targetLoc, false)
            if (existing) {
                const root = getCacheDir(normalizedUsername, folder === 'music', targetLoc, false)
                existing.lyricFilename = path.relative(root, finalPath).replace(/\\/g, '/')
                existing.hasLyric = true
                indexManager.save(normalizedUsername, folder, targetLoc)
                break
            }
        }
        void checkAndCleanupCache(username)
        return true
    } catch (err: any) {
        console.error(`[文件缓存] 保存歌词缓存失败: ${err.message}`)
        return false
    }
}

const QUALITY_TOKENS = ['flac24bit', 'atmos_plus', 'atmos', 'hires', 'master', 'ape', 'wav', 'flac', 'unknown', '192k', '320k', '128k']

// 只把文件名里的音质段换成目标音质；其余段（歌名/歌手/源/ID/专辑）必须原本就一致
const qualitySegmentOf = (baseName: string) => {
    const sep = baseName.includes('_-_') ? '_-_' : ' - '
    const found = baseName.split(sep).find(s => QUALITY_TOKENS.includes(s.trim().toLowerCase()))
    return found ? found.trim().toLowerCase() : null
}

const swapQualitySegment = (baseName: string, targetQuality: string): string | null => {
    const sep = baseName.includes('_-_') ? '_-_' : ' - '
    const segments = baseName.split(sep)
    const index = segments.findIndex(s => QUALITY_TOKENS.includes(s.trim().toLowerCase()))
    if (index === -1) return null
    if (segments[index].trim().toLowerCase() === targetQuality.toLowerCase()) return null
    segments[index] = targetQuality
    return segments.join(sep)
}

const collectLyricFiles = (dirPath: string, baseDir: string, acc: string[] = []) => {
    if (!fs.existsSync(dirPath)) return acc
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
        const fullPath = path.join(dirPath, entry.name)
        if (entry.isDirectory()) {
            collectLyricFiles(fullPath, baseDir, acc)
        } else if (entry.name.toLowerCase().endsWith('.lrc')) {
            acc.push(path.relative(baseDir, fullPath).replace(/\\/g, '/'))
        }
    }
    return acc
}

/**
 * 音频落盘后，把"除音质段外与音频同名且未被任何索引引用"的孤儿 .lrc 改名对齐到音频，并登记进索引。
 * 只在音频所在同一子目录内查找，避免把分类子目录里的歌词搬到根目录。
 */
export const alignOrphanLyric = (username: string | undefined, songId: string, quality: string | undefined, folder: CacheFolder) => {
    if (!songId || !quality) return false
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const item = indexManager.get(normalizedUsername, songId, folder, quality, true)
    if (!item?.filename) return false
    const dir = getCacheDir(normalizedUsername, folder === 'music')
    const audioPath = resolveCacheRelativePath(dir, item.filename)
    if (!audioPath || !fs.existsSync(audioPath)) return false
    const targetLrcPath = path.join(path.dirname(audioPath), path.basename(audioPath, path.extname(audioPath)) + '.lrc')
    if (fs.existsSync(targetLrcPath)) {
        // 歌词先落盘、名字已对上的常见情况：这里只补登记，不做改名
        const targetRel = path.relative(dir, targetLrcPath).replace(/\\/g, '/')
        if (item.lyricFilename === targetRel && item.hasLyric) return false
        item.lyricFilename = targetRel
        item.hasLyric = true
        indexManager.save(normalizedUsername, folder)
        console.log(`[文件缓存] 已登记与音频同名的歌词: ${targetRel}`)
        return true
    }

    const referenced = new Set(indexManager.getAll(normalizedUsername, folder).map(i => i.lyricFilename).filter(Boolean))
    const waitingQualities = new Set(indexManager.getAll(normalizedUsername, folder)
        .filter(i => i.id === item.id && i.quality && i.quality !== quality && !i.lyricFilename)
        .map(i => String(i.quality).toLowerCase()))
    for (const relative of collectLyricFiles(dir, dir)) {
        if (referenced.has(relative)) continue
        const candidatePath = resolveCacheRelativePath(dir, relative)
        if (!candidatePath || path.dirname(candidatePath) !== path.dirname(targetLrcPath)) continue
        const candidateQuality = qualitySegmentOf(path.basename(candidatePath, '.lrc'))
        // 同一首歌的另一音质已在该目录里且还没歌词时，那份 .lrc 归它，不抢
        if (candidateQuality && waitingQualities.has(candidateQuality)) continue
        if (swapQualitySegment(path.basename(candidatePath, '.lrc'), quality) !== path.basename(targetLrcPath, '.lrc')) continue
        try {
            fs.renameSync(candidatePath, targetLrcPath)
        } catch (e) {
            continue
        }
        item.lyricFilename = path.relative(dir, targetLrcPath).replace(/\\/g, '/')
        item.hasLyric = true
        indexManager.save(normalizedUsername, folder)
        console.log(`[文件缓存] 未引用歌词已对齐至音频: ${relative} -> ${item.lyricFilename}`)
        return true
    }
    return false
}

const ensureCachedLyrics = async (
    songInfo: any,
    quality: string | undefined,
    username: string | undefined,
    isOnlyDownload: boolean | undefined,
    audioPath: string,
    folder: 'cache' | 'music',
    shouldCacheLyric: boolean,
    shouldEmbedLyric: boolean,
    prefetchedLyricText?: string | null,
    embedAlreadyAttempted: boolean = false,
) => {
    if ((!shouldCacheLyric && !shouldEmbedLyric) || !_lyricFetcher || !fs.existsSync(audioPath)) return

    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const id = normalizeSongId(songInfo)
    const resolvedQuality = quality || 'unknown'
    const relativeAudioPath = path.relative(getCacheDir(normalizedUsername, folder === 'music'), audioPath).replace(/\\/g, '/')
    const item = indexManager.get(normalizedUsername, id, folder, resolvedQuality, true)
        || indexManager.getAll(normalizedUsername, folder).find(candidate => candidate.filename === relativeAudioPath)
    const lyricPath = audioPath.substring(0, audioPath.length - path.extname(audioPath).length) + '.lrc'
    let hasCachedLyric = fs.existsSync(lyricPath)
    let hasEmbedLyric = item?.hasEmbedLyric === true
    let metadataWritable = item?.metadataWritable !== false
    let metadataError = item?.metadataError
    let embedLyricError = item?.embedLyricError
    const audioContainer = item?.audioContainer || detectAudioContainer(audioPath)

    if (shouldEmbedLyric && !hasEmbedLyric && metadataWritable && !embedAlreadyAttempted) {
        let tagger: any
        try {
            tagger = new MusicTagger()
            tagger.loadPath(audioPath)
            const lyricsInTag = tagger.lyrics
            hasEmbedLyric = !!(lyricsInTag && lyricsInTag.trim().length > 10)
        } catch (e: any) {
            metadataWritable = false
            metadataError = getMetadataUnsupportedMessage(audioContainer)
            embedLyricError = metadataError
        } finally {
            try { if (tagger) tagger.dispose() } catch (e) { }
        }
    }

    const embedRequirementHandled = !shouldEmbedLyric || hasEmbedLyric || !metadataWritable || embedAlreadyAttempted
    if ((!shouldCacheLyric || hasCachedLyric) && embedRequirementHandled) {
        if (item && (item.hasLyric !== hasCachedLyric || item.hasEmbedLyric !== hasEmbedLyric || item.metadataWritable !== metadataWritable || item.embedLyricError !== embedLyricError)) {
            item.hasLyric = hasCachedLyric
            item.lyricFilename = hasCachedLyric
                ? path.relative(getCacheDir(normalizedUsername, folder === 'music'), lyricPath).replace(/\\/g, '/')
                : undefined
            item.hasEmbedLyric = hasEmbedLyric
            item.audioContainer = audioContainer
            item.metadataWritable = metadataWritable
            item.metadataError = metadataError
            item.embedLyricError = embedLyricError
            indexManager.save(normalizedUsername, folder)
        }
        return
    }

    try {
        const lyricText = prefetchedLyricText !== undefined
            ? prefetchedLyricText
            : await _lyricFetcher({ ...songInfo, quality: resolvedQuality }, username)
        if (!lyricText) return

        if (shouldCacheLyric && !hasCachedLyric) {
            const lyricsObj = parseLyrics(lyricText)
            hasCachedLyric = saveLyricCache(
                { ...songInfo, quality: resolvedQuality },
                lyricsObj,
                username,
                isOnlyDownload,
            ) || fs.existsSync(lyricPath)
        }

        if (shouldEmbedLyric && !hasEmbedLyric && metadataWritable && !embedAlreadyAttempted) {
            const embedResult = embedLyricsIntoFile(audioPath, lyricText)
            hasEmbedLyric = embedResult.hasEmbedLyric
            metadataWritable = embedResult.metadataWritable
            metadataError = embedResult.metadataWritable ? undefined : embedResult.error
            embedLyricError = embedResult.error
            if (embedResult.success) {
                console.log(`[文件缓存] 已成功嵌入 USLT 歌词标签: ${songInfo.name || songInfo.title || path.basename(audioPath)}`)
            } else {
                console.warn(`[文件缓存] 无法写入歌词标签 (${path.basename(audioPath)}): ${embedResult.error}`)
            }
        }

        const finalItem = indexManager.get(normalizedUsername, id, folder, resolvedQuality, true) || item
        if (finalItem) {
            if (shouldCacheLyric && hasCachedLyric) {
                finalItem.hasLyric = true
                finalItem.lyricFilename = path.relative(getCacheDir(normalizedUsername, folder === 'music'), lyricPath).replace(/\\/g, '/')
            }
            if (shouldEmbedLyric) {
                finalItem.hasEmbedLyric = hasEmbedLyric
                finalItem.audioContainer = audioContainer
                finalItem.metadataWritable = metadataWritable
                finalItem.metadataError = metadataError
                finalItem.embedLyricError = embedLyricError
            }
            indexManager.save(normalizedUsername, folder)
        }
    } catch (err: any) {
        console.warn(`[文件缓存] 补全歌词缓存失败 (${path.basename(audioPath)}): ${err?.message || err}`)
    }
}

export interface DownloadProvenance {
    requestedSource?: string
    downloadSource?: string
    sourceName?: string
    customTargetDir?: string
}

export const downloadAndCache = (...args: Parameters<typeof downloadAndCacheImpl>): Promise<void> => {
    const [song, url, quality, username, signal, onlyDownload, cacheLyric = true, embedLyric = true, provenance = {}] = args
    if (signal?.aborted) return Promise.reject(new Error('Aborted'))
    const dir = provenance.customTargetDir || ensureDir(username, onlyDownload)
    const key = JSON.stringify([path.resolve(dir), normalizeSongId(song), quality || 'unknown'])
    const signature = JSON.stringify([url, username, !!onlyDownload, cacheLyric, embedLyric,
        provenance.requestedSource, provenance.downloadSource, provenance.sourceName])
    const existing = downloadJobs.get(key)
    if (existing) {
        // A joiner's cancellation ends only its wait. The creator still owns the actual transfer.
        const joined = signal ? new Promise<void>((resolve, reject) => {
            const onAbort = () => { cleanup(); reject(new Error('Aborted')) }
            const cleanup = () => signal.removeEventListener('abort', onAbort)
            signal.addEventListener('abort', onAbort, { once: true })
            existing.promise.then(() => { cleanup(); resolve() }, err => { cleanup(); reject(err) })
            if (signal.aborted) onAbort()
        }) : existing.promise
        return joined.then(() => {
            // Serialize differing requirements through the normal cache/lyric/provenance path.
            if (existing.signature !== signature) return downloadAndCache(...args)
        }, err => {
            // The creator may cancel, but an unaborted caller must not become paused as well.
            if (err?.message === 'Aborted' && !signal?.aborted) return downloadAndCache(...args)
            throw err
        })
    }
    let releaseWrite: () => void
    try { releaseWrite = beginCloudBackup() } catch (error) { return Promise.reject(error) }
    const protectedFiles = new Map<string, () => void>()
    const cleanupLocation = getUserCacheLocation(username)
    const job = cacheWriteScope.run(protectedFiles, async () => {
        const releaseSlot = await downloadSemaphore.acquire(signal)
        try {
            if (signal?.aborted) throw new Error('Aborted')
            return await downloadAndCacheImpl(...args)
        } finally {
            releaseSlot()
        }
    }).finally(() => {
        for (const release of protectedFiles.values()) release()
        // Let promise consumers open the file before it becomes eligible for eviction.
        if (!onlyDownload && !provenance.customTargetDir && !isRemasterStage(username)) {
            setTimeout(() => void cleanupUserCache(username && username !== 'default' ? username : '_open', cleanupLocation, false).catch(error => console.error('[cache] deferred cleanup failed:', error)), 31000).unref()
        }
        releaseWrite()
        if (downloadJobs.get(key)?.promise === job) downloadJobs.delete(key)
    })
    // 文件成功落盘后，发一个与 openlist 无关的通用事件，供各模块（如 openlist 备份）订阅
    job.then(() => {
      const lx = (globalThis as any).lx
      if (lx?.fileCachedListeners?.length) {
        const info = { username, quality: quality || 'unknown', dir }
        for (const fn of lx.fileCachedListeners) {
          try { fn(info) } catch (e) { console.error('[fileCache] fileCached listener error:', e) }
        }
      }
    }).catch(() => {})
    downloadJobs.set(key, { promise: job, signature })
    return job
}

const downloadAndCacheImpl = async (songInfo: any, url: string, quality?: string, username?: string, signal?: AbortSignal, isOnlyDownload?: boolean, shouldCacheLyric: boolean = true, shouldEmbedLyric: boolean = true, provenance: DownloadProvenance = {}) => {
    const dir = provenance.customTargetDir || ensureDir(username, isOnlyDownload)
    const baseName = getFileName(songInfo, quality, isOnlyDownload, username)
    // An aborted transfer may still have delayed cleanup; retries need a different temp file.
    const tempPath = path.join(dir, baseName + '.' + crypto.randomBytes(8).toString('hex') + '.tmp')
    const songKey = getProgressKey(normalizeSongId(songInfo) + '_' + (quality || 'unknown'), username)
    const requestedSource = provenance.requestedSource || songInfo.requestedSource || songInfo.source || 'unknown'
    const downloadSource = detectDownloadSource(url, provenance.downloadSource || songInfo.downloadSource || songInfo.source)
    const sourceName = provenance.sourceName || songInfo.sourceName

    const result = checkCache({ ...songInfo, quality, exactQuality: true, includeCustom: false }, username, false)
    if (result.path) protectCachePath(result.path)
    if (result.exists && !result.isCollision) {
        const targetFolder: 'cache' | 'music' = isOnlyDownload ? 'music' : 'cache'
        if (result.folder === targetFolder && result.path) {
            alignOrphanLyric(username, normalizeSongId(songInfo), quality || result.quality, targetFolder)
            await ensureCachedLyrics(songInfo, quality || result.quality, username, isOnlyDownload, result.path, targetFolder, shouldCacheLyric, shouldEmbedLyric)
            console.log(`[文件缓存] 歌曲已存在于 ${targetFolder}，跳过下载: ${result.filename}`)
            // 通知前端轮询：目标目录文件已存在，视为立即完成
            cacheProgress.set(songKey, { progress: 100, status: 'exists' })
            expireProgress(songKey)
            return Promise.resolve()
        }

        if (isOnlyDownload && result.folder === 'cache' && result.path) {
            const requestedOrCachedQuality = quality || result.quality || 'unknown'
            const inspection = inspectAudioFile(result.path, requestedOrCachedQuality)
            const actualQuality = inspection.quality || requestedOrCachedQuality
            const sourceExt = path.extname(result.filename || result.path) || '.mp3'
            const ext = inspection.extension || sourceExt
            const finalBaseName = getFileName(songInfo, actualQuality, isOnlyDownload, username)
            const finalPath = path.join(dir, finalBaseName + ext)
            protectCachePath(finalPath)
            if (!fs.existsSync(finalPath)) {
                fs.copyFileSync(result.path, finalPath)
            }

            const metadata = extractSongMetadata(songInfo)
            const id = metadata.id || String(songInfo.id || songInfo.songmid)
            const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
            const cachedItem = getIndexItemByFilename(result.filename, normalizedUsername)
            const actualDownloadSource = cachedItem?.downloadSource || downloadSource
            const actualSourceName = cachedItem?.sourceName || sourceName
            const stat = fs.statSync(finalPath)
            let hasCover = false
            let hasEmbedLyric = false
            let metadataWritable = false
            const audioContainer = inspection.audioContainer
            try {
                const tagger = new MusicTagger()
                tagger.loadPath(finalPath)
                hasCover = hasValidEmbeddedCover(tagger.pictures)
                const lyricsInTag = tagger.lyrics
                hasEmbedLyric = !!(lyricsInTag && lyricsInTag.trim().length > 10)
                metadataWritable = true
                tagger.dispose()
            } catch (e) { }

            let coverType: CacheItem['coverType'] = hasCover ? 'embedded' : 'none'
            if (!hasCover) {
                const sourceCover = await getCacheCover(result.filename, normalizedUsername)
                if (sourceCover?.data?.length && writeCoverCache(path.basename(finalPath), normalizedUsername, sourceCover.data, sourceCover.mime, stat)) {
                    hasCover = true
                    coverType = 'cached'
                } else if (hasUsableRemoteCover(metadata.img)) {
                    hasCover = true
                    coverType = 'remote'
                }
            }

            let lyricFilename: string | undefined
            const sourceLyricPath = result.path.substring(0, result.path.length - sourceExt.length) + '.lrc'
            if (shouldCacheLyric && fs.existsSync(sourceLyricPath)) {
                const targetLyricPath = path.join(dir, finalBaseName + '.lrc')
                fs.copyFileSync(sourceLyricPath, targetLyricPath)
                lyricFilename = path.basename(targetLyricPath)
            }

            indexManager.update(normalizedUsername, {
                id, songmid: id, name: metadata.name, singer: metadata.singer,
                album: metadata.album, albumId: metadata.albumId, img: metadata.img,
                interval: metadata.interval, source: metadata.source, requestedSource,
                downloadSource: actualDownloadSource, sourceName: actualSourceName,
                quality: actualQuality, filename: path.basename(finalPath),
                folder: 'music', mtime: Date.now(), size: stat.size,
                lyricFilename,
                ext: ext.replace('.', ''),
                hasCover,
                coverType,
                hasLyric: !!lyricFilename,
                hasEmbedLyric,
                audioContainer,
                bitrate: inspection.bitrate,
                sampleRate: inspection.sampleRate,
                bitDepth: inspection.bitDepth,
                metadataWritable,
                metadataError: metadataWritable ? undefined : getMetadataUnsupportedMessage(audioContainer),
                nativeIds: cachedItem?.nativeIds || extractNativeIds(songInfo)
            }, 'music')

            await ensureCachedLyrics(songInfo, actualQuality, username, true, finalPath, 'music', shouldCacheLyric, shouldEmbedLyric)
            alignOrphanLyric(username, id, actualQuality, 'music')

            // 音频/歌词/封面都已迁到下载目录，删除缓存副本，避免双份占盘且播放继续命中缓存
            try {
                removeCacheFile(result.filename, normalizedUsername, 'cache')
                console.log(`[文件缓存] 已删除缓存副本: ${result.filename}`)
            } catch (e) {
                console.warn(`[文件缓存] 删除缓存副本失败: ${result.filename}`, e)
            }

            // 通知 OpenList 上传监听器：晋升到 music 目录的新文件可纳入上传
            const lxPromote = (globalThis as any).lx
            if (lxPromote?.fileCachedUploadListeners?.length) {
                for (const fn of lxPromote.fileCachedUploadListeners) {
                    try {
                        fn({ user: normalizedUsername, folderType: 'music', localPath: finalPath, meta: { source: metadata.source, songmid: id, quality: actualQuality, origin: 'platform', explicit: provenance.explicitDownload === true } })
                    } catch (e) {
                        console.warn('[fileCache] fileCachedUpload listener error:', e)
                    }
                }
            }

            console.log(`[文件缓存] 已复制缓存歌曲至下载目录: ${path.basename(finalPath)}`)
            cacheProgress.set(songKey, { progress: 100, status: 'finished', total: stat.size, received: stat.size })
            expireProgress(songKey)
            return Promise.resolve()
        }

        console.log(`[文件缓存] 歌曲已存在于 ${result.folder}，跳过下载: ${result.filename}`)
        cacheProgress.set(songKey, { progress: 100, status: 'exists' })
        expireProgress(songKey)
        return Promise.resolve()
    }

    if (signal?.aborted) return

    // Q1：缓存未命中时先查 OpenList 是否已有该文件的 verified 备份，有则直接取回，
    // 避免回源平台重复下载并重新上传（保留平台来源字段，仅用 origin 标记回写管道）。
    // 该路径对「原生客户端 / Web / Subsonic」等走 lx-server 的请求统一生效——
    // 因为 OpenList 上传备份本身也是全局触发（见 downloadAndCacheImpl 的 fileCachedUploadListeners），
    // 故「优先使用 OpenList 取回」不限定 Subsonic。是否启用由 openlist 自身开关（enable + 用户备份配置）决定，
    // 由 openlist.playback.enable 总开关控制；Subsonic 的入口开关不影响 Web 下载器。
    const restoreUser = (username && username !== 'default') ? username : '_open'
    {
      const targetFolder: 'cache' | 'music' = isOnlyDownload ? 'music' : 'cache'
      const restoreResolver = (globalThis as any).lx?.cacheRestoreResolver
      protectCachePath(path.join(dir, baseName + '.mp3'))
      const restored = restoreResolver ? await restoreResolver(restoreUser, targetFolder, dir, baseName, quality || 'unknown', signal) : null
      if (restored) {
        cacheProgress.set(songKey, { progress: 100, status: 'finished', total: restored.size, received: restored.size })
        expireProgress(songKey)
        return Promise.resolve()
      }
    }

    if (signal?.aborted) return

    // 立即同步占坑标记下载中，关闭“拿到 200 响应前”的并发竞态窗口；
    // 后续到达的相同 songKey 请求会被上面的守卫跳过，不再重复下载。
    cacheProgress.set(songKey, { progress: 0, status: 'downloading', total: 0, received: 0, speed: 0, updatedAt: Date.now() })
    console.log(`[文件缓存] 开始下载歌曲: ${baseName}`)

    return new Promise<void>((resolve, reject) => {
        let req: http.ClientRequest
        let fileStream: fs.WriteStream | undefined
        let settled = false
        let redirectCount = 0
        const MAX_REDIRECTS = 10

        const safeUnlink = (stream?: fs.WriteStream, filePath?: string) => {
            if (!filePath) return
            try {
                if (stream && !stream.destroyed) {
                    stream.destroy()
                }
            } catch { }
            setTimeout(() => {
                try {
                    if (fs.existsSync(filePath)) {
                        fs.unlink(filePath, () => { })
                    }
                } catch { }
            }, 50)
        }

        const fail = (err: Error) => {
            if (settled) return
            const message = err.message || 'Download failed'
            cacheProgress.set(songKey, { progress: 0, status: 'error', errorMsg: message })
            settle(() => reject(err))
        }

        const settle = (fn: () => void) => {
            if (settled) return
            settled = true
            if (signal) signal.removeEventListener('abort', abortHandler)
            fn()
        }

        const abortHandler = () => {
            if (req) req.destroy()
            safeUnlink(fileStream, tempPath)
            cacheProgress.delete(songKey)
            settle(() => reject(new Error('Aborted')))
        }

        if (signal) signal.addEventListener('abort', abortHandler)

        // 递归下载，自动跟随 3xx 重定向（浏览器会自动跟随，但 http.get 不会）
        const downloadFrom = (currentUrl: string) => {
            if (signal?.aborted) {
                fail(new Error('Aborted'))
                return
            }
            const protocol = currentUrl.startsWith('https') ? https : http
            req = protocol.get(currentUrl, (res) => {
                const status = res.statusCode || 0
                // 处理重定向：301/302/303/307/308
                if ([301, 302, 303, 307, 308].includes(status)) {
                    const location = res.headers['location']
                    res.resume() // 消费响应体，避免连接挂起
                    if (!location) {
                        safeUnlink(fileStream, tempPath)
                        fail(new Error(`Status: ${status} (missing Location header)`))
                        return
                    }
                    if (redirectCount >= MAX_REDIRECTS) {
                        safeUnlink(fileStream, tempPath)
                        fail(new Error(`Too many redirects (${MAX_REDIRECTS})`))
                        return
                    }
                    redirectCount++
                    let nextUrl = ''
                    try {
                        nextUrl = new URL(location, currentUrl).toString()
                    } catch {
                        try {
                            nextUrl = new URL(encodeURI(location), currentUrl).toString()
                        } catch (err: any) {
                            safeUnlink(fileStream, tempPath)
                            fail(new Error(`Invalid redirect Location URL: ${location}`))
                            return
                        }
                    }
                    console.log(`[文件缓存] 触发重定向 ${status} -> ${nextUrl} (${redirectCount}/${MAX_REDIRECTS})`)
                    downloadFrom(nextUrl)
                    return
                }
                if (status !== 200) {
                    safeUnlink(fileStream, tempPath)
                    fail(new Error(`Status: ${status}`))
                    return
                }


            cacheProgress.set(songKey, { progress: 0, status: 'downloading', total: 0, received: 0, speed: 0, updatedAt: Date.now() })
            const total = parseInt(res.headers['content-length'] || '0', 10)
            let received = 0
            let lastSpeedAt = Date.now()
            let lastSpeedBytes = 0
            let currentSpeed = 0
            const contentType = res.headers['content-type'] || ''
            let headerExt = '.mp3'
            if (contentType.includes('audio/flac')) headerExt = '.flac'
            else if (contentType.includes('audio/ogg')) headerExt = '.ogg'
            else if (contentType.includes('audio/x-m4a') || contentType.includes('audio/mp4')) headerExt = '.m4a'
            else if (contentType.includes('audio/wav')) headerExt = '.wav'

            fileStream = fs.createWriteStream(tempPath)
            let writeFinished = false
            res.on('data', (chunk) => {
                received += chunk.length
                const now = Date.now()
                if (now - lastSpeedAt >= 1000) {
                    currentSpeed = Math.max(0, (received - lastSpeedBytes) / ((now - lastSpeedAt) / 1000))
                    lastSpeedAt = now
                    lastSpeedBytes = received
                }
                const progress = total > 0 ? Math.round((received / total) * 100) : 0
                cacheProgress.set(songKey, { progress, status: 'downloading', total, received, speed: currentSpeed, updatedAt: now })
            })

            res.pipe(fileStream)
            fileStream.on('finish', () => { writeFinished = true })
            fileStream.on('close', async () => {
                if (settled) return
                if (!writeFinished) {
                    safeUnlink(fileStream, tempPath)
                    fail(new Error('Download stream closed before write finished'))
                    return
                }
                if (total > 0 && received < total) {
                    safeUnlink(fileStream, tempPath)
                    fail(new Error(`Download incomplete: ${received}/${total}`))
                    return
                }
                cacheProgress.set(songKey, { progress: 100, status: 'tagging', total, received, speed: 0, updatedAt: Date.now() })

                let ext = headerExt
                if (fs.existsSync(tempPath)) {
                    try {
                        const { fileTypeFromFile } = await import('file-type')
                        const type = await fileTypeFromFile(tempPath)
                        if (type) ext = `.${type.ext}`
                    } catch (e) { }
                }

                const inspection = inspectAudioFile(tempPath, quality)
                ext = inspection.extension || ext
                const actualQuality = inspection.quality || quality || 'unknown'

                // 试听片段 / 残缺音频防御检查：
                // 如果期望时长 > 60s，但下载到的音频时长过短（如网易云等平台返回的 30s-45s 试听片段），拒绝写入缓存
                const expectedDurationSec = parseDurationSeconds(songInfo.interval || songInfo.meta?.interval)
                const actualDurationSec = inspection.duration ? Math.round(inspection.duration / 1000) : 0
                if (expectedDurationSec > 60 && actualDurationSec > 0) {
                    const isTeaser = actualDurationSec < 60 ||
                        (actualDurationSec < expectedDurationSec * 0.5) ||
                        (actualDurationSec <= 90 && (expectedDurationSec - actualDurationSec) > 45)
                    if (isTeaser) {
                        console.warn(`[文件缓存] 检测到试听片段/音频残缺 (${actualDurationSec}s vs 预期 ${expectedDurationSec}s)，拒绝写入缓存: ${songInfo.name || getFileName(songInfo, actualQuality, isOnlyDownload, username)}`)
                        safeUnlink(fileStream, tempPath)
                        fail(new Error(`试听片段 (${actualDurationSec}s / 预期 ${expectedDurationSec}s)，已拒绝写入缓存`))
                        return
                    }
                }
                if (expectedDurationSec > 120 && actualDurationSec === 0) {
                    const stat = fs.existsSync(tempPath) ? fs.statSync(tempPath) : null
                    if (stat && stat.size < 300 * 1024) {
                        console.warn(`[文件缓存] 检测到异常过小音频文件 (${stat.size} bytes vs 预期时长 ${expectedDurationSec}s)，拒绝写入缓存: ${songInfo.name || getFileName(songInfo, actualQuality, isOnlyDownload, username)}`)
                        safeUnlink(fileStream, tempPath)
                        fail(new Error(`音频文件过小 (${stat.size} bytes / 预期 ${expectedDurationSec}s)，已拒绝写入缓存`))
                        return
                    }
                }

                const finalBaseName = getFileName(songInfo, actualQuality, isOnlyDownload, username)
                const finalPath = path.join(dir, finalBaseName + ext)
                protectCachePath(finalPath)
                fs.rename(tempPath, finalPath, async (err) => {
                    if (err) {
                        safeUnlink(fileStream, tempPath)
                        fail(err)
                        return
                    }

                    let imageBuffer: Buffer | undefined
                    let imageMime = 'image/jpeg'
                    try {
                        const imageUrl = songInfo.img || (songInfo.meta && songInfo.meta.picUrl)
                        if (imageUrl && imageUrl.startsWith('http') && !isPlaceholderCoverUrl(imageUrl)) {
                            const chunks: Buffer[] = []
                            let receivedBytes = 0
                            let abortedBySize = false
                            const p = imageUrl.startsWith('https') ? https : http
                            imageBuffer = await new Promise((resolveI, rejectI) => {
                                const imgReq = p.get(imageUrl, ires => {
                                    if (ires.statusCode && ires.statusCode >= 400) {
                                        ires.resume()
                                        rejectI(new Error(`Cover status: ${ires.statusCode}`))
                                        return
                                    }
                                    const contentLength = Number.parseInt(String(ires.headers['content-length'] || '0'), 10)
                                    if (Number.isFinite(contentLength) && contentLength > MAX_COVER_BYTES) {
                                        abortedBySize = true
                                        ires.resume()
                                        imgReq.destroy(new Error(`Cover too large: ${contentLength} bytes`))
                                        return
                                    }
                                    imageMime = String(ires.headers['content-type'] || 'image/jpeg').split(';')[0]
                                    ires.on('data', (c: Buffer) => {
                                        if (abortedBySize) return
                                        receivedBytes += c.length
                                        if (receivedBytes > MAX_COVER_BYTES) {
                                            abortedBySize = true
                                            chunks.length = 0
                                            imgReq.destroy(new Error(`Cover exceeded limit: ${receivedBytes} bytes`))
                                            return
                                        }
                                        chunks.push(c)
                                    })
                                    ires.on('end', () => {
                                        if (abortedBySize) return
                                        resolveI(Buffer.concat(chunks))
                                    })
                                    ires.on('error', rejectI)
                                })
                                imgReq.on('error', rejectI)
                                imgReq.setTimeout(10000, () => {
                                    imgReq.destroy(new Error('Cover download timeout'))
                                })
                            })
                        }
                    } catch (e) { }

                    let prefetchedLyricText: string | null | undefined = undefined
                    if (shouldEmbedLyric && _lyricFetcher) {
                        try {
                            prefetchedLyricText = await _lyricFetcher({ ...songInfo, quality: actualQuality }, username)
                        } catch (e: any) {
                            console.warn(`[文件缓存] 预获取待嵌入歌词失败 (${path.basename(finalPath)}): ${e?.message || e}`)
                        }
                    }

                    const metadata = extractSongMetadata(songInfo)
                    const id = metadata.id || String(songInfo.id || songInfo.songmid)
                    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
                    const folderType: 'cache' | 'music' = isOnlyDownload ? 'music' : 'cache'

                    if (!provenance.customTargetDir) {
                        indexManager.update(normalizedUsername, {
                            id, songmid: id, name: metadata.name, singer: metadata.singer,
                            album: metadata.album, albumId: metadata.albumId, img: metadata.img,
                            interval: metadata.interval, source: metadata.source, requestedSource,
                            downloadSource, sourceName,
                            quality: actualQuality, filename: finalBaseName + ext,
                            folder: folderType, mtime: Date.now(), size: received,
                            ext: ext.replace('.', ''), hasCover: false, hasLyric: false,
                            audioContainer: inspection.audioContainer,
                            bitrate: inspection.bitrate,
                            sampleRate: inspection.sampleRate,
                            bitDepth: inspection.bitDepth,
                            nativeIds: extractNativeIds(songInfo)
                        }, folderType)
                    }

                    let tagger: any
                    let metadataWritable = false
                    let attemptedEmbedLyric = false
                    try {
                        tagger = new MusicTagger()
                        tagger.loadPath(finalPath)
                        tagger.title = metadata.name
                        tagger.artist = metadata.singer
                        tagger.album = metadata.album
                        if (imageBuffer && imageBuffer.length > 0) tagger.pictures = [new MetaPicture(imageMime, new Uint8Array(imageBuffer), 'Cover')]
                        if (shouldEmbedLyric && prefetchedLyricText && prefetchedLyricText.trim().length > 0) {
                            tagger.lyrics = prefetchedLyricText
                            attemptedEmbedLyric = true
                        }
                        tagger.save()
                        metadataWritable = true
                    } catch (e) {
                    } finally {
                        try { if (tagger) tagger.dispose() } catch (e) { }
                    }

                    const taggedStats = fs.statSync(finalPath)
                    const { hasEmbeddedCover, hasEmbedLyric } = metadataWritable
                        ? readEmbeddedTagState(finalPath)
                        : { hasEmbeddedCover: false, hasEmbedLyric: false }
                    if (attemptedEmbedLyric) {
                        if (hasEmbedLyric) {
                            console.log(`[文件缓存] 已成功嵌入 USLT 歌词标签: ${songInfo.name || songInfo.title || path.basename(finalPath)}`)
                        } else if (metadataWritable) {
                            console.warn(`[文件缓存] 歌词标签写入后校验失败 (${path.basename(finalPath)})，已保留外置歌词文件`)
                        }
                    }
                    let finalHasCover = hasEmbeddedCover
                    if (!finalHasCover && imageBuffer?.length) {
                        finalHasCover = writeCoverCache(finalBaseName + ext, normalizedUsername, imageBuffer, imageMime, taggedStats)
                    }
                    const embedLyricError = shouldEmbedLyric
                        ? (!metadataWritable
                            ? getMetadataUnsupportedMessage(inspection.audioContainer)
                            : (attemptedEmbedLyric && !hasEmbedLyric
                                ? '歌词标签写入后校验失败，已保留外置歌词文件'
                                : undefined))
                        : undefined
                    const taggedItem = indexManager.get(normalizedUsername, id, folderType, actualQuality)
                    if (taggedItem) {
                        taggedItem.coverType = hasEmbeddedCover
                            ? 'embedded'
                            : finalHasCover
                                ? 'cached'
                                : hasUsableRemoteCover(metadata.img)
                                    ? 'remote'
                                    : 'none'
                        taggedItem.hasCover = taggedItem.coverType !== 'none'
                        taggedItem.audioContainer = inspection.audioContainer
                        taggedItem.metadataWritable = metadataWritable
                        taggedItem.metadataError = metadataWritable ? undefined : getMetadataUnsupportedMessage(taggedItem.audioContainer)
                        if (shouldEmbedLyric) {
                            taggedItem.hasEmbedLyric = hasEmbedLyric
                            taggedItem.embedLyricError = embedLyricError
                        }
                        taggedItem.coverCheckedVersion = COVER_CHECK_VERSION
                        taggedItem.coverCheckedMtime = taggedStats.mtimeMs
                        taggedItem.coverCheckedSize = taggedStats.size
                        taggedItem.mtime = taggedStats.mtimeMs
                        taggedItem.size = taggedStats.size
                        indexManager.save(normalizedUsername, folderType)
                    }

                    await ensureCachedLyrics(
                        songInfo,
                        actualQuality,
                        username,
                        isOnlyDownload,
                        finalPath,
                        folderType,
                        shouldCacheLyric,
                        shouldEmbedLyric,
                        prefetchedLyricText,
                        attemptedEmbedLyric,
                    )
                    alignOrphanLyric(username, id, actualQuality, folderType)

                    // [OpenList 备份] 音频落盘后，发中性事件由 openlist 模块订阅并判定是否上传
                    const lxU = (globalThis as any).lx
                    if (lxU?.fileCachedUploadListeners?.length) {
                        for (const fn of lxU.fileCachedUploadListeners) {
                            try {
                                fn({ user: normalizedUsername, folderType, localPath: finalPath, meta: { source: metadata.source, songmid: id, quality: actualQuality, origin: 'platform', explicit: provenance.explicitDownload === true } })
                            } catch (e) {
                                console.warn('[fileCache] fileCachedUpload listener error:', e)
                            }
                        }
                    }

                    cacheProgress.set(songKey, { progress: 100, status: 'finished', total: total || received, received, speed: 0, updatedAt: Date.now() })
                    expireProgress(songKey)
                    settle(() => { resolve(); void checkAndCleanupCache(username) })
                })
            })
            fileStream.on('error', (err) => { safeUnlink(fileStream, tempPath); fail(err) })
        })
        req.on('error', (err) => { safeUnlink(fileStream, tempPath); fail(err) })
        req.setTimeout(30000, () => {
            safeUnlink(fileStream, tempPath)
            req.destroy(new Error('Download request timeout'))
        })
        }

        downloadFrom(url)
    })
}

const normalizeCacheUsername = (username?: string) => (
    username && username !== '_open' && username !== 'default' ? username : '_open'
)

const resolveMusicPath = (root: string, relativePath: string) => {
    const resolvedRoot = path.resolve(root)
    const resolvedPath = path.resolve(root, relativePath)
    if (resolvedPath !== resolvedRoot && !resolvedPath.startsWith(resolvedRoot + path.sep)) {
        throw new Error('Invalid music file path')
    }
    return resolvedPath
}

const getAvailableRemasterTarget = (
    root: string,
    subPath: string,
    preferredBaseName: string,
    extension: string,
    oldAudioPath: string,
    oldLyricPath: string,
    needsLyric: boolean,
) => {
    for (let index = 0; index < 10000; index++) {
        const suffix = index === 0 ? '' : ` (${index + 1})`
        const baseName = preferredBaseName.substring(0, Math.max(1, 200 - suffix.length)) + suffix
        const audioFilename = path.join(subPath, baseName + extension).replace(/\\/g, '/').replace(/^\.\//, '')
        const lyricFilename = path.join(subPath, baseName + '.lrc').replace(/\\/g, '/').replace(/^\.\//, '')
        const audioPath = resolveMusicPath(root, audioFilename)
        const lyricPath = resolveMusicPath(root, lyricFilename)
        const audioConflict = audioPath !== oldAudioPath && fs.existsSync(audioPath)
        const lyricConflict = needsLyric && lyricPath !== oldLyricPath && fs.existsSync(lyricPath)
        if (!audioConflict && !lyricConflict) {
            return { audioFilename, lyricFilename, audioPath, lyricPath }
        }
    }
    throw new Error('无法生成不冲突的目标文件名')
}

export const getDownloadedMusicItems = async (username?: string) => {
    const normalizedUsername = normalizeCacheUsername(username)
    await syncCacheIndex(normalizedUsername, ['music'])
    return indexManager.getAll(normalizedUsername, 'music').map(item => ({ ...item }))
}

export const replaceDownloadedMusicItem = async (
    username: string,
    originalItem: CacheItem,
    songInfo: any,
    url: string,
    quality: string,
    signal?: AbortSignal,
) => {
    const normalizedUsername = normalizeCacheUsername(username)
    const root = getCacheDir(normalizedUsername, true)
    const currentItem = indexManager.getAll(normalizedUsername, 'music').find(item => item.filename === originalItem.filename)
    if (!currentItem || currentItem.id !== originalItem.id || currentItem.quality !== originalItem.quality) {
        throw new Error('原文件已发生变化或已不存在')
    }
    if (quality === currentItem.quality) throw new Error('实际音质与原音质相同，无需替换')

    const oldAudioPath = resolveMusicPath(root, currentItem.filename)
    if (!fs.existsSync(oldAudioPath)) throw new Error('原文件已不存在')
    const oldAudioSize = fs.statSync(oldAudioPath).size

    const stageUsername = remasterStaging.create(normalizedUsername, getUserNamingPattern(normalizedUsername))
    const backupSuffix = `.remaster-${crypto.randomBytes(6).toString('hex')}.bak`
    const oldAudioBackup = oldAudioPath + backupSuffix
    let oldLyricPath = ''
    let oldLyricBackup = ''
    let targetAudioPath = ''
    let targetLyricPath = ''
    let replacementItem: CacheItem | null = null
    let backedUpOldAudio = false
    let backedUpOldLyric = false
    let installedNewAudio = false
    let installedNewLyric = false
    let updatedNewIndex = false
    let removedOldIndex = false

    try {
        const stageRoot = getCacheDir(stageUsername, true)
        await downloadAndCache(songInfo, url, quality, stageUsername, signal, true, true, true)
        if (signal?.aborted) throw new Error('Aborted')

        const stagedItems = indexManager.getAll(stageUsername, 'music')
        const targetId = normalizeSongId(songInfo)
        const downloadedItem = stagedItems.find(item => item.id === targetId) || stagedItems[0]
        if (!downloadedItem) throw new Error('新音质文件未写入暂存索引')

        const sourceAudioPath = resolveMusicPath(stageRoot, downloadedItem.filename)
        const sourceStats = fs.existsSync(sourceAudioPath) ? fs.statSync(sourceAudioPath) : null
        if (!sourceStats?.isFile() || sourceStats.size <= 0) throw new Error('新音质文件无效或为空')
        if (sourceStats.size < oldAudioSize) {
            throw new Error(`新文件（${sourceStats.size} 字节）小于原文件（${oldAudioSize} 字节），音源可能返回了低质量文件，已拒绝替换`)
        }
        const stagedHasCover = readEmbeddedCoverState(sourceAudioPath)
        const originalCover = stagedHasCover
            ? null
            : ((await getCacheCover(downloadedItem.filename, stageUsername)) || (await getCacheCover(currentItem.filename, normalizedUsername)))

        oldLyricPath = currentItem.lyricFilename ? resolveMusicPath(root, currentItem.lyricFilename) : ''
        oldLyricBackup = oldLyricPath ? oldLyricPath + backupSuffix : ''
        const sourceLyricPath = downloadedItem.lyricFilename
            ? resolveMusicPath(stageRoot, downloadedItem.lyricFilename)
            : ''
        const targetSubPath = currentItem.subPath || ''
        const downloadedExtension = path.extname(downloadedItem.filename) || `.${downloadedItem.ext || 'mp3'}`
        const preferredBaseName = getFileName(songInfo, quality, true, normalizedUsername)
        const target = getAvailableRemasterTarget(
            root,
            targetSubPath,
            preferredBaseName,
            downloadedExtension,
            oldAudioPath,
            oldLyricPath,
            !!((sourceLyricPath && fs.existsSync(sourceLyricPath)) || (oldLyricPath && fs.existsSync(oldLyricPath))),
        )
        const targetFilename = target.audioFilename
        const targetLyricFilename = target.lyricFilename
        targetAudioPath = target.audioPath
        targetLyricPath = target.lyricPath

        fs.renameSync(oldAudioPath, oldAudioBackup)
        backedUpOldAudio = true
        if (oldLyricPath && fs.existsSync(oldLyricPath)) {
            fs.renameSync(oldLyricPath, oldLyricBackup)
            backedUpOldLyric = true
        }

        fs.mkdirSync(path.dirname(targetAudioPath), { recursive: true })
        safeRenameSync(sourceAudioPath, targetAudioPath)
        installedNewAudio = true

        let finalHasCover = readEmbeddedCoverState(targetAudioPath)
        if (!finalHasCover && originalCover?.data?.length) {
            let tagger: any
            try {
                tagger = new MusicTagger()
                tagger.loadPath(targetAudioPath)
                tagger.pictures = [
                    new MetaPicture(originalCover.mime || 'image/jpeg', new Uint8Array(originalCover.data), 'Cover'),
                ]
                tagger.save()
            } catch (e) {
                console.warn(`[文件缓存] 无法嵌入原封面 (${targetFilename})，转存为外置封面缓存`)
            } finally {
                try { if (tagger) tagger.dispose() } catch (e) { }
            }
            finalHasCover = readEmbeddedCoverState(targetAudioPath)
        }

        let finalLyricFilename: string | undefined
        if (sourceLyricPath && fs.existsSync(sourceLyricPath)) {
            fs.mkdirSync(path.dirname(targetLyricPath), { recursive: true })
            if (sourceLyricPath !== targetLyricPath) {
                safeRenameSync(sourceLyricPath, targetLyricPath)
                installedNewLyric = true
            }
            finalLyricFilename = targetLyricFilename
        } else if (backedUpOldLyric && fs.existsSync(oldLyricBackup)) {
            fs.mkdirSync(path.dirname(targetLyricPath), { recursive: true })
            fs.copyFileSync(oldLyricBackup, targetLyricPath)
            installedNewLyric = true
            finalLyricFilename = targetLyricFilename
        }

        const finalStats = fs.statSync(targetAudioPath)
        if (!finalHasCover && originalCover?.data?.length) {
            finalHasCover = writeCoverCache(
                targetFilename,
                normalizedUsername,
                originalCover.data,
                originalCover.mime || 'image/jpeg',
                finalStats,
            )
        }
        replacementItem = {
            ...downloadedItem,
            id: currentItem.id,
            songmid: currentItem.songmid || currentItem.id,
            source: currentItem.source,
            filename: targetFilename,
            folder: 'music',
            subPath: targetSubPath,
            lyricFilename: finalLyricFilename,
            hasLyric: !!finalLyricFilename,
            hasCover: finalHasCover,
            coverType: readEmbeddedCoverState(targetAudioPath) ? 'embedded' : finalHasCover ? 'cached' : hasUsableRemoteCover(downloadedItem.img) ? 'remote' : 'none',
            coverCheckedVersion: COVER_CHECK_VERSION,
            coverCheckedMtime: finalStats.mtimeMs,
            coverCheckedSize: finalStats.size,
            mtime: finalStats.mtimeMs,
            size: finalStats.size,
        }
        replacementItem.hasCover = replacementItem.coverType !== 'none'
        indexManager.removeByFilename(normalizedUsername, currentItem.filename, 'music')
        removedOldIndex = true
        indexManager.update(normalizedUsername, replacementItem, 'music')
        updatedNewIndex = true

        try {
            if (backedUpOldAudio && fs.existsSync(oldAudioBackup)) fs.unlinkSync(oldAudioBackup)
        } catch (cleanupError) {
            console.warn('[文件缓存] 清理重制音频备份失败:', cleanupError)
        }
        try {
            if (backedUpOldLyric && fs.existsSync(oldLyricBackup)) fs.unlinkSync(oldLyricBackup)
        } catch (cleanupError) {
            console.warn('[文件缓存] 清理重制歌词备份失败:', cleanupError)
        }
        return { ...replacementItem }
    } catch (err) {
        try {
            if (updatedNewIndex && replacementItem) {
                indexManager.removeByFilename(normalizedUsername, replacementItem.filename, 'music')
            }
            if (installedNewLyric && targetLyricPath && fs.existsSync(targetLyricPath)) fs.unlinkSync(targetLyricPath)
            if (installedNewAudio && targetAudioPath && fs.existsSync(targetAudioPath)) fs.unlinkSync(targetAudioPath)
            if (backedUpOldAudio && fs.existsSync(oldAudioBackup) && !fs.existsSync(oldAudioPath)) {
                fs.renameSync(oldAudioBackup, oldAudioPath)
            }
            if (backedUpOldLyric && fs.existsSync(oldLyricBackup) && !fs.existsSync(oldLyricPath)) {
                fs.renameSync(oldLyricBackup, oldLyricPath)
            }
            if (removedOldIndex || updatedNewIndex) {
                indexManager.update(normalizedUsername, currentItem, 'music')
            }
        } catch (rollbackError) {
            console.error('[文件缓存] 回滚重制替换操作失败:', rollbackError)
        }
        throw err
    } finally {
        indexManager.discard(stageUsername, 'music')
        indexManager.discard(stageUsername, 'cache')
        try {
            remasterStaging.release(stageUsername)
        } catch (cleanupError) {
            console.warn('[文件缓存] 清理重制暂存目录失败:', cleanupError)
        }
    }
}

export const stopUserTasks = (username: string, songKey?: string) => {
    const tasks = activeTasks.get(username)
    if (!tasks) return
    if (songKey) {
        const idx = tasks.findIndex(t => t.songKey === songKey)
        if (idx !== -1) { tasks[idx].controller.abort(); tasks.splice(idx, 1) }
    } else {
        tasks.forEach(t => t.controller.abort())
        activeTasks.delete(username)
    }
}

// [新增] 根据文件名从索引中查找对应条目（跨 cache/music 两个目录及双根目录）
export const getIndexItemByFilename = (filename: string, username: string) => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    for (const loc of getCacheLocations(normalizedUsername)) {
        for (const folder of ['cache', 'music'] as const) {
            const items = indexManager.getAll(normalizedUsername, folder, loc, false)
            const found = items.find((i: any) => i.filename === filename)
            if (found) return { ...found, folder }
        }
    }
    return null
}

// [新增] 暴露 lyricFetcher 引用，供外部接口（如 embedLyric）使用
export const getLyricFetcher = () => _lyricFetcher

/**
 * 按歌曲 ID 查找该用户已落盘的缓存/下载文件（cache 与 music 两个目录，兼容双根目录）。
 * 用于「仅上传实际播放过的缓存」：播放上报到达后按 ID 反查本地文件再排队上传。
 * 命中多个音质版本时会全部返回，由调用方决定上传哪些。
 */
export const findCachedFilesBySongId = (username: string, songId: string): Array<{ folder: 'cache' | 'music', localPath: string }> => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const target = String(songId || '').trim()
    if (!target || isRemasterStage(normalizedUsername)) return []
    const result: Array<{ folder: 'cache' | 'music', localPath: string }> = []
    const seen = new Set<string>()
    for (const loc of getCacheLocations(normalizedUsername)) {
        for (const folder of ['cache', 'music'] as const) {
            const dir = getCacheDir(normalizedUsername, folder === 'music', loc, false)
            for (const item of indexManager.getAll(normalizedUsername, folder, loc, false)) {
                if (normalizeSongId(item) !== target && String(item.songmid || '') !== target) continue
                const localPath = path.join(dir, item.filename)
                if (seen.has(localPath)) continue
                try {
                    if (fs.statSync(localPath).isFile()) {
                        seen.add(localPath)
                        result.push({ folder, localPath })
                    }
                } catch {
                    // 索引残留但文件已被清理，忽略
                }
            }
        }
    }
    return result
}

// [新增] 更新索引中指定文件的 hasEmbedLyric 状态（由 embedLyric 接口成功写入后调用）
export const setIndexEmbedLyric = (
    filename: string,
    username: string,
    value: boolean,
    metadata?: Pick<CacheItem, 'audioContainer' | 'metadataWritable' | 'metadataError' | 'embedLyricError'>,
) => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    for (const loc of getCacheLocations(normalizedUsername)) {
        for (const folder of ['cache', 'music'] as const) {
            const items = indexManager.getAll(normalizedUsername, folder, loc, false)
            const found = items.find((i: any) => i.filename === filename)
            if (found) {
                (found as any).hasEmbedLyric = value
                if (metadata) Object.assign(found, metadata)
                indexManager.save(normalizedUsername, folder, loc)
                return true
            }
        }
    }
    return false
}

export const serveCacheFile = (req: http.IncomingMessage, res: http.ServerResponse, filename: string, username?: string, folder?: CacheFolder) => {
    const owner = username && username !== 'default' ? username : '_open'
    const location = getUserCacheLocation(owner)
    for (const loc of [location, location === CACHE_ROOTS.DATA ? CACHE_ROOTS.ROOT : CACHE_ROOTS.DATA]) {
        for (const target of folder ? [folder] : ['cache', 'music'] as CacheFolder[]) {
            const dir = getCacheDir(owner, target === 'music', loc, false)
            let filenamePath: string
            try { filenamePath = resolveContainedPath(dir, filename) } catch {
                res.writeHead(403); res.end('Forbidden'); return
            }
            if (!fs.existsSync(filenamePath)) continue
            const mime: Record<string, string> = {
                '.mp3': 'audio/mpeg',
                '.flac': 'audio/flac',
                '.m4a': 'audio/mp4',
                '.ogg': 'audio/ogg',
                '.opus': 'audio/ogg',
                '.aac': 'audio/aac',
                '.wav': 'audio/wav',
                '.ape': 'audio/x-ape',
            }
            serveFile(req, res, filenamePath, mime[path.extname(filenamePath).toLowerCase()] || 'application/octet-stream')
            return
        }
    }
    res.writeHead(404); res.end('Not Found')
}

export const getCacheStats = async (username?: string) => {
    const roots = ['cache', 'music']
    const result: any = { cache: { totalSize: 0, fileCount: 0 }, music: { totalSize: 0, fileCount: 0 }, totalSize: 0, fileCount: 0 }
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    for (const folder of roots) {
        const dir = getCacheDir(normalizedUsername, folder === 'music')
        if (!fs.existsSync(dir)) continue
        for (const file of await collectCacheMediaAsync(dir)) {
            result[folder].totalSize += file.size
            result.totalSize += file.size
            if (path.extname(file.path).toLowerCase() !== '.lrc') { result[folder].fileCount++; result.fileCount++ }
        }
    }
    return result
}

export const clearAllCache = (username?: string) => {
    const roots = ['cache', 'music']
    let deletedCount = 0
    let freedSize = 0
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    for (const folder of roots) {
        const dir = getCacheDir(normalizedUsername, folder === 'music')
        if (!fs.existsSync(dir)) continue
        const files = fs.readdirSync(dir)
        for (const file of files) {
            try {
                const stats = fs.statSync(path.join(dir, file))
                const fp = path.join(dir, file)
                fs.unlinkSync(fp)
                ;(globalThis as any).lx?.softDeleteLocalFileByPath?.(fp)
                deletedCount++; freedSize += stats.size
            } catch (e) { }
        }
        indexManager.load(normalizedUsername, folder as any).clear()
        indexManager.save(normalizedUsername, folder as any)
    }
    return { deletedCount, freedSize }
}

export interface OrphanLyricItem {
    filename: string
    folder: CacheFolder
    size: number
    mtime: number
}

/**
 * 扫描磁盘上存在、但没有被任何索引条目引用的 .lrc（音质未定时写下的兜底名、改名残留等）
 */
export const listOrphanLyrics = (username?: string): OrphanLyricItem[] => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const orphans: OrphanLyricItem[] = []
    for (const folder of ['cache', 'music'] as CacheFolder[]) {
        const dir = getCacheDir(normalizedUsername, folder === 'music')
        if (!fs.existsSync(dir)) continue
        const referenced = new Set(indexManager.getAll(normalizedUsername, folder).map(i => i.lyricFilename).filter(Boolean))
        for (const relative of collectLyricFiles(dir, dir)) {
            if (referenced.has(relative)) continue
            const fullPath = resolveCacheRelativePath(dir, relative)
            if (!fullPath || !fs.existsSync(fullPath)) continue
            const stats = fs.statSync(fullPath)
            orphans.push({ filename: relative, folder, size: stats.size, mtime: stats.mtimeMs })
        }
    }
    return orphans
}

export const deleteOrphanLyrics = (items: Array<{ filename: string; folder?: CacheFolder }>, username?: string) => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    let deletedCount = 0
    let freedSize = 0
    const failures: Array<{ filename: string; message: string }> = []

    for (const item of items) {
        const filename = item.filename
        try {
            if (!filename || typeof filename !== 'string') throw new Error('Invalid filename')
            if (!filename.toLowerCase().endsWith('.lrc')) throw new Error('只允许删除 .lrc 文件')
            const folders = item.folder ? [item.folder] : (['cache', 'music'] as CacheFolder[])
            let removed = false
            for (const folder of folders) {
                const dir = getCacheDir(normalizedUsername, folder === 'music')
                const fullPath = resolveCacheRelativePath(dir, filename)
                if (!fullPath || !fs.existsSync(fullPath)) continue
                const referenced = indexManager.getAll(normalizedUsername, folder).some(i => i.lyricFilename === filename)
                if (referenced) throw new Error(`${filename} 仍被索引引用，请先用缓存列表删除`)
                const size = fs.statSync(fullPath).size
                fs.unlinkSync(fullPath)
                cleanEmptyParentDirs(fullPath, dir)
                freedSize += size
                removed = true
            }
            if (!removed) throw new Error('File not found')
            deletedCount++
            console.log(`[文件缓存] 已删除未引用歌词: ${filename}`)
        } catch (e: any) {
            failures.push({ filename, message: e?.message || 'Delete failed' })
        }
    }
    return { deletedCount, freedSize, failures }
}

export const clearLyricCache = (username?: string) => {
    const roots: Array<'cache' | 'music'> = ['cache', 'music']
    let deletedCount = 0
    let freedSize = 0
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    for (const folder of roots) {
        const dir = getCacheDir(normalizedUsername, folder === 'music')
        if (!fs.existsSync(dir)) continue
        const files = fs.readdirSync(dir)
        for (const file of files) {
            if (file.endsWith('.lrc')) {
                try {
                    const stats = fs.statSync(path.join(dir, file))
                    fs.unlinkSync(path.join(dir, file))
                    deletedCount++; freedSize += stats.size
                } catch (e) { }
            }
        }
        const items = indexManager.getAll(normalizedUsername, folder)
        items.forEach(item => { if (item.hasLyric) { item.hasLyric = false; item.lyricFilename = undefined } })
        indexManager.save(normalizedUsername, folder)
    }
    return { deletedCount, freedSize }
}

/**
 * 清理过期的 .tmp 临时下载文件
 * @param username 用户名（可选）
 * @param maxAgeMs 最大存活时间（默认 10 分钟）
 */
export const cleanupStaleTempFiles = async (username?: string, maxAgeMs: number = 10 * 60 * 1000) => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const roots: Array<'cache' | 'music'> = ['cache', 'music']
    const now = Date.now()
    let cleanedCount = 0

    for (const folder of roots) {
        const dir = getCacheDir(normalizedUsername, folder === 'music')
        if (!fs.existsSync(dir)) continue
        try {
            const scanAndClean = (currentDir: string) => {
                if (!fs.existsSync(currentDir)) return
                const entries = fs.readdirSync(currentDir, { withFileTypes: true })
                for (const entry of entries) {
                    const fullPath = path.join(currentDir, entry.name)
                    if (entry.isDirectory()) {
                        scanAndClean(fullPath)
                    } else if (entry.isFile() && entry.name.endsWith('.tmp')) {
                        try {
                            const stat = fs.statSync(fullPath)
                            if (now - stat.mtimeMs > maxAgeMs) {
                                fs.unlinkSync(fullPath)
                                cleanedCount++
                            }
                        } catch { }
                    }
                }
            }
            scanAndClean(dir)
        } catch (e) {
            console.warn(`[文件缓存] 清理临时文件失败 (${dir}):`, e)
        }
    }
    if (cleanedCount > 0) {
        console.log(`[文件缓存] [${normalizedUsername}] 已清理 ${cleanedCount} 个遗留 .tmp 临时文件`)
    }
    return cleanedCount
}

const cacheCleanupJobs = new Map<string, { expire: boolean, promise: Promise<void> }>()
const cleanupUserCache = (username: string, location: string, expire: boolean): Promise<void> => {
    const directory = getCacheDir(username, false, location)
    const key = path.resolve(directory)
    const pending = cacheCleanupJobs.get(key)
    if (pending) { pending.expire ||= expire; return pending.promise }
    const state = { expire, promise: Promise.resolve() }
    state.promise = Promise.resolve().then(async () => {
        do {
            const runExpiration = state.expire
            state.expire = false
            await runUserCacheCleanup(username, location, directory, runExpiration)
        } while (state.expire)
    }).finally(() => { cacheCleanupJobs.delete(key) })
    cacheCleanupJobs.set(key, state)
    return state.promise
}

const runUserCacheCleanup = async (username: string, location: string, directory: string, expire: boolean) => {
    if (global.lx?.restoreMaintenance) return
    const config = global.lx.config
    const limit = Number(config['user.cacheSizeLimit'])
    const days = Number(config['cache.maxAgeDays'] ?? 14)
    const limitBytes = config['user.enableCacheSizeLimit'] && Number.isFinite(limit) && limit > 0 ? limit * 1024 * 1024 : undefined
    const retentionMs = expire && Number.isFinite(days) && days > 0 ? days * 86400000 : undefined
    // 未完成播放的播放缓存（预加载/试听）用更短的保留期，优先滚动清理
    const unplayedDays = Number(config['cache.unplayedMaxAgeDays'] ?? 7)
    const unplayedRetentionMs = retentionMs !== undefined && Number.isFinite(unplayedDays) && unplayedDays > 0
        ? unplayedDays * 86400000
        : undefined
    if (limitBytes === undefined && retentionMs === undefined) return
    const lx = (globalThis as any).lx
    const getProtectedPaths = () => {
        const activePaths: Set<string> = lx.getActiveBackupLocalPaths?.() || new Set<string>()
        return new Set(Array.from(activePaths, file => path.resolve(file)))
    }
    const unplayedPaths = new Set<string>()
    if (unplayedRetentionMs !== undefined) {
        try {
            // 由 subsonic 播放历史提供（任意上报都算播放过）；没有历史（如纯 Web 使用）时返回 null，跳过加速清理
            const playedIds: Set<string> | null = lx.getPlayedSongIds?.(username) ?? null
            if (playedIds) {
                for (const item of indexManager.getAll(username, 'cache', location)) {
                    if (!item?.filename) continue
                    if (playedIds.has(String(item.id || '')) || playedIds.has(normalizeSongId(item))) continue
                    unplayedPaths.add(path.resolve(directory, item.filename))
                }
            }
        } catch (error) {
            console.warn('[文件缓存] 计算未播完缓存失败:', error)
        }
    }
    const deleted = new Set<string>()
    try {
        const result = await cleanupCacheDirectory(directory, {
            limitBytes, retentionMs, unplayedPaths, unplayedRetentionMs,
            protectedPaths: getProtectedPaths(), refreshProtectedPaths: getProtectedPaths,
            isProtected: file => cacheUsageGuard.protects(file),
            shouldStop: () => !!global.lx?.restoreMaintenance,
            onDeleted(file) {
                deleted.add(path.relative(directory, file).replace(/\\/g, '/'))
                try { lx.softDeleteLocalFileByPath?.(file) } catch (error) {
                    console.error('[cache] backup deletion notification failed:', error)
                }
            },
        })
        if (result.deletedCount) console.log(`[cache] ${location}/${username}: removed ${result.deletedCount} cache files`)
    } finally {
        // Process the shared, current index once, including entries added during asynchronous traversal.
        if (deleted.size) {
            const index = indexManager.load(username, 'cache', location)
            let changed = false
            for (const [key, item] of index) {
                if (deleted.has(item.filename) && !fs.existsSync(path.join(directory, item.filename))) {
                    index.delete(key); changed = true
                } else if (item.lyricFilename && deleted.has(item.lyricFilename) && !fs.existsSync(path.join(directory, item.lyricFilename))) {
                    item.lyricFilename = undefined
                    item.hasLyric = false
                    changed = true
                }
            }
            if (changed) indexManager.save(username, 'cache', location)
        }
    }
}

export const checkAndCleanupCache = async (username?: string) => {
    if (isRemasterStage(username)) return
    const normalized = username && username !== 'default' ? username : '_open'
    try { await cleanupUserCache(normalized, getUserCacheLocation(normalized), false) } catch (error) {
        console.error('[文件缓存] 空间清理失败:', error)
    }
}

// Sweep both locations and inactive users. Each user/location has an independent quota.
export const cleanupAllCaches = async () => {
    const seen = new Set<string>()
    for (const location of [CACHE_ROOTS.ROOT, CACHE_ROOTS.DATA]) {
        const root = path.resolve(location === CACHE_ROOTS.DATA ? global.lx.dataPath : process.cwd(), 'cache')
        if (seen.has(root)) continue
        seen.add(root)
        try {
            if (!fs.existsSync(root) || fs.lstatSync(root).isSymbolicLink()) continue
            for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
                if (!entry.isDirectory() || entry.name === 'default') continue
                try { await cleanupUserCache(entry.name, location, true) } catch (error) {
                    console.error('[文件缓存] 自动清理失败:', error)
                }
            }
        } catch (error) { console.error('[文件缓存] 扫描缓存目录失败:', error) }
    }
}

// 启动 5 秒后自动扫描并清理系统遗留的过期 .tmp 文件
setTimeout(() => {
    try {
        void cleanupStaleTempFiles()
    } catch { }
}, 5000)
/**
 * Switch files between 'cache' and 'music' folders
 */
export const switchFolder = async (filenames: string[], username: string | undefined) => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    let successCount = 0
    let failCount = 0

    const cacheIndex = indexManager.load(normalizedUsername, 'cache')
    const musicIndex = indexManager.load(normalizedUsername, 'music')

    const cacheDir = getCacheDir(normalizedUsername, false)
    const musicDir = getCacheDir(normalizedUsername, true)

    for (const filename of filenames) {
        let sourceFolder: 'cache' | 'music' | null = null
        let item: CacheItem | null = null
        let inMusic: CacheItem | undefined = undefined

        // Find which folder it belongs to
        const inCache = Array.from(cacheIndex.values()).find(i => i.filename === filename)
        if (inCache) {
            sourceFolder = 'cache'
            item = inCache
        } else {
            inMusic = Array.from(musicIndex.values()).find(i => i.filename === filename)
            if (inMusic) {
                sourceFolder = 'music'
                item = inMusic
            }
        }

        if (!sourceFolder || !item) {
            console.log(`[文件缓存][调试] 目录切换: 索引中未找到文件`, { filename, inCache: !!inCache, inMusic: !!inMusic })
            failCount++
            continue
        }

        const targetFolder: 'cache' | 'music' = sourceFolder === 'cache' ? 'music' : 'cache'

        // [Constraint] Cannot move from music subfolder to cache
        if (sourceFolder === 'music' && item.subPath && item.subPath !== '') {
            console.log(`[文件缓存] 移动已被拦截: ${filename} 位于分类子目录中，不支持直接移入缓存目录`)
            failCount++
            continue
        }

        const sourceDir = sourceFolder === 'music' ? musicDir : cacheDir
        const targetDir = targetFolder === 'music' ? musicDir : cacheDir

        const sourcePath = path.join(sourceDir, filename)
        const targetPath = path.join(targetDir, filename)

        try {
            console.log(`[文件缓存][调试] 开始切换目录`, { filename, sourceFolder, targetFolder, sourcePath, targetPath })
            const srcExists = fs.existsSync(sourcePath)
            const tgtExists = fs.existsSync(targetPath)
            console.log(`[文件缓存][调试] 文件存在性校验`, { filename, srcExists, tgtExists })

            if (srcExists) {
                // Ensure target directory exists (including any nested subfolders)
                const targetPathDir = path.dirname(targetPath)
                if (!fs.existsSync(targetPathDir)) fs.mkdirSync(targetPathDir, { recursive: true })

                // Check collision in target folder
                if (fs.existsSync(targetPath)) {
                    console.log(`[文件缓存] 移动冲突: ${filename} 已存在于 ${targetFolder}，跳过`)
                    failCount++
                    continue
                }

                // Move audio file
                try {
                    safeRenameSync(sourcePath, targetPath)
                    console.log(`[文件缓存][调试] 音频文件已移动`, { filename, sourcePath, targetPath })
                } catch (moveErr) {
                    const errMsg = moveErr instanceof Error ? moveErr.stack : String(moveErr)
                    console.error(`[文件缓存][错误] 移动音频文件失败 (${filename}):`, errMsg)
                    failCount++
                    continue
                }

                // Move lyric file if exists
                if (item.lyricFilename) {
                    const sourceLrcPath = path.join(sourceDir, item.lyricFilename)
                    const targetLrcPath = path.join(targetDir, item.lyricFilename)
                    const targetLrcDir = path.dirname(targetLrcPath)
                    if (fs.existsSync(sourceLrcPath)) {
                        if (!fs.existsSync(targetLrcDir)) fs.mkdirSync(targetLrcDir, { recursive: true })
                        if (fs.existsSync(targetLrcPath)) fs.unlinkSync(targetLrcPath)
                        try {
                            safeRenameSync(sourceLrcPath, targetLrcPath)
                            console.log(`[文件缓存][调试] 歌词文件已移动`, { filename, sourceLrcPath, targetLrcPath })
                        } catch (lrErr) {
                            const errMsg = lrErr instanceof Error ? lrErr.stack : String(lrErr)
                            console.error(`[文件缓存][错误] 移动歌词文件失败 (${filename}):`, errMsg)
                        }
                    } else {
                        console.log(`[文件缓存][调试] 未找到关联歌词文件`, { filename, sourceLrcPath })
                    }
                }

                // Update Index
                const removed = indexManager.removeByFilename(normalizedUsername, filename, sourceFolder)
                console.log(`[文件缓存][调试] 索引移除结果`, { filename, removed })
                item.folder = targetFolder
                indexManager.update(normalizedUsername, item, targetFolder)

                // 清理源位置可能变空的歌单/分类目录
                cleanEmptyParentDirs(sourcePath, sourceDir)

                successCount++
            } else {
                console.log(`[文件缓存][调试] 源文件不存在`, { filename, sourcePath })
                failCount++
            }
        } catch (e) {
            const errMsg = e instanceof Error ? e.stack : String(e)
            console.error(`[文件缓存] 移动文件失败 (${filename}):`, errMsg)
            failCount++
        }
    }

    return { successCount, failCount }
}

export const switchBaseLocation = async (filenames: string[], username: string | undefined) => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    let successCount = 0
    let failCount = 0
    const sourceLoc = getUserCacheLocation(normalizedUsername)
    const targetLoc = sourceLoc === CACHE_ROOTS.DATA ? CACHE_ROOTS.ROOT : CACHE_ROOTS.DATA

    const folders: Array<'cache' | 'music'> = ['cache', 'music']

    // Helper to get dir for a specific location
    const getLocalDir = (folder: string, loc: string) => {
        const folderName = folder === 'music' ? 'music' : 'cache'
        const base = loc === CACHE_ROOTS.DATA ? global.lx.dataPath : process.cwd()
        const userDir = (username && username !== '_open' && username !== 'default') ? username : '_open'
        return path.join(base, folderName, userDir)
    }

    for (const filename of filenames) {
        let sourceFolder: 'cache' | 'music' | null = null
        let item: CacheItem | null = null

        // Find folder in SOURCE location
        for (const folder of folders) {
            const items = indexManager.getAll(normalizedUsername, folder, sourceLoc)
            const found = items.find(i => i.filename === filename)
            if (found) {
                sourceFolder = folder
                item = found
                break
            }
        }

        if (!sourceFolder || !item) {
            failCount++
            continue
        }

        const sourceDir = getLocalDir(sourceFolder, sourceLoc)
        const targetDir = getLocalDir(sourceFolder, targetLoc)

        const sourcePath = path.join(sourceDir, filename)
        const targetPath = path.join(targetDir, filename)

        try {
            if (fs.existsSync(sourcePath)) {
                const targetPathDir = path.dirname(targetPath)
                if (!fs.existsSync(targetPathDir)) fs.mkdirSync(targetPathDir, { recursive: true })

                // Check collision in target location
                if (fs.existsSync(targetPath)) {
                    console.log(`[文件缓存] 根路径迁移冲突: ${filename} 已存在于目标位置 ${targetLoc}，跳过`)
                    failCount++
                    continue
                }

                // Move audio file
                safeRenameSync(sourcePath, targetPath)

                // Move lyrics
                if (item.lyricFilename) {
                    const sourceLrcPath = path.join(sourceDir, item.lyricFilename)
                    const targetLrcPath = path.join(targetDir, item.lyricFilename)
                    const targetLrcDir = path.dirname(targetLrcPath)
                    if (fs.existsSync(sourceLrcPath)) {
                        if (!fs.existsSync(targetLrcDir)) fs.mkdirSync(targetLrcDir, { recursive: true })
                        if (fs.existsSync(targetLrcPath)) fs.unlinkSync(targetLrcPath)
                        safeRenameSync(sourceLrcPath, targetLrcPath)
                    }
                }

                // Update Indices
                indexManager.removeByFilename(normalizedUsername, filename, sourceFolder, sourceLoc)
                // item is now in the other location's index
                indexManager.update(normalizedUsername, item, sourceFolder, targetLoc)

                // 清理源位置可能变空的歌单/分类目录
                cleanEmptyParentDirs(sourcePath, sourceDir)

                successCount++
            } else {
                failCount++
            }
        } catch (e) {
            console.error(`[文件缓存] 迁移文件失败 (${filename} 从 ${sourceLoc} 到 ${targetLoc}):`, e)
            failCount++
        }
    }

    return { successCount, failCount, targetLoc }
}

/**
 * [New] Get all subdirectories in the music/cache folders
 */
export const getSubDirectories = (username: string | undefined, folder: 'cache' | 'music') => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const root = getCacheDir(normalizedUsername, folder === 'music')
    if (!fs.existsSync(root)) return []

    const dirs = new Set<string>()

    // 1. Get from index
    const items = indexManager.getAll(normalizedUsername, folder)
    items.forEach(item => { if (item.subPath) dirs.add(item.subPath) })

    // 2. Scan physical tree (to include empty folders)
    const scanDirs = (dirPath: string, base: string) => {
        if (!fs.existsSync(dirPath)) return
        const entries = fs.readdirSync(dirPath, { withFileTypes: true })
        for (const entry of entries) {
            if (entry.isDirectory()) {
                const fullPath = path.join(dirPath, entry.name)
                dirs.add(path.relative(base, fullPath).replace(/\\/g, '/'))
                scanDirs(fullPath, base)
            }
        }
    }
    scanDirs(root, root)

    return Array.from(dirs).sort()
}

/**
 * [New] Create a subdirectory
 */
export const createSubDirectory = (username: string | undefined, folder: 'cache' | 'music', subPath: string) => {
    const root = getCacheDir(username, folder === 'music')
    const target = path.join(root, subPath)
    if (!fs.existsSync(target)) {
        fs.mkdirSync(target, { recursive: true })
        return true
    }
    return false
}

/**
 * [New] Categorize multiple files into a subdirectory
 */
export const categorizeFiles = async (filenames: string[], targetSubPath: string, username: string | undefined) => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const folder = 'music' // Categorization is primarily for music folder
    const root = getCacheDir(normalizedUsername, true)
    const targetDir = path.join(root, targetSubPath)

    if (targetSubPath && !fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true })
    }

    const allItems = indexManager.getAll(normalizedUsername, folder)
    let successCount = 0
    let failCount = 0

    for (const filename of filenames) {
        const item = allItems.find(i => i.filename === filename)
        if (!item) {
            console.warn(`[文件缓存] 分类归档: 未在索引中找到歌曲 ${filename}`)
            failCount++;
            continue
        }

        const oldPath = path.join(root, filename)
        const newFilename = targetSubPath ? path.join(targetSubPath, path.basename(filename)).replace(/\\/g, '/') : path.basename(filename)
        const newPath = path.join(root, newFilename)

        if (oldPath === newPath) { successCount++; continue }

        try {
            // Physically move file
            if (fs.existsSync(oldPath)) {
                if (fs.existsSync(newPath)) {
                    console.warn(`[文件缓存] 分类归档冲突: 目标文件已存在，已跳过 (${newFilename})`)
                    failCount++
                    continue
                }
                safeRenameSync(oldPath, newPath)

                // Move lyrics if exist
                const ext = path.extname(filename)
                const oldLrcPath = oldPath.substring(0, oldPath.length - ext.length) + '.lrc'
                const newLrcPath = newPath.substring(0, newPath.length - ext.length) + '.lrc'
                if (fs.existsSync(oldLrcPath) && !fs.existsSync(newLrcPath)) {
                    safeRenameSync(oldLrcPath, newLrcPath)
                }

                // Update index
                item.filename = newFilename
                item.subPath = targetSubPath
                if (item.lyricFilename) {
                    const musicExt = path.extname(newFilename)
                    const lrcExt = path.extname(item.lyricFilename) || '.lrc'
                    item.lyricFilename = newFilename.substring(0, newFilename.length - musicExt.length) + lrcExt
                }

                // 清理原分类目录如果已变空
                cleanEmptyParentDirs(oldPath, root)
            } else {
                failCount++
                continue
            }

            successCount++
        } catch (e: any) {
            console.error('[文件缓存] 分类归档操作失败 (' + filename + '):', e)
            failCount++
        }
    }

    indexManager.save(normalizedUsername, folder)
    return { successCount, failCount }
}

/**
 * [New] Rename a subdirectory and update index entries
 */
export const renameSubDirectory = (username: string | undefined, folder: 'cache' | 'music', oldSubPath: string, newSubPath: string) => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const root = getCacheDir(normalizedUsername, folder === 'music')
    const oldDir = path.join(root, oldSubPath)
    const newDir = path.join(root, newSubPath)

    if (!fs.existsSync(oldDir)) return { success: false, message: '原分类目录不存在' }
    if (fs.existsSync(newDir)) return { success: false, message: '目标分类目录名称已存在' }

    try {
        safeRenameSync(oldDir, newDir)
    } catch (e: any) {
        console.error('[文件缓存] 重命名目录失败:', e)
        return { success: false, message: e?.message || '重命名目录失败' }
    }

    // Update indexes
    const allItems = indexManager.getAll(normalizedUsername, folder)
    let updatedCount = 0
    for (const item of allItems) {
        if (item.subPath === oldSubPath || item.subPath?.startsWith(oldSubPath + '/')) {
            const relSub = item.subPath === oldSubPath ? '' : item.subPath.slice(oldSubPath.length + 1)
            const updatedSub = relSub ? `${newSubPath}/${relSub}` : newSubPath
            item.subPath = updatedSub

            if (item.filename) {
                const baseName = path.basename(item.filename)
                item.filename = `${updatedSub}/${baseName}`
            }
            if (item.lyricFilename) {
                const baseLrc = path.basename(item.lyricFilename)
                item.lyricFilename = `${updatedSub}/${baseLrc}`
            }
            updatedCount++
        }
    }
    indexManager.save(normalizedUsername, folder)
    return { success: true, updatedCount }
}

/**
 * [New] Delete a subdirectory. If deleteSongs is true, physically remove files and index. If false, move songs to root directory.
 */
export const deleteSubDirectory = (username: string | undefined, folder: 'cache' | 'music', subPath: string, deleteSongs: boolean) => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const root = getCacheDir(normalizedUsername, folder === 'music')
    const targetDir = path.join(root, subPath)

    if (!fs.existsSync(targetDir)) return { success: false, message: '分类目录不存在' }

    const allItems = indexManager.getAll(normalizedUsername, folder)
    const affectedItems = allItems.filter(item => item.subPath === subPath || item.subPath?.startsWith(subPath + '/'))

    if (deleteSongs) {
        // Remove from index
        for (const item of affectedItems) {
            indexManager.removeByFilename(normalizedUsername, item.filename, folder)
        }
        indexManager.save(normalizedUsername, folder)

        // Remove physically
        try {
            fs.rmSync(targetDir, { recursive: true, force: true })
        } catch (e: any) {
            console.error('[文件缓存] 物理删除分类目录失败:', e)
            return { success: false, message: e?.message || '删除物理目录失败' }
        }
        return { success: true, affectedCount: affectedItems.length, action: 'deleted' }
    } else {
        // Move songs and lyrics to root
        let movedCount = 0
        let skippedConflicts = 0
        for (const item of affectedItems) {
            const oldAudioPath = path.join(root, item.filename)
            const newFilename = path.basename(item.filename)
            const newAudioPath = path.join(root, newFilename)

            try {
                if (fs.existsSync(oldAudioPath)) {
                    if (oldAudioPath !== newAudioPath) {
                        if (fs.existsSync(newAudioPath)) {
                            console.warn(`[文件缓存] 移动至根目录冲突: 目标文件已存在，已跳过 (${item.filename})`)
                            skippedConflicts++
                            continue
                        }
                        safeRenameSync(oldAudioPath, newAudioPath)
                    }
                }
                if (item.lyricFilename) {
                    const oldLrcPath = path.join(root, item.lyricFilename)
                    const newLrcFilename = path.basename(item.lyricFilename)
                    const newLrcPath = path.join(root, newLrcFilename)
                    if (fs.existsSync(oldLrcPath) && oldLrcPath !== newLrcPath && !fs.existsSync(newLrcPath)) {
                        safeRenameSync(oldLrcPath, newLrcPath)
                        item.lyricFilename = newLrcFilename
                    } else if (!fs.existsSync(oldLrcPath)) {
                        item.lyricFilename = newLrcFilename
                    }
                }

                item.filename = newFilename
                item.subPath = ''
                movedCount++
            } catch (e: any) {
                console.error('[文件缓存] 移动歌曲至根目录失败 (' + item.filename + '):', e)
                skippedConflicts++
            }
        }
        indexManager.save(normalizedUsername, folder)

        // Remove empty directory only when no conflicting files remain inside
        if (skippedConflicts === 0) {
            try {
                fs.rmSync(targetDir, { recursive: true, force: true })
            } catch (e: any) {
                console.warn('[文件缓存] 删除已清空分类目录警告:', e)
            }
        }
        return { success: true, affectedCount: movedCount, skippedConflicts, action: 'moved_to_root' }
    }
}

