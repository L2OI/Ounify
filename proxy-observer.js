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
let changeTimer;

function notifyOnChange(records, files) {
  const relevant = records.some(record => record.type === 'unknown' || record.type === 'errored' ||
    !record.relativePathComponents?.length || files.includes(record.relativePathComponents[0]) ||
    files.includes(record.relativePathMovedFrom?.[0]));
  if (!relevant) return;
  clearTimeout(changeTimer);
  // A node switch can replace several files and restart the local proxy listener.
  changeTimer = setTimeout(() => {
    chrome.runtime.sendMessage({ action: 'proxyNodesChanged' }).catch(console.warn);
  }, 900);
}

async function observeFolders() {
  for (const observer of observers) observer.disconnect();
  observers = [];
  const selections = [], warnings = [];
  for (const folder of await listFolders()) {
    const { client, handle } = folder;
    try {
      if (await handle.queryPermission({ mode: 'read' }) !== 'granted') {
        warnings.push(client);
        continue;
      }
      const files = [clientFiles[client]];
      if (client === 'Clash Verge Rev') files.push('verge.yaml', 'clash-verge.yaml');
      const observer = new FileSystemObserver(records => notifyOnChange(records, files));
      await observer.observe(handle, { recursive: false });
      observers.push(observer);
      // Watch before reading so a replacement during this snapshot is not lost.
      const selection = await readSelection(folder);
      if (selection) selections.push(selection);
      else warnings.push(client);
    } catch (error) {
      warnings.push(client);
      console.warn(client, error.message);
    }
  }
  return { selections, warnings };
}

chrome.runtime.onMessage.addListener((request, sender, respond) => {
  if (request.action !== 'observeProxyFolders') return;
  observeFolders().then(respond, error => respond({ error: error.message }));
  return true;
});
