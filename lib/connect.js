'use strict';
// A Spectrum Cloud connection for iMessage, as the plain object the hub uses. spectrum-ts is ESM,
// so it is loaded with import() from this CommonJS package.
//
// Inbound is spectrum-ts's own stream: an outgoing gRPC connection, so no webhook, public route or
// open port is needed.

async function connect(opts) {
    const core = await import('@spectrum-ts/core');
    const { imessage } = await import('@spectrum-ts/imessage');
    const app = await core.Spectrum({
        projectId: opts.projectId,
        projectSecret: opts.projectSecret,
        providers: [imessage.config()],
        telemetry: false,
        options: opts.logLevel ? { logLevel: opts.logLevel } : undefined
    });
    let platform = null;
    return {
        messages: app.messages,
        text: str => core.text(str),
        // Created lazily: imessage(app) throws if the platform is not registered, and a failing
        // notification must not take the inbound side down with it.
        async spaceFor(handle) {
            if (!platform) platform = imessage(app);
            return platform.space.create(handle);
        },
        stop: () => app.stop()
    };
}

module.exports = { connect };
