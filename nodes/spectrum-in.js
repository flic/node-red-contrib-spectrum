'use strict';
// Spectrum In: one message per inbound iMessage from an allowed sender — text, a quoted reply, or a
// tapback on something the flow sent — as text in payload, with the ids and the structured fields
// in msg.spectrum. Turns, batching, sessions and memory are the flow's: node-red-contrib-agents'
// Conversation In, for one.

module.exports = function (RED) {
    function SpectrumIn(config) {
        RED.nodes.createNode(this, config);
        const node = this;
        const cfg = RED.nodes.getNode(config.spectrum);
        if (!cfg || !cfg.hub) {
            node.status({ fill: 'red', shape: 'ring', text: 'no Spectrum configuration' });
            return;
        }
        const hub = cfg.hub;
        if (hub.listenerCount > 0) node.warn('More than one Spectrum In uses this configuration: each message goes to all of them');
        const unlisten = hub.listen(msg => node.send(msg));
        const unstate = cfg.onState(st => node.status(st));
        node.on('close', () => { unlisten(); unstate(); });
    }

    RED.nodes.registerType('ftb-spectrum-in', SpectrumIn);
};
