'use strict';
// How a reaction or a quoted reply reads as text. Spectrum In gives the flow text; whoever reads it is
// an agent, as a rule. The lines are markers, not prose, so they are fixed and in English whatever
// language the agent writes in (0.3.0): what an agent is told about them, in its own language, is the
// flow's (the reply protocol of node-red-contrib-agents' Conversation nodes, for one). "Reaction" and
// not "tapback": it is the word Spectrum and other messaging services use for the same thing.
//
// A reaction is the emoji first and then what it is on: '👍🏻 [reaction to: "…"]'. The emoji first, so
// that an approval pattern anchored at the start (agents: "ja", "ok" … or 👍) takes it as a yes; the
// target, so that a reaction on an older message is not read as an answer to the latest one. What the
// emoji means is left to the model.

const STRINGS = {
    reaction: (emoji, target) => `${emoji} [reaction to: ${target}]`,
    quoted: (target, text) => `[reply to: ${target}] ${text}`,
    noTarget: 'a message that could not be looked up',
    contentOfType: type => `a message of type ${type}`
};

function strings() {
    return STRINGS;
}

module.exports = { strings };
