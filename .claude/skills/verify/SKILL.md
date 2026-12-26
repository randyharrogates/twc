---
name: verify
description: Prove that the built app still works as a user meets it. Use after any change to src/, index.html, public/, dependencies or the build config, and before saying a change is done.
---

# Verify

    npm run verify                    # about a minute
    npm run verify -- --real-fonts    # same, with Google Fonts loaded, for pictures to judge the look

It builds the app, serves it on a free port and runs four journeys on a desktop and a phone size,
with invented data and a stand-in model server. No account or key. It does not replace
`npm run lint`, `npm test` or `npm run build` (the type check).

## Read the result

- Each line is `ok` or `FAIL`; the reasons are at the end. Exit 0 = passed, 1 = failed, 130 = stopped.
- Pictures are in `verify-shots/` (not committed). Open them: a pass does not judge the look.
  `*-FAILED-*.png` shows the screen at the moment of failure.
- Without `--real-fonts` the headings use fallback fonts.
- A failed journey: decide whether the app broke or the change was intended. If intended, update
  the journey in `scripts/verify/journeys.mjs`. Never remove or loosen a check to get a pass.
- "grew past its budget": find what grew. Change `scripts/verify/budgets.json` only for growth you
  can explain, and say so in the commit.

## Not covered

Real providers (Anthropic, OpenAI, a real local model), Safari and Firefox, real phones, speed and
smoothness. There are no time limits: a machine without a graphics card cannot measure them.
