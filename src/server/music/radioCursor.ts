/**
 * 歌单电台(radio_pl_<source>_<plId>)播放游标：把「每次请求随机抽一首」改成「按歌单顺序一首一首播」。
 *
 * 背景：Subsonic 客户端（如音流）把 internetRadioStation.streamUrl 当一条音频流，
 * 播完一首就以同一个 URL 重新请求。原实现每次请求都随机抽，导致歌手/曲目乱跳、还可能连播同一首。
 *
 * 这里按 (用户, 电台, 设备) 三个维度各记一条游标：
 *   - 正常请求：下发 nextIndex，成功后把游标推进到 nextIndex+1，歌单走完回绕到 0；
 *   - 2.5 秒内对同一键的重复请求视为「重试/重连」，重发同一首且不推进游标（避免代理重发把歌单吃掉一首）；
 *   - 解析失败时由调用方跳过并继续，游标跟着真实下发的下标走。
 *
 * 存储路径：data/users/<username>/radioCursor.json（与用户自建电台同目录，分用户隔离）
 */
import fs from 'fs'
import path from 'path'

/**
 * 同键重复请求视为「重试/重复投递」的时间窗（毫秒）。
 * 取 2.5 秒：足够覆盖代理重发、客户端连接重试这类瞬时重复；
 * 又不至于把用户手动点「下一首」也算成重试（那样会听到同一首重复播）。
 */
const RETRY_IDEMPOTENT_MS = 2500
/** 单用户最多保留多少条游标，防止设备标识泄漏导致文件无限膨胀 */
const MAX_ENTRIES = 200

interface CursorEntry {
  /** 下次应下发的歌曲下标 */
  cursor: number
  /** 上次下发时间戳（毫秒） */
  servedAt: number
  /** 上次下发的歌曲标识（用于幂等重发时找回下标） */
  songmid: string
}

type CursorStore = Record<string, CursorEntry>

const caches = new Map<string, CursorStore>()
const persistTimers = new Map<string, NodeJS.Timeout>()

function userDirName(username: string): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { getUserDirname } = require('@/user')
    return getUserDirname(username || 'default')
  } catch {
    // 单测环境没有别名解析时退化为原始用户名
    return username || 'default'
  }
}

function getStoreFile(username: string): string {
  const userPath = (global.lx && global.lx.userPath) || path.join(process.cwd(), 'data', 'users')
  return path.join(userPath, userDirName(username), 'radioCursor.json')
}

function buildKey(username: string, stationId: string, deviceId: string): string {
  return `${username}|${stationId}|${deviceId}`
}

function load(username: string): CursorStore {
  const cached = caches.get(username)
  if (cached) return cached
  let store: CursorStore = {}
  try {
    const file = getStoreFile(username)
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf-8'))
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const entries: CursorStore = {}
        for (const [k, v] of Object.entries(raw)) {
          const e = v as any
          if (!e || typeof e.cursor !== 'number') continue
          entries[k] = {
            cursor: Math.max(0, Math.floor(e.cursor)),
            servedAt: Number(e.servedAt) || 0,
            songmid: typeof e.songmid === 'string' ? e.songmid : '',
          }
        }
        store = entries
      }
    }
  } catch (err: any) {
    if (err?.code !== 'ENOENT') console.error(`[电台游标] 加载用户 ${username} 的游标异常:`, err)
    store = {}
  }
  caches.set(username, store)
  return store
}

/** 落盘做 1 秒防抖：连续切歌时不会每首都写文件 */
function schedulePersist(username: string): void {
  const exist = persistTimers.get(username)
  if (exist) clearTimeout(exist)
  const timer = setTimeout(() => {
    persistTimers.delete(username)
    try {
      const store = caches.get(username) || {}
      const keys = Object.keys(store)
      if (keys.length > MAX_ENTRIES) {
        // 淘汰最久未使用的条目
        keys
          .sort((a, b) => (store[a]?.servedAt || 0) - (store[b]?.servedAt || 0))
          .slice(0, keys.length - MAX_ENTRIES)
          .forEach((k) => delete store[k])
      }
      const file = getStoreFile(username)
      const dir = path.dirname(file)
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
      const tmp = `${file}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf-8')
      fs.renameSync(tmp, file)
    } catch (err) {
      console.error(`[电台游标] 落盘用户 ${username} 的游标失败:`, err)
    }
  }, 1000)
  if (typeof (timer as any).unref === 'function') (timer as any).unref()
  persistTimers.set(username, timer)
}

export interface PickResult {
  /** 本次应下发的歌曲下标 */
  index: number
  /** 是否为 2.5 秒内的重试请求（重发同一首，不推进游标） */
  retry: boolean
}

/**
 * 选出本次要下发的歌曲下标。
 * @param songKeys 当前歌单按顺序排列的歌曲标识数组
 */
export function pickSequentialIndex(params: {
  username: string
  stationId: string
  deviceId: string
  songKeys: string[]
  now?: number
}): PickResult {
  const { username, stationId, deviceId, songKeys } = params
  const total = songKeys.length
  if (total <= 0) return { index: 0, retry: false }
  const now = params.now ?? Date.now()
  const store = load(username)
  const entry = store[buildKey(username, stationId, deviceId)]

  // 重试窗口：同一键短时间内再次请求，重发上一首，游标不动
  if (entry && now - entry.servedAt >= 0 && now - entry.servedAt < RETRY_IDEMPOTENT_MS && entry.songmid) {
    const idx = songKeys.indexOf(entry.songmid)
    if (idx >= 0) return { index: idx, retry: true }
  }

  const base = entry ? entry.cursor : 0
  const index = ((base % total) + total) % total
  return { index, retry: false }
}

/** 歌曲成功下发后提交游标：下一次从下一首开始，歌单走完回绕 */
export function commitServed(params: {
  username: string
  stationId: string
  deviceId: string
  index: number
  total: number
  songmid: string
  now?: number
}): void {
  const { username, stationId, deviceId, index, total, songmid } = params
  if (total <= 0) return
  const store = load(username)
  store[buildKey(username, stationId, deviceId)] = {
    cursor: ((index + 1) % total + total) % total,
    servedAt: params.now ?? Date.now(),
    songmid,
  }
  schedulePersist(username)
}

/** 仅供测试/排障：清空某用户的游标缓存 */
export function resetCursorCache(username?: string): void {
  if (username) caches.delete(username)
  else caches.clear()
}
