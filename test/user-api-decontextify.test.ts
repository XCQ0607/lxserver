import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  decontextify,
  initUserApis,
  getLoadedApis,
  reloadSingleUserApi,
  unloadSingleUserApi,
  closeSourceWatcher,
} from '../src/server/sources/userApi'

test('decontextify preserves primitives, Buffer, Uint8Array, arrays, plain objects, and Error', () => {
  assert.equal(decontextify(null), null)
  assert.equal(decontextify(undefined), undefined)
  assert.equal(decontextify(42), 42)
  assert.equal(decontextify('hello'), 'hello')
  assert.equal(decontextify(true), true)

  const origBuf = Buffer.from([1, 2, 3, 4])
  const outBuf = decontextify(origBuf)
  assert.ok(Buffer.isBuffer(outBuf))
  assert.notEqual(outBuf, origBuf)
  assert.deepEqual(outBuf, origBuf)

  const origUint8 = new Uint8Array([9, 8, 7])
  const outUint8 = decontextify(origUint8)
  assert.ok(Buffer.isBuffer(outUint8))
  assert.deepEqual(Array.from(outUint8), [9, 8, 7])

  const origErr = new Error('boom')
  const outErr = decontextify(origErr)
  assert.ok(outErr instanceof Error)
  assert.notEqual(outErr, origErr)
  assert.equal(outErr.message, 'boom')
  assert.equal(outErr.stack, origErr.stack)

  const nested = { a: 1, b: [2, { c: 'ok', d: null }], e: undefined }
  const outNested = decontextify(nested)
  assert.notEqual(outNested, nested)
  assert.deepEqual(outNested, nested)
})

test('decontextify handles self-referencing, mutually referencing, array cycles, and branching cyclic graphs in milliseconds', () => {
  // 1. Self-referencing object
  const selfObj: any = { name: 'root' }
  selfObj.self = selfObj
  const outSelf = decontextify(selfObj)
  assert.equal(outSelf.name, 'root')
  assert.equal(outSelf.self, outSelf)
  assert.notEqual(outSelf, selfObj)

  // 2. Mutually referencing objects
  const a: any = { id: 'a' }
  const b: any = { id: 'b', a }
  a.b = b
  const outA = decontextify(a)
  assert.equal(outA.id, 'a')
  assert.equal(outA.b.id, 'b')
  assert.equal(outA.b.a, outA)

  // 3. Self-referencing array
  const arr: any[] = [1]
  arr.push(arr)
  const outArr = decontextify(arr)
  assert.equal(outArr[0], 1)
  assert.equal(outArr[1], outArr)

  // 4. High-branching cyclic graph (would cause exponential CPU/memory blowup without seen WeakMap)
  const nodes: any[] = Array.from({ length: 12 }, (_, i) => ({ id: i }))
  for (let i = 0; i < nodes.length; i++) {
    nodes[i].next1 = nodes[(i + 1) % nodes.length]
    nodes[i].next2 = nodes[(i + 2) % nodes.length]
    nodes[i].next3 = nodes[(i + 3) % nodes.length]
    nodes[i].prev = nodes[(i + nodes.length - 1) % nodes.length]
    nodes[i].list = [nodes[i], nodes[(i + 1) % nodes.length]]
  }

  const start = performance.now()
  const outGraph = decontextify(nodes[0])
  const elapsedMs = performance.now() - start

  assert.equal(outGraph.id, 0)
  assert.equal(outGraph.next1.id, 1)
  assert.equal(outGraph.next1.prev, outGraph)
  assert.equal(outGraph.list[0], outGraph)
  assert.ok(elapsedMs < 200, `Expected cyclic graph decontextify to finish in <200ms, took ${elapsedMs.toFixed(2)}ms`)
})

test('decontextify enforces maxDepth limit on deeply nested acyclic objects', () => {
  let deep: any = { leaf: true }
  for (let i = 0; i < 60; i++) {
    deep = { child: deep }
  }
  const out = decontextify(deep)
  let cursor = out
  let depth = 0
  while (cursor && typeof cursor === 'object' && 'child' in cursor) {
    cursor = cursor.child
    depth++
  }
  assert.equal(depth, 32)
  assert.equal(cursor, undefined)
})

function makeMinimalSourceScript(name: string): string {
  return [
    '/*!',
    ` * @name ${name}`,
    ' * @version 1.0.0',
    ' */',
    'lx.send("inited", { sources: { kw: { type: "music", actions: ["musicUrl"], qualitys: ["128k"] } } })',
  ].join('\n')
}

