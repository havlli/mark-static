// Keep technical terms (including GET, set, not, flags and numbers) searchable.
const connectors = new Set(
	(
		'a an the and or of to from for with by on in into at as about ' +
		'i me my we our you your this that it its these those ' +
		'how what when where which who why can could should would do does did ' +
		'is are am was were be been being have has please'
	).split(' ')
);

export function focusQuery(value, english) {
	const literal = value.match(/^`([^`]+)`$/);
	if (literal) return { text: literal[1], literal: true };
	// Strip sentence punctuation even after a symbol (C++?, GET /?).
	// Punctuation-only lookups and backtick literals stay intact.
	const phrase = /[\p{L}\p{N}]/u.test(value) ? value.replace(/[?？!！.。]+$/u, '').trim() : value;
	const clean = phrase.replace(/[,，](?=\s)/g, ' ').trim();
	const words = clean.split(/\s+/);
	const terms = english ? words.filter((word) => !connectors.has(word.toLowerCase())) : words;
	const question =
		english && /^(?:how|what|can|could|when|where|why|which|should|do)\s/i.test(clean);
	if (question && terms.length > 1 && /^us(?:e|ing)$/i.test(terms[0])) terms.shift();
	// A phrase made up entirely of connectors is still searchable verbatim.
	if (!terms.length) return { text: clean, literal: true, phraseOnly: words.length > 1 };
	const text =
		terms
			.join(' ')
			.replace(/`([^`]+)`/g, '$1')
			.trim() || clean;
	return { text, phrase, spelling: question ? text : clean.replaceAll('`', '') };
}

// The prefix is a cheap candidate filter. Check the actual ending as well,
// so "files" can find "file" without matching "filter".
function inflection(word) {
	if (/^[a-z]{3,}ies$/.test(word)) return [word.slice(0, -3), 'y'];
	if (/^[a-z]{3,}s$/.test(word) && !word.endsWith('ss')) return [word.slice(0, -1), ''];
	if (/^[a-z]{4,}e$/.test(word)) return [word.slice(0, -1), 'ing'];
	if (/^[a-z]{4,}(ing|ed)$/.test(word)) {
		const stem = word.replace(/ing$|ed$/, '');
		if (stem.at(-2) === stem.at(-1)) return [stem.slice(0, -1), ''];
		return [stem, 'e'];
	}
	return [word];
}

// As the reader types, reuse candidate pages for words from the previous
// multi-word query. The cache is bounded by the query size.
export function createRanker(pages, english) {
	let previous = new Map();
	return function weighTerms(terms) {
		const current = new Map();
		const counts = new Uint8Array(pages.length);
		const keywords = [...new Set(terms)].map((word) => {
			const [stem, ending] = english ? inflection(word) : [word];
			// Inverse document frequency. A page counts only once even if it
			// repeats the word many times in its examples.
			const candidates =
				previous.get(stem) ?? Uint8Array.from(pages, (page) => page.searchText.includes(stem));
			current.set(stem, candidates);
			let frequency = 0;
			for (let i = 0; i < pages.length; i++) {
				counts[i] += candidates[i];
				frequency += candidates[i];
			}
			const weight = 1 + Math.log((pages.length + 1) / (frequency + 1));
			return { word, stem, ending, weight, required: /[\p{N}._-]/u.test(word) };
		});
		previous = current;
		const total = keywords.reduce((sum, term) => sum + term.weight, 0);
		for (const term of keywords) term.weight /= total;
		// A longer question can contain a word missing from the docs. Require
		// both words of a pair and at least three fifths of a longer query.
		return { keywords, counts, minimum: Math.ceil(keywords.length * 0.6) };
	};
}

function boundary(value, pos) {
	if (!pos || pos === value.length) return true;
	const left = value[pos - 1];
	const right = value[pos];
	return (
		!/[\p{L}\p{M}\p{N}]/u.test(left) ||
		!/[\p{L}\p{M}\p{N}]/u.test(right) ||
		(/[a-z]/.test(left) && /[A-Z]/.test(right))
	);
}

