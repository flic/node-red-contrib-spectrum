'use strict';
// Inbound messages as text, and text made fit for iMessage on the way out. Ported from
// spectrum-gateway (reactions.ts, groups.ts, librechat.ts plainText).
//
// The flow gets text. A tapback or a quoted reply therefore becomes a line of text, with the
// structured fields beside it in msg.spectrum. The meaning given for a tapback is a hint, not a
// decision: 👍 on a question is a yes, 👍 on "done" is a thanks, and only whoever wrote the
// message can tell them apart.

// A short description of the message a reaction or a reply is on, enough for the agent to know
// which one it is. The whole text is in the session anyway.
function describeTarget(target, s) {
    const content = (target && target.content) || {};
    if (content.type === 'text' && typeof content.text === 'string') {
        const text = content.text.trim().replace(/\s+/g, ' ');
        return `"${text.length > 160 ? text.slice(0, 157) + '...' : text}"`;
    }
    return s.contentOfType(content.type || 'okänd');
}

// { line, onAgentMessage } for a reaction, otherwise null. A reaction on the person's own message
// is not for the agent; the provider sets the target's direction from isFromMe.
function inboundReaction(message, s) {
    const content = (message && message.content) || {};
    if (content.type !== 'reaction') return null;
    const emoji = typeof content.emoji === 'string' ? content.emoji : '?';
    const target = content.target;
    const onAgentMessage = !!target && target.direction === 'outbound';
    const where = !target ? s.noTarget
        : onAgentMessage ? s.onAgent(describeTarget(target, s)) : s.onOwn(describeTarget(target, s));
    return { line: s.reaction(emoji, s.meanings[emoji], where), onAgentMessage };
}

// A quoted reply (iOS "reply to this message", not a tapback) as text tagged with what it answers:
// otherwise an answer lands wrong when several questions are open in the same thread. Null if the
// message is not one, or if what was replied is not text.
function inboundQuotedReply(message, s) {
    const content = (message && message.content) || {};
    if (content.type !== 'reply') return null;
    const inner = content.content;
    const text = inner && inner.type === 'text' && typeof inner.text === 'string' ? inner.text.trim() : '';
    if (!text) return null;
    const target = content.target;
    return s.quoted(target ? describeTarget(target, s) : s.quotedNoTarget, text);
}

// The text a message carries for the agent, or null when there is none to act on.
function inboundText(message, s, reactions) {
    const content = (message && message.content) || {};
    if (content.type === 'text' && typeof content.text === 'string') return { line: content.text, kind: 'text' };
    const quoted = inboundQuotedReply(message, s);
    if (quoted) return { line: quoted, kind: 'text' };
    if (reactions) {
        const r = inboundReaction(message, s);
        if (r) return { line: r.line, kind: 'reaction', onAgentMessage: r.onAgentMessage };
    }
    return null;
}

// The iMessage provider sets type on each space from the chat guid; the guid check stays as a
// fallback, since a group that slips through as a direct message is exactly what must not happen.
// The allowlist is per sender, so a group with a third person would give the agent an audience no
// one approved.
function isGroup(space) {
    if (!space) return false;
    if (space.type === 'group') return true;
    return typeof space.id === 'string' && space.id.includes(';+;');
}

// iMessage does not render markdown: a safety net for when the model writes it anyway.
function plainText(s) {
    return String(s)
        .replace(/```[a-zA-Z0-9_-]*\n?/g, '')
        .replace(/^#{1,6}\s+/gm, '')
        .replace(/\*\*(.+?)\*\*/g, '$1')
        .replace(/__(.+?)__/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/^\s*[-*]\s+/gm, '• ')
        .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1 ($2)')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

module.exports = { describeTarget, inboundReaction, inboundQuotedReply, inboundText, isGroup, plainText };
