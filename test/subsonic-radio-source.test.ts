import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { transformSync } from 'esbuild'

/**
 * 从 subsonic.ts 抽出 handleGetInternetRadioStations 里「电台来源选择」的那段逻辑，
 * 隔离依赖后放进 vm 执行，验证 subsonic.radioSource 三种取值及非法值回退。
 */
const source = fs.readFileSync(path.resolve('src/server/integrations/subsonic.ts'), 'utf8')
const anchor = "            // 电台来源可配置：shared(默认)=仅服务器共享电台 / user=仅当前用户自建 / both=两者都返回"
const start = source.indexOf(anchor)
assert.ok(start > 0, '无法在 subsonic.ts 中定位电台来源选择逻辑')
const end = source.indexOf('            const radioReq', start)
assert.ok(end > start, '无法定位电台来源选择逻辑的结束位置')
const snippet = source.slice(start, end)

const harness = `
function selectRadioSource(config) {
  global.lx.config = config
  const username = 'alice'
${snippet}
  return {
    shared: sharedStations.map(s => s.id),
    user: userStations.map(s => s.id),
  }
}
globalThis.selectRadioSource = selectRadioSource
`

const shared = [{ id: 'radio_off_1' }, { id: 'radio_off_2' }]
const user = [{ id: 'radio_usr_alice' }]
const context = vm.createContext({
  global: { lx: { config: {} } },
  listOfficialRadioStations: () => shared.map((s) => ({ ...s })),
  listRadioStations: (_u: string) => user.map((s) => ({ ...s })),
})
const js = transformSync(harness, { loader: 'ts', format: 'cjs' }).code
vm.runInContext(js, context)
const run = (radioSource: any) => {
  const result = context.selectRadioSource(
    radioSource === undefined ? {} : { 'subsonic.radioSource': radioSource },
  )
  // vm 上下文里的数组原型与宿主页不同，JSON 归一化后再做严格比较
  return JSON.parse(JSON.stringify(result)) as { shared: string[]; user: string[] }
}

test('radioSource=shared(默认)：仅返回服务器共享电台', () => {
  assert.deepEqual(run('shared').shared, ['radio_off_1', 'radio_off_2'])
  assert.deepEqual(run('shared').user, [])
})

test('radioSource 缺省时回退到 shared', () => {
  assert.deepEqual(run(undefined).shared, ['radio_off_1', 'radio_off_2'])
  assert.deepEqual(run(undefined).user, [])
})

test('radioSource=user：仅返回当前用户自建电台', () => {
  assert.deepEqual(run('user').shared, [])
  assert.deepEqual(run('user').user, ['radio_usr_alice'])
})

test('radioSource=both：共享与自建都返回', () => {
  assert.deepEqual(run('both').shared, ['radio_off_1', 'radio_off_2'])
  assert.deepEqual(run('both').user, ['radio_usr_alice'])
})

test('非法 radioSource 回退到 shared', () => {
  assert.deepEqual(run('garbage').shared, ['radio_off_1', 'radio_off_2'])
  assert.deepEqual(run('garbage').user, [])
  assert.deepEqual(run('').shared, ['radio_off_1', 'radio_off_2'])
})

test('大小写与空格容错：SHARED / " both " 正常识别', () => {
  assert.deepEqual(run('SHARED').shared, ['radio_off_1', 'radio_off_2'])
  assert.deepEqual(run(' both ').user, ['radio_usr_alice'])
})
