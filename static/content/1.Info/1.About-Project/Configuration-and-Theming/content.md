---
title: Configuration and Theming
description: Configure site identity, deployment base paths, theme presets, and CSS token overrides.
order: 4
---

# Configuration and Theming

Site-level settings live in `markstatic.config.js`. Managed sites can use the same file as standalone scaffolds. Omit `content.dir` to use `docs/` in a managed site.

## Import an existing project

Without a config, the managed CLI looks for `docs/` first. It can also find a single `documentation/`, `website/docs/`, `src/content/docs/`, `packages/docs/` or `static/content/` directory. Pass the Markdown folder explicitly to choose between multiple candidates. The CLI detects GitHub repository links from local Git or package metadata and looks for a single `public/` or `static/` image folder inside the docs. Use `--no-config` to disable detection.

Run `npx mark-static import ./docs` for a read-only report. It checks proposed settings against published pages without running project configuration or plugins. Review the suggested titles, heading aliases, repository examples, image locations and redirects from `redirect_from` frontmatter. Add `--json` for the full list of errors and warnings. Use `--static-mdx` to include MDX as Markdown.

The report also suggests `externalLinks` for missing pages that match HTTPS links in published content. Multiple site-relative paths under a missing directory can point to the site listed in the package's `homepage` field. Review the destinations and affected link counts. The importer never contacts the remote sites. Run `npx mark-static import ./docs --accept-external-links` to preview all suggested mappings and recheck the remaining issues. For individual mappings, add the entries you want to `externalLinks` by hand.

After review, run `npx mark-static import ./docs --write` with the same options to create `markstatic.config.js` in the current directory. The command preserves existing files. Run `npx mark-static check` to identify any remaining issues. Once a config exists, it replaces automatic detection.

## Project settings

The managed CLI reads configuration from the working directory. Select another file with `--config path/to/project.mjs`. Its directory becomes the base for configured content and theme paths. Restart the preview after changing the config. Only use config, plugins and Svelte components you trust. Use `--no-config` to skip all three. See [Versions, Languages and Plugins](../Versions-Languages-and-Plugins/content.md) to add another documentation release, translate the interface or extend the build.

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
	},
	homepage: {
		title: 'Acme Docs Documentation',
		description: 'Acme product documentation.',
		primaryLabel: 'Open documentation',
		secondaryLabel: 'View on GitHub'
	}
};
```

## Deployment Base Path

Use `site.basePath` for GitHub Pages project sites:

```js
basePath: '/my-docs'
```

Keep it empty for root-hosted targets:

```js
basePath: ''
```

The scaffold sets this automatically from the selected deployment target.

## Theme Presets

The scaffold supports these high-level theme choices:

- `default`
- `forest`
- `mono`

Background choices:

- `aurora`
- `grid`
- `none`

Try `npx mark-static dev --theme forest --background grid` to override the configured choices for one run. Set `theme.skeleton` to an installed Skeleton palette such as `wintry` or `pine`.

## Custom Theme Overrides

For managed sites, put your CSS in `theme/custom.css`. In a standalone scaffold, use `src/custom-theme.css` to override tokens from `src/theme.css`. Migrated sites keep the original custom CSS and load `theme/custom.css` last.

Common tokens:

- `--ms-page-bg`
- `--ms-text`
- `--ms-surface`
- `--ms-border`
- `--ms-accent`
- `--ms-focus-ring`
- `--ms-header-bg`
- `--ms-sidebar-bg`

Example override:

```css
body {
	--ms-accent: oklch(58% 0.18 250deg);
	--ms-page-bg: oklch(99% 0.01 250deg);
}
```

## Managed component overrides

Run `npx mark-static override --list` to see the available wrappers. For example, `npx mark-static override header` creates `theme/components/Header.svelte`. The command protects existing files.

```svelte
<script>
	let { children, site, href } = $props();
</script>

<a href={href('/')}>{site.name} home</a>
{@render children()}
```

Keep `children()` to include the packaged component, or omit it to supply your own. All overrides receive `site` and a deployment-aware `href(route)` helper.

- `header` receives `firstPageRoute`, `openMenu` and `openSearch`.
- `sidebar` receives `navigation` and `onNavigate`.
- `search` receives `searchIndex` and `onClose`. Use a heading with `id="site-search-title"` to label the dialog.

The managed dev server watches CSS and components under `theme/`. Delete a wrapper to return to the default.

## Validation

For managed sites run `npx mark-static check`. In a scaffold, use the project script.

```bash
pnpm docs:check
```

The checker validates generated pages for missing titles, duplicate sibling headings, missing image alt text, missing local assets, broken internal routes, and broken heading links.
