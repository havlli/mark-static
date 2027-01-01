#!/usr/bin/env node
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { deployTargets, setup } from './deploy.mjs';
import { migrationPresets } from './detect-import.mjs';

const execFileAsync = promisify(execFile);
const scriptPath = fileURLToPath(import.meta.url);
const projectRoot = path.resolve(path.dirname(scriptPath), '..');

const contentPresets = {
	minimal: 'One starter page with the basic authoring model.',
	basic: 'A small docs tree with guides and reference pages.',
	api: 'A starter API reference structure.'
};

const themePresets = {
	default: 'Warm light and dark documentation theme.',
	forest: 'Green accent preset.',
	mono: 'Neutral monochrome preset.'
};

const backgroundPresets = {
	aurora: 'Soft radial background.',
	grid: 'Subtle documentation grid.',
	none: 'No decorative background.'
};

const knownFlags = new Set([
	'background',
	'deploy',
	'description',
	'git',
	'gitCommit',
	'help',
	'install',
	'listPresets',
	'name',
	'noGit',
	'noGitCommit',
	'noInstall',
	'packageName',
	'preset',
	'target',
	'theme',
	'version',
	'yes'
]);

function colorEnabled() {
	if (process.env.NO_COLOR || process.env.TERM === 'dumb') return false;
	if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0') return true;
	return Boolean(process.stdout.isTTY);
}

const useColor = colorEnabled();

function ansi(code, text) {
	return useColor ? `\u001b[${code}m${text}\u001b[0m` : text;
}

const ui = {
	bold: (text) => ansi(1, text),
	dim: (text) => ansi(2, text),
	cyan: (text) => ansi(36, text),
	green: (text) => ansi(32, text),
	yellow: (text) => ansi(33, text)
};

function printIntro(version) {
	console.log(`\n${ui.cyan(ui.bold('mark-static'))} ${ui.dim(`v${version}`)}`);
	console.log(ui.dim('Create a static documentation site from your Markdown folders.'));
}

function promptLabel(question) {
	return `${ui.cyan('?')} ${ui.bold(question)}`;
}

function logStep(message) {
	console.log(`${ui.cyan('>')} ${message}`);
}

function logSuccess(message) {
	console.log(`${ui.green('OK')} ${message}`);
}

function formatValue(value) {
	return ui.cyan(String(value));
}

function yesNo(value) {
	return value ? 'yes' : 'no';
}

function printSummary(rows) {
	const labelWidth = Math.max(...rows.map(([label]) => label.length));
	console.log(`\n${ui.bold('Project summary')}`);
	for (const [label, value] of rows) {
		console.log(`  ${ui.dim(label.padEnd(labelWidth))}  ${formatValue(value)}`);
	}
}

function parseArgs(argv) {
	const args = [...argv];
	const command = args[0] === 'init' || args[0] === 'create' ? args.shift() : 'create';

	const flags = {};
	const positional = [];

	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];

		if (arg === '-h') {
			flags.help = true;
			continue;
		}

		if (arg === '-v') {
			flags.version = true;
			continue;
		}

		if (!arg.startsWith('--')) {
			positional.push(arg);
			continue;
		}

		const [rawName, inlineValue] = arg.slice(2).split('=');
		const name = rawName.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());

		if (inlineValue !== undefined) {
			flags[name] = inlineValue;
		} else if (args[index + 1] && !args[index + 1].startsWith('--')) {
			flags[name] = args[index + 1];
			index += 1;
		} else {
			flags[name] = true;
		}
	}

	return { command, flags, positional };
}

function assertKnownFlags(flags) {
	const unknownFlags = Object.keys(flags).filter((flag) => !knownFlags.has(flag));

	if (unknownFlags.length > 0) {
		throw new Error(
			`Unknown option: --${unknownFlags[0].replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`
		);
	}
}

function formatChoices(choices) {
	return Object.entries(choices)
		.map(([key, description]) => `  ${ui.cyan(key.padEnd(14))} ${description}`)
		.join('\n');
}

