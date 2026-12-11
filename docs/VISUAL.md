# The visual check

A typecheck and a test suite pass happily on a page that renders nothing. The visual check is the part of StackWise's done check that looks: it starts the project's web app, opens each page in headless Chrome, and fails when a page doesn't load, throws, logs an error or shows nothing. Code: `src/local/visual.ts`.

## What fails a page

- The page answers HTTP 400 or more, or doesn't open at all.
- An uncaught error or an unhandled promise rejection.
- `console.error` from the app.
- The dev server's error overlay is up (Next.js, Vite, webpack).
- It shows nothing: no visible text or elements, or a screenshot that is one color (this catches CSS that hides the page and text the same color as its background).

Resources that fail to load (a missing image) are listed as warnings and never fail the check. A missing favicon isn't mentioned.

## Screenshots and change

Each page's screenshot goes to `.stackwise/visual/<page>.png`. When every page passes, the screenshots are kept as `<page>.last-good.png`, and the next run says how much of each page changed since (share of pixels). A change never fails the check on its own; the report gives both paths so the agent can open them with Read and decide whether the change was meant. Claude Code reads PNGs, so "look at the page" is part of its loop.

## When it runs

- **The done check** (the plugin's Stop hook) adds it after the typecheck, lint and test scripts when the project is a web app: a `dev` script and a framework among Next.js, Vite, Create React App, Astro, Nuxt, SvelteKit, Remix, Gatsby, Angular, Parcel or webpack-dev-server. Like the rest of the done check, it runs only when the session changed something.
- **A loop** runs it when its checks include `stackwise visual`; the runner and the hook replace that with the bundle's command.
- **By hand**: `node <plugin>/server/stackwise.mjs visual [folder]` prints the report and exits 1 on a failure.

## Settings

`.stackwise/visual.json` in the project, all optional:

```json
{ "pages": ["/", "/wrapped"], "command": "pnpm dev", "url": "http://localhost:3000", "readyTimeoutMs": 120000, "off": false }
```

- `pages`: paths to open (up to 12; default `/`).
- `command`: how to start the app (default: the `dev` script with the lockfile's package manager). StackWise sets `PORT` to a free port and reads the address the server prints.
- `url` alone, without `command`: check an app that is already running there.
- `STACKWISE_VISUAL=off` turns the visual check off; `STACKWISE_CHROME` points at a browser when Chrome, Chromium, Edge, Brave or Playwright's Chromium isn't found.

## How it talks to Chrome

Over the DevTools protocol with Node's own WebSocket (Node 22 or newer), so the check adds no dependency and fits in the plugin's one file. Each run uses a fresh temporary Chrome profile, at 1280 by 800, and stops the dev server's whole process group when it's done.

## Measured

`pnpm eval:visual` runs it on a small app with planted bugs (`src/local/visual-fixtures.ts`): an empty page, a render that throws, a late uncaught error, a logged error, an unhandled rejection, a 500, a 404, CSS that hides the page and invisible text, plus three healthy pages (one with a broken image, one that loads its data late). Results with the date are in [`evals/visual/results.md`](../evals/visual/results.md). The pages are small on purpose: this shows each kind of failure is seen, not how often each happens in real apps.

Checked by hand on 2026-12-11 against a real Next.js 16 app with a client component reading a field of `undefined`: the check failed that page in about 6 seconds with the HTTP 500, the TypeError and Next's error overlay, and its screenshot showed the overlay with the failing line. After the fix it passed and kept the last good screenshots, with no dev server left running.

## Limits

- It opens pages; it doesn't click through flows or sign in. Pages behind a login show the login page.
- It runs the app's dev server, so the app's own code runs, including calls the page makes to its services with whatever keys are in the project's env files. That is what the person's own `pnpm dev` does too.
- A page that is meant to be almost empty (a splash screen of one color) fails as blank; turn the check off for that page by leaving it out of `pages`.
- Pixel change is a hint, not a verdict: fonts and animations move pixels too.
