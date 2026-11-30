import { describe, expect, it } from 'vitest';
import { normalizeClaimFeeValues, parseClaimFeeDocument, parseClaimFeePolicy } from './claim-fees';
const issue = { amount: 3000, payerRole: 'buyer', customerNote: ' TEST 배송비 안내 ', evidence: ' TEST 고객 합의 ', confirmed: true };
describe('claim fee contracts', () => {
 it('requires explicit customer agreement and integral positive money', () => {
  expect(normalizeClaimFeeValues('issue', issue)).toEqual({ ...issue, customerNote: issue.customerNote.trim(), evidence: issue.evidence.trim() });
  for (const delta of [{ amount: 0 }, { amount: 3000.1 }, { amount: 1000001 }, { confirmed: false }, { evidence: '' }, { payerRole: 'arbitrary' }, { autoCharge: true }]) expect(normalizeClaimFeeValues('issue', { ...issue, ...delta })).toBeNull();
 });
 it('customer payment reports cannot submit amounts, timestamps, or confirmation evidence', () => {
  expect(normalizeClaimFeeValues('report_payment', { confirmed: true })).toEqual({ confirmed: true });
  for (const extra of [{ amount: 3000 }, { occurredAt: new Date().toISOString() }, { evidence: 'pretend verified' }]) expect(normalizeClaimFeeValues('report_payment', { confirmed: true, ...extra })).toBeNull();
  expect(normalizeClaimFeeValues('confirm_payment', { amount: 3000, occurredAt: 'not-date', evidence: 'TEST confirmed', confirmed: true })).toBeNull();
  expect(normalizeClaimFeeValues('refund', { amount: 3000, occurredAt: '2026-10-16T01:00:00Z', evidence: 'TEST bank ref', confirmed: true })).not.toBeNull();
 });
 /* 근거 글 필수 해제(20261128104000): 면제·취소 사유만 비워도 된다. 키는 늘 있어야 하고, 비운 글은 ''로 보낸다. */
 it('면제·취소는 사유 없이도 되고, 합의 내용·입금 확인 근거·반환 근거는 여전히 2자 이상이어야 한다', () => {
  for (const kind of ['waive', 'cancel']) {
   expect(normalizeClaimFeeValues(kind, { evidence: '', confirmed: true }), kind).toEqual({ evidence: '', confirmed: true });
   expect(normalizeClaimFeeValues(kind, { evidence: '   ', confirmed: true }), kind).toEqual({ evidence: '', confirmed: true });
   expect(normalizeClaimFeeValues(kind, { evidence: ' TEST 사유 ', confirmed: true }), kind).toEqual({ evidence: 'TEST 사유', confirmed: true });
   expect(normalizeClaimFeeValues(kind, { evidence: '가', confirmed: true }), kind).toEqual({ evidence: '가', confirmed: true });
   /* 모양은 그대로 본다: 키 누락·문자열 아님·1000자 초과·제어 문자·확인 값 false·남는 키. */
   for (const wrong of [{ confirmed: true }, { evidence: '' }, { evidence: null, confirmed: true }, { evidence: 1, confirmed: true }, { evidence: '가'.repeat(1001), confirmed: true },
    { evidence: '줄\n바꿈', confirmed: true }, { evidence: '', confirmed: false }, { evidence: '', confirmed: true, amount: 3000 }]) expect(normalizeClaimFeeValues(kind, wrong), `${kind} ${JSON.stringify(wrong)}`).toBeNull();
   expect(normalizeClaimFeeValues(kind, { evidence: '가'.repeat(1000), confirmed: true }), kind).not.toBeNull();
  }
  for (const evidence of ['', ' ', '가']) {
   expect(normalizeClaimFeeValues('issue', { ...issue, evidence }), `issue "${evidence}"`).toBeNull();
   for (const kind of ['confirm_payment', 'refund']) expect(normalizeClaimFeeValues(kind, { amount: 3000, occurredAt: '2026-10-16T01:00:00Z', evidence, confirmed: true }), `${kind} "${evidence}"`).toBeNull();
  }
  /* 고객의 입금 알림은 그대로다: 확인 값 하나만, true여야 한다. */
  expect(normalizeClaimFeeValues('report_payment', { confirmed: true })).toEqual({ confirmed: true });
  expect(normalizeClaimFeeValues('report_payment', { confirmed: false })).toBeNull();
  expect(normalizeClaimFeeValues('report_payment', { confirmed: true, evidence: '' })).toBeNull();
 });
 it('rejects malformed readback and unexpected private fields', () => {
  const policy = { revision: 1, enabled: false, returnAmount: null, exchangeAmount: null, evidence: '', updatedAt: '2026-10-16T00:00:00Z', accountReady: false };
  const doc = { claimId: '00000000-0000-4000-8000-000000000001', orderId: '00000000-0000-4000-8000-000000000002', claimRevision: 0, revision: 0, claimType: 'exchange', policy, canIssue: false, invoices: [], history: [] };
  expect(parseClaimFeeDocument(doc)).toEqual(doc); expect(parseClaimFeeDocument({ ...doc, payerEmail: 'hidden' })).toBeNull();
  expect(parseClaimFeePolicy({ ...policy, returnAmount: -1 })).toBeNull(); expect(parseClaimFeeDocument({ ...doc, invoices: [{ amount: 3000 }] })).toBeNull();
 });
});
