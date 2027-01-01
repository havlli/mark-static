---
title: Markdown extensions
description: Group code examples, switch between tabs, highlight important notes and give headings stable links.
order: 3.5
---

# Markdown extensions

These examples work in an ordinary Markdown file. The same renderer runs during preview, validation, production builds and standalone exports.

## Footnotes

Add a marker like `[^backup]` after a sentence, then define the note on its own line. Try following this note to the end of the page and back.[^return]

[^return]: Use the return arrow to jump back to the sentence you were reading.

```md
Keep a copy of the old manual.[^backup]

[^backup]: Save the original Markdown and images together.
```

Reuse the label to cite the same note more than once. Each citation gets a separate return link.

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

## Template directives

Imported pages can keep Hugo notices, `tabs` with `tab` children and `steps` with `step` children. Use either `{{% … %}}` or `{{< … >}}` around each tag. Literal `ref` and `relref` destinations go through the same link checks as local pages.

{{% note %}}
This notice uses a Hugo shortcode. The link jumps to [file includes]({{< relref "#file-includes" >}}).
{{% /note %}}

```md
{{% note %}}
This notice uses a Hugo shortcode. The link jumps to [file includes]({{< relref "#file-includes" >}}).
{{% /note %}}
```

In a glossary folder, put `{{% glossary %}}` on its own in the landing page body. Each published Markdown file in the folder supplies a definition. A link such as `[categories](g)` can reach the entry titled **Category**. A real destination named `g` takes priority. Use `{{% glossary-term "code sample" %}}` to display a definition from `glossary/code-sample.md` or `quick-reference/glossary/code-sample.md`.

PyMdown slash blocks support notices, details and tabs. Close each block with the same number of slashes. Adjacent tabs form one group.

```md
/// tab | Preview
Run `npx mark-static dev`.
///

/// tab | Build
Run `npx mark-static build`.
///
```

## Python API directives

Use a mkdocstrings block to document a Python module, class, function, method or attribute. Put the qualified name on its own line. Indent settings by four spaces.

```md
# Client reference

## ::: acme.Client
    options:
        members: [connect, close]

[Connect to the server](#acme.Client.connect)
```

The example renders the class at level two and the two methods at level three in the requested order. Readers can search their signatures and descriptions. Use one to six hashes to set the root level. They override `heading_level` in the options. Children stop at level six. A plain block such as `::: acme.Client` also works with `heading_level`. Use `show_root_heading: false` to hide the root heading while keeping its anchor.

Use `members: false` to omit children. A module uses its `__all__` list when the compiler can resolve it. Literal constructor filters such as `filters: ["__init__"]` also work.

Run `npx mark-static import ./docs --json` to review `pythonPackages` and `apiRepairs`. For a copied folder, add `--repository ../upstream` to use a matching local checkout. To set the package location yourself, add `pythonPackages: { acme: '../src/acme' }` to your config. Paths start at the Markdown root.

### Package exports

Use `::: acme` to document a package without naming every class or function. When `acme/__init__.py` has no `__all__` or wildcard imports, the page includes public declarations and direct imports from local packages. For example, `from .client import Session as Client` gives the class the public anchor `acme.Client`. A guide can link to it through `[Client][acme.Client]` or `[Session][acme.client.Session]`.

Automatic discovery skips private, external and ambiguous imports. It recognizes the optional and lazy imports described below. Ordinary Python modules keep their own declarations. For a package that mixes named and wildcard imports, use `__all__` or `members: [Client]` to include specific named imports.

An export list controls which names appear and in what order. This example includes the exports from `acme.client` followed by `connect` and `close`.

```python
# acme/__init__.py
from . import client
from .client import *
from .helpers import connect, close

__all__ = [*client.__all__, "connect"]
__all__.append("close")
```

The compiler can combine literal lists and tuples, local sequences of names and imported export lists such as `from .client import __all__ as client_names`. It understands `+`, unpacking, `list()`, `tuple()`, `+=`, `append()` and `extend()`. It also recognizes simple comprehensions such as `[name for mod in (client, helpers) for name in mod.__all__]`. Preview tracks the files that supply these names.

