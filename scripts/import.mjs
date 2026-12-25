import fs from 'node:fs/promises';
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
	compileDocs,
	imageSource,
	isPublicPath,
	publicEntry,
	resolveImageRoot
} from './compile-docs.mjs';
import { commonJSConfig, defaultDirectory, detectImport, relativeDir } from './detect-import.mjs';
import { suggestExternalLinks } from './external-link-suggestions.mjs';
import { planGeneratedDocs } from './generated-docs.mjs';
import { repairHeadings } from './heading-repairs.mjs';
import { changelogLink } from './historical-references.mjs';
import { configSource, resolveContent } from './project.mjs';
import { isRedirectPath } from './redirects.mjs';

const filename = 'markstatic.config.js';

function count(amount, noun) {
	return amount + ' ' + noun + (amount === 1 ? '' : 's');
}

function imageRoots(content, local, images) {
	if (!images.size) return [];
	const candidates = [
		...local,
		'.vuepress/public',
		'.vitepress/public',
		'../website/static',
		'../static',
		'../public'
	];
	if (content.endsWith(path.join('src', 'content', 'docs'))) candidates.push('../../../public');
	const matches = candidates.filter((name) => {
		let root;
		try {
			root = resolveImageRoot(content, name);
		} catch {
			return false;
		}
		return [...images].some((file) => imageSource(content, root, file));
	});
	// Keep local assets ahead of sibling sites, just like unconfigured builds.
	const inside = matches.filter((dir) => local.includes(dir));
	return inside.length ? inside : matches;
}

// Only suggest paths confirmed in this checkout. Never turn arbitrary missing
// pages into external URLs, and never publish scripts or directory contents.
function repositoryLink(root, repositoryPath, { file, absolute, url }) {
	if (!root || !repositoryPath || !isPublicPath(file) || /\.mdx?$/i.test(file)) return;
	if (absolute) {
		const entry = publicEntry(root, file);
		if (entry?.isDirectory()) return file + '/';
		if (entry?.isFile() && /\.(?:html?|[cm]?[jt]sx?)$/i.test(file)) return file;
	} else if (url.endsWith('/')) {
		const dir = path.posix.join(repositoryPath, file);
		if (publicEntry(root, dir)?.isDirectory()) return dir + '/';
	}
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
	const compiled = await compileDocs({
		...options,
		onPage(page) {
			pages.set(page.source, page);
			options.onPage?.(page);
		},
		onMissing(resource) {
			if (resource.target) fragments.push(resource);
			if (resource.key === 'href') missing.push(resource);
			options.onMissing?.(resource);
		}
	});
	return { ...compiled, missing, pages, fragments };
}

