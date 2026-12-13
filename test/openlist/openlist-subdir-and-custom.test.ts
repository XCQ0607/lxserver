import test from 'node:test'
import assert from 'node:assert/strict'
import { OpenListClient, OpenListNotFoundError } from '../../src/server/openlist/openlistClient'
import { parseCloudFilename } from '../../src/server/openlist/openlistFilenameParser'

function jsonResponse(body: any, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

test('OpenListClient.ensureDir 按逐级顺序发 /api/fs/mkdir，已存在视为成功并缓存去重', async () => {
  const originalFetch = globalThis.fetch
  const calls: string[] = []
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input)
    assert.ok(url.endsWith('/api/fs/mkdir'), `unexpected url: ${url}`)
    assert.equal(init?.method, 'POST')
    const body = JSON.parse(String(init?.body || '{}'))
    calls.push(body.path)
    if (body.path === '/lx_music') {
      return jsonResponse({ code: 500, message: 'folder already exists' })
    }
    if (body.path === '/lx_music/u') {
      return jsonResponse({ code: 405, message: 'Method Not Allowed' }, 405)
    }
    return jsonResponse({ code: 200, message: 'success' })
  }) as typeof fetch

  try {
    const client = new OpenListClient({
      endpoint: 'http://openlist.local',
      username: 'admin',
      password: 'secret',
      token: 'tok-test',
      root: '/lx_music',
    })

    await client.ensureDir('/lx_music/u/music/周杰伦/叶惠美')
    assert.deepEqual(calls, [
      '/lx_music',
      '/lx_music/u',
      '/lx_music/u/music',
      '/lx_music/u/music/周杰伦',
      '/lx_music/u/music/周杰伦/叶惠美',
    ])

    // 同一路径再次调用应完全命中 ensuredDirs 缓存，不再发请求
    await client.ensureDir('/lx_music/u/music/周杰伦/叶惠美')
    assert.equal(calls.length, 5)

    // 同父级下的新子目录只应创建最末一级
    await client.ensureDir('/lx_music/u/music/周杰伦/范特西')
    assert.deepEqual(calls.slice(5), ['/lx_music/u/music/周杰伦/范特西'])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('OpenListClient.ensureDir 并发去重且失败不写入 ensuredDirs（可重试）', async () => {
  const originalFetch = globalThis.fetch
  const calls: string[] = []
  let failOnce = true
  globalThis.fetch = (async (_input: any, init?: any) => {
    const body = JSON.parse(String(init?.body || '{}'))
    calls.push(body.path)
    await new Promise(r => setTimeout(r, 15))
    if (body.path === '/lx_music/u/music/周杰伦' && failOnce) {
      failOnce = false
      return jsonResponse({ code: 500, message: 'temporary backend error' }, 500)
    }
    return jsonResponse({ code: 200, message: 'success' })
  }) as typeof fetch

  try {
    const client = new OpenListClient({
      endpoint: 'http://openlist.local',
      username: 'admin',
      password: 'secret',
      token: 'tok-test',
      root: '/lx_music',
    })

    // 第一次在 周杰伦 层失败：前面的父层成功并缓存，周杰伦及叶惠美不得写入缓存
    await assert.rejects(
      () => client.ensureDir('/lx_music/u/music/周杰伦/叶惠美'),
      /OpenList 创建目录失败/,
    )
    assert.deepEqual(calls, [
      '/lx_music',
      '/lx_music/u',
      '/lx_music/u/music',
      '/lx_music/u/music/周杰伦',
    ])

    // 并发重试两个同父级子目录：失败层应被重试且只发一次，两个叶目录各自创建一次
    calls.length = 0
    await Promise.all([
      client.ensureDir('/lx_music/u/music/周杰伦/叶惠美'),
      client.ensureDir('/lx_music/u/music/周杰伦/七里香'),
    ])
    assert.equal(calls.filter(p => p === '/lx_music/u/music/周杰伦').length, 1)
    assert.ok(calls.includes('/lx_music/u/music/周杰伦/叶惠美'))
    assert.ok(calls.includes('/lx_music/u/music/周杰伦/七里香'))
    assert.equal(calls.length, 3)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('OpenListClient.move 发送正确的 /api/fs/move 请求体并处理错误', async () => {
  const originalFetch = globalThis.fetch
  const captured: Array<{ url: string; method: string; body: any }> = []
  let mode: 'ok' | '404' | '500' = 'ok'

  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input)
    const body = JSON.parse(String(init?.body || '{}'))
    captured.push({ url, method: init?.method || '', body })
    if (mode === '404') return jsonResponse({ code: 404, message: 'object not found' }, 404)
    if (mode === '500') return jsonResponse({ code: 500, message: 'target already exists' }, 500)
    return jsonResponse({ code: 200, message: 'success' })
  }) as typeof fetch

  try {
    const client = new OpenListClient({
      endpoint: 'http://openlist.local',
      username: 'admin',
      password: 'secret',
      token: 'tok-test',
      root: '/lx_music',
    })

    await client.move('/lx_music/u/music', '/lx_music/u/music/周杰伦/叶惠美', ['晴天.flac'])
    assert.equal(captured.length, 1)
    assert.equal(captured[0].url, 'http://openlist.local/api/fs/move')
    assert.equal(captured[0].method, 'POST')
    assert.deepEqual(captured[0].body, {
      src_dir: '/lx_music/u/music',
      dst_dir: '/lx_music/u/music/周杰伦/叶惠美',
      names: ['晴天.flac'],
    })

    // 空列表直接跳过
    await client.move('/lx_music/u/music', '/lx_music/u/music/周杰伦', [])
    assert.equal(captured.length, 1)

    mode = '404'
    await assert.rejects(
      () => client.move('/lx_music/u/music', '/lx_music/u/music/周杰伦', ['missing.flac']),
      OpenListNotFoundError,
    )

    mode = '500'
    await assert.rejects(
      () => client.move('/lx_music/u/music', '/lx_music/u/music/周杰伦', ['dup.flac']),
      /OpenList 移动失败/,
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('parseCloudFilename 在 custom 模式下绝不把自定义文件名误判为 exact / simple / name_singer', () => {
  // 1. 显式传入 custom：形如 `{album} - {name}` 返回 none
  const r1 = parseCloudFilename('专辑 - 歌名.flac', 'custom')
  assert.equal(r1.confidence, 'none')
  assert.equal(r1.matchesConfiguredPattern, false)
  assert.equal(r1.pattern, null)
  assert.equal(r1.idResolvable, false)
  assert.equal(r1.name, undefined)
  assert.equal(r1.singer, undefined)

  // 2. 显式传入 custom：即使形似 4 段 SIMPLE 也不应误判为 exact
  const r2 = parseCloudFilename('17岁 - 刘德华 - 128k - 如果有一天.mp3', 'custom')
  assert.equal(r2.confidence, 'none')
  assert.equal(r2.matchesConfiguredPattern, false)
  assert.equal(r2.pattern, null)

  // 3. 全局配置为 custom 且不传第二参数时，同样返回 none
  const prevLx = (globalThis as any).lx
  ;(globalThis as any).lx = { config: { 'cache.namingPattern': 'custom' } }
  try {
    const r3 = parseCloudFilename('叶惠美 - 晴天.flac')
    assert.equal(r3.confidence, 'none')
    assert.equal(r3.matchesConfiguredPattern, false)
    assert.equal(r3.pattern, null)
  } finally {
    ;(globalThis as any).lx = prevLx
  }

  // 4. custom 模式下明确匹配 STANDARD 5 段时，以 fallback 返回并还原 songId
  const r4 = parseCloudFilename('传奇_-_王菲_-_tx_-_tx_001abc_-_flac.flac', 'custom')
  assert.equal(r4.pattern, 'standard')
  assert.equal(r4.matchesConfiguredPattern, false)
  assert.equal(r4.confidence, 'fallback')
  assert.equal(r4.source, 'tx')
  assert.equal(r4.songId, 'tx_001abc')
  assert.equal(r4.idResolvable, true)

  // 5. custom 模式下带 (id) 冲突后缀时，以 fallback 仅还原 songId，不猜测 name/singer
  const r5 = parseCloudFilename('叶惠美 - 晴天 (tx_001abc).flac', 'custom')
  assert.equal(r5.matchesConfiguredPattern, false)
  assert.equal(r5.confidence, 'fallback')
  assert.equal(r5.songId, 'tx_001abc')
  assert.equal(r5.idResolvable, true)
  assert.equal(r5.name, undefined)
  assert.equal(r5.singer, undefined)
})