Mark Static never calls Python helpers. For a package that uses `lcat` to combine `sys.modules` export lists, it can check names from a literal sequence of local wildcard imports. Each name still needs a unique declaration. Another wildcard import cannot rely on that helper's result. For other runtime expressions, use `members` or point a directive at the defining module.

### Re-exports across packages

A public package can expose a class from a companion package in the same checkout. For example, suppose `src/_acme/client.py` defines `Session` and the public package imports it under a different name.

```python
# src/acme/__init__.py
from _acme.client import Session as Client

__all__ = ["Client"]
```

Both `::: acme` and `::: acme.Client` use the signature and docstring from `Session`. Guides can link to the public anchor through `[Client][acme.Client]` or `[Session][_acme.client.Session]`. Intermediate names in a chain of re-exports also work when they lead to a unique destination.

Run `npx mark-static import ./docs --write` to save the detected roots. For a custom layout, set `pythonPackages: { acme: '../src/acme', _acme: '../src/_acme' }` in your config. Each path is relative to the Markdown folder. Only mapped packages can supply a cross-package import. The compiler never searches installed dependencies or runs Python.

Mark Static can also preserve a class declaration through assignments such as `Client = decorate(Client)` when the local helper returns its unchanged first parameter. It does not infer methods added at runtime. If several local implementations compete for a name, document the defining path directly.

### Optional imports

You can publish an optional backend’s API without installing its dependencies. In this example, `::: acme` and `::: acme.Cache` both use the signature and docstring from `acme/redis.py`.

```python
# acme/__init__.py
try:
    from .redis import RedisCache as Cache, RedisStore
except ImportError:
    Cache = RedisStore = None
```

Guides can link to `[Cache][acme.Cache]` or `[Cache][acme.redis.RedisCache]`. Mark Static also follows these names through local wildcard imports. Preview refreshes when the implementation changes.

Use a top-level `try` containing only imports and one `except` for `ImportError`, `ModuleNotFoundError` or a tuple of those exceptions. Leave out `else` and `finally` for automatic discovery.

- The handler can use `pass`, assign `None` or `...`, or call a placeholder helper such as `get_placeholder_class(error)` with the caught exception as its only argument. Mark Static recognizes the word `placeholder` in the helper’s name and never calls it. These assignments can also stand in for functions or classes declared earlier in the file.
- For an external import, a handler with one matching local class, function or named import can supply the backport’s documentation. For example, a local `class nullcontext` in the handler for `from contextlib import nullcontext` supplies the class reference.
- The reference describes the available local source. It cannot tell which dependencies a reader has installed. When two local implementations compete, use the defining path to select one explicitly.

### Lazy imports and conditional exports

If a package loads its API on demand, Mark Static can read the imports it would use for eager loading. In this example, `::: acme` publishes `acme.Client` with the signature and docstring of `Session`. Guides can link to either name. Preview tracks changes in `acme/client.py`.

```python
# acme/__init__.py
from typing import TYPE_CHECKING
from ._lazy import install_lazy_importer

if TYPE_CHECKING or not install_lazy_importer():
    from .client import Session as Client
```

The compiler reads direct named imports under this guard without calling the installer. Use a no-argument helper and a single branch. A plain `if TYPE_CHECKING:` import can supply an explicit reference but does not add a name to automatic package listings on its own.

Mark Static also recognizes a module-level `__getattr__` that tests the requested name against a string and returns one local import. Each `if` or `elif` arm must follow this form.

```python
def __getattr__(name):
    if name == "Client":
        from .client import Session
        return Session
    raise AttributeError(name)
```

For separate type stubs and runtime implementations, Mark Static reads declarations and export lists under `if not TYPE_CHECKING:` or in the `else` branch after type stubs. It also recognizes `typing.TYPE_CHECKING`, a version check such as `sys.version_info >= (3, 11) and TYPE_CHECKING` and a runtime alias such as `run = _run` for an earlier local function. A type-checking branch with direct imports retains its explicit import paths.

