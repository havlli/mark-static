import { escapeHtml } from '../lib/markdown/blocks.js';
import { checkoutAdvice, count, reviewSummary } from './reader-review-text.js';

// Keep the executable part constant. A reviewer can send back only marked
// rows and fixed decisions. Search terms and hidden project state stay out.
const checklist = String.raw`
const find = document.getElementById('find');
const group = document.getElementById('group');
const pending = document.getElementById('pending');
const save = document.getElementById('save');
const progress = document.getElementById('progress');
const sections = Array.from(document.querySelectorAll('section'), section => {
	const title = section.querySelector('h2').textContent;
	const rows = Array.from(section.querySelectorAll('article'), item => {
		const choice = item.querySelector('input, select');
		const label = item.querySelector('code').textContent;
		const search = (title + ' ' + item.querySelector('div').textContent).toLowerCase();
		return {item, choice, label, search};
	});
	return {section, title, rows};
});

function decision(choice) {
	return choice.type === 'checkbox' ? (choice.checked ? 'Checked' : '') : choice.value;
}

function filter() {
	const query = find.value.trim().toLowerCase();
	let total = 0, reviewed = 0, visible = 0;
	for (const {section, rows} of sections) {
		const start = visible;
		for (const {item, choice, search} of rows) {
			total++;
			const done = !!decision(choice);
			if (done) reviewed++;
			item.hidden = (group.value && section.id !== group.value) ||
				(pending.checked && done) || !search.includes(query);
			if (!item.hidden) visible++;
		}
		section.hidden = visible === start;
	}
	progress.textContent = reviewed + ' of ' + total + ' reviewed · ' + visible + ' shown';
	save.disabled = !reviewed;
}

save.addEventListener('click', () => {
	const lines = ['mark-static migration decisions', 'Check these recommendations against the current files.'];
	for (const {title, rows} of sections) {
		const entries = [];
		for (const {choice, label} of rows) {
			const verdict = decision(choice);
			if (verdict) entries.push(verdict + ' · ' + label);
		}
		if (entries.length) lines.push('', title, ...entries);
	}
	const link = document.createElement('a');
	link.download = 'mark-static-decisions.txt';
	link.href = URL.createObjectURL(new Blob([lines.join('\n') + '\n'], {type: 'text/plain;charset=utf-8'}));
	link.click();
	setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});
find.addEventListener('input', filter);
document.addEventListener('change', filter);
filter();`;

const style = `
* { box-sizing: border-box }
body { margin: auto; max-width: 62rem; padding: 2rem 4%; color: #192b36; background: #f7f9fa; font: 1rem/1.5 system-ui, sans-serif; overflow-wrap: anywhere }
h1, h2, p { margin: .5rem 0 }
h1 { font-size: clamp(1.75rem,5vw,2.4rem); letter-spacing: -.035em }
h2 { font-size: 1.15rem }
header small { color: #056757; font-weight: 650 }
p, summary { color: #425763 }
aside, section, nav { margin-top: 1.25rem; padding: 1rem; border: 1px solid #d5dfe2; background: white; border-radius: .75rem }
nav, article { display: flex; align-items: center; flex-wrap: wrap; gap: .75rem }
nav { box-shadow: 0 3px 14px #192b3610 }
aside { background: #eaf5f2 }
article { padding: .8rem 0; border-top: 1px solid #dfe6e9 }
article div { flex: 1 1 20rem; min-width: 0 }
code { font: .9rem/1.55 ui-monospace, monospace }
label, input, select, button { font: inherit; max-width: 100% }
label, button, select, summary { cursor: pointer }
input, select, button { border: 1px solid #81959e; padding: .55rem; background: white; color: inherit; border-radius: .4rem; min-height: 2.75rem }
input[type=checkbox] { width: 1.25rem; height: 1.25rem; min-height: 0; vertical-align: middle; accent-color: #056757 }
input[type=search] { flex: 1 1 13rem }
button { margin-left: auto; padding-inline: 1rem; color: white; background: #056757; font-weight: 600 }
button:disabled { background: #546870; cursor: default }
:focus-visible { outline: 3px solid #1964a8; outline-offset: 3px }
[hidden] { display: none }
@media (min-width: 50rem) and (min-height: 36rem) { nav { position: sticky; top: .5rem } article { scroll-margin-top: 11rem } }
@media print { nav { display: none } article { break-inside: avoid } }
`;

