'use strict';

const assert = require('node:assert');
const { inboundReaction, inboundQuotedReply, inboundText, isGroup, parseReply, plainText } = require('../lib/messages');
const { createDirectory, parsePairs } = require('../lib/people');
const { createSessions } = require('../lib/sessions');
const { createTurns } = require('../lib/turns');
const { strings } = require('../lib/strings');
const { manualClock, memoryStore } = require('./helpers');

const sv = strings('sv');

describe('lib/messages', function () {
    it('makes a tapback on the agent\'s message a line with its meaning', function () {
        const r = inboundReaction({ content: { type: 'reaction', emoji: '👍', target: { direction: 'outbound', content: { type: 'text', text: 'Ska jag  släcka i köket?' } } } }, sv);
        assert.strictEqual(r.onAgentMessage, true);
        assert.strictEqual(r.line, '[reaktion] Personen satte 👍 (tumme upp — normalt ja, bekräftelse, kör på) på ditt meddelande: "Ska jag släcka i köket?"');
    });

    it('marks a tapback on the person\'s own message, and one without a target', function () {
        assert.strictEqual(inboundReaction({ content: { type: 'reaction', emoji: '❤️', target: { direction: 'inbound', content: { type: 'text', text: 'x' } } } }, sv).onAgentMessage, false);
        const none = inboundReaction({ content: { type: 'reaction', emoji: '🙂' } }, sv);
        assert.strictEqual(none.onAgentMessage, false);
        assert.match(none.line, /som inte gick att slå upp$/);
        assert.strictEqual(inboundReaction({ content: { type: 'text', text: 'x' } }, sv), null);
    });

    it('tags a quoted reply with what it answers, and cuts a long target', function () {
        const long = 'a'.repeat(200);
        const line = inboundQuotedReply({ content: { type: 'reply', content: { type: 'text', text: ' ja ' }, target: { content: { type: 'text', text: long } } } }, sv);
        assert.strictEqual(line, `[svar på "${'a'.repeat(157)}..."] ja`);
        assert.strictEqual(inboundQuotedReply({ content: { type: 'reply', content: { type: 'attachment' } } }, sv), null);
    });

    it('picks text, quoted replies and — when on — reactions', function () {
        assert.deepStrictEqual(inboundText({ content: { type: 'text', text: 'hej' } }, sv, true), { line: 'hej', kind: 'text' });
        const reaction = { content: { type: 'reaction', emoji: '👍', target: { direction: 'outbound', content: { type: 'text', text: 'x' } } } };
        assert.strictEqual(inboundText(reaction, sv, true).kind, 'reaction');
        assert.strictEqual(inboundText(reaction, sv, false), null);
        assert.strictEqual(inboundText({ content: { type: 'attachment' } }, sv, true), null);
    });

    it('knows a group by its type, or by the guid when the type is missing', function () {
        assert.strictEqual(isGroup({ id: 'any;-;+46700000000', type: 'dm' }), false);
        assert.strictEqual(isGroup({ id: 'x', type: 'group' }), true);
        assert.strictEqual(isGroup({ id: 'any;+;chat123' }), true);
    });

    it('takes a reaction marker only first, and TYST alone as nothing', function () {
        assert.deepStrictEqual(parseReply('[reagera: 👍] Klart.'), { react: '👍', text: 'Klart.' });
        assert.deepStrictEqual(parseReply('[react: ❤️]'), { react: '❤️', text: '' });
        assert.deepStrictEqual(parseReply('[reagera: 👍] TYST'), { react: '👍', text: '' });
        assert.deepStrictEqual(parseReply('Skriv [reagera: 👍] först'), { react: null, text: 'Skriv [reagera: 👍] först' });
        assert.deepStrictEqual(parseReply('  tyst '), { react: null, text: '' });
        assert.deepStrictEqual(parseReply(undefined), { react: null, text: '' });
    });

    it('turns markdown into plain text', function () {
        assert.strictEqual(plainText('## Rubrik\n**fet** och `kod`\n- en\n* två\n[länk](https://x.se)\n\n\n\nslut'),
            'Rubrik\nfet och kod\n• en\n• två\nlänk (https://x.se)\n\nslut');
    });
});

