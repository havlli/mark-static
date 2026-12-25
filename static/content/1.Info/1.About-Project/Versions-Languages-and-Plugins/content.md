---
title: Versions, Languages and Plugins
description: Publish multiple documentation versions, translate the reader interface and extend the Markdown build.
order: 6
---

# Versions, Languages and Plugins

## Versions and languages

Keep your current pages where they are. Add either or both arrays to `markstatic.config.js`. The first entry in each array is the default.

```js
export default {
	versions: ['current', { id: 'v1', label: '1.x' }],
	locales: [
		{ id: 'en', label: 'English' },
		{ id: 'de', label: 'Deutsch', messages: { documentation: 'Handbuch' } }
	]
};
```

Save an earlier release of your Markdown and its assets under `docs/v1/`. Add translations inside each version. Standalone projects use `static/content/` in place of `docs/`.

| File | URL |
| --- | --- |
| `docs/index.md` | `/` |
| `docs/install.md` | `/content/install` |
| `docs/de/installation.md` | `/content/de/installation` |
| `docs/v1/index.md` | `/content/v1` |
| `docs/v1/de/installation.md` | `/content/v1/de/installation` |

Each version and language has its own navigation and search. Use ordinary relative links so a copied page still finds its neighbors. The switchers match pages by their slug path within each tree. To connect `installation.md` to `install.md`, add this frontmatter to the German page.

```md
---
translationKey: install
---

# Installation
```

Keys must be unique within a tree. For a nested page use a key like `guides/install`. A missing match opens the first page in the destination. Switching versions keeps the current language when available and otherwise uses that version's first available language. Missing translation folders and trees with only drafts stay out of the menus. Only matching translations in the current version receive `hreflang` links.

A string entry uses the same value for its ID and label. Use `dir` to select a different folder, for example `{ id: 'en', dir: 'english' }`. The first folder defaults to `.` and later folders default to their IDs. Keep folder names to one segment. Each version needs a directory for its default language. IDs and folder names start with a letter or digit and may also contain dots, underscores and hyphens. Locale IDs must be valid language tags such as `cs` or `de-AT`.

Filenames that would lose all their letters and digits under ASCII slug rules now keep Unicode characters. Mixed-script names keep their previous ASCII URLs unless you enable `locales`. To preserve an existing mixed-script URL when adding languages, set an explicit `slug` in frontmatter.

The interface includes English, German and Czech. The default language uses `site.docsLabel` if set. Other languages fall back to English. Override individual strings with `messages`. The page sets `lang` and infers text direction from the locale. Set `direction` to `rtl` or `ltr` to override it. Without `locales`, the site uses `site.language` or English.

## Build plugins

A plugin is a trusted Node module with a default export. Add a local module under `plugins/` beside your config, or install a plugin package in the project and use its package name. Specify the module as a string or pass JSON-compatible options.

```js
export default {
	plugins: [{ use: './plugins/product.mjs', options: { name: 'Acme' } }]
};
```

For example, save this as `plugins/product.mjs` to substitute a product name and require a heading on each published page.

```js
export default {
	transformMarkdown(source, { options }) {
		return source.replaceAll('{{product}}', () => options.name);
	},
	validatePage(page) {
		if (!page.headings.some((heading) => heading.depth === 1)) return 'Add an H1 heading.';
	}
};
```

Both hooks are optional and can be async. Implement at least one. Each receives a second argument with `file` relative to the content root, `version`, `locale` and `options`.

- `transformMarkdown` returns the complete Markdown source, including frontmatter. Transforms run in config order before draft filtering, search indexing, link checks and HTML sanitization. They can run concurrently on different files. The preview caches transformed documents between edits.
- `validatePage` receives a copy of the page metadata, including the route, headings, tags and frontmatter. Return nothing for success or a message or array of messages to stop generation. Validation runs only for pages included in the output.

Plugins run during preview, checks, generation, builds and export with the same permissions as the CLI. Use `--no-config` for unfamiliar projects. Restart the preview after editing plugins or config. Keep secrets out of options. The client bundle excludes plugin modules and options, but transformed content is public and the exported project includes the config.

For portable local plugins, keep helpers under `plugins/` and use relative imports or Node built-ins. Export copies JavaScript and JSON files in that folder, skipping hidden files, symlinks and `node_modules`. For installed plugins, export uses pnpm to lock the exact installed versions from the registry. Use published packages with a Node-resolvable main entry and their own dependencies.

## Interface strings

Override only the strings you need. Keep any placeholders such as `{count}`, `{query}`, `{title}` and `{name}`. These are the English defaults.

```js
const messages = {
	version: 'Version',
	language: 'Language',
	documentation: 'Documentation',
	navigation: 'Navigation',
	openMenu: 'Open navigation',
	closeMenu: 'Close navigation',
	sections: 'Content sections',
	pages: '{title} pages',
	repository: 'Open {name} repository',
	openSearch: 'Open search',
	closeSearch: 'Close search',
	search: 'Search documentation',
	loadingSearch: 'Loading search…',
	searchUnavailable: 'Search could not load. Reopen search to try again.',
	placeholder: 'Search…',
	results: 'Search results',
	available: 'Available pages: {count}',
	found: 'Results for {query}: {count}',
	closest: 'Closest matches for {query} ({count})',
	empty: 'No results found for',
	close: 'Close',
	navigate: 'Navigate',
	select: 'Select',
	light: 'Switch to light mode',
	dark: 'Switch to dark mode',
	skip: 'Skip to content',
	onThisPage: 'On this page',
	tabs: 'Example tabs',
	breadcrumb: 'Breadcrumb',
	openImage: 'Open image preview',
	image: 'Image preview',
	closeImage: 'Close image preview',
	notFound: 'Not found',
	error: 'This page is unavailable.',
	viewSource: 'View on GitHub',
	homeTitle: 'Convert Your Markdown Files to Static Site',
	homeDescription: 'Dynamic Markdown to static site generator with SvelteKit.'
};
```

Run `npx mark-static check` and `npx mark-static build` to check every version and language together. In a standalone project run `pnpm generate`, `pnpm docs:check` and `pnpm build`.
