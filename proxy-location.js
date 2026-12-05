// An exit is checked once per change of proxy endpoint or selected node.
// Worker restarts, popup reads and repeated notifications use the persisted route.
const GEO_API_URLS = ['https://ipwho.is/', 'https://ipapi.co/json/', 'https://ipinfo.io/json'];
const LOCATION_BACKUP_KEYS = ['locationByIp', 'proxyLocationRoute'];
let localSelections = [];
let nodesReadable = true;
const observerUrl = chrome.runtime.getURL('proxy-observer.html');

async function currentRoute(config) {
  let proxy = config;
  if (!config.enabled) {
    const { value } = await chrome.proxy.settings.get({});
    if (value.mode === 'direct') {
      const tun = localSelections.find(item => item.tun);
      return tun ? JSON.stringify(['tun', tun.node]) : 'direct';
    }
    if (value.mode === 'fixed_servers') {
      const rules = value.rules;
      proxy = rules.singleProxy || rules.proxyForHttps || rules.fallbackProxy;
      if (!proxy) return 'direct';
    } else {
      // In system mode the extension follows the configured client's proxy or TUN selection.
      const system = localSelections.find(item => item.system);
      return system ? JSON.stringify(['system', system.node]) : 'system';
    }
  }
  const host = proxy.host.toLowerCase();
  const local = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host);
  const selection = local && localSelections.find(item => item.ports.includes(proxy.port));
  return JSON.stringify([proxy.scheme, host, proxy.port, selection?.node || '']);
}

function exitLocale(data) {
  const region = (data.country_code || data.country?.code || data.country || '').toString().toUpperCase();
  if (!/^[A-Z]{2}$/.test(region)) return null;
  const language = typeof data.languages === 'string' ? data.languages.split(',')[0].trim() : '';
  try {
    const likely = new Intl.Locale(language || `und-${region}`, { region }).maximize();
    return `${likely.language}-${region}`;
  } catch {
    return null;
  }
}

function parseExit(data) {
  if (typeof data?.ip !== 'string' || !data.ip || data.success === false || data.error) return null;
  const ip = data.ip.includes(':') ? new URL(`http://[${data.ip}]/`).hostname.slice(1, -1) : data.ip;
  if (data.country?.code === 'CN') return { ip, latitude: 0, longitude: 0, country: '中国 (隐私保护)', locale: 'zh-CN' };
  const source = data.location || data;
  const coordinates = data.loc ? data.loc.split(',') : [source.latitude, source.longitude];
  if (coordinates.length !== 2 || coordinates.some(value => value == null || value === '')) return null;
  const [latitude, longitude] = coordinates.map(Number);
  if (![latitude, longitude].every(Number.isFinite)) return null;
  return {
    ip, latitude, longitude, locale: exitLocale(data),
    country: data.country?.name || data.country || data.country_name || data.country_code || 'N/A',
    timezone: data.timezone?.id || data.timezone || null,
    timezoneOffset: data.timezone?.offset == null ? null : -Number(data.timezone.offset) / 60
  };
}

async function syncProxyLocation() {
  if (!nodesReadable || !await getExtensionEnabled()) return;
  const route = await currentRoute(await getProxyConfig());
  const { proxyLocationRoute, lastLocation, locationByIp = {} } = await chrome.storage.local.get([
    ...LOCATION_BACKUP_KEYS, 'lastLocation'
  ]);
  if (route === proxyLocationRoute) return;

  // Remember the attempt even when offline. An idle browser must never retry GeoIP.
  await chrome.storage.local.set({ proxyLocationRoute: route });
  const errors = [];
  for (const url of GEO_API_URLS) {
    let exit;
    try {
      const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      exit = parseExit(await response.json());
      if (!exit) throw new Error('missing IP or location');
    } catch (error) {
      errors.push(`${url}: ${error.message}`);
      continue;
    }
    if (lastLocation?.ip === exit.ip) {
      await chrome.storage.local.set({ lastGeoError: '' });
      return;
    }
    const location = locationByIp[exit.ip] || { ...exit, updateTime: new Date().toLocaleString() };
    await chrome.storage.local.set({
      lastLocation: location, locationByIp: { ...locationByIp, [exit.ip]: location }, lastGeoError: ''
    });
    await syncLanguageHeaderRulesFromStorage();
    await refreshDebuggerEnvironment();
    return;
  }
  await chrome.storage.local.set({ lastGeoError: errors.join(' | ') });
}

async function observerOpen() {
  if (!chrome.runtime.getContexts) return false;
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [observerUrl] });
  return contexts.length > 0;
}

async function stopFolderObserver() {
  localSelections = [];
  nodesReadable = true;
  if (await observerOpen()) await chrome.offscreen.closeDocument();
}

async function startFolderObserver(reload = false) {
  const { proxyFoldersConfigured } = await chrome.storage.local.get('proxyFoldersConfigured');
  if (!proxyFoldersConfigured) {
    await stopFolderObserver();
    return [];
  }
  if (!await observerOpen()) {
    await chrome.offscreen.createDocument({
      url: 'proxy-observer.html', reasons: ['BLOBS'],
      justification: 'Read File objects from the authorized proxy config folders when their contents change.'
    });
  }
  const state = await chrome.runtime.sendMessage({ action: 'observeProxyFolders', reload });
  if (state.error) throw new Error(state.error);
  localSelections = state.selections;
  nodesReadable = state.warnings.length === 0 || localSelections.length > 0;
  return state.warnings;
}