function occurrence({ lower, value }, { word, stem, ending }, start = 0) {
	let best;
	for (
		let pos = lower.indexOf(stem, start);
		pos !== -1;
		pos = lower.indexOf(stem, pos + stem.length)
	) {
		if (!boundary(value, pos) && /^[a-z0-9]/.test(word)) continue;
		let length = word.length;
		let quality;
		if (lower.startsWith(word, pos)) {
			quality = boundary(value, pos + length) ? 1 : 0.75;
		} else {
			if (ending === undefined) continue;
			length = stem.length;
			if (lower.startsWith(ending, pos + length)) length += ending.length;
			else if (ending !== 'e') continue;
			if (!boundary(value, pos + length)) continue;
			quality = 0.9;
		}
		if (!best || quality > best.quality) best = { quality, pos, length };
		if (quality === 1) break;
	}
	return best;
}

// On a long reference page the first mentions may be paragraphs apart.
// Advance the left edge of the window, keeping the excerpt in the best
// passage. Bound the work on repetitive text while the reader is typing.
function passage(field, hits, highlight) {
	let distance = Infinity;
	let best = highlight;
	for (let step = 0; step < 16; step++) {
		let left = hits[0];
		let right = left.pos;
		for (const hit of hits) {
			if (hit.pos < left.pos) left = hit;
			right = Math.max(right, hit.pos);
		}
		if (right - left.pos < distance) {
			distance = right - left.pos;
			best = { ...highlight };
			if (distance <= 40) break;
		}
		const next = occurrence(field, left.term, left.pos + left.length);
		if (!next) break;
		Object.assign(left, next);
	}
	return { distance, best };
}

// A page title or tag gives context to every section. Body terms must
// come from the same section, never from unrelated parts of the page.
export function pageContext(page, keywords) {
	return keywords.map((term) => ({
		...term,
		title: occurrence(page.title, term)?.quality ?? 0,
		meta: occurrence(page.metadata, term)?.quality ?? 0
	}));
}

export function rankSection(section, context, minimum) {
	let strength = 0;
	let matched = 0;
	const prose = [];
	let code = 0;
	let headings = 0;
	let pageOnly = true;
	let highlight;
	let priority = 0;
	for (const term of context) {
		const heading = occurrence(section.heading, term)?.quality ?? 0;
		const text = occurrence(section.text, term);
		const example = occurrence(section.code, term);
		const local = Math.max(heading * 2, text?.quality ?? 0, (example?.quality ?? 0) * 0.8);
		const evidence = Math.max(local, term.title * 1.8, term.meta);
		if (!evidence) {
			if (term.required) return;
			continue;
		}
		matched++;
		strength += term.weight * (evidence + (local ? term.title * 0.6 : 0));
		if (local) pageOnly = false;
		if (heading && (heading === 1 || term.title)) headings++;
		if (text) prose.push({ ...text, term });
		if (example) code++;
		const hit = text ?? example;
		if (hit && hit.quality * term.weight > priority) {
			priority = hit.quality * term.weight;
			highlight = text ? prose.at(-1) : example;
			highlight.field = text ? section.text : section.code;
		}
	}
	if (matched < minimum) return;
	const complete = matched === context.length;
	let nearby = 0;
	if (prose.length > 1) {
		const { distance, best } = passage(section.text, prose, highlight);
		nearby = 1 / (1 + distance / 80);
		highlight = best;
	}
	const together = prose.length === matched ? 4 : code === matched ? 2 : 0;
	const compact = headings > 1 ? headings / Math.max(headings, section.heading.parts.length) : 0;
	// Field strength and coverage are the main signals. A compact heading
	// or a short passage breaks ties between otherwise similar matches.
	const score =
		16 * strength +
		(6 * matched) / context.length +
		(complete ? 2 : 0) +
		together +
		7 * nearby +
		8 * compact;
	return { score: Math.min(score, 50), highlight, partial: !complete, pageOnly };
}
