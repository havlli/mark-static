import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { markdownExtension } from './content-paths.mjs';
import { githubRepository } from './detect-import.mjs';
import { isRedirectPath } from './redirects.mjs';

export const deployTargets = {
	'github-pages': 'GitHub Pages with a first-party deployment workflow.',
	netlify: 'Netlify static deployment.',
	vercel: 'Vercel static deployment.',
	static: 'Plain static files for any host.'
};

const files = {
	'github-pages': '.github/workflows/deploy.yml',
	netlify: 'netlify.toml',
	vercel: 'vercel.json'
};

async function stat(file) {
	return fs.lstat(file).catch((error) => {
		if (error.code !== 'ENOENT') throw error;
	});
}

const locks = {
	pnpm: 'pnpm-lock.yaml',
	npm: 'package-lock.json',
	yarn: 'yarn.lock',
	bun: 'bun.lock'
};

async function buildPlan(root, args) {
	const { version } = JSON.parse(
		await fs.readFile(path.join(import.meta.dirname, '../package.json'), 'utf8')
	);
	const cli = 'npx --yes mark-static@' + version;
	const file = path.join(root, 'package.json');
	const pkg = (await stat(file))?.isFile() ? JSON.parse(await fs.readFile(file, 'utf8')) : {};
	const managed = pkg.devDependencies?.['mark-static'] ?? pkg.dependencies?.['mark-static'];
	const standalone =
		!managed &&
		pkg.scripts?.build &&
		(await stat(path.join(root, 'scripts/generate-content.mjs')))?.isFile() &&
		(await stat(path.join(root, 'src/routes')))?.isDirectory();
	if (standalone && args.length)
		throw new Error(
			'Standalone sites use the content directory in markstatic.config.js. Omit the directory and config flags.'
		);
	if (!managed && !standalone) return { cli, build: [cli + ' build', ...args].join(' ') };

	const found = [];
	for (const [manager, lock] of Object.entries(locks)) {
		if (await stat(path.join(root, lock))) found.push(manager);
	}
	if (!found.includes('bun') && (await stat(path.join(root, 'bun.lockb')))) found.push('bun');
	const manager = pkg.packageManager?.split('@')[0] ?? found[0] ?? 'npm';
	if (!Object.hasOwn(locks, manager)) throw new Error(`Unsupported package manager: ${manager}`);
	if (!pkg.packageManager && found.length > 1)
		throw new Error('Multiple lockfiles found. Set packageManager in package.json to choose one.');
	const locked = found.includes(manager);
	const install = {
		pnpm: locked ? 'pnpm install --frozen-lockfile' : 'pnpm install --no-frozen-lockfile',
		npm: locked ? 'npm ci' : 'npm install',
		yarn: locked ? 'yarn install --frozen-lockfile' : 'yarn install',
		bun: locked ? 'bun install --frozen-lockfile' : 'bun install'
	};
	const run = manager === 'npm' || manager === 'bun' ? manager + ' run' : manager;
	// Yarn Classic consumes CLI flags after "exec", including --no-config.
	const exec = { npm: 'npm exec --no --', pnpm: 'pnpm exec', yarn: 'yarn run', bun: 'bun run' };
	return {
		cli,
		manager,
		pinned: !!pkg.packageManager,
		install: install[manager],
		check: standalone && pkg.scripts?.['docs:check'] ? run + ' docs:check' : null,
		build: standalone ? run + ' build' : [exec[manager] + ' mark-static build', ...args].join(' ')
	};
}

