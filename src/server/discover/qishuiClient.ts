import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { httpFetch } from '@/modules/utils/request.js'
import {
  getQishuiProfile,
  saveQishuiProfile,
  type QishuiCredential,
  type QishuiUserProfile,
} from '@/server/task/syncDownloadTask'
import type { DiscoverPlaylist, DiscoverScene, DiscoverSong } from './types'

const QISHUI_UA = 'LunaOpenSDK/1.0.10'
const QISHUI_PREFIX = '/api/luna/v1/platform'
const QISHUI_CLIENT_KEY = 'aw4bbxfujo741d09'
const LUNA_WEB_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
const AUTH_ERROR_CODES = new Set([28001003, 28001007, 28001008, 10007])

const QISHUI_COMMON: Record<string, string> = {
  aid: '765213',
  app_id: '765213',
  app_name: 'byte_autoservice_lite',
  version_code: '100010',
  version_name: '1.0.10',
  channel: 'bydSong',
  sdk_aid: '753999',
  caller_name: 'luna_open_sdk',
  sdk_version_code: '100000100',
  sdk_version_name: '0.0.1',
  sdk_channel: 'Test',
  vehicle_type: 'BYD',
  device_brand: 'BYD',
  device_type: 'BYD',
  device_platform: 'android',
  resolution: '1920x1080',
  os_version: '13',
  ac: 'wifi',
}

function createDeviceId(): string {
  return (randomBytes(8).readBigUInt64BE() % 9000000000000000000n + 1000000000000000000n).toString()
}

