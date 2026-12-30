---
title: Content Structure
description: Supported Markdown file patterns, ordering, slugs, frontmatter, and assets.
order: 3
---

# Content Structure

Pass the content folder to `mark-static dev` or `mark-static build`. The default is `docs/`. Standalone projects use `static/content` by default. A landing page in the root becomes the homepage.

## Automatic homepage

When a folder has multiple articles and no homepage, mark-static builds an overview from the published pages. It also fills in landing pages that contain only metadata or unsupported components. A single article opens directly. A custom homepage configured for a site without a landing file keeps its layout.

The **Start here** link favors introductory pages over advanced topics, release notes and troubleshooting. A numeric filename prefix or frontmatter order on the first entry takes priority. The overview lists up to six more topics. Each language and version uses its own pages.

To pick the starting article for the default edition, use a source path relative to the content folder in `markstatic.config.js`. Links follow the page's actual slug and deployment path.

```js
export default {
	homepage: { startPage: 'guides/setup.md' }
};
```

Add `useFirstPage: true` to the homepage settings to open the article directly when there is no landing file. To write your own homepage, add an `index.md`. The preview picks up changes as you edit.

### Links to an imported homepage

Some manuals mark an article such as `intro.md` as the original homepage with `slug: /`. The article keeps a URL based on its file or folder name. If mark-static generates an overview, links to sections on the old homepage can still reach that article.

For example, with `## Limits` in `intro.md`, both `[Limits](/#limits)` and `[Limits](../#limits)` in `api/options.md` open `/content/intro#limits`. Queries and the deployment path are preserved. A link to `/` opens the overview.

This fallback requires one published `slug: /` declaration and a matching fragment in the default edition. It leaves ambiguous or missing targets for review. An authored homepage, a custom homepage or an article displayed directly at the root keeps its own links.

## Direct Markdown Pages

For simple pages, drop `.md` files directly into the content tree:

```txt
static/content/
  01.Getting Started.md
  02.Guides/
    01.Installation.md
    02.Configuration.md
```

This produces routes like:

```txt
/content/getting-started
/content/guides/installation
/content/guides/configuration
```

## Static MDX pages

Set `staticMdx: true` at the top level of `markstatic.config.js` to include `.mdx` pages. These pages use the Markdown renderer, frontmatter, draft filtering, link checks and search. The renderer never executes JavaScript expressions or loads JSX components. A trusted plugin can convert shared components to Markdown before rendering.

Give `guide.md` and `guide.mdx` distinct slugs if you publish both.

Both Markdown and static MDX preserve unique, literal IDs on capitalized components. For example, a link to `options.md#size` can target the first cell in this table.

```mdx
import Reference from '@site/components/reference';

| Key                                   | Description          |
| ------------------------------------- | -------------------- |
| <Reference id="size">Size</Reference> | Maximum request size |
```

The renderer outputs `<span id="size">Size</span>` and keeps the label's formatting. A self-closing component such as `<Bookmark id="limits" />` creates an empty span. Other props are discarded. A leading default import is hidden when every recognized use of that component becomes a static anchor.

Use a quoted ID containing letters, numbers, combining marks, dots, underscores, colons or hyphens. Expressions, spread props, code samples and duplicate component IDs cannot create bookmarks. Existing HTML anchors and headings keep their IDs.

## Folder Landing Pages

The compiler looks for `content.md`, `index.md`, `README.md` and Hugo's `_index.md`, in that order. With static MDX enabled, it then checks their `.mdx` equivalents in the same order. The first match supplies the landing page.

```txt
static/content/
  02.Guides/
    index.md
    01.Installation.md
```

The folder route becomes `/content/guides`, and child pages stay below it.

If a link names a missing landing file, mark-static uses the published landing page in the same folder. For example, `guide/index.md#setup` can reach the Setup heading in `guide/README.md`. This works at the documentation root too. The compiler preserves queries, checks the heading and respects existing files and explicit mappings. It never picks an arbitrary child page.

You can also put `guides.md` beside a `guides/` folder containing child pages. When neither sets a custom slug, the file supplies the title, content and ordering for the folder. Relative links and images still resolve from the file's location.

If both `guides.md` and `guides/index.md` exist, the index keeps `/content/guides`. The sibling file gets `/content/guides-overview`, or `/content/guides-overview-2` if that URL is taken. Use `guides.md` to link to the file and `guides/` to link to the folder.

## Page Folders With Assets

