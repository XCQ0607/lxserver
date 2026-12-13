/**
 * 切换歌曲命名格式后，把「存量文件」同步重命名为新格式。
 *
 * 三处一起改，缺一不可：
 *   1. 本地磁盘文件名（含 .lrc 与外部封面缓存）
 *   2. OpenList 备份库里的文件名相关字段（openlist_backup_files / openlist_local_files /
 *      openlist_backup_attachments 的 local_path、remote_path、name、cache_metadata）
 *   3. 云端实际文件名（走 OpenList 原生 /api/fs/rename，元数据操作，不重传音频字节）
 *   另外同步本地缓存索引的 filename / lyricFilename。
 *
 * 安全约束：
 * - 命名格式完全取自现有配置（用户级 settings.json 的 serverCacheNamingPattern 优先，
 *   其次是全局 cache.namingPattern），由 getFileName 复用现有全部 5 种格式与冲突后缀规则；
 * - 只读预览（plan）不写任何文件、不发写请求；
 * - 执行（apply）逐项幂等：每一步先检查当前状态，中途失败后重跑能收敛；
 * - 目标名冲突一律跳过，绝不覆盖、绝不删除任何已有音频；
 * - 只在管理员手动点击时执行，绝不自动迁移；
 * - 与同步/校验互斥（openlistTaskLock），避免改名中间态被同步当成新文件重复上传。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { getBackupDb, getBackupByLocalPath, listAttachments } from './openlistBackupDb'
import { getClient, isOpenlistBusy, probeOpenlistConnection } from './openlistBackup'
import { isTaskRunning, runExclusive } from './openlistTaskLock'
import type { OpenListClient } from './openlistClient'
import { OpenListNotFoundError } from './openlistClient'
import { emitFileMutation, type FileMutationItem } from '../music/fileMutationBus'
import { MAX_SEGMENT_BYTES, sanitizePathSegment, truncateUtf8Bytes } from '../music/cacheNamingPattern'
import * as fileCache from '@/server/music/fileCache'

const {
  CACHE_ROOTS,
  getFileName,
  indexManager,
  getUserNamingPattern,
  migrateCoverCacheOnRename,
} = fileCache

const getOptionalFileCacheFn = <T extends (...args: any[]) => any>(name: string): T | undefined => {
  const fn = (fileCache as Record<string, any>)[name]
  return typeof fn === 'function' ? (fn as T) : undefined
}

export interface RenamePlanOptions {
  user?: string
  folder?: 'cache' | 'music'
  limit?: number
  cloud?: boolean
  all?: boolean
  applyDirTemplate?: boolean
  preserveManualSubPath?: boolean
  renameFiles?: boolean
  conflictStrategy?: 'suffix' | 'skip'
}

export interface RenameApplyOptions {
  user?: string
  folder?: 'cache' | 'music'
  limit?: number
  cloud?: boolean
  applyDirTemplate?: boolean
  preserveManualSubPath?: boolean
  renameFiles?: boolean
  conflictStrategy?: 'suffix' | 'skip'
}

export interface RenameConflictGroup {
  targetFilename: string
  folder: 'cache' | 'music'
  items: Array<{
    songId: string
    name?: string
    singer?: string
    source?: string
    quality: string
    oldFilename: string
    reason?: string
  }>
}

export interface RenamePlanItem {
  user: string
  folder: 'cache' | 'music'
  location: string
  dir?: string
  songId: string
  name?: string
  singer?: string
  source?: string
  quality: string
  namingPattern: string
  oldSubPath: string
  newSubPath: string
  oldFilename: string
  newFilename: string
  oldLocalPath: string
  newLocalPath: string
  oldRemotePath: string
  newRemotePath: string
  oldLyricFilename?: string
  newLyricFilename?: string
  backupRowId: number | null
  attachmentCount: number
  /** 同 stem 的附件（.lrc / 封面）需要一起改名或跨目录移动 */
  attachments: Array<{ id: number, oldRemotePath: string, newRemotePath: string, newName: string, oldLocalPath: string | null, newLocalPath: string | null }>
  status: 'ready' | 'unchanged' | 'conflict' | 'missing-local'
  conflictResolved?: boolean
  reason?: string
  /** 云端是否需要重命名；disabled 表示未启用 OpenList，只改本地与备份库 */
  cloud: 'pending' | 'disabled' | 'absent'
}

export interface RenameNamingDetail {
  pattern: string
  customNamingTemplate?: string
  downloadDirTemplate?: string
}

export interface RenamePlan {
  cloudEnabled: boolean
  warning: string
  namingPatterns: Record<string, string>
  namingDetails?: Record<string, RenameNamingDetail>
  scanned: number
  ready: number
  unchanged: number
  conflicts: number
  conflictResolvedCount?: number
  conflictGroups?: RenameConflictGroup[]
  missing: number
  items: RenamePlanItem[]
  truncated: boolean
}

export interface RenameMoveEntry {
  user: string
  folder: 'cache' | 'music'
  location: string
  dir: string
  oldFilename: string
  newFilename: string
  oldLocalPath: string
  newLocalPath: string
}

export interface RenameResult {
  renamed: number
  skipped: number
  failed: number
  conflicts: number
  cloudRenamed: number
  dbUpdated: number
  items: Array<{ user: string, folder: string, oldFilename: string, newFilename: string, status: 'ok' | 'failed' | 'conflict', reason?: string }>
  moves: RenameMoveEntry[]
}

const AUDIO_EXTENSIONS = new Set(['.mp3', '.flac', '.m4a', '.ogg', '.wav', '.ape', '.aac', '.opus', '.wma', '.alac', '.aiff', '.aif'])
const ATTACHMENT_EXTENSIONS = new Set(['.lrc', '.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.txt'])
const SHARED_COVER_STEMS = new Set(['cover', 'folder', 'front'])

