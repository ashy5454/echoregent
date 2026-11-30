# EchoRegent plugin for Claude Code

Adds the EchoRegent MCP server to Claude Code: local, cited project memory
(`remember`, `recall`, `update`, `forget`, `purge`) plus `compress` and
`classify`. Everything runs on your machine; no telemetry.

## Install

```
/plugin marketplace add Arkadhi/echoregent
/plugin install echoregent@arkadhi
```

Then restart Claude Code. Requires Node.js 22.12+ (the server runs via `npx`).

Memory is stored as Markdown in the plugin's data folder, kept per project,
and expires after 30 days. See the main [README](../../README.md).
