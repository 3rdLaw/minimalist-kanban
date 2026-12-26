# Minimalist Kanban

A lightweight Kanban board plugin for [Obsidian](https://obsidian.md). Boards are stored as plain Markdown files — no proprietary formats, no JSON blobs. Your data stays readable and editable as standard Markdown.

Inspired by the [Kanban](https://github.com/mgmeyers/obsidian-kanban) plugin. Minimalist Kanban aims to be a simpler, smaller alternative that covers the core workflow: lists, cards, drag-and-drop, and nothing else.


<img width="949" height="776" alt="image" src="https://github.com/user-attachments/assets/fd54b84c-dba3-4f01-b3ef-3707b2341632" />


## What it looks like

A board file is just Markdown with `## ` headings as lists and `- [ ]` items as cards:

```markdown
---
kanban-plugin: board
---

## To Do
- [ ] Buy groceries
- [ ] Write documentation

## In Progress
- [ ] Build the thing

## Done
- [x] Set up project
```

The plugin renders this as a drag-and-drop board. Every change writes back to the same Markdown file.

## Creating a board

Open the command palette (`Ctrl/Cmd + P`) and run **Create new kanban board**. It asks for a name and a folder, and creates a Markdown file there with the required frontmatter and three starter lists. Leave both as they are for a "Kanban Board" in your folder for new notes.

You can also create a board manually — any `.md` file with this frontmatter will be opened as a board:

```yaml
---
kanban-plugin: board
---
```

## Adding a card from anywhere

Run **Add card** from the command palette, or give it a hotkey. Type the card, check the list next to "Add to", and press Enter or **Add**. The dialog starts on the board you are looking at, or else on the list you last added to on this device. If you close it without adding, the text is there the next time, until Obsidian closes.

On Android, a long press on Obsidian's home screen icon has **Add card** too. Obsidian offers plugins no documented way to do this, so a future version could drop that entry; the command does not depend on it.

## Text that is not a card

Text right under a card is part of the card, as it is in any Markdown list, and is indented to match when the board is next saved. So is everything indented under it, blank lines or not: a nested list, code, a further paragraph. Anything else a board file holds, such as a comment, a `###` heading or a table, is listed under its list as **Other text**, or before the lists as **Text above the lists**. It is read-only there: each entry has a button to remove it, with Undo, and you can edit it in the Markdown view. Its place in the file does not change. An `%%` or `<!-- -->` comment inside a card shows when you edit the card.

## Features

- **Add card** from any note, to any board and list (see above)
- **Drag-and-drop** cards between lists, and reorder lists by dragging the grip handle
- **Inline editing** — click a card to edit its text
- **Multi-line cards** — use Shift+Enter to add line breaks within a card, or set Enter to add them (on every device, or only on phones and tablets, where on-screen keyboards have no Shift+Enter); a check-mark button then submits
- **Wikilinks and Markdown links** render as clickable links in card titles
- **Ctrl/Cmd+Click** a link in a card to open it in a new tab
- **Toggle view** — switch between the Kanban board and the raw Markdown editor (`Ctrl/Cmd + P` → **Toggle Kanban/Markdown view**)
- **Card menu** — click or tap the `⋮` button on a card to duplicate, move, archive, or delete it
- **Create notes from cards** — turn a card into a linked note from the card menu
- **Archive** — archive cards to move them out of the board without deleting them
- **Checkboxes** — cards are stored with `- [ ]`/`- [x]` syntax, compatible with Obsidian Tasks and Dataview. Optionally display checkboxes in the UI via Settings. Any other one-character status (`- [-]`, `- [/]`, `- [X]`) is kept as written; the board shows it unchecked unless it is `x` or `X`, and ticking or unticking the card's checkbox replaces it with `x` or a space.
- **Mobile support** — touch-friendly drag-and-drop and always-visible menu buttons

## Migrating from the Kanban plugin

Minimalist Kanban reads the same `kanban-plugin: board` frontmatter and Markdown format as the [Kanban](https://github.com/mgmeyers/obsidian-kanban) plugin. To migrate:

1. Disable the Kanban plugin
2. Enable Minimalist Kanban
3. Open your existing board files — they should render automatically

A few things to note:
- Its archive (`***`, then `## Archive`) is read as the archive, and keeps the `***`. In both plugins the archive runs to the end of the file: a list written after it in the Markdown is archived with it, so add new lists above it.
- Old plugin metadata blocks (`%% kanban:settings %%`) are preserved in the file but ignored.
- Date and time metadata on cards (`@{…}`) isn't supported. It stays in the card's text and shows as written. Lane markers such as `**Complete**` stay in the file but have no effect.
- Other text in the file is shown under its list; see "Text that is not a card".
- All cards are stored with checkbox syntax (`- [ ]`/`- [x]`) for compatibility with Obsidian Tasks.

## Settings

| Setting | Default | Description |
|---|---|---|
| Show checkboxes | Off | Display checkboxes on cards in the board UI |
| Enter key adds new line | Off | When on, Enter adds a new line, and Shift+Enter or a check-mark button next to the text submits. When off, Enter submits and Shift+Enter adds a new line. |
| Enter key adds new line on mobile | Off | The same, on phones and tablets only: Enter adds a new line and the check-mark button submits. On-screen keyboards cannot type Shift+Enter, so this is how to write multi-line cards there. No effect on desktop. |
| Prepend new cards | Off | Add new cards to the top of the list instead of the bottom |
| Show archive list | Off | Display the archive list on boards that have archived cards |

Enter adds a new line if either Enter setting applies: "Enter key adds new line" everywhere, "… on mobile" on phones and tablets. Whenever Enter adds a new line, the add-card box shows the check-mark button while it has focus, and so does the card editor, so there is always a way to submit by tap.

## Building from source

```bash
npm install
npm run build     # Production build → main.js
npm run dev       # Watch mode with source maps
npm test          # Run unit tests
npm run lint      # ESLint + svelte-check + e2e typecheck
npm run test:e2e  # Run e2e tests (requires Obsidian 1.12+ with CLI)
```

See [TESTING.md](docs/TESTING.md) before touching the e2e suite. It documents the
flake patterns that keep it stable, several of which are counter-intuitive —
notably that the `obsidian` CLI reports every error at exit code 0, so a failed
command is indistinguishable from a successful one unless you read its output.

## License

[MIT](LICENSE)
