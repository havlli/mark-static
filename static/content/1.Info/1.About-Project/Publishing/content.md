---
title: Publishing
description: Publish your Markdown site on GitHub Pages, Netlify, Vercel or another static host.
order: 5
---

# Publish your documentation

Check which pages and images readers will get before making your site public. In the [browser preview](https://havlli.github.io/mark-static/#try-files), use **Choose pages** to exclude private files and **Download HTML** to review the site offline. For a CLI project, run `npx mark-static dev` in your project folder.

## Get a public link in the browser

For a single public GitHub Markdown file, choose **Copy reader link**. You can paste a GitHub file URL, a raw GitHub URL or a link to a heading. The reader opens the same commit, even if the branch changes. Anyone with the link needs access to the public source. If it disappears or GitHub limits requests, share an HTML download or a separately hosted copy.

For a hosted copy, choose **Get a public link**, **Publish a copy** or **Update site**. Check the pages and images. You can always download and unzip the site for [Netlify Drop](https://app.netlify.com/drop).

When **Connect with Netlify** is available, approve access in the Netlify window. Confirm the destination and publication. Keep the tab open while it verifies the draft and public site. Choose **Copy public link** once verification succeeds. The preview discards access after each attempt. Only the generated reader HTML and hosting headers are uploaded.

Choose **Save project** on a trusted device to keep its address and verified deployment ID. When returning, open the saved project and refresh its files. Review changed pages and images, then explicitly include any new pages you want. Check link repairs and old bookmark changes even when the file counts stay the same. If an earlier publication has no record of these settings, review them manually. An update replaces the entire site. It stops if someone else has published since your last verified deployment. Check the current version in Netlify before deciding whether to create a new site. Addresses saved before project updates lack a deployment ID and are available for reference only.

When replacing an earlier numbered reader, use **Import old bookmarks** with the earlier reader HTML. The reader matches filenames, so verify renamed files and changed headings.

## Get a link from a ZIP

In the browser preview, choose **Download site ZIP**. For the full CLI site, run the following command. Append a folder or file such as `README.md` to limit the source.

```bash
npx mark-static publish --zip site.zip
```

Unzip the file and drag the folder containing `index.html` to [Netlify Drop](https://app.netlify.com/drop). Follow Netlify's sign-in steps and open the link it provides. The ZIP is local until you upload it. Choose a new filename if one already exists.

## Publish directly to Netlify

Set `NETLIFY_AUTH_TOKEN` in your environment using a Netlify personal access token. Keep it out of your repository. Use a trusted project, since local configuration and plugins can run during the build.

```bash
npx mark-static publish --dry-run
npx mark-static publish
```

The dry run lists the output and destination without saving or uploading. Confirm publication to create a site. The CLI checks a draft before publishing, then verifies the live homepage and samples a nested article and image when available. Direct verification requires a stable HTTPS netlify.app address.

Run `npx mark-static publish --update` with the same project and source to replace the saved site. The CLI saves the site ID and URL under `~/.mark-static/`. Choose `--site YOUR_SITE_ID` for a specific site or `--new` for a new one. Check your Netlify plan and quotas. Reserve `--yes` for unattended deployments.

On a failed update the publisher attempts to restore the previous deployment if the failed version is still live. Check Netlify if the tool cannot confirm the result.

Without a token, `publish` saves `site.zip` locally. Both ZIP and direct deployment rebuild for the domain root, with a 100 MiB limit before compression. For larger sites or a URL under a subdirectory, use the [static build](#any-static-host).

## GitHub Pages

Run `npx mark-static setup github-pages --dry-run` for an estimate of the public URL and instructions for your repository. Add `--repo owner/name` if detection is unavailable. The hint personalizes the instructions only.

For a project on GitHub, you can publish every time you update the `main` branch.

1. In the repository, open **Settings → Pages** and choose **GitHub Actions** as the source.
2. Run the following command at the root of your checkout.

   ```bash
   npx mark-static setup github-pages
   ```

3. Review the new `.github/workflows/deploy.yml` file. Commit it with your documentation and push to `main`.
4. In **Actions**, open **Deploy to GitHub Pages**. When the deployment finishes, open the link in the deployment summary. Test a nested page and an image.

The workflow builds your Markdown and handles the project URL prefix. You can skip the local build. If your docs live in a custom folder, append the path to the setup command, for example `npx mark-static setup github-pages ./handbook`. If your primary branch has another name, update the workflow before committing it.

Run `npx mark-static pages` in the checkout to check the latest public deployment workflow on `main` and the live site. Use `--repo owner/name` outside the checkout. For a custom domain or staging host, supply the public HTTPS address. Bookmark paths start at the site root, including when the site is under a subdirectory.

```bash
npx mark-static pages --url https://docs.example.org/manual/ --bookmark '/old/start/?from=guide#install'
```

Repeat `--bookmark` for up to 32 public paths. Add the same flags to `setup github-pages` to check bookmarks on every push. The generated workflow checks the live homepage against the build. Use public values only because paths appear in the workflow and logs. A failed check after deployment requires follow-up. It does not roll back GitHub Pages.

Production builds include `llms.txt` and Markdown rendered from public articles under `mark-static-markdown/`. Review builds omit these files.

To generate a sitemap and absolute links, run `npx mark-static build --site-url https://docs.example.org/manual/`, set `site.url` or supply `MARK_STATIC_SITE_URL`. An explicit `--base` takes precedence over the URL path. For a standalone Vite project, set the origin with `MARK_STATIC_SITE_URL=https://docs.example.org` or `site.url` and the deployment path with `BASE_PATH=/manual` or `site.basePath`.

## Netlify or Vercel

Run `npx mark-static setup netlify` or `npx mark-static setup vercel`. Review and commit the generated file. Connect the repository in your host's dashboard and select Node.js 24. The host builds your site and provides a link after deployment.

Setup only writes local configuration. Add `--dry-run` to see the file first. If you already have a different configuration, merge the relevant settings yourself.

## Any static host

Build a copy and open it locally.

```bash
npx mark-static build
npx mark-static preview
```

Upload the contents of `build/` so that `index.html` sits at the root of your site. If the site lives at `https://example.org/manual/`, use `npx mark-static build --base /manual` before uploading. The local preview remembers that path. Rebuild after each edit.

## Troubleshooting

- If the build stops on broken links, run the suggested `build --review --serve` command and open the report URL. A [review snapshot](../Create-a-Site/content.md#share-a-static-preview) can contain unresolved links and source filenames. Keep it separate from production.
- If the homepage loads without styling, check the deployment prefix and upload the full output, including the `_app/` directory.
- If a deep link returns 404, check that your host resolves clean paths such as `/content/setup` to the corresponding `.html` file.
