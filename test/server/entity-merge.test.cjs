const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function load() {
    const context = vm.createContext({ console });
    context.window = context;
    vm.runInContext(fs.readFileSync('public/music/js/library/entity_merge.js', 'utf8'), context);
    return context.EntityMerge;
}

const singer = (source, id, name, extra = {}) => ({
    source,
    id: `${source}_${id}`,
    name,
    picUrl: extra.picUrl ?? `https://img/${source}_${id}.jpg`,
    alias: extra.alias || [],
    albumSize: extra.albumSize || 0,
    musicSize: extra.musicSize || 0,
});

const album = (source, id, name, artistName, extra = {}) => ({
    source,
    id: `${source}_${id}`,
    name,
    artistName,
    picUrl: extra.picUrl ?? `https://img/${source}_${id}.jpg`,
    size: extra.size || 0,
    publishTime: extra.publishTime || '',
});

const ids = list => [...list].map(item => item.id);

test('merges the same singer across platforms by name or alias while keeping same-platform entries separate', () => {
    const merge = load();
    const list = merge.mergeInto([], [
        singer('wy', 1, '周杰伦', { alias: ['Jay Chou'], albumSize: 20, musicSize: 300 }),
        singer('tx', 2, '周杰伦 (Jay Chou)', { albumSize: 22 }),
        singer('kg', 3, 'Jay Chou', { musicSize: 320 }),
        singer('kw', 5, '林俊杰', { albumSize: 18 }),
    ], { type: 'singer' });

    assert.deepEqual(ids(list), ['wy_1', 'kw_5']);
    assert.deepEqual(ids(list[0]._alternates), ['tx_2', 'kg_3']);

    const info = merge.summary(list[0], 'singer');
    assert.equal(info.platformCount, 3);
    assert.equal(info.albumSize, 22);
    assert.equal(info.musicSize, 320);
    assert.deepEqual([...info.aliases], ['Jay Chou']);
});

test('does not merge an artist whose alias matches a homonym without fingerprint overlap', () => {
    const merge = load();
    const raw = [
        singer('kg', 1, '你好', { musicSize: 9 }),
        singer('kg', 4, '你好', { albumSize: 1 }),
        singer('wy', 2, 'Nirin.', { alias: ['你好'], albumSize: 26 }),
        singer('mg', 3, '你好', { albumSize: 23, musicSize: 32 }),
    ];
    const unverified = merge.mergeInto([], raw, { type: 'singer' });
    assert.equal(unverified.length, 4);
    const candidates = merge.getHomonymCandidates(raw, 80);
    assert.equal(candidates.length, 4);
});

test('merges the same album across platforms only when title and artist match', () => {
    const merge = load();
    const list = merge.mergeInto([], [
        album('tx', 1, '范特西', '周杰伦', { size: 10, publishTime: '2001-09-14' }),
        album('wy', 2, '范特西', '周杰伦', { size: 10 }),
        album('kg', 3, '范特西', '翻唱歌手', { size: 10 }),
        album('kw', 4, '跨时代精选', '群星', { size: 20 }),
        album('mg', 5, '跨时代精选', 'Various Artists', { size: 20 }),
        album('tx', 6, '同名专辑', '周杰伦', { size: 12 }),
        album('wy', 7, '同名专辑', '林俊杰', { size: 11 }),
    ], { type: 'album' });

    assert.deepEqual(ids(list), ['tx_1', 'kg_3', 'kw_4', 'tx_6', 'wy_7']);
    assert.deepEqual(ids(list[0]._alternates), ['wy_2']);
    assert.deepEqual(ids(list[2]._alternates), ['mg_5']);
    assert.equal(list[3]._alternates, undefined);
});

test('preferredSources promotes higher-priority platform to host and enriches missing picUrl via summary', () => {
    const merge = load();
    const list = merge.mergeInto([], [
        singer('wy', 1, '邓紫棋', { picUrl: '', albumSize: 10 }),
        singer('kw', 2, '邓紫棋', { picUrl: 'https://img/kw_2.jpg', albumSize: 12 }),
        singer('tx', 3, '邓紫棋', { picUrl: '', albumSize: 15 }),
    ], { type: 'singer', preferredSources: ['tx', 'kw', 'wy'] });

    assert.equal(list.length, 1);
    assert.equal(list[0].id, 'tx_3');
    assert.deepEqual(ids(list[0]._alternates), ['kw_2', 'wy_1']);
    const info = merge.summary(list[0], 'singer');
    assert.equal(info.picUrl, 'https://img/kw_2.jpg');
    assert.equal(info.albumSize, 15);
});

test('rank prioritizes exact match and multi-platform consensus over single-platform partial match', () => {
    const merge = load();
    const merged = merge.mergeInto([], [
        singer('wy', 1, '周杰伦模仿秀', { albumSize: 1, musicSize: 5 }),
        singer('tx', 2, '周杰伦', { albumSize: 20, musicSize: 300 }),
        singer('kw', 3, '周杰伦', { albumSize: 19, musicSize: 290 }),
        singer('kg', 4, '周杰伦粉丝团', { albumSize: 5, musicSize: 50 }),
    ], { type: 'singer', preferredSources: ['kw', 'kg', 'tx', 'wy', 'mg'] });

    const ranked = merge.rank(merged, '周杰伦', { type: 'singer', preferredSources: ['kw', 'kg', 'tx', 'wy', 'mg'] });
    assert.equal(ranked[0].name, '周杰伦');
    assert.equal(ranked[0].source, 'kw');
    assert.equal(merge.sources(ranked[0]).length, 2);
});

