import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { URL } from 'node:url';
import { findAll, innerText } from 'domutils';
import { parseDocument } from 'htmlparser2';
import { currentHeading } from '../src/lib/shared/outline.js';
import { parseMarkdown } from '../src/lib/markdown/metadata.js';
import { enhanceCopy } from '../src/lib/markdown/copy.js';
import { messagesFor } from '../src/lib/messages.js';
import { prepareMarkdown, renderMarkdownContent } from '../src/lib/markdown/render-content.js';

const testPage = {
	assetsBase: '/content/Guides/Intro'
};

test('recovers single-line YAML labels without exposing metadata or changing the body', async () => {
	const body = '# Example\r\n\r\ntitle: body text\r\n\r\n---\r\nMore.';
	for (const title of [
		'{#if ...}',
		'{#each items as item, i}',
		'{@render ...}',
		'{let/const ...}',
		'{{ name }}',
		'bind:',
		'in: and out:',
		'Reactive $: statements',
		'@scope/package',
		'`inline # code`'
	]) {
		const markdown =
			'\uFEFF---\r\ntitle: ' + title + ' # note\r\ntags: [syntax, api]\r\n---\r\n' + body;
		assert.deepEqual(parseMarkdown(markdown), {
			data: { title, tags: ['syntax', 'api'] },
			content: body
		});
	}
	const html = await renderMarkdownContent('---\ntitle: {#if ...}\n---\n' + body, testPage);
	assert.match(html, /title: body text/);
	assert.doesNotMatch(html, /#if/);
});

test('keeps YAML structures, block scalars, comments and explicit JSON intact', () => {
	const { data } = parseMarkdown(
		[
			'---yaml',
			'title: API: "read" and "write" # internal',
			'description: >-',
			'  title: bind:',
			'  and more',
			'hero: { text: "Hello: world" }',
			'features:',
			'  - title: "{#each ...}"',
			'---',
			'Body'
		].join('\n')
	);
	assert.deepEqual(data, {
		title: 'API: "read" and "write"',
		description: 'title: bind: and more',
		hero: { text: 'Hello: world' },
		features: [{ title: '{#each ...}' }]
	});
	const json = { title: 'bind: # text', draft: false };
	assert.deepEqual(parseMarkdown('---json\n' + JSON.stringify(json) + '\n---\nBody'), {
		content: 'Body',
		data: json
	});
	assert.throws(() => parseMarkdown('---json\ntitle: bind:\n---\nBody'), SyntaxError);
});

test('renders markdown without exposing frontmatter', async () => {
	const html = await renderMarkdownContent(
		`---
title: Getting Started
description: Internal metadata.
---

# Getting Started

Body content.`,
		testPage
	);

	assert.match(html, /<h1 id="getting-started">Getting Started<\/h1>/);
	assert.match(html, /Body content/);
	assert.doesNotMatch(html, /title: Getting Started/);
	assert.doesNotMatch(html, /description: Internal metadata/);
});

test('rewrites local resource URLs and strips unsafe HTML attributes', async () => {
	const html = await renderMarkdownContent(
		`# Assets

![Architecture diagram](diagram.png)

[Home](/content)

<img src="raw.png" alt="Raw image" onerror="alert(1)">`,
		testPage,
		'/docs'
	);

	assert.match(html, /src="\/docs\/content\/Guides\/Intro\/diagram.png"/);
	assert.match(html, /href="\/docs\/content"/);
	assert.match(html, /src="\/docs\/content\/Guides\/Intro\/raw.png"/);
	assert.doesNotMatch(html, /onerror/);
	assert.match(html, /loading="lazy"/);
});

test('keeps escaped backticks outside bare URLs in table examples and prose', async () => {
	const html = await renderMarkdownContent(
		[
			'| Rule | Example |',
			'| --- | --- |',
			'| Prefix | Prefix(\\`referrer\\`, \\`http://example.com\\`) |',
			'',
			'See \\`https://example.org/a_(b)?q=1#part\\`, then \\`www.example.org\\`.',
			'',
			'`https://code.example.org` [Literal](https://example.org/%5C%60)'
		].join('\n'),
		testPage
	);
	assert.match(
		html,
		/Prefix\(`referrer`, `<a href="http:\/\/example.com"[^>]*>http:\/\/example.com<\/a>`\)/
	);
	assert.match(html, /href="https:\/\/example.org\/a_\(b\)\?q=1#part"[^>]*>[^<]+<\/a>`,/);
	assert.match(html, /`<a href="http:\/\/www.example.org"[^>]*>www.example.org<\/a>`\./);
	assert.match(html, /<code>https:\/\/code.example.org<\/code>/);
	assert.match(html, /href="https:\/\/example.org\/%5C%60"/);
});

test('preserves IPv6 hosts without unescaping URL paths or changing examples', async () => {
	const html = await renderMarkdownContent(
		[
			'[local](http://[::1]:8080/a[b]?q[]=1#part) <https://[::1]/>',
			'![image][ref]',
			'',
			'[ref]: https://[2001:db8::1]/image.png',
			'',
			'`https://[::1]` [encoded](https://example.org/%5B::1%5D)'
		].join('\n'),
		testPage
	);
	assert.ok(html.includes('href="http://[::1]:8080/a%5Bb%5D?q%5B%5D=1#part"'));
	assert.ok(html.includes('href="https://[::1]/"'));
	assert.ok(html.includes('src="https://[2001:db8::1]/image.png"'));
	assert.ok(html.includes('<code>https://[::1]</code>'));
	assert.ok(html.includes('href="https://example.org/%5B::1%5D"'));
});