const normalizeUser = (name: string) => (!name || name === 'default' || name === '_open') ? '_open' : name
const posixRel = (p: string) => p.replace(/\\/g, '/')
const normalizeSubPath = (p?: string): string => String(p || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
const fileStem = (name: string): string => {
  const ext = path.extname(name)
  return name.slice(0, name.length - ext.length)
}
const isSharedCoverFile = (name: string): boolean => SHARED_COVER_STEMS.has(fileStem(name).toLowerCase())

function safeRelocateLocalTracks(
  username: string,
  rootDir: string,
  moves: Array<{ oldFilename: string; newFilename: string }>,
): number {
  if (!username || !rootDir || !moves.length) return 0
  try {
    // 动态加载避免隔离测试桩（esbuild 单文件打包）拉入原生模块 music-tag-native
    const modPath = '../music/subsonicLocal'
    const mod = require(modPath)
    if (typeof mod?.relocateLocalTracks === 'function') {
      return mod.relocateLocalTracks(username, rootDir, moves)
    }
  } catch { /* ignore in isolated test environments */ }
  return 0
}

/** 扫描两个缓存位置的 cache/music 用户目录，返回真实存在的 (user, folder, location, dir) */
function* cacheScopes(targetUser?: string): Generator<{ user: string, dbUser: string, folder: 'cache' | 'music', location: string, dir: string }> {
  const seen = new Set<string>()
  for (const location of [CACHE_ROOTS.ROOT, CACHE_ROOTS.DATA]) {
    const base = location === CACHE_ROOTS.DATA ? global.lx.dataPath : process.cwd()
    for (const folder of ['cache', 'music'] as const) {
      const root = path.join(base, folder)
      if (seen.has(root) || !fs.existsSync(root) || fs.lstatSync(root).isSymbolicLink()) continue
      seen.add(root)
      let entries: fs.Dirent[]
      try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch { continue }
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue
        const dbUser = normalizeUser(entry.name)
        if (targetUser && entry.name !== targetUser && dbUser !== normalizeUser(targetUser)) continue
        // 与 getCacheDir/indexManager 的目录解析保持一致，且不在只读预览里创建目录
        const userDirName = dbUser === '_open' ? '_open' : entry.name
        const dir = path.join(root, userDirName)
        if (!fs.existsSync(dir)) continue
        yield { user: entry.name, dbUser, folder, location, dir }
      }
    }
  }
}

/** 云端文件清单（只读一次递归列举），用于冲突判断 */
async function cloudPathSet(cl: OpenListClient): Promise<{ paths: Set<string>, warning: string }> {
  try {
    const all = await cl.listFilesRecursive(cl.resolveRemotePath(''))
    return { paths: new Set(all.filter(f => !f.isDir).map(f => f.path)), warning: '' }
  } catch (e: any) {
    return { paths: new Set(), warning: '云端文件清单不可用（' + (e?.message || e) + '），执行时将逐项检查' }
  }
}

/**
 * 远端路径按配置独立推导，不依赖 client 实例：
 * 即使未启用 OpenList、或选择「本次不改云端」，备份库里的 remote_path 也必须跟着改名，
 * 否则下次同步会用旧名再上传一份，产生重复文件。
 */
const remoteFor = (user: string, folder: string, rel: string) => {
  const cfg: any = global.lx?.config || {}
  const root = String(cfg['openlist.root'] || '/').replace(/\/+$/, '') || '/'
  return `${root}/${user}/${folder}/${posixRel(rel)}`.replace(/\/+/g, '/')
}

const remoteForData = (rel: string) => {
  const cfg: any = global.lx?.config || {}
  const root = String(cfg['openlist.root'] || '/').replace(/\/+$/, '') || '/'
  return `${root}/_data/${posixRel(rel)}`.replace(/\/+/g, '/')
}

const resolveDataRelative = (item: RenamePlanItem, oldDataName?: string | null): string => {
  const dataPath = global.lx?.dataPath
  if (dataPath) {
    const rel = posixRel(path.relative(dataPath, item.newLocalPath))
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel
  }
  const oldNameNorm = posixRel(String(oldDataName || ''))
  if (oldNameNorm && oldNameNorm.endsWith(item.oldFilename)) {
    return oldNameNorm.slice(0, oldNameNorm.length - item.oldFilename.length) + item.newFilename
  }
  const userSegment = normalizeUser(item.user) === '_open' ? '_open' : item.user
  return posixRel(path.posix.join(item.folder, userSegment, item.newFilename))
}

/** 附件路径：把与音频同 stem 的 .lrc / 封面改成新 stem，扩展名保留 */
const siblingName = (name: string, oldStem: string, newStem: string): string => {
  const ext = path.extname(name)
  const stem = name.slice(0, name.length - ext.length)
  if (stem !== oldStem) return name
  return newStem + ext
}

/**
 * 云端移动/重命名（纯元数据操作，不重传字节）：
 * 1. 同目录仅改名：rename(oldRemotePath, newBase)
 * 2. 跨目录不改名：ensureDir(newRemoteDir) -> move(oldRemoteDir, newRemoteDir, [oldBase])
 * 3. 跨目录且同时改名：
 *    - 若目标目录中转名 oldBase 无冲突：ensureDir(newRemoteDir) -> move -> rename
 *    - 若目标目录已存在同名旧 oldBase（中转冲突）：先在 oldRemoteDir 内 rename
 *      （若 newBase 在 oldRemoteDir 无冲突直接改 newBase，否则改唯一临时名 .lx-mv-<8hex><ext>），
 *      再 ensureDir(newRemoteDir) -> move(oldRemoteDir, newRemoteDir, [stagedName])，
 *      若用了临时名再在 newRemoteDir 内 rename 成 newBase，彻底消除中转冲突。
 */
