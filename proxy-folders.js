// Directory handles can be structured-cloned into IndexedDB. They stay on this browser.
async function folderStore(mode, operation) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('ounify-proxy-folders', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('folders', { keyPath: 'client' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('folders', mode);
      const request = operation(tx.objectStore('folders'));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export const listFolders = () => folderStore('readonly', store => store.getAll());
export const saveFolder = record => folderStore('readwrite', store => store.put(record));
export const removeFolder = client => folderStore('readwrite', store => store.delete(client));
export const clientFiles = { v2rayN: 'guiNConfig.json', 'Clash Verge Rev': 'profiles.yaml' };

export async function identifyFolder(handle) {
  for (const [client, name] of Object.entries(clientFiles)) {
    try {
      await handle.getFileHandle(name);
      return { client, handle };
    } catch (error) {
      if (error.name !== 'NotFoundError') throw error;
    }
  }
  throw new Error(chrome.i18n.getMessage('nodeFolderInvalid'));
}
