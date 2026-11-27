# Vendored upstream build

`token-saver-v1.mjs` is `dist/plugin.js` from
`@mhsenam/opencode-token-saver@0.4.0` (MIT).

Only change: an appended `export { ... }` statement exposing
`evictMessages`, `evictionOptionsFromEnv`, `artifactExistsFactory`,
`recordEvictFactory`, `configFromEnv`, and `ArtifactStore` to the adapter.
No implementation logic was modified.
