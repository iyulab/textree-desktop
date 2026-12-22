<script lang="ts">
  import { diagnostics } from "./diagnostics.svelte";
  import { needsNotice, WHAT_IS_SENT } from "./diagnostics.helpers";
</script>

{#if needsNotice(diagnostics.now)}
  <div class="diagnostics-notice" role="status" data-testid="diagnostics-notice">
    <span>
      {WHAT_IS_SENT} Sending starts when you press OK; you can turn it off any time in Settings.
      {#if diagnostics.error}<span class="err">{diagnostics.error}</span>{/if}
    </span>
    <div class="actions">
      <button class="btn-primary" onclick={() => diagnostics.set(true)} disabled={diagnostics.busy}>OK</button>
      <button class="btn-quiet" onclick={() => diagnostics.set(false)} disabled={diagnostics.busy}>Turn off</button>
    </div>
  </div>
{/if}

<style>
  .diagnostics-notice {
    display: flex;
    gap: var(--sp-2);
    align-items: center;
    padding: var(--sp-2) var(--sp-3);
    background: var(--bg-secondary);
    border-bottom: 1px solid var(--border);
    font-size: var(--font-size-small);
    color: var(--text-normal);
  }

  .err {
    color: var(--text-error);
  }

  /* Push the actions to the trailing edge, away from the message. */
  .actions {
    margin-left: auto;
    display: flex;
    gap: var(--sp-2);
    flex-shrink: 0;
  }

  .btn-primary,
  .btn-quiet {
    font: inherit;
    font-size: var(--font-size-small);
    padding: var(--sp-1) var(--sp-3);
    border-radius: var(--radius-s);
    cursor: pointer;
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
  }

  .btn-primary {
    background: var(--accent);
    color: var(--text-on-accent);
    border: 1px solid transparent;
  }
  .btn-primary:hover:not(:disabled) {
    background: var(--accent-hover);
  }

  .btn-quiet {
    background: transparent;
    color: var(--text-muted);
    border: 1px solid var(--border);
  }
  .btn-quiet:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--text-normal);
  }

  .btn-primary:focus-visible,
  .btn-quiet:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  .btn-primary:disabled,
  .btn-quiet:disabled {
    opacity: 0.6;
    cursor: default;
  }
</style>
