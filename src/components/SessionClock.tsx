import { useEffect, useRef, useState } from 'react'
import { formatTime } from '../lib/engine'

export default function SessionClock() {
  const started = useRef(Date.now())
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    const id = window.setInterval(() => setElapsed(Math.floor((Date.now() - started.current) / 1000)), 1000)
    return () => clearInterval(id)
  }, [])
  return <span className="session-clock">{formatTime(elapsed)}</span>
}
