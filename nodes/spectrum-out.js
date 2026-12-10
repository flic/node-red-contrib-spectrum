'use strict';
// Spectrum Out: sends an answer in the thread of the turn it belongs to (msg.spectrum, from
// Spectrum In), or a notification to a person (msg.to). The output is the delivery, with
// msg.statusCode set, so it can go straight to an HTTP response.

module.exports = function (RED) {
    function SpectrumOut(config) {
        RED.nodes.createNode(this, config);
        const node = this;
        const cfg = RED.nodes.getNode(config.spectrum);
        const maxChars = Number(config.maxChars) > 0 ? Number(config.maxChars) : 2000;
        const dedupMs = Number(config.dedupSeconds) > 0 ? Number(config.dedupSeconds) * 1000 : 0;
        const seen = new Map();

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
                    // A number is a fine message ("24.01"); anything else is not text.
                    const p = msg.payload;
                    const text = typeof p === 'string' ? p.trim() : (typeof p === 'number' && Number.isFinite(p) ? String(p) : null);
                    if (text === null) return answer(400, { error: 'msg.payload must be text or a number, not ' + typeof p });
                    if (!text) return answer(400, { error: 'msg.payload is empty' });
                    if (text.length > maxChars) return answer(413, { error: 'longer than ' + maxChars + ' characters' });
                    if (duplicate(to, text)) return answer(200, { ok: true, deduped: true, to });
                    if (!hub.connected) return answer(503, { error: 'Spectrum is not connected' });
                    const r = await hub.notify(to, text);
                    return answer(200, { ok: true, to, space: r.spaceId, text: r.text });
                }
                if (sp && sp.spaceId) {
                    const raw = msg.payload === undefined || msg.payload === null ? '' : msg.payload;
                    if (typeof raw !== 'string') {
                        hub.reply(sp.spaceId, sp.turn, '', sp).catch(() => {});
                        return answer(400, { error: 'msg.payload must be the answer as text, not ' + typeof raw });
                    }
                    const r = await hub.reply(sp.spaceId, sp.turn, raw, sp);
                    if (!r.closed) node.debug('Answer for turn ' + sp.turn + ' came after the turn had ended');
                    return answer(200, { ok: true, to: sp.person || sp.sender, space: r.spaceId, text: r.text, reacted: r.reacted || undefined });
                }
                return answer(400, { error: 'nothing to send to: set msg.to, or keep msg.spectrum from Spectrum In' });
            } catch (e) {
                node.warn('Spectrum Out: ' + e.message);
                return answer(e.statusCode || 502, { error: e.message, to: to || undefined });
            }
        });

        node.on('close', () => unstate());
    }

    RED.nodes.registerType('ftb-spectrum-out', SpectrumOut);
};