function formatDurationMs(ms: unknown): string {
  const sec = Math.floor(Number(ms || 0) / 1000)
  if (!Number.isFinite(sec) || sec <= 0) return ''
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function resolveQishuiImage(urlInfo: any): string {
  if (!urlInfo) return ''
  if (typeof urlInfo === 'string') return urlInfo
  const urls: string[] = Array.isArray(urlInfo.urls) ? urlInfo.urls : []
  const uri = String(urlInfo.uri || '')
  if (urls.length && uri) {
    const base = urls[0].endsWith('/') ? urls[0] : `${urls[0]}/`
    const templatePrefix = String(urlInfo.template_prefix || '').trim()
    const suffix = templatePrefix ? `~${templatePrefix}-resize:300:300.webp` : '~c5_300x300.webp'
    return `${base}${uri}${suffix}`
  }
  return urls[0] || ''
}

function normalizeQishuiTrack(raw: any): DiscoverSong | null {
  const track = raw?.track_entity
    || raw?.entity?.track_wrapper?.track
    || raw?.entity?.media?.track_entity
    || raw?.entity?.track
    || raw?.track
    || raw
  const base = track?.base_info || track
  const id = String(base?.id || track?.id || '').trim()
  const name = String(base?.name || track?.name || '').trim()
  if (!id || !name) return null
  const artists: any[] = track?.related_info?.artist_links || track?.artists || []
  const singer = artists.map((a: any) => String(a?.name || '').trim()).filter(Boolean).join('、') || '未知歌手'
  const albumName = String(track?.related_info?.album_link?.name || track?.album?.name || '').trim()
  const img = resolveQishuiImage(track?.display_info?.cover_url || track?.album?.url_cover || track?.album?.cover_url || track?.cover_url)
  const durationVal = base?.duration_ms ?? track?.duration_ms ?? track?.duration
  const interval = formatDurationMs(durationVal)
  return {
    id: `qishui_${id}`,
    songId: id,
    name,
    singer,
    albumName,
    interval,
    img,
    source: 'qishui',
    needsConvert: true,
    _discoverSource: 'qishui',
    meta: {
      songId: id,
      qishuiTrackId: id,
      albumName,
      picUrl: img,
    },
  }
}

const ephemeralDeviceId = createDeviceId()
const tokenCacheByDevice = new Map<string, { value: string; pending?: Promise<string> }>()
const sceneSelectTimeMap = new Map<string, number>()
const expiredAccountBackoff = new Map<string, number>()
const pendingQrSessions = new Map<string, {
  username: string
  token: string
  qr: string
  expiresAt: number
  inFlight?: Promise<any>
}>()

export interface SafeQishuiProfile {
  enabled: boolean
  mode: 'anonymous' | 'account'
  reportPreference: boolean
  deviceId?: string
  credentialExpired?: boolean
  account?: {
    id: string
    nickname: string
    avatar?: string
    isVip?: boolean
    expiresAt?: number
  }
}

export function sanitizeQishuiProfile(profile: QishuiUserProfile, credentialExpired = false): SafeQishuiProfile {
  const hasStoredAccount = profile.enabled === true && Boolean(profile.credential?.user)
  const isAccountMode = hasStoredAccount && profile.mode === 'account'
  return {
    enabled: profile.enabled === true,
    mode: isAccountMode ? 'account' : 'anonymous',
    reportPreference: isAccountMode ? profile.reportPreference === true : false,
    ...(profile.enabled && profile.deviceId ? { deviceId: profile.deviceId } : {}),
    ...(isAccountMode && credentialExpired ? { credentialExpired: true } : {}),
    ...(hasStoredAccount && profile.credential?.user ? {
      account: {
        id: profile.credential.user.id,
        nickname: profile.credential.user.nickname,
        avatar: typeof profile.credential.user.avatar === 'string' && /^https?:\/\//i.test(profile.credential.user.avatar)
          ? profile.credential.user.avatar
          : resolveQishuiImage(profile.credential.user.avatar) || undefined,
        isVip: profile.credential.user.isVip,
        expiresAt: profile.credential.expiresAt,
      },
    } : {}),
  }
}

function der(tag: number, ...values: Buffer[]): Buffer {
  const value = Buffer.concat(values)
  const length = value.length < 128
    ? Buffer.from([value.length])
    : value.length < 256
      ? Buffer.from([0x81, value.length])
      : Buffer.from([0x82, value.length >> 8, value.length & 255])
  return Buffer.concat([Buffer.from([tag]), length, value])
}

export function createQishuiGuard(): { guardKey: string; csr: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const subject = der(0x30, ...([
    [3, 'bd-ticket-guard'],
    [11, ''],
    [10, ''],
  ] as Array<[number, string]>).map(([id, value]) => (
    der(0x31, der(0x30, der(6, Buffer.from([0x55, 4, id])), der(12, Buffer.from(value))))
  )))
  const info = der(0x30, der(2, Buffer.from([0])), subject, publicKey.export({
    type: 'spki',
    format: 'der',
  }), der(0xa0))
  const algorithm = der(0x30, der(6, Buffer.from('2a8648ce3d040302', 'hex')))
  const request = der(0x30, info, algorithm, der(3, Buffer.from([0]), sign('sha256', info, privateKey)))
  const pem = `-----BEGIN CERTIFICATE REQUEST-----\n${request.toString('base64').match(/.{1,64}/g)?.join('\n')}\n-----END CERTIFICATE REQUEST-----\n`
  return {
    guardKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    csr: Buffer.from(pem).toString('base64'),
  }
}

export function readQishuiGuard(raw: string): { ticket: string; guardTsSign: string; guardCert: string } {
  if (typeof raw !== 'string' || !raw || raw.length > 65536) throw new Error('Invalid Qishui guard response')
  const data = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'))
  for (const key of ['ticket', 'ts_sign', 'client_cert']) {
    if (typeof data[key] !== 'string' || !data[key] || data[key].length > 16384) {
      throw new Error(`Invalid Qishui guard field: ${key}`)
    }
  }
  const cert: string = data.client_cert
  return {
    ticket: data.ticket,
    guardTsSign: data.ts_sign,
    guardCert: cert.includes('-----BEGIN') ? Buffer.from(cert).toString('base64') : cert,
  }
}

export function qishuiGuardHeaders(credential: Pick<QishuiCredential, 'ticket' | 'guardKey' | 'guardCert' | 'guardTsSign'>, path: string): Record<string, string> {
  const key = createPrivateKey(credential.guardKey)
  const timestamp = Math.floor(Date.now() / 1000)
  const content = `ticket=${credential.ticket}&path=${QISHUI_PREFIX}${path}&timestamp=${timestamp}`
  return {
    'access-token': credential.ticket,
    'bd-ticket-guard-version': '1',
    'bd-ticket-guard-client-cert': credential.guardCert,
    'bd-ticket-guard-client-data': Buffer.from(JSON.stringify({
      ts_sign: credential.guardTsSign,
      req_content: 'ticket,path,timestamp',
      req_sign: sign('sha256', Buffer.from(content), key).toString('base64'),
      timestamp,
    })).toString('base64'),
  }
}

function qishuiCredentialExpiry(raw: unknown): number {
  const value = Number(raw || 0)
  const expires = value > 1e12
    ? value
    : value > 1e9
      ? value * 1000
      : value > 0
        ? Date.now() + value * 1000
        : Date.now() + 6 * 3600_000
  return Number.isFinite(expires) && expires > Date.now() ? expires : Date.now() + 6 * 3600_000
}

function qrParams(): Record<string, string> {
  return {
    aid: '1128',
    client_key: QISHUI_CLIENT_KEY,
    scope: 'user_info,luna.openapi.platform.interaction,luna.openapi.platform.me_tab,luna.commerce.openapi_platform.vip_info',
    state: '',
    next: '',
    jump_type: 'native',
    optional_scope_check: '',
    optional_scope_uncheck: '',
    customize_params: '{"source":"pc_auth","not_skip_confirm":"true"}',
    source_from: 'native',
    device_platform: 'android',
    app_identity: createHash('md5').update('com.luna.music.car').digest('hex'),
    signature: 'cf9024ea72d9c71813238b13ea107a3d',
  }
}

async function fetchJsonWithHeaders(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<{ data: any; headers: Record<string, any> }> {
  const { timeoutMs = 12000, method = 'GET', headers, body } = init
  const res = await (httpFetch as any)(url, {
    method,
    timeout: timeoutMs,
    read_timeout: timeoutMs,
    headers: headers as Record<string, string> | undefined,
    ...(body !== undefined ? { body } : {}),
  }).promise
  if (res.statusCode < 200 || res.statusCode >= 300) throw new Error(`Qishui HTTP ${res.statusCode}`)
  const parsed = typeof res.body === 'string' ? JSON.parse(res.body) : res.body
  return { data: parsed, headers: res.headers || {} }
}

async function fetchJson(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<any> {
  const { timeoutMs = 8000, method = 'GET', headers, body } = init
  const { statusCode, body: respBody } = await (httpFetch as any)(url, {
    method,
    timeout: timeoutMs,
    read_timeout: timeoutMs,
    headers: headers as Record<string, string> | undefined,
    ...(body !== undefined ? { body: typeof body === 'string' ? JSON.parse(body) : body } : {}),
  }).promise
  if (statusCode < 200 || statusCode >= 300) throw new Error(`Qishui HTTP ${statusCode}`)
  return typeof respBody === 'string' ? JSON.parse(respBody) : respBody
}

function buildCarQuery(targetDeviceId: string, extras: Record<string, string> = {}): string {
  const params = new URLSearchParams({
    ...QISHUI_COMMON,
    device_id: targetDeviceId,
    did: targetDeviceId,
    iid: targetDeviceId,
    vehicle_id: `qishui-${targetDeviceId}`,
    _timestamp: String(Math.floor(Date.now() / 1000)),
    _nonce: String(randomBytes(2).readUInt16BE()),
    ...extras,
  })
  return params.toString()
}

async function getClientToken(targetDeviceId: string, forceRefresh = false): Promise<string> {
  if (forceRefresh) tokenCacheByDevice.delete(targetDeviceId)
  const cached = tokenCacheByDevice.get(targetDeviceId)
  if (cached?.value) return cached.value
  if (cached?.pending) return cached.pending
  const entry: { value: string; pending?: Promise<string> } = { value: '' }
  entry.pending = fetchJson(`https://open.qishui.com${QISHUI_PREFIX}/client/token/get/?${buildCarQuery(targetDeviceId, { trigger_type: 'cold_start' })}`, {
    method: 'GET',
    headers: { 'user-agent': QISHUI_UA },
  }).then((data) => {
    const token = data?.client_token
    if (typeof token !== 'string' || !token) throw new Error('Qishui client_token missing')
    entry.value = token
    return token
  }).catch((err) => {
    if (tokenCacheByDevice.get(targetDeviceId) === entry) tokenCacheByDevice.delete(targetDeviceId)
    throw err
  })
  tokenCacheByDevice.set(targetDeviceId, entry)
  return entry.pending
}

async function exchangeAccessTicket(
  access: any,
  guard: { guardKey: string; csr?: string; guardCert?: string },
  targetDeviceId: string
): Promise<Omit<QishuiCredential, 'user' | 'userId'>> {
  const accessCode = String(access?.access_code || '')
  if (!accessCode) throw new Error('Qishui access_code missing')
  const openId = String(access?.open_id || access?.open_uid || '')
  const formBody = new URLSearchParams({
    access_code: accessCode,
    open_id: openId,
  }).toString()
  const qs = new URLSearchParams({
    aid: '1128',
    client_key: QISHUI_CLIENT_KEY,
    device_platform: 'android',
  }).toString()
  const { headers } = await fetchJsonWithHeaders(`https://open-client.douyin.com/passport/open/get_access_ticket/?${qs}`, {
    method: 'POST',
    headers: {
      'user-agent': QISHUI_UA,
      'content-type': 'application/x-www-form-urlencoded',
      'bd-ticket-guard-version': '1',
      ...(guard.csr
        ? { 'bd-ticket-guard-client-csr': guard.csr }
        : { 'bd-ticket-guard-client-cert': String(guard.guardCert || '') }),
    },
    body: formBody,
  })
  const serverGuard = readQishuiGuard(String(headers['bd-ticket-guard-server-data'] || ''))
  return {
    deviceId: targetDeviceId,
    guardKey: guard.guardKey,
    ...serverGuard,
    accessCode,
    openId,
    expiresAt: qishuiCredentialExpiry(access?.expires_time),
  }
}

function formatQishuiError(code: number, data: any): string {
  const msg = String(data?.err_msg || data?.data?.error_msg || data?.message || data?.description || '').trim()
  return msg ? `Qishui error ${code}: ${msg}` : `Qishui error ${code}`
}

async function fetchAccountMeInfo(credential: Pick<QishuiCredential, 'deviceId' | 'ticket' | 'guardKey' | 'guardCert' | 'guardTsSign'>): Promise<QishuiCredential['user']> {
  const guardHeaders = qishuiGuardHeaders(credential, '/me/info/')
  const data = await fetchJson(`https://open.douyin.com${QISHUI_PREFIX}/me/info/?${buildCarQuery(credential.deviceId)}`, {
    method: 'POST',
    headers: {
      'user-agent': QISHUI_UA,
      'content-type': 'application/json',
      ...guardHeaders,
    },
    body: JSON.stringify({ common_params: {} }),
  })
  const code = Number(data?.err_no ?? data?.data?.error_code ?? 0)
  if (code) throw new Error(formatQishuiError(code, data))
  const user = data?.data?.my_info
  if (!user?.id) throw new Error('Qishui account info missing')
  return {
    id: String(user.id),
    nickname: String(user.nickname || '汽水用户'),
    avatar: resolveQishuiImage(user.medium_avatar_url || user.avatar_url || user.thumb_avatar_url) || undefined,
    isVip: user.is_vip === true,
  }
}

async function refreshUserCredentialIfNeeded(
  username: string,
  profile: QishuiUserProfile,
  force = false
): Promise<{ profile: QishuiUserProfile; refreshed: boolean; expired?: boolean }> {
  if (!profile.enabled || profile.mode !== 'account' || !profile.credential) {
    return { profile, refreshed: false }
  }
  if (!force && profile.credential.expiresAt >= Date.now() + 3600_000) {
    return { profile, refreshed: false }
  }
  const old = profile.credential
  try {
    const res = await fetchJson(`https://open.qishui.com${QISHUI_PREFIX}/access/code/refresh/?${buildCarQuery(old.deviceId, { access_code: old.accessCode })}`, {
      method: 'GET',
      headers: { 'user-agent': QISHUI_UA },
    })
    const access = res?.data?.data || res?.data || res
    const nextTicket = await exchangeAccessTicket(
      { ...access, open_id: access?.open_id || access?.open_uid || old.openId },
      { guardKey: old.guardKey, guardCert: old.guardCert },
      old.deviceId
    )
    const user = await fetchAccountMeInfo(nextTicket)
    const nextCred: QishuiCredential = { ...nextTicket, userId: user.id, user }
    const saved = saveQishuiProfile(username, {
      ...profile,
      deviceId: old.deviceId,
      credential: nextCred,
    })
    return { profile: saved, refreshed: true }
  } catch {
    return { profile, refreshed: false, expired: force }
  }
}

export async function verifyAndRefreshQishuiProfile(username: string): Promise<SafeQishuiProfile> {
  const current = getQishuiProfile(username)
  if (!current.enabled || current.mode !== 'account' || !current.credential) {
    return sanitizeQishuiProfile(current)
  }
  const { profile, expired } = await refreshUserCredentialIfNeeded(username, current, true)
  return sanitizeQishuiProfile(profile, Boolean(expired))
}

function resolveUserDeviceId(username?: string): { deviceId: string; credential?: QishuiCredential } {
  if (!username) return { deviceId: ephemeralDeviceId }
  const profile = getQishuiProfile(username)
  if (!profile.enabled) return { deviceId: ephemeralDeviceId }
  let deviceId = profile.deviceId
  if (!deviceId) {
    deviceId = createDeviceId()
    saveQishuiProfile(username, { ...profile, deviceId })
  }
  if (profile.mode === 'account' && profile.credential) {
    return {
      deviceId: profile.credential.deviceId || deviceId,
      credential: profile.credential,
    }
  }
  return { deviceId }
}

async function postCarPlatform(
  path: string,
  body: Record<string, unknown> = {},
  options: { username?: string; requireAccount?: boolean } = {}
): Promise<any> {
  const { username, requireAccount = false } = options
  const backoffUntil = username ? (expiredAccountBackoff.get(username) || 0) : 0
  const skipExpiredAccount = !requireAccount && backoffUntil > Date.now()
  if (username && !skipExpiredAccount) {
    let { profile } = await refreshUserCredentialIfNeeded(username, getQishuiProfile(username), false)
    if (profile.enabled && profile.mode === 'account' && profile.credential) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const cred = profile.credential
        if (!cred) break
        const data = await fetchJson(`https://open.douyin.com${QISHUI_PREFIX}${path}?${buildCarQuery(cred.deviceId)}`, {
          method: 'POST',
          headers: {
            'user-agent': QISHUI_UA,
            'content-type': 'application/json',
            ...qishuiGuardHeaders(cred, path),
          },
          body: JSON.stringify({
            ...body,
            common_params: { ...(cred.userId ? { user_id: cred.userId } : {}) },
          }),
        })
        const code = Number(data?.err_no ?? data?.data?.error_code ?? 0)
        if (!code) {
          expiredAccountBackoff.delete(username)
          return data?.data || {}
        }
        if (AUTH_ERROR_CODES.has(code) && attempt === 0) {
          // Try refreshing ticket first; NEVER wipe stored credential from data.json automatically
          const refreshed = await refreshUserCredentialIfNeeded(username, profile, true)
          if (refreshed.refreshed && refreshed.profile.credential) {
            expiredAccountBackoff.delete(username)
            profile = refreshed.profile
            continue
          }
        }
        if (AUTH_ERROR_CODES.has(code)) {
          expiredAccountBackoff.set(username, Date.now() + 5 * 60 * 1000)
          if (requireAccount) throw new Error('汽水账号登录已失效，请在设置中重新扫码')
          break
        }
        throw new Error(formatQishuiError(code, data))
      }
    } else if (requireAccount) {
      throw new Error('请先扫码登录汽水账号')
    }
  } else if (requireAccount) {
    throw new Error('请先登录本地账号并绑定汽水账号')
  }

  const { deviceId: targetDeviceId } = resolveUserDeviceId(username)
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await getClientToken(targetDeviceId, attempt > 0)
    const data = await fetchJson(`https://open.douyin.com${QISHUI_PREFIX}${path}?${buildCarQuery(targetDeviceId)}`, {
      method: 'POST',
      headers: {
        'user-agent': QISHUI_UA,
        'content-type': 'application/json',
        'access-token': token,
      },
      body: JSON.stringify({ ...body, common_params: {} }),
    })
    const code = Number(data?.err_no ?? data?.data?.error_code ?? 0)
    if (code === 28001008 && attempt === 0) {
      tokenCacheByDevice.delete(targetDeviceId)
      continue
    }
    if (code) throw new Error(formatQishuiError(code, data))
    return data?.data || {}
  }
  throw new Error('Qishui token refresh failed')
}

