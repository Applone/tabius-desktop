<script lang="ts">
  import {
    LinuxLogo,
    HardDrives as Server,
    WindowsLogo,
  } from "phosphor-svelte";
  import appleIcon from "./assets/tabius/apple.svg";

  let { system, size = 24 }: { system: string; size?: number } = $props();

  let isMac = $derived(/darwin|macos|mac os/i.test(system));
  let Icon = $derived(
    /windows|mingw/i.test(system)
      ? WindowsLogo
      : /linux|ubuntu|debian|arch|fedora|centos|alpine|redhat|rhel|rocky|alma|suse|gentoo|nixos/i.test(
            system,
          )
        ? LinuxLogo
        : Server,
  );
</script>

<span class="host-icon" role="img" aria-label={system} title={system}>
  {#if isMac}
    <img src={appleIcon} alt="" width={size} height={size}>
  {:else}
    <Icon {size} aria-hidden="true" />
  {/if}
</span>
