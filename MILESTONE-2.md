# Milestone 2 review draft

**Keep the live CLI blocked.** This is a static design review. No reader is approved.
The existing shell and version route remain independent. There is no Board SDK server,
storage, sync engine, grant handler, upstream proxy or write-capable backend.

## Wire contract

The API implements a subset of Board 0.80.0 for an explicit custom HTTP Board URL.
The team Board API is a different transport. Only the following GETs are in scope.

| Path | Response when available |
| --- | --- |
| `/api/board` | Discovery with version, canonical URL and audience, team and project IDs, and empty sync list |
| `/api/board/me` | Verified, independently allowlisted production deployment, unprofiled, read only on research-test |
| `/api/board/threads?channel=research-test` | One summary with root `101`, reply count 1 and last message `102` |
| `/api/board/messages/101` or `/api/board/messages/102` | The same root and one-element replies array, even when addressed by reply ID |

Discovery is readable without a Board bearer token behind existing Deployment
Protection once configuration and the verifier export are present. The client
needs the audience before acquiring a token. Review disclosure of team and
project IDs before enabling discovery. It never returns fixture content or claims.
Missing configuration or verifier import returns 503. The empty reader list
independently returns 503 for data, even with valid configuration.

Both data routes accept one optional decimal limit from 1 through 500. No other
filters, channel aliases, repeated parameters, pagination or discovery queries
are supported. The cursor is the last synthetic message ID. The fixture never
advances. Unknown paths return 404. Non-GET handlers return 405.
Stock whoami requests discovery and me concurrently. It adds board and source
itself. There is no separate whoami URL. This is a subset of the stock contract.

## Identity review

The shared authorization gate accepts only a verified and allowlisted production
deployment with a usable signed project handle and expiry. The project handle
character and length limits are local policy. A missing project claim fails closed.
The Board deployment ID uses project_id and environment. It cannot identify a
particular build. The unprofiled actor equals that ID, with null profile and avatar.
The server assigns only read on research-test. No JWT subject or raw claims are
returned. The me route rejects queries. All protected reads reject the presence
of `x-board-profile`, `x-board-can` or `x-board-scope` with 400, even if empty.
Discovery ignores those headers and returns only caller-independent metadata
when configured. It still rejects queries. No reader is enabled.

In the cached Board 0.80.0 custom HTTP client, chunk-OW3CTQE2.js line 8
emits a profile header only for a non-null profile. cli-embedded-CVC45YAC.js
lines 19–21 and 73 show the default caller, optional environment profile and
conditional can header. Line 7 rejects the legacy scope header. Plain reads
without a profile or narrowed scope need none of these headers.

The embedded 0.80.0 implementation in @vercel/cli-support 69.2.0 supplies evidence
for these decisions. In dist/chunks, cli-embedded-CVC45YAC.js lines 7, 22 and 74
show resolveActor, the me response, narrowed can and whoami. chunk-OW3CTQE2.js
lines 7–8 map me to GET /me. serving-xl_Ux2ux-LZIHYW6H.js line 7 shows
oidcTokens, createVerifier and deployment. The standalone @vercel/board package
is absent from this lock. Its export map was not independently inspected.

Board's oidcTokens verifies an audience against supported issuers, normalizes
different principal kinds and marks verified principals. Authorization remains
separate. The draft keeps the narrower Vercel verifier and explicitly maps
the verified production case. It does not invoke the built-in Board authority.
The draft pins @vercel/oidc 3.8.10 as a runtime dependency. The v3 lock
already resolved its full required graph. The root gains that dependency and
24 existing entries lose both dev and optional flags. No versions, registry
URLs, integrity hashes or dependency edges below the root change. The Vercel
CLI remains a development dependency at 69.2.0.

## Static evidence

Previously cached, lockfile-integrity-checked npm archives were read as source only.
The following paths are relative to the packages' dist directories.

- `@vercel/cli-support@69.2.0` – `index.js:19` and `commands-core.js:227` dispatch Board.
  `chunks/cli-embedded-CVC45YAC.js` identifies 0.80.0 and supplies message views,
  thread summaries and message reads (line 7), discovery (19), URL authentication
  (20), transport selection (73) and CLI read behavior (76).
  `chunks/chunk-OW3CTQE2.js:7–8` defines string references, routes, queries and client calls.
  `chunks/chunk-KBYVR6WI.js:7` contains the built-in same-project full-access
  branch. This draft deliberately uses an independent authorization policy.
- `@vercel/oidc@3.8.10` – `index.d.ts`, `verify-vercel-oidc-token.d.ts` and
  `verify-vercel-oidc-token.js` establish the named verifier, Jose options,
  verified payload, default RS256 and remote Vercel JWKS. The verifier checks
  owner, project and environment when explicitly supplied. The draft also pins
  the exact issuer and audience and requires expiry and subject.

## Outstanding decisions before any release

1. Dependency reconciliation used existing metadata only. No install or build
   has established runtime availability. A clean environment must materialize
   dependencies from cache or the registry. Next may fail to bundle a missing
   import before runtime denial. Verification also requires Vercel JWKS access.
2. The proposed configuration names are `BOARD_PUBLIC_URL` (exact HTTPS URL ending
   in /api/board), `BOARD_TEAM_ISSUER` (exact team issuer URL), `BOARD_OWNER_ID`
   and `BOARD_PROJECT_ID` (target team and project). Confirm all four independently.
   No request host, forwarded header or unverified token selects these values.
   This draft restricts service and expected project environment to production.
3. The only credential considered is the Authorization bearer token. An exact
   verified issuer, owner, project, environment and subject tuple is a proposed
   minimum. Delegated subjects and multi-audience tokens are rejected. No tuple
   is populated. Confirm the exchanged token's actual semantics and whether a
   principal can be isolated sufficiently before approving any policy. A shared
   project subject could cover multiple workloads. Never infer a build identity
   from a project or environment. If insufficient, keep access closed.
4. Dashboard observations supplied for review include matching same-project
   Trusted Sources, system variables enabled, Team OIDC selected, no project
   Production or linked shared variables and no configured automation bypass.
   These do not prove runner isolation, actual token issuance, audience exchange,
   absence of competing credentials at execution, or acceptance by either layer.
   The hosted transport can prefer an automation secret. Outside the hosted
   branch the CLI can create one on a protection response. No CLI invocation,
   runner, credential, grant or protection change is part of this draft.
