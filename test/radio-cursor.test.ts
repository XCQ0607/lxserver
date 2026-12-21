import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pickSequentialIndex, commitServed, commitSkipped, resetCursorCache } from '../src/server/music/radioCursor'

const songs = ['a1', 'a2', 'a3', 'a4']
const base = { username: 'm', stationId: 'radio_pl_kg_id_1', deviceId: 'musiver|1.2.3.4', songKeys: songs }

function withTempUserPath<T>(fn: () => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-radio-cursor-'))
  const prev = (global as any).lx
  ;(global as any).lx = { ...(prev || {}), userPath: dir }
  resetCursorCache()
  try {
    return fn()
  } finally {
    ;(global as any).lx = prev
    resetCursorCache()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('同一台按歌单顺序下发，播完回绕到第一首', () => {
  withTempUserPath(() => {
    const picked: number[] = []
    let now = 1_000_000
    for (let i = 0; i < 6; i++) {
      const r = pickSequentialIndex({ ...base, now })
      picked.push(r.index)
      commitServed({ ...base, index: r.index, total: songs.length, songmid: songs[r.index], now })
      now += 60_000 // 一首 1 分钟，远超重试窗口
    }
    assert.deepEqual(picked, [0, 1, 2, 3, 0, 1])
  })
})

test('2.5 秒内的重复请求视为重试：重发同一首且不推进游标', () => {
  withTempUserPath(() => {
    const t0 = 2_000_000
    const first = pickSequentialIndex({ ...base, now: t0 })
    commitServed({ ...base, index: first.index, total: songs.length, songmid: songs[first.index], now: t0 })
    assert.equal(first.index, 0)

    // 300ms 后客户端/代理重发同一请求
    const retry = pickSequentialIndex({ ...base, now: t0 + 300 })
    assert.equal(retry.retry, true)
    assert.equal(retry.index, 0)
    commitServed({ ...base, index: retry.index, total: songs.length, songmid: songs[retry.index], now: t0 + 300 })

    // 重试不应把歌单吃掉一首：下一首仍然是第 1 支
    const next = pickSequentialIndex({ ...base, now: t0 + 300 + 2501 })
    assert.equal(next.retry, false)
    assert.equal(next.index, 1)
  })
})

test('不同设备各自独立、互不抢游标', () => {
  withTempUserPath(() => {
    const t0 = 3_000_000
    const phone = pickSequentialIndex({ ...base, now: t0 })
    commitServed({ ...base, index: phone.index, total: songs.length, songmid: songs[phone.index], now: t0 })

    const desktop = pickSequentialIndex({ ...base, deviceId: 'feishin|5.6.7.8', now: t0 + 60_000 })
    assert.equal(desktop.index, 0)
  })
})

test('歌单变短时游标自动回绕，不会越界', () => {
  withTempUserPath(() => {
    const t0 = 4_000_000
    for (let i = 0; i < 3; i++) {
      const r = pickSequentialIndex({ ...base, now: t0 + i * 60_000 })
      commitServed({ ...base, index: r.index, total: songs.length, songmid: songs[r.index], now: t0 + i * 60_000 })
    }
    const shorter = pickSequentialIndex({ ...base, songKeys: ['a1', 'a2'], now: t0 + 10 * 60_000 })
    assert.ok(shorter.index >= 0 && shorter.index < 2)
  })
})

test('游标落盘后可恢复（等待防抖写入）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-radio-cursor-'))
  const prev = (global as any).lx
  ;(global as any).lx = { ...(prev || {}), userPath: dir }
  resetCursorCache()
  try {
    const t0 = 5_000_000
    const r = pickSequentialIndex({ ...base, now: t0 })
    commitServed({ ...base, index: r.index, total: songs.length, songmid: songs[r.index], now: t0 })
    await new Promise((resolve) => setTimeout(resolve, 1300))

    const file = path.join(dir, 'm', 'radioCursor.json')
    assert.ok(fs.existsSync(file), '游标文件应已落盘')
    resetCursorCache() // 模拟进程重启
    const next = pickSequentialIndex({ ...base, now: t0 + 60_000 })
    assert.equal(next.index, 1)
  } finally {
    ;(global as any).lx = prev
    resetCursorCache()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('连续多首失败后推进游标越过坏歌，下次不再卡在同一批曲目', () => {
  withTempUserPath(() => {
    const t0 = 6_000_000
    const picked = pickSequentialIndex({ ...base, now: t0 })
    assert.equal(picked.index, 0)
    // 起点 0 开始的 3 首都解析失败，推进游标到第 3 首
    commitSkipped({ ...base, index: picked.index, skipped: 3, total: songs.length, expectedSeq: picked.seq, now: t0 })
    const next = pickSequentialIndex({ ...base, now: t0 + 60_000 })
    assert.equal(next.retry, false)
    assert.equal(next.index, 3)
  })
})

test('过期请求的提交不能回退已被推进的游标', () => {
  withTempUserPath(() => {
    const t0 = 7_000_000
    // 第 0 首：新请求成功提交，游标推进到 1
    const first = pickSequentialIndex({ ...base, now: t0 })
    commitServed({ ...base, index: first.index, total: songs.length, songmid: songs[first.index], expectedSeq: first.seq, now: t0 })

    // 第 1 首：新请求成功提交，游标推进到 2
    const second = pickSequentialIndex({ ...base, now: t0 + 60_000 })
    assert.equal(second.index, 1)
    commitServed({ ...base, index: second.index, total: songs.length, songmid: songs[second.index], expectedSeq: second.seq, now: t0 + 60_000 })

    // 一个慢请求拿着旧 seq=0 回来提交第 0 首；若没有版本校验会把游标回退到 1
    commitServed({ ...base, index: 0, total: songs.length, songmid: songs[0], expectedSeq: 0, now: t0 + 60_100 })
    const next = pickSequentialIndex({ ...base, now: t0 + 120_000 })
    assert.equal(next.index, 2, '游标不应被过期请求回退到第 1 首')
  })
})

test('未传 expectedSeq 时保持向后兼容（旧调用方仍能提交）', () => {
  withTempUserPath(() => {
    const t0 = 8_000_000
    const r = pickSequentialIndex({ ...base, now: t0 })
    commitServed({ ...base, index: r.index, total: songs.length, songmid: songs[r.index], now: t0 })
    const next = pickSequentialIndex({ ...base, now: t0 + 60_000 })
    assert.equal(next.index, 1)
  })
})
