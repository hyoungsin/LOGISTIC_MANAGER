import { CLAIM_WINDOW_MS, MAX_FILE_BYTES, parseSeoul, REFUND_REPLY, shipmentPhase } from '../src/rules.js';

const STATUS_KEYS = ['case_id', 'status', 'departed_at', 'estimated_arrival_at', 'delivered_at',
  'refund_notice_received_at', 'claim_reply', 'claim_replied_at'];
const CASE_ID = /^DLY-\d{3,10}$/;

const POLICY_V2 = {
  policy_id: 'DELAY-01',
  version: 'v2',
  case_type: '배송 지연',
  delay_hours: '24',
  refund_hours: '48',
  status_line: '현재 배송 상태는 {status}입니다.',
  schedule_line: '{departed_at}에 출발했으며, {arrival}.',
  eta_unknown: '도착 예정 일정은 아직 확정되지 않았습니다.',
  delayed_line: '배송이 지연되어 죄송합니다. 최대한 빨리 배송하겠습니다.',
  refund_line: '출발 후 48시간이 지나 자동 환불 대상입니다. 환불하시겠습니까?',
};
const ADDRESS_POLICY = {
  address_before_line: '출발 전이라 배송지 변경을 요청하실 수 있습니다. 변경할 주소를 알려 주세요.',
  address_after_line: '배송이 시작되어 주소 변경이 어렵습니다.',
  address_cancel_line: '주문을 취소하시면 운송비가 청구되며, 환불이 진행됩니다.',
};

const CASE_KEYS = ['case_id', 'inquiry', 'status', 'scan_at', 'delivered_at'];
const POLICY_KEYS = [
  'policy_id', 'version', 'latest_confirmed', 'case_type',
  'status_line', 'scan_line', 'limits_line', 'body_lines',
];
const SUPPORTED_POLICY = {
  policy_id: 'DELAY-01',
  version: 'v1',
  latest_confirmed: 'yes',
  case_type: '배송 지연',
  status_line: '현재 배송 상태는 {status}입니다.',
  scan_line: '마지막 배송 기록은 {scan_at}입니다.',
  limits_line: '도착 예정일과 보상 여부는 확인 후 안내하겠습니다.',
  body_lines: '3',
};

export class InputError extends Error {}

function readFields(raw, keys, label, optional = []) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new InputError(label + '을 올려 주세요.');
  }
  if (Buffer.byteLength(raw, 'utf8') > MAX_FILE_BYTES) {
    throw new InputError(label + '의 용량은 32 KB 이하여야 합니다.');
  }
  const entries = new Map();
  for (const [i, line] of raw.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const separator = line.indexOf('=');
    const key = line.slice(0, separator).trim();
    if (separator < 1 || !keys.includes(key)) {
      throw new InputError(label + ' ' + (i + 1) + '번째 줄의 키 또는 형식을 확인해 주세요.');
    }
    if (entries.has(key)) throw new InputError(label + '에 중복 키가 있습니다 (' + key + ').');
    entries.set(key, line.slice(separator + 1).trim());
  }
  for (const key of keys) {
    if (!optional.includes(key) && !entries.get(key)) {
      throw new InputError(label + '에 필수 키가 비어 있습니다 (' + key + ').');
    }
  }
  return Object.fromEntries(entries);
}

function findShipment(raw, caseId) {
  const label = '배송 상태 TXT';
  if (typeof raw !== 'string' || !raw.trim() || Buffer.byteLength(raw, 'utf8') > MAX_FILE_BYTES) {
    throw new InputError(label + '를 32 KB 이하로 올려 주세요.');
  }
  const shipments = new Map();
  const blocks = raw.replace(/^\uFEFF/, '').trim().split(/\r?\n(?=[ \t]*case_id[ \t]*=)/);
  for (const block of blocks) {
    const shipment = readFields(block, STATUS_KEYS, label, STATUS_KEYS.slice(2));
    if (!CASE_ID.test(shipment.case_id)) throw new InputError(label + '의 문의 ID 형식을 확인해 주세요 (case_id).');
    if (shipments.has(shipment.case_id)) throw new InputError(label + '에 문의 ID가 두 번 들어 있습니다 (' + shipment.case_id + ').');
    shipments.set(shipment.case_id, shipment);
  }
  if (!shipments.has(caseId)) throw new InputError(label + '에서 문의 ID ' + caseId + '을(를) 찾을 수 없습니다 (case_id).');
  return shipments.get(caseId);
}

