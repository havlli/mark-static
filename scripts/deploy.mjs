import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { markdownExtension } from './content-paths.mjs';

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
	if (!managed && !standalone) {
		const { version } = JSON.parse(
			await fs.readFile(path.join(import.meta.dirname, '../package.json'), 'utf8')
		);
		return { build: [`npx --yes mark-static@${version} build`, ...args].join(' ') };
	}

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
		manager,
		pinned: !!pkg.packageManager,
		install: install[manager],
		check: standalone && pkg.scripts?.['docs:check'] ? run + ' docs:check' : null,
		build: standalone ? run + ' build' : [exec[manager] + ' mark-static build', ...args].join(' ')
	};
}

function pagesWorkflow(plan, base) {
	const { manager, pinned, install, check, build } = plan;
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
    runs-on: ubuntu-latest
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
        run: |
          ${build}
      - uses: actions/upload-pages-artifact@v5
        with:
          path: build

  deploy:
    needs: build
    runs-on: ubuntu-latest
    permissions:
      pages: write
      id-token: write
    environment:
      name: github-pages
      url: \${{ steps.deployment.outputs.page_url }}
    steps:
      - uses: actions/deploy-pages@v5
        id: deployment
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
	{ args = [], base, dryRun = false } = {}
) {
	if (!Object.hasOwn(deployTargets, provider))
		throw new Error('Choose a deployment target: ' + Object.keys(deployTargets).join(', '));
	const plan = await buildPlan(root, args);
	if (provider === 'github-pages')
		return writeIntegration(root, provider, pagesWorkflow(plan, base), dryRun);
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
		/[\r\n]|\$\{\{/.test(relative) ||
		!(directory
			? entry.isDirectory() || (entry.isFile() && markdownExtension.test(relative))
			: entry.isFile())
	)
		throw new Error('Use a path inside the deployment project.');
	const value = relative.startsWith('-') ? './' + relative : relative;
	return /^[a-zA-Z0-9._/-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'";
}

export async function setup(args) {
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		options: {
			'dry-run': { type: 'boolean' },
			base: { type: 'string' },
			config: { type: 'string' },
			'no-config': { type: 'boolean' }
		}
	});
	if (positionals.length > 2)
		throw new Error('Expected a provider and optional Markdown directory.');
	const [provider, directory] = positionals;
	if (values.config && values['no-config']) throw new Error('Choose --config or --no-config.');
	const root = await fs.realpath('.');
	const flags = [];
	if (directory) flags.push(await projectPath(root, directory, true));
	if (values.config) flags.push('--config', await projectPath(root, values.config, false));
	if (values['no-config']) flags.push('--no-config');
	const base = values.base?.replace(/\/+$/, '');
	if (base && (!/^\/[a-zA-Z0-9._/-]+$/.test(base) || /\/\/|(?:^|\/)\.{1,2}(?:$|\/)/.test(base)))
		throw new Error('Expected a path such as --base /my-docs.');
	const output = await configureDeployment(root, provider, {
		args: flags,
		base,
		dryRun: values['dry-run']
	});
	console.log(output);
	if (values['dry-run']) return;
	if (provider === 'github-pages')
		console.log('Select GitHub Actions as the Pages source, then push the workflow to main.');
	if (provider === 'netlify' || provider === 'vercel')
		console.log(
			`Connect this repository to ${provider === 'netlify' ? 'Netlify' : 'Vercel'} and use Node.js 24.`
		);
}
