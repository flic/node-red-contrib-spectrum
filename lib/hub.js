'use strict';
// The bridge between a Spectrum app and the flow: what the config node runs. Kept free of Node-RED
// so it can be tested against a fake app. It knows iMessage, and nothing about agents: turns,
// sessions, memory and what an agent is told live in the flow — node-red-contrib-agents' Conversation
// nodes, for one.
//
// Inbound: text, quoted reply or reaction is picked out; the allowlist refuses unknown senders
// silently; groups are left out unless the configuration lets them through; a tapback on the
// person's own message is left out. The rest becomes one message for the flow per inbound message,
// carrying only ids: Node-RED clones messages on branching wires, and the spectrum-ts objects
// (spaces, messages) do not survive that. The hub keeps them.
//
// Outbound: text in a thread, a tapback on a message, the typing indicator, and a notification to a
// person by name.
//
// app: { messages: AsyncIterable<[space, message]>, spaceFor(handle) → Promise<space>,
//        text(str) → content, stop() → Promise }

const { inboundText, isGroup } = require('./messages');
const { strings } = require('./strings');

const KEEP_MESSAGES = 500;

function createHub(opts) {
    const o = opts || {};
    const directory = o.directory;
    const s = strings(o.language);
    const log = o.log || { info() {}, warn() {}, debug() {} };
    const reactions = o.reactions !== false;
    const groups = o.groups === 'forward' ? 'forward' : 'ignore';
    const typingMs = o.typingIntervalMs || 3000;
    const typingMaxMs = o.typingMaxMs || 6 * 60 * 1000;
    const setI = o.setInterval || setInterval;
    const clearI = o.clearInterval || clearInterval;
    const now = o.now || Date.now;

    const listeners = new Set();
    const spaces = new Map();       // space id → space
    const handleSpaces = new Map(); // handle → space, for notifications
    const messages = new Map();     // message id → message, the latest KEEP_MESSAGES, for a tapback
    const lastText = new Map();     // space id → the person's last written message
    const typing = new Map();       // space id → { timer, since }
    const toldGroup = new Set();
    let app = null;

    function remember(message) {
        if (!message || !message.id) return;
        messages.delete(message.id);
        messages.set(message.id, message);
        if (messages.size > KEEP_MESSAGES) messages.delete(messages.keys().next().value);
    }

    function startTyping(spaceId) {
        const space = spaces.get(spaceId);
        if (!space || typeof space.startTyping !== 'function') return false;
        if (typing.has(spaceId)) return true;
        // Fire and forget: a slow or failing typing signal never holds up the work. The bubble
        // dies after about five seconds by itself, so it is refreshed — until it is stopped, or
        // for typingMaxMs at most, if no one ever stops it.
        const since = now();
        const tick = () => {
            if (now() - since > typingMaxMs) return stopTyping(spaceId);
            Promise.resolve().then(() => space.startTyping()).catch(() => {});
        };
        tick();
        typing.set(spaceId, { timer: setI(tick, typingMs), since });
        return true;
    }

    function stopTyping(spaceId) {
        const t = typing.get(spaceId);
        if (!t) return false;
        clearI(t.timer);
        typing.delete(spaceId);
        const space = spaces.get(spaceId);
        if (space && typeof space.stopTyping === 'function') Promise.resolve().then(() => space.stopTyping()).catch(() => {});
        return true;
    }

    async function handleInbound(space, message) {
        const picked = inboundText(message, s, reactions);
        if (!picked) return 'ignored';
        const sender = message.sender && message.sender.id;
        if (!sender || !directory.isAllowed(sender)) {
            log.warn('Refused a message from ' + (sender || '(unknown)'));
            return 'refused';
        }
        const group = isGroup(space);
        if (group && groups === 'ignore') {
            if (!toldGroup.has(space.id)) {
                toldGroup.add(space.id);
                log.warn('Left out group ' + space.id + ': groups are ignored');
            }
            return 'group';
        }
        // A tapback on the person's own message is not for the flow: it acknowledges themselves.
        if (picked.kind === 'reaction' && !picked.onAgentMessage) return 'own-reaction';

        spaces.set(space.id, space);
        if (!group) handleSpaces.set(directory.canonical(sender), space);
        remember(message);
        const content = message.content || {};
        const event = picked.kind === 'reaction' ? 'reaction' : content.type === 'reply' ? 'reply' : 'message';
        if (event !== 'reaction') lastText.set(space.id, message);
        const msg = {
            payload: picked.line,
            spectrum: {
                event, spaceId: space.id, messageId: message.id || null, sender, person: directory.personFor(sender),
                isGroup: group, platform: 'imessage'
            }
        };
        if (event === 'reaction') msg.spectrum.emoji = typeof content.emoji === 'string' ? content.emoji : null;
        if (!listeners.size) log.warn('A message in ' + space.id + ' has no Spectrum In node to go to');
        for (const l of listeners) l(msg);
        return event;
    }

    async function spaceForHandle(handle) {
        const hit = handleSpaces.get(handle);
        if (hit) return hit;
        if (!app) throw new Error('not connected');
        // For iMessage 1:1 this is get-or-create on the handle: the notification lands in the same
        // thread as the person's conversation, not in a new one.
        const space = await app.spaceFor(handle);
        handleSpaces.set(handle, space);
        spaces.set(space.id, space);
        return space;
    }

    const notConnected = () => Object.assign(new Error('Spectrum is not connected'), { statusCode: 503 });

    return {
        strings: s,
        directory,
        attach(a) { app = a; },
        detach() { app = null; },
        get connected() { return !!app; },
        listen(fn) { listeners.add(fn); return () => listeners.delete(fn); },
        get listenerCount() { return listeners.size; },
        handleInbound,

        // Text in a thread the flow has seen. Stops the typing indicator there.
        async send(spaceId, text) {
            const space = spaces.get(spaceId);
            stopTyping(spaceId);
            if (!space) throw Object.assign(new Error('unknown space ' + spaceId), { statusCode: 404 });
            if (!app) throw notConnected();
            await space.send(app.text(text));
            return { spaceId };
        },

        // A tapback on the message, or — when that is gone or was a tapback itself — on the person's
        // last written message in the thread.
        async react(spaceId, messageId, emoji) {
            if (!app) throw notConnected();
            const hit = messageId && messages.get(messageId);
            const target = hit && (hit.content || {}).type !== 'reaction' ? hit : lastText.get(spaceId);
            if (!target || typeof target.react !== 'function') throw new Error('no message to react on in ' + spaceId);
            await target.react(emoji);
            return { spaceId, messageId: target.id || null, emoji };
        },

        typing(spaceId, on) {
            return on ? startTyping(spaceId) : stopTyping(spaceId);
        },

        // A notification: text as written, to a name or an allowed handle, in the person's thread.
        async notify(to, text) {
            const handle = directory.resolveRecipient(to);
            if (!handle) throw Object.assign(new Error('unknown recipient: ' + to), { statusCode: 404 });
            const space = await spaceForHandle(handle);
            if (!app) throw notConnected();
            await space.send(app.text(text));
            log.info('Notification to ' + to + ': ' + text.length + ' characters');
            return { spaceId: space.id, person: directory.personFor(handle), text };
        },

        stop() {
            for (const id of [...typing.keys()]) stopTyping(id);
            listeners.clear();
            app = null;
        }
    };
}

module.exports = { createHub };
