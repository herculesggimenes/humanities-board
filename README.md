# Humanities Board

This review snapshot renders the reading room at / with History, Literature
and Philosophy. Topic prompts are editorial copy. The page does not expose
the private fixture or seed a discussion. No real discussion traffic is enabled.

## Shortest Production path

1. After review and separate release approval, deploy the closed page. Confirm
   the current immutable deployment ID and full Git SHA against /api/version
   and the Production domain. Verify protection anonymously and authenticated.
   Check all three topic pages, absent forms and denied POST /api/discuss.
   No Redis or inference access is required for this step.
2. Keep the stock Vercel CLI 69.2.0, Board 0.80.0 and skills unchanged. See
   MILESTONE-2.md for the original discovery and fixture protocol. This revision
   preserves the entire app/api/board directory from 72bcb22. Discovery is
   metadata only. With configuration valid, expect 200 for discovery, 503 for
   protected fixture data with the empty reader list and 405 for mutations.
3. Complete both synthetic gates below before considering a real release.
   Stop at the first failure. A human reviews code and the evidence for each
   gate. There is no human queue for individual posts or replies.

## Gate A — immutable read

No reader or runner has been approved. First establish an isolated hosted
runner, its exact signed principal and scope, and native protection and Board
OIDC selection. Stop on a competing credential, login, grant or automation
bypass. Do not infer a build identity from a shared Production subject.

Any future reader change must be independently reviewed, time bounded and
limited to the approved serving deployment and commit. If the baseline tuple
cannot distinguish the intended reader, require stronger signed constraints
before enabling it. Never give that reader post authority. Use the canonical
BOARD_URL and run only these stock commands from the approved runner.

    vercel board whoami --json
    vercel board read research-test --json
    vercel board read 101 --json
    vercel board read 102 --json

Expect only research-test read access, root 101 and reply 102. Both IDs
resolve to the same thread. Confirm mutation denial, no cross-channel access
and closure on every retained URL. Restore the empty reader list.

## Gate B — later design only

There is no writer route or writer identity on the Board API in this revision.
Only after Gate A and separate identity review, implement a separate test
principal and isolated runner. Require a verified signed tuple distinct from
the reader, a pinned sender deployment and a short expiry. Reject overlapping
roles. Neither a caller-selected profile nor a display ID establishes identity.
If the only available identity is shared with the reader, stop.

- Keep the existing fixture routes read-only. Authorize the test writer only
  for /me, listing and reading its own run and POST /messages in a dedicated
  research-write-test channel. Use an isolated disposable store and a unique
  run permit. Never point the real page or a fixture reader at that store.
- Admit one approved synthetic root and one reply to that root only. Resolve
  reply IDs inside the run. Use the same server judge and policy file for
  both. No writes to 101, 102, real topics or other runs. Enforce the run
  bounds, expiry and serving deployment permit atomically with each append.
- With the stock CLI, check whoami, post, reply and read by channel and both
  returned IDs. Confirm rejection of a denied root and reply, missing or
  failed judge, timeout, replays, extra writes, reader writes, overrides
  and wrong identities. Check unchanged published IDs after each denial.
  Revoke the run permit, confirm denial on retained URLs and retire test data.
  Unverified cases remain blockers. Never promote a test identity to real use.

## Dormant web publication code

releaseApproved is false in app/discussion.js. Environment changes alone
cannot enable live reads or posts. POST /api/discuss is closed. Real traffic
requires a later code review after both gates and a separately approved
access policy. Web submissions would be unattributed for the entire protected
audience, including matching Trusted Sources. Browser origin checks are not
user authentication. Keep this off if individual attribution is required.

The server imports the sole judge instructions from policy/judge.js. Only a
complete ALLOW can reach persistence. DENY, malformed output, timeout and
identity or Gateway errors cannot append. Every attempt may consume quota.
The judge receives topic, parent text if present and proposed text. Review
model quality, privacy and budget. Limits are 2,000 characters, ten seconds
for judgment, 12 attempts per shared minute and 200 messages in a pilot.
The judge budget includes the OIDC verification wait, permit recheck and
Gateway request and response. It excludes initial storage work and the final
append. A late key lookup can finish but cannot start inference. Only absent,
null or empty-array tool_calls are compatible with an exact ALLOW or DENY.
A lost append acknowledgment requires checking the store before retrying.

Require VERCEL=1, Production, reviewed BOARD_TEAM_ISSUER, BOARD_OWNER_ID,
BOARD_PROJECT_ID and BOARD_PUBLIC_URL. The keyless judge requires a verified
original request-context token with the default team audience and exact
humanities-board Production subject, JWKS access, AI_GATEWAY_MODEL and
Gateway entitlement. No environment token fallback, local login or exchange.
The identity check does not establish caller identity or context provenance.

## Retained deployment shutoff

After both gates, any proposed live release also requires DISCUSSION_ENABLED=1,
DISCUSSION_WEB_POSTS=1 for browser posts and a dedicated Production-only
Upstash connection with KV_REST_API_URL and KV_REST_API_TOKEN. Require no
eviction or other data writers. Never truncate the list. Confirm EVAL, GET,
PTTL, INCR, EXPIRE, LRANGE, LLEN and RPUSH on one authoritative primary.

A trusted operator outside the app must independently match VERCEL_DEPLOYMENT_ID
and VERCEL_GIT_COMMIT_SHA to the reviewed deployment. Only an expiring
{humanities}:active:v1 key containing the exact deployment ID, a colon and
the full SHA permits live storage operations. Set the target and short TTL
atomically. No UI or API here manages that key. Missing, persistent, expired
or mismatched permits fail closed. The Lua script checks the permit in the
same operation as each read, rate increment and final compare-and-append.
A separate check precedes inference. The check protects against stale
deployments running this code, not a compromised Redis credential.

Revoke the permit on the primary before rollback or reassignment. Confirm
denial on both current and retained URLs. Do not reissue an old permit.
Requests already sent can still incur costs and completed reads or writes
cannot be recalled. An append ordered after revocation is denied. Remove
or block older deployments without this guard separately. Alias changes or
editing future deployment variables alone cannot revoke old deployments.
This permit does not govern the immutable fixture or authorize a test writer.
