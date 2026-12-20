<script lang="ts">
  import Loader from '../../../shared/loader/Loader.svelte';

  import { ExtensionPoint, usePluginApi } from '../../../../plugin-sdk/src/svelte/index';

  import { useKlippyState } from '../../../shared/klippy-state/use-klippy-state.svelte.ts';
  import KlippyNotReadyChip from '../../../shared/klippy-state/KlippyNotReadyChip.svelte';

  import Icon from '../../../shared/icons/Icon.svelte';
  import ConfirmDialog from '../../../shared/confirm-dialog.svelte';
  import ThreeMFInspector from '../../../shared/3mf-parser/3Mf-Inspector.svelte';
  import { openThreeMF } from '../../../shared/3mf-parser/parser.ts';
  import { uploadThreeMFPlate } from '../../../shared/3mf-parser/three-mf-upload.ts';
  import type { ThreeMFHandle } from '../../../shared/3mf-parser/types.ts';
  import { createFileOps } from '../../../shared/file-table/file-ops.ts';
  import { runUiAction } from '../../../shared/action-controls';

  import { useSetting } from '../../../shared/settings/create-setting.svelte';
  import { asBoolean } from '../../../shared/settings/parsers';
  import { useSystem, runSystemForPrinter, type SystemStore } from '../../data/use-system.svelte.ts';
  import { bindSystemPanel, systemActionBridge } from '../../actions';
  import { uploadSystemGcode } from '../../lib/upload-gcode';

  let { params = {} }: { params?: Record<string, string> } = $props();

  const api = usePluginApi();
  const i18n = api.i18n;
  const store = useSystem(api);
  const klippy = useKlippyState(api);
  const actionBridge = systemActionBridge(api);

  /** Route one right-panel gesture through the mounted System surface. */
  function act(
    element: Element | null, id: string,
    run: (printerId: string | null, signal: AbortSignal | null) => void | Promise<unknown>,
    target: 'printer' | 'view' = 'view', params: Record<string, string> = {},
  ): void {
    // The visible picker and checkbox share their registered operations with U and P.
    if (element && (id === 'upload-file' || id === 'toggle-print-after')) {
      void (id === 'upload-file'
        ? api.actions.view(element).invoke('upload-file')
        : api.actions.view(element).invoke('toggle-print-after'));
      return;
    }
    runUiAction(actionBridge, element, id, (ctx, signal) => run(ctx?.printerId ?? null, signal), params, target);
  }

  /** The store is pinned for the whole command, including after a printer tab switch. */
  function command(printerId: string | null, run: (core: SystemStore) => void | Promise<unknown>): Promise<unknown> | undefined {
    return printerId ? runSystemForPrinter(api, printerId, run) : undefined;
  }

  // ------------------------------------------------------------------
  // collapsed: params хоста + data-collapsed (паттерн баннеров)
  // ------------------------------------------------------------------

  let rootEl = $state<HTMLElement | null>(null);
  let collapsedAttr = $state(false);

  $effect(() => {
    const el = rootEl?.closest('mpu-system-right-panel') as HTMLElement | null;
    if (!el) return;

    const read = () => {
      collapsedAttr = el.dataset.collapsed === 'true';
    };
    read();

    const mo = new MutationObserver(read);
    mo.observe(el, { attributes: true, attributeFilter: ['data-collapsed'] });
    return () => mo.disconnect();
  });

  let collapsed = $derived(collapsedAttr || params.collapsed === 'true');

  // ------------------------------------------------------------------
  // аккордеоны Host / Services (персист в api.settingsFor(api.printer.id) → sync)
  // ------------------------------------------------------------------

  // Reactive settings: re-read after DB pulls / printer switches instead of once at mount.
  const hostSetting = useSetting(api, 'panel:hostOpen', false, asBoolean);
  const servicesSetting = useSetting(api, 'panel:servicesOpen', false, asBoolean);
  const powerSetting = useSetting(api, 'panel:powerOpen', false, asBoolean);
  const accountsSetting = useSetting(api, 'panel:accountsOpen', false, asBoolean);
  const hostOpen = $derived(hostSetting.value);
  const servicesOpen = $derived(servicesSetting.value);
  const powerOpen = $derived(powerSetting.value);
  const accountsOpen = $derived(accountsSetting.value);

  function togglePower(): void {
    powerSetting.set(!powerOpen);
  }

  function toggleHost(): void {
    hostSetting.set(!hostOpen);
  }

  function toggleServices(): void {
    servicesSetting.set(!servicesOpen);
  }

  // печать — для locked_while_printing у power-устройств
  let printing = $state(false);

  $effect(() => {
    if (!api.printer.url) return;   // нет принтера — нет подписки
    return api.moonrakerFor(api.printer.id).subscribe(
      { print_stats: ['state'] },
      (d: any) => {
        const st = d?.print_stats?.state;
        if (typeof st === 'string') printing = st === 'printing' || st === 'paused';
      },
      { immediate: true },
    );
  });

  function toggleAccounts(): void {
    accountsSetting.set(!accountsOpen);
  }

  let currentUser = $derived(decodeJwtUser((api.moonrakerFor(api.printer.id) as { authToken?: string }).authToken ?? null));

  let newUserName = $state('');
  let newUserPass = $state('');
  let curPass = $state('');
  let newPass = $state('');

  function decodeJwtUser(tok: string | null): string | null {
    if (!tok) return null;
    try {
      const payload = tok.split('.')[1] ?? '';
      const json = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
      return json?.sub ?? json?.username ?? null;
    } catch {
      return null;
    }
  }

  function doLogout(printerId: string | null): void {
    if (!printerId) return;
    window.dispatchEvent(
      new CustomEvent('mpu:auth-logout', { detail: { printerId } }),
    );
  }

  // ------------------------------------------------------------------
  // подтверждения (все деструктивные, кроме E-stop)
  // ------------------------------------------------------------------

  interface ConfirmState {
    title: string;
    message: string;
    label: string;
    printerId: string;
    action: (core: SystemStore) => void | Promise<unknown>;
  }

  let confirm = $state<ConfirmState | null>(null);

  $effect(() => api.onPrinterChange(() => { confirm = null; }));

  function ask(title: string, message: string, label: string, action: (core: SystemStore) => void | Promise<unknown>): void {
    // The target is captured when the prompt opens, not when its confirm button is pressed.
    confirm = { title, message, label, printerId: api.printer.id, action };
  }

  // ------------------------------------------------------------------
  // upload & print
  // ------------------------------------------------------------------

  let printAfter = $state(true);

  let printAfterShown = $derived(printAfter && klippy.ready);

  let uploadProgress = $state<number | null>(null);
  let uploadError = $state('');

  let printSkipped = $state(false);
  let printSkippedTimer: ReturnType<typeof setTimeout> | null = null;

  function flagPrintSkipped(): void {
    printSkipped = true;
    if (printSkippedTimer) clearTimeout(printSkippedTimer);
    printSkippedTimer = setTimeout(() => {
      printSkipped = false;
      printSkippedTimer = null;
    }, 6000);
  }

  let fileInputEl = $state<HTMLInputElement | null>(null);

  // The keyboard action calls input.click synchronously while browser user activation is live.
  $effect(() => {
    if (!rootEl) return;
    return bindSystemPanel(api, {
      element: rootEl,
      pick: () => fileInputEl?.click(),
      togglePrintAfter: () => { if (klippy.ready) printAfter = !printAfter; },
      canPick: () => fileInputEl !== null && uploadProgress === null,
      canTogglePrintAfter: () => klippy.ready,
    });
  });
  $effect(() => { void fileInputEl; void uploadProgress; void klippy.ready; api.actions.invalidate(); });

  // ------------------------------------------------------------------
  // 3MF Inspector
  // ------------------------------------------------------------------

  let inspectorHandle = $state<ThreeMFHandle | null>(null);
  let inspectorOpen = $state(false);
  let inspectorBusy = $state(false);
  let inspectorPrinterId = $state('');

  /** Parsing may outlive the selected printer tab, so retain its original target. */
  async function handleThreeMF(file: File, printerId: string, signal?: AbortSignal | null): Promise<void> {
    if (uploadProgress !== null || signal?.aborted) return;
    uploadError = '';
    try {
      const handle = await openThreeMF(file);
      if (signal?.aborted) return;
      inspectorHandle = handle;
      inspectorPrinterId = printerId;
      inspectorOpen = true;
    } catch {
      if (!signal?.aborted) uploadError = i18n.t('system.uploadPrint.parseFailed');
    }
  }

  /** Shared 3MF extraction uploads first and uses the guarded print request afterward. */
  async function uploadPlate(plateId: number, print: boolean, signal?: AbortSignal | null): Promise<void> {
    const handle = inspectorHandle;
    const printerId = inspectorPrinterId;
    if (!handle || !printerId || inspectorBusy || signal?.aborted || (print && !canPrint)) return;
    const plate = handle.inspection.plates.find(candidate => candidate.id === plateId);
    if (!plate?.gcodePath) return;
    inspectorBusy = true;
    uploadError = '';
    const ops = createFileOps(api, printerId);
    let startingPrint = false;
    try {
      const completed = await uploadThreeMFPlate(handle, plateId, print, ops, signal, () => { startingPrint = true; });
      if (!completed) return;
      inspectorOpen = false;
      inspectorHandle = null;
      inspectorPrinterId = '';
    } catch {
      if (!signal?.aborted) uploadError = i18n.t(startingPrint ? 'system.uploadPrint.printFailed' : 'system.uploadPrint.uploadFailed');
    } finally {
      inspectorBusy = false;
    }
  }

  /** Uploading cannot use request(), but print start must use it so guards run. */
  async function uploadGcode(file: File, printerId: string, signal?: AbortSignal | null): Promise<void> {
    if (uploadProgress !== null || signal?.aborted) return;
    uploadError = '';
    uploadProgress = 0;
    const willPrint = printAfter && klippy.ready;
    if (printAfter && !klippy.ready) flagPrintSkipped();
    const h = api.moonrakerFor(printerId);
    let uploaded = false;
    try {
      await uploadSystemGcode(h, file, willPrint, signal,
        percent => { uploadProgress = percent; }, () => { uploaded = true; });
    } catch {
      if (!signal?.aborted) uploadError = i18n.t(uploaded ? 'system.uploadPrint.printFailed' : 'system.uploadPrint.uploadFailed');
    } finally {
      uploadProgress = null;
    }
  }

  /** A dropped or chosen file belongs to the printer captured by its action. */
  function startUpload(file: File, printerId: string | null, signal?: AbortSignal | null): Promise<void> | undefined {
    if (!printerId || signal?.aborted) return;
    if (file.name.toLowerCase().endsWith('.3mf')) {
      return handleThreeMF(file, printerId, signal);
    }
    return uploadGcode(file, printerId, signal);
  }

  function onDrop(e: DragEvent): void {
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    if (f) act(e.currentTarget as Element, 'upload-dropped-file', (printerId, signal) => startUpload(f, printerId, signal), 'printer');
  }

  // Для оверлея инспектора: canPrint = klippy.ready && не печатает
  let canPrint = $derived(klippy.ready && !printing);
  let printHint = $derived(!klippy.ready ? i18n.t('common.klipperNotReady') : printing ? i18n.t('system.uploadPrint.printingBusy') : '');
