// Tiny in-memory sliding-window limiter (same idea as the mobile backend).
// Counts reset when the server restarts; the database-backed OTP limits in
// otpController.js are the durable protection.
const windows = new Map()

export function rateAllowed(key, limit, periodMs) {
  const now = Date.now()
  const hits = (windows.get(key)?.hits ?? []).filter((at) => at > now - periodMs)
  if (hits.length >= limit) {
    windows.set(key, { hits, expiresAt: now + periodMs })
    return false
  }
  hits.push(now)
  windows.set(key, { hits, expiresAt: now + periodMs })
  if (windows.size > 5000) {
    for (const [storedKey, entry] of windows) {
      if (entry.expiresAt < now) windows.delete(storedKey)
    }
  }
  return true
}