export async function planImport(
	root,
	content,
	staticMdx = false,
	acceptExternalLinks = false,
	mirror
) {
	const { config, frameworks, repositoryRoot, local, homepage, major, packages } =
		detectImport(content);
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
	const images = new Set();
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
		},
		onMissing(resource) {
			const { key, file, absolute, asset } = resource;
			if (key === 'src' && absolute) images.add(asset);
			else if (key === 'href') {
				const mapped = repositoryLink(repositoryRoot, config.site.repositoryPath, resource);
				if (mapped) links.set(file, mapped);
			}
		}
	});
	const mdxFiles = compiled.stats.mdxFiles ?? 0;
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
	const roots = imageRoots(content, local, images);
	if (roots.length > 1)
		notes.add(
			'Several directories match missing images. Choose imageRoot manually from ' +
				roots.join(', ') +
				'.'
		);
	else if (roots.length) {
		config.imageRoot = roots[0];
		notes.add(
			'Review imageRoot before publishing. The site will use referenced images from ' +
				roots[0] +
				'.'
		);
	}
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
	if (headingRepairs.length)
		config.fragmentAliases = Object.fromEntries(headingRepairs.map(({ from, to }) => [from, to]));
	const unresolved = compiled.fragments.filter(
		({ target, hash }) => !config.fragmentAliases?.[target + '#' + hash]
	);
	const externalLinkSuggestions = suggestExternalLinks(
		content,
		homepage,
		hosted,
		compiled.missing,
		config.repositoryLinks,
		unresolved,
		{
			pages: compiled.pages,
			major,
			site: config.site,
			releases: await changelogLink(repositoryRoot, config.site, compiled.missing).catch(
				() => undefined
			)
		}
	);
	if (acceptExternalLinks && externalLinkSuggestions.length) {
		config.externalLinks = Object.fromEntries(
			externalLinkSuggestions.map(({ pattern, url }) => [pattern, url])
		);
	}
	for (const { target, file, hash } of unresolved) {
		if (compiled.pages.get(target).generatedSections && !config.externalLinks?.[file + '#' + hash])
			notes.add(
				target +
					' contains an autogenerated section marker. Check the generated Markdown for missing headings.'
			);
	}
	if (!mirror && [...compiled.pages.values()].some((page) => page.generatedSections))
		notes.add(
			'Use --generated-docs <directory> to fill template markers from matching generated Markdown.'
		);
	if (headingRepairs.length || config.externalLinks) compiled = await compileDocs(options);
	const { manifest, errors, warnings } = compiled;
	if (
		warnings.some(
			(message) => message.includes('includeRoots') || message.includes('missing or unsafe include')
		)
	)
		notes.add(
			'Restore the referenced example files or configure includeRoots for trusted source directories.'
		);
	if (errors.some((message) => message.includes('Image target not found')))
		notes.add('Check image paths or set imageRoot relative to the Markdown folder.');
	if (errors.some((message) => message.includes('link target not found')))
		notes.add(
			'Check source paths and headings. Use fragmentAliases for moved sections or externalLinks for hosted pages.'
		);
	if (warnings.some((message) => message.includes('site.repositoryUrl')))
		notes.add('Set site.repositoryUrl to a GitHub repository to keep source links.');
	return {
		config,
		frameworks,
		pages: manifest.pages.length,
		mdxFiles,
		generatedRepairs,
		headingRepairs,
		externalLinkSuggestions,
		notes: [...notes],
		errors,
		warnings
	};
}

export async function importDocs(args) {
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		options: {
			write: { type: 'boolean' },
			'dry-run': { type: 'boolean' },
			json: { type: 'boolean' },
			'generated-docs': { type: 'string' },
			'accept-external-links': { type: 'boolean' },
			'static-mdx': { type: 'boolean' }
		}
	});
	if (positionals.length > 1) throw new Error('Expected one Markdown directory.');
	if (values.write && values['dry-run']) throw new Error('Choose --write or --dry-run.');
	const root = process.cwd();
	const content = await resolveContent(
		positionals[0] ? path.resolve(positionals[0]) : defaultDirectory(root)
	);
	const plan = await planImport(
		root,
		content,
		values['static-mdx'],
		values['accept-external-links'],
		values['generated-docs'] === undefined
			? undefined
			: await resolveContent(path.resolve(values['generated-docs']))
	);
	const source = configSource(plan.config, commonJSConfig(root));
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
	console.log(`Found ${count(plan.pages, 'documentation page')} in ${plan.config.content.dir}.`);
	if (plan.frameworks.length) console.log('Detected ' + plan.frameworks.join(', ') + '.');
	console.log('\n' + source);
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
	if (plan.externalLinkSuggestions.length) {
		console.log(
			plan.config.externalLinks
				? 'Included external links (remote pages have not been checked)'
				: 'External link suggestions (remote pages have not been checked)'
		);
		for (const { pattern, url, occurrences, evidence } of plan.externalLinkSuggestions) {
			console.log(`  ${pattern} → ${url} (${count(occurrences, 'link')})`);
			console.log('    ' + evidence);
		}
		if (!plan.config.externalLinks) {
			console.log(
				values.write
					? 'Review these suggestions and add the mappings you want to externalLinks in ' +
							filename +
							'.'
					: 'Review these mappings. Add --accept-external-links to include them in the config.'
			);
		}
	}
	for (const note of plan.notes) console.log(note);
	console.log(
		`Validation found ${count(plan.errors.length, 'error')} and ${count(plan.warnings.length, 'warning')} with these settings.`
	);
	const issues = [...plan.errors, ...plan.warnings];
	for (const issue of issues.slice(0, 10)) console.log('  ' + issue);
	if (issues.length > 10) console.log('Use --json to see all issues.');
	if (values.write)
		console.log('Created ' + filename + '. Run mark-static check to validate the site.');
	else if (lstatSync(filename, { throwIfNoEntry: false }))
		console.log(
			'No files changed. Merge the suggestions you want into the existing ' + filename + '.'
		);
	else console.log('No files changed. Run again with --write to create ' + filename + '.');
}
