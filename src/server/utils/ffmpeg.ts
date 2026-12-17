import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import https from 'node:https'
import http from 'node:http'
import zlib from 'node:zlib'
import { spawn, spawnSync } from 'node:child_process'

export interface FfmpegPlatformAsset {
  id: string
  platform: NodeJS.Platform
  arch: string
  assetName: string
  targetName: string
}

export interface FfmpegResolvedBinary {
  path: string
  source: 'system' | 'bundled'
}

export interface FfmpegStatus {
  available: boolean
  source: 'system' | 'bundled' | 'none'
  path: string | null
  downloading: boolean
  lastError: string | null
}

const FFMPEG_RELEASE_BASE = 'https://github.com/eugeneware/ffmpeg-static/releases/latest/download'

export const FFMPEG_PLATFORMS: FfmpegPlatformAsset[] = [
  { id: 'win-x64', platform: 'win32', arch: 'x64', assetName: 'ffmpeg-win32-x64.gz', targetName: 'ffmpeg-win-x64.exe' },
  { id: 'linux-x64', platform: 'linux', arch: 'x64', assetName: 'ffmpeg-linux-x64.gz', targetName: 'ffmpeg-linux-x64' },
  { id: 'linux-arm64', platform: 'linux', arch: 'arm64', assetName: 'ffmpeg-linux-arm64.gz', targetName: 'ffmpeg-linux-arm64' },
  { id: 'linux-arm', platform: 'linux', arch: 'arm', assetName: 'ffmpeg-linux-arm.gz', targetName: 'ffmpeg-linux-arm' },
  { id: 'linux-ia32', platform: 'linux', arch: 'ia32', assetName: 'ffmpeg-linux-ia32.gz', targetName: 'ffmpeg-linux-ia32' },
  { id: 'macos-arm64', platform: 'darwin', arch: 'arm64', assetName: 'ffmpeg-darwin-arm64.gz', targetName: 'ffmpeg-darwin-arm64' },
  { id: 'macos-x64', platform: 'darwin', arch: 'x64', assetName: 'ffmpeg-darwin-x64.gz', targetName: 'ffmpeg-darwin-x64' },
]

export function getFfmpegPlatformAsset(
  platform: NodeJS.Platform = os.platform(),
  arch: string = os.arch(),
): FfmpegPlatformAsset | null {
  return FFMPEG_PLATFORMS.find(p => p.platform === platform && p.arch === arch) || null
}

export function getGenericFfmpegName(platform: NodeJS.Platform = os.platform()): string {
  return platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
}

/**
 * 获取运行时持久化的内置二进制目录（优先位于 dataPath/bin，确保 Docker 挂载 /server/data 后重启不丢失）
 */
export function getRuntimeBinDir(): string {
  const dataPath = (global as any).lx?.dataPath
  if (dataPath && typeof dataPath === 'string') {
    return path.join(dataPath, 'bin')
  }
  return path.join(process.cwd(), 'public', 'music', 'bin')
}

export function resolveFfmpegBinaryPath(): FfmpegResolvedBinary | null {
  const platform = os.platform()
  const arch = os.arch()
  const genericName = getGenericFfmpegName(platform)

  // 1. 优先检查系统 PATH 中的 ffmpeg
  try {
    const checkGlobal = spawnSync(platform === 'win32' ? 'where' : 'which', ['ffmpeg'], { encoding: 'utf8' })
    if (checkGlobal.status === 0) {
      return { path: 'ffmpeg', source: 'system' }
    }
  } catch { /* ignore */ }

  // 2. 检查运行时数据目录 (<dataPath>/bin/ffmpeg[.exe])
  const runtimeBinDir = getRuntimeBinDir()
  const runtimeCandidate = path.join(runtimeBinDir, genericName)
  if (fs.existsSync(runtimeCandidate)) {
    return { path: runtimeCandidate, source: 'bundled' }
  }

  // 3. 检查 public/music/bin 目录（兼容 scripts/download-binary.js --ffmpeg 预下载）
  const publicBinDir = path.join(process.cwd(), 'public', 'music', 'bin')
  const asset = getFfmpegPlatformAsset(platform, arch)
  if (asset) {
    const platformCandidate = path.join(publicBinDir, asset.targetName)
    if (fs.existsSync(platformCandidate)) {
      return { path: platformCandidate, source: 'bundled' }
    }
  }
  const publicGenericCandidate = path.join(publicBinDir, genericName)
  if (fs.existsSync(publicGenericCandidate)) {
    return { path: publicGenericCandidate, source: 'bundled' }
  }

  return null
}

let ffmpegProbeDone = false
let ffmpegAvailable = false
let ffmpegResolved: FfmpegResolvedBinary | null = null
let downloadPromise: Promise<{ ok: boolean, downloaded: boolean, error?: string }> | null = null
let lastDownloadError: string | null = null

export function resetFfmpegProbe(): void {
  ffmpegProbeDone = false
  ffmpegAvailable = false
  ffmpegResolved = null
}

export function getFfmpegPath(): string {
  if (ffmpegResolved?.path) return ffmpegResolved.path
  const resolved = resolveFfmpegBinaryPath()
  return resolved ? resolved.path : 'ffmpeg'
}

