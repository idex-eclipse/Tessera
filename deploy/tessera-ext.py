#!/usr/bin/env python3
"""Tessera extensions manager: CLI and the service behind "install from the UI".

Installs prebuilt plugins from the plugin registry into extensions/ and
regenerates extensions/index.json. Standard library only, no virtualenv.

Usage (on the printer usually via the `tessera-ext` command, deploy/install-ext.sh):
  tessera-ext.py              interactive menu (in a terminal)
  tessera-ext.py list
  tessera-ext.py install <name> [--force]
  tessera-ext.py update [<name> | --all]
  tessera-ext.py remove <name> [--force]
  tessera-ext.py sync
  tessera-ext.py branch [<name>]   show / switch the registry branch
  tessera-ext.py repo [list | add <url> [<name>] | remove <name>]   additional registries
  tessera-ext.py service [list | show | set | remove] ...   external services of plugins
  tessera-ext.py serve [--socket <path>]   HTTP API on a unix socket (systemd unit)
<name> is the plugin id ("tessera/spoolman") or its short name ("spoolman").
install / update take --source <name> when a plugin id exists in several registries.

Registry: registry/registry.json of the Tessera-Ext repository on the chosen
branch (default main; saved in ~/.config/tessera/tessera-ext.conf). Additional
registries (same format) are listed in extensions/.tessera-sources.json; a plugin
is updated only from the registry it was installed from.
Env:
  TESSERA_EXTENSIONS_DIR — extensions directory (default: ../extensions)
  TESSERA_REGISTRY_URL   — registry.json (https://, file:// or local path); overrides the branch
  TESSERA_EXT_BRANCH     — branch for this run only
  TESSERA_MOONRAKER      — Moonraker host:port that authorizes `serve` requests
  TESSERA_SERVICES_DIR   — where addresses and secrets of plugin services are kept
                           (default: services/ next to tessera-ext.conf)

Dependencies: a plugin that extends another plugin's extension point depends on
it (manifest.extensions[].point = "<owner>#<point>"; the registry lists them in
`requires`). manifest.dependencies / registry `dependencies` add minimal versions
({"<id>": "X.Y.Z"}): new points come with a new version of their owner, not with
the plugin API. `install` installs missing dependencies and updates outdated ones
from the registry first; `remove` refuses to remove a plugin others depend on
unless --force. Core plugins (@core/*) are part of Tessera: a plugin that needs a
newer one than host/dist/core-plugins.json lists is refused ("update Tessera").

Nothing is built or executed on the host: the registry ships prebuilt archives,
each archive is verified against sha256 from registry.json before it is
unpacked. Only plain files and directories are accepted from archives.
`serve` takes a registry address from a request only for `repo add` (https only,
no credentials, no local addresses); installs name a registry by its saved name,
never by an address.
"""

import datetime
import hashlib
import http.client
import http.server
import ipaddress
import json
import os
import pathlib
import posixpath
import re
import select
import shutil
import socket
import socketserver
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib

try:
    import fcntl
except ImportError:  # Windows dev checkout: no service there, CLI works without the lock
    fcntl = None

# ------------------------------------------------------------------
# Constants
# ------------------------------------------------------------------

REGISTRY_REPO = 'idex-eclipse/Tessera-Ext'
EXTENSIONS_DIR = os.path.abspath(
    os.environ.get('TESSERA_EXTENSIONS_DIR')
    or os.path.join(os.path.dirname(os.path.realpath(__file__)), '..', 'extensions')
)
CONF_FILE = os.path.join(
    os.environ.get('XDG_CONFIG_HOME') or os.path.join(os.path.expanduser('~'), '.config'),
    'tessera',
    'tessera-ext.conf',
)
# Written next to manifest.json of registry plugins.
ORIGIN_FILE = '.tessera-origin.json'
LOCK_FILE = '.lock'
# Additional registries added with `repo add` / from the UI. It lives in extensions/ on
# purpose: the service may write nothing else (its config folder is mounted read-only),
# and a list of public registry addresses is not a secret.
SOURCES_FILE = '.tessera-sources.json'
# Name of the built-in registry (Tessera-Ext or TESSERA_REGISTRY_URL); it cannot be removed.
OFFICIAL_SOURCE = 'official'
MAX_SOURCES = 10
MAX_SOURCE_URL = 300
SOURCE_NAME_RE = re.compile(r'[a-z0-9][a-z0-9._-]{0,31}')

# Version of the plugin contract (PluginApi, manifest, CE contract) this host implements,
# "MAJOR.MINOR". A plugin fits when MAJOR is the same and its MINOR is not above ours.
# Same value as PLUGIN_API in plugin-sdk/src/api-level.ts. Extension points are not part of
# it: they come with the owner's version (manifest.dependencies).
HOST_PLUGIN_API = '1.2'
# Registry entries without pluginApi or with the integer 1 of the first registries.
LEGACY_PLUGIN_API = '0.7'
PLUGIN_API_RE = re.compile(r'(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})')

# Plugins bundled with Tessera: never installed from the registry; their versions come
# with Tessera (host/dist/core-plugins.json, written by the build).
CORE_PLUGIN_PREFIX = '@core/'
CORE_PLUGINS_FILE = os.path.abspath(
    os.environ.get('TESSERA_CORE_PLUGINS')
    or os.path.join(os.path.dirname(os.path.realpath(__file__)), '..', 'host', 'dist', 'core-plugins.json')
)
# MAJOR.MINOR.PATCH[-prerelease][+build], as in plugin-sdk/src/dependencies.ts.
SEMVER_RE = re.compile(
    r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)'
    r'(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?'
)

MAX_ARCHIVE_BYTES = 20 * 1024 * 1024
MAX_UNPACKED_BYTES = 100 * 1024 * 1024
MAX_ARCHIVE_ENTRIES = 5000
NETWORK_TIMEOUT = 30

BRANCH_RE = re.compile(r'[A-Za-z0-9._/-]{1,100}')
DIR_NAME_RE = re.compile(r'[a-z0-9][a-z0-9._-]{0,63}', re.IGNORECASE)
SHA256_RE = re.compile(r'[0-9a-fA-F]{64}')
URL_SCHEME_RE = re.compile(r'[a-z][a-z0-9+.-]*://', re.IGNORECASE)
# Registry data ends up in a terminal: no escape sequences from there.
CONTROL_RE = re.compile('[\x00-\x1f\x7f-\x9f]')

UI_HINT = 'Open the UI: Settings → Plugins → Refresh, then Install / Update (F5 if the plugin was updated).'

# `serve` turns this off: file:// and local paths are for the CLI only.
local_sources_allowed = True


class ExtError(Exception):
    """An expected failure: its text is shown to the user as is."""

    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def clean(value):
    return CONTROL_RE.sub('', str(value))


# ------------------------------------------------------------------
# Registry location and branch
# ------------------------------------------------------------------

def read_conf():
    """KEY=value lines; the file is data, never code."""
    conf = {}
    try:
        with open(CONF_FILE, encoding='utf-8') as f:
            for line in f:
                m = re.match(r'([A-Z_]+)=(.*)$', line.rstrip('\r\n'))
                if m:
                    conf[m.group(1)] = m.group(2)
    except OSError:
        pass  # no settings yet
    return conf


def save_branch(branch):
    os.makedirs(os.path.dirname(CONF_FILE), exist_ok=True)
    with open(CONF_FILE, 'w', encoding='utf-8') as f:
        f.write(f'# Tessera plugin manager settings — written by deploy/tessera-ext.py\nBRANCH={branch}\n')


def valid_branch(name):
    return bool(BRANCH_RE.fullmatch(name)) and '..' not in name


def set_branch(name, known):
    """Validates and saves the branch; `known` = remote branches ([] = cannot check)."""
    if not valid_branch(name):
        raise ExtError(f'invalid branch name "{clean(name)}"')
    if known and name not in known:
        raise ExtError(f'branch "{name}" not found in {REGISTRY_REPO}. Available: {", ".join(known)}')
    save_branch(name)
    # The saved choice wins over the per-run variable for the rest of this run.
    os.environ.pop('TESSERA_EXT_BRANCH', None)


def registry_source():
    """{branch, url, custom}: custom = TESSERA_REGISTRY_URL overrides the branch."""
    if local_sources_allowed:
        branch = os.environ.get('TESSERA_EXT_BRANCH') or read_conf().get('BRANCH') or 'main'
        custom = os.environ.get('TESSERA_REGISTRY_URL')
        if custom:
            return {'branch': branch, 'url': custom, 'custom': True}
    else:
        branch = read_conf().get('BRANCH') or 'main'
    if not valid_branch(branch):
        raise ExtError(f'invalid registry branch "{clean(branch)}" in {CONF_FILE}')
    return {
        'branch': branch,
        'url': f'https://raw.githubusercontent.com/{REGISTRY_REPO}/{branch}/registry/registry.json',
        'custom': False,
    }


def remote_branches():
    """Branch names of the registry repository on GitHub ([] when offline)."""
    try:
        data = json.loads(fetch_bytes(f'https://api.github.com/repos/{REGISTRY_REPO}/branches?per_page=100'))
        return sorted(b['name'] for b in data)
    except (ExtError, ValueError, TypeError, KeyError):
        return []


# ------------------------------------------------------------------
# IO helpers
# ------------------------------------------------------------------

class HttpsOnlyRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if urllib.parse.urlsplit(newurl).scheme != 'https':
            raise ExtError(f'Refusing redirect to non-https URL: {newurl}')
        return super().redirect_request(req, fp, code, msg, headers, newurl)


# RFC 6052 defines the decodable /96 prefix; RFC 8215 reserves local-use space
# whose translation layout cannot be inferred from the address alone.
NAT64_WELL_KNOWN = ipaddress.ip_network('64:ff9b::/96')
NAT64_LOCAL_USE = ipaddress.ip_network('64:ff9b:1::/48')


def public_registry_ip(address):
    """Accept a public endpoint only when any known embedded IPv4 is public too."""
    # Some Python versions classify multicast and deprecated site-local as global.
    if address.is_multicast:
        return False
    if isinstance(address, ipaddress.IPv6Address) and address.is_site_local:
        return False
    if not address.is_global:
        return False
    if isinstance(address, ipaddress.IPv4Address):
        return True
    # The local-use NAT64 range can translate private IPv4 using a site-specific layout.
    if address in NAT64_LOCAL_USE:
        return False
    if address in NAT64_WELL_KNOWN:
        return ipaddress.IPv4Address(int(address) & 0xffffffff).is_global
    # Python's IPv6 is_global classification varies across supported versions.
    for embedded in (address.ipv4_mapped, address.sixtofour):
        if embedded is not None and not embedded.is_global:
            return False
    return address.teredo is None or all(part.is_global for part in address.teredo)


def connect_public_address(address, timeout, source_address=None):
    """Resolve once and connect to that address, refusing non-public DNS answers."""
    host, port = address
    answers = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    # Refuse mixed answers too: reconnecting after an error must never choose a LAN IP.
    if not answers or any(not public_registry_ip(ipaddress.ip_address(item[4][0])) for item in answers):
        raise OSError('Registry host resolves to a non-public address')
    last_error = None
    for family, kind, proto, _, sockaddr in answers:
        sock = socket.socket(family, kind, proto)
        try:
            sock.settimeout(timeout)
            if source_address:
                sock.bind(source_address)
            sock.connect(sockaddr)
            return sock
        except OSError as e:
            last_error = e
            sock.close()
    raise last_error


