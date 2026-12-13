/**
 * 管理后台 — 系统默认文件命名与下载目录可视化模板工作室 (Admin Naming Studio)
 * 与 Web 播放器前端完全同步的设计语言与交互：
 * - 设置页精简摘要卡片 + 点击弹出宽屏双栏工作室弹窗
 * - Pointer Events 丝滑拖拽（框内标签重排 + 变量库直接拖入任意位置）
 * - 点击标签可视化配置（兜底值 / 大小写 / 条件省略 / 前后缀 / 左移右移 / 删除）
 * - 可视化标签 / 自定义代码双模式 + ? 语法速查 + 严格校验拦截
 * - 可展开的多平台文件夹树实时预览（含 music/ 与 cache/ 对比）
 */
(function () {
    'use strict';

    const PATTERN_ID = 'config-cache-naming-pattern';
    const FILE_ID = 'config-cache-custom-naming-template';
    const DIR_ID = 'config-cache-download-dir-template';
    const PLAT_ID = 'config-cache-platform-templates';

    const PLATFORM_SCOPES = [
        { key: 'default', label: '通用默认' },
        { key: 'tx', label: 'QQ音乐' },
        { key: 'wy', label: '网易云音乐' },
        { key: 'kg', label: '酷狗音乐' },
        { key: 'kw', label: '酷我音乐' },
        { key: 'mg', label: '咪咕音乐' },
        { key: 'local', label: '本地音乐' },
    ];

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

    const PATTERN_OPTIONS = [
        { value: 'standard', label: '标准 (歌名_-_歌手_-_音源_-_ID_-_音质)' },
        { value: 'simple', label: '简洁 (歌名 - 歌手 - 音质 - 专辑)' },
        { value: 'singer_name_quality_album', label: '歌手 - 歌名 - 音质 - 专辑' },
        { value: 'singer_name', label: '歌手 - 歌名' },
        { value: 'name_singer', label: '歌名 - 歌手' },
        { value: 'custom', label: '自定义模板（高级）' },
    ];

    const CATEGORY_META = [
        { id: 'song', label: '歌曲信息', cls: 'ant-cat-song' },
        { id: 'audio', label: '音质技术', cls: 'ant-cat-audio' },
        { id: 'source', label: '来源编号', cls: 'ant-cat-source' },
    ];

    const state = {
        open: false,
        helpOpen: false,
        activeScope: 'default',
        activeMode: 'dir',
        rawMode: { dir: false, filename: false },
        selectedToken: { dir: -1, filename: -1 },
        paletteTab: 'common',
        previewRootMode: 'music', // 'music' | 'data' | 'sync'
        collapsedFolders: new Set(),
        expandedSongKey: '',
        draft: {
            namingPattern: 'simple',
            customNamingTemplate: '{name} - {singer}',
            downloadDirTemplate: '',
            platformTemplates: {},
        },
        history: [],
        historyIdx: -1,
        drag: null,
    };

    const COMMON_KEYS = new Set(['name', 'singer', 'albumName', 'platform', 'year', 'track', 'quality', 'language', 'genre', 'ext']);

    function pushHistory() {
        const snap = JSON.stringify(state.draft);
        if (state.historyIdx >= 0 && state.history[state.historyIdx] === snap) return;
        state.history = state.history.slice(0, state.historyIdx + 1);
        state.history.push(snap);
        if (state.history.length > 25) state.history.shift();
        state.historyIdx = state.history.length - 1;
        updateUndoRedo();
    }

    function applyHistory(idx) {
        if (idx < 0 || idx >= state.history.length) return;
        try {
            state.draft = JSON.parse(state.history[idx]);
            state.historyIdx = idx;
            state.selectedToken = { dir: -1, filename: -1 };
            renderModal();
        } catch (_) { /* ignore */ }
    }

    function updateUndoRedo() {
        const u = document.getElementById('ant-btn-undo');
        const r = document.getElementById('ant-btn-redo');
        if (u) u.disabled = state.historyIdx <= 0;
        if (r) r.disabled = state.historyIdx < 0 || state.historyIdx >= state.history.length - 1;
    }

    const getEngine = () => window.LxNamingTemplate;

    const escapeHtml = (str) => String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    function pullFromFormInputs() {
        const engine = getEngine();
        const patEl = document.getElementById(PATTERN_ID);
        const fileEl = document.getElementById(FILE_ID);
        const dirEl = document.getElementById(DIR_ID);
        const platEl = document.getElementById(PLAT_ID);
        state.draft.namingPattern = engine
            ? engine.normalizeNamingPattern(patEl?.value || 'simple')
            : (patEl?.value || 'simple');
        state.draft.customNamingTemplate = fileEl?.value || (engine ? engine.DEFAULT_CUSTOM_TEMPLATE : '{name} - {singer}');
        state.draft.downloadDirTemplate = dirEl?.value || '';
        let parsedPlat = {};
        if (platEl && platEl.value) {
            try {
                const raw = JSON.parse(platEl.value);
                if (raw && typeof raw === 'object') parsedPlat = raw;
            } catch (_) { /* ignore */ }
        }
        state.draft.platformTemplates = parsedPlat;
    }

    function pushToFormInputs() {
        const patEl = document.getElementById(PATTERN_ID);
        const fileEl = document.getElementById(FILE_ID);
        const dirEl = document.getElementById(DIR_ID);
        const platEl = document.getElementById(PLAT_ID);
        if (patEl) {
            patEl.value = state.draft.namingPattern;
            patEl.dispatchEvent(new Event('change', { bubbles: true }));
        }
        if (fileEl) {
            fileEl.value = state.draft.customNamingTemplate;
            fileEl.dispatchEvent(new Event('input', { bubbles: true }));
        }
        if (dirEl) {
            dirEl.value = state.draft.downloadDirTemplate;
            dirEl.dispatchEvent(new Event('input', { bubbles: true }));
        }
        if (platEl) {
            platEl.value = JSON.stringify(state.draft.platformTemplates || {});
            platEl.dispatchEvent(new Event('input', { bubbles: true }));
        }
        const adminApp = window.app || (typeof app !== 'undefined' ? app : null);
        if (adminApp && typeof adminApp.syncCustomSelects === 'function') {
            adminApp.syncCustomSelects();
        }
        renderSummaryCard();
    }

    function getActiveConfig() {
        if (state.activeScope === 'default') {
            return {
                enabled: true,
                namingPattern: state.draft.namingPattern,
                customNamingTemplate: state.draft.customNamingTemplate,
                downloadDirTemplate: state.draft.downloadDirTemplate,
            };
        }
        const ov = state.draft.platformTemplates?.[state.activeScope];
        if (ov && ov.enabled) {
            return {
                enabled: true,
                namingPattern: ov.namingPattern || state.draft.namingPattern,
                customNamingTemplate: ov.customNamingTemplate !== undefined ? ov.customNamingTemplate : state.draft.customNamingTemplate,
                downloadDirTemplate: ov.downloadDirTemplate !== undefined ? ov.downloadDirTemplate : state.draft.downloadDirTemplate,
            };
        }
        return {
            enabled: false,
            namingPattern: state.draft.namingPattern,
            customNamingTemplate: state.draft.customNamingTemplate,
            downloadDirTemplate: state.draft.downloadDirTemplate,
        };
    }

    function ensureScopeOverride() {
        if (state.activeScope === 'default') return null;
        if (!state.draft.platformTemplates) state.draft.platformTemplates = {};
        if (!state.draft.platformTemplates[state.activeScope]) {
            state.draft.platformTemplates[state.activeScope] = {
                enabled: true,
                namingPattern: state.draft.namingPattern,
                customNamingTemplate: state.draft.customNamingTemplate,
                downloadDirTemplate: state.draft.downloadDirTemplate,
            };
        }
        return state.draft.platformTemplates[state.activeScope];
    }

    function getTemplateVal(mode) {
        const cfg = getActiveConfig();
        return mode === 'filename' ? cfg.customNamingTemplate : cfg.downloadDirTemplate;
    }

    function setTemplateVal(mode, val) {
        if (state.activeScope === 'default') {
            if (mode === 'filename') state.draft.customNamingTemplate = val;
            else state.draft.downloadDirTemplate = val;
            return;
        }
        const ov = ensureScopeOverride();
        if (!ov) return;
        ov.enabled = true;
        if (mode === 'filename') ov.customNamingTemplate = val;
        else ov.downloadDirTemplate = val;
    }

    function setPatternVal(val) {
        if (state.activeScope === 'default') {
            state.draft.namingPattern = val;
            return;
        }
        const ov = ensureScopeOverride();
        if (!ov) return;
        ov.enabled = true;
        ov.namingPattern = val;
    }

    function getTokens(mode) {
        const engine = getEngine();
        return engine ? engine.parseTemplateToTokens(getTemplateVal(mode), mode === 'dir') : [];
    }

    function commitTokens(mode, tokens, selectIdx) {
        const engine = getEngine();
        if (!engine) return;
        setTemplateVal(mode, engine.serializeTokensToTemplate(tokens, mode === 'dir'));
        if (typeof selectIdx === 'number') state.selectedToken[mode] = selectIdx;
        else if (state.selectedToken[mode] >= tokens.length) state.selectedToken[mode] = -1;
        pushHistory();
        renderModal();
    }

    // =========================================================================
    // 1. 设置页精简摘要卡片
    // =========================================================================

    function renderMiniTokens(tpl, isDir) {
        const engine = getEngine();
        if (!engine) return escapeHtml(tpl);
        const tokens = engine.parseTemplateToTokens(tpl, isDir);
        if (!tokens.length) {
            return `<span class="ant-muted-italic">${isDir ? '不分子目录（直接平铺保存在 music/<用户>/）' : '未设置'}</span>`;
        }
        return tokens.map((tok) => {
            if (tok.type === 'sep') return `<span class="ant-mini-sep">/</span>`;
            if (tok.type === 'text') return `<span class="ant-mini-text">${escapeHtml(tok.value)}</span>`;
            const def = engine.getVariableDef(tok.key);
            const tone = tok.unknown ? 'danger' : (def?.tone || 'indigo');
            const fb = tok.fallback ? `|${tok.fallback}` : '';
            return `<span class="ant-mini-pill ant-tone-${tone}">${escapeHtml(def ? def.label : tok.key)}${fb ? `<em>${escapeHtml(fb)}</em>` : ''}</span>`;
        }).join('');
    }

    function renderSummaryCard() {
        const host = document.getElementById('admin-naming-summary-body');
        const engine = getEngine();
        if (!host || !engine) return;

        pullFromFormInputs();
        const pat = state.draft.namingPattern;
        const patOpt = PATTERN_OPTIONS.find((o) => o.value === pat);
        const sample = engine.PREVIEW_SAMPLES[0];
        const ctx = engine.extractContext(sample.song, sample.song.quality);
        const dirRendered = engine.renderSubDirTemplate(state.draft.downloadDirTemplate, ctx);
        const baseRendered = engine.renderBaseNameBySettings(sample.song, sample.song.quality, {
            namingPattern: pat,
            customNamingTemplate: state.draft.customNamingTemplate,
        });
        const ext = sample.ext || 'flac';
        const musicPath = dirRendered ? `music/<user>/${dirRendered}/${baseRendered}.${ext}` : `music/<user>/${baseRendered}.${ext}`;
        const cachePath = `cache/<user>/${baseRendered}.${ext}`;

        const dirVal = engine.validateDirTemplate(state.draft.downloadDirTemplate);
        const nameVal = pat === 'custom' ? engine.validateNamingTemplate(state.draft.customNamingTemplate) : { valid: true };
        const hasErr = !dirVal.valid || !nameVal.valid;
        const enabledPlatLabels = PLATFORM_SCOPES
            .filter((p) => p.key !== 'default' && state.draft.platformTemplates?.[p.key]?.enabled)
            .map((p) => p.label);

        host.innerHTML = `
            <div class="ant-summary-rows">
                <div class="ant-summary-row">
                    <span class="ant-summary-label">默认下载子目录：</span>
                    <div class="ant-mini-row">${renderMiniTokens(state.draft.downloadDirTemplate, true)}</div>
                </div>
                <div class="ant-summary-row">
                    <span class="ant-summary-label">默认文件命名：</span>
                    ${pat === 'custom'
                ? `<div class="ant-mini-row">${renderMiniTokens(state.draft.customNamingTemplate, false)}</div>`
                : `<span class="ant-summary-val">${escapeHtml(patOpt?.label || pat)}</span>`}
                </div>
                ${enabledPlatLabels.length ? `
                <div class="ant-summary-row">
                    <span class="ant-summary-label">平台独立覆盖：</span>
                    <div class="ant-mini-row">${enabledPlatLabels.map((lbl) => `<span class="ant-mini-pill ant-tone-violet">${escapeHtml(lbl)}</span>`).join('')}</div>
                </div>` : ''}
                <div class="ant-summary-paths">
                    <div class="ant-summary-path-line"><span class="ant-path-badge is-music">下载 music/</span><code>${escapeHtml(musicPath)}</code></div>
                    <div class="ant-summary-path-line"><span class="ant-path-badge is-cache">缓存 cache/</span><code>${escapeHtml(cachePath)}</code></div>
                </div>
                ${hasErr ? `<div class="ant-err-banner">当前模板存在校验错误，请打开可视化配置面板修正后再保存：${escapeHtml(dirVal.error || nameVal.error || '')}</div>` : ''}
            </div>
        `;
    }

    // =========================================================================
    // 2. 弹出式双栏工作室弹窗
    // =========================================================================

    function ensureModal() {
        let modal = document.getElementById('admin-naming-studio-modal');
        if (modal) return modal;

        modal = document.createElement('div');
        modal.id = 'admin-naming-studio-modal';
        modal.className = 'ant-modal-overlay';
        modal.innerHTML = `
            <div class="ant-modal-backdrop" id="ant-modal-backdrop"></div>
            <div class="ant-modal-dialog" role="dialog" aria-modal="true" aria-label="系统默认文件命名与下载目录模板配置">
                <div class="ant-modal-header">
                    <div class="ant-header-left">
                        <div class="ant-header-icon"><i class="fas fa-magic"></i></div>
                        <div>
                            <div class="ant-header-title-row">
                                <h3>系统默认文件命名与下载目录模板配置</h3>
                                <button type="button" id="ant-help-toggle" class="ant-help-pill"><i class="fas fa-question-circle"></i> 语法说明</button>
                            </div>
                            <p class="ant-header-sub">拖拽变量构建路径 · 点击标签配置兜底/大小写/条件省略 · 未单独设置的用户将继承此默认规则</p>
                        </div>
                    </div>
                    <div class="ant-tb-group">
                        <button type="button" id="ant-btn-undo" disabled class="ant-tb-btn" title="撤销 (Ctrl+Z)"><i class="fas fa-undo"></i> 撤销</button>
                        <button type="button" id="ant-btn-redo" disabled class="ant-tb-btn" title="重做 (Ctrl+Y)"><i class="fas fa-redo"></i> 重做</button>
                        <button type="button" id="ant-modal-close" class="ant-close-btn" aria-label="关闭">&times;</button>
                    </div>
                </div>

                <div id="ant-help-drawer" class="ant-help-drawer" style="display:none;">
                    <div class="ant-help-grid">
                        <div class="ant-help-item"><b><code>{变量}</code> 基础变量</b><p>如 <code>{singer}</code>、<code>{albumName}</code>、<code>{year}</code>；支持拖入或点击插入。</p></div>
                        <div class="ant-help-item"><b><code>{变量|兜底}</code> 缺失兜底</b><p>某平台字段为空时自动使用兜底词，如 <code>{albumName|单曲}</code>。</p></div>
                        <div class="ant-help-item"><b><code>[前缀{变量}后缀]</code> 条件省略</b><p>变量为空时连同前后缀整块隐藏，如 <code>[{track} - ]{name}</code>。</p></div>
                        <div class="ant-help-item"><b><code>{$upper:变量}</code> 大小写</b><p><code>$upper:</code> 转大写，<code>$lower:</code> 转小写。</p></div>
                        <div class="ant-help-item"><b><code>/</code> 多级目录</b><p>仅目录模板可用 <code>/</code> 分隔最多 5 级目录，空段自动折叠。</p></div>
                        <div class="ant-help-item"><b>严格合法性校验</b><p>未识别的变量、未闭合的 <code>{}</code> / <code>[]</code> 或非法路径将拦截应用。</p></div>
                    </div>
                </div>

                <div id="ant-platform-tabs" class="ant-platform-tabs"></div>

                <div class="ant-modal-body">
                    <div class="ant-cols">
                        <div class="ant-col-left" id="ant-col-left"></div>
                        <div class="ant-col-right" id="ant-col-right"></div>
                    </div>
                </div>

                <div class="ant-modal-footer">
                    <div id="ant-footer-status" class="ant-footer-status">应用后将同步写入配置表单，请记得点击后台底部的「保存配置」持久化。</div>
                    <div class="ant-footer-actions">
                        <button type="button" id="ant-btn-cancel" class="ant-btn-cancel">取消</button>
                        <button type="button" id="ant-btn-apply" class="ant-btn-emerald"><i class="fas fa-check"></i> 应用到配置表单</button>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(modal);

        modal.querySelector('#ant-modal-backdrop')?.addEventListener('click', closeModal);
        modal.querySelector('#ant-modal-close')?.addEventListener('click', closeModal);
        modal.querySelector('#ant-btn-cancel')?.addEventListener('click', closeModal);
        modal.querySelector('#ant-btn-undo')?.addEventListener('click', () => applyHistory(state.historyIdx - 1));
        modal.querySelector('#ant-btn-redo')?.addEventListener('click', () => applyHistory(state.historyIdx + 1));
        modal.querySelector('#ant-help-toggle')?.addEventListener('click', () => {
            state.helpOpen = !state.helpOpen;
            const d = modal.querySelector('#ant-help-drawer');
            if (d) d.style.display = state.helpOpen ? 'block' : 'none';
        });
        modal.querySelector('#ant-btn-apply')?.addEventListener('click', () => {
            const errs = collectErrors();
            if (errs.length > 0) return;
            pushToFormInputs();
            closeModal();
            if (window.app && typeof window.app.showToast === 'function') {
                window.app.showToast('已更新系统默认模板，请点击底部「保存配置」生效', 'success');
            }
        });
        document.addEventListener('keydown', (e) => {
            if (!state.open) return;
            if (e.key === 'Escape') { closeModal(); return; }
            const tag = (e.target && e.target.tagName) || '';
            if (tag === 'INPUT' || tag === 'TEXTAREA') return;
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                applyHistory(e.shiftKey ? state.historyIdx + 1 : state.historyIdx - 1);
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
                e.preventDefault();
                applyHistory(state.historyIdx + 1);
            }
        });

        return modal;
    }

    function openModal() {
        pullFromFormInputs();
        state.activeScope = 'default';
        state.selectedToken = { dir: -1, filename: -1 };
        state.history = [];
        state.historyIdx = -1;
        const modal = ensureModal();
        state.open = true;
        modal.classList.add('is-open');
        pushHistory();
        renderModal();
    }

    function closeModal() {
        const modal = document.getElementById('admin-naming-studio-modal');
        if (modal) modal.classList.remove('is-open');
        state.open = false;
        cleanupDrag();
    }

    function collectErrors() {
        const engine = getEngine();
        if (!engine) return [];
        const errs = [];
        const dv = engine.validateDirTemplate(state.draft.downloadDirTemplate);
        if (!dv.valid) errs.push(`[通用子目录] ${dv.error}`);
        if (state.draft.namingPattern === 'custom') {
            const nv = engine.validateNamingTemplate(state.draft.customNamingTemplate);
            if (!nv.valid) errs.push(`[通用文件名] ${nv.error}`);
        }
        Object.entries(state.draft.platformTemplates || {}).forEach(([key, ov]) => {
            if (!ov || !ov.enabled) return;
            const scopeLbl = PLATFORM_SCOPES.find((p) => p.key === key)?.label || key;
            const pdv = engine.validateDirTemplate(ov.downloadDirTemplate || '');
            if (!pdv.valid) errs.push(`[${scopeLbl}子目录] ${pdv.error}`);
            const pPat = ov.namingPattern || state.draft.namingPattern;
            if (pPat === 'custom') {
                const pnv = engine.validateNamingTemplate(ov.customNamingTemplate || '');
                if (!pnv.valid) errs.push(`[${scopeLbl}文件名] ${pnv.error}`);
            }
        });
        return errs;
    }

    function renderPlatformTabs() {
        const bar = document.getElementById('ant-platform-tabs');
        if (!bar) return;
        bar.innerHTML = PLATFORM_SCOPES.map((p) => {
            const isActive = state.activeScope === p.key;
            const hasOv = p.key !== 'default' && Boolean(state.draft.platformTemplates?.[p.key]?.enabled);
            return `<button type="button" class="ant-platform-tab ${isActive ? 'is-active' : ''}" data-ant-scope="${p.key}">
                <span>${escapeHtml(p.label)}</span>
                ${hasOv ? '<span class="ant-platform-dot" title="已启用平台独立默认规则"></span>' : ''}
            </button>`;
        }).join('');
        bar.querySelectorAll('[data-ant-scope]').forEach((b) => {
            b.addEventListener('click', () => {
                state.activeScope = b.getAttribute('data-ant-scope') || 'default';
                state.selectedToken = { dir: -1, filename: -1 };
                renderModal();
            });
        });
    }

    function updateFooterState() {
        const btn = document.getElementById('ant-btn-apply');
        const status = document.getElementById('ant-footer-status');
        const errs = collectErrors();
        const hasErr = errs.length > 0;
        if (btn) {
            btn.disabled = hasErr;
            btn.style.opacity = hasErr ? '0.5' : '';
            btn.style.cursor = hasErr ? 'not-allowed' : '';
        }
        if (status) {
            status.innerHTML = hasErr
                ? `<span class="ant-err-text">✖ 校验未通过：${escapeHtml(errs[0])}</span>`
                : '应用后将同步写入配置表单，请点击后台底部的「保存配置」持久化生效。';
        }
    }

    function renderModal() {
        if (!state.open) return;
        renderLeft();
        renderRight();
        updateFooterState();
    }

    function renderComposerCardHtml(mode) {
        const engine = getEngine();
        const isDir = mode === 'dir';
        const isRaw = !!state.rawMode[mode];
        const rawVal = getTemplateVal(mode);
        const tokens = engine ? engine.parseTemplateToTokens(rawVal, isDir) : [];
        const selIdx = state.selectedToken[mode];
        const validation = engine
            ? (isDir ? engine.validateDirTemplate(rawVal) : engine.validateNamingTemplate(rawVal))
            : { valid: true, warnings: [] };
        const presets = isDir ? BUILTIN_DIR_PRESETS : BUILTIN_FILE_PRESETS;
        const normVal = engine
            ? (isDir ? engine.normalizeDownloadDirTemplate(rawVal) : engine.normalizeCustomNamingTemplate(rawVal))
            : rawVal.trim();

        const tokensHtml = tokens.length ? tokens.map((tok, idx) => {
            const selCls = idx === selIdx ? 'is-selected' : '';
            if (tok.type === 'sep') {
                return `<span class="ant-token ant-token-sep ${selCls}" data-ant-mode="${mode}" data-ant-idx="${idx}"><span>/</span><button type="button" class="ant-tok-del" data-ant-del="${idx}" data-ant-mode="${mode}">&times;</button></span>`;
            }
            if (tok.type === 'text') {
                return `<span class="ant-token ant-token-text ${selCls}" data-ant-mode="${mode}" data-ant-idx="${idx}"><span>${escapeHtml(tok.value.replace(/ /g, '␣'))}</span><button type="button" class="ant-tok-del" data-ant-del="${idx}" data-ant-mode="${mode}">&times;</button></span>`;
            }
            const def = engine ? engine.getVariableDef(tok.key) : null;
            const tone = tok.unknown ? 'danger' : (def?.tone || 'indigo');
            const badges = [];
            if (tok.unknown) badges.push(`<span class="ant-badge ant-badge-danger">?</span>`);
            if (tok.fallback) badges.push(`<span class="ant-badge ant-badge-fb">|${escapeHtml(tok.fallback)}</span>`);
            if (tok.transform === 'upper') badges.push(`<span class="ant-badge ant-badge-case">AA</span>`);
            else if (tok.transform === 'lower') badges.push(`<span class="ant-badge ant-badge-case">aa</span>`);
            if (tok.optional) badges.push(`<span class="ant-badge ant-badge-opt">空省</span>`);

            return `<span class="ant-token ant-tone-${tone} ${selCls}" data-ant-mode="${mode}" data-ant-idx="${idx}">
                <span class="ant-grip">⋮⋮</span>
                <span>${escapeHtml(def ? def.label : tok.key)}</span>
                ${badges.join('')}
                <button type="button" class="ant-tok-del" data-ant-del="${idx}" data-ant-mode="${mode}">&times;</button>
            </span>`;
        }).join('') : `<span class="ant-empty-hint">${isDir ? '当前不分子目录 — 点击或从右侧拖入变量标签' : '点击或从右侧拖入变量标签构建文件名'}</span>`;

        return `
            <div class="ant-card">
                <div class="ant-card-head">
                    <span class="ant-card-title">${isDir ? '<i class="fas fa-folder-open ant-icon-sky"></i> 系统默认下载保存子目录模板' : '<i class="fas fa-file-signature ant-icon-emerald"></i> 系统默认自定义文件命名模板'}</span>
                    <div class="ant-mode-switch">
                        <button type="button" class="ant-mode-btn ${!isRaw ? 'is-active' : ''}" data-ant-switch="${mode}" data-ant-raw="0">可视化标签</button>
                        <button type="button" class="ant-mode-btn ${isRaw ? 'is-active' : ''}" data-ant-switch="${mode}" data-ant-raw="1">自定义代码</button>
                    </div>
                </div>
                <div class="ant-composer ${state.activeMode === mode ? 'is-active' : ''}" data-ant-drop="${mode}">
                    ${!isRaw ? `<div class="ant-tokens-box" data-ant-drop="${mode}">${tokensHtml}</div>` : `
                        <div class="ant-raw-box">
                            <input type="text" id="ant-raw-${mode}" value="${escapeHtml(rawVal)}" class="ant-raw-input" autocomplete="off" spellcheck="false" placeholder="${isDir ? '例如 {singer}/[{year} - ]{albumName|单曲}' : '例如 [{track} - ]{name} - {singer}'}">
                            <div class="ant-raw-status" id="ant-raw-status-${mode}">
                                ${!validation.valid ? `<span class="ant-err-text">✖ ${escapeHtml(validation.error)}</span>` : (validation.warnings?.length ? `<span class="ant-warn-text">⚠ ${escapeHtml(validation.warnings[0])}</span>` : `<span class="ant-ok-text">✓ 语法校验通过</span>`)}
                                <span>${rawVal.length}/300</span>
                            </div>
                        </div>
                    `}
                    <div class="ant-toolbar">
                        <div class="ant-tb-group">
                            ${isDir ? `<button type="button" class="ant-tb-btn" data-ant-sep="${mode}" data-ant-kind="sep">+ / 下级目录</button>` : ''}
                            <button type="button" class="ant-tb-btn" data-ant-sep="${mode}" data-ant-kind="text" data-ant-val=" - ">+ " - "</button>
                            <button type="button" class="ant-tb-btn" data-ant-sep="${mode}" data-ant-kind="text" data-ant-val="_">+ "_"</button>
                            ${!isDir ? `<button type="button" class="ant-tb-btn" data-ant-sep="${mode}" data-ant-kind="text" data-ant-val=" ">+ 空格</button>` : ''}
                        </div>
                        <button type="button" class="ant-tb-btn" data-ant-clear="${mode}">${isDir ? '清空' : '重置'}</button>
                    </div>
                </div>
                <div id="ant-inspector-${mode}"></div>
                <div class="ant-presets-row">
                    <span class="ant-presets-lbl">快捷预设：</span>
                    ${presets.map((p) => `<button type="button" class="ant-preset-pill ${normVal === p.template ? 'is-active' : ''}" data-ant-preset="${escapeHtml(p.template)}" data-ant-pmode="${mode}">${escapeHtml(p.label)}</button>`).join('')}
                </div>
            </div>
        `;
    }

    function renderLeft() {
        const left = document.getElementById('ant-col-left');
        if (!left) return;
        renderPlatformTabs();
        const cfg = getActiveConfig();
        const isPlatScope = state.activeScope !== 'default';
        const scopeLabel = PLATFORM_SCOPES.find((p) => p.key === state.activeScope)?.label || state.activeScope;
        const isCustom = cfg.namingPattern === 'custom';

        const platBannerHtml = isPlatScope ? `
            <div class="ant-platform-banner ${cfg.enabled ? 'is-enabled' : ''}">
                <div>
                    <div class="ant-card-title">${escapeHtml(scopeLabel)} 独立默认规则</div>
                    <div class="ant-header-sub">${cfg.enabled ? '已启用：该平台歌曲默认优先使用以下目录与命名规则' : '未启用：当前继承「通用默认」规则，开启后可单独配置'}</div>
                </div>
                <label class="ant-toggle-wrap">
                    <input type="checkbox" id="ant-plat-enable" ${cfg.enabled ? 'checked' : ''}>
                    <span class="ant-toggle-track"><span class="ant-toggle-knob"></span></span>
                    <span class="ant-toggle-text">${cfg.enabled ? '已启用' : '继承默认'}</span>
                </label>
            </div>
        ` : '';

        left.innerHTML = `
            ${platBannerHtml}
            <div class="ant-scope-editor ${isPlatScope && !cfg.enabled ? 'is-inherited' : ''}">
                <div class="ant-card">
                    <div class="ant-card-head"><span class="ant-card-title">${isPlatScope ? `${escapeHtml(scopeLabel)} 缓存命名方式` : '系统默认缓存命名方式'}</span></div>
                    <select id="ant-pattern-select" class="form-input config-input ant-select">
                        ${PATTERN_OPTIONS.map((o) => `<option value="${o.value}" ${cfg.namingPattern === o.value ? 'selected' : ''}>${escapeHtml(o.label)}</option>`).join('')}
                    </select>
                </div>
                ${renderComposerCardHtml('dir')}
                ${isCustom ? renderComposerCardHtml('filename') : ''}
            </div>
        `;

        const platToggle = left.querySelector('#ant-plat-enable');
        if (platToggle) {
            platToggle.addEventListener('change', (e) => {
                const on = !!e.target.checked;
                const ov = ensureScopeOverride();
                if (ov) ov.enabled = on;
                pushHistory();
                renderModal();
            });
        }

        const patSel = left.querySelector('#ant-pattern-select');
        if (patSel) {
            patSel.addEventListener('change', (e) => {
                setPatternVal(e.target.value);
                state.activeMode = e.target.value === 'custom' ? 'filename' : 'dir';
                pushHistory();
                renderModal();
            });
            const adminApp = window.app || (typeof app !== 'undefined' ? app : null);
            if (adminApp && typeof adminApp.initCustomSelects === 'function') {
                adminApp.initCustomSelects();
                adminApp.syncCustomSelects?.();
            }
        }
        left.querySelectorAll('[data-ant-switch]').forEach((b) => {
            b.addEventListener('click', () => {
                const mode = b.getAttribute('data-ant-switch');
                state.activeMode = mode;
                state.rawMode[mode] = b.getAttribute('data-ant-raw') === '1';
                if (state.rawMode[mode]) state.selectedToken[mode] = -1;
                renderModal();
            });
        });
        ['dir', 'filename'].forEach((mode) => {
            const inp = left.querySelector(`#ant-raw-${mode}`);
            if (inp) {
                inp.addEventListener('focus', () => { state.activeMode = mode; });
                inp.addEventListener('input', () => {
                    state.activeMode = mode;
                    setTemplateVal(mode, inp.value);
                    const engine = getEngine();
                    const st = document.getElementById(`ant-raw-status-${mode}`);
                    if (st && engine) {
                        const v = mode === 'dir' ? engine.validateDirTemplate(inp.value) : engine.validateNamingTemplate(inp.value);
                        st.innerHTML = `${!v.valid ? `<span class="ant-err-text">✖ ${escapeHtml(v.error)}</span>` : (v.warnings?.length ? `<span class="ant-warn-text">⚠ ${escapeHtml(v.warnings[0])}</span>` : `<span class="ant-ok-text">✓ 语法校验通过</span>`)}<span>${inp.value.length}/300</span>`;
                    }
                    renderRight();
                    updateFooterState();
                });
            }
        });
        left.querySelectorAll('[data-ant-sep]').forEach((b) => {
            b.addEventListener('click', () => {
                const mode = b.getAttribute('data-ant-sep');
                const kind = b.getAttribute('data-ant-kind');
                const val = b.getAttribute('data-ant-val') || '';
                state.activeMode = mode;
                const tokens = getTokens(mode);
                const sel = state.selectedToken[mode];
                const pos = (sel >= 0 && sel < tokens.length) ? sel + 1 : tokens.length;
                tokens.splice(pos, 0, kind === 'sep' ? { type: 'sep' } : { type: 'text', value: val });
                commitTokens(mode, tokens, pos);
            });
        });
        left.querySelectorAll('[data-ant-clear]').forEach((b) => {
            b.addEventListener('click', () => {
                const mode = b.getAttribute('data-ant-clear');
                state.activeMode = mode;
                const engine = getEngine();
                setTemplateVal(mode, mode === 'dir' ? '' : (engine ? engine.DEFAULT_CUSTOM_TEMPLATE : '{name} - {singer}'));
                state.selectedToken[mode] = -1;
                renderModal();
            });
        });
        left.querySelectorAll('[data-ant-preset]').forEach((b) => {
            b.addEventListener('click', () => {
                const mode = b.getAttribute('data-ant-pmode');
                state.activeMode = mode;
                state.selectedToken[mode] = -1;
                setTemplateVal(mode, b.getAttribute('data-ant-preset') ?? '');
                renderModal();
            });
        });
        left.querySelectorAll('.ant-tok-del').forEach((b) => {
            b.addEventListener('pointerdown', (e) => e.stopPropagation());
            b.addEventListener('click', (e) => {
                e.stopPropagation();
                const mode = b.getAttribute('data-ant-mode');
                const idx = Number(b.getAttribute('data-ant-del'));
                const tokens = getTokens(mode);
                if (idx >= 0 && idx < tokens.length) {
                    tokens.splice(idx, 1);
                    state.activeMode = mode;
                    commitTokens(mode, tokens, -1);
                }
            });
        });
        left.querySelectorAll('.ant-tokens-box').forEach((box) => {
            box.addEventListener('click', (e) => {
                if (!e.target.closest('.ant-token')) {
                    state.activeMode = box.getAttribute('data-ant-drop');
                    renderModal();
                }
            });
        });
        left.querySelectorAll('.ant-token').forEach((el) => {
            el.addEventListener('pointerdown', (e) => {
                if (e.button !== 0 && e.pointerType === 'mouse') return;
                if (e.target.closest('.ant-tok-del')) return;
                startDrag(e, { source: 'composer', mode: el.getAttribute('data-ant-mode'), index: Number(el.getAttribute('data-ant-idx')), el });
            });
        });

        renderInspector('dir');
        if (isCustom) renderInspector('filename');
    }

    function renderInspector(mode) {
        const host = document.getElementById(`ant-inspector-${mode}`);
        if (!host) return;
        const idx = state.selectedToken[mode];
        const tokens = getTokens(mode);
        if (idx < 0 || idx >= tokens.length || state.rawMode[mode]) { host.innerHTML = ''; return; }
        const tok = tokens[idx];
        const engine = getEngine();

        if (tok.type === 'sep' || tok.type === 'text') {
            host.innerHTML = `
                <div class="ant-inspector">
                    <div class="ant-insp-head">
                        <span>${tok.type === 'sep' ? '目录层级分隔符 /' : '固定连接符 / 文本'}</span>
                        <button type="button" class="ant-close-sm" data-ant-iclose="1">&times;</button>
                    </div>
                    ${tok.type === 'text' ? `<input type="text" id="ant-itxt-${mode}" value="${escapeHtml(tok.value)}" class="ant-insp-input">` : ''}
                    <div class="ant-insp-foot">
                        <div class="ant-tb-group">
                            <button type="button" class="ant-tb-btn" data-ant-imove="-1" ${idx === 0 ? 'disabled' : ''}>← 左移</button>
                            <button type="button" class="ant-tb-btn" data-ant-imove="1" ${idx === tokens.length - 1 ? 'disabled' : ''}>右移 →</button>
                        </div>
                        <button type="button" class="ant-tb-btn ant-btn-danger" data-ant-idel="1">移除</button>
                    </div>
                </div>`;
            host.querySelector(`#ant-itxt-${mode}`)?.addEventListener('input', (e) => {
                const next = getTokens(mode);
                if (!next[idx]) return;
                next[idx].value = e.target.value;
                setTemplateVal(mode, engine.serializeTokensToTemplate(next, mode === 'dir'));
                renderRight();
            });
        } else {
            const def = engine.getVariableDef(tok.key);
            const sugs = def?.defaultFallbacks?.length ? def.defaultFallbacks : ['未知', '默认'];
            host.innerHTML = `
                <div class="ant-inspector">
                    <div class="ant-insp-head">
                        <span>配置标签：<b>${escapeHtml(def ? def.label : tok.key)}</b> <code id="ant-isyn-${mode}">${escapeHtml(engine.serializeVarToken(tok))}</code></span>
                        <button type="button" class="ant-close-sm" data-ant-iclose="1">&times;</button>
                    </div>
                    ${def?.availabilityHint ? `<div class="ant-insp-hint">${escapeHtml(def.availabilityHint)}</div>` : ''}
                    <div class="ant-insp-grid">
                        <div>
                            <label class="ant-insp-lbl">为空时的兜底值</label>
                            <input type="text" id="ant-ifb-${mode}" value="${escapeHtml(tok.fallback || '')}" placeholder="留空表示不兜底" class="ant-insp-input">
                            <div class="ant-sug-row">
                                ${sugs.map((s) => `<button type="button" class="ant-sug-chip" data-ant-fb="${escapeHtml(s)}">${escapeHtml(s)}</button>`).join('')}
                                ${tok.fallback ? `<button type="button" class="ant-sug-chip ant-btn-danger" data-ant-fb="">清除</button>` : ''}
                            </div>
                        </div>
                        <div>
                            <label class="ant-insp-lbl">字母大小写</label>
                            <div class="ant-seg-group">
                                <button type="button" class="ant-seg-btn ${!tok.transform ? 'is-active' : ''}" data-ant-case="">原样</button>
                                <button type="button" class="ant-seg-btn ${tok.transform === 'upper' ? 'is-active' : ''}" data-ant-case="upper">大写 AA</button>
                                <button type="button" class="ant-seg-btn ${tok.transform === 'lower' ? 'is-active' : ''}" data-ant-case="lower">小写 aa</button>
                            </div>
                        </div>
                    </div>
                    <div class="ant-opt-row">
                        <label class="ant-opt-check"><input type="checkbox" id="ant-iopt-${mode}" ${tok.optional ? 'checked' : ''}> 为空时整块条件省略（连同前后缀隐藏）</label>
                        ${tok.optional ? `
                            <div class="ant-insp-grid" style="margin-top:6px;">
                                <input type="text" id="ant-ipre-${mode}" value="${escapeHtml(tok.prefix || '')}" placeholder="前缀，如 ' ('" class="ant-insp-input">
                                <input type="text" id="ant-isuf-${mode}" value="${escapeHtml(tok.suffix || '')}" placeholder="后缀，如 ' - '" class="ant-insp-input">
                            </div>
                        ` : ''}
                    </div>
                    <div class="ant-insp-foot">
                        <div class="ant-tb-group">
                            <button type="button" class="ant-tb-btn" data-ant-imove="-1" ${idx === 0 ? 'disabled' : ''}>← 左移</button>
                            <button type="button" class="ant-tb-btn" data-ant-imove="1" ${idx === tokens.length - 1 ? 'disabled' : ''}>右移 →</button>
                        </div>
                        <button type="button" class="ant-tb-btn ant-btn-danger" data-ant-idel="1">删除标签</button>
                    </div>
                </div>`;

            const liveEdit = (fn) => {
                const next = getTokens(mode);
                if (!next[idx]) return;
                fn(next[idx]);
                setTemplateVal(mode, engine.serializeTokensToTemplate(next, mode === 'dir'));
                const syn = host.querySelector(`#ant-isyn-${mode}`);
                if (syn) syn.textContent = engine.serializeVarToken(next[idx]);
                renderRight();
                updateFooterState();
            };
            host.querySelector(`#ant-ifb-${mode}`)?.addEventListener('input', (e) => liveEdit((t) => { t.fallback = e.target.value; }));
            host.querySelector(`#ant-ipre-${mode}`)?.addEventListener('input', (e) => liveEdit((t) => { t.prefix = e.target.value; }));
            host.querySelector(`#ant-isuf-${mode}`)?.addEventListener('input', (e) => liveEdit((t) => { t.suffix = e.target.value; }));
            host.querySelectorAll('[data-ant-fb]').forEach((b) => b.addEventListener('click', () => { const n = getTokens(mode); n[idx].fallback = b.getAttribute('data-ant-fb') || ''; commitTokens(mode, n, idx); }));
            host.querySelectorAll('[data-ant-case]').forEach((b) => b.addEventListener('click', () => { const n = getTokens(mode); n[idx].transform = b.getAttribute('data-ant-case') || ''; commitTokens(mode, n, idx); }));
            host.querySelector(`#ant-iopt-${mode}`)?.addEventListener('change', (e) => {
                const n = getTokens(mode);
                n[idx].optional = !!e.target.checked;
                if (n[idx].optional && !n[idx].prefix && !n[idx].suffix) n[idx].suffix = ' - ';
                commitTokens(mode, n, idx);
            });
        }

        host.querySelector('[data-ant-iclose]')?.addEventListener('click', () => { state.selectedToken[mode] = -1; renderLeft(); });
        host.querySelectorAll('[data-ant-imove]').forEach((b) => b.addEventListener('click', () => {
            const delta = Number(b.getAttribute('data-ant-imove'));
            const n = getTokens(mode);
            const t = idx + delta;
            if (t < 0 || t >= n.length) return;
            const [m] = n.splice(idx, 1);
            n.splice(t, 0, m);
            commitTokens(mode, n, t);
        }));
        host.querySelector('[data-ant-idel]')?.addEventListener('click', () => {
            const n = getTokens(mode);
            n.splice(idx, 1);
            commitTokens(mode, n, -1);
        });
    }

    // =========================================================================
    // 3. 右栏：全量变量标签库 + 可展开文件夹树预览
    // =========================================================================

    function buildTree(entries, rootName, options = {}) {
        const root = {
            name: rootName,
            path: '__root__',
            rootIconHtml: options.rootIconHtml || '<i class="fas fa-hdd ant-icon-slate"></i>',
            dirs: new Map(),
            files: [],
        };
        entries.forEach((e) => {
            const segs = String(e.dirPath || '').split('/').filter(Boolean);
            let node = root;
            let acc = '__root__';
            segs.forEach((s, idx) => {
                acc += '/' + s;
                if (!node.dirs.has(s)) {
                    const isPlaylistFolder = Boolean(options.markFirstAsPlaylist && idx === 0);
                    node.dirs.set(s, { name: s, path: acc, isPlaylistFolder, dirs: new Map(), files: [] });
                }
                node = node.dirs.get(s);
            });
            node.files.push(e);
        });
        return root;
    }

    function collectTreePaths(node, out = []) {
        out.push(node.path);
        node.dirs.forEach((c) => collectTreePaths(c, out));
        return out;
    }

    function countFiles(node) {
        let n = node.files.length;
        node.dirs.forEach((c) => { n += countFiles(c); });
        return n;
    }

    function renderTreeNode(node, depth) {
        const collapsed = state.collapsedFolders.has(node.path);
        const total = countFiles(node);
        let children = '';
        if (!collapsed) {
            const dirs = Array.from(node.dirs.values()).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')).map((c) => renderTreeNode(c, depth + 1)).join('');
            const files = node.files.map((f) => {
                const exp = state.expandedSongKey === f.key;
                return `
                    <div class="ant-tree-file-wrap">
                        <div class="ant-tree-file ${exp ? 'is-expanded' : ''}" data-ant-tsong="${escapeHtml(f.key)}">
                            <span class="ant-tree-thumb"><i class="fas fa-music"></i></span>
                            <div class="ant-tree-fmeta">
                                <div class="ant-tree-fname">${escapeHtml(f.fileName)}</div>
                                <div class="ant-tree-badges">
                                    <span class="ant-tbadge is-plat">${escapeHtml(f.plat)}</span>
                                    ${f.overridden ? '<span class="ant-tbadge is-ov">独立规则</span>' : ''}
                                    <span class="ant-tbadge is-qual">${escapeHtml(f.qual)}</span>
                                    <span class="ant-tbadge is-lrc">.lrc</span>
                                </div>
                            </div>
                        </div>
                        ${exp ? `<div class="ant-tree-detail">
                            <div><b>目标路径：</b><code>${escapeHtml(f.rootPrefix)}/${escapeHtml(f.fullRel)}</code></div>
                            <div><b>缓存路径：</b><code>cache/&lt;user&gt;/${escapeHtml(f.fileName)}</code></div>
                        </div>` : ''}
                    </div>`;
            }).join('');
            children = `<div class="ant-tree-children">${dirs}${files}</div>`;
        }
        const iconHtml = depth === 0
            ? (node.rootIconHtml || '<i class="fas fa-hdd ant-icon-slate"></i>')
            : (node.isPlaylistFolder
                ? '<i class="fas fa-compact-disc ant-icon-teal"></i>'
                : (collapsed ? '<i class="fas fa-folder ant-icon-amber"></i>' : '<i class="fas fa-folder-open ant-icon-amber"></i>'));
        return `
            <div class="ant-tree-folder">
                <button type="button" class="ant-tree-frow" data-ant-tfolder="${escapeHtml(node.path)}">
                    <span class="ant-tree-caret"><i class="fas fa-chevron-${collapsed ? 'right' : 'down'}"></i></span>
                    <span>${iconHtml}</span>
                    <span class="ant-tree-dir-name">${escapeHtml(node.name)}</span>
                    ${node.isPlaylistFolder ? '<span class="ant-tbadge is-playlist">歌单</span>' : ''}
                    <span class="ant-tree-count">${total} 首</span>
                </button>
                ${children}
            </div>`;
    }

    function renderRight() {
        const right = document.getElementById('ant-col-right');
        const engine = getEngine();
        if (!right || !engine) return;

        const targetLbl = state.activeMode === 'filename' ? '文件命名模板' : '下载子目录模板';
        const palTabs = [
            { id: 'common', label: '常用' },
            { id: 'song', label: '歌曲信息' },
            { id: 'audio', label: '音质技术' },
            { id: 'source', label: '来源编号' },
            { id: 'all', label: '全部' },
        ];
        const filtered = state.paletteTab === 'common'
            ? engine.VARIABLE_CATALOG.filter((v) => COMMON_KEYS.has(v.key))
            : (state.paletteTab === 'all' ? engine.VARIABLE_CATALOG : engine.VARIABLE_CATALOG.filter((v) => v.category === state.paletteTab));
        const paletteHtml = `
            <div class="ant-presets-row">
                ${palTabs.map((t) => `<button type="button" class="ant-preset-pill ${state.paletteTab === t.id ? 'is-active' : ''}" data-ant-ptab="${t.id}">${t.label}</button>`).join('')}
            </div>
            <div class="ant-pal-chips">
                ${filtered.map((v) => {
            const dot = v.availability === 'all' ? 'is-all' : (v.availability === 'audio' ? 'is-audio' : 'is-partial');
            return `<button type="button" class="ant-pal-chip ant-tone-${v.tone}" data-ant-pal="${escapeHtml(v.key)}" title="${escapeHtml(`${v.label} ({${v.key}}) — ${v.availabilityHint}`)}">
                        <span class="ant-dot ${dot}"></span>
                        <b>${escapeHtml(v.label)}</b>
                        <code>{${escapeHtml(v.key)}}</code>
                    </button>`;
        }).join('')}
            </div>
        `;

        const errs = collectErrors();
        const rootMode = state.previewRootMode || 'music';
        const rootPrefix = rootMode === 'data'
            ? 'data/music/<user>'
            : (rootMode === 'sync' ? '<同步存储>/<user>' : 'music/<user>');
        const rootIconHtml = rootMode === 'data'
            ? '<i class="fas fa-database ant-icon-sky"></i>'
            : (rootMode === 'sync'
                ? '<i class="fas fa-cloud-download-alt ant-icon-teal"></i>'
                : '<i class="fas fa-hdd ant-icon-slate"></i>');

        const entries = engine.PREVIEW_SAMPLES.map((s) => {
            const srcKey = String(s.song.source || '').toLowerCase();
            const platOv = srcKey ? state.draft.platformTemplates?.[srcKey] : null;
            const useOv = Boolean(platOv && platOv.enabled);
            const effDirTpl = useOv && platOv.downloadDirTemplate !== undefined ? platOv.downloadDirTemplate : state.draft.downloadDirTemplate;
            const effSettings = {
                namingPattern: useOv && platOv.namingPattern ? platOv.namingPattern : state.draft.namingPattern,
                customNamingTemplate: useOv && platOv.customNamingTemplate !== undefined ? platOv.customNamingTemplate : state.draft.customNamingTemplate,
            };
            const ctx = engine.extractContext(s.song, s.song.quality);
            const tplDir = engine.validateDirTemplate(effDirTpl).valid ? engine.renderSubDirTemplate(effDirTpl, ctx) : '';
            const dirPath = rootMode === 'sync'
                ? (tplDir ? `示例同步歌单/${tplDir}` : '示例同步歌单')
                : tplDir;
            const base = engine.renderBaseNameBySettings(s.song, s.song.quality, effSettings);
            const ext = s.ext || s.song.ext || 'flac';
            const fileName = `${base}.${ext}`;
            return {
                key: s.key,
                dirPath,
                fileName,
                rootPrefix,
                fullRel: dirPath ? `${dirPath}/${fileName}` : fileName,
                plat: String(s.platformBadge || s.song.source || '').toUpperCase(),
                qual: String(s.song.quality || '').toUpperCase(),
                overridden: useOv,
            };
        });
        const tree = buildTree(entries, rootPrefix, {
            rootIconHtml,
            markFirstAsPlaylist: rootMode === 'sync',
        });
        const allPaths = collectTreePaths(tree);
        const anyCollapsed = allPaths.some((p) => state.collapsedFolders.has(p));

        right.innerHTML = `
            <div class="ant-card">
                <div class="ant-card-head">
                    <span class="ant-card-title"><i class="fas fa-folder-tree ant-icon-sky"></i> 文件夹结构实时预览</span>
                    <button type="button" class="ant-preset-pill" data-ant-toggle-all="${anyCollapsed ? 'expand' : 'collapse'}"><i class="fas fa-${anyCollapsed ? 'expand-alt' : 'compress-alt'}"></i> ${anyCollapsed ? '全部展开' : '全部收起'}</button>
                </div>
                <div class="ant-presets-row">
                    <button type="button" class="ant-preset-pill ${rootMode === 'music' ? 'is-active' : ''}" data-ant-rootmode="music"><i class="fas fa-hdd"></i> music/&lt;user&gt;</button>
                    <button type="button" class="ant-preset-pill ${rootMode === 'data' ? 'is-active' : ''}" data-ant-rootmode="data"><i class="fas fa-database"></i> data/music/&lt;user&gt;</button>
                    <button type="button" class="ant-preset-pill ${rootMode === 'sync' ? 'is-active' : ''}" data-ant-rootmode="sync"><i class="fas fa-compact-disc"></i> 模拟同步歌单叠加</button>
                </div>
                ${errs.length ? `<div class="ant-err-banner">${errs.map((e) => escapeHtml(e)).join('<br>')}</div>` : ''}
                <div class="ant-tree-box">${renderTreeNode(tree, 0)}</div>
            </div>
            <div class="ant-card">
                <div class="ant-card-head">
                    <span class="ant-card-title"><i class="fas fa-tags ant-icon-emerald"></i> 变量标签库</span>
                    <span class="ant-target-pill">目标：${targetLbl}</span>
                </div>
                <div class="ant-legend">
                    <span><i class="ant-dot is-all"></i>全平台通用</span>
                    <span><i class="ant-dot is-audio"></i>音频探测</span>
                    <span><i class="ant-dot is-partial"></i>部分平台/标签</span>
                </div>
                <div class="ant-pal-wrap">${paletteHtml}</div>
            </div>
        `;

        right.querySelectorAll('[data-ant-ptab]').forEach((b) => {
            b.addEventListener('click', () => {
                state.paletteTab = b.getAttribute('data-ant-ptab') || 'common';
                renderRight();
            });
        });

        right.querySelectorAll('[data-ant-pal]').forEach((btn) => {
            const key = btn.getAttribute('data-ant-pal');
            btn.addEventListener('pointerdown', (e) => {
                if (e.button !== 0 && e.pointerType === 'mouse') return;
                startDrag(e, { source: 'palette', key, label: btn.querySelector('b')?.textContent || key, el: btn });
            });
        });
        right.querySelectorAll('[data-ant-rootmode]').forEach((b) => {
            b.addEventListener('click', () => {
                state.previewRootMode = b.getAttribute('data-ant-rootmode') || 'music';
                renderRight();
            });
        });
        right.querySelector('[data-ant-toggle-all]')?.addEventListener('click', (e) => {
            const act = e.currentTarget.getAttribute('data-ant-toggle-all');
            if (act === 'expand') state.collapsedFolders.clear();
            else allPaths.filter((p) => p !== '__root__').forEach((p) => state.collapsedFolders.add(p));
            renderRight();
        });
        right.querySelectorAll('[data-ant-tfolder]').forEach((b) => {
            b.addEventListener('click', () => {
                const p = b.getAttribute('data-ant-tfolder');
                if (state.collapsedFolders.has(p)) state.collapsedFolders.delete(p);
                else state.collapsedFolders.add(p);
                renderRight();
            });
        });
        right.querySelectorAll('[data-ant-tsong]').forEach((r) => {
            r.addEventListener('click', () => {
                const k = r.getAttribute('data-ant-tsong');
                state.expandedSongKey = state.expandedSongKey === k ? '' : k;
                renderRight();
            });
        });
    }

    // =========================================================================
    // 4. Pointer-Event 拖拽引擎
    // =========================================================================

    function startDrag(e, payload) {
        e.preventDefault();
        cleanupDrag();
        const drag = { ...payload, startX: e.clientX, startY: e.clientY, active: false, ghost: null, target: null };
        state.drag = drag;

        const onMove = (ev) => {
            if (!drag.active && Math.hypot(ev.clientX - drag.startX, ev.clientY - drag.startY) < 5) return;
            if (!drag.active) {
                drag.active = true;
                drag.el.classList.add('is-dragging');
                const g = document.createElement('div');
                g.className = 'ant-drag-ghost';
                g.textContent = drag.source === 'palette' ? `+ ${drag.label}` : (drag.el.textContent?.replace(/[×⋮]/g, '').trim() || '标签');
                document.body.appendChild(g);
                drag.ghost = g;
                document.body.style.userSelect = 'none';
            }
            if (drag.ghost) {
                drag.ghost.style.left = `${ev.clientX + 12}px`;
                drag.ghost.style.top = `${ev.clientY - 14}px`;
            }
            updateDropTarget(ev.clientX, ev.clientY, drag);
        };

        const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
            if (!drag.active) {
                cleanupDrag();
                if (drag.source === 'composer') {
                    state.activeMode = drag.mode;
                    state.selectedToken[drag.mode] = state.selectedToken[drag.mode] === drag.index ? -1 : drag.index;
                    renderModal();
                } else {
                    const mode = (state.activeMode === 'filename' && state.draft.namingPattern !== 'custom') ? 'dir' : state.activeMode;
                    const tokens = getTokens(mode);
                    const sel = state.selectedToken[mode];
                    let pos = (sel >= 0 && sel < tokens.length) ? sel + 1 : tokens.length;
                    const prev = pos > 0 ? tokens[pos - 1] : null;
                    if (prev && prev.type === 'var') {
                        tokens.splice(pos, 0, mode === 'dir' ? { type: 'sep' } : { type: 'text', value: ' - ' });
                        pos++;
                    }
                    tokens.splice(pos, 0, { type: 'var', key: drag.key, unknown: false, fallback: '', transform: '', optional: false, prefix: '', suffix: '' });
                    commitTokens(mode, tokens, pos);
                }
                return;
            }
            const t = drag.target;
            cleanupDrag();
            if (!t) return;
            state.activeMode = t.mode;
            const tokens = getTokens(t.mode);
            if (drag.source === 'composer' && drag.mode === t.mode) {
                let to = t.index;
                if (drag.index === to || drag.index + 1 === to) return;
                const [m] = tokens.splice(drag.index, 1);
                if (drag.index < to) to--;
                tokens.splice(to, 0, m);
                commitTokens(t.mode, tokens, to);
            } else if (drag.source === 'palette') {
                const to = Math.max(0, Math.min(t.index, tokens.length));
                tokens.splice(to, 0, { type: 'var', key: drag.key, unknown: false, fallback: '', transform: '', optional: false, prefix: '', suffix: '' });
                commitTokens(t.mode, tokens, to);
            }
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
    }

    function updateDropTarget(x, y, drag) {
        document.querySelectorAll('.ant-drop-before, .ant-drop-after').forEach((n) => n.classList.remove('ant-drop-before', 'ant-drop-after'));
        document.querySelectorAll('.ant-tokens-box.is-drag-over').forEach((n) => n.classList.remove('is-drag-over'));
        const zones = Array.from(document.querySelectorAll('#admin-naming-studio-modal .ant-tokens-box[data-ant-drop]'));
        let matched = null;
        for (const z of zones) {
            const mode = z.getAttribute('data-ant-drop');
            if (drag.source === 'composer' && drag.mode !== mode) continue;
            const zr = z.getBoundingClientRect();
            if (x >= zr.left - 16 && x <= zr.right + 16 && y >= zr.top - 16 && y <= zr.bottom + 16) {
                z.classList.add('is-drag-over');
                const pills = Array.from(z.querySelectorAll('.ant-token'));
                let idx = pills.length;
                let ind = null;
                let after = true;
                for (let i = 0; i < pills.length; i++) {
                    const r = pills[i].getBoundingClientRect();
                    if (y >= r.top - 12 && y <= r.bottom + 12) {
                        if (x < r.left + r.width / 2) { idx = i; ind = pills[i]; after = false; break; }
                        else { idx = i + 1; ind = pills[i]; after = true; }
                    }
                }
                if (ind) ind.classList.add(after ? 'ant-drop-after' : 'ant-drop-before');
                matched = { mode, index: idx };
                break;
            }
        }
        drag.target = matched;
    }

    function cleanupDrag() {
        if (state.drag?.el) state.drag.el.classList.remove('is-dragging');
        if (state.drag?.ghost) state.drag.ghost.remove();
        document.body.style.userSelect = '';
        document.querySelectorAll('.ant-drop-before, .ant-drop-after').forEach((n) => n.classList.remove('ant-drop-before', 'ant-drop-after'));
        document.querySelectorAll('.ant-tokens-box.is-drag-over').forEach((n) => n.classList.remove('is-drag-over'));
        state.drag = null;
    }

    window.AdminNamingStudio = {
        openModal,
        closeModal,
        syncSummary: renderSummaryCard,
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => setTimeout(renderSummaryCard, 50));
    } else {
        setTimeout(renderSummaryCard, 50);
    }
})();
