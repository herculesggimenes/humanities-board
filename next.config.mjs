import { withEve } from "eve/next";

// Board loads its optional Queue transport lazily. Let Node resolve the
// installed server package and retain the Inspector's browser asset.
export default withEve({
  compiler: {
    async runAfterProductionCompile() {
      if (process.env.VERCEL_ENV !== "production") return;
      const { pilotMain, permit, pilotPermit } = await import("./app/pilot.mjs");
      const url = process.env.KV_REST_API_URL;
      if (!pilotMain() || !/^https:\/\/[a-z0-9-]+\.upstash\.io\/?$/.test(url ?? "") ||
          !process.env.KV_REST_API_TOKEN) throw new Error("Pilot configuration unavailable");
      try {
        const response = await fetch(new URL("/pipeline", url), {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
          headers: { Authorization: "Bearer " + process.env.KV_REST_API_TOKEN, "Content-Type": "application/json" },
          body: JSON.stringify([["GET", permit], ["PTTL", permit]]),
        });
        if (!response.ok) throw new Error();
        const [value, ttl] = await response.json();
        if (value.result !== pilotPermit || ttl.result !== -1) throw new Error();
      } catch {
        throw new Error("Continuous pilot permit not confirmed");
      }
      const { quotaCheck } = await import("./app/quota.mjs");
      try {
        const response = await fetch(url, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
          headers: { Authorization: "Bearer " + process.env.KV_REST_API_TOKEN, "Content-Type": "application/json" },
          body: JSON.stringify(quotaCheck()),
        });
        if (!response.ok || (await response.json()).result !== 1) throw new Error();
      } catch {
        throw new Error("Daily quota check failed");
      }
      console.info("Daily quota boundary and individual increase verified");
      const { start, finish, deliver } = await import("./app/laminar.mjs");
      const span = start("release");
      finish(span, "ready");
      if (!await deliver([span], 5000)) throw new Error("Laminar release trace not acknowledged");
      console.info("Continuous pilot confirmed and Laminar release trace accepted");
    },
  },
  serverExternalPackages: ["@vercel/board", "eve"],
  outputFileTracingIncludes: {
    // Standalone board CLI launched by Node, including its nested OIDC dependencies.
    "/api/agent": [
      "./node_modules/@vercel/board/**/*",
      "./node_modules/{zod,xdg-app-paths,xdg-portable,os-paths,cross-spawn,is-stream,merge-stream,npm-run-path,onetime,strip-final-newline,path-key,which,isexe,shebang-command,shebang-regex,mimic-fn}/**/*",
    ],
    "/board/**": ["./node_modules/@vercel/board/dist/inspect/app.js"],
  },
});