</script>

<div class="sys-root" bind:this={rootEl}>
  {#if collapsed}
    <!-- ================= свёрнутый rail (стиль сайдбара) ================= -->
    <div class="rail">
      <button
        class="nav-item collapsed estop-item"
        disabled={!klippy.ready}
        onclick={(event) => act(event.currentTarget, 'emergency-stop', printerId => command(printerId, core => core.estop()), 'printer')}
        title={!klippy.ready ? i18n.t('common.klipperNotReady') : i18n.t('system.eStop.title')}
      >
        <span class="nav-icon"><Icon name="estop" size={20}/></span>
      </button>

      <button
        class="nav-item collapsed"
        class:warn={!klippy.ready}
        disabled={uploadProgress !== null}
        onclick={(event) => act(event.currentTarget, 'upload-file', () => fileInputEl?.click())}
        title={!klippy.ready
          ? `${i18n.t('system.uploadPrint.title')} — ${i18n.t('system.uploadPrint.printSkipped')}`
          : `${i18n.t('system.uploadPrint.title')} (${printAfterShown ? i18n.t('system.uploadPrint.printAfterOn') : i18n.t('system.uploadPrint.printAfterOff')})`}
      >
        <span class="nav-icon">
          {#if uploadProgress !== null}
            <Loader size="sm" inline text="" />
          {:else}
            <Icon name="upload" size={20}/>
          {/if}
          {#if printSkipped}
            <span class="nav-badge warn-badge" title={i18n.t('system.uploadPrint.printSkipped')}>!</span>
          {/if}
        </span>
      </button>
    </div>
  {:else}
    <div class="sys-scroll">
      <!-- E-stop: без карточки-обёртки -->
      <button
        class="estop"
        disabled={!klippy.ready}
        title={!klippy.ready ? i18n.t('common.klipperNotReady') : undefined}
        onclick={(event) => act(event.currentTarget, 'emergency-stop', printerId => command(printerId, core => core.estop()), 'printer')}
      >
        <Icon name="estop" size={20} />
        {i18n.t('system.eStop.label')}
      </button>

      <!-- Upload & print -->
      <section class="sec">
        <header class="sec-header">
          <span class="sec-title">{i18n.t('system.uploadPrint.title')}</span>
        </header>

        <div class="sec-body">
          {#if uploadProgress === null}
            <div
              class="dropzone"
              ondrop={onDrop}
              ondragover={(e) => e.preventDefault()}
              onclick={(event) => act(event.currentTarget, 'upload-file', () => fileInputEl?.click())}
              role="button"
              tabindex="0"
              onkeydown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); act(event.currentTarget, 'upload-file', () => fileInputEl?.click()); } }}
            >
              <Icon name="upload" size={20} />
              <span class="dz-text">{i18n.t('system.uploadPrint.dropzone')}</span>
            </div>
          {:else}
            <div class="upload-progress">
              <div class="up-bar">
                <div class="up-fill" style="width: {uploadProgress}%"></div>
              </div>
              <span class="up-text">{uploadProgress}%</span>
            </div>
          {/if}

          {#if uploadError}
            <p class="error">{uploadError}</p>
          {/if}

          {#if printSkipped}
            <p class="notice-warn-line">{i18n.t('system.uploadPrint.printSkipped')}</p>
          {/if}

          <label class="check">
            <input
              type="checkbox"
              checked={printAfterShown}
              onchange={(event) => act(event.currentTarget, 'toggle-print-after', () => { printAfter = !printAfter; })}
              disabled={!klippy.ready}
            />
            {i18n.t('system.uploadPrint.printAfter')}
          </label>
          {#if !klippy.ready}
            <KlippyNotReadyChip />
          {/if}
        </div>
      </section>

      <!-- Host: аккордеон -->
      <section class="sec">
        <button
          class="sec-header acc-toggle"
          onclick={(event) => act(event.currentTarget, 'toggle-host-section', toggleHost)}
          aria-expanded={hostOpen}
        >
          <span class="sec-title">{i18n.t('system.host.title')}</span>
          <span class="chev" class:open={hostOpen}>
            <Icon name="chevron-down" size={16} />
          </span>
        </button>

        <div class="acc-body" class:open={hostOpen}>
          <div class="acc-inner">
            <div class="sec-body btn-col">
              <button
                class="btn danger"
                disabled={store.busy !== ''}
                onclick={(event) => act(event.currentTarget, 'request-host-shutdown', () =>
                  ask(
                    i18n.t('system.host.shutdown'),
                    i18n.t('system.host.shutdownConfirm'),
                    i18n.t('system.host.shutdown'),
                    core => core.hostShutdown(),
                  ))}
              >
                <Icon name="power" size={14} />
                {i18n.t('system.host.shutdown')}
              </button>

              <button
                class="btn"
                disabled={store.busy !== ''}
                onclick={(event) => act(event.currentTarget, 'request-host-reboot', () =>
                  ask(
                    i18n.t('system.host.reboot'),
                    i18n.t('system.host.rebootConfirm'),
                    i18n.t('system.host.reboot'),
                    core => core.hostReboot(),
                  ))}
              >
                <Icon name="refresh" size={14} />
                {i18n.t('system.host.reboot')}
              </button>
            </div>
          </div>
        </div>
      </section>

      <!-- Services: аккордеон, старт/стоп меняются по состоянию -->
      {#if store.systemInfo.availableServices.length > 0}
        <section class="sec">
          <button
            class="sec-header acc-toggle"
            onclick={(event) => act(event.currentTarget, 'toggle-services-section', toggleServices)}
            aria-expanded={servicesOpen}
          >
            <span class="sec-title">{i18n.t('system.services.title')}</span>
            <span class="chev" class:open={servicesOpen}>
              <Icon name="chevron-down" size={16} />
            </span>
          </button>

          <div class="acc-body" class:open={servicesOpen}>
            <div class="acc-inner">
              <div class="sec-body rows">
                {#each store.systemInfo.availableServices as svc (svc)}
                  {@const st = store.systemInfo.serviceState[svc]}
                  {@const running = st?.active === 'active'}
                  <div class="row svc-row">
                    <div class="row-main">
                      <span class="row-name">{svc}</span>
                      <span
                        class="badge"
                        class:ok={running}
                        class:fail={st?.active === 'failed'}
                        class:off={st?.active === 'inactive'}
                      >
                        {st?.active ?? '—'}
                      </span>
                    </div>

                    <div class="row-actions">
                      <button
                        class="icon-btn"
                        disabled={store.busy !== ''}
                        title={i18n.t('system.services.restart')}
                        onclick={(event) => act(event.currentTarget, 'request-service-restart', () =>
                          ask(
                            i18n.t('system.services.restart'),
                            i18n.t('system.services.confirmRestart', { name: svc }),
                            i18n.t('system.services.restart'),
                            core => core.serviceAction(svc, 'restart'),
                          ), 'view', { service: svc })}
                      >
                        <Icon name="refresh" size={14} />
                      </button>

                      {#if running}
                        <button
                          class="icon-btn"
                          disabled={store.busy !== ''}
                          title={i18n.t('system.services.stop')}
                          onclick={(event) => act(event.currentTarget, 'request-service-stop', () =>
                            ask(
                              i18n.t('system.services.stop'),
                              i18n.t('system.services.confirmStop', { name: svc }),
                              i18n.t('system.services.stop'),
                              core => core.serviceAction(svc, 'stop'),
                            ), 'view', { service: svc })}
                        >
                          <Icon name="stop" size={14} />
                        </button>
                      {:else}
                        <button
                          class="icon-btn"
                          disabled={store.busy !== ''}
                          title={i18n.t('system.services.start')}
                          onclick={(event) => act(event.currentTarget, 'request-service-start', () =>
                            ask(
                              i18n.t('system.services.start'),
                              i18n.t('system.services.confirmStart', { name: svc }),
                              i18n.t('system.services.start'),
                              core => core.serviceAction(svc, 'start'),
                            ), 'view', { service: svc })}
                        >
                          <Icon name="play" size={14} />
                        </button>
                      {/if}
                    </div>
                  </div>
                {/each}
              </div>
            </div>
          </div>
        </section>
      {/if}

      <!-- Power: аккордеон, по умолчанию закрыт -->
      {#if store.power.length > 0}
        <section class="sec">
          <button
            class="sec-header acc-toggle"
            onclick={(event) => act(event.currentTarget, 'toggle-power-section', togglePower)}
            aria-expanded={powerOpen}
          >
            <span class="sec-title">{i18n.t('system.power.title')}</span>
            <span class="chev" class:open={powerOpen}>
              <Icon name="chevron-down" size={16} />
            </span>
          </button>

          <div class="acc-body" class:open={powerOpen}>
            <div class="acc-inner">
              <div class="sec-body rows">
                {#each store.power as dev (dev.device)}
                  {@const locked = dev.lockedWhilePrinting && printing}
                  <div class="row">
                    <div class="row-main">
                      <span class="row-name">{dev.device}</span>
                      <span class="row-sub">{dev.type}</span>
                    </div>
                    <button
                      class="power-toggle"
                      class:on={dev.status === 'on'}
                      disabled={locked || store.busy !== ''}
                      title={dev.status === 'on'
                        ? i18n.t('system.power.off')
                        : i18n.t('system.power.on')}
                      onclick={(event) => act(event.currentTarget, 'set-power-device', printerId => command(printerId, core => core.powerSet(dev.device, dev.status === 'on' ? 'off' : 'on')), 'printer', { device: dev.device })}
                    >
                      <Icon name="power" size={14} />
                    </button>
                  </div>
                {/each}
              </div>
            </div>
          </div>
        </section>
      {/if}
      {#if store.access.available}
        <section class="sec">
          <button class="sec-header acc-toggle" onclick={(event) => act(event.currentTarget, 'toggle-accounts-section', toggleAccounts)} aria-expanded={accountsOpen}>
            <span class="sec-title">{i18n.t('system.accounts.title')}</span>
            <span class="chev" class:open={accountsOpen}>
              <Icon name="chevron-down" size={16} />
            </span>
          </button>

          <div class="acc-body" class:open={accountsOpen}>
            <div class="acc-inner">
              <div class="sec-body">
                {#if store.access.loginEnabled}
                  {#if currentUser}
                    <p class="acc-current">
                      {i18n.t('system.accounts.current', { user: currentUser })}
                    </p>
                  {/if}

                  <button class="btn danger" onclick={(event) => act(event.currentTarget, 'logout', doLogout, 'printer')}>
                    <Icon name="logout" size={14} />
                    {i18n.t('system.accounts.logout')}
                  </button>
                {:else}
                  <!-- trusted-режим: юзеров можно создавать, логин не нужен -->
                  <p class="acc-current trusted">
                    {i18n.t('system.auth.trusted')}
                  </p>
                {/if}

                {#if store.access.users.length > 0}
                  <div class="rows users">
                    {#each store.access.users as u (u)}
                      <div class="row">
                        <span class="row-name">{u}</span>
                        <button
                          class="icon-btn"
                          title={i18n.t('system.accounts.delete')}
                          disabled={store.busy !== ''}
                          onclick={(event) => act(event.currentTarget, 'request-user-delete', () =>
                            ask(
                              i18n.t('system.accounts.delete'),
                              i18n.t('system.accounts.confirmDelete', { name: u }),
                              i18n.t('system.accounts.delete'),
                              core => core.deleteUser(u),
                            ), 'view', { user: u })}
                        >
                          <Icon name="x" size={14} />
                        </button>
                      </div>
                    {/each}
                  </div>
                {/if}

                <div class="mini-form">
                  <input type="text" placeholder={i18n.t('system.auth.username')} bind:value={newUserName} />
                  <input type="password" placeholder={i18n.t('system.auth.password')} bind:value={newUserPass} />
                  <button
                    class="btn"
                    disabled={store.busy !== '' || !newUserName || !newUserPass}
                    onclick={(event) => act(event.currentTarget, 'add-user', printerId => {
                      const username = newUserName;
                      const password = newUserPass;
                      const result = command(printerId, core => core.addUser(username, password));
                      newUserName = '';
                      newUserPass = '';
                      return result;
                    }, 'printer')}
                  >
                    <Icon name="plus" size={14} />
                    {i18n.t('system.accounts.add')}
                  </button>
                </div>

                {#if store.access.loginEnabled}
                  <div class="mini-form">
                    <input type="password" placeholder={i18n.t('system.accounts.currentPassword')} bind:value={curPass} />
                    <input type="password" placeholder={i18n.t('system.accounts.newPassword')} bind:value={newPass} />
                    <button
                      class="btn"
                      disabled={store.busy !== '' || !curPass || !newPass}
                    onclick={(event) => act(event.currentTarget, 'change-password', printerId => {
                      const current = curPass;
                      const next = newPass;
                      const result = command(printerId, core => core.changePassword(current, next));
                        curPass = '';
                        newPass = '';
                      return result;
                    }, 'printer')}
                    >
                      {i18n.t('system.accounts.changePassword')}
                    </button>
                  </div>
                {/if}
              </div>
            </div>
          </div>
        </section>
      {/if}

      <!-- panels-right (append only): extra sections after the built-in ones. E-stop and
           upload & print above are deliberately not extensible. Contributions are mounted in a
           narrow column and must lay out by their own width; the collapsed rail has no point. -->
      <ExtensionPoint point="panels-right" />
    </div>
  {/if}
</div>

<input
  type="file"
  accept=".gcode,.g,.gc,.gco,.3mf"
  hidden
  bind:this={fileInputEl}
  onchange={(event) => {
    const f = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    // The file input is hidden, so the owner action must originate from the visible panel.
    if (f) act(rootEl, 'upload-picked-file', (printerId, signal) => startUpload(f, printerId, signal), 'printer');
  }}
/>

<ConfirmDialog
  open={confirm !== null}
  title={confirm?.title ?? ''}
  message={confirm?.message ?? ''}
  confirmLabel={confirm?.label ?? i18n.t('system.confirm')}
  danger={true}
  {actionBridge}
  onConfirm={(context, signal) => {
    const selected = confirm;
    if (!selected || signal?.aborted || context?.printerId !== selected.printerId) return;
    return command(selected.printerId, selected.action);
  }}
  onClose={() => (confirm = null)}
/>

<ThreeMFInspector
  open={inspectorOpen}
  handle={inspectorHandle}
  busy={inspectorBusy}
  canPrint={canPrint}
  printHint={printHint}
  t={i18n.t}
  {actionBridge}
  onClose={() => {
    inspectorOpen = false;
    inspectorHandle = null;
  }}
  onUpload={(plateId, signal) => uploadPlate(plateId, false, signal)}
  onUploadAndPrint={(plateId, signal) => uploadPlate(plateId, true, signal)}
/>

<style>
  :global(mpu-system-right-panel) {
    display: block;
    height: 100%;
  }

  .sys-root {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }

  .sys-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    padding: var(--space-md);
    animation: fade-in var(--transition-normal);
  }

  /* ======== точная копия паттерна plugin-sidebar ======== */
  .nav-item {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    padding: var(--space-sm) var(--space-md);
    border: none;
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--font-size-md);
    cursor: pointer;
    text-align: start;
    width: 100%;
    transition: background var(--transition-fast), color var(--transition-fast);
    white-space: nowrap;
  }

  .nav-item:hover:not(:disabled) {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .nav-item:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .nav-item.collapsed {
    justify-content: center;
    padding-inline: 0;
    gap: 0;
  }

  .nav-item.warn {
    color: var(--warning);
  }

  .nav-item.warn:hover:not(:disabled) {
    background: var(--bg-surface-hover);
    color: var(--warning);
  }

  .nav-badge.warn-badge {
    background: var(--warning);
  }

  .estop-item {
    color: var(--danger);
  }

  .estop-item:hover:not(:disabled) {
    background: var(--bg-surface-hover);
    color: var(--danger);
  }

  .nav-icon {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 30px;
    height: 30px;
  }

  .nav-icon :global(svg) {
    display: block;
  }

  .nav-label {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .nav-badge {
    position: absolute;
    top: -4px;
    inset-inline-end: -6px;
    min-width: 16px;
    height: 16px;
    padding: 0 4px;
    border-radius: 999px;
    background: var(--danger);
    color: #fff;
    font-size: var(--font-size-2xs);
    font-weight: 700;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  /* ---------------- свёрнутый rail: стиль сайдбара ----------------
     кнопки без фона, hover-подсветка, 30×30, svg 24×24 */

  .rail {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding: var(--space-xs);
    animation: fade-in var(--transition-normal);
  }

  /* ---------------- E-stop: самостоятельная кнопка ---------------- */

  .estop {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-sm);
    width: 100%;
    padding: var(--space-md);
    border: none;
    border-radius: var(--radius-md);
    background: var(--danger);
    color: #fff;
    font-size: var(--font-size-md);
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    cursor: pointer;
    flex-shrink: 0;
    transition: filter var(--transition-fast), transform var(--transition-fast);
  }

  .estop:hover:not(:disabled) {
    filter: brightness(1.1);
  }

  .estop:active:not(:disabled) {
    transform: scale(0.98);
  }

  .estop:disabled {
    opacity: 0.5;
    cursor: not-allowed;
    filter: none;
  }

  /* ---------------- секции ---------------- */

  /* Contributed sections (panels-right) must not shrink inside the scrolling column,
     same as the built-in .sec cards: the column scrolls instead. */
  .sys-scroll :global(.mpu-ext-point > .mpu-ext-item) {
    flex-shrink: 0;
  }

  .sec {
    background: var(--bg-surface);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-sm);
    overflow: hidden;
    flex-shrink: 0;
  }

  .sec-header {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    padding: var(--space-sm) var(--space-md);
    border-bottom: 1px solid var(--border-color);
  }

  /* заголовок-аккордеон: без нижней рамки, кликабельный */
  .sec-header.acc-toggle {
    width: 100%;
    border: none;
    background: transparent;
    cursor: pointer;
    text-align: start;
    transition: background var(--transition-fast);
  }

  .sec-header.acc-toggle:hover {
    background: var(--bg-surface-hover);
  }

  .chev {
    display: flex;
    align-items: center;
    justify-content: center;
    margin-inline-start: auto;
    color: var(--text-muted);
    transform: rotate(-90deg);
    transition: transform var(--transition-fast);
    flex-shrink: 0;
  }

  .chev.open {
    transform: rotate(0deg);
  }

  /* плавное раскрытие через grid-rows */
  .acc-body {
    display: grid;
    grid-template-rows: 0fr;
    transition: grid-template-rows var(--transition-normal);
  }

  .acc-body.open {
    grid-template-rows: 1fr;
  }

  .acc-inner {
    overflow: hidden;
    min-height: 0;
  }

  .acc-body.open .acc-inner > .sec-body {
    border-top: 1px solid var(--border-color);
  }

  .sec-title {
    flex: 1;
    min-width: 0;
    font-size: var(--font-size-md);
    font-weight: 600;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .sec-body {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    padding: var(--space-sm) var(--space-md);
  }

  .sec-body.rows {
    gap: 0;
    padding: 0;
  }

  .sec-body.btn-col {
    padding: var(--space-sm) var(--space-md);
  }

  .btn {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
    padding: var(--space-xs) var(--space-md);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-sm);
    background: var(--bg-surface-hover-no-override);
    color: var(--text-primary);
    font-size: var(--font-size-sm);
    cursor: pointer;
    transition: background var(--transition-fast);
  }

  .btn:hover:not(:disabled) {
    background: var(--bg-surface-active);
  }

  .btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .btn.danger {
    border-color: color-mix(in srgb, var(--danger) 60%, transparent);
    color: var(--danger);
  }

  .dropzone {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-xs);
    padding: var(--space-md);
    border: 1px dashed var(--border-color);
    border-radius: var(--radius-md);
    color: var(--text-muted);
    cursor: pointer;
    transition: border-color var(--transition-fast), color var(--transition-fast);
  }

  .dropzone:hover {
    border-color: var(--accent);
    color: var(--text-primary);
  }

  .dz-text {
    font-size: var(--font-size-sm);
    text-align: center;
  }

  .upload-progress {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
  }

  .up-bar {
    flex: 1;
    height: 6px;
    border-radius: 3px;
    background: var(--bg-surface-hover);
    overflow: hidden;
  }

  .up-fill {
    height: 100%;
    background: var(--accent);
    transition: width 0.15s linear;
  }

  .up-text {
    font-family: monospace;
    font-size: var(--font-size-sm);
    color: var(--text-secondary);
    min-width: 38px;
    text-align: end;
  }

  .error {
    color: var(--danger);
    font-size: var(--font-size-sm);
    margin: 0;
  }

  .check {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
    font-size: var(--font-size-sm);
    color: var(--text-secondary);
  }

  .row {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    padding: var(--space-xs) var(--space-md);
    border-bottom: 1px solid var(--border-color);
  }

  .row:last-child {
    border-bottom: none;
  }

  .row-main {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--space-sm);
  }

  .row-name {
    font-size: var(--font-size-sm);
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .row-sub {
    font-size: var(--font-size-xs);
    color: var(--text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .row-actions {
    display: flex;
    gap: var(--space-xs);
    flex-shrink: 0;
  }

  .icon-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
  }

  .icon-btn:hover:not(:disabled) {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .icon-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .power-toggle {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border: 1px solid var(--border-color);
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
    flex-shrink: 0;
    transition: all var(--transition-fast);
    margin: var(--space-xs);
  }

  .power-toggle.on {
    border-color: var(--accent);
    color: var(--accent);
    background: var(--bg-surface-active);
  }

  .power-toggle:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .badge {
    padding: 1px 8px;
    border-radius: 999px;
    font-size: var(--font-size-xs);
    font-weight: 600;
    background: var(--bg-surface-hover);
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .badge.ok {
    background: color-mix(in srgb, var(--success) 18%, transparent);
    color: var(--success);
  }

  .badge.fail {
    background: color-mix(in srgb, var(--danger) 18%, transparent);
    color: var(--danger);
  }

  .badge.off {
    background: var(--bg-surface-hover);
    color: var(--text-muted);
  }



  @keyframes fade-in {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }

    .acc-current {
    font-size: var(--font-size-sm);
    color: var(--text-secondary);
    margin: 0;
  }

  .mini-form {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
  }

  .mini-form input {
    padding: var(--space-xs) var(--space-sm);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-sm);
    background: var(--bg-app);
    color: var(--text-primary);
    font-size: var(--font-size-sm);
  }

  .mini-form input:focus {
    outline: none;
    border-color: var(--border-focus);
  }

  .users {
    border: 1px solid var(--border-color);
    border-radius: var(--radius-sm);
    overflow: hidden;
  }

  .acc-current.trusted {
    color: var(--text-muted);
    font-style: italic;
  }

  .notice-warn-line {
    color: var(--warning);
    font-size: var(--font-size-sm);
    margin: 0;
  }


  /* свёрнутый шеврон «указывает в сторону содержимого»: в RTL — влево */
  :global([dir='rtl']) .chev:not(.open) { transform: rotate(90deg); }
</style>
