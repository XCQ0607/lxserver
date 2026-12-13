/**
 * OpenList 音频备份 / 同步管理器
 * 衔接：fileCache 落盘钩子 -> 按 per-user 配置判定是否上传 -> 上传(OpenListClient) -> 写入 SQLite。
 *
 * 四种同步模式（按「用户 + 目录」条目独立设置，字段 userBackups[].mode）：
 *  - upload-delete : 上传完成 verified 后删除本地副本，并注销缓存索引（避免应用误判本地仍在）
 *  - upload        : 仅上传，保留本地副本
 *  - sync          : 双向同步（本地新增->上传；远端新增->下载并补缓存；任一侧删除->另一侧级联；同名冲突较新者优先）
 *  - download      : 仅从 OpenList 拉取到本地并补缓存（本地为主，远端有更新时覆盖）
 *
 * 状态机：pending -> uploading -> completed -> verified（失败记 failed，删除记 deleted）。
 * 纯路径（不含域名/URL）存库，供后续定位与下载使用。
 */
import { openlistError } from './openlistErrors'
import path from 'node:path'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { hashBackupFile, backupFileVersion } from '@/utils/backupFiles'
import { prepareIntegrity, startIntegrity, integrityStatus as getIntegrityStatus, cancelIntegrity, type IntegrityFile } from './openlistIntegrity'
export { cancelIntegrity }
export function integrityStatus() {
  const context = integrityContext()
  return getIntegrityStatus(context.files, context.source)
}
import { metadataBaseline, metadataObservations, recordRemoteObservation, metadataStatus, startMetadata, cancelMetadata } from './openlistMetadata'
import { createLocalChangedChecker } from './openlistLocalChange'
import { createSyncThrottle } from './openlistSyncThrottle'
import { isTaskRunning, runExclusive } from './openlistTaskLock'
export { cancelMetadata }
function metadataSource() { const cfg = getConfig(); return crypto.createHash('sha256').update(JSON.stringify([cfg.endpoint, cfg.root.replace(/\\/g, '/').replace(/\/+$/, '') || '/', cfg.username, cfg.token || cfg.password])).digest('hex') }
let connectionSource = ''
let connection = { state: 'unknown', checkedAt: 0, lastSuccessAt: 0, nextProbeAt: 0, failures: 0, message: '尚未探测连接' }
let connectionProbe: Promise<ReturnType<typeof getOpenlistConnection>> | null = null
export function getOpenlistConnection() {
  const source = metadataSource()
  if (connectionSource !== source) {
    connectionSource = source
    connection = { state: 'unknown', checkedAt: 0, lastSuccessAt: 0, nextProbeAt: 0, failures: 0, message: '尚未探测连接' }
  }
  return { ...connection, enabled: getConfig().enable, checking: verifyRunning }
}
export async function probeOpenlistConnection() {
  getOpenlistConnection()
  if (connectionProbe) return connectionProbe
  const source = connectionSource, cl = getClient()
  if (!cl) return { ...getOpenlistConnection(), state: 'disabled', message: 'OpenList 未启用或连接未配置' }
  connectionProbe = (async () => {
    try {
      await cl.testConnection(10000)
      if (source === metadataSource()) connection = { state: 'online', checkedAt: Date.now(), lastSuccessAt: Date.now(), nextProbeAt: 0, failures: 0, message: '连接正常，可访问配置的备份目录' }
    } catch (error: any) {
      if (source === metadataSource()) {
        const detail = String(error?.message || error)
        const auth = ['auth', 'permission'].includes(openlistError(error).code)
        const failures = connection.failures + 1
        connection = { ...connection, state: auth ? 'auth_error' : 'unavailable', checkedAt: Date.now(), failures,
          nextProbeAt: Date.now() + Math.min(300000, 30000 * 2 ** Math.min(failures - 1, 4)),
          message: auth ? '认证或访问权限异常，请检查账号、令牌和目录权限' : '暂时无法访问 OpenList，请检查服务、网络或备份目录' }
      }
    }
    return getOpenlistConnection()
  })()
  try { return await connectionProbe } finally { connectionProbe = null }
}
async function connectionReady(cl: OpenListClient): Promise<boolean> {
  if (cl !== getClient() || !getConfig().enable) return false
  const health = getOpenlistConnection()
  if (health.nextProbeAt > Date.now()) return false
  if (health.state === 'online' && Date.now() - health.checkedAt < 15000) return true
  return (await probeOpenlistConnection()).state === 'online'
}
async function pauseConnection(error: any, cl: OpenListClient): Promise<boolean> {
  if (!openlistError(error).connection) return false
  await probeOpenlistConnection()
  return cl !== getClient() || getOpenlistConnection().state !== 'online'
}
function observeRemote(row: any, info?: { size?: number; modified?: string }, error?: any) { recordRemoteObservation(metadataSource(), row, info, error) }
export function openlistMetadataStatus() { const root = getConfig().root.replace(/\/+$/, '') + '/'; return { ...metadataStatus(metadataSource()), total: listAllBackups().filter(row => !row.deleted_at && row.remote_path.startsWith(root)).length } }
export async function startOpenlistMetadata(options: { target?: string; ids?: number[] }) {
  if (!options || !['local', 'remote', 'both'].includes(options.target || '')) throw new Error('检查位置无效')
  if (options.ids !== undefined && (!Array.isArray(options.ids) || !options.ids.length || options.ids.some(id => !Number.isSafeInteger(id) || id <= 0))) throw new Error('记录范围无效')
  if (options.target !== 'local' && (await probeOpenlistConnection()).state !== 'online') throw new Error(getOpenlistConnection().message)
  const ids = options.ids ? new Set(options.ids) : null
  const cl = getClient(), root = getConfig().root.replace(/\/+$/, '') + '/'
  const rows = listAllBackups().filter(row => !row.deleted_at && (!ids || ids.has(row.id)) && row.remote_path.startsWith(root))
  const source = metadataSource()
  return startMetadata(source, rows, options.target!, cl, async () => {
    if (source !== metadataSource() || !getConfig().enable) throw new Error('连接配置已变化，请重新开始检查')
    const status = getOpenlistConnection()
    return status.nextProbeAt > Date.now() ? false : (await probeOpenlistConnection()).state === 'online'
  })
}
function integrityContext() {
  const cl = getClient()
  if (!cl) throw new Error('OpenList 未启用')
  const source = JSON.stringify([getConfig().endpoint, cl.resolveRemotePath('')])
  const observations = metadataObservations(metadataSource())
  const files = new Map<string, IntegrityFile>()
  for (const row of listAllBackups()) {
    if (row.deleted_at || !['completed', 'verified'].includes(row.status) || !row.remote_path.startsWith(cl.resolveRemotePath(''))) continue
    if (row.folder_type === 'data' && (row.name || '').split('/').some((segment: string) => segment.toLowerCase() === 'test-evidence')) continue
    const observation = observations(row.remote_path)
    const changedAt = observation?.baseline === JSON.stringify([row.size, row.local_hash, row.remote_mtime]) ? observation.changedAt : undefined
    const type = row.folder_type === 'data' ? backupType(row.name || '') || 'system' : row.folder_type
    files.set(row.remote_path, { key: String(row.id), name: row.name || path.basename(row.remote_path), remote: row.remote_path, user: displayBackupUser(row), type, size: row.size || 0, hash: row.local_hash, version: String(row.remote_mtime), changedAt })
    for (const att of listAttachments(row.id)) {
      if (att.deleted_at || !['completed', 'verified'].includes(att.status) || !att.remote_path.startsWith(cl.resolveRemotePath(''))) continue
      files.set(att.remote_path, { key: 'a:' + att.id, name: path.posix.basename(att.remote_path), remote: att.remote_path, user: att.user === '_system' ? displayBackupUser(row) : att.user, type, size: att.size || 0, hash: att.local_hash, version: String(att.updated_at) })
    }
  }
  return { cl, source, files: [...files.values()].sort((a, b) => a.remote.localeCompare(b.remote)) }
}
export function prepareOpenlistIntegrity(options: { type?: string; user?: string; scope?: string }) {
  const context = integrityContext()
  return prepareIntegrity(context.files, context.source, options)
}
export function startOpenlistIntegrity(token: string) {
  if (syncJob || verifyRunning || manualTransfers || activeUploads || uploadQueue.length) throw new Error('OpenList 正在同步或检查，请稍后校验')
  const context = integrityContext(), release = beginCloudRestore()
  manualTransfers++
  const done = () => { manualTransfers--; release() }
  try { return startIntegrity(context.cl, context.files, context.source, token, done) } catch (e) { done(); throw e }
}
import { executeRestoreTransaction, listRestoreTasks, readRestoreTask, cancelRestoreTask, rollbackRestoreTask as rollbackTask, deleteRestoreTask, createPendingRestoreTask, failRestoreTask, type RestoreFile } from './openlistRestoreTasks'
import { markRestoreDependencies, mergeRestoreDependency } from '../backup/restoreDependencies'
import { publishRecoveryManifest, readRecoveryManifest, listRecoveryVersions, type RecoveryCache } from './openlistRecoveryManifest'
export { listRestoreTasks, cancelRestoreTask, deleteRestoreTask }
export function rollbackRestoreTask(id: string) {
  if (syncJob || verifyRunning || manualTransfers || activeUploads || isCloudBackupRunning()) throw new Error('云端正在同步或校验，请稍后回退')
  return rollbackTask(id)
}
export function startOpenlistRestore(options: OpenlistRestoreOptions, resumeId?: string): string {
  if (global.lx.restoreMaintenance) throw new Error('请先重启服务退出恢复维护状态')
  const id = resumeId || createPendingRestoreTask(options)
  const actual = resumeId ? { ...readRestoreTask(id).options, planToken: undefined } : options
  void restoreOpenlistData({ ...actual, preview: false, resumeTaskId: id }).catch(error => failRestoreTask(id, error))
  return id
}
export async function getOpenlistRecoveryHistory() {
  const cl = getClient()
  try {
    return { versions: cl ? await listRecoveryVersions(cl) : [], tasks: listRestoreTasks(), warning: cl ? '' : 'OpenList 未启用，仅显示本地任务' }
  } catch (error: any) {
    return { versions: [], tasks: listRestoreTasks(), warning: '云端历史暂不可用：' + error.message }
  }
}

import { OpenListClient, OpenListNotFoundError } from './openlistClient'
import { registerOpenListCacheFile, unregisterOpenListCacheFile, getCacheDir, getIndexItemByFilename, findCachedFilesBySongId, getUserNamingPattern, getUserCustomNamingTemplate } from '@/server/music/fileCache'
import { parseCloudFilename } from './openlistFilenameParser'
import { callUserApiGetMusicUrl } from '@/server/sources/userApi'
import { getUserDirname } from '@/user/data'
import { getUserSpace } from '@/user'
import { File } from '@/constants'
import { backupType, backupLocalPath, getBackupTypes, normalizeBackupTypes, scanBackupFiles, beginCloudBackup, isCloudBackupRunning, beginCloudRestore, isCloudRestoreRunning, type BackupType } from '@/utils/backupPolicy'
import {
  ensureBackupTables,
  upsertBackupFile,
  setBackupStatus,
  getBackupByLocalPath,
  listBackupByStatus,
  listAllBackups,
  listBackupsByUserFolder,
  listAttachments,
  getAttachmentByLocalPath,
  upsertAttachment,
  setAttachmentStatus,
  listAttachmentsToVerify,
  listAttachmentsByStatus,
  getBackupById,
  getBackupDb,
  countLocalPathRefs,
  countRemotePathRefs,
  upsertLocalFile,
  softDeleteLocalFile,
  softDeleteLocalFileByPath,
  getActiveBackupLocalPaths,
  getLocalFile,
  linkAttachment,
  unlinkAttachment,
} from './openlistBackupDb'
import type { BackupStatus } from './openlistBackupDb'

type SyncMode = 'upload-delete' | 'upload' | 'sync' | 'download'

/** 失败自动重投的最大次数（超过后该记录保持 failed，需手动重试） */
const MAX_AUTO_RETRIES = 5
/**
 * 云端缺失（版权删除等）自动重传上限。与上者独立：
 * 上传成功只清 retry_count，不清 cloud_missing_count，避免「传上去又被删」无限循环。
 * 达上限后停止自动重传，仅保留手动入口（重试会重置两个计数）。
 */
const MAX_CLOUD_MISSING_RETRIES = 3
/** 云端缺失重传的错误文案；达上限时提示用户手动介入 */
function cloudMissingError(count: number): string {
  return count >= MAX_CLOUD_MISSING_RETRIES
    ? `云端文件疑似因版权被移除，已自动重传 ${count} 次仍未保留，已停止自动重传，请手动重试或忽略`
    : `云端文件缺失（疑似版权原因），已自动处理 ${count} 次，正在重新上传`
}
/** 单次上传内置重试次数（覆盖网络抖动 / token 过期） */
const UPLOAD_RETRY_TIMES = 3
/**
 * 事件驱动同步的最小间隔：配置保存、音频落盘、歌单快照落盘等密集事件
 * 只置脏标记，最多每 5 分钟合并成一次全量同步；定时与手动同步不受限制。
 */
const EVENT_SYNC_MIN_INTERVAL_MS = 5 * 60 * 1000
/**
 * 已验证记录的远端低频兜底核对周期。常态轮询不再逐行 getFileInfo，
 * 但基线变化、状态异常、upload-delete 待清理或到达本周期时仍会核对。
 */
const VERIFIED_RECHECK_INTERVAL_MS = 60 * 60 * 1000

const localChangeChecker = createLocalChangedChecker({
  exists: p => fs.existsSync(p),
  stat: p => fs.statSync(p),
  hash: p => hashFile(p),
  onBaseline: (row, size, mtimeMs) => setBackupStatus(row.id!, (row.status || 'verified') as BackupStatus, { size, localMtime: mtimeMs }),
})

const eventSyncThrottle = createSyncThrottle({
  minIntervalMs: EVENT_SYNC_MIN_INTERVAL_MS,
  now: () => Date.now(),
  schedule: (fn, delayMs) => {
    const timer = setTimeout(fn, delayMs)
    timer.unref()
    return timer
  },
  cancel: timer => clearTimeout(timer),
  run: () => runSyncNow({}),
  onError: error => console.warn('[OpenList] 事件同步失败:', (error as any)?.message || error),
})

/** 事件（配置保存 / 文件落盘 / 快照落盘）请求一次自动同步；密集事件会被合并节流。 */
export function requestEventSync(): void {
  if (!getConfig().enable) return
  eventSyncThrottle.request()
}

/** 供状态面板或测试读取事件同步节流状态。 */
export function getEventSyncState() { return eventSyncThrottle.state() }

/** 停止调度器时一并清理挂起的事件同步，避免旧配置遗留的定时器。 */
export function cancelEventSync(): void { eventSyncThrottle.cancel() }

/**
 * 是否有会改动云端/本地/备份库的任务正在进行。
 * 供「存量文件批量改名」等外部入口在开工前拒绝重叠执行。
 */
export function isOpenlistBusy(): boolean {
  return !!(syncJob || verifyRunning || manualTransfers || activeUploads || uploadQueue.length) || isCloudRestoreRunning()
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}
/** 指数退避：1s, 2s, 4s ... 上限 8s */
function backoffMs(attempt: number): number {
  return Math.min(8000, 1000 * 2 ** (attempt - 1))
}

interface UserBackupCfg {
  user: string
  enabled: boolean
  /** 是否备份该用户下载目录（默认 true；路径由后端自动拼接 userPath/<用户名>/music，无需手动填写） */
  backupDownload?: boolean
  /** 是否备份该用户缓存目录（默认 true；路径由后端自动拼接 userPath/<用户名>/cache） */
  backupCache?: boolean
  /** @deprecated 旧版手动填写的下载目录，仅作向后兼容；新版以 backupDownload 开关 + 自动拼接路径为准 */
  downloadDir?: string
  /** @deprecated 旧版手动填写的缓存目录，仅作向后兼容 */
  cacheDir?: string
  /** 是否备份该用户歌单快照目录（list/snapshot）；默认 true */
  backupSnapshot?: boolean
  mode?: SyncMode
}

interface BackupConfig {
  enable: boolean
  endpoint: string
  username: string
  password: string
  token: string
  root: string
  verifyInterval: number
  includeNonAudio: boolean
  /** 仅上传实际播放过的播放缓存（排除预加载/探测文件） */
  onlyPlayed: boolean
  /** 严格模式：只认「完成播放」（submission=true），"听一下就切走"不算播放 */
  onlyPlayedCompleted: boolean
  syncInterval: number
  externalUrl: string
  backupSystemConfig: boolean
  /** OpenList /d/ 直链签名的有效期(小时)，0 表示不过期 */
  signExpireHours: number
  userBackups: UserBackupCfg[]
}

const AUDIO_EXT = ['mp3', 'flac', 'm4a', 'aac', 'ogg', 'wav', 'ape', 'opus', 'wma', 'alac', 'dsf', 'dff', 'tta', 'wv']
const NON_AUDIO_EXT = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'svg', 'heic', 'avif', 'jpe', 'tif', 'tiff', 'lrc', 'txt']

function getConfig(): BackupConfig {
  const c: any = (globalThis as any).lx?.config || {}
  return {
    enable: !!c['openlist.enable'],
    endpoint: normalizeTrailingSlash(c['openlist.endpoint'] || ''),
    username: c['openlist.username'] || '',
    password: c['openlist.password'] || '',
    token: c['openlist.token'] || '',
    root: c['openlist.root'] || '/lx_music',
    verifyInterval: Number(c['openlist.verifyInterval'] || 5),
    includeNonAudio: c['openlist.includeNonAudio'] === true,
    onlyPlayed: c['openlist.onlyPlayed'] === true,
    onlyPlayedCompleted: c['openlist.onlyPlayedCompleted'] === true,
    syncInterval: Number(c['openlist.syncInterval'] || 60),
    externalUrl: normalizeTrailingSlash(String(c['openlist.externalUrl'] || c['openlist.endpoint'] || '')),
    backupSystemConfig: c['openlist.backupSystemConfig'] === true,
    signExpireHours: Number(c['openlist.signExpireHours'] ?? 6),
    userBackups: parseUserBackups(c['openlist.userBackups']),
  }
}

function parseUserBackups(raw: any): UserBackupCfg[] {
  if (!raw) return []
  try {
    const arr = typeof raw === 'string' ? JSON.parse(raw) : raw
    return Array.isArray(arr) ? (arr as UserBackupCfg[]) : []
  } catch {
    return []
  }
}

