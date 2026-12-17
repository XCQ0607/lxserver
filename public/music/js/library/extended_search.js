// 额外搜索源（扩展资料库）管理、Spotify 免登录通道、自动匹配进度条与洛雪收藏守卫
(function () {
    const PLAYABLE_DOMESTIC = new Set(['tx', 'wy', 'kg', 'kw', 'mg']);
    const DEFAULT_CATALOG = [
        {
            id: 'local',
            name: '本地歌曲',
            shortName: '本地歌曲',
            playable: true,
            requiresProxy: false,
            requiresCredentials: false,
            capabilities: { song: true, singer: true, album: true },
            missingFieldsNote: '本地曲库（含自定义目录），支持按元信息搜索歌曲、歌手与专辑',
            badgeClass: 't-badge-amber',
        },
        {
            id: 'apple',
            name: 'Apple Music',
            shortName: 'Apple',
            playable: false,
            requiresProxy: false,
            requiresCredentials: false,
            capabilities: { song: true, singer: true, album: true },
            missingFieldsNote: '支持搜索歌曲、歌手与专辑，可切换地区',
            badgeClass: 't-badge-rose',
        },
        {
            id: 'deezer',
            name: 'Deezer',
            shortName: 'Deezer',
            playable: false,
            requiresProxy: true,
            requiresCredentials: false,
            capabilities: { song: true, singer: true, album: true },
            missingFieldsNote: '支持搜索歌曲、歌手与专辑',
            badgeClass: 't-badge-purple',
        },
        {
            id: 'ytm',
            name: 'YouTube Music',
            shortName: 'YT Music',
            playable: false,
            requiresProxy: true,
            requiresCredentials: false,
            capabilities: { song: true, singer: true, album: true },
            missingFieldsNote: '支持搜索歌曲、歌手与专辑',
            badgeClass: 't-badge-red',
        },
        {
            id: 'qishui',
            name: '汽水音乐',
            shortName: '汽水',
            playable: false,
            requiresProxy: false,
            requiresCredentials: false,
            capabilities: { song: true, singer: false, album: false },
            missingFieldsNote: '仅支持搜索歌曲',
            badgeClass: 't-badge-cyan',
        },
        {
            id: 'spotify',
            name: 'Spotify',
            shortName: 'Spotify',
            playable: false,
            requiresProxy: true,
            requiresCredentials: false,
            capabilities: { song: true, singer: true, album: true },
            missingFieldsNote: '支持搜索歌曲、歌手与专辑',
            badgeClass: 't-badge-green',
        },
    ];

    const SOURCE_LABELS = {
        local: '本地歌曲',
        apple: 'Apple',
        deezer: 'Deezer',
        ytm: 'YT Music',
        qishui: '汽水',
        spotify: 'Spotify',
    };

    const MATCH_PRESETS = {
        strict: { convertDurationTolerance: 3, convertAllowCrossLangArtist: false, convertAllowVariant: false },
        balanced: { convertDurationTolerance: 5, convertAllowCrossLangArtist: true, convertAllowVariant: false },
        loose: { convertDurationTolerance: 10, convertAllowCrossLangArtist: true, convertAllowVariant: true },
    };

    const state = {
        sources: DEFAULT_CATALOG.map(item => ({ ...item, available: true, unavailableReason: '' })),
        loaded: false,
        convertToken: 0,
        convertHideTimer: null,
        lastConvertSongs: null,
        lastConvertOnUpdate: null,
        singerEnrichToken: 0,
        singerDetailCache: new Map(),
    };

    function esc(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function getAuthHeaders() {
        const headers = {};
        if (typeof window.getUserAuthHeaders === 'function') {
            Object.assign(headers, window.getUserAuthHeaders());
        }
        return headers;
    }

    function getSettings() {
        return window.settings || {};
    }

    function getEnabledMap() {
        const s = getSettings();
        const raw = s.extendedSearchEnabledSources;
        if (raw && typeof raw === 'object') return raw;
        return { local: true, apple: true, deezer: true, ytm: true, qishui: true, spotify: true };
    }

    function getAggregateMap() {
        const s = getSettings();
        const raw = s.extendedSearchAggregateSources;
        if (raw && typeof raw === 'object') return raw;
        return { local: false, apple: false, deezer: false, ytm: false, qishui: false, spotify: false };
    }

    function isExtendedEnabled() {
        return getSettings().enableExtendedSearch !== false;
    }

    function getAppleCountry() {
        return getSettings().appleSearchCountry || 'us';
    }

    function getMatchOptions() {
        const s = getSettings();
        const rawMode = s.convertMatchMode;
        const mode = ['strict', 'balanced', 'loose'].includes(rawMode) ? rawMode : 'balanced';
        const preset = MATCH_PRESETS[mode];
        const rawDur = Number(s.convertDurationTolerance);
        const maxDurationDiff = Number.isFinite(rawDur) && rawDur >= 1 && rawDur <= 30 ? Math.round(rawDur) : preset.convertDurationTolerance;
        return {
            mode,
            maxDurationDiff,
            allowCrossLangArtist: typeof s.convertAllowCrossLangArtist === 'boolean'
                ? s.convertAllowCrossLangArtist
                : preset.convertAllowCrossLangArtist,
            allowVariant: typeof s.convertAllowVariant === 'boolean'
                ? s.convertAllowVariant
                : preset.convertAllowVariant,
        };
    }

    function getUiMatchMode() {
        const s = getSettings();
        if (s.convertMatchMode === 'custom') return 'custom';
        const opts = getMatchOptions();
        const preset = MATCH_PRESETS[opts.mode];
        if (!preset) return 'custom';
        if (
            opts.maxDurationDiff !== preset.convertDurationTolerance ||
            opts.allowCrossLangArtist !== preset.convertAllowCrossLangArtist ||
            opts.allowVariant !== preset.convertAllowVariant
        ) {
            return 'custom';
        }
        return opts.mode;
    }

    function applyMatchModePreset(mode) {
        if (mode === 'custom') {
            if (typeof window.updateSetting === 'function') {
                window.updateSetting('convertMatchMode', 'custom');
            }
            renderSettingsPanel();
            return;
        }
        const safeMode = MATCH_PRESETS[mode] ? mode : 'balanced';
        const preset = MATCH_PRESETS[safeMode];
        if (typeof window.updateSetting === 'function') {
            window.updateSetting('convertMatchMode', safeMode);
            window.updateSetting('convertDurationTolerance', preset.convertDurationTolerance);
            window.updateSetting('convertAllowCrossLangArtist', preset.convertAllowCrossLangArtist);
            window.updateSetting('convertAllowVariant', preset.convertAllowVariant);
        }
        renderSettingsPanel();
    }

    function getSourceDescriptor(id) {
        return state.sources.find(s => s.id === id) || DEFAULT_CATALOG.find(s => s.id === id) || null;
    }

    function getSourceName(id) {
        return SOURCE_LABELS[id] || '';
    }

    function isExtendedSourceId(id) {
        return Boolean(SOURCE_LABELS[id]);
    }

    function supportsType(sourceId, type) {
        const desc = getSourceDescriptor(sourceId);
        if (!desc) return false;
        if (type === 'song') return desc.capabilities.song !== false;
        if (type === 'singer') return desc.capabilities.singer === true;
        if (type === 'album') return desc.capabilities.album === true;
        return false;
    }

    function getActiveAggregateSources(baseSources, type = 'song') {
        const list = Array.isArray(baseSources) ? baseSources.slice() : ['kw', 'kg', 'tx', 'wy', 'mg'];
        if (!isExtendedEnabled()) return list;
        const enabledMap = getEnabledMap();
        const aggMap = getAggregateMap();
        for (const item of state.sources) {
            if (enabledMap[item.id] === false) continue;
            if (aggMap[item.id] !== true) continue;
            if (item.available === false) continue;
            if (!supportsType(item.id, type)) continue;
            if (!list.includes(item.id)) list.push(item.id);
        }
        return list;
    }

    function buildExtraQueryParams(source) {
        if (source === 'apple') {
            return `&appleCountry=${encodeURIComponent(getAppleCountry())}`;
        }
        return '';
    }

    function syncSearchSourceDropdown() {
        const select = document.getElementById('search-source');
        if (!select) return;
        const prevVal = select.value || localStorage.getItem('search-source') || 'all';
        const searchType = document.getElementById('search-type')?.value || 'song';
        let group = select.querySelector('optgroup[data-extended-sources="1"]');
        if (group) group.remove();

        if (!isExtendedEnabled()) {
            if (isExtendedSourceId(prevVal)) select.value = 'all';
            return;
        }

        const enabledMap = getEnabledMap();
        const activeItems = state.sources.filter(item => enabledMap[item.id] !== false && item.available !== false);
        if (!activeItems.length) {
            if (isExtendedSourceId(prevVal)) select.value = 'all';
            return;
        }

        group = document.createElement('optgroup');
        group.setAttribute('data-extended-sources', '1');
        group.label = '扩展资料库（自动转源 / 本地）';
        for (const item of activeItems) {
            const opt = document.createElement('option');
            opt.value = item.id;
            const unsupported = !supportsType(item.id, searchType);
            opt.textContent = unsupported ? `${item.shortName} (仅歌曲)` : item.shortName;
            opt.disabled = unsupported;
            group.appendChild(opt);
        }
        select.appendChild(group);

        if ([...select.options].some(o => o.value === prevVal && !o.disabled)) {
            select.value = prevVal;
        } else if (isExtendedSourceId(prevVal)) {
            select.value = 'all';
        }
    }

    function renderSettingsPanel() {
        const container = document.getElementById('extended-search-sources-list');
        const bodyWrap = document.getElementById('extended-search-settings-body');
        if (bodyWrap) {
            bodyWrap.classList.toggle('hidden', !isExtendedEnabled());
        }
        const autoConvCb = document.getElementById('setting-extended-auto-convert');
        if (autoConvCb) autoConvCb.checked = getSettings().extendedSearchAutoConvert !== false;
        const countrySel = document.getElementById('setting-apple-search-country');
        if (countrySel) countrySel.value = getAppleCountry();
        const fallbackCb = document.getElementById('setting-extended-local-fallback');
        if (fallbackCb) fallbackCb.checked = getSettings().extendedSearchLocalFallback !== false;

        const matchOpts = getMatchOptions();
        const uiMode = getUiMatchMode();
        const modeSel = document.getElementById('setting-convert-match-mode');
        if (modeSel) modeSel.value = uiMode;
        const modeGroup = document.getElementById('setting-convert-match-mode-group');
        if (modeGroup) {
            modeGroup.querySelectorAll('button[data-match-mode]').forEach(btn => {
                const isActive = btn.getAttribute('data-match-mode') === uiMode;
                btn.className = isActive
                    ? 'px-2.5 py-1 rounded-md text-[11px] font-semibold transition-all bg-emerald-500 text-white shadow-xs'
                    : 'px-2.5 py-1 rounded-md text-[11px] font-semibold transition-all t-text-muted hover:t-text-main';
            });
        }
        const customPanel = document.getElementById('extended-match-custom-panel');
        if (customPanel) {
            customPanel.classList.toggle('hidden', uiMode !== 'custom');
        }
        const durInput = document.getElementById('setting-convert-duration-tolerance');
        if (durInput) durInput.value = String(matchOpts.maxDurationDiff);
        const crossCb = document.getElementById('setting-convert-allow-cross-lang');
        if (crossCb) crossCb.checked = matchOpts.allowCrossLangArtist;
        const varCb = document.getElementById('setting-convert-allow-variant');
        if (varCb) varCb.checked = matchOpts.allowVariant;

        if (!container) return;
        const enabledMap = getEnabledMap();
        const aggMap = getAggregateMap();

        const capBadge = (supported, label, cls) => supported
            ? `<span class="song-tag ${cls}">${label}</span>`
            : `<span class="song-tag t-bg-track t-text-muted opacity-45 line-through">${label}</span>`;

        const renderSwitch = (checked, disabled, onchangeExpr, ariaLabel) => `
            <label class="relative inline-flex items-center ${disabled ? 'cursor-not-allowed opacity-45' : 'cursor-pointer'} flex-shrink-0">
                <input type="checkbox" class="sr-only peer" aria-label="${esc(ariaLabel)}"
                    ${checked ? 'checked' : ''}
                    ${disabled ? 'disabled' : ''}
                    onchange="${onchangeExpr}">
                <div class="w-9 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer dark:bg-gray-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-500 transition-all"></div>
            </label>`;

        const lyricBadge = (id) => {
            if (id === 'local') {
                return `<span class="song-tag t-badge-amber" title="优先读取本地同名 .lrc 与音频内嵌歌词，未命中时兜底开源词库">本地歌词</span>`;
            }
            if (id === 'ytm' || id === 'qishui') {
                return `<span class="song-tag t-badge-cyan" title="支持官方免登录原生时间轴歌词，未命中时兜底开源词库">官方歌词</span>`;
            }
            return `<span class="song-tag t-badge-rose" title="无官方免登录歌词接口，通过开源词库（LyricsPlus / LRCLIB）与国内源兜底解析">词库歌词</span>`;
        };

        container.innerHTML = state.sources.map(item => {
            const enabled = enabledMap[item.id] !== false;
            const inAgg = aggMap[item.id] === true;
            const statusHtml = item.available
                ? `<span class="text-[10px] px-1.5 py-0.5 rounded-md bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-medium">可用</span>`
                : `<span class="text-[10px] px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-600 dark:text-amber-400 font-medium" title="${esc(item.unavailableReason || '不可用')}">${item.requiresCredentials ? '未配置凭证' : '暂不可用'}</span>`;
            const note = !item.available && item.unavailableReason ? item.unavailableReason : (item.missingFieldsNote || '');
            return `
                <div class="px-3 py-2.5 rounded-lg t-bg-track border t-border-main flex flex-col justify-between gap-2">
                    <div class="space-y-1">
                        <div class="flex items-center justify-between gap-2 flex-wrap">
                            <div class="flex items-center flex-wrap gap-1.5 min-w-0">
                                <span class="text-xs font-bold t-text-main">${esc(item.name)}</span>
                                ${statusHtml}
                            </div>
                            <div class="flex items-center flex-wrap gap-1 shrink-0">
                                ${capBadge(item.capabilities.song, '歌曲', 't-badge-green')}
                                ${capBadge(item.capabilities.singer, '歌手', 't-badge-blue')}
                                ${capBadge(item.capabilities.album, '专辑', 't-badge-purple')}
                                ${lyricBadge(item.id)}
                            </div>
                        </div>
                        <p class="text-[11px] t-text-muted leading-snug">${esc(note)}</p>
                    </div>
                    <div class="pt-2 border-t t-border-main/60 flex items-center justify-end gap-4">
                        <div class="inline-flex items-center gap-2">
                            <span class="text-[11px] t-text-secondary">启用</span>
                            ${renderSwitch(enabled, false, `window.ExtendedSearch.toggleSource('${item.id}', this.checked)`, `启用 ${item.name}`)}
                        </div>
                        <div class="inline-flex items-center gap-2" title="开启后在「全网聚合」搜索时同步检索此源">
                            <span class="text-[11px] t-text-secondary ${!enabled ? 'opacity-45' : ''}">参与聚合</span>
                            ${renderSwitch(inAgg, !enabled, `window.ExtendedSearch.toggleAggregateSource('${item.id}', this.checked)`, `${item.name} 参与聚合`)}
                        </div>
                    </div>
                </div>
            `;
        }).join('');

        // 在扩展源列表下方展示本项目集成的开源词库与歌词兜底链路
        const parent = container.parentElement;
        if (parent) {
            let footer = document.getElementById('extended-lyric-sources-footer');
            if (!footer) {
                footer = document.createElement('div');
                footer.id = 'extended-lyric-sources-footer';
                footer.className = 'mt-3 px-3 py-2.5 rounded-lg t-bg-track/70 border t-border-main space-y-1.5';
                parent.appendChild(footer);
            }
            footer.innerHTML = `
                <div class="flex items-center justify-between gap-2 flex-wrap">
                    <span class="text-[11px] font-bold t-text-main flex items-center gap-1.5">
                        <i class="fas fa-align-left text-emerald-500 text-[10px]"></i>
                        <span>集成歌词库与兜底链路（免登录）</span>
                    </span>
                    <span class="text-[10px] t-text-muted">官方歌词 → LyricsPlus → LRCLIB → 国内 5 源兜底</span>
                </div>
                <div class="flex flex-wrap gap-1.5 text-[10px]">
                    <span class="px-2 py-0.5 rounded-md t-bg-main border t-border-main t-text-secondary" title="本地曲库未绑定平台或无在线歌词时，优先读取同名 .lrc 与内嵌歌词">
                        <strong class="t-text-main">本地歌词</strong> · 同名 .lrc / 音频内嵌
                    </span>
                    <span class="px-2 py-0.5 rounded-md t-bg-main border t-border-main t-text-secondary" title="YouTube Music 与汽水音乐支持官方免登录时间轴歌词">
                        <strong class="t-text-main">官方原生</strong> · YouTube Music / 汽水音乐
                    </span>
                    <span class="px-2 py-0.5 rounded-md t-bg-main border t-border-main t-text-secondary" title="YouLy+ 开源聚合词库，覆盖 Apple / Musixmatch / Spotify 时间轴歌词">
                        <strong class="t-text-main">LyricsPlus (YouLy+)</strong> · 多镜像时间轴词库
                    </span>
                    <span class="px-2 py-0.5 rounded-md t-bg-main border t-border-main t-text-secondary" title="lrclib.net 开源社区时间轴歌词库">
                        <strong class="t-text-main">LRCLIB</strong> · 开源社区 LRC 词库
                    </span>
                    <span class="px-2 py-0.5 rounded-md t-bg-main border t-border-main t-text-secondary" title="上述词库均未命中时，自动按歌名/歌手/时长检索国内 5 源歌词（含翻译）">
                        <strong class="t-text-main">国内 5 源兜底</strong> · 网易 / QQ / 酷狗 / 酷我 / 咪咕
                    </span>
                </div>
            `;
        }
    }

    function toggleSource(id, checked) {
        const next = { ...getEnabledMap(), [id]: Boolean(checked) };
        if (typeof window.updateSetting === 'function') {
            window.updateSetting('extendedSearchEnabledSources', next);
        }
        if (!checked) {
            const nextAgg = { ...getAggregateMap(), [id]: false };
            if (typeof window.updateSetting === 'function') {
                window.updateSetting('extendedSearchAggregateSources', nextAgg);
            }
        }
        renderSettingsPanel();
        syncSearchSourceDropdown();
    }

    function toggleAggregateSource(id, checked) {
        const next = { ...getAggregateMap(), [id]: Boolean(checked) };
        if (typeof window.updateSetting === 'function') {
            window.updateSetting('extendedSearchAggregateSources', next);
        }
        renderSettingsPanel();
    }

    async function refreshSources() {
        try {
            const res = await fetch(`/api/music/search/sources?appleCountry=${encodeURIComponent(getAppleCountry())}`, {
                headers: getAuthHeaders(),
            });
            if (!res.ok) return state.sources;
            const data = await res.json();
            if (Array.isArray(data?.extended) && data.extended.length) {
                const badgeMap = Object.fromEntries(DEFAULT_CATALOG.map(c => [c.id, c.badgeClass]));
                state.sources = data.extended.map(item => ({
                    ...item,
                    badgeClass: badgeMap[item.id] || 't-badge-blue',
                }));
                state.loaded = true;
            }
        } catch (err) {
            console.warn('[ExtendedSearch] Failed to load search sources:', err);
        }
        syncSearchSourceDropdown();
        renderSettingsPanel();
        return state.sources;
    }

    // ==================== 搜索页自动转源进度条 & 按需转源 ====================
    function isExtendedNonPlayable(song) {
        if (!song) return false;
        if (song.isLocal || song._localLibraryItem || song._localFilename || song.source === 'local') return false;
        return Boolean(song.needsConvert) || !PLAYABLE_DOMESTIC.has(song.source);
    }

    function needsDomesticMatch(song) {
        if (!song) return false;
        return Boolean(song.needsConvert) || !PLAYABLE_DOMESTIC.has(song.source);
    }

    function songNeedsAutoConvert(song) {
        if (!song || song._convertDone || song._convertFailed) return false;
        return needsDomesticMatch(song);
    }

    function songFailedAutoConvert(song) {
        return Boolean(song && !song._converting && song._convertFailed && needsDomesticMatch(song));
    }

    function findDomesticAlternate(song) {
        if (!song) return null;
        if (PLAYABLE_DOMESTIC.has(song.source) && !song.needsConvert && !song.isLocal) return song;
        const alts = Array.isArray(song._alternates) ? song._alternates : [];
        return alts.find(a => a && PLAYABLE_DOMESTIC.has(a.source) && !a.needsConvert && !a.isLocal) || null;
    }

    function getConvertOrder() {
        const s = getSettings();
        if (Array.isArray(s.discoverConvertOrder) && s.discoverConvertOrder.length) return s.discoverConvertOrder;
        if (Array.isArray(s.mergeSourcePriority) && s.mergeSourcePriority.length) return s.mergeSourcePriority;
        return ['tx', 'wy', 'kw', 'kg', 'mg'];
    }

    async function convertViaServer(song, { fallbackLocal = true, skipCache = false } = {}) {
        const res = await fetch('/api/music/discover/convert', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
            body: JSON.stringify({
                song,
                convertOrder: getConvertOrder(),
                fallbackLocal,
                skipCache,
                matchOptions: getMatchOptions(),
            }),
        });
        if (!res.ok) return null;
        const data = await res.json();
        return data?.song || null;
    }

    function updateSearchConvertProgressBar({ total, done, ok, fail, finished = false }) {
        const barEl = document.getElementById('search-convert-progress');
        if (!barEl) return;
        clearTimeout(state.convertHideTimer);
        if (!total) {
            barEl.classList.add('hidden');
            barEl.innerHTML = '';
            return;
        }
        const pct = Math.min(100, Math.round((done / total) * 100));
        barEl.classList.remove('hidden');
        const modeLabel = { strict: '严格', balanced: '平衡', loose: '宽松' }[getMatchOptions().mode] || '平衡';
        const statusIcon = finished
            ? '<i class="fas fa-check-circle text-emerald-500 text-xs"></i>'
            : '<i class="fas fa-circle-notch fa-spin text-emerald-500 text-xs"></i>';
        const statusText = finished
            ? `可播源匹配完成（${modeLabel}）· 成功 ${ok} 首${fail > 0 ? ` · 未匹配 ${fail} 首` : ''}`
            : `正在自动匹配可播音源（${modeLabel}）${done} / ${total}`;
        const detailText = finished
            ? `${pct}%`
            : `成功 ${ok}${fail > 0 ? ` · 未匹配 ${fail}` : ''} · ${pct}%`;
        const actionBtn = !finished
            ? `<button type="button" onclick="window.ExtendedSearch.cancelSearchAutoConvert()" class="ml-2 text-[10px] px-2 py-0.5 rounded-full border t-border-main t-text-muted hover:text-rose-500 transition-colors">停止</button>`
            : (fail > 0
                ? `<button type="button" onclick="window.ExtendedSearch.retrySearchAutoConvert()" class="ml-2 text-[10px] px-2 py-0.5 rounded-full border border-emerald-500/40 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 transition-colors">重试未匹配 (${fail})</button>`
                : '');
        barEl.innerHTML = `
            <div class="discover-convert-progress-wrap">
                <div class="flex items-center justify-between gap-2 text-[11px] mb-1.5">
                    <span class="flex items-center gap-1.5 font-medium t-text-main min-w-0 truncate">${statusIcon}<span class="truncate">${statusText}</span></span>
                    <span class="flex items-center shrink-0">
                        <span class="font-mono text-[10px] t-text-muted">${detailText}</span>
                        ${actionBtn}
                    </span>
                </div>
                <div class="discover-convert-progress-track">
                    <div class="discover-convert-progress-fill ${finished ? '' : 'is-active'}" style="width:${pct}%"></div>
                </div>
            </div>`;
        if (finished) {
            const token = state.convertToken;
            const scheduleAutoHide = () => {
                clearTimeout(state.convertHideTimer);
                state.convertHideTimer = setTimeout(() => {
                    if (state.convertToken === token) {
                        barEl.classList.add('hidden');
                    }
                }, 3000);
            };
            barEl.onmouseenter = () => clearTimeout(state.convertHideTimer);
            barEl.onmouseleave = () => {
                if (state.convertToken === token && !barEl.classList.contains('hidden')) {
                    scheduleAutoHide();
                }
            };
            if (!barEl.matches(':hover')) {
                scheduleAutoHide();
            }
        } else {
            barEl.onmouseenter = null;
            barEl.onmouseleave = null;
        }
    }

    function cancelSearchAutoConvert() {
        state.convertToken++;
        clearTimeout(state.convertHideTimer);
        if (Array.isArray(state.lastConvertSongs)) {
            state.lastConvertSongs.forEach((s, idx) => {
                if (s?._converting) {
                    delete s._converting;
                    patchSearchRowBadges(s, idx);
                }
            });
        }
        updateSearchConvertProgressBar({ total: 0, done: 0, ok: 0, fail: 0 });
    }

    function patchSearchRowBadges(song, index) {
        const row = document.getElementById(`gl-row-${index}`) || document.querySelector(`[data-artist-song-index="${index}"]`);
        if (!row) return false;
        const badges = row.querySelector('[data-rating-badges]');
        if (!badges) return false;
        const sourceHtml = typeof window.getSourceTags === 'function' ? window.getSourceTags(song) : '';
        const qualityHtml = typeof window.getQualityTags === 'function' ? window.getQualityTags(song) : '';
        const serverKey = window.ServerFileState ? window.ServerFileState.songKey(song) : '';
        badges.innerHTML = `${sourceHtml}${qualityHtml}<span class="flex-shrink-0 inline-flex items-center" data-server-badge="${esc(serverKey)}"></span>`;
        if (window.RatingManager?.attachTag) {
            window.RatingManager.attachTag(badges, song);
        }
        const mergedTrigger = badges.querySelector('.merged-sources-trigger');
        if (mergedTrigger && typeof window.openMergedSourcesModal === 'function') {
            mergedTrigger.onclick = (event) => {
                event.stopPropagation();
                window.openMergedSourcesModal(song, index);
            };
        }
        const menu = row.querySelector('.queue-actions');
        const popup = menu?.querySelector('.queue-actions-menu');
        if (popup) {
            const mergedCount = Array.isArray(song?._alternates) && song._alternates.length ? song._alternates.length + 1 : 0;
            let mergedBtn = popup.querySelector('[data-merged-sources]');
            if (mergedCount > 0) {
                if (!mergedBtn) {
                    mergedBtn = document.createElement('button');
                    mergedBtn.type = 'button';
                    mergedBtn.setAttribute('data-merged-sources', '');
                    popup.insertBefore(mergedBtn, popup.firstChild);
                }
                mergedBtn.textContent = `查看全部平台 (${mergedCount})`;
                mergedBtn.onclick = () => {
                    menu.open = false;
                    if (typeof window.openMergedSourcesModal === 'function') {
                        window.openMergedSourcesModal(song, index);
                    }
                };
            } else if (mergedBtn) {
                mergedBtn.remove();
            }
        }
        return true;
    }

    function mergeConvertedSong(song, converted, origDiscoverSource) {
        const localBackup = song?.isLocal ? {
            isLocal: true,
            url: song.url,
            _localLibraryItem: song._localLibraryItem,
            _localFilename: song._localFilename,
            _localFolder: song._localFolder,
            _localUser: song._localUser,
            _localQuality: song._localQuality,
            _localExt: song._localExt,
        } : null;
        Object.assign(song, converted, { _discoverSource: origDiscoverSource }, localBackup || {});
        delete song.needsConvert;
        delete song._convertFailed;
    }

    async function runSearchAutoConvert(songs, { retryFailed = false, onUpdate = null } = {}) {
        const token = ++state.convertToken;
        clearTimeout(state.convertHideTimer);
        state.lastConvertSongs = songs;
        state.lastConvertOnUpdate = onUpdate;

        const autoEnabled = getSettings().extendedSearchAutoConvert !== false;
        if ((!retryFailed && !autoEnabled) || !Array.isArray(songs) || !songs.length) {
            updateSearchConvertProgressBar({ total: 0, done: 0, ok: 0, fail: 0 });
            return { total: 0, done: 0, ok: 0, fail: 0 };
        }

        const pendingEntries = [];
        songs.forEach((song, idx) => {
            if (retryFailed ? songFailedAutoConvert(song) : songNeedsAutoConvert(song)) {
                pendingEntries.push({ song, idx });
            }
        });
        if (!pendingEntries.length) {
            updateSearchConvertProgressBar({ total: 0, done: 0, ok: 0, fail: 0 });
            return { total: 0, done: 0, ok: 0, fail: 0 };
        }

        for (const { song, idx } of pendingEntries) {
            delete song._convertFailed;
            delete song._convertDone;
            song._converting = true;
            patchSearchRowBadges(song, idx);
        }

        const total = pendingEntries.length;
        let done = 0;
        let ok = 0;
        let fail = 0;
        let cursor = 0;
        const fallbackLocal = getSettings().extendedSearchLocalFallback !== false;
        updateSearchConvertProgressBar({ total, done, ok, fail, finished: false });

        const concurrency = Math.min(4, total);
        const worker = async () => {
            while (cursor < total) {
                if (state.convertToken !== token) return;
                const entry = pendingEntries[cursor++];
                if (!entry) continue;
                const { song, idx } = entry;
                const origDiscoverSource = song._discoverSource || song.source;
                let succeeded = false;
                try {
                    const alt = findDomesticAlternate(song);
                    if (alt) {
                        mergeConvertedSong(song, alt, origDiscoverSource);
                        succeeded = true;
                    } else {
                        const converted = await convertViaServer(song, { fallbackLocal, skipCache: retryFailed });
                        if (state.convertToken !== token) return;
                        if (converted) {
                            mergeConvertedSong(song, converted, origDiscoverSource);
                            succeeded = true;
                        }
                    }
                } catch (_) {
                    if (state.convertToken !== token) return;
                }
                delete song._converting;
                song._convertDone = true;
                if (succeeded) {
                    ok++;
                } else {
                    song._convertFailed = true;
                    song.needsConvert = true;
                    fail++;
                }
                done++;
                updateSearchConvertProgressBar({ total, done, ok, fail, finished: done >= total });
                if (!patchSearchRowBadges(song, idx) && typeof onUpdate === 'function') {
                    onUpdate();
                }
            }
        };

        await Promise.all(Array.from({ length: concurrency }, worker));
        if (state.convertToken !== token) return { total, done, ok, fail, cancelled: true };
        updateSearchConvertProgressBar({ total, done, ok, fail, finished: true });
        return { total, done, ok, fail };
    }

    function retrySearchAutoConvert() {
        if (!Array.isArray(state.lastConvertSongs)) return;
        void runSearchAutoConvert(state.lastConvertSongs, {
            retryFailed: true,
            onUpdate: state.lastConvertOnUpdate,
        });
    }

    async function ensurePlayableForPlayback(song) {
        if (!isExtendedNonPlayable(song)) return song;
        const origDiscoverSource = song._discoverSource || song.source;
        const alt = findDomesticAlternate(song);
        if (alt) {
            Object.assign(song, alt, { _discoverSource: origDiscoverSource });
            delete song.needsConvert;
            return song;
        }
        const fallbackLocal = getSettings().extendedSearchLocalFallback !== false;
        const converted = await convertViaServer(song, { fallbackLocal });
        if (!converted) return null;
        Object.assign(song, converted, { _discoverSource: origDiscoverSource });
        delete song.needsConvert;
        delete song._convertFailed;
        return song;
    }

    /**
     * 洛雪客户端同步歌单仅支持国内 5 大音源（tx/wy/kg/kw/mg）。
     * 收藏前自动尝试转源至国内平台（不回退到未绑定本地文件）；转换失败则返回 null 禁止直接写入同步歌单。
     */
    async function ensureDomesticForCollection(song) {
        if (!song) return null;
        if (PLAYABLE_DOMESTIC.has(song.source) && !song.needsConvert) return song;
        const origDiscoverSource = song._discoverSource || song.source;
        const alt = findDomesticAlternate(song);
        if (alt) return { ...alt, _discoverSource: origDiscoverSource };
        const converted = await convertViaServer(song, { fallbackLocal: false });
        if (converted && PLAYABLE_DOMESTIC.has(converted.source) && !converted.isLocal) {
            mergeConvertedSong(song, converted, origDiscoverSource);
            return song;
        }
        return null;
    }

    function cancelSingerEnrich() {
        state.singerEnrichToken++;
    }

    function patchSingerCardInDom(singer) {
        if (!singer?.id || !singer?.source) return;
        const escAttr = (v) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(String(v)) : String(v).replace(/"/g, '\\"'));
        const card = document.querySelector(`#search-results [data-singer-id="${escAttr(singer.id)}"][data-singer-source="${escAttr(singer.source)}"]`);
        if (!card) return;
        if (singer.picUrl) {
            const img = card.querySelector('img[data-singer-avatar]');
            if (img && img.getAttribute('src') !== singer.picUrl) {
                img.src = singer.picUrl;
            }
        }
        const statsEl = card.querySelector('[data-singer-stats]');
        if (statsEl) {
            const albumSize = Number(singer.albumSize || 0);
            const musicSize = Number(singer.musicSize || 0);
            if (albumSize > 0 || musicSize > 0) {
                statsEl.classList.remove('hidden');
                statsEl.innerHTML = [
                    albumSize > 0 ? `<span class="song-tag t-badge-indigo border-indigo-200 dark:border-indigo-500/30 gap-1"><i class="fas fa-compact-disc text-[9px]"></i>${albumSize} 专辑</span>` : '',
                    musicSize > 0 ? `<span class="song-tag t-badge-cyan border-cyan-200 dark:border-cyan-500/30 gap-1"><i class="fas fa-music text-[9px]"></i>${musicSize} 单曲</span>` : '',
                ].filter(Boolean).join('');
            }
        }
    }

    async function enrichSingerCards(list) {
        const token = ++state.singerEnrichToken;
        if (!Array.isArray(list) || !list.length) return;
        const pending = list.filter(singer => {
            if (!singer?.id || !singer?.source || singer._enriched) return false;
            return !singer.picUrl || !Number(singer.albumSize) || !Number(singer.musicSize);
        });
        if (!pending.length) return;

        let cursor = 0;
        const concurrency = Math.min(2, pending.length);
        const worker = async () => {
            while (cursor < pending.length) {
                if (state.singerEnrichToken !== token) return;
                const singer = pending[cursor++];
                if (!singer) continue;
                const extra = buildExtraQueryParams(singer.source);
                const cacheKey = `${singer.source}:${singer.id}:${extra}`;
                let detail = state.singerDetailCache.get(cacheKey);
                if (!detail) {
                    try {
                        const res = await fetch(`/api/music/artistDetail?id=${encodeURIComponent(singer.id)}&source=${encodeURIComponent(singer.source)}${extra}`, {
                            headers: getAuthHeaders(),
                        });
                        if (res.ok) {
                            detail = await res.json();
                            if (detail) state.singerDetailCache.set(cacheKey, detail);
                        }
                    } catch (_) {
                        // ignore single card enrich failure
                    }
                }
                if (state.singerEnrichToken !== token) return;
                if (detail) {
                    if (!singer.picUrl && (detail.avatar || detail.picUrl)) singer.picUrl = detail.avatar || detail.picUrl;
                    if (!Number(singer.albumSize) && Number(detail.albumSize) > 0) singer.albumSize = Number(detail.albumSize);
                    if (!Number(singer.musicSize) && Number(detail.musicSize) > 0) singer.musicSize = Number(detail.musicSize);
                    if (!singer.desc && detail.desc) singer.desc = detail.desc;
                    patchSingerCardInDom(singer);
                }
                singer._enriched = true;
            }
        };
        await Promise.all(Array.from({ length: concurrency }, worker));
    }

    window.ExtendedSearch = {
        state,
        DEFAULT_CATALOG,
        MATCH_PRESETS,
        getMatchOptions,
        applyMatchModePreset,
        getSourceDescriptor,
        getSourceName,
        isExtendedSourceId,
        supportsType,
        getActiveAggregateSources,
        buildExtraQueryParams,
        syncSearchSourceDropdown,
        renderSettingsPanel,
        toggleSource,
        toggleAggregateSource,
        refreshSources,
        isExtendedNonPlayable,
        needsDomesticMatch,
        runSearchAutoConvert,
        cancelSearchAutoConvert,
        retrySearchAutoConvert,
        ensurePlayableForPlayback,
        ensureDomesticForCollection,
        enrichSingerCards,
        cancelSingerEnrich,
    };
})();