function helpText() {
	return `Usage:
  mark-static                         Choose a source interactively
  mark-static dev [directory|file.md] [--port 5173] [--host localhost]
  mark-static build [directory|file.md] [--out-dir directory] [--base /docs] [--site-url https://example.org/docs/]
                     [--strict | --review [--serve] [--website https://docs.example.org/] [--sitemap sitemap.xml]]
  mark-static publish [directory|file.md] [--zip site.zip | --site id | --new | --update] [--dry-run | --yes]
  mark-static check [directory|file.md]
  mark-static sources
  mark-static import https://... --out-dir project [--ref branch --path docs | --max-pages 25]\n                     [--resumable | --resume-from directory] [--json]
  mark-static import <file.html|folder> --html --out-dir project [--max-pages 25] [--json]
  mark-static import [directory|file.md] [--guide] [--accept-repair id] [--dry-run | --write]
                     [--preset ${Object.keys(migrationPresets).join('|')}]
                     [--sitemap sitemap.xml] [--accept-redirects]
                     [--repository directory] [--repository-path subdirectory]
                     [--static-mdx] [--generated-docs directory] [--verify-api https://host]
                     [--accept-external-links] [--repair-link id=destination]
                     [--repair-group id=destination] [--review-file file] [--json]
                     [--website https://docs.example.org/] [--verify-website]
  mark-static preview [directory|file.md] [--out-dir directory] [--port number] [--host localhost] [--legacy]
  mark-static preview --review [--out-dir directory] [--port number] [--host localhost]
  mark-static migrate [project] [--dry-run | --apply | --rollback]
  mark-static override <header|sidebar|search> [--list]
  mark-static setup <github-pages|netlify|vercel|static> [directory|file.md] [--dry-run]
                    [--base /path] [--repo owner/name] [--bookmark '/old/#intro']
  mark-static pages [--repo owner/name] [--url https://docs.example.org/manual/]
                    [--bookmark '/old/?src=docs#intro'] [--json]
  mark-static eject <target> [--from directory] [--deploy target]
  mark-static export [directory] --out-dir <target>
  mark-static <directory> [options]
  mark-static create <directory> [options]
  mark-static init [directory] [options]

Commands:
  dev                Preview Markdown with live reload. Pass a .md or .markdown file for one page.
  sources            List possible documentation folders and file counts.
  publish            Build fresh production files for the domain root. --dry-run lists files.
                     --zip saves a local site. With NETLIFY_AUTH_TOKEN, confirm a public
                     Netlify deploy or pass --yes. Use --update for the saved site,
                     --new for another site or --site ID for a specific site.
                     Without a token, publish saves site.zip and explains how to upload it.
  build              Generate a site from a file or detected Markdown folder.
                     Production writes build/. Use --strict to fail on all check warnings.
                     Use --review for a shareable static preview in build-review/ with
                     unresolved targets marked and a mark-static-review.html report.
                     Add --serve to open a temporary local review without replacing either build.
                     Public builds include llms.txt and Markdown. Set --site-url or site.url
                     for absolute links and sitemap.xml.
                     Review output includes source filenames and unresolved destinations.
                     Inspect project options and local repairs together in Guided recovery.
                     Use --website to prefill the trusted HTTPS base in an automatic review.
                     Both support --name, --include-drafts, --theme, --background,
                     --config <file> and --no-config. Without a config, detect
                     common docs folders, GitHub links, images and example directories.
                     Preview, check and build repair missing titles, heading links,
                     images, repository examples and redirects in memory.
                     Use --no-config to skip detection, repairs and project code.
  check              Validate content, assets and links.
  import             Inspect local Markdown and suggest a config without running project code.
                     In an extracted reader project, recheck and reuse approved repairs.
                     Use --html for a local HTML, Notion or Confluence export folder.
                     Use --preset to find a local manual and get migration steps.
                     Pass a directory to select a specific manual or language.
                     Review old URLs with --sitemap and save --accept-redirects with --write.
                     An HTTPS source downloads a GitHub file, folder or public docs site
                     to a new project. Use --ref and --path for GitHub, --max-pages for sites.
                     Use --resumable to save downloaded public HTML and images if incomplete.
                     Use --resume-from <partial-directory> with the same website URL and a new output.
                     Inspect preserved edits and conflicts in the new import report.
                     Review missing or unexpanded content in contentIssues with --json.
                     Review automatic heading and API repairs in fragmentAliases.
                     Use --guide to review grouped issues and choose repairs in a terminal.
                     Review URL prefixes to remove or replace with a local folder.
                     Repeat --accept-repair <id> to recheck selected fixes without prompting.
                     Recheck a selection with --review-file mark-static-repairs.json.
                     Supply --website independently for website repairs. Use --json to list
                     candidates or add --verify-website to check selected pages, images
                     and downloads online in automatic batches of 32 destinations.
                     A failed check blocks --write. Use --json for websiteVerification.
                     Use --repair-link <id>=<destination> for an individual link or image.
                     Repeat --repair-group <id>=<destination> to fix shared destinations.
                     Only --write creates markstatic.config.js. Existing files are protected.
                     Use --accept-external-links to include reviewed HTTPS mappings.
                     Use --verify-api https://host to check suggested TypeDoc pages and anchors.
                     Use --generated-docs for rendered references and templates.
                     Use --static-mdx to include MDX as Markdown or --json for a full report.
  generate           Write the standalone content manifest.
  preview            Serve a saved build or start live preview if no build exists.
                     Pass a file, directory or --repository for live preview
                     with unresolved links and images marked, just like dev.
                     Use --review without a source directory to serve the saved review.
                     Use --legacy to try a standalone site live.
  migrate            Inspect a standalone site. Only --apply or --rollback writes changes.
                     Use --accept-customizations after reviewing app edits.
                     Use --package <tarball> for an unreleased local build.
  override           Create one editable Svelte wrapper in theme/components.
  pages              Check a public GitHub Pages deployment or an explicit HTTPS site.
                     Repeat --bookmark to verify historical links and heading fragments.
  setup              Generate deployment configuration in the current project.
                     For GitHub Pages, see the expected URL and setup steps even on
                     a dry run. --repo owner/name overrides the repository hint only.
                     Repeat --bookmark to verify public paths after each Pages deployment.
                     Use --base to override the deployment path, --config or
                     --no-config to choose which project settings to load.
  eject, export      Copy a managed site into an empty standalone SvelteKit project.
                     Supports --from, --config, --no-config, --name, --theme,
                     --background, --base and --deploy (defaults to static).
  create             Scaffold a new site in a target directory.
  init               Scaffold into the current empty directory by default.

Repository recovery (dev, preview, check, build, import, eject, export):
  From the original Git checkout, pass a copied folder to match unchanged pages.
  Keep local edits and recover examples, images, Python API source and GitHub links.
  --repository <directory>   Use a local checkout of the same release.
  --repository-path <path>   Select its original docs directory relative to the checkout.
  Managed commands require automatic detection. Use import to review an existing setup.

Scaffold options:
  --name <name>              Site name.
  --description <text>       Site description.
  --package-name <name>      Package name. Defaults to the target directory name.
  --preset <name>            Content preset: ${Object.keys(contentPresets).join(', ')}.
  --theme <name>             Theme preset: ${Object.keys(themePresets).join(', ')}.
  --background <name>        Background preset: ${Object.keys(backgroundPresets).join(', ')}.
  --deploy <target>          Deployment target: ${Object.keys(deployTargets).join(', ')}.
  --install, --no-install    Install dependencies after scaffolding. Defaults to no install.
  --git, --no-git            Initialize a Git repository after scaffolding. Defaults to no Git init.
  --git-commit, --no-git-commit
                              Create an initial commit after Git init. Defaults to no commit.
  --target <directory>       Target directory.
  --yes                      Use defaults for omitted options.
  --list-presets             Print available presets and exit.
  --version, -v              Print the package version and exit.
  --help, -h                 Print this help and exit.

Examples:
  mark-static dev
  mark-static dev README.md
  mark-static publish ./docs --zip site.zip
  mark-static build ./docs --review
  mark-static preview --review
  mark-static preview ./docs --repository ../upstream
  mark-static import --preset starlight --guide
  mark-static setup github-pages ./docs --repo acme/handbook --dry-run
  mark-static build ./docs --repository ../upstream --repository-path docs/en/docs
  mark-static my-docs
  mark-static init --name "Acme Docs"
  mark-static my-docs --yes --preset api --theme forest --deploy github-pages --install --git --git-commit`;
}

