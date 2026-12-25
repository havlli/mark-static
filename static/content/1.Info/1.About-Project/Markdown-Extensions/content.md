---
title: Markdown extensions
description: Group code examples, switch between tabs, highlight important notes and give headings stable links.
order: 3.5
---

# Markdown extensions

These examples work in an ordinary Markdown file. The same renderer runs during preview, validation, production builds and standalone exports.

## Code groups

Give readers a choice of package managers. Put a label in square brackets after each fence language.

::: code-group

```sh [npm]
npm install --save-dev mark-static
```

```sh [pnpm]
pnpm add -D mark-static
```

:::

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

Use backticks or tildes for the fences. A label can also be a filename such as `[src/app.js]`. Without a label, the tab shows the language or the example number.

## Tabs

Use tabs for alternatives that include paragraphs, lists, images or headings. Try this [link to the production command](#production-command) to open the second tab.

::: tabs
== Preview
Edit files in `docs/` while `npx mark-static dev` is running.

== Production
### Build the site {#production-command}

Run `npx mark-static build` and publish the resulting `build/` directory.
:::

```md
::: tabs
== Preview
Edit files in `docs/` while `npx mark-static dev` is running.

== Production
### Build the site {#production-command}

Run `npx mark-static build` and publish the resulting `build/` directory.
:::
```

Use the left and right arrow keys to switch tabs, or Home and End to jump to the first and last. Search and link checks include every panel. Without JavaScript, and when printing, readers get all examples with their labels.

For imported files, `=== Preview` and `@tab Preview` also start a tab. Use `::: tabs key:provider` to synchronize groups with matching tab labels on a page. Each panel can reuse headings from another panel. Heading IDs remain unique across the page.

Static Docusaurus `<Tabs>` and `<TabItem>` blocks and VuePress `<code-group>` and `<code-block>` blocks work with each tag on its own line. Use quoted values for `label`, `value`, `defaultValue`, `groupId` and VuePress `title`. Docusaurus groups with the same `groupId` on a page switch together when they share the selected value. JSX expressions and component imports never run.

## Admonitions

::: tip Before you publish
Run **`npx mark-static check`** to catch missing links and images.
:::

```md
::: tip Before you publish
Run **`npx mark-static check`** to catch missing links and images.
:::
```

Choose `note`, `info`, `tip`, `important`, `warning`, `caution` or `danger`. Omit the title to use the type as the label. Docusaurus titles such as `:::tip[Before you publish]` work too. Use `::: details More information` for a collapsible section.

GitHub alerts also work. Quote the marker and each line of the message.

> [!WARNING]
> Review the output before publishing a build that includes drafts.

```md
> [!WARNING]
> Review the output before publishing a build that includes drafts.
```

## Custom heading IDs {#heading-ids}

Keep inbound links stable when you rename a heading. The heading above uses this source.

```md
## Custom heading IDs {#heading-ids}

[Jump to this section](#heading-ids)
```

The suffix sets the fragment without changing the displayed title. IDs are case-sensitive and can contain letters, numbers, underscores, hyphens, periods and colons. The Docusaurus form `## Custom heading IDs {/* #heading-ids */}` works too. Put a space before the suffix. Wrap a literal marker in backticks to display it.

Translated pages can also use `## 安装 %{#install}%` or `## 如何安装？%{#install}%`. Both headings accept links to `#install`. A paired percent marker can follow the title directly and can include `≤` or `≥` in its ID.

A standalone line such as `{#old-name}` adds an anchor. Admonitions and details can also take a trailing ID, as in `::: warning Check first {#check-first}`.

Choose a distinct ID for each section. Automatic heading slugs skip explicit Markdown IDs. If two headings request the same ID, the first keeps it and the other gets a numeric suffix.
