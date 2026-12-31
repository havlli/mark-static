---
title: Publishing
description: Publish your Markdown site on GitHub Pages, Netlify, Vercel or another static host.
order: 5
---

# Publish your documentation

Check which pages and images readers will get before making your site public. In the [browser preview](https://havlli.github.io/mark-static/#try-files), use **Choose pages** to exclude private files and **Download HTML** to review the site offline. For a CLI project, run `npx mark-static dev` in your project folder.

## Get a public link in the browser

1. Choose **Get a public link** in the preview. Review the included pages, images and any missing references.
2. Select a saved destination for an update or choose a new site. Check added and removed pages. An update replaces the entire site.
3. Enter a short-lived personal access token from your Netlify account and confirm publication. Keep the tab open during verification. The browser sends the token directly to Netlify and never saves it in a project.
4. Open the verified link. Keep **Remember** selected to store the site ID, address and published page names on this device. Choose **Forget address** to remove a saved destination.

Only the generated reader HTML and hosting headers are uploaded. Anyone with the link can read every selected page. When replacing an earlier numbered reader, use **Import old bookmarks** with that HTML file first. The reader matches filenames, so verify renamed files and changed headings.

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

For a project on GitHub, you can publish every time you update the `main` branch.

1. In the repository, open **Settings → Pages** and choose **GitHub Actions** as the source.
2. Run the following command at the root of your checkout.

   ```bash
   npx mark-static setup github-pages
   ```

3. Review the new `.github/workflows/deploy.yml` file. Commit it with your documentation and push to `main`.
4. In **Actions**, open **Deploy to GitHub Pages**. When the deployment finishes, open the link in the deployment summary. Test a nested page and an image.

The workflow builds your Markdown and handles the project URL prefix. You can skip the local build. If your docs live in a custom folder, append the path to the setup command, for example `npx mark-static setup github-pages ./handbook`. If your primary branch has another name, update the workflow before committing it.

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

- If the build stops on broken links, run `npx mark-static dev` and inspect the marked links. A [review snapshot](../Create-a-Site/content.md#share-a-static-preview) can contain unresolved links and source filenames. Keep it separate from production.
- If the homepage loads without styling, check the deployment prefix and upload the full output, including the `_app/` directory.
- If a deep link returns 404, check that your host resolves clean paths such as `/content/setup` to the corresponding `.html` file.
