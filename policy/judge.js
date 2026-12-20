import "server-only";

// Never relay model prose or quoted submissions to the author or the Board.
const reviews = {
  APPROVE: { decision: "APPROVE", comment: null },
  COMMENT: { decision: "COMMENT", comment: "Published. Consider adding a source or example to support your point." },
  REQUEST_CHANGES: { decision: "REQUEST_CHANGES", comment: "Changes requested. Explain how your contribution connects to this channel or the conversation, then submit a revision." },
  REJECT: { decision: "REJECT", comment: "Rejected. Keep discussion civil, on topic and free of private information." },
};

export function reviewResult(token) {
  if (typeof token !== "string" || !Object.hasOwn(reviews, token)) throw new Error("Judge unavailable");
  return reviews[token];
}
