# Toss Production rollout runbook

이 runbook은 토스페이먼츠 **주문서형 결제(구 결제위젯) v2**를 **키 등록 → 테스트 키 위에서
굿즈 gate 공개 → 심사 → 라이브 키 + 단일 actor canary → 목적별 공개 활성화** 순서로 운영한다. 클라이언트 키·시크릿 키,
paymentKey, transactionKey, 승인번호, 원문 응답, 키 fingerprint는 문서·issue·PR·로그·명령
인자에 기록하지 않는다.

코페이는 제거하지 않고 판매 제한 상품 전용으로 대기한다 —
[Korpay Production rollout runbook](./korpay-production-rollout.md)이 그 상태와 잔여 위험을
소유한다. 구현 계약은 `docs/ARCHITECTURE.md` §9·§9.1이 정본이다.

## 확인된 범위

- 기본 PG 재전환은 에픽 [#384](https://github.com/icons-hq/icons-ip/issues/384),
  정본 스펙 [#398](https://github.com/icons-hq/icons-ip/issues/398)에서 2026-09-01 결정으로
  확정했다. 근거는 코페이의 취소 API 부재(건별 메일 수동 취소)·주문 상태 조회 API 부재·
  간편결제 불가다.
- 토스 재계약은 "같은 사이트에서 일반 상품은 토스, 판매 제한 상품(19금)은 별도 PG"
  구조를 고지하고 **서면 확인을 받은** 상태에서 진행한다. 이 확인을 심사 통과, 전자결제
  신청 완료, 라이브 키 발급으로 해석하지 않는다.
- 기존 토스 계약에는 실거래가 없다 — Production 원장의 `provider=toss` 행은 라이브 첫날
  테스트 키 시절의 `paid` 2건뿐이고, 미종결 toss attempt는 0건이다(2026-09-01 prod 실측).
  레거시 토스 런타임은 전면 제거했고 남긴 것은 원장 행·enum 값과 공식 SDK 패키지다.
- 연동 방식은 주문서형 v2 단일 채택이다. API 개별연동(키인)은 별도 상점 계약·카드정보
  취급 부담으로 배제했고, 키 형식 검증이 `test_sk_…` 계열을 거절한다.
- 모든 토스 구현·절차는 공식문서를 **주문서형 v2 기준 최신판**으로 실조회해 근거를
  확보한다. 문서화되지 않은 endpoint·파라미터를 추측해 호출하지 않는다.
  공식문서 ID는 바뀔 수 있으므로 경로를 함께 적는다(2026-10-12 MCP 기준): 8 결제 취소
  `/guides/v2/cancel-payment`, 9 배포 체크리스트 `/guides/v2/deploy-checklist`, 17 결제수단 정책
  `/guides/v2/get-started/payment-methods`, 24 결제 어드민 `/guides/v2/payment-widget/admin`,
  41 웹훅 연결 `/guides/v2/webhook`, 48 주문서형 SDK `/sdk/v2/js/payment-widget`, 59 에러 코드
  `/reference/error-codes`, 121 API 키 접근 정책 `/reference/using-api/api-key-access-policy`,
  122 API 키 `/reference/using-api/api-keys`, 123 인증·멱등키 `/reference/using-api/authorization`,
  126 보안(인바운드 IP) `/reference/using-api/security`, 127 웹훅 이벤트
  `/reference/using-api/webhook-events`, 129 코어 API `/reference`, 248 릴리즈 노트
  `/resources/release-note`. 2026-11-12 재조회에서는 ID가 바뀌었다(결제 이해하기 25
  `/guides/v2/payment-widget`, 결제 어드민 26, 해외결제 21 `/guides/v2/learn/foreign-payment`,
  웹훅 연결 43, 주문서형 SDK 50, API 키 124) — 경로로 찾는다.
- **상점아이디(MID)**: 국내카드(일반결제) MID는 **`iconsi0xvd`**(2026-10-12 사용자 확인), 해외카드
  (원화 인증) MID는 **`iconsi8sr4`**(2026-11-05 접수, 2026-11-12 사용자 확인), 알리페이 MID는 생성
  예정이다. 테스트 키로 만든 결제의 `mId`는 앞에 `t`가 붙는다(`ticonsi0xvd`·`ticonsi8sr4` — 2026-10-12
  결제 어드민 실측: 테스트 모드 결제 UI의 MID가 `t` 접두사로 표시된다; 공식문서 248의 테스트 응답 예시
  MID `tvivarepublica2`도 같은 관례). 결제서비스와 MID는 1:1이고 하나의 결제 UI에 여러 MID의
  결제서비스를 붙일 수 있다(`/guides/v2/payment-widget/admin`). **결제 UI 바인딩이 켜져 있으면**
  (아래 항목) 어댑터는 승인·조회·취소 응답의 `Payment.mId`가 **키 모드의** 허용 MID
  (`lib/payments/toss-config.mjs` — 라이브 상수 `TOSS_ALLOWED_MERCHANT_IDS` = `iconsi0xvd`·`iconsi8sr4`,
  여기에 env `TOSS_ADDITIONAL_MERCHANT_IDS`로 더한 MID; 테스트 키는 각각 `t` 접두로 파생)일 때만 그
  결제로 attempt를 닫는다. 없거나 다르면(다른 모드의 MID 포함) 승인·취소 확정·실패 판정에 쓰지 않고
  `needs_review`(reasonCode `provider_merchant_mismatch`, 증거 `resultCode` `{status}_merchant_mismatch`)로
  격리하며 그 결제를 취소하지 않는다. 해외카드 MID는 허용 목록에만 있다 — 그 MID로 들어가는 결제
  진입(별도 결제 UI·결제수단 버튼)은 만들지 않는다(2026-11-12 결정). 알리페이처럼 새로 계약하는 MID는
  코드 배포 없이 `TOSS_ADDITIONAL_MERCHANT_IDS`(쉼표로 구분한 **라이브** MID)에 더해 재배포한다 — 코드
  상수는 env로 줄일 수 없다. 단 알리페이가 외화(USD) MID라면 원화 주문과 같은 결제 UI에 붙지 않는다
  (`/guides/v2/learn/foreign-payment` "하나의 MID는 하나의 통화") — 허용 목록에 더하는 것만으로 알리페이
  결제가 열리지 않으며 통화·결제 UI는 별도 결정이다.
- **결제의 MID는 키가 아니라 결제 UI(variant)가 정한다.** 주문서형 연동 키는 계정 단위다 —
  일반결제·브랜드페이·해외결제를 함께 써도 클라이언트 키는 하나이고(`/reference/using-api/api-keys`),
  결제 어드민의 결제 UI마다 결제서비스의 MID를 연결해 그 UI의 `variantKey`로 렌더한다
  (`/guides/v2/payment-widget/admin`). `renderPaymentMethods`의 기본 variant는 `DEFAULT`인데
  (`/sdk/v2/js/payment-widget`), 우리 계정의 `DEFAULT`는 다른 서비스(팬미팅 주문)가 함께 쓰는
  MID(`gsangwbzqu`/테스트 `tgsangwbzqu`)에 연결돼 있어 **바꾸지 않는다**. 그래서 전용 결제 UI
  **`ICONS`**를 사람이 결제 어드민에서 MID `iconsi0xvd`에 연결해 만들고, 서버 env
  **`TOSS_WIDGET_VARIANT_KEY=ICONS`**로 앱을 그 결제 UI에 묶는다(**결제 UI 바인딩**). env가 없으면
  지금 동작 그대로다 — prepare payload에 variantKey가 없어 위젯은 `DEFAULT`를 그리고 어댑터는 MID·결제
  수단을 대조하지 않는다. env가 있으면 위젯이 `ICONS`를 그리고 위 MID 대조와 결제수단 허용 목록이
  켜진다. env 값이 형식 밖이거나 `DEFAULT`면 빌드가 멈추고 런타임은 게이트웨이를 만들지 않는다.
  **라이브 키는 이 env 없이 빌드되지 않는다**(바인딩 없는 라이브 결제는 다른 서비스의 MID에 잡힌다).
  env를 넣었는데 결제 어드민(그 키 모드)에 `ICONS`가 없으면 SDK가 렌더를 `InvalidVariantKeyError`로
  거부하고(SDK 2.8.1 타입) 위젯은 "결제 화면을 불러오지 못했습니다" 실패 상태로 끝난다 — `DEFAULT`로
  떨어지지 않는다. 이 env는 비밀이 아니지만 `NEXT_PUBLIC_`을 붙이지 않는다 — 서버 prepare가 공개 클라이언트
  키와 함께 일회성 payload에 실어 보내고, 서버의 MID 대조와 한 출처에서 읽어야 위젯과 판정이 갈라지지
  않는다(`NEXT_PUBLIC`도 문서상 금지는 아니다 — 브라우저 금지는 시크릿 키뿐이다). Production에 남은 구
  연동 env `NEXT_PUBLIC_TOSS_PAYMENT_METHOD_VARIANT_KEY`는 읽지 않는다(빌드가 경고한다).
- **결제창 언어(1014-026 "결제창 한글")**: 결제창 언어는 코드가 정하지 않는다. 주문서형 SDK
  (`@tosspayments/tosspayments-sdk` 2.8.1)에는 언어 파라미터가 없고, 주문서형·결제창형의 기본 결제수단은
  한글로만 제공되며 영문은 결제 어드민의 커스텀 결제수단으로만 붙는다(`/guides/v2/payment-widget` FAQ
  "영문으로 사용할 수 있나요? 아니요"). 영문 화면이 나오는 경로는 결제 UI 구성이다 — 외화결제(USD 해외
  카드·PayPal) 이용서비스(`/guides/v2/learn/foreign-payment`, 별도 외화 MID), 영문 커스텀 결제수단,
  영문 약관 UI(`AGREEMENT-EN` 같은 약관 variant), 다국어 카드 결제창(결제창 SDK의
  `useInternationalCardOnly`·`language` — 우리 위젯 코드는 쓰지 않는다,
  `/guides/v2/payment-window/integration-international`). 그래서 `ICONS` 결제 UI에는 **일반결제
  (국내카드 MID `iconsi0xvd`)만** 붙이고 외화결제·해외카드 MID·영문 커스텀 결제수단을 붙이지 않는다.
  한글 표시는 결제 어드민 구성에 달려 있으므로 바인딩 뒤 canary(심사 트랙 3번)에서 눈으로 확인한다.

## 전환 시퀀스와 현재 위치

| 순서 | 내용 | 담당 | 상태 |
|---|---|---|---|
| ① | prod `KORPAY_ORDER_CHECKOUT_ENABLED` 폐쇄 | human [#385](https://github.com/icons-hq/icons-ip/issues/385) | 실행 대기 (코페이 런북에 readback 자리 확보) |
| ② | 레거시 제거 + 신규 개발(#386·#387·#388·#389·#390·#392·#393) | agent | 코드 완료 |
| ③ | prod 테스트 키 공개 배포 | human/CI [#394](https://github.com/icons-hq/icons-ip/issues/394) | **진행 중** — 2026-09-08 굿즈 gate 개방(아래 "2026-09-08 심사 창 개방 기록") |
| ④ | 전자결제 신청 → 홈페이지 심사 → 카드사 심사 | human [#394](https://github.com/icons-hq/icons-ip/issues/394) | 대기 |
| ⑤ | 라이브 키 전환·굿즈 공개 + 가상계좌(무통장입금) 오픈 | human [#395](https://github.com/icons-hq/icons-ip/issues/395) | 대기 — 2026-11-23 사용자 결정: 가상계좌 개발·공지 시행 뒤 한 번에(아래 "가상계좌(무통장입금)" 절) |
| ⑥ | 코페이 재개방 | 19+ 오픈 트랙 | 별도 에픽 |

②가 끝나 코드는 토스 기본 상태이고, ③에서 심사자가 결제창을 볼 수 있도록 **테스트 키 위에서
굿즈 gate만** 연다(canary로는 대체할 수 없다 — 아래 심사 트랙 5번). 2026-09-08 토스 검수를 위해
그 gate를 열었다 — 티켓 gate·canary는 닫혀 있고, 웹훅 등록은 계약 완료까지 보류다(심사 트랙 2번). ①은 ③과 독립이므로 순서를 기다리지
말고 먼저 닫는다. 티켓 gate는 ⑤ 이후에도 판매 일정이 확정될 때까지 닫아 둔다.

## 환경별 변수

| 변수 | Production | Preview / CI |
|---|---|---|
| `SITE_URL` | `https://xsquare.kr`(2026-11-25 전환 전 `https://iconsip.com`); 일반 server config, 필수 | 환경별 일반 server origin을 둘 수 있음 |
| `NEXT_PUBLIC_TOSS_CLIENT_KEY` | sensitive; `(test\|live)_gck_…` | 두지 않음(구 v1 키 잔존은 빌드를 막지 않음) |
| `TOSS_SECRET_KEY` | sensitive, 서버 전용; `(test\|live)_gsk_…` | 두지 않음 |
| `TOSS_ORDER_CHECKOUT_ENABLED` | 기본 `false`; 심사 창(테스트 키)과 라이브 공개에서만 `true` | unset 또는 `false` |
| `TOSS_TICKET_CHECKOUT_ENABLED` | 기본 `false`; 공연 판매 일정 확정 뒤에만 `true` | unset 또는 `false` |
| `TOSS_ORDER_CANARY_USER_ID` | 선택적 단일 인증 사용자 UUID; 기본 미설정 | 없어야 함 |
| `TOSS_TICKET_CANARY_USER_ID` | 선택적 단일 인증 사용자 UUID; 기본 미설정 | 없어야 함 |
| `TOSS_WIDGET_VARIANT_KEY` | 서버 전용(비밀 아님 — `NEXT_PUBLIC_` 금지); 결제 어드민(그 키 모드)에 결제 UI를 만든 **뒤에만** `ICONS`; 미설정 = `DEFAULT` 결제 UI·MID 대조 없음(지금 동작); `DEFAULT`·형식 밖 값은 빌드 실패; 라이브 키는 이 값 없이 빌드 실패 | 두지 않음(런타임은 Production 전용이라 무의미 — 놓이면 형식만 검증) |
| `TOSS_ADDITIONAL_MERCHANT_IDS` | 선택; 쉼표로 구분한 **라이브** MID(테스트 MID는 `t` 접두로 자동 파생). 알리페이 등 새 결제서비스를 `ICONS`에 붙일 때만; 형식 밖이면 빌드 실패; 바인딩 없이 두면 경고만 | 두지 않음 |
| `TOSS_VIRTUAL_ACCOUNT_ENABLED` | 기본 미설정(꺼짐); `true`면 가상계좌 **새 발급**을 입금 대기로 받는다(ADR-0049). 결제 UI 바인딩·가상계좌 법정 고지 시행 뒤에만(빌드 가드) | 두지 않음 |
| `TOSS_ESCROW_SECRET_KEY` | **sensitive**, 서버 전용. 에스크로 부가서비스 API(거래 조회·배송 등록·수정·취소 요청 수락) 키 = MID `iconsi0xvd`(테스트 `ticonsi0xvd`)의 **API 개별 연동 시크릿 키** `live_sk_…`/`test_sk_…`. 결제 위젯 키(gsk)는 부가서비스 API를 부를 수 없다(토스 'API 키' 문서). `TOSS_SECRET_KEY`와 같은 모드여야 하고 형식 밖·모드 불일치는 빌드 실패, 가상계좌가 켜졌는데 없으면 경고. 등록은 `bash scripts/register-toss-escrow-key.sh`(입력 숨김 → `vercel env add … production --sensitive`) | 두지 않음(빌드 실패) |

키 규칙:

- 키는 개발자센터 [API 키 메뉴](https://developers.tosspayments.com/my/api-keys)의 **(주)아이콘스
  계정 주문서형 연동 키**(`test_gck_…`/`test_gsk_…`, 라이브는 `live_…`)를 쓴다. 주문서형 키는 계정
  단위라 MID를 골라 받는 키가 없다(공식문서 122 — "MID 선택" 절차는 API 개별 연동 키에만 있다).
  문서에 박힌 공개 테스트 키(`test_gck_docs_…`)는 우리 계정 키가 아니라 그 결제가 우리 상점
  결제내역·웹훅에 남지 않고, 결제 UI 바인딩이 켜져 있으면 MID가 달라 전부 `needs_review`가 된다 —
  계정 키로 교체한다.
- **결제 UI `ICONS`를 결제 어드민에 만들고 나서 env로 묶는다(사람 단계).** 순서는 ① 결제 어드민
  ([상점관리자 > 결제 UI 설정](https://dashboard.tosspayments.com/payment-widget-service/))에서
  테스트/라이브 모드를 고르고(테스트 모드 결제 UI의 MID는 `t` 접두로 보인다 — 2026-10-12 실측)
  **UI 추가하기** → 이용서비스는 **일반결제(국내 일반결제)만** 선택 →
  MID 선택 화면에서 **`iconsi0xvd`**(테스트 모드에서는 **`ticonsi0xvd`**) → 베리언트 키 **`ICONS`** 입력 →
  설정하기(`/guides/v2/payment-widget/admin` "새로운 결제 UI 추가하기") ② 그 UI의 디자인 및 기능 > 기능 >
  결제수단에서 **카드·간편결제만** 노출하고, 커스텀 결제수단(영문 포함)·외화결제 이용서비스·해외카드 MID
  (`iconsi8sr4`)를 붙이지 않는다(결제창 한글 — 확인된 범위의 결제창 언어 항목) ③ 이용서비스 위에
  마우스를 올려 연결된 MID가 위 값인지 확인한다 ④ Vercel **Production** 스코프에
  `TOSS_WIDGET_VARIANT_KEY=ICONS`를 넣고(Preview에는 넣지 않는다) GitHub Actions Production 경로로 새
  deployment를 만든다 ⑤ readback `Toss variant=ICONS`, `Toss merchant=`(테스트 키 `ticonsi0xvd|ticonsi8sr4`,
  라이브 키 `iconsi0xvd|iconsi8sr4`)를 확인한다. 테스트 모드와 라이브 모드는 결제 UI가 따로이므로
  **각 모드에서 따로** 만든다 — 테스트 모드 `ICONS`는 ④보다 먼저, 라이브 모드 `ICONS`는 라이브 키를
  붙이는 배포(라이브 전환 3번)보다 먼저. env 값은 두 모드에서 같은 `ICONS`다. `DEFAULT`와 다른 서비스의
  결제 UI(`ICONS_REVIEW`·`uspay` 등)는 **건드리지 않는다**. 코드 배포 자체는 env가 없으면 지금 동작이라
  결제 UI보다 먼저여도 안전하다. 선후가 뒤집히면(그 모드의 결제 UI 없이 env 배포) 위젯이 렌더되지 않아
  구매자는 결제 화면 실패 상태를 보고 — 되돌리려면 env를 지우고 재배포한다 — 결제 UI가 다른 MID에
  연결돼 있으면 결제가 `needs_review`(`DONE_merchant_mismatch`)로 격리된다.
- **API 키 접근 정책(IP 제한)을 등록하지 않는다.** 공식문서 121은 시크릿 키에 허용 IP를 거는
  정책을 권장하지만, 등록하면 허용 IP 밖 호출이 403 `API_KEY_ACCESS_DENIED`로 거부되고 Vercel
  Functions의 아웃바운드 IP는 고정돼 있지 않다(이 저장소에 고정 egress 구성이 없다). 정책을 켜는
  순간 승인·조회·취소가 전부 `provider_configuration_error`(`needs_review`)로 막혀 구매자는 인증까지
  마치고도 "확인 중"에 머문다. 고정 egress IP 인프라를 먼저 확정하고 테스트 환경에서 실증한 뒤에만
  별도 승인 범위로 검토한다.
- 클라이언트/시크릿은 **같은 모드**여야 한다. 테스트 클라이언트 키로 띄운 결제를 라이브
  시크릿 키로 승인하는 반쪽 전환은 빌드와 런타임이 함께 막는다.
- 클라이언트 키만 `NEXT_PUBLIC_`이다. 시크릿 키는 server-only 어댑터의 클로저 밖으로
  나가지 않고, successUrl 경로에 실리는 callback nonce는 그 키의 HMAC 파생이다.
- 실 게이트웨이는 `VERCEL_ENV=production`에서만 생성된다. Preview에 키가 있어도 결제는
  열리지 않는다.
- 자격 증명 readiness와 rollout gate는 독립이다. gate는 정확한 `true`일 때만 열리고,
  gate가 `false`여도 해당 목적의 canary UUID와 정확히 일치하는 인증 사용자 한 명은 새
  provider session을 만들 수 있다.

빌드 가드(`scripts/check-vercel-build-env.mjs`)가 멈추는 조합:

- Production에서 gate가 `true`이거나 canary가 설정됐는데 키 페어가 없거나 모드가
  어긋난 경우 → 오타가 조용히 "결제 불가"로 새지 않도록 빌드 실패. 반대로 gate·canary가
  모두 닫혀 있으면 키 미등록은 정상이다(심사 전 상태).
- Preview에서 `TOSS_*_CHECKOUT_ENABLED=true` 또는 `TOSS_*_CANARY_USER_ID` 존재.
- gate 값이 `true`/`false`/미설정이 아닌 문자열, canary가 UUID v1–5 형식이 아닌 경우.
- `TOSS_WIDGET_VARIANT_KEY`가 놓였는데 형식 밖(영숫자·`-`·`_` 1~50자 밖)이거나 `DEFAULT`인 경우,
  `TOSS_ADDITIONAL_MERCHANT_IDS`에 형식 밖 MID(영숫자·`_` 2~14자 밖)가 있는 경우(어느 target이든).
- Production에 **라이브** 위젯 키가 있는데 `TOSS_WIDGET_VARIANT_KEY`가 없는 경우 — gate가 닫혀 있어도
  멈춘다. 바인딩 없는 라이브 결제는 다른 서비스와 함께 쓰는 `DEFAULT` 결제 UI의 MID에 잡힌다.

빌드를 멈추지 않고 경고만 남기는 조합:

- Production에서 키 페어가 유효한 **테스트 모드**인데 공개 gate가 열려 있는 경우 →
  `Toss public checkout gate is open on test-mode keys…`. 심사 창(③)에서는 이 경고가 정상 상태의
  표시이고, 심사가 끝난 뒤에도 남아 있으면 무과금 결제가 `paid` 주문을 만들고 있다는 신호다.
- Production 키가 **문서 공개 테스트 키**(`test_g*k_docs_…`)인 경우 → `Toss keys look like the
  developer-docs public test keys…`. 그 결제는 우리 상점 결제내역·웹훅에 남지 않고, 결제 UI
  바인딩이 켜져 있으면 런타임 MID 대조로 모든 결제가 `needs_review`가 된다. 심사 창 배포를 막지
  않도록 빌드는 통과시키지만, 이 경고가 보이면 두 키를 (주)아이콘스 계정의 주문서형 키로 교체한다.
- `TOSS_ADDITIONAL_MERCHANT_IDS`만 있고 `TOSS_WIDGET_VARIANT_KEY`가 없는 경우 → 바인딩이 없으면 MID를
  대조하지 않으므로 효과가 없다는 경고.
- Production에 구 연동 env `NEXT_PUBLIC_TOSS_PAYMENT_METHOD_VARIANT_KEY`가 남아 있는 경우 → 읽지
  않는다는 경고(값은 출력하지 않는다). 바인딩을 켠 뒤 지운다.

build readback 줄에는 키 값 없이 `Toss configured`·목적별 gate·canary boolean과 함께
`Toss mode=test|live|none`, 결제 UI(`Toss variant=ICONS`, 바인딩 전에는 `Toss variant=DEFAULT (unbound),
Toss merchant check=off`), `Toss merchant=`(바인딩이 켜졌을 때 그 모드에서 런타임이 허용하는 MID —
테스트 키면 `ticonsi0xvd|ticonsi8sr4`, 라이브 키면 `iconsi0xvd|iconsi8sr4`, env로 더한 MID가 뒤에 붙고, 키
없음은 `none`), `docs public key=true|false`, 가상계좌 운영 스위치(`Toss virtual account=enabled|disabled`)와
에스크로 키 등록 여부(`Toss escrow key configured=true|false`, 값은 싣지 않는다),
나이스페이 상태, `payment reconciliation secret configured=true|false`가 실린다. `Toss variant`는 결제 어드민에 있어야 하는 결제 UI 이름이다 — 빌드는
결제 어드민을 볼 수 없으므로 그 UI의 존재·MID 연결·노출 결제수단·한글 표시는 사람이 확인한다.

Vercel 환경변수의 추가·수정·삭제는 이미 생성된 deployment의 runtime을 바꾸지 않는다. 키,
gate, canary를 바꿀 때마다 **GitHub Actions의 Production 배포 경로로 새 deployment**를 만들고,
Ready 확인에서 끝내지 말고 배포한 exact Git SHA와 canonical production alias가 그 deployment를
가리키는지, build readback의 Toss configured·목적별 gate·canary boolean과 Toss mode·variant·merchant·
docs public key·reconciliation secret 값이 의도와 같은지까지 확인한다. 설정만 바뀐 재배포는 `workflow_dispatch`의 `production_redeploy=true`와 현재 main의
exact SHA에서 성공한 `production_source_run_id`를 함께 쓴다.

## 결제 프로토콜

> 가상계좌: 아래 5·7·8·10번과 운영 노트의 "가상계좌 가드"(발급 즉시 반납·입금 뒤 `needs_review`)는 결제 UI 바인딩이
> 없는 배포·티켓·운영 스위치 `TOSS_VIRTUAL_ACCOUNT_ENABLED`가 꺼진 새 발급에만 남는다. 스위치를 켜면 굿즈 주문의 가상계좌는
> 입금 대기(`awaiting_deposit`)로 받고 입금 뒤 승인한다 — "가상계좌(무통장입금)" 절과 ADR-0049가 정본이다.

1. 서버 prepare가 DB attempt의 불변 amount·KRW·opaque orderId(굿즈 `O…`·티켓 `T…`)·
   opaque product code를 읽고, 공개 클라이언트 키·(결제 UI 바인딩이 켜졌으면) 결제 UI
   `variantKey`(`TOSS_WIDGET_VARIANT_KEY`, `ICONS`)·금액·successUrl·failUrl만 담은 일회성 payload를
   만든다. 바인딩이 꺼져 있으면 variantKey 키 자체가 없다(지금 payload 그대로). `customerKey`는 SDK
   상수 `ANONYMOUS`이며 내부 사용자 식별자를 provider에 보내지 않는다.
2. 브라우저 위젯 SDK가 결제 UI를 그리고(`renderPaymentMethods({ selector, variantKey })` — 결제의 MID가
   여기서 정해진다; variantKey가 없으면 `{ selector }`만으로 SDK 기본 `DEFAULT`를 그린다; 약관 UI는
   결제 UI와 독립이라 기본 약관) Redirect 방식으로 결제를 요청한다. 형식 밖이거나 `DEFAULT`인
   variantKey가 실린 payload는 클라이언트가 거부하고, 결제 어드민에 그 결제 UI가 없으면 SDK가 렌더를
   거부해 위젯이 실패 상태로 끝난다(`DEFAULT`로 다시 그리지 않고, 먼저 그려진 약관 UI도 걷어낸다).
   결제 UI는 한 페이지에 하나이고, 쿠폰 등으로 금액이 바뀌면 위젯 금액을 다시 맞춘다. SDK에는 언어
   파라미터가 없다 — 결제창 언어는 결제 어드민의 결제 UI 구성이 정한다(확인된 범위의 결제창 언어 항목).
3. 성공 리다이렉트는 `/api/payments/{goods,tickets}/confirm/toss/[nonce]`로 온다. nonce는
   쿼리가 아니라 **경로 세그먼트**다 — 토스가 successUrl에 자기 쿼리를 붙이고 기존 쿼리
   보존을 문서가 보장하지 않기 때문이다. failUrl은 confirm을 호출하지 않는 복귀 화면이다.
   실패 리다이렉트 쿼리는 `code`·`message`·`orderId`인데, 구매자가 결제를 닫은
   `PAY_PROCESS_CANCELED`에는 `orderId`가 실리지 않는다. 그래서 어느 주문에서 실패했는지는
   쿼리가 아니라 **경로**로 싣는다 — 굿즈는 `/checkout/{orderId}`, 티켓은 인덱스 라우트가 없어
   `/tickets`다. 복귀 화면은 형식을 통과한 `code`만 읽고 `message`는 읽지 않는다.
4. 서버가 nonce·orderId를 상수 시간으로 대조하고 **successUrl 금액이 저장 주문 금액과 다르면
   승인 API를 호출하지 않는다**. 통과한 건만 `POST /v1/payments/confirm`을 `Idempotency-Key`와
   함께 정확히 한 번 호출한다.
5. 승인 호출 시한은 25초(조회·취소는 8초)이고 confirm 라우트는 `maxDuration = 60`을 명시한다.
   최악 경로는 두 갈래다 — 첫 승인 요청이 25초 시한까지 가면 409는 오지 않고 곧장 조회 8초로
   가므로 ≤33초 + DB, 409는 처리 중인 중복 요청에 대한 즉시 응답이라 (즉시 409) + 대기 1초 +
   재요청 ≤25초 + 조회 8초 ≈ 34초 + DB다(60초는 두 경로 모두에 DB·리다이렉트 여유가 있다;
   25+25+8을 직렬로 더한 59초는 성립하지 않는 경로다). 409(`IDEMPOTENT_REQUEST_PROCESSING`)는 같은
   `Idempotency-Key`로 1초 뒤 정확히 1회 재요청해 그 응답을 첫 응답과 같은 분기로 읽고,
   재요청도 409면 조회로 간다(공식문서 123 — 키를 바꿔 재시도하지 않는다). 결정적 거절 코드
   (`REJECT_CARD_PAYMENT` 포함)는 조회 없이 `declined`다. confirm이 모호하면(타임아웃·5xx·
   `ALREADY_PROCESSED_PAYMENT`·표 밖 4xx) 즉시 실패로 단정하지 않고 콜백 paymentKey로
   `GET /v1/payments/{paymentKey}`(주문서형 시크릿 키에 명시된 조회, 공식문서 122)를 불러 실상태를
   확인해 분기한다 — 응답이 그 키·이 주문이 아니면 `needs_review`, 결정적 실패(인증 후 승인 시한이
   지난 `NOT_FOUND_PAYMENT_SESSION`·표 밖 4xx) 뒤에는 404뿐 아니라 그 결제가 승인되지 않은 상태
   (`READY`·`IN_PROGRESS`·`ABORTED`·`EXPIRED`)여도 실패 확정(`declined`, 원 사유와 원 코드·결제 키를
   증거 `resultCode`·`providerPaymentKey`로 보존 — orderId 재확인 시절의 404와 같은 결과), 5xx·타임아웃 뒤
   404·`READY`·`IN_PROGRESS`는 `unknown`(승인이 뒤늦게 성립할 수 있다), 그 경로의 `ABORTED`·`EXPIRED`는
   `declined`다. 승인 200이 `WAITING_FOR_DEPOSIT`(가상계좌)이면 즉시 전액 취소한 뒤 `declined`로
   닫고, 취소가 성립하지 않으면 `needs_review`다 — 이 격리는 입금 전까지 유효하고, 입금 뒤
   `DONE`은 코드가 `approved`를 막아 `needs_review`에 남긴다(환불은 `refundReceiveAccount`가
   필요해 수동, 심사 트랙 3번의 결제수단 확인 참조).
6. 정규화한 `approved | declined | canceled | unknown | needs_review`만 DB 멱등 finalizer에
   넘긴다. 사용자 브라우저는 provider 식별자가 없는 303 success·checking·failure 경로로
   이동한다.
7. 웹훅(`PAYMENT_STATUS_CHANGED`)은 확정의 진실원이 아니라 재정합 트리거다. 서명이 없으므로
   본문에서 orderId(대상 attempt)와 paymentKey(조회 힌트)만 읽어 조회 API 기반 reconcile seam을
   태우고, 반영은 전부 DB finalizer가 한다. 힌트는 `GET /v1/payments/{paymentKey}` 응답이 우리
   상점(MID — 결제 UI 바인딩이 켜졌을 때)·그 키·이 주문이고 상태가 `DONE`·`WAITING_FOR_DEPOSIT`·
   `CANCELED`·`PARTIAL_CANCELED`일 때만 판정에 쓴다. 그 밖(404·키/설정 거부·다른 주문·다른 상점·`READY`·`IN_PROGRESS`·`ABORTED`·
   `EXPIRED`)은 힌트를 버리고 `GET /v1/payments/orders/{orderId}`로 판정한다 — 같은 주문번호로
   결제창을 다시 띄우면 결제(paymentKey)가 새로 생기고 버려진 결제창은 `EXPIRED` 웹훅을 보내므로
   (공식문서 127), 그 웹훅이 승인된 주문을 실패로 닫지 않게 하기 위해서다. 종결 attempt·미지
   식별자는 200 no-op이고, 재정합이 이미 진행 중인 건은 최대 2초 기다렸다가 새 상태로 다시 판정하며,
   그래도 진행 중이면 200이 아니라 503으로 돌려 재전송이 다시 가져가게 한다. 가상계좌는
   `PAYMENT_STATUS_CHANGED`·`DEPOSIT_CALLBACK` 두 이벤트가 입금마다 함께 와서(공식문서 132 경고) 이 대기가
   없으면 늦은 쪽이 '가상계좌 입금완료 통보 실패' 메일로 남는다(2026-12-02 실측, 결제는 앞 처리가 확정).
8. 취소는 `POST /v1/payments/{paymentKey}/cancel`을 `cancelAmount` 없이(=전액 취소) 호출하고,
   성공 판정은 취소 API 응답이 아니라 fresh 조회(`CANCELED`·`balanceAmount=0`·`totalAmount`
   대조)로만 한다. 원장이 결제 키를 아는 굿즈 취소는 사전·사후 조회도
   `GET /v1/payments/{paymentKey}`이고 응답의 키·주문(바인딩이 켜졌으면 상점까지)을 다시 대조한다
   (키가 없는 호출만 orderId 조회다). 예외는 가상계좌 입금 전 취소(가드 `declineUnsupportedMethod`) 하나다 —
   취소 응답 본문의 `CANCELED`로 판정한다(공식문서 129 "가상계좌 입금 전에 결제가 취소된
   경우도 이 상태로 전환"; 입금 전이라 잔액이 없고, 웹훅 10초 예산 안에서 fresh 조회 1회를
   더 쓰지 않기 위해서다). 200이 아니거나 본문이 우리 상점·이 결제의 `CANCELED`가 아니면
   `needs_review`다.
   - **부분 취소**(반품배송비 차감, [ADR-0031](../adr/0031-return-fee-deduction-partial-refund.md) — 스위치가
     켜진 뒤의 단순 변심 반품만)는 `refund`의 `partial` 요청으로만 발행한다. 원장 결제 키 조회로 상점·키·주문·
     `totalAmount`와 잔액(`balanceAmount` = 결제액, `DONE`)을 확인한 뒤에만 `cancelAmount`(= 환불액)를 실어
     취소하고, 사후 조회 잔액이 '결제액 − 환불액'(`PARTIAL_CANCELED`)일 때만 성공이다. 멱등키는 차감 결정마다
     `refund:{attemptId}:deduction:{requestId}`다(전액 취소 키 `refund:{attemptId}`와 섞지 않는다). 조회가
     가상계좌·`isPartialCancelable≠true`·과세 제외 금액(`taxExemptionAmount`)이면 취소를 부르지 않고
     `provider_partial_cancel_unavailable`로 돌려주고, 오케스트레이터가 차감을 전액 환불로 돌린 뒤 전액 취소한다.
     잔액이 기대와 다르면(다른 취소가 끼어듦) `needs_review`(`provider_balance_mismatch`). 바인딩 이전 결제의
     전액 취소 수렴 예외는 부분 취소에 적용하지 않는다.
9. 상점(MID) 대조(결제 UI 바인딩이 켜졌을 때): 승인 200·재확인 조회·reconcile 조회·취소 응답·
   환불 조회의 `Payment.mId`가 키 모드의 허용 MID(라이브 `iconsi0xvd`·`iconsi8sr4`·env로 더한 MID,
   테스트는 각각 `t` 접두)가 아니거나 없으면 어떤 상태든(승인·취소·실패) 그 결제로 attempt를 닫지 않고
   `needs_review`(`provider_merchant_mismatch`)로 격리한다. 다른 상점의 결제는 취소하지 않는다.
   바인딩이 꺼져 있으면 대조하지 않는다(지금 동작).
10. 결제수단 허용 목록(결제 UI 바인딩이 켜졌을 때 — 꺼져 있으면 대조하지 않고, 가상계좌 가드만
    바인딩과 무관하게 그대로다): `DONE`이 카드·간편결제가 아니면 `approved`로 확정하지 않는다. 계좌이체·
    휴대폰·문화상품권·도서문화상품권·게임문화상품권은 승인 직후 전액 취소가 문서상 성립하므로
    (공식문서 8·17 — 환불 계좌 불필요, 취소 기한 안) 즉시 전액 취소(멱등키
    `cancel-method:{attemptId}`)하고 fresh paymentKey 조회로 전액 취소가 확인되면 `declined`
    (`provider_method_not_allowed`, `resultCode` `CANCELED_method_not_allowed`)다. 확인되지 않거나
    문서에 없는 수단·method 누락이면 취소 없이(또는 취소 미확인으로) `needs_review`
    (`DONE_method_not_allowed`)다. 이 가드가 붙으면 confirm 최악 경로는 취소 8초 + 확인 조회 8초가
    더해져 ≈ 50초 + DB로 여전히 60초 예산 안이다.

## 심사 트랙 (③④, [#394](https://github.com/icons-hq/icons-ip/issues/394))

1. (human) 토스 개발자센터에서 **계정 테스트 키**(`test_gck_…`/`test_gsk_…`)를 발급하고
   Vercel Production에 sensitive 값으로 등록한다. 두 키의 모드가 같은지 등록 직후 확인한다.
   CLI를 쓸 때는 값을 명령 인자나 shell history에 넣지 말고 interactive hidden stdin으로 입력한다.
   `TOSS_WIDGET_VARIANT_KEY=ICONS`를 넣기 **전에** 결제 어드민 **테스트 모드**에 결제 UI `ICONS`(MID
   `ticonsi0xvd`, 일반결제만, 카드·간편결제만)를 만든다(키 규칙의 결제 UI 절차).

   **상점 테스트 키와 문서 공개 테스트 키를 구분한다.** 주문서형·결제창형 연동 키는 토스
   전자결제 신청 이후에만 개발자센터에서 확인할 수 있고, 신청 전에 쓸 수 있는 것은 문서에
   박혀 있는 공개 테스트 키(`test_gck_docs_…` 계열)뿐이다(공식문서 122·123). 공개 키로는
   결제 연동을 시연할 수 있어도 **결제내역과 웹훅이 우리 상점에 남지 않아** 3번의 실증이
   성립하지 않고, 결제 UI 바인딩이 켜져 있으면 런타임 MID 대조로 모든 결제가 `needs_review`가 된다
   (빌드는 경고를 남긴다).
   개발자센터 API 키 메뉴의 (주)아이콘스 계정 주문서형 테스트 키를 등록한다 — 주문서형 키는 계정
   단위라 MID를 골라 받지 않고(공식문서 122), 결제의 MID는 결제 UI `ICONS`의 연결이 정한다. 상점
   테스트 키가 아직 없으면 8번(전자결제 신청)을 먼저 밟는다.
2. (human) 개발자센터에 **웹훅 URL**(`https://xsquare.kr/api/webhooks/tosspayments` — 2026-11-25 도메인 전환 때 옛 `iconsip.com` 주소에서 바꿨다)과
   이벤트를 등록한다. 구독 이벤트는 **`PAYMENT_STATUS_CHANGED`만**이다. 10초 안에 200을
   돌려주고, 200이 아니면 최대 7회(1·4·16·64·256·1024·4096분) 재전송된다는 전제로 멱등
   처리한다. 웹훅은 상점아이디(MID)별로 설정하고 각 MID에 따로 전송되므로(`/guides/v2/webhook`)
   결제가 잡히는 MID를 선택한 상태에서 등록한다 — 결제 UI 바인딩을 켠 뒤에는 **MID `iconsi0xvd`**
   (테스트 모드에서는 `ticonsi0xvd`), 해외카드 결제가 들어오는 구성이면 `iconsi8sr4`에도 같은 URL·이벤트를
   등록한다. 바인딩 전 `DEFAULT` 결제 UI의 MID(`gsangwbzqu`)는 다른 서비스와 함께 쓰므로 우리 URL을 그
   MID에 붙이지 않는다(그 서비스의 웹훅은 미지 식별자 200 no-op이 될 뿐이지만 운영 혼선을 만든다).

   등록과 함께 **인바운드 방화벽**을 확인한다([#390](https://github.com/icons-hq/icons-ip/issues/390)).
   토스가 웹훅을 보내는 인바운드 IP 목록은 공식문서 126(`/reference/using-api/security`)이 정본이다. Vercel은 기본적으로
   인바운드 IP를 차단하지 않아 별도 조치가 필요 없지만, Vercel Firewall/WAF 규칙을 켜 두었다면
   그 IP들이 허용되는지 규칙을 직접 본다. 반대로 우리가 토스로 나가는 승인·조회·취소 호출은
   Vercel Functions에 아웃바운드 방화벽이 없으므로 문서 126의 아웃바운드 IP 허용 대상이 아니다.

   **보류(2026-09-08, 사용자 확인)**: 전자결제 계약(8번)이 끝나기 전에는 개발자센터 웹훅 등록을
   할 수 없다. **계약이 완료되면 가장 먼저 이 단계를 수행**하고 3번의 "웹훅이 실제로 도착하는지"
   확인까지 이어서 한다. 등록 전까지 결제 확정은 confirm 동기 경로로만 닫히고, 모호하게 끝난
   attempt(`confirming`·`unknown`)에는 웹훅 재정합이 오지 않는다. 그 기간의 수동 정합 경로는
   운영 확인 절의 미종결 attempt 집계와 내부 reconcile 라우트
   (`/api/internal/payments/{goods,tickets}/reconcile`)인데, 이 라우트가 요구하는
   `PAYMENT_RECONCILIATION_SECRET`도 Production에 아직 없다(2026-09-08 env 목록 실측) — 웹훅
   등록 전에 미종결 건이 생기면 이 비밀을 먼저 등록해 재배포한다. 2026-07 구 연동 시절
   개발자센터에 같은 이벤트로 등록했던 항목이 남아 있을 수 있으므로, 등록 시 기존 항목의
   URL·이벤트를 먼저 대조한다.
3. (human/agent) **공개 gate를 열기 전에** 결제수단 노출을 확인하고 canary 한 명으로 테스트
   결제를 1건 만들어 세 가지를 실증한다 — 4번의 약관 개정과 함께 5번 공개 gate 개방의 하드
   게이트다. 공개
   gate는 `false`로 둔 채 `TOSS_ORDER_CANARY_USER_ID`에 인증된 단일 사용자 UUID만 등록한 새
   Production deployment를 만들고(gate false · canary true readback), 그 사용자로 굿즈 결제를
   한 건 통과시킨다.
   - **위젯 노출 결제수단이 카드·간편결제뿐인지** 토스 결제 어드민(테스트 모드)의 결제 UI `ICONS`에서
     확인한다(노출 설정은 결제 UI마다 따로다, 공식문서 24). 계좌이체·
     퀵계좌이체·가상계좌·휴대폰·문화상품권·도서문화상품권·게임문화상품권이 **이름까지 하나씩
     비노출**인지 본다. 이유: 계좌이체·가상계좌가 노출되면 주문서에 에스크로 선택란이 구매자
     선택으로 자동으로 뜨는데 우리에게는 에스크로 상품 정보 전달·배송 등록·구매확정 연동이 없고,
     계좌이체 환불 기한은 180일, 휴대폰 취소는 결제일 당월 말일까지다(공식문서 8·17). 코드 가드가
     원장 쪽을 막는다(공개 gate는 5번):
     - 가상계좌: 승인 200·confirm 재확인 조회·reconcile 조회에서 `WAITING_FOR_DEPOSIT`을 만나면
       어댑터가 입금 전에 즉시 전액 취소(`cancelReason`만 싣는다 — 입금 전에는 환불할 금액이 없어
       `refundReceiveAccount`가 필요 없고 전액 취소만 가능하다, 공식문서 129)하고 `declined`
       (`provider_method_not_allowed`)로 닫으며, 취소가 성립하지 않으면 `needs_review`로 격리해
       운영자가 결제 어드민에서 취소한다. 그 전에 구매자가 입금해 `DONE`이 오면 코드가 `approved`를
       막아 `needs_review`(`resultCode` `DONE_virtual_account`)에 남기고, 그 환불은
       `refundReceiveAccount`가 필요해 어댑터가 발행하지 않으므로 운영자가 결제 어드민에서
       처리한다(운영 노트 참조). `PAYMENT_STATUS_CHANGED`는 가상계좌를 포함한 **모든 결제수단**에
       발송되므로(공식문서 41; 문서 127은 두 이벤트를 모두 등록하면 가상계좌 상태 변경에 웹훅이
       두 번 간다고 경고한다) 가드 없이는 구매자가 입금하는 순간 `DONE` 웹훅이 reconcile을 태워
       에스크로(구매안전서비스) 계약 없는 가상계좌 판매가 성립한다.
     - 그 밖의 허용 밖 수단: `DONE`이 카드·간편결제가 아니면 `approved`로 확정하지 않는다. 계좌이체·
       휴대폰·상품권은 즉시 전액 취소(멱등키 `cancel-method:{attemptId}`) 뒤 fresh paymentKey 조회로
       전액 취소가 확인되면 `declined`(`resultCode` `CANCELED_method_not_allowed`), 확인되지 않거나
       문서에 없는 수단이면 `needs_review`(`DONE_method_not_allowed`)다(결제 프로토콜 10번·운영 노트).

     그래도 어드민 확인을 유지하는 이유는 가드가 없애지 못하는 것 — 허용 밖 수단을 골랐다가 곧바로
     결제 실패·자동 취소를 보는 구매자 경험과 취소에 실패한 `needs_review` 건의 운영 처리 — 를
     없애는 것은 비노출뿐이기 때문이며, 공개 gate(5번)를 열기 전에 확인한다.
   - **상점(MID) 바인딩**(`TOSS_WIDGET_VARIANT_KEY=ICONS` 배포 뒤): canary 결제가 `approved`로 닫히면
     테스트 모드 결제 UI `ICONS`가 MID `ticonsi0xvd`에 연결돼 있다는 실증이다. 위젯이 "결제 화면을
     불러오지 못했습니다"에서 멈추면 결제 어드민 테스트 모드에 `ICONS`가 없다(env를 지우고 재배포하면
     지금 동작으로 돌아간다). `needs_review`이고 증거 `resultCode`가 `DONE_merchant_mismatch`면 결제가
     허용 MID 밖으로 잡혔다 — 결제 어드민 테스트 모드에서 `ICONS`의 이용서비스에 연결된 MID를 확인하고
     (`/guides/v2/payment-widget/admin`), 키가 문서 공개 키인지(빌드 경고) 본다. 키를 바꿔서 풀 문제가
     아니다(주문서형 키는 계정 단위). 연결을 고치기 전에는 5번 gate를 열지 않는다. 같은 배포의 build
     readback도 `Toss variant=ICONS`, `Toss merchant=ticonsi0xvd|ticonsi8sr4`, `docs public key=false`여야 한다.
   - **결제창 한글(1014-026)**: 같은 canary 결제에서 주문서의 결제 UI·약관 UI와 카드사 선택 뒤 뜨는
     결제창의 결제수단·안내 문구가 한글인지 눈으로 확인하고 화면을 남긴다. 영문이 보이면 결제 어드민의
     `ICONS` 구성(외화결제 이용서비스·영문 커스텀 결제수단·해외카드 MID 연결·약관 UI)을 확인한다 — 코드에는
     언어 설정이 없다(확인된 범위의 결제창 언어 항목).
   - **paymentKey 조회·취소 왕복**: 승인이 200 `DONE`으로 한 번에 끝나면 앱은 조회를 부르지
     않으므로, 이 결제를 이어서 취소해 환불 경로를 태운다. 굿즈 취소는 원장 `payments.payment_key`로
     `GET /v1/payments/{paymentKey}` → 전액 취소 → 같은 조회로 확인하므로(주문서형 시크릿 키에 명시된
     조회, 공식문서 122) 이 왕복이 환불 완료로 닫히는지 본다. **401/403이나 키·설정 오류 코드로
     거부되면 5번 gate를 열지 않는다**(반복 요청 제한 `FORBIDDEN_CONSECUTIVE_REQUEST`·은행 서비스
     시간 `NOT_AVAILABLE_BANK`의 일시 403은 키 오류가 아니라 잠시 뒤 다시 호출한다).
   - **`GET /v1/payments/orders/{orderId}`가 200으로 응답하는지**도 실키로 확인해 기록한다. 공식 API
     키 문서의 주문서형(`gsk`) 허용 API 열거에 이 endpoint가 빠져 있어(코어 API 레퍼런스에는 키
     제한이 없어 문서가 서로 모호하다) 실키 호출 전에는 미확인이다. 이 조회는 이제 **paymentKey를
     모르는 재정합에만** 남는다 — 내부 reconcile 라우트(`/api/internal/payments/{goods,tickets}/reconcile`)와,
     본문 paymentKey 힌트가 없거나 판정에 쓸 수 없는 웹훅(결제 프로토콜 7번). confirm 재확인·굿즈
     환불은 paymentKey 조회만 쓴다. 키를 노출하지 않는 방식으로 조회를 한 번 직접 호출하거나 테스트
     attempt 하나를 내부 reconcile 라우트로 지정해 확인한다. 거부되면 그 두 경로가
     `needs_review`(`provider_configuration_error`)로 끝나 운영자 수동 대조가 늘어난다 — 결과를
     남길 증거에 적는다.
   - **웹훅이 실제로 도착하는지** 개발자센터 전송 이력과 앱 응답 코드로 확인한다. 2번의 URL
     오타·방화벽 규칙은 여기서만 드러난다.

   확인이 끝나면 canary를 제거하고, 그 결제로 생긴 주문·attempt는 라이브 전환 2번(테스트 주문·
   attempt 정리 — 라이브 키를 붙이기 전, 테스트 키로 한다)의 회수 대상에 함께 적어 둔다.
4. (human) **약관·개인정보처리방침의 결제대행사 고지 — 2026-11-06 이행.** 서비스 공개 전이라
   실사용자가 없어, 사용자 결정으로 법정 문서를 사전 공지 없이 2026-11-06 시행 최초 판 하나로 정리했다
   (`lib/legal/documents.ts`). 이용약관 제11조(지급방법)와 개인정보처리방침 제5조(처리 위탁)는 토스페이먼츠
   주식회사(굿즈·티켓 카드·간편결제 처리, 결제 취소와 환급)를 기본 결제대행사로, 나이스정보통신 주식회사를 19금
   굿즈가 담긴 주문의 카드 결제로 고지한다. 코페이는 19금 전용 결제대행사 자리를 나이스페이에 넘겨 고지에서
   뺐다. 오픈 뒤 결제대행사 고지를 바꾸면 약관 제3조(7일, 이용자에게 불리하면 30일)·방침 제13조(7일)대로
   사전 공지한 뒤 시행하고, 개정 시행일이 공개 gate 개방일보다 늦으면 gate를 열지 않는다.
5. (human) `TOSS_ORDER_CHECKOUT_ENABLED=true`로 **굿즈만** 공개한다.
   `TOSS_TICKET_CHECKOUT_ENABLED`와 canary 두 개는 닫힌 상태를 유지한다. 심사자는 우리
   원장에 계정이 없는 **비회원 방문자**라 canary(로그인 사용자 UUID 단일 일치)로 대체할 수
   없고, gate·canary가 모두 닫히면 `goodsCheckoutPaymentsEnabled()`가 false여서 결제창을
   띄울 경로 자체가 코드에 없다. 결제창 공개는 이 runbook의 2026-09-01 확정 범위다.

   **수반 위험(readback에 함께 적는다)**: 테스트 키 기간에는 공개 사용자 누구나 무과금
   가짜 `paid` 주문을 만들 수 있고, 그 주문이 주문 확인 메일·재고 점유로 그대로 유입된다.
   발주 확인 큐와 출고는 **출고 보류(테스트 결제)**가 막는다(아래 "테스트 키 기간의 출고 보류") —
   운영 배포는 결제 준비 때 시도마다 키 모드를 남기고, 테스트 키로 승인된 주문은 자동 발주확인·
   출고지시 후보·발송에서 빠진다. 감수 근거는 **첫 실판매 전**이라는 전제 하나뿐이며, 회수는 라이브
   전환 2번(테스트 주문·attempt 정리)에서 한다. 라이브 키를 붙이면(라이브 전환 3번) 테스트 결제를
   조회·취소할 수 없으므로 회수는 반드시 그 전에, 공개 gate를 닫은 뒤(라이브 전환 1번) 한다. 심사가
   끝난 뒤에는 이 상태를 남기지 않는다.
6. (agent/CI) 승인된 exact main SHA를 GitHub Actions Production 경로로 배포하고, canonical
   alias와 build readback(`Toss configured=true`, `order checkout enabled=true`,
   `ticket checkout enabled=false`, `order canary configured=false`,
   `ticket canary configured=false`)을 확인한다. 이 조합에서는 빌드가
   `Toss public checkout gate is open on test-mode keys…` 경고를 출력하는 것이 정상이다 —
   빌드를 멈추는 조건이 아니라 심사 창 상태를 로그에 남기는 비치명 경고다. build log에
   키·paymentKey·provider 원문이 없는지 함께 본다.
7. (agent) 심사 요건을 점검한다 — 판매 상품이 **1개 이상** 공개 노출될 것, 사이트 하단
   **사업자 정보** 표기가 있을 것, 테스트 키로 결제창이 정상 노출될 것, 토스 공식 홈페이지
   심사 조건인 **비회원도 구매 가능할 것**. 마지막 항목은 현재 구조와 충돌한다 — ICONS는
   구매를 로그인 뒤 보호 액션으로 두므로(`AGENTS.md` 구현 원칙) 반려·지연 소지가 있다.
   대응은 human 스텝([#394](https://github.com/icons-hq/icons-ip/issues/394))에서
   **비회원 구매 허용 검토**와 **심사팀 사전 협의** 중 무엇을 먼저 밟을지 정한다. 테스트 키
   기간의 결제는 실결제가 아니며, 첫 실판매 전이라 결제창 공개가 2026-09-01 확정으로 허용됐다.
8. (human) 전자결제를 신청한다(사업자등록증 등 서류). 19금 공존 구조의 서면 확인 문서를
   함께 보관한다. 1번의 상점 테스트 키가 이 신청 이후에 나오므로, 키가 아직 없다면 이 단계가
   실질적인 출발점이다.
9. (human) 홈페이지 심사(1~2일) → 카드사 심사(최대 14일)를 추적하고 심사 요청 사항에
   대응한다. 라이브까지 3~4주를 전제로 첫 실판매(에픽 #319) 일정과 맞춘다.

완료 조건: 카드사 심사 통과, 라이브 키 발급 가능 상태.

## 라이브 전환 (⑤, [#395](https://github.com/icons-hq/icons-ip/issues/395))

순서를 정하는 제약은 둘이다. 공개 gate를 닫기 전에 키를 바꾸지 않는다(canary 실증 없는 실과금
창). 그리고 **테스트 주문 정리는 라이브 키를 붙이기 전에 끝낸다** — 라이브 키 게이트웨이는 테스트
결제를 정리하지 못한다. 테스트 결제내역은 개발자센터에, 라이브 결제내역은 상점관리자에 따로
남는다(공식문서 11). 라이브 키 조회에 테스트 결제가 보이는지는 문서에 없으므로 두 경우를 모두
막힌 것으로 본다 — 조회되지 않으면 404(`provider_payment_not_found`), 조회되더라도 MID가 라이브 허용
MID가 아니라(`ticonsi0xvd` 등 테스트 MID) `provider_merchant_mismatch`다(라이브 키는 결제 UI 바인딩 없이
쓰지 않으므로 이 대조가 항상 켜져 있다). 어느 쪽이든 어댑터는 취소 API를
부르지 않고 주문은 결제확인필요에 남는다([ADR-0018](../adr/0018-staff-initiated-order-cancellation.md)
결과 절과 같은 기준).

1. (human) **공개 gate를 먼저 닫는다. 키는 테스트 키 그대로 둔다.** `TOSS_ORDER_CHECKOUT_ENABLED=false`로
   바꾸고(canary는 두지 않는다), `PAYMENT_RECONCILIATION_SECRET`이 없으면 함께 등록해 새 Production
   deployment를 만든다. readback에서 `Toss mode=test`, `order checkout enabled=false`,
   `order canary configured=false`, `payment reconciliation secret configured=true`를 확인한다. 이때부터
   새 테스트 결제는 생기지 않는다. 이미 열린 결제창의 콜백·웹훅 재정합은 키가 그대로라 계속 닫힌다.
   운영 확인 절의 미종결 attempt 집계(`prepared | confirming | unknown | needs_review`)를 보고
   `confirming`·`unknown`은 굿즈 내부 reconcile 라우트로 건 지정 재정합한다(`prepared`는 만료 경로가
   닫는다).
2. (human) **테스트 주문·attempt를 정리한다. 테스트 키가 살아 있는 지금만 된다.** 대상은 테스트 키
   기간(심사 창 ③ 5번 이후, canary 결제 포함)에 생긴 토스 결제 주문 중 아직 결제완료·발주확인인
   것이다. 수단은 주문 통합검색(`/admin/sales/orders`)에서 주문을 선택해 여는 주문 패널의 **운영자
   전액 취소**이고, 사유는 **테스트 결제 정리**다([ADR-0018](../adr/0018-staff-initiated-order-cancellation.md),
   [클레임 런북](./order-claim-intake.md)의 "운영자 전액 취소" 절). 서버가 토스 전액 취소 → fresh
   paymentKey 조회 → 주문 취소·재고·쿠폰·적립금 복원·카드팩 회수·환불 원장 기록을 한 경로로 닫는다.
   그래서 주문이 발주 확인 큐와 재고 점유에서 함께 빠진다. SQL·service-role로 주문·결제 상태를 직접
   바꾸지 않는다(원장 이력 보존).
   - **MID 바인딩 이전 결제**(결제 UI `DEFAULT`·MID `tgsangwbzqu`로 승인된 2026-10-06 심사 창 주문
     등)는 바인딩(`TOSS_WIDGET_VARIANT_KEY`)을 켠 배포에서 사전 조회가 `provider_merchant_mismatch`로
     격리한다(바인딩 전이면 MID를 대조하지 않으므로 운영자 전액 취소가 그대로 닫힌다 — 바인딩을 켜기
     전에 정리해도 된다). 취소 API를 부르지 않으므로 주문은 결제확인필요에 남고 결제사 확인 오류는
     `provider_merchant_mismatch`(화면 "엑스스퀘어 상점의 결제가 아닙니다")다. 결제 어드민 **테스트 모드**에서 그 결제를 전액
     취소한 뒤 같은 주문 패널의 **상태 다시 확인**(또는 클레임 상세의 **환불 완료 확정**)을 누른다.
     원장 paymentKey 조회가 같은 결제(키·주문)의 전액 취소를 확인하면 MID와 무관하게 환불 완료로
     닫힌다(운영 노트).
   - 운영자 전액 취소는 미종결 attempt가 걸린 주문과 이미 발송된 배송 건이 있는 주문에는 열리지
     않는다. 앞의 것은 1번의 재정합으로 먼저 닫는다(재정합으로 닫히지 않는 `needs_review`는 운영
     노트의 해당 항목을 따른다). 뒤의 것은 8번 readback에 주문과 사유를 적고 담당자에게 넘긴다.
3. (human) **라이브 키를 붙인다. canary와 한 번의 배포로 한다.** 먼저 1번 readback의
   `order checkout enabled=false`가 그대로인지 본다. 굿즈 gate가 `true`인 채 라이브 키만 교체하면
   canary로 아무것도 실증하지 않은 상태에서 공개 사용자가 실과금 결제를 할 수 있는 창이 열린다.
   **한 번의 Production 배포에 들어갈 변경 묶음**으로 ① `TOSS_ORDER_CANARY_USER_ID`(인증된 단일
   사용자 UUID) ② 개발자센터 API 키 메뉴의 계정 라이브 주문서형 키(`live_gck_…`/`live_gsk_…`)로 두
   변수 **동시** 교체를 반영하고 새 deployment를 만든다. **이 배포보다 먼저** 결제 어드민 **라이브
   모드**에 결제 UI `ICONS`(일반결제, MID `iconsi0xvd`, 카드·간편결제만)를 만들고 연결된 MID를 확인한다 —
   테스트 모드의 `ICONS`는 라이브로 넘어오지 않는다. `TOSS_WIDGET_VARIANT_KEY=ICONS`는 테스트 키
   시절부터 Production에 있어야 하고 이 배포에서도 그대로다 — 없으면 라이브 키 빌드가 멈춘다. 키 한쪽만
   바꾸면 모드 불일치로 게이트웨이가 unconfigured가 되고, canary가 설정돼 있으므로 그 조합은 빌드를
   곧바로 실패시킨다. 같은 배포의 readback에서 `Toss configured=true`, `Toss mode=live`,
   `Toss variant=ICONS`, `Toss merchant=iconsi0xvd|iconsi8sr4`, `docs public key=false`,
   `order checkout enabled=false`, `order canary configured=true`,
   `payment reconciliation secret configured=true`를 확인한다. 테스트 모드 경고는 더 이상 나오지
   않는다. 라이브 웹훅도 MID `iconsi0xvd`(해외카드 결제가 들어오는 구성이면 `iconsi8sr4`)에 등록한다.
4. (human/agent) 구 v1 키 계열(`test_sk_…`) 등 더 이상 참조되지 않는 토스 env가 Production·
   Preview 스코프에 남아 있으면 정리한다. 런타임은 형식으로 이미 거절하지만, 남겨 두면
   운영자가 현재 유효한 키를 오인한다.
5. canary 선검증: 공개 gate는 1번에서 닫혔고, 3번 배포로 리허설은 canary 한 명으로 갇혀 있다.
   그 목적의 gate는 false·canary만 true인지 readback으로 다시 확인한다. 실과금 직전에 목적·대상·
   사용자·금액·결제수단·취소 계획을 사용자에게 다시 보여 주고 명시 확인을 받는다. 과거의 구현
   승인이나 키 등록 승인을 과금 승인으로 재사용하지 않는다.
6. (human) 소액 실결제 → 취소 리허설을 **카드 1건 · 간편결제 1건** 수행하고, 웹훅 수신과
   조회 재검증 동작을 확인한다. 두 결제가 `approved`로 닫히면 라이브 모드 결제 UI `ICONS`가 MID
   `iconsi0xvd`에 연결돼 있다는 실증이고(`provider_merchant_mismatch`면 결제 어드민 라이브 모드에서
   `ICONS`에 연결된 MID를 확인한다), 취소가 환불 완료로 닫히면
   paymentKey 조회·취소 왕복이 라이브 키로 성립한다는 실증이다. 리허설 전에 **위젯 노출
   결제수단이 카드·간편결제뿐인지** 토스 결제 어드민 라이브 모드의 결제 UI `ICONS`에서 다시 확인한다(심사 트랙 3번과 같은 확인이며, 여기서부터는 실과금이라
   결과가 무겁다). 가상계좌가 노출되면 승인 API 200이 `DONE`이 아니라 `WAITING_FOR_DEPOSIT`으로
   오고, 어댑터는 승인·재확인 조회·reconcile 조회 어디서 만나든 입금 전에 즉시 전액 취소해
   `declined`로 닫는다(취소가 성립하지 않으면 `needs_review` — 운영자가 어드민에서 취소한다.
   격리는 입금 전까지 유효하고, 입금 뒤 `DONE`은 코드가 `approved`를 막아 `needs_review`에
   남긴다 — 환불은 `refundReceiveAccount`가 필요해 수동이다).
   가드가 없던 경로는 `PAYMENT_STATUS_CHANGED`가 가상계좌에도 발송돼 구매자가 입금하면 `DONE`
   웹훅이 reconcile을 태워 주문이 `paid`로 종결되고 그 환불은 취소 API가 요구하는 환불 계좌
   정보를 어댑터가 싣지 않아 수동이 되는 것이었다. 실과금 리허설에서는 가드에 기대지 말고
   비노출을 먼저 확인한다.
7. (human) `TOSS_ORDER_CHECKOUT_ENABLED=true`로 **굿즈만** 다시 공개하고 canary를 제거한다.
   `TOSS_TICKET_CHECKOUT_ENABLED`는 공연·티켓 판매 일정이 확정될 때까지 `false`로 유지한다
   (2026-09-01 결정). 변경 뒤 새 Production deployment와 boolean readback까지 확인해야 적용된
   것으로 본다. 이 배포부터는 테스트 모드 경고가 더 이상 나오지 않는 것이 정상이다.
8. (agent) **2번 정리 결과의 readback을 이 runbook에 기록한다.** 정리한 주문 수, 발주 확인 큐에서
   빠졌는지, 점유 재고가 되돌아갔는지, 결제확인필요로 남은 건과 운영자 전액 취소가 열리지 않아 남은
   건의 사유를 적는다. 3번 뒤에는 테스트 결제를 조회·취소할 수 없으므로 여기서 새로 정리하지 않는다.
   3번 뒤에 발견된 테스트 주문은 시스템 경로로 닫히지 않으니 담당자에게 넘기고 그 사실도 적는다.

완료 조건: 라이브 실결제·취소 왕복 검증 완료, 첫 판매(에픽 #319) 결제 준비 상태.

## 가상계좌(무통장입금) — [ADR-0049](../adr/0049-toss-virtual-account-escrow.md)

2026-11-23 사용자 결정: 무통장 입금은 토스 가상계좌로 받는다(자체 법인계좌 무통장은 닫힌 채 둔다), 라이브 키 전환은
가상계좌와 **함께** 한다. 같은 날 추가 결정: 가상계좌와 **계좌이체**를 라이브 키 전환과 함께 당일 연다 — 실사용 회원이 없어 7일 사전
공지 없이 개정을 즉시 시행한다(ADR-0049 보강). ICONS MID `iconsi0xvd`의 계약 결제수단에 가상계좌·계좌이체가
에스크로 사용으로 들어 있다(2026-10-12 상점관리자 실측 — 라이브 전환 전에 다시 확인한다).

동작 요약(정본은 ADR-0049):

- 승인 콜백의 `WAITING_FOR_DEPOSIT` = 계좌 발급. 결제 시도가 `awaiting_deposit`이 되고 주문은 입금 기한까지 결제대기로
  재고·쿠폰·적립금을 잡는다. 구매자는 주문 완료 화면·메일·앱 알림으로 은행·계좌번호·금액·기한을 안내받는다.
- 입금(`DONE`) → 웹훅(`PAYMENT_STATUS_CHANGED`·`DEPOSIT_CALLBACK`)·자동 재확인이 조회로 승인 → 결제완료(카드와 같은 경로).
- 기한 만료에는 웹훅이 없다 — 자동 재확인 cron이 기한 + 30분 뒤 반납(`release-va:{attemptId}`)하고 만료 정리가 주문을
  취소한다. 입금 전 고객 취소도 반납이다. 계정당 열린 입금 대기는 2건까지다. 자동 재확인은 10분마다 최대 100건(시간당
  약 600건, 2026-12-01 이전 30건·180건)을 결과 불명 → 기한 + 30분 지난 입금 대기(기한 이른 순) → 기한 직후 한 번 → 기한 전 6시간 점검 순으로 고른다
  (2026-11-26, 원장 VAC-021). 미입금 가상계좌가 한꺼번에 시간당 600건을 넘게 만료되면 그만큼 늦게 닫힌다.
- 입금 오류 되돌림(`DONE` → `WAITING_FOR_DEPOSIT`)은 출고 보류 `deposit_reversed`를 걸고 **시스템이 끝까지 처리한다**(ADR-0049 결정 4,
  2026-11-24 개정): 고객에게 재입금 안내(메일·앱 알림·주문 상세), 재입금이 조회로 확인되면 보류 자동 해제, 입금 기한 + 30분까지 입금이
  없으면 자동 재확인 cron이 계좌를 반납하고 조회로 확인한 뒤 주문을 결제 없이 취소(재고·쿠폰·적립금 복원, 환불 행·환불 송금 감시 없음,
  고객 안내). 그 사이 고객·운영자 취소 요청도 반납 뒤 결제 없이 닫힌다. 시스템이 끝내지 못한 건(이미 발송·결제사 기록 불일치·기한 + 2시간
  넘게 조회 실패·환불 흔적이 있는 결제사 취소·운영자 승인 대기 요청·취소 확정 실패)만 확인 필요로 운영 알림·시스템 상태 '입금 취소 결제
  확인 필요'에 오른다. 에스크로 구매자 취소 신청은 출고 보류 `escrow_cancel_requested`로 운영 할 일에 뜬다.
- 입금 뒤 환불은 구매자가 반품·취소 신청 화면·주문 상세에서 입력한 환급 계좌, 없으면 결제 UI가 받은 환불 계좌로 취소 API를 부른다
  (계좌별 멱등키). 계좌가 없거나 결제사가 거절해 멈춘 취소는 구매자가 주문 상세에서 계좌를 입력하면 시스템이 다시 환불하고, 반품은 운영
  알림을 받은 운영자가 [상태 다시 확인]으로 환불한다. 에스크로 취소 신청 건은 운영자 전액 취소가 에스크로 취소 수락 API를 부른다.
- 환불 뒤 은행 송금(영업일 2일)은 자동 재확인 cron이 `refundStatus`로 감시한다. 실패·7일 지연은 운영 알림(주문)·운영 알림 메일·
  시스템 상태의 '환불 송금 확인 필요'에 오른다. 에스크로 구매자 취소(취소 요청 수락) 환불은 토스가 송금 상태를 알리지 않으면
  (`NONE`) 거래 조회로 구매자 취소 수락을 확인한 뒤 7일째에 시스템이 닫는다(주문 화면 '토스 에스크로 환불로 닫힘') — 운영자가 할
  일은 없다. 거래를 확인하지 못하면 지금처럼 7일 지연으로 오르고, 뒤 회차에 확인되면 저절로 닫힌다(ADR-0049 2026-11-24 보강).
- 에스크로를 고른 결제는 실물 배송 건이 모두 발송되면 15분 cron(`/api/cron/toss-escrow`)이 토스에 배송을 등록한다. 계좌이체
  주문의 등록 상태도 주문 처리 패널·주문 상세('계좌이체 구매안전서비스')에 보인다.

### 사람 단계 — 결제 어드민·개발자센터(테스트 모드에서 먼저, 같은 순서로 라이브 모드)

1. 상점관리자 > 이용정보 > 결제·부가서비스: MID `iconsi0xvd`의 가상계좌가 계약·사용 중이고 **에스크로 사용**인지 확인.
2. 결제 UI 설정 > `ICONS` > 디자인 및 기능 > 결제수단: **가상계좌·계좌이체를 노출**한다(휴대폰·상품권은 미계약이라 계속 끈다).
   같은 화면의 기능 > 가상계좌: **입금 기한 24시간**, **가상계좌 환불 정보 입력: 사용함**. `DEFAULT`·다른 결제 UI는 건드리지 않는다.
3. 토스에 **가상계좌 2분 지연통보**를 신청한다(입금 뒤 2분간 취소 통보가 없을 때만 입금 통보 — 입금 오류 되돌림 방지). 근거: 토스
   공식 문서 가상계좌 총정리(`docs.tosspayments.com/resources/glossary/virtual-account`, 2026-11-23 MCP 재조회 — 일부 은행, 특히
   신한은 입금 통보 뒤 최대 2분 이상 지나 취소 통보가 온다는 경고와 함께 이 기능을 안내한다). 신청 경로는 문서에 없으므로 토스
   고객센터(1544-7772)·영업 담당자에게 문의한다. **필수가 아니라 발생을 줄이는 보조 수단이다** — 2분이 넘게 늦은 취소 통보는 막지
   못하고, 신청 전이나 신청이 안 돼도 입금 오류 되돌림은 시스템이 출고 보류 → 재입금 확인 또는 자동 취소로 처리한다. 자동 발주확인은
   가상계좌 주문을 입금 확인 1시간 뒤부터 확정하므로(ADR-0025 2026-11-24 보강) 늦은 취소 통보도 대개 창고 전달 전에 잡힌다.
4. 개발자센터 > 웹훅: MID `iconsi0xvd`(테스트 `ticonsi0xvd`)의 `https://xsquare.kr/api/webhooks/tosspayments`(2026-11-25부터
   웹훅 `xsquare-ICONS` 하나가 두 이벤트를 함께 받는다)에
   **`DEPOSIT_CALLBACK`**을 더한다(기존 `PAYMENT_STATUS_CHANGED`는 그대로).
5. 개발자센터 > API 키: 라이브·테스트 키의 **API 버전**이 같은지 확인한다(1.4 이하면 입금 오류 되돌림이 `CANCELED`로 온다).
5-1. 개발자센터 > API 키 > MID `iconsi0xvd`(테스트 모드면 `ticonsi0xvd`)의 **API 개별 연동 키 → 시크릿 키**(`live_sk_…`/`test_sk_…`)를
   에스크로 키로 등록한다: 저장소 루트에서 `bash scripts/register-toss-escrow-key.sh`(값은 화면에 보이지 않게 입력 — 채팅·파일·로그에 남기지
   않는다) → production 재배포 → readback `Toss escrow key configured=true`. 결제 키(`TOSS_SECRET_KEY`)와 모드가 같아야 한다(라이브 전환 때
   함께 바꾼다). 이 키가 없으면 에스크로 배송 등록이 대기하고 시스템 상태의 '에스크로 배송 등록·거래 상태 확인' 작업이
   '에스크로 API 키 없음'으로 실패를 알린다. 구매자 에스크로 취소 신청 건의 환불도 이 키로 신청을 확인한다(없으면 일반 결제 취소로 간다).
6. 법정 고지: 계좌이체·가상계좌·구매안전서비스 고지는 법정 문서 오픈 전 최초 판(2026-11-25 시행, `lib/legal/documents.ts`) 본문에
   있다(2026-11-23 즉시 시행 개정이었으나 2026-11-25 운영 책임자 결정으로 개정 이력 없이 최초 판에 접었다). 그래서 빌드 가드는 더 이상
   법정 고지 날짜로 `TOSS_VIRTUAL_ACCOUNT_ENABLED`를 막지 않는다. 오픈 뒤 고지를 바꾸면 약관 제3조·방침 제13조대로 사전 공지한다.
   사이트 하단에는 사이트 하단에 토스페이먼츠 공식 에스크로 인증 마크(`public/brand/toss-escrow-mark.png` — 공식 용어 문서 '에스크로'의
   다운로드 원본 그대로), 구매안전서비스 가입 문구와 '서비스 가입 사실 확인' 링크
   (`consumer.tosspayments.com/escrow/detail?mertid=iconsi0xvd`)가 보인다 — 시행 전에 이 링크에서 ICONS 가입 사실이 보이는지
   확인하고, 다르면 `components/shell/SiteFooter.tsx`의 `ESCROW_SERVICE_CHECK_HREF`를 상점관리자가 주는 주소로 바꾼다.
7. 시행일 이후, 라이브 전환 3번(라이브 키 + canary 배포)과 같은 배포에 `TOSS_VIRTUAL_ACCOUNT_ENABLED=true`를 넣고
   readback `Toss virtual account=enabled`를 확인한다(이 스위치가 계좌이체도 연다). 리허설(라이브 전환 6번)에 **가상계좌 1건**
   (소액 입금 → 결제완료 → 운영자 전액 취소 → 환불 계좌로 환불)과 **계좌이체 1건**(결제 → 운영자 전액 취소 → 출금 계좌로 환불)을 더한다. 테스트 모드에서는 개발자센터 테스트 결제내역의 '입금처리'로 입금을 흉내 낸다.
   운영자 업데이트 내역(`lib/admin/guide/changes.ts` 2026-11-24 주)에 가상계좌·계좌이체 결제 안내(주문 처리 패널의 입금 표시,
   출고 보류 사유 '입금 오류 되돌림'·'에스크로 취소 요청', 환불 계좌 오류 처리, 에스크로 배송 등록)가 들어 있다.

### 운영 처리(결제확인필요 사유별)

| 사유 코드 | 뜻 | 처리 |
|---|---|---|
| `provider_refund_account_required` | 입금된 가상계좌인데 쓸 환불 계좌가 없다(결제사 미호출) | 구매자 주문 상세에 환급 계좌 입력 칸이 열린다. 취소는 구매자가 입력하면 시스템이 자동으로 다시 환불한다. 반품은 입력되면 운영 알림(요청)이 오고 '환불 완료 확정'·'상태 다시 확인'으로 환불한다. 구매자가 입력하지 않으면 계좌를 받아 토스 상점관리자에서 환불 → '상태 다시 확인' |
| `provider_refund_account_invalid` | 결제사가 환불 계좌(예금주·계좌번호)를 거절 | 구매자에게 주문 상세에서 계좌를 다시 입력해 달라고 안내(같은 계좌로는 다시 보내지 않는다 — 계좌별 멱등키). 이후 처리는 위와 같다 |
| `provider_refund_failed` | 환불 시점 조회에서 은행 환불이 이미 실패(`refundStatus` FAILED) | 토스 상점관리자에서 환불 상태 확인·재환불, 구매자 안내 |
| '환불 송금 확인 필요'(주문 패널·시스템 상태) | 환불 완료 뒤 은행 송금이 실패(`FAILED`·`PARTIAL_FAILED`)·7일 지연·결제사 기록 불일치 | 토스 상점관리자에서 환불 상태 확인·재환불 → 자동 재확인이 `COMPLETED`를 보면 저절로 닫힌다. 결제사 밖(회사 계좌 직접 송금 등)에서 끝냈으면 주문 화면 [처리 완료로 표시]에 처리 내용을 남긴다 |
| `deposit_reversed` 출고 보류(자동 처리 중) | 은행이 입금을 취소 — 시스템이 재입금 안내·확인·기한 뒤 자동 취소 | 할 일 없음. 해제하지 않는다(해제하면 시스템이 손을 뗀다) |
| `deposit_reversed` 출고 보류 '확인 필요'(주문 상세 안내·시스템 상태 '입금 취소 결제 확인 필요') | 이미 발송(`order_shipped`)·결제사 기록 불일치(`payment_mismatch`)·조회 실패(`lookup_failed`)·결제사 환불 흔적(`provider_refunded`)·처리 대기 취소 요청(`cancellation_pending`)·취소 확정 실패(`close_failed`) | 주문 상세의 출고 보류 안내를 따른다. 발송된 주문은 고객 연락 → 반품 접수 또는 사유 적고 해제. 그 밖은 운영자 전액 취소(반납 뒤 결제 없이 취소 — 환불 계좌 불필요) 또는 결제 담당자에게 넘긴다 |
| `provider_deposit_reversed` | 입금 오류 되돌림 결제의 취소 요청에서 계좌 반납을 아직 확인하지 못함 | 시스템이 반납·확인 뒤 요청을 결제 없이 닫는다. 그대로면 '환불 완료 확정'을 다시 누른다 |
| `escrow_cancel_requested` 출고 보류 | 구매자가 토스 구매안전서비스에서 취소 신청 | 운영자 전액 취소(신청 수락 → 구매자 등록 계좌로 환불). 수락하지 않으면 토스 상점관리자에서 구매확정 요청 메일 재발송 |
| 에스크로 배송 등록 운영자 확인(주문 패널, 계좌이체 포함) | 택배사 코드 없음·송장 형식 거절 | 토스 상점관리자에서 배송 정보를 직접 등록 |
| 시스템 상태 '에스크로 API 키 없음'·'토스가 API 키를 거절함'(작업 `toss-escrow`) | `TOSS_ESCROW_SECRET_KEY`가 없거나 토스가 거절(401·403·키 오류) — 작업은 운영자 확인으로 굳지 않고 대기·다시 시도로 남는다 | 사람 단계 5-1로 키를 (다시) 등록하고 재배포 → 다음 회차(15분)에 다시 돈다. 키 모드가 결제 키와 같은지, 개발자센터에서 MID가 맞는지 확인 |

`awaiting_deposit` 시도가 입금 기한 + 2시간이 지나도 닫히지 않으면 시스템 상태의 미종결 결제에 보인다 — [결제 상태 다시
확인]으로 바로 조회하고(기한이 지났으면 계좌를 반납하고 주문을 닫는다), 자동 재확인 cron(`payment-reconciliation`)이
멈췄는지 본다. 기한 전 입금 대기는 웹훅·자동 재확인(6시간마다)이 닫는다.

입금 대기 주문은 운영자 전액 취소가 열리지 않는다(돈이 아직 들어오지 않았다 — `payment_reconciliation_required`). 구매자가
주문 상세에서 취소하면 계좌가 반납되고 주문이 바로 취소되며, 그대로 두면 입금 기한 뒤 자동 취소된다. 구매자가 전화로
취소를 요청하면 주문 상세에서 직접 취소하도록 안내한다.

## 테스트 키 기간의 출고 보류

운영(`VERCEL_ENV=production`)에 테스트 키가 물린 동안 승인된 결제는 돈이 빠지지 않았는데도 `paid`다
(원장 PAY-050·SHP-093·OPS-074). 이 결제가 16:30 자동 발주확인 → 출고지시 파일로 창고에 섞이지 않게
주문 단위 **출고 보류(test_payment)**를 건다(`supabase/migrations/20261118156000_order_fulfillment_holds.sql`).

- **표식**: 굿즈 결제 준비(prepare)가 체크아웃을 돌려주기 전에 시도의 토스 키 모드(`test`·`live`)를
  `private.payment_attempt_key_modes`에 남긴다(`service_record_goods_payment_key_mode`). 기록하지 못하면
  결제창을 열지 않는다 — 돈이 움직이기 전이다. 토스 게이트웨이는 운영 배포에만 있으므로 로컬·preview·
  스테이징은 키 모드를 남기지 않고 보류도 걸리지 않는다. 라이브 키도 남겨 원장에서 키 모드를 구분한다.
- **보류**: 시도가 `approved`로 바뀌는 순간(확정 콜백·웹훅 재정합·내부 재정합·수동 복구 어느 경로든 같은
  DB 전이) 트리거가 보류 행과 감사(`system.order.fulfillment_hold_placed`)를 남긴다. 트리거가 실패해도
  결제 확정은 되돌리지 않고, 판정(`private.order_fulfillment_held`)이 키 모드에서 직접 다시 읽어 보류로 본다.
- **효과**: 아직 나가지 않은 물건이 있으면 자동 발주확인 제외(실행 기록 사유 `fulfillment_hold`), 직접 발주확인·
  출고지시 내보내기·새 출고지시 전체 내려받기·묶음 출고·발송 전 배송 건의 운송장 등록·발송·강제 배송완료·예약 할당
  거절(`order fulfillment hold`), 운송장 회신 파일은 그 줄만 제외, 교환 재출고와 디지털 파일 제공(첫 제공·재다운로드,
  고객 문구는 '결제 확인 중')은 언제나 거절. 이미 발송된 배송 건의 배송완료·인계된 배송 건의 수령 확인·거래확정은 막지 않는다. 주문 통합검색 상태 칸·주문 상세·발송 화면에 배지, 운영 알림 할 일에 건수가 보인다.
- **처리**: 고객 주문이면 운영자 전액 취소(사유 **테스트 결제 정리**)로 닫는다 — 라이브 전환 2번과 같은
  경로이고, 주문이 취소되면 보류는 자동으로 끝난다. 리허설 주문은 그대로 두어도 출고되지 않는다.
  출고해야 할 이유가 분명하면 주문 상세에서 사유(5~500자)를 적어 해제한다(sales.manage, 감사
  `admin.order.fulfillment_hold_released`). 해제한 보류는 다시 걸리지 않는다.
- **배포 전 결제**: 키 모드는 이 기능 배포 뒤 준비한 결제부터 남는다. 배포 시점에 이미 `paid`인 토스 결제
  주문(배포 직전에 준비·승인된 건 포함)에는 보류가 없으니, 배포 직후 아래 읽기 전용 쿼리로 남은 건을
  확인하고 운영자 전액 취소로 닫는다(2026-11-18 운영 테스트 데이터 일괄 삭제 이후라 대상은 그 뒤 결제뿐이다).

  ```sql
  -- 키 모드 기록이 없는 토스 굿즈 승인 중 아직 출고 전인 주문(읽기 전용)
  select o.order_number, o.status, a.updated_at as approved_at
  from public.payment_attempts a join public.orders o on o.id = a.ref_id
  where a.provider = 'toss' and a.purpose = 'order' and a.state = 'approved'
    and o.status in ('paid', 'confirmed')
    and not exists (select 1 from private.payment_attempt_key_modes k where k.attempt_id = a.id)
  order by a.updated_at;
  ```
- **라이브 전환 뒤**: 라이브 키로 준비한 결제는 `live`로 남아 보류가 걸리지 않는다. 전환 직전에 테스트 키로
  준비된 결제는 라이브 키로 승인할 수 없으므로(키 쌍 불일치) 테스트 보류가 실결제에 섞이지 않는다.
- 정기구매(빌링) 결제는 이 표식 밖이다 — 빌링 프로필의 `environment`가 따로 있고 운영 공개 전이다.

## 운영 확인

각 경로가 실제로 닫히는 지점을 원문 식별자 없이 확인한다.

- **승인**: prepare 1회 → known callback claim 1회 → confirm 1회. 콜백 응답이 provider 값을
  포함하지 않는 303인지, `approved` payment와 주문/예매 상태가 하나의 finalizer transaction
  으로 일치하는지, 중복 콜백이 추가 결제·재고·티켓을 만들지 않는지. 티켓이면 승인 전 QR이
  없고 승인 뒤에만 발급됐는지. 확인 표면은 `/admin/sales/orders` 원장과 사용자 주문/티켓 화면이다.
- **취소·환불**: 클레임 승인이 provider 취소를 자동 발행하고 fresh 조회로 확정되는지.
  `/admin/sales/claims/*` 큐에서 `결제확인필요`(needs_review)로 남는 건은 시스템이
  추측 종결하지 않았다는 뜻이므로 운영자가 원장을 직접 대조한다. 부분 취소는 반품배송비 차감
  ([ADR-0031](../adr/0031-return-fee-deduction-partial-refund.md), 스위치를 켠 뒤의 단순 변심 반품)에서만
  발행하므로, 그 결정이 없는 건에 잔여 balance가 보이면 그 자체가 이상 신호다(차감 건은 잔액 = 차감액이 정상).
  켜기 전에 결제 어드민에서 상점의 부분 취소 사용 여부를 확인한다(사람 게이트). 취소 요청의 멱등키는 attempt에서 파생되므로
  같은 건을 다시 눌러도 값이 같고, 토스는 같은 멱등키에 대해 **첫 요청일로부터 15일간 첫
  응답을 그대로 재생**한다(공식문서 123). 실패한 취소는 재시도한다고 결과가 달라지지 않으니
  원인을 먼저 해소한 뒤 다시 요청한다. 오류가 났다고 멱등키만 바꿔 다시 쏘는 것은 문서가
  위험하다고 경고하는 경로이며, 회차별 키 토큰 도입은 후속 이슈다.
- **웹훅·재정합**: 개발자센터 전송 이력의 성공/실패와 앱 응답 코드를 대조한다. 200은 종결
  attempt·미지 식별자·비지원 이벤트의 no-op, 400은 형식 위반(파서 거절), 503은 자격 증명·
  service 미구성 **또는 재정합 진행 중**(다른 처리자가 claim 리스를 쥔 상태 — 리스가 만료된
  뒤 도착하는 재전송이 그 건을 회수한다), 5xx는 attempt 조회 실패·재정합 실패·outcome
  `unknown`으로 재전송을 유도한 것이다. 승인된 굿즈 결제에 DONE이 아닌 상태 웹훅이 오면 원장을
  바꾸지 않고 결제사 직접 취소를 조회한다([클레임 런북](./order-claim-intake.md)의 "결제사 직접 취소
  감지") — 그 조회의 일시 실패는 500, 우리 취소가 진행 중이면 503(`cancellation_in_progress`, 관측은 대기
  기록에 남아 5분 sweep이 다시 판정), 같은 결제를 2분 안에 다시 받으면 503(`provider_cancellation_cooldown`)이다. 토스는 200이 아닐 때만 재전송하므로 "지금 처리 중"을
  200으로 닫지 않는 것이 이 정책의 핵심이다. 반대로 조회 401/403·키 설정 오류는 재전송으로
  풀리지 않는 사람 몫이라 `needs_review`로 격리되고 웹훅에는 ack가 나간다 — 아래 미종결
  attempt 집계에서 `needs_review`가 갑자기 늘면 그것이 키 오류 신호다. 단 공식문서 59의 일시
  403(`FORBIDDEN_CONSECUTIVE_REQUEST` 반복 요청 제한·`NOT_AVAILABLE_BANK` 은행 서비스 시간)은
  키 축이 아니라 `unknown`으로 남아 5xx·재전송을 받는다. `needs_review` 증거의 `resultCode`가
  `*_merchant_mismatch`로 늘면 결제가 결제 UI `ICONS`에 연결된 MID 밖에서 잡히고 있다는 신호다(운영 노트).
  웹훅 본문의 paymentKey는 조회 힌트로만 쓰이고, 판정에 쓸 수 없으면 orderId 조회로 넘어간다 —
  orderId 조회가 거부되는 상점이면 그런 웹훅은 `needs_review`(`provider_configuration_error`)로 끝난다.
  가상계좌 웹훅(`WAITING_FOR_DEPOSIT`)은 조회 8초 + 취소 8초로 첫 전송이 토스의 10초 응답
  예산(공식문서 41 "10 초 이내로 200 응답")을 넘길 수 있어 전송 실패 1회·실패 메일이 기록될
  수 있다 — 핸들러는 완주해 `declined`로 종결하고, +1분 재전송은 종결 attempt라 200으로
  수렴한다(취소는 멱등키 `cancel-unsupported:{attemptId}`라 중복 발행이 없다). 가상계좌 건의
  이 실패 기록 1회는 정상이며 돈에 영향이 없다. 허용 밖 결제수단의 `DONE` 웹훅도 조회 8초 + 취소
  8초 + 확인 조회 8초라 같은 이유로 첫 전송 실패가 1회 기록될 수 있다(멱등키
  `cancel-method:{attemptId}`).
  콜백이 유실된 건의 만료 + 45분(결제창 30분 · 승인 10분 · 버퍼)은 **시한이 아니라
  `reconcile()`이 실행됐을 때의 판정 규칙**이다 — 그 시각을 지났고 조회가 404이면 실패로
  확정되지만, 시한 도달만으로 스스로 실행되지는 않는다. reconcile을 태우는 트리거는 ① 토스
  웹훅 재전송(최대 7회 — attempt lookup 실패나 outcome `unknown`이면 앱이 5xx를 돌려 재전송을
  계속 받는다) ② 티켓 내부 Bearer reconcile 라우트 ③ 굿즈 내부 Bearer reconcile 라우트
  (`POST /api/internal/payments/goods/reconcile`, Bearer `PAYMENT_RECONCILIATION_SECRET`, 본문
  `{ "operation": "payment", "attemptId": "<uuid>", "caseRef": "<opaque 16~128자>" }` — 검토된
  한 건만 지정, **토스 attempt 전용**) ④ 10분 주기 자동 재확인 cron(`/api/cron/payment-reconciliation`
  — `unknown`·리스가 지난 `confirming`과 가상계좌 입금 대기, 회차당 100건(8건씩 동시, 2026-12-01 이전 30건·5건씩), 결과 불명이 입금 대기보다 먼저,
  같은 attempt는 30분(입금 대기 10분)에 한 번, 만든 지 7일 안)
  ⑤ 운영 화면 시스템 상태(`/admin/settings/system`)의 '결제 상태 다시 확인'(`sales.manage`, 감사 기록)이다
  — 절차는 `docs/runbooks/system-health.md`. 재전송이
  소진되거나 웹훅이 아예 오지 않으면 그 건은 `unknown`으로 아래 drain 집계에 남고 ④가 다시 확인한다. 7일이 지났거나
  `needs_review`면 운영자가 ⑤ 또는 굿즈 내부 reconcile 라우트로 건 지정 재정합한다(내부 라우트 응답 200은 종결, 202는
  `unknown | needs_review` 또는 다른 처리자의 claim 리스가 살아 있는 진행 중 — 리스 10분이
  지난 뒤 다시 지정한다; 404는 attempt 부재, 422 `unsupported_attempt`는 토스 굿즈 attempt가
  아님 — 라우트가 claim 전에 걸러 상태를 바꾸지 않는다, 502는 attempt 조회 실패). 코페이
  attempt(#208 수동 큐의 `needs_review`)는 이 라우트로 닫지 않는다 — 수동 복구 seam이 정상
  경로다.
- **미종결 attempt·장애 신호**: 시스템 상태 화면(`/admin/settings/system`)의 미종결 결제 건수·목록과
  운영 할 일 '시스템 점검'이 먼저 보인다. 토스 웹훅·키 장애는 미종결 attempt 집계
  (`prepared | confirming | unknown | needs_review` — Rollback drain 집계와 같은 축)와
  `/admin/sales/orders` 원장의 `pending` 카드 주문 누적, 개발자센터 웹훅 전송 이력으로 본다.
  `/admin/sales/unpaid`는 여기 쓰지 않는다 — 그 화면은 `admin_unpaid_bank_transfer_orders`
  기반 무통장 입금 대조 전용(`payment_method = 'bank_transfer'`)이라 토스 attempt가 나타나지
  않고, 거기 뜨는 `정합화 필요`는 무통장 확정 실패 표시다.
- **코페이 drain**: 진행 중이던 코페이 attempt가 고정 시간창 안에 자동 종결되지는 않는다.
  `expire_stale_checkouts()`는 **주문 만료 + 5분 유예** 뒤 `prepared` attempt만 TTL로 닫고,
  `confirming | unknown | needs_review`는 건드리지 않는다. 코페이 confirm 라우트는 gate가
  아니라 자격 증명 기준으로 열려 있으므로, 자격 증명 삭제는 시간창이 아니라 Rollback 절과
  같은 drain 집계 기준(코페이 미종결 attempt 0건, 또는 남은 전건이 운영 소유로 이관됨)으로만
  검토한다.

## 운영 노트 (도메인 상호작용)

- **판매 제한 전환 중의 진행 중 결제**: 굿즈를 `none → adult`로 바꾸면 그 굿즈가 담긴
  주문의 진행 중 `toss` attempt는 캡처 직전 claim에서 `goods_payment_provider_mismatch`로
  거절된다(파생 provider를 승인 직전에 다시 검증한다). 사용자에게는 결제 실패로 보이므로,
  전환 전에 해당 굿즈의 `pending` 주문과 `prepared` attempt를 먼저 확인하고 창이 빈 시점을
  고른다. 거절된 attempt는 `prepared`로 남아 만료 경로가 재고까지 함께 되돌린다. 무통장
  24시간 창은 PG와 독립인 축이라 자동으로 막히지 않는다 — 입금이 확인되면 사람이 판단한다.
- **무통장 송금이 접수된 클레임의 환불**: `toss` 결제 클레임이라도 환불계좌 송금이
  접수(filed)돼 있으면 자동 취소를 발행하지 않고 `bank_transfer_refund_filed`로 격리한다.
  운영자가 이미 송금했는데 취소 API까지 나가면 이중 환불이 되기 때문이며, 되돌리기 어려운
  쪽을 막는 것이 의도다. 이 건을 어떻게 종결할지(운영자 확인 vs 접수 취소)는 이 runbook이
  정하지 않고 후속 이슈 소관이다 — 큐에서는 `결제확인필요`로 보인다.
- **가상계좌 `needs_review` 건(`provider_method_not_allowed`)**: 두 상태를 `resultCode`로
  구분한다. `WAITING_FOR_DEPOSIT`은 입금 전 취소가 성립하지 않은 것이라 운영자가 토스 결제
  어드민에서 전액 취소하면 입금 경로가 닫힌다(입금 전이라 환불 계좌가 필요 없다). 격리는
  입금 전까지만 "돈이 움직이지 않은 상태"다 — `needs_review`는 웹훅·내부 reconcile의 재정합
  대상이라 구매자가 입금하면 `DONE` 조회가 다시 들어오는데, 코드가 `approved`를 막아
  `DONE_virtual_account`로 남긴다(주문은 `pending`·재고 점유 유지). 이 건은 이미 입금된 돈이
  있으므로 취소 API가 `refundReceiveAccount`(환불 계좌)를 요구하고(공식문서 129) 어댑터는
  그 값을 싣지 않는다 — 구매자에게 환불 계좌를 받아 결제 어드민에서 취소·환불한 뒤 주문을
  닫는다. 어느 상태든 이 건을 `approved`로 손대지 않는다(에스크로 계약 없는 가상계좌 판매).
- **허용 밖 결제수단 `needs_review` 건(`provider_method_not_allowed`, `resultCode`
  `DONE_method_not_allowed`)**: 계좌이체·휴대폰·상품권 등으로 승인됐는데 자동 취소가 확인되지 않은
  건이다. 주문은 `pending`·재고 점유로 남는다. 이 건은 재정합 대상이라 다음 웹훅·내부 reconcile이
  같은 멱등키로 취소를 다시 시도하고, 전액 취소가 조회되면 닫힌다. 그래도 남으면 운영자가 결제
  어드민에서 전액 취소한 뒤 내부 reconcile 라우트로 그 attempt를 지정한다(휴대폰은 결제일 당월
  말일까지만 취소된다 — 공식문서 17). 결제수단이 비어 있거나 문서에 없는 수단이면 코드는 취소하지
  않으므로 운영자가 결제 어드민에서 결제를 확인해 처리한다. 어느 경우든 `approved`로 손대지 않는다.
- **상점 불일치 `needs_review` 건(`provider_merchant_mismatch`, `resultCode`
  `{status}_merchant_mismatch`)**: 결제 UI 바인딩이 켜진 배포에서 응답의 `mId`가 키 모드의 허용 MID
  (라이브 `iconsi0xvd`·`iconsi8sr4`·env로 더한 MID, 테스트는 각각 `t` 접두)가 아니거나 없다. 결제의 MID는
  결제 UI(variant)→MID 연결이 정하므로 먼저 결제 어드민(해당 모드)에서 결제 UI `ICONS`의 이용서비스에
  연결된 MID를 확인해 고친다 — 주문서형 키는 계정 단위라 키 교체로는 풀리지 않는다
  (`/reference/using-api/api-keys`·`/guides/v2/payment-widget/admin`). 예외는 문서 공개 키(빌드 경고)뿐이고,
  그때는 계정 키로 교체해 재배포한다. 그 결제가 실과금이었다면 그 결제를 만든 MID의 상점관리자에서
  취소·환불해야 한다(코드는 다른 상점의 결제를 취소하지 않는다). 취소한 결제에 걸린 주문 취소·
  클레임은 **상태 다시 확인**·**환불 완료 확정**으로 원장이 닫힌다(아래 항목의 전액 취소 수렴). 알리페이처럼
  새 결제서비스를 `ICONS`에 붙여 생긴 건이라면 그 라이브 MID를 `TOSS_ADDITIONAL_MERCHANT_IDS`에 더해
  재배포하는 것이 먼저다(외화 MID는 통화가 달라 원화 주문에 붙지 않는다 — 확인된 범위의 MID 항목).
- **MID 바인딩 이전 테스트 결제의 취소**: 결제 UI 바인딩(`TOSS_WIDGET_VARIANT_KEY`)을 켜기 전에 `DEFAULT`
  결제 UI(MID `tgsangwbzqu`)로 승인된 테스트 결제(2026-10-06 심사 창 주문 등)는 바인딩을 켠 뒤 운영자
  전액 취소·고객 취소·클레임 승인이 사전 조회에서 `merchant_mismatch`로 격리된다(`needs_review`, 취소
  API 미호출). 바인딩을 켜기 전이면 MID를 대조하지 않으므로 이 절차 없이 운영자 전액 취소로 닫힌다. 주문은 `결제확인필요`에
  남고 결제사 확인 오류는 `provider_merchant_mismatch`(화면 "엑스스퀘어 상점의 결제가 아닙니다")다 — 오케스트레이터가
  게이트웨이의 `provider_*` 사유를 그대로 보존한다. 결제 어드민 **테스트 모드**에서 그 결제를 전액 취소한 뒤 주문
  패널의 **상태 다시 확인**(또는 클레임 상세의 **환불 완료 확정**)을 다시 누른다. 원장
  `payments.payment_key`로 조회한 응답이 그 키·그 주문의 전액 취소(잔액 0)면 어댑터가 MID와 무관하게
  `approved`(`provider_already_fully_canceled`)로 수렴하고, 주문 취소·재고 복원·환불 원장이 함께
  닫힌다. 이 수렴은 돈이 움직이지 않는 확인뿐이다 — MID가 다른 결제에 취소 API를 부르거나 `DONE`을
  승인 근거로 쓰는 일은 여전히 없다. 원장 키 없이 orderId로 조회한 결과, 다른 키·다른 주문·부분취소·
  잔액이 남은 응답에는 이 예외가 적용되지 않는다. 테스트 키가 살아 있을 때만 되므로 라이브 전환 2번
  안에서 처리한다.

## Rollback과 callback drain

1. 해당 목적의 public gate를 `false`로 바꾸고 canary user ID를 제거한다. **키는 지우지
   않는다** — 이미 준비된 known callback과 웹훅 재정합이 drain돼야 한다. 이 시점에는 기존
   deployment 동작이 아직 바뀌지 않았다고 간주한다.
2. config-only rollback이면 현재 승인된 main SHA와 그 SHA의 성공한 Production source run ID,
   코드 결함이면 검토된 revert가 반영된 exact main SHA의 성공 run ID를 GitHub Actions
   Production 경로에 전달해 새로 배포한다.
3. 새 deployment가 Ready이고 canonical production alias가 그 deployment와 exact SHA를
   가리키는지 확인한다.
4. 새 deployment의 boolean readback에서 해당 gate와 canary configured가 모두 false인지
   확인한다. 이때부터 차단되는 것은 **그 provider의 새 reserve·prepare·provider session**
   뿐이다. 무통장 주문은 이 gate와 독립이다 — `placeOrderAction`이 `bank_transfer` 수단에는
   `bankTransferCheckoutEnabled()`(service role + `store_settings.bank_transfer`의 완전한 계좌 표시값; #426 설정 런북 참조)만 보므로, PG gate를
   닫아도 무통장 주문은 계속 생성된다.
5. 신규 굿즈 접수 **전체**를 멈추는 롤백이면 별도 스텝으로 세 계좌 env를 Production에서
   제거하고(하나만 비어도 결제수단 자체가 사라진다) 같은 Actions 새 Production deployment →
   exact SHA/canonical alias → readback 순서를 반복해 무통장 수단이 사라졌는지 확인한다.
   이미 접수된 무통장 주문의 24시간 입금 창은 이 조치로 닫히지 않는다.

drain 동안 다음 집계만 확인한다.

- `prepared | confirming | unknown | needs_review` attempt 수
- known callback claim·웹훅 재정합과 finalizer 성공/중복 수
- 승인 결제·주문·예매·환불 상태별 count
- 자동 종결되지 않고 운영 소유로 남은 `needs_review` 건과 담당자

모든 in-flight attempt가 terminal 또는 명시적 `needs_review` 운영 소유 상태가 된 뒤에만 키
교체·삭제를 별도 승인 범위로 검토한다. 키를 교체·삭제한 경우에도 같은 Actions 새 Production
deployment → exact SHA/canonical alias → boolean readback 순서를 반복한다.

## 남길 증거

- 배포 exact SHA, PR, Actions run, Vercel deployment URL과 canonical production alias 대상
- 환경별 변수 **이름·존재 여부·sensitive 여부·gate boolean**과 canonical `SITE_URL` 값만 담은
  readback, build readback의 `Toss mode`·`Toss variant`(`ICONS` 또는 바인딩 전 `DEFAULT (unbound)`)·
  `Toss merchant`(테스트 `ticonsi0xvd|ticonsi8sr4`/라이브 `iconsi0xvd|iconsi8sr4`)·`docs public key`·
  `payment reconciliation secret configured`
- 결제 어드민 결제 UI `ICONS`의 생성 시각과 이용서비스(일반결제만)·연결 MID(테스트 모드 `ticonsi0xvd`·
  라이브 모드 `iconsi0xvd`)·노출 결제수단 확인 결과, `TOSS_WIDGET_VARIANT_KEY`를 넣은 배포의 SHA, canary
  결제창이 한글로 보인 화면
- 심사 제출·홈페이지 심사·카드사 심사의 접수 시각과 결과, 19금 공존 서면 확인 보관 위치
- 약관 제11조·개인정보처리방침 제5조 결제대행사 고지 개정(심사 트랙 4번)의 시행일과 사전
  공지 여부
- 공개 gate 개방 전 canary 실증(심사 트랙 3번)의 확인 시각과 결과 — 위젯 노출 결제수단이
  카드·간편결제뿐이었는지(비노출 수단 이름별), canary 결제가 `approved`로 닫혔는지(MID 바인딩),
  paymentKey 조회·취소 왕복이 닫혔는지, orderId 조회가 200이었는지, 웹훅이 도착했는지, 그
  결제로 생긴 주문·attempt를 어디에 적어 뒀는지
- 심사 창의 gate readback(굿즈 open · 티켓 closed · canary 없음)과 수반 위험 기록, 그 기간에
  생성된 무과금 주문·attempt 정리 결과
- canary 직전 사용자 확인 시각과 승인된 목적·대상·사용자·금액·취소 계획
- 원문 provider 식별자 없는 DB 상태 transition과 멱등 count
- 라이브 리허설의 승인·취소 왕복 결과와 웹훅 수신 확인

실제 클라이언트 키·시크릿 키·paymentKey·transactionKey·승인번호·provider raw는 어느
issue·PR·로그에도 복사하지 않는다.

### 2026-09-08 심사 창 개방 기록

- 결정: 토스 검수 일정 때문에 사용자 결정으로 심사 트랙 3번(canary 실증)과 4번(약관 제11조·
  방침 제5조 고지 개정)을 선행하지 않고 5번 공개 gate를 열었다. 두 항목은 **미이행 잔여
  위험**으로 남으며, 라이브 전환(⑤) 전에 반드시 이행한다. 4번은 2026-11-06 오픈 전 최초 판으로
  이행했다 — 남은 잔여 위험은 3번이다.
- Production env: `TOSS_ORDER_CHECKOUT_ENABLED=true`(sensitive) 등록. `TOSS_TICKET_CHECKOUT_ENABLED`·
  `TOSS_ORDER_CANARY_USER_ID`·`TOSS_TICKET_CANARY_USER_ID`는 미설정. 키 페어는 기존 등록분이며
  main `17b0273` 배포 로그 readback이 `Toss configured=true`였다.
- 설정 반영 배포의 exact SHA·run·readback(굿즈 open · 티켓 closed · canary 없음 · 테스트 모드
  경고)은 [#394](https://github.com/icons-hq/icons-ip/issues/394) 코멘트에 적는다.
- 웹훅: 미등록·보류(심사 트랙 2번). 계약 완료 즉시 등록한다.
- 심사 요건(7번) 점검 2026-09-08: `/shop` 공개 상품 7개, 사이트 하단 상호·대표자·사업자등록번호·
  통신판매업 신고번호 표기 확인. 비회원 구매 요건은 미해결 — 검수팀에 테스트 계정 제공을 협의한다.
- 무통장 입금은 `BANK_TRANSFER_*` 미설정(계좌 미확정 #255)으로 닫혀 있으며 이 개방과 무관하다.

### 2026-10-12 상점아이디(MID) 바인딩 기록

- 사용자 확인: 국내 일반결제 상점아이디는 `iconsi0xvd`다.
- 결제 어드민 실측(2026-10-12): Production에 물린 키는 문서 공개 키가 아니라 (주)아이콘스 계정의
  주문서형 **테스트 키**다 — 개발자센터 테스트 결제내역의 MID `gsangwbzqu`에 2026-10-06 심사 창
  주문("ICONS 굿즈 주문")이 남아 있다. 결제 어드민의 `DEFAULT` 결제 UI는 국내 일반결제 MID
  `gsangwbzqu`(테스트 모드 `tgsangwbzqu`)에 연결돼 있고 다른 서비스(팬미팅 주문)도 같은 `DEFAULT`를
  쓴다. 테스트 모드 MID는 `t` 접두사로 표시된다. iconsi0xvd 계약 결제수단은 신용·체크카드,
  간편결제(삼성페이·SSG페이·페이코·L.pay·카카오페이·토스페이·애플페이·네이버페이), 가상계좌·
  계좌이체(에스크로)이고 휴대폰·상품권은 미계약이다.
- 코드: 어댑터의 키 모드별 MID 대조(라이브 `iconsi0xvd`·테스트 `ticonsi0xvd`)·paymentKey 조회 우선·
  결제수단 허용 목록, 웹훅 paymentKey 힌트, 위젯 결제 UI `ICONS` 명시, build readback 확장(결제
  프로토콜 1·2·7~10번, 빌드 가드 절). `DEFAULT`의 MID는 다른 서비스 때문에 바꾸지 않는다.
- 선후(필수): ① 결제 어드민 **테스트 모드**에 결제 UI `ICONS`(MID `ticonsi0xvd`, 카드·간편결제만)를
  만든다 → ② 이 코드를 배포하고 readback `Toss merchant=ticonsi0xvd`·`Toss variant=ICONS`·
  `docs public key=false`를 확인한다 → ③ canary 또는 테스트 결제 1건이 `approved`로 닫히는지
  확인하고 결과를 남긴다(심사 트랙 3번). 라이브 모드 `ICONS`(MID `iconsi0xvd`)는 라이브 전환 3번
  배포 전에 만든다. ①보다 ②가 먼저면 위젯이 렌더되지 않고(공개 gate가 열린 심사 창이면 구매자 전원이
  결제 화면 실패 상태를 본다), `ICONS`가 다른 MID에 연결돼 있으면 결제가 `needs_review`로 격리된다.
  (2026-11-12 갱신: 결제 UI는 코드 상수가 아니라 env 스위치가 됐다 — 현재 순서는 아래 기록이다.)
- 이 배포 이전에 `DEFAULT`(MID `tgsangwbzqu`)로 승인된 테스트 결제는 앱 취소가 `merchant_mismatch`로
  격리된다. 결제 어드민 테스트 모드에서 그 결제를 전액 취소한 뒤 주문 패널의 **상태 다시 확인**을
  누르면 원장 paymentKey 조회가 그 전액 취소를 확인해 원장이 닫힌다(운영 노트). 라이브 키를 붙이기
  전(라이브 전환 2번)에 한다.

### 2026-12-02 해외 발급 카드 결제 UI(`ICONS_OVERSEAS`)

- 판매 첫날 해외 고객 문의(비자·마스터가 안 보이고 유니온페이만 보임)로 사용자 지시에 따라 켰다. 11-12 결정(해외카드 MID는 허용 목록에만)을 바꾼다.
- 결제 UI 하나에는 국내 일반결제 MID를 **하나만** 붙일 수 있다 — `ICONS`의 MID를 `iconsi8sr4`로 바꾸면 국내 카드·간편결제·가상계좌·계좌이체가 모두 사라진다(2026-12-02 결제 서비스 수정 화면 실측). 외화결제는 단독으로만 쓸 수 있다.
- 그래서 라이브 모드에 별도 결제 UI **`ICONS_OVERSEAS`**(국내 일반결제, MID `iconsi8sr4` — 해외카드 VISA·Mastercard·JCB·AMEX·UnionPay 심사승인, 11-12 계약완료)를 만들었다. `ICONS`는 그대로다.
- 서버 env **`TOSS_OVERSEAS_CARD_VARIANT_KEY=ICONS_OVERSEAS`**(Production만)가 있고 결제 UI 바인딩이 켜져 있으면 prepare payload에 `overseasVariantKey`가 실리고, 주문서가 '해외 발급 카드로 결제' 선택지를 보인다. 고르면 같은 주문번호·금액으로 그 결제 UI를 다시 그린다. env를 지우고 재배포하면 선택지가 사라진다(국내 결제는 영향 없음).
- 승인·조회·취소는 지금 경로 그대로다 — `iconsi8sr4`는 이미 허용 MID이고 결제수단은 카드다. 웹훅은 `iconsi8sr4`에도 같은 URL을 등록한다(없어도 결제 재확인 작업이 10분마다 맞춘다).

### 2026-11-12 결제 UI 바인딩 env 전환 기록(1014-026, PR #559 계열)

- 사용자 결정(2026-11-12): "토스에서 계약완료해서 키도 있다. 가능하다" — 국내카드 `iconsi0xvd`, 해외카드
  `iconsi8sr4`, 알리페이는 생성 예정. ICONS 전용 결제 UI로 진행하고 라이브 키 교체는 사람 게이트다.
  해외카드 MID는 허용 목록·MID 대조에만 넣고 해외카드 전용 결제 진입은 만들지 않는다. `DEFAULT` 결제
  UI는 바꾸지 않는다.
- 코드: PR #559의 변경(MID 대조·paymentKey 조회 우선·결제수단 허용 목록·웹훅 paymentKey 힌트·늦게 확정된
  승인의 취소 잇기·build readback)을 통합 브랜치로 옮기면서, 결제 UI를 코드 상수 `ICONS`에서 서버 env
  **`TOSS_WIDGET_VARIANT_KEY`** 스위치로 바꿨다. env가 없으면 지금 동작(`DEFAULT` 결제 UI·MID 대조 없음)이
  그대로라 **코드 배포는 결제 어드민 작업 전이어도 안전**하다. 허용 MID 상수는 `iconsi0xvd`·`iconsi8sr4`이고
  알리페이 등은 `TOSS_ADDITIONAL_MERCHANT_IDS`로 더한다. 라이브 키는 env 없이 빌드되지 않는다.
- 현재 순서(필수): ① 이 코드를 배포한다(env 없음 — readback `Toss variant=DEFAULT (unbound), Toss merchant
  check=off`) → ② 결제 어드민 **테스트 모드**에 결제 UI `ICONS`를 만든다(키 규칙의 결제 UI 절차 ①~③:
  일반결제만, MID `ticonsi0xvd`, 카드·간편결제만, 영문 커스텀 결제수단·외화결제·해외카드 MID 없음, `DEFAULT`·
  `ICONS_REVIEW`·`uspay` 건드리지 않음) → ③ Vercel **Production** 스코프에만 `TOSS_WIDGET_VARIANT_KEY=ICONS`를
  넣고 GitHub Actions Production 경로로 재배포한다(readback `Toss variant=ICONS`,
  `Toss merchant=ticonsi0xvd|ticonsi8sr4`) → ④ canary 결제 1건으로 `approved`·결제창 한글·취소 왕복을 확인한다
  (심사 트랙 3번) → ⑤ 웹훅을 MID `ticonsi0xvd`에 등록한다(심사 트랙 2번) → 라이브 전환은 라이브 모드
  `ICONS`(MID `iconsi0xvd`)를 만든 뒤 라이브 전환 절의 순서대로. ②보다 ③이 먼저면 위젯이 렌더되지 않는다 —
  env를 지우고 재배포하면 지금 동작으로 돌아간다.
- 확인하지 못한 것(사람 확인 몫): 결제 어드민에서 `iconsi8sr4`가 어떤 결제서비스로 보이는지(문서상 해외
  카드(KRW)는 국내 카드 MID의 일반결제 카드사 목록에서 설정 — `/guides/v2/learn/foreign-payment`), 2026-10
  회의에서 본 영문 결제창의 원인(`DEFAULT` 구성 추정 — 어드민 미확인), 알리페이 MID의 통화.
