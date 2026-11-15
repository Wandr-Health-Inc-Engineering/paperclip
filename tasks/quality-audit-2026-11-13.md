# Finishing-quality audit: the "tethr for a team" build (2026-11-13 to 11-15)

What was reviewed: the same build as `security-audit-2026-11-13.md`: about 230 files written by seven
builders working in parallel, and merged by a lead.

How:
- One independent read-only review covered correctness, the seams between builders, the tests, the
  words and the docs.
- The lead checked the pages on a throwaway instance in a browser (a stand-in Claude, no model used).
- Two fix passes followed, one for the server and docs, one for the UI.

## Must fix (all fixed)

| | Finding | Fix |
|---|---|---|
| Q1 | A budget an admin cleared came back at every restart | The boot heal carries a cap over once and never brings back a cleared budget |
| Q2 | Two tasks held at once could lose one for good | The held list changes one at a time on a fresh read |
| Q3 | The model's instructions carried a made-up teammate's name, this company's figures and a dated remark naming the owner | Neutral placeholders; no person or company named in product text |

## Should fix (all fixed)

| | Finding | Fix |
|---|---|---|
| Q4 | "It waits until then" was false for turns tethr starts in a chat | They are sent again once there is room; the canned line stays out of recaps |
| Q5 | Work held by a limit was released only by what this process saw | Expired holds start their waiting work at boot |
| Q6 | Two rules for sending a message again; two taps queued it twice | One rule, claimed once |
| Q7 | Recaps said "You" and "Them" in chats several people use | Each turn is labelled with the speaker's name |
| Q8 | The change feed could credit the wrong person | No guessed names |
| Q9 | Three notions of "this month" | One, in the setup time zone |
| Q10 | A failing off-machine backup copy never alerted | One alert |
| Q11 | One thing had several names; raw keys in the feed; reset-time docs were wrong | One word each ("login", "company key", "approved budget", "out of usage until", "Send again"); docs fixed |
| Q12 | UI: lost notices, silent failures, dead tab stops, a noisy live region, lost focus | All six fixed |
| Q13 | Suites stopped Postgres while background work ran (8 teardown errors) | A shared helper waits; 0 teardown errors |

## Lead's own findings (all fixed)

| | Finding | Fix |
|---|---|---|
| L1 | No way to clear a wrong hold | Check clears a login's holds; "Try now" on the limit card |
| L2 | The new health alerts would have posted to Slack on the live instance | Off until an admin turns on "Post alerts to Slack" |
| L3 | Health alert bells went to everyone | Admins only |
| L4 | The Team page's preview counted the real team | It counts the preview's |
| L5 | A visible scrollbar track on the live feed | Thin, on hover only |
| L6 | A memory card's bell read "destructive (file archive) output" | Plain titles for every card kind |
| L7 | The pause card's copy read older than the rest | Rewritten |
| L8 | A check-in on another model restarted the main chat's session | Check-ins and the daily review use the main chat's model |
| L9 | An agent that owns its connection couldn't ask for its budget | It may ask; a raise is still an admin's card |
| — | A reset time was read in the setup zone, not this computer's (found in the browser check) | Fixed |

## Tests

- **Final count on the merged branch:** server tethr suite 75 files, 1,055 passed, 6 skipped; UI 212 files, 1,295 passed;
  type checks clean in server, UI and shared
- **Flaky tests found and fixed:**
  - an approval-gate test caught a late turn from the test before it;
  - two held-task tests and a security brains test waited on the wrong state;
  - two backup tests mixed a fixed date with the real clock.
- **Still flaky, not in this build:** core's `IssuesList` scroll test (about one run in four).
- **Changed existing tests:** where the behaviour deliberately changed (for example, a card answer is
  no longer a typed message), the test asserts the new, stricter rule. No assertion was weakened to
  get green.

## Needs a look in a browser

These were checked by tests only:
- the chat map at phone width;
- focus rings in Day and Night;
- the error bar at the foot of the Integrations page;
- the Logins and usage card and the limit card on a phone.