class PublicHTTPSConnection(http.client.HTTPSConnection):
    """Use the checked DNS answer while HTTPS keeps the original hostname for TLS."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._create_connection = connect_public_address


class PublicHTTPSHandler(urllib.request.HTTPSHandler):
    """Apply the address check to each request, including redirect targets."""

    def https_open(self, req):
        # HTTPSHandler stores hostname verification in its SSL context on newer Python.
        return self.do_open(PublicHTTPSConnection, req, context=self._context)


def to_url(ref):
    if URL_SCHEME_RE.match(ref):
        return ref
    return pathlib.Path(ref).resolve().as_uri()


def fetch_bytes(url):
    scheme = urllib.parse.urlsplit(url).scheme.lower()
    if scheme == 'file':
        if not local_sources_allowed:
            raise ExtError(f'Refusing local source: {url}')
        path = urllib.request.url2pathname(urllib.parse.urlsplit(url).path)
        try:
            if os.path.getsize(path) > MAX_ARCHIVE_BYTES:
                raise ExtError(f'File too large: {url}')
            with open(path, 'rb') as f:
                return f.read()
        except OSError as e:
            raise ExtError(f'Cannot read {url}: {e}') from e
    if scheme != 'https':
        raise ExtError(f'Refusing non-https URL: {url}')

    # The UI may add a registry by URL. Pin the checked IP at connection time so
    # DNS rebinding and HTTPS redirects cannot reach services on the printer LAN.
    handlers = [urllib.request.ProxyHandler({}), HttpsOnlyRedirect]
    if not local_sources_allowed:
        handlers.append(PublicHTTPSHandler())
    opener = urllib.request.build_opener(*handlers)
    request = urllib.request.Request(url, headers={'User-Agent': 'tessera-ext'})
    try:
        with opener.open(request, timeout=NETWORK_TIMEOUT) as res:
            data = res.read(MAX_ARCHIVE_BYTES + 1)
    except urllib.error.HTTPError as e:
        raise ExtError(f'HTTP {e.code} for {url}', 500) from e
    except (urllib.error.URLError, OSError, http.client.HTTPException) as e:
        raise ExtError(f'Cannot fetch {url}: {e}', 500) from e
    if len(data) > MAX_ARCHIVE_BYTES:
        raise ExtError(f'Response too large: {url}')
    return data


def load_registry(url=None):
    """Read one registry and expand its version history into installable entries."""
    url = to_url(url or registry_source()['url'])
    try:
        data = json.loads(fetch_bytes(url).decode('utf-8'))
    except ValueError as e:
        raise ExtError(f'Invalid registry at {url}: {e}', 500) from e
    if not isinstance(data, dict) or data.get('schema') != 1 or not isinstance(data.get('plugins'), list):
        raise ExtError(f'Unsupported registry format at {url} (expected schema 1)', 500)
    entries, ids = [], set()
    for p in data['plugins']:
        if not isinstance(p, dict) or not isinstance(p.get('id'), str) or p['id'] in ids:
            raise ExtError(f'Invalid or repeated registry id: {clean(json.dumps(p))}', 500)
        ids.add(p['id'])
        versions = p.get('versions', [p])
        if not isinstance(versions, list) or not versions:
            raise ExtError(f'Invalid version history for {clean(p["id"])}', 500)
        seen_versions = set()
        for version in versions:
            if not isinstance(version, dict) or ('versions' in p and 'id' in version):
                raise ExtError(f'Invalid version of {clean(p["id"])}', 500)
            entry = dict(version, id=p['id'])
            if 'versions' in p:
                entry['_versioned'] = True
            if (not all(isinstance(entry.get(k), str) and entry[k] for k in ('id', 'version', 'url', 'sha256', 'dir')) or
                    parse_version(entry['version']) is None or
                    entry['version'] in seen_versions or
                    not DIR_NAME_RE.fullmatch(entry['dir']) or
                    entry['dir'] != p.get('dir') or
                    not SHA256_RE.fullmatch(entry['sha256']) or
                    not (entry.get('requires') is None or
                         (isinstance(entry['requires'], list) and all(isinstance(r, str) for r in entry['requires']))) or
                    not (entry.get('dependencies') is None or valid_dependencies(entry['dependencies'])) or
                    ('versions' in p and plugin_api_problem(entry.get('pluginApi')) == 'invalid')):
                raise ExtError(f'Invalid registry version: {clean(json.dumps(entry))}', 500)
            seen_versions.add(entry['version'])
            entries.append(entry)
        # Legacy clients read the top-level release; it must match the newest history entry.
        latest = max((e for e in entries if e['id'] == p['id']), key=lambda e: parse_version(e['version']))
        for key in ('dir', 'name', 'version', 'description', 'author', 'pluginApi', 'requires',
                    'dependencies', 'url', 'sha256', 'size'):
            if p.get(key) != latest.get(key):
                raise ExtError(f'{clean(p["id"])}: top-level {key} differs from its latest version', 500)
    return {'url': url, 'plugins': entries, 'count': len(ids)}


# ------------------------------------------------------------------
# Additional registries ("sources")
# ------------------------------------------------------------------

def valid_source_name(name):
    return isinstance(name, str) and name != OFFICIAL_SOURCE and bool(SOURCE_NAME_RE.fullmatch(name))


def read_sources():
    """[{name, url}] saved by add_source(). The file is data: anything odd in it is skipped."""
    data = read_json_safe(os.path.join(EXTENSIONS_DIR, SOURCES_FILE))
    out = []
    if isinstance(data, dict) and isinstance(data.get('sources'), list):
        for item in data['sources']:
            if (isinstance(item, dict) and valid_source_name(item.get('name')) and isinstance(item.get('url'), str)
                    and not any(s['name'] == item['name'] for s in out)):
                out.append({'name': item['name'], 'url': item['url']})
    return out[:MAX_SOURCES]


def write_sources(sources):
    os.makedirs(EXTENSIONS_DIR, exist_ok=True)
    write_text_atomic(
        os.path.join(EXTENSIONS_DIR, SOURCES_FILE),
        json.dumps({'schema': 1, 'sources': sources}, indent=2),
    )


def private_host(host):
    """
    localhost and IP literals of this machine / the local network. `serve` refuses them:
    a request must not make the service probe the printer's own network. A DNS name that
    resolves to a private address is not caught here (the answer is only parsed as a
    registry, never shown), and the caller is an authorized Moonraker user anyway.
    """
    host = host.lower().rstrip('.')
    if host == 'localhost' or host.endswith('.localhost'):
        return True
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    return ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_unspecified or ip.is_reserved


def normalize_source_url(url):
    """The address as it is stored; the CLI also takes file:// and local paths, `serve` only https."""
    if not isinstance(url, str):
        raise ExtError('Invalid registry address')
    url = url.strip()
    if not url or len(url) > MAX_SOURCE_URL or CONTROL_RE.search(url) or any(c.isspace() for c in url):
        raise ExtError('Invalid registry address')
    if local_sources_allowed:
        url = to_url(url)
    try:
        parts = urllib.parse.urlsplit(url)
        host = parts.hostname
    except ValueError as e:
        raise ExtError('Invalid registry address') from e
    scheme = parts.scheme.lower()
    if scheme == 'file' and local_sources_allowed:
        return url
    if scheme != 'https' or not host:
        raise ExtError('A registry address must start with https://')
    if parts.username or parts.password:
        raise ExtError('A registry address must not contain a login or password')
    if not local_sources_allowed and private_host(host):
        raise ExtError('A registry address must not point at this machine or a local network')
    return url


def suggest_source_name(url, taken):
    """A readable unique name from the address: owner-repo for GitHub, else the host."""
    parts = urllib.parse.urlsplit(url)
    host = (parts.hostname or '').lower()
    segments = [s for s in parts.path.split('/') if s]
    if parts.scheme == 'file':
        base = 'local'
    elif host == 'raw.githubusercontent.com' and len(segments) >= 2:
        base = f'{segments[0]}-{segments[1]}'
    elif host.endswith('.github.io'):
        base = host[:-len('.github.io')]
    else:
        base = host
    base = re.sub(r'[^a-z0-9._-]+', '-', base.lower()).strip('-._')[:28] or 'repo'
    name, n = base, 1
    while name == OFFICIAL_SOURCE or name in taken:
        n += 1
        name = f'{base}-{n}'
    return name


def configured_sources():
    """The built-in registry first, then the additional ones: [{name, url, official}]."""
    official = to_url(registry_source()['url'])
    out = [{'name': OFFICIAL_SOURCE, 'url': official, 'official': True}]
    out += [{'name': s['name'], 'url': s['url'], 'official': False} for s in read_sources()]
    return out


def add_source(url, name=None):
    """
    Saves an additional registry after reading it once: an address that does not serve a valid
    registry.json is not kept. Must run under ExtensionsLock. Returns {name, url, plugins}.
    """
    url = normalize_source_url(url)
    sources = read_sources()
    if len(sources) >= MAX_SOURCES:
        raise ExtError(f'At most {MAX_SOURCES} additional registries; remove one first', 409)
    if any(s['url'] == url for s in sources) or url == to_url(registry_source()['url']):
        raise ExtError('This registry is already added', 409)
    taken = {s['name'] for s in sources}
    if name is None:
        name = suggest_source_name(url, taken)
    elif not valid_source_name(name):
        raise ExtError('Invalid registry name: use 1-32 characters a-z 0-9 . _ - ("official" is reserved)')
    elif name in taken:
        raise ExtError(f'A registry named "{name}" already exists', 409)
    registry = load_registry(url)
    sources.append({'name': name, 'url': url})
    write_sources(sources)
    return {'name': name, 'url': url, 'plugins': len(registry['plugins'])}


def remove_source(name):
    """
    Forgets an additional registry. Plugins installed from it stay (they work), but cannot
    be updated any more. Must run under ExtensionsLock. Returns the ids left without updates.
    """
    sources = read_sources()
    source = next((s for s in sources if s['name'] == name), None)
    if not source:
        raise ExtError(f'No additional registry named "{clean(name)}"', 404)
    write_sources([s for s in sources if s is not source])
    return sorted(pid for pid, cur in scan_installed().items()
                  if cur['origin'] and cur['origin'].get('registry') == source['url'])


def load_registries(strict=True):
    """
    Every configured registry: {url (the built-in one), plugins, sources}. Each plugin entry
    gets `_source` (registry name) and `_registry` (its address). One unreachable registry
    does not hide the others: its error is kept in sources[i]['error']. strict: raises when
    nothing at all could be read (the CLI), otherwise returns what there is (the status API).
    """
    plugins, sources = [], []
    for src in configured_sources():
        info = dict(src, error=None, count=0)
        try:
            registry = load_registry(src['url'])
            info['count'] = registry['count']
            plugins += [dict(p, _source=src['name'], _registry=registry['url']) for p in registry['plugins']]
        except ExtError as e:
            info['error'] = str(e)
            if strict:
                print(f'[tessera-ext] registry {src["name"]}: {e}', file=sys.stderr)
        sources.append(info)
    if strict and all(s['error'] for s in sources):
        raise ExtError(sources[0]['error'], 500)
    return {'url': sources[0]['url'], 'plugins': plugins, 'sources': sources}


def is_official_registry(url, official_url):
    """An origin address of the built-in registry: the current one, or another branch of Tessera-Ext."""
    return url == official_url or url.startswith(f'https://raw.githubusercontent.com/{REGISTRY_REPO}/')


def installed_source(cur, sources):
    """
    Name of the registry an installed plugin came from: None for a folder put there by hand,
    '' when its registry is not configured any more (an additional one was removed).
    """
    if not cur or not cur['origin']:
        return None
    url = cur['origin'].get('registry')
    if not isinstance(url, str):
        return ''
    for s in sources:
        if s['official']:
            if is_official_registry(url, s['url']):
                return s['name']
        elif s['url'] == url:
            return s['name']
    return ''


def find_entry(plugins, pid, source=None, cur=None, sources=None):
    """
    The registry entry of `pid`. `source` picks one explicitly. Without it, an installed plugin
    keeps its own registry (None when that one is gone: nothing may replace it silently), and
    an id that several registries offer must be chosen by the caller.
    """
    owner = root_source(plugins, pid, source, cur, sources)
    found = [p for p in plugins if p['id'] == pid and p.get('_source') == owner]
    return max(found, key=lambda p: parse_version(p['version'])) if found else None


def read_json_safe(path):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def plugin_dirs(extensions_dir=None):
    """Sorted folders of extensions/; hidden ones are the installer's staging/backup."""
    with os.scandir(extensions_dir or EXTENSIONS_DIR) as it:
        return sorted(
            d.name for d in it
            if d.is_dir(follow_symlinks=False) and not d.name.startswith('.')
        )


def parse_version(value):
    """Comparable key of a semver string, or None. Build metadata is ignored."""
    if not isinstance(value, str):
        return None
    m = SEMVER_RE.fullmatch(value)
    if not m:
        return None
    # A release is newer than any of its prereleases; numeric identifiers sort before others.
    pre = m.group(4)
    pre_key = (1,) if pre is None else (0, tuple(
        (0, int(p), '') if p.isdigit() else (1, 0, p) for p in pre.split('.')
    ))
    return (int(m.group(1)), int(m.group(2)), int(m.group(3)), pre_key)


def satisfies_min(have, need):
    """`have` is at least `need`; no `need` is always satisfied, an unreadable `have` never."""
    if need is None:
        return True
    a, b = parse_version(have), parse_version(need)
    return a is not None and b is not None and a >= b


def valid_dependencies(value):
    """manifest.dependencies / registry `dependencies`: {plugin id: minimal semver}."""
    return isinstance(value, dict) and all(
        isinstance(k, str) and k and '#' not in k and parse_version(v) is not None
        for k, v in value.items()
    )


def is_core(pid):
    return pid.startswith(CORE_PLUGIN_PREFIX)


def manifest_dependencies(manifest):
    """
    id → minimal version (None: any) the plugin depends on: owners of the extension
    points it extends, plus manifest.dependencies. Itself excluded, core plugins included.
    """
    out = {}
    for item in manifest.get('extensions') or []:
        point = item.get('point') if isinstance(item, dict) else None
        if not isinstance(point, str) or '#' not in point:
            continue
        owner = point.rsplit('#', 1)[0]
        if owner:
            out.setdefault(owner, None)
    deps = manifest.get('dependencies')
    if valid_dependencies(deps):
        out.update(deps)
    out.pop(manifest.get('id'), None)
    return out


def manifest_requires(manifest):
    """Non-core plugins the plugin depends on: what has to be installed next to it."""
    return [pid for pid in manifest_dependencies(manifest) if not is_core(pid)]


def entry_dependencies(entry):
    """Same as manifest_dependencies() for a registry entry (`requires` + `dependencies`)."""
    out = {r: None for r in entry.get('requires') or []}
    out.update(entry.get('dependencies') or {})
    out.pop(entry['id'], None)
    return out


def entry_requires(entry):
    """`requires` of a registry entry without core plugins and itself."""
    return [pid for pid in entry_dependencies(entry) if not is_core(pid)]


def load_core_versions():
    """@core/* id → version of this Tessera, or None when unknown (a dev checkout without a build)."""
    data = read_json_safe(CORE_PLUGINS_FILE)
    if not isinstance(data, dict):
        return None
    return {k: v for k, v in data.items() if isinstance(k, str) and isinstance(v, str)}