async function moveOrRenameRemote(
  cl: OpenListClient,
  oldRemotePath: string,
  newRemotePath: string,
  opts?: { midConflict?: boolean },
): Promise<void> {
  const oldRemoteDir = path.posix.dirname(oldRemotePath)
  const newRemoteDir = path.posix.dirname(newRemotePath)
  const oldBase = path.posix.basename(oldRemotePath)
  const newBase = path.posix.basename(newRemotePath)
  if (oldRemoteDir === newRemoteDir) {
    if (oldBase !== newBase) {
      await cl.rename(oldRemotePath, newBase)
    }
    return
  }
  if (oldBase === newBase) {
    await cl.ensureDir(newRemoteDir)
    await cl.move(oldRemoteDir, newRemoteDir, [oldBase])
    return
  }

  const midPath = path.posix.join(newRemoteDir, oldBase)
  let midConflict = opts?.midConflict
  if (midConflict === undefined) {
    midConflict = false
    try {
      await cl.getFileInfo(midPath)
      midConflict = true
    } catch (e) {
      if (!(e instanceof OpenListNotFoundError)) throw e
    }
  }

  if (!midConflict) {
    await cl.ensureDir(newRemoteDir)
    await cl.move(oldRemoteDir, newRemoteDir, [oldBase])
    await cl.rename(midPath, newBase)
    return
  }

  let newBaseInOldDir = false
  try {
    await cl.getFileInfo(path.posix.join(oldRemoteDir, newBase))
    newBaseInOldDir = true
  } catch (e) {
    if (!(e instanceof OpenListNotFoundError)) throw e
  }
  const stagedName = newBaseInOldDir
    ? `.lx-mv-${crypto.randomBytes(4).toString('hex')}${path.posix.extname(newBase)}`
    : newBase
  await cl.rename(oldRemotePath, stagedName)
  await cl.ensureDir(newRemoteDir)
  await cl.move(oldRemoteDir, newRemoteDir, [stagedName])
  if (stagedName !== newBase) {
    await cl.rename(path.posix.join(newRemoteDir, stagedName), newBase)
  }
}

