import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import https from 'node:https'
import { spawn } from 'node:child_process'
import unzipper from 'unzipper'
import { getBuildInfo } from '../utils/buildInfo'
import { getProxyAgent } from '../../modules/utils/proxy.js'

export type DeployMode = 'docker' | 'electron' | 'git' | 'server_zip'

export interface DeployEnvironment {
  mode: DeployMode
  label: string
  platform: NodeJS.Platform
  arch: string
  isPm2: boolean
  isPortableElectron: boolean
  isAppImage: boolean
  canAutoUpdate: boolean
  canDownloadPackage: boolean
  downloadsDir: string
  appRoot: string
}

export interface ReleaseAsset {
  name: string
  size: number
  browser_download_url: string
}

export interface ReleaseCheckResult {
  localVersion: string
  remoteVersion: string
  hasUpdate: boolean
  releaseName: string
  releaseNotes: string
  publishedAt: string
  htmlUrl: string
  environment: DeployEnvironment
  matchedAsset: ReleaseAsset | null
  guide: {
    title: string
    commands: string[]
    description: string
  } | null
  checkedAt: number
}

export type UpdateStatus =
  | 'idle'
  | 'downloading'
  | 'downloaded'
  | 'extracting'
  | 'applying'
  | 'restarting'
  | 'completed'
  | 'error'

export interface UpdateState {
  status: UpdateStatus
  mode: DeployMode
  targetVersion: string
  assetName: string
  totalBytes: number
  downloadedBytes: number
  percent: number
  speedBps: number
  threads: number
  filePath: string
  message: string
  error: string | null
  startedAt: number
  updatedAt: number
}

const GITHUB_LATEST_API = 'https://api.github.com/repos/XCQ0607/lxserver/releases/latest'
const REMOTE_NOTICE_JSON = 'https://raw.githubusercontent.com/XCQ0607/lxserver/main/notice/notification.json'
const RELEASE_CACHE_TTL_MS = 5 * 60 * 1000

let cachedRelease: ReleaseCheckResult | null = null
let activeDownloadReq: http.ClientRequest | null = null

const getAppRoot = () => path.resolve(__dirname, '../../../')

const getDownloadsDir = () => {
  if (process.env.LX_DOWNLOADS_DIR && fs.existsSync(process.env.LX_DOWNLOADS_DIR)) {
    return process.env.LX_DOWNLOADS_DIR
  }
  return path.join(os.homedir(), 'Downloads')
}

export function compareVersions(local: string, remote: string): number {
  if (!local || !remote) return 0
  const clean = (v: string) =>
    v
      .trim()
      .replace(/^v+/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => parseInt(n, 10) || 0)
  const v1 = clean(local)
  const v2 = clean(remote)
  const len = Math.max(v1.length, v2.length)
  for (let i = 0; i < len; i++) {
    const n1 = v1[i] || 0
    const n2 = v2[i] || 0
    if (n1 < n2) return -1
    if (n1 > n2) return 1
  }
  return 0
}

function isRunningInDocker(): boolean {
  if (process.env.LX_DOCKER === '1') return true
  try {
    if (fs.existsSync('/.dockerenv')) return true
  } catch { /* ignore */ }
  try {
    if (fs.existsSync('/proc/1/cgroup')) {
      const cgroup = fs.readFileSync('/proc/1/cgroup', 'utf8')
      if (/docker|containerd|kubepods|podman/i.test(cgroup)) return true
    }
  } catch { /* ignore */ }
  return false
}