def core_problems(entry, core_versions):
    """Messages for core dependencies of `entry` this Tessera does not satisfy."""
    if core_versions is None:
        return []
    problems = []
    for dep, need in entry_dependencies(entry).items():
        if not is_core(dep) or need is None:
            continue
        have = core_versions.get(dep)
        if not satisfies_min(have, need):
            problems.append(
                f'{clean(entry["id"])}@{clean(entry["version"])} needs {clean(dep)} {clean(need)} or newer, '
                f'this Tessera has {clean(have) if have else "none"}. Update Tessera first.'
            )
    return problems


def pick_dependency(plugins, pid, prefer=None):
    """
    Entry for a dependency: from the registry of the plugin that needs it, else from the built-in
    one. A third registry is never searched: installing code from a registry the user chose
    for something else would be a surprise. Entries without `_source` (one registry) match any.
    """
    found = [p for p in plugins if p['id'] == pid]
    for want in (prefer, OFFICIAL_SOURCE, None):
        entry = next((p for p in found if p.get('_source') == want), None)
        if entry:
            return entry
    return None


def root_source(plugins, pid, source=None, cur=None, sources=None):
    """Resolve the owner's registry once; versions of one id are not competing sources."""
    found = [p for p in plugins if p['id'] == pid]
    names = list(dict.fromkeys(p.get('_source') for p in found))
    if source is not None:
        return source if source in names else None
    owner = installed_source(cur, sources or []) if cur and sources is not None else None
    if owner is not None:
        return owner if owner in names else None
    if len(names) > 1:
        raise ExtError(f'{clean(pid)} exists in several registries ({", ".join(map(clean, names))}): choose one with --source <name>')
    return names[0] if names else None


def resolve_plan(pid, plugins, installed, source=None, sources=None, force=False):
    """Choose the newest installable root and a consistent version of every dependency."""
    cur = installed.get(pid)
    owner = root_source(plugins, pid, source, cur, sources)
    if not any(p['id'] == pid and p.get('_source') == owner for p in plugins):
        raise ExtError(f'{clean(pid)} is not in its selected registry')
    core_versions = load_core_versions()

    def candidates(current, need, prefer, is_root):
        found = [p for p in plugins if p['id'] == current]
        allowed = [owner] if is_root else list(dict.fromkeys((prefer, OFFICIAL_SOURCE, None)))
        options = []
        for name in allowed:
            group = [p for p in found if p.get('_source') == name]
            for entry in sorted(group, key=lambda p: parse_version(p['version']), reverse=True):
                if not force and not satisfies_min(entry['version'], need):
                    continue
                if not force and (plugin_api_problem(entry.get('pluginApi')) or core_problems(entry, core_versions)):
                    continue
                previous = installed.get(current)
                if not is_root and previous and parse_version(previous['version']) and \
                        parse_version(entry['version']) < parse_version(previous['version']):
                    continue
                if previous and not previous['origin'] and not force:
                    continue
                if previous and previous['origin'] and sources is not None and not force and \
                        installed_source(previous, sources) != entry.get('_source'):
                    continue
                options.append(entry)
            # Keep source order: another source is tried only if this one's releases
            # cannot satisfy the remaining dependency graph.
        allowed_found = [p for p in found if p.get('_source') in allowed]
        return allowed_found, options

    def search(pending, selected, missing):
        if not pending:
            return selected, missing
        current, need, prefer, is_root = pending[0]
        rest = pending[1:]
        if current in selected:
            chosen = selected[current]
            have = chosen['version'] if chosen else installed.get(current, {}).get('version')
            return search(rest, selected, missing) if force or satisfies_min(have, need) else None
        previous = installed.get(current)
        found, options = candidates(current, need, prefer, is_root)
        if not is_root and previous and (force or satisfies_min(previous['version'], need)):
            # Keeping an installed dependency comes first, but backtracking can upgrade it
            # if another selected release imposes a higher minimum later in the graph.
            result = search(rest, {**selected, current: None}, missing)
            if result:
                return result
        if not is_root and not found and not previous:
            return search(rest, {**selected, current: None}, missing + [current])
        for entry in options:
            requirements = [
                (dep, minimum, entry.get('_source'), False)
                for dep, minimum in entry_dependencies(entry).items() if not is_core(dep)
            ]
            result = search(requirements + rest, {**selected, current: entry}, missing)
            if result:
                return result
        return None

    result = search([(pid, None, owner, True)], {}, [])
    if result is None:
        latest = max((p for p in plugins if p['id'] == pid and p.get('_source') == owner),
                     key=lambda p: parse_version(p['version']))
        problem = plugin_api_problem(latest.get('pluginApi'))
        if problem == 'invalid':
            raise ExtError(f'Invalid pluginApi of {clean(pid)}: {clean(latest.get("pluginApi"))}')
        if problem and not force:
            hint = 'Update Tessera first.' if problem == 'newer' else 'It is not compatible with this Tessera.'
            raise ExtError(f'{clean(pid)}@{clean(latest["version"])} needs plugin API '
                           f'{format_plugin_api(latest.get("pluginApi"))}, host provides {HOST_PLUGIN_API}. {hint}')
        problems = core_problems(latest, core_versions)
        if problems and not force:
            raise ExtError(' '.join(problems))
        # Ownership conflicts remain HTTP 409 even when no release survives version search.
        if cur and not cur['origin'] and not force:
            raise ExtError(f'{clean(pid)} in extensions/{cur["dir"]} was installed manually; '
                           'use --force to replace it.', 409)
        if cur and cur['origin'] and sources is not None and not force and \
                installed_source(cur, sources) != owner:
            old = installed_source(cur, sources)
            came_from = f'registry "{clean(old)}"' if old else 'a registry that is not configured any more'
            raise ExtError(f'{clean(pid)} was installed from {came_from}; remove it first to install it '
                           f'from "{clean(owner)}".', 409)
        _plan, _missing, outdated = dependency_plan(pid, plugins, installed, owner)
        if outdated:
            raise ExtError(' '.join(outdated))
        raise ExtError(f'No compatible version of {clean(pid)} for plugin API {HOST_PLUGIN_API} '
                       f'and this Tessera/dependency set (latest: {clean(latest["version"])}).')
    selected, missing = result
    order, visiting, visited = [], set(), set()

    def visit(current):
        if current in visited or current in visiting:
            return  # Extensions bind lazily, so an existing dependency cycle is allowed.
        visiting.add(current)
        entry = selected.get(current)
        if entry:
            for dep in entry_dependencies(entry):
                if not is_core(dep) and dep in selected:
                    visit(dep)
        visiting.remove(current)
        visited.add(current)
        if entry and (current not in installed or installed[current]['version'] != entry['version']):
            order.append(current)

    visit(pid)
    return selected[pid], selected, order, missing


def dependency_plan(pid, plugins, installed, source=None, chosen=None):
    """
    (to_install, missing, outdated): registry plugins to install or update before `pid`,
    deepest first; dependencies that are neither installed nor in the registry; and
    messages for dependencies that exist only in a version below what is needed.
    Cycles are allowed (extensions bind lazily): every id is visited once.
    Core plugins are not planned here (see core_problems). `source` is the registry of `pid`;
    `chosen`, when given, receives id → the registry entry each planned plugin comes from.
    """
    to_install, missing, outdated, seen = [], [], [], set()

    def visit(current, need=None, needed_by=None, prefer=None):
        if current in seen:
            return
        seen.add(current)
        entry = pick_dependency(plugins, current, prefer)
        cur = installed.get(current)
        # pid itself is installed by the caller; a dependency only when absent or too old
        ok = current == pid or (cur is not None and satisfies_min(cur['version'], need))
        if entry is None:
            if cur is None:
                missing.append(current)
            elif not ok:
                outdated.append(
                    f'{clean(needed_by)} needs {clean(current)} {clean(need)} or newer, installed '
                    f'{clean(cur["version"])}, and the registry has no other version.'
                )
            return
        if not ok and not satisfies_min(entry.get('version'), need):
            outdated.append(
                f'{clean(needed_by)} needs {clean(current)} {clean(need)} or newer, '
                f'the registry has {clean(entry["version"])}.'
            )
            return
        for dep, dep_need in entry_dependencies(entry).items():
            if not is_core(dep):
                visit(dep, dep_need, current, entry.get('_source'))
        if not ok:
            to_install.append(current)
            if chosen is not None:
                chosen[current] = entry

    visit(pid, prefer=source)
    return to_install, missing, outdated


def dependents(pid, installed):
    """Installed plugins that extend `pid`."""
    return sorted(other for other, cur in installed.items() if other != pid and pid in cur['requires'])


def scan_installed():
    """manifest.id → {dir, version, origin, requires, dependencies} for everything in extensions/."""
    result = {}
    if not os.path.isdir(EXTENSIONS_DIR):
        return result
    for name in plugin_dirs():
        manifest = read_json_safe(os.path.join(EXTENSIONS_DIR, name, 'manifest.json'))
        if not isinstance(manifest, dict) or not isinstance(manifest.get('id'), str):
            continue
        origin = read_json_safe(os.path.join(EXTENSIONS_DIR, name, ORIGIN_FILE))
        result[manifest['id']] = {
            'dir': name,
            'version': manifest.get('version'),
            'origin': origin,
            'requires': manifest_requires(manifest),
            'dependencies': manifest_dependencies(manifest),
        }
    return result


def write_text_atomic(path, text):
    # Not mkstemp: its mode 0600 would hide the file from nginx.
    tmp = f'{path}.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        f.write(text)
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)


def scan_extensions():
    """Generates extensions/index.json (same format as tools/extensions-sync.cjs)."""
    if not os.path.isdir(EXTENSIONS_DIR):
        raise ExtError(f'Extensions directory not found: {EXTENSIONS_DIR}')

    entries = []
    for name in plugin_dirs():
        manifest_path = os.path.join(EXTENSIONS_DIR, name, 'manifest.json')
        if not os.path.exists(manifest_path):
            print(f'Skipping {name}: no manifest.json', file=sys.stderr)
            continue
        try:
            with open(manifest_path, encoding='utf-8') as f:
                manifest = json.load(f)
            if not isinstance(manifest, dict):
                raise ValueError('not an object')
        except (OSError, ValueError) as e:
            print(f'Failed to parse {manifest_path}: {e}', file=sys.stderr)
            continue

        origin = None
        origin_path = os.path.join(EXTENSIONS_DIR, name, ORIGIN_FILE)
        if os.path.exists(origin_path):
            origin = read_json_safe(origin_path)
            if origin is None:
                print(f'Ignoring broken {origin_path}', file=sys.stderr)

        entry = {}
        if 'id' in manifest:
            entry['id'] = manifest['id']
        if manifest.get('name') or 'id' in manifest:
            entry['name'] = manifest.get('name') or manifest.get('id')
        entry['version'] = manifest.get('version') or '?'
        entry['manifestUrl'] = f'/extensions/{name}/manifest.json'
        if manifest.get('icon'):
            entry['icon'] = manifest['icon']
        if manifest.get('description'):
            entry['description'] = manifest['description']
        entry['origin'] = 'registry' if origin is not None else 'local'
        # Lets the UI block an incompatible update before touching the working version.
        if 'pluginApi' in manifest:
            entry['pluginApi'] = manifest['pluginApi']
        if isinstance(origin, dict) and origin.get('sha256'):
            entry['sha256'] = origin['sha256']
        entries.append(entry)

    index_path = os.path.join(EXTENSIONS_DIR, 'index.json')
    write_text_atomic(index_path, json.dumps(entries, indent=2, ensure_ascii=False))
    print(f'Generated {index_path} with {len(entries)} plugins')
    return entries


class ExtensionsLock:
    """One writer at a time: the CLI and the service share extensions/."""

    def __enter__(self):
        os.makedirs(EXTENSIONS_DIR, exist_ok=True)
        self.file = open(os.path.join(EXTENSIONS_DIR, LOCK_FILE), 'w')
        if fcntl:
            fcntl.flock(self.file, fcntl.LOCK_EX)
        recover_interrupted()
        return self

    def __exit__(self, *exc):
        self.file.close()


def recover_interrupted():
    """A killed install leaves .staging-*/.old-*: bring the previous version back."""
    with os.scandir(EXTENSIONS_DIR) as it:
        leftovers = [d.name for d in it if d.is_dir(follow_symlinks=False)]
    for name in leftovers:
        path = os.path.join(EXTENSIONS_DIR, name)
        if name.startswith('.old-'):
            target = os.path.join(EXTENSIONS_DIR, name[len('.old-'):])
            if os.path.exists(target):
                shutil.rmtree(path, ignore_errors=True)
            else:
                os.rename(path, target)
        elif name.startswith('.staging-'):
            shutil.rmtree(path, ignore_errors=True)


# ------------------------------------------------------------------
# Archive handling
# ------------------------------------------------------------------

def gunzip_limited(data, out):
    """gzip → file, at most MAX_UNPACKED_BYTES: tarfile alone would read a bomb into memory."""
    decoder = zlib.decompressobj(wbits=31)
    total = 0
    try:
        chunk = decoder.decompress(data, 1024 * 1024)
        while chunk:
            total += len(chunk)
            if total > MAX_UNPACKED_BYTES:
                raise ExtError(f'Archive unpacks to more than {MAX_UNPACKED_BYTES} bytes')
            out.write(chunk)
            chunk = decoder.decompress(decoder.unconsumed_tail, 1024 * 1024)
    except zlib.error as e:
        raise ExtError(f'Archive is not a valid gzip file: {e}') from e
    if not decoder.eof:
        raise ExtError('Archive is truncated')
    out.seek(0)


