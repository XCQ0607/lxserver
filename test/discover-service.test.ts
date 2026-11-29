import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    DEFAULT_CONVERT_ORDER,
    isPlayableSource,
    normalizeConvertOrder,
    normalizePlayableSong,
    convertSongToPlayable,
} from '../src/server/discover/songConverter';
import { normalizeSourceList } from '../src/server/discover/discoverService';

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

    it('normalizeSourceList accepts ytm as a valid discover source', () => {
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
