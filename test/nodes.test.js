'use strict';
// The three nodes against a stub RED and a fake connector: connecting only with Connect on, one
// project per config node, a message from In through the flow to Out, the typing indicator and
// tapbacks, and notifications with status codes for an HTTP response.

const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const configModule = require('../nodes/spectrum');
const inModule = require('../nodes/spectrum-in');
const outModule = require('../nodes/spectrum-out');
const { fakeApp, fakeSpace, fakeMessage, tick } = require('./helpers');

const FREDRIK = '+46701111111';

function makeRED() {
    const types = {};
    const nodes = new Map();
    return {
        types, nodes,
        util: { getSetting: (node, name) => ({ PEOPLE: `fredrik=${FREDRIK}`, PID: 'proj-1', SECRET: 's3' })[name] },
        nodes: {
            createNode(node, cfg) {
                Object.assign(node, new EventEmitter());
                Object.setPrototypeOf(node, EventEmitter.prototype);
                EventEmitter.call(node);
                node.id = cfg.id;
                node.credentials = cfg.credentials;
                node.status = s => { node._status = s; };
                node.warn = m => { (node._warnings = node._warnings || []).push(m); };
                node.error = m => { (node._errors = node._errors || []).push(m); };
                node.log = () => {}; node.debug = () => {};
                const data = new Map();
                node.context = () => ({
                    get: (k, store, cb) => setImmediate(() => cb(null, data.get(k))),
                    set: (k, v, store, cb) => { if (v === undefined) data.delete(k); else data.set(k, v); setImmediate(() => cb(null)); },
                    keys: (store, cb) => setImmediate(() => cb(null, [...data.keys()]))
                });
                node.send = m => { (node._sent = node._sent || []).push(m); };
                nodes.set(cfg.id, node);
            },
            registerType(name, ctor) { types[name] = ctor; },
            getNode: id => nodes.get(id)
        }
    };
}

function load(RED) {
    configModule(RED);
    inModule(RED);
    outModule(RED);
    const make = (type, cfg) => { const n = {}; RED.types[type].call(n, cfg); return n; };
    return { make };
}

// Sends a message to a node's input and waits for done.
function input(node, msg) {
    return new Promise((resolve, reject) => {
        const sent = [];
        node.emit('input', msg, m => sent.push(m), err => (err ? reject(Object.assign(err, { msg })) : resolve(sent)));
    });
}

const close = node => new Promise(res => node.emit('close', false, res));

