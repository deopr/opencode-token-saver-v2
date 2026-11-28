# opencode-token-saver-v2

A local **OpenCode V2** compatibility adapter for
[`@mhsenam/opencode-token-saver@0.4.0`](https://github.com/mhsenam/claude-codex-token-saver).

The upstream plugin is V1-only: it default-exports an async function. OpenCode V2
requires a plugin definition with an `id` and a `setup` function, so the package
fails to load with:

> Plugin must export a default definition with an id and an effect or setup function.

This adapter calls the V1 plugin factory once and registers its hooks and tools on
the V2 plugin API. The original compaction, command-rewriting, `output_slice`,
`stats`, compaction guidance, and history-eviction logic are reused, with a few
small patches described below.

## Improvements over upstream

All of these are lossless with respect to what the model can see: nothing that
was readable before becomes unreadable, and no output is dropped that upstream
would have kept.

- **Cross-session dedup.** The dedup index was per session, so the same `git`,
  `dnf`, or build output paid full price again in every new session. The index
  now lives at the artifact-store root, so identical output anywhere reuses the
  earlier artifact. Entries are validated against the artifact file before
  reuse, so an expired file is never referenced.
- **Queryable `output_slice`.** Retrieval was blind paging. `output_slice` now
  accepts `query` (case-insensitive) plus `contextLines`, returning only matching
  lines with line numbers and omission markers. Recovering one fact costs one
  small call instead of several pages.
- **No size regressions.** If a "compacted" result is not actually smaller than
  the original (tiny output with one long line), the original is kept. This fixes
  cases where the header and artifact pointer made the result a few bytes larger.
- **Longer retention.** Artifacts and dedup entries now live 30 days instead of
  24 hours, so references stay retrievable across days. Cleanup still bounds disk
  use by age; override with `TOKEN_SAVER_RETENTION_HOURS`.

## Install

Clone into your global OpenCode plugins directory:

```sh
git clone https://github.com/deopr/opencode-token-saver-v2.git \
  ~/.config/opencode/plugins/token-saver
```

OpenCode auto-loads plugins under `~/.config/opencode/plugins/`. No `opencode.json`
entry is needed. Verify:

```sh
opencode plugin list
# ID           VERSION  SOURCE
# token-saver  local    /home/<you>/.config/opencode/plugins/token-saver
```

To update:

```sh
git -C ~/.config/opencode/plugins/token-saver pull
```

## What it does

- Compacts verbose `shell`, `test`, and `search` tool output before it reaches the model.
- Rewrites whitelisted verbose commands (npm/pnpm/yarn/bun test/build/lint,
  pytest, go test, cargo test, and similar) so full output goes to an artifact
  and the model sees only the tail.
- Adds `output_slice` to retrieve exact line ranges from a stored artifact, or
  just the lines matching `query` plus context.
- Adds `stats` for compaction, rewrite, and eviction statistics.
- Adds compaction guidance and evicts old artifact-backed results from outgoing
  requests.

Read compaction is disabled by default, matching upstream. Enable it with
`TOKEN_SAVER_TOOLS=shell,test,search,read`.

Useful environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `TOKEN_SAVER_DATA_DIR` | `~/.token-saver/outputs` | Artifact and stats storage |
| `TOKEN_SAVER_TOOLS` | `shell,test,search` | Enabled compaction kinds |
| `TOKEN_SAVER_REWRITE` | `1` on POSIX | Verbose command rewriting |
| `TOKEN_SAVER_EVICTION` | `1` | History eviction |
| `TOKEN_SAVER_RETENTION_HOURS` | `720` | Artifact and dedup-entry lifetime |
| `TOKEN_SAVER_DEBUG` | unset | Print adapter errors to stderr |

## How it works

`index.js` is a V2 definition:

```js
export default {
  id: "token-saver",
  async setup(ctx) { ... },
}
```

It imports the vendored V1 build and maps:

| V1 hook | V2 registration |
| --- | --- |
| `tool.execute.before` | `ctx.tool.hook("execute.before", ...)` |
| `tool.execute.after` | `ctx.tool.hook("execute.after", ...)` |
| `experimental.session.compacting` | `ctx.session.hook("compaction", ...)` |
| `experimental.chat.messages.transform` | `ctx.session.hook("context", ...)` |
| `tool` map | `ctx.tool.transform(...)` |

V2 names the shell tool `shell`; the adapter maps it to `bash` for the V1 hooks.
The history-eviction hook is adapted to V2 request messages (`role`/`content`
parts) while still using the upstream eviction routine and artifact store.

## Compatibility

Tested with OpenCode `2.4.1` and `@mhsenam/opencode-token-saver@0.4.0`.

This is a compatibility shim, not a fork of the upstream implementation. If
upstream publishes a V2 release, install that instead and remove this directory.

## Upstream

- Upstream: https://github.com/mhsenam/claude-codex-token-saver
- Package: `@mhsenam/opencode-token-saver@0.4.0`
- Vendored file: `vendor/token-saver-v1.mjs` (upstream `dist/plugin.js`, MIT).
  Changes: an appended export statement exposing the eviction and config
  internals used by the adapter, a root-level dedup index, a 30-day default
  retention, and an artifact-existence check before dedup reuse.

## License

MIT. The vendored upstream code is Copyright (c) 2026 Mohsen Amini. See
[LICENSE](LICENSE).