A folder without a published page anywhere inside it leaves its slug available. For example, `release.md` can set `slug: release` and display `![Screenshot](./release/screenshot.png)`. The page keeps `/content/release` and the screenshot folder stays out of navigation.

If you later publish a page inside `release/`, the duplicate slug error points to `release.md`. Remove its explicit slug to use automatic pairing, or set a different slug to keep the page separate.

Use `content.md` when a page needs local assets grouped beside the Markdown:

```txt
static/content/
  03.Reference/
    API/
      content.md
      diagram.png
```

Inside `content.md`, local image references resolve relative to that folder:

```md
![API request flow](diagram.png)
```

Use relative links like `[Options](../reference.md#options)` to target the rendered page. Builds check local links and anchors. Only referenced assets from published pages are copied from the content tree. Raw Markdown and draft-only files stay out of the output.

### Images from a previous deployment

Suppose your old site used `/product/` and a page still contains `![Screen](/product/images/guide/screen.webp?v=2)`. If the full path is missing and `images/guide/screen.webp` is the only matching path in your Markdown folder, mark-static uses that file automatically. A site deployed at `/manual` serves it at `/manual/content/images/guide/screen.webp?v=2`.

This recovery works for root-relative Markdown and HTML images. It preserves queries and fragments. The remaining path must include a folder and the filename. If both `images/guide/screen.webp` and `guide/screen.webp` exist, the compiler leaves the choice to you. Run `npx mark-static import ./docs --guide` to choose a destination. To review automatic matches, inspect `imageRepairs` in the output of `npx mark-static import ./docs --json`.

### Relative paths and image roots

When you copy a landing file, its images may still point above the folder. If `../../img/logo.png` is missing or would leave the Markdown tree, the compiler checks for `img/logo.png` beside the landing file. The remaining path must match exactly. This works for Markdown images and HTML `<img>` tags, skips hidden paths and symlinks, and leaves the source unchanged.

If your images live in a separate website directory, set `imageRoot: '../website/static'` relative to the Markdown folder. A root-relative image like `![Screen](/images/screen.png)` can then use `website/static/images/screen.png`. Local content and site assets take priority. This fallback accepts PNG, JPEG, GIF, WebP and AVIF images. An image directory inside the Markdown folder, such as `.vuepress/public`, can also supply SVGs. Choose a trusted directory because SVGs are copied as supplied. An export copies the referenced images into `static/content` so it can build independently.

## Importing existing documentation

Page titles can come from frontmatter, a Markdown H1 or an HTML H1. An opening H2 also works when it is the only H2 in the article. A quoted attribution can come first. If a page repeats the homepage's HTML banner, its file or folder name keeps navigation and search results distinct.

For a page without a title, add `fallbackTitles: { 'todo.md': 'TODO list' }` to your config. Use the exact source path relative to the Markdown root. The title appears in the browser tab, navigation, breadcrumbs and search. A title in the source takes priority.

For missing image descriptions, set `fallbackImageAlts: { 'guide.md': { './flow.svg': 'Request flow' } }`. Match the URL as written in the source page. Each translation can supply its own text. The compiler keeps existing nonblank descriptions.

You can use `### Example` under both `## Requests` and `## Replies`. Each heading gets its own link. Repeating `### Example` twice under `## Requests` produces a warning. Qualified API names such as `request.url` and `request.URL` count as distinct headings.

Links such as `/docs/reference.md#options` can use repository paths. An unclaimed `/docs/` or a path matching the name of the content folder can link to the published homepage. The compiler also understands clean URLs in imported articles.

- `/docs/req_config`, `/docs/req_config/` and `/docs/req_config.html` can link to `req_config.md`.
- A lowercase URL like `/using_advanced/` can reach `USING_ADVANCED.md` when the entire path matches one page. Exact spellings take priority.
- `[Scripts](./scripts.md?mode=all#setup)` can reach `Scripts.md` beside the article. The compiler checks the heading and keeps the query. A case correction compares the entire path, including the extension. It works for Markdown and enabled static MDX.
- `guide/`, `guide/index/` and `guide/index.html` link to the folder landing page. If only `guide.md` exists, these links can reach it instead. A directory with only child pages has no landing page.
- If a site generated `topic/index.html` from `topic.md`, a relative page or image link may contain an extra `../`. The compiler retries that path from the page directory only when it would otherwise leave the Markdown tree. It only uses published pages and local images inside that tree.

Existing files, published routes and configured redirects take priority over inferred matches. Article links use the published slug and keep their query and fragment. To serve old URLs directly, configure `redirects`.

