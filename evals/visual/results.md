# Visual check eval

Run 2026-12-11 with `pnpm eval:visual` (Google Chrome, 11.3s for 12 pages).

- Planted bugs caught: **9 of 9**
- Healthy pages wrongly failed: **0 of 3**

| Page | Planted bug | Check result | Caught by |
|---|---|---|---|
| `/clean` | none (healthy) | passed | - |
| `/broken-image` | none (healthy) | passed | - |
| `/slow-data` | none (healthy) | passed | - |
| `/blank` | renders an empty page | failed | blank |
| `/render-crash` | the render throws before anything shows | failed | blank, uncaught error |
| `/late-error` | an uncaught error after the page looks fine | failed | uncaught error |
| `/console-error` | the app logs an error (a failed data load) | failed | console.error |
| `/rejected-promise` | an unhandled promise rejection | failed | uncaught error |
| `/server-error` | the page answers 500 | failed | HTTP 500 |
| `/missing-route` | the route doesn't exist (404) | failed | HTTP 404 |
| `/hidden-body` | CSS hides the whole page | failed | blank |
| `/invisible-text` | text the same color as the background | failed | blank |

Each page is a bug that a typecheck and unit tests pass. The pages are small on purpose; this measures whether each kind of failure is seen, not how often it happens in real apps.
