# 2026-12-13: a screenshots folder in every step, and the v7 tags

The user asked for all Claude and ChatGPT screenshots to sit in a `screenshots` folder in
each step, then for the newest tags on GitHub before submitting the form.

## What was done

- All 175 images are in `step-NN-*/screenshots/`. The links at the top of each NOTES point there.
- `claude.png` and `chatgpt.png` are in both places. `SUBMITTING.md` (sections 8 and 9) and every
  step's checklist look for those two in the step folder, and four of a step's ten points are read
  from them, so moving them away could have cost marks for nothing.
- The reflections were not touched. No code changed since the v6 tags.

## Checks

- Every image has the same bytes as before the move, and every relative link in the notes opens.
- A fresh clone of the new tag from GitHub: live URL at the top of all 21 NOTES, three reflection
  lines in each, a video link in every milestone step, no committed secret.
- The 21 live servers answer (200 for steps 1 to 3, 401 without a token from step 4).

## Tags

`step-21-done-v6` went first, alone, so the tests ran on the tagged commit `d951305`: all 14 workflows passed.
Then `step-01-done-v7` to `step-20-done-v7` in one batch, then `main`.

## Where the next session starts

1. The submission form (the user's), before 11:59 PM PKT.
   The fork was synced with the bootcamp repo after the tags (three document commits), so it is 0 behind.
2. A later change to a step folder needs `-v8` tags (step 21: `-v7`) and the new names in
   `GRADING-INDEX.md`.