test('disabled open sources are skipped unless enabled by a user states.json, and load/unload on demand', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-open-source-skip-'))
  const previousDataPath = process.env.DATA_PATH
  const previousLx = (global as any).lx
  process.env.DATA_PATH = root
  ;(global as any).lx = { ...(previousLx || {}), config: { ...(previousLx?.config || {}) } }

  const sourceRoot = path.join(root, 'users', 'source')
  const openDir = path.join(sourceRoot, '_open')
  const aliceDir = path.join(sourceRoot, 'alice')
  const bobDir = path.join(sourceRoot, 'bob')

  fs.mkdirSync(openDir, { recursive: true })
  fs.mkdirSync(aliceDir, { recursive: true })
  fs.mkdirSync(bobDir, { recursive: true })

  fs.writeFileSync(path.join(openDir, 'enabled_open.js'), makeMinimalSourceScript('Enabled Open'))
  fs.writeFileSync(path.join(openDir, 'disabled_unused.js'), makeMinimalSourceScript('Disabled Unused'))
  fs.writeFileSync(path.join(openDir, 'disabled_user_enabled.js'), makeMinimalSourceScript('Disabled User Enabled'))

  fs.writeFileSync(
    path.join(openDir, 'sources.json'),
    JSON.stringify([
      { id: 'enabled_open.js', name: 'Enabled Open', enabled: true, supportedSources: ['kw'] },
      { id: 'disabled_unused.js', name: 'Disabled Unused', enabled: false, supportedSources: ['kw'] },
      { id: 'disabled_user_enabled.js', name: 'Disabled User Enabled', enabled: false, supportedSources: ['kw'] },
    ], null, 2)
  )

  // alice explicitly enables disabled_user_enabled.js
  fs.writeFileSync(
    path.join(aliceDir, 'states.json'),
    JSON.stringify({
      'disabled_user_enabled.js': { enabled: true },
    }, null, 2)
  )

  // bob explicitly keeps disabled_unused.js disabled
  fs.writeFileSync(
    path.join(bobDir, 'states.json'),
    JSON.stringify({
      'disabled_unused.js': { enabled: false },
    }, null, 2)
  )

  try {
    await initUserApis()

    const loadedIds = new Set(getLoadedApis().filter(a => a.owner === 'open').map(a => a.id))
    assert.equal(loadedIds.has('enabled_open.js'), true, 'enabled open source should load')
    assert.equal(loadedIds.has('disabled_user_enabled.js'), true, 'disabled open source enabled by alice should load')
    assert.equal(loadedIds.has('disabled_unused.js'), false, 'disabled open source enabled by no user should be skipped')

    // Now bob enables disabled_unused.js in states.json and reloadSingleUserApi is triggered
    fs.writeFileSync(
      path.join(bobDir, 'states.json'),
      JSON.stringify({
        'disabled_unused.js': { enabled: true },
      }, null, 2)
    )
    await reloadSingleUserApi('open', 'disabled_unused.js')
    const afterEnableIds = new Set(getLoadedApis().filter(a => a.owner === 'open').map(a => a.id))
    assert.equal(afterEnableIds.has('disabled_unused.js'), true, 'disabled open source should load on demand when enabled by a user')

    // Now bob disables disabled_unused.js again; with no user enabling it, reloadSingleUserApi should unload it
    fs.writeFileSync(
      path.join(bobDir, 'states.json'),
      JSON.stringify({
        'disabled_unused.js': { enabled: false },
      }, null, 2)
    )
    await reloadSingleUserApi('open', 'disabled_unused.js')
    const afterDisableIds = new Set(getLoadedApis().filter(a => a.owner === 'open').map(a => a.id))
    assert.equal(afterDisableIds.has('disabled_unused.js'), false, 'disabled open source should unload when no user enables it')
  } finally {
    closeSourceWatcher()
    unloadSingleUserApi('open', 'enabled_open.js')
    unloadSingleUserApi('open', 'disabled_unused.js')
    unloadSingleUserApi('open', 'disabled_user_enabled.js')
    if (previousDataPath === undefined) delete process.env.DATA_PATH
    else process.env.DATA_PATH = previousDataPath
    if (previousLx === undefined) delete (global as any).lx
    else (global as any).lx = previousLx
    fs.rmSync(root, { recursive: true, force: true })
  }
})
