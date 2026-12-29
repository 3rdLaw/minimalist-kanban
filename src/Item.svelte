<script>
  import { MarkdownRenderer, Platform } from "obsidian";
  import { afterUpdate, onDestroy, onMount } from "svelte";
  import { LinkSuggest } from "./LinkSuggest";
  import { enterAddsNewline, isSubmitKey } from "./enterKey";
  import { followKeyboard } from "./followKeyboard";
  import { registerEditor } from "./editors";
  import { explainEmptyEdit } from "./emptyEdit";
  import { clickEndsCardDrag, forgetCardDrag } from "./cardDrag";

  export let item;
  export let settings;
  export let app;
  export let viewComponent;
  export let filePath;
  /** @type {(detail: any) => void} */
  export let onEdit = () => {};
  /** @type {(detail: any) => void} */
  export let onShowMenu = () => {};

  let editing = false;
  let editValue = "";
  let editInput;
  let titleEl;
  let lastRenderedTitle = "";
  /** The board path the title was last rendered against: links resolve from it. */
  let lastRenderedPath = "";
  let renderVersion = 0;
  let linkSuggest;
  // The board can be renamed or moved while this card is being edited.
  $: linkSuggest?.setSourcePath(filePath);

  // When Enter adds a new line it cannot submit, so a button must.
  $: enterNewline = enterAddsNewline(settings, Platform.isMobile);

  function renderMarkdown(el) {
    if (!el || !app) return;
    if (lastRenderedTitle === item.title && lastRenderedPath === filePath) return;
    const version = ++renderVersion;
    lastRenderedTitle = item.title;
    lastRenderedPath = filePath;
    const title = item.title;
    // Render off-DOM: an older asynchronous render must never be able to
    // append stale content into the visible card while a newer one is pending.
    const renderedEl = createDiv();
    const applyRender = () => {
      if (version !== renderVersion || title !== item.title) return;
      el.replaceChildren(...renderedEl.childNodes);
      // Unwrap <p> tags for inline display — join with <br> to preserve line
      // breaks. Only when every top-level block is a <p>: mixed output (a
      // paragraph followed by a list, say) must keep its other blocks.
      const blocks = Array.from(el.children);
      const inline = blocks.length > 0 && blocks.every((b) => b.tagName === "P");
      if (inline) {
        const fragment = createFragment();
        blocks.forEach((p, i) => {
          if (i > 0) fragment.createEl("br");
          fragment.append(...p.childNodes);
        });
        el.replaceChildren(fragment);
      }
      // Anything else is laid out as blocks (styles.css, .kb-item-blocks):
      // the newlines the renderer leaves between them are not text.
      el.classList.toggle("kb-item-blocks", blocks.length > 0 && !inline);
      // Strip leading newlines from text nodes after <br> to avoid double breaks with pre-wrap
      el.querySelectorAll("br").forEach((br) => {
        const next = br.nextSibling;
        if (next && next.nodeType === 3 && next.textContent) {
          next.textContent = next.textContent.replace(/^\n/, "");
        }
      });
      // Make internal links clickable (Ctrl/Cmd+Click opens in new tab)
      el.querySelectorAll("a.internal-link").forEach((a) => {
        a.addEventListener("click", (e) => {
          e.stopPropagation();
          e.preventDefault();
          const href = a.dataset.href || a.getAttribute("href");
          const newTab = e.ctrlKey || e.metaKey;
          app.workspace.openLinkText(href, filePath, newTab ? "tab" : false);
        });
      });
      // Make external links open in browser
      el.querySelectorAll("a.external-link").forEach((a) => {
        a.addEventListener("click", (e) => {
          e.stopPropagation();
        });
      });
    };
    MarkdownRenderer.render(app, title, renderedEl, filePath, viewComponent).then(applyRender, () => {
      // Failed render: clear the memo (unless a newer render superseded
      // this one) so the next update retries instead of staying blank.
      if (version === renderVersion) lastRenderedTitle = "";
    });
  }

  onMount(() => {
    if (titleEl) renderMarkdown(titleEl);
  });

  // Closing the view commits an open edit through this (KanbanView.teardown).
  const unregisterEditor = registerEditor({ commit: () => finishEdit() });
  let cancelNotice = null;

  // If the card unmounts mid-edit (board re-render, lane deleted), the
  // suggestion popup lives in document.body and must be removed here.
  onDestroy(() => {
    unregisterEditor();
    cancelNotice?.();
    stopFollowing?.();
    linkSuggest?.destroy();
    linkSuggest = null;
  });

  afterUpdate(() => {
    if (!editing && titleEl) {
      renderMarkdown(titleEl);
    }
  });

  function autoResize(el) {
    if (!el) return;
    // Drop the inline height first so scrollHeight measures the text, not the
    // previous size (no stylesheet sets a height, so this is height: auto).
    el.setCssProps({ height: "" });
    el.setCssProps({ height: el.scrollHeight + "px" });
  }

  // As the text grows, the card can grow past the bottom of a list that
  // scrolls, taking its last lines and the check button out of sight. Scroll
  // the list (only the list: scrolling Obsidian's containers would move the
  // whole board) so the card's bottom, where the button is, stays in view.
  function keepCardInList(el) {
    const card = el?.closest(".kb-item");
    const list = card?.closest(".kb-lane-items");
    if (!card || !list) return;
    const c = card.getBoundingClientRect();
    const l = list.getBoundingClientRect();
    const bottom = l.bottom - parseFloat(getComputedStyle(list).paddingBottom || "0");
    if (c.bottom > bottom) list.scrollTop += c.bottom - bottom;
  }

  function handleInput() {
    autoResize(editInput);
    keepCardInList(editInput);
  }

  let cardEl;

  // Anything in the card that acts for itself: the ⋮ button, the checkbox,
  // and links and buttons in the rendered Markdown. A tag is left out: a tap
  // on one opens the editor, as it always has. So is a task checkbox in the
  // rendered Markdown: nothing saves its state, so letting it tick would show
  // a done task the file does not have; the editor is where it can be ticked.
  const OWN_CLICKS =
    "a:not(.tag), button, input:not(.task-list-item-checkbox), textarea, select, label, summary, [contenteditable]";

  // A tap or click anywhere else on the card opens its editor, not only on
  // its line of text: on a phone most of a short card is the height of the
  // ⋮ button below the text.
  function handleCardClick(e) {
    if (editing) return;
    if (clickEndsCardDrag(cardEl)) return;
    // (Duck-typed: in a popout window the node is not this window's Element.)
    const own = e.target?.closest?.(OWN_CLICKS);
    if (own && cardEl.contains(own)) return;
    // Ctrl/Cmd+Click: if the click didn't land on a rendered link,
    // try to extract a wikilink from the raw title and open it
    if ((e.ctrlKey || e.metaKey) && titleEl) {
      const wikiMatch = item.title.match(/\[\[([^\]|]+)/);
      if (wikiMatch) {
        e.preventDefault();
        app.workspace.openLinkText(wikiMatch[1], filePath, "tab");
        return;
      }
    }
    startEdit();
  }

  function handlePointerDown() {
    forgetCardDrag(cardEl);
  }

  function startEdit() {
    editing = true;
    editValue = item.title;
    lastRenderedTitle = "";
    window.setTimeout(() => {
      if (editInput) {
        autoResize(editInput);
        editInput.focus();
        if (Platform.isMobile) {
          const end = editInput.value.length;
          editInput.setSelectionRange(end, end);
        } else {
          editInput.select();
        }
        linkSuggest = new LinkSuggest(app, filePath);
        linkSuggest.attach(editInput);
        if (Platform.isMobile) followCard(editInput.closest(".kb-item"));
      }
    }, 0);
  }

  // On a phone, keep the card in view while the keyboard opens (see
  // followKeyboard.ts). Following stops when the edit ends.
  let stopFollowing = null;

  function followCard(card) {
    stopFollowing?.();
    const list = card?.closest(".kb-lane-items");
    if (!card || !list) return;
    const stop = followKeyboard(card, [list]);
    stopFollowing = () => {
      stop();
      stopFollowing = null;
    };
  }

  /** Returns whether the text was cleared, in which case the card keeps its own. */
  function finishEdit() {
    stopFollowing?.();
    if (!editing) return false;
    editing = false;
    linkSuggest?.destroy();
    linkSuggest = null;
    const trimmed = editValue.trim();
    // Compare against the trimmed title: a card read from the file can end in
    // spaces, and opening and closing its editor is not an edit.
    if (trimmed && trimmed !== item.title.trim()) {
      onEdit({ itemId: item.id, title: trimmed });
    }
    return !trimmed && item.title.trim() !== "";
  }

  function handleEditBlur() {
    if (!finishEdit()) return;
    cancelNotice = explainEmptyEdit(
      cardEl.ownerDocument,
      'A card can\'t be empty. To remove it, use "Delete card" in its menu.'
    );
  }

  function handleKeydown(e) {
    if (e.isComposing) return;
    if (linkSuggest?.handleKeydown(e)) return;

    if (isSubmitKey(e, enterNewline)) {
      e.preventDefault();
      editInput?.blur();
    } else if (e.key === "Escape") {
      stopFollowing?.();
      linkSuggest?.destroy();
      linkSuggest = null;
      editing = false;
    }
  }

  // The submit button must not take focus before its click: it commits by
  // blurring the editor, exactly as Enter-submit does.
  function keepFocus(e) {
    e.preventDefault();
    e.stopPropagation();
  }

  function commitEdit(e) {
    e.stopPropagation();
    editInput?.blur();
  }

  function toggleChecked(e) {
    e.stopPropagation();
    onEdit({
      itemId: item.id,
      title: item.title,
      checked: !item.checked,
    });
  }

  // A drag that started on the checkbox can end in a click on it too.
  function handleCheckClick(e) {
    if (clickEndsCardDrag(cardEl)) e.preventDefault();
  }

  function showMenu(e) {
    e.stopPropagation();
    onShowMenu({ itemId: item.id, event: e });
  }
</script>

<!-- Keyboard users edit from the ⋮ menu ("Edit card"), which clicks the
     card's text; the card itself is not a tab stop. -->
<!-- svelte-ignore a11y-click-events-have-key-events -->
<!-- svelte-ignore a11y-no-static-element-interactions -->
<div
  class="kb-item"
  data-id={item.id}
  bind:this={cardEl}
  on:click={handleCardClick}
  on:pointerdown={handlePointerDown}
>
  {#if settings.showCheckboxes}
    <!-- The label is the checkbox's tap area on mobile (styles.css). -->
    <!-- svelte-ignore a11y-click-events-have-key-events -->
    <!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
    <label class="kb-item-check" on:click={handleCheckClick}>
      <input
        type="checkbox"
        checked={item.checked}
        on:change={toggleChecked}
        class="kb-item-checkbox"
      />
    </label>
  {/if}
  {#if editing}
    <textarea
      bind:this={editInput}
      bind:value={editValue}
      on:blur={handleEditBlur}
      on:keydown={handleKeydown}
      on:input={handleInput}
      data-draft-original={item.title}
      data-draft-label="Card"
      class="kb-item-edit"
      dir="auto"
      enterkeyhint={enterNewline ? "enter" : "done"}
      rows="1"
    ></textarea>
    {#if enterNewline}
      <button
        class="kb-submit-btn"
        on:pointerdown={keepFocus}
        on:mousedown={keepFocus}
        on:touchstart|stopPropagation
        on:click={commitEdit}
        aria-label="Save card"
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>
      </button>
    {/if}
  {:else}
    <!-- dir="auto": the renderer marks each paragraph dir="auto", and the
         paragraphs are unwrapped, so right-to-left text needs it here. -->
    <span class="kb-item-title" dir="auto" bind:this={titleEl}></span>
  {/if}
  <button
    class="kb-menu-btn"
    on:click={showMenu}
    on:mousedown|stopPropagation
    on:touchstart|stopPropagation
    aria-label="Card menu"
  >
    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/></svg>
  </button>
</div>
