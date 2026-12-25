import { createAnalytics } from './analytics.ts'

export { createAnalytics }
export type { Analytics, AnalyticsConfig, AutoTrack } from './analytics.ts'
export type { AnalyticsEvent, Payload } from './outbox.ts'

const analytics = createAnalytics()
export default analytics
