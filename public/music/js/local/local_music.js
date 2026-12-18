/**
 * LocalMusicManager (本地音乐模块)
 * 处理在本地音乐Tab下的列表加载、刷选、删除功能
 */

// Carry the view's location on each request, without changing the cache setting.
function localMusicBrowseUrl(url, location = document.getElementById('lm-location-select')?.value || 'root') {
    if (!url.startsWith('/api/music/cache/') && url !== '/api/music/remaster/start') return url;
    return url + (url.includes('?') ? '&' : '?') + 'browseLocation=' + encodeURIComponent(location);
}

function fetchLocalMusic(url, options) {
    return fetch(localMusicBrowseUrl(url), options);
}

window.LocalMusicManager = {
    originalData: [],
    displayData: [],
    currentPage: 1,
    pageSize: 60,
    batchMode: false,
    selectedItems: new Set(),
    searchKeyword: '',
    filterFolder: 'all',  // 单选，'all' | 'cache' | 'music'
    filterQuality: new Set(), // 多选 Set，空集合 = 不限制
    filterStatus: new Set(),  // 多选 Set，空集合 = 不限制
    filterSource: new Set(),  // 多选 Set，空集合 = 不限制
    sortBy: 'mtime',
    sortOrder: 'desc',
    quickSearchKeyword: '',
    searchTimer: null,
    isFilterPanelOpen: false,
    manualIndexTargetItem: null, // 当前正在手动关联的本地项
    currentManualResults: [],    // 搜索回来的结果缓存
    currentManualPage: 1,        // 当前搜索页码
    isManualSearching: false,    // 全局锁，防止滚动触发多次加载
    selectedSubPath: '',         // [Compat] 单选时的当前子目录
    selectedSubPaths: new Set(), // [New] 多选子目录集合（空集合 = 全部）
    subPathModalMode: 'filter',  // [New] 'filter' | 'categorize'
    subPathMultiMode: false,     // [New] 弹窗多选开关
    subPathExpandedDirs: new Set(), // [New] 目录树已展开节点
    pendingSubPathAll: true,     // [New] 弹窗待确认：全部
    pendingSubPaths: new Set(),  // [New] 弹窗待确认：选中的子目录集合
    cacheKey: 'lx_lm_filters',   // [New] localStorage key
    enableReMapping: false,
    listEventsBound: false,
    remasterPollTimer: null,
    remasterResultOffset: 0,
    remasterResults: [],
    remasterResultFilter: 'all',
    remasterTaskId: '',
    remasterTargetQuality: 'flac',
    remasterLastTerminalTaskId: '',
    remasterSelectedItems: new Set(),
    remasterSearchKeyword: '',
    remasterSelectionPage: 1,
    remasterSelectionPageSize: 50,
    remasterSelectionEventsBound: false,
    remasterQualityEventsBound: false,
    remasterTaskRunning: false,
    remasterSource: 'local', // 'local' | 'custom' — 洗版模态框内部数据源，与外部 toggle 解耦
    authExpired: false,
    authExpiredNotified: false,
    fetchError: false,
    coverRenderTimer: null,
    isCustomDirMode: false,

    toggleCustomDirMode(enable) {
        this.isCustomDirMode = !!enable;
        if (window.CustomDirManager && typeof window.CustomDirManager.setActive === 'function') {
            window.CustomDirManager.setActive(enable);
        }
    },

    escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, ch => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#039;'
        })[ch]);
    },

    escapeAttr(value) {
        return this.escapeHtml(value);
    },

    tokenizeSearchExpression(expression) {
        const tokens = [];
        let buffer = '';
        let quote = '';
        let escaped = false;
        const operatorTypes = {
            '&': 'and',
            '|': 'or',
            '!': 'not',
            '(': 'leftParen',
            ')': 'rightParen',
        };
        const flushTerm = () => {
            const value = buffer.trim();
            if (value) tokens.push({ type: 'term', value });
            buffer = '';
        };

        const str = String(expression || '');
        let i = 0;
        while (i < str.length) {
            const char = str[i];

            if (quote) {
                if (escaped) {
                    buffer += char;
                    escaped = false;
                } else if (char === '\\') {
                    escaped = true;
                } else if (char === quote) {
                    quote = '';
                } else {
                    buffer += char;
                }
                i++;
                continue;
            }

            if (char === '"' || char === "'") {
                quote = char;
                i++;
                continue;
            }

            // 1. 优先检测由 lm-op-tag 转换生成的 \u0001[op]\u0001 显式运算符标签
            if (char === '\u0001') {
                const nextMarker = str.indexOf('\u0001', i + 1);
                if (nextMarker !== -1) {
                    const op = str.substring(i + 1, nextMarker).trim();
                    const opType = operatorTypes[op];
                    if (opType) {
                        flushTerm();
                        tokens.push({ type: opType });
                        i = nextMarker + 1;
                        continue;
                    }
                }
            }

            // 2. 兜底检测：符号后紧跟空格或处于串尾的运算符
            const operatorType = operatorTypes[char];
            if (operatorType) {
                const nextChar = str[i + 1];
                const isFollowedBySpaceOrEnd = !nextChar || /\s/.test(nextChar);
                if (isFollowedBySpaceOrEnd) {
                    flushTerm();
                    tokens.push({ type: operatorType });
                    i++;
                    continue;
                }
            }

            // 普通字符（例如 R&B 中的 &）
            buffer += char;
            i++;
        }

        if (quote) return null;
        if (escaped) buffer += '\\';
        flushTerm();
        return tokens;
    },

    getRichInputValue(el) {
        if (!el) return '';
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
            return el.value || '';
        }
        let result = '';
        const walk = (node) => {
            if (node.nodeType === 3) {
                result += node.nodeValue;
            } else if (node.nodeType === 1) {
                if (node.classList.contains('lm-op-tag')) {
                    const op = node.getAttribute('data-op') || node.textContent.trim();
                    result += `\u0001${op}\u0001 `;
                } else if (node.tagName === 'BR') {
                    result += ' ';
                } else {
                    for (let child of node.childNodes) walk(child);
                }
            }
        };
        walk(el);
        return result.replace(/[\u200B\u00A0]/g, ' ');
    },

    setRichInputValue(el, value) {
        if (!el) return;
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
            el.value = value || '';
            return;
        }
        const str = String(value || '');
        if (!str.trim()) {
            el.innerHTML = '';
            return;
        }

        let html = '\u200B';
        let i = 0;
        const operatorSymbols = ['&', '|', '!', '(', ')'];

        while (i < str.length) {
            if (str[i] === '\u0001') {
                const nextMarker = str.indexOf('\u0001', i + 1);
                if (nextMarker !== -1) {
                    const op = str.substring(i + 1, nextMarker).trim();
                    if (operatorSymbols.includes(op)) {
                        html += `<span class="lm-op-tag" data-op="${this.escapeAttr(op)}" contenteditable="false">${this.escapeHtml(op)}</span>&nbsp;`;
                        i = nextMarker + 1;
                        if (i < str.length && str[i] === ' ') i++;
                        continue;
                    }
                }
            }
            const char = str[i];
            if (operatorSymbols.includes(char) && (i + 1 >= str.length || /\s/.test(str[i + 1]))) {
                html += `<span class="lm-op-tag" data-op="${this.escapeAttr(char)}" contenteditable="false">${this.escapeHtml(char)}</span>&nbsp;`;
                i += (str[i + 1] === ' ' ? 2 : 1);
                continue;
            }
            html += this.escapeHtml(char);
            i++;
        }
        el.innerHTML = html;
    },

    formatRichInput(el, force = false) {
        if (!el || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return false;

        const rawVal = this.getRichInputValue(el).replace(/[\u200B\u00A0]/g, '').trim();
        if (!rawVal) {
            el.innerHTML = '';
            this.updateSearchInputErrorState(el, '');
            return false;
        }

        let needsFormat = force;
        if (!needsFormat) {
            const walkCheck = (node) => {
                if (node.nodeType === 3) {
                    const text = node.nodeValue || '';
                    if (/([&|!()])(\s|\u00A0)/.test(text)) {
                        needsFormat = true;
                    }
                } else if (node.nodeType === 1 && !node.classList.contains('lm-op-tag')) {
                    for (let child of node.childNodes) walkCheck(child);
                }
            };
            walkCheck(el);
        }

        if (!needsFormat) return false;

        const caretOffset = this.getRichCaretOffset(el);
        const val = this.getRichInputValue(el);
        this.setRichInputValue(el, val);
        this.setRichCaretOffset(el, caretOffset);
        return true;
    },

    getRichCaretOffset(el) {
        const sel = window.getSelection();
        if (!sel || !sel.rangeCount) return 0;
        const range = sel.getRangeAt(0);
        if (!el.contains(range.startContainer)) return 0;
        const preRange = range.cloneRange();
        preRange.selectNodeContents(el);
        preRange.setEnd(range.startContainer, range.startOffset);
        return preRange.toString().length;
    },

    setRichCaretOffset(el, offset) {
        const sel = window.getSelection();
        if (!sel) return;
        const range = document.createRange();
        let currentPos = 0;
        let nodeStack = [el], node, found = false;

        while (!found && (node = nodeStack.pop())) {
            if (node.nodeType === 3) {
                const nextPos = currentPos + node.length;
                if (offset >= currentPos && offset <= nextPos) {
                    const pos = Math.min(node.length, Math.max(0, offset - currentPos));
                    range.setStart(node, pos);
                    range.setEnd(node, pos);
                    found = true;
                }
                currentPos = nextPos;
            } else if (node.nodeType === 1 && node.classList.contains('lm-op-tag')) {
                const nextPos = currentPos + 1;
                if (offset === currentPos || offset === nextPos) {
                    range.setStartAfter(node);
                    range.setEndAfter(node);
                    found = true;
                }
                currentPos = nextPos;
            } else {
                let i = node.childNodes.length;
                while (i--) {
                    nodeStack.push(node.childNodes[i]);
                }
            }
        }
        if (!found) {
            range.selectNodeContents(el);
            range.collapse(false);
        }
        sel.removeAllRanges();
        sel.addRange(range);
    },

    handleRichKeydown(event, el) {
        if (event.key === 'Enter') {
            event.preventDefault();
            return;
        }
        if (event.key === 'Backspace') {
            const sel = window.getSelection();
            if (sel && sel.rangeCount) {
                const range = sel.getRangeAt(0);
                if (range.collapsed) {
                    const node = range.startContainer;
                    const offset = range.startOffset;
                    if (node.nodeType === 3 && offset === 0 && node.previousSibling && node.previousSibling.classList?.contains('lm-op-tag')) {
                        event.preventDefault();
                        node.previousSibling.remove();
                        this.triggerSearchFromElement(el);
                        return;
                    }
                    if (node.nodeType === 1 && offset > 0) {
                        const targetChild = node.childNodes[offset - 1];
                        if (targetChild && targetChild.classList?.contains('lm-op-tag')) {
                            event.preventDefault();
                            targetChild.remove();
                            this.triggerSearchFromElement(el);
                            return;
                        }
                    }
                }
            }
        }
    },

    handleRichCopy(event, el) {
        if (!el) return;
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed) return;

        const range = sel.getRangeAt(0);
        const fullText = this.getRichInputValue(el).replace(/[\u200B\u00A0]/g, ' ').trim();
        const selectedText = sel.toString().replace(/[\u200B\u00A0]/g, ' ').trim();

        // 当全选或选区从最开始节点延伸时，确保克隆包含首个标签在内的所有内容
        const isSelectAll = (selectedText.length >= fullText.length - 2) ||
            (range.startContainer === el && range.startOffset <= 1) ||
            (range.startContainer === el.firstChild) ||
            (el.firstChild && el.firstChild.contains(range.startContainer));

        const container = document.createElement('div');
        if (isSelectAll) {
            container.innerHTML = el.innerHTML;
        } else {
            for (let i = 0; i < sel.rangeCount; i++) {
                container.appendChild(sel.getRangeAt(i).cloneContents());
            }
        }

        let text = '';
        const walk = (node) => {
            if (node.nodeType === 3) {
                text += node.nodeValue;
            } else if (node.nodeType === 1) {
                if (node.classList.contains('lm-op-tag')) {
                    const op = node.getAttribute('data-op') || node.textContent.trim();
                    text += `${op} `;
                } else {
                    for (let child of node.childNodes) walk(child);
                }
            }
        };
        walk(container);

        const cleanText = text.replace(/[\u200B\u00A0]/g, ' ').replace(/\s+/g, ' ').trim();
        if (cleanText) {
            event.preventDefault();
            (event.clipboardData || window.clipboardData)?.setData('text/plain', cleanText);
            if (event.type === 'cut') {
                if (isSelectAll) {
                    el.innerHTML = '';
                } else {
                    document.execCommand('delete');
                }
                this.formatRichInput(el, true);
                this.triggerSearchFromElement(el);
            }
        }
    },

    handleRichPaste(event, el) {
        if (!el) return;
        event.preventDefault();
        const text = (event.clipboardData || window.clipboardData)?.getData('text/plain') || '';
        if (!text) return;

        const sel = window.getSelection();
        if (sel && sel.rangeCount) {
            const range = sel.getRangeAt(0);
            range.deleteContents();
            const textNode = document.createTextNode(text);
            range.insertNode(textNode);
            range.setStartAfter(textNode);
            range.setEndAfter(textNode);
            sel.removeAllRanges();
            sel.addRange(range);
        } else {
            const curVal = this.getRichInputValue(el);
            this.setRichInputValue(el, curVal + text);
        }

        this.formatRichInput(el, true);
        this.triggerSearchFromElement(el);
    },

    triggerSearchFromElement(el) {
        if (!el) return;
        if (el.id === 'lm-quick-search') {
            this.handleQuickSearch({ target: el });
        } else if (el.id === 'lm-search-input') {
            this.applyFilters();
        } else if (el.id === 'lm-remaster-search') {
            this.setRemasterSearch(el);
        }
    },

    hasSearchSyntaxError(expression) {
        const rawStr = String(expression || '').trim();
        if (!rawStr) return false;
        const tokens = this.tokenizeSearchExpression(rawStr);
        if (!tokens || !tokens.length) return false;
        const hasOperators = tokens.some(t => t.type !== 'term');
        if (!hasOperators) return false;
        return this.parseSearchExpression(rawStr) === null;
    },

    updateSearchInputErrorState(el, keyword) {
        if (!el) return;
        const isError = this.hasSearchSyntaxError(keyword);
        if (isError) {
            el.classList.add('lm-search-input-error');
            el.title = '布尔表达式语法错误（例如：括号未闭合、缺少逻辑关键词等）';
        } else {
            el.classList.remove('lm-search-input-error');
            el.title = '';
        }
    },

    parseSearchExpression(expression) {
        const tokens = this.tokenizeSearchExpression(expression);
        if (!tokens || !tokens.length) return null;
        let position = 0;

        const parsePrimary = () => {
            const token = tokens[position];
            if (!token) return null;
            if (token.type === 'term') {
                position += 1;
                return { type: 'term', value: token.value };
            }
            if (token.type !== 'leftParen') return null;
            position += 1;
            const node = parseOr();
            if (!node || tokens[position]?.type !== 'rightParen') return null;
            position += 1;
            return node;
        };

        const parseNot = () => {
            if (tokens[position]?.type !== 'not') return parsePrimary();
            position += 1;
            const child = parseNot();
            return child ? { type: 'not', child } : null;
        };

        const parseAnd = () => {
            let node = parseNot();
            if (!node) return null;
            while (tokens[position]?.type === 'and') {
                position += 1;
                const right = parseNot();
                if (!right) return null;
                node = { type: 'and', left: node, right };
            }
            return node;
        };

        const parseOr = () => {
            let node = parseAnd();
            if (!node) return null;
            while (tokens[position]?.type === 'or') {
                position += 1;
                const right = parseAnd();
                if (!right) return null;
                node = { type: 'or', left: node, right };
            }
            return node;
        };

        const root = parseOr();
        return root && position === tokens.length ? root : null;
    },

    createSearchMatcher(expression) {
        const normalizedExpression = String(expression || '').trim().toLowerCase();
        if (!normalizedExpression) return () => true;
        const tree = this.parseSearchExpression(normalizedExpression);
        const fallbackTerm = normalizedExpression;

        const evaluate = (node, values) => {
            if (!node) return values.some(value => value.includes(fallbackTerm));
            switch (node.type) {
                case 'term':
                    return values.some(value => value.includes(node.value));
                case 'not':
                    return !evaluate(node.child, values);
                case 'and':
                    return evaluate(node.left, values) && evaluate(node.right, values);
                case 'or':
                    return evaluate(node.left, values) || evaluate(node.right, values);
                default:
                    return false;
            }
        };

        return rawValues => {
            const values = rawValues.map(value => String(value || '').toLowerCase());
            return evaluate(tree, values);
        };
    },

    getSearchValues(item, includeQuality = false) {
        const values = [item.name, item.singer, item.album, item.filename];
        if (item.subPath) values.push(item.subPath);
        if (includeQuality) values.push(item.quality);
        return values;
    },

    getItemKey(item) {
        return `${item.folder}\u0000${item.filename}`;
    },

    getSelectedEntries() {
        return this.originalData.filter(item => this.selectedItems.has(this.getItemKey(item)));
    },

    getSelectedFilenames() {
        return this.getSelectedEntries().map(item => item.filename);
    },

    bindListEvents() {
        if (this.listEventsBound) return;
        const container = document.getElementById('lm-list-container');
        if (!container) return;
        this.listEventsBound = true;
        container.addEventListener('click', (event) => {
            if (this.isCustomDirMode) return;
            const target = event.target.closest('[data-lm-action]');
            if (!target || !container.contains(target)) return;
            const index = parseInt(target.dataset.lmIndex || '', 10);
            switch (target.dataset.lmAction) {
                case 'play':
                    this.playItem(index);
                    break;
                case 'download':
                    this.downloadSingle(index);
                    break;
                case 'playlist':
                    this.addItemToPlaylist(index);
                    break;
                case 'delete':
                    this.deleteSingle(index);
                    break;
                case 'manual':
                    this.openManualIndexModal(index);
                    break;
                case 'filter-subpath':
                    event.stopPropagation();
                    this.toggleSubPathFilterFromRow(target.dataset.lmSubpath || '');
                    break;
                case 'login':
                    this.openSyncLogin();
                    break;
                case 'retry':
                    this.fetchList();
                    break;
            }
        });
        container.addEventListener('change', (event) => {
            if (this.isCustomDirMode) return;
            const target = event.target;
            if (!target.matches('[data-lm-action="select"]')) return;
            this.toggleSelect(parseInt(target.dataset.lmIndex || '', 10), target.checked);
        });
    },

    saveFilters() {
        const locationEl = document.getElementById('lm-location-select');
        const filters = {
            searchKeyword: this.searchKeyword,
            filterFolder: this.filterFolder,
            filterQuality: Array.from(this.filterQuality),
            filterStatus: Array.from(this.filterStatus),
            filterSource: Array.from(this.filterSource),
            sortBy: this.sortBy,
            sortOrder: this.sortOrder,
            selectedSubPath: this.selectedSubPath,
            selectedSubPaths: Array.from(this.selectedSubPaths),
            // 持久化目录位置选择（root/data），默认 root
            location: locationEl ? locationEl.value : 'root'
        };
        localStorage.setItem(this.cacheKey, JSON.stringify(filters));
    },

    loadFilters() {
        try {
            const cached = localStorage.getItem(this.cacheKey);
            // 恢复目录位置（root/data），默认 root
            const locationEl = document.getElementById('lm-location-select');
            if (cached) {
                const filters = JSON.parse(cached);
                this.searchKeyword = filters.searchKeyword || '';
                this.filterFolder = filters.filterFolder || 'all';
                const toSet = (v) => {
                    if (!v || v === 'all') return new Set();
                    if (Array.isArray(v)) return new Set(v);
                    return new Set([v]);
                };
                this.filterQuality = toSet(filters.filterQuality);
                this.filterStatus = toSet(filters.filterStatus);
                this.filterSource = toSet(filters.filterSource);
                this.sortBy = filters.sortBy || 'mtime';
                this.sortOrder = filters.sortOrder || 'desc';
                if (Array.isArray(filters.selectedSubPaths) && filters.selectedSubPaths.length > 0) {
                    this.selectedSubPaths = new Set(filters.selectedSubPaths.filter(Boolean));
                } else if (filters.selectedSubPath) {
                    this.selectedSubPaths = new Set([filters.selectedSubPath]);
                } else {
                    this.selectedSubPaths = new Set();
                }
                this.selectedSubPath = this.selectedSubPaths.size === 1 ? Array.from(this.selectedSubPaths)[0] : '';

                // 恢复目录位置（优先本地存储，默认 root）
                if (locationEl) {
                    locationEl.value = filters.location || 'root';
                    this._syncSelectActive('lm-location-select');
                    if (window.CustomSelectManager && typeof window.CustomSelectManager.syncUI === 'function') {
                        window.CustomSelectManager.syncUI(locationEl);
                    }
                }

                // Update UI elements
                if (document.getElementById('lm-search-input')) this.setRichInputValue(document.getElementById('lm-search-input'), this.searchKeyword);

                ['lm-sort-by', 'lm-sort-order', 'lm-folder-select'].forEach(id => {
                    const el = document.getElementById(id);
                    if (!el) return;
                    if (id === 'lm-sort-by') el.value = this.sortBy;
                    if (id === 'lm-sort-order') el.value = this.sortOrder;
                    if (id === 'lm-folder-select') el.value = this.filterFolder;
                    this._syncSelectActive(id);
                    if (window.CustomSelectManager && typeof window.CustomSelectManager.syncUI === 'function') {
                        window.CustomSelectManager.syncUI(el);
                    }
                });

                // 标签按钮 UI 更新
                this._syncTagUI('lm-quality-tags', this.filterQuality);
                this._syncTagUI('lm-source-tags', this.filterSource);
                this._syncTagUI('lm-status-tags', this.filterStatus);

                this.updateSubPathButtonUI();
            } else {
                // 没有本地缓存时，默认显示根目录
                if (locationEl) {
                    locationEl.value = 'root';
                    this._syncSelectActive('lm-location-select');
                }
            }
        } catch (e) {
            console.error('Failed to load cached filters:', e);
        }
    },

    // 同步标签按钮的激活状态
    _syncTagUI(containerId, filterSet) {
        const container = document.getElementById(containerId);
        if (!container) return;
        container.querySelectorAll('[data-filter-value]').forEach(btn => {
            const val = btn.dataset.filterValue;
            if (filterSet.has(val)) {
                btn.classList.add('active');
            } else {
                btn.classList.remove('active');
            }
        });
    },

    // 切换某个筛选标签的选中状态
    toggleFilterTag(filterKey, value) {
        const setMap = {
            quality: 'filterQuality',
            source: 'filterSource',
            folder: 'filterFolder',
            status: 'filterStatus'
        };
        const tagContainerMap = {
            quality: 'lm-quality-tags',
            source: 'lm-source-tags',
            folder: 'lm-folder-tags',
            status: 'lm-status-tags'
        };
        const prop = setMap[filterKey];
        if (!prop) return;
        const set = this[prop];
        if (set.has(value)) {
            set.delete(value);
        } else {
            set.add(value);
        }
        this._syncTagUI(tagContainerMap[filterKey], set);
        this.applyFilters();
    },

    // 同步 select 下拉框的激活状态样式
    _syncSelectActive(id) {
        const el = document.getElementById(id);
        if (!el) return;
        if (el.value !== 'all' && el.value !== 'mtime' && el.value !== 'desc') {
            el.classList.add('active');
        } else {
            el.classList.remove('active');
        }
    },

    isViewingPublicSongs: false,

    getCurrentUsername() {
        return this.isViewingPublicSongs ? '_open' : ((window.currentListData && window.currentListData.username) || localStorage.getItem('lx_sync_user') || '_open');
    },

    togglePublicSongs() {
        this.isViewingPublicSongs = !this.isViewingPublicSongs;
        this.syncPublicSongsBtn();
        if (typeof showInfo === 'function') {
            showInfo(this.isViewingPublicSongs ? '已切换至【公开歌曲】库 (_open)' : '已切换至【个人本地歌曲】');
        }
        this.fetchData();
    },

    syncPublicSongsBtn() {
        const btn = document.getElementById('lm-public-songs-btn');
        if (!btn) return;
        const enablePublicFavorites = !!window.lx_config?.['user.enablePublicFavorites'];
        const enablePublicNonAdminAccess = !!window.lx_config?.['user.enablePublicNonAdminAccess'];
        const isAdmin = !!localStorage.getItem('lx_admin_password');
        const isLoggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : false;
        if (enablePublicFavorites && (isLoggedIn || isAdmin || enablePublicNonAdminAccess)) {
            btn.classList.remove('hidden');
            const label = this.isViewingPublicSongs ? '公开歌曲 (已开启)' : '公开歌曲';
            btn.title = label;
            const baseClass = 'text-[9px] md:text-[10px] font-bold px-1.5 md:px-2 py-0.5 rounded-lg transition-all flex items-center gap-1 cursor-pointer shrink-0 whitespace-nowrap w-auto self-center h-fit';
            if (this.isViewingPublicSongs) {
                btn.className = `${baseClass} bg-emerald-500 text-white shadow-sm`;
                btn.innerHTML = `<i class="fas fa-globe text-[10px]"></i><span class="hidden sm:inline md:hidden 2xl:inline">${label}</span>`;
            } else {
                btn.className = `${baseClass} bg-gray-100/50 dark:bg-gray-700/30 text-gray-600 dark:text-gray-300 border t-border-main hover:text-emerald-500`;
                btn.innerHTML = `<i class="fas fa-globe text-[10px]"></i><span class="hidden sm:inline md:hidden 2xl:inline">${label}</span>`;
            }
        } else {
            btn.classList.add('hidden');
        }
    },

    init() {
        // Initialization can run when the tab is clicked, or immediately.
        // Restore the independent local browsing preference.
        this.syncLocationSelector();
        this.loadFilters();
        this.bindListEvents();
        this.syncPublicSongsBtn();
        this.fetchData();
        this.syncRemasterVisibility();

        // Listen to tab switch to trigger refresh if we are on this tab
        const origSwitchTab = window.switchTab;
        window.switchTab = function (tabId) {
            if (typeof origSwitchTab === 'function') {
                origSwitchTab(tabId);
            }
            if (tabId === 'localmusic') {
                if (window.CustomDirManager && window.CustomDirManager.isActive) {
                    window.CustomDirManager.ensureLoaded();
                } else {
                    window.LocalMusicManager.syncLocationSelector();
                    window.LocalMusicManager.loadFilters();
                    window.LocalMusicManager.syncPublicSongsBtn();
                    window.LocalMusicManager.fetchData(true); // silent fetch
                }
            } else {
                // Auto exit batch mode when leaving
                if (window.LocalMusicManager.batchMode) {
                    window.LocalMusicManager.toggleBatchMode();
                }
            }
        };
    },

    syncLocationSelector() {
        try {
            const cached = localStorage.getItem(this.cacheKey);
            const location = cached ? JSON.parse(cached).location : 'root';
            const el = document.getElementById('lm-location-select');
            if (el) {
                el.value = location === 'data' ? 'data' : 'root';
                this._syncSelectActive('lm-location-select');
            }
        } catch (e) {
            console.error('Failed to sync location selector:', e);
        }
    },

    async changeLocation() {
        try {
            // Identical filenames in another directory must not inherit selections.
            this.selectedItems.clear();
            this.remasterSelectedItems.clear();
            this.originalData = [];
            this.displayData = [];
            // Reset subpath when changing location
            this.selectedSubPaths.clear();
            this.selectedSubPath = '';
            this.updateSubPathButtonUI();

            this.saveFilters();
            await this.fetchData();
            // 位置切换后刷新同步下载按钮可见状态
            if (typeof window.updateSyncDownloadBtnVisibility === 'function') {
                window.updateSyncDownloadBtnVisibility();
            }
        } catch (e) {
            if (typeof showError === 'function') showError('切换目录失败');
        }
    },

    changeFolder() {
        const el = document.getElementById('lm-folder-select');
        this.filterFolder = el.value;
        this.applyFilters();
        // 位置筛选切换后刷新同步下载按钮可见状态
        if (typeof window.updateSyncDownloadBtnVisibility === 'function') {
            window.updateSyncDownloadBtnVisibility();
        }
    },

    toggleUnindexed() {
        const el = document.getElementById('lm-unindexed-filter');
        this.filterUnindexed = el.checked;
        this.applyFilters();
    },

    debounceSearch() {
        if (this.searchTimer) clearTimeout(this.searchTimer);
        this.searchTimer = setTimeout(() => {
            const el = document.getElementById('lm-search-input');
            this.searchKeyword = (el.value || '').trim().toLowerCase();
            this.applyFilters();
        }, 300);
    },

    async refresh() {
        const btn = document.querySelector('button[title="同步并刷新"] i');
        if (btn) btn.classList.add('fa-spin');

        try {
            // First trigger sync on server
            if (typeof showInfo === 'function') showInfo('正在同步物理文件...');
            const syncRes = await fetchLocalMusic('/api/music/cache/sync', {
                method: 'POST',
                headers: window.getUserAuthHeaders ? window.getUserAuthHeaders() : {}
            });
            const syncResult = await syncRes.json();
            if (!syncResult.success) {
                console.warn('Sync failed:', syncResult.message);
            }
        } catch (e) {
            console.error('Sync request error:', e);
        }

        await this.fetchData();
        window.ServerFileState?.repaintAll();
        if (btn) btn.classList.remove('fa-spin');
    },

    // 服务器文件发生增删（下载/缓存完成）后静默重拉，让列表里的目录状态及时更新
    reloadAfterServerChange() {
        this.fetchData(true);
    },

    toggleFilterPanel() {
        const panel = document.getElementById('lm-filter-panel');
        const btn = document.getElementById('lm-filter-toggle-btn');
        this.isFilterPanelOpen = !this.isFilterPanelOpen;

        if (this.isFilterPanelOpen) {
            if (panel) panel.classList.remove('hidden');
            if (btn) btn.classList.add('t-bg-main', 'shadow-inner');
        } else {
            if (panel) panel.classList.add('hidden');
            if (btn) btn.classList.remove('t-bg-main', 'shadow-inner');
        }
    },

    handleQuickSearch(e) {
        const el = e?.target || document.getElementById('lm-quick-search');
        if (el) this.formatRichInput(el);
        const val = this.getRichInputValue(el);
        this.updateSearchInputErrorState(el, val);
        this.quickSearchKeyword = val.trim().toLowerCase();
        this.applyFilters();
    },

    resetFilters(apply = true) {
        this.searchKeyword = '';
        this.quickSearchKeyword = '';
        this.filterFolder = 'all';
        this.filterQuality = new Set();
        this.filterStatus = new Set();
        this.filterSource = new Set();
        this.sortBy = 'mtime';
        this.sortOrder = 'desc';

        const si = document.getElementById('lm-search-input');
        if (si) {
            this.setRichInputValue(si, '');
            this.updateSearchInputErrorState(si, '');
        }
        const qs = document.getElementById('lm-quick-search');
        if (qs) {
            this.setRichInputValue(qs, '');
            this.updateSearchInputErrorState(qs, '');
        }
        const sortBy = document.getElementById('lm-sort-by');
        if (sortBy) sortBy.value = 'mtime';
        const sortOrder = document.getElementById('lm-sort-order');
        if (sortOrder) sortOrder.value = 'desc';

        if (document.getElementById('lm-folder-select')) {
            document.getElementById('lm-folder-select').value = 'all';
            this._syncSelectActive('lm-folder-select');
        }

        // 清空所有标签按钮激活状态
        this._syncTagUI('lm-quality-tags', this.filterQuality);
        this._syncTagUI('lm-source-tags', this.filterSource);
        this._syncTagUI('lm-status-tags', this.filterStatus);

        this.selectedSubPaths.clear();
        this.selectedSubPath = '';
        this.updateSubPathButtonUI();

        localStorage.removeItem(this.cacheKey);
        const activeDot = document.getElementById('lm-filter-active-dot');
        if (activeDot) activeDot.classList.add('hidden');
        if (apply) this.applyFilters();
    },

    clearFilters() {
        this.resetFilters();
    },

    showNoPermissionState() {
        this.originalData = [];
        this.displayData = [];
        this.updatePagination();
        const countEl = document.getElementById('lm-total-count');
        if (countEl) countEl.innerText = '0 首';
        const container = document.getElementById('lm-list-container');
        if (container) {
            container.innerHTML = `
                <div class="text-center py-20 text-gray-500 animate-fade-in">
                    <i class="fas fa-lock text-4xl mb-4 text-amber-500/80"></i>
                    <p class="font-bold tracking-wider text-base t-text-main mb-1">您没有权限查看此目录，请联系管理员设置</p>
                </div>`;
        }
        const pagination = document.getElementById('lm-pagination');
        if (pagination) pagination.classList.add('hidden');
    },

    async fetchData(silent = false) {
        if (this.isCustomDirMode || (window.CustomDirManager && window.CustomDirManager.isActive)) {
            return;
        }
        const requestId = this._listRequestId = (this._listRequestId || 0) + 1;
        const location = document.getElementById('lm-location-select')?.value || 'root';
        const isLoggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : false;
        const isAdmin = !!localStorage.getItem('lx_admin_password');
        const enablePublicNonAdminLocalMusic = !!window.lx_config?.['user.enablePublicNonAdminLocalMusic'];

        if (!isLoggedIn && !isAdmin && !enablePublicNonAdminLocalMusic) {
            this.showNoPermissionState();
            return;
        }

        this.fetchError = false;

        if (!silent) {
            const container = document.getElementById('lm-list-container');
            if (container) {
                container.innerHTML = `
                    <div class="text-center py-20 text-gray-500 animate-fade-in">
                        <i class="fas fa-circle-notch fa-spin text-4xl mb-4 text-emerald-500"></i>
                        <p class="font-bold tracking-wider">正在加载本地音乐...</p>
                    </div>`;
            }
        }

        try {
            const requestList = () => {
                const headers = window.getUserAuthHeaders ? window.getUserAuthHeaders() : {};
                if (this.isViewingPublicSongs) {
                    headers['x-user-name'] = '_open';
                }
                const url = `/api/music/cache/list${this.isViewingPublicSongs ? '?user=_open' : ''}`;
                return fetch(localMusicBrowseUrl(url, location), { headers, cache: 'no-store' });
            };

            let res = await requestList();
            if (requestId !== this._listRequestId) return;
            if (res.status === 401 && typeof window.ensureUserAuthToken === 'function') {
                const refreshed = await window.ensureUserAuthToken({ force: true });
                if (refreshed) res = await requestList();
            }
            if (requestId !== this._listRequestId) return;

            if (res.status === 401) {
                this.showAuthExpiredState();
                return;
            }

            const result = await res.json();
            if (requestId !== this._listRequestId) return;
            if (result.success) {
                this.authExpired = false;
                this.authExpiredNotified = false;
                this.fetchError = false;
                this.originalData = result.data || [];
                // Sort by mtime initially descending
                this.originalData.sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
                this.applyFilters();
                this.pruneRemasterSelection();
                if (document.getElementById('lm-remaster-modal')?.classList.contains('flex')) {
                    this.renderRemasterSelection();
                }

                // Attempt to auto-sync location switch UI if not selected manually
                // (Only works if we know somehow what the backend uses, but we can ignore for now)
            } else {
                throw new Error(result.message || 'Failed to fetch local music');
            }
        } catch (err) {
            if (requestId !== this._listRequestId) return;
            this.fetchError = true;
            if (!silent || this.originalData.length === 0) {
                this.render();
            }
            if (typeof showError === 'function') showError('拉取本地列表失败');
            console.error('LocalMusic Fetch Error:', err);
        }
    },

    showAuthExpiredState() {
        this.authExpired = true;
        this.originalData = [];
        this.displayData = [];
        this.updatePagination();
        const countEl = document.getElementById('lm-total-count');
        if (countEl) countEl.innerText = '登录已失效';
        this.render();
        if (!this.authExpiredNotified && typeof showError === 'function') {
            showError('同步账户登录已失效，请重新登录');
            this.authExpiredNotified = true;
        }
    },

    openSyncLogin() {
        if (typeof window.showSyncModeModal === 'function') {
            window.showSyncModeModal();
        } else if (typeof showError === 'function') {
            showError('请在设置中重新登录同步账户');
        }
    },

    applyFilters() {
        let current = this.originalData;
        this.currentPage = 1;

        // 2. Read current filter values from input
        const searchInput = document.getElementById('lm-search-input');
        if (searchInput) {
            this.formatRichInput(searchInput);
            const val = this.getRichInputValue(searchInput);
            this.updateSearchInputErrorState(searchInput, val);
            this.searchKeyword = val.trim().toLowerCase();
        }

        const sortBySelect = document.getElementById('lm-sort-by');
        if (sortBySelect) this.sortBy = sortBySelect.value;
        const sortOrderSelect = document.getElementById('lm-sort-order');
        if (sortOrderSelect) this.sortOrder = sortOrderSelect.value;

        // [New] Save to localStorage
        this.saveFilters();

        const searchMatcher = this.createSearchMatcher(this.searchKeyword);
        const quickSearchMatcher = this.createSearchMatcher(this.quickSearchKeyword);

        // 3. Apply Filters（多选 Set，空集合表示不限制；Folder 为单选）
        current = current.filter(item => {
            // Folder check（单选）
            if (this.filterFolder !== 'all' && item.folder !== this.filterFolder) return false;

            // Quality check（多选）
            if (this.filterQuality.size > 0 && !this.filterQuality.has(item.quality)) return false;

            // Source check（多选）
            const displayedSource = item.downloadSource || item.source;
            if (this.filterSource.size > 0 && !this.filterSource.has(displayedSource)) return false;

            // Metadata Status check（多选：任意一个条件命中即显示）
            if (this.filterStatus.size > 0) {
                const isUnindexed = item.source === 'unknown' || item.source === 'local' || (item.songmid && String(item.songmid).includes(' - '));
                const isNoTag = (n) => !n || n === '未知歌曲' || n === '未知歌手' || n.toLowerCase() === 'unknown';
                const missingID3 = isNoTag(item.name) || isNoTag(item.singer) || isUnindexed;
                const missingCover = !item.hasCover;
                const missingLyric = !item.hasLyric && !item.lyricFilename;
                const missingEmbedLyric = !item.hasEmbedLyric;

                const statusMap = {
                    'unindexed': isUnindexed,
                    'missing_id3': missingID3,
                    'missing_cover': missingCover,
                    'missing_lyric': missingLyric,
                    'missing_lyric_file': missingLyric,
                    'missing_embed_lyric': missingEmbedLyric,
                };
                // 只要勾选的状态中任一命中即保留（OR 逻辑）
                const matched = Array.from(this.filterStatus).some(s => statusMap[s]);
                if (!matched) return false;
            }

            const searchValues = this.getSearchValues(item);
            if (!searchMatcher(searchValues)) return false;
            if (!quickSearchMatcher(searchValues)) return false;

            // SubPath check (支持多选 + 多层子目录前缀匹配：选中父目录展示其下所有子目录歌曲)
            if (this.selectedSubPaths && this.selectedSubPaths.size > 0) {
                const itemSub = (item.subPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
                let matched = false;
                for (const target of this.selectedSubPaths) {
                    if (target === '__ROOT__') {
                        if (itemSub === '') { matched = true; break; }
                    } else if (itemSub === target || itemSub.startsWith(target + '/')) {
                        matched = true;
                        break;
                    }
                }
                if (!matched) return false;
            }

            return true;
        });

        // 3.0.1 Update SubPath Button State
        const subPathBtn = document.getElementById('lm-subpath-btn');
        if (subPathBtn) {
            if (this.filterFolder !== 'music') {
                if (this.selectedSubPaths.size > 0 || this.selectedSubPath !== '') {
                    this.selectedSubPaths.clear();
                    this.selectedSubPath = '';
                    this.updateSubPathButtonUI();
                    // Re-filter if we just reset
                    return setTimeout(() => window.LocalMusicManager.applyFilters(), 0);
                }
            }
        }

        // 3.1 Apply Sorting
        current.sort((a, b) => {
            let valA, valB;
            switch (this.sortBy) {
                case 'name':
                    valA = (a.name || a.filename || '').toLowerCase();
                    valB = (b.name || b.filename || '').toLowerCase();
                    break;
                case 'singer':
                    valA = (a.singer || '').toLowerCase();
                    valB = (b.singer || '').toLowerCase();
                    break;
                case 'album':
                    valA = (a.album || '').toLowerCase();
                    valB = (b.album || '').toLowerCase();
                    break;
                case 'source':
                    valA = (a.source || '').toLowerCase();
                    valB = (b.source || '').toLowerCase();
                    break;
                case 'size':
                    valA = a.size || 0;
                    valB = b.size || 0;
                    break;
                case 'subPath':
                    valA = (a.subPath || '').toLowerCase();
                    valB = (b.subPath || '').toLowerCase();
                    break;
                case 'mtime':
                default:
                    valA = a.mtime || 0;
                    valB = b.mtime || 0;
                    break;
            }

            if (valA < valB) return this.sortOrder === 'asc' ? -1 : 1;
            if (valA > valB) return this.sortOrder === 'asc' ? 1 : -1;
            return 0;
        });

        // 4. Update UI Indicator
        const dot = document.getElementById('lm-filter-active-dot');
        const hasActiveFilters = this.searchKeyword || this.quickSearchKeyword || this.filterQuality.size > 0 || this.filterFolder !== 'all' || this.filterStatus.size > 0 || this.filterSource.size > 0 || this.selectedSubPaths.size > 0;
        if (dot) {
            if (hasActiveFilters) dot.classList.remove('hidden');
            else dot.classList.add('hidden');
        }

        // 同步所有 select 的 active 状态（非 all 时背景高亮）
        this._syncSelectActive('lm-folder-select');
        this._syncSelectActive('lm-sort-by');
        this._syncSelectActive('lm-sort-order');

        const countEl = document.getElementById('lm-total-count');
        if (countEl) countEl.innerText = `共 ${current.length} 首`;

        this.displayData = current;

        // Clean up selected items that are no longer in display
        const displayIdentifiers = new Set(this.displayData.map(item => this.getItemKey(item)));
        for (const sel of this.selectedItems) {
            if (!displayIdentifiers.has(sel)) {
                this.selectedItems.delete(sel);
            }
        }
        this.updateBatchUI();

        this.render();
    },

    getTotalPages() {
        return Math.max(1, Math.ceil((this.displayData.length || 0) / this.pageSize));
    },

    getPageSlice() {
        const totalPages = this.getTotalPages();
        if (this.currentPage > totalPages) this.currentPage = totalPages;
        if (this.currentPage < 1) this.currentPage = 1;
        const start = (this.currentPage - 1) * this.pageSize;
        const end = Math.min(start + this.pageSize, this.displayData.length);
        return {
            start,
            end,
            list: this.displayData.slice(start, end),
            totalPages
        };
    },

    changePage(delta) {
        this.goToPage(this.currentPage + delta);
    },

    goToPage(page) {
        const totalPages = this.getTotalPages();
        const nextPage = page === 'last' ? totalPages : Math.min(totalPages, Math.max(1, Number(page) || 1));
        if (nextPage === this.currentPage) return;
        this.currentPage = nextPage;
        this.render();
        const container = document.getElementById('lm-list-container');
        if (container) container.scrollTop = 0;
    },

    updatePagination() {
        const pagination = document.getElementById('lm-pagination');
        const info = document.getElementById('lm-page-info');
        const first = document.getElementById('lm-page-first');
        const prev = document.getElementById('lm-page-prev');
        const next = document.getElementById('lm-page-next');
        const last = document.getElementById('lm-page-last');
        if (!pagination) return;

        const total = this.displayData.length;
        const totalPages = this.getTotalPages();
        if (this.currentPage > totalPages) this.currentPage = totalPages;
        if (this.currentPage < 1) this.currentPage = 1;
        if (total <= this.pageSize) {
            pagination.classList.add('hidden');
        } else {
            pagination.classList.remove('hidden');
        }

        if (info) info.textContent = `第 ${this.currentPage} / ${totalPages} 页 (${total} 首)`;
        if (first) first.disabled = this.currentPage <= 1;
        if (prev) prev.disabled = this.currentPage <= 1;
        if (next) next.disabled = this.currentPage >= totalPages;
        if (last) last.disabled = this.currentPage >= totalPages;
    },

    render() {
        const container = document.getElementById('lm-list-container');
        if (!container) return;
        this.bindListEvents();

        if (this.authExpired) {
            this.updatePagination();
            if (typeof window.unobserveLazyImages === 'function') {
                window.unobserveLazyImages(container);
            }
            container.innerHTML = `
                <div class='text-center py-20 text-gray-500'>
                    <i class='fas fa-user-lock text-4xl mb-4 opacity-50'></i>
                    <p class='font-bold t-text-main mb-2'>同步账户登录已失效</p>
                    <p class='text-xs mb-5'>请重新登录后加载本地音乐</p>
                    <button data-lm-action='login' class='h-9 px-4 rounded-md bg-emerald-500 text-white hover:bg-emerald-600 transition-colors'>
                        <i class='fas fa-sign-in-alt mr-1.5'></i>重新登录
                    </button>
                </div>`;
            return;
        }

        if (this.fetchError) {
            this.updatePagination();
            if (typeof window.unobserveLazyImages === 'function') {
                window.unobserveLazyImages(container);
            }
            container.innerHTML = typeof window.renderErrorState === 'function'
                ? window.renderErrorState({
                    title: '获取本地音乐失败',
                    subtitle: '请检查网络连接或稍后重试',
                    retryAttr: 'data-lm-action="retry"',
                    wrapperClass: 'py-16'
                })
                : `<div class="text-center py-20 text-gray-500">
                    <i class="fas fa-exclamation-circle text-4xl text-amber-500/80 mb-3"></i>
                    <p class="font-bold t-text-main mb-2">获取本地音乐失败</p>
                    <p class="text-xs mb-5">请检查网络连接或稍后重试</p>
                    <button data-lm-action="retry" class="h-9 px-4 rounded-xl bg-emerald-500 text-white hover:bg-emerald-600 transition-colors">
                        <i class="fas fa-sync-alt mr-1.5"></i>重试获取
                    </button>
                </div>`;
            return;
        }

        if (this.displayData.length === 0) {
            this.updatePagination();
            if (typeof window.unobserveLazyImages === 'function') {
                window.unobserveLazyImages(container);
            }
            container.innerHTML = `
                <div class="text-center py-20 text-gray-500">
                    <i class="fas fa-inbox text-4xl mb-4 opacity-50"></i>
                    <p>没有找到相关本地音乐</p>
                </div>`;
            return;
        }

        const username = this.getCurrentUsername();
        const page = this.getPageSlice();
        this.updatePagination();

        let html = '';
        page.list.forEach((item, pageIndex) => {
            const index = page.start + pageIndex;
            const safeName = this.escapeHtml(item.name || '未知歌曲');
            const safeSinger = this.escapeHtml(item.singer || '未知歌手');
            const safeAlbum = this.escapeHtml(item.album || '--');
            const displayedSource = item.downloadSource || item.source;
            const platformMeta = this.getPlatformBadgeMeta(displayedSource);
            const safePlatformLabel = this.escapeHtml(platformMeta.label);
            const sourceTitle = item.downloadSource && item.downloadSource !== item.source
                ? `下载来源：${item.downloadSource}；歌曲平台：${item.source || '未知'}`
                : `歌曲平台：${item.source || '未知'}`;
            const safeSourceTitle = this.escapeAttr(sourceTitle);
            const rawSubPath = String(item.subPath || '').trim();
            const safeSubPath = this.escapeHtml(rawSubPath);
            const safeSubPathAttr = this.escapeAttr(rawSubPath);
            const safeShortSubPath = this.escapeHtml(this.formatSubPathDisplay(rawSubPath));
            const isSubPathActive = !!rawSubPath && this.selectedSubPaths.has(rawSubPath);
            const subPathActionHint = isSubPathActive
                ? '点击取消目录筛选'
                : (this.filterFolder !== 'music'
                    ? '点击将自动切换至「下载」并按此目录筛选'
                    : '点击按此目录筛选');
            const subPathTooltip = rawSubPath
                ? `${rawSubPath}${item.manualSubPath ? '（手动归类，自动整理不覆盖）' : ''} · ${subPathActionHint}`
                : '';
            const safeSubPathTooltip = this.escapeAttr(subPathTooltip);
            const isUnindexed = item.source === 'unknown' || item.source === 'local' || (item.songmid && String(item.songmid).includes(' - '));
            const isNoTag = (n) => !n || n === '未知歌曲' || n === '未知歌手' || n.toLowerCase() === 'unknown';
            const missingID3 = isNoTag(item.name) || isNoTag(item.singer) || isUnindexed;
            const missingCover = !item.hasCover;
            const missingLyric = !item.hasLyric && !item.lyricFilename;
            const metadataUnsupported = item.metadataWritable === false;
            const coverStatusTitle = item.coverType === 'embedded'
                ? '封面已嵌入音频标签'
                : item.coverType === 'cached'
                    ? '封面使用服务端持久缓存'
                    : item.coverType === 'remote'
                        ? '封面将在显示时从音源获取并缓存'
                        : '已有封面';
            const lyricStatusBadge = item.hasEmbedLyric
                ? '<span class="text-[10px] text-emerald-500 border border-gray-400/40 dark:border-gray-600/50 rounded px-1 scale-90 hidden sm:inline-block" title="已嵌入歌词标签">词</span>'
                : metadataUnsupported && item.hasLyric
                    ? `<span class="text-[10px] text-amber-500 border border-amber-400/40 rounded px-1 scale-90 hidden sm:inline-block" title="${this.escapeAttr(item.embedLyricError || item.metadataError || '音频容器不支持嵌入歌词，已保留外置歌词')}">外置词</span>`
                    : '';

            const isSelected = this.selectedItems.has(this.getItemKey(item));
            const qualityClass = window.QualityManager && window.QualityManager.getQualityColor ? window.QualityManager.getQualityColor(item.quality) : 'bg-gray-100 text-gray-600';
            const qualityName = window.QualityManager ? window.QualityManager.getQualityDisplayName(item.quality) : item.quality;

            let coverHtml = `<div class="w-10 h-10 md:w-12 md:h-12 rounded-lg bg-gray-100/50 flex-shrink-0 flex items-center justify-center border t-border-main mr-2.5 md:mr-4 ml-0.5 md:ml-3">
                                <i class="fas fa-music t-text-muted text-xs"></i>
                             </div>`;
            if (item.hasCover) {
                const coverVersion = [
                    item.coverCheckedVersion || 0,
                    Math.round(item.coverCheckedMtime || item.mtime || 0),
                    item.coverCheckedSize || item.size || 0,
                    1
                ].join('-');
                const coverUrl = localMusicBrowseUrl(`/api/music/cache/cover?filename=${encodeURIComponent(item.filename)}&user=${encodeURIComponent(username)}&v=${encodeURIComponent(coverVersion)}`);
                const coverTitle = item.title || item.name || item.filename || '本地音乐';
                const coverPlaceholder = window.CoverPlaceholder?.buildSvg ? window.CoverPlaceholder.buildSvg({ title: coverTitle, width: 120, height: 120, compact: true }) : '/music/assets/logo.svg';
                coverHtml = `<img data-src="${this.escapeAttr(coverUrl)}" data-lm-cover-index="${index}" data-fallback-title="${this.escapeAttr(coverTitle)}" data-fallback-w="120" data-fallback-h="120" data-fallback-compact="1" src="${coverPlaceholder}" loading="lazy" fetchpriority="low" class="lazy-image lm-cover-image w-10 h-10 md:w-12 md:h-12 rounded-lg object-cover shadow-sm flex-shrink-0 border t-border-main mr-2.5 md:mr-4 ml-0.5 md:ml-3">`;
            }

            const formatSize = (bytes) => {
                if (!bytes) return '--';
                return (bytes / 1024 / 1024).toFixed(1) + 'M';
            };

            const formatTime = (ts) => {
                if (!ts) return '';
                const d = new Date(ts);
                return d.toLocaleDateString() + ' ' + d.toLocaleTimeString().slice(0, 5);
            };
            const fullTimeText = formatTime(item.mtime);
            const compactTimeText = this.formatCompactTime(item.mtime);
            const safeFullTime = this.escapeAttr(fullTimeText);

            const folderIcon = item.folder === 'music'
                ? '<i class="fas fa-download text-blue-500 text-[10px] shrink-0" title="下载目录"></i>'
                : '<i class="fas fa-hdd text-emerald-500 text-[10px] shrink-0" title="缓存目录"></i>';

            html += `
            <div class="lm-grid-row px-2.5 py-2 sm:px-3 sm:py-2 rounded-xl hover:t-bg-item-hover transition-all t-border-main border-b last:border-b-0 group relative ${isSelected ? 't-bg-item-hover ring-1 ring-emerald-500/30' : ''}" data-lm-row-index="${index}">
                <!-- # / Batch -->
                <div class="w-5 flex-shrink-0 sm:w-auto text-center text-[11px] sm:text-xs font-mono t-text-muted flex items-center justify-center">
                    <div class="${this.batchMode ? 'hidden' : 'block'}">${index + 1}</div>
                    <div class="${this.batchMode ? 'block' : 'hidden'}">
                        <label class="flex items-center justify-center w-full h-full cursor-pointer">
                            <input type="checkbox" data-lm-action="select" data-lm-index="${index}" ${isSelected ? 'checked' : ''}
                                class="w-4 h-4 rounded border-gray-300 text-emerald-500 focus:ring-emerald-500 mx-auto cursor-pointer transition-all">
                        </label>
                    </div>
                </div>

                <!-- Song & Cover -->
                <div class="flex-1 min-w-0 flex items-center pr-1 sm:pr-2 cursor-pointer" data-lm-action="play" data-lm-index="${index}">
                    ${coverHtml}
                    <div class="min-w-0 flex-1">
                        <!-- Song Name -->
                        <div class="font-bold text-sm md:text-base t-text-main truncate group-hover:text-emerald-500 transition-colors">
                            ${safeName}
                        </div>
                        
                        <!-- Mobile Singer Line -->
                        <div class="sm:hidden text-[11px] font-medium text-emerald-600/80 truncate mt-0.5 leading-tight" title="${safeSinger}">
                            ${safeSinger}
                        </div>

                        <!-- Row 2: Quality badge + Audio specs (desktop only) + Lyric/Cover badges (desktop only) -->
                        <div data-rating-badges class="text-[11px] md:text-xs t-text-muted mt-0.5 flex items-center gap-1.5 min-w-0 flex-nowrap overflow-hidden">
                            <span class="px-1.5 py-0.5 rounded text-[9px] border t-border-main ${qualityClass} shrink-0 leading-none font-medium">${this.escapeHtml(qualityName || '标准')}</span>
                            ${item.bitrate ? `<span class="text-[10px] opacity-60 font-mono hidden sm:inline-block shrink-0">${Math.round(item.bitrate)}kbps</span>` : ''}
                            ${item.sampleRate ? `<span class="text-[10px] opacity-60 font-mono hidden sm:inline-block shrink-0">${(item.sampleRate / 1000).toFixed(1)}kHz</span>` : ''}
                            ${item.bitDepth && item.bitDepth > 16 ? `<span class="text-[10px] opacity-60 font-mono hidden sm:inline-block shrink-0">${item.bitDepth}bit</span>` : ''}
                            ${lyricStatusBadge}
                            ${item.hasCover ? `<span class="text-[10px] text-emerald-500 border border-gray-400/40 dark:border-gray-600/50 rounded px-1 scale-90 hidden sm:inline-block shrink-0" title="${this.escapeAttr(coverStatusTitle)}">封</span>` : ''}
                        </div>

                        <!-- Row 3: Mobile & Tablet extra info (hidden on md/lg desktop where dedicated column exists) -->
                        <div class="md:hidden text-[9px] mt-1 flex items-center gap-1 min-w-0 flex-nowrap overflow-x-auto no-scrollbar">
                            <!-- Source Tag -->
                            <div class="inline-flex items-center gap-1 shrink-0 leading-none">
                                ${folderIcon}
                                <span class="lm-platform-badge ${platformMeta.cls} !text-[9px] !px-1.5 !py-0.5" title="${safeSourceTitle}">${safePlatformLabel}</span>
                            </div>
                            
                            <!-- SubPath (if any, clickable) -->
                            ${rawSubPath ? `<button type="button" data-lm-action="filter-subpath" data-lm-subpath="${safeSubPathAttr}" class="lm-subpath-chip ${isSubPathActive ? 'lm-subpath-chip-active' : ''} !text-[9px] !py-0.5 max-w-[125px] sm:max-w-[170px] shrink min-w-0" title="${safeSubPathTooltip}"><i class="far fa-folder text-[8px] opacity-80 shrink-0"></i>${item.manualSubPath ? '<i class="fas fa-thumbtack text-[7px] opacity-75 shrink-0"></i>' : ''}<span class="truncate font-mono">${safeShortSubPath}</span></button>` : ''}
                            
                            <!-- Status Badges -->
                            <div class="flex items-center gap-1 shrink-0">
                                ${missingID3 ? '<span class="px-1.5 py-0.5 bg-red-50 text-red-500 border border-red-100 dark:bg-red-900/20 dark:text-red-400 dark:border-red-900/30 rounded text-[9px] font-medium leading-none shrink-0">缺标签</span>' : ''}
                                ${missingCover ? '<span class="px-1.5 py-0.5 bg-orange-50 text-orange-500 border border-orange-100 dark:bg-orange-900/20 dark:text-orange-400 dark:border-orange-900/30 rounded text-[9px] font-medium leading-none shrink-0">缺封面</span>' : ''}
                                ${missingLyric ? '<span class="px-1.5 py-0.5 bg-yellow-50 text-yellow-600 border border-yellow-100 dark:bg-yellow-900/20 dark:text-yellow-400 dark:border-yellow-900/30 rounded text-[9px] font-medium leading-none shrink-0">缺词</span>' : ''}
                                ${(!missingID3 && !missingCover && !missingLyric) ? '<span class="px-1.5 py-0.5 bg-emerald-50 text-emerald-600 border border-emerald-100 dark:bg-emerald-900/20 dark:text-emerald-400 dark:border-emerald-900/30 rounded text-[9px] font-medium leading-none shrink-0">完整</span>' : ''}
                            </div>

                            <!-- Manual Link Button -->
                            ${(isUnindexed || this.enableReMapping) ? `
                                <button data-lm-action="manual" data-lm-index="${index}"
                                        class="px-1.5 py-0.5 bg-emerald-500 hover:bg-emerald-600 text-white rounded font-bold shadow-sm shadow-emerald-500/20 active:scale-95 transition-all inline-flex items-center gap-0.5 shrink-0 text-[9px] leading-none" title="手动关联">
                                    <i class="fas fa-link text-[7px]"></i>关联
                                </button>
                            ` : ''}
                            
                            <!-- Embed Lyric & Cover Badges -->
                            <div class="flex items-center gap-1 shrink-0">
                                ${item.hasEmbedLyric ? '<span class="w-3.5 h-3.5 inline-flex items-center justify-center bg-emerald-500 text-white rounded text-[8px] font-bold shadow-sm shadow-emerald-500/20 shrink-0 leading-none" title="已嵌入歌词标签">词</span>' : (metadataUnsupported && item.hasLyric ? `<span class="h-3.5 px-1 inline-flex items-center justify-center bg-amber-500 text-white rounded text-[8px] font-bold shrink-0 leading-none" title="${this.escapeAttr(item.embedLyricError || item.metadataError || '音频容器不支持嵌入歌词，已保留外置歌词')}">外置词</span>` : '')}
                                ${item.hasCover ? `<span class="w-3.5 h-3.5 inline-flex items-center justify-center bg-blue-500 text-white rounded text-[8px] font-bold shadow-sm shadow-blue-500/20 shrink-0 leading-none" title="${this.escapeAttr(coverStatusTitle)}">封</span>` : ''}
                            </div>
                        </div>
                    </div>
                </div>

                <!-- Singer -->
                <div class="hidden sm:block min-w-0 text-xs t-text-main truncate pr-1" title="${safeSinger}">
                    ${safeSinger}
                </div>

                <!-- Album -->
                <div class="hidden lg:block min-w-0 text-xs t-text-muted truncate pr-1" title="${safeAlbum}">
                    ${safeAlbum}
                </div>

                <!-- Source/Info with Metadata Status & SubPath -->
                <div class="hidden md:flex flex-col gap-1 min-w-0 overflow-hidden text-xs t-text-muted">
                    <!-- Line 1: Folder Icon + Platform Badge + Compact Status -->
                    <div class="flex items-center gap-1.5 min-w-0 flex-wrap">
                        ${folderIcon}
                        <span class="lm-platform-badge ${platformMeta.cls}" title="${safeSourceTitle}">${safePlatformLabel}</span>
                        ${missingID3 ? '<span class="px-1.5 py-0.5 bg-red-100/90 text-red-600 dark:bg-red-900/30 dark:text-red-400 rounded text-[9px] font-bold leading-none shrink-0">缺标签</span>' : ''}
                        ${missingCover ? '<span class="px-1.5 py-0.5 bg-orange-100/90 text-orange-600 dark:bg-orange-900/30 dark:text-orange-400 rounded text-[9px] font-bold leading-none shrink-0">缺封面</span>' : ''}
                        ${missingLyric ? '<span class="px-1.5 py-0.5 bg-amber-100/90 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400 rounded text-[9px] font-bold leading-none shrink-0">缺词</span>' : ''}
                        ${metadataUnsupported && !missingLyric ? `<span class="px-1.5 py-0.5 bg-amber-100/90 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400 rounded text-[9px] font-bold leading-none shrink-0" title="${this.escapeAttr(item.embedLyricError || item.metadataError || '音频容器不支持写入标签')}">外置词</span>` : ''}
                        ${(!missingID3 && !missingCover && !missingLyric) ? '<span class="px-1.5 py-0.5 bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 rounded text-[9px] font-semibold leading-none shrink-0">完整</span>' : ''}
                    </div>

                    <!-- Line 2: Clickable Tail-Preserving SubPath Chip -->
                    ${rawSubPath ? `
                    <div class="min-w-0 max-w-full flex items-center">
                        <button type="button" data-lm-action="filter-subpath" data-lm-subpath="${safeSubPathAttr}"
                            class="lm-subpath-chip ${isSubPathActive ? 'lm-subpath-chip-active' : ''}"
                            title="${safeSubPathTooltip}">
                            <i class="far fa-folder text-[9px] opacity-80 shrink-0"></i>
                            ${item.manualSubPath ? '<i class="fas fa-thumbtack text-[8px] opacity-75 shrink-0" title="手动归类目录"></i>' : ''}
                            <span class="truncate font-mono">${safeShortSubPath}</span>
                        </button>
                    </div>
                    ` : ''}

                    <!-- Line 3: File Size + Compact Timestamp -->
                    <div class="flex items-center gap-1.5 text-[10px] font-mono opacity-75 min-w-0 truncate leading-tight">
                        <span class="shrink-0 font-medium">${formatSize(item.size)}</span>
                        ${compactTimeText ? `<span class="opacity-45 shrink-0">·</span><span class="truncate" title="${safeFullTime}">${this.escapeHtml(compactTimeText)}</span>` : ''}
                    </div>
                </div>

                <!-- Action Button -->
                <div class="flex-shrink-0 flex items-center justify-end gap-0.5 md:gap-1.5">
                    ${(isUnindexed || this.enableReMapping) ? `
                        <button data-lm-action="manual" data-lm-index="${index}"
                                class="hidden sm:flex w-8 h-8 md:w-7 md:h-7 items-center justify-center rounded-full bg-emerald-500 text-white hover:bg-emerald-600 transition-all shadow-sm shrink-0" title="手动关联">
                            <i class="fas fa-link text-[10px]"></i>
                        </button>
                    ` : ''}
                    <button data-lm-action="play" data-lm-index="${index}"
                            class="hidden sm:flex w-7 h-7 items-center justify-center rounded-full t-bg-main border t-border-main t-text-main hover:text-emerald-500 hover:border-emerald-300 transition-all shadow-sm shrink-0" title="播放">
                        <i class="fas fa-play text-[10px] ml-0.5"></i>
                    </button>
                    <!-- Download -->
                    <button data-lm-action="download" data-lm-index="${index}"
                            class="w-6 h-6 sm:w-7 sm:h-7 flex items-center justify-center rounded-full t-bg-main border t-border-main t-text-main hover:text-blue-500 hover:border-blue-300 transition-all shadow-sm shrink-0" title="下载 / 保存到设备">
                        <i class="fas fa-download text-[10px]"></i>
                    </button>
                    <button data-lm-action="playlist" data-lm-index="${index}"
                            class="w-6 h-6 sm:w-7 sm:h-7 flex items-center justify-center rounded-full t-bg-main border t-border-main text-emerald-500 hover:bg-emerald-50 hover:border-emerald-300 transition-all shadow-sm shrink-0" title="添加到歌单">
                        <i class="fas fa-plus text-[10px]"></i>
                    </button>
                    <!-- Deletion from single operations -->
                    ${(!this.isCustomDirMode || !!window.userAllowOperateCustomDir) ? `
                    <button data-lm-action="delete" data-lm-index="${index}"
                            class="w-6 h-6 sm:w-7 sm:h-7 flex items-center justify-center rounded-full t-bg-main border t-border-main t-text-muted hover:text-red-500 hover:border-red-300 transition-all shadow-sm shrink-0" title="删除">
                        <i class="far fa-trash-alt text-[10px]"></i>
                    </button>
                    ` : ''}
                </div>
            </div>
            `;
        });

        if (typeof window.unobserveLazyImages === 'function') {
            window.unobserveLazyImages(container);
        }
        container.innerHTML = html;
        container.querySelectorAll('[data-lm-action="playlist"]').forEach(anchor => {
            const item = this.displayData[Number(anchor.dataset.lmIndex)];
            if (!item) return;
            const button = document.createElement('button'); button.type = 'button';
            button.className = 'text-xs text-amber-500 px-1 shrink-0';
            anchor.parentElement.insertBefore(button, anchor);
            window.RatingManager?.attach(button, { ...item.songInfo, name: item.name || item.songInfo?.name, singer: item.singer || item.songInfo?.singer, isLocal: true, _localFilename: item.filename, _localFolder: false ? 'custom' : item.folder || 'cache', _localLocation: false ? undefined : document.getElementById('lm-location-select')?.value || 'root', _isCustomDir: false });
        });
        container.querySelectorAll('.lm-cover-image').forEach(img => {
            img.addEventListener('error', () => {
                const index = parseInt(img.dataset.lmCoverIndex || '', 10);
                this.handleCoverLoadError(index, img);
            }, { once: true });
        });
        if (typeof window.lazyLoadImages === 'function') {
            window.lazyLoadImages(container);
        }
    },

    handleCoverLoadError(index, img) {
        const item = this.displayData[index];
        if (!item) return;
        if (item.img && typeof item.img === 'string' && /^https?:\/\//i.test(item.img) && !img.dataset.lmFallbackTried) {
            img.dataset.lmFallbackTried = 'true';
            img.src = item.img;
            return;
        }
        item.hasCover = false;
        item.coverType = 'none';

        const placeholder = document.createElement('div');
        placeholder.className = 'w-10 h-10 md:w-12 md:h-12 rounded-lg bg-gray-100/50 flex-shrink-0 flex items-center justify-center border t-border-main mr-2.5 md:mr-4 ml-0.5 md:ml-3';
        placeholder.innerHTML = '<i class="fas fa-music t-text-muted text-xs"></i>';
        if (img && img.isConnected) img.replaceWith(placeholder);

        clearTimeout(this.coverRenderTimer);
        this.coverRenderTimer = setTimeout(() => {
            this.coverRenderTimer = null;
            this.render();
        }, 80);
    },

    toggleSelect(index, checked) {
        const item = this.displayData[index];
        if (!item) return;
        const key = this.getItemKey(item);
        if (checked) {
            this.selectedItems.add(key);
        } else {
            this.selectedItems.delete(key);
        }

        // Update DOM visually immediately if possible
        const row = document.querySelector(`[data-lm-row-index="${index}"]`);
        if (row) {
            if (checked) {
                row.classList.add('t-bg-item-hover', 'ring-1', 'ring-emerald-500/30');
            } else {
                row.classList.remove('t-bg-item-hover', 'ring-1', 'ring-emerald-500/30');
            }
        }

        this.updateBatchUI();
    },

    toggleBatchMode() {
        this.batchMode = !this.batchMode;
        if (!this.batchMode) {
            this.selectedItems.clear();
        }

        const tb = document.getElementById('lm-batch-toolbar');
        if (tb) {
            if (this.batchMode) {
                tb.classList.remove('hidden');
                tb.classList.add('flex');

                // [New] Show categorize button only for music folder
                const catBtn = document.getElementById('lm-batch-categorize-btn');
                if (catBtn) {
                    if (this.filterFolder === 'music') catBtn.classList.remove('hidden');
                    else catBtn.classList.add('hidden');
                }
            } else {
                tb.classList.add('hidden');
                tb.classList.remove('flex');
            }
        }

        this.updateBatchUI();
        this.render(); // Re-render to show/hide checkboxes globally
    },

    toggleReMapping() {
        this.enableReMapping = !this.enableReMapping;

        // Update button UI style
        const desktopBtn = document.getElementById('lm-remap-toggle-btn');
        const mobileBtn = document.getElementById('lm-remap-toggle-btn-mobile');

        const updateBtnStyle = (btn) => {
            if (!btn) return;
            if (this.enableReMapping) {
                btn.classList.remove('bg-gray-100', 'dark:bg-gray-700/50');
                btn.classList.add('bg-emerald-500', 'text-white');
            } else {
                btn.classList.remove('bg-emerald-500', 'text-white');
                btn.classList.add('bg-gray-100', 'dark:bg-gray-700/50');
            }
        };

        updateBtnStyle(desktopBtn);
        updateBtnStyle(mobileBtn);

        this.render();
    },

    selectAll() {
        this.displayData.forEach(item => this.selectedItems.add(this.getItemKey(item)));
        this.updateBatchUI();
        this.render();
    },

    deselectAll() {
        this.selectedItems.clear();
        this.updateBatchUI();
        this.render();
    },

    updateBatchUI() {
        const span = document.getElementById('lm-batch-selected-count');
        if (span) span.textContent = this.selectedItems.size;
    },

    getPlaylistPlatformIdentity(item) {
        const songInfo = item?.songInfo || {};
        const meta = songInfo.meta || item?.meta || {};
        const source = String(songInfo.source || item?.source || meta.source || '').trim().toLowerCase();
        if (!new Set(['tx', 'wy', 'kg', 'kw', 'mg']).has(source)) return null;

        const prefix = `${source}_`;
        const candidates = [
            songInfo.songmid,
            songInfo.id,
            item?.songmid,
            item?.id,
            meta.songId
        ];

        for (const candidate of candidates) {
            const value = String(candidate || '').trim();
            if (!value) continue;

            const platformId = value.startsWith(prefix)
                ? value.slice(prefix.length)
                : candidate === meta.songId
                    ? value
                    : '';
            if (!platformId || /\s/.test(platformId) || /^(unknown|local|temp|undefined|null)$/i.test(platformId)) continue;

            return {
                source,
                platformId,
                id: `${source}_${platformId}`
            };
        }

        return null;
    },

    isPlaylistCollectable(item) {
        return !!this.getPlaylistPlatformIdentity(item);
    },

    buildPlaylistSong(item) {
        const songInfo = item?.songInfo || {};
        const identity = this.getPlaylistPlatformIdentity(item);
        if (!identity) return null;
        const quality = item?.quality || songInfo.quality || songInfo.type || '128k';
        let types = songInfo.types;

        if (Array.isArray(types)) {
            types = types.map(type => typeof type === 'object' ? { ...type } : type);
            if (!types.some(type => (type?.type || type) === quality)) {
                types.push({ type: quality, size: item?.size || 0 });
            }
        } else {
            types = { ...(types || {}) };
            if (!types[quality]) types[quality] = { size: item?.size || 0 };
        }

        return {
            ...songInfo,
            id: identity.id,
            songmid: identity.platformId,
            songId: identity.platformId,
            name: item.name || songInfo.name,
            singer: item.singer || songInfo.singer,
            source: identity.source,
            albumName: item.album || songInfo.albumName || '',
            albumId: item.albumId || songInfo.albumId,
            img: item.img || songInfo.img,
            interval: item.interval || songInfo.interval,
            quality,
            type: quality,
            types,
            _localLibraryItem: true
        };
    },

    batchAddToPlaylist() {
        const targets = this.getSelectedEntries();
        if (targets.length === 0) {
            if (typeof showInfo === 'function') showInfo('请先选择要加入歌单的歌曲');
            return;
        }

        const collectableTargets = targets.filter(item => this.isPlaylistCollectable(item));
        const unavailableCount = targets.length - collectableTargets.length;
        if (collectableTargets.length === 0) {
            if (typeof showError === 'function') {
                showError('歌曲不在曲库中，无法收藏到歌单。请先使用“手动关联”绑定平台歌曲 ID。');
            }
            return;
        }

        if (typeof window.openPlaylistAddModal !== 'function') {
            if (typeof showError === 'function') showError('歌单组件尚未加载完成');
            return;
        }

        if (unavailableCount > 0 && typeof showInfo === 'function') {
            showInfo(`已跳过 ${unavailableCount} 首未绑定平台 ID 的歌曲；歌曲不在曲库中，无法收藏到歌单。`);
        }

        window.openPlaylistAddModal(collectableTargets.map(item => this.buildPlaylistSong(item)).filter(Boolean));
    },

    addItemToPlaylist(index) {
        const item = this.displayData[index];
        if (!item) return;
        if (!this.isPlaylistCollectable(item)) {
            if (typeof showError === 'function') {
                showError('歌曲不在曲库中，无法收藏到歌单。请先使用“手动关联”绑定平台歌曲 ID。');
            }
            return;
        }
        const song = this.buildPlaylistSong(item);
        if (song && typeof window.openPlaylistAddModalForSongObject === 'function') {
            window.openPlaylistAddModalForSongObject(song);
        }
    },

    playItem(index) {
        const item = this.displayData[index];
        if (!item) return;

        // Transform into songInfo for global player
        const username = this.getCurrentUsername();

        // Important: Use existing checkCache via global logic if possible, 
        // or directly supply local URL
        const songInfo = {
            ...item.songInfo,
            // Reconstruct full URL locally (使用 query 参数避免多层子目录 %2F 在反代 400/404 与公开用户 401)
            url: localMusicBrowseUrl(`/api/music/cache/file?user=${encodeURIComponent(username)}&filename=${encodeURIComponent(item.filename)}&folder=${encodeURIComponent(item.folder || 'cache')}`),
            pic: localMusicBrowseUrl(`/api/music/cache/cover?filename=${encodeURIComponent(item.filename)}&user=${encodeURIComponent(username)}`),
            isLocal: true,
            folder: item.folder,
            _localFilename: item.filename,
            _localFolder: item.folder || 'cache',
            _localLocation: document.getElementById('lm-location-select')?.value || 'root',
            _localUsername: username
        };

        // If 'app.js' exposes playSong(song), we use it.
        // We might want to construct a playlist of local tracks.
        const playlist = this.displayData.map(d => ({
            ...d.songInfo,
            url: localMusicBrowseUrl(`/api/music/cache/file?user=${encodeURIComponent(username)}&filename=${encodeURIComponent(d.filename)}&folder=${encodeURIComponent(d.folder || 'cache')}`),
            pic: localMusicBrowseUrl(`/api/music/cache/cover?filename=${encodeURIComponent(d.filename)}&user=${encodeURIComponent(username)}`),
            isLocal: true,
            folder: d.folder,
            // 附加本地文件定位信息，供 fetchLyric 读取内嵌歌词（未关联歌曲时优先使用）
            _localFilename: d.filename,
            _localFolder: d.folder || 'cache',
            _localLocation: document.getElementById('lm-location-select')?.value || 'root',
            _localUsername: username
        }));

        if (typeof window.updatePlaylist === 'function') {
            window.updatePlaylist(playlist, index, 'local_all');
        } else if (typeof window.playSong === 'function') {
            // Fallback for older versions
            window.playSong(songInfo, index);
        } else {
            console.error('Playback functions are not defined globally.');
        }
    },

    async deleteSingle(index) {
        const item = this.displayData[index];
        if (!item) {
            if (typeof showError === 'function') showError('文件信息已失效，请刷新后重试');
            return;
        }

        // 未登录个人账号 或 查看公开库 时删除文件需要管理员权限
        const isLoggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : false;
        const isAdmin = !!localStorage.getItem('lx_admin_password');
        const requiresAdmin = this.isViewingPublicSongs || !isLoggedIn;

        if (requiresAdmin && !isAdmin) {
            if (typeof handleAdminAuth === 'function') {
                const ok = await handleAdminAuth(this.isViewingPublicSongs ? '删除公开库中的文件需要管理员权限' : '删除本地歌曲需要验证管理员权限');
                if (!ok) return;
            } else {
                if (typeof showError === 'function') showError('删除本地歌曲需要管理员权限');
                return;
            }
        }

        if (typeof showSelect === 'function') {
            if (!(await showSelect('删除本地文件', '确定要删除此文件吗?', { danger: true }))) return;
        } else {
            if (!confirm('确定要删除此文件吗?')) return;
        }

        this._executeDelete([item]);
    },

    async batchDelete() {
        if (this.selectedItems.size === 0) {
            if (typeof showError === 'function') showError('请先选择要删除的文件');
            return;
        }

        // 未登录个人账号 或 查看公开库 时删除文件需要管理员权限
        const isLoggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : false;
        const isAdmin = !!localStorage.getItem('lx_admin_password');
        const requiresAdmin = this.isViewingPublicSongs || !isLoggedIn;

        if (requiresAdmin && !isAdmin) {
            if (typeof handleAdminAuth === 'function') {
                const ok = await handleAdminAuth(this.isViewingPublicSongs ? '批量删除公开库中的文件需要管理员权限' : '批量删除本地歌曲需要验证管理员权限');
                if (!ok) return;
            } else {
                if (typeof showError === 'function') showError('批量删除本地歌曲需要管理员权限');
                return;
            }
        }

        if (typeof showSelect === 'function') {
            if (!(await showSelect('删除本地文件', `确定要批量删除这 ${this.selectedItems.size} 个文件吗?`, { danger: true }))) return;
        } else {
            if (!confirm(`确定要删除 ${this.selectedItems.size} 个文件吗?`)) return;
        }

        this._executeDelete(this.getSelectedEntries());
    },

    async _executeDelete(items) {
        try {
            const headers = {
                'Content-Type': 'application/json',
                ...(window.getUserAuthHeaders ? window.getUserAuthHeaders() : {})
            };
            const isLoggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : false;
            if (this.isViewingPublicSongs || !isLoggedIn) {
                headers['x-user-name'] = '_open';
                delete headers['x-user-token'];
                delete headers['x-user-password'];
            }
            const res = await fetchLocalMusic('/api/music/cache/remove', {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    items: items.map(item => ({ filename: item.filename, folder: item.folder }))
                })
            });
            const result = await res.json();
            if (result.deletedCount > 0) {
                // Clear selection
                for (const item of items) this.selectedItems.delete(this.getItemKey(item));
                this.updateBatchUI();
                await this.refresh();
            }
            if (!res.ok || !result.success) throw new Error(result.message || 'Server returned error');
            if (typeof showInfo === 'function') showInfo(`成功删除了 ${result.deletedCount} 个文件`);
        } catch (e) {
            if (typeof showError === 'function') showError('删除失败: ' + e.message);
            console.error('Delete error:', e);
        }
    },

    async batchFetchLyrics() {
        // Find items that don't have lyrics
        const targets = this.getSelectedEntries().filter(item => !item.hasLyric);

        if (targets.length === 0) {
            if (typeof showInfo === 'function') showInfo('选中的歌曲中没有需要补充歌词的项');
            return;
        }

        if (typeof showSelect === 'function') {
            if (!(await showSelect('补全歌词', `选中的文件中有 ${targets.length} 首没有对应的歌词，确定要向服务器请求补全吗?`))) return;
        }

        let success = 0;
        let fail = 0;

        for (const item of targets) {
            if (!item.songInfo || !item.songInfo.source || item.songInfo.source === 'unknown' || item.songInfo.source === 'local') {
                fail++;
                continue;
            }
            try {
                // If single_song_ops exposes requestServerLyricCache
                if (typeof window.requestServerLyricCache === 'function') {
                    const songPayload = item.folder ? { ...item.songInfo, folder: item.folder } : item.songInfo;
                    const synced = await window.requestServerLyricCache(songPayload, item.quality, true);
                    if (!synced) {
                        fail++;
                        continue;
                    }
                    success++;
                    if (typeof showInfo === 'function') showInfo(`[${success}/${targets.length}] 成功补全: ${item.name}`);
                } else {
                    fail++;
                }
            } catch (e) {
                fail++;
            }
        }

        if (typeof showInfo === 'function') {
            showInfo(`补全操作完成。成功 ${success} 项，失败/不支持 ${fail} 项`);
        }
        this.refresh();
    },

    async batchEmbedLyric() {
        const targetFilenames = this.getSelectedFilenames();
        if (targetFilenames.length === 0) {
            if (typeof showError === 'function') showError('请先选择要嵌入歌词的文件');
            return;
        }

        if (typeof showSelect === 'function') {
            if (!(await showSelect('嵌入歌词到文件',
                `将对选中的 ${targetFilenames.length} 首歌曲嵌入歌词到 USLT 标签。\n` +
                `• 已有歌词标签的歌曲将跳过\n` +
                `• 有 .lrc 文件的直接读取嵌入\n` +
                `• 没有 .lrc 文件的将尝试从网络获取\n\n确定继续吗?`
            ))) return;
        }

        try {
            if (typeof showInfo === 'function') showInfo('正在嵌入歌词，请稍候...');
            const res = await fetchLocalMusic('/api/music/cache/embedLyric', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(window.getUserAuthHeaders ? window.getUserAuthHeaders() : {})
                },
                body: JSON.stringify({ filenames: targetFilenames })
            });

            const result = await res.json();
            if (result.success) {
                const { successCount = 0, skippedCount = 0, failCount = 0 } = result;
                if (typeof showInfo === 'function') {
                    showInfo(`嵌入完成：成功 ${successCount} 首，跳过（已有） ${skippedCount} 首，失败 ${failCount} 首`);
                }
                // 打印详情供排查
                if (result.details && result.details.length > 0) {
                    const failed = result.details.filter(d => d.status === 'fail');
                    if (failed.length > 0) {
                        console.warn('[EmbedLyric] 失败详情:', failed);
                        const firstFailure = failed[0];
                        if (typeof showError === 'function') {
                            showError(`有 ${failed.length} 首无法嵌入：${firstFailure.filename} - ${firstFailure.reason || '未知原因'}`);
                        }
                    }
                }
                await this.refresh();
            } else {
                throw new Error(result.message || '服务器返回错误');
            }
        } catch (e) {
            if (typeof showError === 'function') showError('嵌入歌词失败: ' + e.message);
            console.error('[EmbedLyric] Error:', e);
        }
    },

    async batchUpdateMetadata() {
        const targets = this.getSelectedEntries();
        const targetFilenames = targets.map(item => item.filename);

        if (targets.length === 0) {
            if (typeof showInfo === 'function') showInfo('请先选择需要补全元信息的文件');
            return;
        }

        if (typeof showSelect === 'function') {
            if (!(await showSelect('补全元信息', `确定要向服务器请求补全这 ${targets.length} 个文件的元信息(包含封面与ID3标签)吗?`))) return;
        } else {
            if (!confirm(`确定要补全这 ${targets.length} 个文件的元信息吗?`)) return;
        }

        try {
            if (typeof showInfo === 'function') showInfo('正在处理，请稍候...');
            const res = await fetchLocalMusic('/api/music/cache/updateMetadata', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(window.getUserAuthHeaders ? window.getUserAuthHeaders() : {})
                },
                body: JSON.stringify({ filenames: targetFilenames })
            });

            const result = await res.json();
            if (result.success) {
                if (typeof showInfo === 'function') showInfo(`元信息补全完成。成功 ${result.successCount} 项，失败 ${result.failCount} 项`);
                this.refresh();
            } else {
                throw new Error(result.message || 'Server returned error');
            }
        } catch (e) {
            if (typeof showError === 'function') showError('补全元信息失败: ' + e.message);
        }
    },

    async batchSwitchFolder() {
        const selectedEntries = this.getSelectedEntries();
        if (selectedEntries.length === 0) {
            if (typeof showError === 'function') showError('请先选择要移动的文件');
            return;
        }

        const targetEntries = [...selectedEntries];
        const targetFilenames = targetEntries.map(item => item.filename);
        const cacheCount = selectedEntries.filter(item => item && item.folder === 'cache').length;
        const musicCount = selectedEntries.filter(item => item && item.folder === 'music').length;
        const hasManualSubPath = selectedEntries.some(item => item && item.folder === 'music' && item.manualSubPath === true);

        let confirmMsg = '';
        if (cacheCount > 0 && musicCount === 0) {
            confirmMsg = `确定将选中的 ${cacheCount} 个缓存文件移入「下载目录」吗？移入后将自动按当前下载子目录模板与命名规则归档。`;
        } else if (musicCount > 0 && cacheCount === 0) {
            confirmMsg = hasManualSubPath
                ? `选中的 ${musicCount} 个下载文件包含手动分类目录中的曲目，移入「缓存目录」将扁平化移除原分类，是否继续？`
                : `确定将选中的 ${musicCount} 个下载文件移入「缓存目录」吗？移入后将在缓存根目录扁平存放。`;
        } else {
            confirmMsg = `确定将选中的 ${targetFilenames.length} 个文件在下载目录与缓存目录之间转移吗？（移入下载目录将按当前模板自动归档与重命名，移入缓存目录将扁平化存放）`;
        }

        if (typeof showSelect === 'function') {
            if (!(await showSelect('移动目录', confirmMsg))) return;
        }

        try {
            if (typeof showInfo === 'function') showInfo('正在移动文件，请稍候...');
            const res = await fetchLocalMusic('/api/music/cache/move', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(window.getUserAuthHeaders ? window.getUserAuthHeaders() : {})
                },
                body: JSON.stringify({ filenames: targetFilenames })
            });

            const result = await res.json();
            if (result.success) {
                if (typeof showInfo === 'function') showInfo(`目录转移完成。成功 ${result.successCount} 项，失败 ${result.failCount} 项`);
                this.deselectAll();
                this.refresh();
            } else {
                throw new Error(result.message || 'Server returned error');
            }
        } catch (e) {
            if (typeof showError === 'function') showError('移动失败: ' + e.message);
        }
    },

    async batchSwitchBaseLocation() {
        const targetFilenames = this.getSelectedFilenames();
        if (targetFilenames.length === 0) {
            if (typeof showError === 'function') showError('请先选择要转移的文件');
            return;
        }

        const el = document.getElementById('lm-location-select');
        const currentLocName = el ? (el.value === 'data' ? '云端(Data)' : '本地(Root)') : '当前目录';
        const targetLocName = el ? (el.value === 'data' ? '本地(Root)' : '云端(Data)') : '另一目录';

        if (typeof showSelect === 'function') {
            if (!(await showSelect('云端同步', `确定要将选中的 ${targetFilenames.length} 个文件从 ${currentLocName} 转移到 ${targetLocName} 吗?`))) return;
        }

        try {
            if (typeof showInfo === 'function') showInfo('正在跨目录转移文件，请稍候...');
            const res = await fetchLocalMusic('/api/music/cache/switch-base', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(window.getUserAuthHeaders ? window.getUserAuthHeaders() : {})
                },
                body: JSON.stringify({ filenames: targetFilenames })
            });

            const result = await res.json();
            if (result.success) {
                if (typeof showInfo === 'function') showInfo(`跨目录转移完成。成功 ${result.successCount} 项，失败 ${result.failCount} 项`);
                this.deselectAll();
                this.refresh();
            } else {
                throw new Error(result.message || 'Server returned error');
            }
        } catch (e) {
            if (typeof showError === 'function') showError('转移失败: ' + e.message);
        }
    },



    // 把服务器缓存条目还原成下载弹窗需要的歌曲信息
    toSongInfo(item) {
        const rawId = String(item.songmid || item.id || '')
        // 索引里存的是规范化 ID（带 source_ 前缀），而音源解析要的是平台原生 ID
        const prefix = `${item.source}_`
        const nativeId = rawId.startsWith(prefix) ? rawId.slice(prefix.length) : rawId
        const nativeIds = item.nativeIds || {}
        return {
            ...nativeIds,
            id: rawId,
            songmid: nativeIds.songmid || nativeId,
            name: item.name,
            singer: item.singer,
            source: item.source,
            albumName: item.album,
            img: item.img,
            interval: item.interval,
            quality: item.quality,
            types: item.types || (item.quality ? { [item.quality]: {} } : {}),
            _serverFile: item.filename ? { filename: item.filename, folder: item.folder } : null
        };
    },

    async saveFileToDevice(item) {
        if (typeof window.ensureDownloadSession === 'function') {
            try {
                await window.ensureDownloadSession();
            } catch (e) {
                console.warn('[LocalMusic] ensureDownloadSession failed:', e);
            }
        }
        const username = this.getCurrentUsername();
        const url = localMusicBrowseUrl(`/api/music/cache/file?user=${encodeURIComponent(username)}&filename=${encodeURIComponent(item.filename)}&folder=${encodeURIComponent(item.folder || 'cache')}`);
        const a = document.createElement('a');
        a.href = url;
        a.download = item.filename.split('/').pop() || item.filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
    },

    async downloadSingle(index) {
        const item = this.displayData[index];
        if (!item) return;
        // 与搜索界面走同一条下载链路：浏览器下载 / 服务器下载 + 音质选择（含已缓存、已下载标注）
        if (window.downloadSong) await downloadSong(this.toSongInfo(item));
        else if (typeof showError === 'function') showError('下载功能未就绪');
    },

    batchDownloadToDevice() {
        const targets = this.getSelectedEntries();

        if (targets.length === 0) {
            if (typeof showError === 'function') showError('请先选择要保存的文件');
            return;
        }

        // Use a slight delay to prevent browser from blocking multiple downloads
        targets.forEach((item, idx) => {
            setTimeout(() => this.saveFileToDevice(item), idx * 500);
        });

        if (typeof showInfo === 'function') showInfo(`已开始下载 ${targets.length} 个文件到设备`);
        this.deselectAll();
    },

    getManualWriteOptions() {
        const renameEl = document.getElementById('manual-write-rename');
        const tagsEl = document.getElementById('manual-write-tags');
        const coverEl = document.getElementById('manual-write-cover');
        const lyricEl = document.getElementById('manual-write-lyric');
        const opts = {
            renameFile: renameEl ? Boolean(renameEl.checked) : true,
            writeTags: tagsEl ? Boolean(tagsEl.checked) : true,
            writeCover: coverEl ? Boolean(coverEl.checked) : true,
            writeLyric: lyricEl ? Boolean(lyricEl.checked) : true,
        };
        try { localStorage.setItem('lx_manual_link_write_options', JSON.stringify(opts)); } catch { /* ignore */ }
        return opts;
    },

    syncManualWriteOptions() {
        let opts = { renameFile: true, writeTags: true, writeCover: true, writeLyric: true };
        try {
            const raw = localStorage.getItem('lx_manual_link_write_options');
            if (raw) {
                const parsed = JSON.parse(raw);
                opts = {
                    renameFile: parsed.renameFile !== false,
                    writeTags: parsed.writeTags !== false,
                    writeCover: parsed.writeCover !== false,
                    writeLyric: parsed.writeLyric !== false,
                };
            }
        } catch { /* ignore */ }
        const map = {
            'manual-write-rename': opts.renameFile,
            'manual-write-tags': opts.writeTags,
            'manual-write-cover': opts.writeCover,
            'manual-write-lyric': opts.writeLyric,
        };
        for (const [id, checked] of Object.entries(map)) {
            const el = document.getElementById(id);
            if (el) {
                el.checked = checked;
                el.onchange = () => this.getManualWriteOptions();
            }
        }
    },

    async openManualIndexModal(indexOrItem) {
        console.log('[ManualIndex] Opening modal for:', indexOrItem);
        let item = (indexOrItem && typeof indexOrItem === 'object') ? indexOrItem : this.displayData[indexOrItem];
        if (!item && window.CustomDirManager && window.CustomDirManager.isActive && typeof indexOrItem === 'number') {
            item = window.CustomDirManager.displayData[indexOrItem];
        }
        if (!item) {
            console.error('[ManualIndex] Item not found:', indexOrItem);
            return;
        }

        this.manualIndexTargetItem = item;
        const modal = document.getElementById('modal-manual-index');
        const content = document.getElementById('modal-manual-index-content');
        const input = document.getElementById('manual-index-search-input');
        const filenameEl = document.getElementById('manual-index-target-filename');
        const durationEl = document.getElementById('manual-index-target-duration');

        if (filenameEl) filenameEl.textContent = item.filename;
        if (durationEl) durationEl.textContent = item.interval || '--:--';

        // 默认搜索词：优先使用已有标签，否则使用文件名
        let defaultSearch = '';
        const isNoTag = (n) => !n || n === '未知歌曲' || n === '未知歌手' || n.toLowerCase() === 'unknown';

        if (!isNoTag(item.name)) defaultSearch += item.name;
        if (!isNoTag(item.singer)) defaultSearch += ' ' + item.singer;

        if (!defaultSearch.trim()) {
            defaultSearch = item.filename.replace(/\.[^/.]+$/, "").replace(/_-_/g, " ").replace(/ - /g, " ");
        }

        if (input) {
            input.value = defaultSearch.trim();
        }

        // 同步手动关联平台下拉框中的已启用扩展源并绑定切换自动搜索
        this.syncManualSourceSelect();
        this.syncManualWriteOptions();
        this.updateManualSortButtons();

        const statusBar = document.getElementById('manual-index-status-bar');
        if (statusBar) statusBar.classList.add('hidden');

        if (modal) {
            console.log('[ManualIndex] Modifying modal styles for visibility');
            // 确保移除所有可能导致残留隐藏的属性
            modal.classList.remove('hidden');
            modal.style.setProperty('display', 'flex', 'important');
            modal.style.setProperty('z-index', '9999', 'important');
            modal.style.setProperty('opacity', '1', 'important');

            // 监听滚动加载更多
            const resContainer = document.getElementById('manual-index-results');
            if (resContainer) {
                // 移除旧监听器防止重复
                resContainer.onscroll = null;
                resContainer.onscroll = () => {
                    if (this.isManualSearching || this._manualHasMore === false) return;
                    if (!this.currentManualResults || this.currentManualResults.length === 0) return;
                    // 仅当内容确实可滚动且接近底部时才触发翻页
                    if (resContainer.scrollHeight <= resContainer.clientHeight + 10) return;
                    if (resContainer.scrollTop + resContainer.clientHeight >= resContainer.scrollHeight - 50) {
                        this.doManualSearch(this.currentManualPage + 1);
                    }
                };
            }

            setTimeout(() => {
                if (content) {
                    content.classList.remove('scale-95', 'opacity-0');
                    content.classList.add('scale-100', 'opacity-100');
                    content.style.opacity = '1';
                    content.style.transform = 'scale(1)';
                }
                if (input) input.focus();
            }, 50);
        } else {
            console.error('[ManualIndex] Modal element not found!');
        }

        if (input && input.value) {
            this.currentManualPage = 1; // 重置页码
            this.doManualSearch(1);
        }
    },

    getManualSourceDisplayName(source) {
        const s = String(source || 'tx').toLowerCase();
        const fallbackMap = {
            tx: '腾讯音乐',
            wy: '网易音乐',
            kg: '酷狗音乐',
            kw: '酷我音乐',
            mg: '咪咕音乐',
            apple: 'Apple Music',
            deezer: 'Deezer',
            ytm: 'YouTube Music',
            qishui: '汽水音乐',
            spotify: 'Spotify'
        };
        const sourceSelect = document.getElementById('manual-index-source-select');
        const matchedOpt = sourceSelect ? Array.from(sourceSelect.options).find(o => o.value === s) : null;
        const baseName = matchedOpt?.textContent?.trim() || fallbackMap[s] || s.toUpperCase();
        if (s === 'apple') {
            const country = String(window.settings?.appleSearchCountry || 'us').toUpperCase();
            return `${baseName} (${country})`;
        }
        return baseName;
    },

    syncManualSourceSelect() {
        const sourceSelect = document.getElementById('manual-index-source-select');
        if (!sourceSelect) return;

        let savedSource = '';
        try { savedSource = localStorage.getItem('lm_manual_index_source') || ''; } catch (_) { }
        const preferredValue = savedSource || sourceSelect.value || 'tx';

        const oldGroup = sourceSelect.querySelector('optgroup[data-extended-sources="1"]');
        if (oldGroup) oldGroup.remove();

        const ext = window.ExtendedSearch;
        const s = window.settings || {};
        if (ext && s.enableExtendedSearch !== false) {
            const enabledMap = (s.extendedSearchSources && typeof s.extendedSearchSources === 'object') ? s.extendedSearchSources : {};
            const catalog = Array.isArray(ext.state?.sources) && ext.state.sources.length ? ext.state.sources : (ext.DEFAULT_CATALOG || []);
            const items = catalog.filter(it => it && it.id !== 'local' && enabledMap[it.id] !== false && it.available !== false);
            if (items.length) {
                const group = document.createElement('optgroup');
                group.label = '扩展搜索源';
                group.dataset.extendedSources = '1';
                for (const it of items) {
                    const opt = document.createElement('option');
                    opt.value = it.id;
                    opt.textContent = it.name || it.id;
                    group.appendChild(opt);
                }
                sourceSelect.appendChild(group);
            }
        }

        const hasPreferred = Array.from(sourceSelect.options).some(o => o.value === preferredValue);
        sourceSelect.value = hasPreferred ? preferredValue : 'tx';
        window.CustomSelectManager?.syncUI?.(sourceSelect);

        sourceSelect.onchange = () => this.onManualSourceChange();
    },

    onManualSourceChange() {
        const sourceSelect = document.getElementById('manual-index-source-select');
        const source = (sourceSelect ? sourceSelect.value : '') || 'tx';
        try { localStorage.setItem('lm_manual_index_source', source); } catch (_) { }

        const input = document.getElementById('manual-index-search-input');
        const keyword = input ? input.value.trim() : '';
        if (this.manualIndexTargetItem && keyword) {
            this.doManualSearch(1);
        }
    },

    getManualSortMode() {
        if (!this._manualSortMode) {
            try {
                const saved = localStorage.getItem('lm_manual_index_sort');
                this._manualSortMode = saved === 'original' ? 'original' : 'duration';
            } catch (_) {
                this._manualSortMode = 'duration';
            }
        }
        return this._manualSortMode;
    },

    setManualSortMode(mode) {
        const nextMode = mode === 'original' ? 'original' : 'duration';
        this._manualSortMode = nextMode;
        try { localStorage.setItem('lm_manual_index_sort', nextMode); } catch (_) { }
        this.updateManualSortButtons();
        if (this.currentManualResults && this.currentManualResults.length > 0) {
            this.renderManualSearchResults(this.currentManualResults);
        }
    },

    updateManualSortButtons() {
        const mode = this.getManualSortMode();
        const durBtn = document.getElementById('manual-sort-duration-btn');
        const origBtn = document.getElementById('manual-sort-original-btn');
        const activeCls = ['bg-emerald-500/15', 'text-emerald-600', 'dark:text-emerald-400', 'border-emerald-500/40'];
        const idleCls = ['t-bg-main', 't-text-muted', 't-border-main', 'hover:t-text-main'];
        const apply = (el, active) => {
            if (!el) return;
            el.classList.remove(...activeCls, ...idleCls);
            el.classList.add(...(active ? activeCls : idleCls));
        };
        apply(durBtn, mode === 'duration');
        apply(origBtn, mode === 'original');
    },

    updateManualStatusBar({ source, total, matchedCount = 0, loading = false } = {}) {
        const bar = document.getElementById('manual-index-status-bar');
        const info = document.getElementById('manual-index-status-info');
        if (!bar || !info) return;

        bar.classList.remove('hidden');
        this.updateManualSortButtons();

        const sourceLabel = this.escapeHtml(this.getManualSourceDisplayName(source));
        if (loading) {
            info.innerHTML = `
                <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 font-semibold shrink-0">${sourceLabel}</span>
                <span class="inline-flex items-center gap-1.5 truncate"><i class="fas fa-circle-notch fa-spin text-emerald-500 text-[10px]"></i>正在搜索...</span>
            `;
            return;
        }

        const countText = total > 0 ? `已加载 ${total} 条结果` : '暂无结果';
        const matchPart = matchedCount > 0
            ? `<span class="text-emerald-600 dark:text-emerald-400 font-semibold shrink-0">· ${matchedCount} 条时长匹配</span>`
            : '';
        info.innerHTML = `
            <span class="inline-flex items-center px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 font-semibold shrink-0">${sourceLabel}</span>
            <span class="truncate">${countText}</span>
            ${matchPart}
        `;
    },

    resetManualIdentifyButton() {
        const btn = document.getElementById('btn-manual-identify');
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<i class="fas fa-fingerprint text-xs"></i><span class="hidden sm:inline">指纹</span>';
            btn.classList.remove('opacity-50', 'cursor-not-allowed');
        }
    },

    closeManualIndexModal() {
        const modal = document.getElementById('modal-manual-index');
        const content = document.getElementById('modal-manual-index-content');
        if (this._manualSearchAbortController) {
            try { this._manualSearchAbortController.abort(); } catch (_) { }
            this._manualSearchAbortController = null;
        }
        this._manualSearchSeq = (this._manualSearchSeq || 0) + 1;
        this.isManualSearching = false;

        if (content) {
            content.classList.add('scale-95', 'opacity-0');
            content.classList.remove('scale-100', 'opacity-100');
        }
        setTimeout(() => {
            if (modal) {
                modal.classList.add('hidden');
                modal.style.display = 'none';
            }
            const statusBar = document.getElementById('manual-index-status-bar');
            if (statusBar) statusBar.classList.add('hidden');

            const resultsContainer = document.getElementById('manual-index-results');
            if (resultsContainer) {
                resultsContainer.innerHTML = `
                    <div class="flex flex-col items-center justify-center h-full opacity-40 py-10">
                        <i class="fas fa-magnifying-glass text-4xl mb-3"></i>
                        <p class="text-xs font-semibold tracking-wider">搜索在线歌曲以建立关联</p>
                    </div>`;
            }
            this.manualIndexTargetItem = null;
            this.currentManualResults = [];
            this._manualHasMore = true;

            this.resetManualIdentifyButton();
        }, 300);
    },

    async identifyTargetSong() {
        const item = this.manualIndexTargetItem;
        if (!item) return;

        const btn = document.getElementById('btn-manual-identify');
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-circle-notch fa-spin text-xs"></i><span class="hidden sm:inline">识别中</span>';
            btn.classList.add('opacity-50', 'cursor-not-allowed');
        }

        try {
            const username = this.getCurrentUsername();
            const authToken = (window.getUserAuthHeaders ? window.getUserAuthHeaders()['x-user-token'] : null) || localStorage.getItem('lx_user_token') || '';

            const identifyUrl = typeof this.localMusicBrowseUrl === 'function'
                ? this.localMusicBrowseUrl('/api/music/identify')
                : '/api/music/identify';
            const resp = await fetch(identifyUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-user-name': username,
                    'x-user-token': authToken
                },
                body: JSON.stringify({ filename: item.filename, folder: item.folder })
            });

            const result = await resp.json();
            if (result.success && result.results && result.results.length > 0) {
                const bestMatch = result.results[0];
                const searchInput = document.getElementById('manual-index-search-input');
                if (searchInput) {
                    searchInput.value = `${bestMatch.singer} - ${bestMatch.name}`;
                    // Trigger search
                    this.doManualSearch(1);
                }
                const scorePct = Math.round(bestMatch.score * 100);
                if (typeof showInfo === 'function') showInfo(`特征识别成功: ${bestMatch.singer} - ${bestMatch.name} (置信度: ${scorePct}%)`);
            } else {
                if (typeof showInfo === 'function') showInfo('无法识别该歌曲特征');
            }
        } catch (e) {
            console.error('[Identify] Failed:', e);
            if (typeof showInfo === 'function') showInfo('识别失败: ' + e.message);
        } finally {
            this.resetManualIdentifyButton();
        }
    },

    async doManualSearch(page = 1) {
        if (page > 1 && (this.isManualSearching || this._manualHasMore === false)) return;

        const input = document.getElementById('manual-index-search-input');
        const keyword = input ? input.value.trim() : '';
        const sourceEl = document.getElementById('manual-index-source-select');
        const source = (sourceEl ? sourceEl.value : '') || 'tx';
        const container = document.getElementById('manual-index-results');
        const btn = document.getElementById('btn-do-manual-search');

        if (!keyword) return;

        // 发起新搜索（第 1 页）时主动中止上一条未完成的请求，避免切源/改关键词被卡住或串台
        if (page === 1 && this._manualSearchAbortController) {
            try { this._manualSearchAbortController.abort(); } catch (_) { }
        }
        const controller = new AbortController();
        this._manualSearchAbortController = controller;
        const reqSeq = (this._manualSearchSeq || 0) + 1;
        this._manualSearchSeq = reqSeq;

        this.currentManualPage = page;
        this.currentManualSource = source;
        this.isManualSearching = true;
        if (page === 1) {
            this._manualHasMore = true;
        }

        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i>';
        }

        const sourceDisplayName = this.getManualSourceDisplayName(source);
        console.log('[ManualIndex] Searching for:', keyword, 'on source:', source, 'page:', page);

        if (page === 1) {
            this.currentManualResults = [];
            this.updateManualStatusBar({ source, total: 0, loading: true });
            if (container) {
                container.scrollTop = 0;
                container.innerHTML = `
                    <div class="flex flex-col items-center justify-center h-full py-16 animate-fade-in">
                        <div class="music-visualizer-loader mb-10">
                            <div></div><div></div><div></div><div></div><div></div><div></div><div></div><div></div><div></div>
                        </div>
                        <div class="text-center">
                            <p class="text-base t-text-main font-bold tracking-wide mb-1.5">正在搜索 ${this.escapeHtml(sourceDisplayName)}</p>
                            <div class="flex items-center justify-center gap-2 text-emerald-500 font-medium text-xs">
                                <span class="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-ping"></span>
                                <span>关键词「${this.escapeHtml(keyword)}」</span>
                            </div>
                        </div>
                    </div>`;
            }
        } else if (container) {
            const oldLoader = document.getElementById('manual-index-load-more');
            if (oldLoader) oldLoader.remove();
            container.insertAdjacentHTML('beforeend', `
                <div id="manual-index-load-more" class="flex items-center justify-center gap-2 py-3 text-xs t-text-muted">
                    <i class="fas fa-circle-notch fa-spin text-emerald-500"></i>
                    <span>正在加载第 ${page} 页...</span>
                </div>
            `);
        }

        try {
            const extraParams = window.ExtendedSearch?.buildExtraQueryParams?.(source)
                || (source === 'apple' ? `&appleCountry=${encodeURIComponent(window.settings?.appleSearchCountry || 'us')}` : '');
            const url = `/api/music/search?name=${encodeURIComponent(keyword)}&source=${encodeURIComponent(source)}&page=${page}&limit=20${extraParams}`;
            const res = await fetchLocalMusic(url, {
                signal: controller.signal,
                headers: window.getUserAuthHeaders ? window.getUserAuthHeaders() : {}
            });

            if (reqSeq !== this._manualSearchSeq || !this.manualIndexTargetItem) return;
            if (!res.ok) throw new Error(`Status: ${res.status}`);
            const result = await res.json();
            if (reqSeq !== this._manualSearchSeq || !this.manualIndexTargetItem) return;

            let newList = [];
            if (Array.isArray(result)) newList = result;
            else if (result.success && result.data && result.data.list) newList = result.data.list;
            else if (result.list) newList = result.list;

            newList = (newList || []).map(item => (item && !item.source ? { ...item, source } : item));
            const serverHasMore = typeof result?.hasMore === 'boolean'
                ? result.hasMore
                : (typeof result?.data?.hasMore === 'boolean' ? result.data.hasMore : newList.length >= 20);
            this._manualHasMore = serverHasMore && newList.length > 0;

            if (newList.length > 0) {
                // 如果是第1页则替换，否则追加
                if (page === 1) {
                    this.currentManualResults = newList;
                } else {
                    // 去重合并
                    const existingIds = new Set(this.currentManualResults.map(r => String(r.id || r.songmid || `${r.name}-${r.singer}`)));
                    const filteredNew = newList.filter(n => !existingIds.has(String(n.id || n.songmid || `${n.name}-${n.singer}`)));
                    this.currentManualResults = [...this.currentManualResults, ...filteredNew];
                    if (filteredNew.length === 0) {
                        this._manualHasMore = false;
                    }
                }
                this.renderManualSearchResults(this.currentManualResults);
            } else {
                this._manualHasMore = false;
                if (page === 1 && container) {
                    this.updateManualStatusBar({ source, total: 0, matchedCount: 0 });
                    container.innerHTML = `
                        <div class="flex flex-col items-center justify-center h-full py-16 text-center opacity-70">
                            <i class="fas fa-magnifying-glass text-3xl mb-3 t-text-muted opacity-50"></i>
                            <p class="text-sm font-bold t-text-main">在 ${this.escapeHtml(sourceDisplayName)} 未找到相关结果</p>
                            <p class="text-xs t-text-muted mt-1">试试缩短关键词或切换其他搜索源</p>
                        </div>`;
                } else {
                    const loader = document.getElementById('manual-index-load-more');
                    if (loader) loader.remove();
                    if (this.currentManualResults.length > 0) {
                        this.renderManualSearchResults(this.currentManualResults);
                    }
                }
            }
        } catch (e) {
            if (e?.name === 'AbortError' || reqSeq !== this._manualSearchSeq) return;
            console.error('[ManualIndex] Search failed:', e);
            const loader = document.getElementById('manual-index-load-more');
            if (loader) loader.remove();
            if (page === 1 && container) {
                this.updateManualStatusBar({ source, total: 0, matchedCount: 0 });
                const reason = typeof window.formatErrorReason === 'function'
                    ? window.formatErrorReason(e, '请检查网络连接或尝试切换其他音源')
                    : (e.message || '请检查网络连接或尝试切换其他音源');
                container.innerHTML = typeof window.renderErrorState === 'function'
                    ? window.renderErrorState({
                        title: `${sourceDisplayName} 搜索失败`,
                        subtitle: reason,
                        retryOnClick: 'window.LocalMusicManager?.doManualSearch?.(1)',
                        wrapperClass: 'py-12 px-4'
                    })
                    : `<div class="text-center py-20 text-red-500 font-bold">搜索失败: ${this.escapeHtml(reason)}</div>`;
            } else if (typeof showError === 'function') {
                showError(`加载第 ${page} 页失败: ${e.message || '网络异常'}`);
            }
        } finally {
            if (reqSeq === this._manualSearchSeq) {
                this.isManualSearching = false;
                if (btn) {
                    btn.disabled = false;
                    btn.innerHTML = '搜索';
                }
            }
        }
    },

    renderManualSearchResults(results) {
        const container = document.getElementById('manual-index-results');
        if (!container || !this.manualIndexTargetItem) return;

        const targetInterval = this.manualIndexTargetItem.interval;
        const targetSecs = this.parseInterval(targetInterval);
        const sortMode = this.getManualSortMode();

        let matchedCount = 0;
        const indexedResults = results.map((item, originalIdx) => {
            const itemSecs = this.parseInterval(item.interval);
            const isMatch = targetSecs > 0 && itemSecs > 0 && Math.abs(itemSecs - targetSecs) <= 3;
            if (isMatch) matchedCount++;
            return { item, originalIdx, isMatch };
        });

        // 排序逻辑：根据用户选择的模式决定是否将时长匹配项置顶
        const displayResults = sortMode === 'duration'
            ? [...indexedResults].sort((a, b) => {
                if (a.isMatch && !b.isMatch) return -1;
                if (!a.isMatch && b.isMatch) return 1;
                return a.originalIdx - b.originalIdx;
            })
            : indexedResults;

        const activeSource = this.currentManualSource || results[0]?.source || 'tx';
        this.updateManualStatusBar({
            source: activeSource,
            total: results.length,
            matchedCount
        });

        let html = '';
        displayResults.forEach(({ item, originalIdx, isMatch }) => {
            const safeName = this.escapeHtml(item.name || '未知歌曲');
            const safeSinger = this.escapeHtml(item.singer || '未知歌手');
            const safeAlbum = this.escapeHtml(item.albumName || '未知专辑');
            const safeSource = this.escapeHtml(String(item.source || activeSource).toUpperCase());
            const safeInterval = this.escapeHtml(item.interval || '--:--');

            html += `
                <div class="flex items-center p-3 md:p-3.5 t-bg-main border ${isMatch ? 'border-emerald-500/35' : 't-border-main'} rounded-2xl hover:border-emerald-400 group transition-all shadow-sm">
                    <div class="w-12 h-12 rounded-xl overflow-hidden mr-3.5 flex-shrink-0 bg-gray-100 dark:bg-gray-800 border t-border-main">
                        ${window.CoverPlaceholder?.renderImg
                            ? window.CoverPlaceholder.renderImg({ src: item.img, title: item.name, width: 120, height: 120, compact: true, className: 'w-full h-full object-cover' })
                            : `<img src="${this.escapeAttr(item.img || '/music/assets/logo.svg')}" onerror="this.src='/music/assets/logo.svg'" loading="lazy" class="w-full h-full object-cover">`}
                    </div>
                    <div class="flex-1 min-w-0 mr-3">
                        <div class="flex items-center gap-1.5 min-w-0">
                            <span class="font-bold t-text-main text-sm md:text-base truncate group-hover:text-emerald-500 transition-colors">${safeName}</span>
                            ${isMatch ? '<span class="px-1.5 py-0.5 text-[10px] font-semibold rounded-md bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 shrink-0 leading-none">时长匹配</span>' : ''}
                        </div>
                        <div class="text-[11px] t-text-muted truncate mt-0.5 font-medium">${safeSinger} · ${safeAlbum}</div>
                    </div>
                    <div class="text-right mr-4 flex-shrink-0">
                        <div class="text-[10px] uppercase font-black t-text-muted opacity-50 tracking-wider mb-0.5">${safeSource}</div>
                        <div class="text-[11px] font-mono font-bold ${isMatch ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded-lg' : 't-text-main'}">${safeInterval}</div>
                    </div>
                    <div class="flex items-center gap-2 flex-shrink-0">
                        <button onclick="window.LocalMusicManager.addManualResultToPlaylist(${originalIdx})"
                            class="w-9 h-9 flex items-center justify-center rounded-xl bg-emerald-50 dark:bg-emerald-500/15 text-emerald-500 hover:bg-emerald-100 dark:hover:bg-emerald-500/25 border border-emerald-100 dark:border-emerald-500/30 transition-all active:scale-95" title="添加到歌单">
                            <i class="fas fa-plus text-xs"></i>
                        </button>
                        <button onclick="window.LocalMusicManager.linkItem(${originalIdx})"
                            class="px-5 py-2 ${isMatch ? 'bg-emerald-500 hover:bg-emerald-600 text-white shadow-emerald-500/20' : 't-bg-track hover:t-bg-item-hover t-text-main border t-border-main'} font-bold text-xs rounded-xl shadow-sm transition-all active:scale-95">
                            关联
                        </button>
                    </div>
                </div>
            `;
        });

        if (results.length > 0 && this._manualHasMore === false) {
            html += `<div class="text-center py-2.5 text-[11px] t-text-muted opacity-60">已加载全部 ${results.length} 条结果</div>`;
        }

        container.innerHTML = html || `<div class="text-center py-20 opacity-50 font-bold">未找到搜索结果</div>`;
    },

    addManualResultToPlaylist(index) {
        const song = this.currentManualResults?.[index];
        if (song && typeof window.openPlaylistAddModalForSongObject === 'function') {
            window.openPlaylistAddModalForSongObject(song);
        }
    },

    async linkItem(idx) {
        if (!this.manualIndexTargetItem || !this.currentManualResults || !this.currentManualResults[idx]) return;

        const onlineItem = this.currentManualResults[idx];
        const targetSecs = this.parseInterval(this.manualIndexTargetItem.interval);
        const itemSecs = this.parseInterval(onlineItem.interval);
        const isMatch = targetSecs > 0 && Math.abs(itemSecs - targetSecs) <= 3;

        if (!isMatch && targetSecs > 0) {
            if (typeof showSelect === 'function') {
                if (!(await showSelect('时长不匹配', `选中的歌曲时长 (${onlineItem.interval}) 与本地文件 (${this.manualIndexTargetItem.interval}) 相差较大，确定要强制关联吗?`))) return;
            } else {
                if (!confirm('时长不匹配，确定要关联吗?')) return;
            }
        }

        try {
            if (typeof showInfo === 'function') showInfo('正在关联并同步元数据...');
            const isCustom = this.manualIndexTargetItem?.folder === 'custom' || (window.CustomDirManager && window.CustomDirManager.isActive);
            const linkApi = isCustom ? '/api/music/custom/link' : '/api/music/cache/link';

            const res = await fetchLocalMusic(linkApi, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(window.getUserAuthHeaders ? window.getUserAuthHeaders() : {})
                },
                body: JSON.stringify({
                    filename: this.manualIndexTargetItem.filename,
                    folder: this.manualIndexTargetItem.folder,
                    songInfo: onlineItem,
                    writeOptions: this.getManualWriteOptions()
                })
            });

            const result = await res.json();
            if (result.success) {
                window.dispatchEvent(new Event('ratingidentitychange'));
                if (typeof showInfo === 'function') showInfo('关联成功！文件名及标签已更新');
                this.closeManualIndexModal();
                if (isCustom && window.CustomDirManager) {
                    await window.CustomDirManager.reloadItems([result.data.filename]);
                } else {
                    this.refresh();
                }
            } else {
                throw new Error(result.message || 'Server error');
            }
        } catch (e) {
            if (typeof showError === 'function') showError('关联操作失败: ' + e.message);
        }
    },

    async autoLinkAll() {
        await window.AutoLinkPanel.open();
    },

    async findBestMatch(localItem) {
        const sources = ['tx', 'wy', 'kg', 'kw', 'mg'];
        const targetSecs = this.parseInterval(localItem.interval);
        if (targetSecs <= 0) return null;

        // 1. 优先：使用 AcoustID 指纹识别
        console.log('[AutoLink] Using AcoustID first for:', localItem.filename);
        try {
            const username = this.getCurrentUsername();
            const authToken = (window.getUserAuthHeaders ? window.getUserAuthHeaders()['x-user-token'] : null) || localStorage.getItem('lx_user_token') || '';

            const identifyUrl = typeof this.localMusicBrowseUrl === 'function'
                ? this.localMusicBrowseUrl('/api/music/identify')
                : '/api/music/identify';
            const resp = await fetch(identifyUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-user-name': username,
                    'x-user-token': authToken
                },
                body: JSON.stringify({ filename: localItem.filename, folder: localItem.folder })
            });

            const result = await resp.json();
            if (result.success && result.results && result.results.length > 0) {
                const bestIdentify = result.results[0];
                const scorePct = Math.round(bestIdentify.score * 100);
                if (typeof showInfo === 'function') showInfo(`[指纹识别] ${bestIdentify.singer} - ${bestIdentify.name} (${scorePct}%)`);

                // 使用识别出的信息再次在各源中搜索以获取规范的 songInfo
                const identifyKeyword = `${bestIdentify.singer} ${bestIdentify.name}`;
                for (const source of sources) {
                    const results = await this.searchSingleSource(identifyKeyword, source);
                    const match = results.find(r => {
                        const rSecs = this.parseInterval(r.interval);
                        return Math.abs(rSecs - targetSecs) <= 3;
                    });
                    if (match) return match;
                }
            }
        } catch (e) {
            console.error('[AutoLink] AcoustID indentify failed:', e);
        }

        // 2. 兜底：关键词搜索
        // Try to get clean keywords
        let keyword = localItem.name;
        const isNoTag = (n) => !n || n === '未知歌曲' || n === '未知歌手' || n.toLowerCase() === 'unknown';

        if (isNoTag(keyword)) {
            keyword = localItem.filename.replace(/\.[^/.]+$/, "").replace(/^[0-9\-_\s]+/, "");
        } else if (localItem.singer && !isNoTag(localItem.singer)) {
            keyword = `${localItem.name} ${localItem.singer}`;
        }

        console.log('[AutoLink] Falling back to keyword search:', keyword);
        for (const source of sources) {
            try {
                const results = await this.searchSingleSource(keyword, source);
                if (results && results.length > 0) {
                    // Look for precise duration match
                    const match = results.find(r => {
                        const rSecs = this.parseInterval(r.interval);
                        return Math.abs(rSecs - targetSecs) <= 2;
                    });
                    if (match) return match;
                }
            } catch (e) {
                console.warn(`Search failed for ${source}:`, e);
            }
        }

        return null;
    },

    async searchSingleSource(text, source) {
        try {
            const extra = source === 'apple'
                ? `&appleCountry=${encodeURIComponent(window.settings?.appleSearchCountry || 'us')}`
                : '';
            const res = await fetch(`/api/music/search?name=${encodeURIComponent(text)}&source=${source}&page=1&limit=10${extra}`, {
                headers: window.getUserAuthHeaders ? window.getUserAuthHeaders() : {}
            });
            const result = await res.json();

            // Normalize result format (supporting array or object)
            if (Array.isArray(result)) return result;
            if (result.list && Array.isArray(result.list)) return result.list;
            if (result.data && result.data.list) return result.data.list;
            return [];
        } catch (e) {
            return [];
        }
    },

    parseInterval(str) {
        if (!str) return 0;
        if (typeof str === 'number') return str;
        const pts = str.split(':');
        if (pts.length === 2) return parseInt(pts[0]) * 60 + parseInt(pts[1]);
        if (pts.length === 3) return parseInt(pts[0]) * 3600 + parseInt(pts[1]) * 60 + parseInt(pts[2]);
        return parseInt(str) || 0;
    },

    ensureDownloadFolderFilter(noticeText = '已自动切换位置为「下载」目录', applyNow = false) {
        if (this.filterFolder === 'music') return false;
        this.filterFolder = 'music';
        const folderEl = document.getElementById('lm-folder-select');
        if (folderEl) {
            folderEl.value = 'music';
            this._syncSelectActive('lm-folder-select');
            if (window.CustomSelectManager && typeof window.CustomSelectManager.syncUI === 'function') {
                window.CustomSelectManager.syncUI(folderEl);
            }
        }
        if (applyNow) {
            this.applyFilters();
            if (typeof window.updateSyncDownloadBtnVisibility === 'function') {
                window.updateSyncDownloadBtnVisibility();
            }
        }
        if (noticeText && typeof showInfo === 'function') {
            showInfo(noticeText);
        }
        return true;
    },

    async openSubPathModal(mode = 'filter') {
        if (this.filterFolder !== 'music') {
            this.ensureDownloadFolderFilter('已自动切换位置为「下载」目录', true);
        }
        this.subPathModalMode = mode;
        const modal = document.getElementById('subpath-select-modal');
        const content = document.getElementById('subpath-select-modal-content');
        if (!modal || !content) return;

        // 拷贝当前已生效的目录筛选状态到 pending 待确认态
        this.pendingSubPaths = new Set(this.selectedSubPaths || []);
        this.pendingSubPathAll = this.pendingSubPaths.size === 0;

        // 按模式更新标题、副标题与底部/工具栏可见性
        const isCategorize = mode === 'categorize';
        const title = document.getElementById('subpath-modal-title') || modal.querySelector('h3');
        const subtitle = document.getElementById('subpath-modal-subtitle');
        const multiBtn = document.getElementById('lm-subpath-multi-switch');
        const resetAllBtn = document.getElementById('lm-subpath-reset-all-btn');
        const confirmBtn = document.getElementById('lm-subpath-confirm-btn');
        const badgeEl = document.getElementById('lm-subpath-selected-badge');
        if (title) title.innerText = isCategorize ? '移动到分类目录' : '选择筛选目录';
        if (subtitle) {
            subtitle.innerText = isCategorize
                ? '点击目标目录即可将已选歌曲移动至该分类'
                : '选择父级自动包含所有子层级，支持搜索、多选与目录管理';
        }
        if (multiBtn) {
            multiBtn.classList.toggle('hidden', isCategorize);
            multiBtn.classList.toggle('on', !!this.subPathMultiMode);
        }
        if (resetAllBtn) resetAllBtn.classList.toggle('hidden', isCategorize);
        if (confirmBtn) confirmBtn.classList.toggle('hidden', isCategorize);
        if (badgeEl) badgeEl.classList.toggle('hidden', isCategorize);

        modal.classList.remove('hidden');
        modal.classList.add('flex');
        setTimeout(() => {
            content.classList.remove('scale-95', 'opacity-0');
            content.classList.add('scale-100', 'opacity-100');
        }, 10);

        const searchInput = document.getElementById('subpath-search-input');
        const searchClearBtn = document.getElementById('subpath-search-clear-btn');
        if (searchInput) searchInput.value = '';
        if (searchClearBtn) searchClearBtn.classList.add('hidden');
        this.subPathSearchQuery = '';

        try {
            const res = await fetchLocalMusic(`/api/music/cache/subdirs?folder=music`, {
                headers: window.getUserAuthHeaders ? window.getUserAuthHeaders() : {}
            });
            const { data } = await res.json();
            this.subPathRawDirs = Array.isArray(data) ? data : [];
            this.renderSubPathList(this.subPathRawDirs);
        } catch (e) {
            console.error('Failed to fetch subdirs:', e);
            if (typeof showError === 'function') showError('获取子目录失败');
        }
    },

    closeSubPathModal() {
        const modal = document.getElementById('subpath-select-modal');
        const content = document.getElementById('subpath-select-modal-content');
        if (!modal || !content) return;

        content.classList.remove('scale-100', 'opacity-100');
        content.classList.add('scale-95', 'opacity-0');
        setTimeout(() => {
            modal.classList.add('hidden');
            modal.classList.remove('flex');
        }, 250);
    },

    filterSubPathTree(query) {
        this.subPathSearchQuery = String(query || '').trim().toLowerCase();
        const searchClearBtn = document.getElementById('subpath-search-clear-btn');
        if (searchClearBtn) searchClearBtn.classList.toggle('hidden', !this.subPathSearchQuery);
        this.renderSubPathList(this.subPathRawDirs || []);
    },

    clearSubPathSearch() {
        const searchInput = document.getElementById('subpath-search-input');
        if (searchInput) {
            searchInput.value = '';
            searchInput.focus();
        }
        this.filterSubPathTree('');
    },

    toggleSubPathMultiMode(on) {
        this.subPathMultiMode = on === undefined ? !this.subPathMultiMode : !!on;
        const multiBtn = document.getElementById('lm-subpath-multi-switch');
        if (multiBtn) multiBtn.classList.toggle('on', this.subPathMultiMode);
        this.updateSubPathModalConfirmState();
    },

    expandAllSubPaths(open) {
        if (!open) {
            this.subPathExpandedDirs.clear();
        } else {
            const { allExpandablePaths } = this.buildSubPathTree(this.subPathRawDirs || []);
            allExpandablePaths.forEach(p => this.subPathExpandedDirs.add(p));
        }
        this.renderSubPathList(this.subPathRawDirs || []);
    },

    resetSubPathPendingToAll() {
        this.pendingSubPathAll = true;
        this.pendingSubPaths.clear();
        this.renderSubPathList(this.subPathRawDirs || []);
    },

    _pickSubPath(all, paths, path, multi) {
        const next = new Set(paths);
        if (path === '') return { all: true, paths: new Set() };
        if (multi) {
            if (next.has(path)) {
                next.delete(path);
            } else {
                if (path !== '__ROOT__') {
                    for (const p of next) {
                        if (p && p !== '__ROOT__' && path.startsWith(p + '/')) {
                            return { all, paths: next };
                        }
                    }
                    for (const p of Array.from(next)) {
                        if (p && p !== '__ROOT__' && p.startsWith(path + '/')) {
                            next.delete(p);
                        }
                    }
                }
                next.add(path);
            }
            return { all: next.size === 0, paths: next };
        }
        if (!all && next.size === 1 && next.has(path)) return { all: true, paths: new Set() };
        return { all: false, paths: new Set([path]) };
    },

    bindSubPathListDelegation(list) {
        if (!list || list.dataset.subpathDelegated === '1') return;
        list.dataset.subpathDelegated = '1';
        list.addEventListener('click', (e) => {
            const caret = e.target.closest('[data-subpath-caret]');
            if (caret && list.contains(caret)) {
                e.stopPropagation();
                const p = caret.getAttribute('data-subpath-caret') || '';
                if (this.subPathExpandedDirs.has(p)) this.subPathExpandedDirs.delete(p);
                else this.subPathExpandedDirs.add(p);
                this.renderSubPathList(this.subPathRawDirs || []);
                return;
            }
            const actionBtn = e.target.closest('[data-subpath-action]');
            if (actionBtn && list.contains(actionBtn)) {
                e.stopPropagation();
                const action = actionBtn.getAttribute('data-subpath-action');
                const dir = actionBtn.getAttribute('data-subpath-dir') ?? '';
                if (action === 'rename') {
                    this.renameSubFolder(dir);
                    return;
                }
                if (action === 'delete') {
                    this.deleteSubFolder(dir);
                    return;
                }
            }
            const node = e.target.closest('[data-subpath-node]');
            if (!node || !list.contains(node)) return;
            const dir = node.getAttribute('data-subpath-node') ?? '';
            if (this.subPathModalMode === 'categorize') {
                this.selectSubPath(dir);
                return;
            }
            const multi = e.ctrlKey || e.metaKey || this.subPathMultiMode;
            const picked = this._pickSubPath(this.pendingSubPathAll, this.pendingSubPaths, dir, multi);
            this.pendingSubPathAll = picked.all;
            this.pendingSubPaths = picked.paths;
            this.renderSubPathList(this.subPathRawDirs || []);
        });
    },

    buildSubPathTree(dirs) {
        // 使用 originalData 统计 music/ 下各目录（含所有子目录）的准确曲目数
        const musicItems = (this.originalData || []).filter(item => item.folder === 'music');
        const totalMusicCount = musicItems.length;
        let rootOnlyCount = 0;
        const dirTrackCounts = new Map();

        musicItems.forEach(item => {
            const sp = (item.subPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
            if (!sp) {
                rootOnlyCount++;
                return;
            }
            const parts = sp.split('/').filter(Boolean);
            let acc = '';
            parts.forEach(part => {
                acc = acc ? `${acc}/${part}` : part;
                dirTrackCounts.set(acc, (dirTrackCounts.get(acc) || 0) + 1);
            });
        });

        // 合并后端返回的 dirs 与歌曲实际存在的 subPath，并自动补齐中间父节点
        const rootMap = new Map();
        const ensurePath = (rawDir) => {
            const clean = String(rawDir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
            if (!clean) return;
            const parts = clean.split('/').filter(Boolean);
            let currentMap = rootMap;
            let acc = '';
            parts.forEach(seg => {
                acc = acc ? `${acc}/${seg}` : seg;
                if (!currentMap.has(seg)) {
                    currentMap.set(seg, {
                        name: seg,
                        fullPath: acc,
                        count: dirTrackCounts.get(acc) || 0,
                        children: new Map(),
                    });
                }
                currentMap = currentMap.get(seg).children;
            });
        };

        (dirs || []).forEach(ensurePath);
        dirTrackCounts.forEach((_cnt, pathKey) => ensurePath(pathKey));

        const allExpandablePaths = [];
        const toSortedTree = (nodeMap) => {
            const arr = Array.from(nodeMap.values()).map(node => {
                const children = toSortedTree(node.children);
                if (children.length > 0) allExpandablePaths.push(node.fullPath);
                return {
                    name: node.name,
                    fullPath: node.fullPath,
                    count: node.count,
                    children,
                };
            });
            arr.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
            return arr;
        };

        const treeNodes = toSortedTree(rootMap);
        return { treeNodes, allExpandablePaths, totalMusicCount, rootOnlyCount };
    },

    renderSubPathList(dirs) {
        const list = document.getElementById('subpath-select-list');
        if (!list) return;
        this.bindSubPathListDelegation(list);

        const prevScroll = list.scrollTop;
        const { treeNodes, totalMusicCount, rootOnlyCount } = this.buildSubPathTree(dirs);
        const query = this.subPathSearchQuery || '';
        const isCategorize = this.subPathModalMode === 'categorize';
        const isAll = this.pendingSubPathAll || !this.pendingSubPaths || this.pendingSubPaths.size === 0;

        // 选中节点的祖先自动展开
        if (!isCategorize && !isAll) {
            for (const sel of this.pendingSubPaths) {
                if (!sel || sel === '__ROOT__') continue;
                const parts = sel.split('/');
                for (let i = 1; i < parts.length; i++) {
                    this.subPathExpandedDirs.add(parts.slice(0, i).join('/'));
                }
            }
        }

        // 搜索时按分支裁剪树并自动展开匹配祖先
        const filterTree = (nodes) => {
            if (!query) return nodes;
            const res = [];
            for (const n of nodes) {
                const selfMatch = n.name.toLowerCase().includes(query) || n.fullPath.toLowerCase().includes(query);
                const matchedChildren = filterTree(n.children);
                if (selfMatch || matchedChildren.length > 0) {
                    res.push({
                        ...n,
                        children: selfMatch ? n.children : matchedChildren,
                        _forceOpen: matchedChildren.length > 0,
                    });
                }
            }
            return res;
        };
        const visibleTree = filterTree(treeNodes);

        const isIncluded = (path) => {
            if (isCategorize || isAll) return false;
            for (const p of this.pendingSubPaths) {
                if (p && p !== '__ROOT__' && path.startsWith(p + '/')) return true;
            }
            return false;
        };

        const renderNode = (n) => {
            const hasChild = n.children && n.children.length > 0;
            const open = !!n._forceOpen || this.subPathExpandedDirs.has(n.fullPath);
            const selected = !isCategorize && !isAll && this.pendingSubPaths.has(n.fullPath);
            const included = isIncluded(n.fullPath);
            const cls = `cd-node${selected ? ' selected' : ''}${included ? ' included' : ''}`;
            const sp = this.escapeAttr(n.fullPath);
            let html = `<div class="${cls}" data-subpath-node="${sp}" title="${sp}">
                <span class="cd-node-caret ${hasChild ? 'has-child' : ''} ${hasChild && open ? 'open' : ''}" ${hasChild ? `data-subpath-caret="${sp}" title="${open ? '折叠' : '展开'}"` : ''}>${hasChild ? `<i class="far ${open ? 'fa-square-minus' : 'fa-square-plus'}"></i>` : ''}</span>
                <i class="fas ${open && hasChild ? 'fa-folder-open' : 'fa-folder'} cd-node-icon"></i>
                <span class="cd-node-name">${this.escapeHtml(n.name)}</span>
                ${included ? '<span class="cd-node-inc">已包含</span>' : ''}
                <span class="lm-node-actions">
                    <button type="button" class="lm-node-act-btn" data-subpath-action="rename" data-subpath-dir="${sp}" title="重命名目录"><i class="fas fa-pencil-alt"></i></button>
                    <button type="button" class="lm-node-act-btn danger" data-subpath-action="delete" data-subpath-dir="${sp}" title="删除目录"><i class="fas fa-trash-alt"></i></button>
                </span>
                <span class="cd-node-count" title="含子目录共 ${n.count} 首">${n.count}</span>
            </div>`;
            if (hasChild && open) {
                html += `<div class="cd-node-children">${n.children.map(renderNode).join('')}</div>`;
            }
            return html;
        };

        let html = '';
        if (!query) {
            if (isCategorize) {
                html += `<div class="cd-node" data-subpath-node="" title="移动到下载根目录 (/)" style="margin-bottom:4px">
                    <span class="cd-node-caret"></span>
                    <i class="fas fa-home cd-node-icon" style="color:var(--c-500)"></i>
                    <span class="cd-node-name">移动到根目录 (/)</span>
                    <span class="cd-node-count">${rootOnlyCount}</span>
                </div>`;
            } else {
                html += `<div class="cd-node${isAll ? ' selected' : ''}" data-subpath-node="" style="margin-bottom:4px">
                    <span class="cd-node-caret"></span>
                    <i class="fas fa-layer-group cd-node-icon" style="color:var(--c-500)"></i>
                    <span class="cd-node-name">全部歌曲</span>
                    <span class="cd-node-count">${totalMusicCount}</span>
                </div>`;
                html += `<div class="cd-node${!isAll && this.pendingSubPaths.has('__ROOT__') ? ' selected' : ''}" data-subpath-node="__ROOT__" title="仅显示下载根目录直属歌曲">
                    <span class="cd-node-caret"></span>
                    <i class="fas fa-folder cd-node-icon"></i>
                    <span class="cd-node-name">根目录</span>
                    <span class="cd-node-count">${rootOnlyCount}</span>
                </div>`;
            }
        }

        if (!visibleTree.length) {
            html += `<div style="padding:1.25rem .5rem;text-align:center;font-size:11px;color:var(--text-muted)">
                <i class="fas fa-folder-open" style="font-size:20px;opacity:.4;display:block;margin-bottom:6px"></i>
                ${query ? `未找到包含「${this.escapeHtml(query)}」的目录` : '暂无子目录，可在下方新建或配置下载目录模板'}
            </div>`;
        } else {
            html += visibleTree.map(renderNode).join('');
        }

        list.innerHTML = html;
        list.scrollTop = prevScroll;
        this.updateSubPathModalConfirmState();
    },

    updateSubPathModalConfirmState() {
        const isCategorize = this.subPathModalMode === 'categorize';
        const confirmBtn = document.getElementById('lm-subpath-confirm-btn');
        const badgeEl = document.getElementById('lm-subpath-selected-badge');
        const hintTextEl = document.getElementById('lm-subpath-tree-hint-text');

        if (isCategorize) {
            if (hintTextEl) hintTextEl.textContent = '点击任意目录即可将选中的歌曲移动至该分类。';
            return;
        }

        const count = this.pendingSubPaths ? this.pendingSubPaths.size : 0;
        const isAll = this.pendingSubPathAll || count === 0;
        if (confirmBtn) confirmBtn.disabled = false;

        if (badgeEl) {
            if (isAll) {
                badgeEl.textContent = '全部';
                badgeEl.className = 'cd-side-badge';
            } else if (count === 1) {
                const only = Array.from(this.pendingSubPaths)[0];
                badgeEl.textContent = only === '__ROOT__' ? '根目录' : this.formatSubPathDisplay(only);
                badgeEl.className = 'cd-side-badge on';
            } else {
                badgeEl.textContent = `已选 ${count} 个目录`;
                badgeEl.className = 'cd-side-badge on';
            }
        }

        if (hintTextEl) {
            if (isAll) {
                hintTextEl.textContent = '当前为全部歌曲。点击目录筛选；开启“多选”或按住 Ctrl 可多选。';
            } else {
                hintTextEl.textContent = `已选 ${count} 个目录（父级自动包含子目录），点击“确定”生效筛选。`;
            }
        }
    },

    confirmSubPathSelection() {
        if (this.pendingSubPathAll || !this.pendingSubPaths || this.pendingSubPaths.size === 0) {
            this.selectedSubPaths = new Set();
            this.selectedSubPath = '';
        } else {
            this.selectedSubPaths = new Set(this.pendingSubPaths);
            this.selectedSubPath = this.selectedSubPaths.size === 1 ? Array.from(this.selectedSubPaths)[0] : '';
        }
        this.updateSubPathButtonUI();
        this.closeSubPathModal();
        this.applyFilters();
        if (typeof window.updateSyncDownloadBtnVisibility === 'function') {
            window.updateSyncDownloadBtnVisibility();
        }
    },

    getPlatformBadgeMeta(source) {
        const key = String(source || '').trim().toLowerCase();
        const map = {
            tx: { label: 'QQ', cls: 'lm-platform-tx' },
            wy: { label: '网易', cls: 'lm-platform-wy' },
            kg: { label: '酷狗', cls: 'lm-platform-kg' },
            kw: { label: '酷我', cls: 'lm-platform-kw' },
            mg: { label: '咪咕', cls: 'lm-platform-mg' },
            local: { label: '本地', cls: 'lm-platform-local' },
            unknown: { label: '本地', cls: 'lm-platform-local' },
            '': { label: '本地', cls: 'lm-platform-local' }
        };
        return map[key] || { label: key.toUpperCase(), cls: 'lm-platform-local' };
    },

    formatSubPathDisplay(subPath) {
        const normalized = String(subPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        if (!normalized) return '';
        const parts = normalized.split('/').filter(Boolean);
        if (parts.length <= 2) return parts.join('/');
        return `…/${parts.slice(-2).join('/')}`;
    },

    formatCompactTime(ts) {
        if (!ts) return '';
        const d = new Date(ts);
        if (Number.isNaN(d.getTime())) return '';
        const yy = String(d.getFullYear()).slice(-2);
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const dd = String(d.getDate()).padStart(2, '0');
        const hh = String(d.getHours()).padStart(2, '0');
        const mi = String(d.getMinutes()).padStart(2, '0');
        return `${yy}/${mm}/${dd} ${hh}:${mi}`;
    },

    updateSubPathButtonUI(path) {
        const text = document.getElementById('lm-subpath-text');
        const btn = document.getElementById('lm-subpath-btn');
        const clearBtn = document.getElementById('lm-subpath-clear-btn');
        const paths = path !== undefined
            ? (path ? [path] : [])
            : Array.from(this.selectedSubPaths || []);

        let displayText = '全部';
        let tooltip = '点击筛选子目录';
        if (paths.length === 1) {
            const only = paths[0];
            if (only === '__ROOT__') {
                displayText = '根目录';
                tooltip = '当前筛选：仅根目录';
            } else {
                displayText = this.formatSubPathDisplay(only);
                tooltip = `当前目录筛选：${only}`;
            }
        } else if (paths.length > 1) {
            displayText = `已选 ${paths.length} 个目录`;
            tooltip = `当前已选 ${paths.length} 个目录：\n${paths.map(p => (p === '__ROOT__' ? '根目录' : p)).join('\n')}`;
        }

        if (text) text.innerText = displayText;
        if (btn) btn.title = tooltip;
        if (clearBtn) {
            clearBtn.classList.toggle('hidden', paths.length === 0);
        }
    },

    clearSubPathFilter() {
        this.subPathModalMode = 'filter';
        this.selectSubPath('');
    },

    toggleSubPathFilterFromRow(subPath) {
        const normalized = String(subPath || '').trim();
        if (!normalized) return;
        this.subPathModalMode = 'filter';
        this.ensureDownloadFolderFilter(`已自动切换位置为「下载」目录并筛选：${this.formatSubPathDisplay(normalized)}`, false);
        const isOnlySelected = this.selectedSubPaths.size === 1 && this.selectedSubPaths.has(normalized);
        this.selectSubPath(isOnlySelected ? '' : normalized);
    },

    selectSubPath(path) {
        if (this.subPathModalMode === 'categorize') {
            const target = path === '__ROOT__' ? '' : path;
            this.batchCategorize(target);
            return;
        }
        if (!path) {
            this.selectedSubPaths = new Set();
            this.selectedSubPath = '';
        } else {
            this.selectedSubPaths = new Set([path]);
            this.selectedSubPath = path;
        }
        this.updateSubPathButtonUI();
        this.closeSubPathModal();
        this.applyFilters();
        // 分类文件夹切换后刷新同步下载按钮可见状态
        if (typeof window.updateSyncDownloadBtnVisibility === 'function') {
            window.updateSyncDownloadBtnVisibility();
        }
    },

    async batchCategorize(targetSubPath) {
        const filenames = this.getSelectedFilenames();
        if (filenames.length === 0) return;

        if (typeof showMsg === 'function') showMsg(`正在移动 ${filenames.length} 首歌曲到 ${targetSubPath || '根目录'}...`, 'info');

        try {
            const username = this.getCurrentUsername();
            const res = await fetchLocalMusic(`/api/music/cache/categorize?user=${encodeURIComponent(username)}`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(window.getUserAuthHeaders ? window.getUserAuthHeaders() : {})
                },
                body: JSON.stringify({ filenames, subPath: targetSubPath })
            });
            const data = await res.json();
            if (data.success) {
                if (typeof showMsg === 'function') showMsg(`成功移动 ${data.successCount} 首, 失败 ${data.failCount} 首`, 'success');
                this.closeSubPathModal();
                this.selectedItems.clear();
                this.updateBatchUI();
                // We need to reload data because filenames/paths in memory are now invalid
                await this.fetchData(true);
            } else {
                if (typeof showError === 'function') showError('移动文件失败');
            }
        } catch (e) {
            console.error('Categorize failed:', e);
            if (typeof showError === 'function') showError('网络请求失败');
        }
    },

    openCategorizeModal() {
        this.openSubPathModal('categorize');
    },

    // 同步洗版模态框副标题与底部提示（根据当前 remasterSource 更新文字与 Badge）
    syncRemasterSourceUI() {
        const isCustom = this.remasterSource === 'custom';

        // 顶部 Badge
        const sourceBadgeEl = document.getElementById('lm-remaster-source-badge');
        if (sourceBadgeEl) {
            sourceBadgeEl.textContent = isCustom ? '自定义目录' : '下载目录';
            sourceBadgeEl.className = isCustom
                ? 'px-2 py-0.5 text-[10px] font-semibold rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20'
                : 'px-2 py-0.5 text-[10px] font-semibold rounded-full bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/20';
        }

        // 副标题
        const subtitleEl = document.getElementById('lm-remaster-modal-subtitle');
        if (subtitleEl) {
            subtitleEl.textContent = isCustom
                ? '处理用户自定义音乐目录歌曲（替换同名音频及元数据，已内置音质缩水保护）'
                : '仅处理服务器下载目录，不处理缓存目录';
        }

        // 底部提示
        const hintEl = document.getElementById('lm-remaster-source-hint');
        if (hintEl) {
            const spanEl = hintEl.querySelector('span') || hintEl;
            spanEl.textContent = isCustom ? '仅列出自定义目录中的歌曲' : '仅列出下载目录中的歌曲';
        }
    },

    getModernQualityBadge(quality) {
        const qualityName = window.QualityManager?.getQualityDisplayName(quality) || quality || '未知音质';
        const q = String(quality || '').toLowerCase();
        let badgeClass = 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400 border-gray-200 dark:border-gray-700';
        if (q.includes('320')) {
            badgeClass = 'bg-blue-50 text-blue-600 dark:bg-blue-950/40 dark:text-blue-400 border-blue-200 dark:border-blue-900/50';
        } else if (q === 'flac') {
            badgeClass = 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800/50 font-semibold';
        } else if (q.includes('24bit') || q.includes('hires')) {
            badgeClass = 'bg-amber-50 text-amber-600 dark:bg-amber-950/40 dark:text-amber-400 border-amber-300 dark:border-amber-700/50 font-bold';
        } else if (q.includes('atmos')) {
            badgeClass = 'bg-indigo-50 text-indigo-600 dark:bg-indigo-950/40 dark:text-indigo-400 border-indigo-200 dark:border-indigo-800/50 font-bold';
        } else if (q.includes('master')) {
            badgeClass = 'bg-gradient-to-r from-amber-500/15 via-rose-500/15 to-purple-500/15 text-rose-600 dark:text-rose-400 border-rose-300 dark:border-rose-800/50 font-black';
        }
        return `<span class="px-2 py-0.5 rounded-full text-[10px] border tracking-tight ${badgeClass}">${this.escapeHtml(qualityName)}</span>`;
    },

    syncRemasterVisibility() {
        const isCustomDir = window.CustomDirManager && window.CustomDirManager.isActive;
        const enabled = isCustomDir
            ? (!!window.settings?.enableRemaster && !!window.userAllowOperateCustomDir)
            : !!window.settings?.enableRemaster;
        ['lm-remaster-btn', 'lm-remaster-btn-mobile'].forEach(id => {
            const button = document.getElementById(id);
            if (!button) return;
            button.classList.toggle('hidden', !enabled);
            button.classList.toggle('flex', enabled);
            button.style.display = enabled ? '' : 'none';
        });
        if (!enabled) this.closeRemasterModal();
    },

    bindRemasterSelectionEvents() {
        if (!this.remasterSelectionEventsBound) {
            const container = document.getElementById('lm-remaster-song-list');
            if (container) {
                this.remasterSelectionEventsBound = true;
                container.addEventListener('change', (event) => {
                    const checkbox = event.target.closest('[data-remaster-filename]');
                    if (!checkbox || this.remasterTaskRunning) return;
                    this.toggleRemasterSelection(checkbox.dataset.remasterFilename || '', checkbox.checked);
                });
            }
        }
        if (!this.remasterQualityEventsBound) {
            const qualitySelect = document.getElementById('lm-remaster-quality');
            if (qualitySelect) {
                this.remasterQualityEventsBound = true;
                qualitySelect.addEventListener('change', () => this.saveRemasterTargetQuality(qualitySelect.value));
            }
        }
    },

    getRemasterQualityStorageKey() {
        const username = window.getRemasterStorageUsername?.()
            || (window.currentListData && window.currentListData.username)
            || localStorage.getItem('lx_sync_user')
            || '_open';
        const normalizedUsername = !username || username === 'default' ? '_open' : username;
        return `lx_remaster_target_quality:${encodeURIComponent(normalizedUsername)}`;
    },

    saveRemasterTargetQuality(quality) {
        const qualitySelect = document.getElementById('lm-remaster-quality');
        if (!qualitySelect) return;
        const supported = Array.from(qualitySelect.options).some(option => option.value === quality);
        if (supported) localStorage.setItem(this.getRemasterQualityStorageKey(), quality);
    },

    restoreRemasterTargetQuality() {
        const qualitySelect = document.getElementById('lm-remaster-quality');
        if (!qualitySelect) return;
        const stored = localStorage.getItem(this.getRemasterQualityStorageKey()) || '';
        const supported = Array.from(qualitySelect.options).some(option => option.value === stored);
        qualitySelect.value = supported ? stored : 'flac';
    },

    getRemasterSelectableItems() {
        if (this.remasterSource === 'custom' && window.CustomDirManager && Array.isArray(window.CustomDirManager.originalData)) {
            return window.CustomDirManager.originalData;
        }
        return this.originalData.filter(item => item.folder === 'music');
    },

    getRemasterFilteredItems() {
        const keyword = this.remasterSearchKeyword;
        const items = this.getRemasterSelectableItems();
        if (!keyword) return items;
        const searchMatcher = this.createSearchMatcher(keyword);
        return items.filter(item => searchMatcher(this.getSearchValues(item, true)));
    },

    pruneRemasterSelection() {
        const available = new Set(this.getRemasterSelectableItems().map(item => item.filename));
        for (const filename of this.remasterSelectedItems) {
            if (!available.has(filename)) this.remasterSelectedItems.delete(filename);
        }
    },

    setRemasterSearch(valueOrEl) {
        const el = typeof valueOrEl === 'string' ? null : (valueOrEl || document.getElementById('lm-remaster-search'));
        if (el) {
            this.formatRichInput(el);
            const val = this.getRichInputValue(el);
            this.updateSearchInputErrorState(el, val);
            this.remasterSearchKeyword = val.trim().toLowerCase();
        } else {
            this.remasterSearchKeyword = String(valueOrEl || '').trim().toLowerCase();
        }
        this.remasterSelectionPage = 1;
        this.renderRemasterSelection();
    },

    toggleRemasterSelection(filename, checked) {
        if (!filename || this.remasterTaskRunning) return;
        if (checked) this.remasterSelectedItems.add(filename);
        else this.remasterSelectedItems.delete(filename);
        this.updateRemasterSelectionControls();
    },

    selectAllRemasterResults() {
        if (this.remasterTaskRunning) return;
        this.getRemasterFilteredItems().forEach(item => this.remasterSelectedItems.add(item.filename));
        this.renderRemasterSelection();
    },

    clearRemasterSelection() {
        if (this.remasterTaskRunning) return;
        this.remasterSelectedItems.clear();
        this.renderRemasterSelection();
    },

    changeRemasterSelectionPage(delta) {
        const filtered = this.getRemasterFilteredItems();
        const totalPages = Math.max(1, Math.ceil(filtered.length / this.remasterSelectionPageSize));
        this.remasterSelectionPage = Math.min(totalPages, Math.max(1, this.remasterSelectionPage + delta));
        this.renderRemasterSelection();
    },

    updateRemasterSelectionControls() {
        const allItems = this.getRemasterSelectableItems();
        const filtered = this.getRemasterFilteredItems();
        const totalPages = Math.max(1, Math.ceil(filtered.length / this.remasterSelectionPageSize));
        const disabled = this.remasterTaskRunning;
        const selectedCount = document.getElementById('lm-remaster-selected-count');
        const availableCount = document.getElementById('lm-remaster-available-count');
        const pageInfo = document.getElementById('lm-remaster-selection-page-info');
        const prevButton = document.getElementById('lm-remaster-selection-prev');
        const nextButton = document.getElementById('lm-remaster-selection-next');
        const searchInput = document.getElementById('lm-remaster-search');
        const selectAllButton = document.getElementById('lm-remaster-select-all');
        const clearButton = document.getElementById('lm-remaster-clear-selection');
        const startButton = document.getElementById('lm-remaster-start');
        if (selectedCount) selectedCount.textContent = String(this.remasterSelectedItems.size);
        if (availableCount) availableCount.textContent = String(allItems.length);
        if (pageInfo) pageInfo.textContent = `${this.remasterSelectionPage} / ${totalPages}`;
        if (prevButton) prevButton.disabled = disabled || this.remasterSelectionPage <= 1;
        if (nextButton) nextButton.disabled = disabled || this.remasterSelectionPage >= totalPages;
        if (searchInput) searchInput.setAttribute('contenteditable', disabled ? 'false' : 'true');
        if (selectAllButton) selectAllButton.disabled = disabled || filtered.length === 0;
        if (clearButton) clearButton.disabled = disabled || this.remasterSelectedItems.size === 0;
        if (startButton) startButton.disabled = disabled || this.remasterSelectedItems.size === 0;
    },

    renderRemasterSelection() {
        const container = document.getElementById('lm-remaster-song-list');
        if (!container) return;
        this.pruneRemasterSelection();
        const filtered = this.getRemasterFilteredItems();
        const totalPages = Math.max(1, Math.ceil(filtered.length / this.remasterSelectionPageSize));
        this.remasterSelectionPage = Math.min(totalPages, Math.max(1, this.remasterSelectionPage));
        const start = (this.remasterSelectionPage - 1) * this.remasterSelectionPageSize;
        const pageItems = filtered.slice(start, start + this.remasterSelectionPageSize);
        const disabled = this.remasterTaskRunning;

        if (!pageItems.length) {
            const emptyText = this.remasterSource === 'custom'
                ? '没有可选择的自定义目录歌曲'
                : '没有可选择的下载歌曲';
            container.innerHTML = `<div class="h-36 flex items-center justify-center text-xs t-text-muted">${emptyText}</div>`;
        } else {
            const isCustomDir = this.remasterSource === 'custom';
            const username = isCustomDir
                ? ((window.getCurrentUser && window.getCurrentUser()) || localStorage.getItem('lx_user_username') || 'default')
                : this.getCurrentUsername();

            container.innerHTML = pageItems.map(item => {
                const selected = this.remasterSelectedItems.has(item.filename);
                const qualityBadge = this.getModernQualityBadge(item.quality);
                const subPathBadge = item.subPath ? `<span class="text-[9px] text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200/60 dark:border-emerald-800/40 rounded px-1.5 py-0.2 mr-1 inline-block font-mono" title="${this.escapeAttr(item.subPath)}">${this.escapeHtml(item.subPath)}</span>` : '';

                const displayedSource = item.downloadSource || item.source;
                const isCustomOrUnknown = !displayedSource || displayedSource === 'unknown' || displayedSource === 'local' || displayedSource === 'custom';
                const safeSource = isCustomOrUnknown ? '' : this.escapeHtml(String(displayedSource).toUpperCase());
                const sourceBadge = safeSource ? `<span class="px-1.5 py-0.2 bg-gray-100 dark:bg-gray-800 border t-border-main rounded text-[9px] font-bold uppercase tracking-tight text-gray-500 dark:text-gray-400 mr-1 inline-block shrink-0 leading-tight" title="平台：${this.escapeAttr(displayedSource)}">${safeSource}</span>` : '';

                let coverHtml = `<div class="w-9 h-9 rounded-lg bg-gray-100 dark:bg-gray-800/80 flex-shrink-0 flex items-center justify-center border t-border-main shadow-xs">
                                    <i class="fas fa-music text-gray-400 text-xs"></i>
                                 </div>`;
                if (item.hasCover || (item.img && typeof item.img === 'string' && /^https?:\/\//i.test(item.img))) {
                    const coverUrl = item.hasCover
                        ? (isCustomDir
                            ? `/api/music/custom/cover?filename=${encodeURIComponent(item.filename)}&user=${encodeURIComponent(username)}&v=${encodeURIComponent([Math.round(item.mtime || 0), item.size || 0].join('-'))}`
                            : localMusicBrowseUrl(`/api/music/cache/cover?filename=${encodeURIComponent(item.filename)}&user=${encodeURIComponent(username)}&v=${encodeURIComponent([item.coverCheckedVersion || 0, Math.round(item.coverCheckedMtime || item.mtime || 0), item.coverCheckedSize || item.size || 0, 1].join('-'))}`))
                        : item.img;
                    const fallbackAttr = item.img && item.img !== coverUrl ? `data-fallback-src="${this.escapeAttr(item.img)}"` : '';
                    const coverTitle = item.title || item.name || item.filename || '本地音乐';
                    const coverPlaceholder = window.CoverPlaceholder?.buildSvg ? window.CoverPlaceholder.buildSvg({ title: coverTitle, width: 100, height: 100, compact: true }) : '/music/assets/logo.svg';
                    coverHtml = `<img data-src="${this.escapeAttr(coverUrl)}" ${fallbackAttr} data-fallback-title="${this.escapeAttr(coverTitle)}" data-fallback-w="100" data-fallback-h="100" data-fallback-compact="1" src="${coverPlaceholder}" loading="lazy" fetchpriority="low" class="lazy-image lm-remaster-cover w-9 h-9 rounded-lg object-cover shadow-xs flex-shrink-0 border t-border-main" onerror="if(this.dataset.fallbackSrc && !this.dataset.fallbackTried){this.dataset.fallbackTried='true';this.src=this.dataset.fallbackSrc;}else if(window.CoverPlaceholder){window.CoverPlaceholder.applyFallback(this);}else{this.src='/music/assets/logo.svg';}">`;
                }

                return `
                    <label class="min-h-13 px-3.5 py-2.5 flex items-center gap-3 transition-colors ${selected ? 'bg-red-500/[0.04] dark:bg-red-500/[0.06]' : ''} ${disabled ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer hover:t-bg-track'}">
                        <input type="checkbox" data-remaster-filename="${this.escapeAttr(item.filename)}" ${selected ? 'checked' : ''} ${disabled ? 'disabled' : ''}
                            class="w-4 h-4 rounded-md border-gray-300 dark:border-gray-700 text-red-600 focus:ring-red-500 shrink-0 cursor-pointer accent-red-600">
                        ${coverHtml}
                        <span class="min-w-0 flex-1">
                            <span class="block text-xs font-bold t-text-main truncate">${this.escapeHtml(item.name || item.filename)}</span>
                            <span class="block text-[11px] t-text-muted truncate mt-0.5 flex items-center flex-wrap gap-y-0.5">${subPathBadge}${sourceBadge}<span>${this.escapeHtml(item.singer || '未知歌手')} · ${this.escapeHtml(item.album || '未知专辑')}</span></span>
                        </span>
                        <div class="shrink-0 flex items-center">${qualityBadge}</div>
                    </label>`;
            }).join('');

            if (typeof window.lazyLoadImages === 'function') {
                window.lazyLoadImages(container);
            }
        }

        this.updateRemasterSelectionControls();
    },

    async remasterRequest(path, options = {}) {
        const response = await fetchLocalMusic(path, {
            ...options,
            headers: {
                ...(options.body ? { 'Content-Type': 'application/json' } : {}),
                ...(window.getUserAuthHeaders ? window.getUserAuthHeaders() : {}),
                ...(options.headers || {})
            }
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.success) throw new Error(result.message || '洗版请求失败');
        return result.data;
    },

    async openRemasterModal() {
        if (!window.settings?.enableRemaster) {
            if (typeof showError === 'function') showError('请先在设置中启用歌曲洗版');
            return;
        }
        // 初始化数据源：默认跟随当前视图模式，但可在模态框内独立切换
        const isCustomDirActive = !!(window.CustomDirManager && window.CustomDirManager.isActive);
        if (isCustomDirActive && !window.userAllowOperateCustomDir) {
            // 自定义目录无权限时，降级到本地模式而非拒绝打开
            this.remasterSource = 'local';
        } else {
            this.remasterSource = isCustomDirActive ? 'custom' : 'local';
        }
        try {
            const modal = document.getElementById('lm-remaster-modal');
            if (!modal) return;

            // 同步当前主列表的勾选项目到洗版选择列表中
            this.remasterSelectedItems.clear();
            if (this.remasterSource === 'custom') {
                if (window.CustomDirManager && window.CustomDirManager.selectedItems && window.CustomDirManager.selectedItems.size > 0) {
                    window.CustomDirManager.selectedItems.forEach(filename => this.remasterSelectedItems.add(filename));
                }
            } else {
                if (this.selectedItems && this.selectedItems.size > 0) {
                    const musicSelected = this.getSelectedEntries().filter(item => item.folder === 'music');
                    musicSelected.forEach(item => this.remasterSelectedItems.add(item.filename));
                }
            }

            modal.classList.remove('hidden');
            modal.classList.add('flex');
            document.body.style.overflow = 'hidden';
            this.bindRemasterSelectionEvents();
            this.restoreRemasterTargetQuality();
            this.remasterSearchKeyword = '';
            this.remasterSelectionPage = 1;
            const searchInput = document.getElementById('lm-remaster-search');
            if (searchInput) this.setRichInputValue(searchInput, '');
            this.syncRemasterSourceUI();
            this.renderRemasterSelection();
            await this.loadRemasterStatus(true);
        } catch (e) {
            if (typeof showError === 'function') showError(e.message || '无法打开洗版功能');
        }
    },

    closeRemasterModal() {
        const modal = document.getElementById('lm-remaster-modal');
        if (modal) {
            modal.classList.add('hidden');
            modal.classList.remove('flex');
        }
        if (this.remasterPollTimer) {
            clearTimeout(this.remasterPollTimer);
            this.remasterPollTimer = null;
        }
        document.body.style.overflow = '';
    },

    async startRemaster() {
        const isCustomDir = this.remasterSource === 'custom';
        const quality = document.getElementById('lm-remaster-quality')?.value || 'flac';
        this.saveRemasterTargetQuality(quality);
        const qualityName = window.QualityManager?.getQualityDisplayName(quality) || quality;
        const filenames = Array.from(this.remasterSelectedItems);
        if (!filenames.length) {
            if (typeof showError === 'function') showError('请至少选择一首需要洗版的歌曲');
            return;
        }
        const locationDesc = isCustomDir ? '自定义音乐目录' : '本地下载目录';
        const confirmed = await showSelect(
            '确认开始洗版',
            `即将把【${locationDesc}】中已选择的 ${filenames.length} 首歌曲洗版为“${qualityName}”。此操作会替换原音频文件，建议先备份。确定继续吗？`,
            { danger: true, confirmText: '开始洗版' }
        );
        if (!confirmed) return;

        try {
            this.remasterResultOffset = 0;
            this.remasterResults = [];
            this.remasterResultFilter = 'all';
            this.remasterTaskId = '';
            this.renderRemasterResults();
            await this.remasterRequest('/api/music/remaster/start', {
                method: 'POST',
                body: JSON.stringify({ targetQuality: quality, filenames, isCustomDir })
            });
            if (typeof showInfo === 'function') showInfo('洗版任务已启动，关闭页面后服务端仍会继续处理');
            await this.loadRemasterStatus(true);
        } catch (e) {
            if (typeof showError === 'function') showError(e.message || '启动洗版失败');
        }
    },

    async cancelRemaster() {
        const confirmed = await showSelect('停止洗版', '确定停止当前洗版任务吗？正在下载的歌曲会取消，已经完成替换的歌曲不会恢复。', {
            danger: true,
            confirmText: '停止任务'
        });
        if (!confirmed) return;
        try {
            await this.remasterRequest('/api/music/remaster/cancel', { method: 'POST' });
            await this.loadRemasterStatus(false);
        } catch (e) {
            if (typeof showError === 'function') showError(e.message || '停止洗版失败');
        }
    },

    async loadRemasterStatus(reset = false) {
        if (reset) {
            this.remasterResultOffset = 0;
            this.remasterResults = [];
            this.remasterTaskId = '';
        }
        if (this.remasterPollTimer) {
            clearTimeout(this.remasterPollTimer);
            this.remasterPollTimer = null;
        }

        const status = await this.remasterRequest(`/api/music/remaster/status?offset=${this.remasterResultOffset}&limit=200`);
        if (status.id && this.remasterTaskId && status.id !== this.remasterTaskId) {
            this.remasterResultOffset = 0;
            this.remasterResults = [];
            this.remasterTaskId = status.id;
            return this.loadRemasterStatus(false);
        }
        if (status.id) this.remasterTaskId = status.id;
        if (status.targetQuality) this.remasterTargetQuality = status.targetQuality;
        if (Array.isArray(status.results) && status.results.length) {
            this.remasterResults.push(...status.results);
        }
        this.remasterResultOffset = Number(status.nextOffset || this.remasterResultOffset);
        this.renderRemasterStatus(status);

        if (this.remasterResultOffset < Number(status.processed || 0)) {
            return this.loadRemasterStatus(false);
        }

        const modalOpen = document.getElementById('lm-remaster-modal')?.classList.contains('flex');
        if (status.status === 'running' && modalOpen) {
            this.remasterPollTimer = setTimeout(() => this.loadRemasterStatus(false).catch(e => {
                if (typeof showError === 'function') showError(e.message || '获取洗版进度失败');
            }), 1000);
        } else if (status.id && status.status !== 'idle' && this.remasterLastTerminalTaskId !== status.id) {
            this.remasterLastTerminalTaskId = status.id;
            if (window.CustomDirManager && window.CustomDirManager.isActive) {
                await window.CustomDirManager.fetchData(true);
            } else {
                await this.fetchData(true);
            }
            if (status.status === 'completed' && typeof showSuccess === 'function') showSuccess('洗版任务已完成');
            if (status.status === 'error' && typeof showError === 'function') showError(status.errorMsg || '洗版任务异常终止');
        }
    },

    renderRemasterStatus(status) {
        const total = Number(status.total || 0);
        const processed = Number(status.processed || 0);
        const percent = total > 0 ? Math.min(100, Math.round(processed / total * 100)) : 0;
        const running = status.status === 'running';
        const statusNames = {
            idle: '尚未开始',
            running: '正在洗版',
            completed: '处理完成',
            cancelled: '任务已停止',
            error: '任务异常'
        };
        const setText = (id, value) => {
            const el = document.getElementById(id);
            if (el) el.textContent = String(value);
        };
        const statusDot = running
            ? '<span class="relative flex h-2 w-2"><span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75"></span><span class="relative inline-flex rounded-full h-2 w-2 bg-red-500"></span></span>'
            : '<span class="w-2 h-2 rounded-full bg-gray-400 dark:bg-gray-600"></span>';
        const statusHtml = `<span class="flex items-center gap-1.5">${statusDot}<span>${statusNames[status.status] || status.status || '未知状态'}</span></span>`;
        const statusEl = document.getElementById('lm-remaster-status');
        if (statusEl) statusEl.innerHTML = statusHtml;

        setText('lm-remaster-progress-text', `${processed} / ${total}`);
        setText('lm-remaster-total', total);
        setText('lm-remaster-replaced', status.replaced || 0);
        setText('lm-remaster-downgraded', status.downgraded || 0);
        setText('lm-remaster-skipped', status.skipped || 0);
        setText('lm-remaster-failed', status.failed || 0);
        const progress = document.getElementById('lm-remaster-progress');
        if (progress) progress.style.width = `${percent}%`;

        const runningChanged = this.remasterTaskRunning !== running;
        this.remasterTaskRunning = running;
        const startButton = document.getElementById('lm-remaster-start');
        const cancelButton = document.getElementById('lm-remaster-cancel');
        const qualitySelect = document.getElementById('lm-remaster-quality');
        if (startButton) startButton.classList.toggle('hidden', running);
        if (cancelButton) {
            cancelButton.classList.toggle('hidden', !running);
            cancelButton.classList.toggle('flex', running);
        }
        if (qualitySelect) qualitySelect.disabled = running;
        if (runningChanged) this.renderRemasterSelection();
        this.renderRemasterResults();
    },

    setRemasterResultFilter(filter) {
        const allowedFilters = new Set(['all', 'successful', 'downgraded', 'skipped', 'failed']);
        this.remasterResultFilter = allowedFilters.has(filter) ? filter : 'all';
        this.renderRemasterResults();
        document.getElementById('lm-remaster-results')?.scrollIntoView({ block: 'nearest' });
    },

    updateRemasterResultFilterUI() {
        const counts = {
            all: this.remasterResults.length,
            successful: this.remasterResults.filter(item => item.status === 'replaced' || item.status === 'downgraded').length,
            downgraded: this.remasterResults.filter(item => item.status === 'downgraded').length,
            skipped: this.remasterResults.filter(item => item.status === 'skipped').length,
            failed: this.remasterResults.filter(item => item.status === 'failed').length
        };
        document.querySelectorAll('[data-remaster-result-filter]').forEach(button => {
            const filter = button.dataset.remasterResultFilter;
            const active = filter === this.remasterResultFilter;
            button.disabled = !counts[filter];
            button.setAttribute('aria-pressed', active ? 'true' : 'false');
            if (active) {
                button.classList.add('ring-2', 'ring-red-500/40', 'border-red-500/60', '!bg-red-500/[0.08]');
            } else {
                button.classList.remove('ring-2', 'ring-red-500/40', 'border-red-500/60', '!bg-red-500/[0.08]');
            }
        });
        return counts;
    },

    renderRemasterResults() {
        const container = document.getElementById('lm-remaster-results');
        if (!container) return;
        const counts = this.updateRemasterResultFilterUI();
        const filterConfig = {
            all: ['全部', item => true],
            successful: ['成功', item => item.status === 'replaced' || item.status === 'downgraded'],
            downgraded: ['发生降级', item => item.status === 'downgraded'],
            skipped: ['已跳过', item => item.status === 'skipped'],
            failed: ['失败', item => item.status === 'failed']
        };
        const activeFilter = filterConfig[this.remasterResultFilter] || filterConfig.all;
        const filteredResults = this.remasterResults.filter(activeFilter[1]);
        const title = document.getElementById('lm-remaster-results-title');
        if (title) {
            title.innerHTML = `<i class="fas fa-square-poll-vertical text-red-500"></i><span>处理结果 · ${activeFilter[0]} (${counts[this.remasterResultFilter] || 0})</span>`;
        }
        if (!filteredResults.length) {
            container.innerHTML = `
                <div class="p-8 text-center text-xs t-text-muted flex flex-col items-center justify-center gap-2">
                    <i class="fas fa-clipboard-list text-2xl opacity-20"></i>
                    <span>暂无处理结果</span>
                </div>`;
            return;
        }
        const statusConfig = {
            replaced: ['替换成功', 'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60', 'fa-circle-check'],
            downgraded: ['音质降级', 'text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60', 'fa-arrow-trend-down'],
            skipped: ['已跳过', 'text-gray-600 dark:text-gray-400 bg-gray-100 dark:bg-gray-800/80 border border-gray-200 dark:border-gray-700/60', 'fa-forward-step'],
            failed: ['处理失败', 'text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60', 'fa-circle-xmark']
        };
        container.innerHTML = filteredResults.map(item => {
            const config = statusConfig[item.status] || [item.status, 'text-gray-600 bg-gray-100 border border-gray-200', 'fa-info-circle'];
            const originalName = window.QualityManager?.getQualityDisplayName(item.originalQuality) || item.originalQuality;
            const actualName = item.actualQuality
                ? (window.QualityManager?.getQualityDisplayName(item.actualQuality) || item.actualQuality)
                : '-';
            const isProtectedShrink = String(item.message || '').includes('小于原文件');

            return `
                <div class="p-3.5 flex items-start gap-3 hover:bg-gray-50/50 dark:hover:bg-white/[0.01] transition-colors">
                    <span class="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold flex items-center gap-1 shadow-2xs ${config[1]}">
                        <i class="fas ${config[2]} text-[9px]"></i>
                        ${config[0]}
                    </span>
                    <div class="min-w-0 flex-1">
                        <div class="text-xs font-bold t-text-main truncate">${this.escapeHtml(item.name)} <span class="font-normal t-text-muted">· ${this.escapeHtml(item.singer)}</span></div>
                        <div class="text-[11px] font-medium text-gray-500 dark:text-gray-400 mt-1 flex items-center gap-1.5 flex-wrap">
                            <span class="px-1.5 py-0.2 rounded bg-gray-100 dark:bg-gray-800 text-[10px] border t-border-main">${this.escapeHtml(originalName)}</span>
                            <i class="fas fa-arrow-right text-[9px] text-gray-400"></i>
                            <span class="px-1.5 py-0.2 rounded bg-gray-100 dark:bg-gray-800 text-[10px] border t-border-main font-semibold text-red-500">${this.escapeHtml(actualName)}</span>
                        </div>
                        ${item.message ? `<div class="text-[10px] mt-1.5 p-1.5 rounded-lg ${isProtectedShrink ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20 font-medium' : 'text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-white/[0.02] border t-border-main'} break-words leading-relaxed">${this.escapeHtml(item.message)}</div>` : ''}
                    </div>
                </div>`;
        }).join('');
    },

    async createSubFolder() {
        const input = document.getElementById('new-subfolder-input');
        if (!input) return;
        const subPath = input.value.trim();
        if (!subPath) return;

        try {
            const res = await fetchLocalMusic('/api/music/cache/mkdir', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(window.getUserAuthHeaders ? window.getUserAuthHeaders() : {})
                },
                body: JSON.stringify({ folder: 'music', subPath })
            });
            const { success } = await res.json();
            if (success) {
                if (typeof showMsg === 'function') showMsg('文件夹创建成功', 'success');
                input.value = '';
                // Re-open/refresh modal
                this.openSubPathModal();
            } else {
                if (typeof showError === 'function') showError('文件夹已存在或创建失败');
            }
        } catch (e) {
            console.error('Failed to create subdir:', e);
        }
    },

    async renameSubFolder(oldSubPath) {
        if (!oldSubPath) return;
        const newName = prompt(`请输入分类【${oldSubPath}】的新名称：`, oldSubPath);
        if (!newName || newName.trim() === '' || newName.trim() === oldSubPath) return;

        try {
            const res = await fetchLocalMusic('/api/music/cache/subdirs/rename', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(window.getUserAuthHeaders ? window.getUserAuthHeaders() : {})
                },
                body: JSON.stringify({ folder: 'music', oldSubPath, newSubPath: newName.trim() })
            });
            const data = await res.json();
            if (data.success) {
                const trimmedNew = newName.trim();
                if (typeof showMsg === 'function') showMsg(`分类已重命名为【${trimmedNew}】`, 'success');
                const remapped = new Set();
                for (const p of this.selectedSubPaths) {
                    if (p === oldSubPath) remapped.add(trimmedNew);
                    else if (p && p.startsWith(oldSubPath + '/')) remapped.add(trimmedNew + p.slice(oldSubPath.length));
                    else remapped.add(p);
                }
                this.selectedSubPaths = remapped;
                this.selectedSubPath = this.selectedSubPaths.size === 1 ? Array.from(this.selectedSubPaths)[0] : '';
                this.updateSubPathButtonUI();
                // Refresh subpath modal and list data
                this.openSubPathModal(this.subPathModalMode || 'filter');
                await this.fetchData(true);
            } else {
                if (typeof showError === 'function') showError(data.message || '重命名分类失败');
            }
        } catch (e) {
            console.error('Rename subfolder error:', e);
            if (typeof showError === 'function') showError('网络请求失败');
        }
    },

    deleteSubFolder(subPath) {
        if (!subPath) return;
        this.pendingDeleteSubPath = subPath;
        this.pendingDeleteSongs = false;

        const modal = document.getElementById('subpath-delete-modal');
        const content = document.getElementById('subpath-delete-modal-content');
        const targetNameEl = document.getElementById('subpath-delete-target-name');
        const step1 = document.getElementById('subpath-delete-step1');
        const step2 = document.getElementById('subpath-delete-step2');

        if (!modal || !content) return;
        if (targetNameEl) targetNameEl.innerText = subPath;

        if (step1) step1.classList.remove('hidden');
        if (step2) step2.classList.add('hidden');

        modal.classList.remove('hidden');
        modal.classList.add('flex');
        setTimeout(() => {
            content.classList.remove('scale-95', 'opacity-0');
            content.classList.add('scale-100', 'opacity-100');
        }, 10);
    },

    closeSubPathDeleteModal() {
        const modal = document.getElementById('subpath-delete-modal');
        const content = document.getElementById('subpath-delete-modal-content');
        if (!modal || !content) return;

        content.classList.remove('scale-100', 'opacity-100');
        content.classList.add('scale-95', 'opacity-0');
        setTimeout(() => {
            modal.classList.add('hidden');
            modal.classList.remove('flex');
            this.pendingDeleteSubPath = null;
        }, 300);
    },

    confirmDeleteStep(deleteSongs) {
        this.pendingDeleteSongs = deleteSongs;
        const step1 = document.getElementById('subpath-delete-step1');
        const step2 = document.getElementById('subpath-delete-step2');
        const notice = document.getElementById('subpath-delete-step2-notice');
        const executeBtn = document.getElementById('subpath-delete-execute-btn');

        if (step1) step1.classList.add('hidden');
        if (step2) step2.classList.remove('hidden');

        if (notice) {
            if (deleteSongs) {
                notice.innerHTML = `⚠️ <b>危险操作警告：</b>您即将永久删除分类【<b>${this.escapeHtml(this.pendingDeleteSubPath)}</b>】以及分类目录下的<b>所有歌曲和歌词文件</b>。此操作无法撤销，确认继续？`;
            } else {
                notice.innerHTML = `ℹ️ <b>操作确认：</b>您即将删除分类【<b>${this.escapeHtml(this.pendingDeleteSubPath)}</b>】。分类下的所有歌曲和歌词将<b>安全转移至根目录</b>，不会丢失文件。确认继续？`;
            }
        }

        if (executeBtn) {
            executeBtn.innerText = deleteSongs ? '彻底删除分类及歌曲' : '移到根目录并删除分类';
        }
    },

    backToDeleteStep1() {
        const step1 = document.getElementById('subpath-delete-step1');
        const step2 = document.getElementById('subpath-delete-step2');
        if (step1) step1.classList.remove('hidden');
        if (step2) step2.classList.add('hidden');
    },

    async executeDeleteSubFolder() {
        const subPath = this.pendingDeleteSubPath;
        const deleteSongs = !!this.pendingDeleteSongs;
        if (!subPath) return;

        try {
            const res = await fetchLocalMusic('/api/music/cache/subdirs/delete', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(window.getUserAuthHeaders ? window.getUserAuthHeaders() : {})
                },
                body: JSON.stringify({ folder: 'music', subPath, deleteSongs })
            });
            const data = await res.json();
            if (data.success) {
                const actionText = deleteSongs ? '分类及歌曲已彻底删除' : '分类已删除，歌曲已全部移入根目录';
                if (typeof showMsg === 'function') showMsg(actionText, 'success');
                this.closeSubPathDeleteModal();

                const remaining = new Set();
                for (const p of this.selectedSubPaths) {
                    if (p === subPath || (p && p.startsWith(subPath + '/'))) continue;
                    remaining.add(p);
                }
                if (remaining.size !== this.selectedSubPaths.size) {
                    this.selectedSubPaths = remaining;
                    this.selectedSubPath = this.selectedSubPaths.size === 1 ? Array.from(this.selectedSubPaths)[0] : '';
                    this.updateSubPathButtonUI();
                }
                // Refresh subpath modal and list data
                this.openSubPathModal(this.subPathModalMode || 'filter');
                await this.fetchData(true);
            } else {
                if (typeof showError === 'function') showError(data.message || '删除分类失败');
            }
        } catch (e) {
            console.error('Delete subfolder error:', e);
            if (typeof showError === 'function') showError('网络请求失败');
        }
    }
};

