import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	applyGeneratedDocs,
	extractMetadata,
	parseMarkdown,
	plainText
} from '../src/lib/markdown/metadata.js';
import { prepareMarkdown } from '../src/lib/markdown/render-content.js';
import { planHomepage } from '../src/lib/markdown/homepage.js';
import { createSearchEntry, searchBody } from '../src/lib/search.js';
import { visibilityReason } from '../src/lib/visibility.js';
import { planEditions } from './editions.mjs';
import { bookNavigation, orderChapters } from './summary.mjs';
import { discoverNavigation, savedNavigation } from './navigation-config.mjs';
import { sharedArticles } from './shared-markdown.mjs';
import { mystIndex, mystNavigation, mystTitles } from './myst.mjs';
import {
	assetDirectory,
	documentExtension,
	filenameKey,
	isPublicPath,
	markdownExtension,
	markdownExtensions,
	summaryNames
} from './content-paths.mjs';
import { resolvePythonPackages } from './python-api.mjs';
import { fileIncludes, resolveIncludeRoots, resolveRepositoryIncludes } from './includes.mjs';
import { loadPlugins, runPlugins } from './plugins.mjs';
import siteConfig from '../markstatic.config.js';

const landingStems = ['content', 'index', 'readme', '_index'];
const landingNames = landingStems.flatMap((name) => markdownExtensions.map((ext) => name + ext));
const staticLandingNames = [...landingNames, ...landingStems.map((name) => name + '.mdx')];
const DEFAULT_CONTENT_DIR = siteConfig.content?.dir ?? 'static/content';
const DEFAULT_OUTPUT_FILE = 'src/lib/generated/content.js';

const scriptPath = fileURLToPath(import.meta.url);
const defaultProjectRoot = path.resolve(path.dirname(scriptPath), '..');
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

export function stripOrderPrefix(value) {
	const stripped = value.replace(/^\d+[\s._-]+/, '').trim();
	return stripped || value.trim();
}