export async function probeFfmpeg(): Promise<boolean> {
  if (ffmpegProbeDone) return ffmpegAvailable
  const resolved = resolveFfmpegBinaryPath()
  if (!resolved) {
    ffmpegAvailable = false
    ffmpegResolved = null
    ffmpegProbeDone = true
    return false
  }
  try {
    await new Promise<void>((resolve) => {
      const p = spawn(resolved.path, ['-version'], { stdio: 'ignore' })
      p.on('error', () => { ffmpegAvailable = false; resolve() })
      p.on('close', code => { ffmpegAvailable = code === 0; resolve() })
    })
  } catch {
    ffmpegAvailable = false
  }
  ffmpegResolved = ffmpegAvailable ? resolved : null
  ffmpegProbeDone = true
  return ffmpegAvailable
}

export async function getFfmpegStatus(): Promise<FfmpegStatus> {
  const available = await probeFfmpeg()
  return {
    available,
    source: available && ffmpegResolved ? ffmpegResolved.source : 'none',
    path: available && ffmpegResolved ? ffmpegResolved.path : null,
    downloading: downloadPromise !== null,
    lastError: lastDownloadError,
  }
}

function downloadGunzipToFile(url: string, destPath: string, redirectsLeft = 5): Promise<void> {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https:') ? https : http
    const req = client.get(url, {
      headers: { 'User-Agent': 'lx-music-sync-server' },
      timeout: 120000,
    }, (res) => {
      const status = res.statusCode || 0
      if ((status === 301 || status === 302 || status === 303 || status === 307 || status === 308) && res.headers.location) {
        res.resume()
        if (redirectsLeft <= 0) {
          reject(new Error('ffmpeg 下载重定向次数过多'))
          return
        }
        const nextUrl = new URL(res.headers.location, url).toString()
        downloadGunzipToFile(nextUrl, destPath, redirectsLeft - 1).then(resolve, reject)
        return
      }
      if (status !== 200) {
        res.resume()
        reject(new Error(`ffmpeg 下载失败，HTTP 状态码: ${status}`))
        return
      }
      const gunzip = zlib.createGunzip()
      const out = fs.createWriteStream(destPath)
      let settled = false
      const fail = (err: Error) => {
        if (settled) return
        settled = true
        out.destroy()
        gunzip.destroy()
        res.destroy()
        try { fs.unlinkSync(destPath) } catch { /* ignore */ }
        reject(err)
      }
      res.on('error', fail)
      gunzip.on('error', fail)
      out.on('error', fail)
      out.on('finish', () => {
        if (settled) return
        settled = true
        resolve()
      })
      res.pipe(gunzip).pipe(out)
    })
    req.on('timeout', () => {
      req.destroy(new Error('ffmpeg 下载超时'))
    })
    req.on('error', (err) => {
      try { fs.unlinkSync(destPath) } catch { /* ignore */ }
      reject(err)
    })
  })
}

/**
 * 按需下载与当前平台匹配的静态 ffmpeg 二进制文件（单飞防并发重复下载）。
 * 仅在开启 subsonic.transcode.enabled 或显式调用时触发。
 */
export async function ensureFfmpegBinary(targetDir?: string): Promise<{ ok: boolean, downloaded: boolean, error?: string }> {
  if (await probeFfmpeg()) {
    return { ok: true, downloaded: false }
  }
  if (downloadPromise) return downloadPromise

  downloadPromise = (async () => {
    lastDownloadError = null
    const platform = os.platform()
    const arch = os.arch()
    const asset = getFfmpegPlatformAsset(platform, arch)
    if (!asset) {
      const msg = `当前平台 (${platform}-${arch}) 暂无预编译静态 ffmpeg，请手动安装 ffmpeg 到系统 PATH`
      lastDownloadError = msg
      return { ok: false, downloaded: false, error: msg }
    }

    const dir = targetDir || getRuntimeBinDir()
    fs.mkdirSync(dir, { recursive: true })
    const finalPath = path.join(dir, getGenericFfmpegName(platform))
    const tmpPath = `${finalPath}.tmp-${process.pid}-${Date.now()}`
    const downloadUrl = `${FFMPEG_RELEASE_BASE}/${asset.assetName}`

    try {
      console.log(`[ffmpeg] 检测到已开启 Subsonic 转码但缺少 ffmpeg，正在自动下载 [${asset.id}]...`)
      await downloadGunzipToFile(downloadUrl, tmpPath)
      if (platform !== 'win32') {
        fs.chmodSync(tmpPath, 0o755)
      }
      fs.renameSync(tmpPath, finalPath)
      resetFfmpegProbe()
      const ok = await probeFfmpeg()
      if (!ok) {
        try { fs.unlinkSync(finalPath) } catch { /* ignore */ }
        resetFfmpegProbe()
        const msg = '已下载的 ffmpeg 无法在当前环境运行，已自动清理，请手动安装系统 ffmpeg'
        lastDownloadError = msg
        return { ok: false, downloaded: false, error: msg }
      }
      console.log(`[ffmpeg] 自动下载并验证成功: ${finalPath}`)
      return { ok: true, downloaded: true }
    } catch (err: any) {
      try { fs.unlinkSync(tmpPath) } catch { /* ignore */ }
      const msg = err?.message || String(err)
      lastDownloadError = msg
      console.warn(`[ffmpeg] 自动下载失败: ${msg}`)
      return { ok: false, downloaded: false, error: msg }
    }
  })().finally(() => {
    downloadPromise = null
  })

  return downloadPromise
}
