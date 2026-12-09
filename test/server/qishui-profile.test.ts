import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPublicKey, verify } from 'node:crypto'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-qishui-test-'))
const dataPath = path.join(tmpRoot, 'data')
const userPath = path.join(tmpRoot, 'users')
fs.mkdirSync(dataPath, { recursive: true })
fs.mkdirSync(userPath, { recursive: true })
fs.writeFileSync(path.join(dataPath, 'serverInfo.json'), JSON.stringify({ serverId: 'test', version: 2 }))
;(globalThis as any).lx = {
  dataPath,
  userPath,
  config: { users: [{ name: 'testuser' }], maxSnapshotNum: 5, 'list.addMusicLocationType': 'top' },
}

test('createQishuiGuard & qishuiGuardHeaders generate valid P-256 guard credentials and verifiable signatures', async () => {
  const { createQishuiGuard, readQishuiGuard, qishuiGuardHeaders } = await import('../../src/server/discover/qishuiClient')
  const guard = createQishuiGuard()
  assert.ok(guard.guardKey.includes('BEGIN PRIVATE KEY'))
  const csrText = Buffer.from(guard.csr, 'base64').toString('utf8')
  assert.ok(csrText.includes('BEGIN CERTIFICATE REQUEST'))

  const mockServerRaw = Buffer.from(JSON.stringify({
    ticket: 'mock-ticket-123',
    ts_sign: 'mock-ts-sign-456',
    client_cert: '-----BEGIN CERTIFICATE-----\nMOCK\n-----END CERTIFICATE-----\n',
  })).toString('base64')

  const parsed = readQishuiGuard(mockServerRaw)
  assert.equal(parsed.ticket, 'mock-ticket-123')
  assert.equal(parsed.guardTsSign, 'mock-ts-sign-456')
  assert.equal(
    Buffer.from(parsed.guardCert, 'base64').toString('utf8'),
    '-----BEGIN CERTIFICATE-----\nMOCK\n-----END CERTIFICATE-----\n'
  )

  const headers = qishuiGuardHeaders({
    ticket: parsed.ticket,
    guardKey: guard.guardKey,
    guardCert: parsed.guardCert,
    guardTsSign: parsed.guardTsSign,
  }, '/feed/song-tab/')

  assert.equal(headers['access-token'], 'mock-ticket-123')
  assert.equal(headers['bd-ticket-guard-version'], '1')
  assert.equal(headers['bd-ticket-guard-client-cert'], parsed.guardCert)

  const clientData = JSON.parse(Buffer.from(headers['bd-ticket-guard-client-data'], 'base64').toString('utf8'))
  assert.equal(clientData.ts_sign, 'mock-ts-sign-456')
  assert.equal(clientData.req_content, 'ticket,path,timestamp')
  const signedPayload = `ticket=mock-ticket-123&path=/api/luna/v1/platform/feed/song-tab/&timestamp=${clientData.timestamp}`
  const pubKey = createPublicKey(guard.guardKey)
  assert.equal(verify('sha256', Buffer.from(signedPayload), pubKey, Buffer.from(clientData.req_sign, 'base64')), true)
})

test('sanitizeQishuiProfile & data.json persistence work as expected', async () => {
  const { sanitizeQishuiProfile } = await import('../../src/server/discover/qishuiClient')
  const { getQishuiProfile, saveQishuiProfile } = await import('../../src/server/task/syncDownloadTask')

  const fullProfile = {
    enabled: true,
    mode: 'account' as const,
    reportPreference: true,
    deviceId: '1234567890123456789',
    credential: {
      deviceId: '1234567890123456789',
      accessCode: 'secret-access-code',
      openId: 'secret-open-id',
      userId: 'u1001',
      ticket: 'secret-ticket',
      guardKey: 'secret-private-key',
      guardCert: 'secret-cert',
      guardTsSign: 'secret-ts-sign',
      expiresAt: 1999999999000,
      user: {
        id: 'u1001',
        nickname: '汽水测试',
        avatar: 'https://example.com/a.jpg',
        isVip: true,
      },
    },
  }

  saveQishuiProfile('testuser', fullProfile)
  const loaded = getQishuiProfile('testuser')
  assert.equal(loaded.enabled, true)
  assert.equal(loaded.mode, 'account')
  assert.equal(loaded.deviceId, '1234567890123456789')
  assert.equal(loaded.credential?.user.nickname, '汽水测试')

  const safeEnabled = sanitizeQishuiProfile(loaded)
  assert.equal(safeEnabled.enabled, true)
  assert.equal(safeEnabled.mode, 'account')
  assert.equal(safeEnabled.reportPreference, true)
  assert.equal(safeEnabled.deviceId, '1234567890123456789')
  assert.deepEqual(safeEnabled.account, {
    id: 'u1001',
    nickname: '汽水测试',
    avatar: 'https://example.com/a.jpg',
    isVip: true,
    expiresAt: 1999999999000,
  })
  const serialized = JSON.stringify(safeEnabled)
  assert.ok(!serialized.includes('secret-ticket'))
  assert.ok(!serialized.includes('secret-private-key'))
  assert.ok(!serialized.includes('secret-access-code'))

  // Turning off profile clears persisted deviceId and credential in data.json
  saveQishuiProfile('testuser', { enabled: false, mode: 'anonymous', reportPreference: false })
  const disabled = getQishuiProfile('testuser')
  assert.equal(disabled.enabled, false)
  assert.equal(disabled.deviceId, undefined)
  assert.equal(disabled.credential, undefined)

  const safeDisabled = sanitizeQishuiProfile(disabled)
  assert.equal(safeDisabled.enabled, false)
  assert.equal(safeDisabled.mode, 'anonymous')
  assert.equal(safeDisabled.reportPreference, false)
  assert.equal(safeDisabled.deviceId, undefined)
  assert.equal(safeDisabled.account, undefined)

  fs.rmSync(tmpRoot, { recursive: true, force: true })
})
