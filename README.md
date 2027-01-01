# mark-static

**mark-static** turns a Markdown file or folder into a searchable static documentation site.

[Preview my Markdown](https://havlli.github.io/mark-static/#try-files) · [Move existing docs](#import-existing-documentation) · [Publish a site](#deployment)

Paste Markdown, open a public GitHub URL or drop files, a folder or a ZIP into the preview. If you see **README only**, choose **Review all** to inspect the rest of the manual. The reader flags names such as `internal/` and initially leaves likely working notes out when it finds other public pages. Check **Review files** before sharing. Add `private: true` to a page’s YAML frontmatter to keep it out of the reader.

**Download HTML** saves a searchable offline copy. **Get a public link** offers hosting options. For a single public GitHub Markdown file, **Copy reader link** opens that exact revision. Relative links can open verified files and folders on GitHub after confirmation. The reader can include supported images from the same commit. External badges and remote images from other hosts stay out. The original source must remain public for the reader link to work.

Use **Edit Markdown** or **Edit a page** to type alongside a live preview. Choose **Apply changes** to keep an edit or **Cancel** to discard it. **Save project** stores selected sources, referenced images and settings in this browser. You can turn on autosave for applied changes. **Clear** closes the preview. Reopen or remove saved copies from the picker.

Refresh from GitHub or reselect the original files. The reader keeps drafts whose source is unchanged. For conflicts, compare the original, your draft and the incoming version, then choose which to keep per page. Check removed images and renamed files. New pages stay excluded. **Undo refresh** restores the previous local snapshot until the next edit, selection or refresh. Saving also keeps this backup on the device. A published site stays unchanged until you update it.

**Download site ZIP** contains the finished site. **Download project ZIP** under **Editable project and old bookmarks** includes editable sources with their original metadata, referenced images and reviewed settings. Open it in the preview to resume work on another device. Check the source files before sharing a project. Hosting credentials and destinations stay out of both archives. The project ZIP keeps the images from a pinned GitHub file, including images from neighboring folders. It omits the GitHub connection. Links to neighboring pages may need the original source again. Save on this device to retain verified GitHub destinations.

[Interactive demo](https://havlli.github.io/mark-static/) · [Example Markdown files](https://github.com/havlli/mark-static/tree/main/src/website/example/docs)

## Preview your Markdown

Use Node.js 22.17 or newer. Run this command from a project with a `docs` folder.

```bash
npx mark-static dev
```

Open the local URL printed by the CLI. Edit a Markdown file to reload the preview. The CLI runs SvelteKit in a temporary directory and leaves your project files untouched. Stop the preview with Ctrl+C.

For one page, run `npx mark-static dev README.md`. A lone root README is selected automatically when there is no detected documentation folder or other root Markdown or MDX file. Only that file and the local images it references below its directory are included. File includes and downloads are disabled in this mode. To include linked pages, choose their shared folder instead.

Both the CLI and the browser support `.md` and `.markdown`. In the CLI, a `.markdown` file used as a local include can remain a snippet. Tool instructions such as `AGENTS.md`, `CLAUDE.md` and `SKILL.md` are skipped. Use boolean frontmatter flags. Pages marked `hidden: true`, `private: true` or `published: false` stay out of public content, including search. Drafts are excluded by default. These settings filter pages during the build. They provide no access control for exported files. Keep confidential files outside the source and check the actual output before sharing.

Run `npx mark-static` to choose a source interactively or `npx mark-static sources` to list likely folders and root Markdown files. Counts include drafts. Run `npx mark-static create my-docs` for a new standalone project.

With no config, preview and build [repair common issues automatically](#automatic-repairs). You can start with the original Markdown and review any remaining issues as you go.

## Build a static site

```bash
npx mark-static build
```

Publish the resulting `build/` directory on a [static host](#deployment). Run `npx mark-static preview` to serve the last build locally. With no saved site, `preview` starts a live preview. Pass a source path for live edits even after building. To open a custom output directory, use `npx mark-static preview --out-dir public-docs`.

To share a snapshot while links still need work, use [`build --review`](#share-a-static-preview).

Use the same file or folder for `build` as for `dev`, for example `npx mark-static build README.md`. Pass `.` only to include the whole current directory. This example builds a handbook for a GitHub Pages project at `/handbook`.

```bash
npx mark-static build ./handbook --name "Team handbook" --base /handbook --out-dir public-docs
```

- `--base` sets the deployment path. It defaults to `BASE_PATH`, then `site.basePath`, then the domain root.
- `--out-dir` selects the output directory relative to the working directory. Use a new or empty directory. Later builds replace the generated directory, identified by `.mark-static-build`. Keep your own files elsewhere.
- `dev --port 4000` changes the preview port. Use `--host` to choose a listening address.
- Both commands support `--name` and `--include-drafts`. Only enable drafts when you intend to include their contents in the output.

For repeatable builds, install the CLI as a development dependency, commit your lockfile and use the same build command in CI.

```bash
npm install --save-dev mark-static
npx mark-static build
```

Run `npx mark-static check ./docs` to catch errors and warnings before building. The package supplies the application, search, styling and build tools. Update the dependency to upgrade the renderer. From this checkout you can run `node scripts/create-site.mjs dev ./docs` or `node scripts/create-site.mjs build ./docs` after `pnpm install`.

## Import existing documentation

Run `npx mark-static dev` from a trusted project root. With no configuration file, the CLI looks for `docs/`, `documentation/`, `src/docs/`, mdBook sources and other common layouts. With several manuals, choose an explicit path such as `npx mark-static dev docs/framework/react`.

The CLI recognizes common documentation frameworks by their files and package metadata. It looks for a GitHub origin or a package repository and derives the repository path for nested docs. An existing mark-static configuration takes precedence over detection. Use `--no-config` to skip detection, automatic repairs, configuration, plugins and theme overrides.

For a local checkout, start a guided import with the preset for your current tool.

```bash
npx mark-static import --preset docusaurus --guide
npx mark-static import --preset mkdocs --guide
npx mark-static import --preset starlight --guide
npx mark-static import --preset gitbook --guide
```

Choose the manual if several folders match. Pass an explicit directory to work without the picker. For example, use `npx mark-static import ./docs --preset mkdocs --json` to inspect the plan. Check the selected files carefully before using the repository root with GitBook. A summary can omit pages that are still present on disk. Add `--static-mdx` to review MDX as static Markdown. Interactive components need manual review.

The browser’s **Migration review** groups unavailable references and unsupported formatting. Check neighboring files by folder and inspect the affected pages. Review any pages you want to add before applying a wider selection. Path repairs affect the generated site and leave your Markdown intact. The review compares the largest local repair with an estimate of how many other references may need a checkout. For a known GitHub folder, the suggested import command includes its original path.

**Download interactive review (.html)** creates an offline checklist. A teammate can filter findings, mark decisions and return a text file. You can also download or share the text report. Both formats contain filenames and local paths, so use a private channel. The checklist has no hosted link or expiry.

### Continue from a reader project

Extract **Download project ZIP** and run these commands from the directory containing `mark-static-project.json` and `project/`.

```bash
npx mark-static import --dry-run
npx mark-static import --guide
```

The reader checks saved approvals when you edit, refresh, change the page selection or reopen a project. If a link moves to another page, changes destination or disappears, the reader pauses that rule. Check the current matches and approve again or forget the saved repair. Saving or re-exporting alone keeps the original evidence.

The CLI checks the paths and reuses approved rules when the occurrences and destinations match. For archived GitHub images, the generated `readerImages` setting pairs a fingerprint of each reference with a file in `project/`. Keep the referenced files with the Markdown. Review stale rules or changed matches before adding `--write`. For older projects without fingerprints, the reader asks you to review the matches again. The CLI accepts a legacy rule only when it has a unique matching proposal. Use `npx mark-static import ./project` to inspect only the Markdown. Keep a trusted copy of the original checkout for missing dependencies.

### Convert an HTML export

Extract a Notion or Confluence HTML export, or choose a folder of static HTML. Run the command from outside the export and use a new output directory.

```bash
npx mark-static import ./export --html --out-dir manual
cd manual
npx mark-static dev
```

You can also import one file with `npx mark-static import ./guide.html --out-dir guide`. The converter works locally, preserves supported article content and copies referenced images. It attempts 25 pages by default. Choose up to 100 with `--max-pages`. Check the generated Markdown, links, skipped files and dependencies in `mark-static-import.json`. Export permissions, app integrations, scripts and interactive macros do not transfer. Review access before publishing.

### Import a public repository or website

Paste a public address into [Move existing docs](https://havlli.github.io/mark-static/#move-docs) to get a command that imports your manual and starts a local preview. To import only, choose one HTTPS source and a new output directory below. Use a source you have permission to reuse.

```bash
npx mark-static import https://github.com/owner/project/blob/main/README.md --out-dir single-page
npx mark-static import https://github.com/owner/project --path docs --out-dir manual
npx mark-static import https://docs.example.org/guide/ --out-dir manual
```

Review `manual/mark-static-import.json` for copied pages, images and skipped content. Run `cd manual` and `npx mark-static dev`. GitHub imports use one commit and accept `--ref`, `--path` or a tree URL. Static websites are converted to Markdown within the starting HTTPS directory. They default to 25 page attempts (`--max-pages 1` through `100`). Both modes limit downloads to 32 MiB. Use a local checkout for private sources, larger sites, MDX, custom navigation or content generated by scripts.

Keep the import report beside `docs/`. Later checks use it to identify missing pages, skipped downloads, code conversion warnings and links still pointing to the original website. Review those dependencies before taking the old site offline.

For a public GitHub file, the browser and the CLI also accept raw GitHub URLs, display options like `?plain=1` and spaces encoded as `%20`. Quote the URL in your terminal. A heading link opens that section in the browser. The CLI imports the whole file.

For a partial website import, look for `discoveredPageUrls` and `retry` in the report. The count is a lower bound on discovered URLs. When a retry is available, review its command and run it from the original working directory. It creates a separate copy. Compare both copies before moving your edits and replaying saved choices with `--review-file` and `--dry-run`.

To reuse downloads on a larger website, select **Keep downloads locally** in the import form or start with `--resumable`.

```bash
npx mark-static import https://docs.example.org/guide/ --out-dir manual --resumable
```

If the import stops at the default 25 pages, run the suggested `retry.resume` command. For example, a site with 40 discovered pages might need the following command.

```bash
npx mark-static import https://docs.example.org/guide/ --out-dir manual-retry --max-pages 40 --resume-from manual
```

Use the same starting URL and a new output directory. The private `.mark-static-resume.json` file beside `docs/` contains the original public HTML and checked images. Keep it out of version control and public output. Remove it when you finish. To fetch updated versions of every page, use the regular retry command instead.

On resume, the CLI carries over edits to public Markdown when the original URL, filename and generated content still match. Check `edits.preserved` and `edits.conflicts` in the new report. If both copies changed or an older checkpoint lacks fingerprints, the new project keeps the fresh conversion where available. When both versions of a public page changed, run the suggested `git diff` command before changing directories. Lines marked `+` show your previous edits. Bring the changes you want into the new file and check any custom files and images before switching.

### Review a migration

Use the **Cutover checklist** in the CLI review or `migration.cutover` in the import JSON to compare old routes, bookmarks, code samples, images, skipped files and dependencies on the original site. Test the old addresses with their queries and fragments on staging before switching traffic.

Run `npx mark-static import --json` on local docs. The `migration` inventory lists included and omitted sources, diagnostics, old paths, redirects, conflicts and unmatched URLs. If available, supply a local XML sitemap with up to 10,000 URLs (2 MiB). MkDocs URL settings and page permalinks also provide evidence.

```bash
npx mark-static import --sitemap sitemap.xml
npx mark-static import --sitemap sitemap.xml --accept-redirects --dry-run
```

For a visual comparison of your Markdown and the rendered site, run `npx mark-static build --review` and `npx mark-static preview --review`. In an automatically detected folder project add `--sitemap sitemap.xml` to the review build for an old URL inventory.

Review the proposals, then replace `--dry-run` with `--write` to save unambiguous redirects in a new config. Remove that new file to undo the import. Existing configs are protected. Build, preview and test old links including fragments before switching hosts.

### Automatic repairs

Without a config, `dev`, `preview ./docs`, `check` and `build` apply the same repairs in memory. The CLI prints an **Automatic repairs** summary when it uses any of these settings.

- Use the filename or folder name when a page has no title.
- [Keep the original chapter order and labels](#keeping-an-existing-chapter-order) from MkDocs, Zensical or Docusaurus.
- Match old heading links against published sections and API signatures. A link labelled `client.send()` can reach `client.send(body: string)` when the match is unique.
- Recover supported `redirect_from` paths and referenced permalinks.
- Find root-relative images in common locations such as `public/`, `static/` and `../website/static/`. Only referenced images are copied. Image folders outside the Markdown tree can supply raster images only.
- Link to confirmed example files, directories and [sibling manuals](#recover-files-from-a-local-checkout) on GitHub when the checkout identifies a repository.
- [Recover companion files from the original checkout](#recover-files-from-a-local-checkout) when previewing or building an edited copy.

The preview rechecks matches as you edit. A new exact heading takes priority over an inferred match. Ambiguous links stay visible for review with `import --guide`. Suggested HTTPS mappings and URL prefixes still need your approval. Neither the Markdown nor your config is rewritten. A standalone export saves the resolved settings in the exported project.

### Review and save settings

To see proposed settings and outstanding issues before changing anything, run the import command from the directory where you want the config.

```bash
npx mark-static import ./docs
npx mark-static import ./docs --json
```

The report reads project metadata, static navigation settings and referenced source files without running project code. It checks published Markdown, suggests titles from filenames, matches unambiguous heading variants, looks for local repository examples, and converts supported `redirect_from` frontmatter paths into checked redirects. It also checks common image locations such as `.vuepress/public` and `../website/static` for referenced images. Review these paths and the detected repository URL before publishing. The CLI makes no network requests during detection.

After review, add `--write` to create `markstatic.config.js` in the working directory. Existing files are protected. The command can save a partial configuration while you work through the remaining diagnostics. Run `check` to enforce all warnings and errors.

```bash
npx mark-static import ./docs --write
npx mark-static check
npx mark-static build --strict
```

Use `--static-mdx` during both review and writing to include MDX files as static Markdown. JSX components and framework-specific templates may need a trusted transform. For an existing config, run the read-only report and merge the settings you want by hand. Use `--json` for all diagnostics and `--dry-run` to explicitly request the default read-only behavior.

### Preview with unresolved links

Run `npx mark-static dev ./docs` to start browsing before you finish the import. Missing local pages, files and headings keep their labels with a warning marker. Missing images show their alt text or file path. The preview skips requests to missing targets. Working links, images and search remain available.

Open **Unresolved links and images** above the article to see the affected source file, build errors and warnings. The panel is called **Content and link issues** when there are also incomplete articles, unavailable includes or unexpanded expressions. Select a link target to jump to its first occurrence, or follow a source filename to another affected page. Counts include repeated references. The report lists up to 20 link targets and 20 content issues on this page, plus the 10 other pages with the most issues. It disappears when you resolve the last issue.

Run `npx mark-static check ./docs` for the complete validation report or `npx mark-static import ./docs --guide` to review suggested repairs. Missing pages, files, images and cross-page headings still stop a production build. Use `build --strict` to fail on warnings too.

During development, the compiler caches Markdown and rendered pages in memory. An edit updates navigation and search, checks links against the new headings and routes, and reuses unchanged HTML. Changing a slug also updates pages linking to it. Only new or changed content assets need copying. Restarting the server or running a production build starts fresh.

### Share a static preview

If a production build stops on broken links, run the recovery command printed at the end of the error. For a normal docs folder, use `npx mark-static build ./docs --review --serve`. Open the report URL in your terminal. Press Ctrl+C to remove the temporary review. Existing builds stay in place.

Give reviewers a snapshot they can browse while you fix missing links, images and headings.

```bash
npx mark-static build ./docs --review
npx mark-static preview --review
```

The first command writes `build-review/` and leaves `build/` alone. The second serves the saved snapshot locally, even if the Markdown has moved. Rebuild to pick up edits. To share it, upload the entire review directory to a static host. For a site at `/manual`, add `--base /manual` when building. To change the output directory, pass the same `--out-dir` to both commands.

The build applies the usual repairs, then marks unresolved destinations in place. Working links, images, search and navigation stay available. Select **View full report** on any article to open `mark-static-review.html`. The report lists all affected pages, groups repeated targets, links to their first occurrences and includes other validation warnings.

Review sites request `noindex` and expose source filenames and unresolved destinations. Check them before sharing and restrict access on your host for private content. Drafts stay excluded unless you enable `--include-drafts`.

`--review` allows warnings even with `strict: true`. Choose either `--review` or `--strict` on the command line. Invalid configuration, conflicting routes and include errors still stop the build. Production and review builds each replace only their own output. Run `npx mark-static check ./docs` and build without `--review` before publishing.

### Guided recovery in a review site

Open **View full report** and choose **Repair options**. Start with **Project options** when several articles have the same problem. Follow a link from an issue to see the proposed change. The snapshot stays unchanged while you review it.

| Option                              | What to check                                                                                                                                                                                                                      |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Static MDX                          | Review the file list and trial error and warning counts. This includes all published MDX files as Markdown. JSX components do not run.                                                                                             |
| Generated sections                  | Choose the pages to reconstruct from local evidence. Generated indexes, example descriptions and reading lists are static snapshots. Review interactive examples separately.                                                       |
| Hosted API and other HTTPS mappings | Open the proposed destination and check the page and section. No network verification runs during the build. A wildcard also forwards future missing paths, queries and fragments.                                                 |
| URL prefix                          | Open the example links and check the local folder and edition. The rule also applies to future missing links under the prefix.                                                                                                     |
| Individual links and images         | Open the suggested local destination. A section suggestion can use another descriptive link to the same missing anchor. **Page only** deliberately drops the section. Each choice covers one URL and resource kind in one article. |

For a copied folder, the report can suggest a [trusted checkout](#recover-files-from-a-local-checkout). Run `npx mark-static build ./docs --review --repository ../upstream` and review the new snapshot. The report summarizes recovered files and references. Check whether links to source directories should lead to live demos. Only the author supplies local paths.

Project options and trusted website recovery use automatic detection on published content. A custom config, `--no-config` or `--include-drafts` keeps the report limited to the current snapshot and individual repairs. The report can reveal MDX filenames and proposed external destinations. Inspect it before sharing.

Check the repairs you want, then choose **Download selection**. Filtering keeps your selections. Choose one repair per link. Selecting a project rule disables the individual choices it covers. Without JavaScript you can still follow links, read advice and use the [individual link IDs](#fix-a-remaining-link-or-image).

Give `mark-static-repairs.json` to the author. Keep the same repository options you used to build the report. For local repairs and project options, check the selection from the project directory before saving. If you also selected website links, [confirm the website](#recover-links-from-a-trusted-website) when importing.

```bash
npx mark-static import ./docs --review-file mark-static-repairs.json --dry-run
npx mark-static import ./docs --review-file mark-static-repairs.json --write
npx mark-static check
```

Selections with only local and project options contain IDs. Import still accepts versions 1 and 2. Unchecked generated sections stay out of a project selection. Import derives the destinations and content again. Unknown, changed or repeated choices stop the command before writing. If choices conflict, rebuild the report or review them separately with `import --guide`.

Only `--write` creates a new config. It can save partial repairs. For an existing config, use `--dry-run --json` and merge the desired settings by hand. Import skips your config and plugins, so a custom route may be available only in the review site.

### Recover links from a trusted website

When you have only part of a manual, the original site may still host its API reference, examples, images or downloads. Choose **Website options** in the report and enter the public HTTPS address where the docs live. You can also prefill it when building the review.

```bash
npx mark-static build ./docs --review --website https://docs.example.org/guide/
```

Check each proposed destination. With this base, `/api/client/index.md#Client.run` becomes `https://docs.example.org/guide/api/client/#Client.run`. The website path is independent of the review site's `--base`. Edit the relative path if the published URL differs. Legacy HTML links outside the docs tree start blank. Drafts, missing sections on existing pages and URLs with queries are excluded.

For `![Demo](/images/demo.gif)`, the report proposes `images/demo.gif`. If the site now serves a WebP image, enter `images/demo.webp`. **Embed image** changes where readers load the image. **Link to file** changes an ordinary link, even when it points at the same file. You can choose them separately. The report shows a link to inspect the file without loading it automatically.

- Images support AVIF, GIF, JPEG, PNG, SVG and WebP. Links to images can use these formats too.
- Linked PDF, ZIP, CSV, JSON, MP4, WebM, MP3, WAV and OGG files must keep their format. Use a relative file path without a query or fragment.
- Files stay on the original website. Readers need access to it and their browsers request embedded images when they visit the page. For a self-contained site, restore the files locally or use `imageRoot` for local images.

Select individual sources or all available sources for the same path. Editing the path clears those selections. Changing the website clears all website selections. **Download selection** includes these choices alongside other repairs. Version 3 adds the website base and any edited relative paths to the selected IDs.

#### Approve paths by folder

If several paths share a folder, select it under **Approve paths by folder**. For example, `api/` includes `api/client/` and skips `api-v2/`. **Root files only** covers paths directly under the website base. **All paths** lets you browse without enabling bulk approval.

1. Select any local or project repairs first. Set **Minimum uses per path** to focus on frequently repeated links. Uses covered by your other selections do not count.
2. Check the sample URLs, source count and verification batches. Choose **Exclude path** for exceptions, then **Approve matching paths**. Edited paths always need individual selection.
3. Use **Find a path** to locate a URL. Uncheck one source or choose **Clear group**. **Show exceptions only** lists exclusions, edited paths and conflicts within the current filters. Choose **Allow bulk approval** to make an excluded path eligible again.

Bulk actions apply only to the matching paths on screen. **Clear bulk approvals** keeps manual selections and exclusions. The download contains individual choices and never creates a rule for future paths.

#### Verify the selection

The author must independently confirm the website and supply the same base when importing. Inspect every destination before saving. The importer rejects a different base, absolute replacements, traversal and queries. Each accepted choice saves a source-specific `linkRepairs` entry. The Markdown stays unchanged.

Choose **Check selection** after downloading the JSON. The report counts distinct website destinations and shows how many batches the CLI will check. Confirm the trusted base independently, then use **Copy verification command** to check the selected URLs from your terminal. Copying a command or downloading a selection makes no network requests.

```bash
npx mark-static import ./docs --review-file mark-static-repairs.json --website https://docs.example.org/guide/ --verify-website --dry-run
npx mark-static import ./docs --review-file mark-static-repairs.json --website https://docs.example.org/guide/ --verify-website --write
npx mark-static check
```

- **Online verification** processes one selection in automatic batches of up to 32 distinct page or file paths. Repeated sources and fragments on a page share a request. Each batch has a 30-second budget, with at most three requests in flight and eight seconds per destination. Every batch runs before the CLI can write a config.
- **Failed checks** list the affected URLs and reasons. Correct the paths in **Website options**, reselect edited entries and download the selection again. Retry the same selection for a temporary network failure. Keep `--verify-website` when switching to `--write` to recheck every destination. Any verification failure blocks the entire write.
- **Offline review** is the default without `--verify-website`. Use **Copy offline command** to inspect local changes. A passing `check` or `build --strict` does not verify remote URLs. Use `import ./docs --website https://docs.example.org/guide/ --json` to list candidates without a selection.

Online checks inspect HTTP responses and exact IDs or named anchors in static HTML up to 2 MiB. For text and XML feeds the CLI checks the response type. For images and downloads it checks the MIME type and inspects up to the first 4 KiB for the expected format. Inspect the content yourself to confirm it is complete and matches the article.

With website selections, `--json` includes `websiteVerification` with the status (`unverified`, `verified` or `failed`), selection and destination counts, planned batches, verified selection count and failures grouped by URL. On a failed online check, the command exits nonzero and prints only that summary to standard output. The selection file never authorizes network access or stores a verification result.

### Check content fidelity

An article can have valid links and still be missing its examples or instructions. Run `npx mark-static import ./docs --json` to see `contentIssues` after automatic and selected repairs. Each entry identifies the source file, kind, occurrence count and, where applicable, the original target. Repeated occurrences can share a warning.

| Kind                  | What to review                                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `removed-link`        | The label lost its destination. Restore the heading, supply repository metadata or review the link with `--guide`.                         |
| `page-fallback`       | The link still opens the page but lost its section. Check the original fragment.                                                           |
| `unavailable-include` | An example or included file could not be expanded. Check the path, selector and trusted `includeRoots`.                                    |
| `ambiguous-snippet`   | Several directories satisfy the same prefix. Review the paths in the CLI and set `includeRoots` to the intended folder.                    |
| `unexpanded-snippet`  | A PyMdown directive appeared in the article. Move it out of raw HTML or use a Markdown fence for literal examples.                         |
| `incomplete-snippet`  | A selection was empty or the rendered code changed or disappeared. Check the selector and surrounding HTML.                                |
| `api-reference`       | A symbol, selected member or literal Python export is missing. Check the package version or supply generated Markdown.                     |
| `api-limit`           | Check the reported limit. Split large references across pages or supply generated Markdown for an oversized Python file.                   |
| `api-cross-reference` | A guide or docstring names a local API without a unique published target. Check the name, member selection and edition.                    |
| `api-directive`       | An API directive is visible in the rendered article. Move it out of raw HTML or put literal examples in code.                              |
| `api-fence`           | A source example may have swallowed a directive. Check for a missing closing fence.                                                        |
| `api-option`          | Use a boolean for `show_submodules` and a boolean or list of names for `inherited_members`. Check the local base classes.                  |
| `empty-article`       | No text or image remains after rendering. Replace unsupported components with Markdown. A generated overview with links counts as content. |
| `template-call`       | A call such as `{{ install() }}` appears in the article. Expand it upstream or put literal examples in code.                               |
| `mdx-import`          | Static MDX still displays an import statement. Convert the affected components to Markdown.                                                |

The compiler compares each included code block with its text after highlighting and HTML sanitization. It checks each occurrence separately, including selections combined in one fence. The checks never execute examples, template calls or imported components. Review custom templates visually as well. A clean report cannot establish that every upstream feature survived.

Ordinary builds warn about incomplete content. Run `npx mark-static check` or `npx mark-static build --strict` to fail on warnings. Existing errors, including unsafe includes and missing local pages, still stop ordinary builds.

### Recover files from a local checkout

If you copied just the Markdown, run the CLI from the root of the original Git checkout. Your copy supplies every article, including local edits. The checkout can supply missing examples, project documents, Python API source, site images and GitHub links.

```bash
npx mark-static preview ../edited-docs
npx mark-static build ../edited-docs --strict
```

With automatic detection enabled, the CLI compares the copy with known documentation locations in the current checkout. It needs one matching directory and two distinct, unchanged published pages at the same relative paths. Each page must be at most 1 MiB. Drafts and repeated copies of one page do not count. The CLI reports a match at startup. If the evidence is ambiguous or insufficient, it keeps using the supplied folder on its own. It never searches neighboring repositories.

To select a trusted checkout of the same release from another directory, add `--repository`. This also works for a single-page project. One unchanged published page is sufficient when you choose the checkout explicitly.

```bash
npx mark-static dev ./docs --repository ../upstream
npx mark-static check ./docs --repository ../upstream
npx mark-static build ./docs --repository ../upstream --strict
npx mark-static import ./docs --repository ../upstream --guide
```

The CLI searches nested documentation folders in the checkout you supply. If several folders match, it lists the matching page counts and waits for you to choose. Add `--repository-path` with the original directory relative to the checkout.

```bash
npx mark-static import ./docs --repository ../upstream --repository-path docs/en/docs --json
```

Omit the first directory to use the checkout's documentation directly. This also works for an mdBook with a `book.toml` beside `src/`. With `--repository`, `preview` starts a live server even without a folder argument.

The managed commands require automatic detection to use these flags. A project config or `--no-config` disables recovery. Use `import --json` to review settings for an existing project. To save a new config, run `npx mark-static import ./docs --repository ../upstream --write`, then `npx mark-static check`.

The report lists the matched page and counts distinct companion images and example files plus repository link occurrences. Inspect `repositoryRecovery` and `config` with `--json`. Review the selected `includeRoots`, `imageRoot` and GitHub destinations before publishing. The importer checks conventional `docs_src`, `examples` and `listings` directories, including nested MkDocs projects. It can also use an Angular site's declared `src/assets` for root-relative images. External image roots supply raster images only.

For example, a checkout can contain both a tutorial in `book/explore.md` and a command reference in `commands/docs/explore.md`. When you import the book, `[Tutorial](explore.md)` stays local. If no local page matches `[Command](/commands/docs/explore.md)`, the CLI can link directly to the sibling file on GitHub. The book stays the only manual in the generated site.

The CLI checks the referenced path in the checkout. It accepts a unique Markdown or MDX file, a clean or `.html` URL with a matching Markdown source, or a directory with one README or index. It checks fragments against GitHub-style heading IDs. Drafts, symlinks, nested checkouts and ambiguous matches stay out of automatic recovery. Inspect the exact source URLs in `config.linkRepairs`. Links use the repository's `HEAD` and keep queries and fragments. The check runs offline, so confirm that readers have access and that the default branch contains the same files.

Run `npx mark-static import ./docs --repository ../upstream --dry-run` to compare the remaining errors with and without a matching checkout. A repair trial shows how many errors would remain after a proposed change. Estimates describe possible matches until the CLI can run a comparison. Check new external links before publishing.

For a reference such as `![Example](../media/example.png)`, inspect `config.siblingMedia.dir` and `config.siblingMedia.files` with `--json`. A saved import allows only the reviewed raster filenames. Review new names before adding them. Standalone exports copy the used files into `includes/media/` so you can move the checkout.

For a VuePress manual beside `snippets/` and `assets/`, the CLI recognizes standalone lines such as `@[code](@snippets/install.sh)` and relative images such as `../assets/diagram.png`. It displays code as escaped text without running VuePress configuration. Review `includeRoots['@snippets']` and `siblingAssets` before publishing. Only referenced raster images are copied from the sibling assets folder.

PyMdown snippets can also load [project documents and their images](#include-project-documents) from the checkout. Review the filenames in `config.repositoryIncludes` and the image list in the import notes.

No checkout is downloaded. The saved settings use relative paths, so keep the checkout available for builds and CI. To work independently, run `npx mark-static eject ../docs-app` after saving a config, or `npx mark-static export ./docs --repository ../upstream --out-dir ../docs-app` without one. The export copies referenced documents, examples and images.

#### Link to examples for the current framework

Some projects keep a separate set of runnable examples for each framework. Given this checkout, `[Try it](../examples/basic)` in the React guide links to the React example directory on GitHub. The same link in the Vue guide opens the Vue directory.

```text
docs/framework/react/guides/start.md
docs/framework/vue/guides/start.md
examples/react/basic/package.json
examples/vue/basic/package.json
```

Run `npx mark-static build docs` for the whole manual or `npx mark-static build docs/framework/react` for one framework. To inspect the proposed links for a copied guide, point the importer at the original directory.

```bash
npx mark-static import ./copy --repository ../upstream --repository-path docs/framework/react --json
```

The CLI recognizes `framework/<name>` and `frameworks/<name>` in the original path. It checks relative links to `examples/<example>` at the root of that guide, including links with a trailing slash. Framework and example names can contain letters, digits, underscores and hyphens. The matching directory must be nonempty and spelled exactly as it is in the checkout. Local pages and explicit repairs take priority. If a shared `examples/basic` also exists or only another framework has that example, the CLI leaves the link for review.

The report counts these as repository links. A saved import or standalone export keeps each source page and URL together in `linkRepairs`. The CLI never runs or copies the example directory to create a link.

#### Share Markdown across framework guides

A guide can borrow an article from another framework and supply its own examples. Suppose `docs/framework/react/start.md` contains the following Markdown.

```md
## Install React Query

Install `@tanstack/react-query`.

[//]: # 'Example'

Call `useQuery` inside a React component.

[//]: # 'Example'
```

In `docs/framework/vue/start.md`, point `ref` at that file and override just the example.

```md
---
title: Get started with Vue
ref: docs/framework/react/start.md
replace:
  react-query: vue-query
  React: Vue
---

[//]: # 'Example'

Call `useQuery` in the Vue component's `setup()` function.

[//]: # 'Example'
```

Run `npx mark-static preview docs` to see both guides. The Vue page keeps its own title, slug and metadata. Its headings, table of contents and search entry use the merged Markdown. An empty marker pair removes the corresponding section. Markers in fenced code are ordinary code. Extra local prose outside the pairs is appended once.

The CLI applies up to 64 ordered text replacements to inherited content only. Keys are literal, with support for escaped punctuation, single brackets such as `[(]` and an unambiguous two-part version written as `\d+\.\d+`. The CLI never runs arbitrary regular expressions from frontmatter.

For a copied guide, use `npx mark-static import ./copy --repository ../upstream --repository-path docs/framework/vue --json`. Review `config.sharedMarkdown` and `config.linkRepairs`. A saved import or standalone export keeps local sources editable and stores a snapshot of each referenced body outside the selected folder. Run the import again to refresh those snapshots. Live preview watches the original files while automatic detection is active.

Use an exact public `.md` or `.markdown` path relative to the content root or a repository path within the same `docs/` or `documentation/` tree. Shared files must be UTF-8, at most 1 MiB and free of further `ref` declarations. Drafts, hidden paths, symlinks and nested checkouts are excluded. A missing source or invalid override leaves the local text available and produces a review warning.

Local pages, examples and explicit repairs take priority. For a relative link inherited from another guide, the CLI can use that guide's published page or a verified source file or example directory on GitHub. It checks the destination offline. Links introduced by local overrides stay with the current guide.

### Work through import issues

```bash
npx mark-static import ./docs --guide
```

The report groups repeated problems by cause and destination. Build errors come first, with the largest groups at the top. Each group shows an example and a next step. For example, 187 missing links under `api/` may need just one hosted directory mapping.

In a terminal, review the proposed settings, evidence and affected link counts. Enter the repair numbers you want, separated by spaces, or press Enter to skip them. The importer rechecks your choices and shows the remaining errors and warnings. Add `--write` to the guided command to confirm and save a new config after the check.

The guide can suggest a renamed heading when both the old fragment and the link text resemble a published heading on the same page. Check that the meaning still fits. You can also choose individual HTTPS mappings or one of several matching image directories. These choices stay out of the config until you select them.

For scripts, use the IDs in `repairSuggestions` from `--json`. Replace `REPAIR_ID` below with an ID from your report. Repeat `--accept-repair` for more choices and keep the same import options when saving.

```bash
npx mark-static import ./docs --json
npx mark-static import ./docs --accept-repair REPAIR_ID --dry-run
npx mark-static import ./docs --accept-repair REPAIR_ID --write
```

JSON output, piped commands and explicit selections skip prompts. A changed suggestion gets a new ID. Unknown IDs and conflicting image directories stop the command before it writes. The JSON report includes `appliedRepairs`, the remaining `repairSuggestions`, all `issueGroups` and the diagnostic lists for the resulting config. When you select repairs, `beforeRepairs` gives the starting counts.

### Map an old URL prefix

Run `npx mark-static import ./docs --guide` to detect prefixes that can be removed or replaced. For example, a link to `/docs/concepts/routing#params` can lead to `latest/concepts/routing.md#params` when you import a versioned manual. The importer looks for at least two distinct published pages, checks the linked headings and leaves ambiguous choices for individual review.

The guide withholds a rule if a sibling manual competes for the same path, a page would link back to itself, or two links in the same paragraph, list item or table cell would lead to the same destination. A link to a section on the current page can still qualify. If you add a checkout or change the articles, regenerate the review before approving a rule. The importer rejects stale selections.

```js
export default {
	urlPrefixes: {
		'/en/docs/': '/',
		'/docs/': '/latest/'
	}
};
```

Here `/` means the root of your Markdown folder. In a review build, open **Project options** and follow the examples to check the destination folder and edition. Approve the rule in the report or the guide, or use its `--accept-repair` ID. A saved rule also covers future missing links under that prefix. It preserves queries and checks headings. Existing destinations take priority. For a change limited to specific source articles, review the groups or individual links below.

### Repair several links together

After the suggestions, `--guide` shows shared destinations when several entries point to the same missing link, image or heading. Choose a group by number or ID to see the affected articles. Type `all` to fix the whole group or enter numbers such as `1 3` to fix just those entries. Choose one replacement and the guide rechecks the selection together. Use `i` to see individual links and `g` to return to groups.

For example, if several articles link to `/blog/feed.xml`, you can point them all to the published feed. For scripts, replace `GROUP_ID` with an ID from `linkRepairGroups` in the JSON report. Repeat `--repair-group` for more destinations.

```bash
npx mark-static import ./docs --json
npx mark-static import ./docs --repair-group 'GROUP_ID=https://example.org/blog/feed.xml' --dry-run
```

Each choice saves exact, source-specific entries in `linkRepairs`. New articles stay independent. A changed group gets a new ID, so review it again before saving.

### Fix a remaining link or image

Choose a link by number or ID. When the guide shows a suggested destination, type `!` at the individual destination prompt to use it. The JSON report includes the proposed destination and evidence in `unresolvedLinks[].suggestion` when available. For a missing heading, the guide lists the headings on the original page. Type `?installation` to search across published pages and sections, then choose a result by number. You can also enter a Markdown path such as `guide.md#install`, an image path such as `images/logo.png` for an image, or an HTTPS URL. Local paths start at the Markdown folder. Check HTTPS destinations yourself before publishing.

The guide rechecks each choice. Press Enter at a destination prompt to skip that link, or at the link list to finish. The guide prints the flags to replay your choices. Add `--write` to save a new config. The Markdown stays unchanged.

For scripts, replace `LINK_ID` with an ID from `unresolvedLinks` in the JSON report. Repeat `--repair-link` for more links. If you also use `--accept-repair`, choose link IDs from the report after those suggestions have been applied.

```bash
npx mark-static import ./docs --json
npx mark-static import ./docs --repair-link 'LINK_ID=guide.md#install' --dry-run
npx mark-static import ./docs --repair-link 'LINK_ID=guide.md#install' --write
```

Each `linkRepairs` entry covers one source file, resource kind and exact URL. Repeated uses in that file share the choice. Other articles keep their own destinations. If the original link starts working again, it takes precedence.

### Repair headings and API references

`mark-static import` automatically adds local repairs to the proposed `fragmentAliases` and checks the result. For example, an old link to `options.md#retry-delay` can reach the `delay` heading under `retry`. A link labelled `RequestOptions` targeting `#parameter-requestoptions` can reach a unique `client.request(options, callback)` method.

The importer compares published headings, their parent sections, API declarations and visible link text. It can also find a moved section in a separate chapter or generated sibling such as `cli-generated.md`. The JSON report lists each repair in `headingRepairs` with its original destination, replacement, reason, link count and an example source file.

Review the proposed aliases before saving. Validation confirms that a local destination exists. Check that the meaning still fits. Ambiguous overloads and missing generated content can still require manual fixes. The importer leaves the Markdown unchanged.

### Recover Python API directives

For mkdocstrings blocks such as `::: acme.Client` or `## ::: acme.Client`, run `npx mark-static import ./docs --json` in the matching Python project. For a copied manual, add `--repository ../upstream`. Inspect `apiRepairs` for the page, symbol and recovery method (`python` or `generated`). An entry with `missing` names unavailable members. An entry with `unsupported` lists options that may affect coverage. Preview shows these issues and both `check` and `build --strict` fail on them.

Use one to six leading hashes to set the API heading level. For example, `## ::: acme` renders the package at level two and its public declarations at level three. The hashes take precedence over `heading_level`. Indent the options by four spaces as usual.

The compiler reads local Python declarations without running Python or installing the documented package. It extracts signatures, docstrings, declared members and named re-exports across local packages. Qualified names such as `#acme.Client.connect` work as fragment targets. See [Python API directives](static/content/1.Info/1.About-Project/Markdown-Extensions/content.md#python-api-directives) for member selection and limits.

Generated Python modules up to 2 MiB each work automatically. Each article can read up to 8 MiB of Python source. API markup and ordinary file includes have separate limits. If import reports `api-limit`, see [Large Python references](static/content/1.Info/1.About-Project/Markdown-Extensions/content.md#large-python-references).

Use `::: acme` to list a package's public API. If `acme/__init__.py` has no `__all__` or wildcard imports, Mark Static discovers local named re-exports such as `from .client import Session as Client`. The reference keeps the public anchor `acme.Client`. You can also use `members: [Client]` to select individual names.

If `acme` imports `from _acme.client import Session as Client`, import can discover both packages and save their paths in `pythonPackages`. Links to `acme.Client` and `_acme.client.Session` reach the public declaration. Mark Static follows other packages only when their source roots are detected or explicitly configured. It never searches the Python environment.

You can document optional Python features without installing their dependencies. Mark Static follows local imports guarded by `ImportError` or `ModuleNotFoundError`, preserves declarations behind simple placeholders and recognizes a single local backport of an external name. See [Optional imports](static/content/1.Info/1.About-Project/Markdown-Extensions/content.md#optional-imports).

Package pages can also discover lazy imports behind `if TYPE_CHECKING or not install_lazy_importer():` and simple module-level `__getattr__` lookups. When a package supplies separate type stubs and runtime declarations, Mark Static can use the runtime signatures and docstrings. See [Lazy imports and conditional exports](static/content/1.Info/1.About-Project/Markdown-Extensions/content.md#lazy-imports-and-conditional-exports).

Mark Static follows local wildcard imports and reads `__all__` lists assembled from literals or other modules' exports, including `__all__ = [*client.__all__, "connect"]`. It never runs the package. When different declarations compete for a name, use the defining path such as `::: acme.client.Session`. See [Package exports](static/content/1.Info/1.About-Project/Markdown-Extensions/content.md#package-exports) and [Wildcard re-exports](static/content/1.Info/1.About-Project/Markdown-Extensions/content.md#wildcard-re-exports).

Public nested classes expand automatically. If `Client` defines an `Options` class, `::: acme.Client` includes its fields and methods. Use `::: acme.Client.Options` to document just the nested class or `::: acme.Client.Options.timeout` for one field.

To include members from local Python base classes, set `inherited_members: true` on a class or module directive. A list such as `inherited_members: [connect, close]` adds only those inherited members. You can also document an inherited method directly with `::: acme.Client.connect`. See [Document inherited members](static/content/1.Info/1.About-Project/Markdown-Extensions/content.md#document-inherited-members) for overrides, visibility and limits.

Class references include special methods and attributes such as `__iter__` and `__match_args__` when they have their own docstrings. Link to them with `[Iterate][acme.Client.__iter__]`. The compiler keeps `__init__` and `__call__` visible even without docstrings. Use `members` or `filters` on the class directive to control the selection.

For instance attributes, add a type annotation to a direct assignment in `__init__` or put a docstring on the next line. For example, `self.region: str = region` makes `acme.Client.region` searchable and linkable without publishing the assigned value. You can also document the field on its own with `::: acme.Client.region`.

Link to a documented symbol from any guide or docstring with `[connect][acme.Client.connect]` or `[acme.Client.connect][]`. The link follows the published page and anchor in the current version and language. Explicit Markdown definitions take precedence. If the destination is missing or ambiguous, the guide keeps the original markup and the docstring keeps the formatted label.

For packages referenced by API directives in this edition, a missing or ambiguous qualified link produces an `api-cross-reference` warning. Preview lists it on the affected page. Run `npx mark-static import ./docs --json` to see each target and occurrence count. Both `check` and `build --strict` fail on these warnings.

The CLI looks for packages with `__init__.py` beside a recognized `docs/` or `documentation/` tree and under `src/`. It also checks Python workspace projects with their own `pyproject.toml`, including `packages/*/src/`. A namespace directory under `src/` can omit its initializer. For example, `src/handlers/python/__init__.py` supplies `handlers.python`.

To include public submodules recursively, enable `show_submodules` on a package directive. The example below also lists the modules as links. Expansion is off by default.

```md
## ::: handlers.python

    options:
        show_submodules: true
        summary: { modules: true }
```

For ambiguous package locations, map the top-level import name to its directory relative to the Markdown root.

```js
export default {
	content: { dir: 'docs' },
	pythonPackages: { acme: '../src/acme' }
};
```

Use `--no-config` with `dev`, `check` or `build` to restrict lookups to modules in the Markdown tree. Review docstrings, signatures and default arguments before publishing. Standalone export copies referenced external Python files into `api-sources/` outside the public site. Review those source files before sharing the exported project.

For runtime-generated APIs or members inherited from external packages, supply matching rendered Markdown with `--generated-docs`. A reviewed snapshot takes precedence over source lookup for the same directive and settings. Changing that block invalidates the match. The importer leaves the original Markdown intact.

### Recover generated documentation

The importer can rebuild missing sections from published content. For example, when a generated CLI reference links to a missing option, the matching option name, flag and description can supply a section with a link back to its definition. A component-only API index can list sibling pages under shared title prefixes such as `Composition API`. An examples index using `<ExampleRepl />` can display short descriptions from `examples/src/*/description.txt`. This is a static catalogue. The interactive editor still needs its original runtime.

The importer also recognizes referenced `permalink` paths like `/rules/index.html`. For a collection template that loops over `rules.types`, it can group the published pages in `rules/` by their `rule_type` frontmatter. A missing `#further-reading` section can use a page's `further_reading` list of public HTTPS URLs.

If your Markdown includes placeholders like `<!-- AUTOGENERATED SETTINGS -->`, supply a generated Markdown tree from the same release. The files should have the same relative paths as the templates.

```bash
npx mark-static import ./docs/lib/content --generated-docs ./release/docs/content --json
npx mark-static import ./docs/lib/content --generated-docs ./release/docs/content --write
```

The importer checks package versions when both trees identify the same package. It looks for unique matching lines around each placeholder. A marker at the end of a file requires the entire preceding text to match. The importer skips ambiguous blocks, drafts and symlinks. Local edits elsewhere stay intact. Review `generatedRepairs` for the evidence and `config.generatedDocs` for the Markdown that will be published. These snapshots are checked, indexed for search and included in standalone exports. Rerun the report and update your config when the upstream content changes.

### Repair historical references

Links to versioned filenames such as `migrate-to-2.0.0` work without the Markdown extension. Import also recognizes literal `hashRedirects` maps in Markdown setup scripts when the new heading exists. It never executes the script.

If a release announcement's filename and heading agree on the product and version, the importer can look for the exact section in a local archive such as `v3/guide/migration.md`. When several versions link to the same guide on versioned subdomains, it can suggest that release's hosted URL. Conflicting release numbers for the same destination require manual review.

### Review external links

Suppose `api/model.html` and `api/query.html` are missing locally, and your published Markdown links to both pages under `https://example.org/manual/api/`. The importer suggests `'api/*': 'https://example.org/manual/api/'` in `externalLinks`. If only one page is missing and it matches a hosted page, the importer suggests an exact mapping.

For site-relative links such as `/tools/install` and `/tools/usage`, the importer can also use an HTTPS `homepage` at the domain root in `package.json`. It skips existing local directories and conflicting destinations.

When a reference moves from one API index to per-class pages, the importer can suggest an exact mapping for a missing section such as `api.html#model_Model-find`. It requires a matching link label and other published links using the same class and fragment convention under a suggested HTTPS directory. Check that the remote site still accepts the legacy fragment.

Exact suggestions can also cover dated posts, versioned documentation paths, scoped TypeDoc members and a missing changelog linked to GitHub releases from the repository README. For unfilled generated sections, the importer looks for a package homepage, its major version and multiple matching versioned paths on that site. These mappings repair individual links. To publish the generated text locally, supply the matching Markdown instead.

The report lists each candidate, its evidence and the number of affected links. The JSON field `externalLinkSuggestions` also includes an example source file. Check the destinations yourself. The importer stays offline by default, and `--write` alone leaves these suggestions out of the config.

```bash
npx mark-static import ./docs
npx mark-static import ./docs --accept-external-links --dry-run
npx mark-static import ./docs --accept-external-links --write
```

`--accept-external-links` includes all HTTPS suggestions and rechecks the remaining issues. Use `--guide` or `--accept-repair` to choose individual mappings. Wildcards also cover future missing links under the same prefix.

### Find hosted API references

Some projects generate TypeDoc pages only when publishing their site. For a missing link such as `../api/interfaces/Client.md#open-`, the importer can suggest an exact HTTPS destination for that member. It looks for TypeDoc dependencies, a TypeDoc config file or a matching package homepage. Links to at least two distinct local articles must agree on the published site, base path and URL style. Ambiguous destinations and files already present locally are skipped.

Review the suggested paths offline first. To check them online, replace `https://docs.example.org` with the HTTPS origin you trust. Include only the scheme and hostname, even for sites under a subdirectory.

```bash
npx mark-static import ./docs --guide
npx mark-static import ./docs --verify-api https://docs.example.org --json
npx mark-static import ./docs --verify-api https://docs.example.org --guide --write
```

`--verify-api` requests up to 32 distinct TypeDoc page paths on that origin without sending fragments or credentials. It follows same-origin changes to casing, trailing slashes and `.html`. It checks the symbol in the HTML title or first-level heading and looks for the exact, case-sensitive anchor. Pages that require JavaScript to render the symbol or anchor may remain unresolved.

Confirmed entries in `externalLinkSuggestions` have `verified: true` and use the final URL. Verification leaves unconfirmed API links in the diagnostics. Keep `--verify-api` when repeating a selection by ID. Other HTTPS suggestions still need manual review, and `--accept-external-links` includes those too. Saved mappings work offline during checks and builds.

## Search the documentation

Press **Ctrl+K** or **Cmd+K** to search the current version and language. Type an API name such as `requestTimeout`, `fastify.listen` or `FST_ERR_NOT_FOUND`. Exact titles and headings rank above mentions in prose and code examples. You can also find a heading like `requestTimeout` by typing `request timeout`.

Type keywords in any order. For example, `pipelines transactions` finds **Transactions and pipelines**. Search favors titles and headings containing all the words, then looks for the words together in a section. You can leave out connecting words or type just the start of a word.

You can also ask a question such as `How do I use code groups?`. In English editions, search skips common connecting words and recognizes common word endings. It gives more weight to distinctive terms in the current edition and favors passages where the words appear close together. Exact headings and API names still take priority.

When a longer query has no complete match, search can suggest a section containing most of its keywords. It also tries nearby spellings even while you're typing. For example, both `reqeustTimeout` and `reqeustTi` can find `requestTimeout`. The dialog labels approximate results **Closest matches** and keeps your original query.

Fuzzy search works on queries up to six words and 64 characters long. It allows one edit for terms of four to eight characters and two edits for longer terms. Adding, removing or replacing a character counts as one edit, as does swapping two adjacent characters.

Each page appears once with its best matching section and a short excerpt. Press **Enter** to open the first result, use the arrow keys to choose another result, or press **Esc** to close search.

Search runs locally in the browser. The first time you open it, the site loads a static JSON index for that edition. Deploy the entire build directory, including the `mark-static-search-*.json` files.

## Upgrade a standalone site

Use the same CLI version for the plan, preview and migration. With pnpm 12, `@latest` can select an older version during the default 24-hour waiting period for new releases. To use a release you have verified, replace `@latest` in all three commands with its exact version, such as `@0.7.0`.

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

For the homepage the compiler checks `content.md`, `index.md`, `README.md`, then Hugo's `_index.md`. It uses the same order for subfolder landing pages. Other Markdown files become separate pages.

With no landing file or custom homepage, a single article opens directly. For multiple articles, mark-static generates an overview with a **Start here** link and up to six other topics. An empty landing file or a framework component that produces no visible content also gets an overview. Existing Markdown, links, images and rendered heroes take priority. Preview and build use the same selection and leave the source files untouched.

The starting page favors getting started guides, quick starts and introductions. An explicitly ordered first entry keeps its place. Set `homepage: { startPage: 'guides/setup.md' }` in `markstatic.config.js` to choose a published file by its path relative to the content folder. This sets the Documentation link and the suggested start without changing the sidebar or replacing an authored homepage. With no landing file, `homepage: { useFirstPage: true }` opens the selected article directly. Each version and language chooses from its own pages. The explicit path applies to the default edition.

Set `staticMdx: true` in the site config to include `.mdx` files as Markdown. Folder landings prefer the `.md` names above, followed by their `.mdx` equivalents. The renderer never imports components or evaluates JavaScript expressions. Use a trusted Markdown plugin to turn project-specific JSX into static content. Give sibling pages distinct slugs if they share a filename stem.

Markdown and static MDX can keep component bookmarks such as `<Reference id="size">Size</Reference>`. A unique, quoted ID becomes a plain span around the label. Dynamic props, duplicate IDs and code examples cannot supply a new bookmark. See [static component anchors](static/content/1.Info/1.About-Project/Content-Structure/content.md#static-mdx-pages).

When a generated overview replaces an imported homepage, a single published article with `slug: /` in the default edition can supply its fragments. For example, `../#limits` from `api/options.md` can open `/content/intro#limits` when `intro.md` declares that slug and contains the heading. A link to `/` still opens the overview.

Use ordinary relative Markdown links and keep images next to your pages:

```md
[Options](../reference.md#options)

![Diagram](./diagram.png)
```

The compiler resolves links to published routes, including custom slugs, ordering prefixes, queries and deployment paths. It recognizes Markdown headings, HTML IDs on anchors, headings, spans, divs and horizontal rules, and legacy `<a name="...">` targets. Exact fragments win.

Headings also accept unambiguous alternate spellings. For example, `vi.useFakeTimers` accepts `#vi-usefaketimers` and `--silent` accepts `#silent`. On a page with a single H1 of `Vi`, `vi.fn` also accepts `#fn`. These bookmarks work without JavaScript. Article links, search and navigation use the canonical IDs. Existing anchors and explicit `fragmentAliases` take priority over generated aliases.

Links such as `/docs/req_config`, `/docs/req_config/` and `/docs/req_config.html` can target `req_config.md`. If `guide/README.md` is the folder landing, `guide/`, `guide/index/` and `guide/index.html` all reach it. If only `guide.md` exists, those links can reach that page instead. The compiler checks fragments against the destination and rewrites links to its published slug.

When a link names a missing landing file, mark-static checks the published landing page in that same directory. For example, `guide/index.md?mode=ci#setup` can reach `guide/README.md` with the query intact and the heading checked. This also works at the documentation root. Existing files and explicit mappings take priority. A folder with only child pages still needs a landing page.

An unclaimed `/docs/` link can reach the Markdown homepage. Existing files, explicit redirects and published routes take priority over inferred matches. These rules rewrite article links. To serve old URLs directly to visitors, configure `redirects`.

If a link spells a filename differently, `[Scripts](./scripts.md#setup)` can reach `Scripts.md` in the same directory. The compiler compares the full path, including directories and the extension, using the names in the Markdown tree. Exact spellings win. A case correction requires one published match. It keeps the query, checks the heading and uses the published slug without editing the Markdown. Static MDX files participate when enabled. If two files differ only in case, use the exact spelling.

The same rule applies to local images and common downloads such as PDFs. For example, `![Logo](images/logo.png)` and `![Logo](Images/Logo.PNG)` can use one file named `Images/Logo.PNG`. The output uses the actual filename and keeps the route's casing for shared directories. Case recovery stays inside the Markdown tree and skips symlinks.

When a bare link such as `[State]($state#updates)` has no local target or configured mapping, mark-static looks for a unique page in the same version and language. It recognizes filenames with or without numeric prefixes, folder landing names and slugs. For example, `$state` can reach `02-runes/01-$state.md`. The compiler keeps query strings and checks the destination heading. Use an explicit path such as `./setup` to limit the link to its own directory, or `../guide/setup.md` to disambiguate repeated names.

If an empty HTML anchor repeats the ID of an adjacent heading, the heading keeps the ID. When separate sections share an ID, the first destination keeps it. Later headings get unique suffixes without taking IDs already used elsewhere on the page. Links, search and the table of contents use the final IDs.

For API docs, a named reference such as `[Request]: #librequest` can still reach `lib.Request< Body>` after its parameters change. The compiler checks the reference name and fragment against the current headings. It also recovers joined table rows when each row has the full column count and starts with an HTML anchor.

Import, `check` and `build` validate the URLs that will appear in article links and images after rendering and rewriting. This syntax check runs offline. It cannot tell whether a remote page exists. Live preview marks invalid URLs in place. Fix the destination in the source or wrap a placeholder such as `https://example.org:PORT` in inline code to keep it literal.

Escaped backticks around a bare URL stay outside the link, including in tables. Markdown links and images also preserve bracketed IPv6 hosts such as `http://[::1]:8080/`. If a custom HTML `id` or anchor `name` contains an invalid percent escape, choose a stable ID such as `progress-percent` and update its links. The static renderer decodes every anchor, including ones with no incoming links.

Repository paths such as `/docs/reference.md` work alongside relative links. Set `site.repositoryUrl` to a GitHub repository such as `https://github.com/acme/project` to link to Markdown, JavaScript and TypeScript sources outside the Markdown directory. The compiler points `../README.md` and `../examples/start.js` at the default branch without reading those files. For a nested Markdown directory, set `site.repositoryPath` to its path in the repository, such as `packages/client/docs`. It defaults to the directory name.

For links to `.js` and `.mjs` examples inside the Markdown directory, the compiler checks that the file exists and links to the source on GitHub. The static site excludes the scripts.

For paths such as `../examples/` or `../examples/hello.py#L5`, automatic recovery checks that the directory or example exists inside the checkout before linking to it on GitHub. The same check applies to root-relative project documents such as `/CHANGELOG.md` when the local page is missing. It preserves the query and fragment in an exact `linkRepairs` entry. A link alone never publishes the source file or directory contents. Copied manuals can also keep page URLs such as `/guide/index.html` when `site.repositoryPath` is `packages/guide` and there is no local `guide/` folder.

Use `repositoryLinks` for links to example folders or files outside the Markdown tree. Keys are exact paths from the Markdown root with no leading or trailing slash. Values are paths from the GitHub repository root. End a value with `/` to open a directory. For example, the following settings map `/example` and `/example/demo.html` to GitHub.

```js
export default {
	site: { repositoryUrl: 'https://github.com/acme/project' },
	repositoryLinks: { example: 'example/', 'example/demo.html': 'example/demo.html' }
};
```

Published pages and local assets take priority. Each mapping applies only to the specified link path. It does not cover child paths, Markdown files or image sources. The compiler checks the path syntax and leaves remote availability to GitHub.

If an article moved off-site, use `externalLinks: { 'CHANGELOG.md': 'https://github.com/acme/project/releases' }`. Keys are missing link destinations relative to the Markdown root, including any query and fragment. The compiler checks that the replacement is an HTTPS URL. It never fetches the remote page. An exact path and fragment can also map a missing section of a local page. Local anchors and `fragmentAliases` win. Wildcards only apply to missing pages. Drafts, image sources and local files keep their normal handling.

For an entire companion site, use `externalLinks: { 'toolkit/*': 'https://redux.js.org/toolkit/' }`. This covers `/toolkit` and its descendants. The destination must end in `/` and have no query or fragment. Exact mappings win, followed by the longest matching prefix. Links keep their query, fragment and trailing slash. Check remote destinations separately.

Use `fragmentAliases` to repair links to a moved section or a missing Markdown file. The key is the original destination, relative to the Markdown root, wherever the link appears. A replacement like `#new-id` stays on the original target page. Existing destinations take priority. The build checks that each replacement used points to a published anchor.

```js
export default {
	fragmentAliases: {
		'Reference/TypeScript.md#ContextConfigGeneric': 'Reference/Routes.md#routes-config',
		'api.md#old-name': '#new-name',
		'response.md': 'streams.md#response'
	}
};
```

The [Fastify example](https://github.com/havlli/mark-static/blob/main/examples/fastify/markstatic.config.mjs) combines this mapping with the repository URL. From a mark-static checkout, run `node scripts/create-site.mjs build ../fastify/docs --config examples/fastify/markstatic.config.mjs --out-dir fastify-site`.

Missing local pages, assets and fragments on other pages stop the build. The preview reports them while you edit. For a missing same-page fragment such as `#old-section`, or a repository source link with no GitHub URL configured, the build prints a warning and keeps the label as text. Use `npx mark-static build ./docs --strict` or set `strict: true` at the top level of the config to fail on all warnings, including missing titles, duplicate sibling headings and missing alt text. `npx mark-static check` always runs the strict checks.

A frontmatter title takes priority over a Markdown or HTML H1. An article can also open with a single H2, optionally after a quoted attribution. If pages repeat the homepage's HTML H1 as a banner, navigation and search keep their individual file or folder names. Headings such as `### Example` can appear under different sections. Repeating one at the same level under the same parent still triggers a warning. The duplicate check distinguishes qualified API names such as `request.url` and `request.URL`.

An empty Markdown body with `pageType: home` (Rspress) or `layout: home` (VitePress) can supply its content through `hero` and `features` in YAML. The compiler renders the headline, image, tagline, labeled actions and feature descriptions as a searchable article. A written body takes precedence. Root-relative Rspress actions start at the landing page's directory, so an English homepage can link to its own guides.

For an untitled page, set `fallbackTitles` using its exact file path relative to the Markdown root. The [node-redis example](https://github.com/havlli/mark-static/blob/main/examples/node-redis/markstatic.config.mjs) uses `fallbackTitles: { 'todo.md': 'TODO list' }`. This supplies the browser title, navigation label, breadcrumb and search result without changing the article. If the source later supplies a title, it takes priority.

Use `fallbackImageAlts` to supply missing image descriptions. The outer key is the source page and the inner key is the image URL as written in that page. This allows different translations for the same image. An existing nonblank description takes priority.

```js
export default {
	fallbackImageAlts: {
		'index.md': { './team.svg': 'Our team' },
		'es/index.md': { '../team.svg': 'Nuestro equipo' }
	}
};
```

Only referenced assets from the content tree are copied. Source Markdown, hidden files, symlinks and draft-only assets stay out of the site. Frontmatter is optional. Use `draft: true` to omit a page from the site and search index.

If an image URL still starts with an old site prefix, mark-static can recover it automatically. For example, `![Screen](/product/images/guide/screen.webp?v=2#light)` can use `docs/images/guide/screen.webp`. The output keeps the query and fragment and uses the current deployment base path. Run `npx mark-static import ./docs --json` to inspect the source page, original URL and local file in `imageRepairs`.

This works for missing root-relative Markdown images and HTML `<img>` tags. The compiler removes whole leading directories and requires one matching path under the Markdown root with at least one directory before the filename. Exact matches, configured image roots and reviewed repairs keep priority. If multiple paths match, use `import --guide` to choose one. The compiler rechecks each build without editing your Markdown or saving a prefix rule.

If a copied landing file still references `../../img/logo.png` and that path is missing or leaves the Markdown tree, mark-static also checks `img/logo.png` beside the landing file. It keeps the full path after the leading `../` segments, skips symlinks and hidden paths, and never reads above the Markdown root for this recovery. The same rule applies to Markdown images and HTML `<img>` tags.

If images live in a separate website directory, set `imageRoot: '../website/static'` relative to the Markdown folder. A reference like `![Screen](/images/screen.png)` then looks in `website/static/images/` after checking the Markdown and site assets. This fallback copies referenced root-relative PNG, JPEG, GIF, WebP and AVIF images. A directory inside the Markdown tree, such as `.vuepress/public`, can also supply SVGs. Only choose a trusted directory because SVGs are published as supplied. Relative image paths still resolve beside the article.

### Code groups, tabs and admonitions

Wrap related code fences in `::: code-group`. The label in square brackets becomes the tab name.

````md
::: code-group

```sh [npm]
npm install --save-dev mark-static
```

```sh [pnpm]
pnpm add -D mark-static
```

:::
````

For longer alternatives, put Markdown under `== Label` inside `::: tabs`. Give a heading a stable fragment with `{#id}`. For example, a link to `#publish` opens the second tab here.

```md
::: tabs
== Preview
Run `npx mark-static dev`.

== Production

## Deploy the site {#publish}

::: tip Before deploying
Run `npx mark-static check` and `npx mark-static build`.
:::
:::
```

Use `note`, `info`, `tip`, `important`, `warning`, `caution` or `danger` for admonitions. GitHub alerts, Docusaurus `:::tip[Title]`, static `<Tabs>` and `<TabItem>` blocks, VuePress `<code-group>` blocks and Docusaurus heading IDs like `{/* #publish */}` are supported without a plugin. Use a separate line for each opening and closing tag. Markdown never executes JSX.

Translated headings can use paired percent markers such as `## 安装 %{#install}%`. Readers can follow `#install` in either language. The markers stay out of the title, table of contents and search text.

Python-Markdown headings can use `## Setup { #setup }` or `## Setup {: #setup .guide title="Setup guide" }`. Both keep `#setup` as the destination and show **Setup** in navigation and search. Attach an ID to a bold option name with `**prefix**{#prefix}`.

Search and link checks cover every tab. Readers can use arrow keys, Home and End. Without JavaScript, all panels remain visible. See the [Markdown extensions guide](static/content/1.Info/1.About-Project/Markdown-Extensions/content.md) for examples.

### MyST and Sphinx Markdown

Give a section a stable label, then link to it from another page. Put each label on its own line.

<!-- prettier-ignore -->
````md
(guide/install)=
## Installation

```{note}
Read {doc}`the introduction <intro>` before following [these steps](guide/install).
```
````

Use `` {ref}`guide/install` `` for the section title. Document names in `{doc}` start beside the source page or at the current edition's root with a leading slash. A homepage `{toctree}` orders chapters, including hidden trees. An existing summary or configured menu takes priority.

Leave the brackets empty to use a page title, heading or table caption as the link text. For example, `[](intro.md)` follows the page title and `[](guide/install)` displays **Installation**. A `{list-table}` can link to the same targets.

<!-- prettier-ignore -->
````md
```{list-table} First steps
:name: guide:steps
:header-rows: 1

* - Task
  - Guide
* - Set up the project
  - [](guide/install)
```

See [](guide:steps).
````

The [MyST guide](static/content/1.Info/1.About-Project/Markdown-Extensions/content.md#myst-and-sphinx-markdown) covers callouts, local tables of contents, file includes and portable exports. Run `npx mark-static import ./docs --json` to check unsupported directives, roles and missing destinations. The compiler never loads Sphinx's Python configuration or executes commands.

### Template directives and file includes

The renderer understands paired Hugo notices, tabs, steps, glossary entries and literal `ref` and `relref` destinations. PyMdown slash blocks such as `/// note`, `/// details` and consecutive `/// tab | Label` blocks work too. These forms render as static Markdown without running a template engine.

Put each include on its own line. Hugo, Typer and PyMdown paths start at the Markdown root. mdBook paths start beside the file containing the directive.

<!-- prettier-ignore -->
```md
{{% include "/_common/setup.md" %}}

{* docs_src/tutorial.py hl[1,3:5] *}

{{#include examples/client.ts:2:8}}
```

Included Markdown participates in heading IDs, search and link checks. Its links resolve from the article that displays it. Source files render as escaped code. Use `:name` to select an mdBook `ANCHOR: name` region. `rustdoc_include` and `playground` display Rust examples without compiling or executing them. Keep literal examples in Markdown fences.

PyMdown snippets work with local files. Put `--8<-- "partials/intro.md"` on its own line to include Markdown, or put `--8<-- "examples/demo.cpp:2:8"` inside a code fence to display lines 2 through 8. Use `:name` for a section between `--8<-- [start:name]` and `--8<-- [end:name]`. Put unquoted paths between two standalone `--8<--` lines to include a list of files. A leading semicolon escapes a directive or skips a list entry. The compiler never fetches remote snippets.

In MkDocs content, indent the body under `!!! note`, `??? example`, `???+ example` or `=== "Tab label"` by four spaces. Nested fences keep their language and indentation. Local SVG snippets outside fences use the image pipeline. A path starting with the exact `site.repositoryPath` can resolve to a diagram inside a nested manual. See [PyMdown snippets](static/content/1.Info/1.About-Project/Markdown-Extensions/content.md#pymdown-snippets) for examples.

For `--8<-- "python/guide/start.py:connect"`, automatic detection looks for language folders in conventional locations such as `src/python` within the documentation tree and `snippets/python` or `examples/python` in the checkout. For a guide in `docs/source/guide`, the CLI can infer `includeRoots: { python: '../src/python' }` from `docs/source/src/python`. To inspect a copied guide, run

```bash
npx mark-static import ./docs --repository ../upstream --repository-path docs/source/guide --json
```

The CLI checks published articles and requires one directory that satisfies every request for the prefix. Each named section needs a single matching start and end marker with content between them. Local examples take priority over a checkout. When several directories match, the CLI lists the choices and leaves the examples unresolved. Check `config.includeRoots` and `contentIssues` before using `--write`.

For a full checkout, the CLI can detect a sibling `docs_src` in a MkDocs or GitHub project and `listings` or `examples` for mdBook. Review `includeRoots` in the import report before publishing. Use `--no-config` with `dev`, `check` or `build` to restrict includes to the Markdown tree. In an existing config, map each supported prefix to a trusted directory relative to that tree.

```js
export default {
	includeRoots: { docs_src: '../docs_src', '../listings': '../listings' }
};
```

Only recognized code and text files can come from mapped directories. Keep secrets out of those directories. The compiler rejects hidden paths, symlinks, binary files, cycles and excluded drafts. Limits are 1 MiB per file, 4 MiB per page, 256 includes and 12 nested levels. Missing files produce a visible placeholder and a warning that fails `check` and strict builds. A missing absolute Hugo reference keeps its label, and a stale section reference links to the page, both with warnings.

Standalone exports copy complete referenced source files, even for line ranges. External examples go under `includes/` in the exported project. Including code alone does not publish a downloadable source file.

### Include project documents

For a MkDocs or Zensical project, put `--8<-- "README.md"` in `docs/index.md` or `--8<-- "CHANGELOG.md"` in `docs/changelog.md`. A separate file inside the Markdown folder takes priority. A page that would otherwise include itself can load the matching project file, including on case-insensitive filesystems. Put `--8<-- "LICENSE"` inside a text fence to keep the original line breaks.

Run `npx mark-static import docs --json` to see which files the published pages use. For an existing config, set the directory relative to the Markdown folder and list exact filenames.

```js
export default {
	repositoryIncludes: {
		dir: '..',
		files: ['README.md', 'CHANGELOG.md', 'LICENSE']
	}
};
```

Supported names are README, CHANGELOG, CHANGES, HISTORY, CONTRIBUTING, CODE_OF_CONDUCT, SECURITY, LICENSE, LICENCE, COPYING and NOTICE with a `.md` or `.markdown` extension. The last four also work as plain text with no extension or with `.txt`. The compiler applies the same draft, size and cycle checks as for local snippets. Use the filename directly, without `../`.

When an included document references a missing relative image, the compiler checks beside the project file and under `assets/`, `images/`, `img/` or `media/`. Local images win. Referenced raster images are copied into the site. If `imageRoot` supplies a different image of the same name, the project image gets a separate URL under `content/repository-images/`.

Eligible SVGs are embedded as image data URLs, up to 1 MiB each and 4 MiB per article. Sites with a Content Security Policy need to allow `data:` in `img-src` to display those images. Standalone exports keep the referenced project documents and their images under `includes/repository/`, outside the public directory.

### Keep old URLs working

Use `redirects` in your config for links from other sites and saved bookmarks. Each old path needs a default destination. You can send individual fragments to other pages or sections.

```js
export default {
	redirects: {
		'/old-guide': 'guide/index.md',
		'/old-guide#setup': 'install.md#quick-start',
		'/reference.html': '/content/api'
	}
};
```

Keys are site paths without the deployment base. Values are Markdown paths from the content root or published routes starting with `/`. The compiler checks every target, including fragments, and rejects redirects that overwrite live routes or static files. Targets must resolve directly to published local pages.

The build writes `old-guide.html` and `old-guide/index.html` for `/old-guide`. A key ending in `.html` writes that file only. Article links go straight to the destination. For external visitors the static page preserves the query string and passes through an unmatched fragment when the default target has no fragment. Without JavaScript, the page forwards to its default destination.

The [Rollup example](examples/rollup/markstatic.config.mjs) reads the checkout's legacy slug map, replaces two VitePress redirect stubs and links to the hosted REPL. Keep `docs/guide/en/slugs-and-pages-by-legacy-slugs.json` and `docs/public` in the Rollup checkout. From a mark-static checkout, run

```bash
ROLLUP_DOCS=../rollup/docs node scripts/create-site.mjs build --config examples/rollup/markstatic.config.mjs --strict --out-dir rollup-site
```

### Build Husky, node-fetch and Ajv from source

From a mark-static checkout with the upstream repositories next to it, run

```bash
node scripts/create-site.mjs build ../husky/docs --config examples/husky/markstatic.config.mjs --strict --out-dir husky-site
node scripts/create-site.mjs build ../node-fetch/docs --config examples/node-fetch/markstatic.config.mjs --strict --out-dir node-fetch-site
node scripts/create-site.mjs build ../ajv/docs --config examples/ajv/markstatic.config.mjs --strict --out-dir ajv-site
```

Husky gets localized homepage titles and sponsor descriptions. The node-fetch upgrade guides link to GitHub Releases.

Keep `docs/.vuepress/public/img` in the Ajv checkout and the [Ajv plugin](https://github.com/havlli/mark-static/tree/main/examples/ajv) beside the example config. The plugin turns VuePress badges into readable text below headings, exposes homepage links and supplies a static news list. Update that list when importing new posts.

### Build Vitest, Mongoose and Redux from source

Run these commands from a mark-static checkout with the upstream repositories next to it. Keep each example's `plugins/` directory beside its configuration.

```bash
node scripts/create-site.mjs build --config examples/vitest/markstatic.config.mjs --strict --out-dir vitest-site
node scripts/create-site.mjs build ../mongoose/docs --config examples/mongoose/markstatic.config.mjs --strict --out-dir mongoose-site
node scripts/create-site.mjs build --config examples/redux/markstatic.config.mjs --strict --out-dir redux-site
```

- [Vitest](https://github.com/havlli/mark-static/tree/main/examples/vitest) uses `docs/public`, the generated CLI options, four Markdown partials and terminal output from the checkout. The plugin expands the partials in context, skips the contributor instructions and renders static alternatives for VitePress widgets. Set `VITEST_DOCS` to point to a different Vitest `docs` directory.
- [Mongoose](https://github.com/havlli/mark-static/tree/main/examples/mongoose) replaces the JavaScript redirect with an API index and translates legacy method anchors. By default, API links open the public Mongoose reference. To include a matching generated API in navigation and search, place its Markdown files under `docs/api/` before building. Local pages take priority.
- [Redux](https://github.com/havlli/mark-static/tree/main/examples/redux) includes static MDX pages, shared notes, production errors from `errors.json` and illustrations from `website/static`. Live examples link to StackBlitz and GitHub. Companion references open the hosted Redux Toolkit, React Redux and Reselect docs. Set `REDUX_DOCS` to point to another Redux `docs` directory with the same repository layout.

Use the same config and environment for `check` and `eject`. The Vitest and Redux examples read supporting files when loading the config. Restart the preview after changing those files. Exports keep a snapshot of the supporting data and referenced images, so they build without the original checkout.

### Build Zustand, Luxon, Express and Pinia from source

From a mark-static checkout, run the commands for the repositories you have next to it. Keep each example's `plugins/` directory alongside its config.

```bash
node scripts/create-site.mjs build ../zustand-website/docs --no-config --name Zustand --strict --out-dir zustand-site
node scripts/create-site.mjs build ../luxon/docs --config examples/luxon/markstatic.config.mjs --strict --out-dir luxon-site
node scripts/create-site.mjs build ../expressjs.com/src/content/pages/en --config examples/express/markstatic.config.mjs --strict --out-dir express-site
node scripts/create-site.mjs build ../pinia/packages/docs --config examples/pinia/markstatic.config.mjs --strict --out-dir pinia-site
```

- Zustand uses the Rspress homepage directly. Both `docs` and `docs/en` work as the source directory.
- [Luxon](examples/luxon) opens the Docsify home page first. The generated API reference and the old `DateTime.local` link open the published Luxon API.
- [Express](examples/express) imports the shared English MDX articles and their images from `public`. It renders commands, notices, resource cards and middleware metadata as static content. Versioned guides, API pages and SVG logos open on expressjs.com.
- [Pinia](examples/pinia) builds separate English and Chinese navigation and search. It uses `packages/docs/public` for the logo, links to lessons and the generated English testing reference, and separates overloads in the translated API. The interactive sponsor component is omitted.

To include the Express 4.x and 5.x guides, 3.x through 5.x API references and logos locally, use a trusted checkout and a new destination directory. The preparation step copies the MDX and selected images without running Astro. It refuses to overwrite an existing directory.

```bash
node examples/express/prepare.mjs ../expressjs.com ./express-content
node scripts/create-site.mjs build ./express-content --config examples/express/local.config.mjs --strict --out-dir express-local
```

In this build, links from shared articles use Express 5.x by default. Versioned guides and references keep readers in the same version. The linked blog post stays on expressjs.com. Use the same content directory and config with `check` or `eject --from`.

### Build npm CLI documentation

If you have npm's generated Markdown, use it directly.

```bash
node scripts/create-site.mjs build ../cli/docs/content --config examples/npm-cli/markstatic.config.mjs --strict --out-dir npm-site
```

To build the original templates in `docs/lib/content`, set `NPM_CLI_ROOT` to the checkout. The [npm CLI example](https://github.com/havlli/mark-static/tree/main/examples/npm-cli) fills the usage, configuration, shorthand and version placeholders from that checkout’s generated docs. If you have only the templates, supply a matching published npm package as follows.

```bash
version=$(node -p "require('../cli/package.json').version")
dist=$(mktemp -d)
npm pack --ignore-scripts --pack-destination "$dist" "npm@$version"
tar -xzf "$dist/npm-$version.tgz" -C "$dist" package/package.json package/docs/content
NPM_CLI_ROOT=../cli NPM_CLI_PACKAGE="$dist/package" node scripts/create-site.mjs build --config examples/npm-cli/markstatic.config.mjs --strict --out-dir npm-site
```

The example checks the version and matches the lines around each placeholder, preserving local edits elsewhere. It reads Markdown and package metadata without running npm’s build scripts. Use the same environment variables for `check` and `eject`. The exported site includes the generated sections and builds independently.

### Build Axios, yargs and Undici from source

With the repositories next to your mark-static checkout, run

```bash
node scripts/create-site.mjs build ../axios-docs/posts/en --no-config --strict --out-dir axios-site
node scripts/create-site.mjs build ../yargs/docs --config examples/yargs/markstatic.config.mjs --strict --out-dir yargs-site
node scripts/create-site.mjs build ../undici/docs/docs --config examples/undici/markstatic.config.mjs --strict --out-dir undici-site
```

Axios uses extensionless links. The [yargs config](https://github.com/havlli/mark-static/blob/main/examples/yargs/markstatic.config.mjs) links to the example directory and HTML source on GitHub. The [Undici config](https://github.com/havlli/mark-static/blob/main/examples/undici/markstatic.config.mjs) links to two repository directories and maps outdated API fragments to their current sections.

### Build Got and Prettier from source

From a mark-static checkout with the upstream repositories next to it, run

```bash
node scripts/create-site.mjs build ../got/documentation --config examples/got/markstatic.config.mjs --strict --out-dir got-site
node scripts/create-site.mjs build ../prettier/docs --config examples/prettier/markstatic.config.mjs --strict --out-dir prettier-site
```

The [Got config](https://github.com/havlli/mark-static/blob/main/examples/got/markstatic.config.mjs) supplies missing titles, maps moved API sections and links to JavaScript examples. The [Prettier example](https://github.com/havlli/mark-static/tree/main/examples/prettier) needs the checkout's `website/static/images/` directory and the example's `plugins/` folder. The renderer handles the Docusaurus tabs and notices directly. Update the plugin's `version` option when importing a different Prettier release. It replaces `%PRETTIER_VERSION%` with the stable version used in the install examples.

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

- Markdown and referenced assets go into `static/content/`, including images from `imageRoot`. The export retains local JavaScript examples for link checks and includes drafts and their assets. Review the source before sharing it. The default production build excludes drafts and their assets as well as the example scripts.
- Resolved settings become a local `markstatic.config.js`. CSS, Svelte overrides and their supporting files move from `theme/` into `src/lib/theme/`. Migrated sites also retain their static assets and `src/custom-theme.css`.
- The exporter skips unreferenced assets, hidden files and symlinks in the Markdown folder. It leaves existing deployment files in the original project. Add `--deploy github-pages`, `--deploy netlify` or `--deploy vercel` for fresh provider files. The default is `static`.

Use `--from` to select another Markdown folder, or the equivalent `export` command with `--out-dir`. Both accept `--config`, `--no-config`, `--name`, `--theme`, `--background` and `--base`.

```bash
npx mark-static export ./handbook --out-dir ../handbook-app --deploy netlify
```

## Scaffold a standalone SvelteKit project

Choose this workflow when you want to maintain the SvelteKit app yourself. The scaffold uses pnpm 10. Previously generated apps keep their own source and dependencies until you migrate them.

If you use pnpm 12 to run the generator, its default `minimumReleaseAge` of 24 hours can make `pnpm dlx mark-static@latest` select an older release. Check the registry tag with `pnpm view mark-static@latest version`. For a specific release you trust, use an exact version such as `pnpm dlx mark-static@0.7.0 init`. This leaves the age policy in place for other packages.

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
- background: `none` (default), `aurora`, or `grid`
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

Numeric prefixes control sorting and are removed from URLs. The generator normalizes spaces, dots, mixed case and punctuation into URL-safe slugs.

A folder reserves a slug only if it contains a published page, even several levels down. For example, `release.md` can set `slug: release` and link to `./release/screenshot.png` when `release/` only holds assets. Without a slug override, existing links such as `release/index.md` still reach `release.md` after you remove the last child page.

When `guide.md` sits beside a `guide/` folder with published pages, it becomes the landing page at `/content/guide` and keeps its own relative links and assets. If the folder already has a published landing page, that page keeps `/content/guide` and the file gets `/content/guide-overview` (then `-overview-2`, and so on if taken). Link to `guide.md` for the file and `guide/` for the folder. Automatic pairing requires matching names ignoring case and no explicit slug overrides. If an explicit slug conflicts with another page or section, the error names the Markdown file to edit.

If sibling filenames differ only by dollar signs after removing numeric prefixes, mark-static spells out each `$` when needed to distinguish their URLs. For example, `slots.md` and `$$slots.md` get `/content/slots` and `/content/dollar-dollar-slots`. Explicit slugs and existing sibling URLs take priority. Other collisions still produce an error.

### Keeping an existing chapter order

Run `npx mark-static dev ./docs` in the original project to preview its menu. With automatic detection enabled, editing the menu updates the sidebar, breadcrumbs, search order and **Previous** and **Next** links. Page URLs and article titles stay the same.

- For **MkDocs**, mark-static reads `nav` in `mkdocs.yml` or `mkdocs.yaml`.
- For **Zensical**, it reads `project.nav` in `zensical.toml`. Both formats support nested groups, `docs_dir` and section landing pages with `navigation.indexes`.
- For **Docusaurus**, it reads a matching list in `sidebars.json`, including document IDs, labels, subcategories and category links to documents. Use `import --static-mdx` to include MDX chapters.

For a copied guide, point mark-static at the [matching checkout](#recover-files-from-a-local-checkout). Only published chapters in the selected folder can enter the menu.

```bash
npx mark-static import ./guide --repository ../upstream --repository-path docs/source/guide --json
```

Inspect `config.navigation` for the menu source and ordered items. Each item can have a relative `file`, a display `title` and nested `children`. Both `import --write` and standalone export save a snapshot so the menu works without the upstream configuration. To refresh it, repeat the read-only import and replace `navigation` in your existing config. Other settings such as code includes may still need the checkout.

A matching `SUMMARY.md` takes priority. Otherwise, automatic detection uses the nearest matching menu. Explicit `order` values still apply within a group. An unlisted homepage stays first and other unlisted pages remain available after the chapters. Run `check` to catch missing or duplicate chapters. If several menus match, mark-static warns and keeps folder order.

Detection reads static data only. It skips external menu links, generated categories and JavaScript or TypeScript configuration. It never runs framework plugins. An existing `markstatic.config.js` or `--no-config` disables automatic menu discovery.

For Docusaurus pages, mark-static reads numeric `sidebar_position` values, including decimals. Positioned pages and numbered filenames come before unnumbered siblings in that folder. A folder landing page can position the whole folder. Use `sidebar_label` for a shorter name in the sidebar, breadcrumbs and article links. The original article title stays in the browser tab and search results.

For a book, keep `SUMMARY.md` at the root of the Markdown folder. Each language and version can have its own summary.

```md
# Summary

[Welcome](README.md)

- [Install](setup.md)
  - [Check the installation](guides/check.md)
- [Deploy](deploy.md)
```

The sidebar, breadcrumbs, search order and **Previous** and **Next** links follow the chapter list. Use relative Markdown file paths. Standalone chapter links, nested lists and part headings work across directories. A chapter keeps its original URL, asset paths and translation key. A summary label takes precedence over `sidebar_label`. The list sets the order for its chapters ahead of filenames and `sidebar_position`. Explicit `order` values still apply within a group.

An unlisted homepage stays first. Other unlisted articles follow the chapters. The summary remains available at its original URL and at the end of the sidebar, outside the reading sequence. The first occurrence of a repeated chapter wins and `check` reports a warning. Missing links use the regular link checks. A summary with no matching chapters leaves the folder navigation unchanged.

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
- `sidebar_position`: numeric position when `order` is absent.
- `sidebar_label`: optional short navigation label.
- `slug`: URL segment override.
- `translationKey` matches equivalent pages across languages and versions.
- `tags`: search metadata.
- `draft`: exclude from generated pages unless `INCLUDE_DRAFTS=true`.

Quote titles and descriptions that contain YAML punctuation, for example `title: "API: Quick start"`. When importing existing docs, mark-static can also read unquoted, single-line labels such as `title: {#if ...}`, `title: bind:` and `description: API: Quick start`. It retries only top-level `title` and `description` values in memory. The source files stay unchanged. Invalid fields and duplicate YAML keys still produce an error with the file path.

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
		background: 'none'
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
- Use `mapUnfenced(source, transform)` from the hook context to replace directives in prose. The synchronous callback receives the text between top-level backtick or tilde fences. The helper keeps fenced examples intact, including unfinished fences. Inline code and indented examples remain part of the text passed to the callback.
- `validatePage` receives a copy of the page metadata, including the route, headings, tags and frontmatter. Return nothing for success or a message or array of messages to stop generation. Validation runs only for pages included in the output.

Plugins run during preview, checks, generation, builds and export with the same permissions as the CLI. Use `--no-config` for unfamiliar projects. Restart the preview after editing plugins or config. Keep secrets out of options. The client bundle excludes plugin modules and options, but transformed content is public and the exported project includes the config.

For portable local plugins, keep helpers under `plugins/` and use relative imports or Node built-ins. Export copies JavaScript and JSON files in that folder, skipping hidden files, symlinks and `node_modules`. For installed plugins, export uses pnpm to lock the exact installed versions from the registry. Use published packages with a Node-resolvable main entry and their own dependencies.

## Theme Overrides

Generated sites use the [demo's reading layout](https://havlli.github.io/mark-static/content/info/about-project/overview) with your own site name and navigation. The stylesheet includes the Geist font, so readers don't need a connection to a font service. The default theme uses a plain background, orange accents and dark code blocks in both light and dark modes.

The sidebar highlights the current page. If the top level contains only two or three folders without landing pages, readers can switch sections with the arrow keys. Other structures show a single chapter list. The outline follows the current heading and folds into a menu on smaller screens.

- Use **Copy code** on a code block to copy the example with its indentation. Each tab has its own button. If clipboard access is blocked, the button selects the code for manual copying.
- Hover over a heading or use Tab to reveal its link. Touch users see it beside the heading. Activating the link opens the section and copies its full URL, including any deployment path and the heading's canonical ID.
- Use **Previous** and **Next** below an article to follow sidebar order within the current language and version. Authored homepages participate. Generated overviews and drafts stay out of the sequence.

Heading links and article navigation work without JavaScript. Automatic copying needs JavaScript and clipboard access, normally available on HTTPS and localhost.

For managed sites, put CSS in `theme/custom.css`. Standalone sites define tokens in `src/theme.css` and override them in `src/custom-theme.css`. A migrated project loads both custom files, with `theme/custom.css` last.

Set these CSS variables on `body`. Use `.dark body` for dark mode.

- `--ms-font`, `--ms-font-heading` and `--ms-font-mono` control body text, headings and code.
- `--ms-page-bg`, `--ms-text`, `--ms-text-muted`, `--ms-surface` and `--ms-border` set the reading colors.
- `--ms-header-bg` and `--ms-sidebar-bg` set navigation backgrounds.
- `--ms-accent` sets the default color for links, selected items and the focus ring. Override them separately with `--ms-link`, `--ms-link-visited`, `--ms-active-text` and `--ms-focus-ring`.

For example, change article links while keeping the sidebar and outline in the site's accent color.

```css
body {
	--ms-link: #2456a6;
	--ms-link-visited: #6c459c;
	--ms-active-text: var(--ms-accent);
}

.dark body {
	--ms-link: #95bdff;
	--ms-link-visited: #d3afff;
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

`pnpm docs:check` validates documentation pages for missing titles, duplicate headings, missing image alt text, broken local assets, broken internal links, malformed URLs and invalid anchor encoding.

`pnpm check:generated` regenerates content data and fails if the committed generated manifest is stale.

## Deployment

The browser offers a ZIP download and [Netlify Drop](https://app.netlify.com/drop). With Netlify sign-in configured, connect your account, check the selected pages and confirm publication. Save your project to keep its verified destination. An update shows file changes, link repairs and old bookmark changes. It stops if a different deployment went live.

When hosting this demo from the source checkout, register the exact callback URL under Netlify OAuth applications. For this repository the URL is `https://havlli.github.io/mark-static/netlify-callback.html`. Set the public client ID in the GitHub Actions repository variable `VITE_NETLIFY_CLIENT_ID` or in your build environment. Never include a client secret. Without a client ID, direct OAuth publication is hidden. The CLI uses separate credentials.

From the source checkout, run `pnpm publishing:check --build` after building with the public ID. Run `pnpm publishing:check` after deployment, or add `--url https://example.org/reader/` for another host. The check compares the actual homepage’s OAuth configuration with the public ID in your environment and verifies the exact callback HTML. Use `--optional` for a ZIP-only build with no configured ID. The Pages workflow checks both files before and after deployment.

Run `node --test tests/publish.test.mjs` to exercise publishing without an account or browser. The tests run the callback script and simulate Netlify responses for sign-in, cancellation, first publication, reopening, an update at the same address, conflicting changes and rollback. Neither the tests nor the preflight grant access or upload files to Netlify.

To test a live registration, cancel one sign-in and reconnect. Publish a disposable reader, save it and reopen the saved project in two tabs. Update the first copy and confirm the URL stays the same. Try the older copy and check that the update stops before uploading.

For a GitHub Pages walkthrough, run `npx mark-static setup github-pages --dry-run`. If repository detection is unavailable, add `--repo owner/name` for the expected URL and verification steps. This hint does not change the deployment target or create a repository.

Run `npx mark-static pages` in the checkout to check the latest public deployment workflow on `main` and the live site. Use `--repo owner/name` outside the checkout. For a custom domain or staging host, supply the public HTTPS address. Bookmark paths start at the site root, including when the site is under a subdirectory.

```bash
npx mark-static pages --url https://docs.example.org/manual/ --bookmark '/old/start/?from=guide#install'
```

Repeat `--bookmark` for up to 32 public paths. Add the same flags to `setup github-pages` to check bookmarks on every push. The generated workflow checks the live homepage against the build. Use public values only because paths appear in the workflow and logs. A failed check after deployment requires follow-up. It does not roll back GitHub Pages.

Production builds include `llms.txt` and Markdown rendered from public articles under `mark-static-markdown/`. Review builds omit these files.

To generate a sitemap and absolute links, run `npx mark-static build --site-url https://docs.example.org/manual/`, set `site.url` or supply `MARK_STATIC_SITE_URL`. An explicit `--base` takes precedence over the URL path. For a standalone Vite project, set the origin with `MARK_STATIC_SITE_URL=https://docs.example.org` or `site.url` and the deployment path with `BASE_PATH=/manual` or `site.basePath`.

Run `npx mark-static publish --zip site.zip` for a fresh local production archive. Unzip it and drop the folder containing `index.html` at [Netlify Drop](https://app.netlify.com/drop) to get a public URL. Use `publish --dry-run` to see the file list without saving or uploading. The optional source path works like `build`.

With `NETLIFY_AUTH_TOKEN` set in a trusted project, `npx mark-static publish` asks for confirmation before deploying to Netlify. The CLI checks a draft and the live site, including a sample article and image when available. It remembers the verified destination under `~/.mark-static/` for this project and source. Run `npx mark-static publish --update` for the same site, `--new` to create another or `--site YOUR_SITE_ID` for a specific destination. Direct checks require a stable HTTPS netlify.app address. Use `--yes` only for intentional unattended deployment. Without a token, the command saves `site.zip`. For sites over 100 MiB uncompressed or under a URL prefix, deploy `build/` directly.

When pages and assets share a directory, the build uses the page route's casing for both. For example, `Guides/Install.md` and its image `Guides/Logo.svg` produce `content/guides/install.html` and `content/guides/Logo.svg`. This keeps links working on case-sensitive hosts. The source paths stay unchanged.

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

After publishing, check that the registry's `latest` tag matches this checkout. Pin the scaffold command to that exact version so pnpm's release age policy cannot silently select an older one.

```bash
version=$(node -p "require('./package.json').version")
target=$(mktemp -d)
test "$(pnpm view mark-static@latest version)" = "$version" &&
  pnpm dlx "mark-static@$version" init "$target" --yes &&
  test "$(node -p "require(process.argv[1]).version" "$target/package.json")" = "$version"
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
