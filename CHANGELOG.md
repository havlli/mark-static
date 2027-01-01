# Changelog

All notable changes to this project will be documented in this file.

## 0.7.0 - 2027-01-01

- Pause link repairs when the reviewed occurrences change. Retain pinned GitHub images across project ZIP transfers and extracted CLI imports.
- Show changes to link repairs and old bookmarks before publication. Verify the deployed reader’s OAuth configuration and callback during Pages deployment.
- Compare checkout recovery with local repair trials, identify nested documentation folders and list competing matches. Recover referenced raster images from a trusted sibling `media/` folder and preserve them in standalone exports.
- Compare local drafts with incoming changes per page, undo a refresh and edit alongside a live preview. Identify README-only selections and flag potentially private files before sharing.
- Resolve pinned GitHub images and neighboring links, preserve static anchors and render footnotes, notices and tabs in the reader and CLI.
- Start a temporary local migration review with one command after a failed build. Share an offline checklist and recheck approved repairs when importing an extracted reader project.
- Convert local HTML, Notion and Confluence exports. Carry verified Markdown edits into a resumed website import and report conflicts.
- Check GitHub Pages deployments and historical bookmarks. Generate public Markdown and `llms.txt` for production builds, plus a sitemap when the public URL is configured.
- Recognize original 0.6.0 standalone templates during migration.
- Share a pinned public GitHub Markdown file and heading directly from the reader. Publish a hosted copy through Netlify OAuth when configured or download a ZIP for Netlify Drop.
- Edit selected Markdown, save projects with optional autosave and transfer a project ZIP between devices. Review refreshed files, keep new pages excluded and check the last verified deployment before updating a saved address.
- Review unsupported content, approve or undo suggested link repairs and download a migration report in the browser.
- Guide migrations from Docusaurus, MkDocs, Starlight and GitBook. Recover matching website links, resume partial downloads into a separate directory and check old URLs before switching sites.
- Show the expected GitHub Pages URL and setup steps using repository metadata or an explicit repository hint.

## 0.6.0 - 2026-12-31

- Preview a public GitHub Markdown file, folder or repository directly in the browser. Choose between manuals before loading pages, review omitted files and save a project locally to reopen later.
- Publish a reviewed site to Netlify and update its saved address. The browser and CLI verify a draft before switching the live site and attempt to restore the previous deployment if verification fails.
- Keep reader bookmarks stable when pages are added. Import numbered bookmarks from an older HTML export and follow named HTML anchors and links from the repository root.
- Detect a lone README and support `.markdown` files in the CLI. Hidden, private and unpublished pages and tool instructions stay out of public content and search. Check the file list when upgrading.
- Preserve code indentation and line breaks on website import. Compare source pages, rendered code, images and old URLs in a migration review, see incomplete downloads in later checks and verify approved redirects in the built site.
- Recognize original 0.5.0 standalone templates during migration.

## 0.5.0 - 2026-12-31

- Preview a single Markdown file, choose between detected manuals and see source counts. Bare preview now starts live before the first build and remembers the deployment path of a saved site. Live navigation picks up newly created menus.
- Try Markdown files, folders, ZIPs or pasted text locally on the demo. Edit pasted text, choose pages and review missing links, headings and images before downloading a searchable HTML file or ZIP.
- Export a production ZIP or confirm a direct Netlify deployment and check its public URL. The publishing guide now covers hosting documentation.
- Paste a public GitHub or documentation URL on the homepage to get a command that imports the content and starts a local preview.
- Inspect included and omitted pages, review old MkDocs and sitemap URLs and approve proposed redirects. Recognize original 0.4.23 standalone templates during migration.

## 0.4.23 - 2026-12-31

- Fill in empty MyST links from document titles, section headings and named tables. Resolve qualified labels and `project:` references within each language and version, and refresh captions and search results during live preview.
- Render MyST `list-table` directives with captions, named targets, Markdown cells and scoped row and column headers.
- Report malformed tables and empty links that lose their destination during sanitization. Recognize original 0.4.22 standalone templates during migration.

## 0.4.22 - 2026-12-31

- Resolve MyST labels and Sphinx document and section references within each language and version. Keep link captions and search results up to date during live preview.
- Follow `toctree` chapter order and render local contents, admonitions, tabs, version notices, code blocks and images from Markdown.
- Support local `include` and `literalinclude` excerpts and recover referenced project documents from a matching checkout. Preserve them in standalone exports.
- Report ambiguous labels, missing targets and unsupported roles and directives without running Sphinx configuration or commands. Recognize original 0.4.21 standalone templates during migration.

