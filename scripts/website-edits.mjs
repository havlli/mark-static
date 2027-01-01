import { createHash } from 'node:crypto';
import { TextDecoder } from 'node:util';
import { parseMarkdown } from '../src/lib/markdown/metadata.js';
import { visibilityReason } from '../src/lib/visibility.js';
import { readImportFile } from './import-files.mjs';

const utf8 = new TextDecoder('utf-8', { fatal: true });

export function markdownDigest(bytes) {
	return createHash('sha256').update(bytes).digest('hex');
}

// Compare the previous conversion, the author's copy and the new conversion.
// Only a page rediscovered at the same URL *and* generated filename can supply
// edits. Neither a checkpoint nor an import report can choose a file to read.
export async function reconcileEdits(root, saved, report, files, pageLimit, remaining) {
	const preserved = [];
	const conflicts = [];
	const comparable = [];
	const current = new Map(report.pages.map((page) => [page.url, page]));
	for (const { type, url, markdown } of saved.values()) {
		if (type !== 'text/html') continue;
		const page = current.get(url);
		const conflict = (reason) =>
			conflicts.push({ url, file: markdown?.file ?? page?.file, reason });
		if (!page) {
			conflict('Page missing from the new import');
			continue;
		}
		if (!markdown || markdown.file !== page.file) {
			conflict(
				markdown ? 'Generated filename changed' : 'Checkpoint lacks an original page fingerprint'
			);
			continue;
		}
		const name = page.file.slice('docs/'.length);
		const generated = files.get(name);
		let local;
		try {
			local = await readImportFile(root, page.file, Math.max(pageLimit, generated.length));
		} catch {
			conflict('Previous page is missing, linked, oversized or unreadable');
			continue;
		}
		if (local.equals(generated) || markdownDigest(local) === markdown.sha256) continue;
		try {
			const text = utf8.decode(local);
			if (text.includes('\0') || visibilityReason(parseMarkdown(text, name).data, name)) {
				conflict('Previous page is not public Markdown');
				continue;
			}
		} catch {
			// Never put parser excerpts or unpublished source text in the report.
			conflict('Invalid Markdown or frontmatter');
			continue;
		}
		if (markdownDigest(generated) !== markdown.sha256) {
			conflict('Local edits and imported Markdown both changed');
			comparable.push(page.file);
			continue;
		}
		const growth = local.length - generated.length;
		if (growth > remaining) {
			conflict('Local edits would exceed the 32 MiB output limit');
			continue;
		}
		remaining -= growth;
		files.set(name, local);
		preserved.push(page);
	}
	report.edits = { preserved, conflicts };
	if (conflicts.length)
		report.limitations.push(
			'Review edits.conflicts in the import report before publishing. The new project uses the fresh conversion where available. Recover any wanted changes from the previous project.'
		);
	return comparable;
}