export async function startQishuiQrLogin(username: string): Promise<{ key: string; imageUrl: string }> {
  const now = Date.now()
  for (const [k, v] of pendingQrSessions.entries()) {
    if (v.expiresAt <= now || v.username === username) pendingQrSessions.delete(k)
  }
  const qs = new URLSearchParams(qrParams()).toString()
  const res = await fetchJson(`https://open.douyin.com/oauth/get_qrcode/?${qs}`, {
    method: 'GET',
    headers: { 'user-agent': QISHUI_UA },
  })
  const data = res?.data
  if (!data?.token || !data?.qrcode) throw new Error('获取汽水二维码失败')
  const key = randomBytes(16).toString('hex')
  const imageUrl = `data:image/png;base64,${data.qrcode}`
  pendingQrSessions.set(key, {
    username,
    token: String(data.token),
    qr: imageUrl,
    expiresAt: now + 300_000,
  })
  return { key, imageUrl }
}

export async function checkQishuiQrLogin(username: string, key: string): Promise<{
  state: 'waiting' | 'scanned' | 'confirmed' | 'expired' | 'refused'
  profile?: SafeQishuiProfile
}> {
  const session = pendingQrSessions.get(key)
  if (!session || session.username !== username || session.expiresAt <= Date.now()) {
    pendingQrSessions.delete(key)
    return { state: 'expired' }
  }
  if (session.inFlight) return session.inFlight

  const task = (async () => {
    const qs = new URLSearchParams({
      ...qrParams(),
      token: session.token,
      timestamp: String(Date.now()),
    }).toString()
    const res = await fetchJson(`https://open.douyin.com/oauth/check_qrcode/?${qs}`, {
      method: 'GET',
      headers: { 'user-agent': QISHUI_UA },
    })
    const data = res?.data
    const status = String(data?.status || '')
    if (status === 'new') return { state: 'waiting' as const }
    if (status === 'scanned') return { state: 'scanned' as const }
    if (status === 'expired' || status === 'refused') {
      pendingQrSessions.delete(key)
      return { state: status as 'expired' | 'refused' }
    }
    if (status !== 'confirmed') throw new Error('未知的扫码状态')

    const authCode = String(data?.code || data?.auth_code || '')
    if (!authCode) throw new Error('汽水授权码缺失')

    const currentProfile = getQishuiProfile(username)
    const targetDeviceId = currentProfile.deviceId || createDeviceId()
    const accessRes = await fetchJson(`https://open.qishui.com${QISHUI_PREFIX}/access/code/get/?${buildCarQuery(targetDeviceId, { auth_code: authCode })}`, {
      method: 'GET',
      headers: { 'user-agent': QISHUI_UA },
    })
    const accessData = accessRes?.data?.data || accessRes?.data || accessRes
    const guard = createQishuiGuard()
    const ticketData = await exchangeAccessTicket(accessData, guard, targetDeviceId)
    const user = await fetchAccountMeInfo(ticketData)
    const credential: QishuiCredential = {
      ...ticketData,
      userId: user.id,
      user,
    }
    const saved = saveQishuiProfile(username, {
      enabled: true,
      mode: 'account',
      reportPreference: currentProfile.reportPreference === true,
      deviceId: targetDeviceId,
      credential,
    })
    pendingQrSessions.delete(key)
    return { state: 'confirmed' as const, profile: sanitizeQishuiProfile(saved) }
  })()

  session.inFlight = task.finally(() => {
    session.inFlight = undefined
  })
  return session.inFlight
}

