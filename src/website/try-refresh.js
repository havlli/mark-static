import { included, markdown } from './try-input.js';

const decoder = new globalThis.TextDecoder();
export const sourceText = (collection, path) => decoder.decode(collection.sources.get(path));

// Keep original text only for selected pages that actually have local changes.
// Older local projects have a single edited flag. Treat every selected page as
// potentially edited when its original is unknown.
export function localDrafts(collection, current, originals) {
	const drafts = new Map();
	for (const full of current.included) {
		if (!originals.has(full)) continue;
		const base = originals.get(full);
		const local = sourceText(collection, full);
		if (base !== local) drafts.set(full.slice(current.folder.length), { base, local });
	}
	return drafts;
}

export function compareDrafts(refresh, collection, folder, index) {
	const results = [];
	const allowed = new Set(refresh.pages);
	const existing = new Set([...index.items.keys()].map((path) => path.toLowerCase()));
	for (const [path, { base, local }] of refresh.drafts ?? []) {
		const full = folder + path;
		if (!allowed.has(path) || !included(full) || !markdown.test(full)) continue;
		const present = collection.sources.has(full);
		const incoming = present ? sourceText(collection, full) : null;
		if (incoming === local) continue;
		// Never resurrect hidden, renamed-by-case or unreadable source files.
		const blocked = !present && existing.has(full.toLowerCase());
		results.push({ path, base, local, incoming, blocked, keep: !blocked && base === incoming });
	}
	return results;
}

// Resolve in the pending session. The UI can select a side, never supply new
// page contents or paths. Re-run all size, visibility and rendering checks.
export function resolveDrafts(index, folder, comparisons, decisions) {
	const items = new Map(index.items);
	const edits = new Map(index.edits);
	const paths = [...index.paths];
	const originals = new Map();
	for (const { path, incoming, local, keep, blocked } of comparisons) {
		const decision = decisions.get(path) ?? (keep ? 'local' : undefined);
		if (decision === 'incoming') continue;
		if (blocked || decision !== 'local')
			throw new Error('Choose a version for each changed or removed draft.');
		const full = folder + path;
		const bytes = new globalThis.TextEncoder().encode(local);
		if (incoming === null) {
			items.set(full, { name: full, size: bytes.length, file: bytes });
			paths.push(full);
		}
		edits.set(full, bytes);
		originals.set(full, incoming);
	}
	return { ...index, items, paths, edits, originals };
}
