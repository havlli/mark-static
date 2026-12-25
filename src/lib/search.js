import { createCorrections, withinEdits } from './fuzzy.js';
import { createRanker, focusQuery, pageContext, rankSection } from './relevance.js';

// Keep the flat text and page metadata available to existing theme overrides.
// In the browser we only reconstruct them when the edition's sections arrive.
export function searchBody(sections) {
	return sections
		.flatMap(({ title, text, code }) => [title, text, code])
		.filter(Boolean)
		.join(' ');
}

export function createSearchEntry(page, sections) {
	const breadcrumb = page.breadcrumb.map((item) => item.title);
	return {
		id: page.id,
		edition: page.edition,
		title: page.title,
		section: breadcrumb[0] || page.title,
		category: breadcrumb.at(-2) ?? '',
		subcategory: page.title,
		breadcrumb,
		description: page.description,
		tags: page.tags,
		route: page.route,
		headings: page.headings,
		sections,
		searchText: [
			...breadcrumb,
			page.description,
			...page.tags,
			page.searchText ?? searchBody(sections)
		]
			.filter(Boolean)
			.join(' ')
	};
}

function words(value) {
	return value
		.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
		.toLowerCase()
		.replace(/[\s._-]+/g, ' ')
		.trim();
}

function field(value) {
	return { value, lower: value.toLowerCase() };
}

function heading(value) {
	const normalized = words(value);
	const lower = value.toLowerCase();
	return {
		value,
		lower,
		words: normalized,
		tokens: lower.split(/\s+/),
		parts: normalized.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
	};
}

function makeQuery(original, correction) {
	const value = correction?.value ?? original;
	const literal = value.toLowerCase();
	const terms = literal.split(/[\s-]+/).filter(Boolean);
	const normalized = words(value);
	return {
		original,
		correction,
		literal,
		words: normalized,
		terms,
		keywords: terms.length > 1 && normalized.includes(' ') ? normalized.split(' ') : undefined,
		method: literal.match(/\.([^\s.]+)$/)?.[1]
	};
}

function coverage(tokens, terms) {
	if (terms.length > tokens.length || !terms.every((word) => tokens.includes(word))) return 0;
	return terms.length / tokens.length;
}

function titleRank(title, query) {
	if (title.lower === query.verbatim) return 113;
	// A connector can be part of an identifier (e.g. "on request").
	if (query.phrase) {
		if (title.lower === query.phrase.literal) return 112;
		if (title.words === query.phrase.words) return 111;
		if (title.lower.startsWith(query.phrase.literal)) return 89;
	}
	if (title.lower === query.literal) {
		if (!query.correction) return title.value === query.original ? 110 : 100;
		// Prefer a spelling that preserves the reader's separators and case.
		if (!query.correction.sameSeparators) return 90;
		return withinEdits([...query.original], [...title.value], query.correction.edits) ? 110 : 100;
	}
	if (query.words && title.words === query.words) return 90;
	// All keywords in one heading beat a partial phrase or a mention in
	// prose. Prefer a tighter heading when several contain the same words.
	if (query.keywords) {
		const literal = coverage(title.tokens, query.terms);
		if (literal) return 82 + 6 * literal;
		const split = coverage(title.parts, query.keywords);
		if (split) return 80 + 6 * split;
	}
	if (title.lower.startsWith(query.literal)) {
		const base = query.correction?.sameSeparators === false ? 78 : 79;
		return base + query.literal.length / title.lower.length;
	}
	if (title.lower.includes(query.literal)) return 70;
	if (query.words && title.words.includes(query.words)) return 60;
	if (
		query.keywords &&
		query.keywords.length <= title.parts.length &&
		query.keywords.every((word) => title.parts.some((token) => token.startsWith(word)))
	)
		return 55 + query.keywords.length / title.parts.length;
	return 0;
}

// Return plain text pieces. Even examples containing markup are rendered as text.
function excerpt(source, query, highlight) {
	const { value, lower } = source;
	const match = [query.literal, ...query.terms].find((part) => lower.includes(part));
	const offset = highlight?.pos ?? (match ? lower.indexOf(match) : 0);
	const length = highlight?.length ?? match?.length ?? 0;
	// Prefer a complete introduction when the match already fits. For long
	// passages, keep a little context and avoid cutting through nearby words.
	let start = offset + length <= 165 ? 0 : Math.max(0, offset - 54);
	if (start > 0) {
		const space = value.indexOf(' ', start);
		if (space !== -1 && space < offset) start = space + 1;
	}
	let end = start + 165;
	if (end < value.length) {
		const space = value.lastIndexOf(' ', end);
		if (space >= Math.max(offset + length, end - 24)) end = space;
	}
	return {
		before: (start ? '…' : '') + value.slice(start, offset),
		match: value.slice(offset, Math.min(end, offset + length)),
		after: value.slice(offset + length, end).trimEnd() + (end < value.length ? '…' : '')
	};
}

const codeKeywordRank = 20;

// Prefer terms in the same field, then in one section, then matches that
// also need the page title or breadcrumb. Never combine unrelated sections.
function keywordRank(page, section, terms) {
	let allText = true;
	let allCode = true;
	let local = true;
	for (const term of terms) {
		const prose = section.text.lower.includes(term);
		const example = section.code.lower.includes(term);
		allText &&= prose;
		allCode &&= example;
		if (prose || example || section.heading.lower.includes(term)) continue;
		if (!page.title.lower.includes(term) && !page.metadata.lower.includes(term)) return 0;
		local = false;
	}
	if (allText) return 35;
	if (allCode) return codeKeywordRank;
	return local ? 15 : 10;
}