## 0.4.21 - 2026-12-31

- Recover shared Markdown articles from frontmatter `ref` during preview, checks, builds and import. Preserve local metadata, text replacements and named section overrides in rendered articles and search.
- Resolve inherited links against the current framework first. Keep confirmed GitHub fallbacks in `linkRepairs` and report missing sources or malformed overrides for review.
- Preserve shared articles in saved imports and standalone exports. Recognize original 0.4.20 standalone templates during migration.

## 0.4.20 - 2026-12-31

- Recover missing example directory links from the matching framework in a local GitHub checkout. Saved imports and standalone exports keep the links without copying example code.
- Keep explicit link repairs when the compiler adds automatic source links.
- Recognize original 0.4.19 standalone templates during migration.

## 0.4.19 - 2026-12-31

- Preserve nested chapter order, labels and section landing pages from MkDocs, Zensical and Docusaurus JSON sidebars during preview, checks and builds.
- Recover menus for copied guides from a matching local checkout. Saved imports and standalone exports keep the menu without changing the source Markdown.
- Select the correct sidebar tab on deep links, even when chapters span folders. Guided import and review reports now explain how to fix missing or duplicate chapters.
- Recognize original 0.4.18 standalone templates during migration.

## 0.4.18 - 2026-12-30

- Preserve Docusaurus sidebar positions and labels, including fractional positions and folder landing pages.
- Follow chapter order, labels and nesting from each edition’s `SUMMARY.md` in the sidebar, breadcrumbs, search and article navigation. Existing page URLs stay intact.
- Recognize original 0.4.17 standalone templates during migration.

## 0.4.17 - 2026-12-30

- Copy code from individual examples and code groups. If clipboard access is unavailable, the button selects the example for manual copying.
- Share a section using the link beside its heading. The link opens the section and copies its full URL when clipboard access is available.
- Keep custom heading IDs such as `Net.v1:大小` working in permalinks, outlines and Markdown links during production builds.
- Follow **Previous** and **Next** links in sidebar order within the current language and version.
- Recognize original 0.4.16 standalone templates during migration.

## 0.4.16 - 2026-12-30

- Highlight the current heading as you read, including nested sections and fragment links. Open the same outline on smaller screens and follow the device's reduced motion preference.
- Give generated sites the demo's reading layout, locally bundled Geist font, higher-contrast links and code highlighting. Sites keep their own name, repository links and theme overrides.
- Highlight the current chapter in the sidebar and show keyboard-accessible section tabs for small groups of folders.
- Use a plain background by default. Existing `aurora` and `grid` settings still apply.
- Recognize the original 0.4.15 layouts during standalone migration.

## 0.4.15 - 2026-12-30

- Recover unique filename case differences in Markdown and enabled static MDX links. Check the full path and destination heading consistently on case-sensitive and case-insensitive disks.
- Use one canonical filename for local images and supported downloads across preview, production builds and standalone exports.
- Recognize the original 0.4.14 compiler and default export styles during migration.

## 0.4.14 - 2026-12-30

- Discover PyMdown example directories in local and copied manuals. Automatic recovery checks every requested file, range and named section before choosing a directory. Local edits and explicit `includeRoots` keep priority.
- Check included code after highlighting and HTML sanitization. Import, preview and review reports flag ambiguous directories, unexpanded directives and empty or altered examples.
- Resolve repository-relative SVG snippets inside nested manuals as local images. Keep hidden setup cells out of articles and search without running their code.

## 0.4.13 - 2026-12-30

- Recover links to sibling manuals from a matching GitHub checkout. Local pages keep priority. The CLI checks the referenced file and heading offline before linking to the source on GitHub.
- Withhold URL prefix suggestions that compete with sibling files, create self-links or repeat nearby destinations. Guided reviews explain conflicting individual matches across articles.
- Render VuePress `@[code](@snippets/...)` examples and recover referenced raster images from a sibling `assets/` directory. Standalone exports keep the referenced files without running VuePress configuration.
- Update ESLint's `minimatch` dependency in the standalone site lockfile to 11.0.31 to address [GHSA-p9q2-3w37-w9wr](https://github.com/advisories/GHSA-p9q2-3w37-w9wr).

## 0.4.12 - 2026-12-30

