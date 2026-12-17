/**
 * PostHog 通用通知引擎 (混合模式 + 多样式美化版)
 * 核心特性：
 * 1. 优先级控制：System > Remote
 * 2. 队列系统：FIFO 队列处理
 * 3. 智能样式：根据 type 和 title 自动匹配图标与配色 (版本火箭、警告三角、广播铃铛)
 */
(function () {
    // ================= 1. 基础配置与资源 =================
    const CONFIG = {
        PRIORITY_KEYS: ['system_notification_config', 'remote_config_source'],
        getLocalVersion: () => (window.CONFIG && window.CONFIG.version) ? window.CONFIG.version : '0.0.0',
        isPlayerRole: () => window.LX_APP_ROLE === 'player',
        getAdminAuth: () => (window.app && window.app.password) || localStorage.getItem('lx_auth') || ''
    };

    // 图标库 (SVG Path)
    const ICONS = {
        bell: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path>',
        rocket: '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"></path><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"></path><path d="M9 12H4s.55-3.03 2-4c1.62-1.1 2.73-1.68 4.12-1.98"></path><path d="M15 13v5c0 1.8.71 2.93 2 4 1.15-1.46 1.83-2.6 1.98-4.02.26-2.48.51-3.66 1.02-4.98"></path>',
        warning: '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line>',
        check: '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline>',
        info: '<circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line>',
        fileText: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line><polyline points="10 9 9 9 8 9"></polyline>',
        broadcast: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"></path>'
    };

    // 队列状态
    const NOTIFICATION_QUEUE = [];
    let isShowing = false;

    // ================= 2. 工具函数 =================

    function compareVersions(local, remote) {
        if (!local || !remote) return 0;
        const v1 = local.replace(/^v/, '').split('.').map(Number);
        const v2 = remote.replace(/^v/, '').split('.').map(Number);
        const len = Math.max(v1.length, v2.length);
        for (let i = 0; i < len; i++) {
            const n1 = v1[i] || 0;
            const n2 = v2[i] || 0;
            if (n1 < n2) return -1;
            if (n1 > n2) return 1;
        }
        return 0;
    }

    function processQueue() {
        if (isShowing || NOTIFICATION_QUEUE.length === 0) return;

        const { item, storageKey } = NOTIFICATION_QUEUE.shift();
        isShowing = true;
        console.log(`[Notification] Showing from queue: ${item.id}`);

        renderModal(item, storageKey, () => {
            isShowing = false;
            setTimeout(processQueue, 300);
        });
    }

    /**
     * 格式化通知日志文本，将其渲染为结构化美观的更新项列表与富文本
     * 
     * 支持的编写语法规范：
     * 1. 编号要点 (Ordered)：行首为数字序号，如 "1. "、"2. "、"1) "，渲染为带微底色圆角的数字徽标
     * 2. 符号要点 (Unordered)：行首为符号，如 "- "、"* "、"• "，渲染为发光的主题色微小圆点
     * 3. 标题与说明自动拆分：条目中使用冒号（中英文皆可）隔开，如 "🎵 歌手页交互革新: 新增流式浮动小窗..."，冒号前标题自动加粗突出
     * 4. 分类胶囊标签：支持 [新增]、[优化]、[修复]、[重构]、[Feature]、[Fix] 等语法，自动渲染为彩色微胶囊标签
     * 5. 行内 Markdown 增强：
     *    - **加粗文字**
     *    - `代码/键值`
     *    - 「中文强调」
     * 6. 导言与普通段落：列表前后的普通说明行自动渲染为轻量说明导语，不挤占列表布局
     */
    function formatNotificationMessage(rawMessage, accentColor) {
        if (!rawMessage) return '';

        // 1. 转义 HTML 基础字符，防止 XSS
        const escapeHtml = (str) => {
            return String(str)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;');
        };

        // 2. 解析行内 Markdown 样式与标签
        const parseInline = (text) => {
            let t = text;
            // **加粗**
            t = t.replace(/\*\*(.+?)\*\*/g, '<strong style="color: var(--text-main, var(--text-primary, #111827)); font-weight: 600;">$1</strong>');
            // `代码`
            t = t.replace(/`([^`]+)`/g, `<code style="padding: 1px 5px; font-size: 11px; background: color-mix(in srgb, ${accentColor} 10%, rgba(125,125,125,0.08)); color: ${accentColor}; border-radius: 4px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;">$1</code>`);
            // 「强调」
            t = t.replace(/「([^」]+)」/g, `<span style="color: var(--text-main, var(--text-primary, #111827)); font-weight: 600;">「$1」</span>`);
            
            // 分类标签：[新增] [优化] [修复] [提示] 等
            t = t.replace(/\[(新增|特性|新功能|Feature|Add)\]/gi, `<span class="ph-tag ph-tag-green">$1</span>`);
            t = t.replace(/\[(修复|Bug|Fix)\]/gi, `<span class="ph-tag ph-tag-red">$1</span>`);
            t = t.replace(/\[(优化|改进|重构|提升|Perf|Opt)\]/gi, `<span class="ph-tag ph-tag-blue">$1</span>`);
            t = t.replace(/\[(警告|提示|注意|Warn)\]/gi, `<span class="ph-tag ph-tag-amber">$1</span>`);
            return t;
        };

        const rawLines = rawMessage.split(/\r?\n/);
        // 清理空行
        const lines = rawLines.map(l => l.trim()).filter(l => l.length > 0);
        if (lines.length === 0) return '';

        // 判断是否包含列表项 (以数字序号或符号开头)
        const isListItem = (line) => /^(\d+[\.、\)]|[-*•])\s+/.test(line);
        const hasListItems = lines.some(isListItem);

        if (!hasListItems) {
            // 普通文本段落，逐段渲染（支持 ## / ### 标题）
            return lines.map(line => {
                const headingMatch = line.match(/^#{1,4}\s+(.*)/);
                if (headingMatch) {
                    return `<div style="margin: 10px 0 6px; color: var(--text-main, #111827); font-size: 13px; font-weight: 700;">${parseInline(escapeHtml(headingMatch[1]))}</div>`;
                }
                const escaped = escapeHtml(line);
                return `<p style="margin: 0 0 8px; color: var(--text-main, var(--text-primary, #374151)); font-size: 13.5px; line-height: 1.6;">${parseInline(escaped)}</p>`;
            }).join('');
        }

        let html = '';
        let inList = false;

        lines.forEach(line => {
            const headingMatch = line.match(/^#{1,4}\s+(.*)/);
            if (headingMatch) {
                if (inList) {
                    html += '</div>';
                    inList = false;
                }
                html += `<div style="margin: 10px 0 4px; color: var(--text-main, #111827); font-size: 13px; font-weight: 700;">${parseInline(escapeHtml(headingMatch[1]))}</div>`;
                return;
            }
            const escaped = escapeHtml(line);
            const matchOrdered = escaped.match(/^(\d+)[\.、\)]\s+(.*)/);
            const matchUnordered = escaped.match(/^[-*•]\s+(.*)/);

            if (matchOrdered || matchUnordered) {
                if (!inList) {
                    html += '<div class="ph-changelog-list" style="display: flex; flex-direction: column; gap: 8px; margin-top: 6px;">';
                    inList = true;
                }

                let badgeHtml = '';
                let contentRaw = '';

                if (matchOrdered) {
                    const num = matchOrdered[1];
                    contentRaw = matchOrdered[2];
                    badgeHtml = `
                        <div class="ph-num-badge" style="
                            flex-shrink: 0;
                            width: 19px; height: 19px;
                            border-radius: 6px;
                            background: color-mix(in srgb, ${accentColor} 14%, var(--bg-item-hover, rgba(0,0,0,0.06)));
                            color: ${accentColor};
                            font-size: 11px;
                            font-weight: 700;
                            display: flex; align-items: center; justify-content: center;
                            margin-top: 2px;
                        ">${num}</div>
                    `;
                } else {
                    contentRaw = matchUnordered[1];
                    badgeHtml = `
                        <div class="ph-dot-badge" style="
                            flex-shrink: 0;
                            width: 6px; height: 6px;
                            border-radius: 50%;
                            background: ${accentColor};
                            box-shadow: 0 0 6px color-mix(in srgb, ${accentColor} 60%, transparent);
                            margin-top: 7px;
                            margin-left: 4px; margin-right: 6px;
                        "></div>
                    `;
                }

                // 智能拆分 标题: 描述
                let itemContentHtml = '';
                const colonIndex = contentRaw.search(/[:：]/);
                if (colonIndex > 0 && colonIndex < 35) {
                    const titlePart = contentRaw.slice(0, colonIndex + 1);
                    const descPart = contentRaw.slice(colonIndex + 1).trim();
                    itemContentHtml = `
                        <div style="flex: 1; font-size: 13px; line-height: 1.55; color: var(--text-muted, var(--text-secondary, #4b5563));">
                            <span style="font-weight: 600; color: var(--text-main, var(--text-primary, #111827)); display: inline; margin-right: 4px;">
                                ${parseInline(titlePart)}
                            </span>
                            ${descPart ? `<span>${parseInline(descPart)}</span>` : ''}
                        </div>
                    `;
                } else {
                    itemContentHtml = `
                        <div style="flex: 1; font-size: 13px; line-height: 1.55; color: var(--text-main, var(--text-primary, #374151));">
                            ${parseInline(contentRaw)}
                        </div>
                    `;
                }

                html += `
                    <div class="ph-changelog-item" style="
                        display: flex;
                        align-items: flex-start;
                        gap: 10px;
                        padding: 8px 10px;
                        border-radius: 10px;
                        background: var(--bg-card, rgba(125, 125, 125, 0.04));
                        border: 1px solid var(--border-dim, rgba(125, 125, 125, 0.06));
                        transition: all 0.15s ease;
                    ">
                        ${badgeHtml}
                        ${itemContentHtml}
                    </div>
                `;
            } else {
                if (inList) {
                    html += '</div>';
                    inList = false;
                }
                html += `
                    <div class="ph-changelog-lead" style="
                        margin: 0 0 6px;
                        color: var(--text-muted, var(--text-secondary, #4b5563));
                        font-size: 12.5px;
                        line-height: 1.5;
                        font-weight: 500;
                    ">${parseInline(escaped)}</div>
                `;
            }
        });

        if (inList) {
            html += '</div>';
        }

        return html;
    }

    // 智能获取样式配置
    function getStyleConfig(type, title) {
        const t = (title || '').toLowerCase();
        const typeStr = (type || '').toLowerCase();

        // 系统当前主题主色
        const themePrimaryColor = 'var(--c-600, var(--accent-primary, #059669))';
        const themePrimaryBg = 'color-mix(in srgb, var(--c-500, var(--accent-primary, #10b981)) 14%, var(--bg-item-hover, rgba(0, 0, 0, 0.04)))';

        // 1. 版本更新 (Rocket) - 遵循当前系统主题色
        if (typeStr === 'version' || t.includes('update') || t.includes('更新') || t.includes('版本')) {
            return {
                icon: ICONS.rocket,
                color: themePrimaryColor,
                bg: themePrimaryBg,
                label: 'New Update',
                sectionTitle: '更新内容与日志',
                sectionIcon: ICONS.fileText
            };
        }

        // 2. 警告/维护 (Warning) - 使用醒目的橙色警示
        if (typeStr === 'warning' || t.includes('维护') || t.includes('警告') || t.includes('失败') || t.includes('error') || t.includes('warning')) {
            return {
                icon: ICONS.warning,
                color: '#f59e0b', // Amber 500
                bg: 'color-mix(in srgb, #f59e0b 14%, var(--bg-item-hover, rgba(0, 0, 0, 0.04)))',
                label: 'System Alert',
                sectionTitle: '重要提示与说明',
                sectionIcon: ICONS.warning
            };
        }

        // 3. 成功/连接 (Success)
        if (typeStr === 'success' || t.includes('成功') || t.includes('success') || t.includes('完成')) {
            return {
                icon: ICONS.check,
                color: '#10b981', // Emerald 500
                bg: 'color-mix(in srgb, #10b981 14%, var(--bg-item-hover, rgba(0, 0, 0, 0.04)))',
                label: 'Success',
                sectionTitle: '详细信息',
                sectionIcon: ICONS.check
            };
        }

        // 4. 广播/公告 (Broadcast / Announcement) - 遵循当前系统主题色
        if (typeStr === 'broadcast' || typeStr === 'announcement' || typeStr === 'notice' || t.includes('公告') || t.includes('通知') || t.includes('欢迎')) {
            return {
                icon: ICONS.bell,
                color: themePrimaryColor,
                bg: themePrimaryBg,
                label: 'Announcement',
                sectionTitle: '公告内容',
                sectionIcon: ICONS.broadcast
            };
        }

        // 5. 默认/通用通知 (Bell) - 遵循当前系统主题色
        return {
            icon: ICONS.bell,
            color: themePrimaryColor,
            bg: themePrimaryBg,
            label: 'Notification',
            sectionTitle: '通知内容',
            sectionIcon: ICONS.bell
        };
    }

    // 渲染 UI (多样式版)
    function renderModal(item, storageKey, onModalClose) {
        if (document.getElementById('ph-notification-overlay')) return;

        const styleConfig = getStyleConfig(item.type, item.ui ? item.ui.title : '');

        // 版本信息展示逻辑
        const currentVer = CONFIG.getLocalVersion();
        const isVerRelated = item.type === 'version' || (item.id && item.id.includes('manual_check'));
        let versionBadge = '';
        if (isVerRelated) {
            let targetVer = '未知';
            const currentVer = CONFIG.getLocalVersion().replace(/^v+/, 'v');
            if (item.logic && item.logic.target_version) {
                targetVer = item.logic.target_version.replace(/^v+/, 'v');
            } else if (item.id === 'manual_check_uptodate') {
                targetVer = currentVer;
            }
            versionBadge = `
                <div style="display: flex; align-items: center; justify-content: space-around; gap: 12px; margin: 14px 0; padding: 12px; background: var(--bg-item-hover, rgba(0,0,0,0.03)); border: 1px solid var(--border-dim, rgba(0,0,0,0.08)); border-radius: 14px; font-size: 13px;">
                    <div style="display: flex; flex-direction: column; align-items: center; gap: 3px;">
                        <span style="color: var(--text-dim, var(--text-muted, #9ca3af)); font-size: 11px; font-weight: 600; text-transform: uppercase;">当前版本</span>
                        <span style="color: var(--text-main, var(--text-primary, #111827)); font-weight: 700;">${currentVer}</span>
                    </div>
                    <div style="width: 1px; height: 24px; background: var(--border-dim, rgba(0,0,0,0.1));"></div>
                    <div style="display: flex; flex-direction: column; align-items: center; gap: 3px;">
                        <span style="color: var(--text-dim, var(--text-muted, #9ca3af)); font-size: 11px; font-weight: 600; text-transform: uppercase;">最新版本</span>
                        <span style="color: ${item.type === 'version' ? styleConfig.color : 'var(--text-main, #111827)'}; font-weight: 700; text-shadow: 0 0 10px color-mix(in srgb, ${styleConfig.color} 30%, transparent);">${targetVer}</span>
                    </div>
                </div>
            `;
        }

        const overlay = document.createElement('div');
        overlay.id = 'ph-notification-overlay';
        overlay.className = 'fixed';
        overlay.setAttribute('data-player-dialog', 'notification');
        overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.45);z-index:99999;display:flex;justify-content:center;align-items:center;font-family:Inter,system-ui,-apple-system,sans-serif;backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);transition:opacity 0.3s;';

        const modal = document.createElement('div');
        modal.style.cssText = `
            background: var(--bg-panel, var(--bg-secondary, #ffffff));
            color: var(--text-main, var(--text-primary, #1f2937));
            border: 1px solid var(--border-dim, var(--glass-border, rgba(0,0,0,0.08)));
            width: 380px; 
            max-width: calc(100vw - 32px);
            padding: 0;
            border-radius: 24px; 
            box-shadow: 0 20px 45px rgba(0, 0, 0, 0.25), 0 0 0 1px var(--border-dim, rgba(0,0,0,0.05));
            text-align: center; 
            overflow: hidden;
            animation: phFadeIn 0.35s cubic-bezier(0.16, 1, 0.3, 1);
        `;

        // 注入全局动画与列表美化样式
        if (!document.getElementById('ph-style')) {
            const style = document.createElement('style');
            style.id = 'ph-style';
            style.textContent = `
                @keyframes phFadeIn { from {opacity:0;transform:scale(0.95) translateY(20px);} to {opacity:1;transform:scale(1) translateY(0);} }
                .ph-btn { transition: all 0.2s; position: relative; overflow: hidden; }
                .ph-btn:hover { filter: brightness(1.1); transform: translateY(-1px); }
                .ph-btn:active { transform: scale(0.98); }
                .ph-scroll-box::-webkit-scrollbar { width: 5px; }
                .ph-scroll-box::-webkit-scrollbar-track { background: transparent; }
                .ph-scroll-box::-webkit-scrollbar-thumb { background: var(--border-dim, rgba(150, 150, 150, 0.25)); border-radius: 10px; }
                .ph-scroll-box::-webkit-scrollbar-thumb:hover { background: var(--text-dim, rgba(150, 150, 150, 0.45)); }
                .ph-changelog-item:hover { background: color-mix(in srgb, var(--bg-item-hover, rgba(0,0,0,0.06)) 80%, transparent) !important; }
                .ph-tag { display: inline-flex; align-items: center; padding: 1px 6px; font-size: 11px; font-weight: 700; border-radius: 4px; margin-right: 4px; }
                .ph-tag-green { background: rgba(16,185,129,0.12); color: #10b981; }
                .ph-tag-red { background: rgba(239,68,68,0.12); color: #ef4444; }
                .ph-tag-blue { background: rgba(59,130,246,0.12); color: #3b82f6; }
                .ph-tag-amber { background: rgba(245,158,11,0.12); color: #f59e0b; }
            `;
            document.head.appendChild(style);
        }

        const { title, message, confirm_text, cancel_text } = item.ui;
        const hasCancel = cancel_text && cancel_text.length > 0;
        const sectionTitle = (item.ui && (item.ui.section_title || item.ui.sectionTitle || item.ui.header_label)) || styleConfig.sectionTitle || '详细内容';
        const sectionIcon = styleConfig.sectionIcon || ICONS.fileText;

        // 根据样式配置动态生成头部
        modal.innerHTML = `
            <div style="padding: 32px 24px 20px;">
                <div style="
                    margin: 0 auto 16px; 
                    width: 64px; height: 64px; 
                    border-radius: 20px; 
                    background: ${styleConfig.bg}; 
                    color: ${styleConfig.color};
                    display: flex; align-items: center; justify-content: center;
                    border: 1px solid color-mix(in srgb, ${styleConfig.color} 25%, var(--border-dim, rgba(0,0,0,0.08)));
                    box-shadow: 0 8px 24px color-mix(in srgb, ${styleConfig.color} 20%, transparent);
                ">
                    <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        ${styleConfig.icon}
                    </svg>
                </div>
                
                <h3 style="margin:0 0 8px; color: var(--text-main, var(--text-primary, #111827)); font-size:19px; font-weight:700; letter-spacing: -0.3px;">${title}</h3>
                ${versionBadge}
                ${item.ui.date ? `<p style="margin:0 0 8px; color: var(--text-dim, var(--text-muted, #6b7280)); font-size:12px;">发布日期: ${item.ui.date}</p>` : ''}
                
                <div class="ph-scroll-box" style="margin-top: 14px; padding: 14px 16px; background: var(--bg-item-hover, rgba(0,0,0,0.03)); border-radius: 16px; border: 1px solid var(--border-dim, rgba(0,0,0,0.06)); text-align: left; max-height: 220px; overflow-y: auto;">
                    <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 8px;">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="${styleConfig.color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${sectionIcon}</svg>
                        <span style="font-size: 12px; font-weight: 700; color: var(--text-muted, var(--text-secondary, #4b5563)); text-transform: uppercase;">${sectionTitle}</span>
                    </div>
                    ${formatNotificationMessage(message, styleConfig.color)}
                </div>
            </div>

            <div style="padding: 0 24px 24px; display:flex; gap:12px; justify-content:center;">
                ${hasCancel ? `
                <button id="ph-btn-cancel" class="ph-btn" style="
                    flex:1; padding:12px; border:1px solid var(--border-dim, rgba(0,0,0,0.1)); background: var(--bg-item-hover, rgba(0,0,0,0.04)); 
                    border-radius:14px; cursor:pointer; color: var(--text-muted, var(--text-secondary, #4b5563)); font-weight:600; font-size:14px;
                ">${cancel_text}</button>` : ''}
                
                <button id="ph-btn-confirm" class="ph-btn" style="
                    flex:1; padding:12px; border:none; background:var(--notification-button-bg, ${styleConfig.color});
                    color:var(--notification-button-text, #ffffff); border-radius:14px; cursor:pointer; font-weight:600; font-size:14px;
                    box-shadow: 0 4px 16px color-mix(in srgb, ${styleConfig.color} 35%, transparent); letter-spacing: 0.3px;
                ">${confirm_text}</button>
            </div>
        `;

        overlay.appendChild(modal);
        document.body.appendChild(overlay);

        const close = () => {
            if (document.body.contains(overlay)) {
                overlay.style.opacity = '0';
                modal.style.transform = 'scale(0.95) translateY(10px)';
                modal.style.opacity = '0';
                modal.style.transition = 'all 0.2s ease-in';
                setTimeout(() => {
                    if (document.body.contains(overlay)) document.body.removeChild(overlay);
                    if (onModalClose) onModalClose();
                }, 200);
            }
        };

        const recordView = () => {
            if (item.logic.interval_hours !== 0) {
                localStorage.setItem(storageKey, Date.now().toString());
            }
        };

        document.getElementById('ph-btn-confirm').onclick = () => {
            recordView();
            const action = item.action ? item.action.type : 'close';

            // 动作处理逻辑
            if (action === 'reload') {
                close();
                if (navigator.serviceWorker) {
                    navigator.serviceWorker.getRegistrations().then(regs => {
                        for (let reg of regs) reg.unregister();
                        window.location.reload(true);
                    });
                } else {
                    window.location.reload(true);
                }
            } else if (action === 'link') {
                close();
                window.open(item.action.url, '_blank');
            } else {
                close();
            }
        };

        if (hasCancel) {
            document.getElementById('ph-btn-cancel').onclick = () => {
                if (item.logic.interval_hours > 0) {
                    localStorage.setItem(storageKey, Date.now().toString());
                }
                close();
            };
        }
    }

    // ================= 3. 核心逻辑处理 =================
    function processItem(item, isManual = false) {
        if (!item || item.status !== 'active') return false;

        // Web 播放器仅弹公告，屏蔽版本更新类弹窗
        if (CONFIG.isPlayerRole() && item.type === 'version') return false;

        // 管理后台未登录前，自动弹窗仅展示公告，不弹版本更新
        if (!CONFIG.isPlayerRole() && !isManual && item.type === 'version' && !CONFIG.getAdminAuth()) {
            return false;
        }

        // Manual check: ONLY allow 'version' type notifications
        if (isManual && item.type !== 'version') return false;

        const currentVer = CONFIG.getLocalVersion();
        const storageKey = `ph_notif_${item.id}`;
        const lastSeen = localStorage.getItem(storageKey);

        // 如果是手动检查，忽略时间间隔限制
        if (!isManual && lastSeen) {
            const interval = item.logic.interval_hours;
            if (interval === -1) return false;
            const hoursPassed = (Date.now() - parseInt(lastSeen)) / (1000 * 60 * 60);
            if (hoursPassed < interval) return false;
        }

        if (item.type === 'version') {
            const target = item.logic.target_version;
            // 如果是手动检查，且已经是最新版，返回 false
            if (item.logic.operator === '<' && compareVersions(currentVer, target) >= 0) {
                return false;
            }
        }

        NOTIFICATION_QUEUE.push({ item, storageKey });
        processQueue();
        return true;
    }

    // ================= 4. 数据获取与处理 =================
    async function handlePayload(payload, sourceKey, isManual = false) {
        if (!payload) return false;
        let hasUpdate = false;
        try {
            if (typeof payload === 'object' && payload.url && typeof payload.url === 'string') {
                await fetchRemoteConfig(payload.url, isManual);
                return; // fetchRemoteConfig 会处理结果，这里不好直接返回 hasUpdate，简化处理
            }
            if (typeof payload === 'string' && payload.startsWith('http')) {
                await fetchRemoteConfig(payload, isManual);
                return;
            }
            const data = (typeof payload === 'string') ? JSON.parse(payload) : payload;
            let latestItem = null;
            if (Array.isArray(data)) {
                data.forEach(item => {
                    if (item.type === 'version' && (!latestItem || compareVersions(item.logic.target_version, latestItem.logic.target_version) > 0)) latestItem = item;
                    if (processItem(item, isManual)) hasUpdate = true;
                });
            } else {
                if (data.type === 'version') latestItem = data;
                if (processItem(data, isManual)) hasUpdate = true;
            }

            if (isManual && !hasUpdate) {
                const msg = latestItem && latestItem.ui && latestItem.ui.message
                    ? latestItem.ui.message
                    : `无法从服务器获取到版本发布详情，您的系统当前版本为 ${CONFIG.getLocalVersion()}。`;
                const upToDateItem = {
                    id: 'manual_check_uptodate',
                    type: 'info',
                    ui: {
                        title: '当前已是最新版本',
                        message: msg,
                        confirm_text: '确定',
                        cancel_text: ''
                    },
                    action: { type: 'close' },
                    logic: { interval_hours: 0 }
                };
                renderModal(upToDateItem, 'temp_manual_check', null);
            }
        } catch (e) {
            console.error(`[Notification] Error processing payload from ${sourceKey}:`, e);
        }
        return hasUpdate;
    }

    async function fetchRemoteConfig(url, isManual = false) {
        try {
            const bustUrl = url + (url.includes('?') ? '&' : '?') + 't=' + Date.now();
            const res = await fetch(bustUrl, { cache: 'no-store' });
            if (!res.ok) throw new Error(`HTTP error! status: ${res.status}`);
            const data = await res.json();
            let hasUpdate = false;
            let latestItem = null;
            if (Array.isArray(data)) {
                data.forEach(item => {
                    if (item.type === 'version' && (!latestItem || compareVersions(item.logic.target_version, latestItem.logic.target_version) > 0)) latestItem = item;
                    if (processItem(item, isManual)) hasUpdate = true;
                });
            } else {
                if (data.type === 'version') latestItem = data;
                if (processItem(data, isManual)) hasUpdate = true;
            }

            if (isManual && !hasUpdate) {
                const msg = latestItem && latestItem.ui && latestItem.ui.message
                    ? latestItem.ui.message
                    : `无法从服务器获取到版本发布详情，您的系统当前版本为 ${CONFIG.getLocalVersion()}。`;
                // Construct a temporary item for "Up to date"
                const upToDateItem = {
                    id: 'manual_check_uptodate',
                    type: 'info', // Will use Success/Check icon based on title match in getStyleConfig
                    ui: {
                        title: '当前已是最新版本',
                        message: msg,
                        confirm_text: '确定',
                        cancel_text: ''
                    },
                    action: { type: 'close' },
                    logic: { interval_hours: 0 }
                };
                renderModal(upToDateItem, 'temp_manual_check', null);
            }
        } catch (e) {
            console.error('[Notification] Check failed:', e);
            if (isManual) {
                let errorTitle = '检查更新失败';
                let errorMessage = '无法连接到更新服务器，请检查网络连接或稍后重试。';

                // 更精确的错误提示
                if (e.message.includes('404')) {
                    errorMessage = '当前服务器未发现预设的更新通知文件，且在线更新检查功能已关闭。';
                } else if (!window.CONFIG || window.CONFIG.disableTelemetry) {
                    errorMessage = '由于你已在设置或环境变量中禁用了「数据收集与统计」，系统无法自动连接到远程更新服务器。请直接前往 GitHub 发布页面下载最新版本。';
                }

                const errorItem = {
                    id: 'manual_check_error',
                    type: 'warning',
                    ui: {
                        title: errorTitle,
                        message: errorMessage,
                        confirm_text: '确定',
                        cancel_text: ''
                    },
                    action: { type: 'close' },
                    logic: { interval_hours: 0 }
                };
                renderModal(errorItem, 'temp_manual_error', null);
            }
        }
    }

    // ================= 5. 后端驱动的智能更新引擎 (仅管理后台) =================
    function formatBytes(bytes) {
        if (!bytes || bytes <= 0) return '0 B';
        const units = ['B', 'KB', 'MB', 'GB'];
        const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
        return (bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1) + ' ' + units[i];
    }

    function escapeHtmlText(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function getEnvBadgeConfig(mode) {
        const icons = {
            docker: '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M13.98 11.08h2.12a.19.19 0 0 0 .19-.19V9.01a.19.19 0 0 0-.19-.19h-2.12a.19.19 0 0 0-.19.19v1.88c0 .1.09.19.19.19m-2.95-5.43h2.12a.19.19 0 0 0 .19-.19V3.57a.19.19 0 0 0-.19-.19h-2.12a.19.19 0 0 0-.19.19v1.89c0 .1.09.19.19.19m0 2.71h2.12a.19.19 0 0 0 .19-.19V6.29a.19.19 0 0 0-.19-.19h-2.12a.19.19 0 0 0-.19.19v1.88c0 .1.09.19.19.19m-2.93 0h2.12a.19.19 0 0 0 .19-.19V6.29a.19.19 0 0 0-.19-.19H8.1a.19.19 0 0 0-.19.19v1.88c0 .1.08.19.19.19m-2.96 0h2.12a.19.19 0 0 0 .19-.19V6.29a.19.19 0 0 0-.19-.19H5.14a.19.19 0 0 0-.19.19v1.88c0 .1.09.19.19.19m5.89 2.72h2.12a.19.19 0 0 0 .19-.19V9.01a.19.19 0 0 0-.19-.19h-2.12a.19.19 0 0 0-.19.19v1.88c0 .1.09.19.19.19m-2.93 0h2.12a.19.19 0 0 0 .19-.19V9.01a.19.19 0 0 0-.19-.19H8.1a.19.19 0 0 0-.19.19v1.88c0 .1.08.19.19.19m-2.96 0h2.12a.19.19 0 0 0 .19-.19V9.01a.19.19 0 0 0-.19-.19H5.14a.19.19 0 0 0-.19.19v1.88c0 .1.09.19.19.19m-2.92 0h2.12a.19.19 0 0 0 .19-.19V9.01a.19.19 0 0 0-.19-.19H2.22a.19.19 0 0 0-.19.19v1.88c0 .1.09.19.19.19M23.76 11.46c-.45-.31-1.48-.42-2.29-.27-.11-.82-.57-1.54-1.4-2.18l-.48-.37-.37.48c-.48.62-.72 1.49-.65 2.34.04.34.15.86.44 1.32-.48.27-1.28.49-2.25.49H.61l-.06.35c-.17 1.07-.03 2.13.4 3.07.55 1.19 1.37 2.09 2.43 2.66 1.24.67 2.9.98 4.94.98.97 0 1.98-.09 2.98-.32 1.36-.31 2.65-.89 3.83-1.71 1.07-.75 1.98-1.69 2.71-2.81.53-.82.93-1.67 1.21-2.55h.12c1.19 0 2.02-.48 2.48-1.41.05-.11.12-.29.17-.47l.05-.16-.11-.19z"/></svg>',
            git: '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M23.546 10.93L13.067.452c-.604-.603-1.582-.603-2.188 0L8.708 2.627l2.76 2.76c.645-.215 1.379-.07 1.889.441.516.515.658 1.258.438 1.9l2.658 2.66c.645-.223 1.387-.078 1.9.435.721.72.721 1.884 0 2.604-.719.719-1.881.719-2.6 0-.539-.541-.674-1.337-.404-1.996L12.86 8.955v6.525c.176.086.342.203.488.348.713.721.713 1.883 0 2.6-.719.721-1.889.721-2.609 0-.719-.719-.719-1.879 0-2.598.182-.18.387-.316.605-.406V8.835c-.217-.091-.424-.222-.6-.401-.545-.545-.676-1.342-.396-2.009L7.636 3.7.45 10.881c-.6.605-.6 1.584 0 2.189l10.48 10.477c.604.604 1.582.604 2.186 0l10.43-10.43c.605-.603.605-1.582 0-2.187"/></svg>',
            electron: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>',
            server_zip: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="8" rx="2" ry="2"/><rect x="2" y="14" width="20" height="8" rx="2" ry="2"/><line x1="6" y1="6" x2="6.01" y2="6"/><line x1="6" y1="18" x2="6.01" y2="18"/></svg>',
            github: '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></svg>'
        };
        if (mode === 'docker') return { color: '#0ea5e9', bg: 'rgba(14,165,233,0.12)', border: 'rgba(14,165,233,0.28)', icon: icons.docker, githubIcon: icons.github };
        if (mode === 'git') return { color: '#f97316', bg: 'rgba(249,115,22,0.12)', border: 'rgba(249,115,22,0.28)', icon: icons.git, githubIcon: icons.github };
        if (mode === 'electron') return { color: '#6366f1', bg: 'rgba(99,102,241,0.12)', border: 'rgba(99,102,241,0.28)', icon: icons.electron, githubIcon: icons.github };
        return { color: '#10b981', bg: 'rgba(16,185,129,0.12)', border: 'rgba(16,185,129,0.28)', icon: icons.server_zip, githubIcon: icons.github };
    }

    function renderUpdateModal(data, initialState) {
        const existing = document.getElementById('ph-notification-overlay');
        if (existing) existing.remove();

        const env = data.environment || {};
        const mode = env.mode || 'server_zip';
        const isUpToDate = !data.hasUpdate;
        const asset = data.matchedAsset;
        const envBadge = getEnvBadgeConfig(mode);
        const themePrimaryColor = isUpToDate ? '#10b981' : 'var(--c-600, var(--accent-primary, #059669))';
        const themePrimaryBg = isUpToDate ? 'rgba(16, 185, 129, 0.12)' : 'color-mix(in srgb, var(--c-500, var(--accent-primary, #10b981)) 14%, var(--bg-item-hover, rgba(0, 0, 0, 0.04)))';

        const overlay = document.createElement('div');
        overlay.id = 'ph-notification-overlay';
        overlay.className = 'fixed';
        overlay.setAttribute('data-player-dialog', 'notification');
        overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.45);z-index:99999;display:flex;justify-content:center;align-items:center;font-family:Inter,system-ui,-apple-system,sans-serif;backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);transition:opacity 0.25s;';

        const modal = document.createElement('div');
        modal.style.cssText = `
            background: var(--bg-panel, var(--bg-secondary, #ffffff));
            color: var(--text-main, var(--text-primary, #1f2937));
            border: 1px solid var(--border-dim, var(--glass-border, rgba(0,0,0,0.08)));
            width: 450px;
            max-width: calc(100vw - 32px);
            border-radius: 24px;
            box-shadow: 0 20px 45px rgba(0, 0, 0, 0.25);
            text-align: center;
            overflow: hidden;
            animation: phFadeIn 0.3s cubic-bezier(0.16, 1, 0.3, 1);
        `;

        let envNoticeHtml = '';
        if (!isUpToDate && data.guide) {
            const cmdText = (data.guide.commands || []).join('\n');
            envNoticeHtml = `
                <div style="margin-top: 12px; padding: 12px 14px; border-radius: 14px; background: ${envBadge.bg}; border: 1px solid ${envBadge.border}; text-align: left;">
                    <div style="display: flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 700; color: ${envBadge.color}; margin-bottom: 4px;">
                        ${envBadge.icon}
                        <span>${escapeHtmlText(data.guide.title)}</span>
                    </div>
                    <div style="font-size: 12px; color: var(--text-muted, #4b5563); line-height: 1.5; margin-bottom: 8px;">${escapeHtmlText(data.guide.description)}</div>
                    <pre style="margin: 0; padding: 8px 10px; border-radius: 8px; background: rgba(0,0,0,0.06); font-size: 11.5px; overflow-x: auto; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--text-main, #111827);">${escapeHtmlText(cmdText)}</pre>
                    <button id="ph-copy-guide-btn" type="button" style="margin-top: 8px; padding: 4px 10px; font-size: 11px; font-weight: 600; border-radius: 8px; border: 1px solid ${envBadge.border}; background: var(--bg-panel, #fff); color: ${envBadge.color}; cursor: pointer;">复制更新命令</button>
                </div>
            `;
        } else if (!isUpToDate && mode === 'electron' && asset) {
            envNoticeHtml = `
                <div style="margin-top: 12px; padding: 10px 14px; border-radius: 14px; background: ${envBadge.bg}; border: 1px solid ${envBadge.border}; text-align: left; font-size: 12px; color: var(--text-muted, #4b5563);">
                    <div style="color: ${envBadge.color}; font-weight: 700; margin-bottom: 3px;">匹配安装包：${escapeHtmlText(asset.name)} (${formatBytes(asset.size)})</div>
                    <div style="word-break: break-all;"><strong>下载目录：</strong>${escapeHtmlText(env.downloadsDir)}</div>
                </div>
            `;
        } else if (!isUpToDate && mode === 'server_zip' && asset) {
            envNoticeHtml = `
                <div style="margin-top: 12px; padding: 10px 14px; border-radius: 14px; background: ${envBadge.bg}; border: 1px solid ${envBadge.border}; text-align: left; font-size: 12px; color: var(--text-muted, #4b5563);">
                    <div style="color: ${envBadge.color}; font-weight: 700; margin-bottom: 3px;">更新包：${escapeHtmlText(asset.name)} (${formatBytes(asset.size)})</div>
                    <div>更新将自动跳过 <code style="font-size:11px;">config.js</code> 与 <code style="font-size:11px;">data/</code> 目录，并在完成后重启服务。</div>
                    ${!env.canAutoUpdate ? '<div style="margin-top: 4px; color: #ef4444; font-weight: 600;">当前运行目录不可写，请检查权限或前往 GitHub 手动更新。</div>' : ''}
                </div>
            `;
        }

        const canPrimaryAction =
            !isUpToDate &&
            ((mode === 'electron' && !!asset) ||
                (mode === 'server_zip' && !!asset && env.canAutoUpdate));

        const primaryBtnLabel = isUpToDate
            ? '确定'
            : mode === 'electron'
                ? '多线程下载安装包'
                : mode === 'server_zip' && env.canAutoUpdate
                    ? '一键下载并更新'
                    : '前往 GitHub';

        const modalIcon = isUpToDate ? ICONS.check : ICONS.rocket;
        const modalTitle = isUpToDate
            ? '当前已是最新版本'
            : `发现新版本 ${escapeHtmlText(data.remoteVersion)}`;

        const archLabel = env.platform && env.arch ? `${env.platform} · ${env.arch}` : '';

        modal.innerHTML = `
            <div style="padding: 26px 24px 16px;">
                <div style="margin: 0 auto 12px; width: 58px; height: 58px; border-radius: 18px; background: ${themePrimaryBg}; color: ${themePrimaryColor}; display: flex; align-items: center; justify-content: center; border: 1px solid color-mix(in srgb, ${themePrimaryColor} 25%, transparent);">
                    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${modalIcon}</svg>
                </div>
                <div style="display: flex; align-items: center; justify-content: center; gap: 6px; flex-wrap: wrap; margin-bottom: 8px;">
                    <span style="display: inline-flex; align-items: center; gap: 5px; padding: 3px 10px; border-radius: 999px; font-size: 11px; font-weight: 700; background: ${envBadge.bg}; color: ${envBadge.color}; border: 1px solid ${envBadge.border};">
                        ${envBadge.icon}
                        <span>${escapeHtmlText(env.label || mode)}</span>
                    </span>
                    ${archLabel ? `<span style="display: inline-flex; align-items: center; padding: 3px 9px; border-radius: 999px; font-size: 11px; font-weight: 600; background: rgba(107,114,128,0.12); color: var(--text-muted, #4b5563); border: 1px solid rgba(107,114,128,0.2);">${escapeHtmlText(archLabel)}</span>` : ''}
                    ${isUpToDate ? '<span style="display: inline-flex; align-items: center; padding: 3px 9px; border-radius: 999px; font-size: 11px; font-weight: 700; background: rgba(16,185,129,0.12); color: #10b981; border: 1px solid rgba(16,185,129,0.25);">已是最新</span>' : '<span style="display: inline-flex; align-items: center; padding: 3px 9px; border-radius: 999px; font-size: 11px; font-weight: 700; background: rgba(245,158,11,0.12); color: #d97706; border: 1px solid rgba(245,158,11,0.25);">有新版本</span>'}
                </div>
                <h3 style="margin:0 0 8px; color: var(--text-main, #111827); font-size: 18px; font-weight: 700;">${modalTitle}</h3>
                <div style="display: flex; align-items: center; justify-content: space-around; gap: 12px; margin: 12px 0; padding: 10px; background: var(--bg-item-hover, rgba(0,0,0,0.03)); border: 1px solid var(--border-dim, rgba(0,0,0,0.08)); border-radius: 14px; font-size: 13px;">
                    <div style="display: flex; flex-direction: column; align-items: center; gap: 2px;">
                        <span style="color: var(--text-dim, #9ca3af); font-size: 11px; font-weight: 600;">当前版本</span>
                        <span style="font-weight: 700;">${escapeHtmlText(data.localVersion)}</span>
                    </div>
                    <div style="width: 1px; height: 22px; background: var(--border-dim, rgba(0,0,0,0.1));"></div>
                    <div style="display: flex; flex-direction: column; align-items: center; gap: 2px;">
                        <span style="color: var(--text-dim, #9ca3af); font-size: 11px; font-weight: 600;">最新版本</span>
                        <span style="color: ${themePrimaryColor}; font-weight: 700;">${escapeHtmlText(data.remoteVersion)}</span>
                    </div>
                </div>
                <div class="ph-scroll-box" style="margin-top: 10px; padding: 12px 14px; background: var(--bg-item-hover, rgba(0,0,0,0.03)); border-radius: 14px; border: 1px solid var(--border-dim, rgba(0,0,0,0.06)); text-align: left; max-height: 190px; overflow-y: auto;">
                    <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 6px;">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="${themePrimaryColor}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS.fileText}</svg>
                        <span style="font-size: 11.5px; font-weight: 700; color: var(--text-muted, #4b5563);">更新内容与日志 (${escapeHtmlText(data.remoteVersion)})</span>
                    </div>
                    ${formatNotificationMessage(data.releaseNotes || '暂无更新说明', themePrimaryColor)}
                </div>
                ${envNoticeHtml}
                <div id="ph-update-progress-wrap" style="display: none; margin-top: 12px; padding: 12px 14px; border-radius: 14px; background: var(--bg-item-hover, rgba(0,0,0,0.03)); border: 1px solid var(--border-dim, rgba(0,0,0,0.08)); text-align: left;">
                    <div style="display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 6px;">
                        <span id="ph-update-status-text" style="font-weight: 600;">准备中...</span>
                        <span id="ph-update-percent-text" style="font-weight: 700; color: ${themePrimaryColor};">0%</span>
                    </div>
                    <div style="width: 100%; height: 8px; border-radius: 999px; background: rgba(125,125,125,0.18); overflow: hidden;">
                        <div id="ph-update-progress-bar" style="width: 0%; height: 100%; background: ${themePrimaryColor}; transition: width 0.25s ease;"></div>
                    </div>
                    <div id="ph-update-speed-text" style="margin-top: 6px; font-size: 11px; color: var(--text-dim, #6b7280);"></div>
                </div>
            </div>
            <div id="ph-update-actions" style="padding: 0 24px 20px; display: flex; gap: 10px; justify-content: center; flex-wrap: wrap;">
                ${!isUpToDate ? '<button id="ph-upd-cancel" class="ph-btn" style="flex:1; min-width: 100px; padding: 11px 14px; border: 1px solid var(--border-dim, rgba(0,0,0,0.1)); background: var(--bg-item-hover, rgba(0,0,0,0.04)); border-radius: 14px; cursor: pointer; color: var(--text-muted, #4b5563); font-weight: 600; font-size: 13.5px;">稍后再说</button>' : ''}
                <button id="ph-upd-primary" class="ph-btn" style="flex:1.4; min-width: 140px; padding: 11px 14px; border: none; background: var(--notification-button-bg, ${themePrimaryColor}); color: #fff; border-radius: 14px; cursor: pointer; font-weight: 600; font-size: 13.5px;">${primaryBtnLabel}</button>
            </div>
            <div style="padding-bottom: 16px; display: flex; align-items: center; justify-content: center; gap: 8px; flex-wrap: wrap;">
                <a href="${escapeHtmlText(data.htmlUrl)}" target="_blank" style="display: inline-flex; align-items: center; gap: 5px; padding: 4px 12px; border-radius: 999px; background: rgba(107,114,128,0.1); font-size: 11.5px; font-weight: 600; color: var(--text-main, #374151); text-decoration: none;">
                    ${envBadge.githubIcon}
                    <span>在 GitHub 查看完整 Release</span>
                </a>
                <a href="https://github.com/XCQ0607/lxserver/blob/main/changelog.md" target="_blank" style="display: inline-flex; align-items: center; gap: 5px; padding: 4px 12px; border-radius: 999px; background: rgba(16,185,129,0.1); font-size: 11.5px; font-weight: 600; color: #059669; text-decoration: none;">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS.fileText}</svg>
                    <span>查看完整 Changelog</span>
                </a>
            </div>
        `;

        overlay.appendChild(modal);
        document.body.appendChild(overlay);

        let pollTimer = null;
        const close = () => {
            if (pollTimer) clearInterval(pollTimer);
            overlay.style.opacity = '0';
            setTimeout(() => overlay.remove(), 220);
        };

        const copyBtn = document.getElementById('ph-copy-guide-btn');
        if (copyBtn && data.guide) {
            copyBtn.onclick = () => {
                const text = (data.guide.commands || []).join('\n');
                navigator.clipboard?.writeText(text).then(() => {
                    copyBtn.textContent = '已复制 ✓';
                    setTimeout(() => { copyBtn.textContent = '复制命令'; }, 2000);
                });
            };
        }

        const cancelBtn = document.getElementById('ph-upd-cancel');
        if (cancelBtn) {
            cancelBtn.onclick = () => {
                localStorage.setItem(`lx_upd_dismiss_${data.remoteVersion}`, Date.now().toString());
                close();
            };
        }

        const primaryBtn = document.getElementById('ph-upd-primary');
        const progressWrap = document.getElementById('ph-update-progress-wrap');
        const statusText = document.getElementById('ph-update-status-text');
        const percentText = document.getElementById('ph-update-percent-text');
        const progressBar = document.getElementById('ph-update-progress-bar');
        const speedText = document.getElementById('ph-update-speed-text');
        const actionsWrap = document.getElementById('ph-update-actions');

        const waitForServerRestart = () => {
            statusText.textContent = '服务正在重启，等待重新上线...';
            percentText.textContent = '100%';
            progressBar.style.width = '100%';
            speedText.textContent = '请勿关闭页面，上线后将自动刷新';
            let attempts = 0;
            const checkAlive = setInterval(async () => {
                attempts++;
                if (attempts > 45) {
                    clearInterval(checkAlive);
                    statusText.textContent = '等待重启超时，请手动刷新页面';
                    return;
                }
                try {
                    const r = await fetch('/api/status', { cache: 'no-store' });
                    if (r.ok) {
                        clearInterval(checkAlive);
                        statusText.textContent = '更新成功，正在刷新页面...';
                        setTimeout(() => window.location.reload(), 600);
                    }
                } catch { /* restarting */ }
            }, 1200);
        };

        const triggerApplyServerZip = async () => {
            const auth = CONFIG.getAdminAuth();
            statusText.textContent = '正在解压并替换文件...';
            try {
                const res = await fetch('/api/update/apply', {
                    method: 'POST',
                    headers: { 'x-frontend-auth': auth }
                });
                const json = await res.json();
                if (!res.ok || !json.success) {
                    throw new Error(json.error || '应用更新失败');
                }
                waitForServerRestart();
            } catch (err) {
                statusText.textContent = '更新失败: ' + (err.message || err);
                statusText.style.color = '#ef4444';
                primaryBtn.disabled = false;
                primaryBtn.textContent = '重试';
            }
        };

        const showElectronDoneActions = (filePath) => {
            actionsWrap.innerHTML = `
                <button id="ph-upd-folder" class="ph-btn" style="flex:1; padding: 11px 14px; border: 1px solid var(--border-dim, rgba(0,0,0,0.1)); background: var(--bg-item-hover, rgba(0,0,0,0.04)); border-radius: 14px; cursor: pointer; color: var(--text-main, #111827); font-weight: 600; font-size: 13px;">打开下载目录</button>
                <button id="ph-upd-launch" class="ph-btn" style="flex:1; padding: 11px 14px; border: none; background: ${themePrimaryColor}; color: #fff; border-radius: 14px; cursor: pointer; font-weight: 600; font-size: 13px;">立即运行安装</button>
            `;
            const callOpen = async (action) => {
                const auth = CONFIG.getAdminAuth();
                await fetch('/api/update/open-installer', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'x-frontend-auth': auth },
                    body: JSON.stringify({ action })
                });
            };
            document.getElementById('ph-upd-folder').onclick = () => callOpen('folder');
            document.getElementById('ph-upd-launch').onclick = () => callOpen('launch');
            speedText.textContent = `已保存至: ${filePath}`;
        };

        const startPollingStatus = (autoApplyZip) => {
            progressWrap.style.display = 'block';
            if (pollTimer) clearInterval(pollTimer);
            pollTimer = setInterval(async () => {
                const auth = CONFIG.getAdminAuth();
                try {
                    const res = await fetch('/api/update/status', {
                        headers: { 'x-frontend-auth': auth },
                        cache: 'no-store'
                    });
                    if (!res.ok) return;
                    const json = await res.json();
                    const st = json.state;
                    if (!st) return;

                    const pct = st.percent || 0;
                    progressBar.style.width = pct + '%';
                    percentText.textContent = pct + '%';
                    statusText.textContent = st.message || '处理中...';
                    if (st.totalBytes > 0) {
                        const spd = st.speedBps > 0 ? ` · ${formatBytes(st.speedBps)}/s` : '';
                        const thr = st.threads > 1 ? ` · ${st.threads} 线程` : '';
                        speedText.textContent = `${formatBytes(st.downloadedBytes)} / ${formatBytes(st.totalBytes)}${spd}${thr}`;
                    }

                    if (st.status === 'downloaded') {
                        clearInterval(pollTimer);
                        pollTimer = null;
                        if (mode === 'electron') {
                            statusText.textContent = '安装包下载完成，请运行安装程序';
                            showElectronDoneActions(st.filePath);
                        } else if (mode === 'server_zip' && autoApplyZip) {
                            await triggerApplyServerZip();
                        }
                    } else if (st.status === 'error') {
                        clearInterval(pollTimer);
                        pollTimer = null;
                        statusText.textContent = st.message || '下载失败';
                        statusText.style.color = '#ef4444';
                        primaryBtn.disabled = false;
                        primaryBtn.textContent = '重试下载';
                    }
                } catch { /* ignore transient poll error */ }
            }, 400);
        };

        if (initialState && initialState.status === 'downloading') {
            primaryBtn.disabled = true;
            primaryBtn.textContent = '下载中...';
            startPollingStatus(mode === 'server_zip');
        } else if (initialState && initialState.status === 'downloaded' && initialState.targetVersion === data.remoteVersion && mode === 'electron') {
            progressWrap.style.display = 'block';
            progressBar.style.width = '100%';
            percentText.textContent = '100%';
            statusText.textContent = '安装包已下载就绪';
            showElectronDoneActions(initialState.filePath);
        }

        if (primaryBtn) {
            primaryBtn.onclick = async () => {
                if (isUpToDate) {
                    close();
                    return;
                }
                if (!canPrimaryAction) {
                    window.open(data.htmlUrl, '_blank');
                    close();
                    return;
                }
                const auth = CONFIG.getAdminAuth();
                if (!auth) {
                    alert('请先登录管理后台后再执行更新操作');
                    return;
                }
                primaryBtn.disabled = true;
                primaryBtn.textContent = '正在下载...';
                statusText.style.color = '';
                progressWrap.style.display = 'block';
                try {
                    const res = await fetch('/api/update/download', {
                        method: 'POST',
                        headers: { 'x-frontend-auth': auth }
                    });
                    const json = await res.json();
                    if (!res.ok || !json.success) {
                        throw new Error(json.error || '启动下载失败');
                    }
                    startPollingStatus(mode === 'server_zip');
                } catch (err) {
                    statusText.textContent = err.message || '请求失败';
                    statusText.style.color = '#ef4444';
                    primaryBtn.disabled = false;
                    primaryBtn.textContent = '重试';
                }
            };
        }
    }

    async function checkBackendUpdates(isManual = false) {
        if (CONFIG.isPlayerRole()) return false;
        const auth = CONFIG.getAdminAuth();
        if (!auth) {
            if (isManual) {
                renderModal({
                    id: 'manual_check_login_required',
                    type: 'warning',
                    ui: {
                        title: '需要管理员权限',
                        message: '请先登录管理后台后再检查或执行系统更新。',
                        confirm_text: '确定',
                        cancel_text: ''
                    },
                    action: { type: 'close' },
                    logic: { interval_hours: 0 }
                }, 'temp_login_required', null);
            }
            return false;
        }

        try {
            const res = await fetch(`/api/update/check${isManual ? '?force=1' : ''}`, {
                headers: { 'x-frontend-auth': auth },
                cache: 'no-store'
            });
            if (res.status === 401) {
                if (isManual) {
                    renderModal({
                        id: 'manual_check_auth_failed',
                        type: 'warning',
                        ui: {
                            title: '登录已失效',
                            message: '管理员凭据校验失败，请重新登录管理后台后再试。',
                            confirm_text: '确定',
                            cancel_text: ''
                        },
                        action: { type: 'close' },
                        logic: { interval_hours: 0 }
                    }, 'temp_auth_failed', null);
                }
                return false;
            }
            const json = await res.json();
            if (!res.ok || !json.success || !json.data) {
                throw new Error(json.error || '检查更新失败');
            }
            const data = json.data;
            if (!data.hasUpdate) {
                if (isManual) {
                    renderUpdateModal(data, json.state);
                }
                return false;
            }

            if (!isManual) {
                const dismissAt = localStorage.getItem(`lx_upd_dismiss_${data.remoteVersion}`);
                if (dismissAt && (Date.now() - parseInt(dismissAt, 10)) < 24 * 3600 * 1000) {
                    return false;
                }
            }

            renderUpdateModal(data, json.state);
            return true;
        } catch (e) {
            if (isManual) {
                renderModal({
                    id: 'manual_check_error',
                    type: 'warning',
                    ui: {
                        title: '检查更新失败',
                        message: e.message || '无法连接到 GitHub Release 服务，请检查网络或后台出站代理设置。',
                        confirm_text: '确定',
                        cancel_text: ''
                    },
                    action: { type: 'close' },
                    logic: { interval_hours: 0 }
                }, 'temp_manual_error', null);
            }
            return false;
        }
    }

    // ================= 6. 初始化入口 =================
    let _backendUpdateChecked = false;
    function init() {
        if (!_backendUpdateChecked && !CONFIG.isPlayerRole() && CONFIG.getAdminAuth()) {
            _backendUpdateChecked = true;
            setTimeout(() => { checkBackendUpdates(false); }, 800);
        }

        if (typeof posthog === 'undefined') {
            if (!window._ph_retry) window._ph_retry = 0;
            if (window._ph_retry < 10) {
                window._ph_retry++;
                setTimeout(init, 500);
            }
            return;
        }

        posthog.onFeatureFlags(() => {
            checkUpdates(false);
        });
    }

    async function checkUpdates(isManual = false) {
        if (isManual && !CONFIG.isPlayerRole()) {
            return checkBackendUpdates(true);
        }
        // 如果是手动检查，增加一个主动探测逻辑来判断 PostHog 是否被拦截
        let adBlocked = !!window._ph_blocked;
        if (isManual && !adBlocked) {
            // 如果 posthog 对象看起来还没完全加载，进行一次 fetch 探测
            if (typeof posthog === 'undefined' || !posthog.__loaded) {
                try {
                    await fetch('https://us.i.posthog.com/static/array.js', { mode: 'no-cors', cache: 'no-store' });
                } catch (e) {
                    console.warn('[Notification] Proactive AdBlocker detection triggered.');
                    adBlocked = true;
                }
            }
        }

        // 如果是手动检查，尝试强制刷新 PostHog 配置以获取最新数据
        if (isManual && typeof posthog !== 'undefined' && !adBlocked) {
            try { posthog.reloadFeatureFlags(); } catch (e) { console.error('[Notification] Reload flags failed:', e); }
        }

        // 如果服务没加载，或者被 AdBlocker 拦截，或者配置里明确禁用了，直接弹窗提示
        if (typeof posthog === 'undefined' || (window.CONFIG && window.CONFIG.disableTelemetry) || adBlocked) {
            if (isManual) {
                const message = adBlocked
                    ? '由于您的浏览器广告拦截插件（AdBlocker）拦截了更新检查服务，无法在线获取最新版本信息。请暂时关闭插件或将 LX Server 地址加入白名单。'
                    : '由于在线更新检测服务未加载（可能已禁用统计），请前往 GitHub 检查最新版本。';

                const errorItem = {
                    id: 'manual_check_disabled',
                    type: 'warning',
                    ui: {
                        title: '检查更新受阻',
                        message: message,
                        confirm_text: '确定',
                        cancel_text: ''
                    },
                    action: { type: 'close' },
                    logic: { interval_hours: 0 }
                };
                renderModal(errorItem, 'temp_manual_disabled', null);
            }
            return;
        }

        let checked = false;
        for (const key of CONFIG.PRIORITY_KEYS) {
            const isEnabled = posthog.isFeatureEnabled(key);
            if (isEnabled) {
                const payload = posthog.getFeatureFlagPayload(key);
                if (payload) {
                    handlePayload(payload, key, isManual);
                    checked = true;
                    return;
                }
            }
        }

        if (isManual && !checked) {
            // 如果 Feature Flags 里没东西，仅显示提示即可
            const upToDateItem = {
                id: 'manual_check_uptodate',
                type: 'info',
                ui: {
                    title: '当前已是最新版本',
                    message: `无法从服务器获取到版本发布详情，您的系统当前版本为 ${CONFIG.getLocalVersion().replace(/^v+/, 'v')}。`,
                    confirm_text: '确定',
                    cancel_text: ''
                },
                action: { type: 'close' },
                logic: { interval_hours: 0 }
            };
            renderModal(upToDateItem, 'temp_manual_check', null);
        }
    }

    // 暴露给全局的方法
    window.LxNotification = {
        checkUpdates: checkUpdates,
        checkBackendUpdates: checkBackendUpdates
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
