import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  user: { id: '00000000-0000-4000-8000-0000000a1901' } as { id: string } | null,
  rpc: vi.fn(),
  readPhoto: vi.fn(),
  storeEvidence: vi.fn(),
}));

vi.mock('@/lib/auth/server', () => ({ getCurrentAuthState: async () => ({ user: mocks.user }) }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
/* sharp를 여는 모듈은 통째로 대체한다. 이 시험은 접수 순서와 거절 이유만 본다. */
vi.mock('@/lib/identity/overseas-evidence.server', () => ({
  evidenceHeaders: { 'Cache-Control': 'private, no-store, max-age=0' },
  sameOrigin: (request: Request) => request.headers.get('origin') === new URL(request.url).origin,
  readPhoto: mocks.readPhoto,
  storeEvidence: mocks.storeEvidence,
}));

import { POST } from './route';

const SUBMISSION = '11111111-1111-4111-8111-111111111111';
const REQUEST_ID = '22222222-2222-4222-8222-222222222222';
const DOMESTIC = { header: 'x-overseas-reason', value: 'domestic_member' };

function upload() {
  return new Request('https://shop.example.test/api/identity/overseas/upload', {
    method: 'POST',
    headers: {
      origin: 'https://shop.example.test',
      'x-photo-consent': 'overseas_photo@2026-11-26',
      'x-submission-id': SUBMISSION,
      'x-document-number-consent': 'not-present',
    },
    body: new Uint8Array([1, 2, 3]),
  });
}

function status(overrides: Record<string, unknown> = {}) {
  return { data: { open: true, intakeStatus: 'open', domesticVerified: false, domesticMember: false, request: null, ...overrides }, error: null };
}

beforeEach(() => {
  mocks.user = { id: '00000000-0000-4000-8000-0000000a1901' };
  mocks.rpc.mockReset().mockImplementation(async (name: string) => (
    name === 'my_overseas_adult_request' ? status() : { data: { status: 'reserved', id: REQUEST_ID }, error: null }
  ));
  mocks.readPhoto.mockReset().mockImplementation(async () => Buffer.from([9, 9, 9]));
  mocks.storeEvidence.mockReset().mockResolvedValue(true);
});

describe('POST /api/identity/overseas/upload', () => {
  it('해외 회원의 사진은 접수한다', async () => {
    const response = await POST(upload());
    expect(response.status).toBe(201);
    expect(response.headers.get(DOMESTIC.header)).toBeNull();
    expect(mocks.storeEvidence).toHaveBeenCalledWith(REQUEST_ID, mocks.user!.id, expect.any(Buffer));
  });

  it('국내 회원(거주 국가 한국·인증 번호 +82)은 사진을 읽기 전에 이유와 함께 거절한다', async () => {
    mocks.rpc.mockImplementation(async (name: string) => (
      name === 'my_overseas_adult_request' ? status({ domesticMember: true }) : { data: null, error: null }
    ));
    const response = await POST(upload());
    expect(response.status).toBe(403);
    expect(response.headers.get(DOMESTIC.header)).toBe(DOMESTIC.value);
    expect(mocks.readPhoto).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalledWith('reserve_overseas_adult_photo', expect.anything());
    expect(mocks.storeEvidence).not.toHaveBeenCalled();
  });

  it('접수가 닫혀 있어도 국내 회원에게는 휴대폰 본인확인 안내가 먼저다', async () => {
    mocks.rpc.mockImplementation(async (name: string) => (
      name === 'my_overseas_adult_request' ? status({ open: false, intakeStatus: 'review_paused', domesticMember: true }) : { data: null, error: null }
    ));
    const response = await POST(upload());
    expect(response.status).toBe(403);
    expect(response.headers.get(DOMESTIC.header)).toBe(DOMESTIC.value);
  });

  it('상태를 읽은 뒤 국내 회원이 된 경우에도 DB 거절을 같은 이유로 돌려주고 사진을 저장하지 않는다', async () => {
    mocks.rpc.mockImplementation(async (name: string) => (
      name === 'my_overseas_adult_request'
        ? status()
        : { data: null, error: { code: '42501', message: 'overseas_domestic_member' } }
    ));
    const response = await POST(upload());
    expect(response.status).toBe(403);
    expect(response.headers.get(DOMESTIC.header)).toBe(DOMESTIC.value);
    expect(mocks.storeEvidence).not.toHaveBeenCalled();
  });

  it('다른 권한 거절은 이유 머리 없이 403이다', async () => {
    mocks.rpc.mockImplementation(async (name: string) => (
      name === 'my_overseas_adult_request' ? status() : { data: null, error: { code: '42501', message: 'overseas_intake_closed' } }
    ));
    const response = await POST(upload());
    expect(response.status).toBe(403);
    expect(response.headers.get(DOMESTIC.header)).toBeNull();
  });

  it('접수가 닫혔거나 이미 인증된 회원은 409다', async () => {
    mocks.rpc.mockImplementation(async () => status({ open: false, intakeStatus: 'store_closed' }));
    expect((await POST(upload())).status).toBe(409);
    mocks.rpc.mockImplementation(async () => status({ domesticVerified: true }));
    expect((await POST(upload())).status).toBe(409);
    expect(mocks.readPhoto).not.toHaveBeenCalled();
  });

  it('로그인하지 않았거나 같은 사이트 요청이 아니면 DB를 부르지 않는다', async () => {
    mocks.user = null;
    expect((await POST(upload())).status).toBe(401);
    mocks.user = { id: '00000000-0000-4000-8000-0000000a1901' };
    const foreign = new Request('https://shop.example.test/api/identity/overseas/upload', { method: 'POST', headers: { origin: 'https://evil.example.test' } });
    expect((await POST(foreign)).status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
