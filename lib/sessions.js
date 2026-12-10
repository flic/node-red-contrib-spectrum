'use strict';
// How long a conversation is one session, ported from spectrum-gateway (sessions.ts) without the
// memory write. A session ends at the first of: silence longer than idleMs (30 min by default), the
// calendar day changing in the configured time zone, or /nystart. The session id changes with it,
// so an agent's memory keyed on the session starts over.
//
// Why short: a provider's prompt cache fades in minutes, and a long history gone cold is written
// again in full. Short sessions make a cold start cheap.
//
// store: { get(key) → Promise, set(key, value) → Promise (undefined deletes), keys() → Promise<string[]> }

const PREFIX = 'session:';

function dayIn(ms, timeZone) {
    try {
        return new Date(ms).toLocaleDateString('sv-SE', { timeZone: timeZone || undefined });
    } catch {
        return new Date(ms).toLocaleDateString('sv-SE');
    }
}

function createSessions(store, opts) {
    const o = opts || {};
    const idleMs = o.idleMs === undefined ? 30 * 60 * 1000 : o.idleMs;
    const timeZone = o.timeZone;
    const now = o.now || Date.now;
    const byDay = o.dayBoundary !== false;

    const idOf = (spaceId, e) => spaceId + ':' + e.startedAt;

    function expired(e, t) {
        if (!e || typeof e.startedAt !== 'number') return 'none';
        if (idleMs > 0 && t - e.lastAt > idleMs) return 'idle';
        if (byDay && e.day !== dayIn(t, timeZone)) return 'day';
        return null;
    }

    // The session a turn in this space belongs to, started anew when the last one has ended.
    // { id, isNew, reason } — reason says why a new one started (none, idle, day).
    async function touch(spaceId) {
        const t = now();
        const e = await store.get(PREFIX + spaceId);
        const why = expired(e, t);
        const entry = why ? { startedAt: t, lastAt: t, day: dayIn(t, timeZone) } : Object.assign({}, e, { lastAt: t, day: dayIn(t, timeZone) });
        await store.set(PREFIX + spaceId, entry);
        return { id: idOf(spaceId, entry), isNew: !!why, reason: why };
    }

    async function end(spaceId) {
        await store.set(PREFIX + spaceId, undefined);
    }

    // Entries no turn can continue any more. Called now and then; not needed for correctness.
    async function prune() {
        const t = now();
        let removed = 0;
        for (const k of await store.keys()) {
            if (!k.startsWith(PREFIX)) continue;
            const e = await store.get(k);
            if (!e || t - (e.lastAt || 0) > Math.max(idleMs, 0) + 2 * 24 * 3600 * 1000) {
                await store.set(k, undefined);
                removed++;
            }
        }
        return removed;
    }

    return { touch, end, prune };
}

module.exports = { createSessions, dayIn };
