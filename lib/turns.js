'use strict';
// One turn at a time per space, with the lines of a burst batched into one turn. Ported from
// spectrum-gateway (batching.ts and spacelock.ts).
//
// "hey" → "wait" → "actually nvm" within three seconds is one turn, not three answers: lines are
// collected until the window has been quiet, then sent together. While a turn is open — the agent
// is working on it — new lines wait for the next turn instead of starting a second agent run in the
// same conversation. A turn is closed by the answer being sent (close), or by the timeout.
//
// A turn the automation starts (initiate) waits for the open turn too, and goes before the lines
// that have piled up, since it was asked for first or the person is answering something older.

function createTurns(opts) {
    const o = opts || {};
    const windowMs = o.windowMs === undefined ? 2500 : o.windowMs;
    const timeoutMs = o.timeoutMs === undefined ? 330000 : o.timeoutMs;
    const onTurn = o.onTurn;
    const onTimeout = o.onTimeout || (() => {});
    const setT = o.setTimeout || setTimeout;
    const clearT = o.clearTimeout || clearTimeout;

    const spaces = new Map();
    let nextId = 1;

    const stateOf = spaceId => {
        let s = spaces.get(spaceId);
        if (!s) {
            s = { lines: [], window: null, open: null, waiting: [] };
            spaces.set(spaceId, s);
        }
        return s;
    };

    function start(spaceId, s, turn) {
        const id = nextId++;
        s.open = { id, timer: setT(() => {
            if (!s.open || s.open.id !== id) return;
            s.open = null;
            onTimeout(spaceId, id);
            next(spaceId, s);
        }, timeoutMs) };
        onTurn(Object.assign({ spaceId, turnId: id }, turn));
    }

    function flush(spaceId, s) {
        s.window = null;
        if (s.open || !s.lines.length) return;
        const text = s.lines.join('\n');
        s.lines = [];
        start(spaceId, s, { kind: 'chat', text });
    }

    function next(spaceId, s) {
        if (s.open) return;
        if (s.waiting.length) {
            start(spaceId, s, s.waiting.shift());
            return;
        }
        if (s.lines.length && !s.window) s.window = setT(() => flush(spaceId, s), windowMs);
        if (!s.lines.length && !s.window) spaces.delete(spaceId);
    }

    return {
        add(spaceId, line) {
            const s = stateOf(spaceId);
            s.lines.push(line);
            if (s.window) clearT(s.window);
            s.window = setT(() => flush(spaceId, s), windowMs);
        },
        initiate(spaceId, turn) {
            const s = stateOf(spaceId);
            const t = Object.assign({ kind: 'initiated' }, turn);
            if (s.open) s.waiting.push(t);
            else start(spaceId, s, t);
        },
        // Closes the open turn if it is this one (or any, without an id). A late answer to a turn
        // that already timed out does not close the next one.
        close(spaceId, turnId) {
            const s = spaces.get(spaceId);
            if (!s || !s.open) return false;
            if (turnId !== undefined && turnId !== null && s.open.id !== turnId) return false;
            clearT(s.open.timer);
            s.open = null;
            next(spaceId, s);
            return true;
        },
        // Lines not yet sent are dropped, as /nystart wants.
        discard(spaceId) {
            const s = spaces.get(spaceId);
            if (!s) return;
            s.lines = [];
            if (s.window) { clearT(s.window); s.window = null; }
            if (!s.open && !s.waiting.length) spaces.delete(spaceId);
        },
        isOpen: spaceId => !!(spaces.get(spaceId) && spaces.get(spaceId).open),
        openTurn: spaceId => (spaces.get(spaceId) && spaces.get(spaceId).open ? spaces.get(spaceId).open.id : null),
        stop() {
            for (const s of spaces.values()) {
                if (s.window) clearT(s.window);
                if (s.open) clearT(s.open.timer);
            }
            spaces.clear();
        }
    };
}

module.exports = { createTurns };
