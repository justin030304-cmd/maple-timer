import { memo } from 'react'
import { AudioLines } from 'lucide-react'

export type LogEntry = { id: number; time: number; message: string; tone: 'info' | 'success' | 'warning' }

const time = new Intl.DateTimeFormat('ko-KR', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })

export default memo(function ActivityLog({ logs, onClear }: { logs: LogEntry[]; onClear: () => void }) {
  return <section className="panel activity-panel">
    <div className="panel-heading">
      <div><AudioLines size={18} /><h2>활동 기록</h2><span className="count-badge">{logs.length}</span></div>
      <button className="text-button" onClick={onClear} disabled={!logs.length}>기록 지우기</button>
    </div>
    <div className="activity-list" aria-live="polite">
      {logs.length ? logs.slice(0, 4).map(entry => <div className="activity-row" key={entry.id}>
        <span className={`log-dot ${entry.tone}`} /><time>{time.format(entry.time)}</time><p>{entry.message}</p>
      </div>) : <p className="empty-log">아직 기록이 없습니다. 감지 이벤트가 이곳에 표시됩니다.</p>}
    </div>
  </section>
})
