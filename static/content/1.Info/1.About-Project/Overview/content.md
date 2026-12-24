---
title: Overview
description: What mark-static generates and how the documentation workflow is structured.
order: 1
---

# Overview

**mark-static** turns Markdown into a searchable static documentation site. Start with an existing folder and Node.js 22.17 or newer.

```bash
npx mark-static dev ./docs
npx mark-static build ./docs
```

The preview reloads as you edit. The build writes a static site to `build/`. Install `mark-static` as a development dependency to pin the renderer in your project's lockfile.

You can [set up deployment](../Create-a-Site/content.md#set-up-deployment) at any time. To own the full SvelteKit app, [export your current site](../Create-a-Site/content.md#export-your-current-site) or run `pnpm dlx mark-static@latest init` in an empty directory for a fresh scaffold.

## What Gets Generated

A scaffolded site includes the application template, starter content, project config, lockfile, and deployment files for the selected target. Generator-only files are removed from the new project, so users do not inherit the scaffold CLI, demo content, test suite, or package publishing metadata.

Common generated files:

- `markstatic.config.js` for site name, description, base path, content directory, and theme options.
- `static/content` for Markdown files, folder landing pages, and page assets.
- `src/custom-theme.css` for project-specific design token overrides.
- `pnpm-lock.yaml` and `.npmrc` for reproducible pnpm installs.
- `.github/workflows/deploy.yml`, `netlify.toml`, or `vercel.json` depending on the selected deployment target.

## Core Features

- **One-command scaffold**: Run `pnpm dlx mark-static@latest init` or create a new directory with `pnpm dlx mark-static@latest my-docs`, with optional `--install --git --git-commit` setup.
- **Flexible Markdown structure**: Use direct `.md` pages, folder `index.md` files, or legacy `content.md` page folders.
- **Generated navigation and search**: Content structure produces the sidebar, breadcrumbs, page metadata, and search index.
- **Stable slugs**: Numeric ordering prefixes are stripped, names are normalized, and sibling route collisions fail generation.
- **Safe Markdown rendering**: Markdown is rendered with heading IDs, syntax highlighting, asset URL rewriting, and sanitized HTML.
- **Accessible UI**: Search, mobile navigation, active page state, and image previews are keyboard and screen-reader aware.
- **Static deployment**: Builds to plain static files for GitHub Pages, Netlify, Vercel, or any static host.

## Where to Go Next

- [Create a Site](/content/info/about-project/create-a-site)
- [Content Structure](/content/info/about-project/content-structure)
- [Configuration and Theming](/content/info/about-project/configuration-and-theming)
- [Versions, Languages and Plugins](../Versions-Languages-and-Plugins/content.md)
