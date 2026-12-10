'use strict';
// What the nodes say to the person and write for the agent, per language. The agent reads the
// synthesized lines (reactions, quoted replies, notes, the automation instruction), so they are in
// the language the agent is instructed in. The defaults come from spectrum-gateway, where they were
// worked out against real conversations.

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
        groupNotice: 'Jag kan inte vara med i gruppchattar än, bara i enskilda samtal. ' +
            'Skriv till mig direkt så hjälper jag till.',
        reset: 'Kontexten är rensad. Nästa meddelande börjar om.',
        reaction: (emoji, meaning, where) => `[reaktion] Personen satte ${emoji}${meaning ? ` (${meaning})` : ''} ${where}`,
        onAgent: target => `på ditt meddelande: ${target}`,
        onOwn: target => `på sitt eget meddelande: ${target}`,
        noTarget: 'på ett meddelande som inte gick att slå upp',
        quoted: (target, text) => `[svar på ${target}] ${text}`,
        quotedNoTarget: 'ett meddelande som inte gick att slå upp',
        contentOfType: type => `ett meddelande av typen ${type}`,
        notes: notes => 'Du har skickat följande till personen sedan förra svaret, utan att de bad om det. ' +
            'De kan syfta på det:\n' + notes.map(n => `- ${n}`).join('\n'),
        initiated: 'Det här är en händelse från husets automation, inte ett meddelande från personen. ' +
            'Du initierar kontakten. Skriv exakt det som ska skickas till personen — ingen ' +
            'inledning om vad du tänker göra, ingen upprepning av händelsetexten. Håll det kort. ' +
            'Personen kan svara i tråden, så det är i sin ordning att ställa en fråga om ' +
            'händelsen kräver ett beslut.',
        firstTurn: '[Kanal: iMessage. Svara kort i ren text: ingen markdown, inga rubriker, ' +
            'inga tabeller, inga kodstaket.]',
        // From spectrum-gateway's reactionPrompt and quotedReplyPrompt, shortened. Sent once, in the
        // session's first turn, and kept in the session's history from there.
        reactionHint: '[Reaktioner: personen kan svara med en tapback (👍 👎 ❤️ 😂 ‼️ ❓) i stället för att skriva. ' +
            'Den når dig som en rad som börjar med [reaktion], med vad den satt på. Tolka den mot det du själv skrev: ' +
            '👍 på en fråga är ett ja, 👍 på ett besked är ett tack. En rad som börjar med [svar på …] svarar på just ' +
            'det meddelandet. Du kan själv reagera på personens senaste meddelande: inled svaret med exakt [reagera: 👍] ' +
            'och skriv resten efteråt, eller inget mer. Behövs inget svar alls, svara med enbart ordet TYST, så ' +
            'skickas ingenting.]'
    },
    en: {
        groupNotice: 'I cannot take part in group chats yet, only in one-to-one conversations. ' +
            'Write to me directly and I will help.',
        reset: 'The context is cleared. The next message starts over.',
        reaction: (emoji, meaning, where) => `[reaction] The person put ${emoji}${meaning ? ` (${meaning})` : ''} ${where}`,
        onAgent: target => `on your message: ${target}`,
        onOwn: target => `on their own message: ${target}`,
        noTarget: 'on a message that could not be looked up',
        quoted: (target, text) => `[reply to ${target}] ${text}`,
        quotedNoTarget: 'a message that could not be looked up',
        contentOfType: type => `a message of type ${type}`,
        notes: notes => 'You have sent the following to the person since your last answer, without them asking. ' +
            'They may refer to it:\n' + notes.map(n => `- ${n}`).join('\n'),
        initiated: 'This is an event from the home automation, not a message from the person. ' +
            'You start the conversation. Write exactly what is to be sent to the person — no ' +
            'introduction about what you are going to do, no repetition of the event text. Keep it short. ' +
            'The person can answer in the thread, so asking a question is fine when the event needs a decision.',
        firstTurn: '[Channel: iMessage. Answer briefly in plain text: no markdown, no headings, ' +
            'no tables, no code fences.]',
        reactionHint: '[Reactions: the person can answer with a tapback (👍 👎 ❤️ 😂 ‼️ ❓) instead of writing. ' +
            'It reaches you as a line starting with [reaction], with what it was put on. Read it against what you ' +
            'wrote: 👍 on a question is a yes, 👍 on a statement is a thanks. A line starting with [reply to …] answers ' +
            'that message. You can react to the person\'s last message yourself: start the answer with exactly ' +
            '[react: 👍] and write the rest after it, or nothing more. When no answer is needed at all, answer with ' +
            'only the word SILENT, and nothing is sent.]'
    }
};

function strings(lang) {
    const l = lang === 'en' ? 'en' : 'sv';
    return Object.assign({ meanings: MEANINGS[l] }, STRINGS[l]);
}

module.exports = { strings, TAPBACKS: Object.keys(MEANINGS.sv) };