/** 去掉结尾斜杠（兼容用户误填的 / 或 \），用于规范化 externalUrl */
const normalizeTrailingSlash = (u: string) => u.replace(/[\\/]+$/, '')

/**
 * 生成 OpenList `/d/` 直链签名，与上游 internal/sign 的 HMACSign 完全一致：
 *   sign = base64url(HMAC-SHA256(token, path + ":" + expire)) + ":" + expire
 * - token 为站点「令牌」，不出现在 URL 里，只作为 HMAC 密钥；
 * - path 必须带前导斜杠（上游按 FixAndCleanPath 后的路径校验，少斜杠会 sign invalid）；
 * - expire=0 表示永不过期，否则是 unix 秒。
 */
export function signOpenlistPath(token: string, rawPath: string, expireAtSeconds: number): string {
  const mac = crypto.createHmac('sha256', token).update(`${rawPath}:${expireAtSeconds}`).digest()
  return `${mac.toString('base64').replace(/\+/g, '-').replace(/\//g, '_')}:${expireAtSeconds}`
}

/**
 * 拼出带签名的 OpenList `/d/` 直链（用于「没有网盘直链」的驱动 / 交给客户端直连的场景）：
 * 驱动支持直链时上游 302 到网盘，否则由 OpenList 自身代理流式返回，故对所有驱动都成立。
 * 未配置 externalUrl/token 时返回 null，调用方继续走服务端代理或原始回源。
 */
export function buildSignedOpenlistDownUrl(base: string, remotePath: string, token: string, expireHours: number): string | null {
  const root = normalizeTrailingSlash(base || '')
  if (!root || !token) return null
  const p = remotePath.startsWith('/') ? remotePath : `/${remotePath}`
  const hours = Number(expireHours)
  const expire = hours > 0 && Number.isFinite(hours) ? Math.floor(Date.now() / 1000) + Math.round(hours * 3600) : 0
  const sign = signOpenlistPath(token, p, expire)
  return `${root}/d${p.split('/').map((s) => encodeURIComponent(s)).join('/')}?sign=${encodeURIComponent(sign)}`
}

// 这些 folder_type 属于“应用运行规则/用户数据”（系统配置、歌单与不喜欢快照、统一模型用户数据）。
// 它们的本地副本必须保留：OpenList 的“不保留本地(upload-delete)”对它们不生效，
// 否则删除本地会改变应用运行规则（配置丢失、歌单/快照无法恢复）。见业务约束。
const PROTECTED_LOCAL_TYPES = new Set(['system', 'data', 'list'])

/** 解析条目的有效模式：唯一来源为条目显式 mode；未配置时默认 upload（保留本地）。
 *  「上传后删除本地」只能由显式 mode === 'upload-delete' 表达，不再有全局兜底开关。 */
function effectiveMode(entry: UserBackupCfg, _cfg?: BackupConfig): SyncMode {
  return entry.mode || 'upload'
}

/** 从已有备份行推断其模式（用于验证/删除环节）。
 *  受保护类型（系统配置/歌单与不喜欢快照/统一模型用户数据）禁止 upload-delete：
 *  即便条目显式设为 upload-delete 或历史行残留该值，也回退为 upload，确保本地配置与快照永不被删除。
 *  其余类型（cache/music）维持原语义，仅显式 upload-delete 会删本地。 */
function effectiveModeFromRow(row: any, cfg: BackupConfig): SyncMode {
  const derive = (): SyncMode => {
    const entry = cfg.userBackups.find(u => u.user === row.user && u.enabled)
    if (entry) return effectiveMode(entry, cfg)
    if (row.mode) return row.mode as SyncMode
    return 'upload'
  }
  if (PROTECTED_LOCAL_TYPES.has(row.folder_type)) {
    const m = derive()
    return m === 'upload-delete' ? 'upload' : m
  }
  return derive()
}

function normalizeUser(u?: string): string {
  return (u && u !== '_open' && u !== 'default') ? u : '_open'
}

function isAudio(name: string): boolean {
  const ext = (path.extname(name).split('.').pop() || '').toLowerCase()
  return AUDIO_EXT.includes(ext)
}

function categoryOf(ext: string): 'image' | 'lyric' | 'other' {
  const e = ext.toLowerCase()
  if (['lrc', 'txt'].includes(e)) return 'lyric'
  if (NON_AUDIO_EXT.includes(e)) return 'image'
  return 'other'
}

/** 将 OpenList 的 modified 字符串解析为毫秒时间戳；无法解析则返回 null */
function parseMod(e?: string): number | null {
  if (!e) return null
  const t = Date.parse(e)
  return Number.isNaN(t) ? null : t
}

let client: OpenListClient | null = null
let clientSig = ''
let verifyTimer: ReturnType<typeof setInterval> | null = null
let verifyRunning = false
let syncTimer: ReturnType<typeof setInterval> | null = null
let schedulerSignature = ''
let syncJob: Promise<SyncSummary> | null = null
let manualTransfers = 0

function hashFile(localPath: string): string {
  return hashBackupFile(localPath)
}
async function remoteMatchesBackup(cl: OpenListClient, row: any, remotePath: string): Promise<boolean> {
  if (!row.local_hash) return false
  try { return (await cl.getFileInfo(remotePath)).size === row.size }
  catch (e) { if (e instanceof OpenListNotFoundError) return false; throw e }
}

function folderEnabled(user: string, folder: string, cfg = getConfig()): boolean {
  const entry = cfg.userBackups.find(u => u.user === user && u.enabled)
  if (!entry) return user === '_system' && cfg.backupSystemConfig
  return folder === 'cache' ? ((global.lx.config as any)['backup.openlist.types'] !== undefined ? entry.backupCache === true : entry.backupCache !== false) : folder === 'music' ? entry.backupDownload !== false : entry.backupSnapshot !== false
}

/**
 * 统一数据备份模式（backup.openlist.types 已定义）下，仍按「用户目录」上传的文件夹：
 * - cache 始终沿用 backupCache 开关；
 * - music 仅在备份类型勾选 music 时启用，否则只备份统一媒体库（data/music），避免误把用户下载目录搬上云。
 * 未定义 types 时走旧模型，cache 与 music 都参与。
 */
function userFolderSyncEnabled(folderType: 'cache' | 'music'): boolean {
  if ((global.lx.config as any)['backup.openlist.types'] === undefined) return true
  if (folderType === 'cache') return true
  return getBackupTypes('openlist', global.lx.config as any).includes('music')
}

/**
 * 统一数据备份模式下，用户音乐目录若位于 dataPath/music 内，已由统一备份覆盖，不能再按用户目录重复上传一份。
 * 旧模型（未定义 backup.openlist.types）不做此跳过，否则 dataPath 与音乐根重合的部署会完全不上传音乐。
 */
function musicDirCoveredByDataBackup(dir: string): boolean {
  if ((global.lx.config as any)['backup.openlist.types'] === undefined) return false
  return isSubPath(path.resolve(dir), path.resolve(global.lx.dataPath, 'music'))
}

function rowEnabled(row: any, cfg = getConfig()): boolean {
  if (row.folder_type === 'data') {
    const relative = row.remote_path.split('/_data/')[1]
    const type = relative ? backupType(relative) : null
    return cfg.enable && row.user === '_system' && !!type && getBackupTypes('openlist', global.lx.config as any).includes(type)
  }
  if (row.folder_type === 'list') {
    return cfg.enable && ((global.lx.config as any)['backup.openlist.types'] === undefined || getBackupTypes('openlist', global.lx.config as any).includes('snapshots'))
  }
  // 启用统一数据备份后，data/system 只走统一备份；cache 与勾选了 music 的用户下载目录仍走上传即删策略。
  if ((global.lx.config as any)['backup.openlist.types'] !== undefined && row.folder_type !== 'cache'
    && !(row.folder_type === 'music' && userFolderSyncEnabled('music'))) return false
  return cfg.enable && folderEnabled(row.user, row.folder_type, cfg)
}

// 数据记录的相对路径稳定；切换挂载目录后，上传重试必须使用当前目标。
// 下载记录仍指向原副本，不能擅自改变恢复来源。
function currentUploadRow(row: any, cl: OpenListClient): any {
  if (row.folder_type !== 'data' || row.direction === 'download') return row
  const relative = row.name || row.remote_path.split('/_data/')[1]
  if (!relative || !backupType(relative)) return row
  const remotePath = cl.resolveRemotePath('_data/' + relative)
  if (remotePath === row.remote_path) return row
  setBackupStatus(row.id, 'pending', { remotePath, error: null, retryCount: 0 })
  return getBackupById(row.id)!
}

export function getClient(): OpenListClient | null {
  const cfg = getConfig()
  if (!cfg.enable || !cfg.endpoint) { client = null; clientSig = ''; return null }
  // 按配置签名缓存客户端：签名未变时复用，变化时才重建
  const sig = [cfg.endpoint, cfg.username, cfg.password, cfg.token, cfg.root].join('|')
  if (client && clientSig === sig) return client
  client = new OpenListClient({
    endpoint: cfg.endpoint,
    username: cfg.username,
    password: cfg.password,
    token: cfg.token,
    root: cfg.root,
  })
  clientSig = sig
  return client
}

/**
 * 解析某用户某目录类型的实际备份目录：
 *  - 对应开关（backupDownload/backupCache）显式为 false → 返回 null，表示不备份该目录；
 *  - 旧版显式填写的 downloadDir/cacheDir 若存在则继续沿用（向后兼容）；
 *  - 否则复用 fileCache.getCacheDir，得到应用真正写入缓存/下载文件的目录（与本地结构一致）。
 *    注意：缓存/下载目录不一定在 dataPath 下，可能位于运行目录（如 /server/cache/<user>）或
 *    data 根（data/cache/<user>），必须以应用自身的目录解析为准，不能自行拼接。
 */
function resolveSnapshotDir(user: string): string {
  const backupPathConf = ((global.lx.config as any)['snapshot.backupPath'] || '').trim()
  let dir: string
  if (backupPathConf) {
    const base = path.isAbsolute(backupPathConf) ? backupPathConf : path.join(global.lx.dataPath, backupPathConf)
    dir = path.join(base, user, File.listSnapshotDir)
  } else {
    const userDir = path.join(global.lx.userPath, getUserDirname(user))
    dir = path.join(userDir, File.listDir, File.listSnapshotDir)
  }
  try { fs.mkdirSync(dir, { recursive: true }) } catch { /* ignore */ }
  return dir
}

function resolveUserDir(entry: UserBackupCfg, folderType: 'cache' | 'music' | 'list', _cfg: BackupConfig): string | null {
  if (folderType === 'list') {
    if (entry.backupSnapshot === false) return null
    return resolveSnapshotDir(entry.user)
  }
  if (folderType === 'music' && entry.backupDownload === false) return null
  if (folderType === 'cache' && entry.backupCache === false) return null
  if (folderType === 'cache' && (global.lx.config as any)['backup.openlist.types'] !== undefined && entry.backupCache !== true) return null
  const legacy = folderType === 'music' ? entry.downloadDir : entry.cacheDir
  if (legacy && fs.existsSync(legacy)) return legacy
  try {
    return getCacheDir(entry.user, folderType === 'music', undefined, false)
  } catch {
    return null
  }
}

/** 所有真实用户（含系统用户 _open），用于快照类备份对所有用户生效，不受 userBackups 勾选限制。 */
function getAllUserNames(): string[] {
  const names: string[] = []
  const users = (global.lx.config as any).users
  if (Array.isArray(users)) for (const u of users) if (u && u.name) names.push(u.name)
  if (!names.includes('_open')) names.push('_open')
  return names
}

/** Resolve display ownership without rewriting the internal _system database identity. */
function resolveUsernameFromPath(value?: string | null): string | null {
  if (!value) return null
  const normalized = String(value).replace(/\\/g, '/')
  const dataRoot = path.resolve(global.lx.dataPath).replace(/\\/g, '/') + '/'
  const inDataRoot = process.platform === 'win32' ? normalized.toLowerCase().startsWith(dataRoot.toLowerCase()) : normalized.startsWith(dataRoot)
  const relative = inDataRoot ? normalized.slice(dataRoot.length)
    : normalized.includes('/_data/') ? normalized.slice(normalized.lastIndexOf('/_data/') + 7)
      : normalized
  // Source files have an extra namespace segment; match it before generic users/.
  const match = /^(?:users\/source|music|_snapshots|users)\/([^/]+)\//.exec(relative)
  if (!match) return null
  const directory = match[1]
  if (directory === '_open') return '_open'
  // Build from current accounts so additions, removals and renames do not use stale mappings.
  const names = getAllUserNames()
  if (names.includes(directory)) return directory
  for (const name of names) {
    try { if (getUserDirname(name) === directory) return name } catch { /* Unknown account. */ }
  }
  return null
}
function displayBackupUser(row: { user: string; folder_type?: string; name?: string | null; local_path?: string | null; remote_path?: string | null }): string {
  if (row.user !== '_system') return row.user
  return resolveUsernameFromPath(row.folder_type === 'data' ? row.name : null)
    || resolveUsernameFromPath(row.local_path) || resolveUsernameFromPath(row.remote_path) || '_system'
}

/** 解析某用户 dislike 快照目录（与歌单快照同一 snapshot.backupPath 体系，但使用独立的 dislike/snapshot 子目录，避免互相覆盖）。 */
function resolveDislikeSnapshotDir(user: string): string {
  const backupPathConf = ((global.lx.config as any)['snapshot.backupPath'] || '').trim()
  let dir: string
  if (backupPathConf) {
    const base = path.isAbsolute(backupPathConf) ? backupPathConf : path.join(global.lx.dataPath, backupPathConf)
    dir = path.join(base, user, File.dislikeDir, File.dislikeSnapshotDir)
  } else {
    const userDir = path.join(global.lx.userPath, getUserDirname(user))
    dir = path.join(userDir, File.dislikeDir, File.dislikeSnapshotDir)
  }
  try { fs.mkdirSync(dir, { recursive: true }) } catch { /* ignore */ }
  return dir
}

/** 上传单个用户某类快照目录（list 或 dislike）到 OpenList，folder_type 仍记 'list'（复用旧表字段，避免 schema 变更）。 */
async function backupUserSnapshotKind(cl: OpenListClient, cfg: BackupConfig, summary: SyncSummary, user: string, kind: 'list' | 'dislike'): Promise<void> {
  const dir = kind === 'list' ? resolveSnapshotDir(user) : resolveDislikeSnapshotDir(user)
  if (!dir || !fs.existsSync(dir)) return
  for (const lp of walkLocal(dir, 'list')) {
    const rel = path.relative(dir, lp).replace(/\\/g, '/')
    // 传统布局下 dislike 快照置于 user/list/dislike/ 子目录，与歌单快照区分；统一数据模式（selectedData）不走此路。
    const remoteSub = kind === 'dislike' ? 'dislike/' : ''
    const remotePath = cl.resolveRemotePath(`${user}/list/${remoteSub}${rel}`)
    const existing = getBackupByLocalPath(user, 'list', lp)
    if ((existing?.deleted_at || existing?.status === 'deleted') && !localChanged(existing)) continue
    if (existing && enqueuedIds.has(`f:${existing.id}`)) continue
    if (existing?.status === 'completed' && existing.remote_path === remotePath && !localChanged(existing) && await remoteMatchesBackup(cl, existing, remotePath)) continue
    if (existing?.status === 'failed' && existing.retry_count >= MAX_AUTO_RETRIES && existing.remote_path === remotePath) continue
    if (existing?.status === 'verified' && existing.remote_path === remotePath && !localChanged(existing)) {
      try {
        const remote = await cl.getFileInfo(remotePath)
        const modified = parseMod(remote.modified)
        if (remote.size === existing.size && (modified == null || existing.remote_mtime == null || modified === existing.remote_mtime) && await remoteMatchesBackup(cl, existing, remotePath)) continue
      } catch (e: any) {
        if (!(e instanceof OpenListNotFoundError)) { summary.errors.push(rel + ': ' + (e?.message || e)); continue }
      }
    }
    const row = upsertBackupFile({ user, folderType: 'list', localPath: lp, remotePath, name: rel, mode: 'upload', direction: 'upload', status: 'pending' })
    enqueueUpload(row, cl, 'upload')
    summary.uploaded++
  }
}

/** 对所有真实用户备份歌单与不喜欢快照（传统模式下脱离 userBackups 用户勾选；统一数据模式下仅在手动 folder='list' 时补充）。 */
async function backupAllSnapshots(cl: OpenListClient, cfg: BackupConfig, summary: SyncSummary, opts: { user?: string; folder?: 'cache' | 'music' | 'list' }): Promise<void> {
  if (opts.folder && opts.folder !== 'list') return
  for (const user of getAllUserNames()) {
    if (opts.user && user !== opts.user) continue
    await backupUserSnapshotKind(cl, cfg, summary, user, 'list')
    await backupUserSnapshotKind(cl, cfg, summary, user, 'dislike')
  }
}

function isSubPath(child: string, parent: string): boolean {
  const np = path.normalize(parent)
  const nc = path.normalize(child)
  return nc === np || nc.startsWith(np + path.sep)
}

// ---------- 缓存索引联动 ----------

/** 删除本地文件时注销缓存条目，避免应用误判本地文件仍存在 */
function removeLocalCache(row: { user: string; folder_type: string; songmid: string | null; quality: string | null }): void {
  const uid = normalizeUser(row.user)
  if (row.songmid) {
    unregisterOpenListCacheFile(uid, row.songmid, row.folder_type as 'cache' | 'music', row.quality || undefined)
  }
}

/**
 * 下载/同步把远端文件落到本地后，登记为缓存条目，使应用能当作缓存文件使用。
 * 以「文件名(去扩展名)」作为缓存 id（v1 最佳努力；若远端文件名遵循命名约定则可被正确匹配）。
 * 返回用于回填备份行的 songmid。
 */
