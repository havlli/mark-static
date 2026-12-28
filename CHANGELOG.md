# Changelog

All notable changes to this project will be documented in this file.

## Unreleased

- Discover Python re-exports across local packages. Keep public, intermediate and defining names linkable, track companion source edits in preview and preserve the required roots in saved imports and standalone exports.
- Discover lazy Python re-exports and runtime implementations behind type-checking guards. Keep unrelated names when platform-specific wildcard imports have complete export lists. Validate generated API headings with case-sensitive IDs.

- Discover optional Python imports and local backports in API pages. Keep public links and search entries for declarations with placeholder fallbacks, and preserve unrelated wildcard exports when an import fails.
- Discover public named re-exports in Python packages and resolve `__all__` lists assembled from local modules. Keep public links and search entries when an imported declaration shares its name with a file. Refresh the reference when an export list changes.
- Support generated Python modules up to 2 MiB each. Give API markup a separate rendering allowance from snippets and report exceeded limits in preview, import and strict checks.
- Resolve Python wildcard exports across modules with computed assignments and unpacking. Merge paths to the same declaration and keep intermediate names linkable.
- Report missing and ambiguous local API cross-references in guides and docstrings. Preview and import show the affected page and symbol. Checks and strict builds reject unresolved references.
- Infer public Python wildcard exports when modules omit `__all__`. Package directives list exports that resolve to one source, and individual references can follow a class or function past unrelated declarations in sibling modules.
- Discover inherited Python members from local base classes with `inherited_members: true` or a list of names. Resolve overrides in Python's method resolution order and keep subclass anchors in guides, summaries and search.
- Resolve public Python API names through chains of local wildcard imports and named aliases, including intermediate modules without `__all__`. Link guides through each verified name, recognize unparenthesized export tuples and refresh references when a competing source changes.
- Include documented Python special methods and attributes in class references, summaries, links and search. Recover type-only signatures from simple `TYPE_CHECKING` blocks when a class has no matching runtime declaration.
- Expand public nested Python classes and their members in API documentation. Target a nested class, method or field directly and link to it through the outer class's public name.
- Discover annotated or documented instance attributes in Python constructors. Include them in API pages, search, summaries and cross-references while keeping assigned values out of the rendered reference.
- Discover Python namespace packages under `src/` and projects in `packages/` workspaces. Expand public submodules recursively with `show_submodules: true`, including linked module summaries, callable methods and live updates.
- Recover project documents such as README, changelog and license files from PyMdown snippets. Keep relative images, track preview edits and export referenced documents with the standalone site.
- Render heading-level mkdocstrings directives such as `## ::: acme.Client`. Preserve the requested depth in navigation and search.
- Check API coverage during import, preview and builds. Report missing exports, unsupported member options, visible directives and possible directives inside unclosed code fences. Reject generated replacements that contain only headings or hidden content.
- Link Python API symbols in Markdown guides, docstrings, signatures and member summaries. Resolve links against published anchors in the current version and language, and refresh them when a target moves or disappears.
- Detect mkdocstrings API directives and render Python signatures, docstrings and selected members from local source or matching generated Markdown. Review `apiRepairs` during import and catch unresolved symbols in preview, checks and strict builds.

- Expand local PyMdown snippets, file lists, line ranges and named sections in Markdown and fenced examples. Validate missing inputs, track edits in preview and copy referenced files on export. Render indented MkDocs notices, collapsible examples and tabs.
- Preserve Python-Markdown heading IDs, classes and safe attributes in ATX and Setext headings. Keep attribute syntax out of titles and search, and resolve links to bold option names with attached IDs.
- Check content fidelity during import, preview and production validation. Review empty articles, unexpanded template calls, visible MDX imports, unavailable includes and degraded links by source and occurrence count in `contentIssues`.
- Recover missing root-relative images when removing an old site prefix leaves one matching local path. Review automatic matches in the import report's `imageRepairs` list.
- Keep explicit page slugs available beside folders that contain only assets. When published pages or sections conflict, duplicate slug errors identify the files that set the slug in frontmatter.
- Resolve missing landing filenames such as `guide/index.md` through the published page in the same folder. Recover local images beside a landing file when a copied path has extra `../` segments.
- Keep escaped backticks outside bare URLs in prose and tables. Preserve IPv6 hosts in Markdown links and images.
- Report malformed article URLs and invalid percent escapes in HTML anchors with the source filename during import, checks and builds. Live preview flags malformed links and images without opening them.
- Detect old URL prefixes in `import --guide` and review matches against published pages. Save a local `urlPrefixes` rule to repair current and future article links while preserving queries and checking headings.
- Review shared destinations in `import --guide` and repair the entire group or selected entries together. Replay a reviewed group from `linkRepairGroups` with `--repair-group ID=destination`. The importer checks that the same links are still affected before saving.
- Repair remaining links and images in `import --guide`. Search published pages and headings or enter a destination, then recheck each choice. Replay IDs from `unresolvedLinks` with `--repair-link ID=destination`. Saved repairs apply only to the matching source article, resource kind and URL.
- Detect missing TypeDoc pages and members from matching published guide URLs during import. Use `--verify-api https://docs.example.org` to check symbols and exact anchors on a trusted origin before accepting mappings. Detection stays offline by default.

## 0.4.0 - 2026-12-25

### Import and preview