- Preserve unique, literal IDs on Markdown and static MDX components such as `<Reference id="size">Size</Reference>`. Links can reach these anchors without running JSX. Leading default imports are hidden when all recognized uses become static anchors.
- Resolve links such as `../#limits` to a single published article declaring `slug: /` when the default edition has a generated overview. The article now uses its file or folder name for its URL instead of `untitled`. Authored homepages and explicit repairs keep priority.

## 0.4.11 - 2026-12-30

- Detect local URL prefix replacements during import and in review builds. Preview matching pages and headings before approving a rule such as `/docs/` → `/latest/`.

## 0.4.10 - 2026-12-29

- Approve trusted website paths by folder in the review report. Filter by frequency or URL, exclude paths and individual sources, and clear bulk approvals while keeping manual choices. Downloads still list each selected source for verification.

## 0.4.9 - 2026-12-29

- Use **Check selection** in a review report to see how many website destinations need checking and copy an online verification or offline review command.
- Verify large website selections in automatic batches. The CLI reports failed URLs and reasons, blocks writing on any failed check and includes a verification summary with `--json`.
- Apply the saved or system theme before the first paint. The public homepage loads both fonts with its styles and keeps the search shortcut in place.

## 0.4.8 - 2026-12-29

- Recover missing images and downloads from a trusted HTTPS website in the review report. Choose embedded images and file links independently, edit paths and save the selections without changing the Markdown.
- Use `--verify-website` to check the response type and file prefix before saving. Published pages reference the original site directly.

## 0.4.7 - 2026-12-29

- Recover missing links from a trusted HTTPS website in the static review report. Edit proposed paths, select individual articles or groups and download the choices alongside project and local repairs.
- Prefill the report with `build --review --website`. Confirm the same website with `import --review-file` and `--website`. Add `--verify-website` to check selected destinations and exact static anchors online before saving. Earlier review files still work.

## 0.4.6 - 2026-12-29

- Review static MDX, generated sections, hosted API references, HTTPS mappings and URL prefixes alongside individual links in the static review report. Download one selection and recheck it with `import --review-file`. Earlier review downloads remain supported.
- See when a local checkout could recover missing content. Review recovered files and links before sharing. Generic link labels can now use another reference to the same section before offering a page-only fallback.

## 0.4.5 - 2026-12-29

- Review build errors first, follow suggested local destinations and download selected repairs from the static review report. Page-only choices explicitly drop a missing section.
- Recheck selections with `mark-static import ./docs --review-file mark-static-repairs.json --dry-run`. The importer rejects stale or duplicate choices before writing. In `import --guide`, type `!` to use an individual suggestion.

## 0.4.4 - 2026-12-29

- Share a static snapshot with `mark-static build ./docs --review`. The separate `build-review/` site marks unresolved links and images and includes a full report with links back to the affected articles. Run `mark-static preview --review` to serve the saved files locally.

## 0.4.3 - 2026-12-29

- Recover examples, images, project documents, Python API source and GitHub links for copied Markdown when running from the original Git checkout. Select a local checkout with `--repository` and `--repository-path` during live preview, checks, builds and standalone exports.
- Preserve page links using the original guide directory name. Link verified parent-relative directories and example files to GitHub without publishing their contents.

## 0.4.2 - 2026-12-29

- Apply automatic repairs in live preview, checks and production builds without a config. The CLI reports inferred titles, heading and API links, redirects, image directories and repository links. Live preview rechecks matches as files change.
- Preserve inferred settings and referenced images in standalone exports.

## 0.4.1 - 2026-12-28

