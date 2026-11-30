# 어드민 화면 정리 — 인수인계 (2026-11-30)

어드민 화면 정리 작업을 이 문서만 읽고 이어갈 수 있게 썼다. 규칙은 [admin-screen-rules.md](admin-screen-rules.md), 문구 규칙은 [admin-copy-guide.md](admin-copy-guide.md)가 정본이다. 이 문서는 **어디까지 했는지, 무엇이 남았는지, 어떻게 이어서 하는지**만 담는다.

- 날짜와 시각은 모두 KST다.
- 직접 확인하지 못한 것은 '추정' 또는 '미확인'이라고 적었다.
- 작업 중에 쓴 조사 문서·계약 문서·브라우저 확인 스크립트는 세션 임시 폴더에 있었고 며칠 뒤 지워진다. 이어서 하는 데 필요한 내용은 이 문서에 옮겼다. 끝난 영역의 화면별 조사 결과(판매·배송 266건 등)는 옮기지 않았다.

## 1. 한눈에

- **무슨 작업인가**: 2026-11-25 제품 책임자가 상품등록 화면을 직접 써 보고 "규칙성·직관성·정합성 없이 만들어졌다"고 했다. 어드민 전체를 문구·로직·화면까지 정리하기로 하고, 화면 규칙('글보다 화면' 5단계 + 규칙 8개)을 정해 영역별 PR로 적용해 왔다.
- **끝난 영역**: 상품등록(#750) → 상품 관리 나머지(#751, 상태 이름 통일 #754) → 판매·배송(#760과 그 후속인 근거 글 정리 #766).
- **남은 영역**: CS → 전시·마케팅 → 설정. **세 영역 모두 화면별 조사를 시작하지 않았다.**
- **진행률**: 작업량 기준 약 65~70%(추정). 판매·배송 PR(#760) 뒤 약 65%로 어림했고 후속 PR이 조금 더했다. 어드민 화면 경로는 115개(`app/admin/**/page.tsx`), 옛 방식 선택 칸 허용 목록 `LEGACY_PICKERS`는 33곳에서 25곳으로 줄었다.
- **멈춘 날과 이유**: 2026-11-30. 제품 책임자가 "이 pr까지만 머지하고 배포하고, 남은 작업들은 나중에 진행할 수 있도록 문서화하고 기록남겨줘"라고 했다. CS는 시작하지 않았다.
- **이어서 할 때 읽는 순서**: ① [admin-screen-rules.md](admin-screen-rules.md) ② [admin-copy-guide.md](admin-copy-guide.md)(특히 원칙 10) ③ 저장소 루트 `AGENTS.md` ④ 이 문서의 2절(이미 정한 것)·7절(진행 방법)·부록 ⑤ 4절에서 다음 영역(CS)의 화면 목록을 보고 조사를 시작한다.
- **합격 기준**: 처음 보는 운영자(MD·CS·물류 담당, 개발자가 아니다)가 누구에게도 묻지 않고 맞게 쓴다.
- **추적 이슈**: [#765](https://github.com/icons-hq/icons-ip/issues/765) — 남은 영역과 결정 대기를 추적한다. 이어서 할 때 이 이슈에 진행을 적는다.

## 2. 이미 정한 것 (다시 묻지 않는다)

### 2.1 제품 책임자가 직접 말한 것

| 결정 | 근거(언제·무슨 말) |
|---|---|
| 적용 순서는 상품등록 → 상품 관리 나머지 → 판매·배송 → CS → 전시·마케팅 → 설정 | 2026-11-25 질문 8개에 "권장안대로"라고 승인 |
| 머지(= 운영 배포)는 PR마다 확인받는다 | 같은 승인. #750·#751·#754·#760 모두 "통과하면 머지"라는 답을 받은 뒤 머지했다 |
| 규칙 8개를 문서와 검사로 고정한다 | 2026-11-25 승인. `docs/admin-screen-rules.md`, `lib/admin/screen-rules-contract.test.ts` |
| 설명 글보다 화면이 이끌게 한다('글보다 화면') | 2026-11-25 "UI/UX적으로 자연스럽게 사용자를 유도할 수 있는 방향이면 텍스트 문구보다 그게 훨씬 효율적이고 고급스러우니까 … 마치 애플식 UI/UX처럼" |
| 설명이 꼭 필요한 칸은 이름 옆 동그란 "?"에 쉬운 말로 쓴다 | 2026-11-25 "초등학생도 쉽게 이해할 수 있는 설명". 그 뒤 '글보다 화면'으로 좁혀져 "?"는 마지막 수단이 됐다 |
| 대상을 고르는 칸은 창을 띄워 검색 + 페이지 목록으로 통일한다 | 2026-11-25 "모달창 띄워서 페이징 리스트 + 검색" |
| 고를 수 없는 항목은 목록에 보이지 않는다 | 2026-11-25 "애초에 안 보여야" |
| 늘 보이는 글은 돈·되돌릴 수 없는 결과·필수 조건 한 줄만 둔다 | 2026-11-25 승인. '화면에 안 보이는 결과는 글 한 줄로 남긴다'는 단서는 작업자가 붙였고 제품 책임자가 반대하지 않았다 |
| 저장 = 적용. 승인 근거·확인 체크·초안/활성화 이중 구조 같은 브레이크를 두지 않는다 | 2026-11-19 예약판매 등록 사고 뒤의 지시: 승인 문서는 필요 없고 MD가 등록하면 그대로 완료되게 할 것, 필요 없는 브레이크를 없앨 것 |
| 다만 돈·재고를 바로 바꾸는 되돌릴 수 없는 버튼에는 숫자를 말하는 확인창을 한 번 둔다 | 위 방침을 적용하면서 작업자가 붙인 단서다. `AGENTS.md`의 `adminConfirm` 규칙과 같고 제품 책임자가 반대하지 않았다 |
| 필수 누락은 저장을 누를 때만 알린다. 반쪽 상태는 '보이지 않게, 팔리지 않게'가 기본이다 | 2026-11-19 MD와 합의 |
| 질문은 핵심만 묶어서 한다. 나머지는 원칙으로 정해 기록하고 마지막 보고에 모아 알린다 | 2026-11-12 지시: 답해야 할 질문이 너무 많으니 나머지는 알아서 정할 것. 물을 것은 돈·법·되돌리기 어려운 일 가운데 원래 요청과 업계 관행이 갈리는 것뿐이다 |
| 짧은 지시를 원래 요청을 뒤집는 뜻으로 해석하지 않는다 | 2026-11-11 지적. 결정 기록에는 원문을 인용하고 작업자의 해석은 '해석'이라고 따로 적는다. '사용자 확정'은 그 동작을 직접 고른 경우에만 쓴다 |
| 한국어는 자연스럽게 쓴다. 번역투를 쓰지 않는다 | 2026-11-25 지적: 영어를 직역한 듯해 읽어도 뜻을 알기 어려운 문구가 많다. `docs/admin-copy-guide.md` 원칙 10. 보고와 질문도 같은 기준이다 |
| 상태 이름은 '게시 상태' 하나로 쓴다 | 2026-11-26 "게시 상태로 통일해", 이어서 "전부 게시상태로 바꿔줘". 값(전시·전시중지)과 '전시 기간'·'전시 여부'는 요청에 없어 그대로 두었다 |
| 어려운 일(설계·계획·검사)은 상위 모델, 정해진 대로 하는 단순 구현은 하위 모델에 노력 최대로 맡긴다 | 2026-11-25 지시(설계·계획·검사는 fable 5.2, 단순 작업·단순 구현은 sonnet 5.5 max). 이 작업에만 해당하는지 늘 해당하는지는 말하지 않았다 |
| PR 본문과 커밋 메시지에 AI 출처 표기를 넣지 않는다 | `AGENTS.md` '작업 계획과 Git' |
| 판매 시기는 한 선택(바로 판매 / 기간을 정해 판매 / 예약판매)으로, 예약판매는 일정 한 번 + 옵션 표로, 옵션명은 3개까지, 드물게 쓰는 설정 6개는 한 묶음으로 | 2026-11-25 승인(상품등록 PR에 반영됨) |
| 추가 카테고리를 고객 화면에도 보이게 하는 일은 따로 PR로 한다 | 2026-11-25 승인. 아직 하지 않았다(5절) |

### 2.2 위임받아 원칙으로 정하고 보고한 것

제품 책임자가 직접 고른 것은 아니다. 위 방침에서 끌어내 PR 본문과 보고로 알렸고, 반대 없이 머지 승인을 받았다. 남은 영역에도 같은 원칙을 쓴다.

| 원칙 | 처음 정한 곳 |
|---|---|
| 돈·재고·주문 상태 로직(금액 계산, 상태가 바뀌는 순서, 결제사 호출, 재고 이동, 메일·알림 조건)은 바꾸지 않는다. 바꾸는 것은 화면·문구·확인창·선택창·잠금이다 | #760 |
| 고객 화면의 글자와 동작은 바꾸지 않는다. 고객과 함께 쓰는 이름표·부품은 어드민용을 따로 둔다 | #760 |
| "확인했습니다" 체크는 없애고, 대상·금액·건수를 말하는 확인창 한 번으로 바꾼다. 하루에 수십 번 누르고 되돌릴 수 있는 버튼에는 확인창을 두지 않고 이름을 정확히 한다 | #760 |
| 초안 → 확인 → 활성화처럼 나뉜 저장은 한 번으로 줄이고, 저장 전에 영향받는 범위를 확인창으로 보인다 | #760 |
| 끄면 주문이 막히는 설정은 고를 때 막고 이유와 푸는 곳을 보인다 | #760 |
| 일괄 처리는 조건이 안 맞는 건만 건너뛰고 이유를 보인다 | #751 |
| 근거·사유 글 — **남긴다**: 고객에게 보이는 글, 취소·환불·거부 사유, 예외적인 돈·재고 처리의 기록, 분쟁에서 증빙이 되는 합의, 사람이 "돈이 오갔다"고 확정하는 증빙 한 칸 | 근거 글 정리 PR의 결정 ① |
| 근거·사유 글 — **선택으로 낮춘다**: 처리자·시각·대상이 자동으로 남고 고객에게 보이지 않으며 다른 판정에 쓰이지 않는 글. 돈·의무가 바뀌지 않는 고객 요청 변경(배송지, 배송 방식)의 합의 글도 선택이다 | 결정 ② |
| 근거·사유 글 — **화면에서 뺀다**: 선택으로 낮춘 칸 가운데 감사 기록에만 남아 운영자가 다시 볼 길이 없는 칸. 이력에 다시 보이는 칸은 '메모 (선택)'으로 남긴다 | 결정 ③ |
| 설정 화면의 근거 칸은 DB 함수까지 걷어 낸다 | #751·#760 |
| DB 함수의 시그니처는 바꾸지 않는다(배포는 DB가 먼저라 옛 앱이 새 DB를 부르는 몇 분이 있다). 인자는 남기고 검사만 푼다 | #760·근거 글 정리 PR |
| 앱이 더는 부르지 않는 DB 함수는 지우지 않는다(따로 승인받아 정리) | #760 |
| 새 기능은 만들지 않는다. 조사에서 "새 조회·새 기능이 필요하다"고 나온 것은 후속으로 적는다 | #760 |
| 주문 처리 위치(목록 위 패널·상세 팝업·새 탭 상세)를 하나로 합치지 않는다. 결제수단을 나눠 저장하는 DB 변경도 하지 않는다. '미결제 확인' 메뉴 이름은 그대로 둔다 | #760 |

## 3. 끝난 것

| PR | 머지 | 범위 | DB migration | 운영에서 달라진 것 |
|---|---|---|---|---|
| [#750](https://github.com/icons-hq/icons-ip/pull/750) 상품등록 | 2026-11-25 18:06 (`71d2b14b0`) | 규칙 문서, 공용 부품(선택창·"?" 도움말·선택 카드·되읽기 한 줄), 상품 등록·수정 화면 | `20261126110000`~`20261126112000` 3개. 새 함수 3개, 기존 함수 재정의 없음 | 판매 시기를 한 선택으로, 예약판매는 일정 한 번 + 옵션 표, 대상 고르기는 선택창, 공개 중 상품의 옵션 구성은 그 자리에서 잠금, 내부 값(저장 버전·코드@버전)을 화면에서 뺌 |
| [#751](https://github.com/icons-hq/icons-ip/pull/751) 상품 관리 나머지 | 2026-11-26 11:35 (`500684ae9`) | 상품 목록·일괄 변경, 엑셀, 카테고리, ERP 품목, 재고 대조, 템플릿 3종, 고시 템플릿, 사진 보관함, 연관상품, 상품공지사항 등 화면 20개 | `20261126150000`~`20261126156000` 6개(`152000`은 없다) | 일괄 변경이 막힌 상품만 건너뜀, 근거 칸 제거(카테고리·수령 방식·주문 후 제작), 고시 템플릿 빈 칸 허용, 옵션 표가 빠른 입력(스캐너)에서 글자를 잃던 운영 버그 수정 |
| [#754](https://github.com/icons-hq/icons-ip/pull/754) 이름 통일 | 2026-11-26 12:11 (`378e5e869`) | 상품·공지·연관상품·쇼핑스토리·그룹상품의 상태 이름 | 없음 | '전시상태'·'공개 상태'가 '게시 상태'로. 다시 들어오면 `lib/admin/copy-contract.test.ts`가 막는다 |
| [#760](https://github.com/icons-hq/icons-ip/pull/760) 판매·배송 | 2026-11-27 09:51 (`f465af860`) | 주문·발송, 취소·반품·교환, 정산, 배송 설정 화면 24묶음 | `20261127100000`~`20261127106000` 6개(`103000`은 없다) | 아래 '동작 변화 7가지' |
| [#766](https://github.com/icons-hq/icons-ip/pull/766) 판매·배송 근거 글 정리 (브랜치 `ps/admin-sales-evidence-optional`) | 2026-11-30 PR. 이 문서도 그 PR에 들어간다. 머지 시각과 커밋은 아래 명령으로 확인한다 | #760이 DB 함수 때문에 화면에 남겨 둔 근거·사유 칸 | `20261128100000`~`20261128105000` 6개. 함수 27개 재정의, 새 함수 없음, CHECK 14개와 NOT NULL 1개 완화 | 다시 볼 수 없던 칸은 없어지고, 이력에 보이는 칸은 '(선택)', 돈이 오간 증빙 칸은 필수 유지. 요청번호(`C00021`) 그대로 검색, 선물·정기구매에 주문번호, 부분 반품 품목 수량 |

마지막 PR의 번호와 머지 여부는 이렇게 확인한다.

```sh
gh pr list --repo icons-hq/icons-ip --state all --search "head:ps/admin-sales-evidence-optional"
```

마지막 PR의 배포에서 알아 둘 것:

- 표 제약 15곳을 바꾸면서 각 표를 잠깐 잠근다. 표를 반대 순서로 읽는 조회와 그 몇 밀리초가 겹치면 DB 변경 적용이 실패할 수 있다. 그때는 배포를 다시 돌리면 된다(자료가 잘못 저장되지는 않는다). 주문이 적은 시간에 머지하기를 권했다.
- 바꾸는 제약 가운데 10개는 자동으로 붙은 이름이다. 운영의 이름이 다르면 migration이 실패하고 배포가 멈춘다(조용히 넘어가지 않게 `if exists`를 쓰지 않았다). 운영 이름은 확인하지 못했다.
- 앱만 예전 버전으로 되돌리면, 메모 없이 적은 운영 확인액이 있는 요청은 옛 화면의 사유 정정 창이 열리지 않는다. 금액·환불·상태에는 영향이 없다.
- 운영 DB는 보지 않았다(표 크기, 자체 계좌 무통장·착불·택배 외 수령 방식이 실제로 쓰이는지).

**#760이 운영에서 바꾼 동작 7가지**(머지 전에 제품 책임자에게 알린 것):

1. 지역별 추가배송비는 [저장하고 적용] 한 번이고, 겹치는 이전 설정이 함께 끝난다.
2. 지역별 추가배송비를 새로 만들 때 기본값이 채워진다.
3. 배송 안내 템플릿을 고쳐 저장하면 그 템플릿을 쓰는 상품의 안내가 함께 바뀐다. 상품 엑셀에 옛 버전 번호가 실려 와도 지금 내용이 적용된다.
4. 출고지가 기본 택배사로 쓰는 택배사는 끌 수 없다.
5. 지역표 금액의 쉼표를 엄격하게 읽는다(`3,00`은 오류).
6. 결제수단 이름이 '결제사 결제(카드·가상계좌·계좌이체)'로, 메뉴가 '선물 내역'·'정산 내역'으로 바뀌었다. 엑셀의 일부 열 이름이 화면과 같아졌다.
7. 자동 거래확정 확인창의 숫자는 다음 실행 한 번(최대 1,000건)의 값이다.

## 4. 남은 영역

**세 영역 모두 화면별 문제 조사부터 해야 한다.** 아래 표는 메뉴(`lib/admin/navigation.ts`)와 경로(`app/admin/`)에서 확인한 화면 목록이고, '알려진 단서'는 글자 검색과 앞선 PR의 기록에서 나온 것일 뿐 조사 결과가 아니다.

표 읽는 법: 화면 부품은 `components/admin/` 아래, 서버 액션은 `app/admin/` 아래의 파일이다. 서버 액션은 화면 부품이 가져오는 파일을 세 단계까지 따라가 모은 것이라, 공용 부품이 부르는 액션이 섞여 있거나 빠진 것이 있을 수 있다. 조사할 때 다시 확인한다.

묶음 수 어림의 근거: 상품 관리는 화면 20개에서 문제 164건·묶음 18개, 판매·배송은 문제 266건·묶음 24개가 나왔다.

### 4.1 CS

메뉴 그룹 '문의/리뷰관리'(8개 메뉴, 경로 12개)다. '고객관리' 그룹은 승인된 순서의 낱말에 따로 없지만 판매·배송 PR이 "뒤 PR에서 한다"고 미뤘다(판매방해 고객관리). CS와 함께 조사하는 것을 권한다(권고).

| 메뉴 | 경로 | 화면 부품 | 서버 액션 |
|---|---|---|---|
| 고객문의 관리 | `/admin/cs/inquiries`, `/admin/cs/inquiries/[inquiryId]` | `screens/InquiryQueueScreen.tsx`, `screens/InquiryDetailScreen.tsx`, `screens/CustomerServiceDialog.tsx` | `inquiry-actions.ts`, `inquiry-reply-template-actions.ts`, `inquiry-purchase-history-actions.ts`, `customer-actions.ts` |
| 상담하기 | `/admin/cs/chat` | `screens/InquiryChatScreen.tsx` | `inquiry-chat-actions.ts`, `inquiry-file-actions.ts`, `inquiry-actions.ts`, `inquiry-reply-template-actions.ts` |
| 문의 관리 | `/admin/cs/qna` | `screens/QnaConsoleScreen.tsx` | `qna-actions.ts`, `cs-reply-actions.ts`, `cs-draft-actions.ts` |
| 리뷰 관리 | `/admin/cs/reviews` | `screens/ReviewConsoleScreen.tsx`, `ReviewTypePolicyPanel.tsx` | `review-actions.ts`, `review-best-actions.ts`, `review-type-policy-actions.ts`, `cs-reply-actions.ts`, `cs-draft-actions.ts` |
| 리뷰 이벤트 | `/admin/cs/review-events`, `/admin/cs/review-events/new`, `/admin/cs/review-events/[eventId]`, `/admin/cs/review-events/templates` | `screens/ReviewEventListScreen.tsx`, `screens/ReviewEventEditorScreen.tsx`, `screens/ReviewEventTemplatesScreen.tsx` | `review-event-actions.ts` |
| 리뷰 인사이트 | `/admin/cs/review-insights` | `screens/ReviewInsightsScreen.tsx` | 추적에 없음(읽기 화면으로 보인다) |
| FAQ 관리 | `/admin/cs/faq` | `screens/FaqScreen.tsx`, `screens/FaqEntryForm.tsx` | `faq-actions.ts` |
| 운영자별 처리 이력 | `/admin/cs/operator-history` | `screens/InquiryOperatorHistoryScreen.tsx` | 추적에 없음(읽기 화면으로 보인다) |

고객관리 그룹:

| 메뉴 | 경로 | 화면 부품 | 서버 액션 |
|---|---|---|---|
| 해외 성인 인증 | `/admin/settings/overseas-adult` | `OverseasAdultConsole.tsx` | 서버 액션이 아니라 `app/api/admin/overseas-adult` 경로를 부른다 |
| 회원 관리 | `/admin/community/members`, `/admin/community/members/kakao-unlinks`, `/admin/customers/[userId]`, `/admin/customers/[userId]/store-credits` | `sections/Members.tsx`, `screens/KakaoUnlinkWithdrawalQueueScreen.tsx`, `screens/CustomerDetailScreen.tsx`, `screens/StoreCreditForms.tsx` | `member-actions.ts`, `member-verification-actions.ts`, `member-withdrawal-actions.ts`, `customer-actions.ts`, `coupon-revoke-actions.ts`, `store-credit-actions.ts` |
| 고객등급 관리 | `/admin/marketing/customer-grades` | `screens/LoyaltyPolicyScreen.tsx` | `loyalty-policy-actions.ts` |
| 타겟 세그먼트 | `/admin/marketing/segments`, `/admin/marketing/segments/new`, `/admin/marketing/segments/[segmentId]` | `screens/CustomerSegmentsScreen.tsx`, `screens/CustomerSegmentEditorScreen.tsx`, `MemberActivitySettingsPanel.tsx` | `customer-segment-actions.ts`, `member-activity-actions.ts` |
| 판매방해 고객관리 | `/admin/sales/purchase-restrictions` | `screens/PurchaseRestrictionsScreen.tsx`, `screens/PurchaseRestrictionForms.tsx`, `screens/PurchaseRestrictionReleaseGrid.tsx` | `purchase-restriction-actions.ts`, `purchase-restriction-batch-actions.ts`, `purchase-restriction-release-actions.ts` |

알려진 단서:

- `LEGACY_PICKERS`: `components/admin/screens/CsReplyTemplateTools.tsx`(상담 답변 템플릿 고르기), `components/admin/screens/InquiryReplyTemplateTools.tsx`(고객문의 답변 템플릿 고르기), `components/admin/screens/InquiryChatScreen.tsx`(문의 상담 화면의 목록 검색), `components/admin/screens/ReviewEventTemplatesScreen.tsx`(리뷰이벤트 문구 템플릿 관리·고르기).
- 근거 칸과 확인 체크: 리뷰 유형 설정(`components/admin/ReviewTypePolicyPanel.tsx`)에 '설정 근거'와 확인 체크가 있다. 판매방해 고객 등록(`components/admin/screens/PurchaseRestrictionForms.tsx`)에 근거 글·'근거 주문번호'·확인 체크가 있다. 2.2절의 판정 원칙으로 가른다(구매제한 사유는 고객 조치의 근거라 남길 쪽으로 보인다 — 추정).
- 옛 문구: 저장 결과를 모를 때의 버튼이 아직 `같은 요청으로 결과 확인`이다(`screens/QnaActionPanel.tsx`, `screens/ReviewActionPanel.tsx`, `screens/CsEditorDraftNotice.tsx`, `app/admin/cs-draft-actions.ts`, `lib/admin/cs-reply-mutations.server.ts`). 정한 말은 `저장됐는지 확인`이다(부록 B).
- 해외 성인 인증 화면(#752·#756·#758·#759)과 회원 상세의 인증 시도 초기화(#762)는 화면 규칙을 정한 뒤 다른 작업이 만들었다. 규칙에 맞는지 본 적이 없다.
- 이 영역의 "?" 도움말 문구집(`lib/admin/help/`)은 아직 없다.

돈·법에 닿는 곳: 리뷰·문의 답변은 고객에게 그대로 보인다. 리뷰 유형 설정은 리뷰 보상 대상에, 고객 상세의 적립금 조정과 쿠폰 회수는 돈에 닿는다. 회원 탈퇴 처리·판매방해 등록은 되돌리기 어렵고, 회원 정보와 해외 성인 인증의 신분증 사진은 개인정보다.

예상 규모: 묶음 12~16개(추정).

### 4.2 전시·마케팅

메뉴 그룹 '스토어 전시관리'(6개)와 '혜택/마케팅'(8개)이다.

| 메뉴 | 경로 | 화면 부품 | 서버 액션 |
|---|---|---|---|
| 홈 전시 관리 | `/admin/display/curations` | `screens/CurationScreen.tsx`, `sections/CurationSection.tsx` | `curation-actions.ts`, `curation-archive-actions.ts`, `home-layout-actions.ts`, `good-reference-actions.ts` |
| 카테고리 전시 관리 | `/admin/display/categories` | `screens/CategoryDisplayScreen.tsx` | `category-display-actions.ts`, `good-reference-actions.ts` |
| 캠페인 관리 | `/admin/display/campaigns` | `screens/CampaignScreen.tsx`, `sections/CampaignSection.tsx` | `campaign-actions.ts`, `campaign-presentation-actions.ts` |
| 쇼핑스토리 | `/admin/display/stories`, `/admin/display/stories/new`, `/admin/display/stories/[storyId]` | `screens/ShoppingStoriesScreen.tsx`, `screens/ShoppingStoryEditorScreen.tsx` | `shopping-story-actions.ts`, `body-template-actions.ts`, `good-reference-actions.ts` |
| 상품 상세 구성 | `/admin/display/detail`, `/admin/display/detail/experience`, `/admin/display/detail/media`, `/admin/display/detail/reviews` | `screens/DetailPresentationScreen.tsx`, `screens/DetailExperienceScreen.tsx`, `screens/DetailMediaScreen.tsx`, `screens/DetailReviewBestScreen.tsx` | `product-detail-presentation-actions.ts`, `product-detail-experience-actions.ts`, `goods-media-actions.ts`, `review-best-actions.ts` |
| 스토어 전시 설정 | `/admin/display/settings` | `screens/StorePresentationScreen.tsx` | `store-presentation-actions.ts` |
| 혜택 등록 | `/admin/sales/coupons/new` | `screens/CouponScreen.tsx`, `sections/CouponSection.tsx` | `coupon-actions.ts`, `coupon-target-actions.ts` |
| 혜택 조회/수정 | `/admin/sales/coupons`, `/admin/sales/coupons/issue` | `screens/CouponScreen.tsx`, `CouponCombinationPanel.tsx`, `CouponIssueWorkspace.tsx` | `coupon-actions.ts`, `coupon-combination-actions.ts`, `coupon-issuance-actions.ts`, `coupon-revoke-actions.ts` |
| 할인 프로모션 | `/admin/sales/discount-promotions`, `/admin/sales/discount-promotions/new`, `/admin/sales/discount-promotions/[promotionId]` | `screens/DiscountPromotionListScreen.tsx`, `screens/DiscountPromotionEditorScreen.tsx`, `screens/DiscountPromotionDetailScreen.tsx` | `discount-promotion-actions.ts` |
| 적립금 지급관리 | `/admin/sales/store-credits` | `screens/StoreCreditConsoleScreen.tsx`, `screens/StoreCreditBatchForm.tsx` | `store-credit-console-actions.ts` |
| 고객 안내 메시지 | `/admin/marketing/messages`, `/admin/marketing/messages/new`, `/admin/marketing/messages/[messageId]` | `screens/MarketingMessagesScreen.tsx`, `screens/MarketingMessageEditorScreen.tsx` | `marketing-message-actions.ts`, `marketing-attachment-actions.ts` |
| 공지 발송 | `/admin/messaging/notifications` | `sections/NotificationSection.tsx` | `notification-actions.ts` |
| 메일 발송 이력 | `/admin/messaging/emails` | `sections/EmailDeliverySection.tsx` | `order-actions.ts` |
| 마케팅 링크 | `/admin/marketing/links` | `screens/MarketingLinksScreen.tsx` | `marketing-link-actions.ts` |

알려진 단서:

- `LEGACY_PICKERS`: `components/admin/CategoryDisplayGoodsPicker.tsx`(카테고리 전시·캠페인·할인 프로모션의 상품 고르기), `components/admin/CouponCategoryPicker.tsx`, `components/admin/CouponIpPicker.tsx`, `components/admin/CouponTargetingFields.tsx`(쿠폰 대상 고르기 3종), `components/admin/ShoppingStoryGoodsPicker.tsx`(쇼핑스토리 관련상품 찾기), `components/admin/screens/ShoppingStoriesScreen.tsx`(쇼핑스토리 목록).
- 근거 칸과 확인 체크: 쿠폰 중복 사용 설정(`components/admin/CouponCombinationPanel.tsx`)에 '설정 근거'와 확인 체크, 쿠폰 지정 발급(`components/admin/CouponIssueWorkspace.tsx`)·할인 프로모션 등록과 끄기(`screens/DiscountPromotionEditorScreen.tsx`, `screens/DiscountPromotionDetailScreen.tsx`)·적립금 일괄 지급(`screens/StoreCreditBatchForm.tsx`)에 확인 체크가 있다.
- 옛 문구: `같은 요청으로 결과 확인`이 쇼핑스토리 본문 템플릿(`components/admin/BodyTemplateTools.tsx`, `app/admin/body-template-actions.ts`)에 남아 있다. '같은 요청'이라는 말은 이 영역의 화면 파일 여러 곳에 더 있다(`git grep -l "같은 요청" -- components/admin`).
- 쇼핑스토리 상품 선택창의 창 제목이 '관련상품 찾기'다. 정한 이름은 '○○ 고르기'다.
- 상태 값 이름(전시·전시중지)을 바꿀지는 6절에 있다.
- 이 영역의 "?" 도움말 문구집은 아직 없다.

돈·법에 닿는 곳: 쿠폰·할인 프로모션·적립금 지급은 모두 돈이다(쿠폰 중복 사용 설정은 할인 대상 금액 계산에 닿는다). 고객 안내 메시지·공지 발송은 고객에게 나가면 되돌릴 수 없고, 광고성 내용이면 수신 동의 규칙에 닿는다. 홈·카테고리 전시는 고객 화면에 그대로 보인다(저장과 반영 사이에 단계가 있는지는 조사에서 확인한다).

예상 규모: 묶음 16~20개(추정). 세 영역 가운데 가장 크다.

### 4.3 설정

메뉴 그룹 '판매자 정보'(10개, 그중 2개는 메뉴에서 숨김)다. '배송관리'와 '템플릿 관리' 그룹은 끝난 영역이다.

| 메뉴 | 경로 | 화면 부품 | 서버 액션 |
|---|---|---|---|
| 운영 준비 | `/admin/settings/operations` | `screens/OperationsSettingsScreen.tsx` | `operations-contact-actions.ts` |
| 시스템 상태 | `/admin/settings/system` | `screens/SystemHealthScreen.tsx` | `system-health-actions.ts`, `ops-alert-digest-actions.ts` |
| 판매자 정보 관리 | `/admin/settings/store` | `screens/StoreSettingsScreen.tsx`, `screens/StoreSettingsForm.tsx` | `store-settings-actions.ts`, `store-branding-actions.ts`, `store-navigation-actions.ts` |
| 매니저 관리 | `/admin/community/roles` | `screens/OperatorDirectoryScreen.tsx`, `screens/OperatorInvitationConsole.tsx` | `operator-directory-actions.ts`, `operator-invitation-actions.ts` |
| 2단계 인증 관리 | `/admin/settings/mfa` | `mfa/OperatorMfaPolicyPanel.tsx` | `operator-mfa-actions.ts` |
| 내 보안 설정(메뉴 숨김) | `/admin/settings/security` | `mfa/AdminMySecurity.tsx` | 추적에 없음 |
| 개인정보 접속기록 | `/admin/settings/access-log` | `screens/PiiAccessLogScreen.tsx` | 추적에 없음(읽기 화면으로 보인다) |
| 적립금 정책 | `/admin/settings/store-credits` | `screens/StoreCreditForms.tsx`, `CustomerRewardPolicyForm.tsx` | `store-credit-actions.ts`, `customer-reward-actions.ts` |
| 기능 공개 관리 | `/admin/settings/features` | `screens/AdultGoodsVisibilityForm.tsx` | `adult-goods-visibility-actions.ts` |
| 운영 스위치(메뉴 숨김) | `/admin/settings/switches` | `screens/OperationsSwitchesForm.tsx` | `operations-switches-actions.ts` |

알려진 단서:

- `LEGACY_PICKERS`: `components/admin/screens/OperatorDirectoryScreen.tsx`, `components/admin/screens/OperatorInvitationConsole.tsx`. 둘 다 '목록 화면'으로 적혀 있다(선택창이 아니라 검색칸과 페이지가 있는 목록이라 걸린 것).
- 근거 칸과 확인 체크: 운영 스위치(`screens/OperationsSwitchesForm.tsx`)는 확인 항목을 모두 체크하고 근거(와 금액)를 적어야 켤 수 있다. 적립금 정책(`screens/StoreCreditForms.tsx`)에 '정책 승인 근거', 고객 보상 정책(`CustomerRewardPolicyForm.tsx`)에 '정책 근거·운영 메모'와 확인 체크, 매니저 배정·초대(`screens/OperatorDirectoryScreen.tsx`, `screens/OperatorInvitationConsole.tsx`)에 확인 체크가 있다.
- 옛 문구: `같은 요청으로 결과 확인`이 매니저 관리 두 화면에 남아 있다. 운영 준비 화면의 적립금 정책 설명이 '정책 승인 근거'를 말한다(`screens/OperationsSettingsScreen.tsx`).
- 판매자 정보의 무통장 계좌 은행 칸은 자유 입력이다(#760 브라우저 확인에서 "설정 PR에서"로 넘김). 클레임 쪽은 은행 목록 + 직접 입력 부품(`ClaimTransferBankField`)을 쓴다.
- 개인정보 접속기록 화면(`screens/PiiAccessLogScreen.tsx`)이 '클레임 상세'라고 부른다. 다른 화면은 '요청 상세'다.
- '거래 기능' 스위치(`private.goods_transaction_runtime.enabled`)는 켜는 어드민 화면이 없다. 운영 스위치 화면에도 없어서 로컬 확인 때 SQL로 켰다. 꺼져 있으면 택배 외 수령 방식·착불·주문 후 제작이 잠겨 보인다. 운영 값은 확인하지 못했다(ADR-0032에는 2026-11-13 기준 꺼짐으로 적혀 있다).
- 이 영역의 "?" 도움말 문구집은 아직 없다.

돈·법에 닿는 곳: 운영 스위치(지연 안내 메일·반품배송비 차감·부분 취소·부분 반품)는 켜는 순간 고객 돈과 메일에 닿는다. 적립금 정책·고객 보상 정책은 돈이다. 매니저 권한·2단계 인증·기능 공개(성인 상품)는 잘못 바꾸면 되돌리기 어렵거나 법에 닿는다. 판매자 정보(사업자 정보·무통장 계좌)는 고객 화면과 법정 표시에 쓰인다.

예상 규모: 묶음 8~10개(추정). 화면 수는 적지만 근거 칸을 DB 함수까지 걷는 일이 섞여 있다.

### 4.4 승인된 순서에 없는 메뉴

승인된 순서의 여섯 낱말에 이름이 없다. 범위에 넣을지는 6절에서 정한다.

| 메뉴 그룹 | 메뉴와 경로 | 화면 부품 |
|---|---|---|
| 홈 | 홈 `/admin` | `sections/Overview.tsx`, `sections/OperatorOverview.tsx` |
| IP·이벤트·티켓 | IP `/admin/catalog/ips`·`/admin/catalog/ips/[ipId]`, 이벤트 `/admin/catalog/events`, 티켓 회차 `/admin/catalog/ticket-types`, 티켓 검표 `/admin/check-in` | `screens/IpScreen.tsx`, `screens/IpIndexScreen.tsx`, `screens/IpWorkspaceScreen.tsx`, `screens/EventScreen.tsx`, `screens/TicketTypeScreen.tsx`, `check-in/TicketCheckIn.tsx` |
| 데이터분석 | 판매분석 `/admin/stats/sales`·`/admin/stats/sales/hourly`, 취소/반품/교환 분석 `/admin/stats/claims`, 고객분석 `/admin/stats/customers`, 방문·유입 분석 `/admin/stats/traffic`, 마케팅 링크 성과 `/admin/stats/marketing`, 혜택 리포트 `/admin/sales/benefit-report` | `screens/StatsSalesScreen.tsx`, `screens/StatsSalesHourlyScreen.tsx`, `screens/StatsClaimsScreen.tsx`, `screens/StatsCustomersScreen.tsx`, `screens/StatsTrafficScreen.tsx`, `screens/BenefitReportScreen.tsx` |
| 커뮤니티(커뮤니티 칸) | 커뮤니티 관리 `/admin/community/moderation` | `sections/Moderation.tsx` |
| 도움말 | 사용 가이드 `/admin/guide`, `/admin/guide/[topic]` | `screens/AdminGuideIndexScreen.tsx` |

- 혜택 리포트(`components/admin/screens/BenefitReportScreen.tsx`)는 `LEGACY_PICKERS`에 '목록 화면'으로 있다.
- IP의 초안 전환(`components/admin/IpPublishControls.tsx`)에 확인 체크가 있다.

### 4.5 끝난 영역에 남은 `LEGACY_PICKERS`

25곳 가운데 12곳은 끝난 영역의 파일이다. 대부분 '목록 화면'(검색칸과 페이지가 있는 목록이라 검사에 걸린 것)이라 선택창으로 옮길 대상이 아니다.

- 상품 관리 9곳: `CategoryErpMappingTable.tsx`, `GoodsGroupOperation.tsx`(메뉴에서 숨긴 그룹상품의 상품 표), `screens/CategoryTemplatesScreen.tsx`, `screens/ErpItemsScreen.tsx`, `screens/GoodsAfterSalesTemplatesScreen.tsx`, `screens/GoodsEventTemplatesScreen.tsx`, `screens/GoodsNoticePresetsScreen.tsx`, `screens/GoodsPhotoLibraryScreen.tsx`, `screens/GoodsSizeTemplatesScreen.tsx`
- 판매·배송 3곳: `screens/PgSettlementScreen.tsx`, `screens/ShippingNoticeTemplatesScreen.tsx`, `screens/ShippingSettingsTemplatesScreen.tsx`

목록 화면이 허용 목록에 계속 남는 것은 검사의 판정 방식 때문이다. 목록 화면을 판정에서 빼도록 검사를 고치면 허용 목록이 실제로 옮길 화면만 남는다(제안, 작음).

## 5. 남은 후속

끝난 PR들이 '후속'·'이번에 하지 않은 것'으로 남긴 것이다. 크기는 어림이다(소 = 파일 몇 개, 중 = DB 변경이나 새 조회가 따라옴). '결정'이 '예'인 줄은 6절에 선택지가 있다.

| 영역 | 내용 | 왜 남겼나 | 크기 | 결정 | 출처 |
|---|---|---|---|---|---|
| 상품 | 추가 카테고리를 고객 화면 카테고리에도 보이기 | 따로 PR로 하기로 승인됨. 지금은 어드민 검색용이고 도움말이 사실대로 말한다 | 중 | 아니오 | #750·#751 |
| 상품 | 저장된 상품의 예약판매를 상품 저장과 한 번에 | 저장된 상품을 한 번에 저장하는 DB 경로가 필요. 지금은 [예약판매 저장]을 빠뜨리면 막고 안내한다 | 중 | 아니오 | #750 |
| 상품 | 옵션 이름만 바꾸는 길 | 지금은 옵션명을 고치면 옵션이 새로 만들어진다 | 중 | 아니오 | #750 |
| 상품 | 진열 순서를 끌어서 바꾸는 화면 | 새 화면 | 중 | 아니오 | #750 |
| 상품 | 착불·목록 색상칩·배송비 규칙을 쓸 수 있는지 고르기 전에 알리기 | 서버 값을 화면에 넘겨야 한다. 거래 스위치로 잠기는 부분은 #751·#760이 풀었고 나머지는 다시 확인이 필요하다(미확인) | 소 | 아니오 | #750 |
| 상품 | 고시가 빈 공개 상품은 판매중지로 바꿀 수 없다 | 2026-09부터 있던 DB 가드. 지금은 그 상품만 건너뛰고 이유를 말한다 | 소 | 예 | #751 |
| 상품 | 사방넷 등록에서 금액 칸이 빈 줄은 0원 초안이 된다 | 변환 규칙을 바꾸는 일이라 남김(0원 경고는 뜬다) | 소 | 예 | #751 |
| 상품 | 엑셀 등록의 사방넷 양식에서 연결 IP·브랜드별 IP가 전체 드롭다운이다 | 규칙 1 대상인데 범위에서 빠졌다 | 소 | 아니오 | 규칙 문서 전환 현황 |
| 상품 | 공지: 상품 자동코드 여러 줄 붙여넣기, 지금 홈 팝업으로 걸린 공지의 제목 보이기 | 공지 권한만 있는 계정은 상품 조회 권한이 없다 | 소 | 아니오 | #751 |
| 상품 | 카테고리별 ERP 코드 표에 엑셀 붙여넣기, 상품속성 '가져오기' 목록에서 항목 없는 카테고리 빼기 | 둘 다 새 조회가 필요 | 소 | 아니오 | #751 |
| 상품 | 그룹상품의 선택창 전환과 '미공개' 표기 | 메뉴에서 숨긴 화면이라 최소로만 했다 | 소 | 메뉴에 다시 올릴 때 | #751 |
| 상품 | 고시 템플릿 관리 화면의 원산지 칸을 상품등록과 같은 부품으로, 상품 목록 열 머리의 "?" | 범위에서 뺌 | 소 | 아니오 | #751 |
| 상품 | 상품 수정 화면의 일부 패널에 남은 `같은 요청으로 결과 확인`(정기배송 `GoodsSubscriptionPolicyPanel.tsx`, 배송비 규칙 `GoodsTransactionTermsPanel.tsx`. 규칙 문서는 목록 색상칩·예약 일정도 꼽는다) | 범위에서 뺌 | 소 | 아니오 | #751, 규칙 문서 |
| 상품 | 선택창 버튼의 옛 이름(`카테고리 선택`, `추가구성상품 찾기`, `템플릿에서 가져오기`) | 범위에서 뺌 | 소 | 아니오 | 규칙 문서 |
| 상품 | 상품 목록의 건수 칸 '품절(재고 0)'과 조회 조건·엑셀 요약의 '품절'이 같은 조건인데 이름이 다르다 | 범위에서 뺌 | 소 | 아니오 | 규칙 문서 |
| 상품 | 브라우저 재확인에서 남긴 사소 6건: 사이즈 템플릿의 목록 위 안내 2건, 거래 스위치가 꺼졌을 때 주문 후 제작 잠금 표시가 수령 방식과 다름, 스위치가 꺼지면 이미 저장된 방문수령을 뺄 길이 없음, 옵션 칸을 되돌려도 '저장되지 않은 입력 복구'가 뜸, 연관상품 '담은 상품' 칸 줄바꿈 | 사소 | 소 | 아니오 | #751 댓글 |
| 문서 | 붙여 쓴 '게시상태'가 `docs/runbooks/goods-kc-review.md`와 `docs/PRD.md`에 남아 있다 | 화면 문구가 아니다 | 소 | 아니오 | #754 |
| 판매·배송 | 부분 취소 이력이 있는 무통장 주문은 환불 계좌를 넣을 길이 없다 | 2026-11-25 DB 규칙(`refund_account_finance_started`). 화면은 사실대로 안내만 한다 | 중 | 예 | #760·근거 글 정리 PR |
| 판매·배송 | 주문 패널의 [취소 승인]이 코페이·무통장 주문에서 결제사 확인을 돌려 '결제확인필요'가 된다 | 원래 동작(로직). 확인창이 그 사실을 말하게만 했다 | 중 | 예 | #760 |
| 판매·배송 | 어드민 홈에 '지역별 추가배송비가 끝나 주문이 막힌 출고지' 표시 | 배송정보 관리와 운영 준비에는 표시했고 홈은 하지 않았다 | 소 | 아니오 | #760 |
| 판매·배송 | 정산 건별 표의 '주문번호'가 내부 번호 앞 8자리다 | 정산 조회 함수가 주문번호를 주지 않는다 | 소~중 | 아니오 | #760 |
| 판매·배송 | 상품주문별 엑셀의 '상품 URL' 칸에 상품 번호가 들어간다 | 일부러 남김 | 소 | 아니오 | #760 |
| 판매·배송 | 택배 외 수령 방식·착불을 끌 때 확인창에 영향 상품 수가 없다 | 새 읽기 조회가 필요 | 소 | 아니오 | #760 |
| 판매·배송 | 1366 폭에서 일부 편집 창의 [저장] 줄이 창 안 스크롤 아래에 있다 | 공용 창 부품을 고쳐야 한다 | 소 | 아니오 | #760 |
| 판매·배송 | 앱이 더는 부르지 않는 DB 함수 정리(`admin_withdraw_order_claim`, `admin_read_order_claim_withdrawal`, 옛 배송 안내 템플릿 저장·활성화·상품 찾기, `admin_search_erp_items` 등). 지우기 전에 호출처를 다시 검색한다 | 지우지 않기로 했다(2.2절) | 소 | 예 | #751·#760 |
| 판매·배송 | 확인 인자 검사만 남은 함수 4개(반품↔교환 전환, 사유 정정, 지역별 추가배송비, 묶음그룹). 화면은 늘 true를 보낸다 | 화면에 보이는 변화가 없어 뺐다 | 소 | 아니오 | 근거 글 정리 PR |
| 판매·배송 | 상품 복사·그룹상품 생성이 원본의 배송 안내를 잠금 없이 베낀다 | 템플릿 저장과 겹치면 사본만 직전 내용이 되고 다음 저장 때 따라온다 | 소 | 아니오 | #760 |
| 판매·배송 | 여러 상품 일괄 저장과 같은 순간의 배송 안내 템플릿 저장이 겹치면 템플릿 저장이 실패한다(화면은 "다시 저장") | 남은 교착 한 경우 | 소 | 아니오 | #760 |
| 판매·배송 | 택배사 끄기를 DB 함수도 막기(지금은 화면과 서버 액션만 막는다) | 두 관리자가 몇 초 안에 겹칠 때만 생기는 틈이고 돈·주문 경로가 아니다 | 소~중 | 아니오 | 근거 글 정리 조사 |
| 판매·배송 | 환불 송금 대기 목록에 은행·예금주 보이기 | 개인정보 노출이 늘어 열람 기록 설계가 필요 | 중 | 예 | 근거 글 정리 조사 |
| 판매·배송 | [송금 완료 기록]·[결제사 잔액 조회해 해소]를 송금 담당 권한으로 미리 잠그기 | 화면이 권한을 모른다 | 소 | 아니오 | #760 |
| 판매·배송 | 단건 환불 확정은 화면에 보인 금액을 서버가 다시 대조하지 않는다(일괄은 한다) | 로직 | 중 | 아니오 | #760 |
| 판매·배송 | 취소 승인 확인창 금액: 환불 기록이 생긴 뒤 부분 취소가 더해지는 순서에서 금액이 달라질 수 있다. 화면 흐름에서 그 순서가 가능한지 확인하지 못했다 | 미확인 | 소 | 아니오 | #760 |
| 판매·배송 | 같은 일을 '수거'와 '회수'로 섞어 부른다(버튼 [승인하고 수거 시작], 단계 '수거중', 그 밖은 '회수') | 사소로 남김 | 소 | 예 | #760 브라우저 확인 |
| 판매·배송 | 창고에 보내는 양식의 머리글 '착불 환급 문의' | 운송장 회신 파일이 이 머리글을 글자 그대로 검사한다. 바꾸지 않는다 | — | 아니오 | #760 |
| 판매·배송 | 브라우저 확인에서 남긴 사소: 반품/교환지 삭제 뒤 알림 없음, 운송장 형식 저장이 막힌 뒤 포커스, "저장된 방식: … ₩0" 표기, 지역별 추가배송비 '끝냄' 줄에 끝낸 시각 없음, 복구 화면의 빨간 문장이 두 군데, 배송완료 창에 도착 일시만 넣고 닫으면 묻지 않음, 운영 확인액을 지워도 타임라인에 '운영 확인액 기록'으로 남음 | 사소 | 소 | 아니오 | #760·근거 글 정리 PR |
| 판매·배송 | 선물 내역의 기본 조회, 선물·정기구매 엑셀의 내부 번호 열 | 6절 | 소 | 예 | #760 |

**브라우저로 확인하지 못한 것**(로컬 한계 — 8.6절): 결제사 취소가 끝난 뒤의 화면, 가상계좌 환불, 정산 [자료 가져오기], 교환 재출고·회수지 수정·교환품 배송완료 확인, 발송관리 줄의 '인계·수령 확인' 창(출고 전용 운영자에게만 뜬다), 예약 발송 예정일·주문제작·착불 수납 기록의 일부, 퀵·직접배송·화물배송 인계, 선물·정기구매의 줄(자료 없음), 운송장 올리기의 실제 Excel 저장본, 읽기 권한만 있는 계정의 화면, 실제 바코드 스캐너 입력.

## 6. 결정 대기

제품 책임자의 답이 필요한 것만 모았다. 2.1절의 방침대로 한두 묶음으로 압축해 묻고, 답이 없으면 '지금 상태'를 유지한다.

| # | 결정할 것 | 지금 상태 | 선택지와 권고 |
|---|---|---|---|
| 1 | 부분 취소 이력이 있는 무통장 주문의 환불 계좌 | 판정 함수 `private.order_claim_refund_account_blocker`가 `refund_account_finance_started`로 막는다. 고객도 운영자도 넣을 수 없고 화면은 "개발 요청이 필요합니다"라고 안내한다 | **A** 고객이 직접 넣는 길을 연다(끝난 부분 취소는 '환불 시작'으로 보지 않게 판정 수정. 본인 입력 원칙 유지) / **B** 운영자가 대신 넣는다(잘못 옮겨 적으면 남의 계좌로 송금되고 되돌릴 수 없다) / **C** 부분 취소 때 받은 계좌를 다시 쓴다(보관 30일 안에서만) / **D** 그대로 둔다. 권고: 자체 계좌 무통장을 계속 쓰면 A, 쓰지 않으면 D |
| 2 | 사람이 "돈이 오갔다"고 확정하는 증빙 칸을 선택으로 낮출지 | 필수(무통장 입금 근거, 환불 송금 증빙, 부분 취소 송금 근거, 배송비 청구의 입금 확인·반환 근거, 착불의 수납·반환한 곳과 증빙 번호) | 권고: 유지. 시스템이 돈의 움직임을 확인할 수 없는 처리다. 낮추려면 함수 4개의 검사를 더 풀면 된다 |
| 3 | 자체 계좌 무통장·착불·택배 외 수령 방식을 운영에서 실제로 쓰는지 | 운영 DB를 보지 않았다(미확인) | 결정이라기보다 사실 확인이다. 답에 따라 1번과 5절의 우선순위가 달라진다 |
| 4 | 데이터분석(통계) 화면을 범위에 넣을지 | 승인된 순서에 없고 조사하지 않았다 | 권고(추정): 설정 뒤에 가볍게 본다. 읽기 화면이라 이름·내부 값(규칙 4·8) 위주가 될 것이다 |
| 5 | 홈, IP·이벤트·티켓, 커뮤니티 관리, 사용 가이드를 범위에 넣을지 | 승인된 순서에 없고 조사하지 않았다 | 권고(추정): IP·이벤트·티켓은 전시·마케팅과 함께, 홈은 설정 뒤에 본다. 커뮤니티는 공개가 닫혀 있어 미룬다 |
| 6 | 게시 상태의 값 이름(전시·전시중지)과 '전시 기간'·'전시 여부'까지 바꿀지 | 이름만 '게시 상태'로 바꿨다. 2026-11-26에 "값까지 바꾸길 원하면 이어서 하겠다"고 알렸고 답은 없었다 | 권고: 그대로 둔다. 바꾸게 되면 전시·마케팅 PR에서 한다 |
| 7 | 선물·정기구매 엑셀의 내부 번호 열('선물 내부 번호', '신청 내부 번호', '구매자 내부 번호') | 열 이름만 '○○ 내부 번호'로 바꿨다. 선물의 '연결 주문번호'는 실제 주문번호가 됐다 | 권고(추정): 두 기능이 운영에서 꺼져 있으니 다시 켤 때 정한다 |
| 8 | 메뉴 '선물 내역'을 처음 열 때의 조회 | '수락 대기'만 보인다(메뉴 이름은 '선물 내역'으로 바뀌었다) | 권고(추정): 전체로 바꾼다. 급하지 않다 |
| 9 | 고시가 빈 공개 상품의 판매중지를 DB 가드에서 뺄지 | 가드가 막아 그 상품만 건너뛴다 | 권고(추정): 뺀다. 판매중지는 판매를 멈추는 쪽이라 고객에게 해가 없다 |
| 10 | 사방넷 등록에서 금액 칸이 빈 줄을 오류로 막을지 | 0원 초안이 되고 0원 경고가 뜬다 | 권고: 줄 오류로 막는다(#751 리뷰 의견) |
| 11 | 주문 패널 [취소 승인]의 코페이·무통장 경로를 고칠지 | '결제확인필요'가 되고 확인창이 그 사실을 말한다 | 권고(추정): 코페이는 새 결제를 받지 않으니 그대로 두고, 무통장을 계속 쓰면 고친다 |
| 12 | 앱이 부르지 않는 DB 함수를 지울지 | 그대로 있다 | 권고: 남은 영역이 끝난 뒤 따로 migration으로 한 번에. 승인이 필요하다 |
| 13 | 환불 송금 대기 목록에 은행·예금주를 보일지 | 보이지 않는다 | 개인정보 열람 기록을 함께 설계해야 한다. 요청이 있을 때 한다 |
| 14 | '수거'와 '회수'를 한 낱말로 맞출지 | 섞여 있다 | 권고(추정): '회수'로 맞춘다. 단계 이름 '수거중'이 고객 화면·엑셀과 함께 쓰이는지 먼저 확인한다 |

## 7. 진행 방법

큰 PR 네 번(#750, #751, #760, 근거 글 정리)에서 같은 흐름을 썼다. 단계마다 그 단계가 아니면 못 잡았을 결함이 실제로 나왔다. 판매·배송(#760)은 조사부터 PR까지 하루, 머지는 다음 날 아침이었다.

| 단계 | 하는 일 | 산출물 | 이 단계가 실제로 잡은 것 |
|---|---|---|---|
| 1. 화면별 조사 | 영역을 2~3갈래로 나눠 화면마다 규칙 8개와 '글보다 화면' 5단계에 대조한다. 코드만 읽고 고치지 않는다. 문제마다 파일:줄과 고치는 방법을 적는다 | 갈래별 조사 문서, 묶음 계획, '결정 필요' 목록 | 판매·배송 266건. 근거 글 정리에서는 "감사 기록에 남습니다"라는 글 대부분을 운영자가 다시 볼 길이 없다는 것, 근거 열이 비었는지가 상태 판정에 쓰이는 곳이 있다는 것 |
| 2. 결정 추리기 | 조사의 '결정 필요'를 2절 원칙으로 먼저 정하고, 돈·법·되돌릴 수 없는 것만 묻는다 | 결정 기록(원문 인용 + 해석 구분) | #760은 물을 것이 0건이었다 |
| 3. 공통 계약 문서 | 모든 묶음이 읽는 한 장: 절대 규칙, 낱말 표, 이미 정한 결정, 파일 소유, 보고 형식(부록 A·B) | 계약 문서, 묶음별 지시서(소유 파일·조사 항목 번호·migration 번호) | 묶음 24개가 같은 워크트리에서 충돌 없이 끝났고 같은 낱말을 썼다 |
| 4. 묶음 병렬 구현 | 파일 소유가 겹치지 않는 묶음을 동시에 돌린다. 여러 묶음이 만지는 큰 파일은 먼저 쪼개 커밋해 둔다. DB를 고치는 묶음에는 migration 번호를 미리 준다 | 묶음별 보고(한 일·못 한 일·검증·소유 밖 변경 요청·가이드 문구) | — |
| 5. 통합 | 공유 파일을 한 담당이 고친다: `LEGACY_PICKERS` 줄 삭제, `lib/admin/help/index.ts` 등록, `lib/admin/vocabulary.ts`, 가이드와 `lib/admin/guide/changes.ts`, 스모크 등록(`scripts/database-test-shards.mjs`), 문서의 전환 현황. 끝에 전체 검사(tsc·lint·vitest) | 통합 커밋 | 묶음끼리 어긋난 낱말, 가이드가 인용한 옛 문구 |
| 6. 독립 리뷰 | 구현하지 않은 담당이 본다. DB 한 갈래(재정의 함수를 직전 정의와 문장 단위로 대조, 봉인·계약, 잠금·동시성 실측), 화면 2~3갈래(서버 코드를 줄 단위로 대조해 돈·상태 로직이 안 바뀌었는지) | 등급별 지적(막을 것 / 고치면 좋음 / 참고) | #751: 일괄 변경 미리보기가 카테고리 트리 잠금을 쥐어 그동안 고객 결제가 실패(234/234 → 0/568). #760: 무통장 환불 확인창이 뜨지 않고 멈춤. 근거 글 정리: 제약을 바꾸는 순서가 앱 잠금 순서와 반대(교착), 금액이 다른 입금 연결이 이유 없이 승인됨 |
| 7. 로컬 브라우저 확인 | 운영 빌드 + 격리 DB에서 실제로 누른다(8절). 영역별 담당이 동시에 돈다. 확인창이 뜨는지, 말하는 금액이 DB와 같은지, 결과가 고객 화면에 반영되는지 본다 | 등급별 지적, 캡처, 못 본 항목 목록 | #750: 저장된 상품의 예약 입력이 [실제 등록]으로 저장되지 않음 등 4건. #751: 옵션 칸 글자 유실(운영에 있던 버그). #760: 묶음그룹 옮기기에서 화면이 죽음 |
| 8. 수정과 재확인 | 영역별 수정 담당 하나가 리뷰·브라우저 지적을 이어서 고친다. 다시 빌드해 고친 것만 다시 누른다 | 수정 커밋, 재확인 결과 | 재확인에서 새로 나온 것(환불 실행 뒤 응답을 기다리는 동안 복구 화면이 보임) |
| 9. PR | 본문 구성: 요약 / 운영에서 달라지는 것(머지 전 확인) / 배경 / 검증과 확인하지 못한 것 / 참고(고치지 않은 것·후속·배포 영향). PR에 붙는 자동 코드 리뷰(Codex)의 지적은 고치고 스레드에 답한다 | PR | #751: 카테고리 코드 칸을 닫으면 적어 둔 코드가 사라짐. #760: 템플릿 적용과 저장이 겹치는 경합(둘 다 자동 코드 리뷰 지적) |
| 10. 머지 확인 | 운영에서 달라지는 동작을 번호 매겨 알리고 머지해도 되는지 묻는다. 한가한 시간이 필요한 배포면 그것도 알린다 | 제품 책임자의 답 | — |
| 11. 머지와 배포 뒤 실측 | CI 통과를 기다려 squash 머지 → main 실행 확인 → 운영 실측(10절) → 기록 갱신, 격리 스택 정리 | 실측 결과 | — |

덧붙여 지킬 것:

- 브랜치는 영역마다 `origin/main`에서 새로 만든다. 한 영역이 한 PR이다.
- 모델 배정은 2.1절대로 한다. 묶음 담당 지시서에는 "하위 담당을 띄우지 않는다"를 넣는다(하위 담당이 또 담당을 띄워 비용이 크게 늘어난 적이 있다).
- 하위 모델이 쓴 문구는 마지막에 따로 감수한다(번역투).
- 담당이 중간에 끊겨도 남도록 결과 파일을 중간중간 쓰게 한다.
- 어드민 화면을 바꾸는 PR은 `lib/admin/guide/changes.ts`에 운영자 안내를 함께 적어야 CI를 통과한다(`scripts/check-admin-guide-changelog.mjs`).

## 8. 로컬 검증 환경

브라우저 확인은 **운영 빌드 + 격리 Supabase 스택**으로 한다. 이 저장소의 개발 서버(`next dev`)는 자동 브라우저에서 하이드레이션이 되지 않는다. 공유 개발 DB와 원격 DB는 건드리지 않는다.

아래에서 `<저장소>`는 작업 폴더(워크트리), `$S`는 격리 스택 폴더다. Supabase CLI는 전역에 설치된 것(CI와 같은 2.109.1)을 쓴다. `npx supabase`는 쓰지 않는다.

### 8.1 격리 스택 만들기

```sh
cd <저장소>
npm ci --prefer-offline            # 워크트리에는 node_modules가 없다. 심링크는 빌드가 거부한다

S=<오래 남는 폴더>                 # /private/tmp 아래는 3일 지난 파일이 지워진다
mkdir -p "$S"
rsync -a --exclude .temp --exclude .branches supabase/ "$S/supabase/"

# 사본의 config.toml에서 프로젝트 이름과 포트만 바꾼다(저장소의 파일은 고치지 않는다)
sed -i '' -e 's/^project_id = "icons-ip"/project_id = "icons-ip-regux"/' \
  -e 's/5432\([0-9]\)/4756\1/g' \
  -e 's/^inspector_port = 8083/inspector_port = 47568/' "$S/supabase/config.toml"

supabase start --workdir "$S"      # 컨테이너 이름은 supabase_db_icons-ip-regux 등
```

- 포트는 49152보다 아래에서 고른다(위는 macOS가 임시 포트로 써서 가끔 "이미 사용 중"으로 실패한다).
- `supabase db start`로 DB만 띄워 둔 상태에서 `supabase start`를 하면 나머지 서비스가 뜨지 않는다. `supabase stop --workdir "$S"` 뒤 다시 `supabase start`.
- 끝나면 `supabase stop --no-backup --workdir "$S"`.

### 8.2 빌드와 서버

```sh
SUPABASE_WORKDIR="$S" npm run build:local
SUPABASE_WORKDIR="$S" npm run start:local -- -H 127.0.0.1 -p 3371
```

앱 내장 미리보기로 띄우려면 `.claude/launch.json`(git이 무시하는 파일)에 항목을 둔다.

```json
{
  "name": "regux-local",
  "runtimeExecutable": "sh",
  "runtimeArgs": ["-c", "cd <저장소> && SUPABASE_WORKDIR=<S> npm run start:local -- -H 127.0.0.1 -p 3371"],
  "port": 3371
}
```

브라우저에서는 `http://regux.localhost:3371`처럼 하위 호스트로 연다. 로그인 쿠키가 그 호스트에만 묶여 다른 작업의 `localhost` 로그인을 덮지 않는다. 로그인 화면은 `/login`이다.

### 8.3 관리자 계정

`build:local`·`start:local`은 뜰 때마다 로컬 고정 계정을 다시 만들고 권한을 일반 회원으로 되돌린다. 계정의 이메일과 비밀번호는 `scripts/local-supabase-runtime.mjs` 맨 위의 `LOCAL_TEST_ACCOUNT`에 있다(문서·보고에 옮겨 적지 않는다).

**순서: 서버 띄우기 → 승격 → 로그인.** 서버를 다시 띄울 때마다 다시 승격한다.

```sh
docker exec -i supabase_db_icons-ip-regux psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 <<'SQL'
insert into private.operator_memberships(profile_id, manager_role)
  select id, 'primary' from auth.users where email = '<LOCAL_TEST_ACCOUNT의 이메일>'
  on conflict do nothing;
update public.profiles set role = 'admin'
  where id = (select id from auth.users where email = '<LOCAL_TEST_ACCOUNT의 이메일>');
SQL
```

- 역할만 올리고 `private.operator_memberships` 줄이 없으면 `/admin`이 "페이지를 찾을 수 없습니다"로 보인다.
- `manager_role`을 `owner`로 넣지 않는다(역할을 되돌릴 수 없게 막혀 다음 서버 시작이 실패한다).

### 8.4 자료 넣기

운영 연습 시드는 데모 상품 20개와 주문 120건(결제완료 100건 + 발주확인·배송중·배송완료·거래확정·취소 각 4건, 모두 카드 결제이고 결제 기록은 없다)을 넣는다. 같은 세션에서 허용 값을 먼저 정해야 한다.

```sh
{ echo "set app.staging_seed_enabled='admin-ops-v1';"; cat supabase/seeds/admin-ops-staging.sql; } \
  | docker exec -i supabase_db_icons-ip-regux psql -X -U postgres -d postgres -v ON_ERROR_STOP=1
```

- 무통장 흐름은 로컬 고정 계정으로 고객 화면에서 주문해 만든다(판매자 정보에 무통장 계좌를 먼저 등록한다).
- 화면으로 만들 수 없는 상태만 SQL로 만들고, 보고에 "SQL로 상태를 만든 뒤 봤다"고 적는다. `supabase/tests/*.sql`의 시드 앞부분을 잘라 `commit`으로 끝내면 격리 DB에 그대로 들어간다.

### 8.5 migration과 SQL 스모크

```sh
# 저장소의 migration을 스택 폴더에 다시 맞춘다(이름을 옮긴 파일이 남지 않게 --delete)
rsync -a --delete supabase/migrations/ "$S/supabase/migrations/"

supabase migration up --include-all --workdir "$S"   # main의 새 migration만 더한다(자료 유지)
supabase db reset --workdir "$S"                      # 처음부터 다시(초안 migration을 고쳤을 때). 자료와 계정이 지워진다
```

`db reset` 뒤에는 서버를 다시 띄우고(계정이 다시 만들어진다) 승격한다.

스모크는 CI가 부르는 방식 그대로 돌린다(`scripts/database-test-shards.mjs`의 `sql()`).

```sh
C=supabase_db_icons-ip-regux
# 옵션 없음
docker exec -i $C psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 < supabase/tests/<이름>.sql
# { kc: true } — KC 도우미를 앞에 붙인다
cat supabase/tests/helpers/goods_kc_fixture.sql supabase/tests/<이름>.sql \
  | docker exec -i $C psql -X -U postgres -d postgres -v ON_ERROR_STOP=1
# { admin: true } — 접속 사용자를 supabase_admin으로
docker exec -i $C psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1 < supabase/tests/<이름>.sql
```

여러 담당이 같은 격리 DB를 함께 쓰는 동안에는 초안 migration을 되돌리는 트랜잭션 안에서만 확인한다.

```sh
{ echo 'begin;'; cat supabase/migrations/<내 migration>.sql; cat supabase/tests/<내 스모크>.sql; echo 'rollback;'; } \
  | docker exec -i $C psql -X -U postgres -d postgres -v ON_ERROR_STOP=1
```

CI와 같은 조건으로 맞추려면:

- **운영 스위치 기본값 복원**: CI는 `db reset` 뒤 지연 안내 메일·반품배송비 차감·부분 취소·부분 반품 스위치를 꺼진 기본값으로 되돌린다(`.github/workflows/pipeline.yml`의 `Verify operations switches are on, then restore…` 단계). 이 단계의 SQL을 컨테이너 이름만 바꿔 먼저 실행하지 않으면 `order_partial_cancellation` 같은 기존 스모크가 변경과 무관하게 실패한다.
- **자동 발주확인 끄기**: 같은 파일의 `Pause automatic order confirmation…` 단계.
- **legacy 샤드**: `scripts/run-database-smoke-tests.sh`는 `scripts/with-legacy-operator-fixtures.mjs`를 거쳐야 하고, 이 도구는 로컬에서 정해진 프로젝트 이름만 받는다(`icons-ip-regux`로는 돌지 않는다). 이번 작업에서는 픽스처 SQL(`supabase/tests/helpers/operator_access_fixture.sql`)을 스모크와 같은 트랜잭션에 넣어 되돌리는 방식으로만 확인했고 정식 판정은 CI에 맡겼다.
- 일회용 DB를 만드는 동시성·HTTP 스크립트는 로컬에서 돌리지 못했다. CI가 판정한다.
- 운영자 계약에 등록된 함수를 고쳤으면 `supabase/tests/operator_capability_coverage.sql`과 `supabase/tests/operator_capability_guards.sql`을 함께 돌린다.

새 스모크는 `scripts/database-test-shards.mjs`의 샤드 배열(`operators`·`catalog`·`storefront`·`commerce`·`legacy`)에 손으로 등록해야 CI가 돌린다.

### 8.6 여러 담당이 동시에 브라우저 확인하기

- 브라우저 자동화 도구 하나를 여러 담당이 함께 쓰면 서로의 탭을 바꾸거나 닫는다. **담당마다 저장소의 `playwright-core`로 자기 헤드리스 브라우저를 띄운다.** 띄우는 방법의 예는 `scripts/admin-option-typing-browser.mjs`에 있다. 저장소 밖 스크립트에서는 `createRequire('<저장소>/package.json')('playwright-core')`로 불러오고, 맞는 Chromium이 없으면 `chromium.launch({ channel: 'chrome', headless: true })`로 띄운다.
- 처음에 로그인해 `storageState`를 파일로 저장하고 이후 스크립트가 읽어 쓴다. 화면 크기는 1440×900을 기본으로, 표·목록은 1366×768도 본다. 스크립트가 띄운 브라우저는 끝에서 닫는다.
- 담당은 서버·컨테이너를 다시 띄우거나 DB를 reset하지 않는다. 저장소 파일도 고치지 않는다.
- 공통 규칙 한 장에 **자료 나눠 쓰기**를 적는다. 판매·배송에서 쓴 방식: 시드 주문은 주문번호 끝자리 홀수·짝수로 나눔, 출고지를 담당별로 나눔, 전역 설정(거래 스위치·자동 발주확인·배송비 청구 설정)마다 주인 한 명, 앞 담당의 준비가 끝났음을 알리는 빈 표시 파일, 직접 만든 자료의 이름에 담당 표시(`[QA-S]` 등).
- 무엇을 보는가: ① 눌렀을 때 끝까지 되고 결과가 목록·상세·고객 화면·DB에 반영되는가 ② 확인창이 뜨는가(안 뜨고 멈추면 막을 것), 창 위에 뜨는가, 말하는 대상·금액·건수가 실제와 같은가, [돌아가기]를 누르면 아무 일도 없는가 ③ 못 하는 처리가 미리 잠겨 있고 이유가 사실인가 ④ 내부 번호·영문 코드·번역투·화면마다 다른 이름 ⑤ 1440·1366에서 표 넘침·버튼 잘림 ⑥ 두 번 눌러도 한 번만 되는가, 적은 채 닫으면 묻는가 ⑦ 콘솔 오류와 실패한 요청.
- 보고 등급: 막을 것(안 됨·멈춤·틀린 금액·자료 손상) / 고칠 것 / 사소 / 못 본 항목(이유와 함께). 실제로 눌러 본 것만 "됐다"고 적는다.

로컬에서 갈 수 없는 것:

- 결제사(토스·나이스페이)가 연결돼 있지 않다. 카드 결제 취소가 끝난 뒤의 화면, 가상계좌 환불, 정산 [자료 가져오기]는 확인창·잠금·오류 안내까지만 본다.
- 연락처 암호화 설정이 없다. 교환 재출고와 회수지 수정이 열리지 않는다(`/api/admin/claim-contact/context`가 503).
- 계정이 하나라 권한이 낮은 운영자(출고 전용, 읽기 전용)의 화면을 볼 수 없다.
- 성인 인증이 닫혀 있고, 선물·정기구매는 자료를 만들기 어렵다.

## 9. 함정

실제로 겪은 것이다.

| 증상 | 원인 | 피하는 법 |
|---|---|---|
| 확인창이 뜨지 않고 버튼이 '처리 중'으로 멈춘다 | `startTransition(async …)` 안에서 `adminConfirm`을 불렀다. 전환이 끝날 때까지 그 안의 상태 갱신이 보류돼 창이 화면에 나오지 않는다. **전환 안에서 부른 함수가 첫 `await` 전에 확인창을 불러도 같다** | 확인을 먼저 받고 그다음에 전환을 시작한다. 테스트는 호출 순서를 단언한다(확인창을 가짜로 바꾸는 테스트는 못 잡는다). 확인창이 있는 버튼은 브라우저에서 한 번 실제로 누른다 |
| 전환 안에서 건 "기록하는 중…" 같은 표시가 호출이 끝날 때까지 안 보인다 | 같은 원인 | 진행 표시는 전환 밖 상태로 둔다 |
| 선택창에서 다음 단계로 넘어가면 화면 전체가 죽는다 | 같은 자리에서 단계만 바꿔 그리는 `AdminPickerDialog` 둘에 `key`가 없어 앞 단계의 조회 결과를 물려받았다 | 단계마다 다른 `key`를 준다 |
| 기존 부품에 훅을 하나 더했더니 관계없어 보이는 테스트가 깨진다 | 이 저장소의 화면 테스트 가운데 `react` 훅을 호출 순서로 모킹하거나 부품을 함수로 직접 부르는 것이 많다 | 훅을 더하기 전에 그 부품의 테스트 방식을 읽는다. 새 상태는 새 부품에 둔다 |
| 며칠 만에 돌아오니 `supabase db reset --workdir`가 "supabase start is not running"으로 실패한다(컨테이너는 살아 있다) | 임시 폴더(`/private/tmp`)는 3일 지난 파일이 지워져 스택 폴더의 `config.toml` 등이 사라졌다 | 8.1절대로 다시 복사하고 프로젝트 이름·포트를 다시 고친다. 며칠 걸리는 작업의 스택·계약·보고 파일은 오래 남는 폴더에 둔다 |
| 배포에서 `db push`가 migration을 거절한다 | 대기 중에 main에 더 늦은 번호의 migration이 먼저 들어갔거나 같은 번호가 겹쳤다. 운영 배포는 이미 적용된 마지막 번호보다 이른 파일을 받지 않는다 | PR 직전과 머지 직전에 `git ls-tree --name-only origin/main supabase/migrations/`로 대조한다. 겹치면 내 파일을 뒤 번호로 `git mv`하고 저장소 안의 번호 참조와 PR 본문의 표를 함께 고친다 |
| main을 병합한 뒤 내가 고친 함수의 다른 변경이 조용히 사라진다 | main의 새 migration이 같은 함수를 고쳤다(정의문이 아니라 글자 치환으로 고치는 것도 있다). 늦은 번호가 이긴다 | 병합마다 main이 더한 migration에서 내 재정의 함수의 이름을 검색해 직접 읽는다 |
| 재정의한 함수에서 예전에 들어간 예외 처리가 빠졌다 | 옛 migration 파일의 정의를 베꼈다. 그 뒤의 migration이 글자 치환으로 덧붙인 부분이 파일에는 없다 | 지금 DB의 `pg_get_functiondef` 결과에서 시작하고, 직전 정의와 문장 단위로 대조한다 |
| main 병합 뒤 `build:local`이 실패한다 | main이 의존성을 더했다 | `npm ci --prefer-offline` 뒤 다시 빌드 |
| main 병합 직후 `tsc`가 관계없는 오류를 낸다 | 옛 `.next/types`가 남아 있다 | 다시 빌드한 뒤 검사 |
| PR의 미리보기 DB 배포만 실패한다 | 미리보기를 만드는 동안 main이 전진했다(코드 문제가 아니다) | main을 병합하고 다시 돌린다 |
| 자동 머지를 걸 수 없다 | 저장소 설정이 자동 머지를 막는다(`allow_auto_merge=false`) | `gh pr checks <번호> --watch`로 기다렸다가 `gh pr merge <번호> --squash --match-head-commit <sha>` |
| 담당이 사용 한도나 네트워크 오류로 중간에 멈춘다 | — | 새로 띄우지 말고 같은 담당에게 이어서 지시한다(맥락이 유지된다). 결과 파일을 중간중간 쓰게 해 둔다 |
| 메모 없이 처리했더니 상태 판정이 멈추거나 고객 화면 문구가 사라지거나 앞서 적은 메모가 가려진다 | 빈 글의 저장 모양이 열마다 다르다. 회수 확인 근거·교환품 배송완료 근거는 빈 문자열(NULL이면 '미확인'으로 판정), 예약 발송 예정일 사유는 NULL(빈 문자열이면 발송관리 '지연 메모'를 가림), 배송 방식의 고객 요청 글은 키를 남기고 값만 빈 문자열(키 유무로 고객 화면 문구가 정해짐) | 글 칸을 선택으로 낮출 때는 그 열을 읽는 함수를 모두 찾아 저장 모양을 정하고 스모크로 고정한다 |
| 화면 문구만 바꿨는데 가이드 테스트가 깨진다 | 사용 가이드(`lib/admin/guide/topics/*.ts`)가 화면 문구를 글자 그대로 인용하고 테스트가 검사한다 | 문구를 바꾸면 `git grep -n "<옛 문구 일부>" -- lib/admin/guide`로 찾아 함께 고친다 |
| 변경 안내 테스트가 깨지거나 병합 충돌이 난다 | `lib/admin/guide/changes.ts`의 날짜(`week`)는 하나뿐이어야 한다 | 배포 날짜가 넘어가면 항목을 새 날짜로 옮긴다. main과 같은 날짜가 충돌하면 한 항목으로 합친다 |
| 기존 스모크가 내 변경과 무관하게 실패한다 | 격리 DB에 브라우저 확인 때 만든 자료나 켜 둔 스위치가 남아 있다 | `db reset` 뒤 원본 그대로 다시 돌린다. CI처럼 스위치 기본값을 되돌린다(8.5절) |
| 관리자 화면이 갑자기 "권한 없음"·404로 보인다 | 서버를 다시 띄워 계정 권한이 초기화됐다 | 8.3절의 승격을 다시 한다 |
| 직접 `psql`로는 되는데 `db reset`·운영 배포에서 migration이 "multiple commands" 오류로 실패한다 | `E'..\'..'` 꼴 문자열을 Supabase CLI가 잘못 자른다 | 달러 인용(`$r$…$r$`)을 쓰고, 검증은 CLI(`db reset`)로 한다 |
| 새 함수를 익명으로 부를 수 있다 | `revoke … from public`만으로는 막히지 않는다 | `revoke all on function … from public, anon, authenticated, service_role` 뒤 필요한 롤에만 grant |
| 운영자 권한 검사 스모크가 어긋남(drift)을 알린다 | 등록된 함수를 다시 정의하고 계약을 다시 등록하지 않았다 | 같은 migration 끝에서 `private.register_operator_rpc_contract`(내부 함수는 `private.register_operator_internal_contract`)를 다시 부른다 |
| 표 제약을 바꾸는 migration이 운영에서 교착으로 실패할 수 있다 | 제약을 바꾸는 순서가 앱이 표를 잠그는 순서와 반대였다 | 부모 표부터 바꾼다(요청 → 회수 행 → 묶음 → 재출고). 자동으로 붙은 제약 이름은 운영과 같은지 배포 전에 읽어 확인한다 |
| DB가 먼저 배포된 수 분 동안 옛 화면의 저장이 실패한다 | 배포는 DB가 앱보다 먼저 나간다 | 함수 시그니처를 유지하고 옛 호출이 통과하게 한다. 맞출 수 없으면(#751의 일괄 변경) 머지 확인 때 알리고 한가한 시간에 머지한다 |
| zsh 스크립트에서 명령을 찾지 못한다 | 반복 변수 이름을 `path`로 썼다(zsh가 `PATH`와 묶는다) | 다른 이름을 쓴다 |
| PR 본문을 고쳤더니 CI가 한 번 더 돈다 | 본문 수정도 실행을 일으킨다 | 본문은 push 전에 고치고, 재확인 결과는 댓글로 남긴다 |
| 하위 담당이 결과 파일을 못 쓴다 | 이번 작업 환경에서는 임시 폴더에 `.md` 쓰기가 막혀 있었다 | 결과 파일은 `.txt`로 지시한다 |

## 10. 배포 뒤 확인 방법

운영 계정으로 로그인할 수 없으므로, 배포된 파일과 DB의 응답으로 반영을 확인한다. 운영 주소는 `https://xsquare.kr`이다(옛 주소는 이곳으로 넘어온다).

**1) 머지 전에 기준값을 뜬다.** 어드민 경로는 로그인하지 않아도 200으로 응답하고 그 화면의 클라이언트 파일(청크)을 참조한다. 대상 경로들의 청크를 받아 새 문구와 옛 문구가 몇 번 나오는지 센다.

```sh
out=<결과 폴더>; mkdir -p $out/chunks; : > $out/chunks.all
for route in "/admin/cs/reviews" "/admin/cs/inquiries"; do        # 바꾼 화면의 경로
  curl -sL -A "Mozilla/5.0" "https://xsquare.kr$route" -o $out/page.html
  grep -o '/_next/static/[^"\\ ]*\.js' $out/page.html | sort -u >> $out/chunks.all
done
sort -u $out/chunks.all > $out/chunks.txt
while read p; do f=$out/chunks/$(echo $p | tr '/' '_'); [ -f $f ] || curl -sL "https://xsquare.kr$p" -o $f; done < $out/chunks.txt
for s in "<새 문구>" "<옛 문구>"; do echo "$s => $(cat $out/chunks/* | grep -o -F -e "$s" | wc -l | tr -d ' ')"; done
```

- 머지 전: 새 문구 0, 옛 문구 1 이상. 배포 뒤: 새 문구 1 이상, 옛 문구 0.
- 새 문구는 옛 문구의 일부가 아닌 것으로 고른다. 문구가 안 잡히면 `\uXXXX`로 적힌 모양도 찾는다.
- 서버에서 그리는 문구(목록 화면의 글, 변경 안내)는 청크에 없다. 클라이언트 부품의 문구나 새로 더한 속성 이름으로 판별한다.
- 상세 화면에만 쓰는 부품은 가짜 번호의 상세 경로를 열어야 청크가 딸려 온다.

**2) main 실행을 확인한다.** `gh run list --repo icons-hq/icons-ip --branch main --limit 3`으로 실행을 찾고 `gh run watch <실행 번호>`로 기다린다. `deploy-supabase`(migration 적용 줄), `deploy-vercel`(`▲ Aliased https://xsquare.kr` 줄), `smoke-production`이 성공해야 한다.

**3) 새 DB 함수가 있는지 익명으로 불러 본다.** 접속 주소와 공개 키는 위에서 받은 청크에 들어 있다(비밀값이 아니다. 문서나 보고에 옮겨 적지는 않는다).

```sh
U=$(cat $out/chunks/* | grep -o 'https://[a-z0-9]*\.supabase\.co' | sort -u | head -1)
K=$(cat $out/chunks/* | grep -o 'sb_publishable_[A-Za-z0-9_-]*' | sort -u | head -1)
call() { echo "$1 => $(curl -s -X POST "$U/rest/v1/rpc/$1" -H "apikey: $K" -H "Authorization: Bearer $K" \
  -H 'Content-Type: application/json' -d "$2" | cut -c1-160)"; }
call <새 함수 이름> '{<인자>}'
call admin_no_such_function_probe '{}'      # 대조용: 없는 함수
```

- `42501`(권한 없음)이면 함수가 있고 봉인돼 있다. `PGRST202`면 함수가 없다. 대조용 호출이 `PGRST202`인지 함께 본다.
- 인자 이름이 함수와 맞아야 한다(다르면 함수가 있어도 `PGRST202`가 나온다).
- 새 함수 없이 기존 함수만 다시 정의한 PR(판매·배송 근거 글 정리)은 이 방법으로 구분할 수 없다. 배포 로그의 migration 적용 줄로 확인한다.

**4) 남는 한계.** 눌렀을 때의 동작은 운영에서 확인하지 못한다. 같은 빌드를 로컬에서 브라우저로 확인한 결과로 갈음하고, 그 사실을 보고에 적는다.

## 부록 A. 공통 계약에 넣을 것

묶음 담당은 계약 문서와 자기 지시서만 읽고 일한다. 계약에는 아래를 넣는다.

**먼저 읽을 것**: `docs/admin-screen-rules.md` → `docs/admin-copy-guide.md` → `AGENTS.md` → 자기 지시서가 가리키는 조사 문서의 절. 조사는 코드만 읽은 결과라 줄 번호가 어긋나거나 사실과 다르면 코드가 진실이다.

**이미 있는 공용 부품**(새로 만들지 않는다): 규칙 문서의 '부품' 표 전체, 확인창 `lib/admin/confirm.ts`(`adminConfirm`·`confirmAdminSubmit`·`adminPrompt`), 이탈 경고 `useAdminLeaveGuard`, 일괄 처리의 건너뛰기 본보기 `components/admin/GoodsBulkToolbar.tsx`, 확인 체크를 없앤 본보기 `components/admin/ClaimReasonChange.tsx`, 주문 패널과 목록이 함께 쓰는 확인창 본보기 `lib/admin/claim-approval-confirm.ts`.

**절대 규칙**

1. 자기 묶음이 소유한 파일만 고친다(지시서의 소유 목록 + 그 파일의 테스트 + 자기가 새로 만든 파일). 다른 파일은 고치지 말고 보고에 "파일 · 무엇을 · 왜"로 적는다. 소유 밖 파일이 바뀌어 있어도 되돌리지 않는다.
2. 통합 단계만 고치는 파일은 읽기만 한다: `lib/admin/screen-rules-contract.test.ts`, `lib/admin/help/index.ts`, `lib/admin/vocabulary.ts`, `lib/admin/navigation.ts`, `lib/admin/status-tone.ts`, `lib/admin/copy-contract.test.ts`, `lib/admin/guide/**`, `lib/admin/list-export-sheets.ts`, `components/admin/console/**`, `scripts/database-test-shards.mjs`, `docs/**`, `CONTEXT.md`, `AGENTS.md`, 그리고 고객 화면과 함께 쓰는 이름표·부품(판매·배송에서는 `lib/orders.ts`, `lib/orders/claims.ts`, `lib/shipment-delivery.ts`, `components/orders/`였다. 영역마다 다시 정한다). 이 파일에 묶인 테스트가 자기 변경 때문에 깨지면 고치지 말고 "어느 단언이 왜 깨지는지 + 옛 문장 → 새 문장"을 보고한다.
3. 여러 묶음이 함께 쓰는 테스트 파일은 자기 부품의 단언만 좁게 고친다.
4. git 조작을 하지 않는다(commit·stash·checkout·restore·reset·add). 원본은 `git show HEAD:<경로>`로 읽기만 한다.
5. 하위 담당을 띄우지 않는다.
6. 전역 `npm run lint`·`npm run typecheck`·`npm test`·`npm run build`, 개발 서버, `supabase` CLI를 돌리지 않는다(다른 묶음의 중간 상태에 걸린다). 자기 파일만 `npx vitest run <경로>`·`npx eslint <파일>`, 타입은 `npx tsc --project tsconfig.test.json --noEmit --incremental false`의 출력에서 자기 파일 줄만 본다.
7. 화면 문구를 바꾸면 그 문구에 묶인 테스트를 함께 고치고, 가이드에 인용된 문구면 보고에 "옛 → 새"로 적는다.
8. 기존 부품에 훅을 더하기 전에 그 부품의 테스트 방식을 읽는다. 폼 안의 버튼은 `type="button"`, 제출 버튼은 `type="submit"`.
9. 화면 전용 CSS 파일을 만들지 않는다. 색을 고르지 않는다(토큰·`AdminStatusBadge`·`AdminNotice`·kit `Button`). Tailwind 클래스를 문자열 보간으로 조각내지 않는다.
10. 동작·DB·식별자(`data-*`, 폼 `name`, 상태 값, URL)는 지시서가 바꾸라고 한 것만 바꾼다.
11. Next.js는 학습한 것과 다르다. 서버 액션·라우팅을 새로 쓰기 전에 `node_modules/next/dist/docs/`의 문서를 확인하고 같은 폴더의 기존 액션 파일을 본뜬다(권한 검사 포함).
12. 돈·재고·주문·환불·출고에 닿는 로직은 바꾸지 않는다. 조사의 '고치는 방법'이 그런 변경을 요구하면 하지 말고 보고에 적는다. 서버 액션에서 바꿀 수 있는 것은 문구, 확인 체크 값 채우기, 입력 검증의 안내, 읽기 전용 조회 추가뿐이다.
13. 고객 화면의 글자와 동작을 바꾸지 않는다. 고객과 함께 쓰는 파일은 운영자 분기만 고치고, 고친 뒤 고객 분기의 출력이 그대로인지 비교한다.
14. 확인창은 전환(`startTransition`) 밖에서 먼저 받는다. 전환 안에서 부른 함수가 첫 `await` 전에 부르는 것도 안 된다.
15. 조사 항목을 다 하지 못했으면 못 한 항목 번호를 그대로 보고한다. "다 됐다"보다 정확한 상태가 중요하다.

**DB를 고치는 묶음**

- migration 파일 이름은 지시서가 준 번호를 쓴다. 이미 적용된 migration은 고치지 않는다.
- 다시 정의할 때는 지금 DB의 원문(`pg_get_functiondef`)에서 시작해 직전 정의와 문장 단위로 대조한다. 옛 migration 파일을 베끼지 않는다.
- 함수 시그니처를 바꾸지 않는다. 근거를 보내는 옛 호출이 그대로 통과해야 한다.
- 새 함수는 4롤 revoke 뒤 필요한 롤에만 grant한다. 운영자 계약에 등록된 함수를 고치면 같은 migration 끝에서 다시 등록한다.
- 권한 검사·감사 기록·잠금 순서·멱등 처리를 빼지 않는다. CHECK 제약은 `pg_get_constraintdef`로 지금 식을 읽어 바꿀 부분만 바꾼다.
- 격리 DB에서는 `begin … rollback` 안에서만 실행한다. commit·`db reset`·컨테이너 재시작을 하지 않는다.
- 스모크는 "바뀐 동작이 끝까지 간다 / 옛 호출도 통과한다 / 남기기로 한 필수 값은 여전히 거절한다"를 단언하고, migration 없이는 실패하는지도 확인한다. 등록은 통합 단계가 한다.

**문구**: 옆자리 동료에게 말하듯 짧게, 결론부터 쓴다. '~에 대한', '~을 통해', '해당', '~의 경우', 명사 줄잇기, 겹친 부정, 시스템이 주어인 문장을 쓰지 않는다. ID·DB·RPC·매핑·활성화·프리셋·버전·영문 코드값 같은 개발 용어와 내부 값을 쓰지 않는다. 오류 문구는 고칠 방법까지 쓴다. 코드로 확인한 동작만 쓴다. 한 화면에서 정리 뒤 글의 양이 전보다 줄어야 한다.

**도움말**: `lib/admin/help/<화면>.ts`를 새 파일로 만든다(본보기 `lib/admin/help/good-editor.ts`). `what`은 필수, 모두 마침표로 끝나는 '~합니다'체, 한 줄 110자·한 건 합계 260자 이내. 등록은 통합 단계가 한다.

**보고 형식**(마지막 메시지, 700단어 이내): `done`(조사 항목 번호별 한 줄) / `notDone`(번호와 이유) / `verification`(실행한 명령과 통과·실패 수) / `deviations`(지시·조사와 다르게 한 것과 이유) / `needsOrchestrator`(소유 밖 파일에 필요한 변경, 지울 `LEGACY_PICKERS` 줄, 등록할 도움말과 스모크) / `guideUpdates`(가이드·계약 테스트에 묶인 문구 "옛 → 새") / `newTerms`(낱말 표에 없는데 새로 정한 이름) / `dbFollowups`(DB가 요구해 남긴 칸) / `browserChecks`(브라우저에서 꼭 눌러 볼 것) / `openRisks`.

## 부록 B. 낱말 표

화면에 보이는 말이다. 정본은 `lib/admin/vocabulary.ts`와 `docs/admin-copy-guide.md`의 용어 대체표이고, 이 표는 판매·배송 PR의 공통 계약에 있던 것에 그 뒤 바뀐 낱말(†)을 반영했다. 표에 없는 이름을 새로 정하면 보고의 `newTerms`에 적어 다른 묶음과 맞춘다.

| 대상 | 쓰는 말 | 안 쓰는 말 |
|---|---|---|
| 상품·공지·연관상품 등의 상태 이름 | 게시 상태 | 전시상태, 공개 상태, 노출 상태 |
| 상품 게시 상태 값 | 초안 · 공개 · 보관 | 미공개, 비공개, 비노출, 임시저장(상태를 말할 때) |
| 게시 상태 바꾸는 버튼 | [공개로] · [초안으로] · [보관] · [복원] | 복구, 내리기 |
| 판매상태 값 | 판매중 · 소량 재고 · 판매중지 | 정상 판매, 판매 운영, 운영 중 |
| 판매중지 → 판매중 버튼 | [판매중으로] | 판매 재개 |
| 연관상품·공지처럼 켜고 끄는 전시 항목 | 전시 / 전시중지, 기간은 '전시 기간' | 노출, 표시(상태를 말할 때), 활성 |
| 연관상품 화면의 대상 이름 | 연관상품 | 편성, 구성 |
| 공지 화면의 대상 이름 | 상품공지사항(메뉴·제목), 문장 안에서는 '공지' | 상품 공지 |
| 판매 제한(19금) 상품 표시 | 성인 인증 고객에게만 | 비노출 |
| 카테고리 없음 | 미분류 | 분류 미지정, 미지정 |
| 결과를 모를 때 버튼 | [저장됐는지 확인] / [그만두고 다시 하기] | 처리 결과 조회, 같은 요청 결과 확인, 미처리 요청 종료 |
| 결과를 모를 때 문장 | 저장됐는지 확인하지 못했습니다. [저장됐는지 확인]을 누르면 같은 내용이 두 번 저장되지 않습니다. | 요청, 응답, 경합 |
| 다른 사람이 먼저 고침 | 다른 사람이 먼저 바꿨습니다. | 충돌, 버전 |
| 엑셀·표 | 줄 · 열, 열 연결 | 행, 열 짝짓기 |
| 잇는 일 | 연결 | 매핑 |
| 사용 여부 | 사용 / 사용 안 함, 켜기 / 끄기 | 활성 / 비활성, 사용 중지 |
| 지역에 따라 더 받는 배송비 | 지역별 추가배송비(메뉴·제목), 문장 안에서는 '추가배송비' | 추가료, 지역 추가료, 도서산간비 |
| 금액을 고객에게 돌려주는 일 | 환불 | 환급(가상계좌 '환불 계좌'도 환불로) |
| 결제사 이름 † | 결제사(문장 안). 결제수단 값 가운데 결제사를 거치는 주문은 '결제사 결제(카드·가상계좌·계좌이체)' 하나로 부른다 | provider, PG 코드값, 영문 오류 코드, '카드'·'토스 결제(…)'(옛 나이스페이·코페이 주문도 같은 값이라 틀린 이름이 된다) |
| 확인창의 버튼 | 하는 일을 말하는 이름([환불 확정], [발주확인], [거부]) / 취소는 [취소]가 아니라 [돌아가기]·[머무르기] | 확인, 예 |
| 옵션 | 옵션명 · 옵션값 | 옵션 축 |
| 템플릿 | 템플릿 | 프리셋 |
| 선택창을 여는 버튼·창 제목 | [○○ 고르기] (예: [상품 고르기], [카테고리 고르기], [템플릿 고르기]) | 상품찾기, 검색, 불러오기 |
| 선택창 안 줄 버튼 | [선택] | 적용, 추가 |
| 원산지 칸 이름 | 원산지 | 제조국(화면에서) |
| 시각 칸 | 시작 (KST) / 종료 (KST) | 시작일시, 종료일시 |

판매·배송 PR과 그 후속에서 더해진 낱말:

| 대상 | 쓰는 말 | 안 쓰는 말 |
|---|---|---|
| 메뉴 이름 | 선물 내역, 정산 내역 | 선물 수락 대기, 정산 내역 (일별/건별) |
| 출고지의 사용 상태 | 사용 여부(사용 · 사용 안 함) | 새 주문 사용, 비활성 |
| 지역별 추가배송비의 저장 | [저장하고 적용] / [적용하지 않고 저장] | 저장된 정책 활성화, 근거 확인 후 활성화 |
| 택배 외 수령 방식·착불의 저장 | [저장하고 사용] | 근거 확인 후 활성화 |
| 미결제 기한 늘리기 | 기한을 지금부터 24시간 뒤로 | 기한 24시간 연장 |
| 발송관리의 버튼 | [출고지시 내려받기], [발송처리], [방식 바꾸기], [합포장하기] | 등록(발송처리를 뜻할 때) |
| 자동으로 거래를 확정하는 설정 | 자동 거래확정(자동 확정 안 함 / 배송완료 뒤 자동 확정) | — |
| 반품·교환 상세의 버튼 | [보류하기] · [보류 풀기] · [교환으로 바꾸기] · [반품으로 바꾸기] · [사유 고치기] | 사유 정정 확정 |
| 다른 사람이 먼저 바꿨을 때 | [최신 상태 불러오기] | — |
| 결과를 모를 때 같은 내용을 다시 보내기 | [같은 내용으로 다시 저장] | 같은 내용으로 재시도 |
| 취소·반품·교환 한 건과 그 상세 | 요청(요청번호), 요청 상세 | 클레임 상세 |
| 정산 화면 | 가져오기, 비교 결과는 맞음 · 연결 안 됨 · 다름 | 수집(자료를 가져오는 일을 말할 때) |
| 받는 사람 | 수령인 | 수령자, 수취인(엑셀 양식의 열 이름에만 남는다) |
| 선택으로 낮춘 글 칸 | ○○ 메모 (선택) | — |
| 필수로 남긴 증빙 칸 | 입금 근거 (필수), 송금 증빙 (필수), 송금 근거 (필수), 금액이 다른 이유 (필수) | — |
| 선물·정기구매의 주문 칸 | 연결 주문번호, 주문번호 | 연결 주문 내부 번호 |
