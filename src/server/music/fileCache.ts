import { AsyncLocalStorage } from 'node:async_hooks'
import { collectCacheMediaAsync, cleanupCacheDirectory, CacheUsageGuard, cleanEmptyParentDirs } from './cacheCleanup'
export { cleanEmptyParentDirs } from './cacheCleanup'
import { withRatingIdentityLock } from '../rating/ratingIdentityLock'
import { beginCloudBackup, isCloudRestoreRunning } from '@/utils/backupPolicy'
import { resolveContainedPath } from '../auth/security'
import { serveFile } from '../http/serveFile'
import { getCacheBrowseLocation } from './cacheBrowseLocation'
import { isRemasterStage, remasterStaging } from '../task/remasterStaging'
import { emitFileMutation, type FileMutationItem } from './fileMutationBus'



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
import {
    CACHE_NAMING_PATTERNS,
    DEFAULT_CUSTOM_NAMING_TEMPLATE,
    MAX_SUBDIR_DEPTH,
    MAX_SEGMENT_BYTES,
    MAX_RELATIVE_PATH_BYTES,
    SOURCE_PLATFORM_NAMES,
    getPlatformDisplayName,
    normalizeNamingPattern,
    normalizeCustomNamingTemplate,
    normalizeDownloadDirTemplate,
    truncateUtf8Bytes,
    sanitizePathSegment,
    extractTemplateContext,
    renderFileNameTemplate,
    renderSubDirTemplate,
    validateNamingTemplate,
    validateDirTemplate,
} from './cacheNamingPattern'
export {
    CACHE_NAMING_PATTERNS,
    DEFAULT_CUSTOM_NAMING_TEMPLATE,
    MAX_SUBDIR_DEPTH,
    MAX_SEGMENT_BYTES,
    MAX_RELATIVE_PATH_BYTES,
    SOURCE_PLATFORM_NAMES,
    getPlatformDisplayName,
    normalizeNamingPattern,
    normalizeCustomNamingTemplate,
    normalizeDownloadDirTemplate,
    truncateUtf8Bytes,
    sanitizePathSegment,
    extractTemplateContext,
    renderFileNameTemplate,
    renderSubDirTemplate,
    validateNamingTemplate,
    validateDirTemplate,
} from './cacheNamingPattern'
export type { CacheNamingPattern, TemplateSongContext, TemplateAudioInspection, TemplateValidationResult } from './cacheNamingPattern'
import type { TemplateAudioInspection } from './cacheNamingPattern'

let currentNamingPattern: string = CACHE_NAMING_PATTERNS.SIMPLE
const userNamingPatternMap = new Map<string, string>()
const userCustomNamingTemplateMap = new Map<string, string>()
const userDownloadDirTemplateMap = new Map<string, string>()

export const setNamingPattern = (pattern: unknown) => {
    currentNamingPattern = normalizeNamingPattern(pattern)
    // 仅更新全局回退值，清空缓存映射以使未自定义用户继承新全局值，绝不覆盖用户已保存的个性化设置
    userNamingPatternMap.clear()
    userCustomNamingTemplateMap.clear()
    userDownloadDirTemplateMap.clear()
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

export const getUserCustomNamingTemplate = (username?: string): string => {
    if (isRemasterStage(username)) {
        const stage = remasterStaging.get(username!)
        if (stage.customNamingTemplate !== undefined) {
            return normalizeCustomNamingTemplate(stage.customNamingTemplate) || DEFAULT_CUSTOM_NAMING_TEMPLATE
        }
        return stage.owner ? getUserCustomNamingTemplate(stage.owner) : DEFAULT_CUSTOM_NAMING_TEMPLATE
    }
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    if (userCustomNamingTemplateMap.has(normalizedUsername)) {
        return userCustomNamingTemplateMap.get(normalizedUsername)!
    }
    try {
        const userSpace = getUserSpace(normalizedUsername)
        const settingsPath = path.join(userSpace.dataManage.userDir, 'settings.json')
        if (fs.existsSync(settingsPath)) {
            const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
            if (settings && typeof settings.serverCacheCustomNamingTemplate === 'string') {
                const tpl = normalizeCustomNamingTemplate(settings.serverCacheCustomNamingTemplate)
                if (tpl) {
                    userCustomNamingTemplateMap.set(normalizedUsername, tpl)
                    return tpl
                }
            }
        }
    } catch (e) { }

    const fallback = normalizeCustomNamingTemplate(global.lx?.config?.['cache.customNamingTemplate']) || DEFAULT_CUSTOM_NAMING_TEMPLATE
    userCustomNamingTemplateMap.set(normalizedUsername, fallback)
    return fallback
}

export const setUserCustomNamingTemplate = (username: string | undefined, template: unknown): string => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const normalized = normalizeCustomNamingTemplate(template) || DEFAULT_CUSTOM_NAMING_TEMPLATE
    userCustomNamingTemplateMap.set(normalizedUsername, normalized)
    return normalized
}

export const getUserDownloadDirTemplate = (username?: string): string => {
    if (isRemasterStage(username)) {
        const stage = remasterStaging.get(username!)
        if (stage.downloadDirTemplate !== undefined) {
            return normalizeDownloadDirTemplate(stage.downloadDirTemplate)
        }
        return stage.owner ? getUserDownloadDirTemplate(stage.owner) : ''
    }
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    if (userDownloadDirTemplateMap.has(normalizedUsername)) {
        return userDownloadDirTemplateMap.get(normalizedUsername)!
    }
    try {
        const userSpace = getUserSpace(normalizedUsername)
        const settingsPath = path.join(userSpace.dataManage.userDir, 'settings.json')
        if (fs.existsSync(settingsPath)) {
            const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
            // 注意：若用户显式保存为 '' 应视为平铺而非回退全局；仅 undefined 时回退全局配置
            if (settings && settings.serverDownloadDirTemplate !== undefined) {
                const tpl = normalizeDownloadDirTemplate(settings.serverDownloadDirTemplate)
                userDownloadDirTemplateMap.set(normalizedUsername, tpl)
                return tpl
            }
        }
    } catch (e) { }

    const fallback = normalizeDownloadDirTemplate(global.lx?.config?.['cache.downloadDirTemplate'] || '')
    userDownloadDirTemplateMap.set(normalizedUsername, fallback)
    return fallback
}

export interface PlatformTemplateOverride {
    enabled?: boolean
    namingPattern?: string
    customNamingTemplate?: string
    downloadDirTemplate?: string
}

export type PlatformTemplatesMap = Record<string, PlatformTemplateOverride>

const userPlatformTemplatesMap = new Map<string, PlatformTemplatesMap>()

const normalizePlatformOverride = (raw: any): PlatformTemplateOverride | null => {
    if (!raw || typeof raw !== 'object') return null
    const enabled = raw.enabled === true
    const out: PlatformTemplateOverride = { enabled }
    if (typeof raw.namingPattern === 'string' && raw.namingPattern.trim()) {
        out.namingPattern = normalizeNamingPattern(raw.namingPattern)
    }
    if (typeof raw.customNamingTemplate === 'string') {
        out.customNamingTemplate = normalizeCustomNamingTemplate(raw.customNamingTemplate)
    }
    if (typeof raw.downloadDirTemplate === 'string') {
        out.downloadDirTemplate = normalizeDownloadDirTemplate(raw.downloadDirTemplate)
    }
    return out
}

export const getUserPlatformTemplates = (username?: string): PlatformTemplatesMap => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    if (userPlatformTemplatesMap.has(normalizedUsername)) {
        return userPlatformTemplatesMap.get(normalizedUsername)!
    }
    const result: PlatformTemplatesMap = {}
    try {
        const dataPath = path.join(global.lx.userPath, getUserDirname(normalizedUsername), 'data.json')
        if (fs.existsSync(dataPath)) {
            const parsed = JSON.parse(fs.readFileSync(dataPath, 'utf8'))
            if (parsed && parsed.platformTemplates && typeof parsed.platformTemplates === 'object') {
                for (const [k, v] of Object.entries(parsed.platformTemplates)) {
                    const key = String(k || '').trim().toLowerCase()
                    if (!key) continue
                    const norm = normalizePlatformOverride(v)
                    if (norm) result[key] = norm
                }
            }
        }
    } catch (e) { }
    userPlatformTemplatesMap.set(normalizedUsername, result)
    return result
}

export const setUserPlatformTemplates = (username: string | undefined, templates: PlatformTemplatesMap): PlatformTemplatesMap => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const clean: PlatformTemplatesMap = {}
    if (templates && typeof templates === 'object') {
        for (const [k, v] of Object.entries(templates)) {
            const key = String(k || '').trim().toLowerCase()
            if (!key) continue
            const norm = normalizePlatformOverride(v)
            if (norm) clean[key] = norm
        }
    }
    userPlatformTemplatesMap.set(normalizedUsername, clean)
    return clean
}

export const getGlobalPlatformTemplates = (): PlatformTemplatesMap => {
    const raw = global.lx?.config?.['cache.platformTemplates']
    const clean: PlatformTemplatesMap = {}
    if (raw && typeof raw === 'object') {
        for (const [k, v] of Object.entries(raw as Record<string, any>)) {
            const key = String(k || '').trim().toLowerCase()
            if (!key) continue
            const norm = normalizePlatformOverride(v)
            if (norm) clean[key] = norm
        }
    }
    return clean
}

export const getUserPlatformTemplateOverride = (username: string | undefined, source: unknown): PlatformTemplateOverride | null => {
    const key = String(source || '').trim().toLowerCase()
    if (!key) return null
    const map = getUserPlatformTemplates(username)
    const entry = map[key]
    if (entry) return entry.enabled ? entry : null
    const globalEntry = getGlobalPlatformTemplates()[key]
    return (globalEntry && globalEntry.enabled) ? globalEntry : null
}

export const setUserDownloadDirTemplate = (username: string | undefined, template: unknown): string => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const normalized = normalizeDownloadDirTemplate(template)
    userDownloadDirTemplateMap.set(normalizedUsername, normalized)
    return normalized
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
    userCustomNamingTemplateMap.clear()
    userDownloadDirTemplateMap.clear()
    userPlatformTemplatesMap.clear()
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
    albumArtist?: string
    year?: string | number
    genre?: string
    language?: string
    company?: string
    track?: number | string
    disc?: number | string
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
    manualSubPath?: boolean // 用户通过分类归档手动指定的子目录，批量重命名应用目录模板时默认保留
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
    customTargetDir?: string
    /** 显式覆盖目标子目录（POSIX 相对路径，如歌单名或 `<歌单名>/<目录模板>`）；undefined 时走 getSubPath */
    subPathOverride?: string
    /** 下载/晋升完成后回调，返回实际落盘相对路径、子目录、歌词路径与绝对路径 */
    onComplete?: (info: { filename: string; subPath: string; lyricFilename?: string; fullPath: string }) => void
    /** 显式指定目标缓存根目录（'root' | 'data'）；未传时沿用 getUserCacheLocation(username) */
    location?: string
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

const hasFilenameInAnyCacheDir = (
    filename: string,
    username: string,
    exclude?: { folder: 'cache' | 'music'; loc: string },
): boolean => {
    const normalizedUsername = normalizeCacheUsername(username)
    for (const checkLoc of getCacheLocations(normalizedUsername)) {
        for (const checkFolder of ['cache', 'music'] as const) {
            if (exclude && checkLoc === exclude.loc && checkFolder === exclude.folder) continue
            const otherDir = getCacheDir(normalizedUsername, checkFolder === 'music', checkLoc, false)
            const otherPath = resolveCacheRelativePath(otherDir, filename)
            if (otherPath && fs.existsSync(otherPath)) return true
        }
    }
    return false
}