export function detectDeployEnvironment(): DeployEnvironment {
  const appRoot = getAppRoot()
  const platform = process.platform
  const arch = process.arch
  const isPm2 = process.env.pm_id !== undefined || process.env.PM2_HOME !== undefined
  const isPortableElectron = !!(
    process.versions.electron &&
    (process.env.PORTABLE_EXECUTABLE_FILE || process.env.PORTABLE_EXECUTABLE_DIR)
  )
  const isAppImage = !!(process.versions.electron && process.env.APPIMAGE)
  const downloadsDir = getDownloadsDir()

  if (isRunningInDocker()) {
    return {
      mode: 'docker',
      label: 'Docker 容器',
      platform,
      arch,
      isPm2,
      isPortableElectron,
      isAppImage,
      canAutoUpdate: false,
      canDownloadPackage: false,
      downloadsDir,
      appRoot,
    }
  }

  if (process.versions.electron) {
    return {
      mode: 'electron',
      label: 'Electron 桌面端',
      platform,
      arch,
      isPm2: false,
      isPortableElectron,
      isAppImage,
      canAutoUpdate: false,
      canDownloadPackage: true,
      downloadsDir,
      appRoot,
    }
  }

  let hasGit = false
  try {
    hasGit = fs.existsSync(path.join(appRoot, '.git'))
  } catch { /* ignore */ }

  if (hasGit) {
    return {
      mode: 'git',
      label: 'Git 源码部署',
      platform,
      arch,
      isPm2,
      isPortableElectron: false,
      isAppImage: false,
      canAutoUpdate: false,
      canDownloadPackage: false,
      downloadsDir,
      appRoot,
    }
  }

  let writable = false
  try {
    fs.accessSync(appRoot, fs.constants.W_OK)
    writable = true
  } catch { /* ignore */ }

  return {
    mode: 'server_zip',
    label: isPm2 ? 'Node.js 服务端 (PM2)' : 'Node.js 独立服务端',
    platform,
    arch,
    isPm2,
    isPortableElectron: false,
    isAppImage: false,
    canAutoUpdate: writable,
    canDownloadPackage: writable,
    downloadsDir,
    appRoot,
  }
}

const initialEnv = detectDeployEnvironment()
let updateState: UpdateState = {
  status: 'idle',
  mode: initialEnv.mode,
  targetVersion: '',
  assetName: '',
  totalBytes: 0,
  downloadedBytes: 0,
  percent: 0,
  speedBps: 0,
  threads: 1,
  filePath: '',
  message: '',
  error: null,
  startedAt: 0,
  updatedAt: 0,
}

export function getUpdateState(): UpdateState {
  return { ...updateState }
}

function setUpdateState(patch: Partial<UpdateState>) {
  updateState = {
    ...updateState,
    ...patch,
    updatedAt: Date.now(),
  }
}

function matchAssetForEnv(assets: ReleaseAsset[], env: DeployEnvironment): ReleaseAsset | null {
  if (!Array.isArray(assets) || assets.length === 0) return null

  if (env.mode === 'server_zip') {
    return assets.find((a) => /-server\.zip$/i.test(a.name)) || null
  }

  if (env.mode === 'electron') {
    if (env.platform === 'win32') {
      const archTag = env.arch === 'arm64' ? 'arm64' : env.arch === 'ia32' ? 'ia32' : 'x64'
      if (env.isPortableElectron) {
        return (
          assets.find((a) => new RegExp(`${archTag}\\s+Portable\\.exe$`, 'i').test(a.name)) ||
          assets.find((a) => new RegExp(`${archTag}.*\\.exe$`, 'i').test(a.name)) ||
          null
        )
      }
      return (
        assets.find((a) => new RegExp(`${archTag}\\s+Setup\\.exe$`, 'i').test(a.name)) ||
        assets.find((a) => new RegExp(`${archTag}.*\\.exe$`, 'i').test(a.name)) ||
        null
      )
    }

    if (env.platform === 'darwin') {
      const archTag = env.arch === 'arm64' ? 'arm64' : 'x64'
      return (
        assets.find((a) => new RegExp(`${archTag}\\.dmg$`, 'i').test(a.name)) ||
        assets.find((a) => /\.dmg$/i.test(a.name)) ||
        null
      )
    }

    if (env.platform === 'linux') {
      const appImageArch = env.arch === 'arm64' ? 'arm64' : env.arch === 'arm' ? 'armv7l' : 'x64'
      const debArch = env.arch === 'arm64' ? 'arm64' : env.arch === 'arm' ? 'armv7l' : 'amd64'
      if (env.isAppImage) {
        return (
          assets.find((a) => new RegExp(`${appImageArch}\\.AppImage$`, 'i').test(a.name)) ||
          assets.find((a) => /\.AppImage$/i.test(a.name)) ||
          null
        )
      }
      return (
        assets.find((a) => new RegExp(`${debArch}\\.deb$`, 'i').test(a.name)) ||
        assets.find((a) => new RegExp(`${appImageArch}\\.AppImage$`, 'i').test(a.name)) ||
        null
      )
    }
  }

  return null
}