// A bookmark belongs to the site, before its deployment base. Validate the
// original spelling before URL parsing can remove traversal or separators.
export function validBookmark(value) {
	if (
		typeof value !== 'string' ||
		value.length > 2048 ||
		!/^\/[\p{L}\p{M}\p{N}\w.~%/@:?&=+,!#$()*-]*$/u.test(value) ||
		value.endsWith('#')
	)
		return false;
	const [pathname] = value.split(/[?#]/, 1);
	try {
		if (/[\\\p{Cc}\p{Bidi_Control}]/u.test(decodeURIComponent(value))) return false;
		return (
			pathname === '/' ||
			(!/%2f/i.test(pathname) && isRedirectPath(decodeURIComponent(pathname.replace(/\/$/, ''))))
		);
	} catch {
		return false;
	}
}

export function checkBookmarks(bookmarks) {
	if (bookmarks.length > 32 || !bookmarks.every(validBookmark))
		throw new Error("Use up to 32 public site paths such as --bookmark '/old/?ref=docs#intro'.");
}

function bookmarkFlags(bookmarks) {
	return bookmarks.map((value) => " --bookmark '" + value + "'").join('');
}

function pagesWorkflow(plan, base, bookmarks) {
	const { cli, manager, pinned, install, check, build } = plan;
	const steps = [];
	if (manager === 'pnpm') {
		steps.push('      - uses: pnpm/action-setup@v6');
		if (!pinned) steps.push('        with:', '          version: 10');
	}
	if (manager === 'yarn') steps.push('      - run: corepack enable');
	if (manager === 'bun') steps.push('      - uses: oven-sh/setup-bun@v2');
	if (install) steps.push('      - run: ' + install);
	if (check) steps.push('      - run: ' + check);
	const basePath =
		base === undefined ? '${{ steps.pages.outputs.base_path }}' : JSON.stringify(base);
	return `name: Deploy to GitHub Pages

on:
  push:
    branches: [main]
  workflow_dispatch:

concurrency:
  group: pages
  cancel-in-progress: true

jobs:
  build:
    if: github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    outputs:
      homepage: \${{ steps.production.outputs.homepage }}
    permissions:
      contents: read
      pages: read
    steps:
      - uses: actions/checkout@v6
        with:
          persist-credentials: false
      - uses: actions/setup-node@v6
        with:
          node-version: '24'
          package-manager-cache: false
      - uses: actions/configure-pages@v6
        id: pages
${steps.length ? steps.join('\n') + '\n' : ''}      - name: Build documentation
        env:
          BASE_PATH: ${basePath}
          MARK_STATIC_SITE_URL: \${{ steps.pages.outputs.origin }}
        run: |
          ${build}
      - name: Check production output
        id: production
        run: |
          test -d build
          test ! -L build
          unsafe=$(find build ! -type d ! -type f -print -quit)
          test -z "$unsafe"
          test -s build/index.html
          test ! -e build/mark-static-review.html
          if test -f build/.mark-static-build; then
            test "$(head -n 1 build/.mark-static-build)" = mark-static
          fi
          digest=$(sha256sum build/index.html)
          echo "homepage=\${digest%% *}" >> "$GITHUB_OUTPUT"
      - uses: actions/upload-pages-artifact@v5
        with:
          path: build

  deploy:
    needs: build
    runs-on: ubuntu-latest
    outputs:
      page_url: \${{ steps.deployment.outputs.page_url }}
    permissions:
      pages: write
      id-token: write
    environment:
      name: github-pages
      url: \${{ steps.deployment.outputs.page_url }}
    steps:
      - uses: actions/deploy-pages@v5
        id: deployment

  verify:
    needs: [build, deploy]
    runs-on: ubuntu-latest
    permissions: {}
    steps:
      - uses: actions/setup-node@v6
        with:
          node-version: '24'
          package-manager-cache: false
      - name: Verify live documentation
        env:
          SITE_URL: \${{ needs.deploy.outputs.page_url }}
          HOMEPAGE: \${{ needs.build.outputs.homepage }}
        run: |
          if ! ${cli} pages --url "$SITE_URL" --homepage-sha256 "$HOMEPAGE"${bookmarkFlags(bookmarks)}; then
            echo 'Pages deployed, but live verification failed. Check the verification log.' >> "$GITHUB_STEP_SUMMARY"
            exit 1
          fi
          printf 'Verified live documentation at <%s>\\n' "$SITE_URL" >> "$GITHUB_STEP_SUMMARY"
`;
}

// Only the selected provider file belongs to this command. Never follow a
// symlink out of the project or replace a hand-written deployment.
async function writeIntegration(root, provider, contents, dryRun) {
	const name = files[provider];
	const target = path.join(root, name);
	let parent = root;
	for (const segment of name.split('/').slice(0, -1)) {
		parent = path.join(parent, segment);
		const entry = await stat(parent);
		if (entry && !entry.isDirectory()) throw new Error(`Expected a regular directory: ${parent}`);
	}
	const entry = await stat(target);
	if (entry) {
		if (entry.isFile() && (await fs.readFile(target, 'utf8')) === contents)
			return `Already configured: ${name}`;
		if (dryRun) return `Conflict at ${name}. Review and merge manually.\n\n${contents}`;
		throw new Error(
			`Refusing to overwrite ${name}. Use --dry-run to review and merge the configuration manually.`
		);
	}
	if (dryRun) return `Would create ${name}\n\n${contents}`;
	await fs.mkdir(parent, { recursive: true });
	await fs.writeFile(target, contents, { flag: 'wx' });
	return `Created ${name}`;
}

export async function configureDeployment(
	root,
	provider,
	{ args = [], base, bookmarks = [], dryRun = false } = {}
) {
	if (!Object.hasOwn(deployTargets, provider))
		throw new Error('Choose a deployment target: ' + Object.keys(deployTargets).join(', '));
	if (bookmarks.length && provider !== 'github-pages')
		throw new Error('Use --bookmark only with setup github-pages.');
	checkBookmarks(bookmarks);
	const plan = await buildPlan(root, args);
	if (provider === 'github-pages')
		return writeIntegration(root, provider, pagesWorkflow(plan, base, bookmarks), dryRun);
	const command = base === undefined ? plan.build : `BASE_PATH='${base}' ${plan.build}`;
	if (provider === 'static') return `Run ${command} and publish the build/ directory.`;
	const contents =
		provider === 'netlify'
			? `[build]\ncommand = ${JSON.stringify(command)}\npublish = "build"\n\n[build.environment]\nNODE_VERSION = "24"\n`
			: JSON.stringify(
					{ buildCommand: command, outputDirectory: 'build', framework: null, cleanUrls: true },
					null,
					'\t'
				) + '\n';
	return writeIntegration(root, provider, contents, dryRun);
}

// Generated commands run in a POSIX shell and can also appear inside GitHub
// Actions expressions. Keep paths relative and quote them as single arguments.
async function projectPath(root, input, directory) {
	const absolute = await fs.realpath(input);
	const entry = await fs.stat(absolute);
	const relative = path.relative(root, absolute).split(path.sep).join('/') || '.';
	if (
		relative === '..' ||
		relative.startsWith('../') ||
		path.isAbsolute(relative) ||
		/[\\\p{Cc}\p{Bidi_Control}\u2028\u2029]|\$\{\{/u.test(relative) ||
		!(directory
			? entry.isDirectory() || (entry.isFile() && markdownExtension.test(relative))
			: entry.isFile())
	)
		throw new Error('Use a path inside the deployment project.');
	const value = relative.startsWith('-') ? './' + relative : relative;
	return /^[a-zA-Z0-9._/-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'";
}

export function pagesProject(root, repo) {
	const slug = /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?\/(?=[\w.-]*[\w-])[\w.-]{1,100}$/i;
	if (repo !== undefined && !slug.test(repo)) throw new Error('Expected --repo owner/name.');
	const detected = repo ?? githubRepository(root);
	if (!detected || !slug.test(detected)) return;
	const [owner, name] = detected.split('/');
	const host = owner.toLowerCase() + '.github.io';
	const expected = name.toLowerCase() === host ? '' : '/' + name;
	return { repo: detected, expected, url: 'https://' + host + expected + '/' };
}

// --repo only personalizes these instructions. GitHub determines the actual
// deployment URL and base path when the workflow runs.
function pagesGuide(root, repo, base, dryRun, bookmarks) {
	const known = pagesProject(root, repo);
	const project = known ? 'https://github.com/' + known.repo : '';
	const lines = ['GitHub Pages setup'];
	if (known) lines.push('Expected default URL  ' + known.url);
	else {
		lines.push(
			'Project sites use https://OWNER.github.io/REPO/ and OWNER.github.io sites use https://OWNER.github.io/.'
		);
		lines.push('Add --repo owner/name to see the expected URL and repository links.');
	}
	if (base === undefined)
		lines.push('The workflow reads the base path from Pages, including for custom domains.');
	else {
		lines.push('The workflow builds for ' + (base || '/') + '. --base changes site links only.');
		if (known && base !== known.expected)
			lines.push(
				'This differs from the default Pages path. Check your custom domain or omit --base.'
			);
	}
	if (dryRun)
		lines.push('Omit --dry-run to create a missing workflow. Merge any conflict manually.');
	if (bookmarks.length)
		lines.push('Use public bookmarks only. Queries and fragments appear in the workflow and logs.');
	lines.push(
		'1. Open Settings → Pages → Build and deployment and select GitHub Actions as the source.' +
			(project && '\n   ' + project + '/settings/pages'),
		'2. Review .github/workflows/deploy.yml and push it with your docs to main.',
		'3. Check build, deploy and verify in Actions → Deploy to GitHub Pages.' +
			(project && '\n   ' + project + '/actions/workflows/deploy.yml'),
		'4. Open the verified URL in the run summary. Check the latest public run and live site with',
		'   npx mark-static pages --repo ' + (known?.repo ?? 'OWNER/REPO') + bookmarkFlags(bookmarks),
		'   For a custom domain, add --url https://docs.example.org/.'
	);
	return lines.join('\n');
}

export async function setup(args) {
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		options: {
			'dry-run': { type: 'boolean' },
			repo: { type: 'string' },
			bookmark: { type: 'string', multiple: true, default: [] },
			base: { type: 'string' },
			config: { type: 'string' },
			'no-config': { type: 'boolean' }
		}
	});
	if (positionals.length > 2)
		throw new Error('Expected a provider and optional Markdown directory.');
	const [provider, directory] = positionals;
	if (values.repo !== undefined && provider !== 'github-pages')
		throw new Error('Use --repo only with setup github-pages.');
	if (values.config && values['no-config']) throw new Error('Choose --config or --no-config.');
	const root = await fs.realpath('.');
	const flags = [];
	if (directory) flags.push(await projectPath(root, directory, true));
	if (values.config) flags.push('--config', await projectPath(root, values.config, false));
	if (values['no-config']) flags.push('--no-config');
	const base = values.base?.replace(/\/$/, '');
	if (
		values.base?.includes('//') ||
		(base && (!/^\/[a-zA-Z0-9._/-]+$/.test(base) || /(?:^|\/)\.{1,2}(?:$|\/)/.test(base)))
	)
		throw new Error('Expected a path such as --base /my-docs.');
	const guide =
		provider === 'github-pages' &&
		pagesGuide(root, values.repo, base, values['dry-run'], values.bookmark);
	const output = await configureDeployment(root, provider, {
		args: flags,
		base,
		bookmarks: values.bookmark,
		dryRun: values['dry-run']
	});
	// Keep the dry-run workflow at the end so it can be copied as YAML.
	if (guide && values['dry-run']) console.log(guide + '\n');
	console.log(output);
	if (values['dry-run']) return;
	if (guide) console.log('\n' + guide);
	if (provider === 'netlify' || provider === 'vercel')
		console.log(
			`Connect this repository to ${provider === 'netlify' ? 'Netlify' : 'Vercel'} and use Node.js 24.`
		);
}
