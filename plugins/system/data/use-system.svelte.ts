import { onDestroy } from 'svelte';

import type { PluginApi, MoonrakerProxyHandle } from '../../../plugin-sdk/src/types';
import {
  createCoreKeeper,
  createDelegateStore,
} from '../../shared/core-keeper/core-keeper';
import { acquireKlippyState } from '../../shared/klippy-state/use-klippy-state.svelte';
import { reportSystemActionError } from '../notifications';

// ------------------------------------------------------------------
// Модели
// ------------------------------------------------------------------

export interface SystemInfoModel {
  hostname: string;
  cpuCount: number;
  cpuDesc: string;
  bits: string;
  totalMemoryKb: number | null;
  osName: string;
  kernel: string;
  python: string;
  moonrakerVersion: string;
  network: Array<{ iface: string; ip: string }>;
  sdInfo: Record<string, unknown> | null;
  availableServices: string[];
  serviceState: Record<string, { active: string; sub: string }>;
}

export interface PowerDeviceModel {
  device: string;
  status: string;
  lockedWhilePrinting: boolean;
  type: string;
}

export interface ProcPoint {
  t: number;
  sysCpu: number | null;
  cpuTemp: number | null;
  memUsed: number | null;
  memTotal: number | null;
  mkCpu: number | null;
  mkMem: number | null;
  ws: number | null;
  klipperCpu: number | null;
  load1: number | null;
}

export interface AccessModel {
  available: boolean;
  loginEnabled: boolean;
  users: string[];
}

export type UpdateItemType = 'git_repo' | 'web' | 'system' | 'unknown';

export interface CommitInfo {
  sha: string;
  author: string;
  date: string;
  subject: string;
  message: string;
  tag: string | null;
}

export interface UpdateItemModel {
  name: string;
  type: UpdateItemType;
  configuredType: string;
  channel: string;
  version: string;
  remoteVersion: string;
  isValid: boolean;
  warnings: string[];
  anomalies: string[];

  corrupt: boolean;
  dirty: boolean;
  detached: boolean;
  pristine: boolean;
  branch: string;
  owner: string;
  repoName: string;
  currentHash: string;
  remoteHash: string;
  rollbackVersion: string;
  fullVersionString: string;
  remoteUrl: string;
  commitsBehind: CommitInfo[];
  commitsBehindCount: number;
  gitMessages: string[];

  packageCount: number;
  packageList: string[];
}

const PROC_CAP = 600;

/**
 * Встроенные цели обновления с отдельными методами Moonraker
 * (machine.update.klipper / .moonraker / .system). Всё остальное — «клиент»
 * (веб-интерфейсы и т.п.): метод machine.update.client с параметром name.
 */
const BUILTIN_UPDATE_TARGETS = new Set(['klipper', 'moonraker', 'system']);

export function updateRequestFor(name: string): { method: string; params?: { name: string } } {
  return BUILTIN_UPDATE_TARGETS.has(name)
    ? { method: `machine.update.${name}` }
    : { method: 'machine.update.client', params: { name } };
}