function buildGuideForEnv(env: DeployEnvironment, remoteVersion: string) {
  if (env.mode === 'docker') {
    return {
      title: 'Docker 容器更新指引',
      description: '当前运行在 Docker 容器中，不建议在容器内部直接覆盖文件，请手动拉取最新镜像并重建容器（数据卷 /server/data 会自动保留）。',
      commands: [
        'docker compose pull',
        'docker compose up -d',
      ],
    }
  }
  if (env.mode === 'git') {
    return {
      title: 'Git 源码更新指引',
      description: `检测到当前为 Git 源码运行模式，请在项目目录执行以下命令更新至 ${remoteVersion}：`,
      commands: [
        'git pull',
        'npm ci',
        'npm run build',
      ],
    }
  }
  return null
}

async function fetchJsonWithProxy(targetUrl: string, redirectCount = 0): Promise<any> {
  if (redirectCount > 5) throw new Error('Too many redirects')
  const agent = await getProxyAgent(targetUrl, 'app').catch(() => undefined)
  const parsed = new URL(targetUrl)
  const client = parsed.protocol === 'http:' ? http : https

  return new Promise((resolve, reject) => {
    const req = client.request(
      parsed,
      {
        method: 'GET',
        agent,
        headers: {
          'User-Agent': 'lxserver-updater/1.0',
          Accept: 'application/vnd.github+json',
        },
        timeout: 15000,
      },
      (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume()
          const nextUrl = new URL(res.headers.location, targetUrl).toString()
          fetchJsonWithProxy(nextUrl, redirectCount + 1).then(resolve, reject)
          return
        }
        if (res.statusCode !== 200) {
          res.resume()
          reject(new Error(`GitHub API 请求失败 (HTTP ${res.statusCode})`))
          return
        }
        const chunks: Buffer[] = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          try {
            const text = Buffer.concat(chunks).toString('utf8')
            resolve(JSON.parse(text))
          } catch (e: any) {
            reject(new Error(`解析版本响应失败: ${e?.message || e}`))
          }
        })
      }
    )
    req.on('timeout', () => {
      req.destroy(new Error('检查更新超时，请检查网络或出站代理设置'))
    })
    req.on('error', reject)
    req.end()
  })
}

export async function checkReleaseUpdate(force = false): Promise<ReleaseCheckResult> {
  const env = detectDeployEnvironment()
  if (!force && cachedRelease && Date.now() - cachedRelease.checkedAt < RELEASE_CACHE_TTL_MS) {
    return { ...cachedRelease, environment: env }
  }

  const { version: rawLocal } = getBuildInfo(global.lx?.staticPath || path.join(env.appRoot, 'public'))
  const localVersion = rawLocal === 'unknown' ? 'v0.0.0' : 'v' + rawLocal.replace(/^v+/i, '')

  const release = await fetchJsonWithProxy(GITHUB_LATEST_API)
  const remoteVersion = 'v' + String(release.tag_name || '').replace(/^v+/i, '')
  const noticeNotes = await resolveNoticeReleaseNotes(env.appRoot, remoteVersion)
  const releaseNotes =
    noticeNotes ||
    String(release.body || '').trim() ||
    readLocalChangelogTop(env.appRoot)

  const assets: ReleaseAsset[] = Array.isArray(release.assets)
    ? release.assets.map((a: any) => ({
        name: String(a.name || ''),
        size: Number(a.size || 0),
        browser_download_url: String(a.browser_download_url || ''),
      }))
    : []

  const result: ReleaseCheckResult = {
    localVersion,
    remoteVersion,
    hasUpdate: compareVersions(localVersion, remoteVersion) < 0,
    releaseName: String(release.name || remoteVersion),
    releaseNotes,
    publishedAt: String(release.published_at || ''),
    htmlUrl: String(release.html_url || 'https://github.com/XCQ0607/lxserver/releases/latest'),
    environment: env,
    matchedAsset: matchAssetForEnv(assets, env),
    guide: buildGuideForEnv(env, remoteVersion),
    checkedAt: Date.now(),
  }

  cachedRelease = result
  return result
}