The compiler never chooses a platform or runs a loader. For a computed lookup or competing implementations, document the defining path such as `::: acme.client.Session`. A published declaration describes the source and does not guarantee availability in every Python environment.

### Wildcard re-exports

Use `::: acme` to list the package's public declarations and wildcard exports. In this example the compiler finds both `Client` and `ConnectionError` without an `__all__` list in any file.

```python
# acme/__init__.py
from .api import *
from .errors import *

# acme/api/__init__.py
from ..client import Session as Client

# acme/client.py
class Session:
    def connect(self):
        """Connect to the service."""

# acme/errors.py
class ConnectionError(Exception):
    pass
```

To document just the client, use `::: acme.Client`. The compiler follows the wildcard import through `acme.api` to the class named `Session` in `acme/client.py`. It can rule out `acme.errors` because that module declares only `ConnectionError`.

The page keeps the public anchor `acme.Client.connect`. Guides can use `[Connect][acme.Client.connect]`, `[Connect][acme.api.Client.connect]` or `[Connect][acme.client.Session.connect]`. A page documenting the exact name takes precedence. If multiple pages re-export the same name, link to the public name you want.

The compiler follows up to 12 named and wildcard imports in a chain, including hops between local packages. It reads imports in a simple `TYPE_CHECKING` block and never executes Python.

- Each wildcard import respects the source's resolved `__all__` list or tuple. A tuple without parentheses, such as `__all__ = "Client",`, controls wildcard exports while preserving the source module's own declaration listing.
- A platform-dependent wildcard import can block a conflicting name. If every possible source has a complete local `__all__` list that excludes `Client`, Mark Static can still document `Client` from another import. The platform-specific names stay out of automatic listings.
- Without `__all__`, wildcard imports can supply names that start with a letter. The compiler tracks the names bound by imports, definitions, assignments and import exception handlers. For example, `reader, writer = make_pair()` reserves both names and leaves `Client` available from another module. Mark Static never evaluates the expression.
- If two modules re-export the same declaration, both paths can link to the public anchor. Two separate classes named `Client` remain ambiguous even when they have identical signatures. A conditional assignment to `Client` can also prevent a match. Dynamic namespace writes such as `globals().update(values)` can prevent the compiler from ruling out a competing source.
- Automatic listings skip ambiguous names. Use `members: [Client]` to limit the page and report a missing or ambiguous member during validation. This also lets you request specific names when the package computes its own export list.
- With `show_submodules: true`, a public submodule takes precedence over an inferred export with the same name. Automatic discovery considers up to 2,048 candidate names per module. For larger packages, select members or split the reference across pages.
- If the chain is cyclic, a source is missing, a wildcard source needs runtime code to determine its exports or two sources compete for the same name, use the defining path such as `::: acme.client.Session`.

### Document inherited members

By default a class directive shows the class's own declarations. Add `inherited_members: true` to include methods, properties, attributes and nested classes from local base classes. On a module directive, this applies to each class the page renders.

```python
# acme/__init__.py
from .base import Connection

class Client(Connection):
    def send(self, message: str):
        """Send a message."""

# acme/base.py
class Connection:
    def close(self):
        """Close the connection."""
```

```md
## ::: acme.Client
    options:
        inherited_members: true
        summary: true

[Close the connection][acme.Client.close]
```

The summary and guide link point to `acme.Client.close`. Readers can find the inherited signature and docstring in search. To give the method its own page, use `::: acme.Client.close` directly.

- Use `inherited_members: [close]` to add specific names to the declared members. Explicitly named inherited members bypass filters.
- Use `members: false` with `inherited_members: true` to show only inherited members. To mix selected names in a specific order, use `members: [close, send]` with `inherited_members: true`.
- Use `filters: ["!^_"]` on the class to omit underscore names. Automatic inheritance includes documented double-underscore names, even when Python applies name mangling.