test('homonym disambiguation avoids blind merging without fingerprints and merges by song/album overlap with fingerprints', () => {
    const merge = load();
    const raw = [
        singer('kg', 1, '你好', { albumSize: 1, musicSize: 3, picUrl: 'https://img/kg_1.jpg' }),
        singer('wy', 2, '你好', { albumSize: 1, picUrl: 'https://img/wy_2.jpg' }),
        singer('tx', 3, '你好', { albumSize: 1, picUrl: 'https://img/tx_3.jpg' }),
        singer('kg', 4, '你好', { albumSize: 1, musicSize: 10, picUrl: 'https://img/kg_4.jpg' }),
    ];

    // Without fingerprints: homonyms stay separate instead of being blindly zipped together
    const unverified = merge.mergeInto([], raw, { type: 'singer' });
    assert.equal(unverified.length, 4);

    // With fingerprints: tx_3 and kg_4 share album "晨光与风" and song "雨后清新的爱" -> merged!
    // kg_1 ("大杰哥的好朋友") and wy_2 ("快乐女生") stay separate!
    const fingerprints = {
        'kg:kg_1': { songs: ['我的好兄弟大杰哥', '郑小杰的青春'], albums: ['大杰哥的好朋友'] },
        'wy:wy_2': { songs: ['出山'], albums: ['快乐女生'] },
        'tx:tx_3': { songs: ['雨后清新的爱', '阳光下的时光画卷'], albums: ['晨光与风'] },
        'kg:kg_4': { songs: ['雨后清新的爱', '烈焰之心'], albums: ['晨光与风'] },
    };
    const verified = merge.mergeInto([], raw, { type: 'singer', fingerprints });
    assert.equal(verified.length, 3);
    const txGroup = verified.find(s => s.id === 'tx_3');
    assert.ok(txGroup);
    assert.deepEqual(ids(txGroup._alternates), ['kg_4']);
    assert.equal(verified.find(s => s.id === 'kg_1')._alternates, undefined);
    assert.equal(verified.find(s => s.id === 'wy_2')._alternates, undefined);
});

test('prefers real canonical artist over multi-celebrity alias account and merges all 5 platforms', () => {
    const merge = load();
    const raw = [
        singer('kg', 1, '周杰伦', { albumSize: 49, musicSize: 1887 }),
        singer('wy', 2, '周杰伦', { alias: ['周杰伦', '林俊杰', '权志龙', '章若楠'], albumSize: 65 }),
        singer('wy', 3, '周杰伦', { alias: ['Jay Chou'], albumSize: 46 }),
        singer('kw', 4, '周杰伦', { albumSize: 45, musicSize: 1706 }),
        singer('tx', 5, '周杰伦', { albumSize: 43 }),
        singer('mg', 6, '周杰伦', { albumSize: 41, musicSize: 407 }),
    ];
    const fingerprints = {
        'kg:kg_1': { songs: ['晴天', '七里香'], albums: ['叶惠美', '七里香'] },
        'wy:wy_2': { songs: ['晴天'], albums: ['听海翻唱集'] },
        'wy:wy_3': { songs: ['晴天', '七里香'], albums: ['叶惠美', '七里香'] },
        'kw:kw_4': { songs: ['晴天', '七里香'], albums: ['叶惠美', '七里香'] },
        'tx:tx_5': { songs: ['晴天', '七里香'], albums: ['叶惠美', '七里香'] },
        'mg:mg_6': { songs: ['晴天', '七里香'], albums: ['叶惠美', '七里香'] },
    };
    const list = merge.mergeInto([], raw, {
        type: 'singer',
        preferredSources: ['kg', 'kw', 'tx', 'wy', 'mg'],
        fingerprints,
    });

    assert.equal(list.length, 2);
    const mainGroup = list.find(s => s.id === 'kg_1');
    assert.ok(mainGroup);
    assert.deepEqual(ids(mainGroup._alternates), ['kw_4', 'tx_5', 'wy_3', 'mg_6']);
    assert.equal(list.find(s => s.id === 'wy_2')._alternates, undefined);
});

test('merges canonical major artist even if one platform has missing/empty fingerprint due to copyright', () => {
    const merge = load();
    const raw = [
        singer('kg', 1, '周杰伦', { albumSize: 49, musicSize: 1887 }),
        singer('kg', 2, '周杰伦', { albumSize: 1, musicSize: 1 }),
        singer('mg', 3, '周杰伦', { albumSize: 41, musicSize: 407 }),
    ];
    const fingerprints = {
        'kg:kg_1': { songs: ['晴天', '七里香'], albums: ['叶惠美'] },
        'kg:kg_2': { songs: ['其他歌'], albums: ['其他专辑'] },
        // mg:mg_3 has empty songs/albums (copyright or timeout)
        'mg:mg_3': { songs: [], albums: [] },
    };
    const list = merge.mergeInto([], raw, { type: 'singer', fingerprints });
    assert.equal(list.length, 2);
    const jay = list.find(s => s.id === 'kg_1');
    assert.deepEqual(ids(jay._alternates), ['mg_3']);
});

test('app.js routes singer and album searches to renderSearchByType and EntityMerge instead of renderResults', () => {
    const appJs = fs.readFileSync('public/music/app.js', 'utf8');
    assert.ok(appJs.includes('window.EntityMerge.mergeInto'));
    assert.ok(appJs.includes('openMergedEntityModal'));
    assert.ok(appJs.includes('renderSearchByType(type, visible)'));
});