test('footnotes preserve Markdown and give every reference a unique, collision-free backlink', async () => {
	const prepared = await prepareMarkdown(
		[
			'[^other]: OtherMarker',
			'# Notes[^café]',
			'<a name="fnref-1"></a>',
			'## Existing {#fn-1}',
			'Again[^CAFE\u0301][^other]. [Plain][ordinary]',
			'[^café]: First **marker**. [Guide](guide.md)\n\n    Second paragraph with `code`.\n\n    - A list item',
			'[ordinary]: page.md'
		].join('\r\n\r\n')
	);
	assert.deepEqual(prepared.footnoteIssues, []);
	assert.deepEqual(
		prepared.resources.map(({ url }) => url),
		['page.md', 'guide.md']
	);
	assert.deepEqual(prepared.headings[0], { depth: 1, title: 'Notes', id: 'notes' });
	const article = parseDocument(prepared.render([]));
	const refs = findAll((node) => node.attribs.role === 'doc-noteref', article.children);
	const backs = findAll((node) => node.attribs.role === 'doc-backlink', article.children);
	const ids = findAll((node) => node.attribs.id || node.attribs.name, article.children).map(
		({ attribs }) => attribs.id || attribs.name
	);
	assert.equal(new Set(ids).size, ids.length);
	assert.equal(refs.length, 3);
	assert.deepEqual(
		refs.map((ref) => ref.attribs.href),
		['#fn-1-1', '#fn-1-1', '#fn-2']
	);
	assert.deepEqual(
		backs.map((back) => back.attribs.href),
		refs.map((ref) => '#' + ref.attribs.id)
	);
	for (const { attribs } of [...refs, ...backs]) {
		assert.ok(prepared.anchors.has(attribs.href.slice(1)));
		assert.ok(attribs['aria-label']);
	}
	assert.match(
		prepared.sections.find(({ id }) => id === 'fn-1-1').text,
		/First marker\. Guide Second paragraph with code\. A list item/
	);
	assert.equal(prepared.sections.find(({ id }) => id === 'fn-2').text, 'OtherMarker');
});

