import test from 'node:test'
import assert from 'node:assert/strict'
import {
    ALBUM_POOL,
    BIG_ALBUM_CAP,
    BIG_ALBUM_TRACKS,
    PER_ALBUM_CAP,
    isAccompaniment,
    localDateKey,
    pickAlbumTracks,
    seededShuffle,
    stripTitleSuffix,
} from '../src/server/utils/recommendPool'

const makeList = (n: number) => Array.from({ length: n }, (_, i) => ({ songmid: `m${i}`, name: `song${i}` }))

test('localDateKey 输出本地自然日 YYYY-MM-DD', () => {
    assert.equal(localDateKey(new Date(2027, 0, 2, 0, 30)), '2027-01-02')
    assert.equal(localDateKey(new Date(2027, 0, 2, 23, 59)), '2027-01-02')
    // 本地 0 点换批，不受 UTC 影响（UTC 仍在前一天）
    assert.equal(localDateKey(new Date(2027, 0, 2, 0, 5)), '2027-01-02')
})

test('seededShuffle 同 key 稳定、不丢元素', () => {
    const src = makeList(30)
    const a = seededShuffle(src, '2027-01-02')
    const b = seededShuffle(src, '2027-01-02')
    assert.deepEqual(a.map(x => x.songmid), b.map(x => x.songmid))
    assert.notDeepEqual(a.map(x => x.songmid), src.map(x => x.songmid))
    assert.equal(new Set(a.map(x => x.songmid)).size, src.length)
    // 换 key 结果变化
    const c = seededShuffle(src, '2027-01-03')
    assert.notDeepEqual(a.map(x => x.songmid), c.map(x => x.songmid))
})

test('pickAlbumTracks 普通专辑限额 3 首', () => {
    const picked = pickAlbumTracks(makeList(10), '2027-01-02', 'alb1')
    assert.equal(picked.length, PER_ALBUM_CAP)
    assert.equal(new Set(picked.map(x => x.songmid)).size, picked.length)
})

test('pickAlbumTracks 大合辑（73 首）只取 1 首，避免淹没推荐池', () => {
    const list = makeList(73)
    assert.ok(list.length >= BIG_ALBUM_TRACKS)
    const picked = pickAlbumTracks(list, '2027-01-02', 'alb_big')
    assert.equal(picked.length, BIG_ALBUM_CAP)
    // 跨天会换一首
    const next = pickAlbumTracks(list, '2027-01-03', 'alb_big')
    assert.notEqual(picked[0].songmid, next[0].songmid)
})

test('pickAlbumTracks 空列表返回空', () => {
    assert.deepEqual(pickAlbumTracks([], '2027-01-02', 'x'), [])
    assert.deepEqual(pickAlbumTracks(null as any, '2027-01-02', 'x'), [])
})

test('推荐池规模上限：20 张普通专辑最多 60 首，不会再被单张合辑垄断', () => {
    const maxPool = ALBUM_POOL * PER_ALBUM_CAP
    assert.ok(maxPool >= 50, `池子应够 30 首推荐且有冗余，实际 ${maxPool}`)
    assert.ok(BIG_ALBUM_CAP < PER_ALBUM_CAP)
})

test('isAccompaniment 识别伴奏/纯音乐/Instrumental 版本', () => {
    assert.equal(isAccompaniment('勇敢的你 (伴奏)'), true)
    assert.equal(isAccompaniment('Shining Highway (Instrumental)'), true)
    assert.equal(isAccompaniment('忘了时间的钟 (2027伴奏)'), true)
    assert.equal(isAccompaniment('纯音乐 - 卡农'), true)
    assert.equal(isAccompaniment('东风破'), false)
    assert.equal(isAccompaniment('我还想她'), false)
})

test('stripTitleSuffix 去掉末尾括号后缀用于跨版本去重', () => {
    assert.equal(stripTitleSuffix('勇敢的你 (伴奏)'), '勇敢的你')
    assert.equal(stripTitleSuffix('Shining Highway (Instrumental)'), 'Shining Highway')
    assert.equal(stripTitleSuffix('七里香'), '七里香')
})

test('pickAlbumTracks 剔除伴奏曲目后再限额', () => {
    const list = [
        { songmid: 'a', name: '歌A (伴奏)' },
        { songmid: 'b', name: '歌B' },
        { songmid: 'c', name: '歌C (Instrumental)' },
        { songmid: 'd', name: '歌D' },
        { songmid: 'e', name: '歌E' },
        { songmid: 'f', name: '歌F' },
    ]
    for (const day of ['2027-01-02', '2027-01-03', '2027-01-04']) {
        const picked = pickAlbumTracks(list, day, 'alb_x')
        assert.equal(picked.length, PER_ALBUM_CAP)
        assert.ok(picked.every(x => !isAccompaniment(x.name)))
    }
})