/** 只读预览：计算所有待重命名项、冲突与缺失，不改动任何东西 */
export async function planCacheRename(options: RenamePlanOptions = {}): Promise<RenamePlan> {
  const limit = options.all ? Number.MAX_SAFE_INTEGER
    : Number.isFinite(options.limit) ? Math.max(0, Math.min(2000, Math.floor(options.limit!))) : 200
  const applyDirTemplate = options.applyDirTemplate === true
  const preserveManualSubPath = options.preserveManualSubPath !== false
  const renameFiles = options.renameFiles !== false
  const conflictStrategy: 'suffix' | 'skip' = options.conflictStrategy === 'suffix' ? 'suffix' : 'skip'
  const cl = options.cloud === false ? null : getClient()
  const cloudPaths = cl ? await cloudPathSet(cl) : { paths: new Set<string>(), warning: '' }
  const db = getBackupDb()
  const result: RenamePlan = {
    cloudEnabled: !!cl, warning: cloudPaths.warning, namingPatterns: {}, namingDetails: {},
    scanned: 0, ready: 0, unchanged: 0, conflicts: 0, conflictResolvedCount: 0, conflictGroups: [], missing: 0, items: [], truncated: false,
  }
  const candidates: RenamePlanItem[] = []

  for (const scope of cacheScopes(options.user)) {
    if (options.folder && scope.folder !== options.folder) continue
    const dbUser = scope.dbUser
    const pattern = getUserNamingPattern(scope.user)
    const getUserCustomNamingTemplateFn = getOptionalFileCacheFn<(user?: string) => string>('getUserCustomNamingTemplate')
    const getUserDownloadDirTemplateFn = getOptionalFileCacheFn<(user?: string) => string>('getUserDownloadDirTemplate')
    const getSubPathFn = getOptionalFileCacheFn<(songInfo: any, quality?: string, isOnlyDownload?: boolean, username?: string, dirTemplateOverride?: string, inspection?: any) => string>('getSubPath')
    const customNamingTemplate = getUserCustomNamingTemplateFn ? getUserCustomNamingTemplateFn(scope.user) : undefined
    const downloadDirTemplate = getUserDownloadDirTemplateFn ? getUserDownloadDirTemplateFn(scope.user) : undefined
    // 显式传 location 读取该位置的索引，不依赖 getUserCacheLocation 的当前值
    const items = indexManager.getAll(scope.user, scope.folder, scope.location)
    let scopeScanned = 0
    for (const item of items) {
      if (!AUDIO_EXTENSIONS.has('.' + String(item.ext || '').toLowerCase())) continue
      if (scope.folder === 'cache' && item.readThrough === true) continue
      const rawFilename = posixRel(String(item.filename || ''))
      const baseFilename = path.posix.basename(rawFilename)
      if (baseFilename.startsWith('lx-upgrade-') || rawFilename.startsWith('lx-upgrade-')) continue

      scopeScanned++
      result.scanned++
      const rawItem = item as any
      const songInfo = {
        id: item.id, songmid: item.songmid || item.id, name: item.name, singer: item.singer,
        source: item.source, sourceName: rawItem.sourceName, quality: item.quality, albumName: item.album, albumId: item.albumId,
        albumArtist: rawItem.albumArtist, track: rawItem.track, disc: rawItem.disc, year: rawItem.year,
        genre: rawItem.genre, language: rawItem.language, company: rawItem.company,
        bitrate: item.bitrate, sampleRate: item.sampleRate, bitDepth: item.bitDepth,
        ext: item.ext, img: item.img, interval: item.interval,
      }
      const itemInspection = {
        bitrate: item.bitrate,
        sampleRate: item.sampleRate,
        bitDepth: item.bitDepth,
        extension: item.ext,
        audioContainer: rawItem.audioContainer,
      }
      const oldFilename = rawFilename
      const oldDirFromFilename = path.posix.dirname(oldFilename)
      const oldSubPath = normalizeSubPath(
        item.subPath !== undefined && item.subPath !== ''
          ? item.subPath
          : (oldDirFromFilename === '.' ? '' : oldDirFromFilename),
      )
      const shouldApplyDirTemplate = applyDirTemplate
        && scope.folder === 'music'
        && !(preserveManualSubPath && Boolean(item.manualSubPath))
      const newSubPath = shouldApplyDirTemplate && getSubPathFn
        ? normalizeSubPath(getSubPathFn(songInfo, item.quality, true, scope.user, undefined, itemInspection))
        : oldSubPath

      const newBaseName = renameFiles
        ? getFileName(songInfo, item.quality, scope.folder === 'music', scope.user, undefined, { subPath: newSubPath, inspection: itemInspection })
        : fileStem(baseFilename)
      const newFilename = newSubPath
        ? posixRel(path.posix.join(newSubPath, `${newBaseName}.${item.ext}`))
        : `${newBaseName}.${item.ext}`
      const dir = scope.dir
      const oldLocalPath = path.join(dir, oldFilename)
      const newLocalPath = path.join(dir, newFilename)
      const oldRemotePath = remoteFor(dbUser, scope.folder, oldFilename)
      const newRemotePath = remoteFor(dbUser, scope.folder, newFilename)
      const oldStem = path.basename(oldFilename, path.extname(oldFilename))
      const newStem = path.basename(newFilename, path.extname(newFilename))

      let newLyricFilename: string | undefined
      let oldLyricFilename: string | undefined
      if (item.lyricFilename) {
        oldLyricFilename = posixRel(item.lyricFilename)
        const lyricBase = path.posix.basename(oldLyricFilename)
        const renamed = siblingName(lyricBase, oldStem, newStem)
        if (fileStem(lyricBase) === oldStem) {
          newLyricFilename = newSubPath
            ? posixRel(path.posix.join(newSubPath, renamed))
            : renamed
        } else {
          const lyricDir = path.posix.dirname(oldLyricFilename)
          newLyricFilename = lyricDir === '.' ? renamed : posixRel(path.posix.join(lyricDir, renamed))
        }
      } else if (!isSharedCoverFile(`${oldStem}.lrc`)) {
        // 识别磁盘上与音频同 stem 的未索引孤儿 .lrc，一并纳入迁移计划
        const orphanLrcLocal = path.join(path.dirname(oldLocalPath), `${oldStem}.lrc`)
        if (fs.existsSync(orphanLrcLocal)) {
          oldLyricFilename = oldSubPath
            ? posixRel(path.posix.join(oldSubPath, `${oldStem}.lrc`))
            : `${oldStem}.lrc`
          newLyricFilename = newSubPath
            ? posixRel(path.posix.join(newSubPath, `${newStem}.lrc`))
            : `${newStem}.lrc`
        }
      }

      // 备份记录：优先按本地路径命中，否则按远端路径命中
      let row = getBackupByLocalPath(dbUser, scope.folder, oldLocalPath)
      if (!row) {
        row = (db.prepare(`SELECT * FROM openlist_backup_files WHERE user = ? AND folder_type = ?
          AND remote_path = ? AND deleted_at IS NULL LIMIT 1`).get(dbUser, scope.folder, oldRemotePath) as any) || null
      }
      const attachments = row ? listAttachments(row.id) : []
      const newRemoteDir = path.posix.dirname(newRemotePath)
      const newLocalDir = path.dirname(newLocalPath)
      const attachmentRenames = attachments.flatMap(att => {
        const attName = path.posix.basename(att.remote_path)
        if (!ATTACHMENT_EXTENSIONS.has(path.extname(attName).toLowerCase())) return []
        // 目录级共享封面（cover.* / folder.* / front.*）绝不随单曲移动或改名
        if (isSharedCoverFile(attName)) return []
        if (fileStem(attName) !== oldStem) return []
        const nextName = newStem + path.extname(attName)
        const nextRemotePath = path.posix.join(newRemoteDir, nextName)
        const nextLocalPath = att.local_path ? path.join(newLocalDir, nextName) : null
        if (nextRemotePath === att.remote_path && (!att.local_path || nextLocalPath === att.local_path)) return []
        return [{
          id: att.id,
          oldRemotePath: att.remote_path,
          newRemotePath: nextRemotePath,
          newName: nextName,
          oldLocalPath: att.local_path,
          newLocalPath: nextLocalPath,
        }]
      })

      const entry: RenamePlanItem = {
        user: scope.user, folder: scope.folder, location: scope.location, dir,
        songId: item.id, name: item.name, singer: item.singer, source: item.source,
        quality: item.quality || 'unknown', namingPattern: pattern,
        oldSubPath, newSubPath,
        oldFilename, newFilename, oldLocalPath, newLocalPath, oldRemotePath, newRemotePath,
        oldLyricFilename, newLyricFilename,
        backupRowId: row?.id ?? null, attachmentCount: attachmentRenames.length,
        attachments: attachmentRenames,
        status: 'ready', cloud: cl ? 'pending' : 'disabled',
      }

      if (newFilename === oldFilename) {
        // 已是目标格式，但备份库/云端可能残留旧名（上次执行中断）：仍需修正，便于重跑收敛
        if (row && (row.local_path !== newLocalPath || row.remote_path !== newRemotePath)) {
          entry.oldLocalPath = row.local_path
          entry.oldRemotePath = row.remote_path
        } else {
          entry.status = 'unchanged'
        }
      }
      if (entry.status === 'ready') {
        const localOld = fs.existsSync(entry.oldLocalPath)
        const localNew = fs.existsSync(entry.newLocalPath)
        if (!localOld && !localNew) {
          entry.status = 'missing-local'
          entry.reason = '本地文件不存在'
        } else if (localOld && localNew) {
          entry.status = 'conflict'
          entry.reason = '目标文件名已被占用'
        } else if (cl && cloudPaths.paths.has(newRemotePath) && cloudPaths.paths.has(oldRemotePath)) {
          entry.status = 'conflict'
          entry.reason = '云端目标文件名已被占用'
        }
      }
      candidates.push(entry)
    }
    if (scopeScanned > 0) {
      result.namingPatterns[scope.user] = pattern
      result.namingDetails![scope.user] = {
        pattern,
        ...(customNamingTemplate !== undefined ? { customNamingTemplate } : {}),
        ...(downloadDirTemplate !== undefined ? { downloadDirTemplate } : {}),
      }
    }
  }

  // 同一目录下多个索引项映射到同一目标名时的冲突处理：
  // - conflictStrategy === 'suffix': 自动追加 (ID) 后缀避免覆盖
  // - conflictStrategy === 'skip': 全部标为 conflict 并汇总到 conflictGroups
  const targetCounts = new Map<string, number>()
  const makeTargetKey = (item: RenamePlanItem) =>
    (item.user + '/' + item.location + '/' + item.folder + '/' + item.newLocalPath).toLowerCase()

  for (const item of candidates) {
    if (item.status !== 'ready') continue
    const key = makeTargetKey(item)
    targetCounts.set(key, (targetCounts.get(key) || 0) + 1)
  }

  const applySuffixToPlanItem = (item: RenamePlanItem): boolean => {
    const ext = path.posix.extname(item.newFilename)
    const oldBase = path.posix.basename(item.newFilename, ext)
    const safeId = sanitizePathSegment(item.songId || 'dup', 48) || 'dup'
    const suffix = ` (${safeId})`
    if (oldBase.endsWith(suffix)) return false
    const maxBaseBytes = Math.max(16, MAX_SEGMENT_BYTES - Buffer.byteLength(suffix, 'utf8'))
    const nextBase = `${truncateUtf8Bytes(oldBase, maxBaseBytes)}${suffix}`
    const nextFilename = item.newSubPath
      ? posixRel(path.posix.join(item.newSubPath, `${nextBase}${ext}`))
      : `${nextBase}${ext}`
    const nextLocalPath = path.join(item.dir || '', nextFilename)
    const nextRemoteDir = path.posix.dirname(item.newRemotePath)
    const nextRemotePath = nextRemoteDir === '.' ? `${nextBase}${ext}` : path.posix.join(nextRemoteDir, `${nextBase}${ext}`)

    const oldNewStem = path.basename(item.newFilename, path.extname(item.newFilename))
    const nextStem = path.basename(nextFilename, path.extname(nextFilename))

    item.newFilename = nextFilename
    item.newLocalPath = nextLocalPath
    item.newRemotePath = nextRemotePath
    if (item.newLyricFilename) {
      const lrcDir = path.posix.dirname(item.newLyricFilename)
      const lrcBase = path.posix.basename(item.newLyricFilename)
      const nextLrcBase = fileStem(lrcBase) === oldNewStem ? `${nextStem}${path.posix.extname(lrcBase)}` : lrcBase
      item.newLyricFilename = lrcDir === '.' ? nextLrcBase : posixRel(path.posix.join(lrcDir, nextLrcBase))
    }
    if (item.attachments?.length) {
      const nextRemoteDir = path.posix.dirname(nextRemotePath)
      const nextLocalDir = path.dirname(nextLocalPath)
      item.attachments = item.attachments.map(att => {
        const nextName = fileStem(att.newName) === oldNewStem ? `${nextStem}${path.extname(att.newName)}` : att.newName
        return {
          ...att,
          newName: nextName,
          newRemotePath: path.posix.join(nextRemoteDir, nextName),
          newLocalPath: att.oldLocalPath ? path.join(nextLocalDir, nextName) : null,
        }
      })
    }
    item.conflictResolved = true
    item.reason = `自动追加防重名后缀 (${safeId})`
    return true
  }

  if (conflictStrategy === 'suffix') {
    for (const item of candidates) {
      if (item.status === 'ready' && (targetCounts.get(makeTargetKey(item)) || 0) > 1) {
        applySuffixToPlanItem(item)
      } else if (item.status === 'conflict' && item.reason === '目标文件名已被占用') {
        applySuffixToPlanItem(item)
        item.status = 'ready'
      }
    }
    const postCounts = new Map<string, number>()
    for (const item of candidates) {
      if (item.status !== 'ready') continue
      if (item.newFilename === item.oldFilename) {
        item.status = 'unchanged'
        continue
      }
      if (fs.existsSync(item.oldLocalPath) && fs.existsSync(item.newLocalPath)
        && item.oldLocalPath.toLowerCase() !== item.newLocalPath.toLowerCase()) {
        item.status = 'conflict'
        item.reason = '追加后缀后目标文件名仍被占用'
        continue
      }
      const key = makeTargetKey(item)
      postCounts.set(key, (postCounts.get(key) || 0) + 1)
    }
    for (const item of candidates) {
      if (item.status !== 'ready') continue
      if ((postCounts.get(makeTargetKey(item)) || 0) > 1) {
        item.status = 'conflict'
        item.reason = '追加后缀后仍存在同目标冲突'
      }
    }
  } else {
    for (const item of candidates) {
      if (item.status !== 'ready') continue
      const key = makeTargetKey(item)
      if ((targetCounts.get(key) || 0) > 1) {
        item.status = 'conflict'
        item.reason = '多首歌曲映射到同一文件名'
      }
    }
  }

  const conflictGroupMap = new Map<string, RenameConflictGroup>()
  for (const item of candidates) {
    if (item.status === 'ready') {
      result.ready++
      if (item.conflictResolved) result.conflictResolvedCount = (result.conflictResolvedCount || 0) + 1
    } else if (item.status === 'unchanged') result.unchanged++
    else if (item.status === 'conflict') {
      result.conflicts++
      const gk = `${item.folder}::${item.newFilename.toLowerCase()}`
      if (!conflictGroupMap.has(gk)) {
        conflictGroupMap.set(gk, { targetFilename: item.newFilename, folder: item.folder, items: [] })
      }
      conflictGroupMap.get(gk)!.items.push({
        songId: item.songId,
        name: item.name,
        singer: item.singer,
        source: item.source,
        quality: item.quality,
        oldFilename: item.oldFilename,
        reason: item.reason,
      })
    } else result.missing++
    if (result.items.length < limit) result.items.push(item)
    else result.truncated = true
  }
  result.conflictGroups = Array.from(conflictGroupMap.values())
  return result
}

