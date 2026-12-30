import { memo } from 'react'
import { Check, Crosshair, Focus, Maximize, Monitor as MonitorIcon, Plus, ShieldCheck } from 'lucide-react'
import ScreenPreview from './ScreenPreview'
import type { ScreenPreviewProps } from './ScreenPreview'

type Props = ScreenPreviewProps & { manaMode: boolean; ended: boolean }
const defaultRegion = { x: .1, y: .1, width: .2, height: .2 }
const fieldNames = { x: 'X', y: 'Y', width: '너비', height: '높이' }

// Timer ticks and digit readings never change the shared video or its editor.
export default memo(function CaptureWorkspace({
  stream, ended, manaMode, monitors, editingId, runeCandidate, onSelectMonitor, onRoiChange, onVideoReady,
}: Props) {
  const editing = monitors.find(monitor => monitor.id === editingId)
  const first = monitors.find(monitor => monitor.enabled) ?? monitors[0]
  const region = editing?.roi ?? defaultRegion
  return <>
    <section className="panel preview-panel">
      <div className="panel-heading">
        <div><MonitorIcon size={18} /><h2>화면 미리보기</h2><span className={`badge ${stream ? 'live' : ''}`}>{stream ? 'LIVE' : 'OFFLINE'}</span></div>
        <span className="small-muted">{stream ? '공유 중인 화면' : '연결된 화면 없음'}</span>
      </div>
      <ScreenPreview runeCandidate={runeCandidate} stream={stream} monitors={monitors} editingId={editingId}
        onSelectMonitor={onSelectMonitor} onRoiChange={onRoiChange} onVideoReady={onVideoReady} />
      <div className="preview-controls">
        <div className="preview-state">
          <span className={`status-dot ${stream ? 'green' : ''}`} />
          <strong>{stream ? '화면 공유 중' : ended ? '공유 종료됨' : '화면 연결 대기'}</strong>
          <span>영상은 서버에 저장되지 않습니다</span>
        </div>
        <div className="preview-buttons">
          <button className={`icon-button ${editingId ? 'highlight' : ''}`} aria-label="인식 영역 편집"
            onClick={() => onSelectMonitor(editingId ? null : first?.id ?? null)}><Maximize size={18} /></button>
        </div>
      </div>
    </section>
    <section className="panel roi-panel">
      <div className="roi-intro">
        <span className="outlined-icon"><Focus size={23} /></span>
        <div>
          <h2>룬·{manaMode ? 'MP' : '경험치'} 인식 영역</h2>
          <p>미니맵과 {manaMode ? 'MP 바' : '경험치 숫자'} 영역을 조정할 수 있어요. 부스터와 버프는 자동으로 찾아요.</p>
        </div>
      </div>
      <div className="roi-chips">
        {monitors.map(monitor => <button key={monitor.id}
          className={`roi-chip ${editingId === monitor.id ? 'selected' : ''}`}
          onClick={() => onSelectMonitor(editingId === monitor.id ? null : monitor.id)}>
          <span className={`chip-dot ${monitor.kind === 'rune' ? 'purple' : 'mint'}`} />
          {monitor.name}{monitor.roi ? <Check size={14} /> : <Plus size={14} />}
        </button>)}
      </div>
      {editing && <div className="roi-editor">
        <div className="roi-edit-title">
          <Crosshair size={16} /><strong>{editing.name}</strong><span>드래그로 그리기 · 영역 안에서 이동</span>
          <button className="icon-button" aria-label="영역 편집 완료" onClick={() => onSelectMonitor(null)}><Check size={18} /></button>
        </div>
        <div className="roi-coordinates">
          {(['x', 'y', 'width', 'height'] as const).map(key => <label key={key}>{fieldNames[key]}
            <div><input aria-label={`ROI ${key} (%)`} type="number" min={key === 'width' || key === 'height' ? 1 : 0} max={100} step={.1}
              value={Number((region[key] * 100).toFixed(1))}
              onChange={event => onRoiChange(editing.id, { ...region, [key]: Number(event.target.value) / 100 })} /><span>%</span></div>
          </label>)}
        </div>
        <p>공유 화면의 비율로 저장됩니다. 창 크기나 해상도가 바뀌면 영역을 다시 확인해 주세요.</p>
      </div>}
    </section>
    <div className="recognition-notice">
      <ShieldCheck size={23} />
      <div>
        <strong>화면 인식 기능 안내</strong>
        <p>룬은 지정한 미니맵에서 보라·하늘색 또는 흰 테두리의 보라색 마름모를 찾는 실험 감지입니다. 비약·유니온의 부 아이콘과 부스터의 남은시간 박스가 보이면 자동으로 인식합니다. 사냥 멈춤 알림은 경험치 변화와 MP 소모 중 선택한 한 가지만 감시합니다.</p>
      </div>
    </div>
  </>
})
