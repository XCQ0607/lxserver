import { withRatingIdentityLock } from '../rating/ratingIdentityLock'
import fs from 'fs'
import path from 'path'
import http from 'http'
import https from 'https'
import crypto from 'crypto'
const { MusicTagger, MetaPicture } = require('music-tag-native')
import { getUserConfig } from '@/user'
import { formatPlayTime } from '@/utils/common'
import { buildLyrics, parseLyrics } from '@/utils/lrcTool'
import { getLyricFetcher, embedLyricsIntoFile, getAudioMetadataUnsupportedStatus } from './fileCache'
import * as fileCache from './fileCache'
import { remasterStaging } from '../task/remasterStaging'
import { serveFile } from '../http/serveFile'
import { resolveContainedPath } from '../auth/security'
import { emitFileMutation, onFileMutation, type FileMutationEvent, type FileMutationItem } from './fileMutationBus'

export interface CustomCacheItem {
    id: string
    songmid?: string
    name: string
    singer: string
    album: string
    albumId?: string
    img?: string
    interval?: string
    source: string
    quality: string
    filename: string
    subPath?: string
    folder: 'custom'
    mtime: number
    size: number
    lyricFilename?: string
    ext: string
    hasCover?: boolean
    coverType?: 'embedded' | 'cached' | 'remote' | 'none'
    hasLyric?: boolean
    hasEmbedLyric?: boolean
    bitrate?: number
    sampleRate?: number
    bitDepth?: number
}

