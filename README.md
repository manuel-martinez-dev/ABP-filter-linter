# ABP Filter Linter

VS Code extension that validates Adblock Plus filter syntax in `.txt` files.

## Installation

Search for **ABP Filter Linter** in the VS Code Extensions panel, or use Quick Open (`Ctrl+P`):

```
ext install manuel-martinez-dev.abp-filter-linter
```

Alternatively, build the package from a clone of the repository and install it manually:

```bash
npm ci
npx @vscode/vsce@3.9.2 package
code --install-extension abp-filter-linter-0.18.0.vsix
```

## Features

- Inline squiggles for invalid snippet/filter syntax
- Full line background highlight (red for errors, yellow for warnings)
- Typo detection with suggestions for snippet names
- Argument count, enum and format validation for all snippets
- Snippet argument checks that follow the snippet code: empty selectors, `$` options in simulate-mouse-event, replace-* needle tokens, `setConfigurable` values and value keyword typos
- Chromium partner pseudo-filters (`use-blob`, `use-debug`) recognised, with a warning that they have no effect in the Adblock Plus extension
- Network modifier compatibility checks, with options found the way Adblock Plus finds them
- Legacy option aliases (`background`, `xbl`, `dtd`) and `$webrtc`, which makes no rule in Chrome (MV3), flagged
- CSS selector validation for `##` rules
- CSS selector and ABP pseudo-class validation for `#?#` rules
- Action blocks (`{ … }`) checked against the Adblock Plus CSS allow-list, including the required space before `{`
- Copy-paste mangle detection: snippet calls pasted inside another call's arguments, and quotes opening or closing mid-argument
- Snippet exception (`#@$#`) validation: domain lists and command names, with a warning when an exception applies on every site. Arguments are left as written, since an exception must copy its target exactly
- Damaged content filter detection: broken or spaced-out separators (`#$#`, `##`, `#?#`, ...) that silently turn a snippet or hiding filter into a blocking filter, with a suggested repair
- Duplicate filter detection, including identical snippet calls repeated within one filter
- Only activates on `.txt` files

## Supported Filter Types

| Syntax | Type |
| -------- | ------ |
| `#$#` | Snippet filters |
| `#@$#` | Snippet exceptions |
| `##` | Element hiding |
| `#?#` | Extended selectors |
| `#@#` | Element hiding exceptions |
| `@@` | Exception/allowlist rules |
| `\|\|` | Network blocking rules |

## Commands

| Command | Description |
|---|---|
| `ABP Filter Linter: Lint Workspace .txt Files` | Scans all `.txt` files in the workspace and reports diagnostics in the Problems panel. Use this after opening a folder to lint files you haven't opened yet. |

Open files are linted automatically as you type.

## Development

```bash
npm install
npm run build
npm test
```

Press `F5` in VS Code to launch the Extension Development Host.

## Scope

ABP/AdBlock-only. No AdGuard or uBlock Origin syntax.
