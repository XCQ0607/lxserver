import test from 'node:test'
import assert from 'node:assert/strict'
import { extractSniffedUpdateAlert } from '../src/server/sources/userApi'
import { validateDownloadedScript } from '../src/server/sources/scriptValidation'

test('extractSniffedUpdateAlert ignores normal music URL responses with msg + url', () => {
    assert.equal(
        extractSniffedUpdateAlert({
            code: 0,
            data: { msg: 'success', url: 'https://cdn.example.com/song.flac' }
        }),
        null
    )
    assert.equal(
        extractSniffedUpdateAlert({
            code: 200,
            data: { msg: '获取成功', url: 'https://cdn.example.com/stream?token=abc' }
        }),
        null
    )
    assert.equal(
        extractSniffedUpdateAlert({
            msg: '发现新版本，请更新',
            url: 'https://cdn.example.com/track.flac?sign=123'
        }),
        null
    )
})

test('extractSniffedUpdateAlert detects legitimate update responses', () => {
    assert.deepEqual(
        extractSniffedUpdateAlert({
            data: {
                updateMsg: 'v1.2.0 修复接口',
                updateUrl: 'https://example.com/source.js'
            }
        }),
        {
            log: 'v1.2.0 修复接口',
            updateUrl: 'https://example.com/source.js'
        }
    )

    assert.deepEqual(
        extractSniffedUpdateAlert({
            msg: '发现新版本，请更新至 v2.0',
            url: 'https://example.com/latest.js'
        }),
        {
            log: '发现新版本，请更新至 v2.0',
            updateUrl: 'https://example.com/latest.js'
        }
    )

    assert.deepEqual(
        extractSniffedUpdateAlert({
            updateMsg: '请前往发布页更新脚本'
        }),
        {
            log: '请前往发布页更新脚本',
            updateUrl: ''
        }
    )
})

test('validateDownloadedScript rejects audio, binary, and HTML payloads', () => {
    assert.throws(
        () => validateDownloadedScript(Buffer.from('fLaC\x00\x00\x00"'), 'audio/flac'),
        /媒体文件/
    )
    assert.throws(
        () => validateDownloadedScript(Buffer.from('fLaC\x00\x00\x00"test'), 'text/plain'),
        /音频\/二进制文件/
    )
    assert.throws(
        () => validateDownloadedScript('<!DOCTYPE html><html><body>404</body></html>', 'text/html; charset=utf-8'),
        /HTML/
    )
    assert.throws(
        () => validateDownloadedScript('<html><body>blocked</body></html>'),
        /HTML/
    )
})

test('validateDownloadedScript accepts valid JS script text', () => {
    const script = '/*!\n * @name Test\n * @version 1.0.0\n */\nlx.send("inited", { sources: {} })'
    assert.equal(validateDownloadedScript(script, 'application/javascript; charset=utf-8'), script)
})