export function cancelQishuiQrLogin(username: string, key: string): void {
  const session = pendingQrSessions.get(key)
  if (session && session.username === username) pendingQrSessions.delete(key)
}

export function regenerateQishuiDeviceId(username: string): SafeQishuiProfile {
  const current = getQishuiProfile(username)
  if (current.deviceId) tokenCacheByDevice.delete(current.deviceId)
  const nextDeviceId = createDeviceId()
  const saved = saveQishuiProfile(username, {
    ...current,
    enabled: true,
    deviceId: nextDeviceId,
    ...(current.credential ? { credential: { ...current.credential, deviceId: nextDeviceId } } : {}),
  })
  return sanitizeQishuiProfile(saved)
}

export function setCustomQishuiDeviceId(username: string, rawDeviceId: string): SafeQishuiProfile {
  const cleanId = String(rawDeviceId || '').trim()
  if (!/^[1-9]\d{18}$/.test(cleanId)) {
    throw new Error('设备 ID 须为 19 位纯数字且首位不为 0')
  }
  const current = getQishuiProfile(username)
  if (current.deviceId && current.deviceId !== cleanId) {
    tokenCacheByDevice.delete(current.deviceId)
  }
  const saved = saveQishuiProfile(username, {
    ...current,
    enabled: true,
    deviceId: cleanId,
    ...(current.credential ? { credential: { ...current.credential, deviceId: cleanId } } : {}),
  })
  return sanitizeQishuiProfile(saved)
}

