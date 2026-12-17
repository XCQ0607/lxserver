'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const uiAccessibilitySource = fs.readFileSync(
    path.join(root, 'public/music/js/ui/ui_accessibility.js'),
    'utf8'
);
const notificationEngineSource = fs.readFileSync(
    path.join(root, 'public/js/notification-engine.js'),
    'utf8'
);

function createMockClassList(initial = []) {
    const set = new Set(initial);
    return {
        add: (...names) => names.forEach(n => set.add(n)),
        remove: (...names) => names.forEach(n => set.delete(n)),
        contains: name => set.has(name),
        toggle: (name, force) => {
            if (force === undefined) {
                if (set.has(name)) { set.delete(name); return false; }
                set.add(name); return true;
            }
            if (force) set.add(name); else set.delete(name);
            return !!force;
        }
    };
}

function createMockElement(tagName, { id = '', classes = [], attrs = {}, style = {} } = {}) {
    const attributes = new Map(Object.entries(attrs));
    const el = {
        nodeType: 1,
        tagName: tagName.toUpperCase(),
        id,
        classList: createMockClassList(classes),
        style: { ...style },
        children: [],
        parentElement: null,
        inert: false,
        tabIndex: 0,
        focused: false,
        get isConnected() {
            let cur = this;
            while (cur) {
                if (cur._isDocumentRoot) return true;
                cur = cur.parentElement;
            }
            return false;
        },
        appendChild(child) {
            if (child.parentElement) {
                child.parentElement.removeChild(child);
            }
            child.parentElement = this;
            this.children.push(child);
            return child;
        },
        removeChild(child) {
            const idx = this.children.indexOf(child);
            if (idx >= 0) {
                this.children.splice(idx, 1);
                child.parentElement = null;
            }
            return child;
        },
        getAttribute(name) {
            return attributes.has(name) ? attributes.get(name) : null;
        },
        setAttribute(name, value) {
            attributes.set(name, String(value));
        },
        removeAttribute(name) {
            attributes.delete(name);
        },
        hasAttribute(name) {
            return attributes.has(name);
        },
        getClientRects() {
            return this.classList.contains('hidden') ? [] : [{ width: 400, height: 300 }];
        },
        closest(selector) {
            let cur = this;
            while (cur) {
                if (selector.includes('.hidden') && cur.classList?.contains('hidden')) return cur;
                if (selector.includes('[hidden]') && cur.hasAttribute?.('hidden')) return cur;
                if (selector.includes('[inert]') && cur.inert) return cur;
                cur = cur.parentElement;
            }
            return null;
        },
        contains(other) {
            let cur = other;
            while (cur) {
                if (cur === this) return true;
                cur = cur.parentElement;
            }
            return false;
        },
        matches(selector) {
            const parts = selector.split(',').map(s => s.trim()).filter(Boolean);
            return parts.some(part => {
                if (part === '[data-player-dialog]') return this.hasAttribute('data-player-dialog');
                if (part === '[id$="-modal"]') return this.id.endsWith('-modal');
                if (part === '[id^="modal-"]') return this.id.startsWith('modal-');
                if (part === '[id$="-drawer"]') return this.id.endsWith('-drawer');
                if (part.startsWith('#')) return this.id === part.slice(1);
                return false;
            });
        },
        querySelectorAll(selector) {
            const results = [];
            const walk = node => {
                for (const child of node.children) {
                    if (
                        (selector.includes('button') && child.tagName === 'BUTTON') ||
                        child.matches(selector)
                    ) {
                        results.push(child);
                    }
                    walk(child);
                }
            };
            walk(this);
            return results;
        },
        querySelector(selector) {
            if (selector === 'h1,h2,h3,h4') {
                const walk = node => {
                    for (const child of node.children) {
                        if (/^H[1-4]$/.test(child.tagName)) return child;
                        const found = walk(child);
                        if (found) return found;
                    }
                    return null;
                };
                return walk(this);
            }
            return this.querySelectorAll(selector)[0] || null;
        },
        focus() {
            this.focused = true;
            if (this._ownerDocument) this._ownerDocument.activeElement = this;
        }
    };
    return el;
}

