/**
 * 官方网络广播电台（中国中央广播电视总台等 broadcaster 官方源）。
 *
 * 与 radioStations.ts（用户自建电台、分用户隔离落盘）不同：
 * - 官方电台是服务器级共享资源，所有用户可见；
 * - 数据文件：data/official-radios.json；
 * - Subsonic 客户端通过 getInternetRadioStations 统一拉取；
 * - Admin 后台可读写 JSON。
 *
 * 官方源 HLS 流（satellitepull.cnr.cn / sk.cri.cn）不需要 Subsonic token，
 * streamUrl 保持绝对地址原样返回即可。
 */
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_OFFICIAL_RADIOS } from './officialRadiosDefaults'

export interface OfficialRadioStation {
  id: string
  name: string
  streamUrl: string
  group?: string
  homepageUrl?: string
  coverArt?: string
}

interface OfficialRadioStore {
  version: number
  updatedAt?: string
  source?: string
  stations: OfficialRadioStation[]
}

const DEFAULT_STORE: OfficialRadioStore = { version: 1, stations: [] }
let cache: OfficialRadioStore | null = null

function getStoreFile(): string {
  const dataPath = (global.lx && global.lx.dataPath)
    || (global.lx && global.lx.userPath && path.resolve(global.lx.userPath, '..'))
    || path.join(process.cwd(), 'data')
  return path.join(dataPath, 'official-radios.json')
}

export function loadOfficialRadios(): OfficialRadioStore {
  if (cache) return cache
  const file = getStoreFile()
  let store: OfficialRadioStore = { ...DEFAULT_STORE }
  let usingDefaults = false
  try {
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf-8'))
      if (raw && Array.isArray(raw.stations)) {
        store = {
          version: raw.version ?? 1,
          updatedAt: raw.updatedAt,
          source: raw.source,
          stations: raw.stations.filter(
            (s: any) => s && typeof s.id === 'string' && typeof s.name === 'string' && typeof s.streamUrl === 'string',
          ),
        }
      }
    }
    // 文件不存在，或 stations 为空 → 用内置默认值（175 路官方广播）并写回磁盘
    if (!store.stations || store.stations.length === 0) {
      store = JSON.parse(JSON.stringify(DEFAULT_OFFICIAL_RADIOS)) as OfficialRadioStore
      usingDefaults = true
    }
  } catch (err: any) {
    if (err?.code !== 'ENOENT') {
      console.error('[官方电台] 解析/加载 official-radios.json 异常:', err)
    }
    store = JSON.parse(JSON.stringify(DEFAULT_OFFICIAL_RADIOS)) as OfficialRadioStore
    usingDefaults = true
  }
  if (usingDefaults) {
    saveOfficialRadios(store) // 落盘，下次启动直接读文件
    console.log(`[官方电台] 已用内置默认值（${store.stations.length} 路）初始化 official-radios.json`)
  }
  cache = store
  return store
}

export function saveOfficialRadios(store: OfficialRadioStore): void {
  const file = getStoreFile()
  const dir = path.dirname(file)
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  store.updatedAt = new Date().toISOString().replace('T', ' ').slice(0, 19)
  fs.writeFileSync(file, JSON.stringify(store, null, 2), 'utf-8')
  cache = null // 清缓存，下次 loadOfficialRadios 会重读
}

export function listOfficialRadioStations(): OfficialRadioStation[] {
  return loadOfficialRadios().stations.map((s) => ({ ...s }))
}

export function resetOfficialRadiosCache(): void {
  cache = null
}