// ------------------------------------------------------------------
// Core factory: ядро СТАТИЧЕСКИ привязано к принтеру.
// Legacy-режим (без printerId) = делегат, следующий за активным принтером.
// Fleet-режим (с printerId) = прямое ядро с удержанием.
// ------------------------------------------------------------------
function createSystemCore(api: PluginApi, printerId: string | null) {
  const fleet = printerId !== null;

  let systemInfo = $state<SystemInfoModel>({
    hostname: '',
    cpuCount: 0,
    cpuDesc: '',
    bits: '',
    totalMemoryKb: null,
    osName: '',
    kernel: '',
    python: '',
    moonrakerVersion: '',
    network: [],
    sdInfo: null,
    availableServices: [],
    serviceState: {},
  });

  let klipperMeta = $state({
    hostname: '',
    softwareVersion: '',
    logFile: '',
    configFile: '',
  });

  let updates = $state<{ busy: boolean; items: UpdateItemModel[] }>({
    busy: false,
    items: [],
  });
  let updateLog = $state<Array<{ app: string; line: string }>>([]);

  let power = $state<PowerDeviceModel[]>([]);
  let proc = $state<ProcPoint[]>([]);
  let access = $state<AccessModel>({ available: false, loginEnabled: false, users: [] });
  let busy = $state('');

  let generation = 0;
  const unsubs: Array<() => void> = [];

  // Core-level hold (no onDestroy: this core can be created outside a component); released in destroy().
  // The keeper always creates cores with a concrete printer id; the fallback only covers the type.
  const klippyHold = acquireKlippyState(api, printerId ?? api.printer.id);
  const klippy = klippyHold.store;

  function safeHandle(): MoonrakerProxyHandle | null {
    try {
      return fleet ? api.moonrakerFor(printerId as string) : api.moonrakerFor(api.printer.id);
    } catch {
      return null;
    }
  }

  async function rest<T>(path: string, init?: RequestInit): Promise<T | null> {
    const h = safeHandle();
    if (!h) return null;

    const headers: Record<string, string> = { ...(init?.headers as Record<string, string>) };
    const tok = (h as { authToken?: string }).authToken;
    if (tok) headers.Authorization = `Bearer ${tok}`;

    try {
      const res = await fetch(h.httpBaseUrl + path, { ...init, headers });
      if (!res.ok) return null;
      return (await res.json()) as T;
    } catch {
      return null;
    }
  }

  /**
   * REST для мутаций: любой не-2xx и сетевой сбой — исключение (с текстом ошибки
   * Moonraker, если он есть). Раньше результат игнорировался, и неудачное создание /
   * удаление пользователя или смена пароля выглядели как успех.
   */
  async function restStrict(path: string, init?: RequestInit): Promise<void> {
    const h = safeHandle();
    if (!h) throw new Error('Printer not available');

    const headers: Record<string, string> = { ...(init?.headers as Record<string, string>) };
    const tok = (h as { authToken?: string }).authToken;
    if (tok) headers.Authorization = `Bearer ${tok}`;

    const res = await fetch(h.httpBaseUrl + path, { ...init, headers });
    if (res.ok) return;

    let detail = '';
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      detail = body?.error?.message ?? '';
    } catch {
      /* тела нет */
    }
    throw new Error(detail ? `HTTP ${res.status}: ${detail}` : `HTTP ${res.status}`);
  }

  function applySystemInfo(info: any, serverInfo: any): void {
    if (!info || typeof info !== 'object') return;

    const cpu = info.cpu_info ?? {};
    const dist = info.distribution ?? {};
    const network: SystemInfoModel['network'] = [];

    for (const [iface, entry] of Object.entries(info.network ?? {})) {
      const e = entry as any;
      const v4 = (e?.ip_addresses ?? []).find(
        (ip: any) => ip?.family === 'ipv4' && !ip?.is_link_local,
      );
      const anyIp = v4 ?? (e?.ip_addresses ?? [])[0];
      network.push({ iface, ip: anyIp?.address ?? '' });
    }

    const serviceState: SystemInfoModel['serviceState'] = {};
    for (const [svc, st] of Object.entries(info.service_state ?? {})) {
      const s = st as any;
      serviceState[svc] = { active: s?.active_state ?? '', sub: s?.sub_state ?? '' };
    }

    systemInfo = {
      hostname: info.hostname ?? systemInfo.hostname,
      cpuCount: typeof cpu.cpu_count === 'number' ? cpu.cpu_count : 0,
      cpuDesc: [cpu.processor, cpu.bits].filter(Boolean).join(' '),
      bits: cpu.bits ?? '',
      totalMemoryKb: typeof cpu.total_memory === 'number' ? cpu.total_memory : null,
      osName: dist.name ?? '',
      kernel: dist.kernel_version ?? '',
      python: info.python?.version_string ?? systemInfo.python,
      moonrakerVersion: serverInfo?.version ?? systemInfo.moonrakerVersion,
      network,
      sdInfo:
        info.sd_info && typeof info.sd_info === 'object' && Object.keys(info.sd_info).length > 0
          ? info.sd_info
          : null,
      availableServices: Array.isArray(info.available_services) ? info.available_services : [],
      serviceState,
    };
  }

  function applyKlipperMeta(info: any): void {
    if (!info || typeof info !== 'object') return;
    klipperMeta = {
      hostname: typeof info.hostname === 'string' ? info.hostname : klipperMeta.hostname,
      softwareVersion:
        typeof info.software_version === 'string' ? info.software_version : klipperMeta.softwareVersion,
      logFile: typeof info.log_file === 'string' ? info.log_file : klipperMeta.logFile,
      configFile: typeof info.config_file === 'string' ? info.config_file : klipperMeta.configFile,
    };
  }

  function applyPowerDevices(devs: any): void {
    const list = Array.isArray(devs) ? devs : devs?.devices;
    if (!Array.isArray(list)) {
      power = [];
      return;
    }
    power = list.map((d: any) => ({
      device: String(d?.device ?? ''),
      status: String(d?.status ?? 'off'),
      lockedWhilePrinting: Boolean(d?.locked_while_printing),
      type: String(d?.type ?? ''),
    }));
  }

  function applyPowerChanged(params: any): void {
    const list = Array.isArray(params) ? params : [params];
    for (const p of list) {
      if (!p || typeof p !== 'object') continue;
      const dev = power.find((d) => d.device === p.device);
      if (dev && typeof p.status === 'string') dev.status = p.status;
    }
    power = [...power];
  }

  function applyProcStat(params: any): void {
    const p = Array.isArray(params) ? params[0] : params;
    if (!p || typeof p !== 'object') return;

    const mk = Array.isArray(p.moonraker_stats)
      ? p.moonraker_stats[p.moonraker_stats.length - 1]
      : p.moonraker_stats;

    const procStats = (p.proc_stats ?? {}) as any;
    const klipperStats = (p.klipper_stats ?? procStats.klipper_stats ?? null) as any;

    const point: ProcPoint = {
      t: mk?.time ?? Date.now() / 1000,
      sysCpu: p.system_cpu_usage?.cpu ?? null,
      cpuTemp: typeof p.cpu_temp === 'number' ? p.cpu_temp : null,
      memUsed: p.system_memory?.used ?? null,
      memTotal: p.system_memory?.total ?? null,
      mkCpu: mk?.cpu_usage ?? null,
      mkMem: mk?.memory ?? null,
      ws: typeof p.websocket_connections === 'number' ? p.websocket_connections : null,
      klipperCpu: typeof klipperStats?.cpu_usage === 'number' ? klipperStats.cpu_usage : null,
      load1:
        typeof p.load_1min === 'number'
          ? p.load_1min
          : typeof p.system_stats?.load_1min === 'number'
            ? p.system_stats.load_1min
            : typeof procStats.load_1min === 'number'
              ? procStats.load_1min
              : null,
    };

    proc = [...proc.slice(-(PROC_CAP - 1)), point];
  }

  function applyUpdateStatus(res: any): void {
    if (!res || typeof res !== 'object') return;
    const vi = res.version_info ?? res;
    const items: UpdateItemModel[] = [];

    for (const [name, raw] of Object.entries(vi ?? {})) {
      if (!raw || typeof raw !== 'object') continue;
      const r = raw as any;
      const configuredType = String(r.configured_type ?? '');
      const type: UpdateItemType =
        configuredType === 'git_repo'
          ? 'git_repo'
          : configuredType === 'web'
            ? 'web'
            : configuredType === 'system'
              ? 'system'
              : 'unknown';

      const warnings = Array.isArray(r.warnings) ? r.warnings.map(String) : [];
      const anomalies = Array.isArray(r.anomalies) ? r.anomalies.map(String) : [];
      const gitMessages = Array.isArray(r.git_messages) ? r.git_messages.map(String) : [];
      const commitsBehind: CommitInfo[] = Array.isArray(r.commits_behind)
        ? r.commits_behind
            .filter((c: any) => c && typeof c === 'object')
            .map((c: any) => ({
              sha: String(c.sha ?? ''),
              author: String(c.author ?? ''),
              date: String(c.date ?? ''),
              subject: String(c.subject ?? ''),
              message: String(c.message ?? ''),
              tag: c.tag ? String(c.tag) : null,
            }))
        : [];

      const packageList = Array.isArray(r.package_list) ? r.package_list.map(String) : [];

      items.push({
        name,
        type,
        configuredType,
        channel: String(r.channel ?? ''),
        version: String(r.version ?? ''),
        remoteVersion: String(r.remote_version ?? ''),
        isValid: r.is_valid !== false,
        warnings,
        anomalies,
        corrupt: Boolean(r.corrupt),
        dirty: Boolean(r.is_dirty),
        detached: Boolean(r.detached),
        pristine: Boolean(r.pristine),
        branch: String(r.branch ?? ''),
        owner: String(r.owner ?? ''),
        repoName: String(r.repo_name ?? ''),
        currentHash: String(r.current_hash ?? ''),
        remoteHash: String(r.remote_hash ?? ''),
        rollbackVersion: String(r.rollback_version ?? ''),
        fullVersionString: String(r.full_version_string ?? ''),
        remoteUrl: String(r.remote_url ?? ''),
        commitsBehind,
        commitsBehindCount:
          typeof r.commits_behind_count === 'number' ? r.commits_behind_count : commitsBehind.length,
        gitMessages,
        packageCount: typeof r.package_count === 'number' ? r.package_count : packageList.length,
        packageList,
      });
    }

    items.sort((a, b) => a.name.localeCompare(b.name));
    updates = { busy: Boolean(res.busy), items };
  }

  async function loadSystemInfo(gen: number): Promise<void> {
    const h = safeHandle();
    if (!h) return;

    const [info, serverInfo] = await Promise.all([
      h.request<any>('machine.system_info').catch(() => null),
      h.request<any>('server.info').catch(() => null),
    ]);
    if (gen !== generation) return;
    applySystemInfo(info?.system_info ?? info, serverInfo);
  }

  async function loadKlipperMeta(gen: number): Promise<void> {
    const h = safeHandle();
    if (!h) return;
    const info = await h.request<any>('printer.info').catch(() => null);
    if (gen !== generation) return;
    applyKlipperMeta(info);
  }

  async function loadPower(gen: number): Promise<void> {
    const h = safeHandle();
    if (!h) return;

    try {
      const res = await h.request<any>('machine.device_power.devices');
      if (gen !== generation) return;
      applyPowerDevices(res);
    } catch (e: any) {
      if (gen !== generation) return;
      const isMethodNotFound = typeof e?.message === 'string' && /Method not found/i.test(e.message);
      if (isMethodNotFound) {
        applyPowerDevices(null);
      } else {
        console.error('[system] power load failed:', e);
        applyPowerDevices(null);
      }
    }
  }

  async function loadAccess(gen: number): Promise<void> {
    let loginEnabled = false;
    let available = false;

    const info = await rest<any>('/access/info');
    if (info && typeof info === 'object') {
      available = true;
      const r = info.result ?? info;
      loginEnabled = Boolean(r?.login_required ?? r?.authorization?.enabled ?? r?.login_enabled ?? false);
    } else {
      const probe = await rest<any>('/access/user');
      if (probe && typeof probe === 'object') {
        available = true;
        loginEnabled = false;
      }
    }

    let users: string[] = [];
    if (available) {
      let arr: any[] | null = null;
      const l1 = await rest<any>('/access/users/list');
      if (l1 && typeof l1 === 'object') {
        const r1 = l1.result ?? l1;
        arr = Array.isArray(r1?.users) ? r1.users : Array.isArray(r1) ? r1 : null;
      }
      users = (arr ?? []).map((u: any) => String(u?.username ?? '')).filter(Boolean);
    }

    if (gen !== generation) return;
    access = { available, loginEnabled, users };
  }

  async function loadUpdates(gen: number): Promise<void> {
    const h = safeHandle();
    if (!h) return;
    const res = await h.request<any>('machine.update.status').catch(() => null);
    if (gen !== generation) return;
    if (res) applyUpdateStatus(res);
  }

  async function refresh(): Promise<void> {
    const gen = generation;
    // Requests on a closed connection only fail (and loadPower logs that as an error). Nothing is
    // lost by waiting: onReady / the 'open' status event below call refresh() once it is up.
    if (safeHandle()?.readyState !== 'open') return;
    await loadKlipperMeta(gen);
    await Promise.all([
      loadSystemInfo(gen),
      loadPower(gen),
      loadAccess(gen),
      loadUpdates(gen),
    ]);
  }

  async function guard(action: string, fn: () => Promise<unknown>): Promise<void> {
    if (busy) return;
    busy = action;
    try {
      await fn();
    } catch (e) {
      console.error('[system] action failed:', action, e);
      reportSystemActionError(api, printerId ?? api.printer.id, action, e);
    } finally {
      busy = '';
    }
  }

  async function estop(): Promise<void> {
    const h = safeHandle();
    if (!h) return;
    await h.request('printer.emergency_stop').catch((e) => {
      console.error('[system] estop', e);
      reportSystemActionError(api, printerId ?? api.printer.id, 'estop', e);
    });
  }

  const restartKlipper = () => guard('restartKlipper', () => safeHandle()!.request('printer.restart'));
  const firmwareRestart = () => guard('firmwareRestart', () => safeHandle()!.request('printer.firmware_restart'));
  const restartMoonraker = () =>
    guard('restartMoonraker', () => safeHandle()!.request('machine.services.restart', { service: 'moonraker' }));
  const hostShutdown = () => guard('hostShutdown', () => safeHandle()!.request('machine.shutdown'));
  const hostReboot = () => guard('hostReboot', () => safeHandle()!.request('machine.reboot'));

  const serviceAction = (service: string, action: 'restart' | 'stop' | 'start') =>
    guard(`svc:${service}:${action}`, async () => {
      await safeHandle()!.request(`machine.services.${action}`, { service });
      await loadSystemInfo(generation);
    });

  const powerSet = (device: string, action: 'on' | 'off' | 'toggle') =>
    guard(`power:${device}`, async () => {
      await safeHandle()!.request('machine.device_power.post_device', { device, action });
      await loadPower(generation);
    });

  const addUser = (username: string, password: string) =>
    guard(`userAdd:${username}`, async () => {
      await restStrict('/access/user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      await loadAccess(generation);
    });

  const deleteUser = (username: string) =>
    guard(`userDel:${username}`, async () => {
      await restStrict(`/access/user?username=${encodeURIComponent(username)}`, { method: 'DELETE' });
      await loadAccess(generation);
    });

  const changePassword = (password: string, newPassword: string) =>
    guard('userPwd', async () => {
      // Moonraker ждёт поле new_password (snake_case); с newPassword запрос отклонялся
      await restStrict('/access/user/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password, new_password: newPassword }),
      });
    });

  const refreshUpdates = () => guard('updRefresh', () => safeHandle()!.request('machine.update.refresh'));
  const updateItem = (name: string) =>
    guard(`upd:${name}`, () => {
      const { method, params } = updateRequestFor(name);
      return safeHandle()!.request(method, params);
    });
  const rollbackItem = (name: string) =>
    guard(`rollback:${name}`, () => safeHandle()!.request('machine.update.rollback', { name }));
  const clearUpdateLog = () => {
    updateLog = [];
  };

  function teardown(): void {
    generation++;
    for (const u of unsubs.splice(0)) u();
  }

  async function init(): Promise<void> {
    const gen = ++generation;

    const h = safeHandle();
    if (!h) return;

    unsubs.push(
      h.onNotify('notify_klippy_ready', () => {
        if (gen === generation) {
          void loadKlipperMeta(gen);
        }
      }),
    );

    unsubs.push(
      h.onReady(() => {
        if (gen === generation) void refresh();
      }),
    );

    unsubs.push(
      h.onConnectionStatusChange((s) => {
        if (s === 'open' && gen === generation) void refresh();
      }),
    );

    unsubs.push(
      h.onNotify('notify_proc_stat_update', (params) => {
        if (gen === generation) applyProcStat(params);
      }),
    );

    unsubs.push(
      h.onNotify('notify_power_changed', (params) => {
        if (gen === generation) applyPowerChanged(params);
      }),
    );

    unsubs.push(
      h.onNotify('notify_service_state_changed', () => {
        if (gen === generation) void loadSystemInfo(gen);
      }),
    );

    unsubs.push(
      h.onNotify('notify_update_refreshed', (params) => {
        if (gen === generation) applyUpdateStatus(params);
      }),
    );

    unsubs.push(
      h.onNotify('notify_update_response', (params) => {
        if (gen !== generation) return;
        const p = Array.isArray(params) ? params[0] : params;
        const line = String(p?.message ?? '');
        if (!line) return;
        updateLog = [...updateLog.slice(-499), { app: String(p?.application ?? ''), line }];
      }),
    );

    await refresh();
  }

  init();

  function destroy(): void {
    teardown();
    klippyHold.release();
  }

  return {
    get systemInfo() {
      return systemInfo;
    },
    get klipper() {
      return {
        state: klippy.state,
        stateMessage: klippy.stateMessage,
        ...klipperMeta,
      };
    },
    get power() {
      return power;
    },
    get proc() {
      return proc;
    },
    get access() {
      return access;
    },
    get busy() {
      return busy;
    },
    get updates() {
      return updates;
    },
    get updateLog() {
      return updateLog;
    },
    refresh,
    estop,
    restartKlipper,
    firmwareRestart,
    restartMoonraker,
    hostShutdown,
    hostReboot,
    serviceAction,
    powerSet,
    addUser,
    deleteUser,
    changePassword,
    refreshUpdates,
    updateItem,
    rollbackItem,
    clearUpdateLog,
    destroy,
  };
}

