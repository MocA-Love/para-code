<!-- PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md. -->

# Para Code Sentry

Sentry is split into two projects:

- `para-code-desktop`: Electron main, renderer, shared/utility process, and native minidumps
- `para-code-mobile`: Expo / React Native JavaScript, native crashes, app hangs, and app start

Desktop JavaScript events are accepted only when they are explicitly tagged `para.scope=owned` or
`para.scope=patched`, or when an automatic stack trace contains `vs/paradis`. Native minidumps are
retained as `para.scope=unknown` because a minidump cannot be reliably attributed to one TypeScript
module. Upstream-only VS Code JavaScript errors are dropped before transmission.

Useful issue filters:

```text
para.scope:owned
para.scope:patched
para.feature:codex-app-server
para.feature:terminal-environment
para.feature:terminal-preset
para.feature:agent-browser
para.operation:devtools-failure-summary
para.operation:devtools-child-exited
para.operation:cdp-upstream-closed
para.feature:desktop-relay
para.feature:run-marker
```

Built-in browser tool failures (a result with `isError`, a call timeout, a JSON-RPC error) are not
sent one by one: each pane sends at most one `devtools-failure-summary` per use (until its tool calls
pause for ten minutes), with the top failure kinds and tools in `safe_kinds` / `safe_tools`. Every
failure is still counted, without the error quota, in the `para.agentBrowser.usage` transaction
(`safe_devtools_<kind>`, `safe_devtools_failed_<tool>`). See
`agentBrowser/common/paradisDevtoolsFailureDigest.ts`.

The same listener leak (`ListenerLeakError`) is reported once per run, and the mobile relay sends each
connection failure once per outage (until the channel is established again).

Every event is sent with an empty `user.geo`. Sentry otherwise looks up the city of the connection's
IP and stores it as `user.geo`; `infer_ip: never` and the project's IP scrubbing do not stop that
lookup. Relay's source skips it when the event already has a `geo` (2026-12-19, not yet confirmed on
production events: check `user.geo` on events of the first release that sends the empty one).

Explicit diagnostics should go through `reportParadisDiagnosticError` on desktop and
`reportMobileDiagnosticError` on mobile. Do not pass paths, commands, prompts, URLs, credentials, or
terminal contents in `safeExtra`. The shared sanitizer removes user/request fields, non-allowlisted
extras, non-Para breadcrumbs, URL queries, user home directory names, and common credential forms.

Explicit reports replace the error message with `Para Code diagnostic: <feature>.<operation>`,
drop `cause`, and keep only stack frames under `out/vs/**` (extension, `node_modules`, and user
frames are removed). The original error's name or `code` is sent as the `para.error_name` tag only
when it is identifier-shaped; anything else becomes `Error` / `object`.

Development builds do not send anything (2026-10-01, after 105 issues of local noise had to be
ignored). On desktop, main, renderer and the shared process all skip `Sentry.init` when `VSCODE_DEV`
is set (`isParadisSentryDevelopmentBuild` in `common/paradisSentryConfiguration.ts`); CI smoke tests of
the packaged build still report, under the `local` environment. On mobile, `__DEV__` builds pass
`enabled: false` and `enableNative: false` (`app/mobile/src/sentryRuntime.ts`), so neither the JS SDK
nor sentry-cocoa reports.

Turning crash reporting off also turns Sentry off in main, renderer and the shared process: argv.json
`enable-crash-reporter: false` (upstream writes it from `telemetry.telemetryLevel` on each startup),
or `--disable-crash-reporter`. Main decides
(`src/vs/platform/environment/common/paradisSentryOptOut.ts`) and passes the result down.

Each process sends at most three copies of the same normalized error in a ten-minute window. Native minidumps are exempt and get no fingerprint of their own: before symbolication they have no frames, so a client-side key would merge unrelated crashes; Sentry groups them by the symbolicated stack. Sentry
Spike Protection is also enabled on both projects.

Desktop release builds inject Debug IDs before integrity checksums and packaging, then upload the
unshipped maps from `out-vscode-min` under the release stamped into product.json
(`para-code@<version>.<N>+<commit>` for `v<version>-paracode-<N>`, `...<N>-beta.<M>+<commit>` for a beta,
`para-code@<version>+<commit>` otherwise; see `build/lib/paradisReleaseChannel.ts`). Mobile native
build scripts map the ignored repository-root `.env` value `SENTRY_PAT` to `SENTRY_AUTH_TOKEN` only
for the Expo child process so Hermes maps and native symbols can be uploaded without storing the
token in source or an artifact.

## Local copies of crash dumps

Minidumps are also kept in `<userData>/paradis-crash-dumps/` on this machine only (never uploaded), so a crash can be inspected after Sentry has sent and deleted it, and for users who turned reporting off. When Sentry runs, `beforeSend` writes the minidump attachment of each event it builds (`electron-main/paradisLocalMinidumpsMain.ts`); dumps Sentry skips (over its per-session limit, unparsable) are not copied. When crash reporting is off (`enable-crash-reporter: false`, written when `telemetry.telemetryLevel` is `off`), `src/mainImpl.ts` starts Crashpad with `uploadToServer: false` and points `crashDumps` at `paradis-crash-dumps/crashpad/`, away from the folder Sentry reads, so dumps taken while reporting was off are never sent after reporting is turned back on; the next launch moves them into the folder. Development and untagged builds with `enable-crash-reporter: true` keep the upstream crash reporter. `--disable-crash-reporter` and `--crash-reporter-directory` keep their upstream meaning. The folder keeps the newest 3 dumps, at most 64 MiB each, 128 MiB in total and 30 days old (`common/paradisLocalMinidumps.ts`). A minidump holds part of the process memory.
