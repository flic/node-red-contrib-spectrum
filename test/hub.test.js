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
            person: 'fredrik', isGroup: false, platform: 'imessage' });
        // Nothing of a conversation: no session, no claims, no turn.
        assert.deepStrictEqual(Object.keys(out[0]), ['payload', 'spectrum']);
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
        assert.match(out[0].payload, /^\[reaktion\] Personen satte 👍 \(tumme upp[^)]*\) på ditt meddelande: "Ska jag starta om web\?"$/);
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
