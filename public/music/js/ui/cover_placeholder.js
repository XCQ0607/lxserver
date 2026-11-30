// 全局自适应 SVG 封面/头像占位生成器
(function (global) {
    'use strict';

    const PALETTES = [
        ['#059669', '#0e7490', '#34d399'], // Emerald -> Cyan
        ['#4f46e5', '#0284c7', '#818cf8'], // Indigo -> Sky
        ['#7c3aed', '#c026d3', '#e879f9'], // Violet -> Fuchsia
        ['#e11d48', '#d97706', '#fb7185'], // Rose -> Amber
        ['#0d9488', '#2563eb', '#2dd4bf'], // Teal -> Blue
        ['#9333ea', '#db2777', '#f472b6'], // Purple -> Pink
        ['#2563eb', '#4338ca', '#60a5fa'], // Blue -> Indigo
        ['#d97706', '#dc2626', '#fbbf24'], // Amber -> Red
        ['#0f766e', '#065f46', '#5eead4'], // Deep Teal -> Emerald
        ['#be123c', '#7e22ce', '#fda4af'], // Crimson -> Purple
    ];

    function hashString(str) {
        let h = 0;
        const s = String(str || '');
        for (let i = 0; i < s.length; i++) {
            h = (h * 31 + s.charCodeAt(i)) | 0;
        }
        return Math.abs(h);
    }

    function escapeXml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function escapeHtmlAttr(str) {
        return escapeXml(str);
    }

    function unitOf(ch) {
        return ch.charCodeAt(0) > 255 ? 2 : 1.05;
    }

    function measureUnits(str) {
        let u = 0;
        for (const ch of String(str || '')) u += unitOf(ch);
        return u;
    }

    function truncateByUnits(str, maxUnits) {
        const clean = String(str || '').replace(/\s+/g, ' ').trim();
        if (!clean) return '';
        if (measureUnits(clean) <= maxUnits) return clean;
        let out = '';
        let u = 0;
        for (const ch of clean) {
            const cu = unitOf(ch);
            if (u + cu > maxUnits - 1.5) return out.trim() + '…';
            out += ch;
            u += cu;
        }
        return out;
    }

    function wrapLines(text, maxLines, maxUnitsPerLine) {
        const clean = String(text || 'LX Music').replace(/\s+/g, ' ').trim() || 'LX Music';
        if (measureUnits(clean) <= maxUnitsPerLine) return [clean];

        const hasSpaces = /\s/.test(clean);
        const tokens = hasSpaces ? clean.split(' ') : [...clean];
        const joiner = hasSpaces ? ' ' : '';
        const lines = [];
        let cur = '';
        let curUnits = 0;

        for (const tok of tokens) {
            const tokUnits = measureUnits(tok);
            const sepUnits = cur && joiner ? 1 : 0;
            if (cur && curUnits + sepUnits + tokUnits > maxUnitsPerLine) {
                lines.push(cur);
                if (lines.length >= maxLines) {
                    lines[maxLines - 1] = truncateByUnits(lines[maxLines - 1], maxUnitsPerLine);
                    return lines;
                }
                cur = tok;
                curUnits = tokUnits;
            } else {
                cur = cur ? `${cur}${joiner}${tok}` : tok;
                curUnits += sepUnits + tokUnits;
            }
        }
        if (cur) lines.push(truncateByUnits(cur, maxUnitsPerLine));
        return lines.slice(0, maxLines);
    }

    function buildMotif(motifIdx, width, height, accentColor, hash) {
        const minDim = Math.min(width, height);
        const cx1 = 18 + (hash % 30);
        const cy1 = 18 + ((hash >> 3) % 28);
        const cx2 = 72 + ((hash >> 5) % 22);
        const cy2 = 72 + ((hash >> 7) % 22);

        if (motifIdx === 0) {
            // 黑胶唱片纹理
            const vx = Math.round(width * 0.84);
            const vy = Math.round(height * 0.2);
            return `<circle cx="${vx}" cy="${vy}" r="${Math.round(minDim * 0.42)}" fill="none" stroke="#ffffff" stroke-opacity="0.10" stroke-width="2"/>` +
                `<circle cx="${vx}" cy="${vy}" r="${Math.round(minDim * 0.30)}" fill="none" stroke="#ffffff" stroke-opacity="0.08" stroke-width="1.5"/>` +
                `<circle cx="${vx}" cy="${vy}" r="${Math.round(minDim * 0.18)}" fill="${accentColor}" fill-opacity="0.18"/>` +
                `<circle cx="${cx1}%" cy="${cy2}%" r="${Math.round(minDim * 0.30)}" fill="${accentColor}" fill-opacity="0.15"/>`;
        }
        if (motifIdx === 1) {
            // 声波律动柱
            const bars = 9;
            const barW = Math.max(4, Math.round(width / (bars * 2.4)));
            const gap = Math.max(4, Math.round((width * 0.6) / bars));
            const startX = Math.round(width * 0.2);
            let rects = '';
            for (let i = 0; i < bars; i++) {
                const bh = Math.round(minDim * (0.08 + (((hash >> (i % 8)) + i * 7) % 15) * 0.014));
                const bx = startX + i * gap;
                const by = height - bh - Math.round(height * 0.06);
                rects += `<rect x="${bx}" y="${by}" width="${barW}" height="${bh}" rx="${Math.round(barW / 2)}" fill="#ffffff" fill-opacity="0.16"/>`;
            }
            return `<circle cx="${cx1}%" cy="${cy1}%" r="${Math.round(minDim * 0.34)}" fill="${accentColor}" fill-opacity="0.18"/>` + rects;
        }
        if (motifIdx === 2) {
            // 斜向光带 + 柔光圆
            return `<polygon points="0,${Math.round(height * 0.72)} ${width},${Math.round(height * 0.28)} ${width},${Math.round(height * 0.56)} 0,${height}" fill="#ffffff" fill-opacity="0.07"/>` +
                `<circle cx="${cx2}%" cy="${cy1}%" r="${Math.round(minDim * 0.26)}" fill="${accentColor}" fill-opacity="0.20"/>` +
                `<circle cx="${cx1}%" cy="${cy2}%" r="${Math.round(minDim * 0.20)}" fill="#ffffff" fill-opacity="0.10"/>`;
        }
        // 双柔光圆斑
        return `<circle cx="${cx1}%" cy="${cy1}%" r="${Math.round(minDim * 0.36)}" fill="${accentColor}" fill-opacity="0.20"/>` +
            `<circle cx="${cx2}%" cy="${cy2}%" r="${Math.round(minDim * 0.28)}" fill="#ffffff" fill-opacity="0.11"/>`;
    }

    function buildSvg(options) {
        const opts = typeof options === 'string' ? { title: options } : (options || {});
        const title = String(opts.title || 'LX Music').trim() || 'LX Music';
        const subtitle = String(opts.subtitle || '').trim();
        const badge = String(opts.badge || '').trim();
        const width = Math.max(80, Number(opts.width) || 300);
        const height = Math.max(80, Number(opts.height) || 300);
        const compact = Boolean(opts.compact || Math.min(width, height) <= 160);

        const hash = hashString(`${title}::${subtitle}`);
        const [c1, c2, c3] = PALETTES[hash % PALETTES.length];
        const motif = buildMotif(hash % 4, width, height, c3, hash);

        const isWide = height < width;
        const hasSub = !compact && Boolean(subtitle);
        const maxLines = compact ? 2 : (hasSub ? 2 : (isWide ? 2 : 3));
        const maxUnits = compact ? 8 : (isWide ? 14 : 11);
        const lines = wrapLines(title, maxLines, maxUnits);

        const maxLineUnits = Math.max(4, ...lines.map(measureUnits));
        const rawSize = Math.floor((width * 0.78) / (maxLineUnits * 0.56));
        const maxFont = compact
            ? Math.round(height * 0.24)
            : (lines.length === 1 ? Math.round(height * 0.16) : Math.round(height * 0.13));
        const minFont = compact ? 16 : 18;
        const fontSize = Math.max(minFont, Math.min(maxFont, rawSize));
        const lineHeight = Math.round(fontSize * 1.26);

        const subFontSize = Math.max(12, Math.min(18, Math.round(fontSize * 0.54)));
        const subGap = hasSub ? Math.round(subFontSize * 1.35) : 0;
        const blockHeight = (lines.length - 1) * lineHeight + (hasSub ? subGap : 0);
        const startY = Math.round((height / 2) - (blockHeight / 2) + fontSize * 0.34 - (badge && !compact ? height * 0.03 : 0));

        const tspans = lines.map((line, i) =>
            `<tspan x="${width / 2}" y="${startY + i * lineHeight}">${escapeXml(line)}</tspan>`
        ).join('');

        let subSvg = '';
        if (hasSub) {
            const subLine = truncateByUnits(subtitle, isWide ? 22 : 16);
            const subY = startY + (lines.length - 1) * lineHeight + subGap;
            subSvg = `<text x="${width / 2}" y="${subY}" text-anchor="middle" fill="#ffffff" fill-opacity="0.82" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif" font-weight="500" font-size="${subFontSize}">${escapeXml(subLine)}</text>`;
        }

        let badgeSvg = '';
        if (badge && !compact) {
            const badgeText = truncateByUnits(badge, 10);
            const bFont = Math.max(11, Math.round(Math.min(width, height) * 0.044));
            const bPadX = Math.round(bFont * 0.8);
            const bW = Math.round(measureUnits(badgeText) * bFont * 0.58 + bPadX * 2);
            const bH = Math.round(bFont * 1.7);
            const bx = width - bW - Math.round(width * 0.05);
            const by = height - bH - Math.round(height * 0.05);
            badgeSvg = `<rect x="${bx}" y="${by}" width="${bW}" height="${bH}" rx="${Math.round(bH / 2)}" fill="#000000" fill-opacity="0.28" stroke="#ffffff" stroke-opacity="0.22" stroke-width="1"/>` +
                `<text x="${bx + bW / 2}" y="${by + Math.round(bH * 0.68)}" text-anchor="middle" fill="#ffffff" fill-opacity="0.92" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif" font-weight="600" font-size="${bFont}">${escapeXml(badgeText)}</text>`;
        }

        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">` +
            `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/></linearGradient></defs>` +
            `<rect width="${width}" height="${height}" fill="url(#g)"/>` +
            motif +
            `<text text-anchor="middle" fill="#ffffff" fill-opacity="0.96" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif" font-weight="700" font-size="${fontSize}">${tspans}</text>` +
            subSvg +
            badgeSvg +
            `</svg>`;

        return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg).replace(/[()']/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`;
    }

    function readOptsFromEl(imgEl, extraOpts) {
        const ds = imgEl?.dataset || {};
        return {
            title: extraOpts?.title || ds.fallbackTitle || imgEl?.alt || 'LX Music',
            subtitle: extraOpts?.subtitle ?? ds.fallbackSubtitle ?? '',
            badge: extraOpts?.badge ?? ds.fallbackBadge ?? '',
            width: Number(extraOpts?.width || ds.fallbackW) || 300,
            height: Number(extraOpts?.height || ds.fallbackH) || 300,
            compact: extraOpts?.compact ?? (ds.fallbackCompact === '1'),
        };
    }

    function applyFallback(imgEl, extraOpts) {
        if (!imgEl) return;
        imgEl.onerror = null;
        imgEl.onload = null;
        imgEl.style.backgroundImage = 'none';
        imgEl.classList.remove('is-placeholder', 'opacity-0');
        imgEl.removeAttribute('data-src');
        imgEl.src = buildSvg(readOptsFromEl(imgEl, extraOpts));
    }

    function renderImg(opts) {
        const o = opts || {};
        const title = String(o.title || 'LX Music').trim() || 'LX Music';
        const subtitle = String(o.subtitle || '').trim();
        const badge = String(o.badge || '').trim();
        const width = Math.max(80, Number(o.width) || 300);
        const height = Math.max(80, Number(o.height) || 300);
        const compact = Boolean(o.compact || Math.min(width, height) <= 160);
        const rawSrc = o.src ? String(o.src).trim() : '';
        const isPlaceholderSrc = !rawSrc || rawSrc === '/music/assets/logo.svg';
        const svgUri = buildSvg({ title, subtitle, badge, width, height, compact });
        const cls = escapeHtmlAttr(o.className || 'w-full h-full object-cover');
        const extraAttrs = o.attrs ? ` ${o.attrs}` : '';

        if (isPlaceholderSrc) {
            return `<img src="${svgUri}" alt="${escapeHtmlAttr(title)}" loading="lazy" class="${cls}"${extraAttrs}>`;
        }
        return `<img src="${escapeHtmlAttr(rawSrc)}" alt="${escapeHtmlAttr(title)}" loading="lazy" ` +
            `data-fallback-title="${escapeHtmlAttr(title)}" ` +
            (subtitle ? `data-fallback-subtitle="${escapeHtmlAttr(subtitle)}" ` : '') +
            (badge ? `data-fallback-badge="${escapeHtmlAttr(badge)}" ` : '') +
            `data-fallback-w="${width}" data-fallback-h="${height}" ` +
            (compact ? `data-fallback-compact="1" ` : '') +
            `style="background-image:url('${svgUri}');background-size:cover;background-position:center;" ` +
            `onload="this.style.backgroundImage='none'" ` +
            `onerror="window.CoverPlaceholder?.applyFallback(this)" ` +
            `class="${cls}"${extraAttrs}>`;
    }

    global.CoverPlaceholder = {
        PALETTES,
        buildSvg,
        applyFallback,
        renderImg,
    };
})(window);