function readClaimReply(shipment, departedAt, deliveredAt, now) {
  const receivedAt = shipment.refund_notice_received_at ? parseSeoul(shipment.refund_notice_received_at) : null;
  const repliedAt = shipment.claim_replied_at ? parseSeoul(shipment.claim_replied_at) : null;
  const reply = shipment.claim_reply ?? '';
  if (!['', '미회신', '환불 요청', '환불 미요청'].includes(reply)) {
    throw new InputError('클레임 회신은 미회신, 환불 요청, 환불 미요청 중 하나여야 합니다 (claim_reply).');
  }
  if (receivedAt !== null && (departedAt === null || !Number.isFinite(receivedAt) || receivedAt <= departedAt + CLAIM_WINDOW_MS ||
      receivedAt > now || (deliveredAt !== null && receivedAt >= deliveredAt))) {
    throw new InputError('환불 안내 수신 시각은 출발 48시간 초과 후 배송완료 전의 유효한 한국시간이어야 합니다 (refund_notice_received_at).');
  }
  const responded = reply === '환불 요청' || reply === '환불 미요청';
  if (responded && (receivedAt === null || !Number.isFinite(repliedAt) || repliedAt < receivedAt || repliedAt > now)) {
    throw new InputError('환불 의사를 회신한 경우 안내 수신 시각과 그 이후의 회신 시각이 필요합니다 (claim_replied_at).');
  }
  if (!responded && repliedAt !== null) throw new InputError('미회신 상태에서는 회신 시각을 비워 주세요 (claim_replied_at).');
  return { refundNoticeReceivedAt: receivedAt, claimReply: responded ? { value: reply === '환불 요청' ? 'yes' : 'no', at: repliedAt } : null };
}

