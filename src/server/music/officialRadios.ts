/**
 * 服务器级共享网络广播电台。
 *
 * 与 radioStations.ts（用户自建电台、分用户隔离落盘）不同：
 * - 共享电台由管理员统一维护，所有 Subsonic 用户可见；
 * - 数据文件：data/official-radios.json（文件名沿用既有版本以兼容已部署数据）；
 * - Subsonic 客户端通过 getInternetRadioStations 统一拉取；
 * - Admin 后台可编辑，或通过 CSV 全量导入/导出。
 *
 * 代码与仓库不内置、不自动抓取、不拼接任何电台来源。
 */
import fs from 'node:fs'
import path from 'node:path'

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
  try {
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf-8'))
      if (raw && Array.isArray(raw.stations)) {
        store = {
          version: raw.version ?? 1,
          updatedAt: raw.updatedAt,
          source: raw.source,
          stations: raw.stations
            .filter(
              (s: any) => s && typeof s.id === 'string' && typeof s.name === 'string'
                && typeof s.streamUrl === 'string' && /^https?:\/\//i.test(s.streamUrl.trim()),
            )
            .map((s: any) => ({
              id: s.id,
              name: s.name,
              streamUrl: s.streamUrl.trim(),
              group: typeof s.group === 'string' ? s.group : '',
              homepageUrl: typeof s.homepageUrl === 'string' ? s.homepageUrl : '',
              coverArt: typeof s.coverArt === 'string' ? s.coverArt : '',
            })),
        }
      }
    }
  } catch (err: any) {
    if (err?.code !== 'ENOENT') {
      console.error('[共享电台] 解析/加载 official-radios.json 异常:', err)
    }
  }
  cache = store
  return store
}

export function saveOfficialRadios(store: OfficialRadioStore): void {
  const file = getStoreFile()
  const dir = path.dirname(file)
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  store.updatedAt = new Date().toISOString().replace('T', ' ').slice(0, 19)
  // 原子写：先写临时文件再 rename，避免中途崩溃/并发读时读到半截 JSON
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf-8')
  fs.renameSync(tmp, file)
  cache = null // 清缓存，下次 loadOfficialRadios 会重读
}

export function listOfficialRadioStations(): OfficialRadioStation[] {
  return loadOfficialRadios().stations.map((s) => ({ ...s }))
}

export function resetOfficialRadiosCache(): void {
  cache = null
}
