<script lang="ts">
  import type { Snippet } from 'svelte';

  let { original }: { original: Snippet } = $props();
</script>

<!-- The fixture shows the owner's original widget body without host extension setup. -->
{@render original()}
