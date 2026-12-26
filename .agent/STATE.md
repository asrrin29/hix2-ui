# STATE - hix2-ui

## Objective
Provide a local browser interface for hix2 with streamed chat, model selection, conversation history, and inference metrics. Publish the complete project as a private GitHub repository with a README and compatible derivative licenses.

## Phase
phase: 6
name: inference-tabs
status: ready-to-publish

## Next Best Action
- Commit and push the validated inference-first tab layout; the user will manually update the live server

## Decisions
- 2026-12-25 - Use a Python standard-library HTTP proxy and static browser UI - no runtime package installation is required.
- 2026-12-25 - Retain selected Project Maya browser modules under their MIT license - the Markdown renderer and Preact bundle are derivative works.
- 2026-12-25 - Use hix2 Apache License 2.0 for the new UI code - hix2 and the new proxy use the same license.
- 2026-12-26 - Use hix2 API port 8127 and hix2-ui port 8123 for the user's manual production-server installation - the user selected these ports to replace the temporary 8081 UI port.
- 2026-12-25 - Use GitHub for this open-source project and keep the repository private temporarily - the user requested a private upload.
- 2026-12-25 - Self-close htm void elements in browser templates - htm otherwise treats following markup as input children and drops the rest of the app.
- 2026-12-26 - Support both hix2 telemetry route layouts - production exposes /v1/metrics and /v1/debug/profile while the local source exposes /metrics and /debug/profile.
- 2026-12-26 - Use UI-only exact used and total VRAM bars with unavailable subsystem rows - hix2 does not export exact per-GPU subsystem gauges and profiling is disabled.
- 2026-12-26 - Use profile phase timings before request and counter estimates - hix2 exports separate prefill and decode windows.
- 2026-12-26 - Leave unsupported telemetry values unavailable - hix2 does not export a reliable total expert count or explicit weight-location field.
- 2026-12-26 - Make Inference the default full-page tab and Chat a second tab - monitoring is the primary task and chat remains available without splitting the monitor layout.
- 2026-12-26 - Keep model selection in the shared header - it is needed on both tabs and does not belong to only one workspace.
- 2026-12-26 - Explain estimated rates and disabled profiling in the live monitor note - the note must reflect the current connection and profile state.

## Known Good
- hix2 reference: https://github.com/BlivionIaG/hix2, commit 9770c83eb51e98a362e4e610662f2580983fb8dd, Apache License 2.0.
- Project Maya reference: https://github.com/mw00/project-maya, commit 00655481ce2b0689ab1c2e8d67034dc5701d6511, MIT License.
- Production: `/v1/models` and `/v1/metrics` returned HTTP 200; `/v1/debug/profile` returned HTTP 404 because profiling is disabled.
- Python: 11 tests passed with `HIX2_UI_QUIET=1 python3 -m unittest discover -s tests -p 'test_*.py'`.
- JavaScript: 20 tests passed with `node --test tests/markdown.test.js tests/protocol.test.js tests/rates.test.js`.
- Chromium: 1 test passed with `node --test tests/browser.test.mjs`; it covers default tabs, keyboard navigation, streamed chat, model switching, telemetry, responsive layouts, and settings.
- Desktop and 390px mobile screenshots were inspected; live metrics, mobile header, and VRAM rows render correctly without horizontal overflow.
- GitHub repository `asrrin29/hix2-ui` exists at `origin/main` commit `0385639` before this change.

## Unknowns / Risks
- The production server has not yet been manually reinstalled with hix2 on port 8127 and hix2-ui on port 8123.
- The browser test requires the local Playwright installation and a UI server on port 8123.
- The running local UI server is only for validation and must not be treated as the production deployment.

## Resume Protocol
Run `bash "$HOME/.agents/skills/session-resume/scripts/session.sh" --root /home/user/hix2-ui status`.