function analyzeV2(body, now) {
  const inquiry = readFields(body.inquiryText, ['case_id', 'inquiry', 'request_type'], '배송 문의 TXT', ['request_type']);
  const requestType = inquiry.request_type || (/(주소|배송지)\s*(?:를|을)?\s*(?:변경|수정|바꾸|바꿔)/.test(inquiry.inquiry) ? '주소 변경' : '배송 문의');
  if (!['배송 문의', '주소 변경'].includes(requestType)) {
    throw new InputError('문의 유형은 배송 문의 또는 주소 변경이어야 합니다 (request_type).');
  }
  if (!CASE_ID.test(inquiry.case_id)) throw new InputError('문의 ID는 DLY-001과 같은 형식이어야 합니다 (case_id).');
  const shipment = findShipment(body.statusText, inquiry.case_id);
  const policyV2Keys = [...Object.keys(POLICY_V2), ...Object.keys(ADDRESS_POLICY)];
  const policyKeys = [...new Set([...policyV2Keys, ...POLICY_KEYS])];
  const policy = readFields(body.policyText, policyKeys, '배송 규정 TXT', policyKeys.slice(2));
  for (const [key, value] of Object.entries(POLICY_V2)) {
    if (policy[key] !== value) throw new InputError('현재 실습 규정 DELAY-01 v2와 다릅니다 (' + key + '). 최신 규정 파일로 업데이트하세요.');
  }
  if (Object.keys(policy).some((key) => !policyV2Keys.includes(key))) {
    throw new InputError('이전 규정 항목이 포함되어 있습니다. 최신 DELAY-01 v2 파일로 업데이트하세요.');
  }
  for (const [key, value] of Object.entries(ADDRESS_POLICY)) {
    if ((requestType === '주소 변경' || Object.hasOwn(policy, key)) && policy[key] !== value) {
      throw new InputError('주소 변경 기준이 포함된 최신 배송규정_공통 파일을 올려 주세요 (' + key + ').');
    }
  }
  if (body.policyConfirmed !== true) throw new InputError('업로드한 배송 규정이 최신인지 확인해 주세요.');
  const departedAt = shipment.departed_at ? parseSeoul(shipment.departed_at) : null;
  const estimatedAt = shipment.estimated_arrival_at ? parseSeoul(shipment.estimated_arrival_at) : null;
  const deliveredAt = shipment.delivered_at ? parseSeoul(shipment.delivered_at) : null;
  if (shipment.status === '출발 전' ? departedAt !== null : !Number.isFinite(departedAt) || departedAt > now) {
    throw new InputError('출발 전에는 출발 시각을 비워 두고, 배송이 시작된 경우에는 실제 출발 시각을 입력해 주세요 (departed_at).');
  }
  if (estimatedAt !== null && !Number.isFinite(estimatedAt)) {
    throw new InputError('배송 상태 파일의 도착 예정 시각 형식을 확인하고 다시 올려 주세요 (estimated_arrival_at).');
  }
  if (departedAt !== null && estimatedAt !== null && estimatedAt < departedAt) {
    throw new InputError('도착 예정 시각이 출발 시각보다 빨라 고객 안내를 보류했습니다. 배송 상태 파일의 출발 시각과 도착 예정 일정을 다시 점검한 뒤 수정한 배송 상태 파일을 올려 주세요 (estimated_arrival_at).');
  }
  if (deliveredAt !== null && (departedAt === null || !Number.isFinite(deliveredAt) || deliveredAt < departedAt || deliveredAt > now)) {
    throw new InputError('실제 도착 시각은 출발 시각부터 현재 시각 사이여야 합니다. 배송 상태 파일의 실제 도착 시각을 점검하고 다시 올려 주세요 (delivered_at).');
  }
  const allowedStatuses = deliveredAt !== null ? ['배송완료'] : departedAt === null ? ['출발 전'] : ['이동 중', '배송 시작', '배송시작'];
  if (!allowedStatuses.includes(shipment.status)) {
    throw new InputError('배송 상태와 실제 도착 시각이 일치해야 합니다 (status, delivered_at).');
  }
  const { refundNoticeReceivedAt, claimReply } = readClaimReply(shipment, departedAt, deliveredAt, now);
  const phase = shipmentPhase({ departedAt, deliveredAt }, now);
  const status = ['refund', 'delayed'].includes(phase) ? '지연' : shipment.status;
  const etaPassed = estimatedAt !== null && estimatedAt < now;
  const result = {
    id: inquiry.case_id, inquiry: inquiry.inquiry, requestType, status, phase, departedAt, estimatedAt, deliveredAt, etaPassed,
    refundNoticeReceivedAt, claimReply, policyLabel: policy.policy_id + ' ' + policy.version,
  };
  const statusLine = policy.status_line.replace('{status}', status);
  if (requestType === '주소 변경') {
    const beforeDeparture = phase === 'predeparture';
    return {
      ...result,
      subject: beforeDeparture ? '배송지 변경 안내' : '배송 시작 후 주소 변경 안내',
      expectedLines: beforeDeparture
        ? [statusLine, policy.address_before_line]
        : [statusLine, policy.address_after_line, policy.address_cancel_line],
      checkLabels: beforeDeparture
        ? ['배송 상태 문구', '주소 변경 가능 안내']
        : ['배송 상태 문구', '주소 변경 제한 안내', '취소 시 운송비 및 환불 안내'],
      offerRefund: false,
    };
  }
  const arrival = deliveredAt !== null
    ? shipment.delivered_at + '에 도착했습니다'
    : estimatedAt !== null && !etaPassed ? shipment.estimated_arrival_at + '에 도착 예정입니다' : '';
  const schedule = departedAt === null
    ? '아직 배송이 시작되지 않았습니다. ' + (arrival ? arrival + '.' : policy.eta_unknown)
    : arrival
    ? policy.schedule_line.replace('{departed_at}', shipment.departed_at).replace('{arrival}', arrival)
    : shipment.departed_at + '에 출발했습니다. ' + (etaPassed ? '기존 도착 예정 시각이 지났으며, 새 도착 일정은 아직 확정되지 않았습니다.' : policy.eta_unknown);
  const expectedLines = [statusLine, schedule];
  const checkLabels = ['배송 상태 문구', deliveredAt !== null ? '출발 · 실제 도착 시각' : '출발 · 도착 예정 안내'];
  if (phase === 'delayed' || phase === 'refund') {
    expectedLines.push(policy.delayed_line);
    checkLabels.push('지연 사과 및 배송 안내');
  }
  if (claimReply) {
    expectedLines.push(claimReply.value === 'yes' ? REFUND_REPLY : '환불을 요청하지 않으신 것으로 확인했습니다.');
    checkLabels.push('클레임 회신 처리 안내');
  } else if (phase === 'refund') {
    expectedLines.push(policy.refund_line);
    checkLabels.push('환불 대상 및 의사 확인');
  }
  const subject = claimReply ? (claimReply.value === 'yes' ? '환불 요청 접수 안내' : '환불 의사 확인 안내') : {
    predeparture: '배송 출발 전 안내', transit: '배송 일정 안내', delayed: '배송 지연 사과 및 안내',
    refund: '배송 지연에 따른 환불 안내', delivered: '배송완료 안내',
  }[phase];
  return {
    ...result, expectedLines, checkLabels, subject, offerRefund: phase === 'refund' && !claimReply,
  };
}

