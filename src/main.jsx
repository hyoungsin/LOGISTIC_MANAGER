import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { claimState, formatSeoul, MAX_FILE_BYTES, REFUND_REPLY, replyMayBeConfirmed, scoreReply, shipmentPhase } from './rules.js';
import ablearnSymbol from './assets/ablearn-symbol.png';
import './styles.css';

const STORAGE_KEY = 'call-manager-test-history-v1';
const LEGACY_STORAGE_KEY = 'call-manager-cases-v1';
const emptyFiles = { inquiryText: null, statusText: null, policyText: null };
const dateFormat = (date) => formatSeoul(date) + ' KST';
const testNames = [
  '도착 예정일 확인', '도착 예정일 누락', '24시간 배송 지연', '48시간 환불 확인',
  '배송완료 시각 확인', '이전 규정 차단', '문의 ID 불일치', '배송 시각 오류',
  '예정일 경과·새 일정 확인', '환불 의사 미회신', '환불 요청', '환불 미요청',
  '출발 전 주소 변경', '출발 후 주소 변경 제한', '고객 의사 확인 후 발송', '답변 수정 후 발송·후속 확인',
];

const testGroups = [
  { title: '배송 일정', fixtures: [1, 2, 9] },
  { title: '지연·완료', fixtures: [3, 4, 5] },
  { title: '자료 오류', fixtures: [6, 7, 8] },
  { title: '환불 의사', fixtures: [10, 11, 12] },
  { title: '주소 변경', fixtures: [13, 14] },
  { title: '담당자 검토', fixtures: [15, 16] },
];

function testLabel(id, number) {
  const fixtureNumber = Number(id.match(/^DLY-20(\d{2})$/)?.[1]);
  const groupIndex = testGroups.findIndex(({ fixtures }) => fixtures.includes(fixtureNumber));
  if (groupIndex < 0) return 'test' + number;
  return 'CASE.' + (groupIndex + 1) + ' ' + testGroups[groupIndex].title
    + ' · test.' + fixtureNumber + ' ' + testNames[fixtureNumber - 1];
}

function readCases() {
  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
    throw new Error('저장된 문의 기록을 읽지 못했습니다.');
  }
  return saved;
}

function initialCases() {
  try { return readCases(); } catch { return {}; }
}

function testNumberFor(fileName, cases) {
  const numbers = Object.values(cases).map(({ testNumber }) => testNumber);
  const requested = Number(fileName.match(/_test([1-9]\d*)\.txt$/i)?.[1]);
  if (Number.isSafeInteger(requested) && requested < 1000000 && !numbers.includes(requested)) return requested;
  return Math.max(0, ...numbers) + 1;
}

async function readFile(file) {
  if (!file || !file.name.toLowerCase().endsWith('.txt')) {
    throw new Error('세 입력 모두 .txt 파일을 선택해 주세요.');
  }
  if (file.size > MAX_FILE_BYTES) throw new Error('각 TXT 파일은 32 KB 이하여야 합니다.');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    throw new Error(file.name + '을 UTF-8 TXT로 저장해 주세요.');
  }
}

function UploadField({ label, name, sample, file, onChange }) {
  return (
    <label className="upload" htmlFor={name}>
      <span className="upload-content">
        <strong>{label}</strong>
        <small>{file?.name ?? sample}</small>
      </span>
      <span className={file ? 'file-action selected' : 'file-action'} aria-hidden="true">{file ? '변경' : '선택'}</span>
      <input id={name} type="file" accept=".txt,text/plain" aria-label={label}
        onChange={(event) => onChange(name, event.target.files[0] ?? null)} />
    </label>
  );
}

