const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');

test('index.html exposes Discover tab, view, settings section, and script tag', () => {
    const html = fs.readFileSync(path.join(ROOT, 'public/music/index.html'), 'utf8');
    assert.match(html, /id="tab-discover"/);
    assert.match(html, /id="view-discover"/);
    assert.match(html, /id="discover-subtabs"/);
    assert.match(html, /id="discover-banner-carousel"/);
    assert.match(html, /id="discover-radar-songs"/);
    assert.match(html, /id="discover-scenes-rail"/);
    assert.match(html, /id="discover-songs-grid"/);
    assert.match(html, /id="discover-hq-tags"/);
    assert.match(html, /id="discover-playlists-grid"/);
    assert.match(html, /id="discover-albums-rail"/);
    assert.match(html, /id="discover-podcasts-rail"/);
    assert.match(html, /id="discover-private-rail"/);
    assert.match(html, /id="discover-playlist-modal"/);
    assert.match(html, /id="discover-settings-section"/);
    assert.match(html, /id="setting-discover-auto-convert"/);
    assert.match(html, /id="setting-discover-convert-order"/);
    assert.match(html, /src="js\/library\/discover_manager\.js(\?[^"]*)?"/);
});

test('app.js wires discover defaults, switchTab hook, and SETTINGS_UI_MAP', () => {
    const appJs = fs.readFileSync(path.join(ROOT, 'public/music/app.js'), 'utf8');
    assert.match(appJs, /discoverSongSources:/);
    assert.match(appJs, /discoverPlaylistSources:/);
    assert.match(appJs, /discoverConvertOrder:/);
    assert.match(appJs, /tabId === 'discover'/);
    assert.match(appJs, /window\.DiscoverManager\?\.init\(\)/);
    assert.match(appJs, /discoverAutoConvert:\s*\{\s*id:\s*'setting-discover-auto-convert'/);
    assert.match(appJs, /renderDiscoverSettingsUI/);
    assert.match(appJs, /window\.appendToCurrentPlaylist\s*=/);
    assert.match(appJs, /window\.DiscoverManager\?\.onQueueTrackPlay\?/);
});

test('discover_manager.js exposes loadMore and endless radio auto-refresh hooks', () => {
    const dm = fs.readFileSync(path.join(ROOT, 'public/music/js/library/discover_manager.js'), 'utf8');
    assert.match(dm, /loadMoreScene/);
    assert.match(dm, /loadMoreSongs/);
    assert.match(dm, /loadMorePlaylists/);
    assert.match(dm, /loadMoreRadar/);
    assert.match(dm, /onQueueTrackPlay/);
});

test('sw.js caches discover_manager.js', () => {
    const sw = fs.readFileSync(path.join(ROOT, 'public/music/sw.js'), 'utf8');
    assert.match(sw, /'\.\/js\/library\/discover_manager\.js'/);
});