export async function reportQishuiLike(username: string, trackId: string, liked: boolean): Promise<void> {
  const cleanId = String(trackId || '').replace(/^qishui_/, '').trim()
  if (!/^\d{1,30}$/.test(cleanId)) throw new Error('无效的汽水曲目 ID')
  const profile = getQishuiProfile(username)
  if (!profile.enabled || profile.mode !== 'account' || !profile.reportPreference) return
  if (liked) {
    await postCarPlatform('/media/collect/', {
      media: [{ id: cleanId, type: 'track' }],
      scene: '',
      collect_action: 1,
    }, { username, requireAccount: true })
  } else {
    await postCarPlatform('/media/cancel/collect/', {
      media: [{ id: cleanId, type: 'track' }],
    }, { username, requireAccount: true })
  }
}

export async function reportQishuiDislike(username: string, trackId: string, disliked: boolean): Promise<void> {
  const cleanId = String(trackId || '').replace(/^qishui_/, '').trim()
  if (!/^\d{1,30}$/.test(cleanId)) throw new Error('无效的汽水曲目 ID')
  const profile = getQishuiProfile(username)
  if (!profile.enabled || profile.mode !== 'account' || !profile.reportPreference) return
  await postCarPlatform('/dislike/', {
    item_id: cleanId,
    author_ids: [],
    dislike_item_type: 'track',
    action_type: disliked ? 0 : 1,
  }, { username, requireAccount: true })
}

export async function fetchQishuiFeedModes(username?: string): Promise<DiscoverScene[]> {
  const data = await postCarPlatform('/feed/mode/', {}, { username })
  const blocks: any[] = Array.isArray(data?.feed_mode_block) ? data.feed_mode_block : []
  const scenes: DiscoverScene[] = []
  for (const block of blocks) {
    const group = String(block?.title || '场景音乐')
    for (const item of block?.feed_mode || []) {
      const mode = item?.entity?.feed_mode
      const id = mode?.scene_mode?.scene_mode_id
      if (id == null) continue
      scenes.push({
        id: String(id),
        name: String(mode.text || ''),
        group,
        img: resolveQishuiImage(mode.url_info),
        source: 'qishui',
      })
    }
  }
  return scenes
}

export async function fetchQishuiFeed(options: {
  scene?: string
  preference?: 'familiar' | 'fresh'
  count?: number
  playedIds?: string[]
  requestCount?: number
  username?: string
} = {}): Promise<DiscoverSong[]> {
  const { scene, preference, count = 20, requestCount = 1, username } = options
  const hasScene = Boolean(scene && /^\d+$/.test(scene))
  const sceneKey = `${username || '_guest'}:${scene || 'personal'}`
  let selectedAt: number | null = null
  if (hasScene) {
    if (requestCount <= 1 || !sceneSelectTimeMap.has(sceneKey)) {
      selectedAt = Date.now()
      sceneSelectTimeMap.set(sceneKey, selectedAt)
    } else {
      selectedAt = sceneSelectTimeMap.get(sceneKey) || Date.now()
    }
  }
  const data = await postCarPlatform('/feed/song-tab/', {
    played_media: [],
    is_first_request: requestCount <= 1,
    with_client_cache: requestCount > 1,
    is_did_first_request: false,
    count: Math.min(Math.max(count, 1), 30),
    feed_preference: {
      scene_mode_id: hasScene ? Number(scene) : null,
      scene_mode_select_time: selectedAt,
      preference_mode: hasScene ? null : (preference || 'familiar'),
      total_request_count: requestCount,
      preference_mode_request_count: requestCount,
      current_mode_request_count: requestCount,
    },
  }, { username })
  const items: any[] = Array.isArray(data?.items) ? data.items : []
  return items
    .filter((item) => !item?.type || item.type === 'track')
    .map(normalizeQishuiTrack)
    .filter((t): t is DiscoverSong => t !== null)
}

export async function fetchQishuiPlaylists(count = 12): Promise<DiscoverPlaylist[]> {
  const data = await fetchJson('https://beta-luna.douyin.com/luna/discover/mix', {
    method: 'POST',
    headers: {
      'user-agent': LUNA_WEB_UA,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ count }),
  })
  const out: DiscoverPlaylist[] = []
  const seen = new Set<string>()
  const walk = (node: any) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(walk); return }
    const pl = node.playlist || (node.type === 'playlist' ? node.entity?.playlist : null)
    if (pl?.id && pl?.title && !seen.has(String(pl.id))) {
      seen.add(String(pl.id))
      out.push({
        id: String(pl.id),
        name: String(pl.title),
        author: String(pl.owner_info?.nickname || '汽水音乐'),
        img: resolveQishuiImage(pl.url_cover || pl.cover_url),
        total: Number(pl.count_tracks || 0) || undefined,
        playCount: pl.stats?.count_collected || undefined,
        source: 'qishui',
      })
    }
    for (const val of Object.values(node)) walk(val)
  }
  walk(data)
  return out.slice(0, count)
}

export async function fetchQishuiPlaylistDetail(playlistId: string, count = 50): Promise<{ info: Partial<DiscoverPlaylist>; list: DiscoverSong[] }> {
  const data = await fetchJson('https://beta-luna.douyin.com/luna/playlist/detail', {
    method: 'POST',
    headers: {
      'user-agent': LUNA_WEB_UA,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ playlist_id: playlistId, count }),
  })
  const pl = data?.playlist || {}
  const rawList: any[] = Array.isArray(data?.media_resources)
    ? data.media_resources
    : (Array.isArray(data?.media_entities) ? data.media_entities : [])
  const list = rawList.map(normalizeQishuiTrack).filter((t): t is DiscoverSong => t !== null)
  return {
    info: {
      id: String(pl.id || playlistId),
      name: String(pl.title || '汽水歌单'),
      author: String(pl.owner_info?.nickname || '汽水音乐'),
      img: resolveQishuiImage(pl.url_cover || pl.cover_url),
      desc: String(pl.desc || ''),
      total: Number(pl.count_tracks || list.length),
      source: 'qishui',
    },
    list,
  }
}

