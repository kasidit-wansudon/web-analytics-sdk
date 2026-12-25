import { createAnalytics } from './analytics.ts'

Object.assign(window, { Analytics: createAnalytics() })
