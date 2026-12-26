<script>
  /**
   * The text in the file that is not a card, on one line until it is opened:
   * it does not belong on a board, but the board should not hide it. Each
   * entry can be removed. See otherText.ts.
   */
  /** @type {import("./otherText").OtherTextEntry[]} */
  export let entries;
  export let label = "Other text";
  /** @type {(entries: import("./otherText").OtherTextEntry[]) => void} */
  export let onRemove = () => {};

  let open = false;
</script>

{#if entries.length > 0}
  <div class="kb-other-text" class:is-open={open}>
    <button class="kb-other-text-toggle" aria-expanded={open} on:click={() => (open = !open)}>
      <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>
      {label} ({entries.length})
    </button>
    {#if open}
      <div class="kb-other-text-entries">
        {#each entries as entry}
          <div class="kb-other-text-entry">
            <div class="kb-other-text-body" dir="auto">{#if entry.comment}<span class="kb-other-text-tag">Comment</span>{/if}{entry.text}</div>
            <button
              class="kb-other-text-remove clickable-icon"
              aria-label={entry.comment ? "Remove comment" : "Remove text"}
              on:click={() => onRemove([entry])}
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
            </button>
          </div>
        {/each}
        {#if entries.length > 1}
          <button class="kb-other-text-toggle" on:click={() => onRemove(entries)}>Remove all</button>
        {/if}
      </div>
    {/if}
  </div>
{/if}