Preview and production builds use the filenames in the Markdown tree even when the local disk ignores case. For example, `![Logo](images/logo.png)` can use `Images/Logo.PNG`. Local images and common downloads such as PDFs keep their actual filenames in the output. If two paths differ only by case, use the exact spelling. The compiler skips symlinks and leaves the original Markdown unchanged.

A bare link such as `[Options](options#retry)` can reach `reference/02-options.md` from another directory. The name must identify a single published page in the same language and version. You can use a filename, a slug or the name of a folder with a landing page. Numeric prefixes are optional. If two sections have an options page, write the relative path explicitly. Use `./options` when only a local match is appropriate.

A fragment can target a Markdown heading, an HTML ID on an anchor, heading, span, div or horizontal rule, or an `<a name="...">` anchor. An empty anchor next to a heading can repeat its ID. The compiler keeps that ID on the heading. When separate sections share an ID, the first keeps it and later headings get unique suffixes. Search and the table of contents use the same IDs as the article.

Imported bookmarks such as `#vi-usefaketimers` for `vi.useFakeTimers` or `#silent` for `--silent` work without JavaScript. A page with a single H1 of `Vi` also accepts `#fn` for `vi.fn`. The compiler skips ambiguous aliases and preserves existing anchors and manual mappings.

When a named API reference points to an old signature, the compiler uses the reference label and fragment to find the current heading. For a section that moved, add a `fragmentAliases` entry in your config. Use the old destination as the key. It works for links from any page.

```js
export default {
	fragmentAliases: {
		'guide.md#old-options': 'api.md#options',
		'api.md#old-name': '#new-name',
		'response.md': 'streams.md#response'
	}
};
```

Both file paths start at the Markdown root. A replacement like `#new-name` stays on the original target page. A key without a fragment matches a link to a missing file. Existing destinations take priority. The build checks each replacement it uses against the published pages and anchors.

Set `site.repositoryUrl` to your GitHub repository URL to link to Markdown and JavaScript or TypeScript source files such as `../README.md` and `../examples/start.js`. The compiler assumes the Markdown directory sits at the repository root. Set `site.repositoryPath` to a path like `packages/client/docs` for nested documentation. The build also checks that linked `.js` and `.mjs` examples inside the Markdown directory exist. Readers follow these links to GitHub. The scripts stay out of the published site.

For repository examples, add `repositoryLinks: { example: 'example/', 'example/demo.html': 'example/demo.html' }` at the top level of the config. The key is the link path relative to the Markdown root without leading or trailing slashes. The value starts at the GitHub repository root. A trailing slash opens a directory. This maps `/example` and `/example/demo.html` explicitly. The compiler never reads the remote files. Local pages and assets take priority.

When a page moves off-site, map the exact missing destination to an HTTPS URL with `externalLinks: { 'CHANGELOG.md': 'https://github.com/acme/project/releases' }`. Keys start at the Markdown root and include any query and fragment. Existing local files take priority. The compiler checks the URL format without fetching it.

For a separate documentation site, `externalLinks: { 'toolkit/*': 'https://redux.js.org/toolkit/' }` forwards missing links under `/toolkit` to the corresponding public pages. Use an HTTPS directory ending in `/`. Exact mappings win over prefixes, and the longest matching prefix wins. Queries and fragments carry over. Check remote links independently.

Missing pages, assets and links to missing headings on other pages stop the build. Unresolved same-page fragments and repository source links without a GitHub URL produce warnings and keep the link text. Run `npx mark-static build --strict` or set `strict: true` in your config to fail on every warning. The `check` command always reports all issues.

## Redirecting old URLs

Add a `redirects` map when readers have saved links to a previous site. Give each old path a default destination and optionally map individual bookmarks.

```js
export default {
	redirects: {
		'/old-guide': 'guide/index.md',
		'/old-guide#setup': 'install.md#quick-start',
		'/reference.html': '/content/api'
	}
};
```

Write paths without the deployment base. Targets can be Markdown paths relative to the content root or published routes beginning with `/`. Each target must be a live local page, and its fragment must exist. The compiler checks every entry and rejects conflicts with published paths.

Article links go directly to the new page. For visitors following external links, the build writes static redirect pages for both `/old-guide.html` and `/old-guide/index.html`. An explicit `.html` path gets a single file. JavaScript preserves the query and forwards an unmatched bookmark when the default destination has no fragment. Without JavaScript the redirect uses the default destination.

