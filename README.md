# mark-static

**mark-static** turns a folder of Markdown files into a static SvelteKit documentation site.

[Demo site](https://havlli.github.io/mark-static/)

## Preview an existing folder

Use Node.js 22.17 or newer. From a project with a `docs` folder, run:

```bash
npx mark-static dev ./docs
```

Open the local URL printed by the CLI. Edit a Markdown file to reload the preview. The CLI runs the packaged SvelteKit application in a temporary directory. It leaves the source folder and project files untouched. Stop the preview with Ctrl+C.

During development, the compiler caches Markdown and rendered pages in memory. An edit updates navigation and search, checks links against the new headings and routes, and reuses unchanged HTML. Changing a slug also updates pages linking to it. Only new or changed content assets need copying. Restarting the server or running a production build starts fresh.

## Build a static site

```bash
npx mark-static build ./docs
```

Publish the resulting `build/` directory on a static host. Both commands default to `./docs`. Pass `.` explicitly to use the current directory. For example, to deploy under a GitHub Pages project path:

```bash
npx mark-static build ./handbook --name "Team handbook" --base /handbook --out-dir public-docs
```

- `--base` sets the deployment path. It defaults to `BASE_PATH`, then `site.basePath`, then the domain root.
- `--out-dir` selects the output directory relative to the working directory. Use a new or empty directory. Later builds replace the generated directory, identified by `.mark-static-build`. Keep your own files elsewhere.
- `dev --port 4000` changes the preview port. Use `--host` to choose a listening address.
- Both commands support `--name` and `--include-drafts`. Only enable drafts when you intend to include their contents in the output.

For repeatable builds, install the CLI as a development dependency, commit your lockfile and use the same commands in CI:

```bash
npm install --save-dev mark-static
npx mark-static build
```

The package supplies the application, search, styling and build tools. Update the dependency to upgrade the renderer. From this checkout you can run `node scripts/create-site.mjs dev ./docs` or `node scripts/create-site.mjs build ./docs` after `pnpm install`.

Run `npx mark-static check` to validate the content and `npx mark-static preview` to serve the production build locally.

## Search the documentation

Press **Ctrl+K** or **Cmd+K** to search the current version and language. Type an API name such as `requestTimeout`, `fastify.listen` or `FST_ERR_NOT_FOUND`. Exact titles and headings rank above mentions in prose and code examples. You can also find a heading like `requestTimeout` by typing `request timeout`.

Type keywords in any order. For example, `pipelines transactions` finds **Transactions and pipelines**. Search favors titles and headings containing all the words, then looks for the words together in a section. You can leave out connecting words or type just the start of a word.

You can also ask a question such as `How do I use code groups?`. In English editions, search skips common connecting words and recognizes common word endings. It gives more weight to distinctive terms in the current edition and favors passages where the words appear close together. Exact headings and API names still take priority.

When a longer query has no complete match, search can suggest a section containing most of its keywords. It also tries nearby spellings even while you're typing. For example, both `reqeustTimeout` and `reqeustTi` can find `requestTimeout`. The dialog labels approximate results **Closest matches** and keeps your original query.

Fuzzy search works on queries up to six words and 64 characters long. It allows one edit for terms of four to eight characters and two edits for longer terms. Adding, removing or replacing a character counts as one edit, as does swapping two adjacent characters.

Each page appears once with its best matching section and a short excerpt. Press **Enter** to open the first result, use the arrow keys to choose another result, or press **Esc** to close search.

Search runs locally in the browser. The first time you open it, the site loads a static JSON index for that edition. Deploy the entire build directory, including the `mark-static-search-*.json` files.

## Upgrade a standalone site

From the root of a project scaffolded with pnpm, inspect the proposed changes and try the packaged renderer.

```bash
pnpm dlx mark-static@latest migrate
pnpm dlx mark-static@latest preview --legacy
```

`migrate` defaults to a read-only dry run. It identifies the app from its files and dependencies, so you can keep your own project version. It reports changes to the bundled app, build configuration and scripts. The preview loads your settings, content, static assets and `src/custom-theme.css` without changing the scaffold. Only preview or migrate projects whose code you trust.

To switch, stop the preview and run the following commands.

```bash
pnpm dlx mark-static@latest migrate --apply
pnpm dev
```

The CLI pins the renderer, updates the project scripts and lockfile, installs with lifecycle scripts disabled and verifies a production build. It keeps the original application source on disk. Port your own Svelte or Vite edits separately. If the plan lists customizations, review them before adding `--accept-customizations`. Custom scripts replaced during the switch remain available under `standalone:<name>`.

The local `.mark-static-migration/` backup holds the original package, lockfile and previous build. A failed install or build restores the original project files. To undo a successful migration, run `pnpm exec mark-static migrate --rollback`. Rollback checks for subsequent package and lockfile edits, restores the standalone files and reinstalls dependencies. Your Markdown edits stay in place. Keep the backup until you are satisfied with the change.

Commit the updated package and lockfile for CI. Future renderer upgrades use `pnpm add -D -E mark-static@latest`. Run `pnpm docs:check` and `pnpm build` after updating.

For an unreleased checkout, run `pnpm pack --pack-destination /tmp` in the renderer repository. Use `node scripts/create-site.mjs migrate /path/to/site --apply --package /tmp/mark-static-<version>.tgz` with the actual tarball name. The local dependency must remain available for subsequent installs.

## Markdown and assets

A root `index.md` or `README.md` becomes the homepage. Without one, the package-managed site shows the first page at the root. The same landing page convention works in subfolders. In a folder with multiple candidates the order is `content.md`, `index.md`, then `README.md`. Other Markdown files become separate pages.

Use ordinary relative Markdown links and keep images next to your pages:

```md
[Options](../reference.md#options)

![Diagram](./diagram.png)
```

The compiler resolves links to the published routes, including custom slugs, ordering prefixes, queries, heading anchors and deployment paths. A production build fails on missing local pages, assets or headings. The preview logs these issues so you can keep editing.

Only referenced assets from the content tree are copied. Source Markdown, hidden files, symlinks and draft-only assets stay out of the site. Keep linked files inside the content directory. Frontmatter is optional. Use `draft: true` to omit a page from the site and search index.

## Export an existing site

Use `eject` when you want to maintain the full SvelteKit source of a site you already previewed. From the project root, choose a new or empty destination outside your content and theme directories.

```bash
npx mark-static eject ../docs-app
cd ../docs-app
pnpm install --frozen-lockfile
pnpm docs:check
pnpm build
```

The original site stays in place. The copy has its own SvelteKit app, Vite configuration, pnpm lockfile and editing tools. It has no dependency on `mark-static`. Future framework upgrades are yours to manage.

- Markdown and referenced assets go into `static/content/`. The source includes drafts and their assets, so review it before sharing the project. The default production build excludes them.
- Resolved settings become a local `markstatic.config.js`. CSS, Svelte overrides and their supporting files move from `theme/` into `src/lib/theme/`. Migrated sites also retain their static assets and `src/custom-theme.css`.
- The exporter skips unreferenced assets, hidden files and symlinks in the Markdown folder. It leaves existing deployment files in the original project. Add `--deploy github-pages`, `--deploy netlify` or `--deploy vercel` for fresh provider files. The default is `static`.

Use `--from` to select another Markdown folder, or the equivalent `export` command with `--out-dir`. Both accept `--config`, `--no-config`, `--name`, `--theme`, `--background` and `--base`.

```bash
npx mark-static export ./handbook --out-dir ../handbook-app --deploy netlify
```

## Scaffold a standalone SvelteKit project

Choose this workflow when you want to maintain the SvelteKit app yourself. The scaffold uses pnpm 10. Previously generated apps keep their own source and dependencies until you migrate them.

Use the published package CLI to scaffold into the current empty directory:

```bash
pnpm dlx mark-static@latest init
```

Or create a new directory in one command:

```bash
pnpm dlx mark-static@latest my-docs
```

The CLI downloads the generator, guides you through a short setup, shows a project summary, writes a complete SvelteKit static documentation project, and then exits. The generated project is yours: it is private by default, includes a lockfile, and can be developed without keeping this repository around.

For a non-interactive run:

```bash
pnpm dlx mark-static@latest my-docs --yes --name "Acme Docs" --preset basic --theme forest --background aurora --deploy github-pages
```

Add `--install --git --git-commit` when you want the scaffold to install dependencies, initialize a local Git repository, and create the first commit before it exits:

```bash
pnpm dlx mark-static@latest my-docs --yes --install --git --git-commit
```

Then start the generated project:

```bash
cd my-docs
pnpm install
pnpm dev
```

From this repository checkout, use the local scaffold command:

```bash
pnpm install
pnpm create-site ../my-docs
```

The scaffold asks for:

- site name and description
- content preset: `minimal`, `basic`, or `api`
- theme preset: `default`, `forest`, or `mono`
- background: `aurora`, `grid`, or `none`
- deployment target: `github-pages`, `netlify`, `vercel`, or `static`
- whether to install dependencies
- whether to initialize Git
- whether to create an initial commit

Useful package CLI helpers:

```bash
pnpm dlx mark-static@latest --help
pnpm dlx mark-static@latest --list-presets
```

Local non-interactive run:

```bash
pnpm create-site ../acme-docs --yes --name "Acme Docs" --preset basic --theme forest --background aurora --deploy github-pages --install --git --git-commit
```

To scaffold into the current empty directory:

```bash
pnpm create-site init --name "Acme Docs"
```

Useful CLI helpers:

```bash
pnpm create-site --help
pnpm create-site --list-presets
```

## Generated Projects

Scaffolded sites include:

- `markstatic.config.js` for site identity, content directory, base path, and theme choices.
- `static/content` for Markdown pages and assets.
- `src/custom-theme.css` for project-specific CSS variable overrides.
- `pnpm-lock.yaml` and `.npmrc` for reproducible pnpm installs.
- Provider config for the selected deployment target.

The scaffold removes generator-only files, so the new project does not keep the `mark-static` CLI, test suite, demo content, or package publishing metadata.

## Add Content

Standalone sites read Markdown from `static/content` by default.

Use plain Markdown files for simple pages:

```txt
static/content/
  01.Getting Started.md
  02.Guides/
    01.Installation.md
    02.Configuration.md
```

Use `index.md` for folder landing pages:

```txt
static/content/
  02.Guides/
    index.md
    01.Installation.md
```

The older folder page model is still supported when a page needs local assets grouped beside it:

```txt
static/content/
  03.Reference/
    API/
      content.md
      diagram.png
```

Numeric prefixes are used for sorting and removed from URLs. Folder and file names can contain spaces, dots, mixed case, and punctuation; the generator normalizes them into URL-safe slugs and fails if sibling routes collide.

## Frontmatter

Frontmatter is optional. When present, it overrides file or folder derived metadata:

```md
---
title: OAuth Flow
description: Configure API authentication.
order: 30
slug: auth-flow
tags: [auth, api]
draft: false
---

# Auth Flow

Markdown content goes here.
```

Supported fields:

- `title`: navigation and page title.
- `description`: page metadata and search text.
- `order`: sort order within sibling files and folders.
- `slug`: URL segment override.
- `translationKey` matches equivalent pages across languages and versions.
- `tags`: search metadata.
- `draft`: exclude from generated pages unless `INCLUDE_DRAFTS=true`.

## Configure

Managed and standalone sites share `markstatic.config.js`. For managed sites the file is optional. The CLI looks in the working directory. Use `--config path/to/project.mjs` to select another file. Configured content paths and the `theme/` directory are relative to that file. An explicit Markdown directory on the command line takes precedence and resolves from the working directory.

The CLI runs the JavaScript configuration and plugins and compiles local Svelte overrides. Use `--no-config` to skip all three when previewing unfamiliar content. Restart the preview after changing the config file.

```js
export default {
	site: {
		name: 'Acme Docs',
		description: 'Acme product documentation.',
		docsLabel: 'Documentation',
		repositoryUrl: '',
		basePath: '/acme-docs',
		language: 'en'
	},
	content: {
		dir: 'static/content'
	},
	theme: {
		skeleton: 'wintry',
		preset: 'default',
		background: 'aurora'
	}
};
```

Use `basePath` for GitHub Pages project sites. Keep it empty for root-hosted targets like Netlify, Vercel, or a custom domain. For a managed site with a `docs/` folder, omit `content.dir`. Try a different look with `npx mark-static dev --theme forest --background grid`. The CLI validates the preset, background and installed Skeleton palette.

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

| File                         | URL                           |
| ---------------------------- | ----------------------------- |
| `docs/index.md`              | `/`                           |
| `docs/install.md`            | `/content/install`            |
| `docs/de/installation.md`    | `/content/de/installation`    |
| `docs/v1/index.md`           | `/content/v1`                 |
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

Enabling `locales` lets slugs keep letters from non-Latin scripts. Existing sites without this setting keep their original slug rules. To preserve an existing mixed-script URL when adding languages, set an explicit `slug` in frontmatter.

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

## Theme Overrides

For managed sites, put CSS in `theme/custom.css`. Standalone sites define tokens in `src/theme.css` and override them in `src/custom-theme.css`. A migrated project loads both custom files, with `theme/custom.css` last.

Common tokens:

- `--ms-page-bg`
- `--ms-text`
- `--ms-surface`
- `--ms-border`
- `--ms-accent`
- `--ms-focus-ring`
- `--ms-header-bg`
- `--ms-sidebar-bg`

Example:

```css
body {
	--ms-accent: oklch(58% 0.18 250deg);
	--ms-page-bg: oklch(99% 0.01 250deg);
}
```

### Override one component

Run `npx mark-static override --list` to see the available components. For example, `npx mark-static override header` creates `theme/components/Header.svelte`. The command refuses to overwrite an existing file.

```svelte
<script>
	let { children, site, href } = $props();
</script>

<a href={href('/')}>{site.name} home</a>
{@render children()}
```

Keep `children()` to render the packaged component inside your wrapper. Omit it for a complete replacement. Each component receives `site`, `edition`, `messages`, `children` and `href(route)` for deployment-aware links. Navigation and search entries belong to the current edition.

| Command argument | File                 | Additional props                                                    |
| ---------------- | -------------------- | ------------------------------------------------------------------- |
| `header`         | `Header.svelte`      | `firstPageRoute`, `openMenu`, `openSearch`, `versions`, `languages` |
| `sidebar`        | `Sidebar.svelte`     | `navigation`, `onNavigate`                                          |
| `search`         | `SearchModal.svelte` | `searchIndex`, `onClose`                                            |

Use relative imports for shared files inside `theme/`. The managed preview watches the components and CSS. Remove an override to restore its default. For a custom search dialog, keep a heading with `id="site-search-title"` for its accessible name.

Each `searchIndex` entry includes the page's `route`, `title`, `breadcrumb`, `description`, `tags`, `headings` and combined `searchText`. Use `sections` for direct links and excerpts. Each section has an `id`, a `title`, plain `text` and code examples in `code`. An empty ID points to the page itself. Render excerpts as text.

## Repository scripts

```bash
pnpm dev
pnpm generate
pnpm docs:check
pnpm build
pnpm preview
pnpm lint
pnpm test
pnpm check:generated
```

Development and builds use a live in-memory manifest. For the repository snapshot, `pnpm generate` writes `src/lib/generated/content.js` from the Markdown tree.

`pnpm docs:check` validates documentation pages for missing titles, duplicate headings, missing image alt text, broken local assets, and broken internal links.

`pnpm check:generated` regenerates content data and fails if the committed generated manifest is stale.

## Deployment

Run `setup` from the repository root whenever you are ready to deploy. Preview the file first, then run the same command without `--dry-run` to write it.

```bash
npx mark-static setup github-pages --dry-run
npx mark-static setup github-pages
```

| Command              | Result                                                                                                                                             |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `setup github-pages` | Creates `.github/workflows/deploy.yml` for pushes to `main` and manual runs. Select **GitHub Actions** as the Pages source in repository settings. |
| `setup netlify`      | Creates `netlify.toml` with a Node.js 24 build and `build/` as the publish directory. Connect the repository in Netlify.                           |
| `setup vercel`       | Creates `vercel.json` with a static build and clean URLs. Import the repository in Vercel and select Node.js 24.                                   |
| `setup static`       | Prints the build command and output directory without writing files.                                                                               |

Setup only creates the selected local file. It leaves existing project scripts, provider settings and credentials alone. Identical configurations are safe to generate again. If a file differs, use `--dry-run` to see the proposed contents and merge the changes you want.

Managed sites use the installed CLI and detect npm, pnpm, Yarn or Bun from `packageManager` or the lockfile. With no local dependency, the generated command uses `npx` pinned to the CLI version that ran setup. When testing an unpublished checkout, install its tarball locally first. Standalone sites use their own build script.

GitHub Pages reads the deployment path from GitHub, including for custom domains. Other targets use the configured path. Pass `--base /` to force the domain root or `--base /manual` for a subpath. Managed sites can specify a Markdown directory and `--config` or `--no-config`. Use paths inside the repository.

```bash
npx mark-static setup netlify ./handbook --base /
npx mark-static setup vercel --config docs/site.mjs
```

## Release

`mark-static` is published on npm. Before publishing a new version, update `package.json` and `CHANGELOG.md`, then run the full release gate:

```bash
pnpm release:check
```

This runs package metadata validation, unit tests, the packed-package scaffold smoke test, linting, documentation validation, generated-manifest drift detection, a production build, and a package dry run. The same command runs automatically through `prepublishOnly`.

To create an inspectable local tarball without publishing:

```bash
pnpm release:dry-run
```

This writes the packed archive to the ignored `package` directory after the full release gate passes.

The `prepack` lifecycle also runs the package metadata check, documentation check, and generated-manifest drift check whenever the package is packed or published.

When the dry run looks right, verify the npm account and publish:

```bash
npm whoami
pnpm publish --access public
```

After publishing, verify the public scaffold path:

```bash
pnpm dlx mark-static@latest init
```

## Maintainer Development

This repository also serves as the demo site. Install dependencies and run:

```bash
pnpm dev
```

Before committing changes:

```bash
pnpm release:check
```

The `CI` workflow runs the same release check on pushes to `main` and on pull requests.

## License

MIT