// 获取用户配置的自定义音乐目录
export const getCustomMusicDir = (username: string): string | null => {
    if (!username || username === '_open' || username === 'default') return null
    if (!Array.isArray(global.lx?.config?.users)) return null
    try {
        const userCfg = getUserConfig(username)
        if (userCfg?.enableCustomMusicDir && userCfg?.customMusicDir) {
            const resolved = path.resolve(userCfg.customMusicDir)
            if (fs.existsSync(resolved)) {
                return resolved
            }
        }
    } catch (e) {
        console.error(`[自定义音乐] 获取用户 ${username} 的本地音乐目录失败:`, e)
    }
    return null
}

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
        return 'unknown'
    } catch (e) {
        return 'unknown'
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

const detectQualityFromBitrate = (bitrate: number | undefined, ext: string, tagger?: any): string => {
    const nativeQuality = String(tagger?.quality || '').toLowerCase()
    const isLossless = ext === '.flac' || ext === '.wav' || ext === '.ape' || nativeQuality === 'sq' || nativeQuality === 'hires'
    const br = bitrate || 0

    if (isLossless) {
        const bitDepth = tagger?.bitDepth || 16
        const sampleRate = tagger?.sampleRate || 44100
        if (br > 4500 || sampleRate > 96000) return 'master'
        if (br > 1000 || bitDepth > 16 || sampleRate > 48000) return 'flac24bit'
        return 'flac'
    }

    if (br >= 240) return '320k'
    if (br >= 170) return '192k'
    return '128k'
}

class CustomIndexManager {
    private indexes: Map<string, Map<string, CustomCacheItem>> = new Map() // username -> (compositeKey -> CustomCacheItem)
    private loadedVersions = new Map<string, string>()
    private versionCache = new Map<string, { file: string | null; stamp: string; version: string }>()

    getVersion(username: string): string {
        const file = this.getIndexFilePath(username)
        let stamp = 'missing'
        if (file) {
            try {
                const stat = fs.statSync(file, { bigint: true })
                stamp = `${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}:${stat.ino}`
            } catch (error: any) { if (error.code !== 'ENOENT') throw error }
        }
        const cached = this.versionCache.get(username)
        if (cached && cached.file === file && cached.stamp === stamp) return cached.version
        const version = crypto.createHash('sha256').update(JSON.stringify([file, stamp])).digest('hex')
        this.versionCache.set(username, { file, stamp, version })
        return version
    }

    private getIndexFilePath(username: string): string | null {
        const customDir = getCustomMusicDir(username)
        if (!customDir) return null
        return path.join(customDir, 'custom_index.json')
    }

    load(username: string): Map<string, CustomCacheItem> {
        const file = this.getIndexFilePath(username)
        const version = this.getVersion(username)
        const map = this.indexes.get(username) || new Map<string, CustomCacheItem>()
        if (this.loadedVersions.get(username) === version) return map
        if (!file || !fs.existsSync(file)) {
            map.clear()
        } else {
            // Parse before changing the live Map; failed reads must not erase valid data.
            const data = JSON.parse(fs.readFileSync(file, 'utf-8'))
            const entries = Object.entries(data) as [string, CustomCacheItem][]
            map.clear()
            for (const [key, item] of entries) map.set(key, item)
        }
        this.indexes.set(username, map)
        this.loadedVersions.set(username, version)
        return map
    }

    save(username: string) {
        const file = this.getIndexFilePath(username)
        const index = this.indexes.get(username)
        if (!file || !index) return
        const temporary = `${file}.${crypto.randomUUID()}.tmp`
        try {
            const obj = Object.fromEntries(index)
            fs.writeFileSync(temporary, JSON.stringify(obj), { encoding: 'utf-8', flag: 'wx' })
            fs.renameSync(temporary, file)
            this.loadedVersions.set(username, this.getVersion(username))
        } catch (e) {
            try { fs.unlinkSync(temporary) } catch { /* already committed or not created */ }
            console.error(`[自定义音乐] 为用户 ${username} 保存自定义索引失败:`, e)
            throw e
        }
    }

    getAll(username: string): CustomCacheItem[] {
        const index = this.load(username)
        return Array.from(index.values())
    }

    getItems(username: string, filenames: string[]): CustomCacheItem[] {
        const index = this.load(username)
        const items: CustomCacheItem[] = []
        for (const filename of new Set(filenames)) {
            const item = index.get(filename)
            if (item) items.push(item)
        }
        return items
    }

    set(username: string, key: string, item: CustomCacheItem) {
        const index = this.indexes.get(username) || this.load(username)
        index.set(key, item)
    }

    remove(username: string, filenameOrKey: string, persist = true): boolean {
        const index = this.indexes.get(username) || this.load(username)
        let deleted = false
        for (const [k, item] of Array.from(index.entries())) {
            if (item.filename === filenameOrKey || k === filenameOrKey) {
                index.delete(k)
                deleted = true
            }
        }
        if (deleted && persist) this.save(username)
        return deleted
    }
}

export const customIndexManager = new CustomIndexManager()
export const getCustomMusicVersion = (username: string) => customIndexManager.getVersion(username)

// 同步自定义目录下的歌曲并生成/更新 custom_index.json
// 递归扫描目录下的所有音频文件（支持任意深层子目录）
const scanAllFilesRecursively = async (baseDir: string) => {
    const extensions = ['.mp3', '.flac', '.m4a', '.ogg', '.wav', '.ape']
    const results: { relativePath: string; fullPath: string }[] = []
    const indexFiles: string[] = []
    const visit = async (currentDir: string) => {
        const entries = await fs.promises.readdir(currentDir, { withFileTypes: true })
        // Parent indexes precede child indexes, preserving deeper association priority.
        for (const name of ['music_index.json', 'cache_index.json', 'custom_index.json']) {
            if (entries.some(entry => entry.isFile() && entry.name === name)) indexFiles.push(path.join(currentDir, name))
        }
        for (const entry of entries) {
            if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
            const fullPath = path.join(currentDir, entry.name)
            if (entry.isDirectory()) {
                await visit(fullPath)
            } else if (entry.isFile()) {
                const ext = path.extname(entry.name).toLowerCase()
                if (extensions.includes(ext)) {
                    const rel = path.relative(baseDir, fullPath).replace(/\\/g, '/')
                    results.push({ relativePath: rel, fullPath })
                }
            }
        }
    }
    // A failed directory read must not turn a partial listing into index deletions.
    await visit(baseDir)
    return { files: results, indexFiles }
}

// 安全解析并检验文件路径，防止路径遍历及符号链接逃逸攻击
const resolveSafePath = (baseDir: string, relativePath: string): string | null => {
    if (!relativePath || typeof relativePath !== 'string') return null
    try {
        if (typeof resolveContainedPath === 'function') {
            const resolved = resolveContainedPath(baseDir, relativePath)
            const normalizedBase = path.resolve(baseDir)
            if (resolved === normalizedBase) return null
            return resolved
        }
        const normalizedBase = path.resolve(baseDir)
        const resolved = path.resolve(normalizedBase, relativePath)
        const rel = path.relative(normalizedBase, resolved)
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null
        return resolved
    } catch {
        return null
    }
}

// 递归扫描 rootDir 及所有子目录中的索引文件（music_index.json / cache_index.json / custom_index.json）
// 将各索引文件中的 filename 字段重映射为相对于 rootDir 的路径，构建统一的「相对路径 → 关联信息」查找表
// 这样当父目录用户（B）的 customDir 包含子目录用户（A）的 customDir 时，
// A 手动关联写入 custom_index.json 的信息也能被 B 正确读取并路径对齐
const buildLinkedInfoMap = async (rootDir: string, indexFiles: string[]): Promise<Map<string, any>> => {
    const map = new Map<string, any>()

    for (const fp of indexFiles) {
        const dir = path.dirname(fp)
        // dir 相对于 rootDir 的前缀，用于路径重映射
        const prefix = path.relative(rootDir, dir).replace(/\\/g, '/')
        const addPrefix = (filename: string) =>
            prefix && prefix !== '.' ? `${prefix}/${filename}` : filename

        try {
            const data: Record<string, any> = JSON.parse(await fs.promises.readFile(fp, 'utf-8'))
            for (const item of Object.values(data)) {
                if (!item || !item.filename) continue
                // 仅收录有真实来源或已手动关联的条目。
                const isLinked = item.source && item.source !== 'custom' && item.id
                const isManualLinked = item.id && item.songmid && item.songmid !== item.id
                if (!isLinked && !isManualLinked) continue
                const remappedFilename = addPrefix(item.filename)
                // 子目录索引覆盖父目录索引。
                map.set(remappedFilename, { ...item, filename: remappedFilename })
            }
        } catch (e) {
            console.warn(`[自定义音乐] 读取 ${fp} 失败:`, e)
        }
    }
    return map
}

// 同步扫描并更新自定义目录索引
const pendingCustomScans = new Map<string, Promise<CustomCacheItem[]>>()
export const syncCustomIndex = (username: string): Promise<CustomCacheItem[]> => {
    const key = JSON.stringify([username, getCustomMusicDir(username)])
    const pending = pendingCustomScans.get(key)
    if (pending) return pending
    const task = Promise.resolve().then(() => scanCustomIndex(username)).finally(() => {
        if (pendingCustomScans.get(key) === task) pendingCustomScans.delete(key)
    })
    pendingCustomScans.set(key, task)
    return task
}

const scanCustomIndex = async (username: string) => {
    const customDir = getCustomMusicDir(username)
    if (!customDir || !fs.existsSync(customDir)) {
        throw new Error('用户未开启或未配置自定义音乐目录')
    }

    // 尝试从目录内已有的索引文件中借用关联信息
    const { files: scannedFiles, indexFiles } = await scanAllFilesRecursively(customDir)
    const linkedInfoMap = await buildLinkedInfoMap(customDir, indexFiles)

    if (getCustomMusicDir(username) !== customDir) throw new Error('自定义目录配置已变更，请重新同步')
    const index = customIndexManager.load(username)
    const originalEntries = Array.from(index.entries())

    const foundRelPaths = new Set<string>()
    const basenameCount = new Map<string, number>()
    for (const fileObj of scannedFiles) {
        const base = path.basename(fileObj.relativePath)
        basenameCount.set(base, (basenameCount.get(base) || 0) + 1)
    }
    let updated = false
    let scannedCount = 0

    for (const fileObj of scannedFiles) {
        if (++scannedCount % 20 === 0) {
            await new Promise<void>(resolve => setImmediate(resolve))
        }
        const relPath = fileObj.relativePath
        const filePath = fileObj.fullPath
        foundRelPaths.add(relPath)

        const ext = path.extname(filePath).toLowerCase()
        let stats: fs.Stats
        try { stats = await fs.promises.stat(filePath) } catch (error: any) {
            if (error.code === 'ENOENT') continue
            throw error
        }
        if (getCustomMusicDir(username) !== customDir) throw new Error('自定义目录配置已变更，请重新同步')
        if (!fs.existsSync(filePath)) continue

        const subDir = path.dirname(relPath).replace(/\\/g, '/')
        const subPath = subDir === '.' ? '' : subDir

        const existing = index.get(relPath)

        const lrcFilePath = filePath.substring(0, filePath.length - ext.length) + '.lrc'
        const hasLyricOnDisk = fs.existsSync(lrcFilePath)
        const expectedLyricFilename = hasLyricOnDisk ? path.relative(customDir, lrcFilePath).replace(/\\/g, '/') : undefined

        if (existing && existing.size === stats.size && existing.mtime === stats.mtimeMs && existing.hasLyric === hasLyricOnDisk && existing.lyricFilename === expectedLyricFilename) {
            continue
        }

        let songName = ''
        let singer = ''
        let album = ''
        let duration = ''
        let bitrate: number | undefined
        let sampleRate: number | undefined
        let bitDepth: number | undefined
        let hasEmbedCover = false
        let hasEmbedLyric = false
        let quality = '128k'

        const nameWithoutExt = path.basename(filePath, ext)

        // ① 优先读取 ID3 元数据
        let tagger: any
        try {
            tagger = new MusicTagger()
            tagger.loadPath(filePath)
            if (tagger.title) songName = tagger.title
            if (tagger.artist) singer = tagger.artist
            if (tagger.album) album = tagger.album
            if (Array.isArray(tagger.pictures) && tagger.pictures.length > 0) {
                hasEmbedCover = tagger.pictures.some((pic: any) => pic && pic.data && detectImageMime(Buffer.from(pic.data)))
            }
            if (tagger.duration) duration = formatPlayTime(tagger.duration / 1000)
            bitrate = tagger.bitRate
            sampleRate = tagger.sampleRate
            bitDepth = tagger.bitDepth
            quality = detectQualityFromBitrate(tagger.bitRate, ext, tagger)

            const lyricsInTag = tagger.lyrics
            hasEmbedLyric = !!(lyricsInTag && lyricsInTag.trim().length > 10)
        } catch (e) {
        } finally {
            try { if (tagger) tagger.dispose() } catch (e) { }
        }

        // ② 元数据缺失时，尝试从文件名解析歌名/歌手（作为兜底）
        if (!songName || !singer) {
            if (nameWithoutExt.includes('_-_')) {
                const segs = nameWithoutExt.split('_-_')
                if (segs.length >= 4) {
                    if (!songName) songName = segs[0]
                    if (!singer) singer = segs[1]
                }
            } else if (nameWithoutExt.includes(' - ')) {
                const segs = nameWithoutExt.split(' - ')
                if (segs.length >= 2) {
                    if (!songName) songName = segs[0]
                    if (!singer) singer = segs[1]
                    if (!album && segs.length > 3) album = segs.slice(3).join(' - ')
                }
            }
        }

        // ③ 最终兜底：文件名本身 / 未知歌手
        if (!songName) songName = nameWithoutExt
        if (!singer) singer = '未知歌手'

        const id = existing?.id || `custom_${crypto.createHash('md5').update(relPath).digest('hex')}`

        // 若当前条目尚未关联（source 为 custom 或缺少 songmid），尝试从目录内的索引文件中借用关联信息
        // relPath 形如 "歌手 - 歌名.mp3" 或 "subdir/歌手 - 歌名.mp3"，与 cache/music 索引中 filename 字段匹配
        const needLink = !existing || existing.source === 'custom' || !existing.songmid || existing.songmid === existing.id
        const baseName = path.basename(relPath)
        const borrowed = needLink
            ? (linkedInfoMap.get(relPath) || (basenameCount.get(baseName) === 1 ? linkedInfoMap.get(baseName) : undefined))
            : undefined

        const newItem: CustomCacheItem = {
            id: borrowed?.id || id,
            songmid: borrowed?.songmid || borrowed?.id || existing?.songmid || id,
            name: songName,
            singer: singer,
            album: album || borrowed?.album || existing?.album || '',
            albumId: borrowed?.albumId || existing?.albumId,
            img: borrowed?.img || existing?.img,
            interval: duration || borrowed?.interval || existing?.interval || '',
            quality: quality,
            filename: relPath,
            folder: 'custom',
            subPath,
            source: borrowed?.source || existing?.source || 'custom',
            mtime: stats.mtimeMs,
            size: stats.size,
            ext: ext.replace('.', ''),
            hasCover: hasEmbedCover || !!borrowed?.hasCover || !!existing?.hasCover,
            coverType: hasEmbedCover ? 'embedded' : (borrowed?.coverType || existing?.coverType || 'none'),
            hasLyric: hasLyricOnDisk,
            hasEmbedLyric,
            lyricFilename: expectedLyricFilename,
            bitrate,
            sampleRate,
            bitDepth
        }

        customIndexManager.set(username, relPath, newItem)
        updated = true
    }

    // 清理已从磁盘删除的文件索引及旧格式键
    for (const [k, item] of originalEntries) {
        // A file operation may have replaced this record while the scan awaited I/O.
        if (index.get(k) !== item) continue
        if (!foundRelPaths.has(item.filename) || k !== item.filename) {
            index.delete(k)
            updated = true
        }
    }

    if (updated || !fs.existsSync(path.join(customDir, 'custom_index.json'))) {
        customIndexManager.save(username)
    }

    return customIndexManager.getAll(username)
}

// 获取自定义音乐列表（带 songInfo 转换）
export const getCustomMusicList = async (username: string, filenames?: string[]) => {
    const customDir = getCustomMusicDir(username)
    if (!customDir) return []

    const indexPath = path.join(customDir, 'custom_index.json')
    if (!fs.existsSync(indexPath)) {
        await syncCustomIndex(username)
    }

    const items = filenames ? customIndexManager.getItems(username, filenames) : customIndexManager.getAll(username)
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
            type: item.quality,
            types: {}
        },
        hasLyric: item.hasLyric || !!item.lyricFilename
    }))
}