export interface QishuiUserPlaylistItem extends DiscoverPlaylist {
  ownerId?: string
  isOwned?: boolean
  isLiked?: boolean
}

function normalizeCarPlaylist(raw: any, owned?: boolean): QishuiUserPlaylistItem | null {
  const pl = raw?.playlist || raw
  const base = pl?.base_info || pl
  const id = String(base?.id || pl?.id || '').trim()
  const title = String(base?.title || pl?.title || '').trim()
  if (!id || !title) return null
  const isLiked = Number(base?.type) === 1
  return {
    id,
    name: isLiked ? (title || '我喜欢的音乐') : title,
    author: String(
      pl?.owner_info?.nickname
      || pl?.relation_info?.owner?.nickname
      || pl?.relation_info?.artist_brief?.name
      || base?.owner_info?.nickname
      || '汽水用户'
    ),
    img: resolveQishuiImage(
      base?.cover_url
      || pl?.display_info?.url_cover
      || pl?.display_info?.cover_url
      || pl?.url_cover
      || pl?.cover_url
    ),
    total: Number(base?.count_tracks || pl?.count_tracks || pl?.stats_info?.count_tracks || 0) || undefined,
    desc: String(base?.desc || pl?.desc || ''),
    ownerId: String(base?.owner_id || pl?.owner_id || ''),
    isOwned: owned,
    isLiked,
    source: 'qishui',
  }
}

export async function fetchQishuiUserPlaylists(username: string): Promise<QishuiUserPlaylistItem[]> {
  const items: QishuiUserPlaylistItem[] = []
  const seenIds = new Set<string>()
  for (const [apiPath, field, owned] of [
    ['/me/playlist/', 'playlists', true],
    ['/me/collection/mixed/', 'mixed_collections', false],
  ] as const) {
    let cursor = ''
    const seenCursors = new Set<string>()
    for (let page = 0; page < 20; page++) {
      seenCursors.add(cursor)
      const data = await postCarPlatform(apiPath, {
        count: 100,
        cursor,
        item_types: ['playlist'],
      }, { username, requireAccount: true })
      const rows: any[] = Array.isArray(data?.[field])
        ? data[field]
        : (apiPath === '/me/playlist/' && Array.isArray(data?.playlist_list) ? data.playlist_list : [])
      for (const row of rows) {
        const pl = normalizeCarPlaylist(row, owned)
        if (pl && !seenIds.has(pl.id)) {
          seenIds.add(pl.id)
          items.push(pl)
        }
      }
      if (!data?.has_more) break
      const next = String(data?.next_cursor ?? '')
      if (!next || seenCursors.has(next) || !rows.length) break
      cursor = next
    }
  }
  // Preload first track cover for playlists that have no cover URL
  const missingCover = items.filter((pl) => !pl.img)
  if (missingCover.length) {
    await Promise.all(
      missingCover.map(async (pl) => {
        try {
          const detail = await fetchQishuiCarPlaylistDetail(pl.id, {
            ownerId: pl.ownerId || '',
            count: 5,
            cursor: '0',
            type: pl.isLiked ? 1 : null,
            username,
          })
          const firstImg = detail.list.find((t) => t.img)?.img
          if (firstImg) pl.img = firstImg
          if (!pl.total && detail.info?.total) pl.total = detail.info.total
        } catch { /* ignore cover preload failure */ }
      })
    )
  }
  return items
}

export async function fetchQishuiCarPlaylistDetail(
  playlistId: string,
  options: { ownerId?: string; count?: number; cursor?: string; type?: number | null; username?: string; all?: boolean } = {}
): Promise<{ info: Partial<QishuiUserPlaylistItem>; list: DiscoverSong[]; hasMore: boolean; nextCursor: string }> {
  const { ownerId = '', count = 50, cursor = '0', type = null, username, all = false } = options
  if (all) {
    const collected: DiscoverSong[] = []
    let cur = cursor || '0'
    let info: Partial<QishuiUserPlaylistItem> = { id: playlistId, name: '汽水歌单', source: 'qishui' }
    const seenCursors = new Set<string>()
    for (let page = 0; page < 10; page++) {
      seenCursors.add(cur)
      const batch = await fetchQishuiCarPlaylistDetail(playlistId, {
        ownerId,
        count: 100,
        cursor: cur,
        type,
        username,
        all: false,
      })
      if (page === 0) info = batch.info
      collected.push(...batch.list)
      if (!batch.hasMore || !batch.nextCursor || seenCursors.has(batch.nextCursor) || collected.length >= 500) {
        return { info, list: collected.slice(0, 500), hasMore: batch.hasMore && collected.length >= 500, nextCursor: batch.nextCursor }
      }
      cur = batch.nextCursor
    }
    return { info, list: collected, hasMore: false, nextCursor: '' }
  }
  try {
    const data = await postCarPlatform('/playlist/detail/', {
      playlist_id: playlistId,
      owner_id: ownerId,
      count: Math.min(Math.max(count, 1), 100),
      cursor,
      type,
    }, { username })
    const rawList: any[] = Array.isArray(data?.media_entities)
      ? data.media_entities
      : (Array.isArray(data?.media_list) ? data.media_list : [])
    const list = rawList.map(normalizeQishuiTrack).filter((t): t is DiscoverSong => t !== null)
    const info = normalizeCarPlaylist(data?.playlist) || { id: playlistId, name: '汽水歌单', source: 'qishui' }
    return {
      info,
      list,
      hasMore: data?.has_more === true,
      nextCursor: String(data?.next_cursor ?? ''),
    }
  } catch (err: any) {
    if (String(err?.message || '').includes('28001035')) {
      return {
        info: { id: playlistId, name: '汽水歌单', source: 'qishui' },
        list: [],
        hasMore: false,
        nextCursor: '',
      }
    }
    // Fallback to web endpoint for public playlists when car endpoint rejects
    if (!ownerId && cursor === '0') {
      const web = await fetchQishuiPlaylistDetail(playlistId, count)
      return { info: web.info, list: web.list, hasMore: false, nextCursor: '' }
    }
    throw err
  }
}