const removeCoverCacheFiles = (filename: string, username: string, stats?: Stats, removeLegacyHash = true) => {
    try {
        const normalizedUsername = normalizeCacheUsername(username)
        const coverCacheDir = getCoverCacheDir(normalizedUsername)
        const hashes = new Set<string>()
        if (stats) hashes.add(getCoverCacheHash(filename, stats))
        if (removeLegacyHash) {
            hashes.add(getCoverCacheHash(filename))
            hashes.add(crypto.createHash('md5').update(filename).digest('hex'))
        }
        for (const hash of hashes) {
            const binPath = path.join(coverCacheDir, `${hash}.bin`)
            const mimePath = path.join(coverCacheDir, `${hash}.mime`)
            if (fs.existsSync(binPath)) fs.unlinkSync(binPath)
            if (fs.existsSync(mimePath)) fs.unlinkSync(mimePath)
        }
    } catch { }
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
    if (!cover) return
    const written = writeCoverCache(newFilename, username, cover.data, cover.mime, newStats)
    if (written && !hasFilenameInAnyCacheDir(oldFilename, username)) {
        removeCoverCacheFiles(oldFilename, username, oldStats, true)
    }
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
const ensureDir = (username?: string, isOnlyDownload?: boolean, location?: string) => {
    const dir = getCacheDir(username, isOnlyDownload, location)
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
        const year = Number(tagger.year) || undefined
        const track = Number(tagger.trackNumber) || undefined
        const disc = Number(tagger.discNumber) || undefined
        const genre = typeof tagger.genre === 'string' && tagger.genre.trim() ? tagger.genre.trim() : undefined
        const albumArtist = typeof tagger.albumArtist === 'string' && tagger.albumArtist.trim() ? tagger.albumArtist.trim() : undefined
        return {
            audioContainer,
            extension: ext,
            quality: resolveInspectedQuality(requestedQuality, detectedQuality, audioContainer, tagger),
            bitrate,
            sampleRate: Number(tagger.sampleRate) || undefined,
            bitDepth: Number(tagger.bitDepth) || undefined,
            duration,
            year,
            genre,
            track,
            disc,
            albumArtist,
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
            year: undefined,
            genre: undefined,
            track: undefined,
            disc: undefined,
            albumArtist: undefined,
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

/**
 * 计算下载目录的相对子目录路径（POSIX `/` 分隔，无前导/尾随 `/`）。
 * 关键边界：当 `!isOnlyDownload` 时直接返回 `''`（子目录模板仅作用于下载目录 `music/`，绝不作用于播放临时缓存 `cache/`）。
 */
export const getSubPath = (
    songInfo: any,
    quality?: string,
    isOnlyDownload?: boolean,
    username?: string,
    dirTemplateOverride?: string,
    inspection?: TemplateAudioInspection,
): string => {
    if (!isOnlyDownload) return ''
    let tpl: string
    if (dirTemplateOverride !== undefined) {
        tpl = normalizeDownloadDirTemplate(dirTemplateOverride)
    } else {
        const platformOv = getUserPlatformTemplateOverride(username, songInfo?.source)
        tpl = (platformOv && platformOv.downloadDirTemplate !== undefined)
            ? normalizeDownloadDirTemplate(platformOv.downloadDirTemplate)
            : getUserDownloadDirTemplate(username)
    }
    if (!tpl) return ''
    return renderSubDirTemplate(tpl, extractTemplateContext(songInfo, quality, inspection))
}

// Generate consistent single-segment base filename based on pattern with collision handling
export const getFileName = (
    songInfo: any,
    quality?: string,
    isOnlyDownload?: boolean,
    username?: string,
    namingPattern?: string,
    options?: {
        customNamingTemplate?: string
        subPath?: string
        inspection?: TemplateAudioInspection
    },
) => {
    const sanitizeFilename = (str: any) => String(str || '').replace(/[\\/:*?"<>|]/g, '_')

    const id = normalizeSongId(songInfo)
    const source = songInfo?.source || 'unknown'
    const q = quality || songInfo?.quality || 'unknown'
    const nameStr = sanitizeFilename(songInfo?.name || songInfo?.title || 'Unknown')
    const singerStr = sanitizeFilename(songInfo?.singer || songInfo?.artist || 'Unknown')
    const albumValue = songInfo?.albumName || songInfo?.meta?.albumName ||
        (typeof songInfo?.album === 'string' ? songInfo.album : songInfo?.album?.name) ||
        'Unknown Album'
    const albumStr = sanitizeFilename(albumValue)

    const platformOv = (!namingPattern && options?.customNamingTemplate === undefined)
        ? getUserPlatformTemplateOverride(username, songInfo?.source)
        : null
    const pattern = namingPattern
        ? normalizeNamingPattern(namingPattern)
        : (platformOv?.namingPattern ? normalizeNamingPattern(platformOv.namingPattern) : getUserNamingPattern(username))

    let baseName = ''
    let activeCustomTemplate = ''
    if (pattern === CACHE_NAMING_PATTERNS.CUSTOM) {
        activeCustomTemplate = options?.customNamingTemplate !== undefined
            ? (normalizeCustomNamingTemplate(options.customNamingTemplate) || DEFAULT_CUSTOM_NAMING_TEMPLATE)
            : (platformOv?.customNamingTemplate
                ? (normalizeCustomNamingTemplate(platformOv.customNamingTemplate) || DEFAULT_CUSTOM_NAMING_TEMPLATE)
                : getUserCustomNamingTemplate(username))
        const ctx = extractTemplateContext(songInfo, q, options?.inspection)
        const fallbackBase = `${nameStr} - ${singerStr}`
        baseName = renderFileNameTemplate(activeCustomTemplate, ctx, fallbackBase)
    } else if (pattern === CACHE_NAMING_PATTERNS.SIMPLE) {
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

    // 确保始终为单段文件基名（绝不含 / 或 \）
    baseName = baseName.replace(/[\\/]+/g, '_')

    // --- Collision Handling ---
    // Only apply suffix logic if we have a username and it's not the standard pattern (which is already unique)
    let hasConflict = false
    if (username && pattern !== CACHE_NAMING_PATTERNS.STANDARD) {
        const folder: 'cache' | 'music' = isOnlyDownload ? 'music' : 'cache'
        const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
        const existingItems = indexManager.getAll(normalizedUsername, folder)

        const rawTargetSubPath = options?.subPath !== undefined
            ? options.subPath
            : getSubPath(songInfo, q, isOnlyDownload, username)
        const normalizedTargetSubPath = String(rawTargetSubPath || '')
            .replace(/\\/g, '/')
            .replace(/^\/+|\/+$/g, '')
            .toLowerCase()

        const normalizedBaseLower = baseName.toLowerCase()
        const normalizedName = nameStr.toLowerCase()
        const normalizedSinger = singerStr.toLowerCase()
        const normalizedQuality = sanitizeFilename(q).toLowerCase()
        const normalizedAlbum = albumStr.toLowerCase()

        const conflict = existingItems.find(item => {
            // 只要不是同一个文件（ID 不同，或者 ID 相同但音质不同），就有可能冲突
            const isDifferentFile = normalizeSongId(item) !== id || item.quality !== q
            if (!isDifferentFile) return false

            // 仅在同一 subPath（POSIX / 且不区分大小写比对）内判定同名冲突
            const itemSubRaw = item.subPath !== undefined
                ? item.subPath
                : (item.filename && item.filename.includes('/') ? item.filename.slice(0, item.filename.lastIndexOf('/')) : '')
            const itemSubNorm = String(itemSubRaw || '')
                .replace(/\\/g, '/')
                .replace(/^\/+|\/+$/g, '')
                .toLowerCase()
            if (itemSubNorm !== normalizedTargetSubPath) return false

            // 直接检查已有条目的实际文件基名是否冲突
            if (item.filename) {
                const itemFileBase = path.basename(item.filename, path.extname(item.filename)).toLowerCase()
                if (itemFileBase === normalizedBaseLower) return true
            }

            if (pattern === CACHE_NAMING_PATTERNS.CUSTOM) {
                const itemCtx = extractTemplateContext(item, item.quality)
                const itemFallback = `${sanitizeFilename(item.name || 'Unknown')} - ${sanitizeFilename(item.singer || 'Unknown')}`
                const itemRendered = renderFileNameTemplate(activeCustomTemplate, itemCtx, itemFallback).toLowerCase()
                return itemRendered === normalizedBaseLower
            }

            const itemNormalizedName = sanitizeFilename(item.name || 'Unknown').toLowerCase()
            const itemNormalizedSinger = sanitizeFilename(item.singer || 'Unknown').toLowerCase()

            if (pattern === CACHE_NAMING_PATTERNS.SINGER_NAME || pattern === CACHE_NAMING_PATTERNS.NAME_SINGER) {
                return itemNormalizedName === normalizedName && itemNormalizedSinger === normalizedSinger
            } else {
                const itemNormalizedQuality = sanitizeFilename(item.quality || 'unknown').toLowerCase()
                const itemNormalizedAlbum = sanitizeFilename(item.album || 'Unknown Album').toLowerCase()
                return itemNormalizedName === normalizedName &&
                    itemNormalizedSinger === normalizedSinger &&
                    itemNormalizedQuality === normalizedQuality &&
                    itemNormalizedAlbum === normalizedAlbum
            }
        })

        if (conflict) {
            hasConflict = true
        }
    }

    if (hasConflict) {
        const suffix = ` (${sanitizePathSegment(id || source || 'duplicate', 48) || 'duplicate'})`
        const maxBodyBytes = Math.max(16, MAX_SEGMENT_BYTES - Buffer.byteLength(suffix, 'utf8'))
        const truncatedBody = truncateUtf8Bytes(baseName, maxBodyBytes) || 'Unknown'
        baseName = `${truncatedBody}${suffix}`
    } else {
        baseName = truncateUtf8Bytes(baseName, MAX_SEGMENT_BYTES) || 'Unknown'
    }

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
        // Cross-root fallback map: if files were moved or mirrored from the other root (root <-> data),
        // borrow linked platform metadata when this root's index has no entry yet.
        const secondaryFilenameMap = new Map<string, CacheItem>()
        const secondaryBasenameMap = new Map<string, CacheItem | null>()
        if (typeof getUserCacheLocation === 'function' && typeof CACHE_ROOTS !== 'undefined') {
            const primaryLoc = getUserCacheLocation(normalizedUsername)
            const secondaryLoc = primaryLoc === CACHE_ROOTS.DATA ? CACHE_ROOTS.ROOT : CACHE_ROOTS.DATA
            for (const candidateFolder of ['music', 'cache'] as const) {
                for (const candidate of indexManager.load(normalizedUsername, candidateFolder, secondaryLoc, false).values()) {
                    if (!candidate?.filename || !candidate.source || ['local', 'unknown', 'custom'].includes(candidate.source)) continue
                    if (!secondaryFilenameMap.has(candidate.filename)) secondaryFilenameMap.set(candidate.filename, candidate)
                    const base = path.basename(candidate.filename)
                    if (!secondaryBasenameMap.has(base)) secondaryBasenameMap.set(base, candidate)
                    else secondaryBasenameMap.set(base, null) // ambiguous basename
                }
            }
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
                    const borrowed = secondaryFilenameMap.get(file) || secondaryBasenameMap.get(fileNameOnly) || undefined
                    if (borrowed) {
                        songName = borrowed.name || ''
                        singer = borrowed.singer || ''
                        album = borrowed.album || ''
                        source = borrowed.source
                        songId = borrowed.id
                        quality = borrowed.quality || ''
                    } else {
                        // 非标准格式（如未关联本地文件 / 简单命名），默认先标记为 local
                        source = 'local'
                        songId = nameWithoutExt
                    }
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

export interface BatchRenameMove {
    folder: 'cache' | 'music'
    oldFilename: string
    newFilename: string
    oldSubPath: string
    newSubPath: string
}

const getSyncDownloadProtectedFolders = async (normalizedUsername: string): Promise<Set<string>> => {
    const folders = new Set<string>()
    try {
        const dataPath = path.join(global.lx.userPath, getUserDirname(normalizedUsername), 'data.json')
        if (fs.existsSync(dataPath)) {
            const parsed = JSON.parse(fs.readFileSync(dataPath, 'utf8'))
            const playlists = parsed?.syncDownload?.playlists
            if (playlists && typeof playlists === 'object') {
                const playlistIds = new Set<string>(Object.keys(playlists))
                for (const entry of Object.values(playlists as Record<string, any>)) {
                    const raw = String(entry?.subPath || entry?.folderName || entry?.name || '').trim()
                    const clean = raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
                    if (clean) folders.add(clean)
                }
                if (playlistIds.size > 0) {
                    try {
                        const userSpace = getUserSpace(normalizedUsername)
                        const listData = await userSpace.listManage.getListData()
                        for (const l of (listData?.userList ?? [])) {
                            if (playlistIds.has(l.id)) {
                                const dirName = String(l.name || l.id)
                                    .replace(/[\\/:*?"<>|]/g, '_')
                                    .replace(/\s+/g, ' ')
                                    .trim()
                                    .substring(0, 80)
                                    .replace(/\\/g, '/')
                                    .replace(/^\/+|\/+$/g, '')
                                if (dirName) folders.add(dirName)
                            }
                        }
                    } catch { /* ignore */ }
                }
            }
        }
    } catch { /* ignore */ }
    return folders
}

const isSyncDownloadProtectedSubPath = (normalizedUsername: string, subPath: string, cachedFolders?: Set<string>): boolean => {
    const clean = String(subPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!clean) return false
    if (!cachedFolders) return false
    for (const prefix of cachedFolders) {
        if (clean === prefix || clean.startsWith(prefix + '/')) return true
    }
    return false
}

export const reorganizeSyncPlaylistFiles = async (
    username: string | undefined,
    location: string,
    playlistFolders: string[],
    applyDirTemplate: boolean,
    options?: { renameFiles?: boolean },
): Promise<{ moved: number; skipped: number; failed: number }> => {
    const renameFiles = options?.renameFiles === true
    const releaseBackup = beginCloudBackup()
    try {
        const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
        const sortedFolders = Array.from(new Set(
            (playlistFolders || []).map(f => String(f || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')).filter(Boolean)
        )).sort((a, b) => b.length - a.length)

        if (!sortedFolders.length) return { moved: 0, skipped: 0, failed: 0 }

        const root = getCacheDir(normalizedUsername, true, location)
        const index = indexManager.load(normalizedUsername, 'music', location)
        const items = Array.from(index.values())
        let moved = 0
        let skipped = 0
        let failed = 0
        let updated = false
        const mutationItems: FileMutationItem[] = []

        for (const item of items) {
            const oldFilename = String(item.filename || '').replace(/\\/g, '/')
            if (!oldFilename) continue
            const oldSubPath = (
                item.subPath ||
                (oldFilename.includes('/') ? oldFilename.slice(0, oldFilename.lastIndexOf('/')) : '')
            ).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
            if (!oldSubPath) continue

            const matchedPlaylist = sortedFolders.find(pf => oldSubPath === pf || oldSubPath.startsWith(pf + '/'))
            if (!matchedPlaylist) continue

            const oldPath = resolveContainedPath(root, oldFilename)
            if (!fs.existsSync(oldPath)) continue

            const songInfo = {
                id: item.id,
                songmid: item.songmid || item.id,
                name: item.name,
                singer: item.singer,
                source: item.source,
                sourceName: item.sourceName,
                quality: item.quality,
                albumName: item.album,
                albumId: item.albumId,
                albumArtist: item.albumArtist,
                year: item.year,
                genre: item.genre,
                language: item.language,
                company: item.company,
                track: item.track,
                disc: item.disc,
                img: item.img,
                interval: item.interval,
                bitrate: item.bitrate,
                sampleRate: item.sampleRate,
                bitDepth: item.bitDepth,
                ext: item.ext,
            }
            const itemInspection = {
                bitrate: item.bitrate,
                sampleRate: item.sampleRate,
                bitDepth: item.bitDepth,
                extension: item.ext,
                audioContainer: item.audioContainer,
            }

            let targetSubPath = matchedPlaylist
            if (applyDirTemplate) {
                const innerSub = getSubPath(songInfo, item.quality, true, normalizedUsername, undefined, itemInspection)
                targetSubPath = innerSub ? `${matchedPlaylist}/${innerSub}` : matchedPlaylist
            }

            const origBase = path.posix.basename(oldFilename)
            const audioExt = path.posix.extname(origBase)
            const origStem = audioExt ? origBase.slice(0, -audioExt.length) : origBase
            let targetStem = origStem
            if (renameFiles) {
                const rendered = getFileName(songInfo, item.quality, true, normalizedUsername, undefined, {
                    subPath: targetSubPath,
                    inspection: itemInspection,
                })
                if (rendered) targetStem = rendered
            }
            let targetFilename = `${targetSubPath}/${targetStem}${audioExt}`
            let targetPath = resolveContainedPath(root, targetFilename)

            if (targetFilename === oldFilename) {
                if (!item.manualSubPath) {
                    item.manualSubPath = true
                    updated = true
                }
                skipped++
                continue
            }

            // 防同名冲突：自动追加 (id) 后缀
            if (fs.existsSync(targetPath)) {
                const safeId = sanitizePathSegment(item.id || item.songmid || 'copy', 48) || 'copy'
                let candidateStem = `${targetStem} (${safeId})`
                targetFilename = `${targetSubPath}/${candidateStem}${audioExt}`
                targetPath = resolveContainedPath(root, targetFilename)
                let counter = 2
                while (fs.existsSync(targetPath) && counter <= 99) {
                    candidateStem = `${origStem} (${safeId}_${counter})`
                    targetFilename = `${targetSubPath}/${candidateStem}${audioExt}`
                    targetPath = resolveContainedPath(root, targetFilename)
                    counter++
                }
                if (fs.existsSync(targetPath)) {
                    failed++
                    continue
                }
            }

            try {
                const playlistRootDir = resolveContainedPath(root, matchedPlaylist)
                fs.mkdirSync(path.dirname(targetPath), { recursive: true })
                const oldStats = fs.statSync(oldPath)
                safeRenameSync(oldPath, targetPath)
                try {
                    migrateCoverCacheOnRename(oldFilename, targetFilename, normalizedUsername, oldStats, fs.statSync(targetPath))
                } catch { }

                mutationItems.push({
                    oldFilename,
                    newFilename: targetFilename,
                    oldLocalPath: oldPath,
                    newLocalPath: targetPath,
                    oldSubPath,
                    newSubPath: targetSubPath,
                })

                // 同步移动关联或同名孤儿 .lrc
                const targetBaseNoExt = targetFilename.slice(0, targetFilename.length - audioExt.length)
                const targetLrcFilename = `${targetBaseNoExt}.lrc`
                const targetLrcPath = resolveContainedPath(root, targetLrcFilename)

                let srcLrcFilename: string | null = null
                let srcLrcPath: string | null = null
                if (item.lyricFilename) {
                    const cand = resolveContainedPath(root, item.lyricFilename)
                    if (fs.existsSync(cand)) {
                        srcLrcFilename = item.lyricFilename
                        srcLrcPath = cand
                    }
                }
                if (!srcLrcPath) {
                    const sib = `${oldFilename.slice(0, oldFilename.length - audioExt.length)}.lrc`
                    const sibPath = resolveContainedPath(root, sib)
                    if (fs.existsSync(sibPath)) {
                        srcLrcFilename = sib
                        srcLrcPath = sibPath
                    }
                }
                if (srcLrcPath && srcLrcFilename && srcLrcPath !== targetLrcPath) {
                    fs.mkdirSync(path.dirname(targetLrcPath), { recursive: true })
                    if (fs.existsSync(targetLrcPath)) {
                        try { fs.unlinkSync(targetLrcPath) } catch { }
                    }
                    safeRenameSync(srcLrcPath, targetLrcPath)
                    item.lyricFilename = targetLrcFilename
                    item.hasLyric = true
                    cleanEmptyParentDirs(srcLrcPath, playlistRootDir)
                    mutationItems.push({
                        oldFilename: srcLrcFilename,
                        newFilename: targetLrcFilename,
                        oldLocalPath: srcLrcPath,
                        newLocalPath: targetLrcPath,
                        oldSubPath,
                        newSubPath: targetSubPath,
                        isLyric: true,
                    })
                }

                item.filename = targetFilename
                item.subPath = targetSubPath
                item.manualSubPath = true
                cleanEmptyParentDirs(oldPath, playlistRootDir)
                updated = true
                moved++
            } catch (e) {
                console.error(`[文件缓存] 同步歌单目录重组失败 (${oldFilename}):`, e)
                failed++
            }
        }

        if (updated) {
            indexManager.save(normalizedUsername, 'music', location)
        }
        if (mutationItems.length > 0) {
            emitFileMutation({
                kind: 'moved',
                username: normalizedUsername,
                folder: 'music',
                dir: root,
                source: 'reorganizeSyncPlaylistFiles',
                items: mutationItems,
            })
        }
        return { moved, skipped, failed }
    } finally {
        releaseBackup()
    }
}

/**
 * Batch rename existing files to the user's configured naming pattern (and optionally download directory template)
 */
export const batchRenameCacheFiles = async (
    username: string | undefined,
    options?: { applyDirTemplate?: boolean; preserveManualSubPath?: boolean; renameFiles?: boolean; conflictStrategy?: 'suffix' | 'skip' },
) => {
    const releaseBackup = beginCloudBackup()
    try {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const folders: Array<'cache' | 'music'> = ['cache', 'music']
    const applyDirTemplate = options?.applyDirTemplate === true
    const preserveManualSubPath = options?.preserveManualSubPath !== false
    const renameFiles = options?.renameFiles !== false
    const conflictStrategy: 'suffix' | 'skip' = options?.conflictStrategy === 'suffix' ? 'suffix' : 'skip'
    const syncProtectedFolders = preserveManualSubPath ? await getSyncDownloadProtectedFolders(normalizedUsername) : new Set<string>()

    let successCount = 0
    let failCount = 0
    let skipCount = 0
    let conflictCount = 0
    const moves: BatchRenameMove[] = []

    for (const folder of folders) {
        const index = indexManager.load(normalizedUsername, folder)
        const items = Array.from(index.values())
        let folderUpdated = false
        const folderMutationItems: FileMutationItem[] = []
        const dir = getCacheDir(normalizedUsername, folder === 'music')

        try {
            for (const item of items) {
                // 跳过 cache 中系统托管文件（readThrough / lx-upgrade-*）
                if (folder === 'cache') {
                    const base = path.basename(item.filename || '')
                    if (
                        item.readThrough === true ||
                        READ_THROUGH_CACHE_FILENAME.test(base) ||
                        CACHE_UPGRADE_FILENAME.test(base) ||
                        base.startsWith('lx-upgrade-')
                    ) {
                        skipCount++
                        continue
                    }
                }

                const songInfo = {
                    id: item.id,
                    songmid: item.songmid || item.id,
                    name: item.name,
                    singer: item.singer,
                    source: item.source,
                    sourceName: item.sourceName,
                    quality: item.quality,
                    albumName: item.album,
                    albumId: item.albumId,
                    albumArtist: item.albumArtist,
                    year: item.year,
                    genre: item.genre,
                    language: item.language,
                    company: item.company,
                    track: item.track,
                    disc: item.disc,
                    img: item.img,
                    interval: item.interval,
                    bitrate: item.bitrate,
                    sampleRate: item.sampleRate,
                    bitDepth: item.bitDepth,
                    ext: item.ext,
                }

                const oldSubPath = (
                    item.subPath ||
                    (item.filename && item.filename.includes('/') ? item.filename.slice(0, item.filename.lastIndexOf('/')) : '')
                ).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')

                const itemInspection = {
                    bitrate: item.bitrate,
                    sampleRate: item.sampleRate,
                    bitDepth: item.bitDepth,
                    extension: item.ext,
                    audioContainer: item.audioContainer,
                }

                let newSubPath = oldSubPath
                if (folder === 'music' && applyDirTemplate) {
                    const isProtectedSyncDir = preserveManualSubPath && oldSubPath && isSyncDownloadProtectedSubPath(normalizedUsername, oldSubPath, syncProtectedFolders)
                    if (!(preserveManualSubPath && (item.manualSubPath || isProtectedSyncDir))) {
                        newSubPath = getSubPath(songInfo, item.quality, true, normalizedUsername, undefined, itemInspection)
                    }
                }

                const ext = item.ext ? `.${item.ext.replace(/^\./, '')}` : path.extname(item.filename)
                const existingBaseWithExt = path.posix.basename(String(item.filename || '').replace(/\\/g, '/'))
                const existingExt = path.posix.extname(existingBaseWithExt)
                const existingBaseName = existingExt ? existingBaseWithExt.slice(0, -existingExt.length) : existingBaseWithExt
                let newBaseName = renameFiles
                    ? getFileName(songInfo, item.quality, folder === 'music', normalizedUsername, undefined, {
                        subPath: newSubPath,
                        inspection: itemInspection,
                    })
                    : existingBaseName
                let newFilename = newSubPath ? `${newSubPath}/${newBaseName}${ext}` : `${newBaseName}${ext}`

                if (newFilename === item.filename) {
                    if ((item.subPath || '') !== newSubPath) {
                        item.subPath = newSubPath
                        folderUpdated = true
                    }
                    skipCount++
                    continue
                }

                const oldPath = path.join(dir, item.filename)
                let newPath = path.join(dir, newFilename)
                let isCaseOnlyRename = oldPath.toLowerCase() === newPath.toLowerCase() && oldPath !== newPath

                try {
                    if (!fs.existsSync(oldPath)) {
                        failCount++
                        continue
                    }
                    if (!isCaseOnlyRename && fs.existsSync(newPath)) {
                        if (conflictStrategy === 'suffix') {
                            const safeId = sanitizePathSegment(item.songmid || item.id || 'dup', 48) || 'dup'
                            const suffix = ` (${safeId})`
                            if (!newBaseName.endsWith(suffix)) {
                                const maxBaseBytes = Math.max(16, MAX_SEGMENT_BYTES - Buffer.byteLength(suffix, 'utf8'))
                                newBaseName = `${truncateUtf8Bytes(newBaseName, maxBaseBytes)}${suffix}`
                                newFilename = newSubPath ? `${newSubPath}/${newBaseName}${ext}` : `${newBaseName}${ext}`
                                newPath = path.join(dir, newFilename)
                                isCaseOnlyRename = oldPath.toLowerCase() === newPath.toLowerCase() && oldPath !== newPath
                            }
                            if (newFilename === item.filename) {
                                skipCount++
                                continue
                            }
                            if (!isCaseOnlyRename && fs.existsSync(newPath)) {
                                conflictCount++
                                continue
                            }
                        } else {
                            conflictCount++
                            continue
                        }
                    }

                    const targetDir = path.dirname(newPath)
                    if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true })
                    const oldStats = fs.statSync(oldPath)
                    const oldFilename = item.filename

                    // 修复 Windows 大小写不敏感重命名：走两阶段中转重命名
                    if (isCaseOnlyRename) {
                        const tmpPath = path.join(path.dirname(oldPath), `.lx-case-${crypto.randomBytes(6).toString('hex')}${ext}`)
                        fs.renameSync(oldPath, tmpPath)
                        fs.renameSync(tmpPath, newPath)
                    } else {
                        fs.renameSync(oldPath, newPath)
                    }

                    const newLrcFilename = newSubPath ? `${newSubPath}/${newBaseName}.lrc` : `${newBaseName}.lrc`
                    const newLrcPath = path.join(dir, newLrcFilename)
                    const moveLyricFile = (oldLrcPath: string) => {
                        if (oldLrcPath === newLrcPath) return true
                        const isLrcCaseOnly = oldLrcPath.toLowerCase() === newLrcPath.toLowerCase() && oldLrcPath !== newLrcPath
                        if (!isLrcCaseOnly && fs.existsSync(newLrcPath)) return false
                        const lrcTargetDir = path.dirname(newLrcPath)
                        if (!fs.existsSync(lrcTargetDir)) fs.mkdirSync(lrcTargetDir, { recursive: true })
                        if (isLrcCaseOnly) {
                            const tmpLrc = path.join(path.dirname(oldLrcPath), `.lx-case-${crypto.randomBytes(6).toString('hex')}.lrc`)
                            fs.renameSync(oldLrcPath, tmpLrc)
                            fs.renameSync(tmpLrc, newLrcPath)
                        } else {
                            fs.renameSync(oldLrcPath, newLrcPath)
                        }
                        return true
                    }

                    let movedLyricInfo: { oldFilename: string; newFilename: string; oldLocalPath: string; newLocalPath: string } | null = null
                    if (item.lyricFilename) {
                        const oldLrcFilename = item.lyricFilename
                        const oldLrcPath = path.join(dir, oldLrcFilename)
                        if (fs.existsSync(oldLrcPath) && moveLyricFile(oldLrcPath)) {
                            item.lyricFilename = newLrcFilename
                            cleanEmptyParentDirs(oldLrcPath, dir)
                            if (oldLrcFilename !== newLrcFilename) {
                                movedLyricInfo = { oldFilename: oldLrcFilename, newFilename: newLrcFilename, oldLocalPath: oldLrcPath, newLocalPath: newLrcPath }
                            }
                        }
                    } else {
                        // 同步移动磁盘同名孤儿 .lrc
                        const oldAudioExt = path.extname(oldPath)
                        const orphanLrcPath = oldPath.slice(0, oldPath.length - oldAudioExt.length) + '.lrc'
                        if (fs.existsSync(orphanLrcPath) && moveLyricFile(orphanLrcPath)) {
                            const oldLrcFilename = path.relative(dir, orphanLrcPath).replace(/\\/g, '/')
                            item.lyricFilename = newLrcFilename
                            item.hasLyric = true
                            cleanEmptyParentDirs(orphanLrcPath, dir)
                            if (oldLrcFilename !== newLrcFilename) {
                                movedLyricInfo = { oldFilename: oldLrcFilename, newFilename: newLrcFilename, oldLocalPath: orphanLrcPath, newLocalPath: newLrcPath }
                            }
                        }
                    }

                    const newStats = fs.statSync(newPath)
                    migrateCoverCacheOnRename(oldFilename, newFilename, normalizedUsername, oldStats, newStats)
                    if (readCoverCache(newFilename, normalizedUsername, newStats)) {
                        item.coverType = 'cached'
                        item.hasCover = true
                    }

                    item.filename = newFilename
                    item.subPath = newSubPath
                    cleanEmptyParentDirs(oldPath, dir)

                    moves.push({
                        folder,
                        oldFilename,
                        newFilename,
                        oldSubPath,
                        newSubPath,
                    })
                    folderMutationItems.push({
                        oldFilename,
                        newFilename,
                        oldLocalPath: oldPath,
                        newLocalPath: newPath,
                        oldSubPath,
                        newSubPath,
                    })
                    if (movedLyricInfo) {
                        folderMutationItems.push({
                            ...movedLyricInfo,
                            oldSubPath,
                            newSubPath,
                            isLyric: true,
                        })
                    }
                    successCount++
                    folderUpdated = true
                } catch (e) {
                    console.error(`[文件缓存] 批量重命名文件失败 (${folder}/${item.filename}):`, e)
                    failCount++
                }
            }
        } finally {
            if (folderUpdated) {
                indexManager.save(normalizedUsername, folder)
            }
            if (folderMutationItems.length > 0) {
                emitFileMutation({
                    kind: 'moved',
                    username: normalizedUsername,
                    folder,
                    dir,
                    source: 'batchRenameCacheFiles',
                    items: folderMutationItems,
                })
            }
        }
    }

    return { success: true, successCount, failCount, skipCount, conflictCount, moves }
    } finally {
        releaseBackup()
    }
}

/**
 * Batch update ID3 metadata (title, artist, album, cover) from index to physical files
 */
export interface LinkWriteOptions {
    renameFile?: boolean
    writeTags?: boolean
    writeCover?: boolean
    writeLyric?: boolean
}

export const batchUpdateMetadata = async (
    filenames: string[],
    username: string | undefined,
    options?: { writeTags?: boolean; writeCover?: boolean }
) => {
    const shouldWriteTags = options?.writeTags !== false
    const shouldWriteCover = options?.writeCover !== false
    if (!shouldWriteTags && !shouldWriteCover) {
        return { successCount: 0, failCount: 0, total: 0 }
    }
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
            if (shouldWriteCover && imageUrl && imageUrl.startsWith('http') && !isPlaceholderCoverUrl(imageUrl)) {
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
                if (shouldWriteTags) {
                    tagger.title = item.name || 'Unknown'
                    tagger.artist = item.singer || 'Unknown'
                    if (item.album) tagger.album = item.album
                }
                if (shouldWriteCover && imageBuffer && imageBuffer.length > 0) {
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
export const linkLocalFile = (oldFilename: string, songInfo: any, username: string | undefined, targetFolder?: string, writeOptions?: LinkWriteOptions) => withRatingIdentityLock(username || '_open', () => linkLocalFileUnlocked(oldFilename, songInfo, username, targetFolder, writeOptions))
const linkLocalFileUnlocked = async (oldFilename: string, songInfo: any, username: string | undefined, targetFolder?: string, writeOptions?: LinkWriteOptions) => {
    const releaseBackup = beginCloudBackup()
    try {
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
    const subPath = item.subPath || ''
    const itemInspection = {
        bitrate: item.bitrate,
        sampleRate: item.sampleRate,
        bitDepth: item.bitDepth,
        extension: item.ext,
        audioContainer: item.audioContainer,
    }
    const shouldRename = writeOptions?.renameFile !== false
    const newBaseName = shouldRename
        ? getFileName(songInfo, quality, folder === 'music', normalizedUsername, undefined, {
            subPath,
            inspection: itemInspection,
        })
        : path.basename(oldFilename, path.extname(oldFilename))
    const newFilename = shouldRename
        ? (subPath ? path.join(subPath, newBaseName + ext).replace(/\\/g, '/') : newBaseName + ext)
        : oldFilename
    const newPath = path.join(dir, newFilename)

    // Check collision
    if (newFilename !== oldFilename && fs.existsSync(newPath)) {
        throw new Error('Target filename already exists on disk')
    }

    const mutationItems: FileMutationItem[] = []

    // 1. Rename physical file
    if (newFilename !== oldFilename) {
        const oldStats = fs.statSync(oldPath)
        fs.renameSync(oldPath, newPath)
        migrateCoverCacheOnRename(oldFilename, newFilename, normalizedUsername, oldStats, fs.statSync(newPath))
        mutationItems.push({
            oldFilename,
            newFilename,
            oldLocalPath: oldPath,
            newLocalPath: newPath,
            oldSubPath: subPath,
            newSubPath: subPath,
        })
        // Also rename lyrics if exists
        if (item.lyricFilename) {
            const oldLrcFilename = item.lyricFilename
            const oldLrcPath = path.join(dir, oldLrcFilename)
            const newLrcFilename = subPath ? path.join(subPath, newBaseName + '.lrc').replace(/\\/g, '/') : newBaseName + '.lrc'
            const newLrcPath = path.join(dir, newLrcFilename)
            if (fs.existsSync(oldLrcPath)) {
                fs.renameSync(oldLrcPath, newLrcPath)
                item.lyricFilename = newLrcFilename
                if (oldLrcFilename !== newLrcFilename) {
                    mutationItems.push({
                        oldFilename: oldLrcFilename,
                        newFilename: newLrcFilename,
                        oldLocalPath: oldLrcPath,
                        newLocalPath: newLrcPath,
                        oldSubPath: subPath,
                        newSubPath: subPath,
                        isLyric: true,
                    })
                }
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

    // 3. Post-link processing: Update ID3 tags, cover, and best-effort lyrics according to writeOptions
    require('./subsonicLocal').updateLocalTrackLink(normalizedUsername, dir, oldFilename, newFilename, newId)
    if (writeOptions?.writeTags !== false || writeOptions?.writeCover !== false) {
        await batchUpdateMetadata([newFilename], normalizedUsername, {
            writeTags: writeOptions?.writeTags !== false,
            writeCover: writeOptions?.writeCover !== false,
        })
    }
    const linkedLrcRel = subPath ? path.join(subPath, newBaseName + '.lrc').replace(/\\/g, '/') : newBaseName + '.lrc'
    const linkedLrcPath = path.join(dir, linkedLrcRel)
    if (writeOptions?.writeLyric !== false && _lyricFetcher && !fs.existsSync(linkedLrcPath)) {
        try {
            const lrcText = await _lyricFetcher({
                source: item.source,
                songmid: item.songmid || item.id,
                id: item.id,
                name: item.name,
                singer: item.singer,
                albumName: item.album,
                interval: item.interval,
            }, normalizedUsername)
            if (lrcText && lrcText.trim()) {
                fs.writeFileSync(linkedLrcPath, lrcText, 'utf8')
                item.lyricFilename = linkedLrcRel
                item.hasLyric = true
                indexManager.update(normalizedUsername, item, folder)
            }
        } catch {
            // Best-effort only; never fail linking if lyrics are unavailable
        }
    }
    require('./subsonicLocal').invalidateLocalCatalog(normalizedUsername)

    if (mutationItems.length > 0) {
        emitFileMutation({
            kind: 'moved',
            username: normalizedUsername,
            folder,
            dir,
            source: 'linkLocalFile',
            items: mutationItems,
        })
    }

    await require('./subsonicLocal').getLocalTracks(normalizedUsername)
    return {
        success: true,
        filename: newFilename,
        id: newId,
        metadata
    }
    } finally {
        releaseBackup()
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
export const getCacheCover = async (filename: string, username?: string, preferredFolder?: 'cache' | 'music') => {
    const normalizedFilename = String(filename || '').replace(/\\/g, '/')
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const userLoc = getUserCacheLocation(normalizedUsername)

    const locations = [
        userLoc,
        userLoc === CACHE_ROOTS.DATA ? CACHE_ROOTS.ROOT : CACHE_ROOTS.DATA
    ]
    const roots: Array<'cache' | 'music'> = preferredFolder === 'music'
        ? ['music', 'cache']
        : ['cache', 'music']

    for (const loc of locations) {
        for (const folder of roots) {
            const dir = getCacheDir(normalizedUsername, folder === 'music', loc, false)
            const filePath = resolveCacheRelativePath(dir, normalizedFilename) // [Fix] Allow subfolders safely

            if (filePath && fs.existsSync(filePath)) {
                let stats: Stats | undefined
                try {
                    stats = fs.statSync(filePath)
                    const cachedCover = readCoverCache(normalizedFilename, normalizedUsername, stats)
                    if (cachedCover) {
                        setIndexCoverState(normalizedFilename, normalizedUsername, 'cached', stats, loc)
                        return cachedCover
                    }
                } catch (e) {
                    console.error(`[文件缓存] 读取封面缓存失败 (${normalizedFilename}):`, e)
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
                        writeCoverCache(normalizedFilename, normalizedUsername, data, mime, stats)
                        setIndexCoverState(normalizedFilename, normalizedUsername, 'embedded', stats, loc)
                        return { data, mime: detectImageMime(data) || mime }
                    }
                } catch (e) {
                    // console.error(`[文件缓存] 读取音频内嵌封面标签失败 (${normalizedFilename}):`, e)
                } finally {
                    try { if (tagger) tagger.dispose() } catch (e) { }
                }

                const item = [...indexManager.getAll(normalizedUsername, 'cache', loc, false), ...indexManager.getAll(normalizedUsername, 'music', loc, false)]
                    .find(candidate => candidate.filename === normalizedFilename)
                if (item && hasUsableRemoteCover(item.img)) {
                    const remoteCover = await downloadCoverImage(item.img!)
                    if (remoteCover && writeCoverCache(normalizedFilename, normalizedUsername, remoteCover.data, remoteCover.mime, stats)) {
                        setIndexCoverState(normalizedFilename, normalizedUsername, 'cached', stats, loc)
                        return remoteCover
                    }
                }

                setIndexCoverState(normalizedFilename, normalizedUsername, 'none', stats, loc)
            }
        }
    }
    return null
}

/**
 * Remove a specific cache file
 */
export const removeCacheFile = (filename: string, username?: string, requestedFolder?: CacheFolder, location?: string): RemoveCacheFileResult => {
    if (!filename || typeof filename !== 'string') throw new Error('Invalid filename')
    if (requestedFolder && requestedFolder !== 'cache' && requestedFolder !== 'music') throw new Error('Invalid folder')

    const releaseBackup = beginCloudBackup()
    try {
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
    let fileStats: Stats | undefined
    try {
        fileStats = fs.statSync(filePath)
    } catch (e) { }

    try {
        fs.unlinkSync(filePath)
    } catch (e: any) {
        if (e?.code !== 'ENOENT') throw e
    }
    const folderName = folder === 'music' ? '下载目录(music)' : '缓存目录(cache)'
    console.log(`[文件缓存] 已从 ${folderName} 删除: ${filename}`)

    const ext = path.extname(filename)
    const normalizedRelFilename = filename.replace(/\\/g, '/')
    const inferredSubPath = normalizedRelFilename.includes('/') ? normalizedRelFilename.slice(0, normalizedRelFilename.lastIndexOf('/')) : ''
    const deletedItems: FileMutationItem[] = [{
        oldFilename: normalizedRelFilename,
        oldLocalPath: filePath,
        oldSubPath: inferredSubPath,
        isLyric: ext.toLowerCase() === '.lrc',
    }]

    if (ext !== '.lrc') {
        const baseWithoutExt = filename.substring(0, filename.length - ext.length)
        const lrcRel = (baseWithoutExt + '.lrc').replace(/\\/g, '/')
        const lrcPath = resolveCacheRelativePath(dir, baseWithoutExt + '.lrc')
        if (lrcPath && fs.existsSync(lrcPath)) {
            try {
                fs.unlinkSync(lrcPath)
                deletedItems.push({
                    oldFilename: lrcRel,
                    oldLocalPath: lrcPath,
                    oldSubPath: inferredSubPath,
                    isLyric: true,
                })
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
    if (!hasFilenameInAnyCacheDir(filename, normalizedUsername, { folder, loc })) {
        removeCoverCacheFiles(filename, normalizedUsername, fileStats, true)
    }

    emitFileMutation({
        kind: 'deleted',
        username: normalizedUsername,
        folder,
        dir,
        source: 'removeCacheFile',
        items: deletedItems,
    })

    return { deleted: true, folder }
    } finally {
        releaseBackup()
    }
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

export const checkCache = (songInfo: any, username?: string, isLyricCheck: boolean = false, onlyLocation?: string) => {
    try {
        const id = normalizeSongId(songInfo)
        const quality = songInfo.quality || 'unknown'
        const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
        const locations = onlyLocation ? [onlyLocation] : getCacheLocations(normalizedUsername)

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
                            url: `/api/music/cache/file?user=${encodeURIComponent(normalizedUsername)}&filename=${encodeURIComponent(fileName)}&folder=${folder}`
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
                url: collisionExists ? `/api/music/cache/file?user=${encodeURIComponent(normalizedUsername)}&filename=${encodeURIComponent(collisionFile)}&folder=${collisionFolder}` : undefined,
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
                                url: `/api/music/cache/file?user=${encodeURIComponent(normalizedUsername)}&filename=${encodeURIComponent(fileName)}&folder=${folder}`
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
            const rootDir = ensureDir(username, targetOnlyDownload)
            const subPath = typeof getSubPath === 'function'
                ? getSubPath(songInfo, songInfo.quality, targetOnlyDownload, username)
                : ''
            dir = subPath ? path.join(rootDir, subPath) : rootDir
            if (subPath && !fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true })
            }
            baseName = getFileName(songInfo, songInfo.quality, targetOnlyDownload, username, undefined, { subPath })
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
export const alignOrphanLyric = (username: string | undefined, songId: string, quality: string | undefined, folder: CacheFolder, location?: string) => {
    if (!songId || !quality) return false
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const item = indexManager.get(normalizedUsername, songId, folder, quality, true, location)
    if (!item?.filename) return false
    const dir = getCacheDir(normalizedUsername, folder === 'music', location)
    const audioPath = resolveCacheRelativePath(dir, item.filename)
    if (!audioPath || !fs.existsSync(audioPath)) return false
    const targetLrcPath = path.join(path.dirname(audioPath), path.basename(audioPath, path.extname(audioPath)) + '.lrc')
    if (fs.existsSync(targetLrcPath)) {
        // 歌词先落盘、名字已对上的常见情况：这里只补登记，不做改名
        const targetRel = path.relative(dir, targetLrcPath).replace(/\\/g, '/')
        if (item.lyricFilename === targetRel && item.hasLyric) return false
        item.lyricFilename = targetRel
        item.hasLyric = true
        indexManager.save(normalizedUsername, folder, location)
        console.log(`[文件缓存] 已登记与音频同名的歌词: ${targetRel}`)
        return true
    }

    const referenced = new Set(indexManager.getAll(normalizedUsername, folder, location).map(i => i.lyricFilename).filter(Boolean))
    const waitingQualities = new Set(indexManager.getAll(normalizedUsername, folder, location)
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
        indexManager.save(normalizedUsername, folder, location)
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
    location?: string,
    isCustomTarget: boolean = false,
) => {
    if ((!shouldCacheLyric && !shouldEmbedLyric) || !_lyricFetcher || !fs.existsSync(audioPath)) return

    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const id = normalizeSongId(songInfo)
    const resolvedQuality = quality || 'unknown'
    const folderDir = isCustomTarget ? path.dirname(audioPath) : getCacheDir(normalizedUsername, folder === 'music', location)
    const relativeAudioPath = path.relative(folderDir, audioPath).replace(/\\/g, '/')
    const item = isCustomTarget
        ? undefined
        : (indexManager.get(normalizedUsername, id, folder, resolvedQuality, true, location)
            || indexManager.getAll(normalizedUsername, folder, location).find(candidate => candidate.filename === relativeAudioPath))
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
                ? path.relative(folderDir, lyricPath).replace(/\\/g, '/')
                : undefined
            item.hasEmbedLyric = hasEmbedLyric
            item.audioContainer = audioContainer
            item.metadataWritable = metadataWritable
            item.metadataError = metadataError
            item.embedLyricError = embedLyricError
            indexManager.save(normalizedUsername, folder, location)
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
            if (isCustomTarget) {
                const formattedLrc = buildLyrics(lyricsObj)
                if (formattedLrc) {
                    fs.writeFileSync(lyricPath, formattedLrc, { encoding: 'utf-8' })
                    hasCachedLyric = true
                }
            } else {
                const saved = saveLyricCache(
                    { ...songInfo, quality: resolvedQuality },
                    lyricsObj,
                    username,
                    isOnlyDownload,
                )
                hasCachedLyric = fs.existsSync(lyricPath)
                // 若音频位于非默认根目录（如 syncDownload 指定 data 而全局默认 root），saveLyricCache 可能写到默认目录；此时确保同目录也落盘一份
                if (!hasCachedLyric && saved) {
                    const formattedLrc = buildLyrics(lyricsObj)
                    if (formattedLrc) {
                        fs.writeFileSync(lyricPath, formattedLrc, { encoding: 'utf-8' })
                        hasCachedLyric = true
                    }
                }
            }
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

        const finalItem = isCustomTarget ? undefined : (indexManager.get(normalizedUsername, id, folder, resolvedQuality, true, location) || item)
        if (finalItem) {
            if (shouldCacheLyric && hasCachedLyric) {
                finalItem.hasLyric = true
                finalItem.lyricFilename = path.relative(folderDir, lyricPath).replace(/\\/g, '/')
            }
            if (shouldEmbedLyric) {
                finalItem.hasEmbedLyric = hasEmbedLyric
                finalItem.audioContainer = audioContainer
                finalItem.metadataWritable = metadataWritable
                finalItem.metadataError = metadataError
                finalItem.embedLyricError = embedLyricError
            }
            indexManager.save(normalizedUsername, folder, location)
        }
    } catch (err: any) {
        console.warn(`[文件缓存] 补全歌词缓存失败 (${path.basename(audioPath)}): ${err?.message || err}`)
    }
}

const normalizeRelativeSubPathOverride = (raw?: string): string => {
    if (!raw) return ''
    return String(raw)
        .replace(/\\/g, '/')
        .split('/')
        .map(seg => sanitizePathSegment(seg, 96))
        .filter(Boolean)
        .slice(0, MAX_SUBDIR_DEPTH)
        .join('/')
}

export const downloadAndCache = (...args: Parameters<typeof downloadAndCacheImpl>): Promise<void> => {
    const [song, url, quality, username, signal, onlyDownload, cacheLyric = true, embedLyric = true, provenance = {}] = args
    if (signal?.aborted) return Promise.reject(new Error('Aborted'))
    const targetLocation = provenance.location
    const dir = provenance.customTargetDir || ensureDir(username, onlyDownload, targetLocation)
    const key = JSON.stringify([path.resolve(dir), normalizeSongId(song), quality || 'unknown', provenance.subPathOverride ?? '', targetLocation ?? ''])
    const signature = JSON.stringify([url, username, !!onlyDownload, cacheLyric, embedLyric,
        provenance.requestedSource, provenance.downloadSource, provenance.sourceName, provenance.subPathOverride, targetLocation ?? ''])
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
    const cleanupLocation = targetLocation || getUserCacheLocation(username)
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

const METADATA_ENRICH_TTL_MS = 30 * 60 * 1000
const metadataEnrichCache = new Map<string, { expires: number; data: Record<string, any> }>()

const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T | null> => {
    return new Promise((resolve) => {
        let settled = false
        const timer = setTimeout(() => {
            if (!settled) { settled = true; resolve(null) }
        }, ms)
        promise.then(
            (val) => { if (!settled) { settled = true; clearTimeout(timer); resolve(val) } },
            () => { if (!settled) { settled = true; clearTimeout(timer); resolve(null) } },
        )
    })
}

const getCachedEnrich = (key: string): Record<string, any> | null => {
    const entry = metadataEnrichCache.get(key)
    if (!entry) return null
    if (Date.now() > entry.expires) {
        metadataEnrichCache.delete(key)
        return null
    }
    return entry.data
}

const setCachedEnrich = (key: string, data: Record<string, any>) => {
    if (metadataEnrichCache.size > 500) {
        const firstKey = metadataEnrichCache.keys().next().value
        if (firstKey) metadataEnrichCache.delete(firstKey)
    }
    metadataEnrichCache.set(key, { expires: Date.now() + METADATA_ENRICH_TTL_MS, data })
}

/**
 * 下载前按需补全各平台扩展元数据（year / track / disc / genre / language / company），
 * 带 3 秒超时与内存缓存，任何异常静默忽略，绝不阻塞或影响正常下载。
 */
export const enrichSongMetadataForDownload = async (songInfo: any): Promise<void> => {
    if (!songInfo || typeof songInfo !== 'object') return
    const source = String(songInfo.source || '').trim().toLowerCase()
    const rawMid = String(songInfo.songmid || songInfo.meta?.songmid || songInfo.id || '').replace(/^(tx|wy|kg|kw|mg|bd)_/i, '').trim()
    if (!source || !rawMid) return

    const hasAll = Boolean(songInfo.year && songInfo.track && (source !== 'tx' || (songInfo.genre && songInfo.language)))
    if (hasAll) return

    const cacheKey = `${source}:${rawMid}`
    const cached = getCachedEnrich(cacheKey)
    const applyPatch = (patch: Record<string, any> | null) => {
        if (!patch) return
        if (!songInfo.year && patch.year) songInfo.year = patch.year
        if (!songInfo.track && patch.track) songInfo.track = patch.track
        if (!songInfo.disc && patch.disc) songInfo.disc = patch.disc
        if (!songInfo.genre && patch.genre) songInfo.genre = patch.genre
        if (!songInfo.language && patch.language) songInfo.language = patch.language
        if (!songInfo.company && patch.company) songInfo.company = patch.company
        if (!songInfo.albumArtist && patch.albumArtist) songInfo.albumArtist = patch.albumArtist
    }
    if (cached) {
        applyPatch(cached)
        return
    }

    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const musicSdk = require('../../modules/utils/musicSdk/index.js')?.default || require('../../modules/utils/musicSdk/index.js')
        let patch: Record<string, any> | null = null

        if (source === 'tx' && musicSdk?.tx?.getMusicInfo) {
            const info = await withTimeout<any>(Promise.resolve(musicSdk.tx.getMusicInfo(rawMid)), 3000)
            if (info) {
                patch = {
                    year: info.year,
                    track: info.track,
                    disc: info.disc,
                    genre: info.genre,
                    language: info.language,
                    company: info.company,
                }
            }
        } else if (source === 'wy' && musicSdk?.wy?.musicDetail?.getList) {
            const res = await withTimeout<any>(Promise.resolve(musicSdk.wy.musicDetail.getList([rawMid])), 3000)
            const info = res?.list?.[0]
            if (info) {
                patch = {
                    year: info.year,
                    track: info.track,
                    disc: info.disc,
                }
            }
        } else if (source === 'kg' && songInfo.hash && musicSdk?.kg?.musicInfo?.getMusicInfo) {
            const info = await withTimeout<any>(Promise.resolve(musicSdk.kg.musicInfo.getMusicInfo(songInfo.hash)), 3000)
            if (info) {
                patch = { year: info.year }
            }
        } else if (source === 'kw' && songInfo.albumId) {
            const albumId = String(songInfo.albumId).trim()
            if (albumId) {
                const albumKey = `kw:album:${albumId}`
                let albumData = getCachedEnrich(albumKey)
                if (!albumData) {
                    const controller = new AbortController()
                    const timer = setTimeout(() => controller.abort(), 3000)
                    try {
                        const resp = await fetch(`http://search.kuwo.cn/r.s?stype=albuminfo&albumid=${encodeURIComponent(albumId)}&show_copyright_off=1&vipver=MUSIC_8.0.3.0_BCS75&mobi=1&encoding=utf8`, { signal: controller.signal })
                        const txt = await resp.text()
                        const parsed = JSON.parse(txt.replace(/'/g, '"'))
                        const yearMatch = String(parsed?.pub || '').match(/\b((?:19|20)\d{2})\b/)
                        const trackIndexMap: Record<string, number> = {}
                        if (Array.isArray(parsed?.musiclist)) {
                            parsed.musiclist.forEach((m: any, idx: number) => {
                                if (m?.id) trackIndexMap[String(m.id)] = idx + 1
                            })
                        }
                        albumData = {
                            year: yearMatch ? yearMatch[1] : undefined,
                            language: parsed?.lang || undefined,
                            company: parsed?.company || undefined,
                            trackIndexMap,
                        }
                        setCachedEnrich(albumKey, albumData)
                    } catch { /* ignore */ } finally {
                        clearTimeout(timer)
                    }
                }
                if (albumData) {
                    patch = {
                        year: albumData.year,
                        language: albumData.language,
                        company: albumData.company,
                        track: albumData.trackIndexMap?.[rawMid],
                    }
                }
            }
        }

        if (patch) {
            setCachedEnrich(cacheKey, patch)
            applyPatch(patch)
        }
    } catch { /* 静默忽略，绝不影响下载 */ }
}

const downloadAndCacheImpl = async (songInfo: any, url: string, quality?: string, username?: string, signal?: AbortSignal, isOnlyDownload?: boolean, shouldCacheLyric: boolean = true, shouldEmbedLyric: boolean = true, provenance: DownloadProvenance = {}) => {
    if (isOnlyDownload) {
        await enrichSongMetadataForDownload(songInfo)
    }
    const targetLocation = provenance.location
    const isCustomTarget = !!provenance.customTargetDir
    const dir = provenance.customTargetDir || ensureDir(username, isOnlyDownload, targetLocation)
    const resolveTargetSubPath = (
        q?: string,
        inspection?: { bitrate?: number; sampleRate?: number; bitDepth?: number; extension?: string; audioContainer?: string },
    ) => {
        if (provenance.subPathOverride !== undefined) {
            return normalizeRelativeSubPathOverride(provenance.subPathOverride)
        }
        if (provenance.customTargetDir) return ''
        return getSubPath(songInfo, q, isOnlyDownload, username, undefined, inspection)
    }
    const initialSubPath = resolveTargetSubPath(quality)
    const baseName = getFileName(songInfo, quality, isOnlyDownload, username, undefined, { subPath: initialSubPath })
    // 始终将 tempPath 留在 dir 根目录并使用短随机名，避免失败遗留空子目录与 Windows MAX_PATH 风险
    const tempPath = path.join(dir, `.lx-dl-${crypto.randomBytes(8).toString('hex')}.tmp`)
    const songKey = getProgressKey(normalizeSongId(songInfo) + '_' + (quality || 'unknown'), username)
    const requestedSource = provenance.requestedSource || songInfo.requestedSource || songInfo.source || 'unknown'
    const downloadSource = detectDownloadSource(url, provenance.downloadSource || songInfo.downloadSource || songInfo.source)
    const sourceName = provenance.sourceName || songInfo.sourceName

    const result = checkCache({ ...songInfo, quality, exactQuality: true, includeCustom: false }, username, false, targetLocation)
    if (result.path) protectCachePath(result.path)
    if (result.exists && !result.isCollision) {
        const targetFolder: 'cache' | 'music' = isOnlyDownload ? 'music' : 'cache'
        if (isCustomTarget && result.path) {
            const requestedOrCachedQuality = quality || result.quality || 'unknown'
            const inspection = inspectAudioFile(result.path, requestedOrCachedQuality)
            const actualQuality = inspection.quality || requestedOrCachedQuality
            const sourceExt = path.extname(result.filename || result.path) || '.mp3'
            const ext = inspection.extension || sourceExt
            const targetSubPath = resolveTargetSubPath(actualQuality, inspection)
            const finalBaseName = getFileName(songInfo, actualQuality, isOnlyDownload, username, undefined, { subPath: targetSubPath, inspection })
            const relativeFilename = targetSubPath ? `${targetSubPath}/${finalBaseName}${ext}` : `${finalBaseName}${ext}`
            const finalPath = resolveContainedPath(dir, relativeFilename)
            fs.mkdirSync(path.dirname(finalPath), { recursive: true })
            protectCachePath(finalPath)
            if (!fs.existsSync(finalPath)) {
                fs.copyFileSync(result.path, finalPath)
            }

            let lyricFilename: string | undefined
            const sourceLyricPath = result.path.substring(0, result.path.length - sourceExt.length) + '.lrc'
            const relativeLyricFilename = targetSubPath ? `${targetSubPath}/${finalBaseName}.lrc` : `${finalBaseName}.lrc`
            const targetLyricPath = resolveContainedPath(dir, relativeLyricFilename)
            if (shouldCacheLyric && fs.existsSync(sourceLyricPath)) {
                fs.mkdirSync(path.dirname(targetLyricPath), { recursive: true })
                if (!fs.existsSync(targetLyricPath)) {
                    fs.copyFileSync(sourceLyricPath, targetLyricPath)
                }
                lyricFilename = relativeLyricFilename
            }

            await ensureCachedLyrics(songInfo, actualQuality, username, isOnlyDownload, finalPath, 'music', shouldCacheLyric, shouldEmbedLyric, undefined, false, targetLocation, true)
            if (!lyricFilename && shouldCacheLyric && fs.existsSync(targetLyricPath)) {
                lyricFilename = relativeLyricFilename
            }

            try {
                provenance.onComplete?.({
                    filename: relativeFilename,
                    subPath: targetSubPath,
                    lyricFilename,
                    fullPath: finalPath,
                })
            } catch (e) {
                console.warn('[fileCache] download onComplete callback error:', e)
            }
            cacheProgress.set(songKey, { progress: 100, status: 'exists' })
            expireProgress(songKey)
            return Promise.resolve()
        }
        if (result.folder === targetFolder && result.path) {
            alignOrphanLyric(username, normalizeSongId(songInfo), quality || result.quality, targetFolder, targetLocation)
            await ensureCachedLyrics(songInfo, quality || result.quality, username, isOnlyDownload, result.path, targetFolder, shouldCacheLyric, shouldEmbedLyric, undefined, false, targetLocation, false)
            console.log(`[文件缓存] 歌曲已存在于 ${targetFolder}，跳过下载: ${result.filename}`)
            const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
            const existingItem = result.filename ? getIndexItemByFilename(result.filename, normalizedUsername, targetLocation) : undefined
            try {
                provenance.onComplete?.({
                    filename: result.filename || path.basename(result.path),
                    subPath: existingItem?.subPath || '',
                    lyricFilename: existingItem?.lyricFilename,
                    fullPath: result.path,
                })
            } catch (e) {
                console.warn('[fileCache] download onComplete callback error:', e)
            }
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
            const targetSubPath = resolveTargetSubPath(actualQuality, inspection)
            const finalBaseName = getFileName(songInfo, actualQuality, isOnlyDownload, username, undefined, { subPath: targetSubPath, inspection })
            const relativeFilename = targetSubPath ? `${targetSubPath}/${finalBaseName}${ext}` : `${finalBaseName}${ext}`
            const finalPath = resolveContainedPath(dir, relativeFilename)
            fs.mkdirSync(path.dirname(finalPath), { recursive: true })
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
                if (sourceCover?.data?.length && writeCoverCache(relativeFilename, normalizedUsername, sourceCover.data, sourceCover.mime, stat)) {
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
                const relativeLyricFilename = targetSubPath ? `${targetSubPath}/${finalBaseName}.lrc` : `${finalBaseName}.lrc`
                const targetLyricPath = resolveContainedPath(dir, relativeLyricFilename)
                fs.mkdirSync(path.dirname(targetLyricPath), { recursive: true })
                fs.copyFileSync(sourceLyricPath, targetLyricPath)
                lyricFilename = relativeLyricFilename
            }

            indexManager.update(normalizedUsername, {
                id, songmid: id, name: metadata.name, singer: metadata.singer,
                album: metadata.album, albumId: metadata.albumId, img: metadata.img,
                albumArtist: inspection.albumArtist || songInfo.albumArtist || songInfo.meta?.albumArtist,
                year: inspection.year ?? songInfo.year ?? songInfo.meta?.year,
                genre: inspection.genre || songInfo.genre || songInfo.meta?.genre,
                language: songInfo.language || songInfo.meta?.language,
                company: songInfo.company || songInfo.meta?.company,
                track: inspection.track ?? songInfo.track ?? songInfo.trackNumber ?? songInfo.meta?.track,
                disc: inspection.disc ?? songInfo.disc ?? songInfo.discNumber ?? songInfo.meta?.disc,
                interval: metadata.interval, source: metadata.source, requestedSource,
                downloadSource: actualDownloadSource, sourceName: actualSourceName,
                quality: actualQuality, filename: relativeFilename,
                subPath: targetSubPath,
                ...(provenance.subPathOverride !== undefined ? { manualSubPath: true } : {}),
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
            }, 'music', targetLocation)

            await ensureCachedLyrics(songInfo, actualQuality, username, true, finalPath, 'music', shouldCacheLyric, shouldEmbedLyric, undefined, false, targetLocation, false)
            alignOrphanLyric(username, id, actualQuality, 'music', targetLocation)

            const promotedItem = indexManager.get(normalizedUsername, id, 'music', actualQuality, false, targetLocation)
            const finalLyricFilename = promotedItem?.lyricFilename || lyricFilename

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

            try {
                provenance.onComplete?.({
                    filename: relativeFilename,
                    subPath: targetSubPath,
                    lyricFilename: finalLyricFilename,
                    fullPath: finalPath,
                })
            } catch (e) {
                console.warn('[fileCache] download onComplete callback error:', e)
            }

            console.log(`[文件缓存] 已复制缓存歌曲至下载目录: ${relativeFilename}`)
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
      const restoreBaseName = initialSubPath ? `${initialSubPath}/${baseName}` : baseName
      protectCachePath(path.join(dir, restoreBaseName + '.mp3'))
      const restored = restoreResolver ? await restoreResolver(restoreUser, targetFolder, dir, restoreBaseName, quality || 'unknown', signal) : null
      if (restored) {
        const restoredItem = indexManager.get(restoreUser, normalizeSongId(songInfo), targetFolder, quality, false)
          || indexManager.getAll(restoreUser, targetFolder).find(i => i.filename.replace(/\.[^/.]+$/, '') === restoreBaseName)
        let restoredFilename = restored.filename || restoredItem?.filename || ''
        if (!restoredFilename) {
          for (const candidateExt of ['.flac', '.mp3', '.m4a', '.ogg', '.wav', '.ape', '.aac', '.opus']) {
            const candidateRel = `${restoreBaseName}${candidateExt}`
            const candidatePath = resolveCacheRelativePath(dir, candidateRel)
            if (candidatePath && fs.existsSync(candidatePath)) {
              restoredFilename = candidateRel
              break
            }
          }
        }
        const restoredFullPath = restored.fullPath
          || (restoredFilename ? (resolveCacheRelativePath(dir, restoredFilename) || path.join(dir, restoredFilename)) : path.join(dir, restoreBaseName))
        const restoredSubPath = restoredItem?.subPath ?? initialSubPath
        const restoredLyricFilename = restored.lyricFilename || restoredItem?.lyricFilename
        try {
          provenance.onComplete?.({
            filename: restoredFilename || restoreBaseName,
            subPath: restoredSubPath,
            lyricFilename: restoredLyricFilename,
            fullPath: restoredFullPath,
          })
        } catch (e) {
          console.warn('[fileCache] download onComplete callback error:', e)
        }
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

                const targetSubPath = resolveTargetSubPath(actualQuality, inspection)
                const finalBaseName = getFileName(songInfo, actualQuality, isOnlyDownload, username, undefined, { subPath: targetSubPath, inspection })
                const relativeFilename = targetSubPath ? `${targetSubPath}/${finalBaseName}${ext}` : `${finalBaseName}${ext}`
                const finalPath = resolveContainedPath(dir, relativeFilename)
                fs.mkdirSync(path.dirname(finalPath), { recursive: true })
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
                            albumArtist: inspection.albumArtist || songInfo.albumArtist || songInfo.meta?.albumArtist,
                            year: inspection.year ?? songInfo.year ?? songInfo.meta?.year,
                            genre: inspection.genre || songInfo.genre || songInfo.meta?.genre,
                            language: songInfo.language || songInfo.meta?.language,
                            company: songInfo.company || songInfo.meta?.company,
                            track: inspection.track ?? songInfo.track ?? songInfo.trackNumber ?? songInfo.meta?.track,
                            disc: inspection.disc ?? songInfo.disc ?? songInfo.discNumber ?? songInfo.meta?.disc,
                            interval: metadata.interval, source: metadata.source, requestedSource,
                            downloadSource, sourceName,
                            quality: actualQuality, filename: relativeFilename,
                            subPath: targetSubPath,
                            ...(provenance.subPathOverride !== undefined ? { manualSubPath: true } : {}),
                            folder: folderType, mtime: Date.now(), size: received,
                            ext: ext.replace('.', ''), hasCover: false, hasLyric: false,
                            audioContainer: inspection.audioContainer,
                            bitrate: inspection.bitrate,
                            sampleRate: inspection.sampleRate,
                            bitDepth: inspection.bitDepth,
                            nativeIds: extractNativeIds(songInfo)
                        }, folderType, targetLocation)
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
                        const tagYear = Number.parseInt(String(songInfo.year ?? inspection.year ?? '').match(/\b((?:19|20)\d{2})\b/)?.[1] || '', 10)
                        if (Number.isFinite(tagYear) && tagYear >= 1900 && tagYear <= 2999 && !tagger.year) {
                            tagger.year = tagYear
                        }
                        const tagTrack = Number.parseInt(String(songInfo.track ?? songInfo.trackNumber ?? inspection.track ?? ''), 10)
                        if (Number.isFinite(tagTrack) && tagTrack > 0 && !tagger.trackNumber) {
                            tagger.trackNumber = tagTrack
                        }
                        const tagDisc = Number.parseInt(String(songInfo.disc ?? songInfo.discNumber ?? inspection.disc ?? ''), 10)
                        if (Number.isFinite(tagDisc) && tagDisc > 0 && !tagger.discNumber) {
                            tagger.discNumber = tagDisc
                        }
                        const tagGenre = String(songInfo.genre || inspection.genre || '').trim()
                        if (tagGenre && !tagger.genre) tagger.genre = tagGenre
                        const tagAlbumArtist = String(songInfo.albumArtist || inspection.albumArtist || '').trim()
                        if (tagAlbumArtist && !tagger.albumArtist) tagger.albumArtist = tagAlbumArtist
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
                        finalHasCover = writeCoverCache(relativeFilename, normalizedUsername, imageBuffer, imageMime, taggedStats)
                    }
                    const embedLyricError = shouldEmbedLyric
                        ? (!metadataWritable
                            ? getMetadataUnsupportedMessage(inspection.audioContainer)
                            : (attemptedEmbedLyric && !hasEmbedLyric
                                ? '歌词标签写入后校验失败，已保留外置歌词文件'
                                : undefined))
                        : undefined
                    const taggedItem = isCustomTarget ? undefined : indexManager.get(normalizedUsername, id, folderType, actualQuality, false, targetLocation)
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
                        indexManager.save(normalizedUsername, folderType, targetLocation)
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
                        targetLocation,
                        isCustomTarget,
                    )
                    if (!isCustomTarget) {
                        alignOrphanLyric(username, id, actualQuality, folderType, targetLocation)
                    }

                    const completedItem = !provenance.customTargetDir
                        ? indexManager.get(normalizedUsername, id, folderType, actualQuality, false, targetLocation)
                        : undefined
                    try {
                        provenance.onComplete?.({
                            filename: relativeFilename,
                            subPath: targetSubPath,
                            lyricFilename: completedItem?.lyricFilename,
                            fullPath: finalPath,
                        })
                    } catch (e) {
                        console.warn('[fileCache] download onComplete callback error:', e)
                    }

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
    const releaseBackup = beginCloudBackup()
    try {
    const normalizedUsername = normalizeCacheUsername(username)
    const root = getCacheDir(normalizedUsername, true)
    const currentItem = indexManager.getAll(normalizedUsername, 'music').find(item => item.filename === originalItem.filename)
    if (!currentItem || currentItem.id !== originalItem.id || currentItem.quality !== originalItem.quality) {
        throw new Error('原文件已发生变化或已不存在')
    }
    if (quality === currentItem.quality) throw new Error('实际音质与原音质相同，无需替换')

    const oldAudioPath = resolveMusicPath(root, currentItem.filename)
    if (!fs.existsSync(oldAudioPath)) throw new Error('原文件已不存在')
    const oldAudioStats = fs.statSync(oldAudioPath)
    const oldAudioSize = oldAudioStats.size

    const stageUsername = remasterStaging.create(
        normalizedUsername,
        getUserNamingPattern(normalizedUsername),
        getUserCustomNamingTemplate(normalizedUsername),
        getUserDownloadDirTemplate(normalizedUsername),
    )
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
            manualSubPath: currentItem.manualSubPath,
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

        // 清理旧文件名对应的外置封面缓存
        const removeLegacy = currentItem.filename !== targetFilename && !hasFilenameInAnyCacheDir(currentItem.filename, normalizedUsername)
        removeCoverCacheFiles(currentItem.filename, normalizedUsername, oldAudioStats, removeLegacy)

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

        const replacedItems: FileMutationItem[] = [{
            oldFilename: currentItem.filename,
            newFilename: targetFilename,
            oldLocalPath: oldAudioPath,
            newLocalPath: targetAudioPath,
            oldSubPath: currentItem.subPath || '',
            newSubPath: targetSubPath,
            contentChanged: true,
        }]
        if (finalLyricFilename && targetLyricPath) {
            replacedItems.push({
                oldFilename: currentItem.lyricFilename,
                newFilename: finalLyricFilename,
                oldLocalPath: oldLyricPath || undefined,
                newLocalPath: targetLyricPath,
                oldSubPath: currentItem.subPath || '',
                newSubPath: targetSubPath,
                contentChanged: true,
                isLyric: true,
            })
        }
        emitFileMutation({
            kind: 'replaced',
            username: normalizedUsername,
            folder: 'music',
            dir: root,
            source: 'replaceDownloadedMusicItem',
            items: replacedItems,
        })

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
    } finally {
        releaseBackup()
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
export const getIndexItemByFilename = (filename: string, username: string, onlyLocation?: string) => {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const locations = onlyLocation ? [onlyLocation] : getCacheLocations(normalizedUsername)
    for (const loc of locations) {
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
    const releaseBackup = beginCloudBackup()
    try {
    const roots: Array<'cache' | 'music'> = ['cache', 'music']
    let deletedCount = 0
    let freedSize = 0
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'

    const clearRecursive = (currentDir: string, rootDir: string, deletedItems: FileMutationItem[]) => {
        for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
            if (currentDir === rootDir && entry.name === READ_THROUGH_STAGING_DIR) continue
            const fp = path.join(currentDir, entry.name)
            if (entry.isDirectory()) {
                clearRecursive(fp, rootDir, deletedItems)
                try {
                    if (fs.readdirSync(fp).length === 0) fs.rmdirSync(fp)
                } catch { }
            } else if (entry.isFile()) {
                if (currentDir === rootDir && (entry.name === 'cache_index.json' || entry.name === 'music_index.json')) continue
                try {
                    const stats = fs.statSync(fp)
                    fs.unlinkSync(fp)
                    ;(globalThis as any).lx?.softDeleteLocalFileByPath?.(fp)
                    const rel = path.relative(rootDir, fp).replace(/\\/g, '/')
                    const sub = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : ''
                    deletedItems.push({
                        oldFilename: rel,
                        oldLocalPath: fp,
                        oldSubPath: sub,
                        isLyric: entry.name.toLowerCase().endsWith('.lrc'),
                    })
                    deletedCount++
                    freedSize += stats.size
                } catch { }
            }
        }
    }

    for (const folder of roots) {
        const dir = getCacheDir(normalizedUsername, folder === 'music')
        if (!fs.existsSync(dir)) continue
        const deletedItems: FileMutationItem[] = []
        try {
            clearRecursive(dir, dir, deletedItems)
        } catch { }
        indexManager.load(normalizedUsername, folder).clear()
        indexManager.save(normalizedUsername, folder)
        if (deletedItems.length > 0) {
            emitFileMutation({
                kind: 'deleted',
                username: normalizedUsername,
                folder,
                dir,
                source: 'clearAllCache',
                items: deletedItems,
            })
        }
    }

    // 清理该用户的外置封面缓存，防止 cover_cache 残留泄漏
    try {
        const coverCacheDir = getCoverCacheDir(normalizedUsername)
        if (fs.existsSync(coverCacheDir)) {
            for (const entry of fs.readdirSync(coverCacheDir, { withFileTypes: true })) {
                if (entry.isFile() && (entry.name.endsWith('.bin') || entry.name.endsWith('.mime'))) {
                    try { fs.unlinkSync(path.join(coverCacheDir, entry.name)) } catch { }
                }
            }
        }
    } catch { }

    return { deletedCount, freedSize }
    } finally {
        releaseBackup()
    }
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

    const clearLyricsRecursive = (currentDir: string, rootDir: string) => {
        for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
            if (currentDir === rootDir && entry.name === READ_THROUGH_STAGING_DIR) continue
            const fp = path.join(currentDir, entry.name)
            if (entry.isDirectory()) {
                clearLyricsRecursive(fp, rootDir)
                try {
                    if (fs.readdirSync(fp).length === 0) fs.rmdirSync(fp)
                } catch { }
            } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.lrc')) {
                try {
                    const stats = fs.statSync(fp)
                    fs.unlinkSync(fp)
                    cleanEmptyParentDirs(fp, rootDir)
                    deletedCount++
                    freedSize += stats.size
                } catch { }
            }
        }
    }

    for (const folder of roots) {
        const dir = getCacheDir(normalizedUsername, folder === 'music')
        if (!fs.existsSync(dir)) continue
        try {
            clearLyricsRecursive(dir, dir)
        } catch { }
        const items = indexManager.getAll(normalizedUsername, folder)
        items.forEach(item => { if (item.hasLyric || item.lyricFilename) { item.hasLyric = false; item.lyricFilename = undefined } })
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
                    if (typeof hasFilenameInAnyCacheDir === 'function' && typeof removeCoverCacheFiles === 'function' && !hasFilenameInAnyCacheDir(item.filename, username)) {
                        if (item.coverCheckedSize !== undefined && item.coverCheckedMtime !== undefined) {
                            removeCoverCacheFiles(item.filename, username, { size: item.coverCheckedSize, mtimeMs: item.coverCheckedMtime } as Stats, true)
                        }
                        if (item.size !== undefined && item.mtime !== undefined) {
                            removeCoverCacheFiles(item.filename, username, { size: item.size, mtimeMs: item.mtime } as Stats, true)
                        } else {
                            removeCoverCacheFiles(item.filename, username, undefined, true)
                        }
                    }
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
    const releaseBackup = beginCloudBackup()
    try {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    let successCount = 0
    let failCount = 0

    const cacheIndex = indexManager.load(normalizedUsername, 'cache')
    const musicIndex = indexManager.load(normalizedUsername, 'music')

    const cacheDir = getCacheDir(normalizedUsername, false)
    const musicDir = getCacheDir(normalizedUsername, true)

    const cacheToMusicItems: FileMutationItem[] = []
    const musicToCacheItems: FileMutationItem[] = []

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
        const sourceDir = sourceFolder === 'music' ? musicDir : cacheDir
        const targetDir = targetFolder === 'music' ? musicDir : cacheDir
        const oldSubPath = (
            item.subPath ||
            (filename.includes('/') ? filename.slice(0, filename.lastIndexOf('/')) : '')
        ).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')

        const sourcePath = resolveContainedPath(sourceDir, filename)
        const origBase = path.basename(filename)
        const audioExt = path.extname(origBase)
        const origStem = audioExt ? origBase.slice(0, -audioExt.length) : origBase

        let targetSubPath = ''
        let targetFilename = origBase
        let targetPath = resolveContainedPath(targetDir, targetFilename)

        if (sourceFolder === 'music' && targetFolder === 'cache') {
            // music -> cache：扁平化移入 cache 根目录，重名时自动追加 (id) 防冲突
            targetSubPath = ''
            if (fs.existsSync(targetPath)) {
                const safeId = sanitizePathSegment(item.id || item.songmid || 'copy', 48) || 'copy'
                targetFilename = `${origStem} (${safeId})${audioExt}`
                targetPath = resolveContainedPath(targetDir, targetFilename)
                let counter = 2
                while (fs.existsSync(targetPath) && counter <= 99) {
                    targetFilename = `${origStem} (${safeId}_${counter})${audioExt}`
                    targetPath = resolveContainedPath(targetDir, targetFilename)
                    counter++
                }
            }
        } else {
            // cache -> music：自动套用用户的 downloadDirTemplate 与最新文件命名模板（含按平台覆盖）
            const songInfo = {
                id: item.id,
                songmid: item.songmid || item.id,
                name: item.name,
                singer: item.singer,
                source: item.source,
                sourceName: item.sourceName,
                quality: item.quality,
                albumName: item.album,
                albumId: item.albumId,
                albumArtist: item.albumArtist,
                year: item.year,
                genre: item.genre,
                language: item.language,
                company: item.company,
                track: item.track,
                disc: item.disc,
                img: item.img,
                interval: item.interval,
                bitrate: item.bitrate,
                sampleRate: item.sampleRate,
                bitDepth: item.bitDepth,
                ext: item.ext,
            }
            const itemInspection = {
                bitrate: item.bitrate,
                sampleRate: item.sampleRate,
                bitDepth: item.bitDepth,
                extension: item.ext,
                audioContainer: item.audioContainer,
            }
            targetSubPath = getSubPath(songInfo, item.quality, true, normalizedUsername, undefined, itemInspection)
            const targetBaseName = getFileName(songInfo, item.quality, true, normalizedUsername, undefined, {
                subPath: targetSubPath,
                inspection: itemInspection,
            }) || origStem
            targetFilename = targetSubPath ? `${targetSubPath}/${targetBaseName}${audioExt}` : `${targetBaseName}${audioExt}`
            targetPath = resolveContainedPath(targetDir, targetFilename)
            if (fs.existsSync(targetPath)) {
                const safeId = sanitizePathSegment(item.id || item.songmid || 'copy', 48) || 'copy'
                let candidateStem = `${targetBaseName} (${safeId})`
                targetFilename = targetSubPath ? `${targetSubPath}/${candidateStem}${audioExt}` : `${candidateStem}${audioExt}`
                targetPath = resolveContainedPath(targetDir, targetFilename)
                let counter = 2
                while (fs.existsSync(targetPath) && counter <= 99) {
                    candidateStem = `${targetBaseName} (${safeId}_${counter})`
                    targetFilename = targetSubPath ? `${targetSubPath}/${candidateStem}${audioExt}` : `${candidateStem}${audioExt}`
                    targetPath = resolveContainedPath(targetDir, targetFilename)
                    counter++
                }
            }
        }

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
                    console.log(`[文件缓存] 移动冲突: ${targetFilename} 已存在于 ${targetFolder}，跳过`)
                    failCount++
                    continue
                }

                const oldStats = fs.statSync(sourcePath)

                // Move audio file
                try {
                    safeRenameSync(sourcePath, targetPath)
                    console.log(`[文件缓存][调试] 音频文件已移动`, { filename, targetFilename, sourcePath, targetPath })
                } catch (moveErr) {
                    const errMsg = moveErr instanceof Error ? moveErr.stack : String(moveErr)
                    console.error(`[文件缓存][错误] 移动音频文件失败 (${filename}):`, errMsg)
                    failCount++
                    continue
                }

                // 迁移封面缓存
                try {
                    migrateCoverCacheOnRename(filename, targetFilename, normalizedUsername, oldStats, fs.statSync(targetPath))
                } catch { }

                // 同步移动关联或同名孤儿 .lrc
                const targetBaseNoExt = targetFilename.slice(0, targetFilename.length - audioExt.length)
                const targetLrcFilename = `${targetBaseNoExt}.lrc`
                const targetLrcPath = resolveContainedPath(targetDir, targetLrcFilename)

                let sourceLrcFilename: string | null = null
                let sourceLrcPath: string | null = null
                if (item.lyricFilename) {
                    const candidate = resolveContainedPath(sourceDir, item.lyricFilename)
                    if (fs.existsSync(candidate)) {
                        sourceLrcFilename = item.lyricFilename
                        sourceLrcPath = candidate
                    }
                }
                if (!sourceLrcPath) {
                    const siblingLrcFilename = `${filename.slice(0, filename.length - audioExt.length)}.lrc`
                    const siblingLrcPath = resolveContainedPath(sourceDir, siblingLrcFilename)
                    if (fs.existsSync(siblingLrcPath)) {
                        sourceLrcFilename = siblingLrcFilename
                        sourceLrcPath = siblingLrcPath
                    }
                }

                let movedLyricItem: FileMutationItem | null = null
                if (sourceLrcPath && sourceLrcFilename) {
                    const targetLrcDir = path.dirname(targetLrcPath)
                    if (!fs.existsSync(targetLrcDir)) fs.mkdirSync(targetLrcDir, { recursive: true })
                    if (fs.existsSync(targetLrcPath)) {
                        try { fs.unlinkSync(targetLrcPath) } catch { }
                    }
                    try {
                        safeRenameSync(sourceLrcPath, targetLrcPath)
                        item.lyricFilename = targetLrcFilename
                        item.hasLyric = true
                        cleanEmptyParentDirs(sourceLrcPath, sourceDir)
                        movedLyricItem = {
                            oldFilename: sourceLrcFilename,
                            newFilename: targetLrcFilename,
                            oldLocalPath: sourceLrcPath,
                            newLocalPath: targetLrcPath,
                            oldSubPath,
                            newSubPath: targetSubPath,
                            isLyric: true,
                        }
                        console.log(`[文件缓存][调试] 歌词文件已移动`, { filename, sourceLrcPath, targetLrcPath })
                    } catch (lrErr) {
                        const errMsg = lrErr instanceof Error ? lrErr.stack : String(lrErr)
                        console.error(`[文件缓存][错误] 移动歌词文件失败 (${filename}):`, errMsg)
                    }
                } else if (item.lyricFilename) {
                    item.lyricFilename = undefined
                    item.hasLyric = false
                }

                // Update Index
                const removed = indexManager.removeByFilename(normalizedUsername, filename, sourceFolder)
                console.log(`[文件缓存][调试] 索引移除结果`, { filename, removed })
                item.filename = targetFilename
                item.folder = targetFolder
                item.subPath = targetSubPath
                if (targetFolder === 'cache') {
                    item.manualSubPath = false
                }
                indexManager.update(normalizedUsername, item, targetFolder)

                // 清理源位置可能变空的歌单/分类目录
                cleanEmptyParentDirs(sourcePath, sourceDir)

                const bucket = targetFolder === 'music' ? cacheToMusicItems : musicToCacheItems
                bucket.push({
                    oldFilename: filename,
                    newFilename: targetFilename,
                    oldLocalPath: sourcePath,
                    newLocalPath: targetPath,
                    oldSubPath,
                    newSubPath: targetSubPath,
                })
                if (movedLyricItem) bucket.push(movedLyricItem)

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

    if (cacheToMusicItems.length > 0) {
        emitFileMutation({
            kind: 'moved',
            username: normalizedUsername,
            folder: 'cache',
            dir: cacheDir,
            targetFolder: 'music',
            targetDir: musicDir,
            source: 'switchFolder',
            items: cacheToMusicItems,
        })
    }
    if (musicToCacheItems.length > 0) {
        emitFileMutation({
            kind: 'moved',
            username: normalizedUsername,
            folder: 'music',
            dir: musicDir,
            targetFolder: 'cache',
            targetDir: cacheDir,
            source: 'switchFolder',
            items: musicToCacheItems,
        })
    }

    return { successCount, failCount }
    } finally {
        releaseBackup()
    }
}

export const switchBaseLocation = async (filenames: string[], username: string | undefined) => {
    const releaseBackup = beginCloudBackup()
    try {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    let successCount = 0
    let failCount = 0
    const sourceLoc = getUserCacheLocation(normalizedUsername)
    const targetLoc = sourceLoc === CACHE_ROOTS.DATA ? CACHE_ROOTS.ROOT : CACHE_ROOTS.DATA

    const folders: Array<'cache' | 'music'> = ['cache', 'music']
    const movedByFolder: Record<'cache' | 'music', FileMutationItem[]> = { cache: [], music: [] }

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
                const itemSubPath = item.subPath || ''
                movedByFolder[sourceFolder].push({
                    oldFilename: filename,
                    newFilename: filename,
                    oldLocalPath: sourcePath,
                    newLocalPath: targetPath,
                    oldSubPath: itemSubPath,
                    newSubPath: itemSubPath,
                })

                // Move lyrics
                if (item.lyricFilename) {
                    const sourceLrcPath = path.join(sourceDir, item.lyricFilename)
                    const targetLrcPath = path.join(targetDir, item.lyricFilename)
                    const targetLrcDir = path.dirname(targetLrcPath)
                    if (fs.existsSync(sourceLrcPath)) {
                        if (!fs.existsSync(targetLrcDir)) fs.mkdirSync(targetLrcDir, { recursive: true })
                        if (fs.existsSync(targetLrcPath)) fs.unlinkSync(targetLrcPath)
                        safeRenameSync(sourceLrcPath, targetLrcPath)
                        movedByFolder[sourceFolder].push({
                            oldFilename: item.lyricFilename,
                            newFilename: item.lyricFilename,
                            oldLocalPath: sourceLrcPath,
                            newLocalPath: targetLrcPath,
                            oldSubPath: itemSubPath,
                            newSubPath: itemSubPath,
                            isLyric: true,
                        })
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

    for (const folder of folders) {
        if (movedByFolder[folder].length > 0) {
            emitFileMutation({
                kind: 'location_switched',
                username: normalizedUsername,
                folder,
                dir: getLocalDir(folder, sourceLoc),
                targetFolder: folder,
                targetDir: getLocalDir(folder, targetLoc),
                source: 'switchBaseLocation',
                items: movedByFolder[folder],
            })
        }
    }

    return { successCount, failCount, targetLoc }
    } finally {
        releaseBackup()
    }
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
    const normalizedSub = String(subPath || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!normalizedSub) throw new Error('Invalid subdirectory path')
    const target = resolveContainedPath(root, normalizedSub)
    if (target === path.resolve(root)) throw new Error('Invalid subdirectory path')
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
    const releaseBackup = beginCloudBackup()
    try {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const folder = 'music' // Categorization is primarily for music folder
    const root = getCacheDir(normalizedUsername, true)
    const normalizedTargetSub = String(targetSubPath || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const targetDir = normalizedTargetSub ? resolveContainedPath(root, normalizedTargetSub) : path.resolve(root)

    if (normalizedTargetSub && !fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true })
    }

    const allItems = indexManager.getAll(normalizedUsername, folder)
    let successCount = 0
    let failCount = 0
    const mutationItems: FileMutationItem[] = []

    for (const filename of filenames) {
        const item = allItems.find(i => i.filename === filename)
        if (!item) {
            console.warn(`[文件缓存] 分类归档: 未在索引中找到歌曲 ${filename}`)
            failCount++;
            continue
        }

        const oldSubPath = (
            item.subPath ||
            (filename.includes('/') ? filename.slice(0, filename.lastIndexOf('/')) : '')
        ).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
        const oldPath = resolveContainedPath(root, filename)
        const newFilename = normalizedTargetSub ? path.join(normalizedTargetSub, path.basename(filename)).replace(/\\/g, '/') : path.basename(filename)
        const newPath = resolveContainedPath(root, newFilename)

        if (oldPath === newPath) {
            item.subPath = normalizedTargetSub
            item.manualSubPath = true
            successCount++
            continue
        }

        try {
            // Physically move file
            if (fs.existsSync(oldPath)) {
                if (fs.existsSync(newPath)) {
                    console.warn(`[文件缓存] 分类归档冲突: 目标文件已存在，已跳过 (${newFilename})`)
                    failCount++
                    continue
                }
                const oldStats = fs.statSync(oldPath)
                safeRenameSync(oldPath, newPath)
                migrateCoverCacheOnRename(filename, newFilename, normalizedUsername, oldStats, fs.statSync(newPath))

                // Move lyrics if exist (check indexed lyricFilename first, then sibling .lrc)
                const ext = path.extname(filename)
                const newLrcExt = item.lyricFilename ? (path.extname(item.lyricFilename) || '.lrc') : '.lrc'
                const newLrcFilename = newFilename.substring(0, newFilename.length - ext.length) + newLrcExt
                const newLrcPath = resolveContainedPath(root, newLrcFilename)

                let srcLrcFilename: string | null = null
                let srcLrcPath: string | null = null
                if (item.lyricFilename) {
                    const candidate = resolveContainedPath(root, item.lyricFilename)
                    if (fs.existsSync(candidate)) {
                        srcLrcFilename = item.lyricFilename
                        srcLrcPath = candidate
                    }
                }
                if (!srcLrcPath) {
                    const siblingLrcFilename = filename.substring(0, filename.length - ext.length) + '.lrc'
                    const siblingLrcPath = resolveContainedPath(root, siblingLrcFilename)
                    if (fs.existsSync(siblingLrcPath)) {
                        srcLrcFilename = siblingLrcFilename
                        srcLrcPath = siblingLrcPath
                    }
                }

                let lyricMoved = false
                if (srcLrcPath && srcLrcFilename && srcLrcPath !== newLrcPath && !fs.existsSync(newLrcPath)) {
                    safeRenameSync(srcLrcPath, newLrcPath)
                    cleanEmptyParentDirs(srcLrcPath, root)
                    lyricMoved = true
                }

                // Update index
                item.filename = newFilename
                item.subPath = normalizedTargetSub
                item.manualSubPath = true
                if (lyricMoved) {
                    item.lyricFilename = newLrcFilename
                    item.hasLyric = true
                } else if (item.lyricFilename && !srcLrcPath) {
                    item.lyricFilename = undefined
                    item.hasLyric = false
                }

                // 清理原分类目录如果已变空
                cleanEmptyParentDirs(oldPath, root)

                mutationItems.push({
                    oldFilename: filename,
                    newFilename,
                    oldLocalPath: oldPath,
                    newLocalPath: newPath,
                    oldSubPath,
                    newSubPath: normalizedTargetSub,
                })
                if (lyricMoved && srcLrcFilename && srcLrcPath) {
                    mutationItems.push({
                        oldFilename: srcLrcFilename,
                        newFilename: newLrcFilename,
                        oldLocalPath: srcLrcPath,
                        newLocalPath: newLrcPath,
                        oldSubPath,
                        newSubPath: normalizedTargetSub,
                        isLyric: true,
                    })
                }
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
    if (mutationItems.length > 0) {
        emitFileMutation({
            kind: 'moved',
            username: normalizedUsername,
            folder,
            dir: root,
            source: 'categorizeFiles',
            items: mutationItems,
        })
    }
    return { successCount, failCount }
    } finally {
        releaseBackup()
    }
}

/**
 * [New] Rename a subdirectory and update index entries
 */
export const renameSubDirectory = (username: string | undefined, folder: 'cache' | 'music', oldSubPath: string, newSubPath: string) => {
    if (isCloudRestoreRunning()) return { success: false, message: '恢复维护中，暂不允许修改本地文件' }
    const releaseBackup = beginCloudBackup()
    try {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const root = getCacheDir(normalizedUsername, folder === 'music')
    const normalizedOldSub = String(oldSubPath || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const normalizedNewSub = String(newSubPath || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!normalizedOldSub || !normalizedNewSub) return { success: false, message: '分类目录路径无效' }

    const oldDir = resolveContainedPath(root, normalizedOldSub)
    const newDir = resolveContainedPath(root, normalizedNewSub)
    if (oldDir === path.resolve(root) || newDir === path.resolve(root)) {
        return { success: false, message: '分类目录路径无效' }
    }

    if (!fs.existsSync(oldDir)) return { success: false, message: '原分类目录不存在' }
    if (fs.existsSync(newDir)) return { success: false, message: '目标分类目录名称已存在' }

    const allItems = indexManager.getAll(normalizedUsername, folder)
    const oldStatsMap = new Map<string, Stats>()
    for (const item of allItems) {
        if (item.subPath === normalizedOldSub || item.subPath?.startsWith(normalizedOldSub + '/')) {
            if (item.filename) {
                try {
                    const p = resolveContainedPath(root, item.filename)
                    if (fs.existsSync(p)) oldStatsMap.set(item.filename, fs.statSync(p))
                } catch { }
            }
        }
    }

    try {
        const newParent = path.dirname(newDir)
        if (!fs.existsSync(newParent)) fs.mkdirSync(newParent, { recursive: true })
        safeRenameSync(oldDir, newDir)
        cleanEmptyParentDirs(oldDir, root)
    } catch (e: any) {
        console.error('[文件缓存] 重命名目录失败:', e)
        return { success: false, message: e?.message || '重命名目录失败' }
    }

    // Update indexes & migrate cover caches
    let updatedCount = 0
    const mutationItems: FileMutationItem[] = []
    for (const item of allItems) {
        if (item.subPath === normalizedOldSub || item.subPath?.startsWith(normalizedOldSub + '/')) {
            const oldItemSubPath = item.subPath
            const relSub = item.subPath === normalizedOldSub ? '' : item.subPath.slice(normalizedOldSub.length + 1)
            const updatedSub = relSub ? `${normalizedNewSub}/${relSub}` : normalizedNewSub
            const oldFilename = item.filename
            item.subPath = updatedSub

            if (item.filename) {
                const baseName = path.basename(item.filename)
                const newFilename = `${updatedSub}/${baseName}`
                item.filename = newFilename
                try {
                    const oldFilePath = resolveContainedPath(root, oldFilename)
                    const newFilePath = resolveContainedPath(root, newFilename)
                    const newStats = fs.existsSync(newFilePath) ? fs.statSync(newFilePath) : undefined
                    migrateCoverCacheOnRename(oldFilename, newFilename, normalizedUsername, oldStatsMap.get(oldFilename), newStats)
                    mutationItems.push({
                        oldFilename,
                        newFilename,
                        oldLocalPath: oldFilePath,
                        newLocalPath: newFilePath,
                        oldSubPath: oldItemSubPath,
                        newSubPath: updatedSub,
                    })
                } catch { }
            }
            if (item.lyricFilename) {
                const oldLrcFilename = item.lyricFilename
                const baseLrc = path.basename(oldLrcFilename)
                const newLrcFilename = `${updatedSub}/${baseLrc}`
                item.lyricFilename = newLrcFilename
                try {
                    mutationItems.push({
                        oldFilename: oldLrcFilename,
                        newFilename: newLrcFilename,
                        oldLocalPath: resolveContainedPath(root, oldLrcFilename),
                        newLocalPath: resolveContainedPath(root, newLrcFilename),
                        oldSubPath: oldItemSubPath,
                        newSubPath: updatedSub,
                        isLyric: true,
                    })
                } catch { }
            }
            updatedCount++
        }
    }
    indexManager.save(normalizedUsername, folder)
    if (mutationItems.length > 0) {
        emitFileMutation({
            kind: 'moved',
            username: normalizedUsername,
            folder,
            dir: root,
            source: 'renameSubDirectory',
            items: mutationItems,
        })
    }
    return { success: true, updatedCount }
    } finally {
        releaseBackup()
    }
}

/**
 * [New] Delete a subdirectory. If deleteSongs is true, physically remove files and index. If false, move songs to root directory.
 */
export const deleteSubDirectory = (username: string | undefined, folder: 'cache' | 'music', subPath: string, deleteSongs: boolean) => {
    if (isCloudRestoreRunning()) return { success: false, message: '恢复维护中，暂不允许修改本地文件' }
    const releaseBackup = beginCloudBackup()
    try {
    const normalizedUsername = (username && username !== '_open' && username !== 'default') ? username : '_open'
    const root = getCacheDir(normalizedUsername, folder === 'music')
    const normalizedSub = String(subPath || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!normalizedSub) return { success: false, message: '分类目录路径无效' }
    const targetDir = resolveContainedPath(root, normalizedSub)
    if (targetDir === path.resolve(root)) return { success: false, message: '不允许删除根目录' }

    if (!fs.existsSync(targetDir)) return { success: false, message: '分类目录不存在' }

    const allItems = indexManager.getAll(normalizedUsername, folder)
    const affectedItems = allItems.filter(item => item.subPath === normalizedSub || item.subPath?.startsWith(normalizedSub + '/'))

    if (deleteSongs) {
        const deletedStats = new Map<string, Stats | undefined>()
        const deletedItems: FileMutationItem[] = []
        const seenDeletedPaths = new Set<string>()
        for (const item of affectedItems) {
            const oldAudioPath = resolveContainedPath(root, item.filename)
            try {
                deletedStats.set(item.filename, fs.existsSync(oldAudioPath) ? fs.statSync(oldAudioPath) : undefined)
            } catch {
                deletedStats.set(item.filename, undefined)
            }
            seenDeletedPaths.add(item.filename)
            deletedItems.push({
                oldFilename: item.filename,
                oldLocalPath: oldAudioPath,
                oldSubPath: item.subPath || '',
            })
            if (item.lyricFilename) {
                const oldLrcPath = resolveContainedPath(root, item.lyricFilename)
                seenDeletedPaths.add(item.lyricFilename)
                deletedItems.push({
                    oldFilename: item.lyricFilename,
                    oldLocalPath: oldLrcPath,
                    oldSubPath: item.subPath || '',
                    isLyric: true,
                })
            }
        }
        // 记录目录内未索引的孤儿 .lrc 以便同步通知下游删除
        for (const relLrc of collectLyricFiles(targetDir, root)) {
            if (seenDeletedPaths.has(relLrc)) continue
            const oldLrcPath = resolveCacheRelativePath(root, relLrc)
            if (!oldLrcPath) continue
            deletedItems.push({
                oldFilename: relLrc,
                oldLocalPath: oldLrcPath,
                oldSubPath: relLrc.includes('/') ? relLrc.slice(0, relLrc.lastIndexOf('/')) : '',
                isLyric: true,
            })
        }

        // Remove from index
        for (const item of affectedItems) {
            indexManager.removeByFilename(normalizedUsername, item.filename, folder)
        }
        indexManager.save(normalizedUsername, folder)

        // Remove physically
        try {
            fs.rmSync(targetDir, { recursive: true, force: true })
            cleanEmptyParentDirs(targetDir, root)
        } catch (e: any) {
            console.error('[文件缓存] 物理删除分类目录失败:', e)
            return { success: false, message: e?.message || '删除物理目录失败' }
        }

        // 清理已删除音频对应的外置封面缓存
        for (const item of affectedItems) {
            if (!hasFilenameInAnyCacheDir(item.filename, normalizedUsername)) {
                removeCoverCacheFiles(item.filename, normalizedUsername, deletedStats.get(item.filename), true)
            }
        }

        if (deletedItems.length > 0) {
            emitFileMutation({
                kind: 'deleted',
                username: normalizedUsername,
                folder,
                dir: root,
                source: 'deleteSubDirectory',
                items: deletedItems,
            })
        }

        return { success: true, affectedCount: affectedItems.length, action: 'deleted' }
    } else {
        // Move songs and lyrics to root
        let movedCount = 0
        let skippedConflicts = 0
        const movedItems: FileMutationItem[] = []

        for (const item of affectedItems) {
            const oldFilename = item.filename
            const oldSub = item.subPath || ''
            const oldAudioPath = resolveContainedPath(root, oldFilename)
            const newFilename = path.basename(oldFilename)
            const newAudioPath = resolveContainedPath(root, newFilename)

            try {
                if (fs.existsSync(oldAudioPath)) {
                    if (oldAudioPath !== newAudioPath) {
                        if (fs.existsSync(newAudioPath)) {
                            console.warn(`[文件缓存] 移动至根目录冲突: 目标文件已存在，已跳过 (${oldFilename})`)
                            skippedConflicts++
                            continue
                        }
                        const oldStats = fs.statSync(oldAudioPath)
                        safeRenameSync(oldAudioPath, newAudioPath)
                        migrateCoverCacheOnRename(oldFilename, newFilename, normalizedUsername, oldStats, fs.statSync(newAudioPath))
                        movedItems.push({
                            oldFilename,
                            newFilename,
                            oldLocalPath: oldAudioPath,
                            newLocalPath: newAudioPath,
                            oldSubPath: oldSub,
                            newSubPath: '',
                        })
                    }
                }
                if (item.lyricFilename) {
                    const oldLrcFilename = item.lyricFilename
                    const oldLrcPath = resolveContainedPath(root, oldLrcFilename)
                    const newLrcFilename = path.basename(oldLrcFilename)
                    const newLrcPath = resolveContainedPath(root, newLrcFilename)
                    if (fs.existsSync(oldLrcPath) && oldLrcPath !== newLrcPath && !fs.existsSync(newLrcPath)) {
                        safeRenameSync(oldLrcPath, newLrcPath)
                        item.lyricFilename = newLrcFilename
                        item.hasLyric = true
                        movedItems.push({
                            oldFilename: oldLrcFilename,
                            newFilename: newLrcFilename,
                            oldLocalPath: oldLrcPath,
                            newLocalPath: newLrcPath,
                            oldSubPath: oldSub,
                            newSubPath: '',
                            isLyric: true,
                        })
                    } else if (!fs.existsSync(oldLrcPath)) {
                        item.lyricFilename = undefined
                        item.hasLyric = false
                    }
                } else {
                    // 检查同名孤儿 .lrc 并一并移回根目录
                    const audioExt = path.extname(oldFilename)
                    const siblingLrcFilename = oldFilename.slice(0, oldFilename.length - audioExt.length) + '.lrc'
                    const siblingLrcPath = resolveContainedPath(root, siblingLrcFilename)
                    const newLrcFilename = path.basename(siblingLrcFilename)
                    const newLrcPath = resolveContainedPath(root, newLrcFilename)
                    if (fs.existsSync(siblingLrcPath) && siblingLrcPath !== newLrcPath && !fs.existsSync(newLrcPath)) {
                        safeRenameSync(siblingLrcPath, newLrcPath)
                        item.lyricFilename = newLrcFilename
                        item.hasLyric = true
                        movedItems.push({
                            oldFilename: siblingLrcFilename,
                            newFilename: newLrcFilename,
                            oldLocalPath: siblingLrcPath,
                            newLocalPath: newLrcPath,
                            oldSubPath: oldSub,
                            newSubPath: '',
                            isLyric: true,
                        })
                    }
                }

                item.filename = newFilename
                item.subPath = ''
                item.manualSubPath = false
                movedCount++
            } catch (e: any) {
                console.error('[文件缓存] 移动歌曲至根目录失败 (' + oldFilename + '):', e)
                skippedConflicts++
            }
        }
        indexManager.save(normalizedUsername, folder)

        // 在删除目录前抢救目录内所有残留同名/孤儿 .lrc 到根目录，避免被 rmSync 误删
        if (fs.existsSync(targetDir)) {
            for (const relLrc of collectLyricFiles(targetDir, root)) {
                const oldLrcPath = resolveCacheRelativePath(root, relLrc)
                if (!oldLrcPath || !fs.existsSync(oldLrcPath)) continue
                const newLrcFilename = path.basename(relLrc)
                const newLrcPath = resolveCacheRelativePath(root, newLrcFilename)
                if (newLrcPath && oldLrcPath !== newLrcPath && !fs.existsSync(newLrcPath)) {
                    try {
                        safeRenameSync(oldLrcPath, newLrcPath)
                        movedItems.push({
                            oldFilename: relLrc,
                            newFilename: newLrcFilename,
                            oldLocalPath: oldLrcPath,
                            newLocalPath: newLrcPath,
                            oldSubPath: relLrc.includes('/') ? relLrc.slice(0, relLrc.lastIndexOf('/')) : '',
                            newSubPath: '',
                            isLyric: true,
                        })
                    } catch (e) {
                        console.warn(`[文件缓存] 抢救孤儿歌词失败 (${relLrc}):`, e)
                    }
                }
            }
        }

        // Remove empty directory only when no conflicting files remain inside
        if (skippedConflicts === 0) {
            try {
                fs.rmSync(targetDir, { recursive: true, force: true })
                cleanEmptyParentDirs(targetDir, root)
            } catch (e: any) {
                console.warn('[文件缓存] 删除已清空分类目录警告:', e)
            }
        }

        if (movedItems.length > 0) {
            emitFileMutation({
                kind: 'moved',
                username: normalizedUsername,
                folder,
                dir: root,
                source: 'deleteSubDirectory',
                items: movedItems,
            })
        }

        return { success: true, affectedCount: movedCount, skippedConflicts, action: 'moved_to_root' }
    }
    } finally {
        releaseBackup()
    }
}