function listPresetsText() {
	return `Content presets:
${formatChoices(contentPresets)}

Migration presets (mark-static import --preset <name>):
${formatChoices(Object.fromEntries(Object.entries(migrationPresets).map(([id, preset]) => [id, preset.source])))}

Theme presets:
${formatChoices(themePresets)}

Background presets:
${formatChoices(backgroundPresets)}

Deployment targets:
${formatChoices(deployTargets)}`;
}

async function packageVersion() {
	const packageJson = JSON.parse(await fs.readFile(path.join(projectRoot, 'package.json'), 'utf8'));
	return packageJson.version;
}

function titleFromPackageName(value) {
	return value
		.split('-')
		.filter(Boolean)
		.map((word) => word[0].toUpperCase() + word.slice(1))
		.join(' ');
}

function assertChoice(value, choices, label) {
	if (!Object.hasOwn(choices, value)) {
		throw new Error(
			`Unknown ${label} "${value}". Choose one of: ${Object.keys(choices).join(', ')}`
		);
	}
}

async function askText(rl, question, fallback, interactive) {
	if (!interactive) return fallback;

	const answer = await rl.question(`${promptLabel(question)} ${ui.dim(`(${fallback})`)}: `);
	return answer.trim() || fallback;
}

async function askChoice(rl, question, choices, fallback, interactive) {
	if (!interactive) return fallback;

	const entries = Object.entries(choices);
	console.log(`\n${ui.bold(question)}`);
	entries.forEach(([key, description], index) => {
		const marker = key === fallback ? ui.green('*') : ' ';
		console.log(
			` ${marker} ${ui.cyan(String(index + 1).padStart(2))}. ${key} ${ui.dim(description)}`
		);
	});

	const answer = await rl.question(`${promptLabel('Choose')} ${ui.dim(`(${fallback})`)}: `);
	const trimmed = answer.trim();
	if (!trimmed) return fallback;

	const index = Number(trimmed);
	if (Number.isInteger(index) && index >= 1 && index <= entries.length) {
		return entries[index - 1][0];
	}

	assertChoice(trimmed, choices, question.toLowerCase());
	return trimmed;
}

