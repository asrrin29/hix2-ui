# STATE - hix2-ui

## Objective
Provide a local browser interface for hix2 with streamed chat, model selection, conversation history, inference metrics, and managed hix2 engine startup from JSON configuration.

## Phase
phase: 7
name: managed-engine
status: launch-fix-ready-for-manual-test

## Next Best Action
- Commit and push to GitHub main, then pull and restart on the installation host for manual testing
## Decisions
- 2026-12-25 - Use a Python standard-library HTTP proxy and static browser UI - no runtime package installation is required.
- 2026-12-25 - Retain selected Project Maya browser modules under their MIT license - the Markdown renderer and Preact bundle are derivative works.
- 2026-12-25 - Use hix2 Apache License 2.0 for the new UI code - hix2 and the new proxy use the same license.
- 2026-12-26 - Use GitHub for this project's existing https://github.com/asrrin29/hix2-ui repository - do not mix in Gitea.
- 2026-12-26 - Use hix2 API port 8127 and hix2-ui port 8123 for the user's manual production-server installation - the user selected these ports to replace the temporary 8081 UI port.
- 2026-12-26 - Support both hix2 telemetry route layouts - production exposes /v1/metrics and /v1/debug/profile while the local source exposes /metrics and /debug/profile.
- 2026-12-26 - Use profile phase timings before request and counter estimates - hix2 exports separate prefill and decode windows.
- 2026-12-26 - Leave unsupported telemetry values unavailable - hix2 does not export a reliable total expert count or explicit weight-location field.
- 2026-12-26 - Make Inference the default full-page tab and Chat a second tab - monitoring is the primary task and chat remains available without splitting the monitor layout.
- 2026-12-26 - Keep model selection in the shared header - it is needed on both tabs and does not belong to only one workspace.
- 2026-12-26 - Explain estimated rates and disabled profiling in the live monitor note - the note must reflect the current connection and profile state.
- 2026-12-26 - Accept JSON with `model`, optional `name`, and optional `flags` - this directly matches the requested startup configuration.
- 2026-12-26 - Start the first `--model-config` at UI launch - one flag is sufficient for the requested workflow; repeated flags add more browser-selectable configurations.
- 2026-12-26 - Launch through `hix2 serve <model> ... --host ... --port ...` without a shell - this matches the local hix2 source and avoids shell injection.
- 2026-12-26 - Own at most one managed child and serialize load/unload operations - prevents competing engine processes and makes cleanup deterministic.
- 2026-12-26 - Restrict managed startup to local HTTP `/v1` addresses and reject address/model overrides in JSON - the UI owns the connection and process arguments.
- 2026-12-27 - Resolve local model and path-valued options relative to the model JSON and start a standard `zig-out/bin/hix2` from its checkout root - hix2 uses a relative `zig-out/hsaco` kernel lookup for external kernels.
- 2026-12-27 - Keep KV cache telemetry in blocks - hix2 currently exports block counts rather than byte totals.
- 2026-12-27 - Label scheduler-counter decode rates as `steps/s` and token-based rates as `tok/s` - the fallback counter measures scheduler steps, not emitted tokens.

## Known Good
- hix2 reference: https://github.com/BlivionIaG/hix2, commit 9770c83eb51e98a362e4e610662f2580983fb8dd, Apache License 2.0.
- Project Maya reference: https://github.com/mw00/project-maya, commit 00655481ce2b0689ab1c2e8d67034dc5701d6511, MIT License.
- hix2 CLI syntax was verified against `/tmp/hix2-source/src/cli/args.zig`, `serve.zig`, and `docs/MANUAL.md`; `hix2` is not installed on `PATH` in this environment.
- Python: 29 tests passed with `HIX2_UI_QUIET=1 python3 -m unittest discover -s tests -p 'test_*.py'`.
- JavaScript: 20 tests passed with `node --test tests/markdown.test.js tests/protocol.test.js tests/rates.test.js`; `node --check web/app.js` passed.
- Chromium: 1 test passed against a fresh UI server on port 8124; it covers engine start/stop plus chat, telemetry, settings, keyboard navigation, and responsive layouts.
- `git diff --check` and Python compilation passed.
- Temporary validation servers and fake engine children were stopped; no production deployment was performed.
- GitHub remote `origin/main` was verified at `a7909a9` before the pending update; the repository is https://github.com/asrrin29/hix2-ui.
- The launch fix resolves local model and path-valued flag values relative to the JSON file and starts standard `zig-out/bin/hix2` from its checkout root.
- The source trace shows Mistral5 loads `.hsaco` kernels after the pager message; `FileNotFound` is consistent with a missing kernel, but the real binary's embedded-kernel configuration and exact missing filename are unknown.

## Unknowns / Risks
- The production server has not yet been manually reinstalled with hix2 on port 8127 and hix2-ui on port 8123.
- Real model loading with the fixed UI, GPU flags, readiness timing, and shutdown behavior still need a manual test with the user's installed hix2 binary and JSON.
- The existing port-8123 server (PID 187694) was left running and no production deployment was performed.
- The browser test uses mocked engine responses; process lifecycle behavior is covered by Python tests with a fake executable.
- Confirm the published commit and test the pulled update on the installation host.

## Resume Protocol
Run `bash "$HOME/.agents/skills/session-resume/scripts/session.sh" --root /home/user/hix2-ui status`.
