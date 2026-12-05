// An exit is checked once per change of proxy endpoint or native node selection.
// Worker restarts, popup reads and repeated notifications use the persisted route.
const GEO_API_URLS = ['https://ipwho.is/', 'https://ipapi.co/json/', 'https://ipinfo.io/json'];
const LOCATION_BACKUP_KEYS = ['locationByIp', 'proxyLocationRoute'];
let nodeMonitorPort = null;
let localSelections = [];
let nodeMonitorReady = false;
let firstSelection = null;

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
      // Native selections include the active Windows system proxy / TUN client.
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
  if (!nodeMonitorReady || !await getExtensionEnabled()) return;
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

function disconnectNodeMonitor() {
  const port = nodeMonitorPort;
  nodeMonitorPort = null;
  firstSelection = null;
  nodeMonitorReady = false;
  localSelections = [];
  if (port) port.disconnect();
}

function connectNodeMonitor() {
  if (nodeMonitorPort) return firstSelection;
  nodeMonitorReady = false;
  const port = chrome.runtime.connectNative('org.ounify.proxy_monitor');
  nodeMonitorPort = port;
  let finishSnapshot;
  firstSelection = new Promise(resolve => { finishSnapshot = resolve; });
  port.onMessage.addListener(message => {
    if (!Array.isArray(message.selections) || port !== nodeMonitorPort) return;
    localSelections = message.selections;
    if (!nodeMonitorReady) {
      nodeMonitorReady = true;
      finishSnapshot();
    } else {
      queueExtensionTransition(syncProxyLocation).catch(console.warn);
    }
  });
  port.onDisconnect.addListener(() => {
    const error = chrome.runtime.lastError?.message;
    if (port !== nodeMonitorPort) return;
    nodeMonitorPort = null;
    if (nodeMonitorReady) {
      nodeMonitorReady = false;
      queueExtensionTransition(async () => {
        if (!await getExtensionEnabled()) return;
        await connectNodeMonitor();
        await syncProxyLocation();
      }).catch(console.warn);
    } else {
      if (error) console.warn('Ounify node monitor:', error);
      nodeMonitorReady = true;
      finishSnapshot();
    }
  });
  return firstSelection;
}
