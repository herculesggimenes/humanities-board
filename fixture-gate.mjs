import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual as same } from "node:util";
import { exchangeVercelOidcToken } from "@vercel/oidc";
import { listing, thread } from "./app/api/board/fixture.js";

// Pin the Ready receiver. For cleanup also pin its immutable host and current main SHA.
const receiver = "2305ed2e52dc4a7fe813d74e65ac835c45eb79e3";
const receiverId = "dpl_GUSPyc3CcRKDYVDy3DM4U4SXZv77";
const retainedHost = "", closedSha = "";
const closure = process.argv[2] === "--closure";
const start = 1797726678000, cutoff = 1797727578000;
const origin = "https://humanities-board.vercel.app";
const board = origin + "/api/board";
const env = process.env;
const deadline = Math.min(cutoff + (closure ? 900_000 : 0), Date.now() + 120_000);
let active;
const fatal = setTimeout(() => {
  if (active?.pid) try { process.kill(-active.pid, "SIGKILL"); } catch {}
  process.exit(1); // Never wait for inherited pipes to close.
}, Math.max(1, deadline - Date.now()));
const check = ok => { if (!ok) throw new Error("closed"); };
function budget(ms) {
  const now = Date.now();
  check(now >= (closure ? cutoff : start) && now < deadline);
  return Math.min(ms, deadline - now);
}

