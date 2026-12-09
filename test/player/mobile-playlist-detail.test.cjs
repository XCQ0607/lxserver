const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(
    path.join(__dirname, '..', '..', 'public/music/js/library/songlist_manager.js'),
    'utf8'
);
const start = source.indexOf('let slScrollRaf =');
const end = source.indexOf('function isSongListFavorited(', start);

function playlistFixture(options = {}) {
    const classes = new Set(['hidden']);
    const listeners = new Map();
    const frames = [];
    const timers = new Map();
    let timerId = 0;
    const expandBtnIcon = { className: '' };
    const expandBtnText = { textContent: '' };
    const expandBtn = {
        title: '',
        querySelector(selector) {
            if (selector === 'i') return expandBtnIcon;
            if (selector === 'span') return expandBtnText;
            return null;
        },
    };
    const scroller = {
        scrollTop: 0,
        scrollTo({ top }) { this.scrollTop = top; },
        addEventListener(name, callback) { listeners.set(name, callback); },
        removeEventListener(name) { listeners.delete(name); },
    };
    const elements = {
        'sl-detail-scroll': scroller,
        'sl-detail-header': { classList: { contains: () => false } },
        'sl-mini-expand-btn': expandBtn,
        'sl-mini-bar': {
            classList: {
                contains: name => classes.has(name),
                toggle: (name, on) => on ? classes.add(name) : classes.delete(name),
                add: (...names) => names.forEach(name => classes.add(name)),
                remove: (...names) => names.forEach(name => classes.delete(name)),
            },
        },
    };
    const mql = options.legacyMatchMedia
        ? { matches: true }
        : { matches: true, addEventListener() {}, removeEventListener() {} };
    const context = vm.createContext({
        window: { matchMedia: () => mql },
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
        expandBtn,
        expandBtnIcon,
        expandBtnText,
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

test('mobile compact mini bar syncs expand/top button label while scrolling', () => {
    const playlist = playlistFixture();
    playlist.scroll(100);
    playlist.settle();
    assert.equal(playlist.compact(), true);
    assert.equal(playlist.expandBtnText.textContent, '展开');
    assert.match(playlist.expandBtnIcon.className, /fa-chevron-down/);

    playlist.scroll(180);
    assert.equal(playlist.expandBtnText.textContent, '顶部');
    assert.match(playlist.expandBtnIcon.className, /fa-arrow-up/);

    playlist.scroll(12);
    assert.equal(playlist.expandBtnText.textContent, '展开');
    assert.match(playlist.expandBtnIcon.className, /fa-chevron-down/);
});

test('init and cleanup do not throw when MediaQueryList lacks addEventListener', () => {
    const playlist = playlistFixture({ legacyMatchMedia: true });
    assert.doesNotThrow(() => playlist.close());
});
