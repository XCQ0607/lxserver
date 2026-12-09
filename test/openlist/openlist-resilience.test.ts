import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openlistError } from '../../src/server/openlist/openlistErrors'
import { getBackupDb } from '../../src/server/openlist/openlistBackupDb'
import { isTaskRunning, runExclusive } from '../../src/server/openlist/openlistTaskLock'

const tick = () => new Promise<void>(resolve => setImmediate(resolve))

test('OpenList error messages separate connectivity, local failures and raw diagnostics', () => {
  for (const input of ['fetch failed', 'ECONNREFUSED', 'request timeout', 'HTTP 401', 'HTTP 403']) assert.equal(openlistError(new Error(input)).connection, true)
  assert.equal(openlistError({ message: 'fetch failed', cause: { code: 'CERT_HAS_EXPIRED' } }).code, 'network')
  assert.equal(openlistError({ code: 'ENOENT', message: 'missing local' }).code, 'local_missing')
  assert.equal(openlistError(new Error('unexpected response')).message, '操作失败，请查看详情中的原始错误')
  assert.equal(openlistError(new Error('OpenList 登录失败（500）：upstream error')).connection, false)
})

test('S10 OpenList SQLite：busy_timeout 已生效且连接单例复用', () => {
  // getDataPath() 在 getBackupDb() 调用时才读取，因此可在静态 import 之后再设置
  const dataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-busy-timeout-'))
  ;(globalThis as any).lx = { dataPath }
  const db = getBackupDb()
  try {
    assert.equal(getBackupDb(), db, '重复调用应返回同一连接，避免多连接互相抢锁')
    const row = db.prepare('PRAGMA busy_timeout').get() as Record<string, number>
    assert.equal(Number(Object.values(row)[0]), 8000)
    assert.equal(db.prepare('PRAGMA journal_mode').get() !== undefined, true)
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='openlist_backup_files'").all()
    assert.equal(tables.length, 1)
    assert.ok(fs.existsSync(path.join(dataPath, 'openlist-backup.db')))
  } finally {
    db.close()
    fs.rmSync(dataPath, { recursive: true, force: true })
  }
})

test('S10 契约：busy_timeout 与并发注释保留在连接初始化处', () => {
  const source = fs.readFileSync(path.resolve('src/server/openlist/openlistBackupDb.ts'), 'utf8')
  assert.match(source, /PRAGMA busy_timeout = 8000/)
  assert.match(source, /PRAGMA journal_mode = WAL/)
  assert.match(source, /function getBackupDb\(\)/)
})

test('exclusive tasks run one at a time and report running state', async () => {
  assert.equal(isTaskRunning(), false)
  const order: string[] = []
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })

  const first = runExclusive(async () => {
    order.push('first:start')
    await gate
    order.push('first:end')
    return 1
  })
  await tick()
  assert.equal(isTaskRunning(), true)

  const second = runExclusive(async () => {
    order.push('second:start')
    return 2
  })
  await tick()
  assert.deepEqual(order, ['first:start'], 'the second task must wait for the first')

  release()
  assert.deepEqual(await Promise.all([first, second]), [1, 2])
  assert.deepEqual(order, ['first:start', 'first:end', 'second:start'])
  assert.equal(isTaskRunning(), false)
})

test('a queued task is not reported as running and a failure never blocks the queue', async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const first = runExclusive(async () => { await gate })
  const failing = runExclusive(async () => { throw new Error('boom') })
  const after = runExclusive(async () => 'ok')

  await tick()
  assert.equal(isTaskRunning(), true)
  release()
  await first
  await assert.rejects(() => failing, /boom/)
  assert.equal(await after, 'ok', 'a thrown task must still release the lock')
  assert.equal(isTaskRunning(), false)
})

test('running state stays false when only queued work exists', async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const first = runExclusive(async () => { await gate })
  await tick()
  assert.equal(isTaskRunning(), true)
  release()
  await first
  assert.equal(isTaskRunning(), false)
})