The compiler follows local imports and re-exports, including generic bases such as `Connection[T]`. Subclass declarations take precedence. For multiple inheritance, Python's C3 method resolution order determines which local base supplies each member. The compiler considers up to 64 classes in one hierarchy. It skips external packages and never evaluates Python expressions. If the hierarchy contains a dynamic base, a missing local import, a cycle or inconsistent ordering, review `inherited_members` in the import report and supply matching generated Markdown if needed.

### Document nested classes

Public classes defined directly inside another class expand automatically. For example, `::: acme.Client` includes `Options` and its members for this declaration.

```python
class Client:
    class Options:
        timeout: int
        """Maximum wait in seconds."""

        def reset(self) -> None:
            """Restore the default timeout."""
```

To publish only selected members, put the options on the nested class directive.

```md
## ::: acme.Client.Options
    options:
        members: [timeout, reset]

[Reset the timeout][acme.Client.Options.reset]
```

Use `::: acme.Client.Options.timeout` to document a single field. Each member keeps its full path in links and search, including when you re-export the outer class under another name. The compiler follows up to 24 parts in a qualified name, including the module. It skips classes inside functions and control flow.

### Document special methods and attributes

Give a Python special method its own docstring. For an attribute, place the docstring immediately after the declaration.

```python
class Results:
    __match_args__ = ("items",)
    """Fields used for positional pattern matching."""

    def __iter__(self):
        """Yield results in the order they arrived."""
        return iter(self.items)
```

`::: acme.Results` includes both members in the reference and search. Use `[Iterate][acme.Results.__iter__]` to link to the method. The same rules apply to nested classes and classes exported under another name.

Automatic discovery requires exactly two underscores at each end of the name and a nonempty literal docstring. The compiler always includes declared `__init__` and `__call__` methods by default. To omit all underscore names, use `filters: ["!^_"]` on the class directive. To publish specific members, including an undocumented method, use a list such as `members: [__iter__, __len__]`.

Some libraries provide a signature only for type checkers. The compiler also looks for documented special members directly inside a class's `if TYPE_CHECKING:` or `if typing.TYPE_CHECKING:` block without an `elif` or `else` branch. Direct class and instance declarations take precedence. The compiler never evaluates the condition.

### Document instance attributes

The compiler finds fields declared directly on the instance in `__init__`. Give the field a type annotation, a literal docstring immediately after the assignment, or both.

```python
class Client:
    def __init__(self, region: str):
        self.region: str = region
        """Region used for new connections."""

        self.retries = 0
        """Number of retries since the last successful connection."""
```

In the `acme` package, `::: acme.Client` includes both fields. Use `members: [region]` to select one, or `::: acme.Client.region` to give it its own page. Link to it with `[Region][acme.Client.region]`. The name, annotation and description are searchable. The assigned expression stays out of the reference.

Class declarations, methods and properties take precedence. A constructor field can supply a missing annotation or description for a class attribute. Private names such as `_region` and `__region` stay hidden by default. The compiler skips chained assignments, unpacking, nested blocks and assignments in other methods. For an unannotated field without its own docstring, a class docstring's `Attributes` section can still provide a link target.

### Include Python submodules

For a package in `src/handlers/python/__init__.py`, use the full name `handlers.python`. The importer recognizes up to three namespace directories under `src/` without their own initializer. It also checks workspace projects such as `packages/client/pyproject.toml` with code in `packages/client/src/`. When multiple locations provide the same top-level name, choose one in `pythonPackages`.

```md
## ::: handlers.python
    options:
        show_submodules: true
        summary: { modules: true }
```

By default a package page shows its public API. With `show_submodules: true`, the compiler also visits public `.py` files and subpackages with `__init__.py` recursively. For example, `client.py` adds a section you can link to with `[Client][handlers.python.client]`. A callable class includes its `__call__` method. The compiler skips private module names beginning with an underscore, symlinks and nested checkouts.

