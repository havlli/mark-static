// Only a named project may be updated automatically. Compare revisions in
// the same transaction so a stale tab cannot replace another tab's work.
export function projects(action, name, project, revision) {
	return new Promise((resolve, reject) => {
		const open = globalThis.indexedDB.open('mark-static-reader', 1);
		open.onupgradeneeded = () => open.result.createObjectStore('projects');
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const db = open.result;
			try {
				const transaction = db.transaction(
					'projects',
					['open', 'list'].includes(action) ? 'readonly' : 'readwrite'
				);
				const store = transaction.objectStore('projects');
				let request;
				if (action === 'update' || action === 'destination') {
					request = store.get(name);
					request.onsuccess = () => {
						const old = request.result;
						if (!old || old.revision !== revision) {
							transaction.abort();
							return;
						}
						store.put(
							action === 'destination'
								? { ...old, destination: project.destination, revision: project.revision }
								: project,
							name
						);
					};
				} else if (action === 'save') request = store.add(project, name);
				else if (action === 'replace') request = store.put(project, name);
				else if (action === 'remove') request = store.delete(name);
				else if (action === 'open') request = store.get(name);
				else request = store.getAllKeys();
				transaction.oncomplete = () => resolve(request.result);
				transaction.onabort = () =>
					reject(transaction.error ?? new Error('Project changed or removed in another tab.'));
			} catch (error) {
				reject(error);
			} finally {
				db.close();
			}
		};
	});
}