function setupEnvironment(overlayOptions) {
    const documentElement = createMockElement('html');
    documentElement._isDocumentRoot = true;
    const body = createMockElement('body');
    documentElement.appendChild(body);

    const agreementModal = createMockElement('div', {
        id: 'project-agreement-modal',
        classes: ['fixed'],
        style: { zIndex: '100', position: 'fixed', visibility: 'visible' }
    });
    const agreementHeading = createMockElement('h2');
    const agreementBtn = createMockElement('button', { id: 'agreement-accept-btn' });
    agreementModal.appendChild(agreementHeading);
    agreementModal.appendChild(agreementBtn);

    const notificationOverlay = createMockElement('div', {
        id: 'ph-notification-overlay',
        classes: overlayOptions.classes || [],
        attrs: overlayOptions.attrs || {},
        style: { zIndex: '99999', position: 'fixed', visibility: 'visible' }
    });
    const notifHeading = createMockElement('h3');
    const notifConfirmBtn = createMockElement('button', { id: 'ph-btn-confirm' });
    notificationOverlay.appendChild(notifHeading);
    notificationOverlay.appendChild(notifConfirmBtn);

    // Refresh scenario: notification overlay is already mounted in body alongside agreement modal.
    body.appendChild(notificationOverlay);
    body.appendChild(agreementModal);

    const listeners = {};
    const mutationObservers = [];

    const document = {
        documentElement,
        body,
        activeElement: body,
        addEventListener(type, fn) {
            (listeners[type] ||= []).push(fn);
        },
        getElementById(id) {
            const walk = node => {
                if (node.id === id) return node;
                for (const child of node.children) {
                    const found = walk(child);
                    if (found) return found;
                }
                return null;
            };
            return walk(documentElement);
        },
        querySelectorAll(selector) {
            return documentElement.querySelectorAll(selector);
        },
        querySelector(selector) {
            return documentElement.querySelector(selector);
        }
    };

    for (const el of [documentElement, body, agreementModal, agreementHeading, agreementBtn, notificationOverlay, notifHeading, notifConfirmBtn]) {
        el._ownerDocument = document;
    }

    class MockMutationObserver {
        constructor(cb) {
            this.cb = cb;
            this.targets = [];
            mutationObservers.push(this);
        }
        observe(target, options) {
            this.targets.push({ target, options });
        }
        disconnect() {}
    }

    const windowObj = {
        innerWidth: 1440,
        addEventListener() {},
        getComputedStyle(el) {
            return {
                zIndex: el.style.zIndex || '0',
                position: el.style.position || 'static',
                visibility: el.style.visibility || 'visible',
                display: el.classList.contains('hidden') ? 'none' : 'flex'
            };
        },
        history: { state: null, replaceState() {}, pushState() {} },
        document,
        MutationObserver: MockMutationObserver,
        queueMicrotask
    };
    windowObj.window = windowObj;

    vm.runInNewContext(uiAccessibilitySource, {
        ...windowObj,
        console,
        setTimeout,
        requestAnimationFrame: fn => fn()
    });

    // Fire DOMContentLoaded
    for (const fn of listeners.DOMContentLoaded || []) fn();

    return {
        body,
        agreementModal,
        notificationOverlay,
        notifConfirmBtn,
        agreementBtn,
        triggerBodyMutation(record) {
            for (const obs of mutationObservers) {
                if (obs.targets.some(t => t.target === body)) {
                    obs.cb([record]);
                }
            }
        }
    };
}

test('notification overlay stays interactive above project agreement modal after refresh', async () => {
    const env = setupEnvironment({
        classes: ['fixed'],
        attrs: { 'data-player-dialog': 'notification' }
    });

    assert.equal(env.notificationOverlay.inert, false, 'welcome notification overlay must remain interactive');
    assert.equal(env.notificationOverlay.getAttribute('aria-modal'), 'true');
    assert.equal(env.agreementModal.inert, true, 'underlying agreement modal should be inert while notification is on top');
    assert.equal(env.notifConfirmBtn.focused, true);

    // Dismissing the notification overlay restores interactivity to the agreement modal.
    env.body.removeChild(env.notificationOverlay);
    env.triggerBodyMutation({ addedNodes: [], removedNodes: [env.notificationOverlay] });
    await new Promise(resolve => queueMicrotask(resolve));

    assert.equal(env.agreementModal.inert, false, 'agreement modal should become interactive after notification closes');
    assert.equal(env.agreementModal.getAttribute('aria-modal'), 'true');
    assert.equal(env.agreementBtn.focused, true);
});

test('inline-fixed #ph-notification-overlay without .fixed class is still kept interactive', () => {
    const env = setupEnvironment({ classes: [], attrs: {} });

    assert.equal(env.notificationOverlay.inert, false);
    assert.equal(env.agreementModal.inert, true);
});

test('notification-engine marks both modal overlays as fixed player dialogs', () => {
    const matches = notificationEngineSource.match(/overlay\.setAttribute\('data-player-dialog',\s*'notification'\);/g) || [];
    assert.equal(matches.length, 2, 'both renderModal and renderUpdateModal should mark overlay as data-player-dialog');
});