describe('lib/people', function () {
    const dir = createDirectory({
        people: 'fredrik = +46 70-111 11 11, Fredrik@Example.se\npeggy=+46702222222',
        subjects: 'fredrik=uuid-f,peggy=uuid-p',
        allow: '+46703333333'
    });

    it('allows every person\'s handles and the extra ones, normalized', function () {
        assert.strictEqual(dir.size, 4);
        assert.ok(dir.isAllowed('+46701111111'));
        assert.ok(dir.isAllowed('fredrik@example.se'));
        assert.ok(dir.isAllowed('+46703333333'));
        assert.ok(!dir.isAllowed('+46709999999'));
    });

    it('finds the person and subject of a handle', function () {
        assert.strictEqual(dir.personFor('+46702222222'), 'peggy');
        assert.strictEqual(dir.personFor('+46703333333'), null);
        assert.strictEqual(dir.subFor('fredrik'), 'uuid-f');
        assert.strictEqual(dir.subFor(null), null);
    });

    it('resolves a name to its first handle, and a raw handle only on the allowlist', function () {
        assert.strictEqual(dir.resolveRecipient('fredrik'), '+46701111111');
        assert.strictEqual(dir.resolveRecipient('+46703333333'), '+46703333333');
        assert.strictEqual(dir.resolveRecipient('+46709999999'), null);
        assert.strictEqual(dir.resolveRecipient('okänd'), null);
        assert.strictEqual(dir.resolveRecipient(''), null);
    });

    it('lets no one in when empty, and refuses malformed or shared handles', function () {
        assert.strictEqual(createDirectory({}).size, 0);
        assert.throws(() => createDirectory({ people: 'fredrik' }), /not name = handle/);
        assert.throws(() => createDirectory({ people: 'a=+1;b=+1' }), /belongs to both/);
        assert.deepStrictEqual([...parsePairs('a=1; b=2\nc=3')], [['a', '1'], ['b', '2'], ['c', '3']]);
    });
});

describe('lib/sessions', function () {
    it('keeps a session while the person writes, and starts a new one after silence', async function () {
        const clock = manualClock(Date.parse('2026-12-10T10:00:00+01:00'));
        const s = createSessions(memoryStore(), { idleMs: 30 * 60 * 1000, timeZone: 'Europe/Stockholm', now: clock.now });
        const a = await s.touch('sp');
        assert.deepStrictEqual([a.isNew, a.reason], [true, 'none']);
        clock.advance(29 * 60 * 1000);
        const b = await s.touch('sp');
        assert.strictEqual(b.id, a.id);
        assert.strictEqual(b.isNew, false);
        clock.advance(31 * 60 * 1000);
        const c = await s.touch('sp');
        assert.notStrictEqual(c.id, a.id);
        assert.strictEqual(c.reason, 'idle');
    });

    it('starts a new session when the day changes in the time zone', async function () {
        const clock = manualClock(Date.parse('2026-12-10T23:50:00+01:00'));
        const s = createSessions(memoryStore(), { idleMs: 30 * 60 * 1000, timeZone: 'Europe/Stockholm', now: clock.now });
        const a = await s.touch('sp');
        clock.advance(15 * 60 * 1000);
        const b = await s.touch('sp');
        assert.notStrictEqual(b.id, a.id);
        assert.strictEqual(b.reason, 'day');
    });

    it('ends a session on request, and prunes old ones', async function () {
        const clock = manualClock();
        const store = memoryStore();
        const s = createSessions(store, { now: clock.now });
        const a = await s.touch('sp');
        await s.end('sp');
        clock.advance(1000);
        const b = await s.touch('sp');
        assert.strictEqual(b.isNew, true);
        assert.notStrictEqual(b.id, a.id);
        assert.strictEqual(b.id, 'sp:' + clock.now());
        await s.touch('other');
        clock.advance(3 * 24 * 3600 * 1000);
        assert.strictEqual(await s.prune(), 2);
        assert.strictEqual(store.data.size, 0);
    });
});

