// IndexedDB stores Blobs without encoding Markdown into a URL or a page.
// Opening and saving are explicit, and the project name is the only index.
export function projects(action, name, project) {
	return new Promise((resolve, reject) => {
		const open = globalThis.indexedDB.open('mark-static-reader', 1);
		open.onupgradeneeded = () => open.result.createObjectStore('projects');
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const db = open.result;
			try {
				const transaction = db.transaction(
					'projects',
					action === 'save' || action === 'remove' ? 'readwrite' : 'readonly'
				);
				const store = transaction.objectStore('projects');
				let request;
				if (action === 'save') request = store.put(project, name);
				else if (action === 'remove') request = store.delete(name);
				else if (action === 'open') request = store.get(name);
				else request = store.getAllKeys();
				transaction.oncomplete = () => resolve(request.result);
				transaction.onabort = () => reject(transaction.error);
			} catch (error) {
				reject(error);
			} finally {
				db.close();
			}
		};
	});
}
