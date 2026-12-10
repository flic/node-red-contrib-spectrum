'use strict';
// Spectrum In: one message per turn of a conversation — the person's batched lines, or a turn the
// automation started through this node's input. Wire it to the agent; wire the agent's answer to
// Spectrum Out, which closes the turn.

module.exports = function (RED) {
    function SpectrumIn(config) {
        RED.nodes.createNode(this, config);
        const node = this;
        const cfg = RED.nodes.getNode(config.spectrum);
        if (!cfg || !cfg.hub) {
            node.status({ fill: 'red', shape: 'ring', text: 'no Spectrum configuration' });
            node.on('input', (msg, send, done) => done(new Error('no Spectrum configuration')));
            return;
        }
        const hub = cfg.hub;
        if (hub.listenerCount > 0) node.warn('More than one Spectrum In uses this configuration: each turn goes to all of them');
        const unlisten = hub.listen(msg => node.send(msg));
        const unstate = cfg.onState(st => node.status(st));

        // { to, payload }: a turn in the person's ongoing session, written by the agent for them.
        // Errors go to a Catch node with msg.statusCode set, for an HTTP response.
        node.on('input', async (msg, send, done) => {
            const to = typeof msg.to === 'string' ? msg.to.trim() : '';
            const text = typeof msg.payload === 'string' ? msg.payload.trim() : '';
            const fail = (code, message) => { msg.statusCode = code; done(new Error(message)); };
            if (!to) return fail(400, 'msg.to is missing: the name of the person');
            if (!text) return fail(400, 'msg.payload must be the event as text, for the agent to write a message from');
            if (!hub.connected) return fail(503, 'Spectrum is not connected');
            try {
                // The answer goes back as a reply in the turn's thread; a msg.to left on it would
                // make Spectrum Out send it as a notification instead.
                delete msg.to;
                await hub.initiate(to, text, msg);
                done();
            } catch (e) {
                fail(e.statusCode || 502, e.message);
            }
        });

        node.on('close', () => { unlisten(); unstate(); });
    }

    RED.nodes.registerType('ftb-spectrum-in', SpectrumIn);
};