// 获取自定义目录音频封面
export const getCustomCover = async (filename: string, username: string) => {
    const customDir = getCustomMusicDir(username)
    if (!customDir) return null
    const filePath = resolveSafePath(customDir, filename)
    if (!filePath || !fs.existsSync(filePath)) return null

    let tagger: any
    try {
        tagger = new MusicTagger()
        tagger.loadPath(filePath)
        const pics = tagger.pictures
        if (Array.isArray(pics)) {
            for (const pic of pics) {
                if (pic && pic.data) {
                    const data = Buffer.from(pic.data)
                    const detected = detectImageMime(data)
                    if (!detected) continue
                    return { data, mime: detected }
                }
            }
        }
    } catch (e) {
    } finally {
        try { if (tagger) tagger.dispose() } catch (e) { }
    }
    const item = customIndexManager.load(username).get(filename)
    if (item?.img && /^https?:\/\//i.test(item.img)) {
        try {
            const resp = await fetch(item.img, { signal: AbortSignal.timeout(8000) })
            if (resp.ok) {
                const data = Buffer.from(await resp.arrayBuffer())
                const detected = detectImageMime(data)
                if (detected) return { data, mime: detected }
            }
        } catch { /* ignore remote cover fetch failure */ }
    }
    return null
}

// 流式服务自定义目录音频文件（支持 Range 206）
export const serveCustomFile = (req: http.IncomingMessage, res: http.ServerResponse, filename: string, username: string) => {
    const customDir = getCustomMusicDir(username)
    if (!customDir) {
        res.writeHead(404)
        res.end('Custom directory not found or not enabled')
        return
    }

    let filePath: string
    try {
        filePath = resolveContainedPath(customDir, filename)
    } catch {
        res.writeHead(403)
        res.end('Forbidden')
        return
    }
    if (!fs.existsSync(filePath)) {
        res.writeHead(404)
        res.end('File Not Found')
        return
    }

    const ext = path.extname(filePath).toLowerCase()
    const mimeTypes: Record<string, string> = {
        '.mp3': 'audio/mpeg',
        '.flac': 'audio/flac',
        '.m4a': 'audio/mp4',
        '.ogg': 'audio/ogg',
        '.opus': 'audio/ogg',
        '.aac': 'audio/aac',
        '.wav': 'audio/wav',
        '.ape': 'audio/x-ape'
    }
    const contentType = mimeTypes[ext] || 'application/octet-stream'
    serveFile(req, res, filePath, contentType)
}

// 删除自定义目录下的文件
export const removeCustomFile = (filename: string, username: string, persist = true): boolean => {
    const customDir = getCustomMusicDir(username)
    if (!customDir) return false

    const filePath = resolveSafePath(customDir, filename)
    if (!filePath || !fs.existsSync(filePath)) return false

    try {
        fs.unlinkSync(filePath)
        const ext = path.extname(filePath)
        const lrcPath = filePath.substring(0, filePath.length - ext.length) + '.lrc'
        if (fs.existsSync(lrcPath)) {
            try { fs.unlinkSync(lrcPath) } catch (e) { }
        }
        customIndexManager.remove(username, filename, persist)

        // 安全清理变空的父级子目录
        try {
            const resolvedBase = path.resolve(customDir)
            let currentDir = path.resolve(path.dirname(filePath))
            while (currentDir !== resolvedBase && currentDir.startsWith(resolvedBase + path.sep)) {
                if (fs.existsSync(currentDir)) {
                    const entries = fs.readdirSync(currentDir)
                    if (entries.length === 0) {
                        try {
                            fs.rmdirSync(currentDir)
                            if (global.lx?.config?.['debug.enabled']) {
                                console.log(`[自定义音乐] [Debug] 已清理空歌单目录: ${currentDir}`)
                            }
                        } catch {
                            break
                        }
                    } else {
                        break
                    }
                } else {
                    break
                }
                currentDir = path.dirname(currentDir)
            }
        } catch (e) {
            if (global.lx?.config?.['debug.enabled']) {
                console.warn(`[自定义音乐] [Debug] 清理空目录失败:`, e)
            }
        }

        return true
    } catch (e) {
        console.error(`[自定义音乐] 删除文件 ${filename} 失败:`, e)
        return false
    }
}

