'use strict';
// Spectrum Out: sends to iMessage.
//   msg.to                    a notification to a person (a name, or a handle on the allowlist);
//   msg.spectrum.spaceId      text in that thread — the one a message from Spectrum In came from;
//   msg.reaction.emoji        a tapback on msg.spectrum.messageId (or the person's last message);
//   msg.typing true / false   the typing indicator in the thread, and nothing else;
//   msg.topic 'progress'      a status line while an agent works (0.4.0): node-red-contrib-agents'
//                             progress output, which carries the turn's msg.spectrum. The lines
//                             and then the answer make one streamed message (lib/hub.js).
// A status line with nowhere to go is passed over quietly (0.4.1): it belongs to another way out, a
// dispatcher of node-red-contrib-agents that owns the question, say, which sends it on itself.
// Anything sent in a thread stops its typing indicator, an empty answer too. The output is the
// delivery, with msg.statusCode set, so it can go straight to an HTTP response; a message that only
// switches the typing indicator has none.

const { plainText } = require('../lib/messages');

module.exports = function (RED) {
    function SpectrumOut(config) {
        RED.nodes.createNode(this, config);
        const node = this;
        const cfg = RED.nodes.getNode(config.spectrum);
        const maxChars = Number(config.maxChars) > 0 ? Number(config.maxChars) : 2000;
        const dedupMs = Number(config.dedupSeconds) > 0 ? Number(config.dedupSeconds) * 1000 : 0;
        const plain = config.plainText !== false;
        const statusLines = config.progress !== false;
        const prefix = typeof config.progressPrefix === 'string' ? config.progressPrefix.trim() : '🔧';
        const seen = new Map();
        let passed = 0;

        if (!cfg || !cfg.hub) {
            node.status({ fill: 'red', shape: 'ring', text: 'no Spectrum configuration' });
            node.on('input', (msg, send, done) => done(new Error('no Spectrum configuration')));
            return;
        }
        const hub = cfg.hub;
        const unstate = cfg.onState(st => node.status(st));

        // Against retries: a flow that sends the same notification twice within the window sends
        // it once. Off by default — a lost notification is worse than a double one.
        function duplicate(to, text) {
            if (!dedupMs) return false;
            const now = Date.now();
            for (const [k, at] of seen) if (now - at > dedupMs) seen.delete(k);
            const key = to + '\u0000' + text;
            if (seen.has(key)) return true;
            seen.set(key, now);
            return false;
        }

        // A number is a fine message ("24.01"); anything else that is not text is not.
        const textOf = p => typeof p === 'string' ? p.trim() : (typeof p === 'number' && Number.isFinite(p) ? String(p) : null);

        node.on('input', async (msg, send, done) => {
            const answer = (code, payload) => {
                msg.statusCode = code;
                msg.payload = payload;
                send(msg);
                done();
            };
            const to = typeof msg.to === 'string' ? msg.to.trim() : '';
            const sp = msg.spectrum && typeof msg.spectrum === 'object' ? msg.spectrum : null;
            try {
                if (to) {
                    // Plain text applies to a notification as to an answer (0.3.0): iMessage renders
                    // neither, and a notification is as often written by a model.
                    const given = textOf(msg.payload);
                    if (given === null) return answer(400, { error: 'msg.payload must be text or a number, not ' + typeof msg.payload });
                    const text = given && plain ? plainText(given) : given;
                    if (!text) return answer(400, { error: 'msg.payload is empty' });
                    if (text.length > maxChars) return answer(413, { error: 'longer than ' + maxChars + ' characters' });
                    if (duplicate(to, text)) return answer(200, { ok: true, deduped: true, to });
                    if (!hub.connected) return answer(503, { error: 'Spectrum is not connected' });
                    const r = await hub.notify(to, text);
                    return answer(200, { ok: true, to, person: r.person || undefined, space: r.spaceId, text: r.text });
                }
                if ((!sp || !sp.spaceId) && msg.topic === 'progress') {
                    passed += 1;
                    node.status({ fill: 'grey', shape: 'ring', text: passed + ' status line' + (passed === 1 ? '' : 's') + ' without a thread, passed over' });
                    return done();
                }
                if (!sp || !sp.spaceId) return answer(400, { error: 'nothing to send to: set msg.to, or keep msg.spectrum from Spectrum In' });

                // A status line has no output, as the typing indicator has none: it is not an answer,
                // and an HTTP Response after this node must not answer twice.
                if (msg.topic === 'progress') {
                    const line = textOf(msg.payload);
                    if (statusLines && line) hub.progress(sp.spaceId, (prefix ? prefix + ' ' : '') + (plain ? plainText(line) : line));
                    return done();
                }

                const hasPayload = msg.payload !== undefined && msg.payload !== null;
                const emoji = msg.reaction && typeof msg.reaction.emoji === 'string' ? msg.reaction.emoji : null;
                if (typeof msg.typing === 'boolean' && !hasPayload && !emoji) {
                    hub.typing(sp.spaceId, msg.typing);
                    return done();
                }
                const raw = hasPayload ? textOf(msg.payload) : '';
                if (raw === null) {
                    hub.typing(sp.spaceId, false);
                    return answer(400, { error: 'msg.payload must be text, not ' + typeof msg.payload });
                }
                let reacted = null;
                if (emoji) {
                    await hub.react(sp.spaceId, sp.messageId, emoji)
                        .then(() => { reacted = emoji; }, e => node.warn('Could not react ' + emoji + ': ' + e.message));
                }
                const text = raw && plain ? plainText(raw) : raw;
                if (text) await hub.send(sp.spaceId, text);
                else hub.typing(sp.spaceId, false);
                node.log('Answer to ' + (sp.person || 'a thread') + ': ' + (text ? text.length + ' characters' : 'nothing sent')
                    + (reacted ? ', reacted ' + reacted : ''));
                return answer(200, { ok: true, to: sp.person || sp.sender, space: sp.spaceId, text, reacted: reacted || undefined });
            } catch (e) {
                node.warn('Spectrum Out: ' + e.message);
                if (sp && sp.spaceId) hub.typing(sp.spaceId, false);
                return answer(e.statusCode || 502, { error: e.message, to: to || undefined });
            }
        });

        node.on('close', () => unstate());
    }

    RED.nodes.registerType('ftb-spectrum-out', SpectrumOut);
};
