# Backlog: untriaged findings from the Dec 2026 Android QA pass

A `docs/BACKLOG.md` written on 2026-12-02 listed this plugin's deferred items and the
things decided against after the first Android pass. It was never committed and was lost
from the working tree. The decisions that survive are in `docs/MOBILE.md` and in the
"Known and not changed" sections of the 0.12.1 and 0.12.2 release commits. This file
doesn't replace the whole lost backlog. It only records the findings that have no fix
and no decision anywhere and were judged worth a look.

Left out as not worth the time (2026-12-10):
- Unused space (about 70 px) under a list with the keyboard up: cosmetic.
- Deleting a list with cards has no confirmation: the 7 s Undo works, rotation included.
- A quote card has no quote bar: `c040fb2` removed the border on purpose.
- "+ Add List" doesn't open the new name for editing: one extra tap, on a rare action.
- Four items that round 2 found fixed or not reproducible, or that heal themselves or
  are normal behaviour (embed scrollbar, link suggestions under the keyboard, card
  missing briefly after reopen, drag edge auto-scroll).

Nothing is open: the last three findings were fixed in 0.13.2.
