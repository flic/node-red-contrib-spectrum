'use strict';
// Spectrum (config): one connection to a Spectrum Cloud project for iMessage, and the bridge on top
// of it (lib/hub.js): who may write, and the spaces and messages the flow refers to by id. Spectrum
// In and Spectrum Out nodes use it. Turns, sessions and memory are the flow's.
//
// Only one connection per project may run anywhere: Spectrum delivers every inbound message to
// each app connected to the project, and each would answer. Hence Connect, which is off until the
// flow is ready (and is the switch to turn it off again), and a warning when two config nodes in
// this Node-RED share a project.

const { createHub } = require('../lib/hub');
const { createDirectory } = require('../lib/people');
const { resolveEnv } = require('../lib/env');
const { connect: realConnect } = require('../lib/connect');

const RETRY_MIN_MS = 5000;
const RETRY_MAX_MS = 5 * 60 * 1000;
const projects = new Map(); // project id → config node id

let connector = realConnect;

module.exports = function (RED) {
    function SpectrumConfig(config) {
        RED.nodes.createNode(this, config);
        const node = this;
        const creds = node.credentials || {};
        const stateListeners = new Set();
        let state = { fill: 'grey', shape: 'ring', text: 'not connected' };
        let closed = false;
        let app = null;
        let retryTimer = null;
        let wake = null;

        const setState = st => {
            state = st;
            for (const l of stateListeners) l(st);
        };
        node.onState = fn => { stateListeners.add(fn); fn(state); return () => stateListeners.delete(fn); };

        let directory;
        try {
            directory = createDirectory({
                people: resolveEnv(RED, node, config.people),
                allow: resolveEnv(RED, node, config.allow)
            });
        } catch (e) {
            node.error('Spectrum "' + (config.name || node.id) + '": People: ' + e.message);
            setState({ fill: 'red', shape: 'ring', text: 'People: ' + e.message });
            directory = createDirectory({});
        }

        const hub = createHub({
            directory,
            language: config.language || 'sv',
            reactions: config.reactions !== false,
            groups: config.groups === 'forward' ? 'forward' : 'ignore',
            log: { info: m => node.log(m), warn: m => node.warn(m), debug: m => node.debug(m) }
        });
        node.hub = hub;

        const projectId = resolveEnv(RED, node, creds.projectId).trim();
        const projectSecret = resolveEnv(RED, node, creds.projectSecret);

        if (config.connect !== true) {
            setState({ fill: 'grey', shape: 'ring', text: 'Connect is off' });
        } else if (!projectId || !projectSecret) {
            setState({ fill: 'red', shape: 'ring', text: 'project id or secret missing' });
            node.error('Spectrum "' + (config.name || node.id) + '": project id or secret missing');
        } else if (projects.has(projectId) && projects.get(projectId) !== node.id) {
            // Two connections to one project answer every message twice.
            setState({ fill: 'red', shape: 'ring', text: 'project already connected by another config node' });
            node.error('Spectrum: project ' + projectId + ' is already used by config node ' + projects.get(projectId) + ' — not connecting');
        } else {
            projects.set(projectId, node.id);
            if (!directory.size) node.warn('Spectrum: no one is allowed — every message will be refused');
            void run();
        }

        async function run() {
            let delay = RETRY_MIN_MS;
            while (!closed) {
                const started = Date.now();
                try {
                    setState({ fill: 'yellow', shape: 'ring', text: 'connecting' });
                    app = await connector({ projectId, projectSecret, logLevel: config.logLevel || undefined });
                    if (closed) break;
                    hub.attach(app);
                    setState({ fill: 'green', shape: 'dot', text: 'connected' });
                    node.log('Spectrum connected — ' + directory.size + ' allowed handle(s)');
                    for await (const [space, message] of app.messages) {
                        if (closed) break;
                        try {
                            await hub.handleInbound(space, message);
                        } catch (e) {
                            node.warn('Spectrum: an inbound message failed: ' + e.message);
                        }
                    }
                    if (!closed) node.warn('Spectrum: the message stream ended; reconnecting');
                } catch (e) {
                    if (closed) break;
                    node.error('Spectrum: ' + e.message);
                    setState({ fill: 'red', shape: 'ring', text: String(e.message).slice(0, 60) });
                }
                hub.detach();
                const old = app;
                app = null;
                if (old) await Promise.resolve().then(() => old.stop()).catch(() => {});
                if (closed) break;
                // A connection that held for a while starts the backoff over.
                if (Date.now() - started > RETRY_MAX_MS) delay = RETRY_MIN_MS;
                await new Promise(res => { wake = res; retryTimer = setTimeout(res, delay); });
                delay = Math.min(delay * 2, RETRY_MAX_MS);
            }
        }

        node.on('close', function (removed, done) {
            closed = true;
            if (retryTimer) clearTimeout(retryTimer);
            if (wake) wake();
            if (projects.get(projectId) === node.id) projects.delete(projectId);
            hub.stop();
            const old = app;
            app = null;
            setState({ fill: 'grey', shape: 'ring', text: 'stopped' });
            stateListeners.clear();
            Promise.resolve(old && old.stop()).catch(() => {}).then(() => done());
        });
    }

    RED.nodes.registerType('ftb-spectrum', SpectrumConfig, {
        credentials: {
            projectId: { type: 'text' },
            projectSecret: { type: 'password' }
        }
    });
};

// For tests: a connector that returns a fake app instead of Spectrum Cloud.
module.exports.setConnector = fn => { connector = fn || realConnect; };