def safe_member_path(name):
    """Normalized relative path; rejects absolute paths, `..` and odd characters."""
    if '\\' in name or CONTROL_RE.search(name):
        raise ExtError(f'Archive contains unsafe path: {clean(name)}')
    if posixpath.isabs(name) or '..' in name.split('/'):
        raise ExtError(f'Archive contains unsafe path: {clean(name)}')
    return posixpath.normpath(name)


def extract_archive(data, dest):
    """Unpacks into dest. Modes and owners of the archive are ignored, links are rejected."""
    with tempfile.TemporaryFile(dir=EXTENSIONS_DIR) as plain:
        gunzip_limited(data, plain)
        try:
            with tarfile.open(fileobj=plain, mode='r:') as tar:
                members = tar.getmembers()
                if len(members) > MAX_ARCHIVE_ENTRIES:
                    raise ExtError(f'Archive has more than {MAX_ARCHIVE_ENTRIES} entries')
                for m in members:
                    if not (m.isdir() or m.isreg()) or m.issparse():
                        raise ExtError(f'Archive contains unsupported entry: {clean(m.name)}')
                    safe_member_path(m.name)

                for m in members:
                    target = os.path.join(dest, *safe_member_path(m.name).split('/'))
                    if m.isdir():
                        os.makedirs(target, mode=0o755, exist_ok=True)
                        continue
                    os.makedirs(os.path.dirname(target), mode=0o755, exist_ok=True)
                    source = tar.extractfile(m)
                    with open(target, 'wb') as out:
                        shutil.copyfileobj(source, out)
                    os.chmod(target, 0o644)
        except (tarfile.TarError, EOFError) as e:
            raise ExtError(f'Archive is not a valid tar file: {e}') from e

    # makedirs obeys the umask, and nginx has to read these folders under any umask.
    for root, dirs, _ in os.walk(dest):
        for name in dirs:
            os.chmod(os.path.join(root, name), 0o755)


# ------------------------------------------------------------------
# Commands
# ------------------------------------------------------------------

def parse_plugin_api(value):
    """(major, minor) or None. Missing and the integer 1 are LEGACY_PLUGIN_API."""
    if value is None or (value == 1 and not isinstance(value, bool)):
        value = LEGACY_PLUGIN_API
    if not isinstance(value, str):
        return None
    m = PLUGIN_API_RE.fullmatch(value)
    return (int(m.group(1)), int(m.group(2))) if m else None


def plugin_api_problem(value, host=HOST_PLUGIN_API):
    """None when the plugin fits this host, else 'invalid' | 'newer' | 'major'."""
    need, have = parse_plugin_api(value), parse_plugin_api(host)
    if need is None or have is None:
        return 'invalid'
    # Keep the migration window through 1.2 for additive manifest fields.
    if have[0] == 1 and have[1] <= 2 and need[0] == 0:
        if need[1] < 7:
            return 'major'
        return 'newer' if need[1] > 14 else None
    if need[0] != have[0]:
        return 'major'
    return 'newer' if need[1] > have[1] else None


def format_plugin_api(value):
    v = parse_plugin_api(value)
    return f'{v[0]}.{v[1]}' if v else str(value)


def archive_url(entry, registry_url):
    url = urllib.parse.urljoin(registry_url, entry['url'])
    scheme = urllib.parse.urlsplit(url).scheme.lower()
    # An https registry must not point at files of this machine.
    if scheme == 'file' and urllib.parse.urlsplit(registry_url).scheme.lower() != 'file':
        raise ExtError(f'Refusing local archive from a remote registry: {url}')
    return url


def install(entry, registry_url, force=False):
    """Must run under ExtensionsLock. True when extensions/ changed."""
    # An entry from load_registries() knows its own registry; the argument is for a single one.
    registry_url = entry.get('_registry') or registry_url
    if is_core(entry['id']):
        # @core/* ships with Tessera: no registry may install or replace it.
        raise ExtError(f'{clean(entry["id"])} is part of Tessera and cannot come from a registry')
    plugin_api = entry.get('pluginApi')
    problem = plugin_api_problem(plugin_api)
    if problem == 'invalid':
        raise ExtError(f'Invalid pluginApi of {clean(entry["id"])}: {clean(plugin_api)}')
    if problem and not force:
        hint = 'Update Tessera first.' if problem == 'newer' else 'It is not compatible with this Tessera.'
        raise ExtError(
            f'{clean(entry["id"])}@{clean(entry["version"])} needs plugin API {format_plugin_api(plugin_api)}, '
            f'host provides {HOST_PLUGIN_API}. {hint}'
        )
    problems = core_problems(entry, load_core_versions())
    if problems and not force:
        raise ExtError(' '.join(problems))

    current = scan_installed().get(entry['id'])
    target = os.path.join(EXTENSIONS_DIR, entry['dir'])

    if current and current['dir'] != entry['dir']:
        raise ExtError(f'{clean(entry["id"])} is already installed in extensions/{current["dir"]}; remove it first.', 409)
    if not current and os.path.exists(target):
        raise ExtError(f'extensions/{entry["dir"]} already exists and is not {clean(entry["id"])}.', 409)
    if current and not current['origin'] and not force:
        raise ExtError(f'{clean(entry["id"])} in extensions/{entry["dir"]} was installed manually; use --force to replace it.', 409)
    if current and current['origin'] and entry.get('_source') and not force:
        # Another registry must not take over a plugin silently (same id, other code).
        owner = installed_source(current, configured_sources())
        if owner != entry['_source']:
            came_from = f'registry "{clean(owner)}"' if owner else 'a registry that is not configured any more'
            raise ExtError(
                f'{clean(entry["id"])} was installed from {came_from}; remove it first to install it '
                f'from "{clean(entry["_source"])}".', 409)
    if current and current['version'] == entry['version'] and not force:
        print(f'{clean(entry["id"])}@{clean(entry["version"])} is up to date')
        return False

    url = archive_url(entry, registry_url)
    print(f'Downloading {clean(entry["id"])}@{clean(entry["version"])} from {clean(url)}')
    data = fetch_bytes(url)

    actual = hashlib.sha256(data).hexdigest()
    if actual != entry['sha256'].lower():
        raise ExtError(f'sha256 mismatch for {clean(entry["id"])}: expected {entry["sha256"]}, got {actual}')

    os.makedirs(EXTENSIONS_DIR, exist_ok=True)
    # staging inside extensions/: rename into target is atomic (same filesystem)
    staging = tempfile.mkdtemp(prefix=f'.staging-{entry["dir"]}-', dir=EXTENSIONS_DIR)
    # mkdtemp makes it 0700, and nginx has to read the renamed folder.
    os.chmod(staging, 0o755)
    backup = os.path.join(EXTENSIONS_DIR, f'.old-{entry["dir"]}')

    try:
        extract_archive(data, staging)

        manifest = read_json_safe(os.path.join(staging, 'manifest.json'))
        if not isinstance(manifest, dict):
            raise ExtError('Archive has no valid manifest.json at its root')
        if manifest.get('id') != entry['id'] or manifest.get('version') != entry['version']:
            raise ExtError(
                f'Archive manifest {clean(manifest.get("id"))}@{clean(manifest.get("version"))} '
                f'does not match registry {clean(entry["id"])}@{clean(entry["version"])}'
            )
        if entry.get('_versioned') and (
                parse_plugin_api(manifest.get('pluginApi')) != parse_plugin_api(entry.get('pluginApi')) or
                manifest_dependencies(manifest) != entry_dependencies(entry)):
            raise ExtError(f'Archive requirements of {clean(entry["id"])}@{clean(entry["version"])} '
                           'do not match registry.json')

        write_text_atomic(
            os.path.join(staging, ORIGIN_FILE),
            json.dumps({
                'registry': registry_url,
                'id': entry['id'],
                'version': entry['version'],
                'sha256': actual,
                'installedAt': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.000Z'),
            }, indent=2),
        )

        shutil.rmtree(backup, ignore_errors=True)
        if os.path.exists(target):
            os.rename(target, backup)
        os.rename(staging, target)
        shutil.rmtree(backup, ignore_errors=True)
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)
        if not os.path.exists(target) and os.path.exists(backup):
            os.rename(backup, target)
        raise

    print(f'Installed {clean(entry["id"])}@{clean(entry["version"])} → extensions/{entry["dir"]}')
    return True


def collect_status(plugins, installed, sources=None):
    """
    One row per known plugin: registry entries first, then installed plugins
    the registry does not know (put there by hand, or dropped from the registry).
    state: 'available' | 'installed' | 'update' | 'local' | 'conflict'
    'conflict': the same id is installed from another registry, so this entry is not
    offered (`sources` = configured_sources(); without it every entry is the owner's).
    """
    rows, groups = [], {}
    known = set()
    for p in plugins:
        groups.setdefault((p.get('_source'), p['id']), []).append(p)
    for (source, pid), releases in groups.items():
        latest = max(releases, key=lambda p: parse_version(p['version']))
        p = latest
        cur = installed.get(p['id'])
        conflict = bool(
            cur and cur['origin'] and sources is not None and p.get('_source') is not None
            and installed_source(cur, sources) != p['_source']
        )
        if not conflict:
            known.add(p['id'])
        selected, planned, missing = None, [], []
        if not conflict:
            try:
                selected, chosen, order, missing = resolve_plan(
                    pid, plugins, installed, source, sources)
                planned = [{
                    'id': dep, 'name': chosen[dep].get('name') or dep,
                    'version': chosen[dep]['version'],
                    'installedVersion': installed.get(dep, {}).get('version'),
                } for dep in order if dep != pid]
            except ExtError:
                pass
        target = selected or (p if not cur else None)
        if conflict:
            state = 'conflict'
        elif not cur:
            state = 'available' if selected else 'incompatible'
        elif not selected or parse_version(cur['version']) is None or \
                parse_version(selected['version']) <= parse_version(cur['version']):
            state = 'installed'
        else:
            state = 'update'
        rows.append({
            'id': p['id'],
            'name': clean(p.get('name') or p['id']),
            'version': clean(target['version'] if target else cur['version']),
            'latest_version': clean(latest['version']),
            'compatible_version': clean(selected['version']) if selected else None,
            'installed_version': clean(cur['version']) if cur else None,
            'state': state,
            'description': clean(p.get('description') or ''),
            'entry': selected or p,
            'dir': cur['dir'] if cur else p['dir'],
            # The installed copy belongs to the row of its own registry, not to a conflicting one.
            'managed': bool(cur and cur['origin']) and not conflict,
            'source': p.get('_source'),
            'requires': entry_requires(selected or p),
            'dependencies': entry_dependencies(selected or p),
            'planned_dependencies': planned,
            'missing_dependencies': missing,
        })
    for pid, cur in installed.items():
        if pid in known:
            continue
        rows.append({
            'id': pid,
            'name': clean(pid),
            'version': clean(cur['version']),
            'installed_version': clean(cur['version']),
            'state': 'local',
            'description': 'not in registry any more' if cur['origin'] else 'installed by hand',
            'entry': None,
            'dir': cur['dir'],
            'managed': bool(cur['origin']),
            'source': None,
            'requires': list(cur['requires']),
            'dependencies': dict(cur['dependencies']),
            'latest_version': None,
            'compatible_version': None,
            'planned_dependencies': [],
            'missing_dependencies': [],
        })
    return rows


def state_label(row):
    if row['state'] == 'incompatible':
        return 'no compatible version'
    if row['state'] == 'installed':
        return 'installed'
    if row['state'] == 'update':
        return f'update {row["installed_version"]} → {row["version"]}'
    if row['state'] == 'conflict':
        return 'installed from another registry'
    if row['state'] == 'local':
        return 'local'
    return ''


def resolve_id(query, plugins, installed):
    """
    Accepts the full id ("tessera/spoolman"), the folder name ("spoolman") or
    the last id segment, case-insensitive. Ambiguity is an error, not a guess.
    """
    if not query:
        return None
    known = {}  # id → dir
    for p in plugins:
        known[p['id']] = p['dir']
    for pid, cur in installed.items():
        known.setdefault(pid, cur['dir'])
    if query in known:
        return query

    q = query.lower()
    matches = [
        pid for pid, d in known.items()
        if pid.lower() == q or d.lower() == q or pid.split('/')[-1].lower() == q
    ]
    if len(matches) == 1:
        return matches[0]
    if matches:
        raise ExtError(f'"{clean(query)}" is ambiguous: {", ".join(clean(m) for m in matches)}')
    raise ExtError(f'"{clean(query)}" not found. Known: {", ".join(clean(k) for k in known) or "none"}')


def cmd_list():
    registry = load_registries()
    several = len(registry['sources']) > 1
    for row in collect_status(registry['plugins'], scan_installed(), registry['sources']):
        state = state_label(row)
        origin = f'  <{clean(row["source"])}>' if several and row['source'] else ''
        print(f'{clean(row["id"])}@{row["version"]}  {row["name"]}{origin}{f"  [{state}]" if state else ""}')
        if row['description']:
            print(f'    {row["description"]}')