function App() {
  const [cases, setCases] = useState(initialCases);
  const [selectedId, setSelectedId] = useState(() => Object.keys(cases).at(-1) ?? '');
  const [files, setFiles] = useState(emptyFiles);
  const [policyConfirmed, setPolicyConfirmed] = useState(false);
  const [review, setReview] = useState(null);
  const [reply, setReply] = useState('');
  const [humanReview, setHumanReview] = useState({ required: false, decision: '', memo: '', approved: false });
  const [run, setRun] = useState({ started: null, seconds: 0 });
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  const pending = useRef(null);
  const uploads = useRef(null);
  const active = run.started !== null;
  const record = cases[selectedId];
  const claim = claimState(record, now);
  const grade = review ? scoreReply(reply, review.expectedLines, review.checkLabels) : null;
  const reviewRequired = !!review && (humanReview.required || grade.percent < 100);
  const canConfirm = replyMayBeConfirmed(
    grade, reviewRequired, humanReview.decision, humanReview.memo, humanReview.approved,
  );

  useEffect(() => {
    if (localStorage.getItem(LEGACY_STORAGE_KEY) !== null) {
      localStorage.removeItem(LEGACY_STORAGE_KEY);
      setCases(initialCases());
      setSelectedId('');
    }
  }, []);

  useEffect(() => {
    function tick() {
      setNow(Date.now());
      if (run.started !== null) {
        setRun((current) => current.started === null ? current : {
          ...current, seconds: (performance.now() - current.started) / 1000,
        });
      }
    }
    function sync(event) {
      if (event.key === STORAGE_KEY || event.key === null) setCases(initialCases());
    }
    const interval = window.setInterval(tick, 200);
    window.addEventListener('focus', tick);
    window.addEventListener('storage', sync);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', tick);
      window.removeEventListener('storage', sync);
    };
  }, [run.started]);

  function updateCase(id, change) {
    const latest = readCases();
    latest[id] = change(latest[id] ?? { id, deliveredAt: null }, latest);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(latest));
    setCases(latest);
    setSelectedId(id);
    setNow(Date.now());
  }

  function message(text, tone = 'good') {
    setNotice({ text, tone });
  }

  function clearReview() {
    pending.current?.abort();
    pending.current = null;
    setBusy(false);
    setReview(null);
    setReply('');
    setHumanReview({ required: false, decision: '', memo: '', approved: false });
    setNotice(null);
  }

  function clearWorkspace() {
    clearReview();
    uploads.current?.reset();
    setFiles(emptyFiles);
    setPolicyConfirmed(false);
    setRun({ started: null, seconds: 0 });
    setSelectedId('');
  }

  function start() {
    clearReview();
    if (active) {
      setRun({ started: null, seconds: 0 });
      message('측정을 취소했습니다. 확정 시간에는 포함되지 않습니다.', 'neutral');
      return;
    }
    setRun({ started: performance.now(), seconds: 0 });
  }

  function changeFile(key, file) {
    clearReview();
    setFiles((current) => ({ ...current, [key]: file }));
    if (key === 'policyText') setPolicyConfirmed(false);
  }

  async function analyze() {
    clearReview();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    try {
      const [inquiryText, statusText, policyText] = await Promise.all(
        [files.inquiryText, files.statusText, files.policyText].map(readFile),
      );
      const response = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inquiryText, statusText, policyText, policyConfirmed }),
        signal: controller.signal,
      });
      const result = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(result.error);

      const existing = readCases()[result.id];
      if (!result.phase) throw new Error('이전 버전의 서버가 실행 중입니다. 서버를 다시 시작해 주세요.');
      if (existing?.deliveredAt != null && existing.deliveredAt !== result.deliveredAt) {
        setSelectedId(result.id);
        setRun({ started: null, seconds: 0 });
        message('이미 배송완료된 문의입니다. 저장한 클레임 기록을 표시합니다.', 'neutral');
        return;
      }
      updateCase(result.id, (current, latest) => {
        if (current.departedAt != null && current.departedAt !== result.departedAt) {
          throw new Error('배송 상태 파일의 출발 시각이 저장된 기록과 다릅니다.');
        }
        if (current.claim && result.claimReply && current.claim.value !== result.claimReply.value) {
          throw new Error('배송 상태 파일의 클레임 회신이 저장된 기록과 다릅니다. 원본 기록을 확인해 주세요.');
        }
        return {
          ...current, reviewSnapshot: result,
          requestType: result.requestType, departedAt: result.departedAt, deliveredAt: result.deliveredAt,
          testNumber: current.testNumber ?? testNumberFor(files.inquiryText.name, latest),
          refundOfferedAt: current.refundOfferedAt ?? result.refundNoticeReceivedAt,
          refundReceivedAt: current.refundReceivedAt ?? result.refundNoticeReceivedAt,
          claim: current.claim ?? result.claimReply,
        };
      });
      setReview(result);
      setReply(result.expectedLines.join('\n'));
      if (existing?.humanReview?.decision === 'hold') {
        setHumanReview({ required: true, decision: 'hold', memo: existing.humanReview.memo, approved: false });
      }
      if (!active) message('초안을 검토할 수 있습니다. 확정 시간 측정은 처리 시작부터 진행해 주세요.', 'neutral');
    } catch (error) {
      if (controller.signal.aborted) return;
      const text = error instanceof SyntaxError || error instanceof TypeError
        ? '서버에 연결하지 못했습니다. 실행 상태를 확인해 주세요.'
        : error.message;
      message(text, 'error');
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  function holdForReview() {
    if (!review) return;
    setHumanReview((current) => ({ ...current, required: true, decision: 'hold', approved: false }));
    if (!humanReview.memo.trim()) {
      message('발송을 보류했습니다. 확인할 항목을 내부 메모에 적은 뒤 보류 버튼을 다시 누르면 기록에 저장됩니다.', 'neutral');
      return;
    }
    try {
      updateCase(review.id, (current) => ({
        ...current,
        humanReview: { decision: 'hold', memo: humanReview.memo.trim(), at: Date.now() },
      }));
      message('발송을 보류하고 담당자 확인 사항을 기록했습니다.', 'neutral');
    } catch (error) {
      message(error.message, 'error');
    }
  }

  function confirm() {
    if (!active || !review || !canConfirm) return;
    const seconds = Math.round((performance.now() - run.started) / 100) / 10;
    const timestamp = Date.now();
    if (shipmentPhase(review, timestamp) !== review.phase ||
        (review.deliveredAt == null && review.estimatedAt != null && (review.estimatedAt < timestamp) !== review.etaPassed)) {
      message('배송 경과 시간이 바뀌었습니다. 자료를 다시 검증해 안내 메일을 갱신하세요.', 'error');
      return;
    }
    try {
      updateCase(review.id, (current) => {
        if (current.deliveredAt != null && current.deliveredAt !== review.deliveredAt) {
          throw new Error('이미 등록된 실제 도착 시각이 다릅니다. 배송 상태 파일을 확인해 주세요.');
        }
        if (current.departedAt != null && current.departedAt !== review.departedAt) {
          throw new Error('이미 등록된 출발 시각이 다릅니다. 원본 배송 상태를 확인해 주세요.');
        }
        return {
          ...current, requestType: review.requestType, departedAt: review.departedAt, deliveredAt: review.deliveredAt,
          seconds, confirmedAt: timestamp,
          humanReview: reviewRequired ? {
            decision: 'corrected', memo: humanReview.memo.trim(), at: timestamp,
          } : undefined,
          refundOfferedAt: current.refundOfferedAt ?? (review.offerRefund ? timestamp : null),
        };
      });
      setRun({ started: null, seconds });
      setNotice({ text: '답변을 확정하고 고객에게 메일을 발송했습니다.', tone: 'good', simulated: true });
    } catch (error) {
      message(error.message, 'error');
    }
  }

  function confirmReceipt() {
    try {
      updateCase(selectedId, (current) => {
        if (!current.refundOfferedAt || current.deliveredAt != null || current.claim) {
          throw new Error('먼저 미도착 문의의 환불 안내 메일을 확정하세요.');
        }
        return { ...current, refundReceivedAt: current.refundReceivedAt ?? Date.now() };
      });
      message('수신 확인을 기록했습니다. 고객의 환불 의사를 기록하세요.');
    } catch (error) {
      message(error.message, 'error');
    }
  }

  function saveClaim(value) {
    if (!selectedId) return;
    const timestamp = Date.now();
    try {
      updateCase(selectedId, (current) => {
        if (!claimState(current, timestamp).editable) throw new Error('현재 이 문의의 클레임을 기록할 수 없습니다.');
        return { ...current, claim: { value, at: timestamp } };
      });
      message(value === 'yes' ? REFUND_REPLY : '고객이 환불을 요청하지 않은 것으로 기록했습니다.');
    } catch (error) {
      setNow(timestamp);
      message(error.message, 'error');
    }
  }

  const seconds = active ? run.seconds : record?.seconds;
  return (
    <>
      <header className="top">
        <div className="top-inner">
          <a className="brand" href="./" aria-label="LOGISTIC MANAGER 홈">
            <img className="brand-symbol" src={ablearnSymbol} alt="에이블런" />
            <span>LOGISTIC MANAGER</span>
          </a>
        </div>
      </header>

      <main className="shell">
        <div className="intro">
          <div>
            <h1>배송 상담</h1>
            <p>배송 일정과 규정을 확인해 고객 안내 메일을 작성합니다.</p>
          </div>
          <div className="intro-actions">
            <button type="button" className="button secondary" onClick={clearWorkspace}>Clear</button>
            <button type="button" className={active ? 'button secondary' : 'button charcoal'} onClick={start}>
              <span className={active ? 'stop-icon' : 'play-icon'} aria-hidden="true" />
              {active ? '측정 취소' : '처리 시작'}
            </button>
          </div>
        </div>

        <div className="metrics">
          <div className="metric"><span>처리 시간</span>
            <strong data-testid="elapsed">{seconds == null ? '—' : seconds.toFixed(1) + '초'}</strong>
          </div>
          <div className="metric"><span>규정 일치율</span>
            <strong data-testid="score" className={grade?.percent === 100 ? 'positive' : ''}>{grade ? grade.percent + '%' : '—'}</strong>
          </div>
          <div className="metric"><span>클레임 상태</span>
            <strong className={'claim-head ' + claim.tone} data-testid="claim-state">{claim.label}</strong>
          </div>
        </div>

        {notice && <div className={'notice ' + notice.tone} role={notice.tone === 'error' ? 'alert' : 'status'}>
          {notice.simulated && <span className="notice-label">모의 발송</span>}
          {notice.text}
        </div>}

        <div className="workbench">
          <div className="stack">
            <section className="panel" aria-labelledby="upload-title">
              <div className="panel-header">
                <h2 id="upload-title">자료 업로드</h2>
                <p>배송 문의, 배송 상태, 배송 규정 파일을 선택하세요.</p>
              </div>
              <form className="uploads" ref={uploads} onSubmit={(event) => event.preventDefault()}>
                <UploadField label="배송 문의" name="inquiryText" sample="배송문의_test8.txt" file={files.inquiryText} onChange={changeFile} />
                <UploadField label="배송 상태" name="statusText" sample="배송상태_전체.txt" file={files.statusText} onChange={changeFile} />
                <UploadField label="배송 규정" name="policyText" sample="배송규정_공통.txt" file={files.policyText} onChange={changeFile} />
              </form>
              {files.policyText && <fieldset className="policy-check">
                <legend>업로드한 배송 규정이 최신인가요?</legend>
                <label><input type="checkbox" checked={policyConfirmed} onChange={(event) => {
                  clearReview();
                  setPolicyConfirmed(event.target.checked);
                }} /> DELAY-01 v2 최신 규정 확인</label>
                {!policyConfirmed && <p className="help">최신 여부를 확인한 뒤 체크하세요. 이전 규정은 업데이트한 파일로 바꿔 주세요.</p>}
              </fieldset>}
              <button className="button charcoal full" onClick={analyze} disabled={busy || !files.inquiryText || !files.statusText || !files.policyText || !policyConfirmed}>
                {busy ? '자료 확인 중…' : '자료 검증 및 반영'}
              </button>
            </section>

            <section className="panel" aria-labelledby="claim-title">
              <div className="panel-header">
                <h2 id="claim-title">테스트 조회 이력</h2>
                <p>테스트를 선택해 기준 답변, 내부 근거와 클레임 상태를 확인하세요.</p>
              </div>
              <label className="select-label" htmlFor="case-picker">테스트</label>
              <select id="case-picker" value={record ? selectedId : ''} onChange={(event) => {
                clearReview();
                setRun({ started: null, seconds: 0 });
                const id = event.target.value;
                setSelectedId(id);
                const saved = cases[id];
                if (!saved?.reviewSnapshot) return;
                setReview(saved.reviewSnapshot);
                setReply(saved.reviewSnapshot.expectedLines.join('\n'));
                if (saved.humanReview?.decision === 'hold') {
                  setHumanReview({ required: true, decision: 'hold', memo: saved.humanReview.memo, approved: false });
                }
              }}>
                <option value="">선택</option>
                {Object.values(cases).sort((a, b) => a.testNumber - b.testNumber).map(({ id, testNumber }) => (
                  <option key={id} value={id}>{testLabel(id, testNumber)}</option>
                ))}
              </select>
              {record && <dl className="dates">
                <div><dt>출발 시각</dt><dd>{record.departedAt == null ? '출발 전' : dateFormat(record.departedAt)}</dd></div>
                <div><dt>배송완료 시각</dt><dd>{record.deliveredAt == null ? '미완료' : dateFormat(record.deliveredAt)}</dd></div>
                <div><dt>클레임 상태</dt><dd>{claim.label}</dd></div>
                <div><dt>클레임 접수 시각</dt><dd>{record.claim?.value === 'yes' ? dateFormat(record.claim.at) : '—'}</dd></div>
                {record.humanReview && <div>
                  <dt>{record.humanReview.decision === 'hold' ? '발송 보류 메모' : '발송 후 확인 메모'}</dt>
                  <dd>{record.humanReview.memo}</dd>
                </div>}
              </dl>}
              {record?.refundOfferedAt != null && !record.refundReceivedAt && record.deliveredAt == null &&
                <button className="button secondary full" onClick={confirmReceipt}>고객의 환불 안내 수신 확인</button>}
              {claim.editable && <div className="claim-actions">
                <button className="button secondary" onClick={() => saveClaim('yes')}>환불 요청 기록</button>
                <button className="button secondary" onClick={() => saveClaim('no')}>환불 미요청 기록</button>
              </div>}
              {record?.claim?.value === 'yes' && <div className="inquiry"><strong>환불 접수 안내 문구</strong><p>{REFUND_REPLY}</p></div>}
            </section>
          </div>

          <section className="panel review" aria-labelledby="reply-title">
            <div className="panel-header review-header">
              <div>
                <h2 id="reply-title">고객 안내 메일</h2>
                <p>내부 근거를 확인하고 고객에게 보낼 문구를 검토하세요.</p>
              </div>
              {review && <span className="case-id">{review.id}</span>}
            </div>
            {review ? (
              <>
                <div className="inquiry"><strong>고객 문의</strong><p>{review.inquiry}</p></div>
                <div className="inquiry"><strong>메일 제목</strong><p>{review.subject}</p></div>
                <label className="select-label" htmlFor="reply">고객용 본문</label>
                <textarea id="reply" value={reply} rows="4" onChange={(event) => {
                  const nextReply = event.target.value;
                  setReply(nextReply);
                  setHumanReview((current) => ({
                    ...current,
                    required: current.required || scoreReply(nextReply, review.expectedLines, review.checkLabels).percent < 100,
                    approved: false,
                  }));
                  setNotice(null);
                }} />
                <div className="evidence">
                  <div>
                    <h3>내부 근거</h3>
                    <dl>
                      <div><dt>적용 규정</dt><dd>{review.policyLabel}</dd></div>
                      <div><dt>배송 상태</dt><dd>{review.status}</dd></div>
                      <div><dt>출발</dt><dd>{review.departedAt == null ? '출발 전' : dateFormat(review.departedAt)}</dd></div>
                      <div><dt>도착 예정</dt><dd>{review.estimatedAt == null ? '미확정' : dateFormat(review.estimatedAt) + (review.etaPassed && review.deliveredAt == null ? ' · 경과' : '')}</dd></div>
                      <div><dt>실제 도착</dt><dd>{review.deliveredAt == null ? '미도착' : dateFormat(review.deliveredAt)}</dd></div>
                      <div><dt>환불 안내 수신</dt><dd>{record?.refundReceivedAt == null ? '미확인' : dateFormat(record.refundReceivedAt)}</dd></div>
                      <div><dt>클레임 회신</dt><dd>{record?.claim?.value === 'yes' ? '환불 요청' : record?.claim?.value === 'no' ? '환불 미요청' : '미회신'}</dd></div>
                    </dl>
                  </div>
                  <div>
                    <h3>규정 점검 · {grade.percent}% ({grade.passes}/{grade.checks.length} 통과)</h3>
                    <ul aria-label="규정 점검 결과">{grade.checks.map(({ label, passed }) =>
                      <li key={label}><span className={'check ' + (passed ? 'good' : 'bad')}>{passed ? '통과' : '불일치'}</span>{label}</li>,
                    )}</ul>
                  </div>
                </div>
                {!reviewRequired && <button type="button" className="button secondary"
                  onClick={() => setHumanReview((current) => ({ ...current, required: true }))}>
                  담당자 검토 열기
                </button>}
                {reviewRequired && <div className="inquiry" aria-label="담당자 검토">
                  <strong>담당자 검토</strong>
                  <p>핵심 근거가 불명확하면 발송을 보류하세요. 근거로 수정할 수 있으면 본문을 고치고 후속 확인을 기록하세요.</p>
                  <label className="select-label" htmlFor="review-memo">내부 메모 · 확인할 일</label>
                  <textarea id="review-memo" value={humanReview.memo} rows="2" onChange={(event) => {
                    const memo = event.target.value;
                    setHumanReview((current) => ({ ...current, memo, approved: false }));
                  }} />
                  <div className="claim-actions">
                    <button type="button" className="button secondary" onClick={holdForReview}>발송 보류</button>
                    <label>
                      <input type="checkbox" checked={humanReview.decision === 'corrected' && humanReview.approved}
                        disabled={grade.percent !== 100 || !humanReview.memo.trim()}
                        onChange={(event) => {
                          const approved = event.target.checked;
                          setHumanReview((current) => ({
                            ...current, decision: approved ? 'corrected' : current.decision, approved,
                          }));
                        }} /> 수정 답변과 근거를 확인했습니다
                    </label>
                  </div>
                </div>}
              </>
            ) : (
              <div className="empty">
                <span className="empty-icon" aria-hidden="true"><i /><i /><i /></span>
                <strong>검토할 답변이 없습니다</strong>
                <p>세 파일을 올리고 자료를 검증하면 메일과 근거가 여기에 표시됩니다.</p>
              </div>
            )}
            <div className="review-footer">
              <small>{record?.seconds != null && !active ? '이 문의의 최근 확정 시간을 저장했습니다.' : canConfirm && !active ? '확정하려면 처리 시작을 눌러 측정한 뒤 다시 검증하세요.' : reviewRequired ? '담당자 검토와 규정 점검을 완료한 뒤 확정할 수 있습니다.' : '규정 점검을 모두 통과하면 확정할 수 있습니다.'}</small>
              <button className="button primary" disabled={!active || !canConfirm || busy} onClick={confirm}>답변 확정</button>
            </div>
          </section>
        </div>
      </main>
    </>
  );
}

createRoot(document.getElementById('root')).render(<App />);
