const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync('public/music/js/library/songlist_manager.js', 'utf8');
const start = source.indexOf('let slScrollRaf =');
const end = source.indexOf('function isSongListFavorited(', start);

function playlistFixture() {
    const classes = new Set(['hidden']);
    const listeners = new Map();
    const frames = [];
    const timers = new Map();
    let timerId = 0;
    const scroller = {
        scrollTop: 0,
        scrollTo({ top }) { this.scrollTop = top; },
        addEventListener(name, callback) { listeners.set(name, callback); },
        removeEventListener(name) { listeners.delete(name); },
    };
    const elements = {
        'sl-detail-scroll': scroller,
        'sl-detail-header': { classList: { contains: () => false } },
        'sl-mini-bar': {
            classList: {
                contains: name => classes.has(name),
                toggle: (name, on) => on ? classes.add(name) : classes.delete(name),
                add: (...names) => names.forEach(name => classes.add(name)),
                remove: (...names) => names.forEach(name => classes.delete(name)),
            },
        },
    };
    const context = vm.createContext({
        window: { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) },
        document: { getElementById: id => elements[id] },
        requestAnimationFrame(callback) { frames.push(callback); return frames.length; },
        cancelAnimationFrame() {},
        setTimeout(callback) { timers.set(++timerId, callback); return timerId; },
        clearTimeout(id) { timers.delete(id); },
    });
    assert.ok(start >= 0 && end > start);
    vm.runInContext(source.slice(start, end) + '\ninitSongListScrollListener();', context);
    return {
        scroller,
        compact: () => classes.has('sl-mini-scroll') && !classes.has('hidden'),
        scroll(top) {
            scroller.scrollTop = top;
            listeners.get('scroll')?.({ currentTarget: scroller });
            frames.splice(0).forEach(callback => callback());
        },
        touch(event, ...identifiers) {
            listeners.get(event)?.({ currentTarget: scroller, changedTouches: identifiers.map(identifier => ({ identifier })) });
        },
        settle() {
            const pending = [...timers.values()];
            timers.clear();
            pending.forEach(callback => callback());
        },
        close: () => vm.runInContext('removeSongListScrollListener()', context),
    };
}

test('mobile playlist goes to the first song when the swipe settles and restores the intro at the top', () => {
    const playlist = playlistFixture();
    playlist.scroll(75);
    playlist.scroll(100);
    assert.equal(playlist.compact(), false);
    playlist.settle();
    assert.equal(playlist.compact(), true);
    assert.equal(playlist.scroller.scrollTop, 8);

    playlist.scroll(8);
    assert.equal(playlist.compact(), true);
    playlist.scroll(0);
    assert.equal(playlist.compact(), false);
});

test('returning to the top or closing the playlist cancels a pending collapse', () => {
    const playlist = playlistFixture();
    playlist.scroll(75);
    playlist.scroll(0);
    playlist.settle();
    assert.equal(playlist.compact(), false);

    playlist.scroll(75);
    playlist.close();
    playlist.settle();
    assert.equal(playlist.compact(), false);
});

test('a pause during a touch swipe does not collapse the intro before release and scroll settles', () => {
    const playlist = playlistFixture();
    playlist.touch('touchstart', 1, 2);
    playlist.scroll(100);
    playlist.settle();
    assert.equal(playlist.compact(), false);
    assert.equal(playlist.scroller.scrollTop, 100);

    playlist.touch('touchend', 1);
    playlist.settle();
    assert.equal(playlist.compact(), false);

    playlist.touch('touchcancel', 2);
    playlist.scroller.scrollTop = 140;
    playlist.settle();
    assert.equal(playlist.compact(), false);
    playlist.scroll(140);
    playlist.settle();
    assert.equal(playlist.compact(), true);
    assert.equal(playlist.scroller.scrollTop, 8);
});