// 手动关联自定义目录歌曲（支持重命名、更新 ID3 标签、封面、歌词及 custom_index.json）
export const linkCustomSong = (filename: string, songInfo: any, username: string, writeOptions?: fileCache.LinkWriteOptions) => withRatingIdentityLock(username, () => linkCustomSongUnlocked(filename, songInfo, username, writeOptions))
const linkCustomSongUnlocked = async (filename: string, songInfo: any, username: string, writeOptions?: fileCache.LinkWriteOptions) => {
    const customDir = getCustomMusicDir(username)
    if (!customDir) throw new Error('用户未启用或未配置自定义目录')

    const filePath = resolveSafePath(customDir, filename)
    if (!filePath || !fs.existsSync(filePath)) throw new Error('音频文件未找到: ' + filename)

    const index = customIndexManager.load(username)
    const existing = index.get(filename)
    const ext = path.extname(filePath)
    const relDir = path.dirname(filename).replace(/\\/g, '/')
    const derivedSubPath = existing?.subPath || (relDir === '.' ? '' : relDir)
    const quality = existing?.quality || '128k'

    // 0. 按 writeOptions.renameFile 计算目标文件名并执行重命名
    const shouldRename = writeOptions?.renameFile !== false
    let finalFilename = filename
    let finalFilePath = filePath
    let finalLyricFilename = existing?.lyricFilename
    const mutationItems: FileMutationItem[] = []

    if (shouldRename) {
        const songForNaming = {
            ...songInfo,
            id: songInfo.id || existing?.id,
            songmid: songInfo.songmid || songInfo.id || existing?.songmid,
            source: songInfo.source || existing?.source || 'custom',
            albumName: songInfo.albumName || songInfo.album || existing?.album || '',
            quality,
        }
        const itemInspection = existing ? {
            bitrate: existing.bitrate,
            sampleRate: existing.sampleRate,
            bitDepth: existing.bitDepth,
            extension: existing.ext || ext.replace('.', ''),
        } : undefined
        const newBaseName = fileCache.getFileName(songForNaming, quality, true, username, undefined, {
            subPath: derivedSubPath,
            inspection: itemInspection,
        })
        const candidateRel = derivedSubPath
            ? path.posix.join(derivedSubPath.replace(/\\/g, '/'), `${newBaseName}${ext}`)
            : `${newBaseName}${ext}`
        if (candidateRel !== filename) {
            const candidatePath = resolveSafePath(customDir, candidateRel)
            if (!candidatePath) throw new Error('目标路径不合法: ' + candidateRel)
            const isCaseOnlyRename = path.resolve(candidatePath).toLowerCase() === path.resolve(filePath).toLowerCase()
            if (!isCaseOnlyRename && fs.existsSync(candidatePath)) {
                throw new Error('Target filename already exists on disk')
            }
            fs.mkdirSync(path.dirname(candidatePath), { recursive: true })
            safeRenameFile(filePath, candidatePath)
            mutationItems.push({
                oldFilename: filename,
                newFilename: candidateRel,
                oldLocalPath: filePath,
                newLocalPath: candidatePath,
                oldSubPath: derivedSubPath,
                newSubPath: derivedSubPath,
            })

            // 同步重命名伴随 .lrc 歌词文件
            const oldLrcRel = existing?.lyricFilename || (filename.replace(/\.[^/.]+$/, '') + '.lrc')
            const oldLrcPath = resolveSafePath(customDir, oldLrcRel)
            const newLrcRel = derivedSubPath
                ? path.posix.join(derivedSubPath.replace(/\\/g, '/'), `${newBaseName}.lrc`)
                : `${newBaseName}.lrc`
            const newLrcPath = resolveSafePath(customDir, newLrcRel)
            if (oldLrcPath && newLrcPath && oldLrcRel !== newLrcRel && fs.existsSync(oldLrcPath) && !fs.existsSync(newLrcPath)) {
                fs.mkdirSync(path.dirname(newLrcPath), { recursive: true })
                safeRenameFile(oldLrcPath, newLrcPath)
                finalLyricFilename = newLrcRel
                mutationItems.push({
                    oldFilename: oldLrcRel,
                    newFilename: newLrcRel,
                    oldLocalPath: oldLrcPath,
                    newLocalPath: newLrcPath,
                    oldSubPath: derivedSubPath,
                    newSubPath: derivedSubPath,
                    isLyric: true,
                })
            } else if (existing?.lyricFilename && oldLrcRel === newLrcRel) {
                finalLyricFilename = existing.lyricFilename
            }

            finalFilename = candidateRel
            finalFilePath = candidatePath
        }
    }

    // 1. 按选项使用 MusicTagger 写入 ID3 标签
    if (writeOptions?.writeTags !== false) {
        let tagger: any
        try {
            tagger = new MusicTagger()
            tagger.loadPath(finalFilePath)
            if (songInfo.name) tagger.title = songInfo.name
            if (songInfo.singer) tagger.artist = songInfo.singer
            if (songInfo.albumName || songInfo.album) tagger.album = songInfo.albumName || songInfo.album
            tagger.save()
        } catch (e: any) {
            console.warn(`[自定义音乐] 写入音频标签失败: ${e.message}，继续更新索引`)
        } finally {
            try { if (tagger) tagger.dispose() } catch { }
        }
    }

    // 2. 更新 custom_index.json 中的元数据
    const stats = fs.statSync(finalFilePath)
    const linkedSource = songInfo.source || 'custom'
    const normalizedLinkedId = linkedSource !== 'custom' && linkedSource !== 'local'
        ? fileCache.normalizeSongId({ id: songInfo.id, songmid: songInfo.songmid, source: linkedSource })
        : ''
    const allowCover = writeOptions?.writeCover !== false
    const resolvedCoverType: CustomCacheItem['coverType'] =
        existing?.coverType && existing.coverType !== 'none'
            ? existing.coverType
            : (allowCover && songInfo.img ? 'remote' : 'none')

    const diskLrcRel = finalFilename.replace(/\.[^/.]+$/, '') + '.lrc'
    const diskLrcPath = finalFilePath.replace(/\.[^/.]+$/, '') + '.lrc'
    const hasExistingLrc = fs.existsSync(diskLrcPath)

    const updatedItem: CustomCacheItem = {
        ...(existing || {}),
        filename: finalFilename,
        subPath: derivedSubPath,
        folder: 'custom',
        source: linkedSource,
        id: normalizedLinkedId || songInfo.id || existing?.id || `custom_${crypto.createHash('md5').update(finalFilename).digest('hex')}`,
        songmid: songInfo.songmid || songInfo.id || existing?.songmid,
        name: songInfo.name || existing?.name || path.basename(finalFilename),
        singer: songInfo.singer || existing?.singer || '未知歌手',
        album: songInfo.albumName || songInfo.album || existing?.album || '',
        albumId: songInfo.albumId || existing?.albumId || '',
        img: allowCover ? (songInfo.img || existing?.img || '') : (existing?.img || ''),
        interval: songInfo.interval || existing?.interval || '',
        quality,
        size: stats.size,
        mtime: stats.mtimeMs,
        ext: ext.replace('.', ''),
        hasCover: existing?.hasCover || (allowCover && !!songInfo.img),
        coverType: resolvedCoverType,
        hasLyric: hasExistingLrc || existing?.hasLyric || false,
        lyricFilename: finalLyricFilename || (hasExistingLrc ? diskLrcRel : existing?.lyricFilename),
        hasEmbedLyric: existing?.hasEmbedLyric || false
    }

    if (writeOptions?.writeLyric !== false) {
        const lyricFetcherFn = getLyricFetcher()
        if (lyricFetcherFn && !fs.existsSync(diskLrcPath)) {
            try {
                const lrcText = await lyricFetcherFn({
                    source: linkedSource,
                    songmid: updatedItem.songmid || updatedItem.id,
                    id: updatedItem.id,
                    name: updatedItem.name,
                    singer: updatedItem.singer,
                    albumName: updatedItem.album,
                    interval: updatedItem.interval,
                }, username)
                if (lrcText && lrcText.trim()) {
                    fs.writeFileSync(diskLrcPath, lrcText, 'utf8')
                    updatedItem.hasLyric = true
                    updatedItem.lyricFilename = diskLrcRel
                }
            } catch { /* best-effort */ }
        }
    }

    if (finalFilename !== filename) {
        customIndexManager.remove(username, filename, false)
    }
    customIndexManager.set(username, finalFilename, updatedItem)
    customIndexManager.save(username)

    // 3. 若勾选写入封面且存在远程封面 URL，下载并嵌入音频标签（与 fileCache.linkLocalFile 对齐）
    if (allowCover && updatedItem.img && updatedItem.img.startsWith('http') && !updatedItem.img.includes('logo.svg')) {
        await batchUpdateMetadata([finalFilename], username, {
            writeTags: writeOptions?.writeTags !== false,
            writeCover: true,
        }).catch(() => { /* best-effort */ })
    }

    if (mutationItems.length > 0) {
        emitFileMutation({
            kind: 'moved',
            username,
            folder: 'custom',
            dir: customDir,
            source: 'linkCustomSong',
            items: mutationItems,
        })
    }

    require('./subsonicLocal').invalidateLocalCatalog(username)
    await require('./subsonicLocal').getLocalTracks(username, false, undefined, true)
    return { success: true, message: '关联成功', data: updatedItem, filename: finalFilename }
}

