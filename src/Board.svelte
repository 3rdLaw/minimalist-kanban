<script>
  import Lane from "./Lane.svelte";
  import OtherText from "./OtherText.svelte";
  import { otherText, preambleText, removeOtherText } from "./otherText";
  import { getSortable } from "./sortable";
  const Sortable = getSortable();
  import { Menu, Notice, Platform } from "obsidian";
  import { onDestroy, onMount } from "svelte";
  import { generateId } from "./types";
  import { insertCard } from "./addCard";
  import { setChecked } from "./parser";
  import { availablePath } from "./paths";
  import { provideEditors } from "./editors";

  export let board;
  export let settings;
  export let app;
  export let viewComponent;
  export let filePath;
  export let onChange;

  let boardEl;
  let laneSortable;
  // Sortable joins every list with the same group name, across all open
  // boards. A card dropped on another board can't be moved there (handleItemMove
  // only knows this board's lanes) and snaps back, so don't offer the drop.
  const dragGroup = `kb-items-${generateId()}`;
  /**
   * The undo toast on show: `{ message, undo, subjectId }`, or null. It is
   * drawn by this component at the bottom of the view rather than as an
   * Obsidian Notice, which on a phone sits over the view's header.
   */
  let toast = null;
  let toastTimer = null;
  const UNDO_TOAST_MS = 7000;
  // Card and archive menus close over the lane and card objects they were
  // opened on. Once the board is replaced those objects are no longer on
  // screen, and acting on them would save a card twice or drop it, so the
  // menu must not outlive the board it was built from.
  let openMenu = null;
  let destroyed = false;

  onMount(() => {
    laneSortable = new Sortable(boardEl, {
      animation: 150,
      handle: ".kb-lane-drag-handle",
      // Exclude the archive lane so it neither drags nor shifts the
      // index space that maps drop positions onto board.lanes
      draggable: ".kb-lane:not(.kb-archive-lane)",
      direction: "horizontal",
      onEnd(evt) {
        const { oldIndex, newIndex, item: el } = evt;
        if (oldIndex == null || newIndex == null || oldIndex === newIndex) return;

        if (oldIndex < newIndex) {
          boardEl.insertBefore(el, boardEl.children[oldIndex]);
        } else {
          boardEl.insertBefore(el, boardEl.children[oldIndex + 1]);
        }

        const [lane] = board.lanes.splice(oldIndex, 1);
        board.lanes.splice(newIndex, 0, lane);
        board = board;
        save();
      },
    });

    // On mobile, the browser auto-scrolls ancestor elements when an input
    // gets focus (to keep it visible above the virtual keyboard).  We can't
    // control Obsidian's containers via CSS, so we walk up from .kb-view
    // and reset any unwanted scrollTop after the browser finishes scrolling.
    let cleanupMobile;
    if (Platform.isMobile) {
      const viewEl = boardEl.closest(".kb-view");

      function resetAncestorScroll() {
        let el = viewEl;
        while (el) {
          if (el.scrollTop !== 0) el.scrollTop = 0;
          el = el.parentElement;
        }
      }

      function onFocusIn() {
        window.requestAnimationFrame(resetAncestorScroll);
        window.setTimeout(resetAncestorScroll, 120);
      }

      boardEl.addEventListener("focusin", onFocusIn);
      cleanupMobile = () => boardEl.removeEventListener("focusin", onFocusIn);
    }

    return () => {
      laneSortable?.destroy();
      cleanupMobile?.();
    };
  });

  // The undo closures reference this component's board; if the component
  // is torn down (file closed, external re-render) the toast must go too.
  onDestroy(() => {
    destroyed = true;
    retireBoardState();
  });

  function save() {
    onChange(board);
  }

  // Every card and list-name editor on this board; see editors.ts.
  const editors = provideEditors();

  /**
   * Called by the view as it closes, while this component is still live:
   * commits every open card or list-name edit, as a tap on Done would.
   * Leaving it to the blur the closing view causes would make the commit
   * depend on whether the browser blurs an input it removes, and on when.
   */
  export function commitEdits() {
    for (const editor of [...editors]) editor.commit();
  }

  /** The "Add card" command, on the board it adds to. */
  export function addCard(laneId, title) {
    handleItemAdd({ laneId, title });
  }

  /**
   * Called by the view after it swaps in a re-parsed board without
   * remounting. The undo closures hold the previous board's lane and card
   * objects, so they cannot act on the new one; retire the toast as a
   * remount would have.
   */
  export function externalUpdate() {
    retireBoardState();
  }

  function retireBoardState() {
    hideToast();
    openMenu?.hide();
    openMenu = null;
  }

  function showMenu(menu, event) {
    openMenu?.hide();
    openMenu = menu;
    menu.showAtMouseEvent(event);
  }

  /**
   * Retires a pending undo whose subject has since been acted on. Without
   * this the "Card archived" toast stays clickable after the card has been
   * restored by hand, and clicking it would do nothing.
   */
  function invalidateUndo(subjectId) {
    if (toast && toast.subjectId !== null && toast.subjectId === subjectId) {
      hideToast();
    }
  }

  // `undo` reverses just the action that triggered the toast, so other
  // changes made while the toast is visible are kept. `subjectId` is the
  // card or list the undo would restore; see invalidateUndo. A new toast
  // replaces the one on show, whose undo is then no longer offered.
  function showUndoToast(message, undo, subjectId = null) {
    hideToast();
    toast = { message, undo, subjectId };
    toastTimer = window.setTimeout(hideToast, UNDO_TOAST_MS);
  }

  function hideToast() {
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = null;
    toast = null;
  }

  function runUndo(e) {
    // Only the toast on show can act. The button of one already replaced or
    // closed is out of the document, and must not run the undo of the toast
    // that replaced it.
    if (!toast || !e.currentTarget.isConnected) return;
    const { undo } = toast;
    hideToast();
    undo();
    board = board;
    save();
  }

  /**
   * Adds the board's lists to `menu` under `title`: a submenu on desktop, and
   * on phones, whose menus are flat, a heading with the lists after it.
   *
   * `MenuItem.setSubmenu()` is absent from Obsidian's published typings, so
   * it can change or disappear without a deprecation. Feature-detect it and
   * fall back to the flat list.
   */
  function addListChoices(menu, title, addLists) {
    let lists = menu;
    menu.addItem((i) => {
      i.setTitle(title);
      /** @type {{ setSubmenu?: () => import("obsidian").Menu }} */
      const maybeNested = i;
      if (Platform.isPhone || typeof maybeNested.setSubmenu !== "function") {
        // A label only looks like a heading: before 1.16 a tap on it still
        // closes the menu, unless it is disabled too.
        i.setIsLabel(true).setDisabled(true);
      } else {
        i.setIcon("arrow-right");
        lists = maybeNested.setSubmenu();
      }
    });
    addLists(lists);
  }

  function addLane() {
    board.lanes.push({ id: generateId(), title: "New List", items: [] });
    board = board;
    save();
  }

  // ── Lane events ────────────────────────────────────────

  function handleItemMove(detail) {
    const { fromLaneId, toLaneId, oldIndex, newIndex } = detail;
    const fromLane = board.lanes.find((l) => l.id === fromLaneId);
    const toLane = board.lanes.find((l) => l.id === toLaneId);
    if (!fromLane || !toLane) return;
    const [item] = fromLane.items.splice(oldIndex, 1);
    toLane.items.splice(newIndex, 0, item);
    board = board;
    save();
  }

  function handleLaneDelete(detail) {
    const idx = board.lanes.findIndex((l) => l.id === detail.laneId);
    if (idx < 0) return;
    const [lane] = board.lanes.splice(idx, 1);
    board = board;
    save();
    showUndoToast(
      `List "${lane.title}" deleted`,
      () => {
        if (board.lanes.includes(lane)) return;
        board.lanes.splice(Math.min(idx, board.lanes.length), 0, lane);
      },
      lane.id
    );
  }

  function handleLaneRename(detail) {
    const lane = board.lanes.find((l) => l.id === detail.laneId);
    if (lane) {
      lane.title = detail.title;
      board = board;
      save();
    }
  }

  function handleLaneMove(detail) {
    const { laneId, direction } = detail;
    const idx = board.lanes.findIndex((l) => l.id === laneId);
    if (idx < 0) return;
    const newIdx = idx + direction;
    if (newIdx < 0 || newIdx >= board.lanes.length) return;
    const [lane] = board.lanes.splice(idx, 1);
    board.lanes.splice(newIdx, 0, lane);
    board = board;
    save();
  }

  function handleItemAdd(detail) {
    const lane = board.lanes.find((l) => l.id === detail.laneId);
    if (lane) {
      insertCard(lane, detail.title, settings.prependCards);
      board = board;
      save();
    }
  }

  function handleItemEdit(detail) {
    const lane = board.lanes.find((l) => l.id === detail.laneId);
    if (lane) {
      const item = lane.items.find((i) => i.id === detail.itemId);
      if (item) {
        item.title = detail.title;
        if (detail.checked !== undefined) setChecked(item, detail.checked);
        board = board;
        save();
      }
    }
  }

  // ── Other text ─────────────────────────────────────────

  function handleOtherTextRemove(entries) {
    const restore = removeOtherText(entries);
    board = board;
    save();
    const what = entries.every((e) => e.comment) ? "Comment" : "Text";
    showUndoToast(entries.length > 1 ? "Other text removed" : `${what} removed`, restore);
  }

  $: aboveLists = preambleText(board);
  $: archiveText = otherText(board.archiveExtra);

  // ── Item context menu ──────────────────────────────────

  function handleItemShowMenu(detail) {
    const { laneId, itemId, event } = detail;
    const lane = board.lanes.find((l) => l.id === laneId);
    if (!lane) return;
    const item = lane.items.find((i) => i.id === itemId);
    if (!item) return;

    const menu = new Menu();

    menu.addItem((i) =>
      i
        .setTitle("Edit card")
        .setIcon("pencil")
        .onClick(() => {
          window.setTimeout(() => {
            const el = boardEl.querySelector(
              `[data-id="${itemId}"] .kb-item-title`
            );
            el?.click();
          }, 0);
        })
    );

    menu.addItem((i) =>
      i
        .setTitle("New note from card")
        .setIcon("file-plus")
        .onClick(() => newNoteFromCard(lane, item))
    );

    menu.addSeparator();

    menu.addItem((i) =>
      i
        .setTitle("Duplicate card")
        .setIcon("copy")
        .onClick(() => {
          const idx = lane.items.indexOf(item);
          const clone = { ...item, id: generateId() };
          lane.items.splice(idx + 1, 0, clone);
          board = board;
          save();
        })
    );

    menu.addItem((i) =>
      i
        .setTitle("Move to top")
        .setIcon("arrow-up-to-line")
        .onClick(() => {
          const idx = lane.items.indexOf(item);
          if (idx > 0) {
            lane.items.splice(idx, 1);
            lane.items.unshift(item);
            board = board;
            save();
          }
        })
    );

    menu.addItem((i) =>
      i
        .setTitle("Move to bottom")
        .setIcon("arrow-down-to-line")
        .onClick(() => {
          const idx = lane.items.indexOf(item);
          if (idx < lane.items.length - 1) {
            lane.items.splice(idx, 1);
            lane.items.push(item);
            board = board;
            save();
          }
        })
    );

    // Lists, one row each, go last on a phone: a board with many would push
    // Archive and Delete off the screen.
    const addMoveToList = () => {
      if (board.lanes.length < 2) return;
      addListChoices(menu, "Move to list", (target) => {
        for (const targetLane of board.lanes) {
          target.addItem((si) => {
            si.setTitle(targetLane.title)
              .setIcon("columns-3")
              .setChecked(targetLane.id === laneId)
              .onClick(() => {
                if (targetLane.id === laneId) return;
                const idx = lane.items.indexOf(item);
                lane.items.splice(idx, 1);
                if (settings.prependCards) {
                  targetLane.items.unshift(item);
                } else {
                  targetLane.items.push(item);
                }
                board = board;
                save();
              });
          });
        }
      });
    };
    if (!Platform.isPhone) addMoveToList();

    menu.addSeparator();

    menu.addItem((i) =>
      i
        .setTitle("Archive card")
        .setIcon("archive")
        .onClick(() => {
          const idx = lane.items.indexOf(item);
          lane.items.splice(idx, 1);
          board.archive.push(item);
          board = board;
          save();
          showUndoToast(
            "Card archived",
            () => {
              // The card may have been restored or deleted from the archive
              // while the toast was up. Re-inserting it then would put the
              // same id into two keyed lists — Svelte throws, and a
              // multi-lane board would persist the card twice.
              if (!board.archive.some((a) => a.id === item.id)) return;
              if (!board.lanes.includes(lane)) return;
              board.archive = board.archive.filter((a) => a.id !== item.id);
              lane.items.splice(Math.min(idx, lane.items.length), 0, item);
            },
            item.id
          );
        })
    );

    menu.addItem((i) =>
      i
        .setTitle("Delete card")
        .setIcon("trash-2")
        .onClick(() => {
          const idx = lane.items.findIndex((it) => it.id === itemId);
          if (idx < 0) return;
          const [removed] = lane.items.splice(idx, 1);
          board = board;
          save();
          showUndoToast(
            "Card deleted",
            () => {
              if (!board.lanes.includes(lane)) return;
              lane.items.splice(Math.min(idx, lane.items.length), 0, removed);
            },
            removed.id
          );
        })
    );

    if (Platform.isPhone && board.lanes.length > 1) {
      menu.addSeparator();
      addMoveToList();
    }

    showMenu(menu, event);
  }

  // ── Archive lane actions ───────────────────────────────

  function handleArchiveItemMenu(detail) {
    const { itemId, event } = detail;
    const item = board.archive.find((i) => i.id === itemId);
    if (!item) return;

    const menu = new Menu();

    if (board.lanes.length > 0) {
      menu.addItem((i) =>
        i
          .setTitle("Restore card")
          .setIcon("archive-restore")
          .onClick(() => {
            invalidateUndo(itemId);
            board.archive = board.archive.filter((i) => i.id !== itemId);
            const target = board.lanes[board.lanes.length - 1];
            if (settings.prependCards) {
              target.items.unshift(item);
            } else {
              target.items.push(item);
            }
            board = board;
            save();
          })
      );
    }

    const addRestoreToList = () => {
      if (board.lanes.length < 2) return;
      addListChoices(menu, "Restore to list", (target) => {
        for (const targetLane of board.lanes) {
          target.addItem((si) => {
            si.setTitle(targetLane.title)
              .setIcon("columns-3")
              .onClick(() => {
                invalidateUndo(itemId);
                board.archive = board.archive.filter((i) => i.id !== itemId);
                if (settings.prependCards) {
                  targetLane.items.unshift(item);
                } else {
                  targetLane.items.push(item);
                }
                board = board;
                save();
              });
          });
        }
      });
    };
    if (!Platform.isPhone) addRestoreToList();

    menu.addSeparator();

    menu.addItem((i) =>
      i
        .setTitle("Delete card")
        .setIcon("trash-2")
        .onClick(() => {
          const idx = board.archive.findIndex((i) => i.id === itemId);
          if (idx < 0) return;
          const [removed] = board.archive.splice(idx, 1);
          board = board;
          save();
          showUndoToast(
            "Card deleted",
            () => {
              if (board.archive.some((a) => a.id === removed.id)) return;
              board.archive.splice(Math.min(idx, board.archive.length), 0, removed);
            },
            removed.id
          );
        })
    );

    if (Platform.isPhone && board.lanes.length > 1) {
      menu.addSeparator();
      addRestoreToList();
    }

    showMenu(menu, event);
  }

  // ── New note from card ─────────────────────────────────

  async function newNoteFromCard(lane, item) {
    // Sanitize title for filename
    let name = item.title
      .split("\n")[0]
      .replace(/!\[\[([^\]]+)\]\]/g, "$1") // embeds
      .replace(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g, "$1") // wikilinks
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1") // md links
      .replace(/#(\w+)/g, "$1") // tags
      .replace(/[\\/:*?"<>|]/g, "") // illegal chars
      .replace(/[#^[\]]/g, "") // chars that break Obsidian links
      .replace(/\s+/g, " ")
      .trim();
    if (!name) name = "Untitled";

    // Determine folder (same as kanban file)
    const folder = filePath.includes("/")
      ? filePath.substring(0, filePath.lastIndexOf("/"))
      : "";
    const fullPath = availablePath(app.vault, folder, name);

    // The card becomes a link, so the note keeps everything the filename
    // couldn't: further lines, tags, links. A card that is just the name adds
    // nothing, so its note starts empty.
    const originalTitle = item.title;
    const body = originalTitle.trim() === name ? "" : originalTitle;
    let newFile;
    try {
      newFile = await app.vault.create(fullPath, body);
    } catch (err) {
      new Notice(`Couldn't create ${fullPath}: ${err instanceof Error ? err.message : err}`);
      return;
    }

    // Open in new pane
    const leaf = app.workspace.getLeaf("split");
    await leaf.openFile(newFile);

    // The board may have been replaced while awaiting (an external change):
    // link the card only if it is still on screen, unchanged.
    const current = destroyed
      ? null
      : board.lanes.flatMap((l) => l.items).find((i) => i.id === item.id);
    if (!current || current.title !== originalTitle) {
      new Notice(`Created ${newFile.path}, but the card changed before it could be linked.`);
      return;
    }
    current.title = app.fileManager.generateMarkdownLink(newFile, filePath);
    board = board;
    save();
  }
</script>

<div class="kb-board" bind:this={boardEl}>
  {#each board.lanes as lane, i (lane.id)}
    <Lane
      {lane}
      {settings}
      {app}
      {viewComponent}
      {filePath}
      laneIndex={i}
      laneCount={board.lanes.length}
      {dragGroup}
      onItemMove={handleItemMove}
      onLaneDelete={handleLaneDelete}
      onLaneRename={handleLaneRename}
      onLaneMove={handleLaneMove}
      onItemAdd={handleItemAdd}
      onItemEdit={handleItemEdit}
      onItemShowMenu={handleItemShowMenu}
      onOtherTextRemove={handleOtherTextRemove}
    />
  {/each}
  <!-- Shown before the lists, where it is in the file, by its CSS order: an
       element before them here would shift the positions SortableJS counts. -->
  {#if aboveLists.length > 0}
    <div class="kb-above-lists">
      <OtherText entries={aboveLists} label="Text above the lists" onRemove={handleOtherTextRemove} />
    </div>
  {/if}
  {#if settings.showArchive && (board.archive.length > 0 || archiveText.length > 0)}
    <div class="kb-lane kb-archive-lane">
      <div class="kb-lane-header">
        <svg class="kb-archive-icon" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>
        <h3 class="kb-lane-title" style="cursor: default;">Archive</h3>
        <span class="kb-lane-count">{board.archive.length}</span>
      </div>
      <div class="kb-lane-items">
        {#each board.archive as item (item.id)}
          <div class="kb-item kb-archive-item" data-id={item.id}>
            <span class="kb-item-title">{item.title}</span>
            <!-- svelte-ignore a11y-click-events-have-key-events -->
            <button
              class="kb-menu-btn"
              on:click={(e) => handleArchiveItemMenu({ itemId: item.id, event: e })}
              on:mousedown|stopPropagation
              on:touchstart|stopPropagation
              aria-label="Card menu"
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/></svg>
            </button>
          </div>
        {/each}
      </div>
      <OtherText entries={archiveText} onRemove={handleOtherTextRemove} />
    </div>
  {/if}
  <div class="kb-add-lane">
    {#if board.lanes.length === 0}
      <p class="kb-no-lists">
        This board has no lists yet. Add one here, or as a <code>## Heading</code> in the Markdown.
      </p>
    {/if}
    <button class="kb-add-lane-btn" on:click={addLane}>+ Add List</button>
  </div>
</div>
<!-- Outside .kb-board so it does not scroll with the lists. The live region
     is always there, so a toast appearing in it is announced. -->
<div class="kb-toast-region" role="status" aria-live="polite">
  {#if toast}
    {#key toast}
      <div class="kb-undo-toast">
        <span class="kb-undo-message">{toast.message}</span>
        <button class="kb-undo-btn" on:click={runUndo}>Undo</button>
        <button class="kb-undo-dismiss clickable-icon" aria-label="Dismiss" on:click={hideToast}>
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
        </button>
      </div>
    {/key}
  {/if}
</div>
