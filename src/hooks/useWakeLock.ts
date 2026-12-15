import { useCallback, useEffect, useRef, useState } from 'react'

interface WakeLockSentinelLike {
  released: boolean
  release: () => Promise<void>
  addEventListener?: (type: string, listener: () => void) => void
}

export function useWakeLock(enabled: boolean) {
  const sentinelRef = useRef<WakeLockSentinelLike | null>(null)
  const [isSupported] = useState(
    () => typeof navigator !== 'undefined' && 'wakeLock' in navigator,
  )
  const [isActive, setIsActive] = useState(false)

  const requestWakeLock = useCallback(async () => {
    if (!enabled || !isSupported) return false
    try {
      const nav = navigator as unknown as {
        wakeLock: { request: (type: 'screen') => Promise<WakeLockSentinelLike> }
      }
      if (sentinelRef.current && !sentinelRef.current.released) {
        setIsActive(true)
        return true
      }
      const sentinel = await nav.wakeLock.request('screen')
      sentinelRef.current = sentinel
      setIsActive(true)
      sentinel.addEventListener?.('release', () => {
        setIsActive(false)
      })
      return true
    } catch {
      setIsActive(false)
      return false
    }
  }, [enabled, isSupported])

  useEffect(() => {
    if (!enabled) {
      void sentinelRef.current?.release().catch(() => {})
      sentinelRef.current = null
      setIsActive(false)
      return
    }

    void requestWakeLock()

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void requestWakeLock()
      }
    }
    document.addEventListener('visibilitychange', handleVisibility)

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility)
      void sentinelRef.current?.release().catch(() => {})
      sentinelRef.current = null
      setIsActive(false)
    }
  }, [enabled, requestWakeLock])

  return { isSupported, isActive, requestWakeLock }
}
