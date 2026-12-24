import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractHeadings, parseMarkdown } from '../src/lib/markdown/metadata.js';
import { planEditions } from './editions.mjs';
import { loadPlugins, runPlugins } from './plugins.mjs';
import siteConfig from '../markstatic.config.js';

const landingNames = ['content.md', 'index.md', 'readme.md'];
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

function orderFromSegment(segment, fallback) {
	const match = segment.match(/^(\d+)(?=[\s._-]+)/);
	return match ? Number(match[1]) : fallback;
}

function toPosixPath(value) {
	return value.split(path.sep).join('/');
}

function encodePathSegment(segment) {
	return encodeURIComponent(segment);
}

async function exists(filePath) {
	try {
		await fs.access(filePath);
		return true;
	} catch {
		return false;
	}
}

async function readDirectory({ directories }, directory) {
	if (directories.has(directory)) return directories.get(directory);
	const entries = await fs.readdir(directory, { withFileTypes: true });
	directories.set(directory, entries);
	return entries;
}

async function findLanding(context, directory) {
	const entries = await readDirectory(context, directory);
	for (const name of landingNames) {
		const file = entries.find((entry) => entry.isFile() && entry.name.toLowerCase() === name);
		if (file) return path.join(directory, file.name);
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
	}

	if (data.draft !== undefined) {
		if (typeof data.draft !== 'boolean') {
			throw new Error(`${sourcePath}: frontmatter "draft" must be true or false`);
		}
		frontmatter.draft = data.draft;
	}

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

function removeCodeBlocks(markdown) {
	return markdown
		.replace(/```[\s\S]*?```/g, ' ')
		.replace(/~~~[\s\S]*?~~~/g, ' ')
		.replace(/`[^`]*`/g, ' ');
}

function plainTextFromMarkdown(markdown) {
	return removeCodeBlocks(markdown)
		.replace(/!\[[^\]]*]\([^)]*\)/g, ' ')
		.replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
		.replace(/^#{1,6}\s+/gm, '')
		.replace(/<[^>]*>/g, ' ')
		.replace(/[>*_~`#[\]()-]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

async function readDocument(context, file) {
	const { contentRoot, documents, stats } = context;
	if (documents.has(file)) return documents.get(file);
	const source = toPosixPath(path.relative(contentRoot, file));
	const markdown = await runPlugins(
		context,
		'transformMarkdown',
		await fs.readFile(file, 'utf8'),
		source
	);
	const { content: body, data } = parseMarkdown(markdown);
	const document = {
		body,
		frontmatter: normalizeFrontmatter(data, source),
		headings: extractHeadings(body),
		searchText: plainTextFromMarkdown(body)
	};
	if (stats) stats.parsed++;
	documents.set(file, document);
	return document;
}

async function readNodeDescriptor(context, absolutePath, segment, fallbackOrder, isFile) {
	const contentPath = isFile ? absolutePath : await findLanding(context, absolutePath);
	const sourceSegment = isFile ? segment.replace(/\.md$/i, '') : segment;
	let document = contentPath && (await readDocument(context, contentPath));
	// A draft landing page can have public children. Keep its metadata private.
	if (document?.frontmatter.draft && !context.includeDrafts) document = null;
	const { frontmatter = {}, headings = [], body, searchText } = document ?? {};
	const title =
		frontmatter.title ||
		headings.find((heading) => heading.depth === 1)?.title ||
		titleFromSegment(sourceSegment);
	const order = frontmatter.order ?? orderFromSegment(sourceSegment, fallbackOrder);
	const slug = slugify(frontmatter.slug || sourceSegment, context.unicodeSlugs).normalize('NFC');

	return {
		absolutePath,
		assetPath: isFile ? path.dirname(absolutePath) : absolutePath,
		body,
		contentPath,
		frontmatter,
		headings,
		hasContent: Boolean(document),
		searchText,
		isFile,
		order,
		segment,
		sourceSegment,
		slug,
		title
	};
}

async function readChildDescriptors(context, absolutePath, landing) {
	const { excluded } = context;
	const entries = await readDirectory(context, absolutePath);
	const pageEntries = entries.filter((entry) => {
		const file = path.join(absolutePath, entry.name);
		if (entry.name.startsWith('.') || entry.name === 'node_modules' || excluded.has(file))
			return false;
		if (entry.isDirectory()) return true;
		return entry.isFile() && /\.md$/i.test(entry.name) && file !== landing;
	});
	const descriptors = await Promise.all(
		pageEntries.map((entry, index) =>
			readNodeDescriptor(
				context,
				path.join(absolutePath, entry.name),
				entry.name,
				index + 1,
				entry.isFile()
			)
		)
	);

	return descriptors
		.filter((item) => !item.isFile || item.hasContent)
		.sort((a, b) => a.order - b.order || collator.compare(a.title, b.title));
}

function assertUniqueSiblingSlugs(descriptors, parentPath) {
	const seen = new Map();

	for (const descriptor of descriptors) {
		if (seen.has(descriptor.slug)) {
			throw new Error(
				`Duplicate slug "${descriptor.slug}" below ${parentPath}: "${seen.get(
					descriptor.slug
				)}" and "${descriptor.segment}"`
			);
		}
		seen.set(descriptor.slug, descriptor.segment);
	}
}

function createSearchEntry(page) {
	const breadcrumb = page.breadcrumb.map((item) => item.title);

	return {
		id: page.id,
		edition: page.edition,
		title: page.title,
		section: breadcrumb[0] || page.title,
		category: breadcrumb.length > 1 ? breadcrumb[breadcrumb.length - 2] : '',
		subcategory: page.title,
		breadcrumb,
		description: page.description,
		tags: page.tags,
		route: page.route,
		headings: page.headings,
		searchText: [breadcrumb.join(' '), page.description, page.tags.join(' '), page.searchText]
			.filter(Boolean)
			.join(' ')
	};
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
	const encodedAssetPath = sourceAssetPath
		.split('/')
		.filter(Boolean)
		.map(encodePathSegment)
		.join('/');
	const assetsBase = encodedAssetPath ? `/content/${encodedAssetPath}` : '/content';
	const route = !slugPath ? '/' : `/content/${slugPath}`;
	const isPageIncluded = descriptor.hasContent;
	const breadcrumb = [
		...parent.breadcrumb,
		{ title: descriptor.title, slug: descriptor.slug, route: isPageIncluded ? route : null }
	];

	const children = [];
	const node = {
		id: slugPath || '/',
		title: descriptor.title,
		slug: descriptor.slug,
		slugPath,
		sourcePath,
		order: descriptor.order,
		route: isPageIncluded ? route : null,
		firstPageRoute: null,
		children
	};

	if (isPageIncluded) {
		const { headings } = descriptor;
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
			assetsBase,
			contentFile: `/content/${encodedContentPath}`,
			order: descriptor.order,
			breadcrumb,
			headings,
			searchText: descriptor.searchText,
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
		await runPlugins(context, 'validatePage', page, sourceContentPath);
		context.pages.push(page);
		context.bodies?.set(route, descriptor.body);
	}

	const childDescriptors = descriptor.isFile
		? []
		: await readChildDescriptors(context, descriptor.absolutePath, descriptor.contentPath);
	assertUniqueSiblingSlugs(childDescriptors, sourcePath || context.contentRoot);

	for (const childDescriptor of childDescriptors) {
		const child = await readNavigationNode(childDescriptor, context, {
			breadcrumb,
			slugSegments: nextSlugSegments
		});
		if (child) children.push(child);
	}

	node.firstPageRoute = findFirstPageRoute(node);

	return node.route || node.children.length > 0 ? node : null;
}

export async function createContentManifest(options = {}) {
	const projectRoot = path.resolve(options.rootDir || defaultProjectRoot);
	const contentRoot = path.resolve(projectRoot, options.contentDir || DEFAULT_CONTENT_DIR);
	const includeDrafts = options.includeDrafts ?? process.env.INCLUDE_DRAFTS === 'true';

	if (!(await exists(contentRoot))) {
		throw new Error(`Content directory does not exist: ${contentRoot}`);
	}

	const config = options.config ?? siteConfig;
	const { editions: planned, excluded } = await planEditions(
		config,
		contentRoot,
		options.excludeDir
	);
	const context = {
		contentRoot,
		excluded,
		unicodeSlugs: Boolean(config.locales),
		plugins: await loadPlugins(config.plugins, options.pluginRoot ?? projectRoot),
		includeDrafts,
		directories: options.cache?.directories ?? new Map(),
		documents: options.cache?.documents ?? new Map(),
		stats: options.stats,
		bodies: options.bodies,
		pages: []
	};

	const editions = [];
	for (const { root, ...edition } of planned) {
		context.edition = edition;
		// A flat preview (--no-config) may contain all translations in one tree.
		context.keys = config.locales || config.versions ? new Map() : null;
		const start = context.pages.length;
		const landing = await findLanding(context, root);
		const rootDescriptors = await readChildDescriptors(context, root, landing);
		assertUniqueSiblingSlugs(rootDescriptors, root);

		if (landing) {
			const home = await readNodeDescriptor(context, landing, path.basename(landing), 0, true);
			rootDescriptors.unshift({ ...home, home: true });
		}
		const navigation = [];
		for (const descriptor of rootDescriptors) {
			const node = await readNavigationNode(descriptor, context, {
				breadcrumb: [],
				slugSegments: []
			});
			if (node) navigation.push(node);
		}

		if (context.pages.length > start) {
			editions.push({ ...edition, navigation, firstPageRoute: context.pages[start].route });
		} else if (!edition.prefix) {
			throw new Error('No Markdown content pages were found in ' + root);
		}
	}

	const seenSlugPaths = new Set();
	const seenRoutes = new Set();
	for (const page of context.pages) {
		if (seenSlugPaths.has(page.slugPath)) {
			throw new Error(`Duplicate page slug path: ${page.slugPath}`);
		}
		if (seenRoutes.has(page.route)) {
			throw new Error(`Duplicate page route: ${page.route}`);
		}
		seenSlugPaths.add(page.slugPath);
		seenRoutes.add(page.route);
	}

	return {
		generatedAt: new Date(0).toISOString(),
		contentDir: toPosixPath(path.relative(projectRoot, contentRoot)),
		firstPageRoute: context.pages[0].route,
		editions,
		navigation: editions[0].navigation,
		pages: context.pages,
		searchIndex: context.pages.map(createSearchEntry)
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
