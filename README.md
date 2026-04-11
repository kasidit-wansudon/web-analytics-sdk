# web-analytics-sdk

Lightweight, privacy-first client-side analytics SDK. No cookies, no PII, GDPR-friendly. Auto-tracks page views, clicks, and scroll depth. Batch sends via Beacon API.

[![TypeScript](https://img.shields.io/badge/TypeScript-5-blue)](https://typescriptlang.org)
[![Size](https://img.shields.io/badge/minzipped-<3kb-green)](https://bundlephobia.com)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

## Features

- Zero cookies: session via `sessionStorage`, no localStorage PII
- Auto-track: page views, clicks (`data-track`), scroll depth
- SPA-aware: Vue Router and React Router integration
- Custom events: `analytics.track(event, props)`
- Batch sending with Beacon API (no blocking requests)
- Privacy-safe device fingerprint (screen size + UA hash only)
- Queue failed events and retry
- TypeScript types included
- < 3KB minzipped

## Installation

```bash
npm install @kasidit/web-analytics-sdk
```

Or via CDN:

```html
<script src="https://cdn.example.com/analytics.min.js"></script>
<script>Analytics.init({ endpoint: 'https://analytics.example.com/collect' })</script>
```

## Quick Start

```typescript
import Analytics from '@kasidit/web-analytics-sdk'

Analytics.init({
  endpoint: 'https://analytics.example.com/collect',
  appId: 'my-app',
  autoTrack: {
    pageViews: true,
    clicks: true,         // elements with data-track attribute
    scrollDepth: true,    // track 25%, 50%, 75%, 100%
  },
  batchSize: 10,
  batchInterval: 5000,    // ms: flush every 5 seconds
})
```

## Auto-Tracked Events

### Page View

Fires on every page load and SPA route change.

```json
{
  "event": "page_view",
  "url": "https://example.com/products",
  "referrer": "https://google.com",
  "title": "Products — My Shop"
}
```

### Click Tracking

```html
<!-- Add data-track attribute to any element -->
<button data-track="add_to_cart" data-track-product-id="123">
  Add to Cart
</button>
```

```json
{
  "event": "add_to_cart",
  "properties": { "product_id": "123" }
}
```

### Scroll Depth

```json
{ "event": "scroll_depth", "depth": 75, "url": "/blog/article" }
```

## Custom Events

```typescript
// Simple event
Analytics.track('purchase', {
  order_id: 'ORD-001',
  amount: 99.99,
  currency: 'USD',
})

// With user context (no PII — use anonymized IDs only)
Analytics.identify('user-hash-abc123', {
  plan: 'pro',
  country: 'TH',
})
```

## Vue Router Integration

```typescript
// main.ts
router.afterEach((to) => {
  Analytics.trackPageView(to.fullPath, to.meta.title as string)
})
```

## React Router Integration

```tsx
// App.tsx
const location = useLocation()
useEffect(() => {
  Analytics.trackPageView(location.pathname)
}, [location])
```

## SDK API

| Method | Description |
|--------|-------------|
| `Analytics.init(config)` | Initialize SDK |
| `Analytics.track(event, props?)` | Track custom event |
| `Analytics.trackPageView(url, title?)` | Manual page view |
| `Analytics.identify(anonId, traits?)` | Set user context |
| `Analytics.flush()` | Force send queued events |
| `Analytics.disable()` | Opt-out (stops all tracking) |
| `Analytics.enable()` | Re-enable after opt-out |

## Backend Ingest Endpoint

The SDK sends a POST request with this payload:

```json
{
  "app_id": "my-app",
  "session_id": "sess_abc123",
  "device_id": "dev_hash_xyz",
  "events": [
    {
      "event": "page_view",
      "url": "https://example.com/",
      "timestamp": "2026-04-11T10:00:00Z",
      "properties": {}
    }
  ]
}
```

## Backend Storage Schema

```sql
CREATE TABLE analytics_events (
    id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    app_id      VARCHAR(50)   NOT NULL,
    session_id  VARCHAR(100)  NOT NULL,
    device_id   VARCHAR(100),
    event       VARCHAR(100)  NOT NULL,
    url         VARCHAR(2000),
    properties  JSON,
    occurred_at DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_app_event (app_id, event),
    INDEX idx_session (session_id),
    INDEX idx_occurred_at (occurred_at)
) ENGINE=InnoDB;
```

## Related Projects

- [vue3-admin-kit](https://github.com/kasidit-wansudon/vue3-admin-kit)
- [react-dashboard-kit](https://github.com/kasidit-wansudon/react-dashboard-kit)

## License

MIT