describe('nodes', function () {
    let app;
    let connects;
    beforeEach(function () {
        app = fakeApp();
        connects = [];
        configModule.setConnector(async opts => { connects.push(opts); return app; });
    });
    afterEach(function () { configModule.setConnector(null); });

    const base = { id: 'cfg', people: '${PEOPLE}', credentials: { projectId: '${PID}', projectSecret: '${SECRET}' } };

    it('does not connect with Connect off', async function () {
        const RED = makeRED();
        const { make } = load(RED);
        const cfg = make('ftb-spectrum', base);
        const inNode = make('ftb-spectrum-in', { id: 'in', spectrum: 'cfg' });
        await tick();
        assert.strictEqual(connects.length, 0);
        assert.strictEqual(inNode._status.text, 'Connect is off');
        const outNode = make('ftb-spectrum-out', { id: 'out', spectrum: 'cfg' });
        assert.strictEqual((await input(outNode, { to: 'fredrik', payload: 'x' }))[0].statusCode, 503);
        await close(cfg);
    });

    it('connects with Connect on, and refuses a second config node for the same project', async function () {
        const RED = makeRED();
        const { make } = load(RED);
        const cfg = make('ftb-spectrum', Object.assign({}, base, { connect: true }));
        await tick();
        assert.deepStrictEqual(connects, [{ projectId: 'proj-1', projectSecret: 's3', logLevel: undefined }]);
        const second = make('ftb-spectrum', Object.assign({}, base, { id: 'cfg2', connect: true }));
        await tick();
        assert.strictEqual(connects.length, 1);
        assert.match(second._errors[0], /already used by config node cfg/);
        await close(second);
        await close(cfg);
        assert.strictEqual(app.stopped, 1);
    });

    it('carries a message from In through the flow to Out, which answers in the thread', async function () {
        const RED = makeRED();
        const { make } = load(RED);
        const cfg = make('ftb-spectrum', Object.assign({}, base, { connect: true }));
        const inNode = make('ftb-spectrum-in', { id: 'in', spectrum: 'cfg' });
        const outNode = make('ftb-spectrum-out', { id: 'out', spectrum: 'cfg' });
        await tick();
        assert.strictEqual(inNode._status.text, 'connected');
        const space = fakeSpace('any;-;' + FREDRIK);
        const written = fakeMessage(FREDRIK, { type: 'text', text: 'hej' });
        app.messages.push([space, written]);
        for (let i = 0; i < 10 && !inNode._sent; i++) await new Promise(r => setTimeout(r, 5));
        const m = inNode._sent[0];
        assert.strictEqual(m.payload, 'hej');
        assert.strictEqual(m.spectrum.person, 'fredrik');
        // A bridge: no claims, no session.
        assert.deepStrictEqual([m.jwtClaims, m.sessionId], [undefined, undefined]);
        // A clone, as Node-RED makes on a wire, keeps it whole.
        const passed = () => JSON.parse(JSON.stringify(m));

        assert.deepStrictEqual(await input(outNode, Object.assign(passed(), { typing: true, payload: undefined })), []);
        assert.deepStrictEqual(space.typing, ['start']);
        const sent = await input(outNode, Object.assign(passed(), { payload: '**Hej** Fredrik', reaction: { emoji: '👍' } }));
        assert.deepStrictEqual(space.sent, ['Hej Fredrik']);
        assert.deepStrictEqual(written.reactions, ['👍']);
        assert.strictEqual(space.typing.at(-1), 'stop');
        assert.strictEqual(sent[0].statusCode, 200);
        assert.deepStrictEqual(sent[0].payload, { ok: true, to: 'fredrik', space: space.id, text: 'Hej Fredrik', reacted: '👍' });

        // Plain text off: the answer goes as written. An empty answer sends nothing.
        const raw = make('ftb-spectrum-out', { id: 'raw', spectrum: 'cfg', plainText: false });
        await input(raw, Object.assign(passed(), { payload: '**ja**' }));
        assert.strictEqual(space.sent.at(-1), '**ja**');
        assert.strictEqual((await input(outNode, Object.assign(passed(), { payload: '' })))[0].payload.text, '');
        assert.strictEqual(space.sent.length, 2);
        assert.strictEqual((await input(outNode, { payload: 'x' }))[0].statusCode, 400);

        // Status lines through one node, the answer through another: one bubble, prefixed, plain.
        const status = make('ftb-spectrum-out', { id: 'status', spectrum: 'cfg' });
        const quiet = make('ftb-spectrum-out', { id: 'quiet', spectrum: 'cfg', progress: false });
        assert.deepStrictEqual(await input(status, Object.assign(passed(), { topic: 'progress', payload: 'Söker i **Spotify**' })), []);
        assert.deepStrictEqual(await input(quiet, Object.assign(passed(), { topic: 'progress', payload: 'tyst' })), []);
        // A status line without a thread belongs to another way out (0.4.1): passed over, no 400.
        assert.deepStrictEqual(await input(status, { topic: 'progress', payload: 'Docker: Använder list_containers' }), []);
        await tick();
        await input(outNode, Object.assign(passed(), { payload: 'Klart.' }));
        assert.strictEqual(space.sent.at(-1), '🔧 Söker i Spotify\n\nKlart.');
        assert.strictEqual(space.sent.length, 3);
        await close(cfg);
    });

    it('sends notifications with status codes for an HTTP response', async function () {
        const RED = makeRED();
        const { make } = load(RED);
        const cfg = make('ftb-spectrum', Object.assign({}, base, { connect: true }));
        const outNode = make('ftb-spectrum-out', { id: 'out', spectrum: 'cfg', maxChars: 20, dedupSeconds: 60 });
        await tick();
        const ok = (await input(outNode, { to: 'fredrik', payload: 24.01 }))[0];
        assert.strictEqual(ok.statusCode, 200);
        assert.deepStrictEqual(app.created.get(FREDRIK).sent, ['24.01']);
        assert.strictEqual((await input(outNode, { to: 'fredrik', payload: 24.01 }))[0].payload.deduped, true);
        assert.strictEqual((await input(outNode, { to: 'okänd', payload: 'x' }))[0].statusCode, 404);
        assert.strictEqual((await input(outNode, { to: 'fredrik', payload: 'x'.repeat(21) }))[0].statusCode, 413);
        assert.strictEqual((await input(outNode, { to: 'fredrik', payload: { a: 1 } }))[0].statusCode, 400);
        assert.strictEqual((await input(outNode, { payload: 'x' }))[0].statusCode, 400);
        // Plain text applies to notifications too (0.3.0), before the length check; off, as written.
        assert.strictEqual((await input(outNode, { to: 'fredrik', payload: '## Klart\n**ok**' }))[0].payload.text, 'Klart\nok');
        const rawN = make('ftb-spectrum-out', { id: 'raw-n', spectrum: 'cfg', plainText: false });
        await input(rawN, { to: 'fredrik', payload: '**rå**' });
        assert.deepStrictEqual(app.created.get(FREDRIK).sent.slice(-2), ['Klart\nok', '**rå**']);
        assert.strictEqual((await input(outNode, { to: 'fredrik', payload: '```\n```' }))[0].statusCode, 400);
        await close(cfg);
    });

    it('reconnects when the stream ends', async function () {
        this.timeout(8000);
        const RED = makeRED();
        const { make } = load(RED);
        const cfg = make('ftb-spectrum', Object.assign({}, base, { connect: true }));
        await tick();
        const first = app;
        app = fakeApp();
        first.messages.end();
        await new Promise(r => setTimeout(r, 5200));
        assert.strictEqual(connects.length, 2);
        assert.ok(cfg._warnings.some(w => /stream ended/.test(w)));
        await close(cfg);
    });
});
