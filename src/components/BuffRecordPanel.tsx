import { memo, useState } from 'react'
import type { ReactNode } from 'react'
import { ChevronDown, Download, Trash2 } from 'lucide-react'
import { BUFF_RECORD_LIMIT } from '../lib/buffDiagnostics'
import type { BuffRecord } from '../lib/buffDiagnostics'
import { downloadBuffRecords } from '../lib/buffRecordStore'
import { BUFF_NAMES } from '../lib/buffs'

const reasonLabel = { 'time-drop': '시간 급감', recovered: '아이콘 재감지', alert: '종료 알림' }
const dateTime = new Intl.DateTimeFormat('ko-KR', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
})

type Sample = BuffRecord['buffs'][number]['current']

function Reading({ sample }: { sample: Sample }) {
  if (!sample) return <span>판독값 없음</span>
  const { pixels, iconSize, time, whiteMinutes } = sample
  return <span className="buff-record-reading">
    <canvas width={iconSize} height={iconSize} aria-hidden="true" ref={el => {
      el?.getContext('2d')?.putImageData(new ImageData(pixels, iconSize, iconSize), 0, 0)
    }} />
    {time?.display ?? (whiteMinutes ? '분 표시' : '판독 불가')}
  </span>
}

const RecordList = memo(function RecordList({ records }: { records: BuffRecord[] }) {
  return <ol className="buff-record-list" aria-label="버프 인식 기록">
    {records.map(({ at, reason, buffs }, i) => <li key={at + '-' + i}>
      <div>
        <strong>{reasonLabel[reason]}</strong>
        <time dateTime={new Date(at).toISOString()}>{dateTime.format(at)}</time>
      </div>
      <div>{buffs.map(({ target, current, previous, ended }) => <div key={target} className="buff-record-target">
        <strong>{BUFF_NAMES[target]}</strong>
        <span className="buff-record-pair"><Reading sample={previous} /> → <Reading sample={current} /></span>
        {current && <span>{current.source.width}×{current.source.height}</span>}
        {current?.time && <span>숫자 일치도 {Math.round(current.time.score * 100)}%</span>}
        {ended && <span>아이콘 소멸 전 마지막 관측</span>}
      </div>)}</div>
    </li>)}
  </ol>
})

interface Props {
  records: BuffRecord[]
  enabled: boolean
  storageError: boolean
  onClear: () => void
  children: ReactNode
}

export default function BuffRecordPanel({ records, enabled, storageError, onClear, children }: Props) {
  const [expanded, setExpanded] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [failed, setFailed] = useState(false)
  const empty = records.length === 0

  function download() {
    try {
      downloadBuffRecords(records)
      setFailed(false)
    } catch { setFailed(true) }
  }

  return <div className="buff-record-panel" role="group" aria-label="버프 인식 오류 기록">
    <div className="buff-record-bar">
      <div>
        <label>{children}인식 오류 자동 기록</label>
        <p>시간 급감·아이콘 재감지·종료 알림 때 아이콘과 판독값을 이 브라우저에만 저장해요. 최근 {BUFF_RECORD_LIMIT}건까지 보관해요.</p>
      </div>
      <div className="buff-record-actions">
        {confirm && !empty ? <>
          <span>기록을 모두 삭제할까요?</span>
          <button type="button" onClick={() => setConfirm(false)}>취소</button>
          <button type="button" className="remove" onClick={() => {
            setConfirm(false); setExpanded(false); setFailed(false); onClear()
          }}>모두 삭제</button>
        </> : <>
          <button type="button" disabled={empty} aria-expanded={expanded && !empty}
            onClick={() => setExpanded(!expanded)}>기록 {records.length}건<ChevronDown size={15} /></button>
          <button type="button" disabled={empty} aria-label="인식 오류 기록 다운로드" onClick={download}>
            <Download size={15} />다운로드
          </button>
          <button type="button" disabled={empty} aria-label="인식 오류 기록 삭제" onClick={() => setConfirm(true)}>
            <Trash2 size={15} />삭제
          </button>
        </>}
      </div>
    </div>
    {storageError && <p role="alert">인식 기록에 접근하지 못했어요. 브라우저의 저장 공간과 사이트 데이터 권한을 확인해 주세요.</p>}
    {failed && <p role="alert">기록 파일을 만들지 못했어요. 다시 시도해 주세요.</p>}
    {!enabled && !empty && <p>자동 기록을 껐어요. 저장된 기록은 직접 삭제할 때까지 남아요.</p>}
    {expanded && !empty && <RecordList records={records} />}
  </div>
}