function findMatchingNoticeMessage(items: any, targetVersion: string): string {
  if (!Array.isArray(items)) return ''
  const norm = (v: string) => String(v || '').trim().replace(/^v+/i, '')
  const target = norm(targetVersion)
  const matched = items.find(
    (it) =>
      it &&
      it.type === 'version' &&
      it.ui &&
      it.ui.message &&
      norm(it.logic?.target_version) === target
  )
  return matched ? String(matched.ui.message).trim() : ''
}

async function resolveNoticeReleaseNotes(appRoot: string, remoteVersion: string): Promise<string> {
  try {
    const remoteItems = await fetchJsonWithProxy(REMOTE_NOTICE_JSON)
    const msg = findMatchingNoticeMessage(remoteItems, remoteVersion)
    if (msg) return msg
  } catch { /* ignore remote notice fetch error */ }

  try {
    const localPath = path.join(appRoot, 'notice', 'notification.json')
    if (fs.existsSync(localPath)) {
      const localItems = JSON.parse(fs.readFileSync(localPath, 'utf8'))
      const msg = findMatchingNoticeMessage(localItems, remoteVersion)
      if (msg) return msg
    }
  } catch { /* ignore local notice read error */ }

  return ''
}

function readLocalChangelogTop(appRoot: string): string {
  try {
    const p = path.join(appRoot, 'changelog.md')
    if (!fs.existsSync(p)) return ''
    const raw = fs.readFileSync(p, 'utf8')
    const lines = raw.split(/\r?\n/)
    const out: string[] = []
    let started = false
    for (const line of lines) {
      if (/^##\s+v/i.test(line)) {
        if (started) break
        started = true
        continue
      }
      if (started) out.push(line)
    }
    return out.join('\n').trim()
  } catch {
    return ''
  }
}

async function probeDownloadTarget(
  targetUrl: string,
  redirectCount = 0
): Promise<{ finalUrl: string; totalBytes: number; acceptRanges: boolean }> {
  if (redirectCount > 6) throw new Error('下载重定向次数过多')
  const agent = await getProxyAgent(targetUrl, 'app').catch(() => undefined)
  const parsed = new URL(targetUrl)
  const client = parsed.protocol === 'http:' ? http : https

  return new Promise((resolve, reject) => {
    const req = client.request(
      parsed,
      {
        method: 'HEAD',
        agent,
        headers: {
          'User-Agent': 'lxserver-updater/1.0',
          Accept: '*/*',
        },
        timeout: 15000,
      },
      (res) => {
        res.resume()
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          const nextUrl = new URL(res.headers.location, targetUrl).toString()
          probeDownloadTarget(nextUrl, redirectCount + 1).then(resolve, reject)
          return
        }
        const totalBytes = Number(res.headers['content-length'] || 0)
        const acceptRanges = String(res.headers['accept-ranges'] || '').toLowerCase() === 'bytes'
        resolve({ finalUrl: targetUrl, totalBytes, acceptRanges })
      }
    )
    req.on('timeout', () => req.destroy(new Error('探测下载信息超时')))
    req.on('error', reject)
    req.end()
  })
}

async function downloadChunkRange(
  finalUrl: string,
  fd: fs.promises.FileHandle,
  start: number,
  end: number,
  onBytes: (delta: number) => void,
  retries = 2
): Promise<void> {
  let cursor = start
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const agent = await getProxyAgent(finalUrl, 'app').catch(() => undefined)
      const parsed = new URL(finalUrl)
      const client = parsed.protocol === 'http:' ? http : https

      await new Promise<void>((resolve, reject) => {
        const req = client.request(
          parsed,
          {
            method: 'GET',
            agent,
            headers: {
              'User-Agent': 'lxserver-updater/1.0',
              Accept: 'application/octet-stream',
              Range: `bytes=${cursor}-${end}`,
            },
            timeout: 30000,
          },
          (res) => {
            if (res.statusCode !== 206 && res.statusCode !== 200) {
              res.resume()
              reject(new Error(`分片下载失败 (HTTP ${res.statusCode})`))
              return
            }
            let writeChain = Promise.resolve()
            let failed = false
            res.on('data', (chunk: Buffer) => {
              const writePos = cursor
              cursor += chunk.length
              onBytes(chunk.length)
              writeChain = writeChain.then(async () => {
                if (failed) return
                await fd.write(chunk, 0, chunk.length, writePos)
              })
            })
            res.on('error', (err) => {
              failed = true
              reject(err)
            })
            res.on('end', () => {
              writeChain.then(resolve, reject)
            })
          }
        )
        req.on('timeout', () => req.destroy(new Error('分片下载超时')))
        req.on('error', reject)
        req.end()
      })
      return
    } catch (err) {
      if (attempt >= retries) throw err
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)))
    }
  }
}

