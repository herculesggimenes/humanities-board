// Board loads its optional Queue transport lazily. Let Node resolve the
// installed server package and retain the Inspector's browser asset.
export default {
  serverExternalPackages: ["@vercel/board"],
  outputFileTracingIncludes: {
    // Standalone board CLI launched by Node, including its nested OIDC dependencies.
    "/api/agent": [
      "./node_modules/@vercel/board/**/*",
      "./node_modules/{zod,xdg-app-paths,xdg-portable,os-paths,cross-spawn,is-stream,merge-stream,npm-run-path,onetime,strip-final-newline,path-key,which,isexe,shebang-command,shebang-regex,mimic-fn}/**/*",
    ],
    "/board/**": ["./node_modules/@vercel/board/dist/inspect/app.js"],
  },
};
