import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { claimState, formatSeoul, MAX_FILE_BYTES, REFUND_REPLY, scoreReply, shipmentPhase } from './rules.js';
import './styles.css';

const STORAGE_KEY = 'call-manager-test-history-v1';
const LEGACY_STORAGE_KEY = 'call-manager-cases-v1';
const emptyFiles = { inquiryText: null, statusText: null, policyText: null };
const dateFormat = (date) => formatSeoul(date) + ' KST';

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
      <span className="file-action">{file ? '변경' : '선택'}</span>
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
          ...current, requestType: result.requestType, departedAt: result.departedAt, deliveredAt: result.deliveredAt,
          testNumber: current.testNumber ?? testNumberFor(files.inquiryText.name, latest),
          refundOfferedAt: current.refundOfferedAt ?? result.refundNoticeReceivedAt,
          refundReceivedAt: current.refundReceivedAt ?? result.refundNoticeReceivedAt,
          claim: current.claim ?? result.claimReply,
        };
      });
      setReview(result);
      setReply(result.expectedLines.join('\n'));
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

  function confirm() {
    if (!active || !review || grade.percent !== 100) return;
    const seconds = Math.round((performance.now() - run.started) / 100) / 10;
    const timestamp = Date.now();
    if (shipmentPhase(review, timestamp) !== review.phase ||
        (review.deliveredAt == null && review.estimatedAt != null && (review.estimatedAt < timestamp) !== review.etaPassed)) {
      message('배송 경과 시간이 바뀌었습니다. 자료를 다시 검증해 안내 메일을 갱신하세요.', 'error');
      return;
    }
    try {
      let repeated = false;
      updateCase(review.id, (current) => {
        if (current.deliveredAt != null && current.deliveredAt !== review.deliveredAt) {
          throw new Error('이미 등록된 실제 도착 시각이 다릅니다. 배송 상태 파일을 확인해 주세요.');
        }
        if (current.departedAt != null && current.departedAt !== review.departedAt) {
          throw new Error('이미 등록된 출발 시각이 다릅니다. 원본 배송 상태를 확인해 주세요.');
        }
        repeated = current.seconds != null;
        return {
          ...current, requestType: review.requestType, departedAt: review.departedAt, deliveredAt: review.deliveredAt,
          seconds, confirmedAt: timestamp,
          refundOfferedAt: current.refundOfferedAt ?? (review.offerRefund ? timestamp : null),
        };
      });
      setRun({ started: null, seconds });
      message(repeated
        ? '이번 처리 시간 ' + seconds.toFixed(1) + '초를 저장했습니다.'
        : '답변을 확정했습니다. 처리 시간을 저장했습니다.');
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
          <a className="brand" href="./" aria-label="콜 매니저 홈">
            <span className="brand-icon" aria-hidden="true"><i /><i /><i /></span>
            CALL<span>MANAGER</span>
          </a>
          <div className="environment"><span /> 배송 상담 실습</div>
        </div>
      </header>

      <main className="shell">
        <div className="intro">
          <div>
            <h1>배송 지연 상담</h1>
            <p>배송 일정과 규정을 확인해 고객 안내 메일을 작성합니다.</p>
          </div>
          <div className="intro-actions">
            <button type="button" className="button secondary" onClick={clearWorkspace}>Clear</button>
            <button type="button" className={active ? 'button secondary' : 'button primary'} onClick={start}>
              <span className={active ? 'stop-icon' : 'play-icon'} aria-hidden="true" />
              {active ? '측정 취소' : '처리 시작'}
            </button>
          </div>
        </div>

        <div className="metrics">
          <div className="metric"><span>처리 시간</span>
            <strong data-testid="elapsed">{seconds == null ? '—' : seconds.toFixed(1) + '초'}</strong>
            <small>{active ? '업로드와 담당자 검토 시간 포함' : record?.seconds == null ? '처리 시작을 눌러 측정' : record.seconds <= 60 ? '최근 확정 · 60초 이내' : '최근 확정 · 60초 초과'}</small>
          </div>
          <div className="metric"><span>규정 일치율</span>
            <strong data-testid="score" className={grade?.percent === 100 ? 'positive' : ''}>{grade ? grade.percent + '%' : '—'}</strong>
            <small>{grade ? grade.passes + '/' + grade.checks.length + ' 항목 일치' : '초안 검토 후 표시'}</small>
          </div>
          <div className="metric"><span>클레임 상태</span>
            <strong className={'claim-head ' + claim.tone} data-testid="claim-state">{claim.label}</strong>
            <small>{record?.claim ? '담당자 기록 · ' + dateFormat(record.claim.at) : '출발 후 48시간 초과 · 미도착 기준'}</small>
          </div>
        </div>

        {notice && <div className={'notice ' + notice.tone} role={notice.tone === 'error' ? 'alert' : 'status'}>{notice.text}</div>}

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
              <button className="button primary full" onClick={analyze} disabled={busy || !files.inquiryText || !files.statusText || !files.policyText || !policyConfirmed}>
                {busy ? '자료 확인 중…' : '자료 검증 및 반영'}
              </button>
            </section>

            <section className="panel" aria-labelledby="claim-title">
              <div className="panel-header">
                <h2 id="claim-title">테스트 조회 이력</h2>
                <p>테스트를 선택해 배송 시각과 클레임 상태를 확인하세요.</p>
              </div>
              <label className="select-label" htmlFor="case-picker">테스트</label>
              <select id="case-picker" value={record ? selectedId : ''} onChange={(event) => {
                clearReview();
                setRun({ started: null, seconds: 0 });
                setSelectedId(event.target.value);
              }}>
                <option value="">선택</option>
                {Object.values(cases).sort((a, b) => a.testNumber - b.testNumber).map(({ id, testNumber }) => (
                  <option key={id} value={id}>test{testNumber}</option>
                ))}
              </select>
              {record && <dl className="dates">
                <div><dt>출발 시각</dt><dd>{record.departedAt == null ? '출발 전' : dateFormat(record.departedAt)}</dd></div>
                <div><dt>배송완료 시각</dt><dd>{record.deliveredAt == null ? '미완료' : dateFormat(record.deliveredAt)}</dd></div>
                <div><dt>클레임 상태</dt><dd>{claim.label}</dd></div>
                <div><dt>클레임 접수 시각</dt><dd>{record.claim?.value === 'yes' ? dateFormat(record.claim.at) : '—'}</dd></div>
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
                  setReply(event.target.value);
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
              </>
            ) : (
              <div className="empty">
                <span className="empty-icon" aria-hidden="true"><i /><i /><i /></span>
                <strong>검토할 답변이 없습니다</strong>
                <p>세 파일을 올리고 자료를 검증하면 메일과 근거가 여기에 표시됩니다.</p>
              </div>
            )}
            <div className="review-footer">
              <small>{record?.seconds != null && !active ? '이 문의의 최근 확정 시간을 저장했습니다.' : grade?.percent === 100 && !active ? '확정하려면 처리 시작을 눌러 측정한 뒤 다시 검증하세요.' : '규정 점검을 모두 통과하면 확정할 수 있습니다.'}</small>
              <button className="button primary" disabled={!active || grade?.percent !== 100 || busy} onClick={confirm}>답변 확정</button>
            </div>
          </section>
        </div>
      </main>
    </>
  );
}

createRoot(document.getElementById('root')).render(<App />);
