'use strict';
// How a tapback or a quoted reply reads as text, per language: Spectrum In gives the flow text, and
// whoever reads it — an agent, as a rule — gets the lines in the language it is instructed in. They
// describe what happened, nothing more: what an agent is told to do about them is the flow's (the
// reply protocol of node-red-contrib-agents' Conversation nodes, for one). The wording comes from
// spectrum-gateway, where it was worked out against real conversations.

const MEANINGS = {
    sv: {
        '👍': 'tumme upp — normalt ja, bekräftelse, kör på',
        '👎': 'tumme ner — normalt nej, avslag, gör inte det',
        '❤️': 'hjärta — uppskattning',
        '😂': 'skratt — uppfattade det som roligt',
        '‼️': 'utropstecken — eftertryck, det här är viktigt',
        '❓': 'frågetecken — förstod inte, vill ha ett förtydligande'
    },
    en: {
        '👍': 'thumbs up — usually yes, confirmed, go ahead',
        '👎': 'thumbs down — usually no, declined, do not do it',
        '❤️': 'heart — appreciation',
        '😂': 'laughter — found it funny',
        '‼️': 'exclamation — emphasis, this matters',
        '❓': 'question mark — did not understand, wants it clarified'
    }
};

const STRINGS = {
    sv: {
        reaction: (emoji, meaning, where) => `[reaktion] Personen satte ${emoji}${meaning ? ` (${meaning})` : ''} ${where}`,
        onAgent: target => `på ditt meddelande: ${target}`,
        onOwn: target => `på sitt eget meddelande: ${target}`,
        noTarget: 'på ett meddelande som inte gick att slå upp',
        quoted: (target, text) => `[svar på ${target}] ${text}`,
        quotedNoTarget: 'ett meddelande som inte gick att slå upp',
        contentOfType: type => `ett meddelande av typen ${type}`
    },
    en: {
        reaction: (emoji, meaning, where) => `[reaction] The person put ${emoji}${meaning ? ` (${meaning})` : ''} ${where}`,
        onAgent: target => `on your message: ${target}`,
        onOwn: target => `on their own message: ${target}`,
        noTarget: 'on a message that could not be looked up',
        quoted: (target, text) => `[reply to ${target}] ${text}`,
        quotedNoTarget: 'a message that could not be looked up',
        contentOfType: type => `a message of type ${type}`
    }
};

function strings(lang) {
    const l = lang === 'en' ? 'en' : 'sv';
    return Object.assign({ meanings: MEANINGS[l] }, STRINGS[l]);
}

module.exports = { strings, TAPBACKS: Object.keys(MEANINGS.sv) };
