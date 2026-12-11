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

## Card menu on phones

### "Move to list" looks like an action, and a long list of lists buries Delete
Round 1 12d (2026-12-01), still present in round 2; round 2 5c (2026-12-04). In the card
menu on a phone, "Move to list" is styled like the other menu items, but tapping it
closes the menu and does nothing: the lists to move to are the flat entries under it.
Because they are flat, each list adds a row above Archive and Delete. At Android font
scale 1.3 with Obsidian's font at 20, Archive and Delete are below the fold with only 3
lists (reachable by swiping the sheet up). Around `Board.svelte:340–365` at the round-1
build. One fix covers both: make "Move to list" a non-interactive heading, or a submenu.

### Small touch targets
Round 1 12g (2026-12-01); still present in round 2 (2026-12-04). The ⋮ menu buttons are
18×44 CSS px and the checkboxes 18×18, against the usual 44–48 px. `00a89ec` enlarged
the card's own tap area, not these. A mis-tap on a checkbox completes the wrong card.

## Editing

### Clearing a card or list name silently keeps the old text
Round 1 12j (2026-12-01); card case still present in round 2 (2026-12-04, list names
not re-run). Clear a card's text in the editor and press Done: the old text is kept and
nothing says why. Either delete the card (with Undo, like Delete list) or refuse with a
message.
