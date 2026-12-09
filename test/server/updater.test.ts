import test from 'node:test'
import assert from 'node:assert/strict'
import { compareVersions, detectDeployEnvironment, getUpdateState } from '../../src/server/updater/index'

test('compareVersions compares semver strings accurately', () => {
  assert.equal(compareVersions('v2.2.0', 'v2.2.1'), -1)
  assert.equal(compareVersions('2.2.0', 'v2.2.0'), 0)
  assert.equal(compareVersions('v2.3.0', 'v2.2.9'), 1)
  assert.equal(compareVersions('v2.2.0', 'v2.2.0-beta.1'), 0)
})

test('detectDeployEnvironment returns valid mode and platform info', () => {
  const prevDocker = process.env.LX_DOCKER
  try {
    process.env.LX_DOCKER = '1'
    const dockerEnv = detectDeployEnvironment()
    assert.equal(dockerEnv.mode, 'docker')
    assert.equal(dockerEnv.canAutoUpdate, false)
    assert.equal(dockerEnv.canDownloadPackage, false)

    delete process.env.LX_DOCKER
    const env = detectDeployEnvironment()
    assert.ok(['docker', 'electron', 'git', 'server_zip'].includes(env.mode))
    assert.equal(env.platform, process.platform)
    assert.equal(env.arch, process.arch)
  } finally {
    if (prevDocker !== undefined) process.env.LX_DOCKER = prevDocker
    else delete process.env.LX_DOCKER
  }
})

test('getUpdateState returns initial idle state shape', () => {
  const state = getUpdateState()
  assert.equal(state.status, 'idle')
  assert.equal(state.percent, 0)
  assert.equal(state.error, null)
})