describe('lib/turns', function () {
    function setup(opts) {
        const clock = manualClock();
        const turns = [];
        const timeouts = [];
        const t = createTurns(Object.assign({
            windowMs: 2500, timeoutMs: 330000,
            setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
            onTurn: turn => turns.push(turn),
            onTimeout: (sp, id) => timeouts.push(id)
        }, opts));
        return { clock, turns, timeouts, t };
    }

    it('makes lines close together one turn', function () {
        const { clock, turns, t } = setup();
        t.add('a', 'hej');
        clock.advance(1000);
        t.add('a', 'vänta');
        clock.advance(2000);
        t.add('a', 'nej strunt');
        clock.advance(2499);
        assert.strictEqual(turns.length, 0);
        clock.advance(1);
        assert.deepStrictEqual(turns.map(x => [x.kind, x.text]), [['chat', 'hej\nvänta\nnej strunt']]);
    });

    it('holds new lines while a turn is open, and sends them after it closes', function () {
        const { clock, turns, t } = setup();
        t.add('a', 'första');
        clock.advance(2500);
        t.add('a', 'andra');
        clock.advance(10000);
        assert.strictEqual(turns.length, 1);
        assert.ok(t.close('a', turns[0].turnId));
        clock.advance(2500);
        assert.deepStrictEqual(turns.map(x => x.text), ['första', 'andra']);
    });

    it('keeps spaces apart', function () {
        const { clock, turns, t } = setup();
        t.add('a', 'x');
        t.add('b', 'y');
        clock.advance(2500);
        assert.deepStrictEqual(turns.map(x => x.spaceId).sort(), ['a', 'b']);
    });

    it('closes a turn on timeout, and a late answer does not close the next turn', function () {
        const { clock, turns, timeouts, t } = setup({ timeoutMs: 10000 });
        t.add('a', 'x');
        clock.advance(2500);
        t.add('a', 'y');
        clock.advance(10000);
        assert.deepStrictEqual(timeouts, [turns[0].turnId]);
        clock.advance(2500);
        assert.strictEqual(turns.length, 2);
        assert.strictEqual(t.close('a', turns[0].turnId), false);
        assert.strictEqual(t.isOpen('a'), true);
        assert.strictEqual(t.close('a', turns[1].turnId), true);
    });

    it('runs an initiated turn at once, or after the open turn and before waiting lines', function () {
        const { clock, turns, t } = setup();
        t.initiate('a', { text: 'händelse 1' });
        assert.deepStrictEqual(turns.map(x => [x.kind, x.text]), [['initiated', 'händelse 1']]);
        t.add('a', 'svar');
        t.initiate('a', { text: 'händelse 2' });
        clock.advance(5000);
        assert.strictEqual(turns.length, 1);
        t.close('a', turns[0].turnId);
        assert.deepStrictEqual(turns.map(x => x.text), ['händelse 1', 'händelse 2']);
        t.close('a', turns[1].turnId);
        clock.advance(2500);
        assert.deepStrictEqual(turns.map(x => x.text), ['händelse 1', 'händelse 2', 'svar']);
    });

    it('discards lines not yet sent, and stops every timer', function () {
        const { clock, turns, t } = setup();
        t.add('a', 'x');
        t.discard('a');
        clock.advance(5000);
        assert.strictEqual(turns.length, 0);
        t.add('b', 'y');
        clock.advance(2500);
        t.stop();
        assert.strictEqual(clock.pending(), 0);
    });
});
