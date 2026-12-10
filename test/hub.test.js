'use strict';

const assert = require('node:assert');
const { createHub } = require('../lib/hub');
const { createDirectory } = require('../lib/people');
const { manualClock, memoryStore, fakeApp, fakeSpace, fakeMessage, tick } = require('./helpers');

const FREDRIK = '+46701111111';
const PEGGY = '+46702222222';

function setup(opts) {
    const clock = manualClock();
    const app = fakeApp();
    const warnings = [];
    const hub = createHub(Object.assign({
        directory: createDirectory({ people: `fredrik=${FREDRIK}\npeggy=${PEGGY}`, subjects: 'fredrik=uuid-f' }),
        store: memoryStore(),
        now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
        setInterval: clock.setInterval, clearInterval: clock.clearInterval,
        log: { info() {}, warn: m => warnings.push(m), debug() {} }
    }, opts));
    hub.attach(app);
    const out = [];
    hub.listen(m => out.push(m));
    // Lets the session lookup (a promise) finish after a turn opens.
    const settle = async () => { await tick(); await tick(); };
    return { clock, app, hub, out, warnings, settle };
}

const text = t => ({ type: 'text', text: t });

describe('lib/hub', function () {
    it('gives one message per turn, with ids only, the session and the person\'s claims', async function () {
        const { clock, hub, out, settle } = setup();
        const space = fakeSpace('any;-;' + FREDRIK);
        assert.strictEqual(await hub.handleInbound(space, fakeMessage(FREDRIK, text('hej'))), 'queued');
        await hub.handleInbound(space, fakeMessage(FREDRIK, text('släck i köket')));
        clock.advance(2500);
        await settle();
        assert.strictEqual(out.length, 1);
        const m = out[0];
        assert.match(m.payload, /^\[Kanal: iMessage[^\n]*\]\n\[Reaktioner: [^\n]*\[reagera: 👍\][^\n]*TYST[^\n]*\]\n\nhej\nsläck i köket$/);
        assert.strictEqual(m.sessionId, 'any;-;' + FREDRIK + ':' + Date.parse('2026-12-10T10:00:02.500Z'));
        assert.deepStrictEqual(m.jwtClaims, { sub: 'uuid-f', name: 'fredrik', via: 'spectrum' });
        assert.strictEqual(m.spectrum.person, 'fredrik');
        assert.strictEqual(m.spectrum.initiated, false);
        assert.strictEqual(m.spectrum.newSession, true);
        // Plain data: Node-RED's clone keeps it whole.
        assert.deepStrictEqual(JSON.parse(JSON.stringify(m.spectrum)), m.spectrum);
        assert.deepStrictEqual(space.typing, ['start']);
    });

    it('sends the answer in the thread, reacts, closes the turn and stops typing', async function () {
        const { clock, hub, out, settle } = setup();
        const space = fakeSpace('any;-;' + FREDRIK);
        const msg = fakeMessage(FREDRIK, text('ska vi?'));
        await hub.handleInbound(space, msg);
        clock.advance(2500);
        await settle();
        const r = await hub.reply(space.id, out[0].spectrum.turn, '[reagera: 👍] **Ja**, kör.');
        assert.deepStrictEqual([r.text, r.reacted, r.closed], ['Ja, kör.', '👍', true]);
        assert.deepStrictEqual(space.sent, ['Ja, kör.']);
        assert.deepStrictEqual(msg.reactions, ['👍']);
        assert.deepStrictEqual(space.typing, ['start', 'stop']);
        await hub.handleInbound(space, fakeMessage(FREDRIK, text('och sen')));
        clock.advance(2500);
        await settle();
        assert.strictEqual(out.length, 2);
        assert.strictEqual(out[1].sessionId, out[0].sessionId);
        assert.doesNotMatch(out[1].payload, /Kanal/);
        const silent = await hub.reply(space.id, out[1].spectrum.turn, 'TYST');
        assert.strictEqual(silent.text, '');
        assert.deepStrictEqual(space.sent, ['Ja, kör.']);
    });

    it('leaves the reaction hint out when reactions are off', async function () {
        const { clock, hub, out, settle } = setup({ reactions: false });
        await hub.handleInbound(fakeSpace('any;-;' + FREDRIK), fakeMessage(FREDRIK, text('hej')));
        clock.advance(2500);
        await settle();
        assert.match(out[0].payload, /^\[Kanal: iMessage[^\n]*\]\n\nhej$/);
    });

    it('refuses unknown senders silently, and tells a group once', async function () {
        const { clock, hub, out, settle } = setup();
        const dm = fakeSpace('any;-;+46709999999');
        assert.strictEqual(await hub.handleInbound(dm, fakeMessage('+46709999999', text('hej'))), 'refused');
        assert.deepStrictEqual(dm.sent, []);
        const group = fakeSpace('any;+;chat1', { type: 'group' });
        assert.strictEqual(await hub.handleInbound(group, fakeMessage(FREDRIK, text('hej'))), 'group');
        await hub.handleInbound(group, fakeMessage(FREDRIK, text('hallå?')));
        assert.strictEqual(group.sent.length, 1);
        assert.match(group.sent[0], /gruppchattar/);
        clock.advance(5000);
        await settle();
        assert.strictEqual(out.length, 0);
    });

    it('passes tapbacks on the agent\'s message, and ignores those on the person\'s own', async function () {
        const { clock, hub, out, settle } = setup();
        const space = fakeSpace('any;-;' + FREDRIK);
        const own = { type: 'reaction', emoji: '👍', target: { direction: 'inbound', content: text('x') } };
        assert.strictEqual(await hub.handleInbound(space, fakeMessage(FREDRIK, own)), 'own-reaction');
        const onAgent = { type: 'reaction', emoji: '👍', target: { direction: 'outbound', content: text('Släcka?') } };
        assert.strictEqual(await hub.handleInbound(space, fakeMessage(FREDRIK, onAgent)), 'reaction');
        clock.advance(2500);
        await settle();
        assert.match(out[0].payload, /\[reaktion\] Personen satte 👍 .* på ditt meddelande: "Släcka\?"$/);
    });

    it('ends the session on /nystart and drops lines not yet sent', async function () {
        const { clock, hub, out, settle } = setup();
        const space = fakeSpace('any;-;' + FREDRIK);
        await hub.handleInbound(space, fakeMessage(FREDRIK, text('första')));
        clock.advance(2500);
        await settle();
        await hub.reply(space.id, out[0].spectrum.turn, 'ok');
        await hub.handleInbound(space, fakeMessage(FREDRIK, text('halvfärdig')));
        clock.advance(1000);
        assert.strictEqual(await hub.handleInbound(space, fakeMessage(FREDRIK, text('/nystart'))), 'reset');
        assert.match(space.sent[1], /Kontexten är rensad/);
        clock.advance(5000);
        await settle();
        assert.strictEqual(out.length, 1);
        await hub.handleInbound(space, fakeMessage(FREDRIK, text('ny fråga')));
        clock.advance(2500);
        await settle();
        assert.notStrictEqual(out[1].sessionId, out[0].sessionId);
        assert.strictEqual(out[1].spectrum.newSession, true);
    });

    it('sends a notification to a name, and tells the agent about it in the next turn', async function () {
        const { clock, app, hub, out, settle } = setup();
        const r = await hub.notify('peggy', 'Tvättmaskinen är klar.');
        const space = app.created.get(PEGGY);
        assert.strictEqual(r.spaceId, space.id);
        assert.deepStrictEqual(space.sent, ['Tvättmaskinen är klar.']);
        await assert.rejects(hub.notify('+46709999999', 'x'), e => e.statusCode === 404);
        await hub.handleInbound(space, fakeMessage(PEGGY, text('va?')));
        clock.advance(2500);
        await settle();
        assert.match(out[0].payload, /Du har skickat följande till personen[^\n]*\n- Tvättmaskinen är klar\.\n\nva\?$/);
        // Peggy has no subject: her handle stands in, so memory is still per person.
        assert.strictEqual(out[0].jwtClaims.sub, 'imessage:' + PEGGY);
        await hub.reply(space.id, out[0].spectrum.turn, 'Att tvätten är klar.');
        await hub.handleInbound(space, fakeMessage(PEGGY, text('tack')));
        clock.advance(2500);
        await settle();
        assert.doesNotMatch(out[1].payload, /Du har skickat/);
    });

    it('runs an automation turn in the person\'s session, keeping the message, after the open turn', async function () {
        const { clock, hub, out, settle } = setup();
        const space = fakeSpace('any;-;' + FREDRIK);
        await hub.handleInbound(space, fakeMessage(FREDRIK, text('hej')));
        clock.advance(2500);
        await settle();
        const res = { marker: true };
        await hub.initiate('fredrik', 'Frysen är -8 grader', { res, keep: 1 });
        await settle();
        assert.strictEqual(out.length, 1);
        await hub.reply(space.id, out[0].spectrum.turn, 'Hej!');
        await settle();
        assert.strictEqual(out.length, 2);
        const m = out[1];
        assert.strictEqual(m.res, res);
        assert.strictEqual(m.keep, 1);
        assert.strictEqual(m.spectrum.initiated, true);
        assert.strictEqual(m.sessionId, out[0].sessionId);
        assert.match(m.payload, /^Det här är en händelse från husets automation[^]*\n\nFrysen är -8 grader$/);
        // No reaction for an initiated turn: there is no message of the person's to put it on.
        const r = await hub.reply(space.id, m.spectrum.turn, '[reagera: 👍] Frysen är varm, kolla dörren.', m.spectrum);
        assert.strictEqual(r.reacted, null);
        assert.strictEqual(space.sent[1], 'Frysen är varm, kolla dörren.');
    });

    it('closes a turn no one listens to, and one that is not answered in time', async function () {
        const { clock, hub, warnings, settle } = setup({ turnTimeoutMs: 10000 });
        const space = fakeSpace('any;-;' + FREDRIK);
        await hub.handleInbound(space, fakeMessage(FREDRIK, text('x')));
        clock.advance(2500);
        await settle();
        clock.advance(10000);
        await settle();
        assert.ok(warnings.some(w => /got no answer in time/.test(w)));
        assert.deepStrictEqual(space.typing.filter(t => t === 'stop'), ['stop']);
        hub.stop();
        const { clock: c2, hub: h2, warnings: w2, settle: s2 } = setup();
        h2.stop();
        h2.attach(fakeApp());
        await h2.handleInbound(space, fakeMessage(FREDRIK, text('y')));
        c2.advance(2500);
        await s2();
        assert.ok(w2.some(w => /no Spectrum In node/.test(w)));
    });
});