def install_with_dependencies(pid, registry, force=False, source=None):
    """
    Must run under ExtensionsLock. (changed, ids of dependencies installed now).
    `source`: registry name, needed when several registries offer `pid`.
    """
    installed = scan_installed()
    entry, chosen, to_install, missing = resolve_plan(
        pid, registry['plugins'], installed, source, registry.get('sources'), force)
    current = installed.get(pid)
    if current and not force and parse_version(current['version']) and \
            parse_version(entry['version']) < parse_version(current['version']):
        print(f'{clean(pid)}@{clean(current["version"])} is newer than this registry offers')
        return False, []
    for dep in missing:
        print(
            f'{clean(pid)} depends on {clean(dep)}, which is not in the registry: '
            f'its extensions will wait until {clean(dep)} is installed.',
            file=sys.stderr,
        )

    changed = False
    done = []
    installed = scan_installed()
    for dep in to_install:
        if dep == pid:
            continue
        dep_entry = chosen[dep]
        verb = 'Updating' if dep in installed else 'Installing'
        print(f'{verb} dependency {clean(dep)} of {clean(pid)}')
        if install(dep_entry, registry['url'], force):
            changed = True
            done.append(dep)
    changed = install(entry, registry['url'], force) or changed
    return changed, done


def check_source_name(source, registry):
    """--source must name a configured registry: a typo is an error, not "no such plugin"."""
    if source is not None and not any(s['name'] == source for s in registry['sources']):
        known = ', '.join(s['name'] for s in registry['sources'])
        raise ExtError(f'No registry named "{clean(source)}". Known: {known}')


def cmd_install(query, force=False, source=None):
    if not query:
        raise ExtError('Usage: install <id> [--source <name>] [--force]')
    registry = load_registries()
    check_source_name(source, registry)
    with ExtensionsLock():
        pid = resolve_id(query, registry['plugins'], scan_installed())
        changed, _deps = install_with_dependencies(pid, registry, force, source)
        if changed:
            scan_extensions()
            print(UI_HINT)


def cmd_update(query, update_all=False, force=False, quiet=False, source=None):
    registry = load_registries()
    check_source_name(source, registry)
    changed = False
    with ExtensionsLock():
        installed = scan_installed()
        if update_all or not query:
            ids = [pid for pid, cur in installed.items() if cur['origin']]
        else:
            ids = [resolve_id(query, registry['plugins'], installed)]

        for pid in ids:
            # An installed plugin is updated from the registry it came from, never from another.
            if not any(p['id'] == pid for p in registry['plugins']):
                print(f'{clean(pid)} not found in its registry, skipped', file=sys.stderr)
                continue
            if pid not in installed:
                print(f'{clean(pid)} is not installed, skipped (use install)', file=sys.stderr)
                continue
            try:
                entry, chosen, order, missing = resolve_plan(
                    pid, registry['plugins'], scan_installed(), source, registry['sources'], force)
            except ExtError as e:
                print(f'{clean(pid)}: {e}; skipped', file=sys.stderr)
                continue
            current_version = parse_version(installed[pid]['version'])
            if not force and current_version and parse_version(entry['version']) <= current_version:
                continue
            for dep in missing:
                print(f'{clean(pid)} depends on missing {clean(dep)}; its extensions will wait.', file=sys.stderr)
            for dep in order:
                changed = install(chosen[dep], registry['url'], force) or changed
        if changed:
            scan_extensions()
    if changed and not quiet:
        print(UI_HINT)
    return changed


def remove_installed(pid, force=False):
    """Must run under ExtensionsLock."""
    installed = scan_installed()
    cur = installed.get(pid)
    if not cur:
        raise ExtError(f'{clean(pid)} is not installed')
    needed_by = dependents(pid, installed)
    if needed_by and not force:
        raise ExtError(
            f'{clean(pid)} is required by {", ".join(clean(d) for d in needed_by)}; '
            f'remove them first or use --force (their extensions will wait for it).',
            409,
        )
    shutil.rmtree(os.path.join(EXTENSIONS_DIR, cur['dir']))
    print(f'Removed {clean(pid)} (extensions/{cur["dir"]})')
    scan_extensions()


def cmd_remove(query, force=False):
    if not query:
        raise ExtError('Usage: remove <id> [--force]')
    # Removal must work offline: fall back to installed plugins only.
    try:
        plugins = load_registries()['plugins']
    except ExtError:
        plugins = []
    with ExtensionsLock():
        remove_installed(resolve_id(query, plugins, scan_installed()), force)


def cmd_branch(name):
    source = registry_source()
    if not name:
        if source['custom']:
            print(f'registry: {source["url"]} (TESSERA_REGISTRY_URL; branch {source["branch"]} is ignored)')
        else:
            print(f'branch:   {source["branch"]}\nregistry: {source["url"]}')
        branches = remote_branches()
        if branches:
            print(f'available: {", ".join(branches)}')
        return
    set_branch(name, remote_branches())
    print(f'branch: {name} (saved in {CONF_FILE})')


def cmd_repo(args):
    """repo [list] | add <url> [<name>] | remove <name>"""
    action = args[0] if args else 'list'
    if action == 'list':
        for src in configured_sources():
            note = ' (built-in)' if src['official'] else ''
            print(f'{src["name"]}{note}  {clean(src["url"])}')
    elif action == 'add' and len(args) in (2, 3):
        with ExtensionsLock():
            added = add_source(args[1], args[2] if len(args) == 3 else None)
        print(f'Added registry "{added["name"]}" ({added["plugins"]} plugins). '
              'Its plugins run inside the UI with full access to your printer: install only what you trust.')
    elif action == 'remove' and len(args) == 2:
        with ExtensionsLock():
            orphaned = remove_source(args[1])
        print(f'Removed registry "{clean(args[1])}"')
        if orphaned:
            print(f'These plugins stay installed but will not be updated any more: {", ".join(map(clean, orphaned))}')
    else:
        raise ExtError('Usage: repo [list | add <url> [<name>] | remove <name>]')


# ------------------------------------------------------------------
# External services: a server-side proxy for plugins (api.services)
# ------------------------------------------------------------------
#
# Why a proxy: services such as Obico send no CORS headers, so the browser cannot call
# them from the Tessera page, and a page served over HTTPS may not call a plain-http
# service at all. Requests go to /tessera-api/v1/services/<plugin>/<name>/proxy/<path>
# instead: same origin for the browser, the service forwards them.
#
# Trust: what a service is (auth header, allowed paths) comes from the manifest of the
# INSTALLED plugin, never from a request; a request only sets the address and the secret.
# The secret is kept here, outside extensions/ (nginx serves that folder), and is never
# returned: the browser only learns whether one is set. Every request is authorized by
# Moonraker like the rest of this API, so whoever may install plugins may use the proxy.
# Plugin ids namespace the services against mistakes, not against other plugins: all
# plugins run in the same page.

SERVICES_DIR = os.path.abspath(
    os.environ.get('TESSERA_SERVICES_DIR') or os.path.join(os.path.dirname(CONF_FILE), 'services')
)
SERVICES_FILE = 'services.json'
SERVICE_NAME_RE = re.compile(r'[a-z0-9][a-z0-9-]{0,31}')
# An HTTP header name (RFC 9110 token), short.
HEADER_NAME_RE = re.compile(r"[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}")
# Headers the proxy sets itself or must never be steered by a manifest.
RESERVED_HEADERS = {
    'host', 'content-length', 'content-type', 'transfer-encoding', 'connection', 'cookie',
    'accept', 'accept-encoding', 'user-agent', 'te', 'upgrade', 'proxy-authorization',
}
# Printable ASCII only: a header value, so no CR/LF that could split the request.
SECRET_RE = re.compile(r'[\x20-\x7e]{0,4096}')
AUTH_PREFIX_RE = re.compile(r'[\x20-\x7e]{0,32}')
ALLOW_PATH_RE = re.compile(r'[A-Za-z0-9._~!$&\'()*+,;=:@/-]{1,100}')
MAX_ALLOW_PATHS = 20
MAX_SERVICE_URL = 300
MAX_PROXY_BODY = 1024 * 1024
# PUT of a service: an address and a secret of at most 4096 characters, as JSON.
MAX_SERVICE_BODY = 8192
MAX_PROXY_RESPONSE = 16 * 1024 * 1024
PROXY_METHODS = ('GET', 'POST', 'PUT', 'PATCH', 'DELETE')
# Request headers of the browser that reach the service. Authorization, X-Api-Key and
# cookies are for Moonraker and Tessera: they never leave the printer.
PROXY_REQUEST_HEADERS = ('Accept', 'Accept-Language', 'Content-Type')
# Marks answers that come from the service, so the client can tell them from the proxy's
# own refusals (which are JSON {"error": ...} like the rest of this API).
UPSTREAM_MARK = 'X-Tessera-Service'
# Required on every services request: a plain cross-site form or <img> cannot send it,
# so another site in the browser cannot use the proxy of a trusted LAN client.
PLUGIN_HEADER = 'X-Tessera-Plugin'


def manifest_services(manifest):
    """manifest.services → {name: declaration}; invalid entries are left out, not guessed."""
    result = {}
    items = manifest.get('services') if isinstance(manifest, dict) else None
    if not isinstance(items, list):
        return result
    for item in items:
        if not isinstance(item, dict):
            continue
        name, header = item.get('name'), item.get('authHeader')
        prefix, paths = item.get('authPrefix', ''), item.get('allowPaths')
        if not isinstance(name, str) or not SERVICE_NAME_RE.fullmatch(name) or name in result:
            continue
        if header is not None and (not isinstance(header, str) or not HEADER_NAME_RE.fullmatch(header)
                                   or header.lower() in RESERVED_HEADERS):
            continue
        if not isinstance(prefix, str) or not AUTH_PREFIX_RE.fullmatch(prefix):
            continue
        if (not isinstance(paths, list) or not 1 <= len(paths) <= MAX_ALLOW_PATHS
                or not all(isinstance(p, str) and ALLOW_PATH_RE.fullmatch(p) and not p.startswith('/')
                           and '..' not in p.split('/') for p in paths)):
            continue
        result[name] = {'name': name, 'authHeader': header, 'authPrefix': prefix, 'allowPaths': list(paths)}
    return result


def service_declaration(pid, name):
    """The declaration of an installed plugin's service; ExtError 404 when there is none."""
    cur = scan_installed().get(pid)
    manifest = read_json_safe(os.path.join(EXTENSIONS_DIR, cur['dir'], 'manifest.json')) if cur else None
    decl = manifest_services(manifest).get(name) if manifest else None
    if not decl:
        raise ExtError(f'{clean(pid)} is not installed or declares no service "{clean(name)}"', 404)
    return decl


def read_services():
    """{plugin id: {service name: {url, secret}}}; a missing or broken file is empty."""
    data = read_json_safe(os.path.join(SERVICES_DIR, SERVICES_FILE))
    return data if isinstance(data, dict) else {}


def write_services(data):
    """Atomic write, readable by the owner only: the file holds secrets."""
    try:
        os.makedirs(SERVICES_DIR, mode=0o700, exist_ok=True)
        path = os.path.join(SERVICES_DIR, SERVICES_FILE)
        tmp = f'{path}.tmp'
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
    except OSError as e:
        # The service of an older install has no writable folder for it (see install.sh).
        raise ExtError(f'Cannot save the service settings in {SERVICES_DIR}: run `tessera update` once on the printer ({e.strerror})', 503) from e


class ServicesLock:
    """One writer of services.json at a time: the CLI and the service share it."""

    def __enter__(self):
        try:
            os.makedirs(SERVICES_DIR, mode=0o700, exist_ok=True)
            self.file = open(os.path.join(SERVICES_DIR, LOCK_FILE), 'w')
        except OSError as e:
            raise ExtError(f'Cannot write {SERVICES_DIR}: run `tessera update` once on the printer ({e.strerror})', 503) from e
        if fcntl:
            fcntl.flock(self.file, fcntl.LOCK_EX)
        return self

    def __exit__(self, *exc):
        self.file.close()


def normalize_service_url(url):
    """http(s)://host[:port][/base], no credentials, query or fragment; no trailing slash."""
    if not isinstance(url, str) or not url or len(url) > MAX_SERVICE_URL or CONTROL_RE.search(url):
        raise ExtError('Invalid service address')
    parts = urllib.parse.urlsplit(url.strip())
    if parts.scheme not in ('http', 'https') or not parts.hostname:
        raise ExtError('The service address must start with http:// or https://')
    if parts.username or parts.password or parts.query or parts.fragment:
        raise ExtError('The service address may not contain a login, a query or a fragment')
    # Private addresses are allowed on purpose: a self-hosted service lives in the LAN.
    return urllib.parse.urlunsplit((parts.scheme, parts.netloc, parts.path.rstrip('/'), '', ''))


def service_view(name, entry):
    """What the browser may know about a configured service: never the secret itself."""
    return {
        'name': name,
        'configured': bool(entry),
        'url': clean(entry['url']) if entry else None,
        'hasSecret': bool(entry and entry.get('secret')),
    }


def get_service(pid, name):
    service_declaration(pid, name)
    return service_view(name, read_services().get(pid, {}).get(name))


def set_service(pid, name, url, secret=None):
    """Saves the address and, unless `secret` is None (keep the current one), the secret."""
    service_declaration(pid, name)
    url = normalize_service_url(url)
    if secret is not None and (not isinstance(secret, str) or not SECRET_RE.fullmatch(secret)):
        raise ExtError('The secret must be printable ASCII, at most 4096 characters')
    with ServicesLock():
        data = read_services()
        services = data.setdefault(pid, {})
        old = services.get(name) or {}
        services[name] = {'url': url, 'secret': old.get('secret', '') if secret is None else secret}
        write_services(data)
        return service_view(name, services[name])


def remove_service(pid, name):
    """Forgets a service. A plugin that is gone already may still be cleaned up."""
    with ServicesLock():
        data = read_services()
        removed = data.get(pid, {}).pop(name, None) is not None
        if pid in data and not data[pid]:
            del data[pid]
        if removed:
            write_services(data)
    return {'name': name, 'changed': removed}


