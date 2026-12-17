'use strict';
// A manual clock for timers, a memory store, and a fake Spectrum app.

function manualClock(start) {
    let now = start === undefined ? Date.parse('2026-12-10T10:00:00Z') : start;
    let seq = 1;
    const timers = new Map();
    const clock = {
        now: () => now,
        setTimeout: (fn, ms) => { const id = seq++; timers.set(id, { fn, at: now + ms }); return id; },
        clearTimeout: id => { timers.delete(id); },
        setInterval: (fn, ms) => { const id = seq++; timers.set(id, { fn, at: now + ms, every: ms }); return id; },
        clearInterval: id => { timers.delete(id); },
        // Runs due timers in order, including ones they set.
        advance(ms) {
            const end = now + ms;
            for (;;) {
                let next = null;
                for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next[1].at)) next = [id, t];
                if (!next) break;
                const [id, t] = next;
                now = t.at;
                if (t.every) t.at += t.every; else timers.delete(id);
                t.fn();
            }
            now = end;
        },
        pending: () => timers.size
    };
    return clock;
}

function memoryStore() {
    const data = new Map();
    return {
        data,
        get: async k => data.get(k),
        set: async (k, v) => { if (v === undefined) data.delete(k); else data.set(k, v); },
        keys: async () => [...data.keys()]
    };
}

// A queue that is an async iterable, fed by the test.
function inbox() {
    const items = [];
    const waiters = [];
    let ended = false;
    return {
        push(item) {
            const w = waiters.shift();
            if (w) w({ value: item, done: false }); else items.push(item);
        },
        end() {
            ended = true;
            for (const w of waiters.splice(0)) w({ value: undefined, done: true });
        },
        [Symbol.asyncIterator]() {
            return {
                next: () => items.length ? Promise.resolve({ value: items.shift(), done: false })
                    : ended ? Promise.resolve({ value: undefined, done: true })
                        : new Promise(res => waiters.push(res))
            };
        }
    };
}

function fakeSpace(id, extra) {
    const space = Object.assign({
        id, type: 'dm', sent: [], typing: [],
        // Streamed text (an async iterable) is read to its end, as spectrum-ts does, and kept as
        // its deltas in streamed and as the whole text in sent.
        streamed: [],
        send: async c => {
            if (c.text && typeof c.text[Symbol.asyncIterator] === 'function') {
                const deltas = [];
                space.streamed.push(deltas);
                for await (const d of c.text) deltas.push(d);
                space.sent.push(deltas.join(''));
            } else space.sent.push(c.text);
            return { id: 'out' + space.sent.length };
        },
        startTyping: async () => { space.typing.push('start'); },
        stopTyping: async () => { space.typing.push('stop'); }
    }, extra || {});
    return space;
}

function fakeMessage(sender, content, extra) {
    const m = Object.assign({ id: 'm' + Math.random().toString(36).slice(2), sender: { id: sender }, content, reactions: [] }, extra || {});
    m.react = async e => { m.reactions.push(e); };
    return m;
}

function fakeApp() {
    const messages = inbox();
    const created = new Map();
    const app = {
        messages,
        stopped: 0,
        text: s => ({ type: 'text', text: s }),
        spaceFor: async handle => {
            if (!created.has(handle)) created.set(handle, fakeSpace('any;-;' + handle));
            return created.get(handle);
        },
        stop: async () => { app.stopped++; messages.end(); },
        created
    };
    return app;
}

const tick = () => new Promise(res => setImmediate(res));

module.exports = { manualClock, memoryStore, inbox, fakeSpace, fakeMessage, fakeApp, tick };