// 批量补全自定义目录音乐元信息（封面与ID3标签）
export const batchUpdateMetadata = async (
    filenames: string[],
    username: string,
    writeOptions?: { writeTags?: boolean; writeCover?: boolean },
) => {
    const customDir = getCustomMusicDir(username)
    if (!customDir) throw new Error('用户未启用或未配置自定义目录')
    const shouldWriteTags = writeOptions?.writeTags !== false
    const shouldWriteCover = writeOptions?.writeCover !== false

    let successCount = 0
    let failCount = 0
    const index = customIndexManager.load(username)

    for (const filename of filenames) {
        const item = index.get(filename)
        const filePath = resolveSafePath(customDir, filename)
        if (!filePath || !fs.existsSync(filePath)) {
            failCount++
            continue
        }

        try {
            let imageBuffer: Buffer | undefined
            let imageMime = 'image/jpeg'
            const imageUrl = shouldWriteCover ? item?.img : undefined
            if (imageUrl && imageUrl.startsWith('http') && !imageUrl.includes('logo.svg')) {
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
                    const timeout = setTimeout(() => { req.destroy(); rejectI(new Error('Timeout')) }, 8000)
                    req.once('close', () => clearTimeout(timeout))
                }).catch(() => undefined)
            }

            if (getCustomMusicDir(username) !== customDir || customIndexManager.load(username).get(filename) !== item) {
                throw new Error('歌曲索引已变更，请重试补全元信息')
            }
            let tagger: any
            try {
                tagger = new MusicTagger()
                tagger.loadPath(filePath)
                if (shouldWriteTags) {
                    if (item?.name) tagger.title = item.name
                    if (item?.singer) tagger.artist = item.singer
                    if (item?.album) tagger.album = item.album
                }
                if (shouldWriteCover && imageBuffer && imageBuffer.length > 0) {
                    tagger.pictures = [new MetaPicture(imageMime, new Uint8Array(imageBuffer), 'Cover')]
                }
                tagger.save()
            } catch (e) {
                console.warn(`[自定义音乐] 批量写入标签失败: ${filename}`, e)
                throw e
            } finally {
                try { if (tagger) tagger.dispose() } catch (e) { }
            }

            if (item) {
                const updatedItem = { ...item }
                if (imageBuffer && imageBuffer.length > 0) {
                    updatedItem.hasCover = true
                    updatedItem.coverType = 'embedded'
                }
                const stats = fs.statSync(filePath)
                updatedItem.mtime = stats.mtimeMs
                updatedItem.size = stats.size
                customIndexManager.set(username, filename, updatedItem)
            }
            successCount++
        } catch (e) {
            failCount++
        }
    }

    if (successCount) customIndexManager.save(username)
    return { successCount, failCount }
}

