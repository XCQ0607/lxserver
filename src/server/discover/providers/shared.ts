import { createHash } from 'node:crypto'
import https from 'node:https'
import {
  getProxyAgent,
  isNetworkFailureError,
  markHostProxyResult,
  resolveSmartProxyAgent,
} from '@/modules/utils/proxy.js'
import { httpFetch } from '@/modules/utils/request.js'
import type { DiscoverToplist } from '../types'

export const httpFetchAny = httpFetch as any

function doHttpsGetJson(url: string, agent: any, timeoutMs: number): Promise<{ statusCode: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: 'GET',
        agent,
        timeout: timeoutMs,
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Accept: 'application/json',
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let body: any = null
          try {
            body = JSON.parse(text)
          } catch {
            body = text
          }
          resolve({ statusCode: res.statusCode || 0, body })
        })
      }
    )
    req.on('timeout', () => req.destroy(new Error('Request Timeout')))
    req.on('error', reject)
    req.end()
  })
}

export async function fetchJsonWithAppProxy(url: string, timeoutMs = 10000): Promise<{ statusCode: number; body: any }> {
  const { agent, mode } = await resolveSmartProxyAgent(url, 'app')
  if (mode !== 'auto-direct') {
    return doHttpsGetJson(url, agent, timeoutMs)
  }
  try {
    const res = await doHttpsGetJson(url, undefined, Math.min(timeoutMs, 3500))
    markHostProxyResult(url, 'app', 'direct')
    return res
  } catch (err) {
    if (!isNetworkFailureError(err)) throw err
    markHostProxyResult(url, 'app', 'proxy')
    const proxyAgent = await getProxyAgent(url, 'app')
    return doHttpsGetJson(url, proxyAgent, timeoutMs)
  }
}

export const md5 = (s: string) => createHash('md5').update(s).digest('hex')

export function safeCoverUrl(url: unknown): string {
  const raw = String(url || '').trim()
  if (!raw) return ''
  // kwcdn.kuwo.cn 证书不支持 https，强制转 https 会导致浏览器加载失败
  if (/^http:\/\/[^/]*kwcdn\.kuwo\.cn\//i.test(raw)) return raw
  // 酷狗 http 封面部分允许 https，统一保留
  return raw.replace(/^http:/, 'https:')
}

export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

export const WY_HEADERS = {
  Referer: 'https://music.163.com/',
  'User-Agent': DEFAULT_USER_AGENT,
}

export const TX_HEADERS = {
  Referer: 'https://y.qq.com/',
  'User-Agent': DEFAULT_USER_AGENT,
}

export const KW_HEADERS = {
  Referer: 'http://www.kuwo.cn/',
  'User-Agent': DEFAULT_USER_AGENT,
}

export const MG_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (iPhone; CPU iPhone OS 13_2_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.0.3 Mobile/15E148 Safari/604.1',
  Referer: 'https://m.music.migu.cn/',
}

/**
 * 并发补全缺失预览歌曲的榜单列表，避免单次请求过多阻塞响应
 */
export async function fillToplistPreviewTracks(
  toplists: DiscoverToplist[],
  fetchPreview: (toplist: DiscoverToplist) => Promise<Array<{ name: string; singer: string }>>,
  options: { concurrency?: number; maxCount?: number } = {}
): Promise<DiscoverToplist[]> {
  const concurrency = Math.max(options.concurrency ?? 6, 1)
  const maxCount = Math.max(options.maxCount ?? 24, 0)
  const targets = toplists.filter((t) => !t.tracks || t.tracks.length === 0).slice(0, maxCount)
  if (!targets.length) return toplists

  let cursor = 0
  const workers = Array.from({ length: Math.min(concurrency, targets.length) }, async () => {
    while (cursor < targets.length) {
      const item = targets[cursor++]
      if (!item) continue
      try {
        const tracks = await fetchPreview(item)
        if (Array.isArray(tracks) && tracks.length) {
          item.tracks = tracks.slice(0, 3)
        }
      } catch {
        // 单个榜单预览失败不影响整体列表返回
      }
    }
  })
  await Promise.all(workers)
  return toplists
}
