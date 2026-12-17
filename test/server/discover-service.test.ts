import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-discover-test-'));
const tempUserPath = path.join(tempDataPath, 'users');
fs.mkdirSync(tempUserPath, { recursive: true });
fs.writeFileSync(path.join(tempDataPath, 'serverInfo.json'), '{}');
const prevLx = (globalThis as any).lx;
(globalThis as any).lx = { ...(prevLx || {}), dataPath: tempDataPath, userPath: tempUserPath, config: prevLx?.config || {} };

let DEFAULT_CONVERT_ORDER: any;
let isPlayableSource: any;
let normalizeConvertOrder: any;
let normalizePlayableSong: any;
let convertSongToPlayable: any;
before(async () => {
    ({
        DEFAULT_CONVERT_ORDER,
        isPlayableSource,
        normalizeConvertOrder,
        normalizePlayableSong,
        convertSongToPlayable,
    } = await import('../../src/server/discover/songConverter'));
});
after(() => {
    (globalThis as any).lx = prevLx;
    fs.rmSync(tempDataPath, { recursive: true, force: true });
});

describe('discover songConverter', () => {
    it('normalizeConvertOrder preserves valid order and fills missing defaults', () => {
        const result = normalizeConvertOrder(['wy', 'tx']);
        assert.deepEqual(result, ['wy', 'tx', 'kw', 'kg', 'mg']);
        assert.deepEqual(normalizeConvertOrder([]), DEFAULT_CONVERT_ORDER);
        assert.deepEqual(normalizeConvertOrder('kg, wy'), ['kg', 'wy', 'tx', 'kw', 'mg']);
    });

    it('isPlayableSource distinguishes built-in musicSdk sources from qishui and ytm', () => {
        assert.equal(isPlayableSource('tx'), true);
        assert.equal(isPlayableSource('wy'), true);
        assert.equal(isPlayableSource('kg'), true);
        assert.equal(isPlayableSource('kw'), true);
        assert.equal(isPlayableSource('mg'), true);
        assert.equal(isPlayableSource('qishui'), false);
        assert.equal(isPlayableSource('ytm'), false);
    });

    it('normalizeSourceList accepts ytm as a valid discover source', async () => {
        const { normalizeSourceList } = await import('../../src/server/discover/discoverService');
        assert.deepEqual(normalizeSourceList(['ytm', 'tx', 'invalid'], ['tx']), ['ytm', 'tx']);
    });

    it('normalizePlayableSong maps raw search item into clean lxserver song shape', () => {
        const song = normalizePlayableSong(
            {
                songmid: '001234',
                name: '晴天',
                singer: '周杰伦',
                albumName: '叶惠美',
                interval: '04:29',
                img: 'https://example.com/cover.jpg',
            },
            'tx'
        );
        assert.ok(song);
        assert.equal(song.id, 'tx_001234');
        assert.equal(song.source, 'tx');
        assert.equal(song.name, '晴天');
        assert.equal(song.singer, '周杰伦');
        assert.equal(song.albumName, '叶惠美');
        assert.equal(song.meta?.songId, '001234');
    });

    it('convertSongToPlayable passes through native playable song without re-searching', async () => {
        const nativeSong = {
            id: 'tx_001234',
            source: 'tx' as const,
            songmid: '001234',
            name: '晴天',
            singer: '周杰伦',
            interval: '04:29',
        };
        const out = await convertSongToPlayable(nativeSong, ['wy', 'tx']);
        assert.ok(out);
        assert.equal(out.id, 'tx_001234');
        assert.equal(out.source, 'tx');
    });
});
