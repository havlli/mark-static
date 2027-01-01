import { cutoverReview, firstRecovery, importWarning, trialResult } from './import-report.js';
import { actions } from '../../../scripts/link-suggestions.mjs';
import { escapeHtml } from '../markdown/blocks.js';
import { groupTargets, issueSummary, labels } from '../preview.js';

export const selectionFile = 'mark-static-review.js';

function count(n, label) {
	return n + ' ' + label + (n === 1 ? '' : 's');
}

function repeats(n) {
	return n > 1 ? ' × ' + n : '';
}

function key(source, { kind, url }) {
	return JSON.stringify([source, kind === 'repository' ? 'link' : kind, url]);
}

function nextStep(issue, link, base, option) {
	const suggestion = link?.suggestion;
	const manual = link
		? `<small>Manual repair · <code>--repair-link ${link.id}=destination</code></small>`
		: '';
	if (!suggestion) {
		if (option) return manual;
		const kind = /\{[{%][^{}]*[%}]\}/.test(issue.url) ? 'template' : issue.kind;
		return `<div>${escapeHtml(link?.action ?? actions[kind] ?? 'Check the destination in the source.')}</div>${manual}`;
	}
	const { to, href, id, evidence, pageOnly } = suggestion;
	const destination = escapeHtml(base + (href ?? to));
	return `<div class="proposal">
<div id="proposal-${id}"><strong>${pageOnly ? 'Page only' : 'Suggested destination'}</strong> · <a href="${destination}" target="_blank" rel="noopener"><code><bdi>${escapeHtml(to)}</bdi></code></a>
<div>${escapeHtml(evidence)}</div></div>
<label class="controls"><input type="checkbox" name="repair" value="${id}" aria-describedby="proposal-${id}"> ${pageOnly ? 'Use page without section' : 'Include repair'}${issue.count > 1 ? ' for all ' + issue.count + ' occurrences' : ''}</label>
</div>${manual}`;
}

function recoveryAdvice(recovery, folder) {
	if (!recovery) return '';
	if (recovery.unavailable)
		return '<p>Project recovery could not be checked. Run <code>mark-static import</code> on the selected folder with <code>--dry-run</code> to inspect the cause.</p>';
	const notes = [];
	const { checkout } = recovery.guidance ?? {};
	if (checkout) {
		const flags =
			'--repository ../upstream' + (checkout.flag ? ' ' + escapeHtml(checkout.flag) : '');
		notes.push(`<h2 id="checkout">Recover from the original repository</h2>
<p>${escapeHtml(checkout.hint)}</p>
<p>Replace <code>../upstream</code> with a trusted checkout of the same release. ${checkout.flag ? 'Confirm the original GitHub folder before running these commands.' : 'If several manuals match, choose the original folder from the listed <code>--repository-path</code> options.'}</p>
<code>npx mark-static import ${folder} ${flags} --dry-run</code>
<p>Check added files and external links, then rebuild the review before choosing repairs.</p>
<code>npx mark-static build ${folder} --review ${flags}</code>`);
	}
	const recovered = [
		[recovery.examples, 'example file'],
		[recovery.images, 'image'],
		[recovery.documents, 'project document'],
		[recovery.python, 'Python API reference'],
		[recovery.links, 'repository link']
	]
		.filter(([n]) => n)
		.map(([n, name]) => count(n, name));
	if (recovery.matched || recovered.length) {
		notes.push(`<h2>Repository recovery</h2>
<p>${recovered.length ? 'The import found ' + recovered.join(', ') + '.' : 'The documentation matches the supplied checkout.'}
${recovery.links ? 'These links open external source files or directories. Check reader access and the target version before publishing.' : ''}
${recovery.matched ? 'Keep the same checkout and repository options when importing.' : 'Keep the original source files available when building.'}</p>`);
	}
	if (recovery.mirror)
		notes.push(
			`<p>For remaining template markers, compare rendered Markdown from the same release with <code>mark-static import ${folder} --generated-docs ../rendered --dry-run</code>. Inspect the generated sections before saving.</p>`
		);
	if (recovery.mdxConflict)
		notes.push(
			`<p>The static MDX trial failed. Run <code>mark-static import ${folder} --static-mdx --dry-run</code> to inspect the conflict before including these files.</p>`
		);
	return notes.join('\n');
}

function code(value) {
	return '<code><bdi>' + escapeHtml(value) + '</bdi></code>';
}