export async function fetchQishuiLikedSongs(
  username: string,
  options: { count?: number; cursor?: string; all?: boolean } = {}
): Promise<{ info: Partial<QishuiUserPlaylistItem>; list: DiscoverSong[]; hasMore: boolean; nextCursor: string }> {
  const playlists = await fetchQishuiUserPlaylists(username)
  const liked = playlists.find((p) => p.isLiked)
  if (!liked) throw new Error('未找到汽水「我喜欢」歌单')
  return fetchQishuiCarPlaylistDetail(liked.id, {
    ownerId: liked.ownerId || '',
    count: options.count || 50,
    cursor: options.cursor || '0',
    type: 1,
    username,
    all: options.all === true,
  })
}

export async function fetchQishuiRecentPlayed(
  username: string,
  options: { count?: number; cursor?: string; all?: boolean } = {}
): Promise<{ list: Array<DiscoverSong & { playedAt?: number }>; hasMore: boolean; nextCursor: string }> {
  const { count = 50, cursor = '', all = false } = options
  if (all) {
    const collected: Array<DiscoverSong & { playedAt?: number }> = []
    let cur = cursor || ''
    const seenCursors = new Set<string>()
    for (let page = 0; page < 10; page++) {
      seenCursors.add(cur)
      const batch = await fetchQishuiRecentPlayed(username, { count: 100, cursor: cur, all: false })
      collected.push(...batch.list)
      if (!batch.hasMore || !batch.nextCursor || seenCursors.has(batch.nextCursor) || collected.length >= 500) {
        return { list: collected.slice(0, 500), hasMore: batch.hasMore && collected.length >= 500, nextCursor: batch.nextCursor }
      }
      cur = batch.nextCursor
    }
    return { list: collected, hasMore: false, nextCursor: '' }
  }
  const data = await postCarPlatform('/me/recent-played/', {
    count: Math.min(Math.max(count, 1), 100),
    cursor,
    media_type: 'track',
    scene: 'me_tab',
  }, { username, requireAccount: true })
  const rows: any[] = Array.isArray(data?.media) ? data.media : []
  const list: Array<DiscoverSong & { playedAt?: number }> = []
  for (const row of rows) {
    const media = row?.media
    if (!media?.track_entity) continue
    const song = normalizeQishuiTrack(media)
    if (!song) continue
    const rawTs = Number(row?.play_start_timestamp || 0)
    const playedAt = rawTs > 1e12 ? rawTs : (rawTs > 0 ? rawTs * 1000 : undefined)
    list.push({ ...song, ...(playedAt ? { playedAt } : {}) })
  }
  return {
    list,
    hasMore: data?.has_more === true,
    nextCursor: String(data?.next_cursor ?? ''),
  }
}

export async function searchQishui(
  query: string,
  options: { type?: 'track' | 'playlist'; cursor?: number; username?: string } = {}
): Promise<{ tracks: DiscoverSong[]; playlists: QishuiUserPlaylistItem[]; hasMore: boolean; nextCursor: number }> {
  const q = String(query || '').trim()
  if (!q) return { tracks: [], playlists: [], hasMore: false, nextCursor: 0 }
  const type = options.type === 'playlist' ? 'playlist' : 'track'
  const searchId = randomBytes(16).toString('hex')
  const data = await postCarPlatform('/search/', {
    q,
    cursor: String(options.cursor || 0),
    search_id: searchId,
    from_search_id: searchId,
    search_method: 'input',
    search_type: type,
    search_scene: 'normal',
    scene_name: 'search',
    ab_param: '',
    last_viewed_media: {},
  }, { username: options.username })

  const groups: any[] = Array.isArray(data?.result_groups) ? data.result_groups : []
  const group = groups.find((g) => g?.id === `${type}s`) || groups[0]
  const rawItems: any[] = Array.isArray(group?.data) ? group.data : []
  const tracks: DiscoverSong[] = []
  const playlists: QishuiUserPlaylistItem[] = []
  for (const item of rawItems) {
    if (type === 'track' && item?.entity?.track) {
      const song = normalizeQishuiTrack(item.entity.track)
      if (song) tracks.push(song)
    } else if (type === 'playlist' && item?.entity?.playlist) {
      const pl = normalizeCarPlaylist(item.entity.playlist)
      if (pl) playlists.push(pl)
    }
  }
  return {
    tracks,
    playlists,
    hasMore: group?.has_more === true,
    nextCursor: Number(group?.next_cursor || 0),
  }
}

export async function fetchQishuiTrackDetail(trackId: string, username?: string): Promise<DiscoverSong> {
  const cleanId = String(trackId || '').replace(/^qishui_/, '').trim()
  if (!/^\d{1,30}$/.test(cleanId)) throw new Error('无效的汽水曲目 ID')
  const data = await postCarPlatform('/media/mget/', {
    media_list: [{ id: cleanId, type: 'track' }],
    card_context: {},
  }, { username })
  const list: any[] = Array.isArray(data?.media_list) ? data.media_list : []
  const found = list.find((m) => String(m?.media_id || m?.track_entity?.base_info?.id) === cleanId) || list[0]
  const song = found?.track_entity ? normalizeQishuiTrack(found.track_entity) : null
  if (!song) throw new Error('未找到汽水曲目详情')
  return song
}

export async function fetchQishuiArtistDetailAndTracks(artistId: string, username?: string): Promise<{
  artist: { id: string; name: string; avatar?: string; desc?: string }
  tracks: DiscoverSong[]
}> {
  const cleanId = String(artistId || '').trim()
  if (!/^\d{1,30}$/.test(cleanId)) throw new Error('无效的汽水歌手 ID')
  const [detailData, tracksData] = await Promise.all([
    postCarPlatform('/artist/detail/', { artist_id: cleanId }, { username }).catch(() => ({})),
    postCarPlatform('/artist/tracks/', { artist_id: cleanId, count: 50, cursor: '0' }, { username }),
  ])
  const info = detailData?.artist_info || {}
  const rawTracks: any[] = Array.isArray(tracksData?.tracks)
    ? tracksData.tracks
    : (Array.isArray(tracksData?.media_entities) ? tracksData.media_entities : [])
  return {
    artist: {
      id: cleanId,
      name: String(info?.name || '汽水歌手'),
      avatar: resolveQishuiImage(info?.avatar_url || info?.url_avatar),
      desc: String(info?.desc || ''),
    },
    tracks: rawTracks.map(normalizeQishuiTrack).filter((t): t is DiscoverSong => t !== null),
  }
}

