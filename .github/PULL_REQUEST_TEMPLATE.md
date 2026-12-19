<!--
Title: Conventional Commit form, one sentence that says what changes,
for example "fix: keep the draft when the SMTP server refuses the message".
Write for a reviewer who has not seen the work. Remove the sections that do not apply.
-->

## Summary

<!-- What changes and why, in two or three plain sentences. Link the issue: Closes #123. -->

## Changes

-

## Before / after

<!-- Screenshots or recordings for UI changes. For a bug: how it was reproduced. -->

| Before | After |
|---|---|
|  |  |

## How it was tested

- [ ] `yarn typecheck`
- [ ] `yarn test`
- [ ] `cd core && cargo test --workspace` (changes in `core/`)
- [ ] On a development build: <!-- iOS / Android, device or simulator, OS version -->
- [ ] Sending, moving or deleting mail tested against the local GreenMail server, not a real account

## Rebuild needed

- [ ] The Rust core changed (`yarn core:ios` / `yarn core:android`, then rebuild the app)
- [ ] A native dependency or config plugin changed

## AI assistance

<!-- Tick one. -->

- [ ] No AI assistance
- [ ] AI-assisted: <!-- tool and model, and what it did: code, tests, documentation, this description -->

## Checklist

- [ ] The pull request targets `dev`
- [ ] New UI strings are in every locale of `src/locales/`
- [ ] No comments added to the sources
- [ ] No generated native code, built core, keystore or credentials committed
- [ ] I reviewed every change, including the parts written by an AI
