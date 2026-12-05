import { identifyFolder, listFolders, removeFolder, saveFolder } from './proxy-folders.js';

const msg = key => chrome.i18n.getMessage(key);
const choose = document.querySelector('#choose');
const status = document.querySelector('#status');
const retrySync = document.querySelector('#retry-sync');
for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = msg(el.dataset.i18n);
document.title = `Ounify · ${msg('nodeFolders')}`;

async function apply(retry = true) {
  const hasFolders = (await listFolders()).length > 0;
  await chrome.storage.local.set({ proxyFoldersConfigured: hasFolders });
  const result = await chrome.runtime.sendMessage({ action: retry ? 'reloadProxyFolders' : 'readProxyNode' });
  if (result?.error) throw new Error(result.error);
  const { lastGeoError } = await chrome.storage.local.get('lastGeoError');
  retrySync.hidden = !(lastGeoError || result?.warnings?.length);
  if (result?.warnings?.length) {
    status.textContent = `${msg('nodeFolderAccess')} ${result.warnings.join(', ')} · ${msg('nodeFolderRestoredHint')}`;
  } else if (lastGeoError) {
    status.textContent = msg('nodeExitFailed');
  } else {
    status.textContent = hasFolders ? msg('nodeFolderSessionHint') : '';
  }
  await render();
}

function action(label, callback) {
  const button = document.createElement('button');
  button.textContent = msg(label);
  button.onclick = () => callback().catch(showError);
  return button;
}
function showError(error) {
  if (error.name !== 'AbortError') status.textContent = error.message;
}
async function render() {
  const list = document.querySelector('#folders');
  list.replaceChildren();
  for (const { client, handle } of await listFolders()) {
    const row = document.createElement('li');
    const details = document.createElement('div');
    const clientName = document.createElement('strong');
    clientName.textContent = client;
    const folderName = document.createElement('span');
    folderName.className = 'folder-name';
    folderName.textContent = handle.name;
    const actions = document.createElement('div');
    actions.className = 'folder-actions';
    details.append(clientName, folderName);
    row.append(details, actions);
    if (await handle.queryPermission({ mode: 'read' }) !== 'granted') {
      actions.append(action('nodeFolderGrant', async () => {
        if (await handle.requestPermission({ mode: 'read' }) === 'granted') {
          await apply();
        } else {
          status.textContent = msg('nodeFolderResume');
        }
      }));
    }
    actions.append(action('nodeFolderForget', async () => { await removeFolder(client); await apply(); }));
    list.append(row);
  }
}
retrySync.onclick = async () => {
  retrySync.disabled = true;
  try { await apply(); } catch (error) { showError(error); }
  finally { retrySync.disabled = false; }
};
choose.onclick = async () => {
  try {
    const handle = await window.showDirectoryPicker({ id: 'ounify-proxy', mode: 'read' });
    await saveFolder(await identifyFolder(handle));
    await apply();
  } catch (error) { showError(error); }
};
if (!window.FileSystemObserver || !window.showDirectoryPicker) {
  choose.disabled = true;
  status.textContent = msg('nodeFolderUnsupported');
  render().catch(showError);
} else {
  apply(false).catch(showError);
}
