<script>
  import Item from "./Item.svelte";
  import OtherText from "./OtherText.svelte";
  import { otherText } from "./otherText";
  import { getSortable } from "./sortable";
  const Sortable = getSortable();
  import { Menu, Platform } from "obsidian";
  import { enterAddsNewline, isSubmitKey } from "./enterKey";
  import { onMount, tick } from "svelte";
  import { LinkSuggest } from "./LinkSuggest";
  import { followKeyboard } from "./followKeyboard";
  import { registerEditor } from "./editors";
  import { explainEmptyEdit } from "./emptyEdit";
  import { cardDragEnded, cardDragStarted } from "./cardDrag";

  export let lane;
  export let settings;
  export let app;
  export let viewComponent;
  export let filePath;
  export let laneIndex;
  export let laneCount;
  /** Sortable group shared by this board's lanes and no other board's. */
  export let dragGroup = "kb-items";
  /** @type {(detail: any) => void} */
  export let onItemMove = () => {};
  /** @type {(detail: any) => void} */
  export let onLaneRename = () => {};
  /** @type {(detail: any) => void} */
  export let onLaneDelete = () => {};
  /** @type {(detail: any) => void} */
  export let onLaneMove = () => {};
  /** @type {(detail: any) => void} */
  export let onItemAdd = () => {};
  /** @type {(detail: any) => void} */
  export let onItemEdit = () => {};
  /** @type {(detail: any) => void} */
  export let onItemShowMenu = () => {};
  /** @type {(entries: import("./otherText").OtherTextEntry[]) => void} */
  export let onOtherTextRemove = () => {};

  let itemsEl;
  let sortableInstance;
  let editingTitle = false;
  let titleDraft = "";
  let titleInput;
  let newItemTitle = "";
  let addCardInput;
  let linkSuggest;
  // The board can be renamed or moved while this list is mounted.
  $: linkSuggest?.setSourcePath(filePath);
  let laneMenu;
  /** Whether the add-card box has focus: the submit button shows only then. */
  let addFocused = false;

  // When Enter adds a new line it cannot submit, so a button must.
  $: enterNewline = enterAddsNewline(settings, Platform.isMobile);

  // Closing the view commits a list name being edited (KanbanView.teardown).
  const unregisterEditor = registerEditor({ commit: () => finishEditTitle() });
  let cancelNotice = null;

  onMount(() => {
    sortableInstance = new Sortable(itemsEl, {
      group: dragGroup,
      animation: 150,
      draggable: ".kb-item",
      filter: ".kb-menu-btn",
      preventOnFilter: false,
      delay: 150,
      delayOnTouchOnly: true,
      touchStartThreshold: 5,
      // A drag must not end by opening the card's editor (cardDrag.ts).
      onStart(evt) {
        cardDragStarted(evt.item);
      },
      onEnd(evt) {
        const { from, to, oldIndex, newIndex, item: el } = evt;
        cardDragEnded(el);
        if (oldIndex == null || newIndex == null) return;

        // Undo SortableJS DOM manipulation so Svelte stays in control
        if (from !== to) {
          to.removeChild(el);
          from.insertBefore(el, from.children[oldIndex] || null);
        } else if (oldIndex !== newIndex) {
          if (oldIndex < newIndex) {
            from.insertBefore(el, from.children[oldIndex]);
          } else {
            from.insertBefore(el, from.children[oldIndex + 1]);
          }
        }

        onItemMove({
          fromLaneId: from.dataset.laneId,
          toLaneId: to.dataset.laneId,
          oldIndex,
          newIndex,
        });
      },
    });

    linkSuggest = new LinkSuggest(app, filePath);
    if (addCardInput) linkSuggest.attach(addCardInput);

    return () => {
      unregisterEditor();
      cancelNotice?.();
      stopFollowing?.();
      sortableInstance?.destroy();
      linkSuggest?.destroy();
      laneMenu?.hide();
    };
  });

  /** Stops keeping the add-card box in view; set while it has focus on a phone. */
  let stopFollowing = null;

  // The add-card box grows with its text. Without a limit, a long text left
  // the list above it a sliver (14 lines squeezed it to 75px on a phone), so
  // the box stops at 40% of the board's height and scrolls from there,
  // measured when it takes focus, on each input and, on a phone, as Obsidian
  // shrinks the board for the keyboard.
  const ADD_BOX_SHARE = 0.4;

  function capAddBox() {
    const board = addCardInput?.closest(".kb-board");
    if (!board) return;
    const cs = getComputedStyle(board);
    const height = board.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    addCardInput.setCssProps({ "--kb-add-max-height": `${Math.max(0, Math.round(height * ADD_BOX_SHARE))}px` });
  }

  function handleAddFocus() {
    addFocused = true;
    capAddBox();
    // Keep the box above the keyboard as the card editor is kept (see
    // followKeyboard.ts): in landscape it is otherwise left under it.
    if (Platform.isMobile && addCardInput) {
      stopFollowing?.();
      stopFollowing = followKeyboard(addCardInput, [itemsEl, addCardInput], capAddBox);
    }
  }

  function handleAddBlur() {
    addFocused = false;
    stopFollowing?.();
    stopFollowing = null;
  }

  function startEditTitle() {
    titleDraft = lane.title;
    editingTitle = true;
    window.setTimeout(() => titleInput?.focus(), 0);
  }

  /** Returns whether the name was cleared, in which case the list keeps its own. */
  function finishEditTitle() {
    if (!editingTitle) return false;
    editingTitle = false;
    const trimmed = titleDraft.trim();
    if (trimmed && trimmed !== lane.title) {
      onLaneRename({ laneId: lane.id, title: trimmed });
    }
    return !trimmed && lane.title.trim() !== "";
  }

  function handleTitleBlur() {
    if (!finishEditTitle()) return;
    cancelNotice = explainEmptyEdit(
      itemsEl.ownerDocument,
      'A list needs a name. To remove it, use "Delete list" in its menu.'
    );
  }

  function handleTitleKeydown(e) {
    if (e.isComposing) return;
    if (e.key === "Enter") titleInput?.blur();
    else if (e.key === "Escape") editingTitle = false;
  }

  function deleteLane() {
    onLaneDelete({ laneId: lane.id });
  }

  function showLaneMenu(e) {
    laneMenu?.hide();
    const menu = new Menu();
    laneMenu = menu;
    menu.addItem((i) =>
      i
        .setTitle("Edit list name")
        .setIcon("pencil")
        .onClick(() => startEditTitle())
    );
    if (laneCount > 1) {
      menu.addSeparator();
      if (laneIndex > 0) {
        menu.addItem((i) =>
          i
            .setTitle("Move list left")
            .setIcon("arrow-left")
            .onClick(() => onLaneMove({ laneId: lane.id, direction: -1 }))
        );
      }
      if (laneIndex < laneCount - 1) {
        menu.addItem((i) =>
          i
            .setTitle("Move list right")
            .setIcon("arrow-right")
            .onClick(() => onLaneMove({ laneId: lane.id, direction: 1 }))
        );
      }
    }
    menu.addSeparator();
    menu.addItem((i) =>
      i
        .setTitle("Delete list")
        .setIcon("trash-2")
        .onClick(() => deleteLane())
    );
    menu.showAtMouseEvent(e);
  }

  function submitNewItem() {
    const trimmed = newItemTitle.trim();
    if (!trimmed) return;
    onItemAdd({ laneId: lane.id, title: trimmed });
    newItemTitle = "";
    linkSuggest?.close();
    if (!settings.prependCards) {
      tick().then(() => {
        itemsEl.scrollTop = itemsEl.scrollHeight;
      });
    }
  }

  function handleAddKeydown(e) {
    if (e.isComposing) return;
    if (linkSuggest?.handleKeydown(e)) return;

    if (isSubmitKey(e, enterNewline)) {
      e.preventDefault();
      submitNewItem();
    }
  }

  // The submit button must not take focus: on a phone that would close the
  // keyboard, and the box should stay ready for the next card, as after Enter.
  function keepFocus(e) {
    e.preventDefault();
  }

  function handleItemEdit(detail) {
    onItemEdit({ laneId: lane.id, ...detail });
  }

  function handleItemShowMenu(detail) {
    onItemShowMenu({ laneId: lane.id, ...detail });
  }