function registerDownloadedCache(user: string, folderType: 'cache' | 'music', localPath: string): string {
  const base = path.basename(localPath)
  const ext = path.extname(base)
  const row = getBackupByLocalPath(user, folderType, localPath)
  let metadata: any = {}
  try { metadata = JSON.parse(row?.cache_metadata || '{}') } catch { /* 旧记录无元数据 */ }
  // 数据库/清单丢失时，按「该用户配置的命名模式」反解析文件名补出歌名、歌手、专辑、音质；
  // 不硬编码任何命名格式，也不因为解析失败去改写文件名。
  const parsed = parseCloudFilename(base, getUserNamingPattern(normalizeUser(user)), getUserCustomNamingTemplate(normalizeUser(user)))
  const id = (row && row.songmid) ? row.songmid : (parsed.songId || base.slice(0, Math.max(0, base.length - ext.length)))
  let size = 0
  let mtime = Date.now()
  try {
    const st = fs.statSync(localPath)
    size = st.size
    mtime = st.mtimeMs
  } catch { /* ignore */ }
  const rel = path.relative(getCacheDir(user, folderType === 'music'), localPath).replace(/\\/g, '/')
  const relDir = path.posix.dirname(rel)
  const subPath = relDir === '.' ? '' : relDir
  registerOpenListCacheFile(normalizeUser(user), {
    id,
    songmid: id,
    ...metadata,
    name: metadata.name || parsed.name || id,
    singer: metadata.singer || parsed.singer || '',
    album: metadata.album || parsed.album || '',
    albumId: metadata.albumId || '',
    img: metadata.img || '',
    interval: metadata.interval || 0,
    // source 与 quality 依次从上传记录、文件名解析回填；
    // 恢复后的缓存条目同时保留准确来源与音质，供按平台解析与精确音质检索的请求使用
    source: row?.source || parsed.source || '',
    requestedSource: metadata.requestedSource || '',
    downloadSource: metadata.downloadSource || '',
    sourceName: metadata.sourceName || '',
    origin: 'openlist',
    quality: row?.quality || parsed.quality || 'unknown',
    filename: rel,
    subPath,
    folder: folderType,
    mtime,
    size,
    ext: ext.replace('.', ''),
    hasCover: metadata.hasCover || false,
    hasLyric: metadata.hasLyric || false,
    audioContainer: metadata.audioContainer || '',
    bitrate: metadata.bitrate || 0,
    sampleRate: metadata.sampleRate || 0,
    bitDepth: metadata.bitDepth || 0,
    nativeIds: metadata.nativeIds,
  }, folderType)
  return id
}

// ---------- 上传（含附件）----------

/**
 * 本地源文件缺失时，按记录中保存的 source/songmid/quality 从音源重新拉取音频到 local_path。
 * 缓存目录为容器临时层（重启/重建会清空），文件可能在上传前被清理；此函数使上传具备自愈能力。
 * 无法重拉（缺元信息或音源不可达）时返回 false。
 */
async function refetchLocalFile(row: any): Promise<boolean> {
  if (!row.local_path || !row.source || !row.songmid) return false
  try {
    const base = row.name
      ? String(row.name).replace(/\.[^.]+$/, '')
      : path.basename(row.local_path, path.extname(row.local_path))
    const songInfo: any = { source: row.source, songmid: row.songmid, name: base, songname: base, singer: '' }
    const r = await callUserApiGetMusicUrl(row.source, songInfo, row.quality || 'flac', row.user)
    if (!r || !r.url) return false
    fs.mkdirSync(path.dirname(row.local_path), { recursive: true })
    const resp = await fetch(r.url, { signal: AbortSignal.timeout(300000) })
    if (!resp.ok) return false
    const buf = Buffer.from(await resp.arrayBuffer())
    fs.writeFileSync(row.local_path, buf)
    upsertLocalFile({ user: row.user, source: row.source, folderType: row.folder_type, localPath: row.local_path })
    return fs.existsSync(row.local_path)
  } catch {
    return false
  }
}

async function uploadOne(row: any, cl: OpenListClient, mode: SyncMode, retries = UPLOAD_RETRY_TIMES): Promise<boolean> {
  row = currentUploadRow(row, cl)
  if (!await connectionReady(cl)) { setBackupStatus(row.id, 'pending'); return false }
  if (!rowEnabled(row) || getBackupById(row.id)?.deleted_at) return false
  // 本地源文件缺失时尝试按源重新拉取（缓存被清理 / 容器重建导致丢失 -> ENOENT 自愈）
  if (!row.local_path || !fs.existsSync(row.local_path)) {
    const ok = await refetchLocalFile(row)
    if (!ok) {
      setBackupStatus(row.id, 'failed', {
        error: '本地源文件已不存在且无法从音源重新下载（缓存已被清理），请重新播放该歌曲后再试',
        retryCount: (row.retry_count || 0) + 1,
      })
      return false
    }
  }
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      setBackupStatus(row.id, 'uploading', { error: null })
      const before = fs.statSync(row.local_path)
      const localHash = hashFile(row.local_path)
      await cl.ensureDir(path.posix.dirname(row.remote_path))
      const info = await cl.upload(row.local_path, row.remote_path)
      const after = fs.statSync(row.local_path)
      if (before.mtimeMs !== after.mtimeMs || before.size !== after.size || localHash !== hashFile(row.local_path) || info.size !== after.size) {
        throw new Error('上传期间本地文件发生变化或远端大小不一致，保留本地文件')
      }
      if (getBackupById(row.id)?.deleted_at) return false
      setBackupStatus(row.id, 'completed', {
        size: info.size,
        name: row.folder_type === 'data' ? row.name : info.name || path.basename(row.remote_path),
        remotePath: row.remote_path,
        localMtime: after.mtimeMs,
        localHash,
        remoteMtime: parseMod(info.modified),
        error: null,
        retryCount: 0,
      })
      return true
    } catch (e: any) {
      if (await pauseConnection(e, cl)) { setBackupStatus(row.id, 'pending', { error: null }); return false }
      if (attempt >= retries) {
        setBackupStatus(row.id, 'failed', { error: String(e?.message || e), retryCount: (row.retry_count || 0) + 1 })
        return false
      }
      await sleep(backoffMs(attempt))
    }
  }
  return false
}

/**
 * 单文件从远端下载到本地（download / sync 模式），并补登记缓存索引。
 * 与 uploadOne 对称，失败记为 failed（带重试计数）。
 */
async function downloadOne(row: any, cl: OpenListClient, mode: SyncMode, metadata?: RecoveryCache): Promise<boolean> {
  if (!await connectionReady(cl)) { setBackupStatus(row.id, 'pending'); return false }
  if (!rowEnabled(row) || getBackupById(row.id)?.deleted_at) return false
  try {
    setBackupStatus(row.id, 'uploading')
    if (!metadata && row.direction === 'download') {
      const manifest = await readRecoveryManifest(cl)
      const prefix = cl.resolveRemotePath(row.user + '/' + row.folder_type + '/')
      metadata = manifest?.cache.find(item => item.user === row.user && item.folder === row.folder_type && row.remote_path === prefix + item.relative)
    }
    fs.mkdirSync(path.dirname(row.local_path), { recursive: true })
    await cl.download(row.remote_path, row.local_path, undefined, undefined, metadata?.hash)
    const info = await cl.getFileInfo(row.remote_path)
    upsertLocalFile({ user: row.user, source: row.source, folderType: row.folder_type, localPath: row.local_path })
    const isAud = isAudio(row.local_path)
    let size = 0
    try { size = fs.statSync(row.local_path).size } catch { /* ignore */ }
    if (isAud) {
      const id = registerDownloadedCache(row.user, row.folder_type, row.local_path)
      setBackupStatus(row.id, 'verified', { size, remotePath: row.remote_path })
      await downloadAttachmentsForFile(row, cl, metadata)
    } else if (row.folder_type === 'list') {
      setBackupStatus(row.id, 'verified', { size, remotePath: row.remote_path })
      try { getUserSpace(row.user).listManage.snapshotDataManage.updateSnapshotDir() } catch { /* ignore */ }
    } else {
      setBackupStatus(row.id, 'completed', { size, remotePath: row.remote_path })
    }
    setBackupStatus(row.id, 'verified', { size, remoteMtime: parseMod(info.modified), localMtime: fs.statSync(row.local_path).mtimeMs, localHash: hashFile(row.local_path), error: null, retryCount: 0 })
    return true
  } catch (e: any) {
    if (await pauseConnection(e, cl)) { setBackupStatus(row.id, 'pending', { error: null }); return false }
    setBackupStatus(row.id, 'failed', { error: String(e?.message || e), retryCount: (row.retry_count || 0) + 1 })
    return false
  }
}

/**
 * 单文件恢复时，按 backup_file_id 把关联附件（封面/歌词等）一并下载到音频旁。
 * 仅在附件记录存在时生效（上传侧需 openlist.includeNonAudio 才会登记附件），默认无副作用。
 * 已存在的本地附件直接登记、跳过下载，保证幂等。
 */
async function downloadAttachmentsForFile(row: any, cl: OpenListClient, metadata?: RecoveryCache): Promise<void> {
  let atts: any[] = []
  try { atts = listAttachments(row.id) } catch { return }
  if (!atts.length) return
  const audioDir = path.dirname(row.local_path)
  for (const att of atts) {
    if (!att.remote_path) continue
    const localPath = att.local_path && path.isAbsolute(att.local_path)
      ? att.local_path
      : path.join(audioDir, path.basename(att.remote_path))
    try {
      const expected = metadata?.attachments.find(a => att.remote_path.endsWith('/' + a.relative))?.hash
      if (!fs.existsSync(localPath) || (expected && hashFile(localPath) !== expected)) {
        fs.mkdirSync(path.dirname(localPath), { recursive: true })
        await cl.download(att.remote_path, localPath, undefined, undefined, expected)
      }
      upsertLocalFile({ user: row.user, source: row.source, folderType: row.folder_type, localPath })
      setAttachmentStatus(att.id, 'verified', expected ? { localHash: expected } : {})
    } catch (e: any) {
      // 附件失败不应阻断主音频恢复
      console.warn('[openlist-backup] 附件恢复失败:', att.remote_path, e?.message || e)
      if (metadata) throw e
    }
  }
}

/** 跨 Web/Subsonic 的 OpenList 播放来源总开关；旧配置只作迁移兼容。 */
export function isOpenlistCacheFirstEnabled(): boolean {
  const c: any = (globalThis as any).lx?.config
  if (!c) return false
  return c['openlist.playback.enable'] === true || (c['openlist.playback.enable'] === undefined && c['subsonic.playCacheFirst'] !== false && c['subsonic.playCacheFirstUseOpenlist'] === true)
}

/** 将 hires 与 flac24bit 视为等价音质档位 */
function isEquivalentQuality(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false
  if (a === b) return true
  const norm = (q: string) => (q === 'hires' || q === 'flac24bit') ? 'flac24bit' : q
  return norm(a) === norm(b)
}

/** 在 OpenList 备份中按「确定性缓存文件名 base（或含子目录的相对路径）」匹配 verified/completed 记录 */
function findOpenlistBackupRow(
  user: string,
  folderType: 'cache' | 'music',
  baseName: string,
  quality?: string,
  targetDir?: string,
): any | null {
  const dbUser = normalizeUser(user)
  const candidates: any[] = [...listBackupsByUserFolder(dbUser, folderType)]
  // 统一备份模式下，位于 CACHE_ROOTS.DATA 的 music 文件归属 _system/data（_data/music/<user>/...）
  if (folderType === 'music' && (global.lx?.config as any)?.['backup.openlist.types'] !== undefined) {
    const dataMusicDir = path.resolve(global.lx.dataPath, 'music', dbUser)
    for (const row of listBackupsByUserFolder('_system', 'data')) {
      if (isSubPath(row.local_path, dataMusicDir)) candidates.push(row)
    }
  }

  const eligible = candidates.filter((row: any) => {
    if (row.status !== 'verified' && row.status !== 'completed') return false
    if (row.cloud_missing_count > 0) return false
    if (!row.remote_path || !row.local_path) return false
    if (quality && quality !== 'unknown' && row.quality && !isEquivalentQuality(row.quality, quality)) return false
    return true
  })

  const normalizedBase = String(baseName || '').replace(/\\/g, '/').replace(/^\/+/, '')
  const hasSubDir = normalizedBase.includes('/')

  // 1. 若调用方提供了 targetDir（如 tryRestoreFromOpenlist），遍历全部候选行按精确解析路径匹配，
  //    避免不同子目录下同名歌曲（如 晴天.flac）因仅看第一条 basename 而错配或恢复失败。
  if (targetDir) {
    return eligible.find((row: any) => {
      const ext = path.extname(row.local_path) || path.extname(row.remote_path) || ''
      const expectedPath = path.resolve(targetDir, normalizedBase + ext)
      return path.resolve(row.local_path) === expectedPath
    }) || null
  }

  // 2. 若 baseName 本身含 `/` 相对路径，优先按相对路径匹配（同时兼容带/不带扩展名）。
  if (hasSubDir) {
    let baseDir: string | null = null
    try { baseDir = getCacheDir(dbUser, folderType === 'music', undefined, false) } catch { baseDir = null }
    return eligible.find((row: any) => {
      if (baseDir && isSubPath(row.local_path, baseDir)) {
        const rel = path.relative(baseDir, row.local_path).replace(/\\/g, '/')
        const relNoExt = rel.slice(0, rel.length - path.extname(rel).length)
        if (relNoExt === normalizedBase || rel === normalizedBase) return true
      }
      const remoteNorm = String(row.remote_path).replace(/\\/g, '/')
      const remoteNoExt = remoteNorm.slice(0, remoteNorm.length - path.extname(remoteNorm).length)
      return remoteNoExt.endsWith(`/${normalizedBase}`) || remoteNorm.endsWith(`/${normalizedBase}`)
    }) || null
  }

  // 3. 纯 basename 匹配
  return eligible.find((row: any) => {
    const rowBase = path.basename(row.local_path, path.extname(row.local_path))
    return rowBase === normalizedBase
  }) || null
}

/**
 * 缓存未命中时，先查 OpenList 是否已有该文件的 verified 备份；有则直接取回到缓存目录并登记，
 * 跳过原始平台的回源下载与重新上传（环路/带宽规避）。按「缓存路径 base」匹配（缓存路径是确定性的）。
 * 命中返回 { size }，未命中/禁用/失败返回 null（调用方继续走原始下载）。
 */
export async function tryRestoreFromOpenlist(
  user: string,
  folderType: 'cache' | 'music',
  dir: string,
  baseName: string,
  quality: string,
  signal?: AbortSignal,
): Promise<{ size: number } | null> {
  const dbUser = normalizeUser(user)
  const cfg = getConfig()
  const allowUnifiedMusic = folderType === 'music' && (global.lx?.config as any)?.['backup.openlist.types'] !== undefined
  if (!cfg.enable || !isOpenlistCacheFirstEnabled() || (!allowUnifiedMusic && !folderEnabled(dbUser, folderType, cfg))) return null
  const row = findOpenlistBackupRow(dbUser, folderType, baseName, quality, dir)
  if (!row) return null
  try {
    const cl = getClient()
    if (!cl) return null
    const ext = path.extname(row.local_path) || path.extname(row.remote_path) || ''
    const finalPath = path.join(dir, baseName + ext)
    // 自定义目标目录不应复用另一目录的索引或附件绝对路径。
    if (path.resolve(finalPath) !== path.resolve(row.local_path)) return null
    fs.mkdirSync(path.dirname(finalPath), { recursive: true })
    await cl.download(row.remote_path, finalPath, signal, undefined, row.local_hash || undefined)
    if (signal?.aborted) return null
    upsertLocalFile({ user: dbUser, source: row.source, folderType, localPath: finalPath })
    registerDownloadedCache(dbUser, folderType, finalPath)
    await downloadAttachmentsForFile(row, cl)
    let size = 0
    try { size = fs.statSync(finalPath).size } catch { /* ignore */ }
    return { size }
  } catch (e: any) {
    console.warn('[openlist-backup] 缓存未命中时从 OpenList 取回失败:', row.remote_path, e?.message || e)
    return null
  }
}

/**
 * 缓存未命中且开启「优先使用 OpenList」时，返回该文件的最佳直链给客户端：
 *  - 网盘支持直链（raw_url 存在）→ 返回网盘直链
 *  - 否则用外网 url 拼接 /d/<remote_path>（外网 url 缺省等于内网 endpoint）
 * 未匹配/未开启/失败返回 null（调用方继续走原始回源）。
 */
const playbackLinks = new Map<string, { until: number; pending: Promise<any> }>()
function waitPlaybackLink(pending: Promise<any>, signal?: AbortSignal): Promise<any> {
  if (!signal) return pending
  if (signal.aborted) return Promise.resolve(null)
  return new Promise(resolve => {
    const done = (value: any) => { signal.removeEventListener('abort', stop); resolve(value) }
    const stop = () => done(null)
    signal.addEventListener('abort', stop, { once: true })
    pending.then(done, () => done(null))
  })
}
export async function resolveOpenlistCacheEntry(
  user: string,
  folderType: 'cache' | 'music',
  baseName: string,
  song?: { id: string; source: string; quality: string },
  signal?: AbortSignal,
): Promise<{ url: string; filename: string; quality: string } | null> {
  const dbUser = normalizeUser(user)
  const cfg = getConfig()
  if (signal?.aborted) return null
  if (!cfg.enable) return null
  const allowUnifiedMusic = folderType === 'music' && (global.lx?.config as any)?.['backup.openlist.types'] !== undefined
  if (!allowUnifiedMusic && !folderEnabled(dbUser, folderType, cfg)) return null
  if (!isOpenlistCacheFirstEnabled()) return null
  const songCandidates = song ? (() => {
    const rows: any[] = [...listBackupsByUserFolder(dbUser, folderType)]
    if (folderType === 'music') {
      const dataMusicDir = path.resolve(global.lx.dataPath, 'music', dbUser)
      for (const r of listBackupsByUserFolder('_system', 'data')) {
        if ((r.local_path && isSubPath(r.local_path, dataMusicDir)) || displayBackupUser(r) === dbUser) {
          rows.push(r)
        }
      }
    }
    return rows
  })() : []
  const row = song ? songCandidates.find(r =>
    ['verified', 'completed'].includes(r.status)
    && !(r.cloud_missing_count > 0)
    && r.songmid === song.id
    && r.source === song.source
    && isEquivalentQuality(r.quality, song.quality),
  ) || findOpenlistBackupRow(dbUser, folderType, baseName, song.quality) : findOpenlistBackupRow(dbUser, folderType, baseName)
  if (!row) return null
  try {
    const cl = getClient()
    if (!cl) return null
    if (!row.remote_path.startsWith(cl.resolveRemotePath(''))) return null
    const key = crypto.createHash('sha256').update(JSON.stringify([cfg.endpoint, cfg.token, cfg.root, user, row.remote_path, row.local_hash, row.updated_at])).digest('hex')
    const old = playbackLinks.get(key)
    if (old && old.until > Date.now()) return await waitPlaybackLink(old.pending, signal)
    for (const [k, item] of playbackLinks) if (item.until < Date.now()) playbackLinks.delete(k)
    if (playbackLinks.size > 1000) playbackLinks.delete(playbackLinks.keys().next().value!)
    const reqSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(4000)]) : AbortSignal.timeout(4000)
    const pending = (async () => {
      const info = await cl.getFileInfo(row.remote_path, reqSignal)
      if (info.size != null && row.size != null && info.size !== row.size) return null
      const filename = path.basename(row.remote_path)
      if (info?.rawUrl) return { url: info.rawUrl, filename, quality: row.quality || song?.quality || 'unknown' }
      // 无网盘直链的驱动（Local/WebDAV 等）只能用 OpenList 自己的 /d/：
      // 站点开启「对所有直链签名」时，匿名请求会 401 expire missing，故必须带上 HMAC 签名。
      const signed = buildSignedOpenlistDownUrl(cfg.externalUrl || cfg.endpoint || '', row.remote_path, cfg.token, cfg.signExpireHours)
      if (!signed) return null
      return { url: signed, filename, quality: row.quality || song?.quality || 'unknown' }
    })().catch(() => {
      // Do not cache transient failures/timeouts for 30s.
      if (playbackLinks.get(key)?.pending === pending) playbackLinks.delete(key)
      return null
    })
    playbackLinks.set(key, { until: Date.now() + 30000, pending })
    return await waitPlaybackLink(pending, signal)
  } catch {
    return null
  }
}