async function downloadFileMultiThread(targetUrl: string, destPath: string): Promise<void> {
  const MIN_MULTI_SIZE = 2 * 1024 * 1024
  let probe: { finalUrl: string; totalBytes: number; acceptRanges: boolean } | null = null
  try {
    probe = await probeDownloadTarget(targetUrl)
  } catch {
    probe = null
  }

  const total = probe?.totalBytes || updateState.totalBytes
  if (!probe || !probe.acceptRanges || !Number.isSafeInteger(total) || total < MIN_MULTI_SIZE) {
    setUpdateState({ threads: 1 })
    await downloadFileWithProgress(probe?.finalUrl || targetUrl, destPath)
    return
  }

  const threadCount = Math.min(6, Math.max(2, Math.ceil(total / (4 * 1024 * 1024))))
  const tempPath = destPath + '.downloading'
  fs.mkdirSync(path.dirname(tempPath), { recursive: true })
  const fd = await fs.promises.open(tempPath, 'w+')
  let downloaded = 0
  let lastTickTime = Date.now()
  let lastTickBytes = 0

  setUpdateState({
    totalBytes: total,
    downloadedBytes: 0,
    percent: 0,
    speedBps: 0,
    threads: threadCount,
    message: `正在多线程下载 (${threadCount} 线程)...`,
  })

  const onBytes = (delta: number) => {
    downloaded += delta
    const now = Date.now()
    const elapsed = now - lastTickTime
    let speed = updateState.speedBps
    if (elapsed >= 400) {
      speed = Math.round(((downloaded - lastTickBytes) * 1000) / elapsed)
      lastTickTime = now
      lastTickBytes = downloaded
    }
    const percent = total > 0 ? Math.min(99, Math.round((downloaded / total) * 100)) : 0
    setUpdateState({
      downloadedBytes: downloaded,
      totalBytes: total,
      percent,
      speedBps: speed,
    })
  }

  try {
    await fd.truncate(total)
    const chunkSize = Math.ceil(total / threadCount)
    const tasks: Promise<void>[] = []
    for (let i = 0; i < threadCount; i++) {
      const start = i * chunkSize
      const end = Math.min(total - 1, (i + 1) * chunkSize - 1)
      if (start <= end) {
        tasks.push(downloadChunkRange(probe.finalUrl, fd, start, end, onBytes))
      }
    }
    await Promise.all(tasks)
    await fd.close()
    if (fs.existsSync(destPath)) fs.unlinkSync(destPath)
    fs.renameSync(tempPath, destPath)
    setUpdateState({
      downloadedBytes: total,
      totalBytes: total,
      percent: 100,
      speedBps: 0,
    })
  } catch (err) {
    try { await fd.close() } catch { /* ignore */ }
    try { fs.unlinkSync(tempPath) } catch { /* ignore */ }
    throw err
  }
}

