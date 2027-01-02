import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadOfficialRadios, saveOfficialRadios, resetOfficialRadiosCache } from '../src/server/music/officialRadios'

function withTempDataPath<T>(fn: (dir: string) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-official-radios-'))
  const prev = (global as any).lx
  ;(global as any).lx = { ...(prev || {}), dataPath: dir }
  resetOfficialRadiosCache()
  try {
    return fn(dir)
  } finally {
    ;(global as any).lx = prev
    resetOfficialRadiosCache()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('加载器过滤非 http(s) 流地址并规范化可选字段为字符串', () => {
  withTempDataPath((dir) => {
    const file = path.join(dir, 'official-radios.json')
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      stations: [
        { id: 'a', name: 'A', streamUrl: 'https://example.com/a.m3u8', group: 123 },
        { id: 'b', name: 'B', streamUrl: '/relative/path', group: '地方' },
        { id: 'c', name: 'C', streamUrl: 'http://example.com/c.mp3', group: null, coverArt: 456 },
      ],
    }), 'utf-8')

    const store = loadOfficialRadios()
    assert.equal(store.stations.length, 2, '相对地址应被过滤')
    assert.equal(store.stations[0].group, '', '数字 group 应规范化为空字符串')
    assert.equal(store.stations[1].group, '')
    assert.equal(store.stations[1].coverArt, '', '数字 coverArt 应规范化为空字符串')
  })
})

test('保存后文件为原子写：不残留 .tmp 且内容可重新加载', () => {
  withTempDataPath((dir) => {
    saveOfficialRadios({ version: 1, stations: [{ id: 'x', name: 'X', streamUrl: 'https://example.com/x.m3u8' }] })
    const file = path.join(dir, 'official-radios.json')
    assert.ok(fs.existsSync(file), '目标文件应存在')
    assert.ok(!fs.existsSync(`${file}.tmp`), '临时文件应已被 rename 消费')
    resetOfficialRadiosCache()
    assert.equal(loadOfficialRadios().stations.length, 1)
  })
})