export async function resolveOpenlistCacheDirectUrl(user: string, folder: 'cache' | 'music', baseName: string): Promise<string | null> {
  return (await resolveOpenlistCacheEntry(user, folder, baseName))?.url || null
}

async function uploadAttachment(att: any, cl: OpenListClient): Promise<void> {
  if (!await connectionReady(cl)) { setAttachmentStatus(att.id, 'pending'); return }
  if (!folderEnabled(att.user, att.folder_type)) return
  try {
    setAttachmentStatus(att.id, 'uploading')
    if (att.local_path && fs.existsSync(att.local_path)) {
      await cl.ensureDir(path.posix.dirname(att.remote_path))
      const hash = hashFile(att.local_path)
      const info = await cl.upload(att.local_path, att.remote_path)
      setAttachmentStatus(att.id, 'completed', { size: info.size, localHash: hash })
    }
    const v = await cl.getFileInfo(att.remote_path)
    if (v && v.size != null) setAttachmentStatus(att.id, 'verified', { size: v.size })
  } catch (e: any) {
    if (await pauseConnection(e, cl)) { setAttachmentStatus(att.id, 'pending'); return }
    setAttachmentStatus(att.id, 'failed', { error: String(e?.message || e) })
  }
}

// ---------- 并发上传队列 ----------
// 播放整张歌单会瞬间触发数十个上传，直接并发会把 OpenList（云盘挂载）打挂导致大量 hang。
// 这里限制同时进行的上传数量，失败/完成后自动推进下一个；并用 enqueuedIds 防止重复入队。
const MAX_CONCURRENT_UPLOADS = 2
const uploadQueue: Array<{ kind: 'file' | 'att'; id: number; row: any; cl: OpenListClient; mode?: SyncMode }> = []
const enqueuedIds = new Set<string>()
let activeUploads = 0

function enqueueUpload(row: any, cl: OpenListClient, mode: SyncMode): void {
  const key = `f:${row.id}`
  if (enqueuedIds.has(key)) return
  enqueuedIds.add(key)
  uploadQueue.push({ kind: 'file', id: row.id, row, cl, mode })
  pumpUploads()
}

function enqueueAttachment(att: any, cl: OpenListClient): void {
  const key = `a:${att.id}`
  if (enqueuedIds.has(key)) return
  enqueuedIds.add(key)
  uploadQueue.push({ kind: 'att', id: att.id, row: att, cl })
  pumpUploads()
}

function pumpUploads(): void {
  if (isCloudRestoreRunning()) return
  while (activeUploads < MAX_CONCURRENT_UPLOADS && uploadQueue.length) {
    const job = uploadQueue.shift()!
    const releaseBackup = beginCloudBackup()
    activeUploads++
    void (async () => {
      try {
        if (job.kind === 'file') await uploadOne(job.row, job.cl, job.mode!)
        else await uploadAttachment(job.row, job.cl)
      } catch {
        /* uploadOne/uploadAttachment 内部已记录状态 */
      } finally {
        enqueuedIds.delete(job.kind === 'file' ? `f:${job.id}` : `a:${job.id}`)
        activeUploads--
        releaseBackup()
        pumpUploads()
      }
    })()
  }
}

/** 上传音频时，扫描其所在目录的图片/歌词等非音频文件，作为该媒体文件的附件一并上传 */
function queueAttachmentsForFile(
  user: string,
  folderType: 'cache' | 'music',
  audioLocalPath: string,
  parentRow: any,
  dir: string,
  cl: OpenListClient,
  cfg: BackupConfig,
): void {
  if (!cfg.includeNonAudio) return
  const audioDir = path.dirname(audioLocalPath)
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(audioDir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (!e.isFile()) continue
    const ext = (path.extname(e.name).split('.').pop() || '').toLowerCase()
    if (!NON_AUDIO_EXT.includes(ext)) continue
    const audioStem = path.basename(audioLocalPath, path.extname(audioLocalPath)).toLowerCase()
    const stem = path.basename(e.name, path.extname(e.name)).toLowerCase()
    // 同名歌词/封面属于该音频；只有明确约定的目录封面才允许共享。
    if (stem !== audioStem && !(['cover', 'folder', 'front'].includes(stem) && categoryOf(ext) === 'image')) continue
    if (e.name === path.basename(audioLocalPath)) continue
    const full = path.join(audioDir, e.name)
    const rel = path.relative(dir, full).replace(/\\/g, '/')
    const remotePath = cl.resolveRemotePath(`${user}/${folderType}/${rel}`)
    const existing = getAttachmentByLocalPath(user, folderType, full)
    if (existing && ['uploading', 'completed', 'verified'].includes(existing.status) && !existing.deleted_at && existing.size === fs.statSync(full).size) {
      linkAttachment(parentRow.id, existing.id)
      continue
    }
    const att = upsertAttachment({
      backupFileId: parentRow.id,
      user,
      folderType,
      localPath: full,
      remotePath,
      category: categoryOf(ext),
    })
    enqueueAttachment(att, cl)
  }
}

// ---------- 播放记录（决定是否上传「播放缓存」）----------

/** 播放记录缓存，按「用户 + 判定模式」分别缓存，避免两种模式互相覆盖。 */
const playedIdsCache = new Map<string, { key: string; ids: Set<string> }>()

/** 服务端播放记录文件（Subsonic scrobble 历史），与 subsonic.ts 的落盘位置一致。 */
function getScrobbleFilePath(user: string): string | null {
  try {
    return path.join(global.lx.userPath, getUserDirname(user), 'subsonic.json')
  } catch {
    return null
  }
}

/**
 * 读取该用户「服务端认为播放过」的歌曲 ID 集合。
 * 只认 scrobble 上报：客户端预加载/探测只会发 stream，不会发 scrobble，因此可用来排除预加载。
 * requireCompleted=true 时只统计 submission=true 的「听完」记录（旧记录没有 completed 字段，按未完成处理）。
 * 按文件 mtime+size+模式缓存，避免每次落盘都解析整份历史。
 */
function readPlayedSongIds(user: string, requireCompleted: boolean): Set<string> {
  const file = getScrobbleFilePath(user)
  const cacheKey = `${user}:${requireCompleted ? 'completed' : 'any'}`
  if (!file) return new Set()
  try {
    const st = fs.statSync(file)
    const key = `${st.mtimeMs}:${st.size}`
    const cached = playedIdsCache.get(cacheKey)
    if (cached?.key === key) return cached.ids
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    const raw = parsed?.scrobbles
    const ids = new Set<string>()
    if (Array.isArray(raw)) {
      for (const entry of raw) {
        if (requireCompleted && entry?.completed !== true) continue
        const id = String(entry?.id || '').trim()
        if (id) ids.add(id)
      }
    }
    playedIdsCache.set(cacheKey, { key, ids })
    return ids
  } catch {
    return playedIdsCache.get(cacheKey)?.ids || new Set()
  }
}

function isSongPlayed(user: string, ids: Array<string | null | undefined>, requireCompleted = false): boolean {
  const played = readPlayedSongIds(user, requireCompleted)
  if (!played.size) return false
  for (const raw of ids) {
    const id = String(raw || '').trim()
    if (id && played.has(id)) return true
  }
  return false
}

/** onlyPlayed 只约束播放缓存（cache），已下载歌曲目录（music）与常规数据备份不受影响。 */
function shouldSkipUnplayed(cfg: BackupConfig, user: string, folderType: 'cache' | 'music' | 'list', songId?: string | null, localPath?: string, dir?: string): boolean {
  if (!cfg.onlyPlayed || folderType !== 'cache') return false
  const rel = (localPath && dir) ? path.relative(dir, localPath).replace(/\\/g, '/') : ''
  const item = localPath
    ? ((rel ? getIndexItemByFilename(rel, user) : null) || getIndexItemByFilename(path.basename(localPath), user))
    : null
  return !isSongPlayed(user, [songId, item?.id, item?.songmid], cfg.onlyPlayedCompleted)
}

// ---------- 落盘钩子（事件驱动上传）----------

/**
 * 已验证记录再次落盘时，借钩子核对云端是否仍在。
 * 命中本地未变（verified 且内容一致）的短路场景时调用：若云端 404，则按限次规则重新上传。
 * cloud_missing_count 记录这件文件「因云端缺失被自动重传」的累积次数：只在真正发起重传时 +1，
 * 不因某次云端在线而清零（否则频繁播放落盘会不断把计数抹掉，限次失效）；仅手动重试或本地内容变化时清零。
 * 返回 true 表示已接管（钩子应结束），false 表示无云端缺失。
 */
async function recheckCloudOnCached(row: any, cl: OpenListClient, mode: SyncMode): Promise<boolean> {
  if (row.deleted_at || !rowEnabled(row)) return false
  const missingCount = row.cloud_missing_count || 0
  let missing = false
  try {
    await cl.getFileInfo(row.remote_path)
  } catch (e: any) {
    if (!(e instanceof OpenListNotFoundError)) {
      // 网络/鉴权异常交由连接探测处理，不在此改动状态
      return false
    }
    missing = true
  }
  if (!missing) return false
  // 云端确实缺失：达到上限只写文案、不自动重传（保留手动入口）
  if (missingCount >= MAX_CLOUD_MISSING_RETRIES) {
    setBackupStatus(row.id, row.status, { error: cloudMissingError(missingCount) })
    return true
  }
  const next = missingCount + 1
  setBackupStatus(row.id, row.status, { cloudMissingCount: next, error: cloudMissingError(next) })
  const fresh = getBackupById(row.id)
  if (fresh && !fresh.deleted_at && rowEnabled(fresh)) enqueueUpload(fresh, cl, mode)
  return true
}

/**
 * 由 fileCache 在音频文件写入并登记索引后调用。
 * 仅对包含「本地->远端」上传语义的模式（upload-delete/upload/sync）生效；download 模式不回推本地文件。
 */
export function onFileCached(
  user: string,
  folderType: 'cache' | 'music',
  localPath: string,
  meta: { source?: string; songmid?: string; quality?: string; origin?: 'openlist' | 'platform' | 'local'; explicit?: boolean } = {},
): void {
  const cfg = getConfig()
  if (!cfg.enable) return
  if (folderType === 'music' && !userFolderSyncEnabled('music')) return
  if (!folderEnabled(user, folderType, cfg)) return
  // 来自 OpenList 回写的文件（独立字段 origin='openlist'）禁止再次回推，杜绝回写环路
  if (meta.origin === 'openlist') return
  const entry = cfg.userBackups.find((u) => u.user === user && u.enabled)
  if (!entry) return
  const dir = resolveUserDir(entry, folderType, cfg)
  if (!dir || !isSubPath(localPath, dir)) return
  if (folderType === 'music' && musicDirCoveredByDataBackup(dir)) return

  const mode = effectiveMode(entry, cfg)
  if (mode === 'download') return
  // [onlyPlayed] 预加载/探测落盘的文件先不排队，等客户端上报播放（scrobble）后由 onSongPlayed 补传。
  // 用户在客户端显式点「下载」属于明确要留档，即使没有播放记录也照常上传。
  if (!meta.explicit && shouldSkipUnplayed(cfg, user, folderType, meta.songmid, localPath, dir)) return

  const cl = getClient()
  if (!cl) return
  ensureBackupTables()

  const relative = path.relative(dir, localPath).replace(/\\/g, '/')
  const remotePath = cl.resolveRemotePath(`${user}/${folderType}/${relative}`)

  const existing = getBackupByLocalPath(user, folderType, localPath)
  if (existing && !existing.deleted_at && (['uploading', 'completed'].includes(existing.status) || (existing.status === 'verified' && !localChanged(existing, false)))) {
    // 已验证且本地未变：仅对「此前被标记过云端缺失」的记录借本次落盘核对云端。
    // 避免每次播放落盘都发 getFileInfo，只有待恢复的记录才需要确认云端是否已恢复或仍缺失。
    if (existing.status === 'verified' && (existing.cloud_missing_count || 0) > 0 && !enqueuedIds.has(`f:${existing.id}`)) {
      void recheckCloudOnCached(existing, cl, mode)
    }
    return
  }

  const item = getIndexItemByFilename(relative, user) || getIndexItemByFilename(path.basename(localPath), user)
  const row = upsertBackupFile({
    user,
    folderType,
    localPath,
    remotePath,
    source: meta.source || item?.source || existing?.source || null,
    songmid: meta.songmid || item?.id || existing?.songmid || null,
    quality: meta.quality || item?.quality || existing?.quality || null,
    mode,
    status: 'pending',
    direction: 'upload',
    cacheMetadata: item ? JSON.stringify(item) : existing?.cache_metadata,
  })
  void enqueueUpload(row, cl, mode)
  if (cfg.includeNonAudio) {
    queueAttachmentsForFile(user, folderType, localPath, row, dir, cl, cfg)
  }
  lazyStartScheduler()
}

/**
 * 播放上报（Subsonic scrobble）到达后调用：把该曲已落盘的播放缓存排队上传。
 * 仅在 openlist.onlyPlayed 开启时有实际动作——这些文件落盘时被跳过了。
 * 幂等：已在队列或已上传的文件会被 onFileCached 内部的既有状态检查挡掉。
 */
export function onSongPlayed(user: string, songIds: string[]): void {
  queueCachedUpload(user, songIds, false)
}

/**
 * 用户显式点「下载」时调用：即便没有播放记录，也要把该曲的播放缓存留档到云端。
 * 覆盖「文件早已落盘、当时被 onlyPlayed 跳过」的情况（命中缓存不会再触发落盘事件）。
 */
export function onExplicitDownload(user: string, songIds: string[]): void {
  queueCachedUpload(user, songIds, true)
}

function queueCachedUpload(user: string, songIds: string[], explicit: boolean): void {
  const cfg = getConfig()
  if (!cfg.enable || !cfg.onlyPlayed || isCloudRestoreRunning()) return
  const dbUser = normalizeUser(user)
  const entry = cfg.userBackups.find(u => u.user === dbUser && u.enabled)
  if (!entry || effectiveMode(entry, cfg) === 'download') return
  if (!folderEnabled(dbUser, 'cache', cfg)) return
  for (const raw of songIds) {
    const id = String(raw || '').trim()
    if (!id) continue
    for (const file of findCachedFilesBySongId(dbUser, id)) {
      if (file.folder !== 'cache') continue
      try {
        onFileCached(dbUser, file.folder, file.localPath, { songmid: id, explicit })
      } catch (e: any) {
        console.warn('[openlist-backup] 播放/下载后补传失败:', file.localPath, e?.message || e)
      }
    }
  }
}

/**
 * 保存配置、某用户模式变为 upload-delete 时，对本地 cache/music 存量文件触发一次性迁移：
 * 统一经过上传与内容校验流程，不能凭旧的 verified/completed 状态直接删除本地。
 * 仅 cache/music 生效；system/data/list 受 PROTECTED_LOCAL_TYPES 保护，永不删本地。
 */
export async function triggerBackfillUploadDelete(user: string): Promise<void> {
  const cfg = getConfig()
  if (!cfg.enable) return
  const entry = cfg.userBackups.find(u => u.user === user && u.enabled)
  if (!entry || effectiveMode(entry, cfg) !== 'upload-delete' || isCloudRestoreRunning()) return
  const cl = getClient()
  if (!cl) return
  ensureBackupTables()

  const folders: Array<'cache' | 'music'> = ['cache', 'music']
  for (const folderType of folders) {
    if (!userFolderSyncEnabled(folderType)) continue
    if (!folderEnabled(user, folderType, cfg)) continue
    const dir = resolveUserDir(entry, folderType, cfg)
    if (!dir || !fs.existsSync(dir)) continue
    if (folderType === 'music' && musicDirCoveredByDataBackup(dir)) continue
    const locals = walkLocal(dir, folderType)
    for (const localPath of locals) {
      const existing = getBackupByLocalPath(user, folderType, localPath)
      if (existing && enqueuedIds.has(`f:${existing.id}`)) continue
      // [onlyPlayed] 回填迁移同样只处理播放过的缓存，避免把预加载文件批量搬上云
      if (shouldSkipUnplayed(cfg, user, folderType, existing?.songmid, localPath, dir)) continue
      const relative = path.relative(dir, localPath).replace(/\\/g, '/')
      const remotePath = cl.resolveRemotePath(`${user}/${folderType}/${relative}`)
      const item = getIndexItemByFilename(relative, user) || getIndexItemByFilename(path.basename(localPath), user)
      const row = upsertBackupFile({
        user,
        folderType,
        localPath,
        remotePath,
        source: existing?.source || item?.source || null,
        songmid: existing?.songmid || item?.id || null,
        quality: existing?.quality || item?.quality || null,
        mode: 'upload-delete',
        status: 'pending',
        direction: 'upload',
        cacheMetadata: item ? JSON.stringify(item) : existing?.cache_metadata,
      })
      void enqueueUpload(row, cl, 'upload-delete')
      if (cfg.includeNonAudio) queueAttachmentsForFile(user, folderType, localPath, row, dir, cl, cfg)
    }
  }
  lazyStartScheduler()
}