</script>

<div class="kb-lane">
  <div class="kb-lane-header">
    <!-- svelte-ignore a11y-no-static-element-interactions -->
    <div class="kb-lane-drag-handle" on:mousedown|stopPropagation on:touchstart|stopPropagation>
      <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="5" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="19" r="1"/></svg>
    </div>
    {#if editingTitle}
      <input
        bind:this={titleInput}
        bind:value={titleDraft}
        on:blur={handleTitleBlur}
        on:keydown={handleTitleKeydown}
        data-draft-original={lane.title}
        data-draft-label="List name"
        class="kb-lane-title-input"
        enterkeyhint="done"
      />
    {:else}
      <!-- svelte-ignore a11y-click-events-have-key-events -->
      <!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
      <h3 class="kb-lane-title" on:click={startEditTitle}>{lane.title}</h3>
    {/if}
    <span class="kb-lane-count">{lane.items.length}</span>
    <button class="kb-menu-btn" on:click={showLaneMenu} aria-label="List menu">
      <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/></svg>
    </button>
  </div>

  <div class="kb-lane-items" data-lane-id={lane.id} bind:this={itemsEl}>
    {#each lane.items as item (item.id)}
      <Item
        {item}
        {settings}
        {app}
        {viewComponent}
        {filePath}
        onEdit={handleItemEdit}
        onShowMenu={handleItemShowMenu}
      />
    {/each}
  </div>

  <OtherText entries={otherText(lane.extra)} onRemove={onOtherTextRemove} />

  <div class="kb-lane-footer">
    <div class="kb-input-wrap">
      <textarea
        bind:this={addCardInput}
        bind:value={newItemTitle}
        on:keydown={handleAddKeydown}
        on:input={capAddBox}
        on:focus={handleAddFocus}
        on:blur={handleAddBlur}
        placeholder="+ Add a card"
        data-draft-label="New card in {lane.title}"
        class="kb-add-item-input"
        class:has-submit={enterNewline && addFocused}
        enterkeyhint={enterNewline ? "enter" : "send"}
        rows="1"
      ></textarea>
      {#if enterNewline && addFocused}
        <button
          class="kb-submit-btn"
          class:is-empty={!newItemTitle.trim()}
          on:pointerdown={keepFocus}
          on:mousedown={keepFocus}
          on:click={submitNewItem}
          aria-label="Add card"
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>
        </button>
      {/if}
    </div>
  </div>
</div>
