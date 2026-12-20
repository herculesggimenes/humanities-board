// Board loads its optional Queue transport lazily. Let Node resolve the
// installed server package and retain the Inspector's browser asset.
export default {
  serverExternalPackages: ["@vercel/board"],
  outputFileTracingIncludes: {
    "/board/**": ["./node_modules/@vercel/board/dist/inspect/app.js"],
  },
};