def check_proxy_path(raw_path, decl):
    """
    Validate one decoded path and return the canonical encoded path sent upstream.
    Canonicalization keeps the checked and forwarded paths identical after one decode.
    """
    try:
        decoded = urllib.parse.unquote(raw_path, errors='strict')
    except UnicodeDecodeError as e:
        raise ExtError('Invalid service path', 400) from e
    if (not decoded or decoded.startswith('/') or '\\' in decoded or CONTROL_RE.search(decoded)
            or any(seg in ('.', '..') for seg in decoded.split('/'))
            or re.search(r'%[0-9A-Fa-f]{2}', decoded)):
        raise ExtError('Invalid service path', 400)
    if not any(decoded.startswith(prefix) if prefix.endswith('/')
               else decoded == prefix or decoded.startswith(prefix + '/')
               for prefix in decl['allowPaths']):
        raise ExtError(f'Path not allowed by the plugin manifest: {clean(decoded)}', 403)
    return urllib.parse.quote(decoded, safe='/')


def proxy_request(pid, name, method, raw_path, query, headers, body):
    """Forwards one request to the service. → (status, content type, body bytes)."""
    decl = service_declaration(pid, name)
    safe_path = check_proxy_path(raw_path, decl)
    entry = read_services().get(pid, {}).get(name)
    if not entry:
        raise ExtError(f'The service "{clean(name)}" of {clean(pid)} is not set up', 409)

    url = f'{entry["url"]}/{safe_path}' + (f'?{query}' if query else '')
    request = urllib.request.Request(url, data=body if body else None, method=method)
    request.add_header('User-Agent', 'Tessera')
    for header in PROXY_REQUEST_HEADERS:
        value = headers.get(header)
        if value:
            request.add_header(header, value)
    if decl['authHeader'] and entry.get('secret'):
        request.add_header(decl['authHeader'], decl['authPrefix'] + entry['secret'])

    # No environment proxies and no redirects: a redirect would send the browser (or the
    # secret) somewhere else. Its target is reported instead.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect)
    try:
        res = opener.open(request, timeout=NETWORK_TIMEOUT)
    except urllib.error.HTTPError as e:
        if 300 <= e.code < 400:
            raise ExtError(f'The service redirected to {clean(e.headers.get("Location") or "?")}; '
                           'check the address of the service', 502) from e
        res = e  # 4xx/5xx of the service: forwarded to the plugin as is
    except (urllib.error.URLError, OSError, http.client.HTTPException) as e:
        reason = getattr(e, 'reason', e)
        raise ExtError(f'The service is unreachable: {clean(reason)}', 502) from e

    with res:
        data = res.read(MAX_PROXY_RESPONSE + 1)
        if len(data) > MAX_PROXY_RESPONSE:
            raise ExtError('The service answer is too large', 502)
        return res.status if hasattr(res, 'status') else res.code, res.headers.get('Content-Type'), data


def parse_services_path(path):
    """
    `services/<plugin id, percent-encoded>/<name>[/proxy/<path>]` (after API_PREFIX), query
    already removed → (plugin id, name, proxy path or None). ExtError 404 for anything else.
    """
    parts = path.split('/', 4)
    if len(parts) < 3 or parts[0] != 'services' or (len(parts) > 3 and parts[3] != 'proxy') or len(parts) == 4:
        raise ExtError('Not found', 404)
    pid, name = urllib.parse.unquote(parts[1]), parts[2]
    if not PLUGIN_ID_RE.fullmatch(pid) or not SERVICE_NAME_RE.fullmatch(name):
        raise ExtError('Not found', 404)
    return pid, name, parts[4] if len(parts) == 5 else None


def cmd_service(args, clear_secret=False):
    """service [list] | show <plugin> <name> | set <plugin> <name> <url> | remove <plugin> <name>"""
    action = args[0] if args else 'list'
    installed = scan_installed()
    if action == 'list' and len(args) <= 1:
        data = read_services()
        for pid, cur in sorted(installed.items()):
            manifest = read_json_safe(os.path.join(EXTENSIONS_DIR, cur['dir'], 'manifest.json'))
            for name in manifest_services(manifest):
                entry = data.get(pid, {}).get(name)
                state = f'{clean(entry["url"])}{"" if entry.get("secret") else "  (no secret)"}' if entry else 'not set up'
                print(f'{clean(pid)} {name}  {state}')
        return
    if action in ('show', 'remove', 'set') and len(args) >= 3:
        pid = resolve_id(args[1], [], installed)
        name = args[2]
        if action == 'show' and len(args) == 3:
            view = get_service(pid, name)
            print(f'{clean(pid)} {name}: ' + (f'{view["url"]}, secret {"set" if view["hasSecret"] else "not set"}'
                                               if view['configured'] else 'not set up'))
            return
        if action == 'remove' and len(args) == 3:
            changed = remove_service(pid, name)['changed']
            print(f'Removed {clean(pid)} {name}' if changed else f'{clean(pid)} {name} was not set up')
            return
        if action == 'set' and len(args) == 4:
            secret = '' if clear_secret else read_secret()
            view = set_service(pid, name, args[3], secret)
            print(f'Saved {clean(pid)} {name}: {view["url"]}, secret {"set" if view["hasSecret"] else "not set"}')
            return
    raise ExtError('Usage: service [list] | show <plugin> <name> | set <plugin> <name> <url> [--clear-secret] | remove <plugin> <name>')


def read_secret():
    """The secret from a hidden prompt (or the first stdin line); empty keeps the current one."""
    if sys.stdin.isatty():
        import getpass  # pylint: disable=import-outside-toplevel
        value = getpass.getpass('Secret (token, API key; Enter keeps the current one): ')
    else:
        value = sys.stdin.readline().rstrip('\r\n')
    return value or None


# ------------------------------------------------------------------
# Service: HTTP API for the UI
# ------------------------------------------------------------------

API_PREFIX = '/tessera-api/v1/'
MAX_REQUEST_BODY = 4096
MAX_DRAINED_BODY = 64 * 1024
IDLE_EXIT_SECONDS = 300
PLUGIN_ID_RE = re.compile(r'[^\x00-\x1f\x7f]{1,200}')
MOONRAKER_RE = re.compile(r'[A-Za-z0-9.\-:\[\]]{1,255}')
# nginx sets them: the socket is reachable by nginx only, see tessera-ext.socket.
FORWARDED_AUTH_HEADERS = ('Authorization', 'X-Api-Key', 'X-Real-IP', 'X-Forwarded-For')


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def check_moonraker_auth(headers):
    """Asks Moonraker if this client may act: JWT, API key and trusted_clients are all its job."""
    if not headers.get('X-Real-IP'):
        # Without it Moonraker would see the service itself, a local (often trusted) client.
        raise ExtError('Missing X-Real-IP: requests must come through nginx', 403)

    moonraker = os.environ.get('TESSERA_MOONRAKER') or '127.0.0.1:7125'
    if not MOONRAKER_RE.fullmatch(moonraker):
        raise ExtError('Invalid TESSERA_MOONRAKER', 500)

    request = urllib.request.Request(f'http://{moonraker}/access/user')
    for name in FORWARDED_AUTH_HEADERS:
        value = headers.get(name)
        if value:
            request.add_header(name, value)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect)
    try:
        with opener.open(request, timeout=10) as res:
            authorized = res.status == 200
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            raise ExtError('Unauthorized: log in to this printer', 401) from e
        raise ExtError(f'Moonraker answered HTTP {e.code}', 503) from e
    except (urllib.error.URLError, OSError, http.client.HTTPException) as e:
        raise ExtError(f'Moonraker is unreachable: {e}', 503) from e
    if not authorized:
        raise ExtError('Unauthorized: log in to this printer', 401)


def check_same_origin(headers):
    origin = headers.get('Origin')
    if origin and urllib.parse.urlsplit(origin).netloc.lower() != (headers.get('Host') or '').lower():
        raise ExtError('Cross-origin request refused', 403)


def plugin_view(row):
    """A row of collect_status() for the UI."""
    return {
        'id': clean(row['id']),
        'name': row['name'],
        'version': row['version'],
        'latestVersion': row.get('latest_version'),
        'compatibleVersion': row.get('compatible_version'),
        'plannedDependencies': row.get('planned_dependencies', []),
        'missingDependencies': row.get('missing_dependencies', []),
        'installedVersion': row['installed_version'],
        'state': row['state'],
        'description': row['description'],
        # A folder put there by hand is not the UI's to replace or delete.
        'managed': row['managed'],
        'manifestUrl': f'/extensions/{row["dir"]}/manifest.json',
        'requires': [clean(r) for r in row['requires']],
        # id → minimal version (None: any), core plugins included: the UI explains what is outdated.
        'dependencies': {clean(k): clean(v) if v else None for k, v in row['dependencies'].items()},
        # "MAJOR.MINOR" of the registry entry: the UI disables Install for an incompatible one.
        'pluginApi': clean(format_plugin_api(row['entry'].get('pluginApi'))) if row['entry'] else None,
        # Name of the registry this entry comes from (None: installed by hand / not listed anywhere).
        'source': clean(row['source']) if row.get('source') else None,
    }


def source_view(info):
    """A registry for the UI: name, address, whether it is the built-in one and why it failed."""
    return {
        'name': clean(info['name']),
        'url': clean(info['url']),
        'official': info['official'],
        'plugins': info['count'],
        'error': clean(info['error']) if info['error'] else None,
    }


def api_status():
    installed = scan_installed()
    registry = load_registries(strict=False)
    rows = collect_status(registry['plugins'], installed, registry['sources'])
    return {
        'pluginApi': HOST_PLUGIN_API,
        # The built-in registry's error: what older UIs show. Every registry's own state is in `sources`.
        'registryError': registry['sources'][0]['error'],
        'sources': [source_view(s) for s in registry['sources']],
        'plugins': [plugin_view(r) for r in rows],
    }


def api_result(pid, changed):
    cur = scan_installed().get(pid)
    return {
        'id': clean(pid),
        'changed': changed,
        'version': clean(cur['version']) if cur else None,
        'manifestUrl': f'/extensions/{cur["dir"]}/manifest.json' if cur else None,
    }


def request_registry(source):
    """The registries for a request; `source` (a saved name, never an address) must exist."""
    registry = load_registries(strict=False)
    if source is not None and not any(s['name'] == source for s in registry['sources']):
        raise ExtError(f'No registry named "{clean(source)}"')
    return registry


def api_install(body):
    pid, source = body['id'], body.get('source')
    registry = request_registry(source)
    if not any(p['id'] == pid and source in (None, p['_source']) for p in registry['plugins']):
        raise ExtError(f'{clean(pid)} is not in the registry')
    with ExtensionsLock():
        changed, deps = install_with_dependencies(pid, registry, source=source)
        if changed:
            scan_extensions()
        result = api_result(pid, changed)
        result['dependencies'] = [api_result(d, True) for d in deps]
        return result


def api_update(body):
    pid, source = body['id'], body.get('source')
    registry = request_registry(source)
    with ExtensionsLock():
        installed = scan_installed()
        if pid not in installed:
            raise ExtError(f'{clean(pid)} is not installed', 409)
        entry, chosen, order, missing = resolve_plan(
            pid, registry['plugins'], installed, source, registry['sources'])
        current_version = parse_version(installed[pid]['version'])
        if current_version and parse_version(entry['version']) <= current_version:
            return dict(api_result(pid, False), dependencies=[])
        changed, deps = False, []
        for dep in missing:
            print(f'{clean(pid)} depends on missing {clean(dep)}; its extensions will wait.', file=sys.stderr)
        for dep in order:
            if install(chosen[dep], registry['url']):
                changed = True
                if dep != pid:
                    deps.append(dep)
        if changed:
            scan_extensions()
        return dict(api_result(pid, changed), dependencies=[api_result(dep, True) for dep in deps])


def api_repo_add(body):
    with ExtensionsLock():
        added = add_source(body['url'], body.get('name'))
    return {'changed': True, 'name': added['name'], 'url': clean(added['url']), 'plugins': added['plugins']}


def api_repo_remove(body):
    with ExtensionsLock():
        orphaned = remove_source(body['name'])
    return {'changed': True, 'name': clean(body['name']), 'orphaned': [clean(p) for p in orphaned]}


def api_remove(body):
    pid = body['id']
    with ExtensionsLock():
        cur = scan_installed().get(pid)
        if not cur:
            raise ExtError(f'{clean(pid)} is not installed', 409)
        if not cur['origin']:
            raise ExtError(f'{clean(pid)} in extensions/{cur["dir"]} was installed manually; remove it with tessera-ext.', 409)
        remove_installed(pid)
        return {'id': clean(pid), 'changed': True}


API_ACTIONS = {
    'install': api_install,
    'update': api_update,
    'remove': api_remove,
    'repo-add': api_repo_add,
    'repo-remove': api_repo_remove,
}
# Allowed body fields per action (required, optional): nothing else is accepted, so no force
# and no archive addresses. An address is taken from a request only by repo-add; installs name
# a registry by its saved name.
API_BODY_FIELDS = {
    'install': ({'id'}, {'source'}),
    'update': ({'id'}, {'source'}),
    'remove': ({'id'}, set()),
    'repo-add': ({'url'}, {'name'}),
    'repo-remove': ({'name'}, set()),
}