Use `members: [client]` to select just that child, `filters: ["!^legacy"]` to skip names starting with `legacy`, or `members: false` to omit all children. Each submodule uses its own declarations and export list. Review missing exports and ambiguous names in `contentIssues`.

The compiler never imports Python packages. Docstrings support Markdown formatting. HTML stays escaped, ordinary URLs and images become labels, and include directives stay inert. Review signatures and docstrings before publishing.

This is a static subset of mkdocstrings. External base classes, runtime-generated objects, custom handlers and template styling can require the original generator. Supply its rendered Markdown from the same release with `--generated-docs ./generated`. The importer checks relative paths and surrounding text. For a directive that fills an entire page, the generated page needs a heading naming the same symbol. A replacement needs visible text or code beyond its headings. Changing the directive's level or settings invalidates a saved match.

### Large Python references

Generated modules use the same directives as handwritten Python. The compiler reads UTF-8 files up to 2 MiB each and up to 8 MiB of Python source per article. Multiple references to the same file count once. Files rejected for size use none of the remaining allowance.

One directive can render up to 2,048 declarations, including its root and nested members. All Python directives in an article share a limit of 6,291,456 UTF-16 code units of generated markup, including internal link markers. Ordinary file includes keep their own 1 MiB per file and 4 MiB per article limits.

If a directive exceeds the rendering limit, the page keeps earlier completed blocks and shows an unavailable reference in its place. The compiler counts work already done, so later directives can also run out of space. Use `members` to narrow the selection or put groups of declarations on separate pages.

```md
## ::: acme.schema

    options:
        members: [Chart, Axis, Legend]
```

Selecting members still requires reading their source files. If a single source file exceeds 2 MiB, split the generated module upstream or supply rendered Markdown with `--generated-docs`.

### Review API coverage

Check `contentIssues` in the import report and review the affected articles in preview.

- `api-reference` identifies an unavailable symbol, selected member or declared export. The `missing` list in `apiRepairs` names missing members of a partially rendered block.
- `api-limit` names the affected module or directive in `target` and the exceeded allowance in `limit`. Source limits are reported once per module on each page.
- `api-cross-reference` identifies a guide or docstring link with no unique published declaration. Check the source article, qualified target and occurrence count. Make sure the destination is included by the directive's `members` and `filters` settings.
- `api-option` flags settings the compiler could not apply. Use a boolean for `show_submodules` and a boolean or list of names for `inherited_members`. Check that the local base classes are available.
- `api-directive` identifies unexpanded syntax in the rendered article. Put a directive on its own line outside raw HTML. Wrap literal examples in code.
- `api-fence` identifies a possible directive inside an unclosed code fence. Close the example before the directive. Code stays literal, and the compiler never loads Python from a fenced directive.

Ordinary builds warn. Run `npx mark-static check` or `npx mark-static build --strict` to stop on warnings. A clean check cannot prove that a dynamic API matches the original site.

### Link to an API from a guide or docstring

Use the symbol's qualified name to link across pages without hardcoding the URL.

```md
Create a [`Client`][acme.Client], then [connect to the server][acme.Client.connect].
Call [`acme.Client.close`][] when you are done.
```

The compiler looks for the published Python declaration on the current page first, then for a unique destination in the same version and language. Direct declarations take precedence over re-exports. An explicit Markdown link definition still wins. Missing or ambiguous symbols keep their original syntax in a guide and their formatted label in a docstring.

If this edition uses a directive such as `::: acme.Client`, the compiler checks qualified references starting with `acme.`. For example, `members: false` can leave `[connect][acme.Client.connect]` without a destination. Include the method, give it its own directive or link directly to the intended page in your guide. A second page documenting the same name can also cause a warning. Code examples, references to unrelated packages and automatic links inferred from types stay optional.

Class bases and simple type annotations link through local declarations and explicit imports. In docstrings, short names can use the defining module's bindings. Google-style `Modules`, `Attributes` and argument sections can also link to published symbols. Public instance fields documented under `Attributes` can serve as targets even when they are assigned inside the constructor. Code examples stay literal.

