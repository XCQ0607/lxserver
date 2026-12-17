/**
 * 现代化弹出式文件命名与下载子目录模板工作室 (Modal Studio)
 * - 独立大弹窗 2 栏布局，设置页仅保留精简摘要卡片 + 一键打开
 * - 基于 Pointer Events 的丝滑拖拽引擎：支持框内标签拖拽重排 & 从变量库直接拖入任意位置
 * - 支持按音乐平台（通用 / QQ / 网易云 / 酷狗 / 酷我 / 咪咕 / 本地）独立配置模板并写入 data.json
 * - 支持「可视化标签」与「自定义代码」双模式切换，内置 ? 语法说明与实时合法性校验
 * - 支持拉取用户真实已下载歌曲进行「原路径 → 新路径」直观对比预览，无真实文件时自动提供内置边界示例
 * - 支持用户自定义预设保存与管理（持久化至各用户 data.json）
 */
(function () {
    'use strict';

    const DIR_INPUT_ID = 'setting-server-download-dir-template';
    const FILE_INPUT_ID = 'setting-server-custom-naming-template';
    const PATTERN_SELECT_ID = 'setting-server-cache-naming';

    const BUILTIN_DIR_PRESETS = [
        { label: '不分子目录', template: '' },
        { label: '歌手/专辑', template: '{singer}/{albumName}' },
        { label: '歌手/专辑(兜底)', template: '{singer}/{albumName|单曲}' },
        { label: '仅按歌手', template: '{singer}' },
        { label: '平台名/歌手/专辑', template: '{platform}/{singer}/{albumName|单曲}' },
        { label: '歌手/年份-专辑', template: '{singer}/[{year} - ]{albumName|单曲}' },
    ];

    const BUILTIN_FILE_PRESETS = [
        { label: '歌名 - 歌手', template: '{name} - {singer}' },
        { label: '歌手 - 歌名', template: '{singer} - {name}' },
        { label: '仅歌名', template: '{name}' },
        { label: '音轨 - 歌名', template: '[{track} - ]{name}' },
        { label: '歌手 - 歌名 (音质)', template: '{singer} - {name}[ ({$upper:quality})]' },
        { label: '音轨 - 歌名 - 歌手', template: '[{track} - ]{name} - {singer}' },
    ];

    const NAMING_PATTERN_OPTIONS = [
        { value: 'standard', label: '标准 (Name_-_Singer_-_Source_-_ID_-_Quality)' },
        { value: 'simple', label: '简洁 (Name - Singer - Quality - Album)' },
        { value: 'singer_name_quality_album', label: '歌手-歌名-音质-专辑 (Singer - Name - Quality - Album)' },
        { value: 'singer_name', label: '歌手-歌名 (Singer - Name)' },
        { value: 'name_singer', label: '歌名-歌手 (Name - Singer)' },
        { value: 'custom', label: '自定义模板 (高级)' },
    ];

    const TONE_CLASSES = {
        indigo: 'nt-tone-indigo',
        blue: 'nt-tone-blue',
        sky: 'nt-tone-sky',
        violet: 'nt-tone-violet',
        fuchsia: 'nt-tone-fuchsia',
        emerald: 'nt-tone-emerald',
        teal: 'nt-tone-teal',
        cyan: 'nt-tone-cyan',
        amber: 'nt-tone-amber',
        orange: 'nt-tone-orange',
        rose: 'nt-tone-rose',
    };

    const CATEGORY_META = [
        { id: 'song', label: '歌曲信息', colorClass: 'text-indigo-600 dark:text-indigo-400' },
        { id: 'audio', label: '音质技术', colorClass: 'text-emerald-600 dark:text-emerald-400' },
        { id: 'source', label: '来源编号', colorClass: 'text-amber-600 dark:text-amber-400' },
    ];

    const state = {
        modalOpen: false,
        helpOpen: false,
        activeScope: 'default', // 'default' | 'tx' | 'wy' | 'kg' | 'kw' | 'mg' | 'local'
        activeMode: 'dir', // 'dir' | 'filename'
        rawMode: { dir: false, filename: false },
        selectedToken: { dir: -1, filename: -1 },
        savePresetOpen: { dir: false, filename: false },

        // Draft values while modal is open (synced to hidden inputs on save)
        draftDefault: {
            namingPattern: 'simple',
            customNamingTemplate: '{name} - {singer}',
            downloadDirTemplate: '',
        },
        platformTemplates: {}, // { tx: { enabled, namingPattern, customNamingTemplate, downloadDirTemplate }, ... }
        platformLoaded: false,

        // User presets from data.json
        userPresets: [],
        presetsLoaded: false,

        // Real library preview samples + built-in fallback
        realSamples: [],
        realRoots: [],
        syncInfo: { enabled: false, storageLocation: 'data', applyDirTemplate: false, playlistFolders: [] },
        realSamplesLoaded: false,
        syncApplyDirTemplate: false,
        syncStatusLoaded: false,
        totalMusicCount: 0,
        previewSourceTab: 'auto', // 'real' | 'builtin'
        previewTreeMode: 'after', // 'after' | 'before'
        previewFilter: 'all', // 'all' | 'playlist' | 'normal'
        paletteTab: 'common', // 'common' | 'song' | 'audio' | 'source' | 'all'
        collapsedFolders: new Set(),
        expandedSongKey: '',
        activeSampleKey: 'standard',

        // Undo / Redo history stack (up to 25 snapshots)
        history: [],
        historyIdx: -1,
        initialPlatformSnapshot: '',

        // Pointer drag state
        drag: null,
        lastUserKey: '',
    };

    const COMMON_PALETTE_KEYS = new Set(['name', 'singer', 'albumName', 'platform', 'year', 'track', 'quality', 'language', 'genre', 'ext']);

    function captureSnapshot() {
        return JSON.stringify({
            draftDefault: state.draftDefault,
            platformTemplates: state.platformTemplates,
        });
    }

    function pushHistory() {
        const snap = captureSnapshot();
        if (state.historyIdx >= 0 && state.history[state.historyIdx] === snap) return;
        state.history = state.history.slice(0, state.historyIdx + 1);
        state.history.push(snap);
        if (state.history.length > 25) state.history.shift();
        state.historyIdx = state.history.length - 1;
        updateUndoRedoButtons();
    }

    function applyHistoryAt(idx) {
        if (idx < 0 || idx >= state.history.length) return;
        try {
            const parsed = JSON.parse(state.history[idx]);
            state.draftDefault = parsed.draftDefault || state.draftDefault;
            state.platformTemplates = parsed.platformTemplates || {};
            state.historyIdx = idx;
            state.selectedToken = { dir: -1, filename: -1 };
            renderModalContent();
            renderSettingsSummaryCard();
        } catch (_) { /* ignore */ }
    }

    function undoHistory() {
        if (state.historyIdx > 0) applyHistoryAt(state.historyIdx - 1);
    }

    function redoHistory() {
        if (state.historyIdx >= 0 && state.historyIdx < state.history.length - 1) applyHistoryAt(state.historyIdx + 1);
    }

    function updateUndoRedoButtons() {
        const u = document.getElementById('nt-btn-undo');
        const r = document.getElementById('nt-btn-redo');
        if (u) u.disabled = state.historyIdx <= 0;
        if (r) r.disabled = state.historyIdx < 0 || state.historyIdx >= state.history.length - 1;
    }

    function getEngine() {
        return window.LxNamingTemplate;
    }

    function escapeHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function getAuthHeaders() {
        const headers = { 'Content-Type': 'application/json' };
        if (typeof window.getUserAuthHeaders === 'function') {
            Object.assign(headers, window.getUserAuthHeaders());
        }
        const adminPass = typeof localStorage !== 'undefined' ? localStorage.getItem('lx_admin_password') : '';
        if (adminPass) headers['x-frontend-auth'] = adminPass;
        return headers;
    }

    function getCurrentUserKey() {
        if (typeof localStorage !== 'undefined') {
            return localStorage.getItem('lx_sync_user') || '_open';
        }
        return '_open';
    }

    function getCurrentScopeConfig() {
        if (state.activeScope === 'default') {
            return {
                enabled: true,
                inherited: false,
                namingPattern: state.draftDefault.namingPattern,
                customNamingTemplate: state.draftDefault.customNamingTemplate,
                downloadDirTemplate: state.draftDefault.downloadDirTemplate,
            };
        }
        const ov = state.platformTemplates[state.activeScope];
        if (ov && ov.enabled) {
            return {
                enabled: true,
                inherited: false,
                namingPattern: ov.namingPattern || state.draftDefault.namingPattern,
                customNamingTemplate: ov.customNamingTemplate !== undefined ? ov.customNamingTemplate : state.draftDefault.customNamingTemplate,
                downloadDirTemplate: ov.downloadDirTemplate !== undefined ? ov.downloadDirTemplate : state.draftDefault.downloadDirTemplate,
            };
        }
        return {
            enabled: false,
            inherited: true,
            namingPattern: state.draftDefault.namingPattern,
            customNamingTemplate: state.draftDefault.customNamingTemplate,
            downloadDirTemplate: state.draftDefault.downloadDirTemplate,
        };
    }

    function updateCurrentScopeField(field, value) {
        if (state.activeScope === 'default') {
            state.draftDefault[field] = value;
            // Keep hidden settings inputs synced for compatibility
            if (field === 'namingPattern') {
                const sel = document.getElementById(PATTERN_SELECT_ID);
                if (sel) sel.value = value;
            } else if (field === 'customNamingTemplate') {
                const inp = document.getElementById(FILE_INPUT_ID);
                if (inp) inp.value = value;
            } else if (field === 'downloadDirTemplate') {
                const inp = document.getElementById(DIR_INPUT_ID);
                if (inp) inp.value = value;
            }
        } else {
            if (!state.platformTemplates[state.activeScope]) {
                state.platformTemplates[state.activeScope] = {
                    enabled: true,
                    namingPattern: state.draftDefault.namingPattern,
                    customNamingTemplate: state.draftDefault.customNamingTemplate,
                    downloadDirTemplate: state.draftDefault.downloadDirTemplate,
                };
            }
            state.platformTemplates[state.activeScope].enabled = true;
            state.platformTemplates[state.activeScope][field] = value;
        }
    }

    function getTemplateValue(mode) {
        const cfg = getCurrentScopeConfig();
        return mode === 'filename' ? (cfg.customNamingTemplate || '') : (cfg.downloadDirTemplate || '');
    }

    function setTemplateValue(mode, val) {
        updateCurrentScopeField(mode === 'filename' ? 'customNamingTemplate' : 'downloadDirTemplate', val);
    }

    function getTokens(mode) {
        const engine = getEngine();
        if (!engine) return [];
        return engine.parseTemplateToTokens(getTemplateValue(mode), mode === 'dir');
    }

    function commitTokens(mode, tokens, selectIdx) {
        const engine = getEngine();
        if (!engine) return;
        const serialized = engine.serializeTokensToTemplate(tokens, mode === 'dir');
        setTemplateValue(mode, serialized);
        if (typeof selectIdx === 'number') {
            state.selectedToken[mode] = selectIdx;
        } else if (state.selectedToken[mode] >= tokens.length) {
            state.selectedToken[mode] = -1;
        }
        pushHistory();
        renderModalContent();
        renderSettingsSummaryCard();
    }

    // =========================================================================
    // 1. 数据加载（用户预设、分平台模板、真实已下载曲库示例）
    // =========================================================================

    async function loadAllRemoteData(force = false) {
        const userKey = getCurrentUserKey();
        const userChanged = state.lastUserKey !== userKey;
        if (userChanged) {
            state.presetsLoaded = false;
            state.platformLoaded = false;
            state.realSamplesLoaded = false;
            state.lastUserKey = userKey;
        }

        const headers = getAuthHeaders();
        const tasks = [];

        if (force || !state.presetsLoaded) {
            tasks.push(
                fetch('/api/music/naming-presets', { headers })
                    .then((r) => (r.ok ? r.json() : null))
                    .then((d) => {
                        if (d?.success && Array.isArray(d.presets)) {
                            state.userPresets = d.presets;
                            state.presetsLoaded = true;
                        }
                    })
                    .catch(() => { /* ignore */ })
            );
        }

        if (force || !state.platformLoaded) {
            tasks.push(
                fetch('/api/music/naming-platform-templates', { headers })
                    .then((r) => (r.ok ? r.json() : null))
                    .then((d) => {
                        if (d?.success && d.platformTemplates && typeof d.platformTemplates === 'object') {
                            state.platformTemplates = d.platformTemplates;
                            state.platformLoaded = true;
                        }
                    })
                    .catch(() => { /* ignore */ })
            );
        }

        if (force || !state.syncStatusLoaded) {
            tasks.push(
                fetch('/api/user/sync-download/status', { headers })
                    .then((r) => (r.ok ? r.json() : null))
                    .then((d) => {
                        if (d && d.success) {
                            const syncDl = d.data?.syncDownload ?? d.syncDownload;
                            state.syncApplyDirTemplate = Boolean(syncDl?.applyDirTemplate);
                            state.syncStatusLoaded = true;
                        }
                    })
                    .catch(() => { /* ignore */ })
            );
        }

        if (force || !state.realSamplesLoaded) {
            tasks.push(
                fetch('/api/music/naming-preview-samples', { headers })
                    .then((r) => (r.ok ? r.json() : null))
                    .then((d) => {
                        if (d?.success && Array.isArray(d.samples)) {
                            state.realSamples = d.samples;
                            state.realRoots = Array.isArray(d.roots) ? d.roots : [];
                            if (d.syncInfo && typeof d.syncInfo === 'object') {
                                state.syncInfo = d.syncInfo;
                            }
                            state.totalMusicCount = Number(d.totalMusicCount || d.samples.length);
                            state.realSamplesLoaded = true;
                            if (state.previewSourceTab === 'auto') {
                                if (state.realSamples.length > 0) {
                                    state.previewSourceTab = 'real';
                                    state.activeSampleKey = state.realSamples[0].key;
                                } else {
                                    state.previewSourceTab = 'builtin';
                                    state.activeSampleKey = 'standard';
                                }
                            }
                        }
                    })
                    .catch(() => { /* ignore */ })
            );
        }

        await Promise.all(tasks);
        renderSettingsSummaryCard();
        if (state.modalOpen) renderModalContent();
    }

    // =========================================================================
    // 2. 设置面板内的精简摘要卡片（不再塞满整个设置区）
    // =========================================================================

    function pullDraftFromSettingsInputs() {
        const engine = getEngine();
        const sel = document.getElementById(PATTERN_SELECT_ID);
        const fileInp = document.getElementById(FILE_INPUT_ID);
        const dirInp = document.getElementById(DIR_INPUT_ID);
        state.draftDefault.namingPattern = engine
            ? engine.normalizeNamingPattern(sel?.value || window.settings?.serverCacheNamingPattern)
            : (sel?.value || 'simple');
        state.draftDefault.customNamingTemplate = (fileInp && fileInp.value)
            || window.settings?.serverCacheCustomNamingTemplate
            || (engine ? engine.DEFAULT_CUSTOM_TEMPLATE : '{name} - {singer}');
        state.draftDefault.downloadDirTemplate = dirInp
            ? dirInp.value
            : (window.settings?.serverDownloadDirTemplate || '');
    }

    function renderMiniTokensHtml(templateStr, isDirMode) {
        const engine = getEngine();
        if (!engine) return escapeHtml(templateStr);
        const tokens = engine.parseTemplateToTokens(templateStr, isDirMode);
        if (!tokens.length) {
            return `<span class="text-[11px] t-text-muted italic">${isDirMode ? '不分子目录（平铺保存）' : '未设置'}</span>`;
        }
        return tokens.map((tok) => {
            if (tok.type === 'sep') return `<span class="nt-mini-sep">/</span>`;
            if (tok.type === 'text') return `<span class="nt-mini-text">${escapeHtml(tok.value)}</span>`;
            const def = engine.getVariableDef(tok.key);
            const tone = TONE_CLASSES[def?.tone] || 'nt-tone-indigo';
            const suffix = tok.fallback ? `|${tok.fallback}` : '';
            return `<span class="nt-mini-pill ${tone}">${escapeHtml(def ? def.label : tok.key)}${suffix ? `<em class="opacity-75 not-italic">${escapeHtml(suffix)}</em>` : ''}</span>`;
        }).join('');
    }

    function renderSettingsSummaryCard() {
        const card = document.getElementById('nt-summary-preview-body');
        if (!card) return;
        const engine = getEngine();
        if (!engine) return;

        pullDraftFromSettingsInputs();
        const pat = state.draftDefault.namingPattern;
        const patOpt = NAMING_PATTERN_OPTIONS.find((o) => o.value === pat);
        const enabledPlatforms = Object.entries(state.platformTemplates || {})
            .filter(([, cfg]) => cfg && cfg.enabled)
            .map(([k]) => engine.getPlatformDisplayName(k));

        const sample = (state.realSamples[0]) || engine.PREVIEW_SAMPLES[0];
        const ctx = engine.extractTemplateContext(sample.song, sample.song.quality);
        const renderedDir = engine.renderSubDirTemplate(state.draftDefault.downloadDirTemplate, ctx);
        const renderedBase = engine.renderEffectiveFileName(sample.song, sample.song.quality, state.draftDefault);
        const ext = sample.ext || sample.song.ext || 'flac';
        const user = getCurrentUserKey() === '_open' ? '用户' : getCurrentUserKey();
        const fullPreview = renderedDir
            ? `music/${user}/${renderedDir}/${renderedBase}.${ext}`
            : `music/${user}/${renderedBase}.${ext}`;

        card.innerHTML = `
            <div class="space-y-2">
                <div class="flex items-center justify-between gap-2 flex-wrap">
                    <div class="flex items-center gap-1.5 flex-wrap">
                        <span class="text-[11px] font-semibold t-text-muted">下载子目录:</span>
                        <div class="flex items-center gap-1 flex-wrap">${renderMiniTokensHtml(state.draftDefault.downloadDirTemplate, true)}</div>
                    </div>
                    ${enabledPlatforms.length ? `
                        <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-violet-500/12 text-violet-700 dark:text-violet-300 border border-violet-500/25">
                            <i class="fas fa-layer-group text-[9px]"></i>已启用 ${enabledPlatforms.length} 个平台独立规则
                        </span>` : ''}
                </div>
                <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="text-[11px] font-semibold t-text-muted">文件命名:</span>
                    ${pat === 'custom'
                ? `<div class="flex items-center gap-1 flex-wrap">${renderMiniTokensHtml(state.draftDefault.customNamingTemplate, false)}</div>`
                : `<span class="text-[11px] font-medium t-text-main">${escapeHtml(patOpt?.label || pat)}</span>`}
                </div>
                <div class="px-2.5 py-1.5 rounded-lg bg-white/80 dark:bg-gray-950/60 border t-border-main/60 font-mono text-[10.5px] t-text-muted truncate" title="${escapeHtml(fullPreview)}">
                    <i class="fas fa-folder-open text-emerald-500 mr-1.5"></i>${escapeHtml(fullPreview)}
                </div>
            </div>
        `;
    }

    // =========================================================================
    // 3. 弹出式大弹窗工作室 (Modal Studio)
    // =========================================================================

    function ensureModalElement() {
        let modal = document.getElementById('nt-studio-modal');
        if (modal) return modal;

        modal = document.createElement('div');
        modal.id = 'nt-studio-modal';
        modal.dataset.playerDialog = '';
        modal.className = 'fixed inset-0 z-[9900] hidden items-center justify-center p-2 sm:p-4';
        modal.innerHTML = `
            <div class="nt-modal-backdrop absolute inset-0 bg-black/60 backdrop-blur-sm" id="nt-modal-backdrop"></div>
            <div class="nt-modal-dialog relative z-10 w-full max-w-5xl max-h-[92vh] flex flex-col rounded-2xl overflow-hidden border t-border-main shadow-2xl t-bg-panel">
                <!-- Header -->
                <div class="nt-modal-header px-4 sm:px-5 py-3.5 border-b t-border-main flex items-center justify-between gap-3 shrink-0">
                    <div class="flex items-center gap-2.5 min-w-0">
                        <div class="w-8 h-8 rounded-xl bg-gradient-to-br from-emerald-500 to-teal-500 text-white flex items-center justify-center shadow-sm shrink-0">
                            <i class="fas fa-wand-magic-sparkles text-xs"></i>
                        </div>
                        <div class="min-w-0">
                            <div class="flex items-center gap-2 flex-wrap">
                                <h3 class="text-sm font-bold t-text-main truncate">文件命名与下载目录模板配置</h3>
                                <button type="button" id="nt-syntax-help-btn" class="nt-help-pill" title="查看自定义模板语法与校验说明">
                                    <i class="fas fa-question-circle text-[10px]"></i> 语法说明
                                </button>
                            </div>
                            <p class="text-[11px] t-text-muted truncate">拖拽变量构建路径 · 点击标签配置兜底/大小写/省略 · 支持按音乐平台分别设置</p>
                        </div>
                    </div>
                    <div class="flex items-center gap-1.5 shrink-0">
                        <button type="button" id="nt-btn-undo" disabled class="nt-tb-btn !px-2 !py-1.5 disabled:opacity-40" title="撤销 (Ctrl+Z)">
                            <i class="fas fa-undo-alt text-[10px]"></i>
                        </button>
                        <button type="button" id="nt-btn-redo" disabled class="nt-tb-btn !px-2 !py-1.5 disabled:opacity-40" title="重做 (Ctrl+Y)">
                            <i class="fas fa-redo-alt text-[10px]"></i>
                        </button>
                        <button type="button" id="nt-modal-close-btn" class="w-8 h-8 rounded-xl flex items-center justify-center t-text-muted hover:t-text-main hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors cursor-pointer" aria-label="关闭">
                            <i class="fas fa-times text-sm"></i>
                        </button>
                    </div>
                </div>

                <!-- Collapsible Syntax Guide (?) -->
                <div id="nt-syntax-help-drawer" class="hidden px-4 sm:px-5 py-3 border-b t-border-main bg-sky-50/70 dark:bg-sky-950/30 text-[11px] leading-relaxed shrink-0">
                    <div class="flex items-start justify-between gap-3">
                        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 flex-1">
                            <div class="nt-help-card">
                                <div class="font-bold t-text-main mb-0.5"><code class="nt-help-code">{变量}</code> 基础变量</div>
                                <div class="t-text-muted">如 <code>{singer}</code>、<code>{albumName}</code>、<code>{year}</code>；支持拖入或点击自动插入。</div>
                            </div>
                            <div class="nt-help-card">
                                <div class="font-bold t-text-main mb-0.5"><code class="nt-help-code">{变量|兜底}</code> 缺失兜底</div>
                                <div class="t-text-muted">某平台字段为空时自动使用兜底词，如 <code>{albumName|单曲}</code>、<code>{year|未知年份}</code>。</div>
                            </div>
                            <div class="nt-help-card">
                                <div class="font-bold t-text-main mb-0.5"><code class="nt-help-code">[前缀{变量}后缀]</code> 条件省略</div>
                                <div class="t-text-muted">变量为空时连同前后缀整块隐藏，如 <code>[{track} - ]{name}</code> 无音轨时不留多余横杠。</div>
                            </div>
                            <div class="nt-help-card">
                                <div class="font-bold t-text-main mb-0.5"><code class="nt-help-code">{$upper:变量}</code> 大小写</div>
                                <div class="t-text-muted"><code>$upper:</code> 转大写（如 <code>FLAC</code>），<code>$lower:</code> 转小写。</div>
                            </div>
                            <div class="nt-help-card">
                                <div class="font-bold t-text-main mb-0.5"><code class="nt-help-code">/</code> 多级子目录</div>
                                <div class="t-text-muted">仅目录模板可用 <code>/</code> 划分最多 5 级目录；空目录段会自动折叠，不会出现空文件夹。</div>
                            </div>
                            <div class="nt-help-card">
                                <div class="font-bold t-text-main mb-0.5"><i class="fas fa-shield-alt text-emerald-500 mr-1"></i>自动清洗与校验</div>
                                <div class="t-text-muted"><code>AC/DC</code>、<code>: ? *</code> 等非法字符自动清洗为 <code>_</code>；花括号/方括号未闭合或路径越界将拦截保存。</div>
                            </div>
                        </div>
                        <button type="button" id="nt-syntax-help-close" class="nt-inspector-close shrink-0" title="收起说明">&times;</button>
                    </div>
                </div>

                <!-- Platform Scope Tabs -->
                <div id="nt-platform-tabs-bar" class="px-4 sm:px-5 py-2.5 border-b t-border-main bg-gray-50/70 dark:bg-gray-900/40 flex items-center gap-1.5 overflow-x-auto shrink-0"></div>

                <!-- Main 2-Column Scrollable Body -->
                <div class="flex-1 overflow-y-auto p-4 sm:p-5">
                    <div id="nt-platform-override-banner" class="hidden mb-4"></div>
                    <div class="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start" id="nt-studio-columns">
                        <!-- Left Column: Template Composers (7 cols) -->
                        <div class="lg:col-span-7 space-y-4" id="nt-studio-left-col"></div>

                        <!-- Right Column: Variable Palette + Real File Preview (5 cols) -->
                        <div class="lg:col-span-5 space-y-4 lg:sticky lg:top-0" id="nt-studio-right-col"></div>
                    </div>
                </div>

                <!-- Footer -->
                <div class="px-4 sm:px-5 py-3 border-t t-border-main bg-gray-50/80 dark:bg-gray-900/60 flex items-center justify-between gap-2 flex-wrap shrink-0">
                    <div class="flex items-center gap-2.5 flex-wrap min-w-0">
                        <button type="button" id="nt-modal-reset-default" class="nt-tb-btn !px-2.5 !py-1 shrink-0" title="恢复跟随系统默认模板">
                            <i class="fas fa-undo text-[9px]"></i> 恢复系统默认
                        </button>
                        <div id="nt-modal-footer-status" class="text-[11px] t-text-muted flex items-center gap-1.5 min-w-0">
                            <i class="fas fa-info-circle text-sky-500"></i>
                            <span>仅作用于下载目录 <code class="font-mono text-[10px]">music/</code> 与缓存目录，不触碰外部自定义目录。</span>
                        </div>
                    </div>
                    <div class="flex items-center gap-2">
                        <button type="button" id="nt-modal-cancel-btn" class="px-3.5 py-1.5 rounded-xl text-xs font-semibold t-text-muted hover:t-text-main bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 transition-colors cursor-pointer">
                            取消
                        </button>
                        <button type="button" id="nt-modal-save-btn" class="px-4 py-1.5 rounded-xl text-xs font-bold text-white bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-600 hover:to-teal-600 shadow-md shadow-emerald-500/20 active:scale-95 transition-all cursor-pointer flex items-center gap-1.5">
                            <i class="fas fa-check text-[10px]"></i>
                            <span>保存并应用全部模板</span>
                        </button>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(modal);

        modal.querySelector('#nt-modal-backdrop')?.addEventListener('click', closeModal);
        modal.querySelector('#nt-modal-close-btn')?.addEventListener('click', closeModal);
        modal.querySelector('#nt-modal-cancel-btn')?.addEventListener('click', closeModal);
        modal.querySelector('#nt-btn-undo')?.addEventListener('click', undoHistory);
        modal.querySelector('#nt-btn-redo')?.addEventListener('click', redoHistory);
        modal.querySelector('#nt-syntax-help-btn')?.addEventListener('click', () => {
            state.helpOpen = !state.helpOpen;
            modal.querySelector('#nt-syntax-help-drawer')?.classList.toggle('hidden', !state.helpOpen);
        });
        modal.querySelector('#nt-syntax-help-close')?.addEventListener('click', () => {
            state.helpOpen = false;
            modal.querySelector('#nt-syntax-help-drawer')?.classList.add('hidden', true);
        });
        modal.querySelector('#nt-modal-reset-default')?.addEventListener('click', async () => {
            if (!window.confirm('确定要清除个人自定义模板并恢复跟随系统默认吗？')) return;
            if (typeof window.resetNamingTemplatesToSystemDefault === 'function') {
                await window.resetNamingTemplatesToSystemDefault();
                pullDraftFromSettingsInputs();
                state.activeScope = 'default';
                pushHistory();
                renderModalContent();
                renderSettingsSummaryCard();
            }
        });
        modal.querySelector('#nt-modal-save-btn')?.addEventListener('click', saveAllFromModal);

        // Escape / Ctrl+Z / Ctrl+Y shortcuts
        document.addEventListener('keydown', (e) => {
            if (!state.modalOpen) return;
            if (e.key === 'Escape') {
                closeModal();
                return;
            }
            const tag = (e.target && e.target.tagName) || '';
            if (tag === 'INPUT' || tag === 'TEXTAREA') return;
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                if (e.shiftKey) redoHistory();
                else undoHistory();
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
                e.preventDefault();
                redoHistory();
            }
        });

        return modal;
    }

    function openModal(initialScope) {
        pullDraftFromSettingsInputs();
        if (initialScope) state.activeScope = initialScope;
        state.selectedToken = { dir: -1, filename: -1 };
        state.savePresetOpen = { dir: false, filename: false };
        state.history = [];
        state.historyIdx = -1;
        state.initialPlatformSnapshot = JSON.stringify(state.platformTemplates || {});
        const modal = ensureModalElement();
        state.modalOpen = true;
        modal.classList.remove('hidden');
        modal.classList.add('flex');
        pushHistory();
        renderModalContent();
        loadAllRemoteData(true).then(() => {
            state.initialPlatformSnapshot = JSON.stringify(state.platformTemplates || {});
        });
    }

    function closeModal() {
        window.CustomSelectManager?.closeAll?.();
        const modal = document.getElementById('nt-studio-modal');
        if (modal) {
            modal.classList.add('hidden');
            modal.classList.remove('flex');
        }
        state.modalOpen = false;
        cleanupPointerDrag();
    }

    // =========================================================================
    // 4. 渲染弹窗内部各区块
    // =========================================================================

    function renderModalContent() {
        if (!state.modalOpen) return;
        renderPlatformTabs();
        renderPlatformOverrideBanner();
        renderLeftColumn();
        renderRightColumn();
        updateModalSaveState();
    }

    function renderPlatformTabs() {
        const bar = document.getElementById('nt-platform-tabs-bar');
        const engine = getEngine();
        if (!bar || !engine) return;

        bar.innerHTML = engine.PLATFORM_LIST.map((p) => {
            const isActive = state.activeScope === p.key;
            const hasOverride = p.key !== 'default' && Boolean(state.platformTemplates?.[p.key]?.enabled);
            return `
                <button type="button" class="nt-platform-tab ${isActive ? 'is-active' : ''}" data-nt-scope="${escapeHtml(p.key)}">
                    <span>${escapeHtml(p.label)}</span>
                    ${hasOverride ? `<span class="nt-tab-dot" title="已启用独立模板"></span>` : ''}
                </button>`;
        }).join('');

        bar.querySelectorAll('[data-nt-scope]').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.activeScope = btn.getAttribute('data-nt-scope') || 'default';
                state.selectedToken = { dir: -1, filename: -1 };
                state.savePresetOpen = { dir: false, filename: false };
                // Auto-match a preview sample from this platform if available!
                if (state.activeScope !== 'default') {
                    const realMatch = state.realSamples.find((s) => String(s.song?.source || '').toLowerCase() === state.activeScope);
                    if (realMatch) {
                        state.previewSourceTab = 'real';
                        state.activeSampleKey = realMatch.key;
                    } else {
                        const builtinMatch = engine.PREVIEW_SAMPLES.find((s) => s.platformBadge === state.activeScope);
                        if (builtinMatch) {
                            state.previewSourceTab = 'builtin';
                            state.activeSampleKey = builtinMatch.key;
                        }
                    }
                }
                renderModalContent();
            });
        });
    }

    function renderPlatformOverrideBanner() {
        const banner = document.getElementById('nt-platform-override-banner');
        const engine = getEngine();
        if (!banner || !engine) return;

        if (state.activeScope === 'default') {
            banner.classList.add('hidden');
            banner.innerHTML = '';
            return;
        }

        const pInfo = engine.PLATFORM_LIST.find((p) => p.key === state.activeScope);
        const pLabel = pInfo ? pInfo.label : state.activeScope;
        const cfg = getCurrentScopeConfig();

        banner.classList.remove('hidden');
        banner.innerHTML = `
            <div class="flex items-center justify-between gap-3 flex-wrap px-3.5 py-2.5 rounded-xl border ${cfg.enabled ? 'border-emerald-500/35 bg-emerald-500/8' : 'border-slate-300/60 dark:border-slate-700/60 bg-slate-50/70 dark:bg-slate-900/40'}">
                <div class="min-w-0">
                    <div class="text-xs font-bold t-text-main flex items-center gap-1.5">
                        <i class="fas ${cfg.enabled ? 'fa-check-circle text-emerald-500' : 'fa-link text-sky-500'}"></i>
                        <span>${escapeHtml(pLabel)} 独立模板规则</span>
                    </div>
                    <div class="text-[11px] t-text-muted mt-0.5">
                        ${cfg.enabled
                ? `下载或整理来自 ${escapeHtml(pLabel)} 的歌曲时，优先使用下方专属规则；右侧变量库已按 ${escapeHtml(pLabel)} 实际支持字段高亮。`
                : `当前继承「通用默认」规则。开启独立规则后，可针对 ${escapeHtml(pLabel)} 可用字段单独定制目录和命名。`}
                    </div>
                </div>
                <label class="relative inline-flex items-center cursor-pointer shrink-0">
                    <input type="checkbox" id="nt-platform-enable-toggle" class="sr-only peer" ${cfg.enabled ? 'checked' : ''}>
                    <div class="w-10 h-5 bg-gray-200 dark:bg-gray-700 rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-500"></div>
                </label>
            </div>
        `;

        banner.querySelector('#nt-platform-enable-toggle')?.addEventListener('change', (e) => {
            const checked = !!e.target.checked;
            if (!state.platformTemplates[state.activeScope]) {
                state.platformTemplates[state.activeScope] = {
                    enabled: checked,
                    namingPattern: state.draftDefault.namingPattern,
                    customNamingTemplate: state.draftDefault.customNamingTemplate,
                    downloadDirTemplate: state.draftDefault.downloadDirTemplate,
                };
            } else {
                state.platformTemplates[state.activeScope].enabled = checked;
            }
            renderModalContent();
        });
    }

    function renderComposerSectionHtml(mode, cfg, disabled) {
        const engine = getEngine();
        const isDir = mode === 'dir';
        const isRaw = !!state.rawMode[mode];
        const isActive = state.activeMode === mode;
        const accent = isDir ? 'teal' : 'indigo';
        const rawVal = isDir ? (cfg.downloadDirTemplate || '') : (cfg.customNamingTemplate || '');
        const tokens = engine ? engine.parseTemplateToTokens(rawVal, isDir) : [];
        const selectedIdx = state.selectedToken[mode];

        const tokensHtml = tokens.length ? tokens.map((tok, idx) => {
            const isSel = idx === selectedIdx && !disabled;
            if (tok.type === 'sep') {
                return `
                    <span class="nt-token nt-token-sep ${isSel ? 'is-selected' : ''}" data-nt-mode="${mode}" data-nt-idx="${idx}" title="按住拖动可调整位置">
                        <span class="nt-sep-slash">/</span>
                        ${disabled ? '' : `<button type="button" class="nt-token-remove" data-nt-remove="${idx}" data-nt-mode="${mode}" aria-label="移除">&times;</button>`}
                    </span>`;
            }
            if (tok.type === 'text') {
                return `
                    <span class="nt-token nt-token-text ${isSel ? 'is-selected' : ''}" data-nt-mode="${mode}" data-nt-idx="${idx}" title="点击修改文本 · 按住拖动排序">
                        <span class="nt-token-text-val">${escapeHtml(tok.value.replace(/ /g, '␣'))}</span>
                        ${disabled ? '' : `<button type="button" class="nt-token-remove" data-nt-remove="${idx}" data-nt-mode="${mode}" aria-label="移除">&times;</button>`}
                    </span>`;
            }
            const def = engine ? engine.getVariableDef(tok.key) : null;
            const toneClass = tok.unknown ? 'nt-tone-danger' : (TONE_CLASSES[def?.tone] || 'nt-tone-indigo');
            const label = def ? def.label : tok.key;
            const badges = [];
            if (tok.unknown) badges.push(`<span class="nt-pill-badge nt-badge-danger">?</span>`);
            if (tok.fallback) badges.push(`<span class="nt-pill-badge nt-badge-fallback">|${escapeHtml(tok.fallback)}</span>`);
            if (tok.transform === 'upper') badges.push(`<span class="nt-pill-badge nt-badge-case">AA</span>`);
            else if (tok.transform === 'lower') badges.push(`<span class="nt-pill-badge nt-badge-case">aa</span>`);
            if (tok.optional) badges.push(`<span class="nt-pill-badge nt-badge-opt">空省</span>`);

            return `
                <span class="nt-token nt-token-var ${toneClass} ${isSel ? 'is-selected' : ''}" data-nt-mode="${mode}" data-nt-idx="${idx}" title="点击配置兜底/大小写/省略 · 按住拖动排序">
                    <i class="fas fa-grip-vertical nt-token-grip"></i>
                    <span class="nt-token-label">${escapeHtml(label)}</span>
                    ${badges.join('')}
                    ${disabled ? '' : `<button type="button" class="nt-token-remove" data-nt-remove="${idx}" data-nt-mode="${mode}" aria-label="移除">&times;</button>`}
                </span>`;
        }).join('') : `<span class="nt-empty-hint"><i class="fas fa-hand-pointer text-[10px] opacity-70"></i>${isDir ? '当前不分子目录 — 点击或从右侧拖入变量标签' : '点击或从右侧拖入变量标签构建文件名'}</span>`;

        const validation = engine
            ? (isDir ? engine.validateDirTemplate(rawVal) : engine.validateNamingTemplate(rawVal))
            : { valid: true, warnings: [] };

        const builtins = isDir ? BUILTIN_DIR_PRESETS : BUILTIN_FILE_PRESETS;
        const customList = state.userPresets.filter((p) => p.type === mode);
        const normVal = engine
            ? (isDir ? engine.normalizeDownloadDirTemplate(rawVal) : engine.normalizeCustomNamingTemplate(rawVal))
            : rawVal.trim();
        const suggestedName = engine ? engine.suggestPresetName(rawVal, isDir) : '我的预设';

        return `
            <div class="nt-section-card ${disabled ? 'opacity-60 pointer-events-none select-none' : ''}">
                <div class="flex items-center justify-between gap-2 flex-wrap mb-2">
                    <div class="text-xs font-bold t-text-main flex items-center gap-1.5">
                        <i class="fas ${isDir ? 'fa-folder-tree text-teal-500' : 'fa-file-signature text-indigo-500'}"></i>
                        <span>${isDir ? '下载保存子目录模板' : '自定义文件命名模板'}</span>
                    </div>
                    <div class="nt-mode-switch">
                        <button type="button" class="nt-mode-btn ${!isRaw ? 'is-active' : ''}" data-nt-mode-switch="${mode}" data-nt-raw="0">可视化标签</button>
                        <button type="button" class="nt-mode-btn ${isRaw ? 'is-active' : ''}" data-nt-mode-switch="${mode}" data-nt-raw="1">自定义代码</button>
                    </div>
                </div>

                <div class="nt-composer-wrap ${isActive ? 'is-active' : ''}" data-nt-accent="${accent}" data-nt-drop-zone="${mode}">
                    ${!isRaw ? `
                        <div class="nt-composer-tokens" id="nt-modal-tokens-${mode}" data-nt-drop-zone="${mode}">
                            ${tokensHtml}
                        </div>
                    ` : `
                        <div class="p-2.5 space-y-1.5">
                            <input type="text" id="nt-modal-raw-${mode}" value="${escapeHtml(rawVal)}"
                                autocomplete="off" spellcheck="false"
                                placeholder="${isDir ? '例如 {singer}/[{year} - ]{albumName|单曲}' : '例如 [{track} - ]{name} - {singer}'}"
                                class="w-full px-2.5 py-2 rounded-lg text-xs font-mono t-text-main bg-white dark:bg-gray-950 border t-border-main focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500">
                            <div class="flex items-center justify-between gap-2 text-[10.5px]" id="nt-raw-status-${mode}">
                                ${!validation.valid
                ? `<span class="text-red-600 dark:text-red-400 font-medium"><i class="fas fa-times-circle mr-1"></i>${escapeHtml(validation.error)}</span>`
                : (validation.warnings?.length
                    ? `<span class="text-amber-600 dark:text-amber-400"><i class="fas fa-exclamation-triangle mr-1"></i>${escapeHtml(validation.warnings[0])}</span>`
                    : `<span class="text-emerald-600 dark:text-emerald-400"><i class="fas fa-check-circle mr-1"></i>语法校验通过</span>`)}
                                <span class="t-text-muted font-mono">${rawVal.length}/300</span>
                            </div>
                        </div>
                    `}
                    <div class="nt-composer-toolbar">
                        <div class="flex items-center gap-1 flex-wrap">
                            ${isDir ? `<button type="button" class="nt-tb-btn" data-nt-quick-sep="${mode}" data-nt-kind="sep"><i class="fas fa-folder-plus text-[9px] text-teal-500"></i> + / 下级目录</button>` : ''}
                            <button type="button" class="nt-tb-btn" data-nt-quick-sep="${mode}" data-nt-kind="text" data-nt-val=" - ">+ " - "</button>
                            <button type="button" class="nt-tb-btn" data-nt-quick-sep="${mode}" data-nt-kind="text" data-nt-val="_">+ "_"</button>
                            ${!isDir ? `<button type="button" class="nt-tb-btn" data-nt-quick-sep="${mode}" data-nt-kind="text" data-nt-val=" ">+ 空格</button>` : ''}
                        </div>
                        <div class="flex items-center gap-1">
                            <button type="button" class="nt-tb-btn" data-nt-clear="${mode}">
                                <i class="fas ${isDir ? 'fa-eraser' : 'fa-undo'} text-[9px]"></i> ${isDir ? '清空' : '重置'}
                            </button>
                        </div>
                    </div>
                </div>

                <!-- Tag Inspector -->
                <div id="nt-modal-inspector-${mode}"></div>

                <!-- Built-in & Custom Saved Presets -->
                <div class="mt-2.5 space-y-1.5">
                    <div class="flex items-center gap-1.5 flex-wrap">
                        <span class="text-[10px] font-medium t-text-muted shrink-0">快捷预设:</span>
                        ${builtins.map((p) => `
                            <button type="button" class="nt-preset-pill ${normVal === p.template ? `is-active is-${accent}` : ''}"
                                data-nt-apply-preset="${escapeHtml(p.template)}" data-nt-preset-mode="${mode}"
                                title="${escapeHtml(p.template || '留空（不分子目录）')}">${escapeHtml(p.label)}</button>
                        `).join('')}
                    </div>
                    <div class="flex items-center gap-1.5 flex-wrap">
                        <span class="text-[10px] font-medium t-text-muted shrink-0">我的预设:</span>
                        ${customList.length ? customList.map((p) => `
                            <span class="nt-preset-pill nt-preset-custom ${normVal === p.template ? `is-active is-${accent}` : ''}"
                                data-nt-apply-preset="${escapeHtml(p.template)}" data-nt-preset-mode="${mode}"
                                title="${escapeHtml(p.template || '留空')}">
                                <i class="fas fa-star text-[8px] text-amber-500"></i>
                                <span>${escapeHtml(p.name)}</span>
                                <button type="button" class="nt-preset-del" data-nt-del-preset="${escapeHtml(p.id)}" aria-label="删除">&times;</button>
                            </span>
                        `).join('') : '<span class="text-[10px] t-text-muted opacity-65">暂无</span>'}
                        <button type="button" class="nt-add-preset-btn" data-nt-open-save="${mode}">
                            <i class="fas fa-plus text-[8px]"></i> 存为预设
                        </button>
                    </div>
                    ${state.savePresetOpen[mode] ? `
                        <div class="nt-save-preset-form">
                            <i class="fas fa-bookmark text-[10px] text-amber-500 shrink-0"></i>
                            <input type="text" id="nt-modal-save-preset-name-${mode}" maxlength="40" value="${escapeHtml(suggestedName)}" placeholder="输入预设名称..." class="nt-save-preset-input">
                            <button type="button" class="nt-save-preset-confirm" data-nt-confirm-save="${mode}">保存</button>
                            <button type="button" class="nt-save-preset-cancel" data-nt-cancel-save="${mode}">取消</button>
                        </div>
                    ` : ''}
                </div>
            </div>
        `;
    }

    function renderLeftColumn() {
        const left = document.getElementById('nt-studio-left-col');
        if (!left) return;
        const cfg = getCurrentScopeConfig();
        const disabled = state.activeScope !== 'default' && !cfg.enabled;
        const isCustomFile = cfg.namingPattern === 'custom';

        left.innerHTML = `
            <!-- Naming Pattern Select -->
            <div class="nt-section-card ${disabled ? 'opacity-60 pointer-events-none' : ''}">
                <label class="text-xs font-bold t-text-main flex items-center gap-1.5 mb-2">
                    <i class="fas fa-tag text-emerald-500"></i>
                    <span>歌曲文件命名方式</span>
                </label>
                <select id="nt-modal-pattern-select" class="lm-select !w-full !py-2 !text-xs">
                    ${NAMING_PATTERN_OPTIONS.map((o) => `<option value="${o.value}" ${cfg.namingPattern === o.value ? 'selected' : ''}>${escapeHtml(o.label)}</option>`).join('')}
                </select>
            </div>

            ${renderComposerSectionHtml('dir', cfg, disabled)}
            ${state.activeScope === 'default' ? `
            <div class="nt-section-card !py-2.5">
                <div class="flex items-center justify-between gap-3">
                    <div class="min-w-0">
                        <div class="text-xs font-bold t-text-main flex items-center gap-1.5">
                            <i class="fas fa-cloud-download-alt text-sky-500"></i>
                            <span>歌单同步下载叠加子目录模板</span>
                        </div>
                        <div class="text-[10.5px] t-text-muted mt-0.5 leading-relaxed">
                            ${state.syncApplyDirTemplate
                    ? '已开启：同步下载的歌曲将按 <code class="font-mono text-teal-600 dark:text-teal-400">&lt;歌单名&gt;/&lt;模板目录&gt;/歌曲</code> 归档；整理歌曲时歌单目录自动受保护。'
                    : '未开启：同步下载的歌曲直接平铺在 <code class="font-mono text-emerald-600 dark:text-emerald-400">&lt;歌单名&gt;/歌曲</code> 下（与同步下载面板实时同步）。'}
                        </div>
                    </div>
                    <label class="relative inline-flex items-center cursor-pointer shrink-0">
                        <input type="checkbox" id="nt-sync-apply-dir-toggle" class="sr-only peer" ${state.syncApplyDirTemplate ? 'checked' : ''}>
                        <div class="w-10 h-5 bg-gray-200 dark:bg-gray-700 rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-500"></div>
                    </label>
                </div>
            </div>` : ''}
            ${isCustomFile ? renderComposerSectionHtml('filename', cfg, disabled) : ''}
        `;

        // Bind pattern select & upgrade with CustomSelectManager
        const patSel = left.querySelector('#nt-modal-pattern-select');
        if (patSel) {
            patSel.addEventListener('change', (e) => {
                const val = e.target.value;
                updateCurrentScopeField('namingPattern', val);
                if (val === 'custom') state.activeMode = 'filename';
                else state.activeMode = 'dir';
                pushHistory();
                renderModalContent();
                renderSettingsSummaryCard();
            });
            window.CustomSelectManager?.init?.(patSel);
        }

        // Bind sync-download applyDirTemplate toggle (bidirectional sync with SyncDownloadPanel)
        const syncApplyToggle = left.querySelector('#nt-sync-apply-dir-toggle');
        if (syncApplyToggle) {
            syncApplyToggle.addEventListener('change', async (e) => {
                const enabled = !!e.target.checked;
                syncApplyToggle.disabled = true;
                try {
                    const res = await fetch('/api/user/sync-download/settings', {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
                        body: JSON.stringify({ applyDirTemplate: enabled }),
                    });
                    const data = await res.json().catch(() => null);
                    if (!res.ok || data?.success === false) {
                        throw new Error(data?.message || '保存失败');
                    }
                    state.syncApplyDirTemplate = enabled;
                    const sdSw = document.getElementById('sd-apply-dir-template-switch');
                    if (sdSw) sdSw.checked = enabled;
                    if (window.SyncDownloadPanel && typeof window.SyncDownloadPanel.refreshDirTemplateHint === 'function') {
                        window.SyncDownloadPanel.refreshDirTemplateHint();
                    }
                    renderLeftColumn();
                    if (window.SyncDownloadPanel && typeof window.SyncDownloadPanel.promptAndReorganizeSyncDir === 'function') {
                        await window.SyncDownloadPanel.promptAndReorganizeSyncDir(enabled);
                    } else if (typeof window.showSuccess === 'function') {
                        window.showSuccess(enabled ? '已开启歌单同步下载叠加子目录模板' : '已关闭歌单同步下载叠加子目录模板');
                    }
                } catch (err) {
                    syncApplyToggle.checked = !enabled;
                    if (typeof window.showError === 'function') {
                        window.showError('保存歌单同步目录开关失败: ' + (err?.message || '网络错误'));
                    }
                } finally {
                    syncApplyToggle.disabled = false;
                }
            });
        }

        // Bind mode switch (Visual / Raw Code)
        left.querySelectorAll('[data-nt-mode-switch]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const mode = btn.getAttribute('data-nt-mode-switch');
                const toRaw = btn.getAttribute('data-nt-raw') === '1';
                state.activeMode = mode;
                state.rawMode[mode] = toRaw;
                if (toRaw) state.selectedToken[mode] = -1;
                renderModalContent();
            });
        });

        // Bind raw code inputs
        ['dir', 'filename'].forEach((mode) => {
            const rawInp = left.querySelector(`#nt-modal-raw-${mode}`);
            if (rawInp) {
                rawInp.addEventListener('focus', () => { state.activeMode = mode; });
                rawInp.addEventListener('input', () => {
                    state.activeMode = mode;
                    setTemplateValue(mode, rawInp.value);
                    const engine = getEngine();
                    const statusEl = document.getElementById(`nt-raw-status-${mode}`);
                    if (statusEl && engine) {
                        const v = mode === 'dir' ? engine.validateDirTemplate(rawInp.value) : engine.validateNamingTemplate(rawInp.value);
                        statusEl.innerHTML = `${!v.valid
                            ? `<span class="text-red-600 dark:text-red-400 font-medium"><i class="fas fa-times-circle mr-1"></i>${escapeHtml(v.error)}</span>`
                            : (v.warnings?.length
                                ? `<span class="text-amber-600 dark:text-amber-400"><i class="fas fa-exclamation-triangle mr-1"></i>${escapeHtml(v.warnings[0])}</span>`
                                : `<span class="text-emerald-600 dark:text-emerald-400"><i class="fas fa-check-circle mr-1"></i>语法校验通过</span>`)}
                            <span class="t-text-muted font-mono">${rawInp.value.length}/300</span>`;
                    }
                    renderRightColumn();
                    updateModalSaveState();
                    renderSettingsSummaryCard();
                });
            }
        });

        // Bind quick separators
        left.querySelectorAll('[data-nt-quick-sep]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const mode = btn.getAttribute('data-nt-quick-sep');
                const kind = btn.getAttribute('data-nt-kind');
                const val = btn.getAttribute('data-nt-val') || '';
                state.activeMode = mode;
                const tokens = getTokens(mode);
                const sel = state.selectedToken[mode];
                const pos = (sel >= 0 && sel < tokens.length) ? sel + 1 : tokens.length;
                if (kind === 'sep') tokens.splice(pos, 0, { type: 'sep' });
                else tokens.splice(pos, 0, { type: 'text', value: val });
                commitTokens(mode, tokens, pos);
            });
        });

        // Bind clear/reset
        left.querySelectorAll('[data-nt-clear]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const mode = btn.getAttribute('data-nt-clear');
                state.activeMode = mode;
                const engine = getEngine();
                setTemplateValue(mode, mode === 'dir' ? '' : (engine ? engine.DEFAULT_CUSTOM_TEMPLATE : '{name} - {singer}'));
                state.selectedToken[mode] = -1;
                renderModalContent();
                renderSettingsSummaryCard();
            });
        });

        // Bind preset pills
        left.querySelectorAll('[data-nt-apply-preset]').forEach((el) => {
            el.addEventListener('click', (e) => {
                if (e.target.closest('[data-nt-del-preset]')) return;
                const mode = el.getAttribute('data-nt-preset-mode');
                const tpl = el.getAttribute('data-nt-apply-preset') ?? '';
                state.activeMode = mode;
                state.selectedToken[mode] = -1;
                setTemplateValue(mode, tpl);
                renderModalContent();
                renderSettingsSummaryCard();
            });
        });

        left.querySelectorAll('[data-nt-del-preset]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                deleteUserPreset(btn.getAttribute('data-nt-del-preset'));
            });
        });

        left.querySelectorAll('[data-nt-open-save]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const mode = btn.getAttribute('data-nt-open-save');
                state.activeMode = mode;
                state.savePresetOpen[mode] = !state.savePresetOpen[mode];
                renderLeftColumn();
                const inp = document.getElementById(`nt-modal-save-preset-name-${mode}`);
                if (inp) { inp.focus(); inp.select(); }
            });
        });

        left.querySelectorAll('[data-nt-confirm-save]').forEach((btn) => {
            btn.addEventListener('click', () => submitSavePreset(btn.getAttribute('data-nt-confirm-save')));
        });

        left.querySelectorAll('[data-nt-cancel-save]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const mode = btn.getAttribute('data-nt-cancel-save');
                state.savePresetOpen[mode] = false;
                renderLeftColumn();
            });
        });

        ['dir', 'filename'].forEach((mode) => {
            const nameInp = left.querySelector(`#nt-modal-save-preset-name-${mode}`);
            if (nameInp) {
                nameInp.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') { e.preventDefault(); submitSavePreset(mode); }
                    else if (e.key === 'Escape') { state.savePresetOpen[mode] = false; renderLeftColumn(); }
                });
            }
        });

        // Bind token remove buttons & pointer-event drag + click
        left.querySelectorAll('.nt-token-remove').forEach((btn) => {
            btn.addEventListener('pointerdown', (e) => e.stopPropagation());
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const mode = btn.getAttribute('data-nt-mode');
                const idx = Number(btn.getAttribute('data-nt-remove'));
                const tokens = getTokens(mode);
                if (idx >= 0 && idx < tokens.length) {
                    tokens.splice(idx, 1);
                    const nextSel = state.selectedToken[mode] === idx ? -1 : (state.selectedToken[mode] > idx ? state.selectedToken[mode] - 1 : state.selectedToken[mode]);
                    state.activeMode = mode;
                    commitTokens(mode, tokens, nextSel);
                }
            });
        });

        left.querySelectorAll('.nt-composer-tokens').forEach((box) => {
            box.addEventListener('click', (e) => {
                if (!e.target.closest('.nt-token')) {
                    const mode = box.getAttribute('data-nt-drop-zone');
                    if (mode && state.activeMode !== mode) {
                        state.activeMode = mode;
                        renderModalContent();
                    }
                }
            });
        });

        left.querySelectorAll('.nt-token').forEach((el) => {
            el.addEventListener('pointerdown', (e) => {
                if (e.button !== 0 && e.pointerType === 'mouse') return;
                if (e.target.closest('.nt-token-remove')) return;
                const mode = el.getAttribute('data-nt-mode');
                const idx = Number(el.getAttribute('data-nt-idx'));
                startPointerDrag(e, { source: 'composer', mode, index: idx, el });
            });
        });

        // Render inspectors for selected tokens
        if (!disabled) {
            renderInspectorInModal('dir');
            if (isCustomFile) renderInspectorInModal('filename');
        }
    }

    function renderInspectorInModal(mode) {
        const host = document.getElementById(`nt-modal-inspector-${mode}`);
        if (!host) return;
        const idx = state.selectedToken[mode];
        const tokens = getTokens(mode);
        if (idx < 0 || idx >= tokens.length || state.rawMode[mode]) {
            host.innerHTML = '';
            return;
        }

        const tok = tokens[idx];
        const engine = getEngine();

        if (tok.type === 'sep') {
            host.innerHTML = `
                <div class="nt-inspector-inner">
                    <div class="nt-inspector-header">
                        <span class="nt-inspector-title"><i class="fas fa-folder-tree text-teal-500 mr-1"></i>目录层级分隔符 <code>/</code></span>
                        <button type="button" class="nt-inspector-close" data-nt-insp-close="1">&times;</button>
                    </div>
                    <div class="nt-inspector-footer">
                        <div class="flex items-center gap-1.5">
                            <button type="button" class="nt-mini-btn" data-nt-move="-1" ${idx === 0 ? 'disabled' : ''}><i class="fas fa-arrow-left"></i> 左移</button>
                            <button type="button" class="nt-mini-btn" data-nt-move="1" ${idx === tokens.length - 1 ? 'disabled' : ''}>右移 <i class="fas fa-arrow-right"></i></button>
                        </div>
                        <button type="button" class="nt-mini-btn nt-mini-btn-danger" data-nt-del="1"><i class="fas fa-trash-alt"></i> 移除</button>
                    </div>
                </div>`;
            bindModalInspectorCommon(host, mode, idx);
            return;
        }

        if (tok.type === 'text') {
            const quick = [' - ', '_', ' ', ' · ', ' (', ')'];
            host.innerHTML = `
                <div class="nt-inspector-inner">
                    <div class="nt-inspector-header">
                        <span class="nt-inspector-title"><i class="fas fa-font text-slate-500 mr-1"></i>固定连接符 / 文本</span>
                        <button type="button" class="nt-inspector-close" data-nt-insp-close="1">&times;</button>
                    </div>
                    <input type="text" id="nt-insp-text-${mode}" value="${escapeHtml(tok.value)}" class="nt-insp-input font-mono" placeholder="输入连接符或固定文字">
                    <div class="flex items-center gap-1 flex-wrap">
                        <span class="text-[10px] t-text-muted mr-1">常用:</span>
                        ${quick.map((c) => `<button type="button" class="nt-suggest-chip font-mono" data-nt-set-txt="${escapeHtml(c)}">${escapeHtml(c.replace(/ /g, '␣'))}</button>`).join('')}
                    </div>
                    <div class="nt-inspector-footer">
                        <div class="flex items-center gap-1.5">
                            <button type="button" class="nt-mini-btn" data-nt-move="-1" ${idx === 0 ? 'disabled' : ''}><i class="fas fa-arrow-left"></i> 左移</button>
                            <button type="button" class="nt-mini-btn" data-nt-move="1" ${idx === tokens.length - 1 ? 'disabled' : ''}>右移 <i class="fas fa-arrow-right"></i></button>
                        </div>
                        <button type="button" class="nt-mini-btn nt-mini-btn-danger" data-nt-del="1"><i class="fas fa-trash-alt"></i> 移除</button>
                    </div>
                </div>`;
            host.querySelector(`#nt-insp-text-${mode}`)?.addEventListener('input', (e) => {
                const next = getTokens(mode);
                if (!next[idx]) return;
                next[idx].value = e.target.value;
                setTemplateValue(mode, engine.serializeTokensToTemplate(next, mode === 'dir'));
                renderRightColumn();
                renderSettingsSummaryCard();
            });
            host.querySelectorAll('[data-nt-set-txt]').forEach((b) => {
                b.addEventListener('click', () => {
                    const next = getTokens(mode);
                    if (!next[idx]) return;
                    next[idx].value = b.getAttribute('data-nt-set-txt') || '';
                    commitTokens(mode, next, idx);
                });
            });
            bindModalInspectorCommon(host, mode, idx);
            return;
        }

        const def = engine ? engine.getVariableDef(tok.key) : null;
        const pStatus = engine ? engine.getFieldPlatformStatus(tok.key, state.activeScope) : 'partial';
        const availClass = pStatus === 'all' ? 'nt-avail-all' : (pStatus === 'audio' ? 'nt-avail-audio' : 'nt-avail-partial');
        const availText = state.activeScope === 'default'
            ? (def?.availabilityLabel || '部分平台')
            : (pStatus === 'all' ? `${engine.getPlatformDisplayName(state.activeScope)} 支持` : (pStatus === 'audio' ? '音频探测' : '此平台易为空'));
        const suggestions = def?.defaultFallbacks?.length ? def.defaultFallbacks : ['未知', '默认'];
        const syntaxStr = engine ? engine.serializeVarToken(tok) : `{${tok.key}}`;

        host.innerHTML = `
            <div class="nt-inspector-inner">
                <div class="nt-inspector-header">
                    <div class="flex items-center gap-1.5 flex-wrap min-w-0">
                        <span class="nt-inspector-title"><i class="fas fa-sliders-h text-emerald-500 mr-1"></i>${escapeHtml(def ? def.label : tok.key)}</span>
                        <code class="nt-syntax-preview" id="nt-insp-syn-${mode}">${escapeHtml(syntaxStr)}</code>
                        <span class="nt-avail-pill ${availClass}">${escapeHtml(availText)}</span>
                    </div>
                    <button type="button" class="nt-inspector-close" data-nt-insp-close="1">&times;</button>
                </div>
                ${def?.availabilityHint ? `<div class="nt-inspector-hint"><i class="fas fa-info-circle text-sky-500 mt-0.5 shrink-0"></i><span>${escapeHtml(def.availabilityHint)}</span></div>` : ''}
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div class="space-y-1.5">
                        <label class="nt-insp-label">为空时的默认值（兜底）</label>
                        <input type="text" id="nt-insp-fb-${mode}" value="${escapeHtml(tok.fallback || '')}" placeholder="留空表示不兜底" class="nt-insp-input">
                        <div class="flex items-center gap-1 flex-wrap">
                            ${suggestions.map((s) => `<button type="button" class="nt-suggest-chip" data-nt-fb="${escapeHtml(s)}">${escapeHtml(s)}</button>`).join('')}
                            ${tok.fallback ? `<button type="button" class="nt-suggest-chip nt-chip-clear" data-nt-fb="">清除</button>` : ''}
                        </div>
                    </div>
                    <div class="space-y-1.5">
                        <label class="nt-insp-label">大小写格式</label>
                        <div class="nt-seg-group">
                            <button type="button" class="nt-seg-btn ${!tok.transform ? 'is-active' : ''}" data-nt-case="">原样</button>
                            <button type="button" class="nt-seg-btn ${tok.transform === 'upper' ? 'is-active' : ''}" data-nt-case="upper">大写 AA</button>
                            <button type="button" class="nt-seg-btn ${tok.transform === 'lower' ? 'is-active' : ''}" data-nt-case="lower">小写 aa</button>
                        </div>
                    </div>
                </div>
                <div class="nt-insp-opt-box">
                    <div class="flex items-center justify-between gap-2">
                        <div>
                            <div class="text-[11px] font-bold t-text-main">为空时整块条件省略</div>
                            <div class="text-[10px] t-text-muted">字段缺失时连同前后缀一并隐藏</div>
                        </div>
                        <label class="relative inline-flex items-center cursor-pointer shrink-0">
                            <input type="checkbox" id="nt-insp-opt-${mode}" class="sr-only peer" ${tok.optional ? 'checked' : ''}>
                            <div class="w-9 h-5 bg-gray-200 dark:bg-gray-700 rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-500"></div>
                        </label>
                    </div>
                    <div class="${tok.optional ? '' : 'hidden'} mt-2 pt-2 border-t t-border-main/50 space-y-2">
                        <div class="grid grid-cols-2 gap-2">
                            <input type="text" id="nt-insp-pre-${mode}" value="${escapeHtml(tok.prefix || '')}" placeholder="前缀，如 ' ('" class="nt-insp-input font-mono">
                            <input type="text" id="nt-insp-suf-${mode}" value="${escapeHtml(tok.suffix || '')}" placeholder="后缀，如 ' - '" class="nt-insp-input font-mono">
                        </div>
                        <div class="flex items-center gap-1 flex-wrap">
                            <button type="button" class="nt-suggest-chip" data-nt-pre="" data-nt-suf=" - ">后接 " - "</button>
                            <button type="button" class="nt-suggest-chip" data-nt-pre=" - " data-nt-suf="">前接 " - "</button>
                            <button type="button" class="nt-suggest-chip" data-nt-pre=" (" data-nt-suf=")">括号 "(...)"</button>
                        </div>
                    </div>
                </div>
                <div class="nt-inspector-footer">
                    <div class="flex items-center gap-1.5">
                        <button type="button" class="nt-mini-btn" data-nt-move="-1" ${idx === 0 ? 'disabled' : ''}><i class="fas fa-arrow-left"></i> 左移</button>
                        <button type="button" class="nt-mini-btn" data-nt-move="1" ${idx === tokens.length - 1 ? 'disabled' : ''}>右移 <i class="fas fa-arrow-right"></i></button>
                    </div>
                    <button type="button" class="nt-mini-btn nt-mini-btn-danger" data-nt-del="1"><i class="fas fa-trash-alt"></i> 删除标签</button>
                </div>
            </div>`;

        const liveUpdate = (mutator) => {
            const next = getTokens(mode);
            if (!next[idx]) return;
            mutator(next[idx]);
            setTemplateValue(mode, engine.serializeTokensToTemplate(next, mode === 'dir'));
            const synEl = host.querySelector(`#nt-insp-syn-${mode}`);
            if (synEl) synEl.textContent = engine.serializeVarToken(next[idx]);
            renderRightColumn();
            renderSettingsSummaryCard();
        };

        host.querySelector(`#nt-insp-fb-${mode}`)?.addEventListener('input', (e) => liveUpdate((t) => { t.fallback = e.target.value; }));
        host.querySelector(`#nt-insp-pre-${mode}`)?.addEventListener('input', (e) => liveUpdate((t) => { t.prefix = e.target.value; }));
        host.querySelector(`#nt-insp-suf-${mode}`)?.addEventListener('input', (e) => liveUpdate((t) => { t.suffix = e.target.value; }));

        host.querySelectorAll('[data-nt-fb]').forEach((b) => {
            b.addEventListener('click', () => {
                const next = getTokens(mode);
                if (!next[idx]) return;
                next[idx].fallback = b.getAttribute('data-nt-fb') || '';
                commitTokens(mode, next, idx);
            });
        });
        host.querySelectorAll('[data-nt-case]').forEach((b) => {
            b.addEventListener('click', () => {
                const next = getTokens(mode);
                if (!next[idx]) return;
                next[idx].transform = b.getAttribute('data-nt-case') || '';
                commitTokens(mode, next, idx);
            });
        });
        host.querySelector(`#nt-insp-opt-${mode}`)?.addEventListener('change', (e) => {
            const next = getTokens(mode);
            if (!next[idx]) return;
            next[idx].optional = !!e.target.checked;
            if (next[idx].optional && !next[idx].prefix && !next[idx].suffix) next[idx].suffix = ' - ';
            commitTokens(mode, next, idx);
        });
        host.querySelectorAll('[data-nt-pre]').forEach((b) => {
            b.addEventListener('click', () => {
                const next = getTokens(mode);
                if (!next[idx]) return;
                next[idx].optional = true;
                next[idx].prefix = b.getAttribute('data-nt-pre') || '';
                next[idx].suffix = b.getAttribute('data-nt-suf') || '';
                commitTokens(mode, next, idx);
            });
        });
        bindModalInspectorCommon(host, mode, idx);
    }

    function bindModalInspectorCommon(host, mode, idx) {
        host.querySelector('[data-nt-insp-close]')?.addEventListener('click', () => {
            state.selectedToken[mode] = -1;
            renderLeftColumn();
        });
        host.querySelectorAll('[data-nt-move]').forEach((b) => {
            b.addEventListener('click', () => {
                const delta = Number(b.getAttribute('data-nt-move'));
                const tokens = getTokens(mode);
                const target = idx + delta;
                if (target < 0 || target >= tokens.length) return;
                const [moved] = tokens.splice(idx, 1);
                tokens.splice(target, 0, moved);
                commitTokens(mode, tokens, target);
            });
        });
        host.querySelector('[data-nt-del]')?.addEventListener('click', () => {
            const tokens = getTokens(mode);
            if (idx >= 0 && idx < tokens.length) {
                tokens.splice(idx, 1);
                commitTokens(mode, tokens, -1);
            }
        });
    }

    // =========================================================================
    // 5. 右栏：变量标签库（按当前平台高亮）+ 可展开文件夹树预览（带歌曲封面图）
    // =========================================================================

    function resolveEffectiveConfigForSample(sample) {
        if (state.activeScope !== 'default') {
            return { cfg: getCurrentScopeConfig(), usingPlatformOverride: false };
        }
        const src = String(sample?.song?.source || '').toLowerCase();
        const ov = src ? state.platformTemplates?.[src] : null;
        if (ov && ov.enabled) {
            return {
                cfg: {
                    namingPattern: ov.namingPattern || state.draftDefault.namingPattern,
                    customNamingTemplate: ov.customNamingTemplate !== undefined ? ov.customNamingTemplate : state.draftDefault.customNamingTemplate,
                    downloadDirTemplate: ov.downloadDirTemplate !== undefined ? ov.downloadDirTemplate : state.draftDefault.downloadDirTemplate,
                },
                usingPlatformOverride: true,
            };
        }
        return { cfg: state.draftDefault, usingPlatformOverride: false };
    }

    function buildFolderTree(entries, rootName, options = {}) {
        const rootPath = options.rootPath || '__root__';
        const playlistFolderSet = options.playlistFolderSet || new Set();
        const root = {
            name: rootName,
            path: rootPath,
            storageRootKey: options.storageRootKey || 'root',
            isSyncTarget: Boolean(options.isSyncTarget),
            customDirPath: options.customDirPath || '',
            totalCount: options.totalCount,
            dirs: new Map(),
            files: [],
        };
        for (const entry of entries) {
            const relDir = String(entry.dirPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
            const segments = relDir ? relDir.split('/').filter(Boolean) : [];
            let node = root;
            let accPath = rootPath;
            for (let i = 0; i < segments.length; i++) {
                const seg = segments[i];
                accPath += '/' + seg;
                if (!node.dirs.has(seg)) {
                    const isPlaylist = i === 0 && (
                        (entry.sample?.isPlaylistSong && seg === entry.sample?.playlistFolder)
                        || playlistFolderSet.has(seg)
                    );
                    node.dirs.set(seg, {
                        name: seg,
                        path: accPath,
                        isPlaylistFolder: isPlaylist,
                        dirs: new Map(),
                        files: [],
                    });
                }
                node = node.dirs.get(seg);
            }
            node.files.push(entry);
        }
        return root;
    }

    function countTreeFiles(node) {
        let total = node.files.length;
        for (const child of node.dirs.values()) total += countTreeFiles(child);
        return total;
    }

    function collectFolderPaths(node, out = []) {
        out.push(node.path);
        for (const child of node.dirs.values()) collectFolderPaths(child, out);
        return out;
    }

    function renderFolderTreeNodeHtml(node, depth, isAfterMode) {
        const engine = getEngine();
        const isCollapsed = state.collapsedFolders.has(node.path);
        const totalFiles = countTreeFiles(node);
        const isRoot = depth === 0;
        let folderIcon;
        if (isRoot) {
            if (node.storageRootKey === 'data') folderIcon = 'fa-database text-sky-500';
            else if (node.storageRootKey === 'custom') folderIcon = 'fa-folder-plus text-teal-500';
            else folderIcon = 'fa-hdd text-slate-500';
        } else if (node.isPlaylistFolder) {
            folderIcon = isCollapsed ? 'fa-compact-disc text-teal-500' : 'fa-compact-disc text-emerald-500';
        } else {
            folderIcon = isCollapsed ? 'fa-folder text-amber-500' : 'fa-folder-open text-amber-500';
        }

        let childrenHtml = '';
        if (!isCollapsed) {
            const sortedDirs = Array.from(node.dirs.values()).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
            const dirParts = sortedDirs.map((child) => renderFolderTreeNodeHtml(child, depth + 1, isAfterMode)).join('');
            const fileParts = node.files.map((entry) => {
                const isExpanded = state.expandedSongKey === entry.key;
                const coverUrl = entry.coverUrl || '';
                const plat = String(entry.sample.platformBadge || entry.sample.song?.source || 'song').toUpperCase();
                const qual = String(entry.sample.song?.quality || '').toUpperCase();
                const thumbHtml = coverUrl
                    ? `<img src="${escapeHtml(coverUrl)}" alt="" class="nt-tree-cover" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';"><span class="nt-tree-cover-fallback" style="display:none"><i class="fas fa-music text-[10px]"></i></span>`
                    : `<span class="nt-tree-cover-fallback"><i class="fas fa-music text-[10px]"></i></span>`;

                let detailHtml = '';
                if (isExpanded) {
                    const usedRows = entry.usedFields.map((f) => `
                        <span class="nt-snap-chip ${f.empty ? 'is-empty' : ''}">${escapeHtml(f.label)}: ${f.empty ? '<em>空</em>' : `<b>${escapeHtml(f.value)}</b>`}</span>
                    `).join('');
                    detailHtml = `
                        <div class="nt-tree-file-detail">
                            ${entry.sample.isReal ? `
                                <div class="text-[10px] t-text-muted"><span class="font-semibold">原路径：</span><code class="font-mono break-all">${escapeHtml(entry.oldRelPath)}</code></div>
                                <div class="text-[10px] text-emerald-700 dark:text-emerald-300"><span class="font-semibold">新路径：</span><code class="font-mono break-all">${escapeHtml(entry.newRelPath)}</code></div>
                            ` : `
                                <div class="text-[10px] text-emerald-700 dark:text-emerald-300"><span class="font-semibold">完整路径：</span><code class="font-mono break-all">${escapeHtml(entry.newRelPath)}</code></div>
                            `}
                            <div class="text-[10px] t-text-muted"><i class="fas fa-file-alt text-teal-500 mr-1"></i>伴随歌词：<code class="font-mono">${escapeHtml(entry.lrcName)}</code></div>
                            ${usedRows ? `<div class="flex items-center gap-1 flex-wrap pt-1">${usedRows}</div>` : ''}
                        </div>`;
                }

                return `
                    <div class="nt-tree-file-wrap">
                        <div class="nt-tree-file-row ${isExpanded ? 'is-expanded' : ''}" data-nt-tree-song="${escapeHtml(entry.key)}" title="${escapeHtml(entry.displayFileName)}（点击查看路径详情）">
                            ${thumbHtml}
                            <div class="min-w-0 flex-1">
                                <div class="nt-tree-file-name ${isAfterMode && entry.changed ? 'is-changed' : ''}">${escapeHtml(entry.displayFileName)}</div>
                                <div class="flex items-center gap-1 flex-wrap mt-0.5">
                                    <span class="nt-tree-badge nt-tree-badge-plat">${escapeHtml(plat)}</span>
                                    ${qual ? `<span class="nt-tree-badge nt-tree-badge-qual">${escapeHtml(qual)}</span>` : ''}
                                    ${entry.usingPlatformOverride && isAfterMode ? `<span class="nt-tree-badge nt-tree-badge-ov">独立规则</span>` : ''}
                                    ${isAfterMode && entry.sample.isReal ? `<span class="nt-tree-badge ${entry.changed ? 'nt-tree-badge-changed' : 'nt-tree-badge-same'}">${entry.changed ? '将移动/改名' : '不变'}</span>` : ''}
                                    <span class="text-[9.5px] t-text-muted opacity-70">.lrc</span>
                                </div>
                            </div>
                            <i class="fas fa-chevron-${isExpanded ? 'up' : 'down'} text-[9px] t-text-muted opacity-60 shrink-0"></i>
                        </div>
                        ${detailHtml}
                    </div>`;
            }).join('');
            childrenHtml = `<div class="nt-tree-children">${dirParts}${fileParts}</div>`;
        }

        return `
            <div class="nt-tree-folder ${isRoot ? 'is-root' : ''}">
                <button type="button" class="nt-tree-folder-row" data-nt-toggle-folder="${escapeHtml(node.path)}" ${node.customDirPath ? `title="${escapeHtml(node.customDirPath)}"` : ''}>
                    <i class="fas fa-chevron-${isCollapsed ? 'right' : 'down'} text-[9px] t-text-muted w-3 text-center"></i>
                    <i class="fas ${folderIcon} text-xs"></i>
                    <span class="nt-tree-folder-name">${escapeHtml(node.name)}</span>
                    ${isRoot && node.isSyncTarget ? '<span class="nt-tree-badge nt-tree-badge-ov">同步目标</span>' : ''}
                    ${node.isPlaylistFolder ? '<span class="nt-tree-badge nt-tree-badge-changed">歌单</span>' : ''}
                    <span class="nt-tree-folder-count">${isRoot && typeof node.totalCount === 'number' && node.totalCount > totalFiles ? `${totalFiles}/${node.totalCount} 首` : `${totalFiles} 首`}</span>
                </button>
                ${childrenHtml}
            </div>`;
    }

    function renderRightColumn() {
        const right = document.getElementById('nt-studio-right-col');
        const engine = getEngine();
        if (!right || !engine) return;

        const cfg = getCurrentScopeConfig();
        const disabled = state.activeScope !== 'default' && !cfg.enabled;
        const targetLabel = state.activeMode === 'filename' ? '文件命名模板' : '下载子目录模板';

        // 1) Compact Tabbed Variable Palette HTML (platform-aware!)
        const PALETTE_TABS = [
            { id: 'common', label: '常用' },
            { id: 'song', label: '歌曲信息' },
            { id: 'audio', label: '音质技术' },
            { id: 'source', label: '来源编号' },
            { id: 'all', label: '全部' },
        ];
        const filteredVars = state.paletteTab === 'common'
            ? engine.VARIABLE_CATALOG.filter((v) => COMMON_PALETTE_KEYS.has(v.key))
            : (state.paletteTab === 'all'
                ? engine.VARIABLE_CATALOG
                : engine.VARIABLE_CATALOG.filter((v) => v.category === state.paletteTab));

        const paletteHtml = `
            <div class="flex items-center gap-1 flex-wrap mb-2">
                ${PALETTE_TABS.map((t) => `
                    <button type="button" class="nt-tree-tab ${state.paletteTab === t.id ? 'is-active is-after' : ''}" data-nt-pal-tab="${t.id}">
                        ${escapeHtml(t.label)}
                    </button>
                `).join('')}
            </div>
            <div class="flex items-center gap-1.5 flex-wrap">
                ${filteredVars.map((v) => {
            const tone = TONE_CLASSES[v.tone] || 'nt-tone-indigo';
            const pStatus = engine.getFieldPlatformStatus(v.key, state.activeScope);
            const dotClass = pStatus === 'all' ? 'nt-dot-all' : (pStatus === 'audio' ? 'nt-dot-audio' : 'nt-dot-partial');
            const tip = `${v.label} ({${v.key}}) — ${v.availabilityHint}`;
            return `
                        <button type="button" class="nt-palette-chip ${tone} ${disabled ? 'opacity-50 pointer-events-none' : ''}"
                            data-nt-palette-key="${escapeHtml(v.key)}" title="${escapeHtml(tip)}">
                            <span class="nt-avail-dot ${dotClass}"></span>
                            <span class="font-sans font-semibold">${escapeHtml(v.label)}</span>
                            <span class="nt-chip-key">{${escapeHtml(v.key)}}</span>
                        </button>`;
        }).join('')}
            </div>
        `;

        // 2) Current scope validation diagnostics
        const dirVal = engine.validateDirTemplate(cfg.downloadDirTemplate);
        const nameVal = cfg.namingPattern === 'custom'
            ? engine.validateNamingTemplate(cfg.customNamingTemplate)
            : { valid: true, warnings: [] };
        const scopeErrors = [];
        const scopeWarnings = [];
        if (!dirVal.valid && dirVal.error) scopeErrors.push(dirVal.error);
        if (!nameVal.valid && nameVal.error) scopeErrors.push(nameVal.error);
        if (dirVal.warnings?.length) scopeWarnings.push(...dirVal.warnings);
        if (nameVal.warnings?.length) scopeWarnings.push(...nameVal.warnings);

        // 3) Interactive Folder-Tree Preview (Before vs After, with song covers!)
        const hasReal = state.realSamples.length > 0;
        const isRealTab = state.previewSourceTab === 'real' && hasReal;
        const samplePool = isRealTab ? state.realSamples : engine.PREVIEW_SAMPLES;
        const isAfterMode = !isRealTab || state.previewTreeMode !== 'before';
        const user = getCurrentUserKey() === '_open' ? '用户' : getCurrentUserKey();

        const allEntries = samplePool.map((sample) => {
            const { cfg: effCfg, usingPlatformOverride } = resolveEffectiveConfigForSample(sample);
            const ctx = engine.extractTemplateContext(sample.song, sample.song.quality);
            const effDirValid = engine.validateDirTemplate(effCfg.downloadDirTemplate).valid;
            const tplDir = effDirValid ? engine.renderSubDirTemplate(effCfg.downloadDirTemplate, ctx) : '';
            const renderedDir = (sample.isPlaylistSong && sample.playlistFolder)
                ? (state.syncApplyDirTemplate && tplDir ? `${sample.playlistFolder}/${tplDir}` : sample.playlistFolder)
                : tplDir;
            const renderedBase = engine.renderEffectiveFileName(sample.song, sample.song.quality, effCfg);
            const ext = sample.ext || sample.song.ext || 'flac';
            const oldRelPath = sample.isReal ? String(sample.currentFilename || '').replace(/\\/g, '/') : '';
            const oldSlashIdx = oldRelPath.lastIndexOf('/');
            const oldDir = oldSlashIdx >= 0 ? oldRelPath.slice(0, oldSlashIdx) : '';
            const oldFileName = oldSlashIdx >= 0 ? oldRelPath.slice(oldSlashIdx + 1) : oldRelPath;
            const displayFileName = isAfterMode
                ? `${renderedBase}.${ext}`
                : (oldFileName || `${renderedBase}.${ext}`);
            const newRelPath = renderedDir
                ? `${renderedDir}/${renderedBase}.${ext}`
                : `${renderedBase}.${ext}`;
            const changed = sample.isReal ? (oldRelPath !== newRelPath) : true;

            const usedKeys = new Set();
            const dirTokens = engine.parseTemplateToTokens(effCfg.downloadDirTemplate, true);
            const fileTokens = effCfg.namingPattern === 'custom'
                ? engine.parseTemplateToTokens(effCfg.customNamingTemplate, false)
                : [];
            [...dirTokens, ...fileTokens].forEach((t) => {
                if (t.type === 'var' && !t.unknown) usedKeys.add(t.key);
            });
            const usedFields = Array.from(usedKeys).map((k) => {
                const def = engine.getVariableDef(k);
                const rawVal = ctx[k];
                const empty = rawVal === undefined || rawVal === null || String(rawVal).trim() === '';
                return { key: k, label: def ? def.label : k, value: empty ? '' : String(rawVal), empty };
            });

            return {
                key: sample.key,
                sample,
                coverUrl: sample.coverUrl || sample.song?.img || '',
                dirPath: isAfterMode ? renderedDir : oldDir,
                displayFileName,
                lrcName: `${renderedBase}.lrc`,
                oldRelPath,
                newRelPath,
                changed,
                usingPlatformOverride,
                usedFields,
            };
        });

        const playlistEntryCount = allEntries.filter((e) => e.sample?.isPlaylistSong).length;
        const normalEntryCount = allEntries.length - playlistEntryCount;
        const activeFilter = isRealTab ? state.previewFilter : 'all';
        const entries = activeFilter === 'playlist'
            ? allEntries.filter((e) => e.sample?.isPlaylistSong)
            : (activeFilter === 'normal'
                ? allEntries.filter((e) => !e.sample?.isPlaylistSong)
                : allEntries);

        const playlistFolderSet = new Set(Array.isArray(state.syncInfo?.playlistFolders) ? state.syncInfo.playlistFolders : []);
        const treeRoots = [];
        if (isRealTab && state.realRoots.length > 0) {
            for (const rootMeta of state.realRoots) {
                const rootEntries = entries.filter((e) => (e.sample?.storageRootKey || 'root') === rootMeta.key);
                if (activeFilter !== 'all' && rootEntries.length === 0) continue;
                treeRoots.push(buildFolderTree(rootEntries, rootMeta.label, {
                    rootPath: `__root__${rootMeta.key}`,
                    storageRootKey: rootMeta.key,
                    isSyncTarget: rootMeta.isSyncTarget,
                    customDirPath: rootMeta.customDirPath,
                    totalCount: activeFilter === 'all' ? rootMeta.totalCount : undefined,
                    playlistFolderSet,
                }));
            }
        } else {
            treeRoots.push(buildFolderTree(entries, `music/${user}`, {
                rootPath: '__root__',
                storageRootKey: 'root',
                playlistFolderSet,
            }));
        }

        const rootPathSet = new Set(treeRoots.map((r) => r.path));
        const allFolderPaths = [];
        for (const tr of treeRoots) collectFolderPaths(tr, allFolderPaths);
        const anyCollapsed = allFolderPaths.some((p) => state.collapsedFolders.has(p));
        const treeHtml = treeRoots.length > 0
            ? treeRoots.map((tr) => renderFolderTreeNodeHtml(tr, 0, isAfterMode)).join('')
            : '<div class="p-4 text-center text-[11px] t-text-muted">当前筛选条件下暂无示例歌曲</div>';
        const changedCount = entries.filter((e) => e.changed).length;

        right.innerHTML = `
            <!-- TOP: Interactive Folder-Tree Preview Card (always in view while editing!) -->
            <div class="nt-section-card">
                <div class="flex items-center justify-between gap-2 flex-wrap mb-2">
                    <span class="text-xs font-bold t-text-main flex items-center gap-1.5">
                        <i class="fas fa-folder-tree text-sky-500"></i>
                        <span>文件夹结构预览</span>
                    </span>
                    <div class="nt-mode-switch">
                        ${hasReal ? `<button type="button" class="nt-mode-btn ${isRealTab ? 'is-active' : ''}" data-nt-preview-tab="real">真实曲库 (${state.realSamples.length})</button>` : ''}
                        <button type="button" class="nt-mode-btn ${!isRealTab ? 'is-active' : ''}" data-nt-preview-tab="builtin">内置示例</button>
                    </div>
                </div>

                ${(scopeErrors.length || scopeWarnings.length) ? `
                    <div class="space-y-1 mb-2.5">
                        ${scopeErrors.map((err) => `<div class="text-[11px] font-medium text-red-600 dark:text-red-400 bg-red-500/10 border border-red-500/30 rounded-lg px-2.5 py-1.5"><i class="fas fa-times-circle mr-1"></i>${escapeHtml(err)}</div>`).join('')}
                        ${scopeWarnings.map((w) => `<div class="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded-lg px-2.5 py-1.5"><i class="fas fa-exclamation-triangle mr-1"></i>${escapeHtml(w)}</div>`).join('')}
                    </div>
                ` : ''}

                <!-- Before / After Tree Mode Switcher + Expand/Collapse All -->
                <div class="flex items-center justify-between gap-2 flex-wrap mb-2">
                    <div class="flex items-center gap-1">
                        ${isRealTab ? `
                            <button type="button" class="nt-tree-tab ${!isAfterMode ? 'is-active' : ''}" data-nt-tree-mode="before">
                                <i class="fas fa-history text-[9px]"></i> 原目录
                            </button>
                            <button type="button" class="nt-tree-tab ${isAfterMode ? 'is-active is-after' : ''}" data-nt-tree-mode="after">
                                <i class="fas fa-sparkles text-[9px]"></i> 应用模板后 ${changedCount ? `(${changedCount} 首变化)` : ''}
                            </button>
                        ` : `<span class="text-[10.5px] font-semibold text-emerald-700 dark:text-emerald-300"><i class="fas fa-sparkles text-[9px] mr-1"></i>应用模板后目录结构</span>`}
                    </div>
                    <button type="button" class="nt-tb-btn" data-nt-toggle-all-folders="${anyCollapsed ? 'expand' : 'collapse'}">
                        <i class="fas fa-${anyCollapsed ? 'expand-alt' : 'compress-alt'} text-[9px]"></i> ${anyCollapsed ? '全部展开' : '全部收起'}
                    </button>
                </div>

                ${isRealTab ? `
                    <div class="flex items-center gap-1 flex-wrap mb-2">
                        <button type="button" class="nt-tree-tab ${activeFilter === 'all' ? 'is-active' : ''}" data-nt-preview-filter="all">
                            全部 (${allEntries.length})
                        </button>
                        <button type="button" class="nt-tree-tab ${activeFilter === 'playlist' ? 'is-active is-after' : ''}" data-nt-preview-filter="playlist">
                            <i class="fas fa-compact-disc text-[9px]"></i> 仅歌单文件夹 (${playlistEntryCount})
                        </button>
                        <button type="button" class="nt-tree-tab ${activeFilter === 'normal' ? 'is-active' : ''}" data-nt-preview-filter="normal">
                            <i class="fas fa-folder text-[9px]"></i> 仅普通下载 (${normalEntryCount})
                        </button>
                    </div>
                ` : ''}

                <!-- Expandable Tree Container -->
                <div class="nt-tree-container">${treeHtml}</div>
                <div class="mt-1.5 text-[10px] t-text-muted flex items-center justify-between">
                    <span>点击文件夹展开/折叠 · 点击歌曲查看路径与字段明细</span>
                </div>
            </div>

            <!-- BOTTOM: Compact Tabbed Variable Palette Card -->
            <div class="nt-section-card">
                <div class="flex items-center justify-between gap-2 mb-2">
                    <span class="text-xs font-bold t-text-main flex items-center gap-1.5">
                        <i class="fas fa-tags text-emerald-500"></i>
                        <span>变量标签库</span>
                    </span>
                    <span class="text-[10px] font-medium px-2 py-0.5 rounded-md bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 shrink-0">
                        目标：${escapeHtml(targetLabel)}
                    </span>
                </div>
                <div class="flex items-center gap-2.5 flex-wrap text-[10px] t-text-muted mb-2 pb-2 border-b t-border-main/50">
                    <span class="inline-flex items-center gap-1"><span class="nt-avail-dot nt-dot-all"></span>${state.activeScope === 'default' ? '全平台通用' : '当前平台支持'}</span>
                    <span class="inline-flex items-center gap-1"><span class="nt-avail-dot nt-dot-audio"></span>音频探测</span>
                    <span class="inline-flex items-center gap-1"><span class="nt-avail-dot nt-dot-partial"></span>部分平台/标签</span>
                </div>
                ${paletteHtml}
            </div>
        `;

        // Bind palette category tab switch
        right.querySelectorAll('[data-nt-pal-tab]').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.paletteTab = btn.getAttribute('data-nt-pal-tab') || 'common';
                renderRightColumn();
            });
        });

        // Bind palette pointer-drag + click
        right.querySelectorAll('[data-nt-palette-key]').forEach((btn) => {
            const key = btn.getAttribute('data-nt-palette-key');
            btn.addEventListener('pointerdown', (e) => {
                if (e.button !== 0 && e.pointerType === 'mouse') return;
                startPointerDrag(e, { source: 'palette', key, label: btn.querySelector('.font-sans')?.textContent || key, el: btn });
            });
        });

        // Bind preview source tabs (real / builtin)
        right.querySelectorAll('[data-nt-preview-tab]').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.previewSourceTab = btn.getAttribute('data-nt-preview-tab') || 'builtin';
                state.expandedSongKey = '';
                renderRightColumn();
            });
        });

        // Bind before/after tree mode
        right.querySelectorAll('[data-nt-tree-mode]').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.previewTreeMode = btn.getAttribute('data-nt-tree-mode') || 'after';
                renderRightColumn();
            });
        });

        // Bind preview filter (all / playlist / normal)
        right.querySelectorAll('[data-nt-preview-filter]').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.previewFilter = btn.getAttribute('data-nt-preview-filter') || 'all';
                state.expandedSongKey = '';
                renderRightColumn();
            });
        });

        // Bind expand/collapse all
        right.querySelector('[data-nt-toggle-all-folders]')?.addEventListener('click', (e) => {
            const action = e.currentTarget.getAttribute('data-nt-toggle-all-folders');
            if (action === 'expand') {
                state.collapsedFolders.clear();
            } else {
                allFolderPaths.filter((p) => !rootPathSet.has(p)).forEach((p) => state.collapsedFolders.add(p));
            }
            renderRightColumn();
        });

        // Bind folder toggle
        right.querySelectorAll('[data-nt-toggle-folder]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const folderPath = btn.getAttribute('data-nt-toggle-folder');
                if (!folderPath) return;
                if (state.collapsedFolders.has(folderPath)) state.collapsedFolders.delete(folderPath);
                else state.collapsedFolders.add(folderPath);
                renderRightColumn();
            });
        });

        // Bind song detail toggle
        right.querySelectorAll('[data-nt-tree-song]').forEach((row) => {
            row.addEventListener('click', () => {
                const songKey = row.getAttribute('data-nt-tree-song');
                state.expandedSongKey = state.expandedSongKey === songKey ? '' : songKey;
                renderRightColumn();
            });
        });
    }

    // =========================================================================
    // 6. 基于 Pointer Events 的丝滑拖拽引擎（解决 HTML5 DnD 无法拖动问题！）
    // =========================================================================

    function startPointerDrag(e, payload) {
        e.preventDefault();
        cleanupPointerDrag();
        const startX = e.clientX;
        const startY = e.clientY;

        const drag = {
            ...payload,
            startX,
            startY,
            active: false,
            ghost: null,
            dropTarget: null, // { mode, index }
        };
        state.drag = drag;

        const onMove = (ev) => {
            const dx = ev.clientX - drag.startX;
            const dy = ev.clientY - drag.startY;
            if (!drag.active && Math.hypot(dx, dy) < 5) return;

            if (!drag.active) {
                drag.active = true;
                drag.el.classList.add('is-dragging');
                const ghost = document.createElement('div');
                ghost.className = 'nt-drag-ghost';
                ghost.textContent = drag.source === 'palette'
                    ? `+ ${drag.label || drag.key}`
                    : (drag.el.querySelector('.nt-token-label, .nt-sep-slash, .nt-token-text-val')?.textContent || '标签');
                document.body.appendChild(ghost);
                drag.ghost = ghost;
                document.body.style.userSelect = 'none';
            }

            if (drag.ghost) {
                drag.ghost.style.left = `${ev.clientX + 12}px`;
                drag.ghost.style.top = `${ev.clientY - 14}px`;
            }

            updatePointerDropTarget(ev.clientX, ev.clientY, drag);
        };

        const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);

            if (!drag.active) {
                // Short click!
                cleanupPointerDrag();
                if (drag.source === 'composer') {
                    state.activeMode = drag.mode;
                    state.selectedToken[drag.mode] = state.selectedToken[drag.mode] === drag.index ? -1 : drag.index;
                    renderLeftColumn();
                    renderRightColumn();
                } else if (drag.source === 'palette') {
                    insertVariableIntoActive(drag.key);
                }
                return;
            }

            const target = drag.dropTarget;
            cleanupPointerDrag();
            if (target) {
                applyPointerDrop(drag, target);
            }
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
    }

    function updatePointerDropTarget(clientX, clientY, drag) {
        // Clear previous indicators
        document.querySelectorAll('.nt-drop-before, .nt-drop-after').forEach((n) => {
            n.classList.remove('nt-drop-before', 'nt-drop-after');
        });
        document.querySelectorAll('.nt-composer-tokens.is-drag-over').forEach((n) => {
            n.classList.remove('is-drag-over');
        });

        const zones = Array.from(document.querySelectorAll('#nt-studio-modal .nt-composer-tokens[data-nt-drop-zone]'));
        let matched = null;

        for (const zone of zones) {
            const mode = zone.getAttribute('data-nt-drop-zone');
            if (drag.source === 'composer' && drag.mode !== mode) continue;
            const zRect = zone.getBoundingClientRect();
            if (clientX >= zRect.left - 16 && clientX <= zRect.right + 16 && clientY >= zRect.top - 16 && clientY <= zRect.bottom + 16) {
                zone.classList.add('is-drag-over');
                const pills = Array.from(zone.querySelectorAll('.nt-token'));
                let insertIndex = pills.length;
                let indicatorPill = null;
                let indicatorAfter = true;

                for (let i = 0; i < pills.length; i++) {
                    const r = pills[i].getBoundingClientRect();
                    // Same row check (within vertical bounds)
                    if (clientY >= r.top - 12 && clientY <= r.bottom + 12) {
                        const midX = r.left + r.width / 2;
                        if (clientX < midX) {
                            insertIndex = i;
                            indicatorPill = pills[i];
                            indicatorAfter = false;
                            break;
                        } else {
                            insertIndex = i + 1;
                            indicatorPill = pills[i];
                            indicatorAfter = true;
                        }
                    }
                }

                if (indicatorPill) {
                    indicatorPill.classList.add(indicatorAfter ? 'nt-drop-after' : 'nt-drop-before');
                }
                matched = { mode, index: insertIndex };
                break;
            }
        }
        drag.dropTarget = matched;
    }

    function applyPointerDrop(drag, target) {
        const { mode, index } = target;
        state.activeMode = mode;
        const tokens = getTokens(mode);

        if (drag.source === 'composer' && drag.mode === mode) {
            const fromIdx = drag.index;
            let toIdx = index;
            if (fromIdx < 0 || fromIdx >= tokens.length) return;
            if (fromIdx === toIdx || fromIdx + 1 === toIdx) return;
            const [moved] = tokens.splice(fromIdx, 1);
            if (fromIdx < toIdx) toIdx--;
            tokens.splice(toIdx, 0, moved);
            commitTokens(mode, tokens, toIdx);
        } else if (drag.source === 'palette' && drag.key) {
            const newTok = {
                type: 'var',
                key: drag.key,
                unknown: false,
                fallback: '',
                transform: '',
                optional: false,
                prefix: '',
                suffix: '',
            };
            const toIdx = Math.max(0, Math.min(index, tokens.length));
            tokens.splice(toIdx, 0, newTok);
            commitTokens(mode, tokens, toIdx);
        }
    }

    function cleanupPointerDrag() {
        const drag = state.drag;
        if (drag) {
            if (drag.el) drag.el.classList.remove('is-dragging');
            if (drag.ghost) drag.ghost.remove();
        }
        document.body.style.userSelect = '';
        document.querySelectorAll('.nt-drop-before, .nt-drop-after').forEach((n) => {
            n.classList.remove('nt-drop-before', 'nt-drop-after');
        });
        document.querySelectorAll('.nt-composer-tokens.is-drag-over').forEach((n) => {
            n.classList.remove('is-drag-over');
        });
        state.drag = null;
    }

    function insertVariableIntoActive(key) {
        const cfg = getCurrentScopeConfig();
        if (state.activeScope !== 'default' && !cfg.enabled) return;
        const mode = (state.activeMode === 'filename' && cfg.namingPattern !== 'custom') ? 'dir' : state.activeMode;
        const tokens = getTokens(mode);
        const newTok = {
            type: 'var',
            key,
            unknown: false,
            fallback: '',
            transform: '',
            optional: false,
            prefix: '',
            suffix: '',
        };
        const sel = state.selectedToken[mode];
        let pos = (sel >= 0 && sel < tokens.length) ? sel + 1 : tokens.length;
        // 智能自动补分隔符：若前一个令牌已是变量标签，目录模式自动补 '/'，文件名模式自动补 ' - '
        const prevTok = pos > 0 ? tokens[pos - 1] : null;
        if (prevTok && prevTok.type === 'var') {
            tokens.splice(pos, 0, mode === 'dir' ? { type: 'sep' } : { type: 'text', value: ' - ' });
            pos++;
        }
        tokens.splice(pos, 0, newTok);
        commitTokens(mode, tokens, pos);
    }

    // =========================================================================
    // 7. 预设与全部模板保存（写入 data.json + settings.json）
    // =========================================================================

    async function submitSavePreset(mode) {
        const nameInp = document.getElementById(`nt-modal-save-preset-name-${mode}`);
        if (!nameInp) return;
        const name = nameInp.value.trim();
        const template = getTemplateValue(mode);
        if (!name) {
            if (typeof window.showError === 'function') window.showError('请输入预设名称');
            nameInp.focus();
            return;
        }
        try {
            const res = await fetch('/api/music/naming-presets', {
                method: 'POST',
                headers: getAuthHeaders(),
                body: JSON.stringify({ name, type: mode, template }),
            });
            const data = await res.json().catch(() => null);
            if (!res.ok || !data?.success) {
                if (typeof window.showError === 'function') window.showError(data?.message || '保存自定义预设失败');
                return;
            }
            if (Array.isArray(data.presets)) state.userPresets = data.presets;
            state.savePresetOpen[mode] = false;
            renderLeftColumn();
            if (typeof window.showToast === 'function') window.showToast('success', `已保存预设「${name}」到 data.json`);
        } catch (err) {
            if (typeof window.showError === 'function') window.showError('保存预设请求失败');
        }
    }

    async function deleteUserPreset(id) {
        if (!id) return;
        try {
            const res = await fetch(`/api/music/naming-presets?id=${encodeURIComponent(id)}`, {
                method: 'DELETE',
                headers: getAuthHeaders(),
                body: JSON.stringify({ id }),
            });
            const data = await res.json().catch(() => null);
            if (res.ok && data?.success) {
                state.userPresets = Array.isArray(data.presets) ? data.presets : state.userPresets.filter((p) => p.id !== id);
                renderLeftColumn();
            }
        } catch (_) { /* ignore */ }
    }

    function collectAllValidationErrors() {
        const engine = getEngine();
        if (!engine) return [];
        const errors = [];
        const dDir = engine.validateDirTemplate(state.draftDefault.downloadDirTemplate);
        if (!dDir.valid) errors.push(`[通用目录] ${dDir.error}`);
        if (state.draftDefault.namingPattern === 'custom') {
            const dName = engine.validateNamingTemplate(state.draftDefault.customNamingTemplate);
            if (!dName.valid) errors.push(`[通用命名] ${dName.error}`);
        }
        Object.entries(state.platformTemplates || {}).forEach(([k, ov]) => {
            if (!ov || !ov.enabled) return;
            const pLabel = engine.getPlatformDisplayName(k);
            if (ov.downloadDirTemplate !== undefined) {
                const pv = engine.validateDirTemplate(ov.downloadDirTemplate);
                if (!pv.valid) errors.push(`[${pLabel}目录] ${pv.error}`);
            }
            if (ov.namingPattern === 'custom' && ov.customNamingTemplate !== undefined) {
                const pn = engine.validateNamingTemplate(ov.customNamingTemplate);
                if (!pn.valid) errors.push(`[${pLabel}命名] ${pn.error}`);
            }
        });
        return errors;
    }

    function updateModalSaveState() {
        const btn = document.getElementById('nt-modal-save-btn');
        const footerStatus = document.getElementById('nt-modal-footer-status');
        const errors = collectAllValidationErrors();
        const hasErr = errors.length > 0;
        if (btn) {
            btn.disabled = hasErr;
            btn.classList.toggle('opacity-50', hasErr);
            btn.classList.toggle('cursor-not-allowed', hasErr);
            btn.title = hasErr ? errors.join('\n') : '保存并应用全部模板';
        }
        if (footerStatus) {
            if (hasErr) {
                footerStatus.innerHTML = `<i class="fas fa-times-circle text-red-500 shrink-0"></i><span class="text-red-600 dark:text-red-400 font-semibold">校验未通过（无法保存）：${escapeHtml(errors[0])}</span>`;
            } else {
                footerStatus.innerHTML = `<i class="fas fa-info-circle text-sky-500 shrink-0"></i><span>仅作用于下载目录 <code class="font-mono text-[10px]">music/</code> 与缓存目录，不触碰外部自定义目录。</span>`;
            }
        }
    }

    async function saveAllFromModal() {
        const errors = collectAllValidationErrors();
        if (errors.length > 0) {
            if (typeof window.showError === 'function') window.showError(`模板校验未通过：${errors[0]}`);
            updateModalSaveState();
            return;
        }
        // 1. Sync draftDefault back to hidden inputs in settings
        const sel = document.getElementById(PATTERN_SELECT_ID);
        const fileInp = document.getElementById(FILE_INPUT_ID);
        const dirInp = document.getElementById(DIR_INPUT_ID);
        if (sel) sel.value = state.draftDefault.namingPattern;
        if (fileInp) fileInp.value = state.draftDefault.customNamingTemplate;
        if (dirInp) dirInp.value = state.draftDefault.downloadDirTemplate;

        // 2. Save per-platform overrides to user's data.json
        try {
            const res = await fetch('/api/music/naming-platform-templates', {
                method: 'POST',
                headers: getAuthHeaders(),
                body: JSON.stringify({ platformTemplates: state.platformTemplates }),
            });
            const data = await res.json().catch(() => null);
            if (!res.ok || !data?.success) {
                if (typeof window.showError === 'function') window.showError(data?.message || '保存分平台模板失败');
                return;
            }
            if (data.platformTemplates) state.platformTemplates = data.platformTemplates;
        } catch (err) {
            if (typeof window.showError === 'function') window.showError('保存分平台模板请求失败');
            return;
        }

        // 3. Close modal and invoke existing saveNamingTemplates (include platformChanged so per-platform edits also prompt organize!)
        const platformChanged = JSON.stringify(state.platformTemplates || {}) !== state.initialPlatformSnapshot;
        closeModal();
        renderSettingsSummaryCard();
        if (typeof window.saveNamingTemplates === 'function') {
            await window.saveNamingTemplates({ platformChanged });
        }
    }

    // =========================================================================
    // 8. 兼容接口与初始化
    // =========================================================================

    function syncAll() {
        pullDraftFromSettingsInputs();
        renderSettingsSummaryCard();
        if (state.modalOpen) renderModalContent();
        loadAllRemoteData(false);
    }

    function init() {
        if (!document.getElementById('naming-template-editor-card')) return;
        syncAll();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        setTimeout(init, 0);
    }

    window.NamingTemplateEditor = {
        init,
        syncAll,
        openModal,
        closeModal,
        loadAllRemoteData,
        renderSettingsSummaryCard,
        setSyncApplyDirTemplate: (enabled) => {
            state.syncApplyDirTemplate = !!enabled;
            state.syncStatusLoaded = true;
            if (state.modalOpen) renderLeftColumn();
        },
        setActiveMode: (m) => { state.activeMode = m; },
        renderSampleFieldSnapshot: () => { },
    };
})();
