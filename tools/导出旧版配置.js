// 在旧扩展弹窗的开发者工具控制台执行，不要在网页或 service worker 控制台执行。
(async () => {
  const backup = {
    format: 'ip-geolocation-settings',
    version: 1,
    extensionVersion: chrome.runtime.getManifest().version,
    exportedAt: new Date().toISOString(),
    popupTheme: localStorage.getItem('popupTheme'),
    settings: await chrome.storage.local.get([
      'extensionEnabled', 'proxyConfig', 'languageConfig', 'webRtcConfig',
      'timezoneConfig', 'siteScopeConfig', 'lastLocation'
    ])
  };
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'Ounify-settings-' + new Date().toISOString().slice(0, 10) + '.json';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  console.info('旧版配置文件已导出。保存后可关闭旧扩展，安装正式包并导入此文件。');
})();
