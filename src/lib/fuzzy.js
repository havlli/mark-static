// Compare Unicode code points. Only branch at a mismatch and stop after at
// most two edits, so a keystroke never builds a full edit-distance matrix.
function matchLength(a, b, remaining, prefix, i = 0, j = 0) {
	const difference = a.length - i - (b.length - j);
	if (difference > remaining || (!prefix && difference < -remaining)) return;
	while (i < a.length && a[i] === b[j]) {
		i++;
		j++;
	}
	// Only the untyped suffix is free. Edits at the start still count.
	if (i === a.length || j === b.length) return j;
	if (!remaining) return;
	if (a[i] === b[j + 1] && a[i + 1] === b[j]) {
		const swapped = matchLength(a, b, remaining - 1, prefix, i + 2, j + 2);
		if (swapped !== undefined) return swapped;
	}
	return (
		matchLength(a, b, remaining - 1, prefix, i + 1, j + 1) ??
		matchLength(a, b, remaining - 1, prefix, i + 1, j) ??
		matchLength(a, b, remaining - 1, prefix, i, j + 1)
	);
}

export function withinEdits(a, b, remaining) {
	return matchLength(a, b, remaining, false) !== undefined;
}

// Keep identifiers intact across camel-case boundaries, even when the typo
// moves the capital letter. Use the spelling from the index for the lookup.
function letters(value) {
	return Array.from(value.normalize().replace(/[\s._-]/g, ''));
}

function correctedTerm(key, item, edits) {
	if (withinEdits(key, item.key, edits)) return item.term;
	if (item.term.includes(' ')) return;
	const length = matchLength(key, item.key, edits, true);
	if (length === undefined || length < 4) return;
	// Keep separators in the original spelling, e.g. client.sendMes.
	if (item.term.length === item.key.length) return item.term.slice(0, length);
	let prefix = '';
	for (const char of item.term) {
		if (letters(prefix + char).length > length) break;
		prefix += char;
	}
	return prefix.replace(/[._-]+$/, '');
}

const tokens = /(?:--)?[\p{L}\p{M}\p{N}]+(?:[._-][\p{L}\p{M}\p{N}]+)*/gu;
const searchable = /^(?:--)?[\p{L}\p{M}\p{N}]+(?:[\s._-][\p{L}\p{M}\p{N}]+)*$/u;
const maxQueryLength = 64;

function* spellings(value) {
	for (const token of value.match(tokens) ?? []) {
		yield token;
		// Also find a method in a qualified call such as client.sendMessage().
		if (/[._-]/.test(token)) yield* token.split(/[._-]/);
	}
}

// Group spellings by length and remember which pages can match each one.
// Generated API references often repeat the same text across many sections.
function* indexTerms(pages, byLength) {
	const terms = new Map();
	const fields = new Map();
	function getTerm(term) {
		let item = terms.get(term);
		if (!item) {
			item = { term, key: letters(term), pages: [] };
			terms.set(term, item);
			(byLength[item.key.length] ??= []).push(item);
		}
		return item;
	}
	function add(item, page) {
		if (item.pages.at(-1) !== page) item.pages.push(page);
	}
	function collect({ lower, parts }, page) {
		if (lower.length < 3) return;
		if (parts) {
			// Index both the API name and the words inside a camel-case heading.
			for (const part of parts) {
				if (part.length >= 3 && part.length <= maxQueryLength + 2) add(getTerm(part), page);
			}
			if (lower.length <= maxQueryLength + 2 && lower.includes(' ') && searchable.test(lower))
				add(getTerm(lower), page);
		}
		let items = fields.get(lower);
		if (!items) {
			items = [];
			for (const term of spellings(lower)) {
				if (term.length >= 3 && term.length <= maxQueryLength + 2) items.push(getTerm(term));
			}
			fields.set(lower, items);
		}
		for (const item of items) add(item, page);
	}
	for (const [i, page] of pages.entries()) {
		collect(page.title, i);
		collect(page.metadata, i);
		for (const section of page.sections) {
			collect(section.heading, i);
			collect(section.text, i);
			collect(section.code, i);
			yield;
		}
	}
}

export function createCorrections(pages) {
	const byLength = [];
	const pending = indexTerms(pages, byLength);
	// The dialog can build in idle slices. Finish any remaining work on
	// the first eligible miss so a partial index never changes the results.
	function prepare(deadline) {
		while (!pending.next().done) {
			if (deadline && deadline.timeRemaining() < 2) return false;
		}
		return true;
	}

	// Try the entire identifier and individual words, retaining the rest of the query.
	function* corrections(literal, edits) {
		if (literal.length > maxQueryLength || !/\p{L}/u.test(literal)) return;
		const phrase = literal.replace(/\(\)$/, '').replace(/\s+/g, ' ');
		const parts = phrase.split(' ');
		if (parts.length > 6 || !parts.every((part) => searchable.test(part))) return;
		const inputs = parts.length === 1 ? [phrase] : [phrase, ...parts];
		for (const [index, input] of inputs.entries()) {
			const key = letters(input);
			if (key.length < (edits === 1 ? 4 : 9) || !/\p{L}/u.test(input)) continue;
			prepare();
			// A prefix can occur in hundreds of identifiers on the same page.
			// Rank the page once for that spelling, regardless of completions.
			const candidates = new Map();
			for (let length = key.length - edits; length < byLength.length; length++) {
				for (const item of byLength[length] ?? []) {
					if (item.term.startsWith(input) && phrase === literal) continue;
					const term = correctedTerm(key, item, edits);
					if (!term) continue;
					if (!candidates.has(term)) candidates.set(term, new Set());
					const pages = candidates.get(term);
					for (const i of item.pages) pages.add(i);
				}
			}
			for (const [term, pages] of candidates) {
				const value = index === 0 ? term : parts.with(index - 1, term).join(' ');
				const sameSeparators = input.replace(/[^ ._-]/g, '') === term.replace(/[^ ._-]/g, '');
				yield { value, edits, sameSeparators, pages };
			}
		}
	}
	return { prepare, corrections };
}