- Preview a Markdown folder with `mark-static preview ./docs` or `dev`. Jump to unresolved links and image placeholders from a live report. Production validation and the built-site preview stay unchanged.
- Generate an overview for missing or empty documentation homepages. Choose an introductory article per edition, respect explicit ordering and support `homepage.startPage` for the default edition.
- Detect common documentation folders, GitHub source paths and local image roots for unconfigured sites. Review import settings and remaining diagnostics with `mark-static import` and save a new configuration with `--write`.
- Recover companion examples, images and source links from a local checkout with `import --repository`. Keep edits in a copied Markdown folder and use `--repository-path` to identify nested documentation.
- Group import issues by cause and destination. Use `--guide` to choose heading aliases, HTTPS mappings and image directories, or repeat `--accept-repair` with reviewed IDs to recheck selected changes before saving.
- Review suggested external links during import. Use `--accept-external-links` to apply the mappings and recheck the remaining issues before saving.
- Repair local heading and API references during import. Inspect `headingRepairs` with `--json` and review hosted legacy API mappings before accepting external links.
- Recover generated CLI options, static indexes and reading lists during import. Use `--generated-docs` to fill template markers from matching Markdown and inspect `generatedRepairs` in the JSON report.
- Resolve dotted version filenames, declared fragment redirects and local archived headings. Review exact suggestions for release guides, API pages, changelogs and dated posts before accepting external links.

### Links and navigation

- Resolve bare page names across directories within a version and language. Keep local destinations and configured mappings first, and check fragments against the matched page.
- Recognize Hugo `_index.md` landing pages and resolve trailing slashes, directory indexes and documentation root links to published pages. Preserve queries and validate fragments when rewriting clean URLs.
- Resolve extensionless Markdown links, repository-root paths, explicit HTML anchors and unambiguous heading variants in imported Markdown. Preserve non-Latin filenames that previously became `untitled`.
- Pair matching Markdown files and directories in navigation. Preserve both pages when a folder already has a landing page.
- Add automatic heading aliases for API names, CLI options and punctuation variants. Preserve horizontal rule IDs and use canonical destinations for article links.
- Add validated static `redirects` for old paths and bookmarks, including a Rollup import example.
- Eliminate duplicate article IDs and use the rendered heading IDs for navigation, search and link validation.
- Resolve links ending in `.html` to published Markdown pages. Support referenced SVGs in an explicit `imageRoot` inside the Markdown folder.
- Recover joined table rows with explicit anchors and resolve named references to changed API signatures. Use `fragmentAliases` to map missing headings and moved Markdown files to published sections, including links from other pages.
- Use `site.repositoryUrl` to link to GitHub source files outside the documentation folder and to local JavaScript examples. Set `site.repositoryPath` for nested docs.
- Load referenced root-relative raster images from an optional `imageRoot`. Standalone exports retain the images and local examples needed for link checks.
- Warn and keep the label as text for missing same-page fragments and repository source links without a GitHub URL. Missing pages, assets and cross-page fragments still fail production builds. Use `build --strict`, `strict: true` or `check` to fail on all warnings.

### Markdown and metadata

- Read unquoted YAML titles and descriptions such as `{#if ...}` and `bind:` without changing the source. Report the file path for invalid frontmatter and distinguish colliding API filenames such as `slots.md` and `$$slots.md`.
- Render Hugo notices, tabs, steps, glossary terms and references, plus PyMdown slash blocks. Include local Markdown and highlighted source excerpts using Hugo, Typer and mdBook syntax.
- Detect companion example directories, track changes to included files and preserve referenced sources in standalone exports. Use `includeRoots` to choose trusted source directories.
- Render code groups and Markdown tabs with keyboard navigation, links into panels and readable static fallbacks. Support VitePress, VuePress and static Docusaurus examples.
- Render titled admonitions, collapsible details and GitHub alerts. Support custom Markdown heading IDs in titles, navigation, link checks and search.
- Link to standalone anchors and named admonitions. Synchronize keyed VitePress tabs, check sibling headings within each panel and keep the skip link separate from article bookmarks.
- Render frontmatter-only Rspress and VitePress homepages, including Zustand's localized actions. Support paired `%{#id}%` heading IDs in translated Markdown.
- Recognize HTML H1s and single opening H2s as page titles. Check repeated headings within each parent section while preserving page-wide anchor IDs.
- Supply missing page titles by source path with `fallbackTitles`. Imported Markdown stays unchanged and source titles take priority.

### Search

- Search inline identifiers, code examples and named API entries. Results rank exact titles and headings first, show excerpts and link to the matching section. The browser loads the current edition's search index on demand.
- Add local fuzzy search for misspelled words and API names. When a query has no direct results, the search dialog labels the closest matches and links to their sections.
- Rank titles and headings containing all search keywords in any order above scattered mentions. Correct typos in unfinished words and API names.
- Search documentation with English questions. Rank sections by keyword rarity, coverage and proximity, and highlight the matching passage.

### Migration examples

- Add example configurations for Got and Prettier, including a plugin for Prettier's version placeholders.
- Map individual example files and directories to GitHub with `repositoryLinks`. Add configurations for yargs and Undici and document the Axios import.
- Add import examples for Husky, node-fetch, Ajv and npm CLI. Supply localized image descriptions with `fallbackImageAlts` and map missing links to HTTPS destinations with `externalLinks`.
- Add Vitest, Mongoose and Redux import examples. Support opt-in static MDX, HTTPS companion site prefixes and Markdown plugin transforms that preserve fenced examples.
- Add import examples for Luxon, Express and Pinia. Build the shared Express pages alone or include versioned guides and API references from the same checkout.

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