async function downloadFileWithProgress(targetUrl: string, destPath: string, redirectCount = 0): Promise<void> {
  if (redirectCount > 6) throw new Error('下载重定向次数过多')
  const agent = await getProxyAgent(targetUrl, 'app').catch(() => undefined)
  const parsed = new URL(targetUrl)
  const client = parsed.protocol === 'http:' ? http : https
  const tempPath = destPath + '.downloading'

  await new Promise<void>((resolve, reject) => {
    const req = client.request(
      parsed,
      {
        method: 'GET',
        agent,
        headers: {
          'User-Agent': 'lxserver-updater/1.0',
          Accept: 'application/octet-stream',
        },
        timeout: 30000,
      },
      (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume()
          const nextUrl = new URL(res.headers.location, targetUrl).toString()
          downloadFileWithProgress(nextUrl, destPath, redirectCount + 1).then(resolve, reject)
          return
        }
        if (res.statusCode !== 200) {
          res.resume()
          reject(new Error(`下载失败 (HTTP ${res.statusCode})`))
          return
        }

        const total = Number(res.headers['content-length'] || 0) || updateState.totalBytes
        let downloaded = 0
        let lastTickTime = Date.now()
        let lastTickBytes = 0

        setUpdateState({
          totalBytes: total,
          downloadedBytes: 0,
          percent: 0,
          speedBps: 0,
        })

        fs.mkdirSync(path.dirname(tempPath), { recursive: true })
        const ws = fs.createWriteStream(tempPath)

        res.on('data', (chunk: Buffer) => {
          downloaded += chunk.length
          const now = Date.now()
          const elapsed = now - lastTickTime
          let speed = updateState.speedBps
          if (elapsed >= 400) {
            speed = Math.round(((downloaded - lastTickBytes) * 1000) / elapsed)
            lastTickTime = now
            lastTickBytes = downloaded
          }
          const percent = total > 0 ? Math.min(99, Math.round((downloaded / total) * 100)) : 0
          setUpdateState({
            downloadedBytes: downloaded,
            totalBytes: total,
            percent,
            speedBps: speed,
          })
        })

        res.on('error', (err) => {
          ws.destroy()
          try { fs.unlinkSync(tempPath) } catch { /* ignore */ }
          reject(err)
        })

        ws.on('error', (err) => {
          res.destroy()
          try { fs.unlinkSync(tempPath) } catch { /* ignore */ }
          reject(err)
        })

        ws.on('finish', () => {
          try {
            if (fs.existsSync(destPath)) fs.unlinkSync(destPath)
            fs.renameSync(tempPath, destPath)
            setUpdateState({
              downloadedBytes: downloaded,
              totalBytes: total || downloaded,
              percent: 100,
              speedBps: 0,
            })
            resolve()
          } catch (err) {
            reject(err)
          }
        })

        res.pipe(ws)
      }
    )

    activeDownloadReq = req
    req.on('timeout', () => {
      req.destroy(new Error('下载超时，请检查网络或代理设置'))
    })
    req.on('error', (err) => {
      activeDownloadReq = null
      reject(err)
    })
    req.end()
  })
  activeDownloadReq = null
}

export async function startDownloadUpdate(): Promise<UpdateState> {
  if (['downloading', 'extracting', 'applying', 'restarting'].includes(updateState.status)) {
    return getUpdateState()
  }

  const info = await checkReleaseUpdate(false)
  const env = info.environment

  if (env.mode === 'docker' || env.mode === 'git') {
    throw new Error(`当前为 ${env.label} 模式，不支持应用内下载覆盖，请按指引手动更新`)
  }
  if (!info.matchedAsset) {
    throw new Error('未在最新 Release 中找到适配当前系统架构的安装包')
  }

  const asset = info.matchedAsset
  const destDir =
    env.mode === 'electron'
      ? env.downloadsDir
      : path.join(os.tmpdir(), 'lxserver-updates')
  const destPath = path.join(destDir, asset.name)

  setUpdateState({
    status: 'downloading',
    mode: env.mode,
    targetVersion: info.remoteVersion,
    assetName: asset.name,
    totalBytes: asset.size,
    downloadedBytes: 0,
    percent: 0,
    speedBps: 0,
    filePath: destPath,
    message: `正在下载 ${asset.name}...`,
    error: null,
    startedAt: Date.now(),
  })

  // 异步后台多线程下载，前端通过 /api/update/status 轮询进度
  void downloadFileMultiThread(asset.browser_download_url, destPath)
    .then(() => {
      setUpdateState({
        status: 'downloaded',
        percent: 100,
        filePath: destPath,
        message:
          env.mode === 'electron'
            ? `已下载到下载目录: ${destPath}`
            : `更新包已就绪: ${asset.name}`,
      })
    })
    .catch((err: any) => {
      setUpdateState({
        status: 'error',
        error: err?.message || String(err),
        message: `下载失败: ${err?.message || err}`,
      })
    })

  return getUpdateState()
}