class ApiHandler(http.server.BaseHTTPRequestHandler):
    # One thread: a client that stops sending must not hold up the others.
    timeout = 30

    def log_message(self, format, *args):  # pylint: disable=redefined-builtin
        # The default implementation reads the client address, a unix socket has none.
        # A request that timed out before its first line has no command or path yet.
        print(f'{getattr(self, "command", None) or "-"} {getattr(self, "path", "-")}: {format % args}', file=sys.stderr)

    def send_json(self, status, body):
        payload = json.dumps(body, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(payload)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(payload)

    def respond(self, handler):
        try:
            self.send_json(200, handler())
        except ExtError as e:
            self.send_json(e.status, {'error': str(e)})
        except Exception as e:  # pylint: disable=broad-except
            print(f'[tessera-ext] {e!r}', file=sys.stderr)
            self.send_json(500, {'error': 'Internal error, see: journalctl -u tessera-ext'})

    def read_body(self):
        """
        Comes before any refusal: closing a socket with unread data breaks the
        connection, and nginx would answer 502 instead of that refusal.
        """
        try:
            length = int(self.headers.get('Content-Length') or '')
        except ValueError as e:
            raise ExtError('Content-Length required', 411) from e
        if length < 0:
            raise ExtError('Invalid Content-Length')
        # nginx limits the body to client_max_body_size, far below this.
        data = self.rfile.read(min(length, MAX_DRAINED_BODY))
        if length > MAX_REQUEST_BODY:
            raise ExtError('Request body too large', 413)
        return data

    def parse_body(self, data, action):
        if (self.headers.get('Content-Type') or '').split(';')[0].strip().lower() != 'application/json':
            # A form on another site cannot send this type without a CORS preflight.
            raise ExtError('Content-Type must be application/json', 415)
        try:
            body = json.loads(data.decode('utf-8'))
        except ValueError as e:
            raise ExtError('Request body must be JSON') from e
        required, optional = API_BODY_FIELDS[action]
        # Only the fields of this action, all strings: no paths, force or archive URLs.
        if (not isinstance(body, dict) or not required <= set(body) <= required | optional
                or not all(isinstance(v, str) for v in body.values())):
            fields = ', '.join(f'"{k}"' for k in sorted(required))
            more = f' and optionally {", ".join(sorted(optional))}' if optional else ''
            raise ExtError(f'Request body must be a JSON object with {fields}{more}')
        if 'id' in body and not PLUGIN_ID_RE.fullmatch(body['id']):
            raise ExtError('Invalid plugin id')
        for key in ('source', 'name'):
            if key in body and not valid_source_name(body[key]) and not (key == 'source' and body[key] == OFFICIAL_SOURCE):
                raise ExtError('Invalid registry name')
        return body

    def is_services(self):
        return self.path.startswith(f'{API_PREFIX}services/')

    def read_proxy_body(self):
        """Like read_body, but the proxy forwards bodies up to MAX_PROXY_BODY and GET has none."""
        try:
            length = int(self.headers.get('Content-Length') or '0')
        except ValueError as e:
            raise ExtError('Invalid Content-Length') from e
        if length < 0:
            raise ExtError('Invalid Content-Length')
        if length > MAX_PROXY_BODY:
            self.rfile.read(min(length, MAX_DRAINED_BODY))
            raise ExtError('Request body too large', 413)
        return self.rfile.read(length) if length else b''

    def handle_services(self, method):
        """
        /tessera-api/v1/services/<plugin>/<name>: GET the view, PUT {url, secret?}, DELETE.
        /tessera-api/v1/services/<plugin>/<name>/proxy/<path>: forwarded to the service.
        """
        try:
            data = self.read_proxy_body()
            path, _, query = self.path[len(API_PREFIX):].partition('?')
            pid, name, proxy_path = parse_services_path(path)
            check_same_origin(self.headers)
            if self.headers.get(PLUGIN_HEADER) != pid:
                raise ExtError(f'{PLUGIN_HEADER} must name the plugin of the service', 403)
            if proxy_path is None:
                if query or method not in ('GET', 'PUT', 'DELETE'):
                    raise ExtError('Not found', 404)
                body = self.parse_service_body(data) if method == 'PUT' else None
                check_moonraker_auth(self.headers)
                if method == 'GET':
                    result = get_service(pid, name)
                elif method == 'PUT':
                    result = set_service(pid, name, body['url'], body.get('secret'))
                else:
                    result = remove_service(pid, name)
                self.send_json(200, result)
                return
            if method not in PROXY_METHODS:
                raise ExtError('Method not allowed', 405)
            check_moonraker_auth(self.headers)
            status, content_type, payload = proxy_request(pid, name, method, proxy_path, query, self.headers, data)
        except ExtError as e:
            self.send_json(e.status, {'error': str(e)})
            return
        except Exception as e:  # pylint: disable=broad-except
            print(f'[tessera-ext] {e!r}', file=sys.stderr)
            self.send_json(500, {'error': 'Internal error, see: journalctl -u tessera-ext'})
            return

        self.send_response(status)
        self.send_header('Content-Type', content_type or 'application/octet-stream')
        self.send_header('Content-Length', str(len(payload)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header(UPSTREAM_MARK, 'upstream')
        # The answer is served from the Tessera origin: it must never run as a page there.
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Security-Policy', "default-src 'none'; sandbox")
        self.end_headers()
        self.wfile.write(payload)

    def parse_service_body(self, data):
        """PUT body: {"url": str, "secret"?: str}; nothing else."""
        if (self.headers.get('Content-Type') or '').split(';')[0].strip().lower() != 'application/json':
            raise ExtError('Content-Type must be application/json', 415)
        if len(data) > MAX_SERVICE_BODY:
            raise ExtError('Request body too large', 413)
        try:
            body = json.loads(data.decode('utf-8'))
        except ValueError as e:
            raise ExtError('Request body must be JSON') from e
        if (not isinstance(body, dict) or 'url' not in body or not set(body) <= {'url', 'secret'}
                or not all(isinstance(v, str) for v in body.values())):
            raise ExtError('Request body must be a JSON object with "url" and optionally "secret"')
        return body

    def do_GET(self):
        if self.is_services():
            self.handle_services('GET')
            return
        def handler():
            if self.path != f'{API_PREFIX}status':
                raise ExtError('Not found', 404)
            check_same_origin(self.headers)
            check_moonraker_auth(self.headers)
            return api_status()
        self.respond(handler)

    def do_POST(self):
        if self.is_services():
            self.handle_services('POST')
            return
        def handler():
            data = self.read_body()
            if not self.path.startswith(API_PREFIX) or self.path[len(API_PREFIX):] not in API_ACTIONS:
                raise ExtError('Not found', 404)
            check_same_origin(self.headers)
            action = self.path[len(API_PREFIX):]
            body = self.parse_body(data, action)
            check_moonraker_auth(self.headers)
            return API_ACTIONS[action](body)
        self.respond(handler)

    # Only the services routes take these methods.
    def do_PUT(self):
        self.handle_services_only('PUT')

    def do_PATCH(self):
        self.handle_services_only('PATCH')

    def do_DELETE(self):
        self.handle_services_only('DELETE')

    def handle_services_only(self, method):
        if self.is_services():
            self.handle_services(method)
            return
        def handler():
            self.read_proxy_body()  # drained before the refusal, see read_body
            raise ExtError('Not found', 404)
        self.respond(handler)


# No unix sockets on Windows: the CLI of a dev checkout must still load there.
UNIX_SERVER = getattr(socketserver, 'UnixStreamServer', None)


class ApiServer(UNIX_SERVER or object):
    def __init__(self, socket_path=None):
        super().__init__(socket_path or '', ApiHandler, bind_and_activate=False)
        if socket_path:
            if os.path.exists(socket_path):
                os.unlink(socket_path)
            self.server_bind()
            self.server_activate()
        else:
            # Socket activation: systemd passes the listening socket as fd 3.
            self.socket.close()
            self.socket = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM, fileno=3)


def file_stamp(path):
    """Identity of a file for change detection; None when it cannot be read (e.g. it was deleted)."""
    try:
        st = os.stat(path)
    except OSError:
        return None
    return (st.st_ino, st.st_mtime_ns, st.st_size)


def serve_until_idle(server, idle_seconds, watched, poll_seconds=1.0):
    """Serves requests until nothing came for `idle_seconds` or a watched source file changed.

    Why watch the sources: an update from the UI replaces deploy/ while this process runs, and
    the process cannot be restarted from there (no sudo). tessera-ext even keeps the *old*
    deploy/ bind-mounted, where the update deletes the files (the stamp becomes None). Without
    this check the old process kept answering for up to IDLE_EXIT_SECONDS with the previous
    build's logic, e.g. refusing a plugin for the new plugin API.

    The check runs before a waiting connection is accepted: when we exit, the connection stays
    queued on the socket and systemd starts a fresh process for it, which loads the new code.
    """
    started = [file_stamp(path) for path in watched]
    last_request = time.monotonic()
    while time.monotonic() - last_request < idle_seconds:
        ready, _, _ = select.select([server.socket], [], [], poll_seconds)
        if [file_stamp(path) for path in watched] != started:
            return 'changed'
        if ready:
            server.handle_request()
            last_request = time.monotonic()
    return 'idle'


def cmd_serve(socket_path=None, idle_seconds=IDLE_EXIT_SECONDS):
    global local_sources_allowed  # pylint: disable=global-statement
    if not UNIX_SERVER:
        raise ExtError('serve needs unix sockets: it runs on the printer, not on Windows')
    local_sources_allowed = False
    os.umask(0o022)

    if not socket_path and os.environ.get('LISTEN_FDS') != '1':
        raise ExtError('serve expects a systemd socket (LISTEN_FDS=1) or --socket <path>')

    with ApiServer(socket_path) as server:
        # Exits when idle or replaced by an update, systemd starts it again on the next connection.
        serve_until_idle(server, idle_seconds, [os.path.realpath(__file__)])


# ------------------------------------------------------------------
# Interactive menu
# ------------------------------------------------------------------

BOX = 55  # inner width of every box: 57 columns with the borders, like kiauh
MAIN_COLS = (18, 36)  # two-column layout of the main menu: actions | status
ANSI_RE = re.compile(r'\x1b\[[0-9;]*m')


def paint(code):
    def apply(s):
        if sys.stdout.isatty() and not os.environ.get('NO_COLOR'):
            return f'\x1b[{code}m{s}\x1b[0m'
        return s
    return apply


GREEN, RED, YELLOW, CYAN, DIM = paint(32), paint(31), paint(33), paint(36), paint(2)


def visible(s):
    return len(ANSI_RE.sub('', s))


def fit(s, width):
    """Pads to `width` visible columns; too long → plain text cut with '…'."""
    if visible(s) > width:
        s = ANSI_RE.sub('', s)[:width - 1] + '…'
    return s + ' ' * (width - visible(s))


def wrap(text, width, max_lines):
    """Word-wraps plain text into at most `max_lines` lines; the rest is cut by row()."""
    out = []
    line = ''
    for word in text.split():
        if line and len(line) + 1 + len(word) > width:
            if len(out) == max_lines - 1:
                out.append(f'{line} {word}')
                return out
            out.append(line)
            line = word
        else:
            line = f'{line} {word}' if line else word
    if line:
        out.append(line)
    return out


def center(s, width=BOX):
    left = max(0, (width - visible(s)) // 2)
    return fit(' ' * left + s, width)


def box_top():
    return f'╔{"═" * BOX}╗'


def box_bottom():
    return f'╚{"═" * BOX}╝'


def rule(cols=(BOX,), joint=''):
    return f'╟{joint.join("─" * w for w in cols)}╢'


def cell(s, width):
    # Text cut with '…' keeps one space before the border, like kiauh.
    return f'{fit(s, width - 1)} ' if visible(s) > width else fit(s, width)


def row(cells, cols=(BOX,)):
    return f'║{"│".join(cell(s, cols[i]) for i, s in enumerate(cells))}║'


def title(text):
    """"║ ~~~~~~ [ Text ] ~~~~~~ ║" """
    mid = f' [ {text} ] '
    rest = BOX - 2 - len(mid)
    left = rest // 2
    return row([f' {"~" * left} [ {CYAN(text)} ] {"~" * (rest - left)} '])


def render_header():
    return [
        box_top(),
        title('TESSERA'),
        row([center('Tessera Extensions Manager')]),
        row([f' {"~" * (BOX - 2)} ']),
        box_bottom(),
    ]


def registry_label(url):
    """"idex-eclipse/Tessera-Ext" for GitHub raw URLs, a short form otherwise."""
    if not url:
        return 'unreachable'
    parts = urllib.parse.urlsplit(url)
    if parts.scheme == 'file':
        return 'local file'
    if parts.hostname == 'raw.githubusercontent.com':
        return '/'.join(parts.path.split('/')[1:3])
    return parts.netloc


def status_text(r):
    if r['state'] == 'installed':
        return GREEN(f'Installed {r["version"]}')
    if r['state'] == 'update':
        return YELLOW(f'Update {r["installed_version"]} → {r["version"]}')
    if r['state'] == 'local':
        return DIM(f'Local {r["installed_version"]}')
    return RED('Not installed')


def branch_label(source):
    return YELLOW('custom') if source['custom'] else CYAN(source['branch'])


def render_main(rows, registry_url, source):
    left = ['', '  1) [Install]', '  2) [Update]', '  3) [Remove]', '', '  S) [Settings]', '  R) [Refresh]']
    name_width = min(14, max([len(r['name']) for r in rows] + [0]))
    right = ['']
    for r in rows[:8]:
        right.append(f' {r["name"][:name_width].rjust(name_width)}: {status_text(r)}')
    if len(rows) > 8:
        right.append(DIM(f' … {len(rows) - 8} more'))
    if not rows:
        right.append(DIM(' Registry is empty' if registry_url else ' No plugins installed'))

    lines = [box_top(), title('Main Menu'), rule(MAIN_COLS, '┬')]
    for i in range(max(len(left), len(right))):
        lines.append(row([
            left[i] if i < len(left) else '',
            right[i] if i < len(right) else '',
        ], MAIN_COLS))
    registry_text = registry_label(registry_url) if registry_url else RED('unreachable')
    lines += [
        rule(MAIN_COLS, '┼'),
        row([f' Branch: {branch_label(source)}', f' Registry: {registry_text}'], MAIN_COLS),
        rule(MAIN_COLS, '┴'),
        row([center('Q) Quit')]),
        box_bottom(),
    ]
    return lines


def render_settings(source):
    lines = [box_top(), title('Settings'), rule(), row([''])]
    lines.append(row([f'  1) [Branch]   {branch_label(source)}']))
    lines.append(row([f'  2) [Registries]   {len(read_sources())} added']))
    if source['custom']:
        lines.append(row([YELLOW('     TESSERA_REGISTRY_URL is set: the branch is ignored')]))
    lines += [
        row(['']),
        row([DIM(f'  Registry:   {source["url"]}')]),
        row([DIM(f'  Plugin API: {HOST_PLUGIN_API}')]),
        row([DIM(f'  Saved in:   {CONF_FILE}')]),
        row(['']),
        rule(),
        row([center('B) « Back')]),
        box_bottom(),
    ]
    return lines


def render_list(heading, items, empty_text, extra=()):
    """Submenu: numbered plugin list + extra actions + "B) « Back"."""
    lines = [box_top(), title(heading), rule(), row([''])]
    if not items:
        lines.append(row([DIM(f'  {empty_text}')]))
    for i, item in enumerate(items):
        note = f' {item["note"]}' if item.get('note') else ''
        lines.append(row([f'  {i + 1}) [{item["label"]}]{note}']))
        for part in wrap(item.get('description') or '', BOX - 7, 2):
            lines.append(row([DIM(f'      {part}')]))
    if extra:
        lines.append(row(['']))
        lines += [row([f'  {e}']) for e in extra]
    lines += [row(['']), rule(), row([center('B) « Back')]), box_bottom()]
    return lines


def install_items(rows):
    return [{
        'row': r,
        'label': r['name'],
        'note': (DIM(r['version']) if r['state'] == 'available'
                 else YELLOW('(installed from another registry)') if r['state'] == 'conflict'
                 else GREEN(f'(installed {r["installed_version"]})'))
                + (DIM(f' <{r["source"]}>') if r['source'] and r['source'] != OFFICIAL_SOURCE else ''),
        'description': r['description'],
    } for r in rows if r['entry']]


def update_items(rows):
    return [{
        'row': r,
        'label': r['name'],
        'note': YELLOW(f'{r["installed_version"]} → {r["version"]}') if r['state'] == 'update'
                else GREEN(f'{r["version"]} up to date'),
    } for r in rows if r['entry'] and r['state'] in ('installed', 'update')]


def remove_items(rows):
    return [{
        'row': r,
        'label': r['name'],
        'note': DIM(f'{r["installed_version"]} (local)' if r['state'] == 'local' else r['installed_version']),
    } for r in rows if r['state'] not in ('available', 'conflict')]


class Menu:
    """
    kiauh-like navigation: type a letter or number, press Enter.
    Screens: main → install | update | remove → back to main.
    The screen is not cleared, so install output stays visible above the
    redrawn menu.
    """

    def __init__(self):
        # The registry is fetched once and on R) Refresh, not on every redraw.
        self.registry = None
        self.changed = False

    def prompt(self, question):
        """Also works with piped input (tests, scripts): end of input answers None (= quit)."""
        sys.stdout.write(question)
        sys.stdout.flush()
        line = sys.stdin.readline()
        if not line:
            if not sys.stdin.isatty():
                print()
            return None
        answer = line.rstrip('\r\n')
        # A terminal echoes the typed line; piped input does not, so logs read
        # like an interactive session.
        if not sys.stdin.isatty():
            print(answer)
        return answer

    def ask(self):
        answer = self.prompt('###### Perform action: ')
        return None if answer is None else answer.strip().lower()

    def confirm(self, question):
        answer = self.prompt(f'###### {question} (y/N): ')
        return answer is not None and answer.strip().lower() in ('y', 'yes')

    def refresh(self):
        try:
            self.registry = load_registries()
        except ExtError as e:
            self.registry = None
            print(f'[tessera-ext] registry: {e}', file=sys.stderr)

    def status(self):
        return collect_status(
            self.registry['plugins'] if self.registry else [],
            scan_installed(),
            self.registry['sources'] if self.registry else None,
        )

    def need_registry(self):
        if not self.registry:
            print('[tessera-ext] registry is unreachable — press R in the main menu to retry', file=sys.stderr)
        return bool(self.registry)

    def act(self, fn):
        """Runs one action; a failure (bad hash, network) must not close the menu."""
        try:
            if fn():
                self.changed = True
        except (ExtError, OSError) as e:
            print(f'[tessera-ext] {e}', file=sys.stderr)

    def install_entry(self, entry, force=False):
        with ExtensionsLock():
            done, _deps = install_with_dependencies(entry['id'], self.registry, force, entry.get('_source'))
            if done:
                scan_extensions()
        return done

    def install_new(self, pid, source=None):
        with ExtensionsLock():
            done, _deps = install_with_dependencies(pid, self.registry, source=source)
            if done:
                scan_extensions()
        return done

    def remove_plugin(self, pid):
        with ExtensionsLock():
            remove_installed(pid)
        return True

    def manage_sources(self):
        """Settings → Registries: lists them, adds (`<url> [name]`) or removes (`-<name>`)."""
        for src in configured_sources():
            print(f'  {src["name"]}{" (built-in)" if src["official"] else ""}  {clean(src["url"])}')
        raw = self.prompt('###### Address of a registry.json to add, -<name> to remove, Enter = back: ')
        words = (raw or '').split()
        if not words:
            return False
        if words[0].startswith('-') and len(words) == 1:
            with ExtensionsLock():
                orphaned = remove_source(words[0][1:])
            print(f'###### Removed {words[0][1:]}' + (f'; not updated any more: {", ".join(map(clean, orphaned))}' if orphaned else ''))
        elif len(words) <= 2:
            print('###### Its plugins run inside the UI with full access to your printer: add only registries you trust.')
            if not self.confirm('Add this registry?'):
                return False
            with ExtensionsLock():
                added = add_source(words[0], words[1] if len(words) == 2 else None)
            print(f'###### Added {added["name"]} ({added["plugins"]} plugins)')
        else:
            print('###### Invalid input!')
            return False
        self.refresh()
        return False

    def pick_branch(self):
        """Lists the registry's branches and saves the choice; refetches on a change."""
        current = registry_source()['branch']
        branches = remote_branches()
        if branches:
            print(f'Branches of {REGISTRY_REPO}:')
            for i, b in enumerate(branches):
                suffix = f' {GREEN("(current)")}' if b == current else ''
                print(f'  {str(i + 1).rjust(2)}) {b}{suffix}')
        else:
            print('[tessera-ext] cannot list branches (offline?) — type the name')
        raw = self.prompt(f'###### Branch (number or name, Enter = keep {current}): ')
        value = (raw or '').strip()
        if not value:
            return False
        if value.isdigit() and branches:
            index = int(value) - 1
            name = branches[index] if 0 <= index < len(branches) else None
        else:
            name = value
        if not name:
            print('###### Invalid input!')
            return False
        if name == current:
            return False
        set_branch(name, branches)
        print(f'###### Branch: {name}')
        # A new branch = another registry.json: fetch it right away.
        self.refresh()
        return False

    def run(self):
        self.refresh()
        screen = 'main'
        print('\n'.join(render_header()))

        while True:
            rows = self.status()

            if screen == 'main':
                registry_url = self.registry['url'] if self.registry else None
                print('\n'.join(render_main(rows, registry_url, registry_source())))
                a = self.ask()
                if a is None or a == 'q':
                    break
                if a == '1':
                    screen = 'install'
                elif a == '2':
                    screen = 'update'
                elif a == '3':
                    screen = 'remove'
                elif a == 's':
                    screen = 'settings'
                elif a == 'r':
                    self.refresh()
                else:
                    print('###### Invalid input!')
                continue

            if screen == 'settings':
                print('\n'.join(render_settings(registry_source())))
                a = self.ask()
                if a is None:
                    break
                if a == 'b':
                    screen = 'main'
                elif a == '1':
                    self.act(self.pick_branch)
                elif a == '2':
                    self.act(self.manage_sources)
                else:
                    print('###### Invalid input!')
                continue

            if screen == 'install':
                items = install_items(rows)
                empty = 'Registry is empty' if self.registry else 'Registry is unreachable'
            elif screen == 'update':
                items = update_items(rows)
                empty = 'No plugins installed'
            else:
                items = remove_items(rows)
                empty = 'No plugins installed'
            heading = {'install': 'Installation Menu', 'update': 'Update Menu', 'remove': 'Remove Menu'}[screen]
            extra = ['A) [Update all]'] if screen == 'update' and items else []
            print('\n'.join(render_list(heading, items, empty, extra)))

            a = self.ask()
            if a is None:
                break
            if a == 'b':
                screen = 'main'
                continue
            if screen == 'update' and a == 'a' and items:
                if self.need_registry():
                    self.act(lambda: cmd_update(None, update_all=True, quiet=True))
                continue
            index = int(a) - 1 if a.isdigit() else -1
            if not 0 <= index < len(items):
                print('###### Invalid input!')
                continue
            r = items[index]['row']

            if screen == 'install':
                if not self.need_registry():
                    continue
                if r['state'] == 'available':
                    self.act(lambda: self.install_new(r['id'], r['source']))
                elif r['state'] == 'incompatible':
                    print(f'###### No compatible version of {r["name"]} for this Tessera')
                elif r['state'] == 'conflict':
                    print(f'###### {r["name"]} is installed from another registry: remove it first')
                elif self.confirm(f'{r["name"]} is installed. Reinstall?'):
                    self.act(lambda: self.install_entry(r['entry'], force=True))
            elif screen == 'update':
                if not self.need_registry():
                    continue
                if r['state'] == 'installed':
                    print(f'###### {r["name"]} is up to date')
                else:
                    self.act(lambda: self.install_entry(r['entry']))
            elif self.confirm(f'Remove {r["name"]}?'):
                self.act(lambda: self.remove_plugin(r['id']))

        if self.changed:
            print(UI_HINT)
        print('###### Happy printing!')


USAGE = f"""Usage: tessera-ext [command]
  (no command)          interactive menu
  list                  registry plugins and installed state
  install <name>        install from the registry ("spoolman" or "tessera/spoolman")
                        --source <registry> when several registries offer the same id
  update [<name>|--all] update one or all registry plugins
  remove <name>         delete an installed plugin
  sync                  rebuild extensions/index.json
  branch [<name>]       show / switch the registry branch (saved in {CONF_FILE})
  repo [list]           registries: the built-in one and the ones you added
  repo add <url> [<name>]  add a registry.json (https://); its plugins run in the UI
  repo remove <name>    forget an added registry (its plugins stay installed)
  service [list]        external services of installed plugins (api.services)
  service show <plugin> <name>
  service set <plugin> <name> <url>   asks for the secret (Enter keeps it); --clear-secret
  service remove <plugin> <name>
  serve                 HTTP API for the UI (started by systemd, see tessera-ext.socket)
Options: --force (replace a hand-installed plugin / reinstall the same version)"""


def main(argv):
    # Box characters must not crash a non-UTF-8 terminal.
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(errors='replace')
        sys.stderr.reconfigure(errors='replace')

    cmd = argv[0] if argv else None
    rest = argv[1:]
    # --source takes a value, unlike the other flags: take both out before sorting the rest.
    source = None
    if '--source' in rest:
        i = rest.index('--source')
        if i + 1 >= len(rest) or rest[i + 1].startswith('--'):
            raise ExtError('--source needs a registry name (see: tessera-ext repo)')
        source = rest[i + 1]
        rest = rest[:i] + rest[i + 2:]
    flags = {a for a in rest if a.startswith('--')}
    args = [a for a in rest if not a.startswith('--')]
    arg = args[0] if args else None
    force = '--force' in flags

    if cmd == 'menu':
        Menu().run()
    elif cmd == 'list':
        cmd_list()
    elif cmd == 'install':
        cmd_install(arg, force, source)
    elif cmd == 'update':
        cmd_update(arg, update_all='--all' in flags, force=force, source=source)
    elif cmd == 'remove':
        cmd_remove(arg, force)
    elif cmd == 'sync':
        with ExtensionsLock():
            scan_extensions()
    elif cmd == 'branch':
        cmd_branch(arg)
    elif cmd == 'repo':
        cmd_repo(args)
    elif cmd == 'service':
        cmd_service(args, clear_secret='--clear-secret' in flags)
    elif cmd == 'serve':
        cmd_serve(arg if '--socket' in flags else None)
    elif cmd is None:
        if sys.stdin.isatty():
            Menu().run()
        else:
            print(USAGE)
    else:
        print(USAGE)
        return 0 if cmd in ('help', '--help') else 1
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv[1:]))
    except (ExtError, OSError) as e:
        print(f'[tessera-ext] {e}', file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        sys.exit(130)
