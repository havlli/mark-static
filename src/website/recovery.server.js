import path from 'node:path';
import { collectReferences } from '../../scripts/automatic-repairs.mjs';
import { assertValid, compileDocs } from '../../scripts/compile-docs.mjs';
import { individualLinks, sourceAnchors } from '../../scripts/link-suggestions.mjs';

// Prerender the four possible selections. The example uses a reserved domain
// and a bundled illustration, so neither the build nor the reader contacts it.
export async function recoveryExample(rootDir) {
	const contentDir = path.join(rootDir, 'recovery');
	const options = { rootDir, contentDir, includeDrafts: false };
	const { evidence, hooks } = collectReferences();
	const review = await compileDocs({ ...options, ...hooks, preview: true });
	const links = individualLinks(
		contentDir,
		{ ...review, ...evidence },
		sourceAnchors(evidence),
		'https://trailbook.example/'
	);
	const link = links.find((item) => item.kind === 'link');
	const image = links.find((item) => item.kind === 'image');
	if (links.length !== 2 || !link?.suggestion?.destination || !image?.website?.to)
		throw new Error(
			'Expected a local page suggestion and a website image in the recovery example.'
		);

	const local = { source: link.source, kind: link.kind, from: link.url, to: link.suggestion.to };
	const hosted = { source: image.source, kind: image.kind, from: image.url, to: image.website.to };
	async function render(...linkRepairs) {
		const result = await compileDocs({
			...options,
			config: { linkRepairs },
			preview: linkRepairs.length < 2
		});
		assertValid([...result.reviewErrors, ...result.warnings]);
		if (result.errors.length !== 2 - linkRepairs.length)
			throw new Error('Unexpected issue count in the recovery example.');
		return result.html.get('/');
	}
	const [linkOnly, imageOnly, repaired] = await Promise.all([
		render(local),
		render(hosted),
		render(local, hosted)
	]);

	// Scope both pages to the demo. Avoid duplicating headings or exposing
	// intentional example issues as unresolved references on the public site.
	function article(html) {
		return html
			.replace(/<(\/?)h1\b/g, '<$1h3')
			.replaceAll(' id="', ' id="recovery-')
			.replaceAll('data-ms-unresolved=', 'data-example-issue=')
			.replaceAll('href="' + local.to + '"', 'href="#recovery-preview"')
			.replaceAll('href="/"', 'href="#recovery-preview"')
			.replace('src="' + hosted.to + '"', 'src="/content/alpine.svg"');
	}
	return {
		source: link.source,
		link: { from: local.from, to: link.suggestion.destination },
		image: { from: hosted.from, to: hosted.to },
		original: article(review.html.get('/')),
		linkOnly: article(linkOnly),
		imageOnly: article(imageOnly),
		repaired: article(repaired),
		destination: article(review.html.get(local.to))
	};
}
