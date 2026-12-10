'use strict';
// The conversation layer between a Spectrum app and the flow: what the config node runs. Kept free
// of Node-RED so it can be tested against a fake app.
//
// Inbound, in this order (spectrum-gateway's loop): text, quoted reply or reaction is picked out;
// the allowlist refuses unknown senders silently; a group gets one notice and leaves no trace;
// /nystart ends the session; the rest is batched into turns (turns.js). Each turn becomes one
// message for the flow, carrying only ids: Node-RED clones messages on branching wires, and the
// spectrum-ts objects (spaces, messages) do not survive that. The hub keeps them.
//
// app: { messages: AsyncIterable<[space, message]>, spaceFor(handle) → Promise<space>,
//        text(str) → content, stop() → Promise }

const { createTurns } = require('./turns');
const { createSessions } = require('./sessions');
const { inboundText, isGroup, parseReply, plainText } = require('./messages');
const { strings } = require('./strings');

const MAX_NOTES = 5;

function createHub(opts) {
    const o = opts || {};
    const directory = o.directory;
    const s = strings(o.language);
    const log = o.log || { info() {}, warn() {}, debug() {} };
    const reactions = o.reactions !== false;
    const typingMs = o.typingIntervalMs || 3000;
    const setI = o.setInterval || setInterval;
    const clearI = o.clearInterval || clearInterval;
    const firstTurnHint = o.firstTurnHint !== false;

    const sessions = createSessions(o.store, { idleMs: o.idleMs, timeZone: o.timeZone, now: o.now });
    const listeners = new Set();
    const spaces = new Map();       // space id → space
    const handles = new Map();      // space id → sender handle
    const handleSpaces = new Map(); // handle → space, for notifications
    const lastInbound = new Map();  // space id → the last message the person wrote, for a reaction
    const notes = new Map();        // space id → texts sent without the agent
    const typing = new Map();       // space id → interval
    const told = new Set();         // groups that have had the notice
    let app = null;

    function startTyping(spaceId) {
        const space = spaces.get(spaceId);
        if (!space || typing.has(spaceId) || typeof space.startTyping !== 'function') return;
        // Fire and forget: a slow or failing typing signal never holds up the work. The bubble
        // dies after about five seconds by itself, so it is refreshed.
        const tick = () => { Promise.resolve().then(() => space.startTyping()).catch(() => {}); };
        tick();
        typing.set(spaceId, setI(tick, typingMs));
    }

    function stopTyping(spaceId) {
        const t = typing.get(spaceId);
        if (!t) return;
        clearI(t);
        typing.delete(spaceId);
        const space = spaces.get(spaceId);
        if (space && typeof space.stopTyping === 'function') Promise.resolve().then(() => space.stopTyping()).catch(() => {});
    }

    const turns = createTurns({
        windowMs: o.batchWindowMs,
        timeoutMs: o.turnTimeoutMs,
        setTimeout: o.setTimeout,
        clearTimeout: o.clearTimeout,
        onTurn: turn => { emitTurn(turn).catch(e => log.warn('Turn in ' + turn.spaceId + ' failed: ' + e.message)); },
        onTimeout: (spaceId, turnId) => {
            stopTyping(spaceId);
            log.warn('Turn ' + turnId + ' in ' + spaceId + ' got no answer in time');
        }
    });

    async function emitTurn(turn) {
        const { spaceId, turnId } = turn;
        const handle = handles.get(spaceId);
        const person = directory.personFor(handle);
        let session;
        try {
            session = await sessions.touch(spaceId);
        } catch (e) {
            turns.close(spaceId, turnId);
            throw e;
        }
        if (session.isNew && session.reason !== 'none') log.info('New session in ' + spaceId + ' (' + session.reason + ')');
        const parts = [];
        if (firstTurnHint && session.isNew) parts.push(reactions ? s.firstTurn + '\n' + s.reactionHint : s.firstTurn);
        const pending = notes.get(spaceId);
        if (pending && pending.length) {
            parts.push(s.notes(pending));
            notes.delete(spaceId);
        }
        if (turn.kind === 'initiated' && o.initiatedInstruction !== false) parts.push(s.initiated);
        parts.push(turn.text);
        const msg = Object.assign(turn.msg || {}, {
            payload: parts.join('\n\n'),
            sessionId: session.id,
            spectrum: {
                spaceId, turn: turnId, sender: handle || null, person,
                messageId: turn.messageId || null, initiated: turn.kind === 'initiated',
                newSession: session.isNew, platform: 'imessage'
            },
            jwtClaims: { sub: directory.subFor(person) || ('imessage:' + handle), name: person || handle, via: 'spectrum' }
        });
        if (!listeners.size) {
            turns.close(spaceId, turnId);
            log.warn('A turn in ' + spaceId + ' has no Spectrum In node to go to');
            return;
        }
        startTyping(spaceId);
        log.info('Turn ' + turnId + ' for ' + (person || 'an allowed handle') + (turn.kind === 'initiated' ? ' (automation)' : '')
            + (session.isNew ? ', new session' : ''));
        for (const l of listeners) l(msg);
    }

    async function handleInbound(space, message) {
        const picked = inboundText(message, s, reactions);
        if (!picked) return 'ignored';
        const sender = message.sender && message.sender.id;
        if (!sender || !directory.isAllowed(sender)) {
            log.warn('Refused a message from ' + (sender || '(unknown)'));
            return 'refused';
        }
        if (isGroup(space)) {
            if (!told.has(space.id)) {
                told.add(space.id);
                log.warn('Group ' + space.id + ' refused; told once');
                await send(space, s.groupNotice);
            }
            return 'group';
        }
        spaces.set(space.id, space);
        handles.set(space.id, sender);
        handleSpaces.set(sender, space);
        if (picked.kind === 'reaction') {
            // A tapback on the person's own message is not for the agent; waking it for that would
            // cost a run to answer a self-acknowledgement.
            if (!picked.onAgentMessage) return 'own-reaction';
            turns.add(space.id, picked.line);
            return 'reaction';
        }
        lastInbound.set(space.id, message);
        if (picked.line.trim() === '/nystart') {
            turns.discard(space.id);
            await sessions.end(space.id);
            lastInbound.delete(space.id);
            notes.delete(space.id);
            await send(space, s.reset);
            return 'reset';
        }
        turns.add(space.id, picked.line);
        return 'queued';
    }

    async function send(space, text) {
        return space.send(app.text(text));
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
        handles.set(space.id, handle);
        return space;
    }

    return {
        strings: s,
        directory,
        attach(a) { app = a; },
        detach() { app = null; },
        get connected() { return !!app; },
        listen(fn) { listeners.add(fn); return () => listeners.delete(fn); },
        get listenerCount() { return listeners.size; },
        handleInbound,

        // The agent's answer to a turn: a leading reaction marker, TYST, markdown — then sent in
        // the turn's thread. Closes the turn, so the next one can start, also when nothing is sent.
        async reply(spaceId, turnId, raw, opts2) {
            const space = spaces.get(spaceId);
            stopTyping(spaceId);
            const closed = turns.close(spaceId, turnId);
            if (!space) throw new Error('unknown space ' + spaceId);
            if (!app) throw new Error('not connected');
            const { react, text } = parseReply(raw);
            let reacted = null;
            // An initiated turn has no message of the person's to react on.
            if (react && !(opts2 && opts2.initiated)) {
                const target = lastInbound.get(spaceId);
                if (target && typeof target.react === 'function') {
                    await target.react(react).then(() => { reacted = react; }, e => log.warn('Could not react ' + react + ': ' + e.message));
                }
            }
            const out = text ? plainText(text) : '';
            if (out) await send(space, out);
            log.info('Answer to turn ' + turnId + ': ' + (out ? out.length + ' characters' : 'nothing sent')
                + (reacted ? ', reacted ' + reacted : '') + (closed ? '' : ' (after the turn had ended)'));
            return { spaceId, text: out, reacted, closed };
        },

        // A notification: text as written, to a name or an allowed handle, in the person's thread.
        // Remembered for the next turn, since the agent never saw it.
        async notify(to, text) {
            const handle = directory.resolveRecipient(to);
            if (!handle) {
                const e = new Error('unknown recipient: ' + to);
                e.statusCode = 404;
                throw e;
            }
            const space = await spaceForHandle(handle);
            await send(space, text);
            const list = notes.get(space.id) || [];
            list.push(text);
            if (list.length > MAX_NOTES) list.splice(0, list.length - MAX_NOTES);
            notes.set(space.id, list);
            log.info('Notification to ' + to + ': ' + text.length + ' characters');
            return { spaceId: space.id, text };
        },

        // A turn the automation starts in the person's ongoing session: it comes out of Spectrum In
        // like the person's own, marked initiated, and its answer is sent with reply().
        async initiate(to, text, msg) {
            const handle = directory.resolveRecipient(to);
            if (!handle) {
                const e = new Error('unknown recipient: ' + to);
                e.statusCode = 404;
                throw e;
            }
            const space = await spaceForHandle(handle);
            turns.initiate(space.id, { text, msg });
            return { spaceId: space.id };
        },

        prune: () => sessions.prune(),
        stop() {
            turns.stop();
            for (const id of [...typing.keys()]) stopTyping(id);
            listeners.clear();
            app = null;
        }
    };
}

module.exports = { createHub };
