(function () {
    const SOURCES = ['kw', 'kg', 'tx', 'wy', 'mg'];
    const normalize = text => text.normalize('NFKC').trim().toLowerCase().replace(/\s*[-–—]\s*/g, ' - ').replace(/\s+/g, ' ');
    function merge(groups, query, limit = 10) {
        const words = new Map(), keyword = normalize(query);
        groups.forEach((group, source) => {
            const seen = new Set();
            group.forEach((text, rank) => {
                if (typeof text !== 'string' || !text.trim()) return;
                const key = normalize(text);
                if (seen.has(key)) return;
                seen.add(key);
                if (!words.has(key)) words.set(key, { text: text.trim(), votes: 0, rank, source, match: key === keyword ? 2 : key.startsWith(keyword) ? 1 : 0 });
                const word = words.get(key);
                word.votes++;
                word.rank = Math.min(word.rank, rank);
            });
        });
        return [...words.values()].sort((a, b) => b.votes - a.votes || b.match - a.match || a.rank - b.rank || a.source - b.source).slice(0, limit).map(word => word.text);
    }
    function create({ fetchTips, sources = SOURCES, timeout = 2000, ttl = 60000, capacity = 100, now = Date.now }) {
        const cache = new Map();
        let active = null;
        function cancel() { active?.abort(); active = null; }
        async function search(query, source, onUpdate) {
            cancel();
            const owner = new AbortController();
            active = owner;
            const providers = source === 'all' ? sources : sources.includes(source) ? [source] : [];
            const groups = providers.map(() => []);
            const current = () => active === owner && !owner.signal.aborted;
            const publish = () => { if (current()) onUpdate(merge(groups, query)); };
            const missing = [];
            providers.forEach((provider, index) => {
                const key = `${provider}:${normalize(query)}`, entry = cache.get(key);
                if (entry && entry.expires > now()) groups[index] = entry.tips;
                else { cache.delete(key); missing.push({ provider, index, key }); }
            });
            publish();
            await Promise.all(missing.map(async ({ provider, index, key }) => {
                const controller = new AbortController();
                let timer, abort;
                const deadline = new Promise((_, reject) => {
                    abort = () => { controller.abort(); reject(new Error('Suggestions cancelled')); };
                    owner.signal.addEventListener('abort', abort, { once: true });
                    timer = setTimeout(abort, timeout);
                    if (owner.signal.aborted) abort();
                });
                try {
                    const tips = await Promise.race([Promise.resolve().then(() => fetchTips(provider, query, controller.signal)), deadline]);
                    if (!current() || !Array.isArray(tips)) return;
                    groups[index] = tips.filter(tip => typeof tip === 'string' && tip.trim()).slice(0, 30);
                    // Empty responses may represent an unavailable upstream; retry them next time.
                    if (groups[index].length) {
                        cache.delete(key);
                        cache.set(key, { tips: groups[index], expires: now() + ttl });
                        while (cache.size > capacity) cache.delete(cache.keys().next().value);
                    }
                    publish();
                } catch (_) {
                    // A failed or slow source must not hide other providers' suggestions.
                } finally {
                    clearTimeout(timer);
                    owner.signal.removeEventListener('abort', abort);
                }
            }));
            return current() ? merge(groups, query) : [];
        }
        return { search, cancel };
    }
    window.MusicSuggestions = { create, merge };
    if (typeof document === 'undefined') return;

    let engine, timer, composing = false, selected = -1, context = '', lastContext = '', requestToken = 0;
    let press = null;
    const input = () => document.getElementById('search-input');
    const box = () => document.getElementById('search-suggestions');
    const list = () => document.getElementById('search-suggestions-list');
    function signature() {
        return JSON.stringify([input()?.value.trim(), document.getElementById('search-source')?.value || 'kw', document.getElementById('search-type')?.value || 'song', window.currentSearchScope]);
    }
    function clearPress() {
        if (!press) return;
        if (selected < 0 || list()?.children[selected] !== press.item) {
            press.item.classList.remove('t-bg-muted');
        }
        press = null;
    }
    function hide() {
        clearTimeout(timer);
        timer = null;
        engine?.cancel();
        requestToken++;
        context = '';
        selected = -1;
        clearPress();
        box()?.classList.add('hidden');
        input()?.setAttribute('aria-expanded', 'false');
        input()?.removeAttribute('aria-activedescendant');
    }
    function select(index) {
        selected = index;
        const items = list()?.querySelectorAll('.search-tip-item') || [];
        items.forEach((item, i) => {
            item.classList.toggle('t-bg-muted', i === selected);
            item.setAttribute('aria-selected', String(i === selected));
        });
        if (items[selected]) {
            input().setAttribute('aria-activedescendant', items[selected].id);
            items[selected].scrollIntoView({ block: 'nearest' });
        } else input()?.removeAttribute('aria-activedescendant');
    }
    function choose(text) {
        const field = input();
        field.value = text;
        hide();
        field.blur?.();
        window.doSearch();
    }
    function render(tips) {
        const target = list(), field = input(), container = box();
        if (!target || !field || !container) return;
        // Late providers can reorder the options. Keep the pressed option in place.
        if (press) {
            press.tips = tips;
            return;
        }
        const previous = selected >= 0 ? target.children[selected]?.dataset.tip : null;
        target.replaceChildren();
        tips.forEach((tip, index) => {
            const item = document.createElement('div');
            item.id = `search-tip-${index}`;
            item.dataset.tip = tip;
            item.className = 'search-tip-item px-4 py-2.5 hover:t-bg-muted cursor-pointer transition-colors text-sm flex items-center gap-3';
            item.setAttribute('role', 'option');
            const icon = document.createElement('i');
            icon.className = 'fas fa-search t-text-muted text-xs';
            icon.setAttribute('aria-hidden', 'true');
            const label = document.createElement('span');
            label.className = 'truncate';
            label.textContent = tip;
            item.append(icon, label);
            item.onclick = event => {
                event.stopPropagation();
                // Pointer selection is handled on release. Keep assistive clicks working.
                if (event.detail === 0 && !container.classList.contains('hidden')) choose(tip);
            };
            target.appendChild(item);
        });
        container.classList.toggle('hidden', !tips.length);
        field.setAttribute('aria-expanded', String(!!tips.length));
        select(previous ? tips.indexOf(previous) : -1);
    }
    async function request(query = input()?.value.trim(), { keepVisible = false } = {}) {
        if (keepVisible) {
            clearTimeout(timer);
            timer = null;
            engine?.cancel();
            requestToken++;
            context = '';
            clearPress();
        } else {
            hide();
        }
        if (!query || composing || window.currentSearchScope !== 'network' || document.activeElement !== input()) {
            if (keepVisible) hide();
            return;
        }
        engine ||= create({ fetchTips: async (source, text, signal) => {
            const headers = typeof getUserAuthHeaders === 'function' ? getUserAuthHeaders() : {};
            const response = await fetch(`/api/music/tipSearch?name=${encodeURIComponent(text)}&source=${encodeURIComponent(source)}`, { signal, headers });
            if (!response.ok) throw new Error('Suggestion request failed');
            return response.json();
        } });
        const token = ++requestToken;
        context = signature();
        if (!keepVisible && lastContext !== context) list()?.replaceChildren();
        lastContext = context;
        const owner = context;
        const source = document.getElementById('search-source')?.value || 'kw';
        let settled = false;
        const isCurrent = () => token === requestToken && context === owner && signature() === owner && !composing && document.activeElement === input();
        const finalTips = await engine.search(query, source, tips => {
            if (isCurrent()) {
                if (keepVisible && !settled && !tips.length) return;
                render(tips);
            }
        });
        settled = true;
        if (keepVisible && !finalTips.length && isCurrent()) {
            render([]);
        }
    }
    function schedule() {
        clearTimeout(timer);
        timer = null;
        engine?.cancel();
        requestToken++;
        context = '';
        clearPress();
        const query = input()?.value.trim();
        if (composing || !query || window.currentSearchScope !== 'network') {
            hide();
            return;
        }
        timer = setTimeout(() => { timer = null; request(query, { keepVisible: true }); }, 300);
    }
    function submit(event) {
        event.preventDefault();
        if (composing || event.isComposing || event.keyCode === 229) return;
        hide();
        input()?.blur?.();
        window.doSearch();
    }
    function init() {
        const field = input(), container = box();
        if (!field || !container) return;
        field.addEventListener('compositionstart', () => { composing = true; hide(); });
        field.addEventListener('compositionend', () => { composing = false; schedule(); });
        field.addEventListener('input', event => {
            if (event.isComposing || composing) { hide(); return; }
            schedule();
            if (!field.value.trim() && window.currentSearchScope === 'network') window.returnSearchHome?.();
        });
        field.addEventListener('focus', () => request());
        field.addEventListener('click', () => {
            if (!context && !timer && container.classList.contains('hidden') && !composing && field.value.trim()) request();
        });
        field.addEventListener('blur', () => { if (!press) hide(); });
        container.addEventListener('pointerdown', event => {
            const item = event.target?.closest?.('.search-tip-item');
            if (!item || !event.isPrimary || event.button !== 0) return;
            clearPress();
            press = { id: event.pointerId, item, x: event.clientX, y: event.clientY, moved: false, tips: null };
            item.classList.add('t-bg-muted');
            event.preventDefault();
        });
        function trackMovement(event) {
            if (event.pointerId === press?.id && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) {
                press.moved = true;
                if (selected < 0 || list()?.children[selected] !== press.item) {
                    press.item.classList.remove('t-bg-muted');
                }
            }
        }
        function finishPress(event) {
            if (!press || event.pointerId !== press.id) return;
            trackMovement(event);
            const { item, moved, tips } = press;
            clearPress();
            if (event.type === 'pointerup' && !moved &&
                document.elementFromPoint(event.clientX, event.clientY)?.closest('.search-tip-item') === item) {
                choose(item.dataset.tip);
            } else if (document.activeElement !== field) {
                hide();
            } else if (tips) {
                render(tips);
            }
        }
        document.addEventListener('pointermove', trackMovement);
        document.addEventListener('pointerup', finishPress);
        document.addEventListener('pointercancel', finishPress);
        window.addEventListener?.('blur', () => { if (press) hide(); });
        field.addEventListener('keydown', event => {
            if (composing || event.isComposing || event.keyCode === 229) return;
            const items = container.classList.contains('hidden') ? [] : list()?.querySelectorAll('.search-tip-item') || [];
            if (event.key === 'Escape') { event.preventDefault(); hide(); }
            else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                if (!items.length) return;
                event.preventDefault();
                select(event.key === 'ArrowDown' ? (selected + 1) % items.length : selected < 0 ? items.length - 1 : (selected - 1 + items.length) % items.length);
            } else if (event.key === 'Enter' && selected >= 0 && items[selected]) {
                event.preventDefault();
                event.stopPropagation();
                choose(items[selected].dataset.tip);
            }
        });
        ['search-source', 'search-type'].forEach(id => document.getElementById(id)?.addEventListener('change', hide));
        document.addEventListener('click', event => { if (!field.contains(event.target) && !container.contains(event.target)) hide(); });
    }
    window.SearchSuggestions = { hide, request, submit, get composing() { return composing; } };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