To add a linked member list to a directive, set `summary: true` under `options`. To list only specific groups, set `summary: { classes: true, functions: true }`. The available groups are `modules`, `classes`, `functions` (including methods) and `attributes`. Only rendered members appear in the list.

(guide/myst)=
## MyST and Sphinx Markdown

Use MyST directly in Markdown. The note below uses a document title from another file and the next section's label.

```{note}
Start with {doc}`../Create-a-Site/content`. For a working example, see {ref}`guide/includes`.
```

````md
```{note}
Start with {doc}`../Create-a-Site/content`. For a working example, see {ref}`guide/includes`.
```

(guide/includes)=
## File includes
````

Put a label such as `(guide/includes)=` on its own line above a heading or paragraph. Link with `[examples](guide/includes)` or give a role an explicit caption such as `` {ref}`examples <guide/includes>` ``. Real page paths and assets take priority over bare Markdown labels. Keep names unique within each language and version.

For `{doc}`, omit the file extension or use the exact Markdown filename. A path beginning with `/` starts at the current language and version. Links follow the final page URL even when the slug or site base changes. The compiler can also read Sphinx's `` :doc:`intro` `` and `` :ref:`guide/includes` `` forms.

### Automatic link text and list tables

Leave the brackets empty to use the destination's title. For example, `[](guide/includes)` displays [](guide/includes). A label can also contain a colon, as in `(guide:steps)=`. A heading on the current page takes priority for `[](#heading-ids)`. You can link to a heading on another page with `[](install.md#tools)` or `<project:install.md#tools>`.

The link text updates in preview and search when the title changes. Write `[your own caption](guide/includes)` to keep the wording fixed. For a file without a title, such as a download, an empty link shows its destination.

Use a two-level bullet list for a `{list-table}`. Each outer bullet starts a row and each inner bullet starts a cell. In this example, `[](guide:topics)` links to [](guide:topics) using the table caption.

```{list-table} Documentation tasks
:name: guide:topics
:header-rows: 1
:stub-columns: 1

* - Task
  - Read
* - Start a project
  - [](../Create-a-Site/content.md)
* - Reuse a file
  - [](guide/includes)
* - Keep a bookmark stable
  - [](#heading-ids)
```

````md
```{list-table} Documentation tasks
:name: guide:topics
:header-rows: 1
:stub-columns: 1

* - Task
  - Read
* - Start a project
  - [](../Create-a-Site/content.md)
* - Reuse a file
  - [](guide/includes)
* - Keep a bookmark stable
  - [](#heading-ids)
```
````

`:header-rows:` sets the number of column header rows and `:stub-columns:` marks row headings. Both default to zero. Use `:widths: 1 2` for relative column widths, `:width: 100%` for the table width, or `:align: center` for placement. Indent extra paragraphs, nested lists and fenced examples under the cell text. Keep the same number of cells in every row. If a row is incomplete, the whole directive stays visible as code and the compiler reports it for review.

### Chapters and local outlines

Put a `{toctree}` on the homepage. Its local entries and their nested trees order the sidebar, breadcrumbs and article navigation. A `SUMMARY.md` or existing navigation configuration takes priority. Use `:hidden:` to keep the entries in navigation without displaying a second list in the article. Visible lists show direct entries. Use `{contents}` for links to headings in the current article.

````md
```{toctree}
:caption: Learn

First steps <getting_started>
guides/index
```

```{contents} In this section
:local:
:depth: 2
```
````

### Directives and local includes

Use backticks, tildes or colon fences. Put options before the body, one per line or in a flat block between `---` lines. Callouts such as `{warning}`, `{tip}` and `{admonition}` accept Markdown, including links. Use `:name:` for a label. The renderer also supports `{rubric}`, `{image}` and `{code-block}`.