export function titleFromSegment(segment) {
	return stripOrderPrefix(segment).replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function slugify(value, unicode = false) {
	const slug = stripOrderPrefix(value)
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/['’]/g, '')
		.replace(/&/g, ' and ')
		.toLowerCase()
		.replace(unicode ? /[^\p{L}\p{N}\p{M}]+/gu : /[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');

	return slug || 'untitled';
}

function orderFromSegment(segment) {
	const match = segment.match(/^(\d+)(?=[\s._-]+)/);
	return match ? Number(match[1]) : undefined;
}

function toPosixPath(value) {
	return value.split(path.sep).join('/');
}

function encodePathSegment(segment) {
	return encodeURIComponent(segment);
}

async function readDirectory({ directories }, directory) {
	if (directories.has(directory)) return directories.get(directory);
	const entries = await fs.readdir(directory, { withFileTypes: true });
	directories.set(directory, entries);
	return entries;
}

export function isLandingFile(source) {
	return staticLandingNames.includes(path.posix.basename(source).toLowerCase());
}

function findLanding(context, directory) {
	const entries = context.pageEntries.get(directory);
	for (const name of context.staticMdx ? staticLandingNames : landingNames) {
		const file = entries.find((entry) => entry.isFile() && entry.name.toLowerCase() === name);
		if (!file) continue;
		const target = path.join(directory, file.name);
		if (context.documents.get(target)?.visibility !== 'snippet') return target;
	}
	return null;
}

function normalizeFrontmatter(data, sourcePath) {
	const frontmatter = {};

	if (data.title !== undefined) {
		if (typeof data.title !== 'string') {
			throw new Error(`${sourcePath}: frontmatter "title" must be a string`);
		}
		frontmatter.title = data.title.trim();
	}

	if (data.description !== undefined) {
		if (typeof data.description !== 'string') {
			throw new Error(`${sourcePath}: frontmatter "description" must be a string`);
		}
		frontmatter.description = data.description.trim();
	}

	if (data.slug !== undefined) {
		if (typeof data.slug !== 'string') {
			throw new Error(`${sourcePath}: frontmatter "slug" must be a string`);
		}
		frontmatter.slug = data.slug.trim();
	}

	if (data.translationKey !== undefined) {
		if (typeof data.translationKey !== 'string' || !data.translationKey.trim())
			throw new Error(sourcePath + ': frontmatter "translationKey" must be a non-empty string');
		frontmatter.translationKey = data.translationKey.trim();
	}

	if (data.order !== undefined) {
		const order = Number(data.order);
		if (!Number.isFinite(order)) {
			throw new Error(`${sourcePath}: frontmatter "order" must be a number`);
		}
		frontmatter.order = order;
	} else if (data.sidebar_position !== undefined) {
		// Treat foreign metadata as a hint. In particular, don't turn null,
		// booleans or empty strings into a position of zero.
		const value = data.sidebar_position;
		const position =
			typeof value === 'string' && /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value.trim())
				? Number(value)
				: value;
		if (Number.isFinite(position)) frontmatter.sidebar_position = position;
	}

	if (typeof data.sidebar_label === 'string' && data.sidebar_label.trim())
		frontmatter.sidebar_label = data.sidebar_label.trim();

	if (data.draft !== undefined) frontmatter.draft = data.draft;

	if (data.tags !== undefined) {
		if (typeof data.tags === 'string') {
			frontmatter.tags = data.tags
				.split(',')
				.map((tag) => tag.trim())
				.filter(Boolean);
		} else if (Array.isArray(data.tags) && data.tags.every((tag) => typeof tag === 'string')) {
			frontmatter.tags = data.tags.map((tag) => tag.trim()).filter(Boolean);
		} else {
			throw new Error(`${sourcePath}: frontmatter "tags" must be a string or string array`);
		}
	}

	return frontmatter;
}

function normalizeFallbackTitles(entries = {}) {
	if (!entries || typeof entries !== 'object' || Array.isArray(entries))
		throw new Error('fallbackTitles must map Markdown source paths to titles.');
	const titles = new Map();
	for (const [source, title] of Object.entries(entries)) {
		if (typeof title !== 'string' || !title.trim())
			throw new Error(source + ': fallbackTitles must contain non-empty strings.');
		titles.set(source, title.trim());
	}
	return titles;
}

async function readDocument(context, file) {
	const { contentRoot, documents, stats } = context;
	if (documents.has(file)) return documents.get(file);
	const source = toPosixPath(path.relative(contentRoot, file));
	// Choosing a file or subfolder inside docs/_drafts must not erase the
	// draft marker. Keep it even when a nested path owns the root route.
	const visibilityPath = toPosixPath(path.relative(context.rootDir, file));
	const raw = await fs.readFile(file, 'utf8');
	let { content, data } = parseMarkdown(raw, source);
	let visibility = visibilityReason(data, visibilityPath);
	// A transform may add a restriction, but must never strip one from the
	// source. Never pass excluded private content to a plugin.
	if (!visibility || (visibility === 'draft' && context.includeDrafts)) {
		const markdown = await runPlugins(context, 'transformMarkdown', raw, source);
		if (markdown !== raw) {
			({ content, data } = parseMarkdown(markdown, source));
			visibility = visibilityReason(data, visibilityPath) ?? visibility;
		}
	}
	if (visibility?.startsWith('invalid '))
		throw new Error(
			source + ': frontmatter "' + visibility.slice('invalid '.length) + '" must be true or false'
		);
	if (stats) stats.parsed++;
	if (visibility && visibility !== 'draft') {
		// The omission report needs only a reason. Keep the body, titles,
		// redirects and dependencies out of every downstream cache.
		const excluded = { visibility };
		documents.set(file, excluded);
		return excluded;
	}
	if (visibility === 'draft') data.draft = true;
	const skipped = visibility === 'draft' && !context.includeDrafts;
	const shared = skipped ? undefined : context.sharedArticle?.(source, data, content);
	const body = skipped
		? content
		: applyGeneratedDocs(shared?.body ?? content, context.generatedDocs?.[source], source);
	const includes = skipped || context.singleFile ? undefined : fileIncludes(context, source, body);
	const document = {
		visibility,
		shared,
		body,
		includes,
		frontmatter: normalizeFrontmatter(data, source),
		docId: typeof data.id === 'string' ? data.id.trim() : undefined,
		subtitle: [data.hero?.tagline, data.titleTemplate].find(
			(text) => typeof text === 'string' && text.trim() && !text.includes(':title')
		),
		redirectFrom: data.redirect_from,
		permalink: data.permalink,
		variants: Array.isArray(data.params?.variants) ? data.params.variants : [],
		furtherReading: data.further_reading,
		collectionType:
			data[path.posix.basename(path.posix.dirname(source)).replace(/s$/, '') + '_type'],
		...extractMetadata(body, includes),
		fallbackTitle: context.fallbackTitles.get(source)
	};
	documents.set(file, document);
	return document;
}

function readNodeDescriptor(context, absolutePath, segment, fallbackOrder, isFile) {
	const contentPath = isFile ? absolutePath : findLanding(context, absolutePath);
	const sourceSegment = isFile ? segment.replace(documentExtension, '') : segment;
	let document = contentPath && context.documents.get(contentPath);
	// An excluded landing page can have public children. Keep its metadata
	// private and prevent off-site fallbacks from claiming its clean URL.
	if (document?.visibility && !(document.visibility === 'draft' && context.includeDrafts)) {
		const source = toPosixPath(path.relative(context.contentRoot, contentPath));
		context.draftPaths?.add(source.replace(documentExtension, ''));
		if (!isFile) context.draftPaths?.add(path.posix.dirname(source));
		document = null;
	}
	const { frontmatter = {}, markdownTitle, htmlTitle } = document ?? {};
	for (const symbol of document?.includes?.apiSymbols ?? []) context.apiSymbols.set(symbol, true);
	// A site-wide HTML banner is a real H1, but reusing it for every navigation
	// entry would hide the individual page names.
	let title =
		frontmatter.title ||
		markdownTitle ||
		(htmlTitle !== context.bannerTitle && htmlTitle) ||
		document?.fallbackTitle ||
		titleFromSegment(sourceSegment);
	if (
		context.inferTitle &&
		document &&
		!frontmatter.title &&
		!markdownTitle &&
		!htmlTitle &&
		!document.fallbackTitle &&
		title.trim()
	) {
		title = context.inferTitle(toPosixPath(path.relative(context.contentRoot, contentPath)), title);
		document = { ...document, fallbackTitle: title };
	}
	const position =
		frontmatter.order ?? frontmatter.sidebar_position ?? orderFromSegment(sourceSegment);
	// Docusaurus uses "/" to identify the original homepage. It isn't a
	// route segment. Keep a usable article URL alongside our own homepage.
	const customSlug = frontmatter.slug === '/' ? undefined : frontmatter.slug;
	const segmentName = customSlug || sourceSegment;
	// Preserve existing mixed-script URLs, but never discard the entire filename.
	const unicode =
		context.unicodeSlugs || !/[a-z0-9]/i.test(stripOrderPrefix(segmentName).normalize('NFKD'));
	const slug = slugify(segmentName, unicode).normalize('NFC');

	return {
		absolutePath,
		assetPath: isFile ? path.dirname(absolutePath) : absolutePath,
		document,
		contentPath,
		customSlug,
		frontmatter,
		hasContent: Boolean(document),
		isFile,
		order: position ?? fallbackOrder,
		ordered: position !== undefined,
		segment,
		sourceSegment,
		slug,
		title
	};
}

// A dollar sign is significant in API identifiers. Spell it out only for
// otherwise identical sibling filenames that could not share a route.
function distinguishIdentifiers(group, reserved) {
	if (group.some((item) => !item.isFile || item.customSlug)) return;
	const names = group.map((item) => stripOrderPrefix(item.sourceSegment));
	if (new Set(names.map((name) => name.replaceAll('$', ''))).size !== 1) return;
	const slugs = names.map((name, i) =>
		name.includes('$') ? slugify(name.replaceAll('$', '-dollar-'), true) : group[i].slug
	);
	if (new Set(slugs).size !== group.length) return;
	if (slugs.some((slug, i) => slug !== group[i].slug && reserved.has(slug))) return;
	return group.map((item, i) => ({ ...item, slug: slugs[i] }));
}

// Keep the file's metadata and relative asset base for the folder.
function withLanding(file, folder) {
	return {
		...file,
		isFile: false,
		absolutePath: folder.absolutePath,
		children: folder.children
	};
}

// Older manuals used .markdown for excerpts without publishing the rest
// of the file. Discover actual include dependencies before assigning routes,
// regardless of which directory happens to be visited first.
async function indexDocument(context, file) {
	const document = await readDocument(context, file);
	for (const { absolute, snippet } of document.includes?.files.values() ?? [])
		if (snippet) context.snippets.add(filenameKey(absolute));
}

async function indexDirectory(context, absolutePath, pending) {
	const { excluded } = context;
	const entries = await readDirectory(context, absolutePath);
	// A previous production snapshot inside the source may contain Markdown
	// for articles that are private or deleted in the current selection.
	if (entries.some((entry) => entry.name === '.mark-static-build' && entry.isFile())) {
		context.pageEntries.set(absolutePath, []);
		return;
	}
	const pageEntries = entries.filter((entry) => {
		const file = path.join(absolutePath, entry.name);
		if (entry.name.startsWith('.') || entry.name === 'node_modules' || excluded.has(file))
			return false;
		if (entry.isDirectory()) return true;
		if (!entry.isFile()) return false;
		const mdx = /\.mdx$/i.test(entry.name);
		if (mdx && context.stats) context.stats.mdxFiles = (context.stats.mdxFiles ?? 0) + 1;
		return markdownExtension.test(entry.name) || (mdx && context.staticMdx);
	});
	context.pageEntries.set(absolutePath, pageEntries);
	const documents = [];
	for (const entry of pageEntries) {
		if (!entry.isFile()) continue;
		const file = path.join(absolutePath, entry.name);
		if (/\.markdown$/i.test(entry.name)) pending.push(file);
		else documents.push(indexDocument(context, file));
	}
	await Promise.all(documents);
	for (const entry of pageEntries) {
		if (entry.isDirectory())
			await indexDirectory(context, path.join(absolutePath, entry.name), pending);
	}
}

function readChildDescriptors(context, absolutePath, landing) {
	const pageEntries = context.pageEntries
		.get(absolutePath)
		.filter((entry) => path.join(absolutePath, entry.name) !== landing);
	const descriptors = pageEntries.map((entry, index) =>
		readNodeDescriptor(
			context,
			path.join(absolutePath, entry.name),
			entry.name,
			index + 1,
			entry.isFile()
		)
	);

	const groups = new Map();
	const emptyFolders = new Map();
	for (const item of descriptors) {
		if (item.isFile && !item.hasContent) continue;
		if (!item.isFile) {
			item.children = readChildDescriptors(context, item.absolutePath, item.contentPath);
			if (!item.hasContent && !item.children.length) {
				// Preserve conventional landing links without reserving a slug.
				const name = item.segment.toLowerCase();
				emptyFolders.set(name, emptyFolders.has(name) ? null : item);
				continue;
			}
		}
		if (!groups.has(item.slug)) groups.set(item.slug, []);
		groups.get(item.slug).push(item);
	}
	const children = [];
	const reserved = new Set(groups.keys());
	for (const [slug, group] of groups) {
		if (group.length === 1) {
			const [item] = group;
			const folder =
				item.isFile && !item.customSlug && emptyFolders.get(item.sourceSegment.toLowerCase());
			children.push(folder ? withLanding(item, folder) : item);
			continue;
		}
		const identifiers = distinguishIdentifiers(group, reserved);
		if (identifiers) {
			for (const item of identifiers) reserved.add(item.slug);
			children.push(...identifiers);
			continue;
		}
		const file = group.find((item) => item.isFile);
		const folder = group.find((item) => !item.isFile);
		// Pair a matching filename and directory only. Explicit overrides and
		// unrelated names that happen to slugify alike still need author input.
		if (
			group.length !== 2 ||
			!file ||
			!folder ||
			file.customSlug ||
			folder.customSlug ||
			file.sourceSegment.toLowerCase() !== folder.segment.toLowerCase()
		) {
			const parent = toPosixPath(path.relative(context.contentRoot, absolutePath)) || absolutePath;
			const names = group.map((item) => JSON.stringify(item.segment)).join(' and ');
			const overrides = group
				.filter((item) => item.customSlug)
				.map((item) =>
					JSON.stringify(toPosixPath(path.relative(context.contentRoot, item.contentPath)))
				);
			const hint = overrides.length
				? '. Change the frontmatter slug in ' + overrides.join(' or ') + '.'
				: '';
			throw new Error(`Duplicate slug "${slug}" below ${parent}: ${names}${hint}`);
		}
		if (!folder.hasContent) {
			children.push(withLanding(file, folder));
		} else {
			// Keep the directory landing and its descendants at their original URLs.
			// Reserve every sibling before assigning a URL to the second page.
			let alternative = slug + '-overview';
			for (let i = 2; reserved.has(alternative); i++) alternative = slug + '-overview-' + i;
			reserved.add(alternative);
			children.push(folder, { ...file, slug: alternative });
		}
	}
	// Docusaurus positions may be sparse. Keep unnumbered siblings after
	// positioned entries without changing the order in other directories.
	const positioned = children.some((item) => item.frontmatter.sidebar_position !== undefined);
	return children.sort((a, b) => {
		if (positioned && a.ordered !== b.ordered) return a.ordered ? -1 : 1;
		return a.order - b.order || collator.compare(a.title, b.title);
	});
}

function findFirstPageRoute(node) {
	if (node.route) return node.route;

	for (const child of node.children) {
		const route = findFirstPageRoute(child);
		if (route) return route;
	}

	return null;
}

async function readNavigationNode(descriptor, context, parent) {
	const ordered = parent.ordered || descriptor.ordered;
	const nextSlugSegments = descriptor.home ? [] : [...parent.slugSegments, descriptor.slug];
	const { prefix } = context.edition;
	const slugPath = [prefix, ...nextSlugSegments].filter(Boolean).join('/');
	const sourcePath = toPosixPath(path.relative(context.contentRoot, descriptor.absolutePath));
	const sourceContentPath = descriptor.contentPath
		? toPosixPath(path.relative(context.contentRoot, descriptor.contentPath))
		: null;
	const sourceAssetPath = toPosixPath(path.relative(context.contentRoot, descriptor.assetPath));
	const encodedContentPath = sourceContentPath
		? sourceContentPath.split('/').map(encodePathSegment).join('/')
		: null;
	const route = !slugPath ? '/' : `/content/${slugPath}`;
	const isPageIncluded = descriptor.hasContent;
	const title = descriptor.frontmatter.sidebar_label || descriptor.title;
	const breadcrumb = [
		...parent.breadcrumb,
		{ title, slug: descriptor.slug, route: isPageIncluded ? route : null }
	];

	const children = [];
	const node = {
		id: slugPath || '/',
		title,
		slug: descriptor.slug,
		slugPath,
		sourcePath,
		order: descriptor.order,
		route: isPageIncluded ? route : null,
		firstPageRoute: null,
		children
	};

	const childDescriptors = descriptor.children ?? [];

	if (isPageIncluded) {
		// Prepare only published pages. The link checker and search share the
		// sanitized DOM and the same incremental cache.
		let { document } = descriptor;
		// A Hugo glossary landing takes its definitions from the published
		// child pages. Derive it anew so edits and draft changes affect the index.
		if (
			!descriptor.isFile &&
			/^(?:[ \t]*\r?\n)* {0,3}\{\{%[ \t]*glossary[ \t]*%\}\}\s*$/.test(document.body)
		) {
			const entries = childDescriptors
				.filter((item) => item.hasContent && item.isFile)
				.sort((a, b) => collator.compare(a.title, b.title));
			const glossary = entries.map(({ title, slug, document }) => ({
				title,
				id: slug,
				variants: document.variants
			}));
			const body = entries
				.map(
					(item) => '## ' + plainText(item.title) + ' {#' + item.slug + '}\n\n' + item.document.body
				)
				.join('\n\n');
			document = {
				...document,
				body,
				glossary,
				includes: fileIncludes(context, sourceContentPath, body)
			};
		}
		const { body } = document;
		const previous = context.rendered?.get(sourceContentPath);
		const allowAlias = (alias) =>
			!Object.hasOwn(context.fragmentAliases, sourceContentPath + '#' + alias);
		const prepared =
			previous?.body === body &&
			previous.includes === document.includes &&
			[...previous.guideSymbols].every(
				([symbol, known]) => context.apiSymbols.has(symbol) === known
			)
				? previous
				: {
						body,
						includes: document.includes,
						...(await prepareMarkdown(body, allowAlias, document.includes, context.apiSymbols))
					};
		context.prepared?.set(sourceContentPath, prepared);
		const page = {
			edition: prefix,
			translationKey: descriptor.frontmatter.translationKey || nextSlugSegments.join('/') || '/',
			id: slugPath || '/',
			title: descriptor.title,
			description: descriptor.frontmatter.description || '',
			tags: descriptor.frontmatter.tags || [],
			draft: descriptor.frontmatter.draft || false,
			route,
			slugPath,
			sourcePath,
			// Finalize the public URL once all published routes are known.
			assetsBase: sourceAssetPath,
			contentFile: `/content/${encodedContentPath}`,
			order: descriptor.order,
			breadcrumb,
			headings: prepared.headings,
			searchText: searchBody(prepared.sections),
			frontmatter: descriptor.frontmatter
		};

		if (context.keys?.has(page.translationKey))
			throw new Error(
				sourceContentPath +
					': Duplicate translationKey "' +
					page.translationKey +
					'" also used by ' +
					context.keys.get(page.translationKey)
			);
		context.keys?.set(page.translationKey, sourceContentPath);
		context.candidates.push({
			prepared,
			node,
			page,
			document,
			source: sourceContentPath,
			sections: prepared.sections,
			fallbackTitle: document.fallbackTitle,
			subtitle: document.subtitle,
			// Check the sanitized output. Framework setup scripts and components
			// can occupy an entire source file without displaying anything.
			visible: prepared.sections.length > 0 || prepared.resources.length > 0,
			ordered
		});
		context.documentsByRoute?.set(route, document);
	}

	for (const childDescriptor of childDescriptors) {
		const child = await readNavigationNode(childDescriptor, context, {
			breadcrumb,
			ordered,
			slugSegments: nextSlugSegments
		});
		if (child) children.push(child);
	}

	node.firstPageRoute = findFirstPageRoute(node);

	return node.route || node.children.length > 0 ? node : null;
}

// Titles can come from later documents. Re-lex only an article whose implicit
// captions changed, keeping cached search text and rendered links in sync.
async function resolveMyst(context) {
	const { candidates, contentRoot, editionRoot } = context;
	if (
		!candidates.some(
			({ prepared }) =>
				prepared.mystTargets.length ||
				prepared.mystTrees.length ||
				prepared.resources.some((r) => r.myst || r.implicit)
		)
	)
		return;
	const index = mystIndex(
		candidates,
		toPosixPath(path.relative(contentRoot, editionRoot)),
		contentRoot
	);
	context.mystEditions?.set(context.edition.prefix, index);
	for (const item of candidates) {
		const { prepared, source, page } = item;
		const titles = mystTitles(index, source, prepared.resources);
		const previous = prepared.mystTitles;
		if (
			titles.size === (previous?.size ?? 0) &&
			[...titles].every(([key, title]) => previous.get(key) === title)
		)
			continue;
		const { body, includes } = prepared;
		const result = await prepareMarkdown(
			body,
			(alias) => !Object.hasOwn(context.fragmentAliases, source + '#' + alias),
			includes,
			context.apiSymbols,
			titles
		);
		// Keep the initial, unexpanded captions as the lookup source. Two
		// headings can reference each other across incremental rebuilds.
		context.prepared?.set(source, {
			body,
			includes,
			...result,
			mystTargets: prepared.mystTargets,
			mystHeadings: prepared.mystHeadings ?? prepared.headings
		});
		page.headings = result.headings;
		page.searchText = searchBody(result.sections);
		item.sections = result.sections;
	}
	return index;
}

async function projectNavigation(navigation, context, config, options) {
	const project = options.importProject ?? options.autoRepair;
	if (context.edition.prefix || (!project && config.navigation === undefined)) return;
	const warn = (source, message) => options.navigationReport?.warnings.push({ source, message });
	const settings =
		config.navigation !== undefined
			? savedNavigation(config.navigation)
			: await discoverNavigation(context, project, options.watchImage, warn);
	if (!settings) return;
	const ordered = orderChapters(navigation, context, settings.items, {
		onMissing: (file) => warn(settings.source, 'Missing or ambiguous chapter: ' + file)
	});
	if (!ordered) return;
	for (const file of ordered.duplicates)
		warn(settings.source, 'Duplicate chapter: ' + file + '. Using its first position.');
	if (options.navigationReport && config.navigation === undefined)
		options.navigationReport.settings = settings;
	return ordered;
}

export async function createContentManifest(options = {}) {
	const projectRoot = path.resolve(options.rootDir || defaultProjectRoot);
	const input = path.resolve(projectRoot, options.contentDir || DEFAULT_CONTENT_DIR);
	const includeDrafts = options.includeDrafts ?? process.env.INCLUDE_DRAFTS === 'true';
	const config = options.config ?? siteConfig;
	const entry = await fs.lstat(input).catch((error) => {
		if (error.code !== 'ENOENT') throw error;
	});
	// Recheck the selected file on every refresh. An editor can replace a
	// watched path, and it must never become a symlink or an entire tree.
	const singleFile = config.singleFile || entry?.isFile();
	if (singleFile) {
		if (!entry?.isFile() || !markdownExtension.test(input) || !isPublicPath(path.basename(input)))
			throw new Error('Expected a regular, non-hidden .md file or .markdown file: ' + input);
	} else if (!entry) {
		throw new Error(`Content directory does not exist: ${input}`);
	}
	const contentRoot = singleFile ? path.dirname(input) : input;
	if (config.staticMdx !== undefined && typeof config.staticMdx !== 'boolean')
		throw new Error('staticMdx must be true or false.');
	if (
		config.generatedDocs !== undefined &&
		(!config.generatedDocs ||
			typeof config.generatedDocs !== 'object' ||
			Array.isArray(config.generatedDocs))
	)
		throw new Error('generatedDocs must map Markdown source paths to generated content.');
	const { editions: planned, excluded } = await planEditions(
		singleFile ? { site: config.site } : config,
		contentRoot,
		options.excludeDir
	);
	const context = {
		rootDir: projectRoot,
		contentRoot,
		singleFile,
		excluded,
		includeRoots: resolveIncludeRoots(contentRoot, config.includeRoots),
		snippetRoots: options.snippetRoots ?? {},
		repositoryPath: config.site?.repositoryPath,
		repositoryIncludes: resolveRepositoryIncludes(contentRoot, config.repositoryIncludes),
		pythonPackages: resolvePythonPackages(contentRoot, config.pythonPackages),
		pythonModules: new Map(),
		pythonDirectories: new Map(),
		staticMdx: config.staticMdx,
		sharedArticle: singleFile
			? undefined
			: sharedArticles(
					contentRoot,
					options.importProject ?? options.autoRepair,
					config.sharedMarkdown
				),
		generatedDocs: config.generatedDocs,
		draftPaths: options.draftPaths,
		fallbackTitles: normalizeFallbackTitles(config.fallbackTitles),
		inferTitle: options.inferTitle ?? (singleFile ? (_source, title) => title : undefined),
		fragmentAliases: config.fragmentAliases ?? {},
		unicodeSlugs: Boolean(config.locales),
		plugins: await loadPlugins(config.plugins, options.pluginRoot ?? projectRoot),
		includeDrafts,
		directories: options.cache?.directories ?? new Map(),
		documents: options.cache?.documents ?? new Map(),
		pageEntries: new Map(),
		snippets: new Set(),
		stats: options.stats,
		documentsByRoute: options.documentsByRoute,
		rendered: options.cache?.rendered,
		prepared: options.prepared,
		mystEditions: options.mystEditions,
		searchIndex: [],
		pages: []
	};

	if (!singleFile) {
		// Recompute on every edit. Removing an include can turn its source
		// back into an independent page, and adding one must remove the route.
		for (const [file, doc] of context.documents)
			if (doc.visibility === 'snippet') context.documents.delete(file);
		const candidates = [];
		for (const { root, ...edition } of planned) {
			context.edition = edition;
			context.editionRoot = root;
			const pending = [];
			await indexDirectory(context, root, pending);
			for (const file of pending) {
				candidates.push(file);
				if (!context.snippets.has(filenameKey(file))) await indexDocument(context, file);
			}
		}
		// An include may use a different spelling, or appear in a later
		// article. Retain the actual directory spelling for the inventory.
		for (const file of candidates)
			if (context.snippets.has(filenameKey(file)))
				context.documents.set(file, { visibility: 'snippet' });
	}

	const editions = [];
	for (const { root, ...edition } of planned) {
		context.edition = edition;
		context.apiSymbols = new Map();
		context.candidates = [];
		context.editionRoot = root;
		// A flat preview (--no-config) may contain all translations in one tree.
		context.keys = config.locales || config.versions ? new Map() : null;
		if (singleFile) await readDocument(context, input);
		const landing = singleFile ? input : findLanding(context, root);
		context.bannerTitle = undefined;
		const home = landing && readNodeDescriptor(context, landing, path.basename(landing), 0, true);
		context.bannerTitle = home?.document?.htmlTitle;
		const rootDescriptors = singleFile ? [] : readChildDescriptors(context, root, landing);

		if (home) rootDescriptors.unshift({ ...home, home: true });
		const navigation = [];
		for (const descriptor of rootDescriptors) {
			const node = await readNavigationNode(descriptor, context, {
				breadcrumb: [],
				slugSegments: []
			});
			if (node) navigation.push(node);
		}

		if (context.candidates.length) {
			const myst = await resolveMyst(context);
			// A book is scoped to the current language and version. Keep its
			// summary article available at its original URL for links and checks.
			const summaries = summaryNames.map((name) =>
				toPosixPath(path.relative(contentRoot, path.join(root, name)))
			);
			const summary = context.candidates.find(
				({ source, page }) => summaries.includes(source) && !page.draft
			);
			const book = summary && bookNavigation(navigation, context, summary);
			if (book) {
				edition.summaryRoute = book.summaryRoute;
				context.documentsByRoute?.set(book.summaryRoute, {
					...summary.document,
					duplicateChapters: book.duplicates,
					fallbackTitle: summary.page.title
				});
			}
			const ordered =
				book ??
				(singleFile ? undefined : await projectNavigation(navigation, context, config, options)) ??
				(myst && mystNavigation(navigation, context, myst));
			const candidates = ordered?.candidates ?? context.candidates;
			for (const { page, source, sections } of candidates) {
				await runPlugins(context, 'validatePage', page, source);
				context.pages.push(page);
				context.searchIndex.push(createSearchEntry(page, sections));
			}
			editions.push({
				...edition,
				navigation: ordered?.navigation ?? navigation,
				...planHomepage(candidates, edition, singleFile ? { site: config.site } : config)
			});
		} else if (!edition.prefix) {
			const hint =
				!config.staticMdx && context.stats?.mdxFiles
					? '. Set staticMdx to true or run mark-static import with --static-mdx to include MDX files.'
					: '';
			throw new Error(
				'No Markdown content pages were found in ' + (singleFile ? input : root) + hint
			);
		}
	}

	const seenSlugPaths = new Set();
	const seenRoutes = new Set();
	const routeDirectories = options.routeDirectories ?? new Map();
	for (const page of context.pages) {
		if (seenSlugPaths.has(page.slugPath)) {
			throw new Error(`Duplicate page slug path: ${page.slugPath}`);
		}
		if (seenRoutes.has(page.route)) {
			throw new Error(`Duplicate page route: ${page.route}`);
		}
		seenSlugPaths.add(page.slugPath);
		seenRoutes.add(page.route);
		// SvelteKit emits <slug>.html and <slug>/__data.json. The leaf
		// directory must therefore have the same casing as the route too.
		for (let dir = page.slugPath; dir && dir !== '.'; dir = path.posix.dirname(dir)) {
			const key = dir.normalize('NFC').toLowerCase();
			if (routeDirectories.has(key)) break;
			routeDirectories.set(key, dir);
		}
	}
	for (const page of context.pages) {
		const dir = assetDirectory(page.assetsBase, routeDirectories);
		page.assetsBase = dir
			? '/content/' + dir.split('/').map(encodePathSegment).join('/')
			: '/content';
	}

	return {
		generatedAt: new Date(0).toISOString(),
		...(singleFile && { singleFile: true }),
		contentDir: toPosixPath(path.relative(projectRoot, contentRoot)),
		firstPageRoute: editions[0].firstPageRoute,
		editions,
		navigation: editions[0].navigation,
		pages: context.pages,
		searchIndex: context.searchIndex
	};
}

export async function writeContentManifest(options = {}) {
	const projectRoot = path.resolve(options.rootDir || defaultProjectRoot);
	const outputFile = path.resolve(projectRoot, options.outputFile || DEFAULT_OUTPUT_FILE);
	const manifest = await createContentManifest(options);
	const contents = manifestModule(manifest);

	await fs.mkdir(path.dirname(outputFile), { recursive: true });
	await fs.writeFile(outputFile, contents);

	return { manifest, outputFile };
}

export function manifestModule(manifest) {
	return `export const contentManifest = ${JSON.stringify({ ...manifest, navigation: undefined }, null, 2)};\n\nexport const navigation = contentManifest.editions[0].navigation;\ncontentManifest.navigation = navigation;\nexport const pages = contentManifest.pages;\nexport const pagesBySlugPath = Object.fromEntries(pages.map((page) => [page.slugPath, page]));\nexport const pagesByRoute = Object.fromEntries(pages.map((page) => [page.route, page]));\nexport const searchIndex = contentManifest.searchIndex;\nexport const firstPageRoute = contentManifest.firstPageRoute;\n`;
}

if (scriptPath === path.resolve(process.argv[1] || '')) {
	const { manifest, outputFile } = await writeContentManifest();
	console.log(`Generated ${manifest.pages.length} content pages into ${outputFile}`);
}
