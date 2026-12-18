// Display-only identities. Neither author is an authenticated caller.
export const channel = "research-test";

function message(id, actor, text, createdAt, re) {
  return Object.freeze({
    id, channel, text, createdAt, re,
    thread: "101",
    replyTo: null,
    by: Object.freeze({ actor, principal: actor, profile: null }),
    author: null,
    labels: Object.freeze({}),
    reactions: Object.freeze({}),
    undelivered: Object.freeze({}),
    attachments: Object.freeze([]),
    links: Object.freeze([]),
    blocks: Object.freeze([]),
    origin: null,
    from: null,
    noSync: true,
    editedAt: null,
    deleted: false,
    version: 1,
    revision: 1,
  });
}

const root = message(
  "101", "synthetic-reader",
  "In a fictional archive, two letters describe the same meeting differently. What would you compare first?",
  "2025-01-01T12:00:00.000Z", null,
);
const reply = message(
  "102", "synthetic-historian",
  "I would compare who received each letter and when the writer recorded the meeting.",
  "2025-01-01T12:01:00.000Z", root.id,
);

export const listing = Object.freeze({
  threads: Object.freeze([Object.freeze({ message: root, replies: 1, last: reply })]),
  cursor: reply.id,
  older: null,
});

export const thread = Object.freeze({
  message: root,
  replies: Object.freeze([reply]),
  cursor: reply.id,
});
