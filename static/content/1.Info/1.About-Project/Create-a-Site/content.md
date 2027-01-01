---
title: Create a Site
description: Preview a file or folder, move existing docs or scaffold a standalone project.
order: 2
---

# Create a Site

## Start with Markdown

[Preview your own Markdown](https://havlli.github.io/mark-static/#try-files) in your browser. Local sources stay on this device until you publish or share them.

Paste Markdown, open a public GitHub URL or drop files, a folder or a ZIP into the preview. If you see **README only**, choose **Review all** to inspect the rest of the manual. The reader flags names such as `internal/` and initially leaves likely working notes out when it finds other public pages. Check **Review files** before sharing. Add `private: true` to a page’s YAML frontmatter to keep it out of the reader.

**Download HTML** saves a searchable offline copy. **Get a public link** offers hosting options. For a single public GitHub Markdown file, **Copy reader link** opens that exact revision. Relative links can open verified files and folders on GitHub after confirmation. The reader can include supported images from the same commit. External badges and remote images from other hosts stay out. The original source must remain public for the reader link to work.

Use **Edit Markdown** or **Edit a page** to type alongside a live preview. Choose **Apply changes** to keep an edit or **Cancel** to discard it. **Save project** stores selected sources, referenced images and settings in this browser. You can turn on autosave for applied changes. **Clear** closes the preview. Reopen or remove saved copies from the picker.

Refresh from GitHub or reselect the original files. The reader keeps drafts whose source is unchanged. For conflicts, compare the original, your draft and the incoming version, then choose which to keep per page. Check removed images and renamed files. New pages stay excluded. **Undo refresh** restores the previous local snapshot until the next edit, selection or refresh. Saving also keeps this backup on the device. A published site stays unchanged until you update it.

**Download site ZIP** contains the finished site. **Download project ZIP** under **Editable project and old bookmarks** includes editable sources with their original metadata, referenced images and reviewed settings. Open it in the preview to resume work on another device. Check the source files before sharing a project. Hosting credentials and destinations stay out of both archives. The project ZIP keeps the images from a pinned GitHub file, including images from neighboring folders. It omits the GitHub connection. Links to neighboring pages may need the original source again. Save on this device to retain verified GitHub destinations.

The browser’s **Migration review** groups unavailable references and unsupported formatting. Check neighboring files by folder and inspect the affected pages. Review any pages you want to add before applying a wider selection. Path repairs affect the generated site and leave your Markdown intact. The review compares the largest local repair with an estimate of how many other references may need a checkout. For a known GitHub folder, the suggested import command includes its original path.

**Download interactive review (.html)** creates an offline checklist. A teammate can filter findings, mark decisions and return a text file. You can also download or share the text report. Both formats contain filenames and local paths, so use a private channel. The checklist has no hosted link or expiry.

For live edits, themes, project navigation and link checks, use Node.js 22.17 or newer. Run the first command in your project and open the local URL. Press Ctrl+C to stop the preview.

```bash
npx mark-static dev

# When you are ready to publish
npx mark-static build
```

The CLI looks for `docs/` and other common folders. Run `npx mark-static` to choose interactively or `npx mark-static sources` to list likely paths. Counts include drafts. Choose a specific folder when a project has several manuals, for example `npx mark-static dev ./handbook`. Use the same path for the build.

The CLI and browser support `.md` and `.markdown`. The CLI automatically selects a lone root README when no documentation folder is found. Both exclude drafts by default and skip pages with `hidden: true`, `private: true` or `published: false`. Use boolean values. Check the actual files before sharing and keep confidential content outside the selected folder.

For one page, use `npx mark-static dev README.md` and `npx mark-static build README.md`. This includes the selected page and referenced images in its directory tree. Other articles, downloads and file includes stay out. If a link needs another article, preview the folder containing both. Only choose `.` if the whole folder is intended for readers.

The preview uses a temporary application directory. The source files stay where they are. [Publish your site](../Publishing/content.md) on GitHub Pages or another static host. For a deployment under `/my-docs`, use `--base /my-docs`. Select a different output directory with `--out-dir site`.

The dev server reuses parsed Markdown and rendered pages between edits. It updates navigation and search, checks links and refreshes the preview. Use `npx mark-static check` to validate your content before building.

Without a config, preview, checks and builds [repair common issues automatically](../Configuration-and-Theming/content.md#automatic-repairs). Run `npx mark-static import ./docs --json` to inspect the proposed settings and remaining issues.

## Move existing docs

For a local checkout, start a guided import with the preset for your current tool.

```bash
npx mark-static import --preset docusaurus --guide
npx mark-static import --preset mkdocs --guide
npx mark-static import --preset starlight --guide
npx mark-static import --preset gitbook --guide
```

Choose the manual if several folders match. Pass an explicit directory to work without the picker. For example, use `npx mark-static import ./docs --preset mkdocs --json` to inspect the plan. Check the selected files carefully before using the repository root with GitBook. A summary can omit pages that are still present on disk. Add `--static-mdx` to review MDX as static Markdown. Interactive components need manual review.

Already have the files? Start in the original checkout. Run `npx mark-static import` to inspect the proposed settings without running project code or writing files. Use `npx mark-static dev` for a live preview in a trusted project. Pass a path and `--no-config` to skip project code, themes and automatic repairs.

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

### Import from a URL

Paste a public GitHub or docs URL into [Move existing docs](https://havlli.github.io/mark-static/#move-docs) to get a single command for import and preview. Run it in a terminal where `manual/` does not yet exist. Your browser prepares the command locally. The CLI downloads the files when you run it. For a public GitHub file, folder or repository, you can also choose **Preview directly from GitHub** to open it in your browser.

To review the import before previewing it, choose one command below and replace the example URL. Use a new output directory. You need permission to reuse the content.

```bash
npx mark-static import https://github.com/owner/project --path docs --out-dir manual
npx mark-static import https://docs.example.org/guide/ --out-dir manual
```

Open `manual/mark-static-import.json` to review the source, downloaded files and skipped content. Then run the preview in the new project.

```bash
cd manual
npx mark-static dev
```

- GitHub imports take a snapshot at one commit. Paste a GitHub file URL ending in `.md` or `.markdown` for a single page. Use `--ref` for a branch, tag or commit. Omit `--path` to detect common folders, or use `--path .` for an entire docs repository. Choose a smaller folder if the import exceeds 250 files.
- Website imports follow links within the starting HTTPS directory. Start with the guide's root URL. The importer attempts 25 pages by default. It records original paths relative to that directory as permalinks. When a linked heading is missing in the copy, the report flags the link and leaves it pointing to the original site. Choose 1 to 100 with `--max-pages`. Check the formatting and links in the converted Markdown. Dynamic content, forms, scripts and authenticated pages cannot be reproduced.
- Both use public HTTPS without credentials. Each import allows two minutes and 32 MiB of downloads. Each article can be up to 2 MiB and each raster image up to 5 MiB. Simple SVGs up to 1 MiB are rebuilt without scripts, animation and external resources. Use a local checkout for large manuals, private projects, MDX and custom framework configuration.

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

### Keep old bookmarks

Use the **Cutover checklist** in the CLI review or `migration.cutover` in the import JSON to compare old routes, bookmarks, code samples, images, skipped files and dependencies on the original site. Test the old addresses with their queries and fragments on staging before switching traffic.

If you have the old site's XML sitemap, save it locally and run the first command below. You can omit `--sitemap sitemap.xml` to use only local evidence such as MkDocs settings and permalinks.

```bash
npx mark-static import --sitemap sitemap.xml
npx mark-static import --sitemap sitemap.xml --accept-redirects --json
```

Look under `migration` for included pages, omitted files and reasons, remaining problems, URL mappings, conflicts and unmapped paths. The sitemap must be a local XML `urlset` up to 2 MiB and 10,000 URLs. Indexes and linked sitemaps are not fetched. A matching path cannot guarantee that every old heading still exists.

Once you have reviewed the proposed redirects, save the settings and verify the site.

```bash
npx mark-static import --sitemap sitemap.xml --accept-redirects --write
npx mark-static build --strict
npx mark-static preview
```

Open old paths with their original section links. Check conflicts manually before switching traffic. The import creates a new `markstatic.config.js` and protects existing configs. To undo the import, remove the newly created config. If you already have one, merge the settings you want from the JSON report and review the diff in version control.

## Preview with unresolved links

Run `npx mark-static preview ./docs` or `npx mark-static dev ./docs` to browse the source while you repair links. Missing pages, headings and files have a warning marker. Missing images show their alt text or file path.

With automatic folder detection, choose **Review issues and suggested repairs** to see a live report. Select a suggested destination, download the selection and [check it before importing](#review-and-return-selected-repairs). The report updates as you edit and disappears once all issues are resolved.

Open **Unresolved links and images** above the article. The panel is called **Content and link issues** when it also lists incomplete articles, template calls, visible MDX imports or unavailable includes. Select a link target to jump to its first occurrence, or select a source file to open another affected page. The preview counts repeated references and updates as you edit.

Run `npx mark-static check ./docs` for all diagnostics and `npx mark-static import ./docs --guide` to review suggested repairs. Production builds still fail on missing local pages, assets and cross-page headings. Add `--strict` to fail on warnings as well. After a successful build, run `npx mark-static preview` without a directory to serve the built site.

## Share a static preview

If a production build stops on broken links, run the recovery command printed at the end of the error. For a normal docs folder, use `npx mark-static build ./docs --review --serve`. Open the report URL in your terminal. Press Ctrl+C to remove the temporary review. Existing builds stay in place.

For an imported manual, keep `mark-static-import.json` beside `docs/`. The review compares the downloaded pages with output and flags skipped downloads, changed code or links that still need the old website. A strict build stops on partial imports. For an automatically detected folder, use `npx mark-static build --review --sitemap sitemap.xml` to review old URLs too.

To share the current state of a migration, build a review site and serve the saved files locally.

```bash
npx mark-static build ./docs --review
npx mark-static preview --review
```

Upload `build-review/` to a static host to share the snapshot. The production directory `build/` stays separate. For a deployment under `/manual`, add `--base /manual` to the build. The preview remembers that path. If you choose a custom `--out-dir`, use it for both commands.

Select **View full report** above any article. The report groups repeated targets by source, links to the first occurrence of each and lists other warnings. Review sites request `noindex`. Source filenames and unresolved destinations are visible to readers, so use a private host for sensitive material.

Rebuild after editing. Review mode allows unresolved links and warnings, including on projects with `strict: true`. Invalid configuration, conflicting routes and include errors still block the build. Run `npx mark-static check ./docs` and build without `--review` for production.

### Review and return selected repairs

Open **Guided recovery** in the report. Choose **Project options** to review changes that affect multiple links or pages. Project and website choices require automatic detection on published content without a project config. With a custom config, `--no-config` or `--include-drafts`, you can still review individual repairs.

- Check the MDX trial results and filenames before including all published MDX as static Markdown. JSX components do not run.
- Choose which pages to reconstruct from local evidence, such as a generated API index or a reading list. Check the static replacement after rebuilding.
- Check every proposed hosted API or HTTPS destination. A wildcard can also forward future paths, queries and fragments.
- For **Replace a URL prefix** or **Remove a URL prefix**, open the local examples. Check the edition and any linked headings. The rule will also apply to future missing links under this prefix.
- For a copied folder, try `npx mark-static build ./docs --review --repository ../upstream` with a trusted checkout. Inspect the recovered examples, images and source links in the new snapshot.

Choose **Repair options** to include local suggestions. Open the proposed page, heading or image to verify it. Choose **Use page without section** only if readers can find what they need from the top of that page.

Check the repairs you want and choose **Download selection**. Each individual choice applies to every use of that target and resource kind in the same article. Choose one destination per link. A project rule disables conflicting individual choices. Send `mark-static-repairs.json` to the author.

Check local and project choices from the project directory with the original Markdown folder and repository options. If you selected website links, include the website address as shown below.

```bash
npx mark-static import ./docs --review-file mark-static-repairs.json --dry-run
```

Import looks up the current destinations and checks the result. Stale or repeated IDs stop the import. Use `--write` in place of `--dry-run` to create a new config. If you have a config, inspect `--json` and merge the selected settings by hand. Run `npx mark-static check` before publishing.

The links and advice stay readable without JavaScript. You can also use `npx mark-static import ./docs --guide` and enter `!` to choose a suggested destination for an individual link.

### Restore links to the original website

If your copy lacks pages, images or downloads from the public site, choose **Website options** in the review report. Enter the trusted HTTPS base, including any path prefix. To prefill the field, run the following command.

```bash
npx mark-static build ./docs --review --website https://docs.example.org/guide/
```

Open the suggested links to check each destination and section. Edit paths relative to the website base. For example, enter `reference/client#open` for `https://docs.example.org/guide/reference/client#open`. Select the affected articles individually or as a group. Changing the path or website clears the affected selections.

For a missing diagram, check the proposed image link. If the original `images/diagram.svg` is now served as `images/diagram.webp`, edit the path before choosing **Embed image**. Use **Link to file** for a download. These are separate choices even when both use the same path.

Images can use AVIF, GIF, JPEG, PNG, SVG or WebP. Linked PDF, ZIP, CSV, JSON, MP4, WebM, MP3, WAV and OGG files keep their format. Omit queries and fragments from file paths. Files stay on the trusted site, so readers need access to it. Their browsers will request embedded images directly from that site.

### Approve paths by folder

Starting with 0.4.10, **Approve paths by folder** appears when multiple paths share a folder. If you have an older report, rebuild it after upgrading.

For example, choose `commands/docs/` and set **Minimum uses per path** to `5` to focus on links used at least five times. Choose local and project repairs first. Their covered uses drop out of the count. Check the sample URLs and the number of sources and verification batches before choosing **Approve matching paths**.

Use **Exclude path** before approval or uncheck individual sources afterward. **Find a path** accepts a path or a full URL. **Show exceptions only** helps you review excluded sources, edits and conflicts. Edited paths need individual selection.

Bulk actions affect only paths matching the current filters. **Clear bulk approvals** keeps manual selections and exclusions. The download lists the selected sources individually, so future links under the same folder need their own approval.

### Check the selected destinations

Choose **Download selection**, then **Check selection**. Save `mark-static-repairs.json` in the project directory. It includes the website base, IDs and any edited paths. The author must independently confirm the website and supply the same base when importing.

**Copy verification command** gives you a dry run to execute in your terminal. Review the results before running the second command to save the settings.

```bash
npx mark-static import ./docs --review-file mark-static-repairs.json --website https://docs.example.org/guide/ --verify-website --dry-run
npx mark-static import ./docs --review-file mark-static-repairs.json --website https://docs.example.org/guide/ --verify-website --write
npx mark-static check
```

The report shows how many distinct website destinations you selected. The CLI checks them in batches of up to 32, with three requests at a time. For example, 34 destinations need two batches and one selection file. Different sections on the same page share one request. The CLI checks exact static anchors and inspects the MIME type and first 4 KiB of images and downloads.

If any check fails, the CLI lists the affected URLs and leaves the config untouched. Correct each path in **Website options**, select its sources again and download the updated file. Other selections stay in place. Retry a temporary network failure with the same file. Keep `--verify-website` when saving so the CLI rechecks every destination.

Use **Copy offline command** to review without contacting the website. Offline imports label website choices as unverified. Local checks and strict builds cannot tell you whether a remote image loads. Verify before publishing and confirm each destination matches the article.

Reports generated with 0.4.8 use the earlier instructions and its CLI accepts at most 32 distinct destinations per online check. Rebuild the review after upgrading to see the new commands.

## Recover missing examples and images

If you edited a copy of the docs, run these commands from the original Git checkout. Your copy supplies the articles. The checkout can supply missing examples, images, project documents, Python API source and GitHub links.

```bash
npx mark-static preview ../edited-docs
npx mark-static build ../edited-docs --strict
```

The CLI reports a match when two distinct published pages with identical paths and contents identify one documentation directory. If you work elsewhere or have only one matching page, select a trusted local checkout from the same release.

```bash
npx mark-static check ./docs --repository ../upstream
npx mark-static build ./docs --repository ../upstream
npx mark-static import ./docs --repository ../upstream --guide
```

The CLI looks for matching nested manuals in the checkout you supply. If several match, compare their page counts and choose the original directory with an option such as `--repository-path docs/en/docs`. Omit the first directory to use the checkout's own documentation. With `--repository`, `preview` always starts a live server.

Two manuals can share a filename. For example, `explore.md` can be a local tutorial while `/commands/docs/explore.md` refers to a command in a sibling manual. Local pages take priority. With a matching GitHub checkout, the CLI can link to the exact sibling file after checking the path and any linked heading. Review `config.linkRepairs` and confirm that readers can open the file on the default branch. The CLI checks the checkout offline.

The guide skips broad URL prefix suggestions that compete with sibling files, create self-links or repeat a nearby destination. Rebuild the review after adding a checkout to see the updated choices.

Run `npx mark-static import ./docs --repository ../upstream --dry-run` to compare the remaining errors with and without a matching checkout. A repair trial shows how many errors would remain after a proposed change. Estimates describe possible matches until the CLI can run a comparison. Check new external links before publishing.

For a reference such as `![Example](../media/example.png)`, inspect `config.siblingMedia.dir` and `config.siblingMedia.files` with `--json`. A saved import allows only the reviewed raster filenames. Review new names before adding them. Standalone exports copy the used files into `includes/media/` so you can move the checkout.

For a VuePress manual next to `snippets/` and `assets/`, check the recovered code and images. A line such as `@[code](@snippets/install.sh)` displays a code block. A reference such as `../assets/diagram.png` includes the referenced raster image.

Use `import` with `--json` to review `repositoryRecovery`, the proposed image and example directories, and any GitHub links. Add `--write` to save a new configuration. The saved settings refer to local files. Keep the checkout available when you build or export a standalone site while the files are present.

### Link to examples for the current framework

Suppose your project has both `examples/react/basic` and `examples/vue/basic`. A link to `../examples/basic` from `docs/framework/react/guides/start.md` can open the React example directory on GitHub. The same link from the Vue guide opens the Vue example.

To try this with a copy of the React guide, give the CLI its original path in the checkout.

```bash
npx mark-static import ./copy --repository ../upstream --repository-path docs/framework/react --json
```

Look for the original page, link and GitHub destination in `config.linkRepairs`. The CLI checks the directory offline and keeps any query or fragment. Local pages take priority. If only the Vue example exists, the React link stays unresolved. Saving or exporting the links leaves the example code in the repository.

### Reuse an article across frameworks

Suppose `docs/framework/react/start.md` explains how to install `@tanstack/react-query`. It marks the start and end of an example with the same line, `[//]: # 'Example'`. You can reuse the article in `docs/framework/vue/start.md` with a different title, package name and example.

```md
---
title: Get started with Vue
ref: docs/framework/react/start.md
replace:
  react-query: vue-query
  React: Vue
---

[//]: # 'Example'

Call `useQuery` inside the Vue component's `setup()` function.

[//]: # 'Example'
```

Run `npx mark-static preview docs`. Edit the shared article to see both pages update. Text replacements apply to the shared Markdown before the local example goes in. To remove an example, put the matching marker lines together with nothing between them.

For a copy of the Vue guide, inspect the recovered articles and links before you save the import.

```bash
npx mark-static import ./copy --repository ../upstream --repository-path docs/framework/vue --json
```

Look in `config.sharedMarkdown` for editable local file paths and snapshots of shared articles outside your folder. Repeat the import to refresh those snapshots. Check `config.linkRepairs` for links that use the original framework's GitHub files or examples when your guide has no matching destination.

Use the exact path to a public Markdown file. The CLI skips drafts, symlinks and chains of references. If the file is missing or a local section has no matching pair, the review report points to the affected page and the local text stays available.

## Upgrade a standalone site

Keep the CLI version the same for the plan, preview and migration. If you need a specific release, replace `@latest` in all three commands with a version you have verified, such as `@0.7.0`.

From the root of an existing pnpm scaffold, inspect the migration plan and preview the packaged renderer.

```bash
pnpm dlx mark-static@latest migrate
pnpm dlx mark-static@latest preview --legacy
```

The plan is read-only. The preview loads your content, config, static assets and custom CSS. Check any reported Svelte, Vite or script changes. Your original source stays on disk. Move custom UI into [theme overrides](../Configuration-and-Theming/content.md#managed-component-overrides) to use it with the managed renderer.

Stop the preview, then run `pnpm dlx mark-static@latest migrate --apply`. Add `--accept-customizations` only after reviewing reported changes. The CLI installs the renderer and verifies a production build. Continue using `pnpm dev`, `pnpm docs:check` and `pnpm build`.

Keep the local `.mark-static-migration/` backup to undo the switch with `pnpm exec mark-static migrate --rollback`. Rollback preserves content edits and stops if the package or lockfile has changed since migration. Once you are happy with the switch, commit your package and lockfile. Upgrade the renderer later with `pnpm add -D -E mark-static@latest`.

## Export your current site

To maintain your own SvelteKit app, export the site to a new or empty directory outside your Markdown and theme directories.

```bash
npx mark-static eject ../docs-app
cd ../docs-app
pnpm install --frozen-lockfile
pnpm docs:check
pnpm build
```

The original project stays in place. The copy has its own dependencies and lockfile. Edit Markdown and referenced assets in `static/content/`, settings in `markstatic.config.js` and exported overrides in `src/lib/theme/`. The copy includes draft sources and draft assets. They stay out of the default production build. Review the source before sharing it.

Use `--from ./handbook` to choose another folder. The equivalent `export` command accepts a source folder and `--out-dir`.

```bash
npx mark-static export ./handbook --out-dir ../handbook-app --deploy netlify
```

## Set up deployment

Follow the [publishing guide](../Publishing/content.md) for a step-by-step walkthrough. Run setup at the repository root. Preview the configuration before writing it.

```bash
npx mark-static setup github-pages --dry-run
npx mark-static setup github-pages
```

- `github-pages` creates `.github/workflows/deploy.yml`. Select GitHub Actions as your Pages source. The workflow runs on pushes to `main` or on manual dispatch and reads the deployment path from GitHub.
- `netlify` creates `netlify.toml`. Connect the repository in Netlify.
- `vercel` creates `vercel.json`. Import the repository in Vercel and select Node.js 24.
- `static` prints a build command. Publish the resulting `build/` directory on any static host.

Setup writes only the selected provider file. If you have an existing file, use `--dry-run` to inspect any differences. Standalone projects use their build script. Managed sites use the local CLI or a version-pinned `npx` command. To select a different content directory or deployment path, use a command such as `npx mark-static setup netlify ./handbook --base /`.

## Scaffold a standalone app

The generated project uses pnpm 10. If you run the generator with pnpm 12, its default 24-hour minimum release age can make `@latest` select an older version. Check the registry tag with `pnpm view mark-static@latest version`. To scaffold with a specific release you trust, use an exact version such as `pnpm dlx mark-static@0.7.0 init`.

To scaffold in an empty directory with the version pnpm selects, run the following command.

```bash
pnpm dlx mark-static@latest init
```

`init` scaffolds into the current empty directory. To create a new directory instead, pass the directory name:

```bash
pnpm dlx mark-static@latest my-docs
```

The CLI asks for the site name, description, content preset, theme preset, background style, deployment target, and optional setup actions. It then shows a project summary before writing files. For repeatable setup, pass the choices as flags:

```bash
pnpm dlx mark-static@latest my-docs --yes --name "Acme Docs" --description "Acme product documentation." --preset basic --theme forest --background grid --deploy github-pages
```

Add `--install --git --git-commit` when you want the CLI to install dependencies, initialize a local Git repository, and create the first commit before it exits:

```bash
pnpm dlx mark-static@latest my-docs --yes --install --git --git-commit
```

## Start the Generated Site

After scaffolding:

```bash
cd my-docs
pnpm install
pnpm dev
```

The generated project is a normal private SvelteKit project. It includes `pnpm-lock.yaml`, `.npmrc`, docs validation, static build scripts, and only the content preset you selected.

## CLI Choices

Content presets:

- `minimal`: one starter page.
- `basic`: a small guide and reference tree.
- `api`: a compact API reference starter.

Choose a [theme and background](../Configuration-and-Theming/content.md#theme-presets) for your site.

- `default` uses warm light and dark surfaces with orange accents. Choose `forest` for green accents or `mono` for neutral ones.
- The plain background (`none`) is the default. Choose `aurora` for a soft gradient or `grid` for a subtle grid.

Deployment targets:

- `github-pages`: writes a first-party GitHub Pages artifact workflow and sets the base path to the package name.
- `netlify`: writes `netlify.toml`.
- `vercel`: writes `vercel.json`.
- `static`: writes plain static hosting defaults.

Post-scaffold actions:

- `--install`: runs `pnpm install` in the generated project.
- `--no-install`: skips dependency installation.
- `--git`: runs `git init` in the generated project.
- `--no-git`: skips Git initialization.
- `--git-commit`: creates an initial `Initial documentation site` commit after Git initialization.
- `--no-git-commit`: skips initial commit creation.

## Local Repository Development

When working from this repository instead of a published package:

```bash
pnpm install
pnpm create-site ../my-docs
```

The local helper uses the same scaffold code as the package CLI.
