# @frtnbach/node-red-contrib-spectrum

iMessage for Node-RED through [Spectrum](https://photon.codes/spectrum) Cloud.

- **Spectrum In** gives one message per inbound iMessage.
- **Spectrum Out** sends text in a thread, a tapback, the typing indicator, or a notification to a
  person.

The package is a bridge and nothing more. It knows iMessage. It does not know agents, turns,
sessions or memory. The flow decides what happens to a message, and the flow decides what the agent
is told.

With [`@frtnbach/node-red-contrib-agents`](https://github.com/flic/node-red-contrib-agents), the
conversation layer is its Conversation nodes:

```
Spectrum In → Conversation In → Agent (or Dispatcher) → Conversation Out → Spectrum Out
                     └─ events (typing, reset) ─────────────────────────────→ Spectrum Out
```

Conversation In handles:
- batching a burst of lines into one turn
- one turn at a time
- sessions that end on silence or a new day
- memory
- the channel's instruction to the agent.

Conversation Out writes the turn to memory. With its reply protocol on, it turns `[reagera: 👍]` into
`msg.reaction` and `TYST` into an empty answer.

Requires Node-RED 4.0 or later on Node.js 22 or later. Inbound messages arrive on
[spectrum-ts](https://github.com/photon-hq/spectrum-ts)'s own outgoing connection, so no webhook,
public route or open port is needed.

## Nodes

- **Spectrum** (`ftb-spectrum`, config): the project's id and secret (credentials, `${NAME}`
  allowed), the people, the allowlist, groups, tapbacks and language.
- **Spectrum In** (`ftb-spectrum-in`): one message per inbound message. It has no input.
- **Spectrum Out** (`ftb-spectrum-out`): sends. Its output is the delivery, with `msg.statusCode`.

## One app per project

Spectrum delivers every inbound message to each app connected to a project, and each app answers.
Two apps on one project means two answers to everything.

- **Connect** on the config node is off until the flow is ready. Turning it off is the way back.
- Two config nodes in one Node-RED with the same project refuse to both connect.

## People and who may write

People are written as `fredrik = +46701111111, fredrik@example.com; peggy = +46702222222`.

- A handle is a phone number in E.164 or an email address, the form iMessage gives the sender.
- The first handle is where a notification to the name goes.
- Use `${NAME}` so that phone numbers stay in the environment and out of the flow file.

The allowlist is every person's handles plus *Also allow*. **Empty means no one.**

- An unknown sender gets nothing, so the channel does not confirm that it exists.
- **Groups**:
  - *Ignore* (default) leaves group chats out, with one warning per group in the log. The
    allowlist is per sender, so a group with a third person would give the flow an audience no one
    approved.
  - *Forward* passes group messages on, with `spectrum.isGroup` true. Answering them is then the
    flow's decision.

## Spectrum In

| Property | Contents |
|---|---|
| `payload` | The text. A tapback or a quoted reply is described as a line (see below). |
| `spectrum.event` | `message`, `reply` (a quoted reply) or `reaction` |
| `spectrum.spaceId` | The thread. Use it as the conversation's thread. |
| `spectrum.messageId` | The inbound message, for a tapback on it |
| `spectrum.sender`, `spectrum.person` | The handle, and the person's name from the configuration (or null) |
| `spectrum.isGroup`, `spectrum.platform` | `false` unless groups are forwarded; `imessage` |
| `spectrum.emoji` | The tapback's emoji, for `reaction` |

`msg.spectrum` holds ids only. Node-RED clones messages on branching wires, and the spectrum-ts
objects would not survive that, so the node keeps them.

**Tapbacks** (switch off with *Tapbacks* in the configuration):
- A tapback on something the flow sent becomes a line, for example
  `[reaktion] Personen satte 👍 (tumme upp — normalt ja, …) på ditt meddelande: "Ska jag släcka?"`.
  The meaning is a hint. Only the agent, which wrote the message, knows whether 👍 is a yes or a
  thanks.
- A tapback on the person's own message is left out.

A **quoted reply** is tagged with the message it answers.

*Language* sets these lines: Svenska (default) or English.

## Spectrum Out

| Input | Does |
|---|---|
| `msg.to` and `payload` | A notification: the text as written, to a name or a handle on the allowlist, in the person's usual thread |
| `msg.spectrum.spaceId` and `payload` | Text in that thread, the one a message from Spectrum In came from |
| `msg.reaction.emoji` | A tapback on `msg.spectrum.messageId`. When that is gone, or was itself a tapback, it goes on the person's last written message. |
| `msg.typing` (true/false) and no `payload` | Switches the typing indicator. There is no output. |

- Anything sent in a thread stops its typing indicator, an empty answer too.
- An indicator no one stops goes out after six minutes.
- *Plain text* (on by default) turns markdown into plain text, since iMessage does not render it.
- *Max length* and *Dedup* apply to notifications.

The output is `{ ok, to, space, text, reacted }` or `{ error }`, with `msg.statusCode` set:

| Code | Meaning |
|---|---|
| 200 | Sent |
| 400 | Bad input |
| 404 | Unknown recipient |
| 413 | Longer than *Max length* |
| 502 | Spectrum failed |
| 503 | Not connected |

The output can be wired straight to an HTTP Response node.

**The agent did not see a notification.** To tell it, send the delivery on as a note to the
conversation: Conversation In with `msg.topic = "note"` and the delivery's `space` as the thread. It
comes first in the next turn.

## From 0.1

0.2.0 moved the conversation layer out of this package and into node-red-contrib-agents' Conversation
nodes. Removed:
- batching, sessions, turns and their store
- subjects and `msg.jwtClaims`
- the session's first-turn note and the tapback instruction
- parsing `[reagera:]` and `TYST`
- the group notice
- automation turns through Spectrum In's input.

To give an agent memory per person, set `msg.jwtClaims` in the flow before Conversation In. A Change
node can do it from `spectrum.person`.

## Development

```
npm install
npm test
```

The tests run the bridge (`lib/hub.js`) and the nodes against a fake Spectrum app.
