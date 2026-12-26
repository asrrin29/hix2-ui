# TODO - hix2-ui

1. [x] T01 | Implement and repair the Python proxy and static web UI (closed 2026-12-25: Chromium renders chat, model selection, and settings without page errors)
2. [x] T02 | Add and pass proxy, streaming, and metrics unit tests (closed 2026-12-25: 8 Python tests and 7 JavaScript tests passed)
3. [x] T03 | Validate the UI with a fake hix2 server and browser module checks (closed 2026-12-25: mocked Chromium test passed)
4. [x] T04 | Add README and license notices, then upload hix2-ui as a private GitHub repository (closed 2026-12-25: README.md and derivative notices are on GitHub)
5. [x] T05 | Rebuild the browser layout to follow Project Maya (closed 2026-12-25: retained the three-panel Maya-derived layout and repaired htm void-element parsing)
6. [x] T06 | Publish the validated project as a private GitHub repository (closed 2026-12-25: asrrin29/hix2-ui main at bfed5fb, private=true)
7. [x] T07 | Add decode, prefill, and telemetry repairs (closed 2026-12-26: 11 Python, 16 JavaScript, and Chromium tests passed)
8. [x] T08 | Validate documentation and all test suites (closed 2026-12-26: README and session state updated; git diff --check passed)
9. [x] T09 | Commit and push the validated project (closed 2026-12-26: GitHub main at 942baa4; git status clean)
10. [x] T10 | Record production topology and manual port installation (closed 2026-12-26: Saved production URL and manual port decision in memory, README, and STATE)
11. [x] T11 | Change local links to hix2 port 8127 and UI port 8123 (closed 2026-12-26: UI default and browser test now use 127.0.0.1:8123; hix2 remains 127.0.0.1:8127)
12. [x] T12 | Validate and publish the port configuration (closed 2026-12-26: 11 Python, 16 JavaScript, and Chromium tests passed; production models endpoint returned 200)
