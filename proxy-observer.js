import { clientFiles, listFolders } from './proxy-folders.js';
import { load, JSON_SCHEMA } from './vendor/js-yaml.mjs';

// Only compare node selections. File timing, subscriptions and unrelated settings are not route identities.
async function readSelection({ client, handle }) {
  const read = async name => (await (await handle.getFileHandle(name)).getFile()).text();
  let identity, ports, tun, system;
  if (client === 'v2rayN') {
    const config = JSON.parse(await read(clientFiles[client]));
    if (!config.IndexId) return null;
    identity = config.IndexId;
    ports = (config.Inbound || []).map(inbound => inbound.LocalPort).filter(Boolean);
    tun = Boolean(config.TunModeItem?.EnableTun);
    system = [1, 3].includes(config.SystemProxyItem?.SysProxyType) || tun;
  } else {
    const profiles = load(await read(clientFiles[client]), { schema: JSON_SCHEMA });
    const profile = profiles?.items?.find(item => item.uid === profiles.current);
    if (!profile) return null;
    const core = load(await read('clash-verge.yaml'), { schema: JSON_SCHEMA });
    const verge = load(await read('verge.yaml'), { schema: JSON_SCHEMA });
    const groups = (profile.selected || []).map(({ name, now }) => [name, now]);
    groups.sort(([a], [b]) => a.localeCompare(b));
    identity = [profile.uid, groups];
    ports = ['mixed-port', 'port', 'socks-port'].map(key => core[key]).filter(Boolean);
    tun = Boolean(core.tun?.enable);
    system = Boolean(verge.enable_system_proxy) || tun;
  }
  const input = new TextEncoder().encode(JSON.stringify([client, identity]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
  const node = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  return { node, ports, tun, system };
}

let observers = [];
let timers = new Map();
let active = new Map();
let warnings = [];
let reads = Promise.resolve();
const snapshot = () => ({ selections: [...active.values()].filter(Boolean), warnings });

async function reload() {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  for (const observer of observers) observer.disconnect();
  observers = [];
  const next = new Map();
  active = next;
  warnings = [];
  for (const folder of await listFolders()) {
    const { client, handle } = folder;
    try {
      if (await handle.queryPermission({ mode: 'read' }) !== 'granted') {
        warnings.push(client);
        continue;
      }
      const names = [clientFiles[client]];
      if (client === 'Clash Verge Rev') names.push('verge.yaml', 'clash-verge.yaml');
      const observer = new FileSystemObserver(records => {
        if (next !== active || !records.some(record => record.type === 'unknown' || record.type === 'errored' ||
            names.includes(record.relativePathComponents[0]) || names.includes(record.relativePathMovedFrom?.[0]))) return;
        clearTimeout(timers.get(client));
        // Coalesce writes while the client restarts its proxy core. No background polling.
        timers.set(client, setTimeout(() => {
          reads = reads.then(async () => {
            const selected = await readSelection(folder);
            if (active !== next || JSON.stringify(selected) === JSON.stringify(next.get(client))) return;
            next.set(client, selected);
            await chrome.runtime.sendMessage({ action: 'proxyNodesChanged', ...snapshot() });
          }).catch(error => console.warn(client, error.message));
        }, 900));
      });
      await observer.observe(handle, { recursive: false });
      observers.push(observer);
      next.set(client, await readSelection(folder));
    } catch (error) {
      warnings.push(client);
      console.warn(client, error.message);
    }
  }
  return snapshot();
}

let ready;
chrome.runtime.onMessage.addListener((request, sender, respond) => {
  if (request.action !== 'observeProxyFolders') return;
  if (!ready || request.reload) ready = reload();
  ready.then(() => respond(snapshot()), error => respond({ error: error.message }));
  return true;
});
