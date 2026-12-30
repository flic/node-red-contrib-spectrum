'use strict';

const assert = require('node:assert');
const { createHub } = require('../lib/hub');
const { createDirectory } = require('../lib/people');
const { manualClock, fakeApp, fakeSpace, fakeMessage } = require('./helpers');

const FREDRIK = '+46701111111';
const PEGGY = '+46702222222';

function setup(opts) {
    const clock = manualClock();
    const app = fakeApp();
    const warnings = [];
    const hub = createHub(Object.assign({
        directory: createDirectory({ people: `fredrik=${FREDRIK}\npeggy=${PEGGY}` }),
        now: clock.now, setInterval: clock.setInterval, clearInterval: clock.clearInterval,
        setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
        log: { info() {}, warn: m => warnings.push(m), debug() {} }
    }, opts));
    hub.attach(app);
    const out = [];
    hub.listen(m => out.push(m));
    return { clock, app, hub, out, warnings };
}

const text = t => ({ type: 'text', text: t });
const flush = () => new Promise(r => setImmediate(r));

describe('lib/hub', function () {
    it('gives one message per inbound message, at once, with ids only and the person', async function () {
        const { hub, out } = setup();
        const space = fakeSpace('any;-;' + FREDRIK);
        const m1 = fakeMessage(FREDRIK, text('hej'));
        assert.strictEqual(await hub.handleInbound(space, m1), 'message');
        assert.strictEqual(await hub.handleInbound(space, fakeMessage(FREDRIK, text('en till'))), 'message');
        assert.deepStrictEqual(out.map(m => m.payload), ['hej', 'en till']);
        assert.deepStrictEqual(out[0].spectrum, { event: 'message', spaceId: space.id, messageId: m1.id, sender: FREDRIK,
            person: 'fredrik', isGroup: false, platform: 'imessage', service: null });
        // Nothing of a conversation: no session, no claims, no turn.
        assert.deepStrictEqual(Object.keys(out[0]), ['payload', 'spectrum']);
    });

    it('says which service the message came by, null when Spectrum does not', async function () {
        const { hub, out } = setup();
        const space = fakeSpace('any;-;' + FREDRIK);
        for (const service of ['iMessage', 'SMS', 'RCS', 'unknown', undefined]) {
            const m = fakeMessage(FREDRIK, text('hej'));
            m.sender = Object.assign({}, m.sender, { service });
            await hub.handleInbound(space, m);
        }
        assert.deepStrictEqual(out.map(m => m.spectrum.service), ['iMessage', 'SMS', 'RCS', 'unknown', null]);
    });

    it('refuses unknown senders silently, leaves groups out unless passed on, and passes them on marked', async function () {
        const { hub, out, warnings } = setup();
        assert.strictEqual(await hub.handleInbound(fakeSpace('any;-;+46709999999'), fakeMessage('+46709999999', text('hej'))), 'refused');
        const group = fakeSpace('any;+;chat1', { type: 'group' });
        assert.strictEqual(await hub.handleInbound(group, fakeMessage(FREDRIK, text('hej alla'))), 'group');
        assert.strictEqual(await hub.handleInbound(group, fakeMessage(FREDRIK, text('igen'))), 'group');
        assert.deepStrictEqual([out.length, group.sent, warnings.filter(w => /group/.test(w)).length], [0, [], 1]);

        const forward = setup({ groups: 'forward' });
        assert.strictEqual(await forward.hub.handleInbound(group, fakeMessage(FREDRIK, text('hej alla'))), 'message');
        assert.strictEqual(forward.out[0].spectrum.isGroup, true);
    });

    it('passes tapbacks on what the flow sent as text with the emoji, and leaves out those on the person\'s own', async function () {
        const { hub, out } = setup();
        const space = fakeSpace('any;-;' + FREDRIK);
        const target = { direction: 'outbound', content: text('Ska jag starta om web?') };
        assert.strictEqual(await hub.handleInbound(space, fakeMessage(FREDRIK, { type: 'reaction', emoji: '👍', target })), 'reaction');
        assert.strictEqual(out[0].payload, '👍 [reaction to: "Ska jag starta om web?"]');
        assert.deepStrictEqual([out[0].spectrum.event, out[0].spectrum.emoji], ['reaction', '👍']);
        const own = { direction: 'inbound', content: text('hej') };
        assert.strictEqual(await hub.handleInbound(space, fakeMessage(FREDRIK, { type: 'reaction', emoji: '❤️', target: own })), 'own-reaction');
        assert.strictEqual(out.length, 1);
    });

    it('sends text in a thread, reacts on the message or the person\'s last written one, and stops typing', async function () {
        const { hub, clock } = setup();
        const space = fakeSpace('any;-;' + FREDRIK);
        const written = fakeMessage(FREDRIK, text('hej'));
        await hub.handleInbound(space, written);
        const tap = fakeMessage(FREDRIK, { type: 'reaction', emoji: '👍', target: { direction: 'outbound', content: text('x') } });
        await hub.handleInbound(space, tap);

        assert.strictEqual(hub.typing(space.id, true), true);
        clock.advance(7000);
        await flush();
        assert.deepStrictEqual(space.typing, ['start', 'start', 'start']);
        await hub.react(space.id, tap.id, '❤️');
        assert.deepStrictEqual([written.reactions, tap.reactions], [['❤️'], []]);
        await hub.send(space.id, 'Hej!');
        await flush();
        assert.deepStrictEqual(space.sent, ['Hej!']);
        assert.strictEqual(space.typing.at(-1), 'stop');
        await assert.rejects(hub.send('nope', 'x'), e => e.statusCode === 404);
    });

    it('streams status lines and then the answer as one message, the typing indicator going on', async function () {
        const { hub, clock } = setup();
        const space = fakeSpace('any;-;' + FREDRIK);
        await hub.handleInbound(space, fakeMessage(FREDRIK, text('vad spelas?')));
        hub.typing(space.id, true);
        assert.strictEqual(hub.progress(space.id, '🔧 Kollar vad som spelas hemma.'), true);
        await flush();
        assert.strictEqual(hub.progress(space.id, '🔧 Söker i Spotify. '), true);
        await flush();
        assert.deepStrictEqual(space.streamed, [['🔧 Kollar vad som spelas hemma.\n', '🔧 Söker i Spotify.\n']]);
        assert.deepStrictEqual(space.sent, []);
        clock.advance(4000);
        assert.notStrictEqual(space.typing.at(-1), 'stop');
        assert.deepStrictEqual(await hub.send(space.id, 'Pausad i köket.'), { spaceId: space.id, streamed: true });
        assert.deepStrictEqual(space.sent, ['🔧 Kollar vad som spelas hemma.\n🔧 Söker i Spotify.\n\nPausad i köket.']);
        await flush();
        assert.strictEqual(space.typing.at(-1), 'stop');
        assert.strictEqual(clock.pending(), 0);
        // The next answer, without lines, is a message as before.
        await hub.send(space.id, 'Hej!');
        assert.deepStrictEqual(space.sent.at(-1), 'Hej!');
        assert.strictEqual(space.streamed.length, 1);
    });

    it('closes a status message with its lines when the turn ends without text, or after six minutes', async function () {
        const { hub, clock } = setup();
        const space = fakeSpace('any;-;' + FREDRIK);
        await hub.handleInbound(space, fakeMessage(FREDRIK, text('hej')));
        hub.progress(space.id, 'Kollar.');
        await flush();
        hub.typing(space.id, false);
        await flush(); await flush();
        assert.deepStrictEqual(space.sent, ['Kollar.\n']);

        hub.progress(space.id, 'Kollar igen.');
        await flush();
        clock.advance(6 * 60 * 1000 + 1);
        await flush(); await flush();
        assert.deepStrictEqual(space.sent, ['Kollar.\n', 'Kollar igen.\n']);
        assert.strictEqual(clock.pending(), 0);
        assert.strictEqual(hub.progress('unknown', 'x'), false);
        assert.strictEqual(hub.progress(space.id, '  '), false);
    });

    it('sends the answer on its own when the status message failed', async function () {
        const { hub, warnings } = setup();
        let first = true;
        const space = fakeSpace('any;-;' + FREDRIK);
        const send = space.send;
        space.send = async c => { if (first) { first = false; throw new Error('boom'); } return send(c); };
        await hub.handleInbound(space, fakeMessage(FREDRIK, text('hej')));
        hub.progress(space.id, 'Kollar.');
        await flush();
        assert.deepStrictEqual(await hub.send(space.id, 'Svaret.'), { spaceId: space.id });
        assert.deepStrictEqual(space.sent, ['Svaret.']);
        assert.match(warnings[0], /Status message .* failed: boom/);
    });

    it('stops a typing indicator no one stops, after six minutes', async function () {
        const { hub, clock } = setup();
        const space = fakeSpace('any;-;' + FREDRIK);
        await hub.handleInbound(space, fakeMessage(FREDRIK, text('hej')));
        hub.typing(space.id, true);
        clock.advance(7 * 60 * 1000);
        await flush();
        assert.strictEqual(space.typing.at(-1), 'stop');
        assert.strictEqual(clock.pending(), 0);
    });

    it('sends a notification to a name in the person\'s thread, and refuses an unknown one', async function () {
        const { hub, app } = setup();
        const space = fakeSpace('any;-;' + PEGGY);
        await hub.handleInbound(space, fakeMessage(PEGGY, text('hej')));
        const r = await hub.notify('peggy', 'Tvätten är klar.');
        assert.deepStrictEqual(r, { spaceId: space.id, person: 'peggy', text: 'Tvätten är klar.' });
        assert.deepStrictEqual(space.sent, ['Tvätten är klar.']);
        // A person who has not written yet: the thread is looked up from the handle.
        const f = await hub.notify('fredrik', 'Hej');
        assert.strictEqual(f.spaceId, 'any;-;' + FREDRIK);
        assert.deepStrictEqual(app.created.get(FREDRIK).sent, ['Hej']);
        await assert.rejects(hub.notify('okänd', 'x'), e => e.statusCode === 404);
    });
});
