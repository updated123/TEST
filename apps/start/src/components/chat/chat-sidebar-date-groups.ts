export type ChatSidebarDateGroupKey =
  | 'today'
  | 'yesterday'
  | 'last_7_days'
  | 'last_30_days'
  | 'older'

/**
 * Normalizes a timestamp to the start of its local calendar day so bucket
 * boundaries follow the user's timezone instead of UTC midnight.
 */
function startOfLocalDay(timestamp: number): number | null {
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return null
  }

  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) {
    return null
  }

  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime()
}

/**
 * Converts a local calendar day into a stable integer bucket. Dividing the UTC
 * midnight for a local date by one day avoids DST skew when comparing dates
 * that straddle spring/fall clock changes.
 */
function localDayOrdinal(timestamp: number): number | null {
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return null
  }

  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) {
    return null
  }

  return Math.floor(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000,
  )
}

/**
 * Classifies thread update times into the rolling sidebar buckets used by the
 * chat history list. "Today" and "Yesterday" use local calendar-day boundaries
 * and the older groups should also follow local calendar-day boundaries so DST
 * changes do not misclassify threads near the 30-day cutoff.
 */
export function resolveChatSidebarDateGroup(
  timestamp: number,
  now = Date.now(),
): ChatSidebarDateGroupKey {
  const currentDayStart = startOfLocalDay(now)
  const targetDayStart = startOfLocalDay(timestamp)

  if (currentDayStart === null || targetDayStart === null) {
    return 'older'
  }

  const currentDayOrdinal = localDayOrdinal(now)
  const targetDayOrdinal = localDayOrdinal(timestamp)

  if (currentDayOrdinal === null || targetDayOrdinal === null) {
    return 'older'
  }

  const dayDifference = currentDayOrdinal - targetDayOrdinal

  if (dayDifference <= 0) {
    return 'today'
  }

  if (dayDifference === 1) {
    return 'yesterday'
  }

  if (dayDifference <= 7) {
    return 'last_7_days'
  }

  if (dayDifference <= 30) {
    return 'last_30_days'
  }

  return 'older'
}