export async function editQishuiPlaylistTracks(
  username: string,
  playlistId: string,
  trackIds: string[],
  operation: 'add' | 'remove',
  isLiked = false
): Promise<void> {
  const cleanPl = String(playlistId || '').trim()
  const cleanIds = trackIds.map((id) => String(id || '').replace(/^qishui_/, '').trim()).filter((id) => /^\d{1,30}$/.test(id))
  if (!cleanIds.length) throw new Error('无效的曲目 ID')
  if (isLiked) {
    const media = cleanIds.map((id) => ({ id, type: 'track' }))
    if (operation === 'add') {
      await postCarPlatform('/media/collect/', { media, scene: '', collect_action: 1 }, { username, requireAccount: true })
    } else {
      await postCarPlatform('/media/cancel/collect/', { media }, { username, requireAccount: true })
    }
    return
  }
  if (!/^\d{1,30}$/.test(cleanPl)) throw new Error('无效的歌单 ID')
  await postCarPlatform(operation === 'add' ? '/playlist/append/' : '/playlist/delete/', {
    playlist_id: cleanPl,
    media: cleanIds.map((id) => ({ id, type: 'track' })),
  }, { username, requireAccount: true })
}

function normalizeForQishuiMatch(text: string): string {
  return String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[（(\[【].*?[）)\]】]/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .trim()
}

export async function matchSongsToQishui(
  songs: Array<{ id?: string; name: string; singer?: string; interval?: string }>,
  username?: string
): Promise<{
  matched: Array<{ sourceSong: { id?: string; name: string; singer?: string }; qishuiSong: DiscoverSong }>
  unmatched: Array<{ id?: string; name: string; singer?: string }>
}> {
  const input = (Array.isArray(songs) ? songs : []).filter((s) => s?.name?.trim()).slice(0, 100)
  const matched: Array<{ sourceSong: { id?: string; name: string; singer?: string }; qishuiSong: DiscoverSong }> = []
  const unmatched: Array<{ id?: string; name: string; singer?: string }> = []
  let cursor = 0

  const worker = async () => {
    while (cursor < input.length) {
      const idx = cursor++
      const item = input[idx]
      const cleanName = String(item.name).replace(/[（(\[【].*?[）)\]】]/g, ' ').trim()
      const firstSinger = String(item.singer || '').split(/[、,，/&]/)[0]?.trim() || ''
      const query = `${cleanName} ${firstSinger}`.trim()
      if (!query) {
        unmatched.push({ id: item.id, name: item.name, singer: item.singer })
        continue
      }
      try {
        const res = await searchQishui(query, { type: 'track', cursor: 0, username })
        const targetTitle = normalizeForQishuiMatch(item.name)
        const targetSinger = normalizeForQishuiMatch(firstSinger)
        let best: DiscoverSong | null = null
        let bestScore = -1
        for (const cand of res.tracks) {
          const candTitle = normalizeForQishuiMatch(cand.name)
          const candSinger = normalizeForQishuiMatch(cand.singer)
          let score = 0
          if (candTitle === targetTitle) score += 20
          else if (candTitle.includes(targetTitle) || targetTitle.includes(candTitle)) score += 10
          else continue
          if (targetSinger) {
            if (candSinger.includes(targetSinger) || targetSinger.includes(candSinger)) score += 15
          } else {
            score += 5
          }
          if (score > bestScore) {
            bestScore = score
            best = cand
          }
        }
        if (best && bestScore >= 20) {
          matched.push({
            sourceSong: { id: item.id, name: item.name, singer: item.singer },
            qishuiSong: best,
          })
        } else {
          unmatched.push({ id: item.id, name: item.name, singer: item.singer })
        }
      } catch {
        unmatched.push({ id: item.id, name: item.name, singer: item.singer })
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(4, input.length || 1) }, worker))
  return { matched, unmatched }
}

export async function resolveQishuiShare(input: string, username?: string): Promise<{
  type: 'track' | 'playlist'
  id: string
  track?: DiscoverSong
  playlist?: { info: Partial<QishuiUserPlaylistItem>; list: DiscoverSong[] }
}> {
  const raw = String(input || '').trim()
  if (!raw) throw new Error('请输入汽水分享链接或 ID')
  const urlMatch = raw.match(/https?:\/\/[^\s]+/i)
  let targetUrl = urlMatch ? urlMatch[0] : raw

  const extractIds = (text: string) => {
    const trackMatch = text.match(/(?:track_id|music_id|id)[=/](\d{10,30})/i)
    const playlistMatch = text.match(/(?:playlist_id)[=/](\d{10,30})/i)
    return {
      trackId: trackMatch?.[1] || '',
      playlistId: playlistMatch?.[1] || '',
    }
  }

  let ids = extractIds(targetUrl)
  if (!ids.trackId && !ids.playlistId && /^https?:\/\//i.test(targetUrl)) {
    try {
      const resp = await (httpFetch as any)(targetUrl, {
        method: 'GET',
        timeout: 8000,
        read_timeout: 8000,
        headers: { 'user-agent': LUNA_WEB_UA },
      }).promise
      const bodyStr = typeof resp?.body === 'string' ? resp.body : JSON.stringify(resp?.body || '')
      ids = extractIds(`${resp?.url || ''} ${bodyStr}`)
    } catch { /* fallback below */ }
  }

  if (ids.playlistId) {
    const pl = await fetchQishuiCarPlaylistDetail(ids.playlistId, { count: 50, username })
    return { type: 'playlist', id: ids.playlistId, playlist: pl }
  }
  if (ids.trackId) {
    const track = await fetchQishuiTrackDetail(ids.trackId, username)
    return { type: 'track', id: ids.trackId, track }
  }
  if (/^\d{10,30}$/.test(raw)) {
    try {
      const track = await fetchQishuiTrackDetail(raw, username)
      return { type: 'track', id: raw, track }
    } catch {
      const pl = await fetchQishuiCarPlaylistDetail(raw, { count: 50, username })
      return { type: 'playlist', id: raw, playlist: pl }
    }
  }
  throw new Error('未能从链接中识别汽水歌曲或歌单 ID')
}
