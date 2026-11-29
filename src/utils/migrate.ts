import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const readJsonSafe = (filePath: string): { ok: true; value: any } | { ok: false } => {
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(filePath, 'utf8')) }
  } catch (err) {
    console.warn(`[数据迁移] 读取旧文件失败，已跳过并保留原文件: ${filePath}`, err)
    return { ok: false }
  }
}

const writeJsonAtomic = (filePath: string, data: unknown, pretty = false): void => {
  const tmp = `${filePath}.${crypto.randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, pretty ? 2 : undefined), 'utf8')
    fs.renameSync(tmp, filePath)
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp) } catch {}
    throw err
  }
}

const mergeLegacyFilesIntoTarget = (
  userDir: string,
  targetName: string,
  mappings: Array<{ legacyFile: string; field: string }>,
  pretty = false,
): void => {
  const existing = mappings.filter(m => fs.existsSync(path.join(userDir, m.legacyFile)))
  if (!existing.length) return

  const targetPath = path.join(userDir, targetName)
  let targetData: Record<string, any> = {}
  if (fs.existsSync(targetPath)) {
    const res = readJsonSafe(targetPath)
    if (!res.ok || !res.value || typeof res.value !== 'object' || Array.isArray(res.value)) return
    targetData = res.value
  }

  let dirty = false
  const toDelete: string[] = []

  for (const { legacyFile, field } of existing) {
    const legacyPath = path.join(userDir, legacyFile)
    if (targetData[field] !== undefined) {
      toDelete.push(legacyPath)
      continue
    }
    const res = readJsonSafe(legacyPath)
    if (!res.ok) continue
    targetData[field] = res.value
    dirty = true
    toDelete.push(legacyPath)
  }

  if (dirty) writeJsonAtomic(targetPath, targetData, pretty)
  for (const file of toDelete) {
    try { fs.unlinkSync(file) } catch {}
  }
}

/**
 * [v2.2.0 -> v2.2.1] 用户目录分散 JSON 合并迁移
 *
 * 1. Subsonic 用户级分散文件 -> <用户目录>/subsonic.json
 *    - subsonic-meta.json           -> meta（收藏专辑/歌手、评星、来源与历史）
 *    - subsonic-scrobbles.json      -> scrobbles（播放历史）
 *    - subsonic-playqueue.json      -> playqueue（跨设备续播队列）
 *    - subsonic-bookmarks.json      -> bookmarks（播放位置书签）
 *    - subsonic-preferences.json    -> preferences（账号级 Subsonic 偏好）
 *    - subsonic-local-state.json    -> localState（本地/混合歌单与收藏时间戳）
 *    - subsonic-local-registry.json -> localRegistry（本地曲目索引与 ID 映射）
 *
 * 2. 用户凭证与音效文件 -> <用户目录>/data.json
 *    - token.json                   -> token（持久化访问凭证配置）
 *    - soundEffects.json            -> soundEffects（Web 播放器音效配置）
 */
const migrateV220ToV221 = (userPath: string): void => {
  if (!fs.existsSync(userPath)) return

  const subsonicMappings = [
    { legacyFile: 'subsonic-meta.json', field: 'meta' },
    { legacyFile: 'subsonic-scrobbles.json', field: 'scrobbles' },
    { legacyFile: 'subsonic-playqueue.json', field: 'playqueue' },
    { legacyFile: 'subsonic-bookmarks.json', field: 'bookmarks' },
    { legacyFile: 'subsonic-preferences.json', field: 'preferences' },
    { legacyFile: 'subsonic-local-state.json', field: 'localState' },
    { legacyFile: 'subsonic-local-registry.json', field: 'localRegistry' },
  ]

  const userDataMappings = [
    { legacyFile: 'token.json', field: 'token' },
    { legacyFile: 'soundEffects.json', field: 'soundEffects' },
  ]

  for (const entry of fs.readdirSync(userPath, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === '_open') continue
    const userDir = path.join(userPath, entry.name)
    mergeLegacyFilesIntoTarget(userDir, 'subsonic.json', subsonicMappings)
    mergeLegacyFilesIntoTarget(userDir, 'data.json', userDataMappings, true)
  }
}

/**
 * 通用版本数据迁移入口（在服务启动时执行一次）
 * 后续版本升级的旧文件/旧格式迁移统一追加在此文件中，并注明：
 *   1. 迁移版本范围（如 v2.2.0 -> v2.2.1）
 *   2. 源文件路径与目标文件/字段映射
 */
export default (_dataPath: string, userPath: string): void => {
  migrateV220ToV221(userPath)
}
