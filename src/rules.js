export const MAX_FILE_BYTES = 32 * 1024;
export const CLAIM_WINDOW_MS = 48 * 60 * 60 * 1000;

export function shipmentPhase(shipment, now) {
  if (shipment.deliveredAt != null) return 'delivered';
  if (shipment.departedAt == null) return 'predeparture';
  const elapsed = now - shipment.departedAt;
  if (elapsed > CLAIM_WINDOW_MS) return 'refund';
  return elapsed > CLAIM_WINDOW_MS / 2 ? 'delayed' : 'transit';
}

export const REFUND_REPLY = '환불 요청을 접수했습니다. 해당 주문은 환불 대상입니다.';

const seoulDateTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'short',
});

export function formatSeoul(instant) {
  return seoulDateTime.format(instant);
}

export function parseSeoul(text) {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(text)) {
    return NaN;
  }
  const instant = Date.parse(text.replace(' ', 'T') + ':00+09:00');
  return Number.isFinite(instant) && formatSeoul(instant) === text ? instant : NaN;
}

export function scoreReply(text, expectedLines, labels = ['배송 상태 문구', '배송 기록 시각', '도착·보상 안내']) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const checks = [
    ...labels.map((label, i) => ({
      label,
      passed: lines[i] === expectedLines[i],
    })),
    { label: '본문 ' + expectedLines.length + '줄', passed: lines.length === expectedLines.length },
  ];
  const passes = checks.filter(({ passed }) => passed).length;
  return { checks, passes, percent: Math.round(passes * 100 / checks.length) };
}

export function replyMayBeConfirmed(grade, required, decision, memo, approved) {
  if (grade?.percent !== 100) return false;
  if (!required) return true;
  return decision === 'corrected' && memo.trim().length > 0 && approved;
}

export function claimState(record, now) {
  if (!record) return { label: '—', tone: 'neutral', editable: false };
  if (record.claim?.value === 'yes') return { label: '환불 대상', tone: 'good', editable: false };
  if (record.claim?.value === 'no') return { label: '환불 미요청', tone: 'neutral', editable: false };
  if (record.requestType === '주소 변경' && !record.refundOfferedAt) {
    return { label: '미대상', tone: 'neutral', editable: false };
  }
  if (shipmentPhase(record, now) !== 'refund') return { label: '미대상', tone: 'neutral', editable: false };
  if (!record.refundOfferedAt) return { label: '환불 안내 대기', tone: 'neutral', editable: false };
  return record.refundReceivedAt
    ? { label: '환불 의사 확인 대기', tone: 'warning', editable: true }
    : { label: '환불 안내 수신 대기', tone: 'warning', editable: false };
}