test('footnotes keep escaped, linked, and code examples literal and sanitize every note body', async () => {
	const prepared = await prepareMarkdown(
		[
			'\\[^escaped] `[^code]` <code>[^inline]</code> [Link [^literal]](page.md) [^label](guide.md)',
			'~~~md\n[^fence]: Not a note\n[^fence]\n~~~',
			'    [^indented]: Not a note either',
			'See[^real].',
			'[^real]: [Unsafe](javascript:bad()) <img src="local.png" onerror="run()"> <script>run()</script>',
			'<span data-ms-footnote="forged">Kept</span>',
			'<div data-ms-footnote="another">Also kept</div>'
		].join('\n\n')
	);
	assert.deepEqual(prepared.footnoteIssues, []);
	const html = prepared.render([]);
	assert.equal(html.match(/role="doc-noteref"/g).length, 1);
	assert.match(html, /href="page.md">Link \[\^literal\]<\/a>/);
	assert.match(html, /href="guide.md">\^label<\/a>/);
	assert.match(innerText(parseDocument(html).children), /\[\^fence\]: Not a note/);
	assert.match(html, /\[\^indented\]: Not a note either/);
	assert.match(html, /Kept[\s\S]*Also kept/);
	assert.match(html, /src="local.png"/);
	assert.doesNotMatch(html, /data-ms-footnote|<script|javascript:|onerror|run\(\)/);
});

test('compact Docusaurus tab groups parse only complete panels and preserve surrounding text', async () => {
	const html = await renderMarkdownContent(
		[
			'<Tabs><TabItem value="a">Alpha **one**</TabItem><TabItem value="b">Beta</TabItem></Tabs>',
			'<Tabs>Before<TabItem value="a">Between</TabItem>After</Tabs>'
		].join('\n\n'),
		testPage
	);
	assert.equal(html.match(/data-ms-panel=/g).length, 2);
	assert.match(html, /Alpha <strong>one<\/strong>[\s\S]*Beta/);
	assert.match(html, /BeforeBetweenAfter/);
});