/**
 * 订阅通用「文件落盘」事件（由 fileCache 在音频写入后发出，事件本身与 openlist 无关），
 * 落盘即排程一次防抖全量同步。这样 fileCache 不直接依赖 openlist 实现，仅发中性事件。
 */
export function registerFileCacheSyncHook(): void {
  const lx = (globalThis as any).lx
  if (!lx || lx.openlistCacheHooksRegistered) return
  lx.openlistCacheHooksRegistered = true
  ;(lx.fileCachedListeners ??= []).push((info: { dir?: string }) => {
    const selectedData = lx.config?.['backup.openlist.types'] !== undefined
    // 播放缓存落盘已经由专用上传钩子处理，不要每播放一首歌就全盘扫描数据备份。
    if (!selectedData || info.dir && isSubPath(path.resolve(info.dir), path.resolve(lx.dataPath, 'music'))) lx.scheduleOpenlistSync?.()
  })
  ;(lx.fileCachedUploadListeners ??= []).push((info: any) => {
    onFileCached(info.user, info.folderType, info.localPath, info.meta)
  })
  // 以下为 fileCache 反向调用的统一出口，避免 fileCache 直接 import openlist 模块
  lx.cacheRestoreResolver = (user: string, folderType: 'cache' | 'music', dir: string, baseName: string, quality: string, signal?: AbortSignal) =>
    tryRestoreFromOpenlist(user, folderType, dir, baseName, quality, signal)
  lx.softDeleteLocalFileByPath = (localPath: string) => { if (getConfig().enable) softDeleteLocalFileByPath(localPath) }
  lx.getActiveBackupLocalPaths = () => {
    const cfg = getConfig()
    if (!cfg.enable) return new Set()
    const paths = getActiveBackupLocalPaths(MAX_AUTO_RETRIES)
    return new Set(listAllBackups().filter(row => rowEnabled(row, cfg) && paths.has(row.local_path)).map(row => row.local_path))
  }
}

// ---------- 验证轮询（确认网盘已落库，并按模式决定删本地/补缓存）----------

export async function verifyPending(): Promise<void> {
  // isTaskRunning() 覆盖「存量文件批量改名」：改名期间不改动远端基线。
  if (verifyRunning || syncJob || manualTransfers || isCloudRestoreRunning() || isTaskRunning()) return
  const releaseBackup = beginCloudBackup()
  verifyRunning = true
  try {
    const cl = getClient()
    if (!cl) return
    const cfg = getConfig()
    const health = getOpenlistConnection()
    if (health.nextProbeAt > Date.now()) return
    if ((await probeOpenlistConnection()).state !== 'online') return
    const source = metadataSource()
    const observations = metadataObservations(source)
    const probeNow = Date.now()
    // 常态轮询不再对每条已验证记录发一次 getFileInfo：只有待确认落库、基线变化、
    // 异常状态、upload-delete 待清理，或到达低频兜底周期的记录才需要远端核对。
    const needsRecheck = (row: any): boolean => {
      if (row.status !== 'verified' || row.error) return true
      if (effectiveModeFromRow(row, cfg) === 'upload-delete' && row.local_path && fs.existsSync(row.local_path)) return true
      const observed = observations(row.remote_path, 'remote')
      if (!observed || observed.state !== 'same' || observed.baseline !== metadataBaseline(row)) return true
      return probeNow - (observed.checkedAt || 0) >= VERIFIED_RECHECK_INTERVAL_MS
    }
    const rows = [...listBackupByStatus('completed'), ...listBackupByStatus('verified')].filter(needsRecheck)
    for (const row of rows) {
      if (!rowEnabled(row, cfg) || enqueuedIds.has(`f:${row.id}`)) continue
      try {
        const info = await cl.getFileInfo(row.remote_path)
        observeRemote(row, info)
        if (row.status === 'verified' && !(effectiveModeFromRow(row, cfg) === 'upload-delete' && fs.existsSync(row.local_path))) {
          // 保留同步基线；远端变化应由同步引擎处理，不能在此覆盖基线。
          const valid = info.size === row.size
          if (!valid) {
            const missingCount = row.cloud_missing_count || 0
            if (missingCount >= MAX_CLOUD_MISSING_RETRIES) {
              setBackupStatus(row.id, row.status, { error: cloudMissingError(missingCount) })
            } else {
              const next = missingCount + 1
              setBackupStatus(row.id, 'failed', { error: cloudMissingError(next), cloudMissingCount: next, retryCount: (row.retry_count || 0) + 1 })
            }
          } else if (row.error) {
            // 云端已恢复一致：清掉错误文案，但保留 cloud_missing_count 累积计数（限次依据）
            setBackupStatus(row.id, 'verified', { error: null })
          }
          continue
        }
        if (info && info.size != null) {
          // 仅当远端大小与本地文件一致时才确认上传成功，避免仅凭路径存在误判
          let sizeMatch = row.size != null && row.size === info.size
          if (row.local_path && fs.existsSync(row.local_path)) {
            try { sizeMatch = sizeMatch && !!row.local_hash && hashFile(row.local_path) === row.local_hash } catch { sizeMatch = false }
          }
          if (!sizeMatch) {
            setBackupStatus(row.id, 'failed', { error: '上传校验不一致，保留本地文件并重新上传', retryCount: (row.retry_count || 0) + 1 })
            continue
          }
          const mode = effectiveModeFromRow(row, cfg)
          if (mode === 'upload-delete' && !PROTECTED_LOCAL_TYPES.has(row.folder_type) && fs.existsSync(row.local_path)) {
            if (!row.local_hash || !await cl.verifyFile(row.remote_path, row.local_hash) || (fs.existsSync(row.local_path) && hashFile(row.local_path) !== row.local_hash)) {
              setBackupStatus(row.id, 'failed', { error: '远端内容校验失败，保留本地文件', retryCount: (row.retry_count || 0) + 1 })
              continue
            }
          }
          if (!rowEnabled(row) || getBackupById(row.id)?.deleted_at) continue
          setBackupStatus(row.id, 'verified', { size: info.size, remotePath: row.remote_path, remoteMtime: parseMod(info.modified), error: null, retryCount: 0 })
          if (mode === 'upload-delete' && !PROTECTED_LOCAL_TYPES.has(row.folder_type) && row.local_path && fs.existsSync(row.local_path)) {
            try {
              fs.unlinkSync(row.local_path)
              removeLocalCache(row)
              softDeleteLocalFile(row.user, row.local_path)
              // 附件在下方独立校验实际内容后清理。
            } catch { /* ignore */ }
          }
        }
      } catch (e: any) {
        if (!(e instanceof OpenListNotFoundError) && (await probeOpenlistConnection()).state !== 'online') return
        observeRemote(row, undefined, e)
        if (e instanceof OpenListNotFoundError) {
          // 云端 404：按「因缺失被自动重传」的累积次数限流。
          // 本地已不存在时（upload-delete 常见）不自动重传，只打标提示用户重新落盘（钩子会接管）。
          const localExists = !!row.local_path && fs.existsSync(row.local_path)
          const missingCount = row.cloud_missing_count || 0
          if (!localExists) {
            // 本地已删：标记为 missing（不标 failed 也不再当作 verified 命中），并写入缺失计数与文案，让下次落盘钩子能接管。
            // 达到上限后只写文案，不再累积，避免轮询反复 +1。
            const next = Math.min(missingCount + 1, MAX_CLOUD_MISSING_RETRIES)
            setBackupStatus(row.id, row.status, { cloudMissingCount: next, error: cloudMissingError(next) })
          } else if (missingCount >= MAX_CLOUD_MISSING_RETRIES) {
            setBackupStatus(row.id, row.status, { error: cloudMissingError(missingCount) })
          } else {
            const next = missingCount + 1
            setBackupStatus(row.id, 'failed', { error: cloudMissingError(next), cloudMissingCount: next })
          }
        } else {
          setBackupStatus(row.id, row.status, { error: String(e?.message || e) })
        }
      }
    }
    // 失败自动重投（限次，超过 MAX_AUTO_RETRIES 后保持 failed，由用户手动重试）
    for (let row of listBackupByStatus('failed')) {
      if (!rowEnabled(row, cfg)) continue
      row = currentUploadRow(row, cl)
      if ((row.retry_count || 0) >= MAX_AUTO_RETRIES) continue
      // 云端缺失导致的重传达上限后停止自动重投，仅保留手动入口（手动会重置计数）
      if ((row.cloud_missing_count || 0) >= MAX_CLOUD_MISSING_RETRIES) continue
      const mode = effectiveModeFromRow(row, cfg)
      try {
        if (row.direction === 'download' || mode === 'download') {
          if (row.local_path) await downloadOne(row, cl, mode)
        } else {
          // 不再以「本地文件存在」为门禁：本地缺失时 uploadOne 会尝试按源重拉（缓存被清理/容器重建丢失的自愈）
          enqueueUpload(row, cl, mode)
        }
      } catch { /* ignore */ }
    }
    // 无活动队列项的 uploading 是进程中断留下的孤儿，立即恢复，不能用轮询刷新的时间判断。
    const STALE_MS = 10 * 60 * 1000
    const now = Date.now()
    for (const row of listBackupByStatus('pending')) {
      if (!rowEnabled(row, cfg)) continue
      if (row.direction === 'download') await downloadOne(row, cl, effectiveModeFromRow(row, cfg))
      else enqueueUpload(row, cl, effectiveModeFromRow(row, cfg))
    }
    for (const row of listBackupByStatus('uploading')) {
      if (!rowEnabled(row, cfg) || enqueuedIds.has(`f:${row.id}`)) continue
      if (row.direction === 'download') await downloadOne(row, cl, effectiveModeFromRow(row, cfg))
      else enqueueUpload(row, cl, effectiveModeFromRow(row, cfg))
    }
    for (const att of listAttachmentsByStatus('pending')) if (folderEnabled(att.user, att.folder_type, cfg)) enqueueAttachment(att, cl)
    for (const att of listAttachmentsByStatus('uploading')) {
      if (!folderEnabled(att.user, att.folder_type, cfg)) continue
      if (now - (att.updated_at || 0) > STALE_MS) enqueueAttachment(att, cl)
    }

    // 附件二次校验
    for (const att of listAttachmentsToVerify()) {
      if (!folderEnabled(att.user, att.folder_type) || enqueuedIds.has(`a:${att.id}`)) continue
      try {
        const info = await cl.getFileInfo(att.remote_path)
        if (info && info.size != null && info.size === att.size) setAttachmentStatus(att.id, 'verified', { size: info.size, error: null })
      } catch { /* ignore */ }
    }
    // 附件往往晚于音频完成上传，不能只在音频第一次 verified 时清理。
    for (const row of listBackupByStatus('verified')) {
      if (!rowEnabled(row, cfg) || effectiveModeFromRow(row, cfg) !== 'upload-delete' || fs.existsSync(row.local_path)) continue
      for (const att of listAttachments(row.id)) {
        if (att.status !== 'verified' || !att.local_path || !fs.existsSync(att.local_path) || countLocalPathRefs(att.local_path, row.id, att.id) > 0) continue
        const hash = hashFile(att.local_path)
        if (await cl.verifyFile(att.remote_path, hash) && fs.existsSync(att.local_path) && hashFile(att.local_path) === hash) {
          fs.unlinkSync(att.local_path)
          softDeleteLocalFile(row.user, att.local_path)
        }
      }
    }
  } catch (e) {
    console.warn('[openlist-backup] 验证轮询出错:', e)
  } finally {
    verifyRunning = false
    releaseBackup()
  }
}

function lazyStartScheduler(): void {
  startVerifyScheduler()
}

let connectionTimer: ReturnType<typeof setInterval> | null = null
let nextScheduledSync = 0
let nextScheduledCheck = 0
let lastSyncResult: { at: number; uploaded: number; downloaded: number; deleted: number; errors: string[] } | null = null
export function getOpenlistRuntimeStatus() {
  const scheduled = getConfig().enable && !isCloudRestoreRunning()
  const rows = listBackups()
  const counts: Record<string, number> = { pending: 0, uploading: 0, completed: 0, failed: 0 }
  for (const row of rows) {
    const status = row.status === 'verified' ? 'completed' : row.status
    if (status in counts) counts[status]++
  }
  return { running: !!syncJob || !!activeUploads || !!manualTransfers, checking: verifyRunning,
    nextSyncAt: scheduled && syncTimer ? nextScheduledSync : 0,
    nextCheckAt: scheduled && verifyTimer ? nextScheduledCheck : 0,
    counts, lastRun: lastSyncResult,
    lastRecordAt: rows.reduce((max, row) => Math.max(max, Number(row.updated_at) || 0), 0),
    lastError: rows.find(row => row.status === 'failed')?.error || null }
}

export function startVerifyScheduler(): void {
  const cfg = getConfig()
  const signature = JSON.stringify([cfg.enable, cfg.verifyInterval, cfg.syncInterval])
  if (signature === schedulerSignature) return
  stopVerifyScheduler()
  schedulerSignature = signature
  if (!cfg.enable) return
  const delay = (minutes: number, fallback: number) => Number.isFinite(minutes) && minutes > 0 ? Math.min(2147483647, Math.max(60000, minutes * 60000)) : fallback * 60000
  const checkDelay = delay(cfg.verifyInterval, 5), syncDelay = delay(cfg.syncInterval, 60)
  nextScheduledCheck = Date.now() + checkDelay
  nextScheduledSync = Date.now() + syncDelay
  verifyTimer = setInterval(() => { nextScheduledCheck = Date.now() + checkDelay; void verifyPending() }, checkDelay)
  syncTimer = setInterval(() => { nextScheduledSync = Date.now() + syncDelay; void runSyncNow().catch(e => console.warn('[OpenList] 定时同步失败:', e)) }, syncDelay)
  verifyTimer.unref()
  syncTimer.unref()
  connectionTimer = setInterval(() => {
    const status = getOpenlistConnection()
    if (status.nextProbeAt && Date.now() >= status.nextProbeAt) void probeOpenlistConnection().then(result => {
      if (result.state === 'online') void verifyPending()
    }).catch(error => console.warn('[OpenList] 连接探测失败:', error))
  }, 10000)
  connectionTimer.unref()
  void verifyPending()
}

export function stopVerifyScheduler(): void {
  cancelEventSync()
  if (connectionTimer) clearInterval(connectionTimer)
  connectionTimer = null
  nextScheduledCheck = 0
  nextScheduledSync = 0
  if (verifyTimer) {
    clearInterval(verifyTimer)
    verifyTimer = null
  }
  if (syncTimer) clearInterval(syncTimer)
  syncTimer = null
  schedulerSignature = ''
}

// ---------- 手动同步引擎（download / sync / upload 全量）----------

function walkLocal(dir: string, folderType: 'cache' | 'music' | 'list', out: string[] = []): string[] {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkLocal(p, folderType, out)
    else if (e.isFile() && (folderType === 'list' ? e.name === 'snapshotInfo.json' || e.name.startsWith('snapshot_') : isAudio(e.name))) out.push(p)
  }
  return out
}

function walkLocalAll(dir: string, map = new Map<string, string>(), root = dir): Map<string, string> {
  if (!fs.existsSync(dir)) return map
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkLocalAll(p, map, root)
    else if (e.isFile()) map.set(path.relative(root, p).replace(/\\/g, '/'), p)
  }
  return map
}

/**
 * 本地内容是否变化。一轮同步内同一路径只算一次 SHA-256（见 openlistLocalChange）；
 * 跨轮一律重算，因此「同大小 + 恢复 mtime 的内容改写」仍能被检测到。
 */
function localChanged(row: any, useMemo = true): boolean {
  return localChangeChecker.changed(row, useMemo)
}

async function downloadDirection(entry: UserBackupCfg, cl: OpenListClient, cfg: BackupConfig, folderType: 'cache' | 'music' | 'list', summary: SyncSummary): Promise<void> {
  const dir = resolveUserDir(entry, folderType, cfg)
  if (!dir) return
  const remoteBase = cl.resolveRemotePath(entry.user + '/' + folderType)
  let remoteFiles: Awaited<ReturnType<OpenListClient['listFilesRecursive']>>
  try { remoteFiles = await cl.listFilesRecursive(remoteBase) }
  catch (e) { if (e instanceof OpenListNotFoundError) return; throw e }
  const localMap = walkLocalAll(dir)
  const mode = effectiveMode(entry, cfg)
  const recovery = await readRecoveryManifest(cl)
  for (const rf of remoteFiles) {
    if (rf.isDir) continue
    if (!rf.path.startsWith(remoteBase + '/')) throw new Error('远端文件不在配置的同步目录内')
    const rel = rf.path.slice(remoteBase.length + 1)
    const target = path.resolve(dir, rel)
    if (!isSubPath(target, path.resolve(dir)) || target === path.resolve(dir)) throw new Error('远端路径超出同步目录')
    // 不跟随本地目录联接，避免写入同步目录之外。
    let parent = target
    while (parent !== path.resolve(dir)) {
      if (fs.existsSync(parent) && fs.lstatSync(parent).isSymbolicLink()) throw new Error('同步目标包含符号链接')
      parent = path.dirname(parent)
    }
    const isAud = isAudio(rel)
    const isListFile = folderType === 'list' && rel.endsWith('.json')
    if (!isAud && !isListFile) continue  // 附件由所属音频负责恢复
    const existing = getBackupByLocalPath(entry.user, folderType, target)
    const metadata = recovery?.cache.find(item => item.user === entry.user && item.folder === folderType && item.relative === rel)
    if (existing?.deleted_at || existing?.status === 'deleted' || enqueuedIds.has('f:' + existing?.id)) continue
    if (localMap.has(rel)) {
      const rm = parseMod(rf.modified)
      const remoteChanged = existing ? rf.size !== existing.size || (rm != null && existing.remote_mtime != null && rm !== existing.remote_mtime) : true
      if (!remoteChanged) continue
      // 双侧均改动时较新者优先；时间不明确时保留本地，避免覆盖用户修改。
      if (mode === 'sync' && (!existing || localChanged(existing))) {
        if (rm == null || rm <= fs.statSync(target).mtimeMs) continue
      }
    }
    const row = upsertBackupFile({
      user: entry.user, folderType, localPath: target, remotePath: rf.path, mode,
      size: existing?.size, source: metadata?.source || existing?.source, songmid: metadata?.songmid || existing?.songmid,
      quality: metadata?.quality || existing?.quality, cacheMetadata: metadata?.metadata || existing?.cache_metadata,
      direction: 'download', status: 'pending',
    })
    if (metadata) for (const att of metadata.attachments) {
      const local = path.resolve(dir, att.relative)
      if (!isSubPath(local, path.resolve(dir))) throw new Error('缓存附件路径越界')
      upsertAttachment({ backupFileId: row.id, user: entry.user, folderType, localPath: local, remotePath: remoteBase + '/' + att.relative, category: att.category as any, size: att.size, status: 'pending' })
    }
    if (await downloadOne(row, cl, mode, metadata)) summary.downloaded++
    else summary.errors.push(entry.user + '/' + rel + ': 下载失败')
  }
}