window.toggleLmBatchMode = () => {
    if (window.CustomDirManager && window.CustomDirManager.isActive) {
        window.CustomDirManager.toggleBatchMode();
    } else if (window.LocalMusicManager) {
        window.LocalMusicManager.toggleBatchMode();
    }
};

// 当处于自定义目录模式时，将通用动作自动转发给 CustomDirManager
['toggleBatchMode', 'selectAll', 'deselectAll', 'batchDelete', 'batchDownloadToDevice', 'batchAddToPlaylist', 'batchFetchLyrics', 'batchEmbedLyric', 'batchUpdateMetadata', 'applyFilters', 'refresh', 'resetFilters', 'clearFilters', 'toggleFilterTag'].forEach(method => {
    if (window.LocalMusicManager && typeof window.LocalMusicManager[method] === 'function') {
        const orig = window.LocalMusicManager[method];
        window.LocalMusicManager[method] = function (...args) {
            if (window.CustomDirManager && window.CustomDirManager.isActive && typeof window.CustomDirManager[method] === 'function') {
                return window.CustomDirManager[method].apply(window.CustomDirManager, args);
            }
            return orig.apply(this, args);
        };
    }
});

// Auto init when script loads (if in scope), else done manually
setTimeout(() => {
    if (window.LocalMusicManager) {
        window.LocalMusicManager.init();
    }
}, 500);
