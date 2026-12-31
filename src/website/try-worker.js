import { initialFolder, readFiles, siteZip } from './try-files.js';
import { buildSite } from './try-site.js';
import css from './try-reader.css?raw';
import script from './try-reader.js?raw';

// One worker per selection. Terminating it cancels parsing and drops the Files.
let collection;
globalThis.onmessage = async ({ data: { files, folder: chosen, excluded = [] } }) => {
	try {
		if (files) collection = await readFiles(files);
		const { label, folders, skipped } = collection;
		const folder = files ? initialFolder(folders) : chosen;
		const paths = collection.docs.map(({ path }) => path).sort();
		const { html, ...stats } = await buildSite(collection, folder, css, script, excluded);
		const preview = new globalThis.Blob([html], { type: 'text/html;charset=utf-8' });
		const zip = new globalThis.Blob([siteZip(html)], { type: 'application/zip' });
		globalThis.postMessage({
			preview,
			zip,
			label,
			folders,
			folder,
			skipped,
			paths,
			excluded,
			...stats
		});
	} catch (error) {
		globalThis.postMessage({ error: error.message, folder: chosen });
	}
};