async function uploadDirection(entry: UserBackupCfg, cl: OpenListClient, cfg: BackupConfig, folderType: 'cache' | 'music' | 'list', summary: SyncSummary): Promise<void> {
  const dir = resolveUserDir(entry, folderType, cfg)
  if (!dir) return
  // list 是歌单/不喜欢快照，属受保护类型：upload-delete 对其不生效，入库模式固定为 upload
  const mode = folderType === 'list' ? 'upload' : effectiveMode(entry, cfg)
  for (const lp of walkLocal(dir, folderType)) {
    const rel = path.relative(dir, lp).replace(/\\/g, '/')
    const remotePath = cl.resolveRemotePath(entry.user + '/' + folderType + '/' + rel)
    const existing = getBackupByLocalPath(entry.user, folderType, lp)
    if ((existing?.deleted_at || existing?.status === 'deleted') && !localChanged(existing)) continue
    if (existing && enqueuedIds.has('f:' + existing.id)) continue
    if (existing?.status === 'completed' && existing.remote_path === remotePath && !localChanged(existing) && await remoteMatchesBackup(cl, existing, remotePath)) continue
    if (existing?.status === 'failed' && existing.retry_count >= MAX_AUTO_RETRIES && existing.remote_path === remotePath) continue
    const unchanged = existing?.status === 'verified' && !localChanged(existing) && existing.remote_path === remotePath && await remoteMatchesBackup(cl, existing, remotePath)
    // 缓存条目带子目录时 filename 是相对路径，优先按相对路径匹配，回退到文件名
    const item = getIndexItemByFilename(rel, entry.user) || getIndexItemByFilename(path.basename(lp), entry.user)
    // [onlyPlayed] 定时/手动全量同步也只上传播放过的缓存，避免预加载文件被顺带推上云
    if (cfg.onlyPlayed && folderType === 'cache' && !isSongPlayed(entry.user, [item?.id, item?.songmid, existing?.songmid], cfg.onlyPlayedCompleted)) continue
    let row = existing
    if (!unchanged) {
      row = upsertBackupFile({
        user: entry.user, folderType, localPath: lp, remotePath, mode, direction: 'upload', status: 'pending',
        source: item?.source || existing?.source, quality: item?.quality || existing?.quality,
        songmid: item?.id || item?.songmid || existing?.songmid,
        cacheMetadata: item ? JSON.stringify(item) : existing?.cache_metadata,
      })
      enqueueUpload(row, cl, mode)
      summary.uploaded++
    }
    if (row && cfg.includeNonAudio && folderType !== 'list') queueAttachmentsForFile(entry.user, folderType, lp, row, dir, cl, cfg)
  }
}

async function preserveDeletedBackup(row: any, cl: OpenListClient, remoteExists: boolean) {
  const root = path.resolve(global.lx.dataPath, 'backups', 'openlist-recycle')
  const dir = path.resolve(root, crypto.randomUUID())
  if (!isSubPath(dir, root) || dir === root) throw new Error('回收目录无效，已取消删除')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ at: Date.now(), source: metadataSource(), row, attachments: listAttachments(row.id) }), { mode: 0o600 })
  if (fs.existsSync(row.local_path)) {
    fs.copyFileSync(row.local_path, path.join(dir, 'file'))
    if (row.local_hash && hashFile(path.join(dir, 'file')) !== row.local_hash) throw new Error('保存回收副本时发现本地文件变化，已取消删除')
  }
  else if (remoteExists) await cl.download(row.remote_path, path.join(dir, 'file'), undefined, undefined, row.local_hash || undefined)
  for (const att of listAttachments(row.id)) {
    if (att.local_path && fs.existsSync(att.local_path)) fs.copyFileSync(att.local_path, path.join(dir, 'attachment-' + att.id))
    else if (att.remote_path) await cl.download(att.remote_path, path.join(dir, 'attachment-' + att.id))
  }
}
async function deletionDetection(entry: UserBackupCfg, cl: OpenListClient, cfg: BackupConfig, folderType: 'cache' | 'music' | 'list', summary: SyncSummary): Promise<void> {
  const rows = listBackupsByUserFolder(entry.user, folderType)
  const observations = new Map<number, Awaited<ReturnType<OpenListClient['getFileInfo']>> | null>()
  let deletions = 0
  for (const row of rows) {
    if (!['verified', 'completed'].includes(row.status) || enqueuedIds.has('f:' + row.id)) continue
    let info = null
    try { info = await cl.getFileInfo(row.remote_path) } catch (error) { if (!(error instanceof OpenListNotFoundError)) throw error }
    observations.set(row.id, info)
    if ((!info && fs.existsSync(row.local_path) && !localChanged(row)) ||
        (info && !fs.existsSync(row.local_path) && folderType !== 'cache' && getLocalFile(row.user, row.local_path) && row.local_hash)) deletions++
  }
  if (deletions > 20) throw new Error('检测到超过 20 项删除，已暂停本目录同步；请核对本地目录和云端挂载后再处理')
  for (const row of rows) {
    if (!['verified', 'completed'].includes(row.status) || enqueuedIds.has('f:' + row.id)) continue
    if (listAttachments(row.id).some(a => enqueuedIds.has(`a:${a.id}`))) continue
    const localExists = fs.existsSync(row.local_path)
    const info = observations.get(row.id) || null
    if (!localExists && info) {
      // cache 是可淘汰的副本，缺失不代表用户希望删除云端。
      // 显式清理登记也保留远端；只有音乐/快照的已同步文件缺失才传播删除。
      const registered = getLocalFile(row.user, row.local_path)
      if (folderType === 'cache' || !registered || !row.local_hash) continue
      const rm = parseMod(info.modified)
      if (info.size !== row.size || (rm != null && row.remote_mtime != null && rm !== row.remote_mtime)) continue
      await preserveDeletedBackup(row, cl, true)
      const latest = await cl.getFileInfo(row.remote_path)
      if (latest.size !== info.size || latest.modified !== info.modified || fs.existsSync(row.local_path)) continue
      await cl.remove(row.remote_path)
    } else if (!info && localExists) {
      // 本地有尚未同步的新修改时保留它，让上传方向重建远端。
      if (localChanged(row)) continue
      await preserveDeletedBackup(row, cl, false)
      if (localChanged(row)) continue
      fs.unlinkSync(row.local_path)
    } else if (info || localExists) continue
    softDeleteLocalFile(row.user, row.local_path)
    removeLocalCache(row)
    // 级联附件并留下墓碑，防止本轮扫描立即把删除操作反向补回。
    const deleted = await deleteOpenlistBackups([row.id], true)
    summary.errors.push(...deleted.remoteFailed)
    summary.deleted++
  }
}

interface SyncSummary {
  uploaded: number
  downloaded: number
  deleted: number
  errors: string[]
}

/** 把本服务的 config.js 上传到 OpenList（路径 <root>/_system/config.js），作为云端灾备；仅当全局开关开启时由 runSyncNow 调用 */
async function backupSystemConfigFile(cl: OpenListClient, _cfg: BackupConfig, summary: SyncSummary): Promise<void> {
  const lx = (globalThis as any).lx
  const configPath: string = lx?.configPath || process.env.CONFIG_PATH || path.join(lx?.dataPath || '.', 'config.js')
  if (!configPath || !fs.existsSync(configPath)) return
  const remotePath = cl.resolveRemotePath('_system/config.js')
  await cl.ensureDir(path.posix.dirname(remotePath))
  const info = await cl.upload(configPath, remotePath)
  upsertBackupFile({
    user: '_system',
    folderType: 'system',
    localPath: configPath,
    remotePath,
    mode: 'upload',
    status: 'verified',
    size: info?.size ?? null,
  })
  summary.uploaded++
}

/**
 * 额外保留带时间戳的系统配置「时间点副本」，用于回溯历史配置。
 * - 主镜像（_data/config.js 或 _system/config.js）文件名保持不变，恢复逻辑只扫 _data，
 *   因此历史副本放在独立的 _system/config-history/ 下，不参与恢复、也不会被 backupType 识别。
 * - 文件名含内容指纹（md5 前 8 位）：配置未变化时不会重复产生副本。
 * - 仅当系统配置确实被云端备份时才触发（统一模型的 system 类型 / 旧模型 backupSystemConfig），
 *   并按 configBackup.retentionDays 清理过期的历史副本。
 */
async function backupSystemConfigHistory(cl: OpenListClient, cfg: BackupConfig, summary: SyncSummary): Promise<void> {
  const lx: any = (globalThis as any).lx
  const configPath: string = lx?.configPath || process.env.CONFIG_PATH || path.join(lx?.dataPath || '.', 'config.js')
  if (!configPath || !fs.existsSync(configPath)) return
  const selectedData = lx?.config?.['backup.openlist.types'] !== undefined
  const shouldBackupSystem = selectedData
    ? getBackupTypes('openlist', lx?.config as any).includes('system')
    : cfg.backupSystemConfig
  if (!shouldBackupSystem) return

  const fingerprint = crypto.createHash('md5').update(fs.readFileSync(configPath)).digest('hex').slice(0, 8)
  const historyDir = cl.resolveRemotePath('_system/config-history')
  await cl.ensureDir(historyDir)
  let files: Awaited<ReturnType<OpenListClient['listFilesRecursive']>> = []
  try { files = await cl.listFilesRecursive(historyDir) } catch (e) { if (!(e instanceof OpenListNotFoundError)) throw e }
  const historyNameRe = /^config-\d{4}-\d{2}-\d{2}_\d{6}-[0-9a-f]{8}\.js$/
  const days = Number(lx?.config?.['configBackup.retentionDays'])
  const cutoff = Date.now() - (Number.isFinite(days) && days > 0 ? days : 7) * 24 * 60 * 60 * 1000
  for (const f of files) {
    if (f.isDir || !historyNameRe.test(f.name)) continue
    const modified = parseMod(f.modified)
    if (modified == null || modified >= cutoff) continue
    await cl.remove(f.path)
  }
  // 进程重启后内存指纹丢失，用远端已有的同名指纹文件兜底去重
  if (files.some(f => !f.isDir && f.name.endsWith(`-${fingerprint}.js`) && historyNameRe.test(f.name) && (parseMod(f.modified) ?? 0) >= cutoff)) return
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  await cl.upload(configPath, `${historyDir}/config-${stamp}-${fingerprint}.js`)
  summary.uploaded++
}

function dataBackupContext() {
  return { dataPath: global.lx.dataPath, configPath: global.lx.configPath, config: global.lx.config as any }
}

const SHARED_COVER_STEMS = new Set(['cover', 'folder', 'front'])