function sectionMatch(page, section, query, context, bestScore) {
	const { heading, text, code } = section;
	let score = titleRank(heading, query);
	const inText = text.lower.includes(query.literal);
	const inCode = code.lower.includes(query.literal);
	// Prefer a method's own section over examples calling it on other pages.
	if ((inText || inCode) && query.method && heading.lower.startsWith(query.method))
		score = Math.max(score, query.method === heading.lower ? 85 : 75);
	if (score) return { score, source: text.value ? text : code };
	if (bestScore > 50) return;

	const source = inCode && !inText ? code : text;
	if (context) {
		const match = rankSection(section, context, query.weighted.minimum);
		if (!inText && !inCode) {
			if (match) return { ...match, source: match.highlight?.field ?? source };
			return;
		}
		// Prefer a literal phrase without losing the relative relevance of
		// two passages that both contain it.
		score = Math.max(match?.score ?? 0, inText ? 40 : 25);
		return { score, source };
	}
	// Keep literal phrases intact for excerpts, even in code samples.
	if (inText || inCode) return { score: inText ? 40 : 25, source };
	if (query.phraseOnly || query.terms.length < 2) return;

	// Corrections and long or quoted queries must match every term.
	score = keywordRank(page, section, query.terms);
	if (score) return { score, source: score === codeKeywordRank || !text.value ? code : text };
}

function bestMatch(page, query, index) {
	const { entry, title, metadata, sections } = page;
	let context;
	if (query.weighted) {
		const { counts, minimum, keywords } = query.weighted;
		if (counts[index] < minimum) return;
		context = pageContext(page, keywords);
	} else if (query.keywords && entry.searchText) {
		if (!query.keywords.every((word) => page.searchText.includes(word))) return;
	}
	const titleScore = titleRank(title, query);
	let best = {
		score: titleScore || (metadata.lower.includes(query.literal) ? 45 : 0),
		source: page.summary
	};
	let destination;
	for (const section of sections) {
		const match = sectionMatch(page, section, query, context, best.score);
		if (!match || match.score < best.score) continue;
		// Prefer a page's title anchor on a tie, keeping the page URL for an H1.
		if (
			match.score === best.score &&
			(destination || !section.id || section.id !== page.titleAnchor)
		)
			continue;
		best = match;
		destination = match.pageOnly ? undefined : section;
	}
	if (!best.score) return;
	const fragment = destination?.id;
	return {
		score: best.score,
		entry,
		route: fragment ? entry.route + '#' + encodeURIComponent(fragment) : entry.route,
		heading: destination?.heading.value,
		snippet: excerpt(best.pageOnly ? page.summary : best.source, query, best.highlight),
		...(best.partial && { partial: true })
	};
}

function preparePage(entry) {
	const titleHeading = entry.headings?.find((item) => item.title === entry.title);
	return {
		entry,
		searchText: (entry.searchText ?? searchBody(entry.sections)).toLowerCase(),
		title: heading(entry.title),
		titleAnchor: titleHeading?.depth > 1 ? titleHeading.id : undefined,
		summary: field(entry.description || entry.sections.find((part) => part.text)?.text || ''),
		metadata: field([entry.description, ...entry.tags, ...entry.breadcrumb.slice(0, -1)].join(' ')),
		sections: entry.sections.map((part) => ({
			id: part.id,
			heading: heading(part.title),
			text: field(part.text),
			code: field(part.code)
		}))
	};
}

// Normalize once per edition. Keep one best destination per page, with the
// original navigation order as a stable tiebreaker.
export function createSearch(index, locale = 'en') {
	const pages = index.map(preparePage);
	const english = /^en(?:-|$)/i.test(locale);
	const weighTerms = createRanker(pages, english);
	const { corrections, prepare } = createCorrections(pages);
	function search(value) {
		const trimmed = value.trim();
		if (!trimmed) return index.map((entry) => ({ entry, route: entry.route }));
		const { text, spelling = text, phrase, literal, phraseOnly } = focusQuery(trimmed, english);
		const query = makeQuery(text);
		query.phraseOnly = phraseOnly;
		if (text !== trimmed) query.verbatim = trimmed.toLowerCase();
		if (phrase && phrase !== text) query.phrase = makeQuery(phrase);
		const terms = query.literal.split(/\s+/);
		if (!literal && terms.length >= 2 && terms.length <= 12) {
			query.weighted = weighTerms(terms);
		}
		const direct = pages.map((page, i) => bestMatch(page, query, i)).filter(Boolean);
		direct.sort((a, b) => b.score - a.score);
		if (phraseOnly || direct.some((match) => !match.partial)) return direct;

		// Keep only the nearest spellings that actually match the full query.
		// Reuse the same section ranking, excerpts and navigation tiebreaker.
		const matches = [];
		for (const edits of [1, 2]) {
			for (const correction of corrections(spelling.toLowerCase(), edits)) {
				const candidate = makeQuery(spelling, correction);
				for (const i of correction.pages) {
					const match = bestMatch(pages[i], candidate);
					if (match && (!matches[i] || match.score > matches[i].score))
						matches[i] = { ...match, fuzzy: true };
				}
			}
			if (matches.length) break;
		}
		const corrected = matches.filter(Boolean).sort((a, b) => b.score - a.score);
		// A spelling guess in incidental prose should not displace a relevant
		// passage. A corrected title or heading is stronger evidence.
		if (direct.length && (!corrected.length || corrected[0].score <= 50)) return direct;
		return corrected;
	}
	search.prepare = prepare;
	return search;
}
