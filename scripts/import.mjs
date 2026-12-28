import fs from 'node:fs/promises';
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import {
	compileDocs,
	imageSource,
	isPublicPath,
	publicEntry,
	resolveImageRoot
} from './compile-docs.mjs';
import {
	angularAssets,
	commonJSConfig,
	defaultDirectory,
	detectImport,
	relativeDir
} from './detect-import.mjs';
import { suggestExternalLinks } from './external-link-suggestions.mjs';
import { planGeneratedDocs } from './generated-docs.mjs';
import { count, guideLinks, line, printLinkReport, replayFlags } from './guide-links.mjs';
import { repairHeadings } from './heading-repairs.mjs';
import { changelogLink } from './historical-references.mjs';
import {
	applyLinkRepairs,
	applyRepairs,
	groupIssues,
	individualLinks,
	linkRepairGroups,
	sourceAnchors,
	suggestRepairs,
	suggestUrlPrefixes
} from './import-repairs.mjs';
import {
	detectRepository,
	matchRepository,
	recoveryReport,
	repositoryDocs,
	repositoryHint,
	repositoryOptions
} from './repository-recovery.mjs';
import { configSource, resolveContent } from './project.mjs';
import { isRedirectPath } from './redirects.mjs';
import { apiReview } from './verify-api.mjs';

const filename = 'markstatic.config.js';

function imageRoots(content, local, images, source, projectRoot) {
	if (!images.size) return [];
	const inside = [...local, '.vuepress/public', '.vitepress/public'];
	const candidates = new Set(inside);
	function add(base, dir) {
		const target = path.resolve(base, dir);
		if (!projectRoot || !relativeDir(projectRoot, target).startsWith('../'))
			candidates.add(relativeDir(content, target));
	}
	if (source !== content) {
		for (const dir of ['.', 'public', 'static', '.vuepress/public', '.vitepress/public'])
			add(source, dir);
	}
	for (const dir of ['../website/static', '../static', '../public']) add(source, dir);
	if (projectRoot) {
		for (const dir of ['website/static', 'static', 'public']) add(projectRoot, dir);
		if ([...images].every((file) => file.startsWith('assets/')) && angularAssets(projectRoot))
			add(projectRoot, 'src');
	} else if (source.endsWith(path.join('src', 'content', 'docs'))) add(source, '../../../public');
	const matches = [...candidates].filter((name) => {
		let root;
		try {
			root = resolveImageRoot(content, name);
		} catch {
			return false;
		}
		return [...images].some((file) => imageSource(content, root, file));
	});
	// Keep local assets ahead of sibling sites, just like unconfigured builds.
	const preferred = matches.filter((dir) => local.includes(dir));
	if (preferred.length) return preferred;
	const bundled = matches.filter((dir) => inside.includes(dir));
	return bundled.length ? bundled : matches;
}

