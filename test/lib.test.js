'use strict';

const assert = require('node:assert');
const { inboundReaction, inboundQuotedReply, inboundText, isGroup, plainText } = require('../lib/messages');
const { createDirectory } = require('../lib/people');
const { strings } = require('../lib/strings');

const sv = strings();

describe('lib/messages', function () {
    it('makes a tapback on the agent\'s message a line with its meaning', function () {
        const r = inboundReaction({ content: { type: 'reaction', emoji: '👍', target: { direction: 'outbound', content: { type: 'text', text: 'Ska jag  släcka i köket?' } } } }, sv);
        assert.strictEqual(r.onAgentMessage, true);
        assert.strictEqual(r.line, '👍 [reaction to: "Ska jag släcka i köket?"]');
        // The emoji first, skin tone and all: agents' approval pattern (^…|👍) takes it as a yes.
        const tone = inboundReaction({ content: { type: 'reaction', emoji: '👍🏻', target: { direction: 'outbound', content: { type: 'text', text: 'Kör?' } } } }, sv);
        assert.strictEqual(tone.line, '👍🏻 [reaction to: "Kör?"]');
        assert.match(tone.line, /^\s*((ja|ok)(?=$|[\s.,!:;])|👍)/u);
    });

    it('marks a tapback on the person\'s own message, and one without a target', function () {
        assert.strictEqual(inboundReaction({ content: { type: 'reaction', emoji: '❤️', target: { direction: 'inbound', content: { type: 'text', text: 'x' } } } }, sv).onAgentMessage, false);
        const none = inboundReaction({ content: { type: 'reaction', emoji: '🙂' } }, sv);
        assert.strictEqual(none.onAgentMessage, false);
        assert.strictEqual(none.line, '🙂 [reaction to: a message that could not be looked up]');
        assert.strictEqual(inboundReaction({ content: { type: 'text', text: 'x' } }, sv), null);
    });

    it('tags a quoted reply with what it answers, and cuts a long target', function () {
        const long = 'a'.repeat(200);
        const line = inboundQuotedReply({ content: { type: 'reply', content: { type: 'text', text: ' ja ' }, target: { content: { type: 'text', text: long } } } }, sv);
        assert.strictEqual(line, `[reply to: "${'a'.repeat(157)}..."] ja`);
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

    it('turns markdown into plain text', function () {
        assert.strictEqual(plainText('## Rubrik\n**fet** och `kod`\n- en\n* två\n[länk](https://x.se)\n\n\n\nslut'),
            'Rubrik\nfet och kod\n• en\n• två\nlänk (https://x.se)\n\nslut');
    });
});

describe('lib/people', function () {
    const dir = createDirectory({
        people: 'fredrik = +46 70-111 11 11, Fredrik@Example.se\npeggy=+46702222222',
        allow: '+46703333333'
    });

    it('allows every person\'s handles and the extra ones, normalized', function () {
        assert.strictEqual(dir.size, 4);
        assert.ok(dir.isAllowed('+46701111111'));
        assert.ok(dir.isAllowed('fredrik@example.se'));
        assert.ok(dir.isAllowed('+46703333333'));
        assert.ok(!dir.isAllowed('+46709999999'));
    });

    it('finds the person of a handle, written either way', function () {
        assert.strictEqual(dir.personFor('+46702222222'), 'peggy');
        assert.strictEqual(dir.personFor('+46 70-111 11 11'), 'fredrik');
        assert.strictEqual(dir.personFor('+46703333333'), null);
        assert.strictEqual(dir.canonical('Fredrik@Example.se'), 'fredrik@example.se');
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
    });
});
