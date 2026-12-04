/* AOUAD는 지우학 전용 프레젠테이션이다. 실주문·결제·예약·리워드 서버와 연결하지 않는다.
 * 공개 전환은 이 상수로 서버 라우트와 디렉토리 진입점을 함께 연다.
 *
 * 2026-12-01 오픈 점검(T1-F15): 시연 전용 체험이라 판매 시작 때 일반 고객·권리자·언론에게 보이지 않게 공개를 닫았다.
 * 닫힌 상태에서는 `/ip`·POP-UP(`/popups`)의 카드, `/ip/aouad`, 효산의 기억(`/games/hyosan-memories`), 전용 에셋 모두
 * `platform.manage` 권한 운영자(통합·주매니저)에게만 열린다. 카드는 운영 권한 readback 으로, 나머지는 `canViewAouadPopup()` 서버 게이트로.
 * 계정 없는 사람에게 보여 줄 때는 공유 링크(`lib/aouad-share.server.ts`)를 쓴다 — 카드는 열지 않고 페이지·에셋만 연다. */
export const AOUAD_POPUP_ENABLED = true;
export const AOUAD_POPUP_PUBLIC = false;