Group adjacent `{tab}` blocks or put `{tab-item}` panels inside a longer `{tab-set}` fence. Give each panel a title after its directive. Use `{versionadded}`, `{versionchanged}`, `{deprecated}` or `{versionremoved}` followed by a version number for a release note. Inline roles can show a filename with `` {file}`config.ini` ``, a key with `` {kbd}`Enter` `` or a Python proposal with `` {pep}`440` ``.

````md
```{include} partials/install.markdown
:start-after: <!-- begin -->
:end-before: <!-- end -->
```

```{literalinclude} example.js
:language: javascript
:lines: 1-3
```
````

Include paths start beside the file that contains the directive. Use `:start-line:` and `:end-line:` for zero-based bounds with an exclusive end. The `:lines:` option on a literal include counts from one and includes both ends. A standalone export copies the complete referenced file. Check for private content outside the excerpt before sharing.

With a matching checkout, a page in `docs/` can include a recognized project document such as `../AUTHORS.md`, `../CHANGES.md` or `../LICENSE`. For a copy, pass `--repository ../upstream` and review `repositoryIncludes` before saving. Missing files get a placeholder. Hidden files, symlinks, arbitrary parent paths and remote includes are unavailable.

Run `npx mark-static import ./docs --json` and inspect `contentIssues` for `myst-label`, `myst-reference`, `myst-directive` and `myst-role`. For mixed projects, convert any required reStructuredText pages to Markdown or link to their published URLs. Replace generated targets such as Sphinx's `genindex` with real pages or links. Generate command output separately and include the result as text. The renderer leaves unsupported directives visible as code and never runs Python configuration, plugins from the imported Sphinx site or command directives. Use `build --strict` to block publication on warnings.

(guide/includes)=
## File includes

Keep a working example beside your article and include it on a separate line. This example reads `example.js` from the directory containing this page.

```md
{{#include example.js}}
```

