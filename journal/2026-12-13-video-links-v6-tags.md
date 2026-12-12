# 2026-12-13: video links, and why every step gets a new tag

The user recorded all seven videos and sent the links.

## What was done

- Each link is on its line in the NOTES of steps 4, 8, 10, 15, 18 and 21, and all seven are in
  one table in `GRADING-INDEX.md`, so a grader finds them without opening six files.
- An old "Project defence video: TODO" line in step 4's NOTES now points at the section with
  the link. It would have read as a missing video.
- Every link was opened without signing in. All are unlisted, none private.

| Step | Video | Length | Limit |
| --- | --- | --- | --- |
| 4 | Defence | 5:00 | 5:00 |
| 8 | Defence | 5:21 | 5:00 |
| 10 | Defence | 4:24 | 5:00 |
| 15 | Defence | 3:44 | 5:00 |
| 18 | Defence | 2:34 | 5:00 |
| 21 | Defence | 7:26 | 10:00 |
| 21 | Demo | 2:56 | 3:00 |

Only access and length were checked. What the videos say is the user's own work; Claude did
not review it.

## Decision: new tags on all 21 steps, not only the six milestones

The plan was to tag only the milestone steps. But the user's new reflections (steps 2 to 21)
and `CLIENT.md` were committed after the v5 tags, and the grader reads the highest version of
each step's tag, so steps such as 2 or 13 would have been graded with the old reflections. So
`step-01-done-v6` to `step-20-done-v6` and `step-21-done-v5` go on one commit. Step 1 did not
change; it gets the tag so that one rule covers steps 1 to 20.

No code changed since v5: only NOTES, `CLIENT.md`, `GRADING-INDEX.md`, `MY-TODO.md`,
`PROJECT_MEMORY.md` and the journal. So the fresh-clone check of 2026-12-13 still applies.

## Pushed

The user asked for the push. `step-21-done-v5` went first, alone: all 14 workflows passed on
`fed344b`. Then `step-01-done-v6` to `step-20-done-v6` in one batch, then `main`.

## Not done

- The fork is three commits behind `panaversity/learn-mcp`. They only change documents
  (README, two guides, optional reading in step 17), so nothing was merged on the last day.
- Step 8's extra 21 seconds: the user can trim them in YouTube Studio, with the same link.

## Where the next session starts

1. Nothing is left to tag unless a step folder changes again (then `-v7`, `step-21-done-v6`).
2. The submission form (the user's), before 11:59 PM PKT.