export type SystemStore = ReturnType<typeof createSystemCore>;

// ------------------------------------------------------------------
// Keeper: ядра живут per-printer, переживают unmount (keep-alive).
// ------------------------------------------------------------------
const keeper = createCoreKeeper<SystemStore>({
  create: (pid, api) => createSystemCore(api, pid),
  cap: 4,
});

/** Hold one printer's System core until an action finishes, even if the active tab changes. */
export async function runSystemForPrinter<T>(
  api: PluginApi, printerId: string,
  run: (store: SystemStore) => T | Promise<T>,
): Promise<T> {
  const core = keeper.acquire(printerId, api);
  try { return await run(core); }
  finally { keeper.release(printerId); }
}

/**
 * Хук системной информации.
 *
 * Без printerId — legacy: делегирующий store, следующий за активным принтером;
 * refcount на текущего принтера, ядра других принтеров живут в keeper по
 * политике keep-alive. С printerId — fleet: прямое ядро с удержанием.
 */
export function useSystem(api: PluginApi, printerId?: string): SystemStore {
  if (printerId !== undefined) {
    const core = keeper.acquire(printerId, api);
    const offPrinters = api.onPrintersChange((printers) => {
      keeper.prune(printers.map((p) => p.id));
    });
    onDestroy(() => {
      offPrinters();
      keeper.release(printerId);
    });
    return core;
  }

  let heldPid = api.printer.id;
  keeper.acquire(heldPid, api);

  const offPrinter = api.onPrinterChange((p) => {
    keeper.release(heldPid);
    heldPid = p.id;
    keeper.acquire(heldPid, api);
  });

  const offPrinters = api.onPrintersChange((printers) => {
    keeper.prune(printers.map((p) => p.id));
  });

  onDestroy(() => {
    offPrinter();
    offPrinters();
    keeper.release(heldPid);
  });

  return createDelegateStore<SystemStore>(() => keeper.get(api.printer.id, api));
}