function cutoverDetails({ urls, bookmarks, steps }, historical, base, folder) {
	const test = (path) => base + path.replace(/(#|$)/, '?cutover=1$1');
	const rows = bookmarks.map(({ from, to, status }) => {
		const old =
			status === 'proposed' ? code(from) : `<a href="${escapeHtml(test(from))}">${code(from)}</a>`;
		return `<tr><td>${old}</td><td><a href="${escapeHtml(base + to)}">${code(to)}</a></td><td>${status}</td></tr>`;
	});
	const advice = urls.proposed
		? `<p>Preview the redirects with <code>mark-static import ${folder}${historical.sitemap ? ' --sitemap &lt;file&gt;' : ''} --accept-redirects --dry-run</code>. Keep your previous config and build so you can restore them.</p>`
		: '';
	return `<div id="cutover">
<h2>Cutover checklist</h2>
<details${urls.unresolved || urls.proposed ? ' open' : ''}><summary>Old URLs · ${urls.covered} covered · ${urls.proposed} proposed · ${urls.unresolved} unresolved</summary>
${rows.length ? `<table><thead><tr><th>Old path</th><th>Destination</th><th>Status</th></tr></thead><tbody>${rows.join('')}</tbody></table>` : '<p>No matching paths were found.</p>'}
${urls.covered ? '<p>Open a covered old path to try it in this build. Check that the destination keeps <code>?cutover=1</code> and opens the expected section. The staging host still needs to be tested separately.</p>' : ''}
${urls.unresolved ? `<p>${historical.conflicts} conflicts and ${historical.unmapped} unmatched entries. Inspect the local inventory before approving redirects.</p>` : ''}
${advice}
<p>Compare additional old URLs with <code>mark-static import ${folder} --sitemap &lt;file&gt; --json</code>.</p></details>
<ol>${steps.map((step) => '<li>' + escapeHtml(step) + '</li>').join('')}</ol>
</div>`;
}

function sourceReferences(comparison, base) {
	const pages = comparison.filter((page) => page.sourceLinks);
	if (!pages.length) return '';
	const rows = pages.map(({ route, source, sourceLinks, sourceReferences }) => {
		const examples = (sourceReferences ?? []).map(
			({ kind, path, count }) => kind + ' ' + code(path) + repeats(count)
		);
		return `<tr><td><a href="${escapeHtml(base + route)}">${code(source)}</a></td><td>${sourceLinks}</td><td>${examples.join('<br>') || 'Inspect the page'}</td></tr>`;
	});
	return `<details open><summary>Still on the original site · ${count(pages.length, 'page')}</summary>
<p>Check links and images in these rendered pages. Examples show up to 20 public paths per page and omit query strings.</p>
<table><thead><tr><th>Open page</th><th>Uses</th><th>Original paths</th></tr></thead><tbody>${rows.join('')}</tbody></table>
</details>`;
}

function recommendation(recovery, choices) {
	const first = firstRecovery(recovery?.guidance, recovery?.options ?? [], choices);
	if (!first) return '';
	const { checkout, item, id, trial, occurrences } = first;
	if (checkout) {
		const where = checkout.folder
			? ', including ' + checkout.occurrences + ' under ' + code(checkout.folder)
			: '';
		const tested = recovery.guidance.repairTrial;
		const rule = tested && recovery.options.find((item) => item.id === tested.id);
		const alternative = rule
			? `<br><a href="#proposal-${rule.id}">URL prefix for ${count(rule.occurrences, 'link')}</a> · ${trialResult(tested)}`
			: '';
		return `<p><a href="#checkout">Try the matching checkout first</a> · Estimated scope of ${count(checkout.errors, 'error')}${where}. Run the import preview to measure the result.${alternative}</p>`;
	}
	const action =
		item.setting === 'urlPrefixes'
			? 'Review the URL prefix first'
			: item.kind === 'heading'
				? 'Review the suggested heading first'
				: item.suggestion
					? 'Review the suggested destination first'
					: 'Review the project option first';
	const result = trial
		? trialResult(trial)
		: 'Estimated scope · ' + count(occurrences, 'reference');
	const mapping =
		item.setting === 'urlPrefixes'
			? `<br>${code(item.from)} → ${code(item.to)} · ${count(occurrences, 'link')}`
			: '';
	return `<p><a href="#proposal-${id}">${action}</a> · ${result}. Check the destination before approving.${mapping}</p>`;
}

function migrationComparison(inventory, recovery, base, choices, folder) {
	if (!inventory) return '';
	const { comparison, download, omitted, singleFile, errors, warnings } = inventory;
	const warning = importWarning(download);
	const banner = warning ? `<p class="attention"><strong>${escapeHtml(warning)}</strong></p>` : '';
	if (!comparison?.length) return banner;
	const before = recovery?.initialIssues;
	const pages = comparison.length;
	const cutover = cutoverReview(inventory, recovery?.historical);
	const { references, local, external: remote } = cutover.images;
	const links = comparison.reduce((total, page) => total + page.externalLinks, 0);
	const { source, rendered, matched } = cutover.code;
	const differences = source !== matched || rendered !== matched;
	const imported = download && !download.invalid;
	const skipped = Object.entries(download?.skippedByReason ?? {}).map(
		([reason, total]) => total + ' · ' + escapeHtml(reason)
	);
	const reasons = [...Map.groupBy(omitted, (item) => item.reason)].map(
		([reason, entries]) => `<b>${entries.length}</b> ${escapeHtml(reason)}`
	);
	const rows = comparison.map((page) => {
		const {
			route,
			source,
			code: blocks,
			images,
			remoteImages,
			sourceLinks,
			externalLinks,
			imageReferences
		} = page;
		const changed = blocks.source !== blocks.matched || blocks.rendered !== blocks.matched;
		const notes = [
			remoteImages && count(remoteImages, 'external image'),
			externalLinks && count(externalLinks, 'external link'),
			sourceLinks && sourceLinks + ' on original site',
			changed && 'Compare code',
			page.codeWarnings?.length &&
				'Check original code ' +
					(page.codeWarnings.length === 1 ? 'block ' : 'blocks ') +
					page.codeWarnings.join(', '),
			imageReferences !== images && 'Check images'
		].filter(Boolean);
		return `<tr><td>${code(source)}${page.downloaded === false ? ' · added locally' : ''}</td>
<td><a href="${escapeHtml(base + route)}">${code(route)}</a>${notes.length ? `<small>${notes.join(' · ')}</small>` : ''}</td>
<td>${imageReferences} → ${images}</td>
<td>${blocks.source} → ${blocks.rendered}</td></tr>`;
	});
	return `<div class="migration">
<h2>Migration comparison</h2>
<p>${singleFile ? 'Single Markdown file' : recovery?.frameworks?.length ? recovery.frameworks.map(escapeHtml).join(' · ') : 'Markdown folder'} → static documentation</p>
${banner}
${imported ? `<p><strong>${download.kind === 'html' ? 'HTML import' : download.kind === 'website' ? 'Website download' : 'GitHub download'}</strong> · ${count(download.pages, 'page')} · ${count(download.images, 'image file')} · ${download.skippedCount} skipped. ${download.pages - download.missingPages} of ${download.pages} downloaded pages included.</p>` : ''}
${skipped.length ? `<details><summary>Skipped at download</summary><p>${skipped.join('<br>')}</p></details>` : ''}
<table class="overview"><thead><tr><th>Measure</th><th>Source</th><th>This build</th></tr></thead><tbody>
<tr><th>Pages</th><td>${pages + omitted.length} selected</td><td>${pages} included · ${omitted.length} omitted</td></tr>
<tr><th>Images</th><td>${count(references, 'reference')}</td><td>${local} local · ${remote} external</td></tr>
<tr><th>Code blocks</th><td>${source} in Markdown</td><td>${rendered} rendered · ${matched} matched</td></tr>
<tr><th>Issues</th><td>${before ? count(before.errors, 'error') + ' · ' + count(before.warnings, 'warning') : 'No baseline'}</td><td>${count(errors, 'error')} · ${count(warnings, 'warning')}</td></tr>
</tbody></table>
${errors ? recommendation(recovery, choices) : ''}
${recovery?.guidance?.checkoutTrial ? '<p>' + trialResult(recovery.guidance.checkoutTrial, true) + '</p>' : ''}
${reasons.length ? `<p><strong>Omitted</strong> · ${reasons.join(' · ')}. Run <code>mark-static import ${folder} --json</code> locally to see excluded filenames.</p>` : ''}
${links || remote ? `<p>${count(links, 'external link')} and ${count(remote, 'external image')} depend on other sites. Check their availability before sharing.</p>` : ''}
${download?.code?.blocks ? `<p>Website conversion · ${count(download.code.blocks, 'code block')} · ${download.code.reconstructed} reconstructed · ${count(download.code.warnings, 'warning')}. Compare the original formatting with the imported Markdown.</p>` : ''}
<details${differences ? ' open' : ''}><summary>Compare ${count(pages, 'included page')}${differences ? ' · Check code differences' : ''}</summary>
<p>Image and code counts run from Markdown to rendered page. Code matching checks block text and indentation, allowing one final line break. Generated examples and custom directives can change the counts.</p>
<table><thead><tr><th>Source file</th><th>Open page</th><th>Images</th><th>Code</th></tr></thead><tbody>${rows.join('')}</tbody></table>
</details>
${sourceReferences(comparison, base)}
${singleFile ? '' : cutoverDetails(cutover, recovery?.historical, base, folder)}
</div>`;
}

function describeOption(item, base) {
	const { setting, from, to, source, occurrences, evidence } = item;
	if (setting === 'staticMdx')
		return `<strong>Include MDX as static Markdown</strong>
<div>Include ${count(item.sources.length, 'published MDX file')}. JSX components will not run.</div>
<div>Import trial using default settings · ${count(item.before, 'error')} before · ${count(item.errors, 'error')} and ${count(item.warnings, 'warning')} with MDX</div>
<details><summary>Review included files</summary>${item.sources.map(code).join('<br>')}</details>`;
	if (setting === 'generatedDocs')
		return `<strong>Reconstruct generated sections</strong> · ${code(source)}
<div>${evidence.map(escapeHtml).join(' · ')}</div>
<div>Save a static snapshot for this page. Check its content after rebuilding, especially any interactive examples.</div>`;
	const hosted = setting === 'externalLinks';
	const title = hosted
		? item.hostedApi
			? 'Hosted API reference'
			: 'External link mapping'
		: to === '/'
			? 'Remove a URL prefix'
			: 'Replace a URL prefix';
	const target = hosted
		? `<a href="${escapeHtml(to)}" rel="noopener noreferrer" target="_blank">${code(to)}</a>`
		: code(to);
	const caution = !hosted
		? 'This rule also covers future missing links under this prefix. Check that the version, pages and sections match before saving.'
		: 'Unverified HTTPS destination. Check the page and section before publishing.' +
			(from.endsWith('/*')
				? ' This also forwards future missing paths, queries and fragments under this prefix.'
				: '');
	const examples = (item.examples ?? [])
		.map(
			({ url, href }) =>
				`<div>${code(url)} → <a href="${escapeHtml(base + href)}" target="_blank" rel="noopener">${code(href)}</a></div>`
		)
		.join('');
	return `<strong>${title}</strong> · ${count(occurrences, 'link')}${item.affectedPages ? ' across ' + count(item.affectedPages, 'source page') : ''}${item.destinations ? ' · ' + count(item.destinations, 'destination') : ''}
<div>${code(from)} → ${target}</div>
<div>${escapeHtml(evidence)}. See ${code(source)}.</div>
${examples}<div>${caution}</div>`;
}

function projectOptions(options, local, base) {
	if (!options.length) return '';
	const items = options.map((item) => {
		const covered = (item.links ?? []).flatMap(
			([source, url]) => local.get(JSON.stringify([source, url])) ?? []
		);
		const conflicts = [...new Set(covered)].join(' ');
		return `<li class="project suggestion proposal">
<div id="proposal-${item.id}">${describeOption(item, base)}</div>
<label class="controls"><input type="checkbox" name="repair" value="${item.id}" data-covers="${conflicts}" aria-describedby="proposal-${item.id}"> Include project option</label>
${conflicts ? '<small>Choose this option or the individual repairs it covers.</small>' : ''}
</li>`;
	});
	return `<section><h2>Project options</h2><p>Options affecting the most references appear first. Check each example before applying a rule to the entire site.</p><ul>${items.join('\n')}</ul></section>`;
}

// Offer only folders with multiple distinct page or file paths. A section
// shares its page's path, and the website root covers direct files only.
function websiteFolders(links) {
	const paths = new Set(links.map(({ website }) => website.path.split('#')[0]).filter(Boolean));
	const sizes = new Map();
	for (const path of paths) {
		const add = (folder) => sizes.set(folder, (sizes.get(folder) ?? 0) + 1);
		if (!path.includes('/')) add('/');
		for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
			add(path.slice(0, i + 1));
		}
	}
	// If a single child covers the whole folder, show the more specific name.
	for (const [folder, size] of sizes) {
		const parent = folder.slice(0, folder.lastIndexOf('/', folder.length - 2) + 1);
		if (parent && parent !== folder && sizes.get(parent) === size) sizes.delete(parent);
	}
	return [...sizes]
		.filter(([, size]) => size > 1)
		.sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
		.map(([folder, size]) => {
			const name = folder === '/' ? 'Root files only' : escapeHtml(folder);
			return `<option value="${escapeHtml(folder)}">${name} · ${size} paths</option>`;
		})
		.join('');
}

function websiteControls(links) {
	const folders = websiteFolders(links);
	if (!folders) return '';
	return `<fieldset id="website-bulk">
<legend>Approve paths by folder</legend>
<div class="filters">
<label>Folder <select id="website-folder"><option value="">All paths</option>${folders}</select></label>
<label>Minimum uses per path <input id="website-min" type="number" min="1" value="1" required></label>
</div>
<label>Find a path <input id="website-find" type="search" placeholder="Path or URL" autocomplete="off" spellcheck="false"></label>
<label><input id="website-exceptions" type="checkbox"> Show exceptions only</label>
<p>Choose a folder to approve matching sources. Selected local and project repairs take priority and do not count toward the minimum. Edited paths need individual approval.</p>
<p>Exclude a path before approval or uncheck sources afterward. Bulk actions affect only the paths shown here and preserve your exceptions.</p>
<div role="status"><div id="website-counts"></div><div id="website-samples"></div></div>
<button type="button" id="website-approve" aria-describedby="website-counts website-samples" disabled>Approve matching paths</button>
<button type="button" id="website-clear" disabled>Clear bulk approvals</button>
</fieldset>`;
}

function websiteOptions(links, base, byReference) {
	if (!links.length) return '';
	const groups = Map.groupBy(links, ({ website }) =>
		JSON.stringify([website.asset, website.path || website.id])
	);
	const controls = websiteControls(links);
	const items = [];
	for (const members of groups.values()) {
		const { path, asset } = members[0].website;
		const choices = members.map(({ website, kind, source, url, suggestion, occurrences }) => {
			const project = kind !== 'image' && byReference.get(JSON.stringify([source, url]));
			const conflicts = [project?.id, suggestion?.id].filter(Boolean).join(' ');
			const use = kind === 'image' ? 'Embed image' : asset ? 'Link to file' : '';
			const uses = occurrences > 1 ? ` data-uses="${occurrences}"` : '';
			const excluded = controls
				? '<small class="excluded">Excluded from bulk approval</small>'
				: '';
			const covered = conflicts
				? '<small class="covered">Covered by a local or project repair</small>'
				: '';
			return `<label id="website-${website.id}"><input type="checkbox" name="website" value="${website.id}" data-conflicts="${conflicts}"${uses}> ${use} ${code(source)} · ${code(url)}${repeats(occurrences)}${excluded}${covered}</label>`;
		});
		const format = asset === 'image' ? 'Image' : asset?.toUpperCase();
		const label = format
			? format + ' path'
			: path
				? 'Path under this website'
				: 'This link leaves the docs folder. Enter a replacement path.';
		const hint =
			asset === 'image'
				? 'Use an AVIF, GIF, JPEG, PNG, SVG or WebP path without a query or section.'
				: asset
					? 'Use a relative .' + asset + ' path without a query or section.'
					: 'Enter a relative path, optionally with a section. Omit the domain, initial slash and query.';
		items.push(`<li class="proposal suggestion website">
<label>${label} <input type="text" value="${escapeHtml(path)}"${asset ? ' data-asset="' + asset + '"' : ''} spellcheck="false" autocomplete="off"></label>
<a rel="noopener noreferrer" target="_blank"></a><span role="alert" hidden>${hint}</span>
<div>${members.length > 1 ? `<button type="button">Select all ${members.length} sources</button>` : ''}
${controls && path ? '<button type="button" class="exclude">Exclude path</button>' : ''}</div>
${choices.join('\n')}</li>`);
	}
	return `<div id="website" class="controls">
<h2>Trusted website</h2>
<p>Find missing pages, images and files on the original documentation site. Enter its public HTTPS address, including any base path. The report only contacts that site when you open a link.</p>
${links.some(({ kind }) => kind === 'image') ? '<p>Published pages will load selected images from this site when readers visit. No files are copied.</p>' : ''}
<label>Website URL <input id="website-base" type="url" autocomplete="off" spellcheck="false" placeholder="https://docs.example.org/guide/" value="${escapeHtml(base ?? '')}"></label>
<p role="alert" hidden>Use a public HTTPS address without credentials, a port, a query or a section.</p>
<details hidden><summary>Review ${count(groups.size, 'website destination')}</summary>
<p>Check each proposed destination before selecting its sources. Edit paths relative to the website URL. Choose one repair per reference. Changing the website or path clears the affected selections.</p>
${controls}
<ul>${items.join('\n')}</ul>
</details>
</div>`;
}

function selection(choices, errors, projectCount, websites, folder) {
	if (!choices.length && !projectCount && !websites) return '';
	const fallbacks = choices.filter((link) => link.suggestion.pageOnly).length;
	const counts = [
		projectCount && count(projectCount, 'project option'),
		choices.length && count(choices.length, 'local repair option'),
		fallbacks && count(fallbacks, 'page-only option'),
		websites && count(websites, 'website repair option')
	].filter(Boolean);
	return `<h2>Guided recovery</h2>
<p><strong>${counts.join(' · ')}</strong></p>
<p>Check proposed destinations in a new tab.${choices.length ? ' Each local repair covers one target in one file.' : ''}${fallbacks ? ' Page-only options discard the missing section.' : ''}</p>
<p class="controls">Download your selection and send the JSON file to the author. Nothing is saved on this site.</p>
<div id="selection" class="controls">
<label>Show <select><option value="all">All issues</option><option value="suggestion">Repair options</option>${projectCount ? '<option value="project">Project options</option>' : ''}${websites ? '<option value="website">Website options</option>' : ''}${errors ? '<option value="error">Build errors</option>' : ''}</select></label>
<output aria-live="polite"></output>
<button type="button" disabled>Download selection</button>
<a href="#review-steps" id="check-selection" hidden>Check selection</a>
</div>
<details id="review-steps">
<summary>How to check selected repairs</summary>
<p>Save <code>mark-static-repairs.json</code> in the project directory. Check the Markdown folder and keep the same repository options. Download again after changing a selection.</p>
${
	websites
		? `<div id="website-command" hidden>
<h3>Verify online before saving</h3>
<p id="website-scope" role="status"></p>
<p>Confirm the website independently. Running this command contacts the selected website from your terminal. It checks responses, exact anchors and file formats without writing a config.</p>
<code class="command" id="verify-command"></code>
<button type="button" class="controls" id="copy-verify">Copy verification command</button>
<p>If a check fails, correct the path in <strong>Website options</strong>, reselect its sources and download again. When ready, replace <code>--dry-run</code> with <code>--write</code> and keep <code>--verify-website</code>. A failed check blocks the entire write.</p>
<h3>Review offline</h3>
<p>This checks local changes only. Website destinations remain unverified.</p>
</div>`
		: ''
}
<code class="command" id="review-command">npx mark-static import ${folder} --review-file mark-static-repairs.json --dry-run</code>
<button type="button" class="controls" id="copy-review">Copy offline command</button>
<p id="local-save">Inspect the settings and remaining issues. Use <code>--write</code> in place of <code>--dry-run</code> to create a new config.</p>
<p>If you have a config, keep a backup and merge the settings you want by hand. Run <code>mark-static check</code> and <code>mark-static build --strict</code> before publishing.</p>
<p>To roll back, restore your previous config or move the newly created config aside and rebuild. Keep your last working site until the checks pass. Original documents stay unchanged.</p>
</details>
<script type="module" src="./${selectionFile}"></script>`;
}

export function reviewHtml(
	unresolved,
	base,
	siteName,
	otherWarnings,
	repairs,
	recovery,
	inventory
) {
	const folder = escapeHtml(recovery?.folder ?? './docs');
	const { affected, total } = issueSummary(unresolved);
	let errors = 0;
	for (const page of affected) {
		page.errors = unresolved
			.get(page.route)
			.issues.filter((issue) => issue.severity === 'error').length;
		errors += page.errors;
	}
	affected.sort((a, b) => b.errors - a.errors);
	const byTarget = new Map(repairs.map((link) => [key(link.source, link), link]));
	const choices = repairs.filter((link) => link.suggestion);
	const options = recovery?.options ?? [];
	// The importer can also handle legacy HTML outside the docs tree. Only
	// offer its candidates when the same link is missing in this snapshot.
	const candidates = new Map(
		(recovery?.websites ?? []).map((link) => [key(link.source, link), link])
	);
	const websites = [];
	const byReference = new Map();
	for (const item of options)
		for (const entry of item.links ?? []) byReference.set(JSON.stringify(entry), item);
	const local = new Map(
		choices
			.filter((link) => link.kind !== 'image')
			.map((link) => [JSON.stringify([link.source, link.url]), link.suggestion.id])
	);
	const sections = affected.map((page) => {
		const { issues, review = [] } = unresolved.get(page.route);
		const path = escapeHtml(base + page.route);
		const links = groupTargets(issues).map((issue) => {
			const href = path + '#' + encodeURIComponent(issue.id);
			const label = issue.severity === 'error' ? 'Build error' : 'Warning';
			const link = byTarget.get(key(page.source, issue));
			const reference = JSON.stringify([page.source, issue.url]);
			// A single URL may be both a download and an embedded image.
			const target = key(page.source, issue);
			const candidate = candidates.get(target);
			if (candidate) {
				websites.push({ ...candidate, suggestion: link?.suggestion });
				candidates.delete(target);
			}
			const option = issue.kind !== 'image' && byReference.get(reference);
			const project = option
				? `<div><a href="#proposal-${option.id}">Review project option · ${option.setting}</a></div>`
				: '';
			const website = candidate
				? `<a class="controls" href="#website-${candidate.website.id}">Try the trusted website</a>`
				: '';
			const classes = issue.severity + (link?.suggestion || option ? ' suggestion' : '');
			return `<li class="${classes}"><strong>${label}</strong> · <a href="${href}"><code><bdi>${escapeHtml(issue.url)}</bdi></code></a>${repeats(issue.count)}<br>${escapeHtml(issue.reason)}
${project}${nextStep(issue, link, base, option)}${website}</li>`;
		});
		const content = review.map((item) => {
			const text = [labels[item.kind], item.option, item.target, item.limit]
				.filter(Boolean)
				.join(' ');
			const action = item.kind === 'unavailable-include' ? actions.include : actions[item.kind];
			return `<li><strong>Warning</strong> · <bdi>${escapeHtml(text)}</bdi>${repeats(item.occurrences)}<div>${escapeHtml(action)}</div></li>`;
		});
		return `<section><h2><a href="${path}"><bdi>${escapeHtml(page.source)}</bdi></a> · ${page.count}</h2>
<ul>${[...links, ...content].join('\n')}</ul></section>`;
	});
	if (otherWarnings.length) {
		const items = otherWarnings.map(({ message, kind }) => {
			const action = actions[kind];
			return `<li><bdi>${escapeHtml(message)}</bdi>${action ? '<div>' + escapeHtml(action) + '</div>' : ''}</li>`;
		});
		sections.push(
			`<section><h2>Other warnings · ${items.length}</h2><ul>${items.join('\n')}</ul></section>`
		);
	}

	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Review report · ${escapeHtml(siteName)}</title>
<style>
:root { color-scheme: light dark; font: 1rem/1.55 system-ui, sans-serif; --accent: light-dark(#1746aa, #98beff); --line: color-mix(in srgb, currentColor 20%, transparent); }
body { margin: 2rem auto; padding: 0 1.25rem; max-width: 46rem; overflow-wrap: anywhere; }
a { color: var(--accent); text-underline-offset: .2em; }
:focus-visible { outline: 2px solid currentColor; outline-offset: .2em; }
h1 { margin-bottom: 0; font-size: 1.75rem; }
h2 { font-size: 1.1rem; }
.migration { margin-block: 1.5rem; border-block: 1px solid var(--line); padding-bottom: .8rem; }
#cutover { scroll-margin-top: 5rem; }
#cutover li { margin-block: .6rem; }
.migration summary { font-weight: 600; padding-block: .6rem; color: var(--accent); }
.migration details + details { border-top: 1px solid var(--line); }
table { border-collapse: collapse; width: 100%; text-align: left; font-size: .925rem; margin-bottom: .8rem; font-variant-numeric: tabular-nums; }
th, td { padding: .5rem; border-bottom: 1px solid var(--line); vertical-align: top; }
thead { background: color-mix(in srgb, currentColor 6%, transparent); }
.overview td:last-child { background: color-mix(in srgb, var(--accent) 7%, transparent); }
.attention { border-left: .25rem solid light-dark(#ae3e08, #ffae99); background: color-mix(in srgb, #f39850 15%, transparent); padding: .8rem 1rem; }
@media (max-width: 32rem) {
  body { margin-block: 1rem; padding: 0 .8rem; }
  th, td { font-size: .825rem; padding: .4rem .23rem; }
}
section { border-top: 1px solid var(--line); margin-top: 1.5rem; }
ul { padding: 0; list-style: none; }
li { margin-block: 1.25rem; }
li.error > strong { color: light-dark(#a42a14, #ffae99); }
small { display: block; margin-top: .35rem; }
.proposal { margin-block: .5rem; padding: .6rem 1rem; border-left: .2rem solid var(--accent); background: color-mix(in srgb, var(--accent) 7%, transparent); }
.controls { display: none; }
.interactive .controls:not([hidden]) { display: block; }
.interactive #selection { display: flex; align-items: center; gap: .75rem; flex-wrap: wrap; background: Canvas; padding-block: .85rem; border-bottom: 1px solid var(--line); }
@media (min-width: 38rem) and (min-height: 28rem) {
  #selection { position: sticky; top: 0; z-index: 1; }
  html { scroll-padding-top: 8rem; }
}
#review-steps { margin: 1rem 0; }
#review-steps h3 { font-size: 1rem; margin-bottom: .4rem; }
#review-steps .command { display: block; padding: .8rem; background: color-mix(in srgb, currentColor 7%, transparent); user-select: all; }
#review-steps button { margin-top: .5rem; font-size: .9rem; }
#website-scope { font-weight: 600; margin-top: 0; }
summary, button, label { cursor: pointer; }
output { margin-left: auto; }
button, select { font: inherit; border: 1px solid var(--line); border-radius: .4rem; padding: .35rem .7rem; }
button { color: Canvas; background: var(--accent); font-weight: 600; }
label:has(input:disabled), button:disabled { opacity: .55; cursor: default; }
input[type="checkbox"] { accent-color: var(--accent); width: 1.1rem; height: 1.1rem; vertical-align: middle; }
#website { border-top: 1px solid var(--line); margin-top: 1rem; }
#website label { display: block; }
#website-bulk { min-width: 0; margin: 1rem 0; padding: 1rem; border: 1px solid var(--line); border-radius: .5rem; }
#website-bulk legend, #website-counts { font-weight: 600; }
#website-bulk .filters { display: flex; flex-wrap: wrap; gap: .75rem; }
#website-bulk .filters label { flex: 1 1 12rem; min-width: 0; }
#website-bulk .filters label:first-child { flex-grow: 2; }
#website-bulk select { display: block; width: 100%; margin-top: .25rem; padding: .5rem; }
#website-bulk > label, #website-bulk button { margin-top: .75rem; }
#website-clear { color: var(--accent); background: transparent; }
#website-samples { white-space: pre-line; font-size: .9rem; }
.website small { display: none; }
.website input[data-excluded] ~ .excluded, .website:has([aria-invalid="false"]) input:disabled ~ .covered { display: block; }
#website input:not([type="checkbox"]) { display: block; font: inherit; width: 100%; margin-top: .25rem; padding: .5rem; border: 1px solid var(--line); border-radius: .4rem; box-sizing: border-box; }
#website [role="alert"] { color: light-dark(#a42a14, #ffae99); }
.website button { margin-top: .6rem; font-size: .9rem; }
.website .exclude { color: var(--accent); background: transparent; }
#website label:target { outline: 2px solid var(--accent); }
.proposal label { padding-block: .4rem; font-weight: 600; }
.proposal:has(:target) { outline: 2px solid var(--accent); }
</style></head>
<body><main>
<a href="${escapeHtml(base)}/">← ${escapeHtml(siteName)}</a>
<h1>Review report</h1>
${folder === './YOUR-MARKDOWN-FOLDER' ? '<p>Replace <code>./YOUR-MARKDOWN-FOLDER</code> in these commands with the folder you reviewed. Local paths outside the project stay private.</p>' : ''}
${migrationComparison(inventory, recovery, base, choices, folder)}
<p><strong>${count(errors, 'build error')} · ${count(total - errors + otherWarnings.length, 'warning')}</strong></p>
<p>${total ? count(total, 'link or content issue') + ' across ' + count(affected.length, 'page') + '. Select a target to jump to its first occurrence.' : inventory?.download?.partial ? 'No local link or content issues found. Review the partial import before publishing.' : 'No link or content issues found.'}</p>
<p>Run <code>mark-static import${recovery?.folder ? ' ' + folder : ''} --guide</code> to review repairs and <code>mark-static check</code> for all validation results before publishing.</p>
${recoveryAdvice(recovery, folder)}
${selection(choices, errors, options.length, websites.length, folder)}
${projectOptions(options, local, base)}
${websiteOptions(websites, recovery?.website, byReference)}
${sections.join('\n')}
</main></body></html>`;
}