- Start live previews faster by loading syntax highlighting on demand and preparing the layout and styles before the first page request.
- Compile and validate Markdown once per production build. SvelteKit's analysis and prerender workers reuse the generated content, so they no longer repeat plugin calls.
- Compile article styles with the main stylesheet and serve the bundled icon stylesheet and fonts from the site's deployment path.
- Try the three-page Markdown example on the [public homepage](https://havlli.github.io/mark-static/). The demo stays out of the npm package and generated sites.

## 0.4.0 - 2026-12-28

### Import and preview

- Preview an existing Markdown folder with `mark-static dev ./docs` or `mark-static preview ./docs`. Follow the live report to broken links, missing images and incomplete articles while you edit. Run `mark-static preview` without a folder to serve the last production build.
- Detect common documentation folders, GitHub source paths and image roots. Generate an overview for missing or empty homepages and choose a starting article per edition. Set `homepage.startPage` to override the default choice.
- Review detected settings with `mark-static import ./docs`. Add `--repository` and `--repository-path` to recover examples, images and source links from a local checkout. Use `--write` to save a new configuration without editing the Markdown.
- Use `import --guide` to review heading aliases, old URL prefixes, image directories and individual or grouped link repairs. Replay selections with `--accept-repair`, `--repair-link` or `--repair-group`. The importer rechecks each choice before saving.
- Recover generated CLI options, indexes and reading lists with `--generated-docs`. Inspect `headingRepairs`, `generatedRepairs`, `imageRepairs` and `contentIssues` in the `--json` report. The report identifies missing examples, degraded links, visible template calls and empty articles by source.
- Review suggested HTTPS destinations for historical references and hosted APIs before applying `--accept-external-links`. Detection works offline. Opt in to checking TypeDoc symbols and exact anchors on a trusted origin with `--verify-api https://docs.example.org`.

### Links and navigation

- Fix broken deployments when building on a case-insensitive disk and serving on a case-sensitive host. Assets now use the page route's spelling for shared directories. Filenames, asset-only directories and exported source paths keep their original casing.
- Resolve clean URLs, `.html` links, directory indexes, Hugo `_index.md` pages and unique page names across directories in the same version and language. Preserve queries and validate fragments. Recover missing landing filenames and images behind old site prefixes.
- Pair matching Markdown files and directories in navigation. Preserve non-Latin filenames and allow explicit page slugs beside asset-only folders. Identify the source files behind slug collisions.
- Use the same unique heading IDs for navigation, search and validation. Recognize aliases for API names, CLI options and punctuation variants. Map moved sections with `fragmentAliases`, old site prefixes with `urlPrefixes` and legacy bookmarks with checked `redirects`.
- Link to repository sources with `site.repositoryUrl`, `site.repositoryPath` and `repositoryLinks`. Load referenced raster images and SVGs from `imageRoot`. Standalone exports retain the files needed to rebuild the site.
- Report malformed URLs and invalid anchor escapes with the source filename. Missing pages, assets and cross-page fragments fail production builds. Missing same-page fragments and repository links without a GitHub URL retain their labels and warn. Use `check`, `build --strict` or `strict: true` to fail on warnings too.

### Markdown and metadata

- Render keyboard-accessible code groups and tabs, linked panels, titled admonitions, collapsible details and GitHub alerts. Support VitePress, VuePress, static Docusaurus and indented MkDocs syntax.
- Render Hugo notices, steps, glossary terms and references, plus PyMdown slash blocks. Include local Markdown and highlighted source excerpts using Hugo, Typer, mdBook and PyMdown snippets, including file lists, line ranges and named sections.
- Recover referenced project documents such as README and license files with their relative images. Track edits in preview and copy referenced sources on export. Configure trusted directories with `includeRoots`.
- Preserve custom heading IDs, classes and safe Python-Markdown attributes in ATX and Setext headings. Keep attribute syntax out of titles and search. Support standalone anchors, named admonitions and translated `%{#id}%` headings.
- Read unquoted YAML titles such as `{#if ...}` and `bind:`. Recognize HTML H1s and single opening H2s as titles, render frontmatter-only Rspress and VitePress homepages and fill missing metadata with `fallbackTitles` and `fallbackImageAlts`.
- Preserve IPv6 hosts and escaped backticks around URLs. Recover joined table rows with explicit anchors and check repeated headings within each parent section.

### Search

- Search titles, headings, identifiers, code examples and API entries. Load the current edition's index on demand and jump directly to a matching section with a highlighted excerpt.
- Find keywords in any order or ask a question in English. Rank exact headings first, then use keyword coverage, rarity and proximity. Show labeled suggestions for misspellings and unfinished words when exact results are unavailable.

### Python API references

- Render mkdocstrings directives such as `::: acme.Client` and `## ::: acme.Client` from local Python declarations or matching generated Markdown. Extract signatures, docstrings and member summaries without installing or running the documented package.
- Discover namespace packages, nested `src/` trees and companion packages in workspaces. Follow named and wildcard re-exports, assembled `__all__` lists and common optional, lazy and conditional imports. Save detected source roots in `pythonPackages` and refresh references on edits.
- Include nested classes, documented special members and annotated or documented instance attributes. Expand submodules with `show_submodules: true` and inherited members with `inherited_members: true` or a list of names.
- Link public aliases and defining names to published anchors in the current edition. Inspect `apiRepairs` during import. Preview, `check` and strict builds flag missing exports, unsupported options, unexpanded directives and ambiguous or missing local cross-references.
- Support Python modules up to 2 MiB each and 8 MiB of Python source per article. Report exceeded limits and budget API markup separately from file includes.

### Migration examples

- Add import examples for Got, Prettier, Axios, yargs, Undici, Husky, node-fetch, Ajv, npm CLI, Vitest, Mongoose, Redux, Zustand, Luxon, Express, Pinia and Rollup. The examples cover static MDX, plugin transforms, versioned guides and `externalLinks` mappings to companion sites.

## 0.3.0 - 2026-12-24

### Added

- Added `mark-static dev [directory]` and `mark-static build [directory]` for existing Markdown folders, with live reload and a package-managed SvelteKit application.
- Added a read-only migration plan, live standalone preview, verified migration and rollback for pnpm scaffolds. The CLI flags changes to app files and scripts before switching renderers.
- Added managed site configuration, theme and background flags, CSS overrides and optional Svelte wrappers for the header, sidebar and search dialog.
- Added `mark-static setup` to generate GitHub Pages, Netlify and Vercel configuration independently of scaffolding. Preview changes with `--dry-run`.
- Added `mark-static eject` and its `export` alias to create a self-contained SvelteKit project from an existing Markdown site, including drafts, referenced assets and theme overrides.
- Added documentation versions and languages with separate navigation and search. Use `translationKey` to match equivalent pages across versions and languages.
- Added language and version switchers, English, German and Czech interface text, configurable translations, text direction and alternate language links.
- Added trusted local and npm plugins with async Markdown transforms and page validation across managed and standalone builds.

### Changed

- The development server reuses parsed Markdown, rendered HTML and staged content assets across edits. It rechecks links and updates navigation and search as pages change.
- Added root and nested README and index pages. Relative Markdown links now resolve to published pages and anchors. Production builds reject unresolved local links.

### Security

- Removed raw Markdown and unreferenced content assets from static output. Rebuild existing sites with the new renderer to benefit from draft isolation.

## 0.2.0 - 2026-12-23

### Changed

- The CLI and generated sites now require Node.js 22.17 or newer.
- New sites use SvelteKit 3 and Svelte 5 runes. SvelteKit settings now live in `vite.config.js`, and shared components use the `#lib/` import alias.
- The package smoke test now checks generated sites at both the domain root and a deployment subpath.

### Security

- Updated Vite, SvelteKit, Markdown rendering dependencies, and the bundled lockfile to address the reported security advisories.
- Existing sites keep their own dependencies. Updating the CLI alone will not migrate them.

## 0.1.1 - 2026-05-23

### Added

- More polished scaffold CLI output with a branded intro, clearer prompts, setup summary, and step-by-step status messages.
- Optional `--git-commit` and `--no-git-commit` scaffold flags for creating an initial documentation-site commit.

### Changed

- GitHub Pages deploys now cancel stale queued deploy attempts when a newer push arrives.
- Publishing documentation now reflects that `mark-static` is available on npm.

## 0.1.0 - 2026-05-23

### Added

- Svelte 5, SvelteKit 2, Tailwind CSS 4, and Skeleton 4 based documentation template.
- `mark-static` scaffold CLI for `pnpm dlx mark-static@latest init` and directory creation.
- Content presets: `minimal`, `basic`, and `api`.
- Theme presets: `default`, `forest`, and `mono`.
- Background presets: `aurora`, `grid`, and `none`.
- Deployment targets for GitHub Pages, Netlify, Vercel, and plain static hosting.
- Optional post-scaffold `--install` and `--git` setup actions.
- Package metadata validation, pack checks, and a local release dry-run script.
- Flexible Markdown content model supporting direct `.md` pages, `index.md` folder landing pages, and `content.md` page folders.
- Generated navigation, breadcrumbs, search index, prerender entries, and stable route slugs.
- Markdown frontmatter for title, description, order, slug, tags, and draft status.
- Sanitized Markdown HTML rendering with heading IDs, syntax highlighting, static asset URL rewriting, and image preview behavior.
- Documentation validation command for titles, duplicate headings, image alt text, local assets, internal links, and heading anchors.
- Package publish safety checks through `pnpm release:check` and `prepublishOnly`.

### Fixed

- Markdown frontmatter is now stripped before page rendering.
- Generated projects no longer inherit scaffold-only files, demo content, tests, or package publishing metadata.
