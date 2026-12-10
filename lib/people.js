'use strict';
// Who may write, who they are, and where a notification for a name goes.
//
// People: `name = handle, handle` per line (or separated by ;). A handle is an E.164 phone number
// or an email address, as iMessage gives the sender. Subjects: `name=sub`, the person's subject at
// the identity provider, which becomes msg.jwtClaims.sub so agents keep memory per person.
//
// The allowlist is every person's handles plus the extra ones. Empty means no one: a channel that
// lets anyone in is an open door to whatever the agent behind it can do.

function splitEntries(str) {
    return String(str || '').split(/[\n;]+/).map(s => s.trim()).filter(Boolean);
}

const norm = h => {
    const t = String(h || '').trim();
    return t.includes('@') ? t.toLowerCase() : t.replace(/[\s-]/g, '');
};

function parsePeople(str) {
    const people = [];
    for (const entry of splitEntries(str)) {
        const eq = entry.indexOf('=');
        if (eq < 1) throw new Error(`"${entry}" is not name = handle`);
        const name = entry.slice(0, eq).trim();
        const handles = entry.slice(eq + 1).split(',').map(norm).filter(Boolean);
        if (!handles.length) throw new Error(`${name} has no handle`);
        people.push({ name, handles });
    }
    return people;
}

function parsePairs(str) {
    const map = new Map();
    for (const entry of String(str || '').split(/[\n;,]+/).map(s => s.trim()).filter(Boolean)) {
        const eq = entry.indexOf('=');
        if (eq < 1) throw new Error(`"${entry}" is not name=value`);
        map.set(entry.slice(0, eq).trim(), entry.slice(eq + 1).trim());
    }
    return map;
}

function createDirectory(opts) {
    const o = opts || {};
    const people = parsePeople(o.people);
    const subjects = parsePairs(o.subjects);
    const byHandle = new Map();
    for (const p of people) {
        for (const h of p.handles) {
            if (byHandle.has(h) && byHandle.get(h) !== p.name) throw new Error(`${h} belongs to both ${byHandle.get(h)} and ${p.name}`);
            byHandle.set(h, p.name);
        }
    }
    const allowed = new Set(byHandle.keys());
    for (const h of String(o.allow || '').split(/[\n;,]+/).map(norm).filter(Boolean)) allowed.add(h);

    return {
        get size() { return allowed.size; },
        names: () => people.map(p => p.name),
        isAllowed: handle => allowed.has(norm(handle)),
        personFor: handle => byHandle.get(norm(handle)) || null,
        subFor: name => (name && subjects.get(name)) || null,
        // The first handle of a person: the order in People decides.
        handleFor: name => {
            const p = people.find(x => x.name === name);
            return p ? p.handles[0] : null;
        },
        // A name is looked up; a raw handle is let through only if it is on the allowlist.
        // Otherwise anyone who can reach the node could message anyone.
        resolveRecipient(to) {
            const t = String(to || '').trim();
            if (!t) return null;
            const p = people.find(x => x.name === t);
            if (p) return p.handles[0];
            return allowed.has(norm(t)) ? norm(t) : null;
        }
    };
}

module.exports = { createDirectory, parsePeople, parsePairs, norm };