{{#include example.js}}

The setting above lets a page in `docs/` read code from the project's `docs_src/` directory. Only map trusted folders. The importer can detect this layout and common mdBook example directories when you import the full checkout.

| Syntax | Result |
| --- | --- |
| `{{#include app.rs:2:5}}` | Lines 2 through 5, counting from 1 |
| `{{#include "my sample.rs":setup}}` | Lines between `ANCHOR: setup` and `ANCHOR_END: setup` |
| `{{#rustdoc_include app.rs:setup}}` | Rust excerpt with hidden lines omitted |
| `{{#playground app.rs}}` | Static Rust example |
| `{* docs_src/app.py hl[1,3:5] *}` | Highlight lines 1 and 3 through 5 in a Python example |
| `{{% include "/_common/intro.md" %}}` | Shared Markdown from the content root |

Use an mdBook include inside a language fence to display source verbatim. Use a Markdown fence to show the directive itself. Included Markdown can contain more includes. Nested mdBook paths start beside each included file. Links and images resolve from the article that displays them.

The renderer never runs included code. It indexes the visible excerpt for search and checks links in included Markdown. A missing file produces a warning and a visible placeholder. Run `npx mark-static check` before publishing. Standalone exports contain the entire referenced file, including lines outside the displayed excerpt.

### PyMdown snippets {: #pymdown-snippets }

Use a quoted path on its own line. The path starts at the Markdown root, even in a nested article. For a copied MkDocs folder, a leading `docs/` or `content/` can also refer to the Markdown root. A real directory or an explicit mapping takes priority.

````md
--8<-- "partials/intro.md"

??? example "Run the client"

    ```python
    --8<-- "examples/client.py:connect"
    ```
````

In `examples/client.py`, put `# --8<-- [start:connect]` and `# --8<-- [end:connect]` around the code you want to show. Readers see the selected lines without the markers. In a code fence the text keeps the fence language and indentation. Outside a fence, Markdown files can supply headings, links and further includes. Local SVG files appear as images.

To combine files, put one unquoted path per line between two markers. This example includes the first three lines of a file and the last two lines of the output.

```md
--8<--
examples/client.py:1:3
examples/client.output:-2:
--8<--
```

Ranges count from one and include both endpoints. Use `:4` to read from line four to the end or `:1:2,5:7` to combine ranges. Skip a file in a list with a leading semicolon. To show a literal directive, use a Markdown fence or prefix the marker with `;`.

#### Find example directories

Suppose a guide in `docs/source/guide` uses `--8<-- "python/guide/start.py:connect"`. Its examples live next to the guide in `docs/source/src/python`. Run the following from the checkout to inspect the proposed mapping.

```bash
npx mark-static import docs/source/guide --json
```

For a copied guide, run `npx mark-static import ./docs --repository ../upstream --repository-path docs/source/guide --json`. A copy with its own complete example directory keeps its local examples. The paths in `config.includeRoots` are relative to the Markdown folder. For the original guide, the mapping is

```js
export default {
	includeRoots: { python: '../src/python' }
};
```

Automatic detection checks conventional locations such as `snippets/python`, `examples/python` and the documentation tree's `src/python`. It checks every requested file, range and section for that prefix across published pages. Named sections need a unique pair of markers and a nonempty selection. A local `python/` entry or an explicit mapping takes priority. If several directories match, run `import` to see the choices and configure the intended folder.

Preview, check and build apply the mapping in memory when automatic detection is enabled. Run `import --write` to save a new configuration. The [content fidelity report](../Configuration-and-Theming/content.md#check-content-fidelity) flags missing and altered examples. A hidden setup cell containing only one fenced PyMdown directive stays out of the article and search. The compiler never executes it.

For an SVG snippet outside a fence, a path such as `docs/source/guide/images/chart.svg` can resolve to the local `images/chart.svg` when `site.repositoryPath` is `docs/source/guide`. The renderer uses an image element and keeps the SVG markup out of the article.

#### Share project documents

To share a project README and license with your documentation, use the filenames directly. For example, put the following in `docs/index.md`.

````md
--8<-- "README.md"

## License

```text
--8<-- "LICENSE"
```
````

Review `config.repositoryIncludes` with `npx mark-static import docs --json`. A separate local file takes priority. If the documentation is a copy, add `--repository ../upstream` to use a matching checkout. Included Markdown can also bring in relative images from the project root and its `assets/`, `images/`, `img/` and `media/` directories. The build embeds eligible project SVGs as image data URLs.

The example below displays the second line of the configuration file used earlier. Open the panel to see the result.

??? example "Show the include path"

    ```js
    --8<-- "1.Info/1.About-Project/Markdown-Extensions/example.js:2:2"
    ```

## Custom heading IDs {#heading-ids}

Keep inbound links stable when you rename a heading. The heading above uses this source.

```md
## Custom heading IDs {#heading-ids}

[Jump to this section](#heading-ids)
```

The suffix sets the fragment without changing the displayed title. IDs are case-sensitive and can contain letters, numbers, underscores, hyphens, periods and colons. The Docusaurus form `## Custom heading IDs {/* #heading-ids */}` works too. Put a space before the suffix. Wrap a literal marker in backticks to display it.

Translated pages can also use `## 安装 %{#install}%` or `## 如何安装？%{#install}%`. Both headings accept links to `#install`. A paired percent marker can follow the title directly and can include `≤` or `≥` in its ID.

Python-Markdown attribute lists can use spaces and an optional colon. The following heading is available at `#output_format`. Its title in search and navigation is **Output format**.

```md
### Output format {: #output_format .setting title="Output setting" }
```

Use `#id` or `id="id"` for the fragment and `.class` or `class="one two"` for CSS classes. The renderer also accepts `title`, `lang`, `dir` and `aria-label`. Event handlers and inline styles are excluded. You can link to a bold option name with an attached ID, for example `**prefix**{ #prefix }`.

A standalone line such as `{#old-name}` adds an anchor. Admonitions and details can also take a trailing ID, as in `::: warning Check first {#check-first}`.

Choose a distinct ID for each section. Automatic heading slugs skip explicit Markdown IDs. If two headings request the same ID, the first keeps it and the other gets a numeric suffix.