## Ordering and Slugs

Numeric prefixes control sort order and are removed from URLs:

```txt
01.Getting Started.md -> /content/getting-started
02.Guides/index.md -> /content/guides
```

Folder and file names can contain spaces, punctuation, dots, and mixed case. Automatic file and folder pairing requires matching names ignoring case and no explicit slug overrides.

If `slots.md` and `$$slots.md` share a folder, their URLs end in `slots` and `dollar-dollar-slots`. This rule applies only when filenames differ by dollar signs after removing numeric prefixes and the new URL is available. For other collisions, set a distinct `slug` in frontmatter.

## Preserve an existing chapter order

Run `npx mark-static dev ./docs` from your project to preview an existing menu. Automatic detection reads MkDocs `nav` in `mkdocs.yml` or `mkdocs.yaml`, Zensical `project.nav` in `zensical.toml`, and static Docusaurus lists in `sidebars.json`. It skips JavaScript configuration and plugins.

For example, this MkDocs menu puts **Install** before **Deploy** even though the files are in different folders.

```yaml
nav:
  - Home: index.md
  - Guides:
      - Install: setup.md
      - Deploy: operations/deploy.md
```

Changing the list updates the sidebar, breadcrumbs and **Previous** and **Next** links. Page URLs stay the same. A matching `SUMMARY.md` takes priority. If several menus match, `check` reports the conflict and the site keeps folder order.

For a copied guide, run `npx mark-static import ./docs --repository ../upstream --json` with the matching checkout. Review `config.navigation` before using `--write`. A saved config and a standalone export keep a copy of the menu. To refresh an existing config, repeat the read-only import and replace its `navigation` setting.

For Docusaurus pages, keep the existing `sidebar_position` and `sidebar_label` fields. Positions can be decimals, so a page with position `1.5` comes between `1` and `2`. A position on a folder landing page orders that folder. The label appears in the sidebar, breadcrumbs and article links. The browser tab and search results keep the page title.

For a book, place `SUMMARY.md` at the root of the Markdown folder for each language and version. Link to the actual Markdown files, even when they have custom slugs.

```md
# Summary

[Welcome](README.md)

- [Installation](setup.md)
  - [Verify the installation](guides/check.md)
- [Deployment](deploy.md)
```

Opening **Installation** now shows **Verify the installation** as the next article. Nesting that link under Installation keeps the page at `/content/guides/check`. The summary controls labels, nesting and order for the listed chapters. An explicit `order` still overrides the position within a group.

An unlisted homepage stays first. Other unlisted articles stay available after the listed chapters. The summary itself remains at the end of the sidebar and keeps its URL. **Previous** and **Next** skip it. If a chapter appears twice, the first link sets its position and `check` reports the duplicate. Use a review build to read the book while you fix missing links.

## Frontmatter

Frontmatter is optional. Use it when derived names are not enough:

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
```

Supported fields:

- `title`: navigation and page title.
- `description`: metadata and search text.
- `order`: explicit sibling sort order.
- `sidebar_position`: numeric position when `order` is absent.
- `sidebar_label`: short name for navigation.
- `slug`: route segment override.
- `tags`: search metadata.
- `draft`: exclude the page unless `INCLUDE_DRAFTS=true`.

Quote text that could be mistaken for YAML syntax, such as `title: "API: Quick start"`. When you import existing pages, mark-static also recognizes single-line labels like `title: {#if ...}`, `title: bind:` and `description: API: Quick start`. It treats these top-level titles and descriptions as text without editing your files.

The compiler still validates the rest of the header. If a file fails to parse, check the reported path for duplicate keys, unmatched quotes or incomplete lists. Use a boolean such as `draft: true` to keep a page private.

## Homepages defined in YAML

An Rspress or VitePress homepage can have an empty Markdown body. The compiler uses these fields to create a searchable landing page when the body is empty.

```yaml
---
pageType: home
hero:
  text: Project handbook
  tagline: Get your first project running.
  actions:
    - text: Get started
      link: /guide
features:
  - title: Local preview
    details: Check changes before publishing.
---
```

With `pageType: home`, an action such as `/guide` in `en/index.md` points to `en/guide.md`. For VitePress, use `layout: home` and write root-relative actions from the content root. The compiler checks local destinations and applies the deployment base path.

Use `hero.name` for a separate heading and `hero.image.src` and `hero.image.alt` for a logo. The compiler treats labels and descriptions as plain text and skips actions without a label. If the file contains a Markdown body, that body takes priority.