export function openDownloadedInstaller(action: 'folder' | 'launch' = 'folder'): { ok: boolean; filePath: string } {
  const env = detectDeployEnvironment()
  if (env.mode !== 'electron') {
    throw new Error('仅 Electron 桌面端支持打开安装包')
  }
  const target = updateState.filePath
  if (!target || !fs.existsSync(target)) {
    throw new Error('安装包文件不存在，请先下载')
  }
  const resolvedTarget = path.resolve(target)
  const resolvedDownloads = path.resolve(env.downloadsDir)
  if (!resolvedTarget.startsWith(resolvedDownloads)) {
    throw new Error('非法的文件路径')
  }

  if (action === 'launch') {
    if (process.platform === 'win32') {
      spawn('cmd.exe', ['/c', 'start', '', resolvedTarget], { detached: true, stdio: 'ignore' }).unref()
    } else if (process.platform === 'darwin') {
      spawn('open', [resolvedTarget], { detached: true, stdio: 'ignore' }).unref()
    } else {
      spawn('xdg-open', [resolvedTarget], { detached: true, stdio: 'ignore' }).unref()
    }
  } else {
    if (process.platform === 'win32') {
      spawn('explorer.exe', [`/select,${resolvedTarget}`], { detached: true, stdio: 'ignore' }).unref()
    } else if (process.platform === 'darwin') {
      spawn('open', ['-R', resolvedTarget], { detached: true, stdio: 'ignore' }).unref()
    } else {
      spawn('xdg-open', [path.dirname(resolvedTarget)], { detached: true, stdio: 'ignore' }).unref()
    }
  }

  return { ok: true, filePath: resolvedTarget }
}

function copyDirRecursiveSync(src: string, dest: string) {
  fs.mkdirSync(dest, { recursive: true })
  const entries = fs.readdirSync(src, { withFileTypes: true })
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name)
    const destPath = path.join(dest, entry.name)
    if (entry.isDirectory()) {
      copyDirRecursiveSync(srcPath, destPath)
    } else {
      fs.copyFileSync(srcPath, destPath)
    }
  }
}

async function extractZip(zipPath: string, extractDir: string): Promise<string> {
  if (fs.existsSync(extractDir)) {
    fs.rmSync(extractDir, { recursive: true, force: true })
  }
  fs.mkdirSync(extractDir, { recursive: true })

  const directory = await unzipper.Open.file(zipPath)
  for (const file of directory.files) {
    const targetPath = path.resolve(extractDir, file.path)
    if (!targetPath.startsWith(path.resolve(extractDir) + path.sep) && targetPath !== path.resolve(extractDir)) {
      continue // 防止 Zip Slip 路径穿越
    }
    if (file.type === 'Directory') {
      fs.mkdirSync(targetPath, { recursive: true })
    } else {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true })
      await new Promise<void>((resolve, reject) => {
        file
          .stream()
          .pipe(fs.createWriteStream(targetPath))
          .on('finish', resolve)
          .on('error', reject)
      })
    }
  }

  // 查找解压根目录 (release zip 内有一层 lx-music-sync-server/)
  const directPkg = path.join(extractDir, 'package.json')
  if (fs.existsSync(directPkg)) return extractDir
  const nestedDir = path.join(extractDir, 'lx-music-sync-server')
  if (fs.existsSync(path.join(nestedDir, 'package.json'))) return nestedDir

  const entries = fs.readdirSync(extractDir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const candidate = path.join(extractDir, entry.name)
      if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate
    }
  }
  throw new Error('更新包结构无效：未找到 package.json')
}

