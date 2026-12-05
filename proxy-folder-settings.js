import { identifyFolder, listFolders, removeFolder, saveFolder } from './proxy-folders.js';

const msg = key => chrome.i18n.getMessage(key);
const choose = document.querySelector('#choose');
const status = document.querySelector('#status');
for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = msg(el.dataset.i18n);
document.title = `Ounify · ${msg('nodeFolders')}`;

async function apply() {
  await chrome.storage.local.set({ proxyFoldersConfigured: (await listFolders()).length > 0 });
  const result = await chrome.runtime.sendMessage({ action: 'reloadProxyFolders' });
  if (result?.error) throw new Error(result.error);
  status.textContent = result?.warnings?.length ? `${msg('nodeFolderAccess')} ${result.warnings.join(', ')}` : '';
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
        if (await handle.requestPermission({ mode: 'read' }) === 'granted') await apply();
      }));
    }
    actions.append(action('nodeFolderForget', async () => { await removeFolder(client); await apply(); }));
    list.append(row);
  }
}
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
}
render().catch(showError);