// Render only the same allowlisted fields as the text report. There is no
// embedded site, serialized source object, remote asset or reader script.
export function reviewHtml(review) {
	const nonce = globalThis.crypto.getRandomValues(new Uint32Array(4)).join('');
	const sections = [],
		options = [];
	let number = 0;
	function row(label, matches) {
		const id = 'row-' + ++number;
		const control = matches
			? `<select aria-labelledby="${id}"><option value="">Decide…</option><option>Approve</option><option>Request changes</option><option>Defer</option></select>`
			: `<label><input type="checkbox" aria-describedby="${id}"> Checked</label>`;
		const details = matches?.length
			? `<details><summary>Inspect all matches</summary><ul>${matches
					.map(
						({ source, before, after, count }) =>
							'<li><code>' +
							escapeHtml(`${source} · ${before} → ${after} × ${count}`) +
							'</code></li>'
					)
					.join('')}</ul></details>`
			: '';
		return `<article><div><code id="${id}">${escapeHtml(label)}</code>${details}</div>${control}</article>`;
	}
	function section(title, rows, advice = '') {
		if (!rows.length) return;
		const id = 'group-' + sections.length;
		options.push(`<option value="${id}">${escapeHtml(title)}</option>`);
		sections.push(
			`<section id="${id}"><h2>${escapeHtml(title)}</h2>${advice ? '<p>' + escapeHtml(advice) + '</p>' : ''}${rows.join('')}</section>`
		);
	}
	for (const [title, rules] of [
		['Suggested repairs', review.suggested],
		['Approved reader repairs', review.applied]
	])
		section(
			title,
			rules.map((rule) =>
				row(
					`${rule.stale ? 'Approval paused · ' : ''}${rule.from} → ${rule.to} · ${count(rule.count, 'link')} to ${count(rule.pages, 'page')}`,
					rule.matches
				)
			),
			'Confirm the destination and version for each prefix.'
		);
	for (const group of [...review.problems, ...review.unsupported]) {
		section(
			group.kind + ' × ' + group.count,
			group.items.map(({ source, target, count }) =>
				row(source + (target ? ' → ' + target : '') + ' × ' + count)
			),
			group.advice
		);
	}
	section(
		'Old page bookmarks',
		review.bookmarks.map(({ old, path, current }) =>
			row(`${old} · ${path} → ${current === null ? 'Missing page' : current || 'Matched'}`)
		)
	);
	section(
		'Reader pages',
		review.pages.map(({ source, bookmark, headings, codeBlocks, externalLinks }) =>
			row(
				[
					source,
					bookmark || 'Withheld',
					count(headings, 'section'),
					count(codeBlocks, 'code block'),
					count(externalLinks, 'external link')
				].join(' · ')
			)
		),
		'Check published URLs, section bookmarks and external links separately.'
	);
	section(
		'Local images',
		review.images.map(({ path, sources }) => row(path + ' · Used by ' + sources.join(', ')))
	);
	const advice = checkoutAdvice(review);
	return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Migration review · mark-static</title>
<style nonce="${nonce}">${style}</style></head>
<body><header><small>mark-static · Offline review</small>
<h1>Migration review</h1>
<strong>${escapeHtml(reviewSummary(review))}</strong>
<p>Check each item and recommend repair decisions. Download your decisions before closing this file. The download includes every marked item, even when filtered. Your choices stay local and leave the project unchanged.</p>
<p>Check filenames and local paths before sharing. Page text, external addresses and query strings are omitted.</p></header>
${advice ? '<aside><strong>Check neighboring folders</strong><p>' + escapeHtml(advice.priority + ' ' + advice.detail) + '</p><code>' + escapeHtml(advice.command) + '</code></aside>' : ''}
<noscript>Enable JavaScript to filter items and download your decisions.</noscript>
<nav aria-label="Review controls">
<input type="search" id="find" aria-label="Search paths and findings" placeholder="Search paths and findings" autocomplete="off">
<select id="group" aria-label="Filter by category"><option value="">All categories</option>${options.join('')}</select>
<label><input type="checkbox" id="pending"> Pending only</label>
<output id="progress"></output><button type="button" id="save" disabled>Download decisions (.txt)</button>
</nav>
<main>${sections.join('')}</main>
<script nonce="${nonce}">${checklist}</script></body></html>`;
}