test('renders labeled code groups with highlighting, fallback labels and literal delimiters', async () => {
	const html = await renderMarkdownContent(
		[
			'::: code-group',
			'~~~~js [app.js (Node)]',
			'const n = 2;',
			'~~~~',
			'```text [R&D]',
			':::',
			'== Not a tab',
			'<Tabs>',
			'```',
			'~~~sh',
			'echo hello',
			'~~~',
			':::'
		].join('\r\n'),
		testPage
	);
	assert.equal(html.match(/data-ms-tabs/g).length, 1);
	assert.equal(html.match(/data-ms-panel=/g).length, 3);
	assert.match(html, /<strong>app\.js \(Node\)<\/strong>/);
	assert.match(html, /language-js.*hljs-keyword">const/);
	assert.match(html, /<strong>R&amp;D<\/strong>/);
	assert.match(html, /:::\n== Not a tab\n&lt;Tabs&gt;/);
	assert.match(html, /<strong>sh<\/strong>/);
	assert.doesNotMatch(html, /hidden|::: code-group/);
});

test('parses VuePress code blocks and Docusaurus tab values without running component code', async () => {
	const html = await renderMarkdownContent(
		[
			'<Column side="left">',
			'<code-group>',
			'<code-block title="JSON Schema" active>',
			'```json',
			'{"flag": true}',
			'```',
			'</code-block>',
			'</code-group>',
			'</Column>',
			'',
			"import Tabs from '@theme/Tabs'",
			"import TabItem from '@theme/TabItem'",
			'<Tabs defaultValue="b" groupId="install">',
			'<TabItem value="a" label="First" onClick={run()}>',
			'Hello **there**.',
			'</TabItem>',
			'<TabItem value="b" label="B & C">',
			':::warning[Check `this`]',
			'<img src="pic.png" onerror="run()">',
			':::',
			'</TabItem>',
			'</Tabs>'
		].join('\n'),
		testPage
	);
	assert.equal(html.match(/data-ms-tabs/g).length, 2);
	assert.match(html, /data-ms-panel="JSON Schema" data-ms-default="true"/);
	assert.match(html, /<code class="hljs language-json">/);
	assert.match(html, /data-ms-tabs="install"/);
	assert.match(html, /data-ms-panel="b" data-ms-default="true"/);
	assert.match(html, /<strong>B &amp; C<\/strong>/);
	assert.match(html, /Hello <strong>there<\/strong>/);
	assert.match(html, /data-ms-notice="warning"><strong>Check <code>this<\/code>/);
	assert.match(html, /src="\/content\/Guides\/Intro\/pic.png"/);
	assert.doesNotMatch(html, /@theme|onClick|onerror|run\(\)|<Tabs|<code-block/);
});

test('supports nested containers and GitHub alerts while preserving ordinary quotations', async () => {
	const html = await renderMarkdownContent(
		[
			':::: details View details',
			'::: tip **Start here**',
			'1. Read the guide',
			'2. Run the command',
			':::',
			'::::',
			'',
			'> [!IMPORTANT]',
			'> Use **local** files.',
			'>',
			'> Next paragraph.',
			'',
			'> An ordinary quote.',
			'',
			'> [!custom]',
			'> Unknown marker.',
			'',
			':::danger',
			'Missing closer.'
		].join('\n'),
		testPage
	);
	assert.match(html, /<details><summary>View details<\/summary><div data-ms-notice="tip">/);
	assert.match(html, /<strong>Start here<\/strong>/);
	assert.match(html, /<ol>[\s\S]*<li>Read the guide<\/li>/);
	assert.match(
		html,
		/data-ms-notice="important"><strong>Important<\/strong>\n<p>Use <strong>local<\/strong> files\.<\/p>\n<p>Next paragraph\.<\/p>/
	);
	assert.match(html, /<blockquote>\n<p>An ordinary quote\.<\/p>/);
	assert.match(html, /\[!custom\]/);
	assert.match(html, /:::danger\nMissing closer/);
});

test('does not turn code, escaped syntax or malformed heading IDs into controls or attributes', async () => {
	const html = await renderMarkdownContent(
		[
			'## Literal `{#sample}`',
			'## Escaped \\{#sample}',
			'## Bad {#sample" onclick="run()}',
			'',
			'~~~~md',
			'::: tabs',
			'== First',
			'# In code {#keep}',
			':::',
			'~~~~',
			'',
			'::: tabs',
			'@tab A <img src=x onerror=run()>',
			'[Unsafe](javascript:alert)',
			'@tab B',
			'<script>run()</script>',
			':::'
		].join('\n'),
		testPage
	);
	assert.equal(html.match(/data-ms-tabs/g).length, 1);
	assert.equal(html.match(/data-ms-panel=/g).length, 2);
	assert.match(html, /In code \{#keep\}/);
	assert.match(html, /<code>\{#sample\}<\/code>/);
	assert.match(html, /Escaped \{#sample\}/);
	assert.doesNotMatch(html, /id="sample"|<img|<script|href="javascript:| onclick="/);
});

test('preserves literal component bookmarks and formatted children without copying props', async () => {
	const html = await renderMarkdownContent(
		[
			'<Reference className="card" id = \'Net.v1:大小\' onClick="run()">**Size** [Help](#more)</Reference>',
			'<Anchor id="more" />',
			'<Outer id="outer"><Inner id="inner">Nested</Inner></Outer>',
			'<Badge id="note">Note <script>run()</script><img src="pic.png" onerror="run()"></Badge>'
		].join('\n\n'),
		testPage
	);
	assert.equal(parseDocument(html).children[0].children[0].attribs.id, 'Net.v1:大小');
	assert.match(html, /<strong>Size<\/strong> <a href="#more">Help<\/a><\/span>/);
	assert.match(html, /<span id="more"><\/span>/);
	assert.match(html, /<span id="outer"><span id="inner">Nested<\/span><\/span>/);
	assert.match(html, /<span id="note">Note <img src="\/content\/Guides\/Intro\/pic.png"/);
	assert.doesNotMatch(html, /className|onClick|onerror|run\(\)|<script|<Reference|<Badge/i);
});

test('ignores dynamic, ambiguous and example component IDs without claiming real anchors', async () => {
	const html = await renderMarkdownContent(
		[
			'<Reference id={compute()}>Expression</Reference>',
			'<Reference id="spread" {...props}>Spread</Reference>',
			'<Reference id="first" id="second">Conflicting</Reference>',
			'<Reference id="bad%id">Unsafe</Reference>',
			'<Reference id="two words">Invalid</Reference>',
			'<Reference id="ambiguous">One</Reference> <Field id="ambiguous">Two</Field>',
			'<Reference id="real">Component</Reference>',
			'## Real',
			'<Reference id="named">Name</Reference> <a name="named"></a>',
			'<reference id="lower">Unknown HTML</reference>',
			'<Script id="script">notVisible()</Script>',
			'<Input id="input" />',
			'<pre><Reference id="pre">Example</Reference></pre>',
			'<code><Reference id="code">Example</Reference></code>',
			'<!-- <Reference id="comment">Comment</Reference> -->',
			'`<Reference id="literal">Literal</Reference>`',
			'~~~mdx\n<Reference id="fenced">Fenced</Reference>\n~~~',
			'<Reference id="unclosed">Incomplete'
		].join('\n\n'),
		testPage
	);
	assert.deepEqual(
		[...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]),
		['real']
	);
	assert.match(html, /<h2 id="real">Real<\/h2>/);
	assert.match(html, /<a name="named">/);
	assert.match(html, /One Two/);
	assert.doesNotMatch(html, /notVisible/);
});

test('heading attributes cannot inject markup, swallow templates or alter literal examples', async () => {
	const html = await renderMarkdownContent(
		[
			'## Read {: #good .one onclick="alert(1)" style="display:none" title=\'a" onfocus="steal\' }',
			'## Two { #one #two }',
			'## Literal `{ #keep }`',
			'## Escaped \\{: #escaped }',
			'## Blocks {#each items as item}',
			'## Bad { #bad" onclick="run()" }',
			'',
			'~~~md',
			'# Example {: #no .foo }',
			'~~~'
		].join('\n'),
		testPage
	);
	assert.match(html, /<h2 id="good" title="a&quot; onfocus=&quot;steal" class="one">Read<\/h2>/);
	assert.doesNotMatch(
		html,
		/id="(?:one|two|escaped|bad|keep|no)"|<h2[^>]+ (?:style|onclick|onfocus)="/
	);
	assert.match(html, /Two \{ #one #two \}/);
	assert.match(html, /Blocks \{#each items as item\}/);
	assert.match(html, /Example \{: #no .foo \}/);
});

test('home labels stay plain text and invalid actions cannot add HTML, links or headings', async () => {
	const html = await renderMarkdownContent(
		[
			'---',
			'layout: home',
			'hero:',
			'  text: "Hello [label](other.md) {#forged}"',
			'  tagline: |',
			'    <script>bad()</script>',
			'    ## Hidden heading',
			'  image: { src: "data:text/html,test" }',
			'  actions:',
			'    - { text: "Start](other.md) [More", link: /guide }',
			'    - { text: Unsafe, link: "javascript:alert(1)" }',
			'    - { text: Host, link: "//example.org" }',
			'    - { text: Break, link: "/example>) [more](other.md" }',
			'    - { text: " ", link: "/empty" }',
			'features:',
			'  - title: "Literal *asterisks*"',
			'    details: "![image](other.png)"',
			'---'
		].join('\n'),
		testPage,
		'/manual'
	);
	assert.match(html, /Hello \[label\]\(other.md\) \{#forged\}/);
	assert.match(html, /href="\/manual\/guide"/);
	assert.equal(html.match(/<a /g).length, 1);
	assert.equal(html.match(/<h2 /g).length, 1);
	assert.doesNotMatch(html, /id="forged"|<em>|<img|<script|javascript:|example.org|empty/);
});

test('malformed, escaped and literal percent markers remain visible', async () => {
	const html = await renderMarkdownContent(
		[
			'## Text %{#middle}% in prose',
			'## Literal `%{#literal}%`',
			'## Escaped \\%{#escaped}%',
			'## Unsafe %{#id" onclick="run()}%',
			'## Missing %{#end}',
			'~~~md',
			'# Fenced %{#sample}%',
			'~~~'
		].join('\n'),
		testPage
	);
	assert.equal(html.match(/%\{#/g).length, 6);
	assert.doesNotMatch(html, /id="(?:middle|literal|escaped|end|sample)"| onclick="/);
});

test('renders slash notices, consecutive tabs and nested details without executing template syntax', async () => {
	const html = await renderMarkdownContent(
		[
			'/// note | **Setup**',
			'With a [link](https://example.com).',
			'///',
			'',
			'//// tab | Shell',
			'/// details | Read more',
			'First',
			'///',
			'////',
			'',
			'//// tab | Other <img src=x onerror=run()>',
			'Second',
			'////',
			'',
			'~~~md',
			'{{% note %}}',
			'/// warning',
			'{{% /note %}}',
			'~~~',
			'',
			'/// tip',
			'Unfinished'
		].join('\n'),
		testPage
	);
	assert.match(html, /data-ms-notice="note"><strong><strong>Setup/);
	assert.equal(html.match(/data-ms-tabs/g).length, 1);
	assert.equal(html.match(/data-ms-panel=/g).length, 2);
	assert.match(html, /<details><summary>Read more<\/summary>/);
	assert.match(html, /Other &lt;img/);
	assert.doesNotMatch(html, /<img|data-ms-notice="warning"/);
	assert.match(html, /\/\/\/ tip\nUnfinished/);
});

test('single-line Hugo notices can nest without bare paths closing their parent', async () => {
	const html = await renderMarkdownContent(
		[
			'{{< note >}}',
			'/note',
			'{{% tip title="Read" %}} Try **this**. {{% /tip %}}',
			'After',
			'{{< /note >}}'
		].join('\n'),
		testPage
	);
	assert.match(
		html,
		/data-ms-notice="note"[\s\S]*\/note[\s\S]*data-ms-notice="tip"><strong>Read<\/strong>/
	);
	assert.match(html, /Try <strong>this<\/strong>\./);
	assert.match(html, /After<\/p>\s*<\/div>/);
	assert.doesNotMatch(html, /\{\{/);
});
test('MkDocs and PyMdown preserve indented notice, tab and fence boundaries', async () => {
	const html = await renderMarkdownContent(
		[
			'# Examples',
			'',
			'???+ example "Run **locally**"',
			'',
			'    === "Shell"',
			'',
			'        ~~~sh',
			'        echo hello',
			'        ~~~',
			'',
			'    === "Other"',
			'',
			'        !!! warning "Review"',
			'',
			'            **Read** first.',
			'',
			'??? tip',
			'',
			'    An additional note.',
			'',
			'After both examples.',
			'',
			'~~~md',
			'!!! warning',
			'    Literal note.',
			'~~~',
			'',
			'Setext title',
			'===',
			'',
			'!!! note',
			'No indented body.'
		].join('\n'),
		testPage
	);
	assert.match(html, /<details open><summary>Run <strong>locally<\/strong><\/summary>/);
	assert.match(html, /data-ms-panel="Shell"/);
	assert.match(html, /data-ms-panel="Other"/);
	assert.match(html, /language-sh/);
	assert.match(html, /data-ms-notice="warning"><strong>Review<\/strong>\s*<p><strong>Read/);
	assert.match(
		html,
		/<details><summary>Tip<\/summary>[\s\S]*<\/details>\s*<p>After both examples\./
	);
	assert.match(html, /!!! warning/);
	assert.match(html, /<h1 id="setext-title">Setext title<\/h1>/);
	assert.match(html, /!!! note\nNo indented body/);
});

test('the outline follows the reading position in both directions and reaches a short final section', () => {
	const entries = [56, 320, 560, 1300, 1700].map((top, index) => ({ index, top }));
	const active = (scroll, height = 800) =>
		currentHeading(entries, scroll, height, 1800 - height)?.index;
	assert.equal(active(0), 0);
	assert.equal(active(195), 0);
	assert.equal(active(205), 1);
	assert.equal(active(450), 2);
	assert.equal(active(450, 400), 1);
	assert.equal(active(1000), 4);
	assert.equal(active(990), 2);
	assert.equal(active(0), 0);
	assert.equal(currentHeading([], 0, 800, 0), undefined);
});

test('the outline honors fragment links when headings share a clamped scroll position', () => {
	const entries = [{ top: 50 }, { top: 750 }, { top: 900 }];
	const [title, section, last] = entries;
	assert.equal(currentHeading(entries, 0, 1000, 0), title);
	assert.equal(currentHeading(entries, 0, 1000, 0, section), section);
	assert.equal(currentHeading(entries, 400, 600, 400, section), section);
	assert.equal(currentHeading(entries, 400, 600, 400, title), last);
	assert.equal(currentHeading(entries, 40, 600, 400, last), title);
	const adjacent = [{ top: 200 }, { top: 250 }];
	assert.equal(currentHeading(adjacent, 168, 800, 900, adjacent[0], 32), adjacent[0]);
	assert.equal(currentHeading(adjacent, 185, 800, 900, adjacent[0], 32), adjacent[1]);
});

test('the default light and dark themes keep small text readable on selected rows', async () => {
	const theme = await readFile(new URL('../src/theme.css', import.meta.url), 'utf8');
	const colors = (name) =>
		[...theme.matchAll(new RegExp('--ms-' + name + ': #([a-f0-9]{6});', 'g'))].map(([, hex]) =>
			hex.match(/../g).map((pair) => Number.parseInt(pair, 16) / 255)
		);
	function luminance(rgb) {
		const [r, g, b] = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
		return r * 0.2126 + g * 0.7152 + b * 0.0722;
	}

	const backgrounds = colors('page-bg');
	const accents = colors('accent');
	assert.equal(backgrounds.length, 2);
	assert.equal(accents.length, 2);
	for (const [mode, accent] of accents.entries()) {
		// Plain links, the current section and the current chapter.
		for (const amount of [0, 0.08, 0.1]) {
			const background = backgrounds[mode].map((v, i) => v * (1 - amount) + accent[i] * amount);
			const a = luminance(accent);
			const b = luminance(background);
			assert.ok((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5);
		}
	}
});

test('copy buttons are separate from examples, search and authored markup', async () => {
	const prepared = await prepareMarkdown(
		[
			'# Examples',
			'',
			'```js hl[2]',
			'  const a = 1;',
			'  if (a < 2) log(a);',
			'```',
			'',
			'<pre>plain</pre>',
			'<pre><code> </code></pre>',
			'<button class="ms-copy-code">Fake</button>',
			'<a href="#examples"><pre>linked</pre></a>'
		].join('\n')
	);
	const html = prepared.render(['#examples'], null, [], messagesFor({ locale: 'de' }));
	assert.equal(html.match(/<button /g)?.length, 2);
	assert.match(html, /ms-highlight/);
	assert.match(html, /<\/code><\/pre><button [^>]+aria-label="Code kopieren"/);
	assert.match(html, /<pre>plain<\/pre><button /);
	assert.doesNotMatch(JSON.stringify(prepared.sections), /Code kopieren|ms-copy-code/);
	assert.deepEqual(
		prepared.resources.map(({ url }) => url),
		['#examples']
	);
});

test('permalinks use final IDs outside linked headings without changing aliases or search', async () => {
	const prepared = await prepareMarkdown(
		[
			'# API',
			'## [Read & write](#api) {#Net.v1:大小}',
			'### Repeat',
			'### Repeat',
			'',
			'<h6 id="x&amp;%&quot;">A &quot;quote&quot;</h6>',
			'<pre><h3 id="literal">Literal</h3></pre>',
			'<a href="#api"><h4 id="linked">Linked</h4></a>'
		].join('\n')
	);
	const html = prepared.render(['#api', '#api'], null, [], messagesFor({ locale: 'de' }));
	assert.match(html, /<a href="#api">Read &amp; write<\/a><\/h2><a class="ms-heading-anchor"/);
	assert.match(html, /aria-label="Link zu Read &amp; write"/);
	assert.match(html, /class="ms-heading-alias" id="read-write"/);
	const links = findAll(
		(node) => node.attribs.class === 'ms-heading-anchor',
		parseDocument(html).children
	);
	assert.deepEqual(
		links.map((link) => decodeURIComponent(link.attribs.href.slice(1))),
		['api', 'Net.v1:大小', 'repeat', 'repeat-1', 'x&%"']
	);
	assert.doesNotMatch(JSON.stringify(prepared.sections), /Link zu|ms-heading-anchor/);
	assert.equal(prepared.resources.length, 2);
});

test('clipboard feedback waits for success, selects on failure and ignores stale writes', async () => {
	const messages = messagesFor({ locale: 'en' });
	const status = {};
	const pending = Promise.withResolvers();
	const writes = [];
	const view = {
		navigator: {
			clipboard: {
				writeText: (text) => {
					writes.push(text);
					return pending.promise;
				}
			}
		},
		setTimeout: () => 1,
		clearTimeout() {}
	};
	let selected;
	const ownerDocument = {
		defaultView: view,
		createRange: () => ({
			selectNodeContents: (block) => {
				selected = block;
			}
		}),
		getSelection: () => ({ removeAllRanges() {}, addRange() {} })
	};
	const block = {
		ownerDocument,
		textContent: '  a < b\n\tline two  \n',
		querySelector: () => null
	};
	const button = {
		previousElementSibling: block,
		hidden: true,
		setAttribute(name) {
			this[name] = true;
		},
		removeAttribute(name) {
			delete this[name];
		}
	};
	const link = { ...button, tagName: 'A', href: 'https://example.org/book/install?x=3#part%3A1' };
	const article = {
		ownerDocument,
		querySelectorAll: (selector) => (selector.startsWith('button') ? [button] : [link]),
		addEventListener(event, fn) {
			this[event] = fn;
		},
		removeEventListener(event, fn) {
			assert.equal(this[event], fn);
			delete this[event];
		}
	};
	const destroy = enhanceCopy(article, status, messages);
	assert.equal(button.hidden, false);
	const event = { target: { closest: () => button } };
	const first = article.click(event);
	assert.deepEqual(writes, ['  a < b\n\tline two  ']);
	assert.equal(status.textContent, '');
	pending.resolve();
	await first;
	assert.equal(status.textContent, messages.codeCopied);
	assert.ok(button['data-copied']);
	const clickLink = { target: { closest: () => link }, button: 0 };
	await article.click({ ...clickLink, ctrlKey: true });
	await article.click({ ...clickLink, button: 1 });
	assert.equal(writes.length, 1);
	await article.click(clickLink);
	assert.equal(writes[1], link.href);
	assert.equal(status.textContent, messages.linkCopied);
	assert.equal(button['data-copied'], undefined);
	delete view.navigator.clipboard;
	await article.click(clickLink);
	assert.equal(status.textContent, messages.linkFallback);
	assert.equal(selected, undefined);
	await article.click(event);
	assert.equal(selected, block);
	assert.equal(status.textContent, messages.codeSelected);
	assert.equal(button['data-copied'], undefined);
	view.navigator.clipboard = { writeText: async () => {} };
	const last = article.click(event);
	destroy();
	await last;
	assert.equal(article.click, undefined);
	assert.equal(button.hidden, true);
	assert.equal(status.textContent, '');
});
