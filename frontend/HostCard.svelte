<script lang="ts">
  import { PencilSimple, Trash } from "phosphor-svelte";
  import HostIcon from "./HostIcon.svelte";
  import type { Host } from "./model";

  let {
    host,
    onConnect,
    onEdit,
    onDelete,
  }: {
    host: Host;
    onConnect: () => void;
    onEdit: () => void;
    onDelete: () => void;
  } = $props();
</script>

<article class="host-card">
  <button
    type="button"
    class="host-open"
    aria-label={`Open session with ${host.name}`}
    title="Double-click to open a session"
    ondblclick={onConnect}
    onclick={(event) => {
      // Keyboard and assistive activation produce clicks without a pointer.
      if (event.detail === 0) onConnect();
    }}
  >
    <HostIcon system={host.system} />
    <span class="host-name">{host.name}</span
    ><span class="host-address"
      >{host.address}<span class="host-port">:{host.port}</span></span
    >
  </button>
  <div class="card-actions">
    <button
      type="button"
      class="icon-button"
      aria-label={`Edit ${host.name}`}
      onclick={onEdit}
    >
      <PencilSimple size={16} aria-hidden="true" />
    </button>
    <button
      type="button"
      class="icon-button"
      aria-label={`Delete ${host.name}`}
      onclick={onDelete}
    >
      <Trash size={16} aria-hidden="true" />
    </button>
  </div>
</article>