async function askBoolean(rl, question, fallback, interactive) {
	if (!interactive) return fallback;

	const suffix = fallback ? 'Y/n' : 'y/N';
	const answer = await rl.question(`${promptLabel(question)} ${ui.dim(`(${suffix})`)}: `);
	const trimmed = answer.trim().toLowerCase();
	if (!trimmed) return fallback;

	if (trimmed === 'y' || trimmed === 'yes') return true;
	if (trimmed === 'n' || trimmed === 'no') return false;

	throw new Error(`Expected yes or no for "${question}".`);
}

function readBooleanFlag(value, flagName) {
	if (value === true) return true;
	if (value === false) return false;
	if (value === 'true') return true;
	if (value === 'false') return false;
	throw new Error(`Invalid value for ${formatFlagName(flagName)}: ${value}`);
}

function formatFlagName(flagName) {
	return `--${flagName.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
}

function booleanFlagPair(flags, positiveFlag, negativeFlag) {
	const positive = flags[positiveFlag];
	const negative = flags[negativeFlag];

	if (positive !== undefined && negative !== undefined) {
		throw new Error(
			`Cannot use ${formatFlagName(positiveFlag)} and ${formatFlagName(negativeFlag)} together.`
		);
	}

	if (positive !== undefined) return readBooleanFlag(positive, positiveFlag);
	if (negative !== undefined) return !readBooleanFlag(negative, negativeFlag);
	return undefined;
}

function createConfig({
	siteName,
	description,
	packageName,
	contentDir,
	themePreset,
	backgroundPreset,
	deployTarget
}) {
	const basePath = deployTarget === 'github-pages' ? `/${packageName}` : '';

	return {
		site: {
			name: siteName,
			description,
			docsLabel: 'Documentation',
			repositoryUrl: '',
			basePath,
			language: 'en'
		},
		content: {
			dir: contentDir
		},
		theme: {
			skeleton: 'wintry',
			preset: themePreset,
			background: backgroundPreset
		},
		homepage: {
			title: `${siteName} Documentation`,
			description,
			primaryLabel: 'Open documentation',
			secondaryLabel: 'View on GitHub'
		}
	};
}

async function runProjectCommand(command, args, targetDir, label) {
	try {
		await execFileAsync(command, args, {
			cwd: targetDir,
			env: process.env,
			maxBuffer: 1024 * 1024 * 8
		});
	} catch (error) {
		if (error.code === 'ENOENT') {
			throw new Error(`Could not run ${label}. Is "${command}" installed and on PATH?`, {
				cause: error
			});
		}

		const detail = [error.stderr, error.stdout].filter(Boolean).join('\n').trim();
		throw new Error(`Failed to run ${label}.${detail ? `\n${detail}` : ''}`, { cause: error });
	}
}

async function initializeGitRepository(targetDir) {
	await runProjectCommand('git', ['init'], targetDir, 'git init');
}

async function createInitialCommit(targetDir) {
	await runProjectCommand('git', ['add', '.'], targetDir, 'git add .');
	await runProjectCommand(
		'git',
		['commit', '-m', 'Initial documentation site'],
		targetDir,
		'git commit'
	);
}

async function installDependencies(targetDir) {
	await runProjectCommand('pnpm', ['install'], targetDir, 'pnpm install');
}

// Keep scaffolding explicit when the user already has documents. The chooser
// inventories filenames only. A preview can still use a trusted project config.
async function chooseSource(listOnly) {
	const { discoverInputs, formatInput } = await import('./detect-import.mjs');
	const { markdownExtension } = await import('./content-paths.mjs');
	const { instructionFile } = await import('../src/lib/visibility.js');
	const readme = /^readme\.(?:md|markdown)$/i;
	const choices = discoverInputs(process.cwd(), { samples: true });
	const files = [];
	let configured = false;
	for await (const entry of await fs.opendir('.')) {
		if (!entry.isFile() || entry.name.startsWith('.') || instructionFile.test(entry.name)) continue;
		if (entry.name === 'markstatic.config.js') configured = true;
		if (markdownExtension.test(entry.name) && (files.length < 20 || readme.test(entry.name)))
			files.push(entry.name);
	}
	const priority = (name) => (readme.test(name) ? 0 : 1);
	for (const name of files
		.sort((a, b) => priority(a) - priority(b) || a.localeCompare(b))
		.slice(0, 20))
		choices.push({ path: name, pages: 1 });
	if (configured) choices.unshift({ path: undefined });
	if (choices.length) {
		console.log('Choose a source to preview with npx mark-static dev <path>');
		choices.forEach((item, i) => {
			console.log(
				'  ' + (i + 1) + '. ' + (item.path ? formatInput(item) : 'Project configuration')
			);
			if (item.samples?.length) {
				const sample = item.samples.join(' · ').replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ');
				console.log('     ' + (sample.length > 110 ? sample.slice(0, 109) + '…' : sample));
			}
		});
	} else
		console.log(
			'Start with npx mark-static dev <file.md or folder> or npx mark-static create my-docs.'
		);
	if (listOnly) return;
	const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
	try {
		const answer = (
			await rl.question('Enter a number or path, or type create for a new project: ')
		).trim();
		if (!answer) return;
		if (answer === 'create') return ['create'];
		const picked = /^\d+$/.test(answer) ? choices[Number(answer) - 1] : { path: answer };
		if (!picked) throw new Error('Choose a listed source or type a path.');
		return picked.path ? ['dev', '--', picked.path] : ['dev'];
	} finally {
		rl.close();
	}
}

export async function scaffold(argv = process.argv.slice(2)) {
	if (!argv.length || (argv.length === 1 && argv[0] === 'sources')) {
		const next = await chooseSource(
			argv.length === 1 || !process.stdin.isTTY || !process.stdout.isTTY
		);
		if (!next) return;
		argv = next;
	}
	const [action, ...args] = argv;
	if (!args.some((arg) => ['--help', '-h', '-v', '--version'].includes(arg))) {
		if (action === 'sources')
			throw new Error('Run mark-static sources from your project directory without arguments.');
		if (action === 'setup') return setup(args);
		if (action === 'pages') return (await import('./pages.mjs')).pages(args);
		if (action === 'import' && /^https?:\/\//i.test(args[0]))
			return (await import('./remote-import.mjs')).remoteImport(args);
		if (
			action === 'import' &&
			(args.includes('--html') ||
				(/\.html?$/i.test(args[0]) && args.some((arg) => /^--out-dir(?:=|$)/.test(arg))))
		)
			return (await import('./remote-import.mjs')).localHtmlImport(args);
		if (action === 'import') return (await import('./import.mjs')).importDocs(args);
		if (action === 'publish') return (await import('./publish.mjs')).publish(args);
		if (action === 'eject' || action === 'export')
			return (await import('./standalone.mjs')).eject(args);
		if (action === 'migrate') return (await import('./migrate.mjs')).migrate(args);
		if (action === 'override') return (await import('./project.mjs')).override(args);
		if (['dev', 'build', 'check', 'generate', 'preview'].includes(action)) {
			return (await import('./run-site.mjs')).runSite(action, args);
		}
	}
	const { command, flags, positional } = parseArgs(argv);
	assertKnownFlags(flags);

	if (flags.help) {
		console.log(helpText());
		return;
	}

	if (flags.version) {
		console.log(await packageVersion());
		return;
	}

	if (flags.listPresets) {
		console.log(listPresetsText());
		return;
	}

	printIntro(await packageVersion());

	const { createStandalone, defaultContentDir } = await import('./standalone.mjs');
	const { slugify } = await import('./generate-content.mjs');
	const interactive = process.stdin.isTTY && process.stdout.isTTY && !flags.yes;
	const rl = interactive
		? readline.createInterface({ input: process.stdin, output: process.stdout })
		: null;
	const defaultTarget = command === 'init' ? '.' : 'my-docs';

	try {
		const targetInput =
			flags.target ||
			positional[0] ||
			(await askText(rl, 'Project directory', defaultTarget, interactive));
		const packageName = slugify(flags.packageName || path.basename(path.resolve(targetInput)));
		const siteName = await askText(
			rl,
			'Site name',
			flags.name || titleFromPackageName(packageName),
			interactive
		);
		const description = await askText(
			rl,
			'Site description',
			flags.description || `${siteName} documentation.`,
			interactive
		);
		const contentPreset = await askChoice(
			rl,
			'Content preset',
			contentPresets,
			flags.preset || 'basic',
			interactive
		);
		const themePreset = await askChoice(
			rl,
			'Theme preset',
			themePresets,
			flags.theme || 'default',
			interactive
		);
		const backgroundPreset = await askChoice(
			rl,
			'Background',
			backgroundPresets,
			flags.background || 'none',
			interactive
		);
		const deployTarget = await askChoice(
			rl,
			'Deployment target',
			deployTargets,
			flags.deploy || 'github-pages',
			interactive
		);
		const installChoice = booleanFlagPair(flags, 'install', 'noInstall');
		const gitChoice = booleanFlagPair(flags, 'git', 'noGit');
		const gitCommitChoice = booleanFlagPair(flags, 'gitCommit', 'noGitCommit');
		if (gitChoice === false && gitCommitChoice === true) {
			throw new Error('Cannot use --no-git and --git-commit together.');
		}
		const shouldInstall = await askBoolean(
			rl,
			'Install dependencies after scaffolding',
			installChoice ?? false,
			interactive && installChoice === undefined
		);
		const shouldInitializeGit = await askBoolean(
			rl,
			'Initialize a Git repository',
			gitChoice ?? gitCommitChoice === true,
			interactive && gitChoice === undefined && gitCommitChoice !== true
		);
		const shouldCreateInitialCommit = shouldInitializeGit
			? await askBoolean(
					rl,
					'Create an initial commit',
					gitCommitChoice ?? false,
					interactive && gitCommitChoice === undefined
				)
			: false;
		if (!shouldInitializeGit && gitCommitChoice === true) {
			throw new Error('Cannot create an initial commit without initializing Git.');
		}

		assertChoice(contentPreset, contentPresets, 'content preset');
		assertChoice(themePreset, themePresets, 'theme preset');
		assertChoice(backgroundPreset, backgroundPresets, 'background');
		assertChoice(deployTarget, deployTargets, 'deployment target');

		printSummary([
			['Site', siteName],
			['Preset', contentPreset],
			['Theme', themePreset],
			['Background', backgroundPreset],
			['Deploy', deployTarget],
			['Install', yesNo(shouldInstall)],
			['Git', yesNo(shouldInitializeGit)],
			['Commit', yesNo(shouldCreateInitialCommit)]
		]);

		const targetDir = path.resolve(targetInput);

		logStep('Writing project files');
		const config = createConfig({
			siteName,
			description,
			packageName,
			contentDir: defaultContentDir,
			themePreset,
			backgroundPreset,
			deployTarget
		});

		await createStandalone(targetDir, { config, packageName, deployTarget, contentPreset });
		logSuccess('Project files written.');

		if (shouldInitializeGit) {
			logStep('Initializing Git repository');
			await initializeGitRepository(targetDir);
			logSuccess('Git repository initialized.');
		}
		if (shouldInstall) {
			logStep('Installing dependencies');
			await installDependencies(targetDir);
			logSuccess('Dependencies installed.');
		}
		if (shouldCreateInitialCommit) {
			logStep('Creating initial commit');
			await createInitialCommit(targetDir);
			logSuccess('Initial commit created.');
		}

		console.log(`\nCreated ${ui.bold(siteName)} in ${formatValue(targetDir)}`);
		console.log(`\n${ui.bold('Next steps')}`);
		console.log(`  cd ${path.relative(process.cwd(), targetDir) || '.'}`);
		if (!shouldInstall) console.log('  pnpm install');
		console.log('  pnpm dev');
		if (deployTarget === 'github-pages')
			console.log(
				'\nFor the Pages URL and setup steps, run npx mark-static setup github-pages --dry-run --repo owner/name with your repository name.'
			);
		if (shouldInitializeGit && !shouldCreateInitialCommit) {
			console.log(
				`\n${ui.yellow('Tip')} Run git add . && git commit -m "Initial documentation site" when ready.`
			);
		}
	} finally {
		rl?.close();
	}
}

if (process.argv[1] && scriptPath === (await fs.realpath(process.argv[1]))) {
	scaffold().catch((error) => {
		console.error(error.message);
		process.exitCode = 1;
	});
}