export async function applyServerZipUpdate(): Promise<UpdateState> {
  const env = detectDeployEnvironment()
  if (env.mode !== 'server_zip') {
    throw new Error(`当前为 ${env.label} 模式，不支持热覆盖更新`)
  }
  if (!env.canAutoUpdate) {
    throw new Error('当前运行目录没有写入权限，无法自动覆盖更新')
  }
  if (updateState.status !== 'downloaded' || !updateState.filePath || !fs.existsSync(updateState.filePath)) {
    throw new Error('更新包尚未下载完成')
  }

  const zipPath = updateState.filePath
  const workDir = path.join(os.tmpdir(), 'lxserver-updates')
  const extractDir = path.join(workDir, 'extracted')

  setUpdateState({
    status: 'extracting',
    message: '正在解压更新包...',
    error: null,
  })

  let sourceDir: string
  try {
    sourceDir = await extractZip(zipPath, extractDir)
    if (!fs.existsSync(path.join(sourceDir, 'server', 'index.js'))) {
      throw new Error('更新包缺少 server/index.js，已中止更新')
    }
  } catch (err: any) {
    setUpdateState({
      status: 'error',
      error: err?.message || String(err),
      message: `解压更新包失败: ${err?.message || err}`,
    })
    throw err
  }

  // 仅当目标机器与 CI 构建机同为 linux-x64 时才同步覆盖 node_modules，避免破坏 Windows/ARM 原生模块
  const shouldCopyNodeModules = env.platform === 'linux' && env.arch === 'x64'
  const updateItems = ['server', 'public', 'scripts', 'index.js', 'package.json']
  if (shouldCopyNodeModules && fs.existsSync(path.join(sourceDir, 'node_modules'))) {
    updateItems.push('node_modules')
  }

  setUpdateState({
    status: 'applying',
    message: '正在备份并准备替换文件...',
  })

  if (env.isPm2) {
    // PM2 模式下：先就地备份并替换文件，再以非 0 退出码退出让 PM2 自动重启
    try {
      const backupDir = path.join(workDir, 'backup-' + Date.now())
      fs.mkdirSync(backupDir, { recursive: true })
      for (const item of ['server', 'public']) {
        const cur = path.join(env.appRoot, item)
        if (fs.existsSync(cur)) {
          copyDirRecursiveSync(cur, path.join(backupDir, item))
        }
      }
      for (const item of updateItems) {
        const src = path.join(sourceDir, item)
        const dst = path.join(env.appRoot, item)
        if (!fs.existsSync(src)) continue
        const stat = fs.statSync(src)
        if (stat.isDirectory()) {
          if (fs.existsSync(dst)) fs.rmSync(dst, { recursive: true, force: true })
          copyDirRecursiveSync(src, dst)
        } else {
          fs.copyFileSync(src, dst)
        }
      }
      setUpdateState({
        status: 'restarting',
        message: '文件更新完成，正在重启服务...',
      })
      setTimeout(() => {
        console.log('[Updater] 热更新完成，退出进程以触发 PM2 重启...')
        process.exit(1)
      }, 1200)
      return getUpdateState()
    } catch (err: any) {
      setUpdateState({
        status: 'error',
        error: err?.message || String(err),
        message: `替换文件失败: ${err?.message || err}`,
      })
      throw err
    }
  }

  // 独立 Node 进程模式：生成脱离式外部脚本，等待主进程退出释放文件锁后替换文件并重新拉起
  const workerPath = path.join(workDir, 'apply-update.cjs')
  const workerScript = `
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const parentPid = ${process.pid};
const sourceDir = ${JSON.stringify(sourceDir)};
const appRoot = ${JSON.stringify(env.appRoot)};
const items = ${JSON.stringify(updateItems)};
const nodeExe = ${JSON.stringify(process.execPath)};
const entryFile = path.join(appRoot, 'index.js');

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function isPidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function run() {
  for (let i = 0; i < 60; i++) {
    if (!isPidAlive(parentPid)) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  for (const item of items) {
    const src = path.join(sourceDir, item);
    const dst = path.join(appRoot, item);
    if (!fs.existsSync(src)) continue;
    if (fs.statSync(src).isDirectory()) {
      if (fs.existsSync(dst)) fs.rmSync(dst, { recursive: true, force: true });
      copyDir(src, dst);
    } else {
      fs.copyFileSync(src, dst);
    }
  }
  const child = spawn(nodeExe, [entryFile], {
    cwd: appRoot,
    detached: true,
    stdio: 'ignore',
    env: process.env,
  });
  child.unref();
}

run().catch(() => process.exit(1));
`
  fs.writeFileSync(workerPath, workerScript, 'utf8')
  setUpdateState({
    status: 'restarting',
    message: '正在替换文件并重启服务...',
  })

  setTimeout(() => {
    const child = spawn(process.execPath, [workerPath], {
      cwd: workDir,
      detached: true,
      stdio: 'ignore',
    })
    child.unref()
    process.exit(0)
  }, 1000)

  return getUpdateState()
}