function normFsComparePath(p: string): string {
  const resolved = path.resolve(p)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isSubPathCaseAware(child: string, parent: string): boolean {
  const nc = normFsComparePath(child)
  const np = normFsComparePath(parent)
  return nc === np || nc.startsWith(np + path.sep)
}

function rewritePathPrefix(filePath: string | null | undefined, oldDir: string, newDir: string): string | null {
  if (!filePath) return null
  const resolved = path.resolve(filePath)
  const oldResolved = path.resolve(oldDir)
  const newResolved = path.resolve(newDir)
  const cmpFile = process.platform === 'win32' ? resolved.toLowerCase() : resolved
  const cmpOld = process.platform === 'win32' ? oldResolved.toLowerCase() : oldResolved
  if (cmpFile === cmpOld) return newResolved
  if (cmpFile.startsWith(cmpOld + path.sep)) {
    const rel = resolved.slice(oldResolved.length + 1)
    return path.join(newResolved, rel)
  }
  return null
}

/**
 * 云端安全移动/重命名（纯元数据操作，零字节重传）：
 * - 同目录改名：rename(oldRemotePath, newBase)
 * - 跨目录不改名：ensureDir(newDir) -> move(oldDir, newDir, [oldBase])
 * - 跨目录且同时改名：先在 oldDir 内 rename（若 newBase 在 oldDir 无冲突直接改 newBase，
 *   否则改唯一临时名 .lx-mv-<8hex><ext>），再 ensureDir(newDir) -> move(oldDir, newDir, [stagedName])，
 *   若使用了临时名再在 newDir 内 rename 成 newBase；彻底避免目标目录已存在同名旧 oldBase 导致的中转冲突。
 */
async function moveRemotePathSafely(cl: OpenListClient, oldRemotePath: string, newRemotePath: string): Promise<void> {
  if (oldRemotePath === newRemotePath) return
  const oldDir = path.posix.dirname(oldRemotePath)
  const newDir = path.posix.dirname(newRemotePath)
  const oldBase = path.posix.basename(oldRemotePath)
  const newBase = path.posix.basename(newRemotePath)
  if (oldDir === newDir) {
    if (oldBase !== newBase) await cl.rename(oldRemotePath, newBase)
    return
  }
  if (oldBase === newBase) {
    await cl.ensureDir(newDir)
    await cl.move(oldDir, newDir, [oldBase])
    return
  }
  // 跨目录且同时改名：先在源目录内改名或暂存为唯一临时名，再 move 到目标目录
  let newBaseInOldDir = false
  try {
    await cl.getFileInfo(path.posix.join(oldDir, newBase))
    newBaseInOldDir = true
  } catch (e) {
    if (!(e instanceof OpenListNotFoundError)) throw e
  }
  const stagedName = newBaseInOldDir
    ? `.lx-mv-${crypto.randomBytes(4).toString('hex')}${path.posix.extname(newBase)}`
    : newBase
  await cl.rename(oldRemotePath, stagedName)
  await cl.ensureDir(newDir)
  await cl.move(oldDir, newDir, [stagedName])
  if (stagedName !== newBase) {
    await cl.rename(path.posix.join(newDir, stagedName), newBase)
  }
}

/**
 * 基于 SHA-256 的自动本地 Move 识别（Move Reconciliation）：
 * 当用户在 NAS / 文件管理器中手动移动或重命名已备份文件时，在删除检测 / 上传下载之前
 * 按 size O(1) 预过滤 + SHA-256 严格 1:1 匹配，执行云端元数据移动（零字节重传）并原子更新 SQLite，
 * 避免触发误删、删除熔断或全量重传。
 */
export async function reconcileLocalMoves(
  cl: OpenListClient,
  dbUser: string,
  folderType: 'cache' | 'music' | 'list' | 'data',
  localDir: string,
  options?: { isUnifiedData?: boolean },
): Promise<{ moved: number; skipped: number; failed: number }> {
  const result = { moved: 0, skipped: 0, failed: 0 }
  if (!localDir || !fs.existsSync(localDir)) return result
  ensureBackupTables()
  const db = getBackupDb()
  const isUnifiedData = options?.isUnifiedData === true || (dbUser === '_system' && folderType === 'data')
  const effectiveUser = isUnifiedData ? '_system' : dbUser
  const effectiveFolder = isUnifiedData ? 'data' : folderType
  const resolvedRoot = path.resolve(localDir)

  // 1) 查询当前作用域下本地已缺失但有有效 SHA-256 与 size>0 的已同步记录
  const allScopeRows = db.prepare(
    `SELECT * FROM openlist_backup_files
     WHERE user = ? AND folder_type = ? AND deleted_at IS NULL`,
  ).all(effectiveUser, effectiveFolder) as any[]

  const trackedPaths = new Set<string>()
  const missingRows: any[] = []
  for (const row of allScopeRows) {
    if (row.local_path) trackedPaths.add(normFsComparePath(row.local_path))
    if (!['completed', 'verified'].includes(row.status)) continue
    if (!row.local_path || !row.local_hash || !(Number(row.size) > 0)) continue
    if (enqueuedIds.has(`f:${row.id}`)) continue
    if (!isSubPathCaseAware(row.local_path, resolvedRoot)) continue
    if (!fs.existsSync(row.local_path)) {
      missingRows.push(row)
    }
  }
  if (!missingRows.length) return result

  // 2) 建立 size 分桶预过滤，仅对 size 命中的未登记本地文件计算 SHA-256
  const missingSizes = new Set<number>(missingRows.map(r => Number(r.size)))
  const rawLocals: string[] = isUnifiedData
    ? Array.from(walkLocalAll(resolvedRoot).values())
    : walkLocal(resolvedRoot, effectiveFolder as 'cache' | 'music' | 'list')

  const localByHash = new Map<string, Array<{ localPath: string; size: number; mtimeMs: number }>>()
  for (const lp of rawLocals) {
    if (trackedPaths.has(normFsComparePath(lp))) continue
    let st: fs.Stats
    try { st = fs.statSync(lp) } catch { continue }
    if (!st.isFile() || !missingSizes.has(st.size)) continue
    let hash: string
    try { hash = hashBackupFile(lp) } catch { continue }
    let bucket = localByHash.get(hash)
    if (!bucket) {
      bucket = []
      localByHash.set(hash, bucket)
    }
    bucket.push({ localPath: lp, size: st.size, mtimeMs: st.mtimeMs })
  }
  if (!localByHash.size) return result

  // 3) 按 local_hash 严格 1:1 匹配；同 hash 多候选先按 basename 消歧，仍有歧义则保守跳过
  const missingByHash = new Map<string, any[]>()
  for (const row of missingRows) {
    const h = String(row.local_hash)
    let bucket = missingByHash.get(h)
    if (!bucket) {
      bucket = []
      missingByHash.set(h, bucket)
    }
    bucket.push(row)
  }

  const matchedPairs: Array<{ row: any; cand: { localPath: string; size: number; mtimeMs: number } }> = []
  for (const [hash, mRows] of missingByHash.entries()) {
    const cands = localByHash.get(hash)
    if (!cands || !cands.length) continue
    if (mRows.length === 1 && cands.length === 1) {
      matchedPairs.push({ row: mRows[0], cand: cands[0] })
      continue
    }
    // 同 hash 多副本：先按 basename 尝试精确消歧
    const mBaseCount = new Map<string, number>()
    const cBaseCount = new Map<string, number>()
    for (const r of mRows) {
      const b = path.basename(r.local_path)
      mBaseCount.set(b, (mBaseCount.get(b) || 0) + 1)
    }
    for (const c of cands) {
      const b = path.basename(c.localPath)
      cBaseCount.set(b, (cBaseCount.get(b) || 0) + 1)
    }
    const usedCandPaths = new Set<string>()
    let unmatchedRows = 0
    for (const r of mRows) {
      const b = path.basename(r.local_path)
      if (mBaseCount.get(b) === 1 && cBaseCount.get(b) === 1) {
        const cand = cands.find(c => path.basename(c.localPath) === b && !usedCandPaths.has(c.localPath))
        if (cand) {
          usedCandPaths.add(cand.localPath)
          matchedPairs.push({ row: r, cand })
          continue
        }
      }
      unmatchedRows++
    }
    // 仍存在歧义的记录全部保守跳过，绝不误移
    result.skipped += unmatchedRows
  }

  // 4) 对每个唯一匹配对执行云端元数据移动 + 同 stem 附件联动 + SQLite 原子更新
  const dataRoot = path.resolve((globalThis as any).lx?.dataPath || resolvedRoot)
  for (const { row, cand } of matchedPairs) {
    try {
      const relFromScope = path.relative(resolvedRoot, cand.localPath).replace(/\\/g, '/')
      let newRemotePath: string
      let newDbName: string
      if (isUnifiedData) {
        const relFromData = isSubPathCaseAware(cand.localPath, dataRoot)
          ? path.relative(dataRoot, cand.localPath).replace(/\\/g, '/')
          : relFromScope
        newRemotePath = cl.resolveRemotePath('_data/' + relFromData)
        newDbName = relFromData
      } else {
        newRemotePath = cl.resolveRemotePath(`${effectiveUser}/${effectiveFolder}/${relFromScope}`)
        newDbName = path.basename(cand.localPath)
      }

      const oldRemotePath = String(row.remote_path || '')
      if (oldRemotePath && oldRemotePath !== newRemotePath) {
        let oldExists = false
        try { await cl.getFileInfo(oldRemotePath); oldExists = true } catch (e) {
          if (!(e instanceof OpenListNotFoundError)) throw e
        }
        let newExists = false
        try { await cl.getFileInfo(newRemotePath); newExists = true } catch (e) {
          if (!(e instanceof OpenListNotFoundError)) throw e
        }
        if (oldExists && newExists) {
          // 目标已存在且源也存在：保守跳过，绝不覆盖
          result.skipped++
          continue
        }
        if (!oldExists && !newExists) {
          // 云端两边都不存在：跳过，交由后续上传流程处理
          result.skipped++
          continue
        }
        if (oldExists) {
          await moveRemotePathSafely(cl, oldRemotePath, newRemotePath)
        }
      }

      // 同步移动同 stem 附件（.lrc 等，排除 cover/folder/front 共享封面）
      const oldStem = path.basename(row.local_path, path.extname(row.local_path))
      const newStem = path.basename(cand.localPath, path.extname(cand.localPath))
      const newRemoteDir = path.posix.dirname(newRemotePath)
      const newLocalDir = path.dirname(cand.localPath)
      const attUpdates: Array<{ id: number; newLocalPath: string | null; newRemotePath: string }> = []

      for (const att of listAttachments(row.id)) {
        const attName = path.posix.basename(att.remote_path || att.local_path || '')
        if (!attName) continue
        const attExt = path.extname(attName)
        const attStem = attName.slice(0, attName.length - attExt.length)
        if (SHARED_COVER_STEMS.has(attStem.toLowerCase())) continue
        if (attStem !== oldStem) continue
        const nextAttName = newStem + attExt
        const nextAttRemotePath = path.posix.join(newRemoteDir, nextAttName)
        const nextAttLocalPath = att.local_path ? path.join(newLocalDir, nextAttName) : null

        if (att.remote_path && att.remote_path !== nextAttRemotePath) {
          try {
            let attOldExists = false
            try { await cl.getFileInfo(att.remote_path); attOldExists = true } catch (e) {
              if (!(e instanceof OpenListNotFoundError)) throw e
            }
            let attNewExists = false
            try { await cl.getFileInfo(nextAttRemotePath); attNewExists = true } catch (e) {
              if (!(e instanceof OpenListNotFoundError)) throw e
            }
            if (attOldExists && !attNewExists) {
              await moveRemotePathSafely(cl, att.remote_path, nextAttRemotePath)
            }
          } catch (e: any) {
            console.warn('[openlist-reconcile] 附件云端移动失败:', att.remote_path, e?.message || e)
          }
        }
        if (att.local_path && nextAttLocalPath && att.local_path !== nextAttLocalPath) {
          if (fs.existsSync(att.local_path) && !fs.existsSync(nextAttLocalPath)) {
            try {
              fs.mkdirSync(path.dirname(nextAttLocalPath), { recursive: true })
              fs.renameSync(att.local_path, nextAttLocalPath)
            } catch { /* ignore */ }
          }
        }
        attUpdates.push({ id: att.id, newLocalPath: nextAttLocalPath, newRemotePath: nextAttRemotePath })
      }

      // 更新 cache_metadata 中的 filename / subPath / 同 stem lyricFilename
      const relDir = path.posix.dirname(relFromScope)
      const newSubPath = relDir === '.' ? '' : relDir
      let nextMetadata = row.cache_metadata || ''
      if (row.cache_metadata) {
        try {
          const parsed = JSON.parse(row.cache_metadata)
          if (parsed && typeof parsed === 'object') {
            parsed.filename = relFromScope
            parsed.subPath = newSubPath
            if (typeof parsed.lyricFilename === 'string' && parsed.lyricFilename) {
              const lrcBase = path.posix.basename(parsed.lyricFilename.replace(/\\/g, '/'))
              const lrcExt = path.extname(lrcBase)
              const lrcStem = lrcBase.slice(0, lrcBase.length - lrcExt.length)
              if (lrcStem === oldStem && !SHARED_COVER_STEMS.has(lrcStem.toLowerCase())) {
                const nextLrcBase = newStem + lrcExt
                parsed.lyricFilename = newSubPath ? path.posix.join(newSubPath, nextLrcBase) : nextLrcBase
              }
            }
            nextMetadata = JSON.stringify(parsed)
          }
        } catch { /* keep original */ }
      }

      // 原子更新三张 SQLite 表
      const ts = Date.now()
      db.exec('BEGIN')
      try {
        db.prepare(
          `DELETE FROM openlist_backup_files
           WHERE user = ? AND folder_type = ? AND local_path = ? AND id != ? AND deleted_at IS NOT NULL`,
        ).run(row.user, row.folder_type, cand.localPath, row.id)
        db.prepare(
          `UPDATE openlist_backup_files
           SET local_path = ?, remote_path = ?, name = ?, local_mtime = ?, cache_metadata = ?, updated_at = ?
           WHERE id = ?`,
        ).run(cand.localPath, newRemotePath, newDbName, cand.mtimeMs, nextMetadata, ts, row.id)

        db.prepare(
          `DELETE FROM openlist_local_files
           WHERE user = ? AND local_path = ? AND deleted_at IS NOT NULL`,
        ).run(row.user, cand.localPath)
        db.prepare(
          `UPDATE openlist_local_files
           SET local_path = ?, filename = ?, file_modified_at = ?, updated_at = ?
           WHERE user = ? AND local_path = ?`,
        ).run(cand.localPath, path.basename(cand.localPath), Math.round(cand.mtimeMs), ts, row.user, row.local_path)

        for (const att of attUpdates) {
          if (att.newLocalPath) {
            db.prepare(
              `DELETE FROM openlist_backup_attachments
               WHERE user = ? AND folder_type = ? AND local_path = ? AND id != ? AND deleted_at IS NOT NULL`,
            ).run(row.user, row.folder_type, att.newLocalPath, att.id)
          }
          db.prepare(
            `UPDATE openlist_backup_attachments
             SET local_path = ?, remote_path = ?, updated_at = ?
             WHERE id = ?`,
          ).run(att.newLocalPath, att.newRemotePath, ts, att.id)
        }
        db.exec('COMMIT')
      } catch (dbErr) {
        db.exec('ROLLBACK')
        throw dbErr
      }

      result.moved++
    } catch (e: any) {
      console.warn('[openlist-reconcile] 移动对账失败:', row.local_path, '->', cand.localPath, e?.message || e)
      result.failed++
    }
  }

  return result
}

/**
 * 当 serverCacheLocation（root <-> data）切换并搬移目录时，
 * 原子重定位 DB 中 openlist_backup_files / openlist_local_files / openlist_backup_attachments 的 local_path 前缀，
 * 避免触发删除检测熔断或全量重传。
 */
export function relocateOpenlistBackupRoot(
  username: string,
  folder: 'cache' | 'music',
  oldDir: string,
  newDir: string,
): number {
  if (!oldDir || !newDir) return 0
  const oldNorm = path.resolve(oldDir)
  const newNorm = path.resolve(newDir)
  if (normFsComparePath(oldNorm) === normFsComparePath(newNorm)) return 0

  ensureBackupTables()
  const db = getBackupDb()
  const dbUser = normalizeUser(username)
  const ts = Date.now()
  let updatedFiles = 0

  const scopes: Array<{ user: string; folderType: string }> = [{ user: dbUser, folderType: folder }]
  if (folder === 'music') {
    scopes.push({ user: '_system', folderType: 'data' })
  }

  db.exec('BEGIN')
  try {
    for (const scope of scopes) {
      const backupRows = db.prepare(
        `SELECT id, local_path FROM openlist_backup_files WHERE user = ? AND folder_type = ?`,
      ).all(scope.user, scope.folderType) as Array<{ id: number; local_path: string }>
      for (const row of backupRows) {
        const nextLocal = rewritePathPrefix(row.local_path, oldNorm, newNorm)
        if (!nextLocal || nextLocal === row.local_path) continue
        db.prepare(
          `DELETE FROM openlist_backup_files
           WHERE user = ? AND folder_type = ? AND local_path = ? AND id != ? AND deleted_at IS NOT NULL`,
        ).run(scope.user, scope.folderType, nextLocal, row.id)
        const conflict = db.prepare(
          `SELECT id FROM openlist_backup_files
           WHERE user = ? AND folder_type = ? AND local_path = ? AND id != ?`,
        ).get(scope.user, scope.folderType, nextLocal, row.id)
        if (conflict) continue
        db.prepare(
          `UPDATE openlist_backup_files SET local_path = ?, updated_at = ? WHERE id = ?`,
        ).run(nextLocal, ts, row.id)
        updatedFiles++
      }

      const localRows = db.prepare(
        `SELECT id, local_path FROM openlist_local_files WHERE user = ? AND folder_type = ?`,
      ).all(scope.user, scope.folderType) as Array<{ id: number; local_path: string }>
      for (const row of localRows) {
        const nextLocal = rewritePathPrefix(row.local_path, oldNorm, newNorm)
        if (!nextLocal || nextLocal === row.local_path) continue
        db.prepare(
          `DELETE FROM openlist_local_files
           WHERE user = ? AND local_path = ? AND id != ? AND deleted_at IS NOT NULL`,
        ).run(scope.user, nextLocal, row.id)
        const conflict = db.prepare(
          `SELECT id FROM openlist_local_files WHERE user = ? AND local_path = ? AND id != ?`,
        ).get(scope.user, nextLocal, row.id)
        if (conflict) continue
        db.prepare(
          `UPDATE openlist_local_files SET local_path = ?, updated_at = ? WHERE id = ?`,
        ).run(nextLocal, ts, row.id)
      }

      const attRows = db.prepare(
        `SELECT id, local_path FROM openlist_backup_attachments WHERE user = ? AND folder_type = ? AND local_path IS NOT NULL`,
      ).all(scope.user, scope.folderType) as Array<{ id: number; local_path: string | null }>
      for (const row of attRows) {
        const nextLocal = rewritePathPrefix(row.local_path, oldNorm, newNorm)
        if (!nextLocal || nextLocal === row.local_path) continue
        db.prepare(
          `DELETE FROM openlist_backup_attachments
           WHERE user = ? AND folder_type = ? AND local_path = ? AND id != ? AND deleted_at IS NOT NULL`,
        ).run(scope.user, scope.folderType, nextLocal, row.id)
        const conflict = db.prepare(
          `SELECT id FROM openlist_backup_attachments
           WHERE user = ? AND folder_type = ? AND local_path = ? AND id != ?`,
        ).get(scope.user, scope.folderType, nextLocal, row.id)
        if (conflict) continue
        db.prepare(
          `UPDATE openlist_backup_attachments SET local_path = ?, updated_at = ? WHERE id = ?`,
        ).run(nextLocal, ts, row.id)
      }
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }

  return updatedFiles
}

/** 数据备份使用统一的相对目录布局，与播放缓存和旧版按用户同步分开。 */
async function backupSelectedData(cl: OpenListClient, summary: SyncSummary): Promise<void> {
  const context = dataBackupContext()
  const types = getBackupTypes('openlist', context.config)
  const dataMusicDir = path.join(context.dataPath, 'music')
  if (types.includes('music') && fs.existsSync(dataMusicDir)) {
    try {
      await reconcileLocalMoves(cl, '_system', 'data', dataMusicDir, { isUnifiedData: true })
    } catch (e: any) {
      summary.errors.push(`data/music reconcile: ${openlistError(e).message}`)
    }
  }
  for (const [relative, local] of scanBackupFiles(context, types)) {
    const existing = getBackupByLocalPath('_system', 'data', local)
    if ((existing?.deleted_at || existing?.status === 'deleted') && !localChanged(existing)) continue
    const remotePath = cl.resolveRemotePath('_data/' + relative)
    if (existing && enqueuedIds.has(`f:${existing.id}`)) continue
    if (existing?.status === 'completed' && existing.remote_path === remotePath && !localChanged(existing) && await remoteMatchesBackup(cl, existing, remotePath)) continue
    if (existing?.status === 'failed' && existing.retry_count >= MAX_AUTO_RETRIES && existing.remote_path === remotePath) continue
    if (existing?.status === 'verified' && existing.remote_path === remotePath && !localChanged(existing)) {
      try {
        const remote = await cl.getFileInfo(remotePath)
        const modified = parseMod(remote.modified)
        if (remote.size === existing.size && (modified == null || existing.remote_mtime == null || modified === existing.remote_mtime) && await remoteMatchesBackup(cl, existing, remotePath)) continue
      } catch (e: any) {
        if (!(e instanceof OpenListNotFoundError)) { summary.errors.push(relative + ': ' + (e?.message || e)); continue }
      }
    }
    const row = upsertBackupFile({ user: '_system', folderType: 'data', localPath: local, remotePath, name: relative, mode: 'upload', direction: 'upload', status: 'pending' })
    enqueueUpload(row, cl, 'upload')
    summary.uploaded++
  }
}

export interface OpenlistRestoreOptions {
  types?: BackupType[]
  mode?: 'missing' | 'overwrite'
  backupBeforeRestore?: boolean
  preview?: boolean
  planToken?: string
  resumeTaskId?: string
  snapshotId?: string
}

export async function restoreOpenlistData(options: OpenlistRestoreOptions = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Error('恢复参数无效')
  const mode = options.mode ?? 'overwrite'
  if (mode !== 'missing' && mode !== 'overwrite') throw new Error('恢复方式无效')
  for (const key of ['preview', 'backupBeforeRestore'] as const) {
    if (options[key] !== undefined && typeof options[key] !== 'boolean') throw new Error('恢复开关必须为布尔值')
  }
  if (options.planToken !== undefined && typeof options.planToken !== 'string') throw new Error('预览凭据无效')
  if (syncJob || verifyRunning || manualTransfers || activeUploads) throw new Error('OpenList 正在同步或校验，请稍后恢复')
  const cl = getClient()
  if (!cl) throw new Error('OpenList 未启用或未配置')
  const releaseRestore = beginCloudRestore()
  manualTransfers++
  const result = { preview: options.preview === true, mode, restored: 0, scanned: 0, added: 0, overwritten: 0, merged: 0, skipped: 0, taskId: '', backupDir: '', planToken: '', warnings: [] as string[], files: [] as Array<{ path: string; action: RestoreFile['action'] }>, errors: [] as string[] }
  try {
    const context = { ...dataBackupContext(), config: { ...global.lx.config } }
    const types = options.types === undefined ? getBackupTypes('openlist', context.config) : normalizeBackupTypes(options.types)
    if (!types.length) throw new Error('请至少选择一种恢复内容')
    const localVersion = backupFileVersion
    const base = cl.resolveRemotePath('_data')
    const recovery = await readRecoveryManifest(cl, options.snapshotId)
    if (!recovery) result.warnings.push('这是没有 SHA-256 清单的旧备份，无法核对历史内容指纹。建议先重新完成一次备份。')
    const files: Array<{ path: string; size: number; modified: string; isDir: boolean; relative?: string; hash?: string }> = recovery
      ? recovery.files.map(f => ({ path: cl.resolveRemotePath(f.object), size: f.size, modified: new Date(recovery.createdAt).toISOString(), isDir: false, relative: f.relative, hash: f.hash }))
      : await cl.listFilesRecursive(base)
    // 先验证完整清单，避免先写一部分后才发现越界路径。
    const selected = files.filter(file => !file.isDir).map(file => {
      if (!recovery && !file.path.startsWith(base + '/')) throw new Error('OpenList 备份文件超出数据目录')
      const relative = file.relative || file.path.slice(base.length + 1)
      const type = backupType(relative)
      if (!type || !types.includes(type)) return null
      const local = backupLocalPath(relative, context)
      const version = localVersion(local)
      const exists = version !== 'missing'
      const action: RestoreFile['action'] = exists ? (mode === 'missing' ? 'skip' : 'overwrite') : 'add'
      return { file, local, relative, version, action: action as RestoreFile['action'] }
    }).filter((item): item is NonNullable<typeof item> => !!item)
    // config.js 最后恢复，整个操作使用恢复开始时的类型和目标目录。
    selected.sort((a, b) => Number(a.relative === 'config.js') - Number(b.relative === 'config.js') || a.relative.localeCompare(b.relative))
    const transactionFiles: RestoreFile[] = selected.map(item => ({ relative: item.relative, local: item.local, remote: item.file.path, size: item.file.size, hash: item.file.hash, version: item.version, action: item.action }))
    if (mode === 'missing') markRestoreDependencies(transactionFiles)
    for (const file of transactionFiles) selected.find(item => item.relative === file.relative)!.action = file.action
    result.files = selected.map(item => ({ path: item.relative, action: item.action }))
    result.scanned = selected.length
    result.added = selected.filter(item => item.action === 'add').length
    result.overwritten = selected.filter(item => item.action === 'overwrite').length
    result.merged = selected.filter(item => item.action === 'merge').length
    result.skipped = selected.filter(item => item.action === 'skip').length
    result.planToken = crypto.createHash('sha256').update(JSON.stringify({ endpoint: getConfig().endpoint, base, types, mode, backupBeforeRestore: options.backupBeforeRestore !== false, selected })).digest('hex')
    if (options.preview) return result
    if (options.planToken !== undefined && options.planToken !== result.planToken) throw new Error('云端文件、本地文件或恢复设置已变化，请重新预览')
    if (options.backupBeforeRestore !== false && transactionFiles.some(f => ['overwrite', 'merge'].includes(f.action))) fs.mkdirSync(global.lx.getConfigBackupDir?.() || path.join(context.dataPath, 'backups'), { recursive: true })
    const transaction = await executeRestoreTransaction({
      files: transactionFiles, source: getConfig().endpoint + '|' + base,
      options: { types, mode, backupBeforeRestore: options.backupBeforeRestore !== false, snapshotId: options.snapshotId },
      keepCopies: options.backupBeforeRestore !== false, resumeId: options.resumeTaskId,
      download: (file, target, signal) => cl.download(file.remote, target, signal, undefined, file.hash),
      merge: (file, staged) => mergeRestoreDependency(file, staged, transactionFiles),
    })
    Object.assign(result, transaction)
    if (!transaction.errors.length) for (const item of selected.filter(item => transactionFiles.find(f => f.relative === item.relative)?.action !== 'skip')) {
      const row = upsertBackupFile({ user: '_system', folderType: 'data', localPath: item.local, remotePath: cl.resolveRemotePath('_data/' + item.relative), name: item.relative, mode: 'upload', status: 'verified', direction: 'upload' })
      setBackupStatus(row.id, 'verified', { size: item.file.size, localMtime: fs.statSync(item.local).mtimeMs, localHash: item.file.hash || hashFile(item.local), remoteMtime: null, error: null })
    }
    return result
  } finally { manualTransfers--; releaseRestore() }
}

/**
 * 手动触发同步（UI 按钮调用）。可选按 user / folder 过滤。
 * 与定时同步串行执行，上传完成后才返回结果。
 * 也经互斥闸门与「存量文件批量改名」串行，避免改名中间态被当成新文件重复上传。
 */
export function runSyncNow(opts: { user?: string; folder?: 'cache' | 'music' | 'list' } = {}): Promise<SyncSummary> {
  return runExclusive(() => runSyncExclusive(opts))
}

async function runSyncExclusive(opts: { user?: string; folder?: 'cache' | 'music' | 'list' }): Promise<SyncSummary> {
  while (syncJob) await syncJob.catch(() => {})
  const releaseBackup = beginCloudBackup()
  // 本轮内同一本地路径的 SHA-256 只算一次；跨轮清空，保证内容改写仍能被检测。
  localChangeChecker.beginRound()
  // 全量同步（定时/手动/事件）统一更新事件节流基线；按 user/folder 过滤的同步不算。
  if (!opts.user && !opts.folder) eventSyncThrottle.noteRun()
  const job = runSyncImpl(opts)
  syncJob = job
  try {
    const result = await job
    lastSyncResult = { at: Date.now(), ...result }
    return result
  } catch (error: any) {
    lastSyncResult = { at: Date.now(), uploaded: 0, downloaded: 0, deleted: 0, errors: [error.message] }
    throw error
  } finally {
    localChangeChecker.endRound()
    if (syncJob === job) syncJob = null
    releaseBackup()
  }
}

async function runSyncImpl(opts: { user?: string; folder?: 'cache' | 'music' | 'list' }): Promise<SyncSummary> {
  while (verifyRunning || manualTransfers || activeUploads || uploadQueue.length) await sleep(20)
  if (isCloudRestoreRunning()) throw new Error('云端恢复正在执行，请稍后备份')
  const cfg = getConfig()
  if (!cfg.enable) throw new Error('OpenList 未启用')
  const cl = getClient()
  if (!cl) throw new Error('OpenList 客户端不可用')
  const summary: SyncSummary = { uploaded: 0, downloaded: 0, deleted: 0, errors: [] }
  // 路径/挂载错误在登记数十个任务之前报告，避免看起来连接正常、上传却全部失败。
  try {
    try { await cl.testConnection() } catch (e: any) {
      // 挂载下的新备份子目录可由首次备份创建；挂载本身缺失/无权限则直接报告。
      if (!(e instanceof OpenListNotFoundError) && !/no such file|object not found/i.test(e?.message || '')) throw e
      await cl.ensureDir(cl.resolveRemotePath(''))
      await cl.testConnection()
    }
    await probeOpenlistConnection()
  } catch (e: any) { await probeOpenlistConnection(); summary.errors.push(openlistError(e).message); return summary }
  const selectedData = (global.lx.config as any)['backup.openlist.types'] !== undefined
  for (const entry of cfg.userBackups) {
    if (!entry.enabled) continue
    if (opts.user && entry.user !== opts.user) continue
    const mode = effectiveMode(entry, cfg)
    const folders: Array<'cache' | 'music'> = opts.folder && opts.folder !== 'list' ? [opts.folder] : (userFolderSyncEnabled('music') ? ['cache', 'music'] : ['cache'])
    for (const ft of folders) {
      if (!userFolderSyncEnabled(ft)) continue
      const dir = resolveUserDir(entry, ft, cfg)
      if (!dir) continue
      if (ft === 'music' && musicDirCoveredByDataBackup(dir)) continue
      try {
        if (mode === 'sync' || mode === 'upload' || mode === 'upload-delete') {
          await reconcileLocalMoves(cl, entry.user, ft, dir)
        }
        if (mode === 'sync') await deletionDetection(entry, cl, cfg, ft, summary)
        if (mode === 'download' || mode === 'sync') await downloadDirection(entry, cl, cfg, ft, summary)
        if (mode === 'sync') {
          await uploadDirection(entry, cl, cfg, ft, summary)
        } else if (mode === 'upload' || mode === 'upload-delete') {
          await uploadDirection(entry, cl, cfg, ft, summary)
        }
      } catch (e: any) {
        summary.errors.push(`${entry.user}/${ft}: ${openlistError(e).message}`)
        if (await pauseConnection(e, cl)) return summary
      }
    }
  }
  if (selectedData && !opts.user && !opts.folder) await backupSelectedData(cl, summary)
  // 歌单与不喜欢快照：对所有真实用户备份，不受 userBackups 用户勾选限制（传统模式默认走此路；统一数据模式仅手动 folder='list' 时补充）
  if (!selectedData || opts.folder === 'list') {
    await backupAllSnapshots(cl, cfg, summary, opts)
  }
  while (activeUploads || uploadQueue.length) await sleep(20)
  for (const row of listBackupByStatus('failed')) {
    if (rowEnabled(row, cfg) && (!opts.user || row.user === opts.user) && (!opts.folder || row.folder_type === opts.folder)) summary.errors.push(row.user + '/' + row.name + ': ' + row.error)
  }
  if (!selectedData && cfg.backupSystemConfig) {
    try {
      await backupSystemConfigFile(cl, cfg, summary)
    } catch (e: any) {
      summary.errors.push('system-config: ' + (e?.message || e))
    }
  }
  // 全量同步时额外留一份带时间戳的系统配置时间点副本（主镜像文件名不变）
  if (!opts.user && !opts.folder) {
    try {
      await backupSystemConfigHistory(cl, cfg, summary)
    } catch (e: any) {
      summary.errors.push('system-config-history: ' + (e?.message || e))
    }
  }
  // 灾备清单是全量同步结束时生成的一份「整体快照」，不是逐条记录备份。
  // publishRecoveryManifest 内部先算本地指纹：与云端上一份相同即零写入、零对象探测、零历史遍历；
  // 只有内容变化时才补新增的按 hash 内容寻址对象并写 history + latest 两个小文件。
  // 因此这里按同步周期调用不会随歌单/数据库累加数据线性增长开销；
  if (!summary.errors.length && !opts.user && !opts.folder) {
    try { await publishRecoveryManifest(cl) } catch (e: any) { summary.errors.push('recovery-manifest: ' + (e?.message || e)) }
  }
  return summary
}

// ---------- 查询 ----------

export function listBackups(): any[] {
  ensureBackupTables()
  const db = getBackupDb()
  const observations = metadataObservations(metadataSource())
  // 登记表仅表示曾经落盘；手动删除和其他删除入口不一定更新登记。
  const files = db.prepare(`
    SELECT f.*
    FROM openlist_backup_files f
    WHERE f.deleted_at IS NULL
    ORDER BY f.updated_at DESC
  `).all() as any[]
  // Only persisted content checks for the current source and exact backup fingerprint count.
  const checks = new Map<string, { result: string; checkedAt: number }>()
  if (getClient()) {
    const context = integrityContext()
    for (const result of getIntegrityStatus(context.files, context.source).results) checks.set(result.key, result)
  }
  return files.map((f) => {
    // 数据备份内部统一登记为 _system；展示时按 music、音源和用户快照路径还原所属账号。
    // 仅覆盖展示层 user 字段，不改写 DB，避免破坏 openlist_local_files 的 user 一致性与唯一约束。
    const user = displayBackupUser(f)
    const relative = f.folder_type === 'data' ? (f.name || f.remote_path.split('/_data/')[1]) : ''
    const check = checks.get(String(f.id))
    let localExists: boolean | null = false
    let localState = 'missing'
    try {
      const stat = f.local_path ? fs.statSync(f.local_path) : null
      localExists = !!stat?.isFile()
      localState = !localExists ? 'missing' : f.local_mtime == null ? 'untracked'
        : stat!.size !== f.size || stat!.mtimeMs !== f.local_mtime ? 'changed' : 'same'
    }
    catch (error: any) {
      // 权限或 I/O 错误不能当作文件不存在。
      localExists = ['ENOENT', 'ENOTDIR'].includes(error?.code) ? false : null
      localState = localExists === null ? 'error' : 'missing'
    }
    const observed = observations(f.remote_path)
    const observation = observed?.baseline === JSON.stringify([f.size, f.local_hash, f.remote_mtime]) ? observed : undefined
    const localObservation = observations(f.remote_path, 'local')
    const unavailable = ['unavailable', 'auth_error'].includes(getOpenlistConnection().state)
    const remoteState = unavailable ? 'unavailable' : observation?.state || 'unchecked'
    const cfg = getConfig(), mode = effectiveModeFromRow(f, cfg)
    const enabled = rowEnabled(f, cfg)
    let taskState = 'completed'
    // upload-delete 模式下上传成功后删除本地是预期行为，不能被远端 changed/missing 误判为需处理
    const uploadDeleteDone = mode === 'upload-delete' && f.status === 'verified' && localState === 'missing'
    if (!enabled) taskState = 'paused'
    else if (f.status === 'uploading') taskState = 'uploading'
    else if (localState === 'error' || ['error', 'unknown'].includes(remoteState)) taskState = 'attention'
    else if (f.status === 'failed') taskState = 'failed'
    else if (['changed', 'missing'].includes(remoteState) && !uploadDeleteDone) {
      taskState = mode === 'download' ? 'download' : mode === 'sync' ? 'attention' : localExists ? 'pending' : 'attention'
    } else if (localState === 'changed') taskState = mode === 'download' ? 'attention' : 'pending'
    else if (f.status === 'pending') taskState = mode === 'download' ? 'download' : 'pending'
    const stale = check?.result === 'stale'
    return { ...f, error_raw: f.error || observation?.error || null, error: f.error || observation?.error ? openlistError(f.error || observation?.error).message : null, task_state: taskState, sync_enabled: enabled, sync_mode: mode, local_state: localState, local_checked_at: Date.now(), last_manual_local_check: localObservation?.baseline === JSON.stringify([f.size, f.local_hash, f.remote_mtime]) ? localObservation.checkedAt : null, remote_state: remoteState, remote_error: observation?.error || null, remote_checked_at: observation?.checkedAt || null, verification_stale: stale, user, content_verification: check?.result || null, content_verified_at: check?.result === 'matched' ? check.checkedAt : null, backup_type: relative ? backupType(relative) : null, local_exists: localExists, attachments: listAttachments(f.id) }
  })
}

/**
 * 单文件手动重试：沿用该记录的实际传输方向，成功落盘后才返回成功。
 * 返回 { ok, message }，前端据此给出明确提示（不再笼统报“未知错误”）。
 */
export async function retryBackup(id: number): Promise<{ ok: boolean; message?: string }> {
  const cfg = getConfig()
  const row = getBackupById(id)
  if (!row || row.deleted_at || row.status === 'deleted') return { ok: false, message: '备份记录不存在或已删除' }
  if (!rowEnabled(row, cfg)) return { ok: false, message: '该用户或目录未启用 OpenList 同步' }
  if (syncJob || verifyRunning || manualTransfers || isCloudRestoreRunning() || isTaskRunning() || enqueuedIds.has('f:' + id)) return { ok: false, message: '文件正在同步或校验，请稍后重试' }
  const cl = getClient()
  if (!cl) return { ok: false, message: 'OpenList 客户端不可用' }
  if (!await connectionReady(cl)) return { ok: false, message: getOpenlistConnection().message }
  const mode = effectiveModeFromRow(row, cfg)
  const download = row.direction === 'download' || mode === 'download'
  // 手动重试：重置两个计数器并清掉错误文案，让用户获得一轮全新的限次机会。
  setBackupStatus(id, row.status, { retryCount: 0, cloudMissingCount: 0, error: null })
  const fresh = getBackupById(id) || row
  // 不以“路径存在”判断成功。上传必须重新传输并确认大小/本地指纹；下载必须完整落盘。
  const releaseBackup = beginCloudBackup()
  enqueuedIds.add('f:' + id)
  manualTransfers++
  try {
    const ok = download ? await downloadOne(fresh, cl, mode) : await uploadOne(fresh, cl, mode)
    if (!ok) return { ok: false, message: getBackupById(id)?.error || '重试失败' }
    return { ok: true, message: download ? '已重新下载' : '已重新上传并检查大小' }
  } catch (e: any) {
    return { ok: false, message: String(e?.message || e) }
  } finally {
    enqueuedIds.delete('f:' + id)
    manualTransfers--
    releaseBackup()
  }
}

/**
 * 批量软删除备份记录：将指定记录及依附于它们的附件记录标记为 deleted（deleted_at），
 * 同时物理删除缓存音频副本（folder_type=cache 的本地临时副本）与所有绑定附件的本地文件；
 * 音乐库文件（folder_type=music）仅软删除记录、不删除用户实际音频，避免误删聆听源。
 * 删除前用 countLocalPathRefs 确认本地文件未被其它活跃记录引用，避免误删共享文件。
 */
export async function deleteOpenlistBackups(ids: number[], skipMainRemote = false): Promise<{
  deleted: number
  remoteRemoved: number
  remoteFailed: string[]
}> {
  if (!skipMainRemote && (syncJob || verifyRunning || manualTransfers || isTaskRunning())) throw new Error('OpenList 正在同步或校验，请稍后删除')
  const release = skipMainRemote ? () => {} : beginCloudRestore()
  try {
    const db = getBackupDb()
    const cl = getClient()
    const ts = Date.now()
    const remoteFailed: string[] = []
    let deleted = 0
    let remoteRemoved = 0
    for (const id of ids) {
      const row = getBackupById(id)
      if (!row || row.deleted_at) continue
      if (enqueuedIds.has(`f:${id}`)) { remoteFailed.push(`${row.remote_path} (文件正在上传，请稍后删除)`); continue }
      const atts = listAttachments(id)
      if (atts.some(a => enqueuedIds.has(`a:${a.id}`))) { remoteFailed.push(`${row.remote_path} (附件正在上传，请稍后删除)`); continue }
      // 远端删除成功后才更改记录与本地文件；失败保留关联，允许原 ID 重试。
      const paths = new Set(atts.filter(a => countRemotePathRefs(a.remote_path, id, a.id) === 0).map(a => a.remote_path))
      if (!skipMainRemote && countRemotePathRefs(row.remote_path, id, -1) === 0) paths.add(row.remote_path)
      let failed = false
      for (const remote of paths) {
        if (!remote) continue
        try {
          if (!cl) throw new Error('OpenList 未连接')
          await cl.remove(remote)
          remoteRemoved++
        } catch (e: any) {
          if (e instanceof OpenListNotFoundError) continue
          remoteFailed.push(`${remote} (${e?.message || e})`)
          failed = true
          break
        }
      }
      if (failed) continue
      // 先软删除附件记录（避免后续远程引用计数把同属本记录的附件误判为「被其它活跃记录引用」）
      // 附件：删远端（仅当无其它活跃记录引用同一远端路径）+ 删本地
      for (const a of atts) {
        if (unlinkAttachment(id, a.id) > 0) continue
        db.prepare('UPDATE openlist_backup_attachments SET deleted_at = ?, status = ? WHERE id = ?').run(ts, 'deleted', a.id)
        if (a.local_path && fs.existsSync(a.local_path) && countLocalPathRefs(a.local_path, id, a.id) === 0) {
          try { fs.unlinkSync(a.local_path); softDeleteLocalFile(row.user, a.local_path) } catch { /* ignore */ }
        }
      }
      // 软删除主记录
      db.prepare(
        'UPDATE openlist_backup_files SET deleted_at = ?, status = ?, error = NULL WHERE id = ?',
      ).run(ts, 'deleted', id)
      // 主文件本地：仅 cache 类型物理删除本地临时副本（music 为用户实际文件，仅软删记录）
      if (row.folder_type === 'cache' && row.local_path && fs.existsSync(row.local_path) && countLocalPathRefs(row.local_path, id, -1) === 0) {
        try { fs.unlinkSync(row.local_path); softDeleteLocalFile(row.user, row.local_path) } catch { /* ignore */ }
      }
      removeLocalCache(row)
      deleted++
    }
    if (remoteFailed.length) {
      console.warn(
        '[openlist] 删除备份记录时以下远端文件未能从网盘删除（失败记录及本地文件已保留，可重试）：\n' +
          remoteFailed.join('\n'),
      )
    }
    return { deleted, remoteRemoved, remoteFailed }
  } finally { release(); pumpUploads() }
}