/**
 * 手动执行：逐项幂等，任何一步失败都不改动其余文件。
 *
 * 与同步/校验互斥执行：改名必然经过「云端已改 → 本地已改 → 备份库未改」的短窗口，
 * 此时若同步引擎扫描本地目录，会把新文件名当成新文件插入重复记录并再上传一份。
 * 因此开工前拒绝重叠任务，并在整个执行期间占用互斥闸门，阻止新的同步/校验插入。
 */
export async function applyCacheRename(options: RenameApplyOptions = {}): Promise<RenameResult> {
  if (isOpenlistBusy() || isTaskRunning()) throw new Error('OpenList 正在同步或校验，请等待完成后再执行改名')
  if (options.cloud !== false && getClient() && typeof probeOpenlistConnection === 'function') {
    const conn = await probeOpenlistConnection()
    if (conn.state !== 'online') {
      throw new Error(`OpenList 当前离线或不可达（${conn.message || conn.state}），请待连接恢复在线后再执行同步重命名`)
    }
  }
  return runExclusive(() => applyCacheRenameExclusive(options))
}

async function applyCacheRenameExclusive(options: RenameApplyOptions): Promise<RenameResult> {
  const plan = await planCacheRename({ ...options, all: true })
  const cl = options.cloud === false ? null : getClient()
  const db = getBackupDb()
  const out: RenameResult = { renamed: 0, skipped: 0, failed: 0, conflicts: 0, cloudRenamed: 0, dbUpdated: 0, items: [], moves: [] }
  const mutationsByScope = new Map<string, { user: string, folder: 'cache' | 'music', dir: string, items: FileMutationItem[] }>()
  const pushMutation = (user: string, folder: 'cache' | 'music', dir: string, entry: FileMutationItem) => {
    const key = `${user}\u0000${folder}\u0000${dir}`
    let bucket = mutationsByScope.get(key)
    if (!bucket) {
      bucket = { user, folder, dir, items: [] }
      mutationsByScope.set(key, bucket)
    }
    bucket.items.push(entry)
  }
  const record = (item: RenamePlanItem, status: 'ok' | 'failed' | 'conflict', reason?: string) => {
    out.items.push({ user: item.user, folder: item.folder, oldFilename: item.oldFilename, newFilename: item.newFilename, status, reason })
  }

  for (const item of plan.items) {
    if (item.status === 'unchanged') { out.skipped++; continue }
    if (item.status === 'conflict' || item.status === 'missing-local') {
      out.conflicts++
      record(item, 'conflict', item.reason)
      continue
    }
    try {
      const localOld = fs.existsSync(item.oldLocalPath)
      const localNew = fs.existsSync(item.newLocalPath)
      if (localOld && localNew) { out.conflicts++; record(item, 'conflict', '目标文件名已被占用'); continue }

      // 检查统一数据备份记录（_system / data），便于与主记录一起同步云端与 DB
      const dataRow = getBackupByLocalPath('_system', 'data', item.oldLocalPath)
      const dataSync = dataRow ? (() => {
        const newDataName = resolveDataRelative(item, dataRow.name)
        const newDataRemotePath = cl ? cl.resolveRemotePath('_data/' + newDataName) : remoteForData(newDataName)
        const oldStem = path.basename(item.oldFilename, path.extname(item.oldFilename))
        const newStem = path.basename(item.newFilename, path.extname(item.newFilename))
        const newDataRemoteDir = path.posix.dirname(newDataRemotePath)
        const newLocalDir = path.dirname(item.newLocalPath)
        const dataAttachments = listAttachments(dataRow.id).flatMap(att => {
          const attName = path.posix.basename(att.remote_path)
          if (!ATTACHMENT_EXTENSIONS.has(path.extname(attName).toLowerCase())) return []
          if (isSharedCoverFile(attName)) return []
          if (fileStem(attName) !== oldStem) return []
          const nextName = newStem + path.extname(attName)
          const nextRemotePath = path.posix.join(newDataRemoteDir, nextName)
          const nextLocalPath = att.local_path ? path.join(newLocalDir, nextName) : null
          if (nextRemotePath === att.remote_path && (!att.local_path || nextLocalPath === att.local_path)) return []
          return [{
            id: att.id,
            oldRemotePath: att.remote_path,
            newRemotePath: nextRemotePath,
            newName: nextName,
            oldLocalPath: att.local_path,
            newLocalPath: nextLocalPath,
          }]
        })
        return { row: dataRow, newName: newDataName, newRemotePath: newDataRemotePath, attachments: dataAttachments }
      })() : null

      // 1) 云端先行：音频、同 stem 附件及统一数据备份（_data/...）全部采用元数据 move/rename；
      //    失败则不改本地/数据库，保持三者一致。
      //    先统一检查占用，再统一执行，避免改到一半留下冲突；重跑时已改过的项 old 不存在，自动跳过。
      let cloudConflict = ''
      if (cl && item.cloud === 'pending') {
        const cloudOps: Array<{ oldPath: string, newPath: string, newName: string }> = []
        if (item.oldRemotePath && item.oldRemotePath !== item.newRemotePath) {
          cloudOps.push({ oldPath: item.oldRemotePath, newPath: item.newRemotePath, newName: path.posix.basename(item.newRemotePath) })
        }
        for (const att of item.attachments) {
          if (att.oldRemotePath !== att.newRemotePath) {
            cloudOps.push({ oldPath: att.oldRemotePath, newPath: att.newRemotePath, newName: att.newName })
          }
        }
        if (dataSync) {
          if (dataSync.row.remote_path && dataSync.row.remote_path !== dataSync.newRemotePath) {
            cloudOps.push({
              oldPath: dataSync.row.remote_path,
              newPath: dataSync.newRemotePath,
              newName: path.posix.basename(dataSync.newRemotePath),
            })
          }
          for (const att of dataSync.attachments) {
            if (att.oldRemotePath !== att.newRemotePath) {
              cloudOps.push({ oldPath: att.oldRemotePath, newPath: att.newRemotePath, newName: att.newName })
            }
          }
        }

        const pending: Array<{ oldPath: string, newPath: string, newName: string, midConflict?: boolean }> = []
        for (const op of cloudOps) {
          const oldDir = path.posix.dirname(op.oldPath)
          const newDir = path.posix.dirname(op.newPath)
          const oldBase = path.posix.basename(op.oldPath)
          const newBase = path.posix.basename(op.newPath)
          const isCrossDirAndRename = oldDir !== newDir && oldBase !== newBase
          const midPath = isCrossDirAndRename ? path.posix.join(newDir, oldBase) : ''

          let oldExists = false
          try { await cl.getFileInfo(op.oldPath); oldExists = true } catch (e) {
            if (!(e instanceof OpenListNotFoundError)) throw e
          }
          let newExists = false
          try { await cl.getFileInfo(op.newPath); newExists = true } catch (e) {
            if (!(e instanceof OpenListNotFoundError)) throw e
          }

          if (!oldExists) {
            // 跨目录+改名若上次在 move 后、rename 前中断，重跑时可从中间路径继续收敛
            if (isCrossDirAndRename && !newExists && midPath) {
              let midExists = false
              try { await cl.getFileInfo(midPath); midExists = true } catch (e) {
                if (!(e instanceof OpenListNotFoundError)) throw e
              }
              if (midExists) {
                pending.push({ oldPath: midPath, newPath: op.newPath, newName: op.newName })
              }
            }
            continue
          }
          if (newExists) { cloudConflict = '云端目标文件名已被占用：' + op.newName; break }
          let midConflict = false
          if (isCrossDirAndRename && midPath) {
            try { await cl.getFileInfo(midPath); midConflict = true } catch (e) {
              if (!(e instanceof OpenListNotFoundError)) throw e
            }
          }
          pending.push({ ...op, midConflict })
        }
        if (cloudConflict) { out.conflicts++; record(item, 'conflict', cloudConflict); continue }
        for (const op of pending) {
          await moveOrRenameRemote(cl, op.oldPath, op.newPath, { midConflict: op.midConflict })
          out.cloudRenamed++
        }
      }

      // 2) 本地：音频 + .lrc（含孤儿 .lrc）+ 外部封面缓存
      const movedLyrics = new Map<string, { oldFilename: string, newFilename: string, oldLocalPath: string, newLocalPath: string }>()
      const baseDir = item.dir || path.dirname(item.oldLocalPath)
      if (localOld) {
        const targetDir = path.dirname(item.newLocalPath)
        if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true })
        const oldStats = fs.statSync(item.oldLocalPath)
        fs.renameSync(item.oldLocalPath, item.newLocalPath)
        const newStats = fs.statSync(item.newLocalPath)
        migrateCoverCacheOnRename(item.oldFilename, item.newFilename, item.user, oldStats, newStats)
        if (item.oldLyricFilename && item.newLyricFilename && item.oldLyricFilename !== item.newLyricFilename) {
          const oldLrc = path.join(baseDir, item.oldLyricFilename)
          const newLrc = path.join(baseDir, item.newLyricFilename)
          if (fs.existsSync(oldLrc) && !fs.existsSync(newLrc)) {
            if (!fs.existsSync(path.dirname(newLrc))) fs.mkdirSync(path.dirname(newLrc), { recursive: true })
            fs.renameSync(oldLrc, newLrc)
            movedLyrics.set(oldLrc, {
              oldFilename: item.oldLyricFilename,
              newFilename: item.newLyricFilename,
              oldLocalPath: oldLrc,
              newLocalPath: newLrc,
            })
          }
        } else {
          // 兜底：若磁盘上存在与音频同 stem 的孤儿 .lrc 且非共享封面名，一并跟随移动
          const oldStem = path.basename(item.oldFilename, path.extname(item.oldFilename))
          const newStem = path.basename(item.newFilename, path.extname(item.newFilename))
          if (!isSharedCoverFile(`${oldStem}.lrc`)) {
            const oldLrc = path.join(path.dirname(item.oldLocalPath), `${oldStem}.lrc`)
            const newLrc = path.join(path.dirname(item.newLocalPath), `${newStem}.lrc`)
            if (oldLrc !== newLrc && fs.existsSync(oldLrc) && !fs.existsSync(newLrc)) {
              if (!fs.existsSync(path.dirname(newLrc))) fs.mkdirSync(path.dirname(newLrc), { recursive: true })
              fs.renameSync(oldLrc, newLrc)
              movedLyrics.set(oldLrc, {
                oldFilename: posixRel(path.relative(baseDir, oldLrc)),
                newFilename: posixRel(path.relative(baseDir, newLrc)),
                oldLocalPath: oldLrc,
                newLocalPath: newLrc,
              })
            }
          }
        }
      }

      // 3) 备份库：主记录 + 本地文件登记 + 附件 + 统一数据备份记录
      let rowUpdated = false
      if (item.backupRowId) {
        const row = db.prepare('SELECT * FROM openlist_backup_files WHERE id = ?').get(item.backupRowId) as any
        if (row) {
          let metadata = ''
          try {
            const parsed = JSON.parse(row.cache_metadata || '{}')
            parsed.filename = item.newFilename
            parsed.subPath = item.newSubPath
            if (item.newLyricFilename) parsed.lyricFilename = item.newLyricFilename
            metadata = JSON.stringify(parsed)
          } catch { metadata = row.cache_metadata || '' }
          db.prepare(`UPDATE openlist_backup_files SET local_path = ?, remote_path = ?, name = ?, cache_metadata = ?, updated_at = ? WHERE id = ?`)
            .run(item.newLocalPath, item.newRemotePath, path.basename(item.newLocalPath), metadata, Date.now(), row.id)
          db.prepare(`UPDATE openlist_local_files SET local_path = ?, filename = ?, updated_at = ? WHERE user = ? AND local_path = ?`)
            .run(item.newLocalPath, path.basename(item.newLocalPath), Date.now(), row.user, row.local_path)

          for (const att of item.attachments) {
            db.prepare('UPDATE openlist_backup_attachments SET local_path = ?, remote_path = ?, updated_at = ? WHERE id = ?')
              .run(att.newLocalPath ?? att.oldLocalPath, att.newRemotePath, Date.now(), att.id)
            // 本地附件文件（如 .lrc）与音频同 stem，随音频一起移动/改名
            if (att.oldLocalPath && att.newLocalPath && att.oldLocalPath !== att.newLocalPath && fs.existsSync(att.oldLocalPath) && !fs.existsSync(att.newLocalPath)) {
              fs.mkdirSync(path.dirname(att.newLocalPath), { recursive: true })
              fs.renameSync(att.oldLocalPath, att.newLocalPath)
              if (path.extname(att.newLocalPath).toLowerCase() === '.lrc') {
                movedLyrics.set(att.oldLocalPath, {
                  oldFilename: posixRel(path.relative(baseDir, att.oldLocalPath)),
                  newFilename: posixRel(path.relative(baseDir, att.newLocalPath)),
                  oldLocalPath: att.oldLocalPath,
                  newLocalPath: att.newLocalPath,
                })
              }
            }
          }
          rowUpdated = true
        }
      }

      if (dataSync) {
        db.prepare(`UPDATE openlist_backup_files SET local_path = ?, remote_path = ?, name = ?, cache_metadata = ?, updated_at = ? WHERE id = ?`)
          .run(item.newLocalPath, dataSync.newRemotePath, dataSync.newName, dataSync.row.cache_metadata || '', Date.now(), dataSync.row.id)
        for (const att of dataSync.attachments) {
          db.prepare('UPDATE openlist_backup_attachments SET local_path = ?, remote_path = ?, updated_at = ? WHERE id = ?')
            .run(att.newLocalPath ?? att.oldLocalPath, att.newRemotePath, Date.now(), att.id)
          if (att.oldLocalPath && att.newLocalPath && att.oldLocalPath !== att.newLocalPath && fs.existsSync(att.oldLocalPath) && !fs.existsSync(att.newLocalPath)) {
            fs.mkdirSync(path.dirname(att.newLocalPath), { recursive: true })
            fs.renameSync(att.oldLocalPath, att.newLocalPath)
          }
        }
        rowUpdated = true
      }

      if (rowUpdated) out.dbUpdated++

      // 清理因跨目录移动留下的空父目录（绝不删除 scope 根目录）
      const cleanEmptyParentDirsFn = getOptionalFileCacheFn<(filePath: string, rootDir: string) => void>('cleanEmptyParentDirs')
      if (item.dir && item.oldLocalPath !== item.newLocalPath && cleanEmptyParentDirsFn) {
        cleanEmptyParentDirsFn(item.oldLocalPath, item.dir)
      }

      // 4) 本地缓存索引：直接改引用再 save，避免 update 重建 key 导致旧条目残留
      const index = indexManager.getAll(item.user, item.folder, item.location)
      const indexItem = index.find(i => i.filename === item.oldFilename || i.filename === item.newFilename)
      if (indexItem) {
        indexItem.filename = item.newFilename
        indexItem.subPath = item.newSubPath
        if (item.newLyricFilename) indexItem.lyricFilename = item.newLyricFilename
        indexManager.save(item.user, item.folder, item.location)
      }

      if (item.oldFilename !== item.newFilename) {
        out.moves.push({
          user: item.user,
          folder: item.folder,
          location: item.location,
          dir: baseDir,
          oldFilename: item.oldFilename,
          newFilename: item.newFilename,
          oldLocalPath: item.oldLocalPath,
          newLocalPath: item.newLocalPath,
        })
        pushMutation(item.user, item.folder, baseDir, {
          oldFilename: item.oldFilename,
          newFilename: item.newFilename,
          oldLocalPath: item.oldLocalPath,
          newLocalPath: item.newLocalPath,
          oldSubPath: item.oldSubPath,
          newSubPath: item.newSubPath,
          isLyric: false,
        })
      }
      for (const lrc of movedLyrics.values()) {
        pushMutation(item.user, item.folder, baseDir, {
          oldFilename: lrc.oldFilename,
          newFilename: lrc.newFilename,
          oldLocalPath: lrc.oldLocalPath,
          newLocalPath: lrc.newLocalPath,
          oldSubPath: item.oldSubPath,
          newSubPath: item.newSubPath,
          isLyric: true,
        })
      }

      out.renamed++
      record(item, 'ok')
    } catch (e: any) {
      out.failed++
      record(item, 'failed', String(e?.message || e))
    }
  }

  // 5) 保护 Subsonic 本地曲目 local_uuid 并刷新各受影响用户的 catalog
  const movesByScope = new Map<string, { user: string, dir: string, moves: Array<{ oldFilename: string, newFilename: string }> }>()
  for (const m of out.moves) {
    if (!m.dir) continue
    const key = `${m.user}\u0000${m.dir}`
    let bucket = movesByScope.get(key)
    if (!bucket) {
      bucket = { user: m.user, dir: m.dir, moves: [] }
      movesByScope.set(key, bucket)
    }
    bucket.moves.push({ oldFilename: m.oldFilename, newFilename: m.newFilename })
  }
  for (const { user, dir, moves } of movesByScope.values()) {
    safeRelocateLocalTracks(user, dir, moves)
  }

  // 6) 通过统一文件变更总线通知 WebDAV 等下游订阅者同步移动音频与 .lrc
  for (const { user, folder, dir, items } of mutationsByScope.values()) {
    if (!items.length) continue
    emitFileMutation({
      kind: 'moved',
      username: user,
      folder,
      dir,
      source: 'openlistRenameSync',
      items,
    })
  }

  return out
}