export function analyzeFiles(body, now = Date.now()) {
  if (body && Object.hasOwn(body, 'statusText')) return analyzeV2(body, now);
  const inquiry = readFields(body?.inquiryText, CASE_KEYS, '배송 문의 TXT', ['delivered_at']);
  const policy = readFields(body?.policyText, POLICY_KEYS, '배송 규정 TXT');
  if (policy.latest_confirmed !== 'yes') {
    throw new InputError('규정 최신성이 확인되지 않았습니다 (latest_confirmed).');
  }
  for (const key of POLICY_KEYS) {
    if (policy[key] !== SUPPORTED_POLICY[key]) {
      throw new InputError('실습에서 승인된 DELAY-01 v1 규정과 다릅니다 (' + key + ').');
    }
  }
  if (!/^DLY-\d{3,10}$/.test(inquiry.case_id)) {
    throw new InputError('문의 ID는 DLY-001과 같은 형식이어야 합니다 (case_id).');
  }
  const scannedAt = parseSeoul(inquiry.scan_at);
  if (!Number.isFinite(scannedAt) || scannedAt > now) {
    throw new InputError('배송 기록 시각은 미래가 아닌 유효한 한국시간이어야 합니다 (scan_at).');
  }
  const deliveredAt = inquiry.delivered_at ? parseSeoul(inquiry.delivered_at) : null;
  if (deliveredAt !== null &&
      (!Number.isFinite(deliveredAt) || deliveredAt < scannedAt || deliveredAt > now)) {
    throw new InputError('배송완료 시각은 기록 시각 이후의 유효한 한국시간이어야 합니다 (delivered_at).');
  }
  if (!['이동 중', '배송완료'].includes(inquiry.status) ||
      (inquiry.status === '배송완료' && deliveredAt === null)) {
    throw new InputError('지원 상태는 이동 중 또는 배송완료이며, 배송완료에는 시각이 필요합니다 (status).');
  }
  return {
    id: inquiry.case_id,
    inquiry: inquiry.inquiry,
    status: deliveredAt === null ? inquiry.status : '배송완료',
    scanAt: inquiry.scan_at,
    deliveredAt,
    policyLabel: policy.policy_id + ' ' + policy.version,
    expectedLines: deliveredAt === null ? [
      policy.status_line.replace('{status}', inquiry.status),
      policy.scan_line.replace('{scan_at}', inquiry.scan_at),
      policy.limits_line,
    ] : [],
  };
}
