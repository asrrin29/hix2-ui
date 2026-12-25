# STATE - hix2-ui

## Objective
Provide a local browser interface for hix2 with streamed chat, model selection, conversation history, and inference metrics. Publish the complete project as a private GitHub repository with a README and compatible derivative licenses.

## Phase
phase: 3
name: publish
status: active

## Next Best Action
- Commit the validated repairs and push `main` to private GitHub repository `asrrin29/hix2-ui`.

## Decisions
- 2026-12-25 - Use a Python standard-library HTTP proxy and static browser UI - no runtime package installation is required.
- 2026-12-25 - Retain selected Project Maya browser modules under their MIT license - the Markdown renderer and Preact bundle are derivative works.
- 2026-12-25 - Use hix2 Apache License 2.0 for the new UI code - hix2 and the new proxy use the same license.
- 2026-12-25 - Use hix2's documented default API port 8000 - the reference server and CLI both specify 8000.
- 2026-12-25 - Use GitHub for this open-source project and keep the repository private temporarily - the user requested a private upload.
- 2026-12-25 - Self-close htm void elements in browser templates - htm otherwise treats following markup as input children and drops the rest of the app.

## Known Good
- hix2 reference: https://github.com/BlivionIaG/hix2, commit 9770c83eb51e98a362e4e610662f2580983fb8dd, Apache License 2.0.
- Project Maya reference: https://github.com/mw00/project-maya, commit 00655481ce2b0689ab1c2e8d67034dc5701d6511, MIT License.
- Python: 8 tests passed with `HIX2_UI_QUIET=1 python3 -m unittest discover -s tests -p 'test_*.py'`.
- JavaScript: 7 tests passed with `node --test tests/*.test.js`.
- Chromium: model selection, streamed chat, settings dialog, and Outfit font loaded without page errors using mocked API responses.
- GitHub credential belongs to asrrin29; `asrrin29/hix2-ui` does not exist yet.

## Unknowns / Risks
- A real hix2 process is not running in this environment; validation uses a fake OpenAI-compatible server.
- The browser test requires the local Playwright installation and a UI server on port 8081.

## Resume Protocol
Run `bash "$HOME/.agents/skills/session-resume/scripts/session.sh" --root /home/user/hix2-ui status`.