async function gate() {
  check(process.argv.length === (closure ? 3 : 2));
  if (closure) check(/^humanities-board-[a-z0-9-]+\.vercel\.app$/.test(retainedHost) &&
    /^[a-f0-9]{40}$/.test(closedSha) && closedSha !== receiver);
  check(env.VERCEL === "1" && env.VERCEL_ENV === "production" &&
    env.VERCEL_GIT_COMMIT_REF === "main" && env.BOARD_PUBLIC_URL === board &&
    /^prj_[A-Za-z0-9]+$/.test(env.BOARD_PROJECT_ID ?? "") &&
    env.VERCEL_PROJECT_ID === env.BOARD_PROJECT_ID &&
    /^dpl_[A-Za-z0-9]+$/.test(receiverId) &&
    /^[a-f0-9]{40}$/.test(receiver) && /^[a-f0-9]{40}$/.test(env.VERCEL_GIT_COMMIT_SHA ?? "") &&
    env.VERCEL_GIT_COMMIT_SHA !== receiver && Number.isSafeInteger(start) &&
    Number.isSafeInteger(cutoff) && start > 0 && cutoff > start && cutoff - start <= 900_000);
  budget(1);
  check(process.platform === "linux" && process.arch === "x64" &&
    readFileSync("/usr/bin/ldd", "utf8").includes("GNU C Library"));
  const bin = resolve("node_modules/@vercel/vc-native-linux-x64/bin/vercel");
  const launcher = resolve("node_modules/vercel/dist/vc.js");
  check(createHash("sha256").update(readFileSync(launcher)).digest("hex") ===
    "6743fea5cd02b1c4a66eb30130c8b483aab9350ed7595f008a522cbd099ecf98");
  check(createHash("sha256").update(readFileSync(bin)).digest("hex") ===
    "99d4fa66a857a62e8d9890f892c49dd63a1c7a02c2f6d9ee32385db298a5a876");

  const token = env.VERCEL_OIDC_TOKEN;
  check(token && !["VERCEL_AUTOMATION_BYPASS_SECRET", "BOARD_TOKEN", "VERCEL_TOKEN",
    "VERCEL_API_TOKEN", "BOARD_PROFILE"].some(key => Object.hasOwn(env, key)));
  const watchdog = setTimeout(() => process.exit(1), budget(10_000));
  const proof = await exchangeVercelOidcToken({ token, audience: board });
  clearTimeout(watchdog);
  check(typeof proof === "string" && proof.length > 0 && proof !== token);

  async function serving(site = origin, commit = receiver) {
    const res = await fetch(site + "/api/version", {
      headers: { "x-vercel-trusted-oidc-idp-token": proof },
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(budget(5000)),
    });
    check(res.status === 200 && same(await res.json(), { commit, environment: "production" }));
    budget(1);
  }

  // Separate HTTP controls. These do not describe the CLI's headers.
  async function denied(path, code, status, method = "GET", extra = {}, bearer = true,
      site = origin, commit = receiver) {
    await serving(site, commit);
    const res = await fetch(site + "/api/board" + path, {
      method, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(budget(16000)),
      headers: { "x-vercel-trusted-oidc-idp-token": proof, ...(bearer ? { Authorization: "Bearer " + proof } : {}),
        "Content-Type": "application/json", ...extra },
    });
    check(res.status === status);
    const body = await res.json();
    check(body.error?.code === code && (!closure || same(body, {
      error: { code: "unavailable", message: "Board unavailable." },
    })));
    budget(1);
  }

  async function command(path, ...args) {
    await serving();
    const home = mkdtempSync("/tmp/fixture-");
    try {
      const ms = budget(20000);
      const child = spawn(process.execPath, [launcher, "board", ...args, "--json"], {
        cwd: home, detached: true, stdio: ["ignore", "pipe", "pipe"],
        env: {
          HOME: home, XDG_DATA_HOME: home, XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home,
          XDG_DATA_DIRS: home, XDG_CONFIG_DIRS: home, TMPDIR: home, CI: "1",
          VERCEL: env.VERCEL, VERCEL_ENV: env.VERCEL_ENV, VERCEL_OIDC_TOKEN: token,
          VERCEL_TELEMETRY_DISABLED: "1", __VERCEL_NATIVE_DOWNLOAD: "0", BOARD_URL: board,
        },
      });
      active = child;
      let stdout = "", failed = false;
      const status = await new Promise(resolve => {
        function stop() {
          failed = true;
          if (child.pid) try { process.kill(-child.pid, "SIGKILL"); } catch {}
        }
        const timer = setTimeout(stop, ms);
        child.on("error", stop);
        child.stderr.on("data", stop);
        child.stdout.setEncoding("utf8").on("data", chunk => {
          if (!failed && stdout.length + chunk.length <= 65536) stdout += chunk;
          else stop();
        });
        child.once("close", code => { clearTimeout(timer); resolve(code); });
      });
      active = undefined;
      budget(1);
      check(!failed && status === 0);
      const { gateA, ...result } = JSON.parse(stdout);
      check(gateA === createHash("sha256")
        .update([receiverId, receiver, "/api/board" + path].join(":")).digest("hex"));
      return result;
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }

  if (closure) {
    for (const [site, sha] of [[origin, closedSha], ["https://" + retainedHost, receiver]]) {
      await serving(site, sha);
      const discovery = await fetch(site + "/api/board", {
        headers: { "x-vercel-trusted-oidc-idp-token": proof },
        redirect: "error", cache: "no-store", signal: AbortSignal.timeout(budget(5000)),
      });
      check(discovery.status === 200 && same(await discovery.json(), {
        version: "0.80.0", url: board, audience: board, team_id: env.BOARD_OWNER_ID,
        project_id: env.BOARD_PROJECT_ID, sync: [],
      }));
      for (const path of ["/me", "/threads?channel=research-test", "/messages/101", "/messages/102"])
        await denied(path, "unavailable", 503, "GET", {}, true, site, sha);
      await serving(site, sha);
    }
    return;
  }
  await denied("/me", "invalid_token", 401, "GET", {}, false);
  const me = await command("/me", "whoami");
  const principal = "vercel:project:" + env.BOARD_PROJECT_ID + ":production";
  const expiry = Date.parse(me.expiresAt);
  check(expiry > Date.now() && expiry <= cutoff && same(me, {
    actor: principal, principal, kind: "deployment", handle: "humanities-board",
    name: "humanities-board", avatar: null, profile: null, expiresAt: me.expiresAt,
    can: { "research-test": ["read"] }, board, source: "Vercel OIDC",
  }));
  check(same(await command("/threads", "read", "research-test"), listing));
  check(same(await command("/messages/101", "read", "101"), thread));
  check(same(await command("/messages/102", "read", "102"), thread));
  await denied("/threads?channel=outside-test", "invalid_request", 400);
  await denied("/threads?channel=research-test&channel=research-test", "invalid_request", 400);
  await denied("/messages/103", "not_found", 404);
  await denied("/me", "invalid_request", 400, "GET", { "x-board-can": "*" });
  await denied("/messages", "method_not_allowed", 405, "POST");
  await serving();
}

try {
  await gate();
  clearTimeout(fatal);
  console.log(closure ? "Fixture closure passed" : "Fixture reads passed");
} catch {
  console.error("Fixture gate stopped");
  process.exit(1);
}