// 批量将歌词嵌入自定义目录音频标签 (USLT)
export const batchEmbedLyric = async (filenames: string[], username: string) => {
    const customDir = getCustomMusicDir(username)
    if (!customDir) throw new Error('用户未启用或未配置自定义目录')

    let successCount = 0
    let skippedCount = 0
    let failCount = 0
    const details: any[] = []
    const index = customIndexManager.load(username)

    for (const filename of filenames) {
        const filePath = resolveSafePath(customDir, filename)
        if (!filePath || !fs.existsSync(filePath)) {
            details.push({ filename, status: 'fail', reason: '文件不存在' })
            failCount++
            continue
        }

        try {
            const item = index.get(filename)
            // 检查现有嵌入歌词
            let checkTagger: any
            let existingLyrics = ''
            try {
                checkTagger = new MusicTagger()
                checkTagger.loadPath(filePath)
                existingLyrics = checkTagger.lyrics || ''
            } catch (checkError: any) {
                const unsupportedStatus = getAudioMetadataUnsupportedStatus(filePath)
                details.push({ filename, status: 'fail', reason: unsupportedStatus.error || '当前音频容器不支持嵌入歌词' })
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

            // 优先读取同名 .lrc 文件
            const ext = path.extname(filePath)
            const lrcPath = filePath.substring(0, filePath.length - ext.length) + '.lrc'
            let lyricText: string | null = null

            if (fs.existsSync(lrcPath)) {
                lyricText = fs.readFileSync(lrcPath, 'utf8')
            } else if (item && item.source && item.source !== 'unknown' && item.source !== 'local' && item.source !== 'custom') {
                const lyricFetcherFn = getLyricFetcher()
                if (lyricFetcherFn) {
                    lyricText = await lyricFetcherFn(item, username)
                }
            }

            if (!lyricText) {
                details.push({ filename, status: 'fail', reason: '无法获取歌词' })
                failCount++
                continue
            }

            if (getCustomMusicDir(username) !== customDir || customIndexManager.load(username).get(filename) !== item) {
                throw new Error('歌曲索引已变更，请重试嵌入歌词')
            }
            const embedResult = embedLyricsIntoFile(filePath, lyricText)
            if (!embedResult.success) {
                details.push({ filename, status: 'fail', reason: embedResult.error || '歌词写入失败' })
                failCount++
                continue
            }

            if (item) {
                const stats = fs.statSync(filePath)
                customIndexManager.set(username, filename, { ...item, hasEmbedLyric: true, mtime: stats.mtimeMs, size: stats.size })
            }
            details.push({ filename, status: 'success' })
            successCount++
        } catch (itemErr: any) {
            details.push({ filename, status: 'fail', reason: itemErr.message || '未知错误' })
            failCount++
        }
    }

    if (successCount) customIndexManager.save(username)
    return { successCount, skippedCount, failCount, details }
}

const CUSTOM_QUALITY_RANK = ['master', 'atmos_plus', 'atmos', 'hires', 'flac24bit', 'flac', '320k', '192k', '128k']

const isSameCustomQualityTier = (a?: string, b?: string): boolean => {
    if (!a || !b) return false
    if (a === b) return true
    return (a === 'hires' && b === 'flac24bit') || (a === 'flac24bit' && b === 'hires')
}

const stripSourcePrefix = (value: unknown, source?: string): string => {
    const text = String(value ?? '').trim()
    if (!text) return ''
    if (source && text.startsWith(`${source}_`)) return text.slice(source.length + 1)
    return text.replace(/^(tx|wy|kg|kw|mg|bd)_/, '')
}

export const matchesCustomSongIdentity = (item: CustomCacheItem, song: any): boolean => {
    if (!item || !song) return false
    const itemSource = String(item.source || '').trim()
    if (!itemSource || itemSource === 'custom' || itemSource === 'local') return false
    const songSource = String(song.source || '').trim()
    if (songSource && itemSource !== songSource) return false

    const normItemId = fileCache.normalizeSongId({ id: item.id, songmid: item.songmid, source: itemSource })
    const normSongId = fileCache.normalizeSongId({
        id: song.id,
        songmid: song.songmid || song.songId,
        source: songSource || itemSource,
    })
    if (normItemId && normSongId && normItemId === normSongId) return true

    const itemMid = stripSourcePrefix(item.songmid || item.id, itemSource)
    const songMid = stripSourcePrefix(song.songmid || song.songId || song.id, songSource || itemSource)
    return Boolean(itemMid && songMid && itemMid === songMid)
}

export const checkCustomAudioCache = (songInfo: any, username?: string): {
    exists: boolean
    isCollision?: boolean
    path?: string
    filename?: string
    foundIn?: string
    quality?: string
    folder?: 'custom'
    url?: string
} => {
    try {
        if (!username || username === '_open' || username === 'default') return { exists: false }
        const root = getCustomMusicDir(username)
        if (!root) return { exists: false }

        const items = Array.from(customIndexManager.load(username).values())
        const matched = items.filter(item => matchesCustomSongIdentity(item, songInfo))
        if (!matched.length) return { exists: false }

        const requestedQuality = songInfo.quality && songInfo.quality !== 'unknown' ? String(songInfo.quality) : ''
        const useExact = Boolean(songInfo.exactQuality)
        const expectedSec = fileCache.parseDurationSeconds(songInfo.interval || songInfo.meta?.interval)

        const candidates = matched.filter(item => {
            if (!item.filename) return false
            if (useExact && requestedQuality && !isSameCustomQualityTier(item.quality, requestedQuality)) return false
            if (expectedSec > 60) {
                const cachedDurSec = fileCache.parseDurationSeconds(item.interval)
                const isTeaser = (cachedDurSec > 0 && (cachedDurSec < 60 || cachedDurSec < expectedSec * 0.5)) ||
                    (item.size > 0 && item.size < 750 * 1024 && expectedSec > 120 && item.quality === '128k')
                if (isTeaser) return false
            }
            return true
        })
        if (!candidates.length) return { exists: false }

        candidates.sort((a, b) => {
            const aExact = requestedQuality && isSameCustomQualityTier(a.quality, requestedQuality) ? 0 : 1
            const bExact = requestedQuality && isSameCustomQualityTier(b.quality, requestedQuality) ? 0 : 1
            if (aExact !== bExact) return aExact - bExact
            const aRank = CUSTOM_QUALITY_RANK.indexOf(a.quality)
            const bRank = CUSTOM_QUALITY_RANK.indexOf(b.quality)
            return (aRank < 0 ? 99 : aRank) - (bRank < 0 ? 99 : bRank)
        })

        const realBase = fs.realpathSync(root)
        for (const item of candidates) {
            const safePath = resolveSafePath(root, item.filename)
            if (!safePath || !fs.existsSync(safePath)) continue
            let realPath: string
            try {
                realPath = fs.realpathSync(safePath)
            } catch {
                continue
            }
            if (!realPath.startsWith(realBase + path.sep)) continue
            const stat = fs.statSync(realPath)
            if (!stat.isFile() || stat.size <= 0) continue
            return {
                exists: true,
                path: realPath,
                filename: item.filename,
                foundIn: username,
                quality: item.quality,
                folder: 'custom',
                url: `/api/music/custom/file?filename=${encodeURIComponent(item.filename)}&user=${encodeURIComponent(username)}`
            }
        }
    } catch (e) {
        console.error('[自定义音乐] 检查自定义目录音频缓存异常:', e)
    }
    return { exists: false }
}

// 查找自定义目录歌词缓存（.lrc 文件，按需回退内嵌歌词）
export const checkCustomLyricCache = (song: any, username: string): { exists: boolean; content?: any } => {
    try {
        const root = getCustomMusicDir(username)
        if (!root) return { exists: false }
        const items = Array.from(customIndexManager.load(username).values())
        const targetName = String(song.name || '').toLowerCase()
        const targetSinger = String(song.singer || '').toLowerCase()
        const item = items.find(entry => matchesCustomSongIdentity(entry, song))
            || (!song.strictIdentity && targetName && targetSinger
                ? items.find(entry =>
                    entry.name.toLowerCase() === targetName &&
                    entry.singer.toLowerCase() === targetSinger &&
                    (!song.source || entry.source === song.source)
                )
                : undefined)
        if (!item) return { exists: false }
        const base = fs.realpathSync(root)
        const file = resolveSafePath(root, item.filename.replace(/\.[^.]+$/, '.lrc'))
        if (file && fs.existsSync(file)) {
            const real = fs.realpathSync(file)
            if (real.startsWith(base + path.sep)) {
                const content = parseLyrics(fs.readFileSync(real, 'utf8').replace(/^\uFEFF/, ''))
                if (content.lyric?.trim()) return { exists: true, content }
            }
        }
        if (song.includeEmbedded) {
            const audio = resolveSafePath(root, item.filename)
            if (audio && fs.existsSync(audio)) {
                const realAudio = fs.realpathSync(audio)
                if (realAudio.startsWith(base + path.sep)) {
                    let tagger: any
                    try {
                        tagger = new MusicTagger()
                        tagger.loadPath(realAudio)
                        if (tagger.lyrics?.trim()) return { exists: true, content: parseLyrics(tagger.lyrics) }
                    } finally { try { tagger?.dispose() } catch {} }
                }
            }
        }
        return { exists: false }
    } catch { return { exists: false } }
}

export const saveCustomLyricCache = (songInfo: any, lyricsObj: any, username: string): boolean => {
    try {
        const customDir = getCustomMusicDir(username)
        if (!customDir) return false

        const index = customIndexManager.load(username)
        const values = Array.from(index.values())
        // 查找匹配项：优先 filename，其次归一化 source+id/songmid
        const matchedItem: CustomCacheItem | undefined =
            (songInfo.filename ? values.find(item => item.filename === songInfo.filename) : undefined)
            || values.find(item => matchesCustomSongIdentity(item, songInfo))

        if (!matchedItem) return false

        const filePath = resolveSafePath(customDir, matchedItem.filename)
        if (!filePath || !fs.existsSync(filePath)) return false

        const ext = path.extname(filePath)
        const lrcPath = filePath.substring(0, filePath.length - ext.length) + '.lrc'
        const formattedLrc = buildLyrics(lyricsObj)
        if (!formattedLrc) return false

        fs.writeFileSync(lrcPath, formattedLrc, { encoding: 'utf-8' })
        customIndexManager.set(username, matchedItem.filename, {
            ...matchedItem,
            hasLyric: true,
            lyricFilename: path.relative(customDir, lrcPath).replace(/\\/g, '/')
        })
        customIndexManager.save(username)
        return true
    } catch (e) {
        console.error('[自定义音乐] 保存自定义歌词缓存失败:', e)
        return false
    }
}

// 跨设备/分区安全重命名
const safeRenameFile = (src: string, dst: string) => {
    try {
        fs.renameSync(src, dst)
    } catch (err) {
        fs.copyFileSync(src, dst)
        fs.unlinkSync(src)
    }
}

// 自定义目录歌曲洗版替换：下载新音质并替换自定义目录目标文件，保留封面和歌词，并更新 custom_index.json
export const replaceCustomMusicItem = async (
    username: string,
    originalItem: CustomCacheItem,
    songInfo: any,
    url: string,
    quality: string,
    signal?: AbortSignal,
): Promise<CustomCacheItem> => {
    const userCfg = getUserConfig(username)
    if (!userCfg?.allowOperateCustomMusicDir) {
        throw new Error('未开启操作自定义音乐目录权限 (allowOperateCustomMusicDir)')
    }

    const customDir = getCustomMusicDir(username)
    if (!customDir) throw new Error('用户未开启或未配置自定义音乐目录')

    const index = customIndexManager.load(username)
    const currentItem = index.get(originalItem.filename)
    if (!currentItem) {
        throw new Error('原自定义目录文件已发生变化或已不存在')
    }
    if (quality === currentItem.quality) {
        throw new Error('实际音质与原音质相同，无需替换')
    }

    const oldAudioPath = resolveSafePath(customDir, currentItem.filename)
    if (!oldAudioPath || !fs.existsSync(oldAudioPath)) {
        throw new Error('原音频文件已不存在')
    }
    const oldAudioSize = fs.statSync(oldAudioPath).size

    const stageUsername = remasterStaging.create(
        username,
        fileCache.getUserNamingPattern(username),
        fileCache.getUserCustomNamingTemplate(username),
        fileCache.getUserDownloadDirTemplate(username),
    )
    const backupSuffix = `.remaster-${crypto.randomBytes(6).toString('hex')}.bak`
    const oldAudioBackup = oldAudioPath + backupSuffix

    const ext = path.extname(oldAudioPath)
    const oldLyricPath = oldAudioPath.substring(0, oldAudioPath.length - ext.length) + '.lrc'
    const hasOldLyric = fs.existsSync(oldLyricPath)
    const oldLyricBackup = oldLyricPath + backupSuffix

    let backedUpOldAudio = false
    let backedUpOldLyric = false
    let installedNewAudio = false
    let installedNewLyric = false
    let targetAudioPath = ''
    let targetLyricPath = ''
    let replacementItem: CustomCacheItem | null = null

    try {
        const stageRoot = fileCache.getCacheDir(stageUsername, true)
        await fileCache.downloadAndCache(songInfo, url, quality, stageUsername, signal, true, true, true)
        if (signal?.aborted) throw new Error('Aborted')

        const stagedItems = fileCache.indexManager.getAll(stageUsername, 'music')
        const targetId = fileCache.normalizeSongId(songInfo)
        const downloadedItem = stagedItems.find(item => item.id === targetId) || stagedItems[0]
        if (!downloadedItem) throw new Error('新音质文件未写入暂存索引')

        const sourceAudioPath = path.join(stageRoot, downloadedItem.filename)
        const sourceStats = fs.existsSync(sourceAudioPath) ? fs.statSync(sourceAudioPath) : null
        if (!sourceStats?.isFile() || sourceStats.size <= 0) throw new Error('新音质文件无效或为空')
        if (sourceStats.size < oldAudioSize) {
            throw new Error(`新文件（${sourceStats.size} 字节）小于原文件（${oldAudioSize} 字节），音源可能返回了低质量文件，已拒绝替换`)
        }

        // 提取原音频封面作为备用
        const originalCover = await getCustomCover(currentItem.filename, username)

        // 确定自定义目录中的目标音频文件名（保留其原相对子路径 subPath）
        const downloadedExt = path.extname(downloadedItem.filename) || `.${downloadedItem.ext || 'mp3'}`
        const subDir = currentItem.subPath || (path.dirname(currentItem.filename) === '.' ? '' : path.dirname(currentItem.filename).replace(/\\/g, '/'))
        const baseNameWithoutExt = path.basename(currentItem.filename, ext)
        const targetAudioFilename = subDir ? path.join(subDir, `${baseNameWithoutExt}${downloadedExt}`).replace(/\\/g, '/') : `${baseNameWithoutExt}${downloadedExt}`
        const targetLyricFilename = subDir ? path.join(subDir, `${baseNameWithoutExt}.lrc`).replace(/\\/g, '/') : `${baseNameWithoutExt}.lrc`

        targetAudioPath = resolveSafePath(customDir, targetAudioFilename)!
        targetLyricPath = resolveSafePath(customDir, targetLyricFilename)!
        if (targetAudioPath !== oldAudioPath && fs.existsSync(targetAudioPath)) {
            throw new Error(`目标文件已存在，已取消替换以避免覆盖: ${targetAudioFilename}`)
        }

        // 备份旧音频
        fs.renameSync(oldAudioPath, oldAudioBackup)
        backedUpOldAudio = true

        // 备份旧歌词（若存在）
        if (hasOldLyric) {
            fs.renameSync(oldLyricPath, oldLyricBackup)
            backedUpOldLyric = true
        }

        // 写入新音频到目标位置
        fs.mkdirSync(path.dirname(targetAudioPath), { recursive: true })
        safeRenameFile(sourceAudioPath, targetAudioPath)
        installedNewAudio = true

        // 检查新音频封面，若缺失且原音频有封面，则写入封面标签
        let taggerCheck: any
        let finalHasCover = false
        try {
            taggerCheck = new MusicTagger()
            taggerCheck.loadPath(targetAudioPath)
            const pics = taggerCheck.pictures
            finalHasCover = Array.isArray(pics) && pics.some((p: any) => p && p.data)
        } catch (e) {
        } finally {
            try { if (taggerCheck) taggerCheck.dispose() } catch (e) { }
        }

        if (!finalHasCover && originalCover?.data?.length) {
            let tagger: any
            try {
                tagger = new MusicTagger()
                tagger.loadPath(targetAudioPath)
                tagger.pictures = [
                    new MetaPicture(originalCover.mime || 'image/jpeg', new Uint8Array(originalCover.data), 'Cover'),
                ]
                tagger.save()
                finalHasCover = true
            } catch (e) {
                console.warn(`[自定义音乐] 无法将原封面写入 ${targetAudioFilename}:`, e)
            } finally {
                try { if (tagger) tagger.dispose() } catch (e) { }
            }
        }

        // 处理歌词文件
        const sourceLyricPath = downloadedItem.lyricFilename ? path.join(stageRoot, downloadedItem.lyricFilename) : ''
        let finalHasLyric = false
        let finalLyricFilename: string | undefined

        if (sourceLyricPath && fs.existsSync(sourceLyricPath)) {
            fs.mkdirSync(path.dirname(targetLyricPath), { recursive: true })
            safeRenameFile(sourceLyricPath, targetLyricPath)
            installedNewLyric = true
            finalHasLyric = true
            finalLyricFilename = targetLyricFilename
        } else if (backedUpOldLyric && fs.existsSync(oldLyricBackup)) {
            fs.mkdirSync(path.dirname(targetLyricPath), { recursive: true })
            fs.copyFileSync(oldLyricBackup, targetLyricPath)
            installedNewLyric = true
            finalHasLyric = true
            finalLyricFilename = targetLyricFilename
        }

        const finalStats = fs.statSync(targetAudioPath)
        replacementItem = {
            ...currentItem,
            name: songInfo.name || currentItem.name,
            singer: songInfo.singer || currentItem.singer,
            album: songInfo.albumName || songInfo.album || currentItem.album,
            albumId: songInfo.albumId || currentItem.albumId,
            img: songInfo.img || currentItem.img,
            interval: songInfo.interval || currentItem.interval,
            quality: quality,
            filename: targetAudioFilename,
            subPath: subDir,
            folder: 'custom',
            source: currentItem.source || 'custom',
            mtime: finalStats.mtimeMs,
            size: finalStats.size,
            ext: downloadedExt.replace('.', ''),
            hasCover: finalHasCover,
            coverType: finalHasCover ? 'embedded' : 'none',
            hasLyric: finalHasLyric,
            hasEmbedLyric: downloadedItem.hasEmbedLyric ?? currentItem.hasEmbedLyric,
            lyricFilename: finalLyricFilename,
            bitrate: downloadedItem.bitrate,
            sampleRate: downloadedItem.sampleRate,
            bitDepth: downloadedItem.bitDepth,
        }

        // 如果文件名改变，移除旧键并设置新键
        if (targetAudioFilename !== currentItem.filename) {
            customIndexManager.remove(username, currentItem.filename, false)
        }
        customIndexManager.set(username, targetAudioFilename, replacementItem)
        customIndexManager.save(username)

        // 清理备份文件
        try {
            if (backedUpOldAudio && fs.existsSync(oldAudioBackup)) fs.unlinkSync(oldAudioBackup)
        } catch (cleanupErr) {
            console.warn('[自定义音乐] 清理旧音频备份失败:', cleanupErr)
        }
        try {
            if (backedUpOldLyric && fs.existsSync(oldLyricBackup)) fs.unlinkSync(oldLyricBackup)
        } catch (cleanupErr) {
            console.warn('[自定义音乐] 清理旧歌词备份失败:', cleanupErr)
        }

        return replacementItem
    } catch (err) {
        // 回滚操作
        try {
            if (installedNewAudio && targetAudioPath && fs.existsSync(targetAudioPath)) {
                fs.unlinkSync(targetAudioPath)
            }
            if (installedNewLyric && targetLyricPath && fs.existsSync(targetLyricPath)) {
                fs.unlinkSync(targetLyricPath)
            }
            if (backedUpOldAudio && fs.existsSync(oldAudioBackup) && !fs.existsSync(oldAudioPath)) {
                fs.renameSync(oldAudioBackup, oldAudioPath)
            }
            if (backedUpOldLyric && fs.existsSync(oldLyricBackup) && !fs.existsSync(oldLyricPath)) {
                fs.renameSync(oldLyricBackup, oldLyricPath)
            }
            customIndexManager.set(username, currentItem.filename, currentItem)
            customIndexManager.save(username)
        } catch (rollbackErr) {
            console.error('[自定义音乐] 洗版回滚失败:', rollbackErr)
        }
        throw err
    } finally {
        fileCache.indexManager.discard(stageUsername, 'music')
        fileCache.indexManager.discard(stageUsername, 'cache')
        try {
            remasterStaging.release(stageUsername)
        } catch (e) { console.warn('[自定义音乐] 清理洗版暂存目录失败:', e) }
    }
}

const resolveRealOrPath = (targetPath: string): string => {
    const resolved = path.resolve(targetPath)
    try {
        return fs.realpathSync(resolved)
    } catch {
        try {
            return path.join(fs.realpathSync(path.dirname(resolved)), path.basename(resolved))
        } catch {
            return resolved
        }
    }
}

/**
 * 同步迁移自定义目录索引（供整理/重命名/分类移动等文件变更事件联动，防止关联丢失）
 */
export const reconcileCustomIndexOnMove = (event: FileMutationEvent): number => {
    if (!event || event.kind !== 'moved' || event.folder === 'custom' || !Array.isArray(event.items) || event.items.length === 0) {
        return 0
    }
    const candidateUsers = new Set<string>()
    const users = (global.lx?.config?.users as Array<{ name?: string; enableCustomMusicDir?: boolean; customMusicDir?: string }> | undefined) || []
    for (const u of users) {
        if (u?.name && u.enableCustomMusicDir && u.customMusicDir) candidateUsers.add(u.name)
    }

    let totalMigrated = 0
    for (const user of candidateUsers) {
        const customDir = getCustomMusicDir(user)
        if (!customDir) continue
        const resolvedCustomDir = resolveRealOrPath(customDir)
        const toCustomRel = (absPath?: string): string | null => {
            if (!absPath) return null
            const resolved = resolveRealOrPath(absPath)
            const rel = path.relative(resolvedCustomDir, resolved).replace(/\\/g, '/')
            if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null
            return rel
        }

        const index = customIndexManager.load(user)
        let changed = false

        // 先处理音频移动
        for (const item of event.items) {
            if (item.isLyric) continue
            const oldAbs = item.oldLocalPath || (event.dir && item.oldFilename ? path.join(event.dir, item.oldFilename) : undefined)
            const newAbs = item.newLocalPath || ((event.targetDir || event.dir) && item.newFilename ? path.join(event.targetDir || event.dir, item.newFilename) : undefined)
            const oldRel = toCustomRel(oldAbs)
            const newRel = toCustomRel(newAbs)
            if (!oldRel || !newRel || oldRel === newRel) continue

            let oldKey: string | undefined = index.has(oldRel) ? oldRel : undefined
            let existing = oldKey ? index.get(oldKey) : undefined
            if (!existing) {
                for (const [k, candidate] of index.entries()) {
                    if (candidate?.filename === oldRel) {
                        oldKey = k
                        existing = candidate
                        break
                    }
                }
            }
            if (!existing || !oldKey) continue

            const nextSubDir = path.posix.dirname(newRel)
            const nextSubPath = nextSubDir === '.' ? '' : nextSubDir
            const nextStat = newAbs && fs.existsSync(newAbs) ? (() => { try { return fs.statSync(newAbs) } catch { return null } })() : null

            // 若新音频旁存在同名 .lrc，自动对齐 lyricFilename 与 hasLyric
            const expectedLrcRel = newRel.replace(/\.[^/.]+$/, '') + '.lrc'
            const expectedLrcAbs = newAbs ? newAbs.replace(/\.[^/.]+$/, '') + '.lrc' : ''
            const hasSiblingLrc = Boolean(expectedLrcAbs && fs.existsSync(expectedLrcAbs))

            const updated: CustomCacheItem = {
                ...existing,
                filename: newRel,
                subPath: nextSubPath,
                ...(nextStat ? { mtime: nextStat.mtimeMs, size: nextStat.size } : {}),
                ...(hasSiblingLrc ? { hasLyric: true, lyricFilename: expectedLrcRel } : {}),
            }
            index.delete(oldKey)
            index.set(newRel, updated)
            changed = true
            totalMigrated++
        }

        // 再同步更新显式广播的歌词路径引用
        for (const item of event.items) {
            if (!item.isLyric) continue
            const oldLrcAbs = item.oldLocalPath || (event.dir && item.oldFilename ? path.join(event.dir, item.oldFilename) : undefined)
            const newLrcAbs = item.newLocalPath || ((event.targetDir || event.dir) && item.newFilename ? path.join(event.targetDir || event.dir, item.newFilename) : undefined)
            const oldLrcRel = toCustomRel(oldLrcAbs)
            const newLrcRel = toCustomRel(newLrcAbs)
            if (!oldLrcRel || !newLrcRel || oldLrcRel === newLrcRel) continue
            for (const entry of index.values()) {
                if (entry.lyricFilename === oldLrcRel) {
                    entry.lyricFilename = newLrcRel
                    entry.hasLyric = true
                    changed = true
                }
            }
        }

        if (changed) {
            customIndexManager.save(user)
            try {
                require('./subsonicLocal').invalidateLocalCatalog(user)
            } catch { /* ignore */ }
        }
    }
    return totalMigrated
}

onFileMutation((event) => {
    reconcileCustomIndexOnMove(event)
})

