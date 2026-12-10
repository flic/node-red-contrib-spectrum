# @frtnbach/node-red-contrib-spectrum

iMessage for Node-RED through [Spectrum](https://photon.codes/spectrum) Cloud. **Spectrum In** gives
one message per turn of a conversation, for an agent to answer. **Spectrum Out** sends the answer in
the same thread, or sends a notification to a person.

Built for [`@frtnbach/node-red-contrib-agents`](https://github.com/flic/node-red-contrib-agents):

```
Spectrum In → LLM-Agent (or Dispatcher) → Spectrum Out
```

The conversation layer comes from a standalone gateway that ran in production first:

- who may write;
- batching a burst of lines into one turn;
- one turn at a time;
- sessions that end on silence or a new day;
- tapbacks in both directions;
- refusing group chats.

Requires Node-RED 4.0 or later on Node.js 22 or later. Inbound messages arrive on
[spectrum-ts](https://github.com/photon-hq/spectrum-ts)'s own outgoing connection, so no webhook,
public route or open port is needed.

## Nodes

- **Spectrum** (`ftb-spectrum`, config): the project's id and secret (credentials, `${NAME}`
  allowed), the people, and the conversation settings.
- **Spectrum In** (`ftb-spectrum-in`): one message per turn. Its input starts a turn from the
  automation.
- **Spectrum Out** (`ftb-spectrum-out`): sends an answer or a notification. The output is the
  delivery, with `msg.statusCode`.

## One app per project

Spectrum delivers every inbound message to each app connected to a project, and each app answers.
Two apps on one project means two answers to everything. **Connect** on the config node is off until
the flow is ready, and turning it off is the way back. Two config nodes in one Node-RED with the same
project refuse to both connect.

## People and who may write

People are written as `fredrik = +46701111111, fredrik@example.com; peggy = +46702222222`.

- A handle is a phone number in E.164 or an email address, the form iMessage gives the sender.
- The first handle is where a notification to the name goes.
- Use `${NAME}` so that phone numbers stay in the environment and out of the flow file.

**Subjects** (`fredrik=<sub>`) give each person their subject at the identity provider. The subject
becomes `msg.jwtClaims.sub`, so an agent keeps memory per person, as when the person calls it
through MCP In. A person without a subject gets `imessage:<handle>`.

`msg.jwtClaims` is vouched for by the node after the allowlist. It is not a verified token.

The allowlist is every person's handles plus *Also allow*. **Empty means no one.**

- An unknown sender gets no answer, so the channel does not confirm that it exists.
- A group chat gets one notice and nothing else. The allowlist is per sender, so a group with a
  third person would give the agent an audience no one approved.

## A turn

1. The person writes. Lines within the *Batch* window (2.5 s) of each other become one turn.
   - A tapback on the agent's message becomes a line, for example
     `[reaktion] Personen satte 👍 (tumme upp — normalt ja, …) på ditt meddelande: "Ska jag släcka?"`.
     The meaning is a hint: only the agent, which wrote the message, knows whether 👍 is a yes or a
     thanks.
   - A tapback on the person's own message is ignored.
   - A quoted reply ("reply to this message") is tagged with the message it answers.
2. Spectrum In sends the turn:

   | Property | Contents |
   |---|---|
   | `payload` | The turn. Notifications sent since the last turn come first, and in a session's first turn a short note about the channel (plain text, no markdown). |
   | `sessionId` | The session. Give it to the agent as its session. |
   | `jwtClaims` | `{ sub, name, via: "spectrum" }` |
   | `spectrum` | `{ spaceId, turn, sender, person, messageId, initiated, newSession }`: ids only, so the message survives Node-RED's cloning. |

   The typing bubble shows until the answer is sent.
3. The agent answers on its output with the incoming message passed through. Spectrum Out sends the
   answer in the thread:
   - `[reagera: 👍]` (or `[react: 👍]`) first puts that reaction on the person's last message.
   - `TYST` (or `SILENT`) alone sends nothing.
   - Markdown becomes plain text.
4. The turn closes when Spectrum Out has sent, or after *Turn timeout* (330 s). Lines written while a
   turn is open wait for the next turn, so a conversation never has two agent runs at once.

**Sessions** end on 30 minutes of silence, on the calendar day changing (the system's time zone,
`TZ`), or on
`/nystart` from the person. A new session has a new `sessionId`, so the agent's memory of the
conversation starts over. The reason is cost: a provider's prompt cache fades in minutes, and a long
history that has gone cold is written again in full. The session state is kept in the context store
chosen in the configuration (the stores of `contextStorage` in settings.js), so a persistent store
keeps it across restarts.

## Notifications and automation turns

- **A notification:** Spectrum Out with `msg.to` (a name, or a handle on the allowlist) and the
  text in `msg.payload` sends it as written, in the person's usual thread. The agent never saw it,
  so it is told in the next turn.
- **An automation turn:** Spectrum In's input with `msg.to` and an event in `msg.payload`
  (`"The freezer is at -8 degrees"`) runs a turn in the person's ongoing session. The agent writes
  the message.
  - The turn comes out like the person's own turns, with `spectrum.initiated` true and an
    instruction first that this is an event and not the person writing.
  - The rest of the message is kept, so an HTTP request's `res` reaches the HTTP response after
    Spectrum Out.
  - It waits for a turn in progress.
  - Errors go to a Catch node with `msg.statusCode` set.

Spectrum Out's output is `{ ok, to, space, text }` or `{ error }`, with `msg.statusCode` set to 200,
400, 404 (unknown recipient), 413 (longer than *Max length*), 502 or 503 (not connected). It can be
wired straight to an HTTP Response node.

## Telling the agent about the channel

The nodes tell the agent in the turn itself, so the agent's own instructions need nothing about
iMessage:

- **A session's first turn** starts with a note about the channel: plain text, no markdown. With
  reactions on, it also says how tapbacks arrive (`[reaktion]`), that `[svar på …]` answers a given
  message, and that the agent can answer with `[reagera: 👍]` first or with `TYST` alone. The note is
  sent once per session and stays in the session's history. Switch it off in the configuration if the
  agent's instructions already say it.
- **Notifications** the agent did not see come first in the next turn.
- **An automation turn** starts with the automation instruction.

*Language* sets the lines the nodes write: Svenska (default) or English.

## Development

```
npm install
npm test
```

The tests run the conversation layer (`lib/hub.js`) and the nodes against a fake Spectrum app.