// Only suggest paths confirmed in this checkout. Never turn arbitrary missing
// pages into external URLs, and never publish scripts or directory contents.
function repositoryLink(root, repositoryPath, { file, absolute, url }) {
	if (!isPublicPath(file) || /\.mdx?$/i.test(file)) return;
	const target = absolute ? file : path.posix.join(repositoryPath, file);
	const entry = publicEntry(root, target);
	if (entry?.isDirectory() && (absolute || url.split(/[?#]/, 1)[0].endsWith('/')))
		return target + '/';
	if (entry?.isFile() && /\.(?:html?|[cm]?[jt]sx?)$/i.test(file)) return target;
}

function addRedirects(redirects, source, redirectFrom, notes) {
	if (redirectFrom === undefined) return;
	for (const value of Array.isArray(redirectFrom) ? redirectFrom : [redirectFrom]) {
		const route = typeof value === 'string' && ('/' + value.replace(/^\//, '')).replace(/\/$/, '');
		if (!route || !isRedirectPath(route)) {
			notes.add(source + ' has an unsupported redirect_from path. Review redirects manually.');
		} else if (redirects.has(route) && redirects.get(route) !== source) {
			redirects.set(route, null);
			notes.add('Multiple pages claim ' + route + '. Choose one redirect destination.');
		} else redirects.set(route, source);
	}
}

// Keep only the unresolved links from the latest pass. A redirect or a
// repository mapping discovered on the first pass may already fix a link.
async function validateImport(options) {
	const missing = [];
	const pages = new Map();
	const fragments = [];
	const images = [];
	const imageRepairs = [];
	const unresolvedLinks = [];
	const diagnostics = [];
	const compiled = await compileDocs({
		...options,
		onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
		onImageRepair: (repair) => imageRepairs.push(repair),
		onPage(page) {
			pages.set(page.source, page);
			options.onPage?.(page);
		},
		onMissing(resource) {
			unresolvedLinks.push(resource);
			if (resource.kind === 'repository') return;
			if (resource.target) fragments.push(resource);
			if (resource.key === 'href') missing.push(resource);
			if (resource.key === 'src') images.push(resource);
		}
	});
	const prefixes = suggestUrlPrefixes(missing);
	return {
		...compiled,
		missing,
		pages,
		fragments,
		images,
		imageRepairs,
		diagnostics,
		unresolvedLinks,
		prefixes
	};
}

export async function planImport(
	root,
	content,
	staticMdx = false,
	acceptExternalLinks = false,
	mirror,
	repairIds = [],
	repository,
	reviewApi = apiReview(),
	{ linkRepairs = [], groupRepairs = [], onManifest } = {}
) {
	const detected = detectRepository(content, repository);
	const { config, frameworks, repositoryRoot, projectRoot, local, homepage, major, packages } =
		detected;
	if (mirror) {
		for (const [name, version] of detectImport(mirror).packages) {
			if (packages.has(name) && packages.get(name) !== version)
				throw new Error(
					'Use generated Markdown from the same release of ' +
						name +
						' as the source (' +
						packages.get(name) +
						').'
				);
		}
	}
	// Only freeze a root into the generated config when published images use it.
	delete config.imageRoot;
	config.content = { dir: relativeDir(root, content) };
	const notes = new Set();
	if (staticMdx) config.staticMdx = true;
	const hosted = new Set();
	const titles = new Map(),
		links = new Map(),
		redirects = new Map();
	const options = {
		rootDir: root,
		contentDir: content,
		config,
		includeDrafts: false,
		staticRoot: path.resolve(import.meta.dirname, '../static')
	};
	// Collect evidence from the renderer, so code fences, drafts, removed HTML
	// and links that already resolve cannot generate configuration.
	let compiled = await validateImport({
		...options,
		onPage({ source, untitled, title, redirectFrom, resources }) {
			if (untitled && title.trim()) titles.set(source, title[0].toUpperCase() + title.slice(1));
			addRedirects(redirects, source, redirectFrom, notes);
			for (const { key, url } of resources) {
				if (key === 'href' && /^https:\/\//i.test(url)) hosted.add(url);
			}
		}
	});
	// Absolute and relative references can share one config key. Require
	// exactly one confirmed destination across all spellings.
	if (repositoryRoot && config.site.repositoryPath) {
		for (const [file, references] of Map.groupBy(compiled.missing, (item) => item.file)) {
			const targets = new Set(
				references.map((item) => repositoryLink(repositoryRoot, config.site.repositoryPath, item))
			);
			targets.delete(undefined);
			if (targets.size > 1)
				notes.add(
					'Conflicting repository destinations for ' + file + '. Review these links manually.'
				);
			else if (targets.size === 1) links.set(file, targets.values().next().value);
		}
	}
	const mdxFiles = compiled.stats.mdxFiles ?? 0;
	if (config.repositoryIncludes) {
		const documents = config.repositoryIncludes;
		documents.files = documents.files.filter((name) => compiled.repositoryFiles.has(name));
		if (!documents.files.length) delete config.repositoryIncludes;
		else
			notes.add(
				'Review repositoryIncludes before publishing documents from ' +
					documents.dir +
					' (' +
					documents.files.join(', ') +
					').'
			);
	}
	if (config.includeRoots) {
		for (const prefix of Object.keys(config.includeRoots))
			if (!compiled.includePrefixes.has(prefix)) delete config.includeRoots[prefix];
		if (!Object.keys(config.includeRoots).length) delete config.includeRoots;
		else
			notes.add(
				'Review includeRoots before publishing code from ' +
					Object.values(config.includeRoots).join(', ') +
					'.'
			);
	}
	if (!staticMdx && mdxFiles)
		notes.add(
			`Skipped ${count(mdxFiles, 'MDX file')}. Use --static-mdx to include MDX as static Markdown.`
		);
	const images = new Set(
		compiled.images.filter(({ absolute }) => absolute).map(({ asset }) => asset)
	);
	// A full path in a detected image root takes priority over a shorter
	// match. Recheck with the selected root before reporting any recoveries.
	for (const { asset } of compiled.imageRepairs) images.add(asset);
	const roots = imageRoots(content, local, images, detected.source, projectRoot);
	if (roots.length === 1) config.imageRoot = roots[0];
	if (titles.size) config.fallbackTitles = Object.fromEntries(titles);
	if (links.size) config.repositoryLinks = Object.fromEntries(links);
	// Some generators give a page outside the indexed folder a public
	// permalink such as /rules/index.html. Limit these to actual missing paths.
	const missingPaths = new Set(compiled.missing.map(({ file }) => '/' + file));
	for (const [source, { permalink }] of compiled.pages) {
		if (typeof permalink !== 'string' || !permalink.startsWith('/')) continue;
		const route = permalink.replace(/\/(?:index\.html)?$/, '');
		if (missingPaths.has(route) && isRedirectPath(route))
			addRedirects(redirects, source, route, notes);
	}
	const legacy = [...redirects].filter(([, source]) => source);
	if (legacy.length) config.redirects = Object.fromEntries(legacy);
	const { generatedDocs, generatedRepairs } = await planGeneratedDocs(
		content,
		mirror,
		compiled,
		notes,
		redirects
	);
	if (generatedRepairs.length) config.generatedDocs = generatedDocs;

	// Report exactly what check will see after saving. Keep the rest of the
	// plan usable if an upstream redirect would overwrite a generated path.
	if (titles.size || links.size || legacy.length || roots.length === 1 || generatedRepairs.length) {
		try {
			compiled = await validateImport(options);
		} catch (error) {
			if (!config.redirects || !error.message.startsWith('Redirect conflicts')) throw error;
			notes.add(error.message + '. Omitted redirect_from mappings. Review redirects manually.');
			delete config.redirects;
			compiled = await validateImport(options);
		}
	}
	const headingRepairs = repairHeadings(content, compiled);
	if (headingRepairs.length) {
		config.fragmentAliases = Object.fromEntries(headingRepairs.map(({ from, to }) => [from, to]));
		compiled = await validateImport(options);
	}
	async function reviewedLinks(compiled, messages) {
		const external = suggestExternalLinks(
			content,
			homepage,
			hosted,
			compiled.missing,
			config.repositoryLinks,
			compiled.fragments,
			{
				pages: compiled.pages,
				frameworks,
				homepageConflict: detected.homepageConflict,
				major,
				site: config.site,
				releases: await changelogLink(repositoryRoot, config.site, compiled.missing).catch(
					() => undefined
				)
			}
		);
		// Prefer a confirmed local path over a proposed external mount.
		// Accepting all HTTPS suggestions must never also opt into local rules.
		const available = external.filter(
			({ pattern }) =>
				!compiled.prefixes.some(({ from, matches }) =>
					pattern.endsWith('/*')
						? from.startsWith('/' + pattern.slice(0, -1))
						: matches.some(({ url }) => url === '/' + pattern)
				)
		);
		return reviewApi(available, messages);
	}
	let externalLinkSuggestions = await reviewedLinks(compiled, notes);
	let anchors = sourceAnchors(compiled);
	const suggestions = suggestRepairs(content, compiled, externalLinkSuggestions, roots, anchors);
	const repairs = applyRepairs(config, suggestions, repairIds, acceptExternalLinks);
	if (repairs.appliedRepairs.length) {
		repairs.beforeRepairs = { errors: compiled.errors.length, warnings: compiled.warnings.length };
		compiled = await validateImport(options);
	}
	let unresolvedLinks = individualLinks(compiled.unresolvedLinks);
	if (linkRepairs.length || groupRepairs.length) {
		repairs.beforeRepairs ??= {
			errors: compiled.errors.length,
			warnings: compiled.warnings.length
		};
		repairs.appliedRepairs.push(
			...applyLinkRepairs(config, unresolvedLinks, linkRepairs, groupRepairs)
		);
		compiled = await validateImport(options);
		unresolvedLinks = individualLinks(compiled.unresolvedLinks);
		anchors = sourceAnchors(compiled);
		// An individual override may have resolved the last occurrence of a
		// broader suggestion. Keep only choices that still apply and can be replayed.
		const pending = new Set(repairs.repairSuggestions.map(({ id }) => id));
		const remaining = externalLinkSuggestions.length
			? await reviewedLinks(compiled, new Set())
			: [];
		repairs.repairSuggestions = suggestRepairs(content, compiled, remaining, roots, anchors).filter(
			({ id }) => pending.has(id)
		);
		const shown = new Map(
			[...repairs.appliedRepairs, ...repairs.repairSuggestions]
				.filter(({ setting }) => setting === 'externalLinks')
				.map((item) => [item.from, item])
		);
		externalLinkSuggestions = externalLinkSuggestions
			.filter(({ pattern }) => shown.has(pattern))
			.map((item) => ({ ...item, occurrences: shown.get(item.pattern).occurrences }));
	}
	if (config.imageRoot)
		notes.add(
			'Review imageRoot before publishing. The site will use referenced images from ' +
				config.imageRoot +
				'.'
		);
	else if (roots.length > 1)
		notes.add(
			'Several directories match missing images. Choose one imageRoot from ' +
				roots.join(', ') +
				'.'
		);
	for (const { target } of compiled.fragments) {
		if (compiled.pages.get(target).generatedSections)
			notes.add(
				target +
					' contains an autogenerated section marker. Check the generated Markdown for missing headings.'
			);
	}
	if (!mirror && [...compiled.pages.values()].some((page) => page.generatedSections))
		notes.add(
			'Use --generated-docs <directory> to fill template markers from matching generated Markdown.'
		);
	const apiRepairs = [];
	const referencedPackages = compiled.apiPackages;
	for (const { source, apiReferences } of compiled.pages.values()) {
		for (const { target, via, missing, unsupported } of apiReferences) {
			if (!via) continue;
			apiRepairs.push({
				source,
				target,
				via,
				...(missing && { missing }),
				...(unsupported && { unsupported })
			});
			if (via === 'python') referencedPackages.add(target.split('.')[0]);
		}
	}
	if (config.pythonPackages) {
		// Keep the detected root even when the only directive exceeded a
		// limit. A saved import should report the same cause as the preview.
		for (const { kind, target } of compiled.contentIssues)
			if (kind === 'api-limit') referencedPackages.add(target.split('.')[0]);
		for (const name of Object.keys(config.pythonPackages))
			if (!referencedPackages.has(name)) delete config.pythonPackages[name];
		if (!Object.keys(config.pythonPackages).length) delete config.pythonPackages;
	}
	if (referencedPackages.size)
		notes.add(
			'Review Python signatures and docstrings before publishing. Static references follow unambiguous chains of named and wildcard imports across detected local packages. Use inherited_members: true for local bases or --generated-docs for external and runtime-generated APIs.'
		);
	const { manifest, errors, warnings } = compiled;
	if (compiled.repositoryImages.size)
		notes.add(
			'Review images referenced by repository documents before publishing: ' +
				[...compiled.repositoryImages.keys()].join(', ') +
				'.'
		);
	onManifest?.(manifest);
	const recoveryHint = !repository && repositoryHint(compiled);
	return {
		config,
		repositoryRecovery: recoveryReport(root, content, detected, compiled),
		frameworks,
		pages: manifest.pages.length,
		mdxFiles,
		apiRepairs,
		generatedRepairs,
		headingRepairs,
		imageRepairs: compiled.imageRepairs.map(({ source, from, to }) => ({ source, from, to })),
		contentIssues: compiled.contentIssues,
		externalLinkSuggestions,
		unresolvedLinks,
		linkRepairGroups: linkRepairGroups(unresolvedLinks),
		...repairs,
		issueGroups: groupIssues(compiled.diagnostics, anchors),
		notes: recoveryHint ? [recoveryHint, ...notes] : [...notes],
		errors,
		warnings
	};
}

function printContentIssues(issues) {
	if (!issues.length) return;
	const labels = {
		'removed-link': 'removed link',
		'page-fallback': 'page fallback',
		'unavailable-include': 'unavailable include',
		'empty-article': 'empty article',
		'api-reference': 'unavailable API reference',
		'api-limit': 'Python API limit',
		'api-cross-reference': 'unresolved API cross-reference',
		'api-option': 'unsupported API option',
		'api-directive': 'unexpanded API directive',
		'api-fence': 'potentially hidden API directive',
		'template-call': 'unexpanded template call',
		'mdx-import': 'visible MDX import'
	};
	const pages = new Set(issues.map(({ source }) => source));
	console.log('Review content on ' + count(pages.size, 'page') + ' before publishing.');
	for (const [kind, items] of Map.groupBy(issues, (item) => item.kind)) {
		const total = items.reduce((sum, item) => sum + item.occurrences, 0);
		console.log('  ' + count(total, labels[kind]) + ' · See ' + line(items[0].source));
	}
	console.log('Use --json to review contentIssues by source and occurrence count.');
}

function printIssues(plan) {
	const { beforeRepairs, errors, warnings, issueGroups } = plan;
	if (beforeRepairs)
		console.log(
			`Before review there were ${count(beforeRepairs.errors, 'error')} and ${count(beforeRepairs.warnings, 'warning')}.`
		);
	console.log(
		`Validation found ${count(errors.length, 'error')} and ${count(warnings.length, 'warning')} with these settings.`
	);
	printContentIssues(plan.contentIssues);
	const actions = new Set();
	for (const { severity, target, count: size, files, examples, action } of issueGroups.slice(
		0,
		8
	)) {
		const where = files > 1 ? ' across ' + count(files, 'file') : '';
		console.log('  ' + count(size, severity) + where + (target ? ' → ' + line(target) : ''));
		console.log('    ' + line(examples[0]));
		if (!actions.has(action)) console.log('    ' + action);
		actions.add(action);
	}
	if (issueGroups.length > 8)
		console.log('Use --json to see all ' + count(issueGroups.length, 'issue group') + '.');
	if (errors.length)
		console.log(
			'Pass the Markdown folder to mark-static preview to browse it with unresolved links. Use --no-config for unfamiliar projects.'
		);
}

function printRepairs(items, numbered) {
	for (const [
		i,
		{ id, setting, kind, from, to, occurrences, source, evidence, matches }
	] of items.entries()) {
		const prefix = numbered ? i + 1 + '. ' : '';
		const mapping = from ? from + ' → ' + to : to;
		const affected = count(
			occurrences,
			setting === 'imageRoot' || kind === 'image' ? 'image' : 'link'
		);
		console.log(line(`  ${prefix}[${id}] ${setting}  ${mapping} (${affected})`));
		console.log(line(`    ${evidence}. See ${source}.`));
		if (setting === 'urlPrefixes') {
			for (const { url, target, fragment } of matches.slice(0, 3))
				console.log(line('    ' + url + ' → ' + target + (fragment ? '#' + fragment : '')));
			if (matches.length > 3)
				console.log('    Use --json to inspect all ' + matches.length + ' matching URLs.');
		}
	}
}

function printReport(plan, source, guide, interactive) {
	console.log(
		line(`Found ${count(plan.pages, 'documentation page')} in ${plan.config.content.dir}.`)
	);
	if (plan.frameworks.length) console.log('Detected ' + plan.frameworks.join(', ') + '.');
	if (plan.repositoryRecovery) {
		const { directory, path, matchedSource, examples, images, links } = plan.repositoryRecovery;
		console.log(
			line(
				'Using ' +
					directory +
					' with documentation at ' +
					path +
					(matchedSource ? ' (matched ' + matchedSource + ')' : '') +
					'.'
			)
		);
		if (examples || images || links)
			console.log(
				'Recovered ' +
					count(examples, 'example file') +
					', ' +
					count(images, 'image') +
					' and ' +
					count(links, 'repository link') +
					'.'
			);
	}
	if (!guide && source.length <= 3000) console.log('\n' + source);
	else
		console.log(
			'Proposed settings include ' +
				Object.keys(plan.config).join(', ') +
				'. Use --json to inspect the config.'
		);
	const python = plan.apiRepairs.filter((item) => item.via === 'python');
	if (python.length) {
		const partial = python.filter((item) => item.missing || item.unsupported).length;
		console.log(
			'Rendered ' +
				count(python.length, 'Python API reference') +
				(partial ? ' (' + partial + ' partial)' : '') +
				'. Use --json to see apiRepairs.'
		);
	}
	if (plan.generatedRepairs.length)
		console.log(
			'Recovered ' +
				count(plan.generatedRepairs.length, 'generated section') +
				' in generatedDocs. Review the snapshot before publishing.'
		);
	if (plan.headingRepairs.length) {
		const links = plan.headingRepairs.reduce((total, item) => total + item.occurrences, 0);
		console.log(
			`Repaired ${count(links, 'link')} with fragmentAliases. Use --json to see the evidence.`
		);
	}
	if (plan.imageRepairs.length)
		console.log(
			'Recovered ' +
				count(plan.imageRepairs.length, 'image reference') +
				' by removing URL prefixes. Use --json to review the paths.'
		);
	for (const note of plan.notes.slice(0, 5)) console.log(line(note));
	if (plan.notes.length > 5) console.log('Use --json to see all import notes.');
	const { repairSuggestions, appliedRepairs } = plan;
	if (appliedRepairs.length) {
		console.log('Applied ' + count(appliedRepairs.length, 'reviewed repair') + '.');
		printRepairs(appliedRepairs.slice(0, 5));
	}
	printIssues(plan);
	if (
		plan.externalLinkSuggestions.some((item) => !item.verified) ||
		plan.config.linkRepairs?.some(({ to }) => /^https:\/\//i.test(to))
	)
		console.log('Check unverified external URLs before publishing.');
	if (plan.unresolvedLinks.length && !interactive) {
		if (guide) {
			printLinkReport(plan);
		} else
			console.log(
				'Use --guide to review shared destinations and repair individual links and images.'
			);
	}
	if (!repairSuggestions.length) {
		if (guide && plan.issueGroups.length && !plan.unresolvedLinks.length)
			console.log('The remaining issues need manual review. Use --json for all diagnostics.');
		return;
	}
	console.log('\nReview ' + count(repairSuggestions.length, 'optional repair'));
	printRepairs(guide ? repairSuggestions : repairSuggestions.slice(0, 5), interactive);
	if (!guide)
		console.log('Use --guide to review all suggestions and choose repairs in a terminal.');
	if (!interactive)
		console.log(
			'Preview a fix with --accept-repair ' +
				repairSuggestions[0].id +
				' --dry-run. Repeat --accept-repair to combine fixes.'
		);
	if (repairSuggestions.some(({ setting }) => setting === 'externalLinks'))
		console.log('Use --accept-external-links to include all suggested HTTPS mappings.');
}

async function guideImport(plan, buildPlan, write, commonJS, manifest) {
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	try {
		const choices = plan.repairSuggestions;
		let ids = [];
		if (choices.length) {
			const answer = await rl.question(
				'Choose repair numbers separated by spaces, or press Enter to skip: '
			);
			if (answer.trim()) {
				ids = answer
					.trim()
					.split(/[ ,]+/)
					.map((value) => {
						if (!/^[1-9]\d*$/.test(value) || !choices[value - 1])
							throw new Error('Invalid repair number. No files changed.');
						return choices[value - 1].id;
					});
				plan = await buildPlan(ids);
				printIssues(plan);
			}
		}
		if (plan.unresolvedLinks.length)
			plan = await guideLinks(rl, plan, manifest, (repairs) => buildPlan(ids, repairs));
		if (plan.appliedRepairs.length)
			console.log('To repeat this selection, add ' + replayFlags(plan.appliedRepairs));
		if (write) {
			const source = configSource(plan.config, commonJS);
			if (source.length <= 3000) console.log('\n' + source);
			else console.log('Use --json to review the full config before saving.');
			if (!/^y(es)?$/i.test((await rl.question('Create ' + filename + '? [y/N] ')).trim())) return;
		}
		return plan;
	} finally {
		rl.close();
	}
}

export async function importDocs(args) {
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		options: {
			write: { type: 'boolean' },
			'dry-run': { type: 'boolean' },
			json: { type: 'boolean' },
			guide: { type: 'boolean' },
			'accept-repair': { type: 'string', multiple: true, default: [] },
			'repair-link': { type: 'string', multiple: true, default: [] },
			'repair-group': { type: 'string', multiple: true, default: [] },
			'generated-docs': { type: 'string' },
			repository: { type: 'string' },
			'repository-path': { type: 'string' },
			'accept-external-links': { type: 'boolean' },
			'verify-api': { type: 'string' },
			'static-mdx': { type: 'boolean' }
		}
	});
	if (positionals.length > 1) throw new Error('Expected one Markdown directory.');
	if (values.write && values['dry-run']) throw new Error('Choose --write or --dry-run.');
	const root = process.cwd();
	const reviewApi = apiReview(values['verify-api']);
	const checkout = repositoryOptions(values.repository, values['repository-path']);
	const content = await resolveContent(
		positionals[0]
			? path.resolve(positionals[0])
			: checkout
				? repositoryDocs(checkout)
				: defaultDirectory(root)
	);
	const repository =
		checkout &&
		(await matchRepository(content, checkout, async () => {
			const { pages } = await validateImport({
				rootDir: root,
				contentDir: content,
				config: { staticMdx: values['static-mdx'] },
				includeDrafts: false
			});
			return [...pages.keys()];
		}));
	const mirror =
		values['generated-docs'] === undefined
			? undefined
			: await resolveContent(path.resolve(values['generated-docs']));
	const buildPlan = (ids, repairs = {}) =>
		planImport(
			root,
			content,
			values['static-mdx'],
			values['accept-external-links'],
			mirror,
			ids,
			repository,
			reviewApi,
			repairs
		);
	const ids = values['accept-repair'];
	const commonJS = commonJSConfig(root);
	const interactive =
		values.guide &&
		!values.json &&
		!values['accept-external-links'] &&
		!values['repair-link'].length &&
		!values['repair-group'].length &&
		!ids.length &&
		process.stdin.isTTY &&
		process.stdout.isTTY;
	let manifest;
	let plan = await buildPlan(ids, {
		linkRepairs: values['repair-link'],
		groupRepairs: values['repair-group'],
		onManifest(value) {
			if (interactive) manifest = value;
		}
	});
	if (interactive) {
		printReport(plan, '', true, true);
		plan = await guideImport(plan, buildPlan, values.write, commonJS, manifest);
		if (!plan) return console.log('No files changed.');
	}
	const source = configSource(plan.config, commonJS);
	if (values.write) {
		await fs.writeFile(filename, source, { flag: 'wx' }).catch((error) => {
			if (error.code === 'EEXIST')
				throw new Error(
					'Refusing to overwrite ' +
						filename +
						'. Run import without --write to review the suggested settings.'
				);
			throw error;
		});
		plan.written = filename;
	}
	if (values.json) return console.log(JSON.stringify(plan, null, 2));
	if (!interactive) printReport(plan, source, values.guide, false);
	if (values.write)
		console.log('Created ' + filename + '. Run mark-static check to validate the site.');
	else if (lstatSync(filename, { throwIfNoEntry: false }))
		console.log(
			'No files changed. Merge the suggestions you want into the existing ' + filename + '.'
		);
	else console.log('No files changed. Run again with --write to create ' + filename + '.');
}
