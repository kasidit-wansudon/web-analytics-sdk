# web-analytics-sdk

Counts page views, clicks and scroll depth on a website without cookies, without a device fingerprint and without user ids. No dependencies, and the script tag costs less than 3 KB gzipped (a test fails when it gets bigger).

An analytics script rarely collects personal data on purpose. It leaks in: a password-reset token in the URL, an e-mail address in a page title, a search term in the referrer, a login cookie that travels with the request. Closing those leaks is most of the work here.

## What leaves the browser

| | |
|---|---|
| URL | Origin and path. Query and `#fragment` are removed, except parameters you list. |
| Referrer | For other sites only the origin. |
| Texts (title, event names, properties, path) | E-mail addresses become `[email]`. Phone numbers with `+` and numbers of 13 digits or more (cards, national ids) become `[number]`, unless they are part of a longer code with letters. Cut at 200 characters. |
| Properties | Text, numbers and booleans. Objects and arrays are left out, because nobody checks what is inside. |
| Clicks | The `data-track` attributes, never the text of an element or the value of a field. |
| Request | `credentials: 'omit'` and no `Referer`. This is why it uses `fetch` with `keepalive` and not `navigator.sendBeacon`, which always sends the cookies of the endpoint. |
| Session id | Random, kept in `sessionStorage`, replaced after 30 minutes without an event. `session: false` sends none and stores nothing. |

Browsers that send Global Privacy Control or Do Not Track are not counted, unless the visitor agrees and you call `enable()`.

## Install

The package is not on npm. npm builds it from this repository, which needs Node 22.18 or newer:

```bash
npm install github:kasidit-wansudon/web-analytics-sdk
```

```ts
import Analytics from '@kasidit/web-analytics-sdk'

Analytics.init({
  endpoint: 'https://analytics.example.com/collect',
  appId: 'my-app',
  autoTrack: {
    pageViews: true,
    clicks: true, // elements with a data-track attribute
    scrollDepth: true, // 25, 50, 75 and 100 %
  },
  batchSize: 10,
  batchInterval: 5000, // milliseconds
})

Analytics.track('purchase', { amount: 99.99, currency: 'USD' })
```

Without a bundler, copy `dist/analytics.min.js` to your site. It sets `window.Analytics`.

## Try it

A small tea shop and a collector, on two ports, so that the browser treats them as different sites:

```bash
git clone https://github.com/kasidit-wansudon/web-analytics-sdk
cd web-analytics-sdk
npm install
npm run example
```

Open http://localhost:4310, click through the teas, then look at http://localhost:4310/report. The link to Sencha contains an e-mail address; the report does not.

## Automatic events

**`page_view`** with `title` and `referrer`. Fires on load, when a router changes the path, and when the back button brings a page out of the browser's cache. A change of only the query or the hash is not a view. A page that the browser loads in advance counts when it is shown.

**Clicks.** The attribute names the event, further attributes become properties:

```html
<button data-track="add_to_cart" data-track-product-id="123">Add to Cart</button>
<!-- { "event": "add_to_cart", "properties": { "product_id": "123" } } -->
```

**`scroll_depth`** with `depth`, each mark once per page view.

Vue Router and React Router need no integration while they use ordinary paths. If you want to pass a title of your own, call `trackPageView` from a router hook; the automatic event and yours are counted as one view.

```ts
router.afterEach((to) => Analytics.trackPageView(location.href, to.meta.title as string))
```

With hash URLs (`/#/teas`) switch the automatic views off, `autoTrack: { pageViews: false }`, and report `to.fullPath` instead of `location.href`.

## API

| | |
|---|---|
| `init(config)` | Starts. Everything called earlier is ignored, except `setContext`, `disable` and `enable`. |
| `track(event, props?)` | Custom event |
| `trackPageView(url, title?)` | Page view by hand |
| `setContext(props)` | Goes with every following event, for example `{ plan: 'pro' }` |
| `flush()` | Sends now |
| `disable()` / `enable()` | The visitor's choice. Kept in `localStorage`, holds for all tabs of the same origin. `disable()` also deletes the session id and what waits. |

More options for `init`:

| | Default | |
|---|---|---|
| `keepParams` | `[]` | Query parameters to keep, for example `['utm_source']` |
| `cleanPath` | | Function for the path, for example `/orders/4711` → `/orders/:id`. If it throws, the path is sent as `/[hidden]`. |
| `session` | `true` | |
| `respectSignals` | `true` | Global Privacy Control and Do Not Track |

`autoTrack` defaults to page views only. `createAnalytics()` gives you a second, separate instance.

## What the endpoint receives

A POST with JSON in the body. The content type is `text/plain`, because `application/json` would make the browser ask for permission first, and a closing page has no time for that.

```json
{
  "app_id": "my-app",
  "batch_id": "2690423811-1174098316-3801265077-915044628",
  "session_id": "1043887205-3382910046-77120953-2214600187",
  "sent_at": "2026-04-11T10:00:05.000Z",
  "dropped": 0,
  "events": [
    {
      "event": "page_view",
      "url": "https://example.com/products",
      "timestamp": "2026-04-11T10:00:00.000Z",
      "properties": { "referrer": "https://google.com", "title": "Products" }
    }
  ]
}
```

- An endpoint on another origin has to answer with `Access-Control-Allow-Origin`. Otherwise the browser hides the answer, and to the SDK that looks like no answer.
- No answer, 408, 425, 429 and 5xx: the batch is sent again with the same `batch_id`, after a pause that doubles up to 5 minutes, or after `Retry-After` (at most a day; it needs `Access-Control-Expose-Headers`). Store a `batch_id` once.
- Any other 4xx: the batch is thrown away.
- `dropped` tells you how many events were lost in the page since the last batch: refused ones, and the oldest when more than 1,000 events or 20 failed batches wait.
- `sent_at` comes from the same clock as the timestamps, so you can correct a wrong clock.

`collector/` does all this in one file with Node's built-in SQLite, and cleans the data a second time, because anybody can send to a public address. It writes down neither IP address nor user agent. It has no rate limit and no login: treat it as a starting point, not as a finished service.

## Limits

- The filters find patterns, not meaning. `track('signup', { name: 'Ann' })` is sent as it is, and so is a name in a page title or a path. There is no `identify()`, because an id of a person, even a hashed one, is personal data; do not rebuild it with `setContext`.
- Without `identify()` and without a fingerprint you can count visits, not people. A visitor who comes back tomorrow is a new one.
- Whether you need consent for the session id in `sessionStorage` depends on the law where your visitors are. This README cannot answer that; `session: false` avoids the question.
- Waiting events live in memory. If the tab is closed while the visitor is offline, they are gone.
- When a page is left, browsers accept 64 KiB in total. What does not fit is lost, unless the page comes back.
- Browsers without `fetch` `keepalive` (Firefox before 133) can lose the last events of a page.

## Tests

```bash
npm test              # Node's test runner, jsdom and a stopped clock; the collector over real HTTP
npm run test:chrome   # the example in Chrome or Chromium (CHROME_PATH=/path/to/chrome names one): cookies, page leave, offline, back/forward cache
```

Pages loaded in advance are only tested in jsdom. The browser checks also passed by hand in the Firefox 162 and WebKit 27.2 that come with Playwright, except for the back/forward cache, which those builds do not use. Playwright's `chrome-headless-shell` has none either, and `test:chrome` then says that it did not check it. Safari itself and phones have not been tested.

## License

[MIT](LICENSE)
