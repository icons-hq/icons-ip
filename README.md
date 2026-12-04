# ICONS

이 문서의 `output/`·임시 경로는 내부에 보존한 로컬 검수 근거의 파일 참조이며, 해당 자료와 비공개 원본 캡처는 저장소에 첨부하지 않는다.

ICONS는 서브컬처 팬덤을 위한 공식 라이선스 **굿즈** 쇼핑몰이다. 굿즈 커머스, 오프라인 팝업 티케팅, 캠페인·커뮤니티, IP 허브를 하나의 "White Catalog" 경험(루트 `DESIGN.md`, ADR-0011)으로 묶는다. 어드민은 별도 업무 콘솔로 구성하며 운영 기능과 화면의 원본 대조를 진행 중이다.

## 현재 상태

누적 어드민 변경의 운영 기준·DRAFT 경로 매핑·기존 결제/출고 호환·DB→앱→shared Preview 적용 순서는 [어드민 통합 배포 런북](docs/runbooks/smartstore-admin-rollout.md)을 따른다. 과거 로컬 QA와 이번 릴리스의 실제 배포 결과는 구분해 기록한다.

- Next.js 16, React 19, Tailwind v4 기반 App Router 프로젝트다.
- Claude Design 핸드오프를 옮긴 시각적 프로토타입에서 출발했다.
- 화면은 `app/**/page.tsx`가 `components/screens/*` 컴포넌트를 렌더링하는 구조다.
- 공개 카탈로그(IP, 굿즈, 이벤트)는 Supabase 환경변수가 있으면 DB를 읽고, 로컬 개발에서 환경변수가 없으면 `lib/data.ts` mock으로 fallback한다. 코드의 Vercel Preview 기본값은 mock이지만 GitHub Actions preview 배포는 선택된 preview DB와 `ICONS_CATALOG_SOURCE=supabase`를 명시적으로 주입한다.
- Supabase Auth/SSR은 이메일/비밀번호 가입·로그인, 확인 메일 콜백·재전송, 비밀번호 재설정 요청·콜백·새 비밀번호 저장·전역 로그아웃, 온보딩 완료 게이트와 IP 팔로우 보호 액션에 연결되어 있다. 환경변수가 없으면 인증 폼은 비활성화되고 세션 갱신은 no-op으로 동작한다.
- 커뮤니티 공개 피드는 Supabase `posts`/`public_profiles`와 최근 7일 visible 포스트의 트렌딩 태그를 읽는다. 포스트·댓글 Server Action과 RPC는 연결돼 있지만 생성·수정과 community 이미지 upload는 DB·Storage gate에서 기본 OFF다. 운영·법률 준비를 증명한 별도 migration 전까지 공개 읽기·좋아요·신고·차단·본인 삭제·운영자 숨김만 유지한다.
- 디지털 카드·카드팩·참여형 게임·바인더·마켓·트레이드 화면과 운영 콘솔은 2026-11-24 일반 쇼핑몰 전환으로 삭제했다(DB 테이블·기록은 보존, [ADR-0052](./docs/adr/0052-general-shopping-mall-pivot.md)). 지우학 체험존의 효산의 기억(`/games/hyosan-memories`)은 남는다.
- 검색은 Supabase 환경변수가 있으면 Postgres `search_public_content` RPC로 IP, 굿즈, visible 포스트, 태그를 그룹 검색하고, 로컬 fallback에서는 mock 데이터를 사용한다.
- `/admin`은 통합 매니저·계정 주매니저·계정 부매니저·인플루언서·대행사·물류출고관리의 현재 DB 권한으로 메뉴·조회·변경을 제한한다. 상품·주문·문의·전시·마케팅·분석과 IP·커뮤니티 운영을 각각 검사하며, 기존 `profiles.role` 값만으로 접근을 허용하지 않는다.
- Google, Kakao, Apple 버튼은 Supabase 관리형 OAuth Server Action에 연결되어 있고 production Supabase provider도 모두 활성화되어 있다. Google은 production 공개 상태이며 Apple App ID·Services ID·callback·서명 키 구성이 완료됐다. Kakao는 `(주) 아이콘스` 비즈 앱, 로그인용 client secret, `account_email` 필수 동의·계정 정보 수집까지 설정했고 Supabase의 이메일 없는 사용자 허용은 꺼져 있다. 코드가 production에 배포된 뒤 controlled login smoke가 남아 있다.
- 굿즈와 티켓 checkout은 provider-neutral attempt/claim/finalizer와 `PaymentGateway` 경계 위에서 **토스페이먼츠 주문서형 v2**를 기본 provider로 쓴다(prepare→위젯 SDK→경로 세그먼트 nonce callback→서버 승인, ADR-0013). **판매 제한 상품**(성인(19금))이 담긴 굿즈 주문만 서버가 주문 단위로 나이스페이(웹표준 인증결제)를 파생하며 관리자가 PG를 고르지 않는다(2026-11-06 코페이 대체 — 코페이는 진행 중 결제 drain 전용, `docs/runbooks/nicepay-production-rollout.md`). 목적별 rollout gate의 기본값은 OFF이고 토스 gate 둘과 canary 둘은 모두 닫혀 있다 — 개방은 심사 트랙(`docs/runbooks/toss-production-rollout.md`)을 따른다. 2026-08-18 공개 ON으로 열어 둔 코페이 굿즈 gate는 폐쇄 실행 대기다.
- 범용 온라인 팝업 운영 레이어와 Expo webview 호스트는 현 로드맵에 없다. 19+ 꽝 없는 유한 실물 쿠지는 별도 `prize_sale`로 설계하며 [#212](https://github.com/icons-hq/icons-ip/issues/212)·[#213](https://github.com/icons-hq/icons-ip/issues/213)이 별도 추적한다.

운영자는 [설정 런북](./docs/runbooks/admin-store-settings.md)에서 사업자·CS, 무통장 계좌 표시값과 택배사 변경 절차를 확인할 수 있습니다.

관리자 기능의 현재 작업 트리 상태와 격리 검증은 [스마트스토어 조사·구현 대조](docs/research/smartstore-admin/README.md)를 따른다. 쇼핑스토리, 마케팅 링크·세그먼트·인앱 예약, 방문·결제 귀속, 상품상세 표시와 선정 BEST, 클레임 철회·전환·보류, PG 정산 수집 원장, 상품 안내·이벤트 템플릿, 옵션 불러오기와 카테고리·제조국 찾기는 각각의 검증 문서에 범위가 기록돼 있다. [홈 BEST 대표 후기 우선](docs/research/smartstore-admin/home-review-best-priority-implementation-qa.md)은 유효한 선정 후기를 먼저 표시하며 상품 선정·평균·개수를 유지한다. [판매·클레임·고객현황의 전년 비교](docs/research/smartstore-admin/stats-year-comparison.md)는 기존 기간·산식을 유지하며 화면과 엑셀에 같은 비교 날짜를 적용한다. [상품 엑셀 v7](docs/research/smartstore-admin/goods-guidance-workbook.md)은 A/S·사이즈 안내를 상품별로 함께 저장하며 생략·동시 변경·실패 재시도를 검증했다. [상품 사진 편집](docs/research/smartstore-admin/product-photo-editor-implementation-qa.md)은 공유 원본을 보존하며 새 이미지 업로드와 상품 저장으로 반영한다. 남은 일반 기능과 정책 결정이 필요한 신규 거래 구조가 있으며, 개별 로컬 검증을 전체 이식 완료나 운영 배포로 보지 않는다.

[배송정보 템플릿](docs/research/smartstore-admin/shipping-template-parity.md)은 기존 수량별·착불 정책 유지와 명시적 복사·비활성화, 합산군 원상품의 운임 공유, 적용 충돌·응답 유실 복구까지 구현하고 로컬 DB·실제 PC/390px 화면·검증 자원 정리를 완료했다. 통합 결과 (`output/shipping-settings-integration-20261014/combined-result.json`)는 빈 DB의 338개 migration 순서 적용과 실행기 오류 복구 근거를 포함한다. 운영·Preview 환경에는 적용하지 않았다.

[배송비 묶음그룹 후속 보정](docs/research/smartstore-admin/shipping-charge-groups-parity.md)은 장바구니 사전 조회의 합산군 수량·회원 한도 표시를 원상품 정책과 맞췄다. 343 migration의 SQL100개·실제 응답9종→장바구니 렌더링11개와 로컬 OWN275/FRESH308/CANON343 적용을 확인했으며, 새 브라우저 검증과 별도 레거시 `quote_goods_sales` 표시 경로 변경은 하지 않았다.

매니저 권한 전환과 이메일 초대는 [매니저 운영 런북](./docs/runbooks/operator-access.md)을 따른다. 전환 전 호환 권한은 migration 시점의 기존 운영자에게만 적용되며, 신규 raw staff/admin 계정은 자동으로 운영자가 되지 않는다. 최초 전환에서는 통합 매니저와 기존 운영자 전원의 역할 또는 회수를 명시한다. 로컬 구현·검증과 운영 환경의 전환 실행은 별개다.

## 빠른 시작

```bash
npm install
cp .env.local.example .env.local # 선택: Supabase를 연결할 때만 값 입력
npm run dev
```

브라우저에서 `http://localhost:3000`을 연다.

Supabase 환경변수를 입력하지 않아도 로컬 개발 앱은 mock 데이터로 실행된다.

`supabase/seed.sql`은 로컬 reset용 개발 데이터다. Production 공개 카탈로그 baseline은 immutable migration으로 관리하며, production 배포는 seed를 실행하지 않는다.

로컬 Supabase를 연결할 때는 `npm run dev:local`을 사용한다. production build 방식은 `npm run build:local` 후 `npm run start:local -- -H 127.0.0.1 -p 3000`으로 실행한다. 두 경로 모두 Supabase CLI가 반환한 loopback URL과 키를 앱에 주입하고, 실행 전에 온보딩이 끝난 일반 사용자 계정을 생성하거나 원래 상태로 복구한다. service-role은 서버 프로세스에만 전달되며 Preview·Production에는 계정을 생성하지 않는다.

- 이메일: `test@test.com`
- 비밀번호: `testtest`

## 환경변수

`.env.local.example`을 `.env.local`로 복사한 뒤 필요한 값만 채운다.

```bash
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=
ICONS_CATALOG_SOURCE=
AUTH_SIGNUP_RESEND_SECRET=
SITE_URL=https://xsquare.kr
CRON_SECRET=
# #191 dark path: Production only; Preview/CI leave empty and Hook stays disabled.
SUPABASE_SEND_EMAIL_HOOK_SECRET=
EMAIL_DISPATCH_HMAC_SECRET=
RESEND_API_KEY=
RESEND_FROM=
RESEND_REPLY_TO=
RESEND_WEBHOOK_SECRET=
# Optional Resend-compatible endpoint override; normally leave empty.
RESEND_API_ENDPOINT=
PAYMENT_RECONCILIATION_SECRET=
ERP_SYNC_SECRET=
# Toss (default PG) keys: Production only. Client/secret must share one mode.
NEXT_PUBLIC_TOSS_CLIENT_KEY=
TOSS_SECRET_KEY=
TOSS_ORDER_CHECKOUT_ENABLED=false
TOSS_TICKET_CHECKOUT_ENABLED=false
# Optional Production-only UUID for one authenticated canary actor; leave unset by default.
TOSS_ORDER_CANARY_USER_ID=
TOSS_TICKET_CANARY_USER_ID=
# Toss payment UI binding (server-only, not secret, never NEXT_PUBLIC_): set to ICONS only after that
# payment UI exists in the Toss payment admin. Unset = SDK DEFAULT UI and no merchant check.
TOSS_WIDGET_VARIANT_KEY=
# Optional comma-separated live merchant IDs added to the code allowlist (e.g. a future Alipay MID).
TOSS_ADDITIONAL_MERCHANT_IDS=
# NICEPAY (sale-restricted goods only, web-standard MID + MerchantKey): Production only;
# never put these in Preview/CI or NEXT_PUBLIC_*. There is no ticket gate.
NICEPAY_MID=
NICEPAY_MERCHANT_KEY=
NICEPAY_ORDER_CHECKOUT_ENABLED=false
# Optional Production-only UUID for one authenticated canary actor (card review account); leave unset by default.
NICEPAY_ORDER_CANARY_USER_ID=
# Korpay (retired: in-flight callback drain only): Production only. Checkout gates/canaries are no longer read.
KORPAY_MID=
KORPAY_KEY=
# NHN KCP mobile identity verification (adult verification). Production uses production mode;
# Preview/local use test mode only. Never commit the site code, web site id or ENC_KEY.
KCP_CERT_MODE=
KCP_CERT_SITE_CODE=
KCP_CERT_ENC_KEY=
KCP_CERT_WEB_SITE_ID=
ADULT_VERIFICATION_DIGEST_SECRET=
ADULT_VERIFICATION_ENABLED=false
ADULT_VERIFICATION_CANARY_USER_ID=
```

- `NEXT_PUBLIC_SUPABASE_URL`: Supabase 프로젝트 URL.
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`: Supabase publishable key(`sb_publishable_…`). 브라우저에 노출되는 공개 키이며 `anon` 권한으로 RLS를 그대로 따른다. legacy `anon` JWT fallback은 없다.
- `SUPABASE_SERVICE_ROLE_KEY`: 서버 전용 Supabase secret key(`sb_secret_…`). 변수 이름은 이 키가 해석되는 Postgres `service_role` 권한을 뜻하며 legacy `service_role` JWT는 받지 않는다. 로컬은 `npm run dev:local`이 `supabase status`의 `SECRET_KEY`를 주입한다. Supabase는 legacy JWT 키를 2026년 말까지 폐기한다. 전환 상태와 비활성화 절차는 [Supabase API 키 runbook](docs/runbooks/supabase-api-keys.md)을 따른다.
- `ICONS_CATALOG_SOURCE`: 서버 전용 catalog/search source override. 값은 `mock` 또는 `supabase`만 허용한다. 비워두면 Vercel Preview는 `mock`, Supabase 환경변수가 있는 production/local은 `supabase`, Supabase 환경변수가 없으면 `mock`을 쓴다. GitHub Actions의 PR preview는 선택된 shared/isolated Supabase 자격 증명과 함께 `supabase`를 강제한다.
- `AUTH_SIGNUP_RESEND_SECRET`: 회원가입 확인 메일 재전송 상태, 인증 `next`, 비밀번호 재설정 요청 제한 쿠키, 비밀번호 복구 증명 쿠키를 domain-separated HMAC으로 서명하는 서버 전용 secret. 긴 랜덤 값을 사용하고 `NEXT_PUBLIC_` prefix를 붙이지 않는다.
- `NEXT_PUBLIC_TURNSTILE_SITE_KEY`: 가입·로그인·확인 메일 재전송·비밀번호 재설정 폼의 Cloudflare Turnstile 위젯(공개 값). 있으면 서버 액션이 토큰을 GoTrue(Supabase Auth CAPTCHA)에 `captchaToken`으로 넘기고, 비밀 키(`TURNSTILE_SECRET_KEY`)는 Vercel이 아니라 GitHub Actions secret으로 배포 파이프라인이 Supabase에 넣는다. 켜는 순서는 `docs/runbooks/signup-contact-channels.md` §13.
- `SITE_URL`: secret이 아닌 서버 전용 canonical public origin이다. Production은 정확히 `https://xsquare.kr`을 사용하며(2026-11-25 전환 전에는 `https://iconsip.com`, 두 값 모두 검사를 통과해 env만으로 되돌릴 수 있다) 토스 `successUrl`·`failUrl`, 나이스페이 `ReturnURL`, 코페이 `returnUrl` callback이 모두 이 origin 아래에서 생성된다. Preview/CI는 필요하면 각 환경의 일반 서버 origin을 둘 수 있지만 Korpay·NICEPAY 실자격 증명과 canary actor는 두지 않고 목적별 gate를 닫는다. `SITE_URL`만으로 live checkout이 열리지는 않는다.
- `NAVER_SITE_VERIFICATION`: 선택. 네이버 서치어드바이저 소유확인 값(HTML 태그 방식의 content 값, 태그를 통째로 넣어도 content만 쓴다). 있으면 모든 화면 `<head>`에 `naver-site-verification` 메타를 내고, 없거나 모양이 다르면 내지 않는다. 빌드 때 읽으므로 값을 넣거나 바꾸면 다시 배포한다. `/robots.txt`·`/sitemap.xml`은 이 값과 무관하게 운영 배포에서 열리고(미리보기·스테이징은 전부 닫음), 규칙은 `lib/seo/search-engines.ts`다.
- `CRON_SECRET`: production Vercel Cron이 만료된 관리자 아트워크 staging 객체를 정리할 때 쓰는 서버 전용 bearer secret. 16~128자의 URL-safe 랜덤 값을 사용하고 preview에는 필요하지 않다.
- `SUPABASE_SEND_EMAIL_HOOK_SECRET`·`RESEND_WEBHOOK_SECRET`: #191 Hook/webhook의 raw body 서명 검증용 서버 secret이다.
- `EMAIL_DISPATCH_HMAC_SECRET`: recipient·source·provider reference를 목적 분리 keyed HMAC으로 투영하는 32자 이상 서버 secret이다.
- `RESEND_API_KEY`·`RESEND_FROM`·`RESEND_REPLY_TO`: durable EmailDispatcher의 Resend HTTP 발송 설정이다. 전용 provider 설정과 `RESEND_API_ENDPOINT`를 모두 생략하면 기존 앱의 `EMAIL_PROVIDER_API_KEY`·`EMAIL_FROM`·`EMAIL_REPLY_TO`를 사용한다. 일부 전용 값과 기존 계정 값을 섞지 않으며 자세한 조건은 [이메일 운영](docs/transactional-email.md)을 따른다. Preview·CI에는 실값을 두지 않는다.
- `RESEND_API_ENDPOINT`: 호환성 검증에만 쓰는 선택적 endpoint override다. 일반 운영에서는 비워 둔다.
- `PAYMENT_RECONCILIATION_SECRET`: 검토된 단일 결제·환급 건을 명시적으로 재조회하는 내부 route(티켓 `/api/internal/payments/tickets/reconcile` — `operation: payment | refund`, 굿즈 `/api/internal/payments/goods/reconcile` — 환불 reconcile seam이 없어 `operation: payment`만) 전용 bearer secret. `CRON_SECRET`과 공유하지 않는다. #206 dark deploy에서는 미설정이 정상이며 route가 401로 닫힌다. 활성화 시 별도 승인 절차로 Production에만 16~128자의 URL-safe 랜덤 값을 두고 Preview/CI에는 넣지 않는다. 요청은 이메일 등 PII가 아닌 opaque URL-safe `caseRef`만 받으며 actor는 서버가 `payment_reconciliation_service_v1`으로 고정한다.
- `ERP_SYNC_SECRET`: AX 서버(ERPNext 연동)가 몰 업무 표를 읽는 내부 route `/api/internal/erp/data`(본문 `service_erp_read`) 전용 bearer secret. 다른 secret과 공유하지 않는다. 미설정이면 route가 401로 닫힌다. 내주는 표는 허용 목록에 적힌 것뿐이다([`docs/runbooks/erp-read.md`](docs/runbooks/erp-read.md)). 16~128자 URL-safe 랜덤 값을 Production에만 두고 Preview/CI에는 넣지 않는다. `table` 이 없으면 읽을 수 있는 표·칸 목록(public·private 업무 표 + `auth.users` 회원 칸), 있으면 그 표의 줄 — `columns`(칸 고르기)·`where`(`{칸: [값]}`, 칸마다 1,000개)·`after`(앞 응답의 `next`)·`limit`(1~1,000). GET 은 `table`·`columns`·`limit` 만 받고, 값이 실리는 `after`·`where` 는 쿼리가 접근 로그에 남으므로 POST 본문으로만 받는다. 이어 읽기는 진행 중 트랜잭션 뒤의 줄을 잠시 숨기는 안전 경계(응답 `settled_before`)를 쓰고, `settled: false` 는 하루 전수 대사용이다. 끝은 `next` 가 null 인지로 판단한다(응답 크기 때문에 줄이 `limit` 보다 적어도 이어질 수 있다). 비밀 표(빌링 자격 증명·선물 링크 토큰·운영자 초대·내부 계약·성인 인증 세션·원본 결제·메일 증거·시험 도구·이 읽기의 접근 기록)와 비밀 칸(토큰·비밀번호·해시·다이제스트·논스·서명·자격 증명·결제 키·원본 결제 응답 `payments.raw`)은 함수가 막고, 개인정보 칸(주소·연락처·메일·환불 계좌 등)은 보낸다 — AX 가 따로 두고 열람 명단만 본다. 읽기마다 표·칸·거른 칸 이름·돌려준 줄 수·거절·실패가 `private.erp_read_access_log` 에 남고(값은 저장하지 않으며, 기록 실패는 읽기 실패다) 줄 없는 이어 읽기와 인증 실패는 집계만 한다. 2년 보관.
- `NEXT_PUBLIC_TOSS_CLIENT_KEY`·`TOSS_SECRET_KEY`: 토스페이먼츠 주문서형 v2 위젯 키 쌍이다. 형식은 `(test|live)_gck_…`/`(test|live)_gsk_…`이고 **두 키의 모드가 같아야 한다** — 테스트 클라이언트 키로 띄운 결제를 라이브 시크릿 키로 승인하는 반쪽 전환을 빌드와 런타임이 함께 막는다. API 개별연동 `test_sk_…` 계열은 형식에서 거절한다. 클라이언트 키만 `NEXT_PUBLIC_`이고 시크릿 키는 server-only 모듈 밖으로 나가지 않는다. Vercel Production에만 sensitive 값으로 두고, 심사 기간에는 테스트 키가 물린다.
- `TOSS_WIDGET_VARIANT_KEY`·`TOSS_ADDITIONAL_MERCHANT_IDS`: 토스 결제 UI 바인딩이다. 결제 어드민에서 ICONS MID(`iconsi0xvd`)에 연결한 결제 UI를 만든 **뒤에** Production에만 `TOSS_WIDGET_VARIANT_KEY=ICONS`를 둔다. 값이 있으면 위젯이 그 결제 UI를 그리고 어댑터가 응답 상점아이디를 허용 MID(`iconsi0xvd`·`iconsi8sr4`와 `TOSS_ADDITIONAL_MERCHANT_IDS`로 더한 라이브 MID, 테스트 키는 각각 `t` 접두)와, 결제수단을 카드·간편결제와 대조한다. 없으면 SDK 기본 `DEFAULT` 결제 UI(다른 서비스와 함께 쓰는 구 MID)를 그리고 대조하지 않는다. 비밀은 아니지만 서버가 결제 준비 payload에 실어 보내므로 `NEXT_PUBLIC_`을 붙이지 않는다. `DEFAULT`·형식 밖 값은 빌드가 멈추고, 라이브 키는 `TOSS_WIDGET_VARIANT_KEY` 없이 빌드되지 않는다. 절차는 [`docs/runbooks/toss-production-rollout.md`](./docs/runbooks/toss-production-rollout.md)를 따른다.
- `TOSS_ORDER_CHECKOUT_ENABLED`·`TOSS_TICKET_CHECKOUT_ENABLED`: 신규 굿즈·티켓 토스 provider session을 목적별로 여는 정확한 `true`/`false` gate다. 기본값은 `false`이고 개방은 [`docs/runbooks/toss-production-rollout.md`](./docs/runbooks/toss-production-rollout.md)의 심사 트랙을 따른다. gate를 내려도 이미 durable하게 준비된 known order+nonce callback은 계속 drain한다.
- `TOSS_SETTLEMENT_SYNC_ENABLED`·`TOSS_SETTLEMENT_MID`: 정산 조회 연결의 선택 설정이다. 기본 OFF이며 활성화하려면 계약 MID와 기존 토스 키 쌍의 모드·범위가 일치해야 한다. 조회 키는 그 MID의 API 개별 연동 키(`TOSS_ESCROW_SECRET_KEY`)를 우선 쓴다(계정 단위 결제 키는 다른 상점 정산까지 섞여 온다). 실거래 연결은 Production에서만 허용하고, Preview/로컬에는 실키를 복제하지 않는다. `/admin/settlements`의 저장된 완료 자료는 연결 OFF에서도 조회·내보내기 가능하다. 실제 PG 수집·계좌 대사와 활성화는 [정산 런북](./docs/runbooks/pg-settlement-reconciliation.md)을 따른다.
- `TOSS_ORDER_CANARY_USER_ID`·`TOSS_TICKET_CANARY_USER_ID`: public gate가 `false`인 동안 목적별로 인증된 단일 UUID actor만 허용하는 선택적 Production canary allowlist다. 기본값은 미설정이고 Preview/CI에는 두지 않는다.
- `KORPAY_MID`·`KORPAY_KEY`: 판매 제한 상품 전용 PG인 코페이의 운영 자격 증명이다. Vercel Production에만 sensitive 값으로 두고 Preview/CI에는 만들지 않는다. 두 변수 모두 서버 환경변수이며 `NEXT_PUBLIC_` 접두사를 쓰지 않는다. MKEY인 `KORPAY_KEY`는 브라우저로 보내지 않는다. `KORPAY_MID`는 정적 클라이언트 설정이 아니라 서버가 hash를 포함해 만든 일회성 SDK payload의 provider 필드로만 전달한다.
- `KORPAY_ORDER_CHECKOUT_ENABLED`·`KORPAY_TICKET_CHECKOUT_ENABLED`: 신규 굿즈·티켓 코페이 provider session을 목적별로 여는 정확한 `true`/`false` gate다. 기본값은 `false`이고, 기본 PG 지위가 토스로 넘어간 뒤에는 판매 제한 상품 트랙에서 재개방될 때까지 닫아 둔다. gate를 내려도 이미 durable하게 준비된 known order+nonce callback은 계속 drain한다.
- `KORPAY_ORDER_CANARY_USER_ID`·`KORPAY_TICKET_CANARY_USER_ID`: public gate가 `false`인 동안 목적별로 인증된 단일 UUID actor만 허용하는 선택적 Production canary allowlist다. 기본값은 미설정이고 Preview/CI에는 두지 않는다. 현재 provision됐다고 가정하지 않는다.
- `KCP_CERT_MODE`·`KCP_CERT_SITE_CODE`·`KCP_CERT_ENC_KEY`·`KCP_CERT_WEB_SITE_ID`: 성인 인증용 NHN KCP 휴대폰 본인확인 V2 설정이다. Production은 `production` 모드·계약 사이트코드·상점관리자에서 발급한 인증키·웹사이트코드(필수)만, Preview/로컬은 `test` 모드만 받는다 — 짝이 어긋나거나 하나라도 비면 인증 전체가 닫힌다. 공개 저장소이므로 값은 문서·이슈·PR에 남기지 않는다. 테스트 인증키는 KCP 샘플에서 읽어 저장소 밖 env에만 둔다.
- `ADULT_VERIFICATION_DIGEST_SECRET`: DI(중복가입확인정보)와 KCP 거래번호를 HMAC으로 바꾸는 32자 이상 서버 secret이다. 바꾸면 1명의 1계정 판정이 이어지지 않으므로 Production 값은 회전하지 않는다(ADR-0024).
- `ADULT_VERIFICATION_ENABLED`·`ADULT_VERIFICATION_CANARY_USER_ID`: 새 성인 인증 시작을 여는 정확한 `true` gate와 단일 UUID canary다. 기본은 닫힘이고, KCP 콜백 처리는 gate가 아니라 설정 여부를 본다. 개방 순서·선행 조건(개인정보처리방침 개정, 상점관리자 V2 전환·인증키)은 [`docs/runbooks/kcp-adult-verification.md`](./docs/runbooks/kcp-adult-verification.md)를 따른다.

#191 코드는 dark deploy 상태다. DB gate는 기본 OFF이고 Supabase Send Email Hook도 사람이 운영 증거를 확인하기 전에는 활성화하지 않는다. 기존 Supabase custom SMTP와 주문 메일 경로는 실제 Auth 흐름 canary와 direct SMTP 0 증거가 끝날 때까지 유지한다. 상세 순서는 [`docs/transactional-email.md`](./docs/transactional-email.md)에 있다.

### 굿즈 거래 확장 개발

일반 주문·선물·정기배송은 [공통 확정 견적과 원주문 복구](docs/research/smartstore-admin/goods-transaction-module-proposal.md)를 공유한다. 복수구매 할인, 수량 운임과 별도 착불 원장은 DB 계산 버전 2로 보존한다. [ADR-0021](docs/adr/0021-goods-transaction-sources.md)의 원본/당사자/결제 연결 경계를 유지하며, 각 새 DB runtime 스위치는 기본 OFF다.

정기배송은 주문서형 결제 키와 분리한 서버 전용 빌링 프로필·암호화 키를 사용한다. 설정 형식, 키 교체·복구, 90초 cron, 로컬 durable Fake와 남은 실제 계약 조건은 [정기배송·자동결제 런북](docs/runbooks/goods-subscription-billing.md)을 따른다. 합성 검증에서는 별도 로컬 DB와 HTTP loopback 앱만 사용하며 운영 자격 증명을 복제하지 않는다. 로컬 검증 성공으로 클라우드 스위치나 스케줄러를 활성화하지 않는다.

### Production 결제 활성화 경계

신규 결제의 기본 provider는 **토스페이먼츠 주문서형 v2**다([ADR-0013](./docs/adr/0013-toss-default-pg-pivot.md)). 연동 계약은 서버 prepare → 브라우저 위젯 SDK(Redirect) → `successUrl` 경로 세그먼트의 단회용 nonce → 서버 `POST /v1/payments/confirm` → 명시적 303 redirect이고, 모호 결과는 paymentKey 조회(`GET /v1/payments/{paymentKey}`, 키를 모르는 재정합만 `GET /v1/payments/orders/{orderId}`)로 정합화한다. 서버 env `TOSS_WIDGET_VARIANT_KEY`(결제 UI 바인딩, 비밀 아님·`NEXT_PUBLIC_` 아님)가 있으면 결제를 MID `iconsi0xvd`(테스트 키는 `ticonsi0xvd`)에 연결한 전용 결제 UI `ICONS`로 띄우고, 응답의 상점아이디가 키 모드의 허용 MID(`iconsi0xvd`·`iconsi8sr4`와 `TOSS_ADDITIONAL_MERCHANT_IDS`로 더한 MID, 테스트 키는 각각 `t` 접두)가 아니면 그 결제로 확정하지 않는다. env가 없으면 SDK 기본 `DEFAULT` 결제 UI를 그리고 MID를 대조하지 않으며(지금 동작), 라이브 키는 이 env 없이 빌드되지 않는다([토스 런북](./docs/runbooks/toss-production-rollout.md)). **판매 제한 상품**(성인(19금))이 하나라도 담긴 주문만 서버가 주문 단위로 코페이를 파생한다 — 관리자가 PG를 고르는 설정이 아니다. 코페이 연동 계약은 코페이 인증결제 가이드 v1.2.2와 `@korpay/sdk` 1.1.8에 맞춘 서버 prepare → 브라우저 SDK → `application/x-www-form-urlencoded` callback → 서버 confirm이며, 자동 status/reconcile/cancel API가 없어 모호 결과를 추측하지 않고 `needs_review`로 격리한다(취소는 #208 수동 운영). 두 provider의 callback origin은 모두 `SITE_URL=https://iconsip.com`에서 만든다.

Provider credential readiness와 목적별(`order`·`ticket`) rollout gate를 분리한다. 판매 gate를 내리면 해당 목적의 새 reserve·prepare·provider session 생성만 차단하고, 이미 DB에 durable한 attempt의 known opaque order+nonce callback은 계속 claim·확정한다. 알 수 없는 order·nonce는 provider 호출 전에 거부한다.

현재 Production의 토스 gate 둘과 canary 둘은 모두 닫혀 있다 — 테스트 키 배포·전자결제 심사·라이브 키 전환 순서와 잔여 위험은 [`docs/runbooks/toss-production-rollout.md`](./docs/runbooks/toss-production-rollout.md)를 따른다. 2026-08-18 사용자 지시로 열어 둔 코페이 굿즈 public gate는 폐쇄 실행 대기이며, 그 상태와 drain·rollback은 [`docs/runbooks/korpay-production-rollout.md`](./docs/runbooks/korpay-production-rollout.md)를 따른다. 어느 쪽도 2026-08-21 개정 법정 문서 활성화나 #208 수동 취소 운영을 해소하지 않는다.

URL과 public key 둘 중 하나라도 없으면 인증 미들웨어는 세션 갱신을 건너뛰고, 공개 카탈로그는 로컬 개발용 mock 데이터로 fallback한다. `AUTH_SIGNUP_RESEND_SECRET`이 없으면 회원가입 재전송 제한과 서명된 `next` 보존을 신뢰할 수 없으며, 비밀번호 재설정 요청은 fail closed한다. Vercel preview와 production 배포는 Supabase 공개 환경변수 또는 이 secret이 없으면 workflow preflight에서 실패한다.

## Supabase Auth URL 설정

Auth URL·email link TTL·recovery template·비밀번호 변경 가드와 변경 알림 설정은 손으로 관리하지 않는다. `scripts/sync-supabase-auth.mjs`, workflow, `supabase/templates/recovery.html`·`password_changed_notification.html`이 진실원이다. 비밀번호 변경 가드(현재 비밀번호·24시간 재인증)는 production·preview·staging 모두, 변경 알림은 custom SMTP가 있는 production에만 켠다 — 실측과 남은 위험은 [비밀번호 변경 가드 runbook](docs/runbooks/supabase-auth-password-update-guards.md)을 따른다. workflow는 URL과 TTL을 production·preview 프로젝트에 각각 적용·검증하고, recovery template는 각 대상 앱 handler 배포가 성공한 뒤 production, shared preview main, isolated preview branch에 활성화·readback한다. 관리 대상 값을 대시보드에서 직접 바꾸면 해당 동기화 단계가 있는 다음 배포에서 되돌아간다.

**Production** (`deploy-supabase`, `main` push):

- Site URL: `https://xsquare.kr`
- Redirect URLs: `https://xsquare.kr`, `https://www.xsquare.kr`, 옛 도메인 `https://iconsip.com`·`https://www.iconsip.com`(되돌리기용), `https://icons-ip.vercel.app`, `http://localhost:3000`, `http://127.0.0.1:3000` 각 origin의 `/auth/callback`과 `/auth/recovery/callback`
- 제거 대상: `https://icons-ip-*.vercel.app/auth/callback`. preview가 전용 프로젝트를 보게 된 뒤로는 운영 allow-list에 있을 이유가 없고, 애초에 실제 preview 호스트와 맞지도 않았다(아래).

**Preview** (`sync-supabase-preview-main` 또는 `deploy-supabase-preview`):

- Site URL: `https://icons-ip.vercel.app`
- Redirect URLs: `https://icons-ip.vercel.app`, `https://icons-hongshil-vn.vercel.app`, `https://icons-*-sangwopark19icons-1055s-projects.vercel.app`, `https://icons-git-*-sangwopark19icons-1055s-projects.vercel.app` 각 origin과 local 두 origin의 `/auth/callback`·`/auth/recovery/callback`
- preview 배포 호스트는 프로젝트 이름(`icons-ip`)이 아니라 **배포 접두 `icons-`**를 쓴다 — `icons-nb9vdpqs8-sangwopark19icons-1055s-projects.vercel.app` 형태다. 그래서 `icons-ip-*` 패턴은 어떤 preview URL과도 매칭되지 않았다. 팀 접미까지 붙여 좁힌다: `icons-*.vercel.app`은 남의 프로젝트까지 허용한다.
- preview에는 custom SMTP가 없어 SMTP 강제와 confirmation/rate-limit 강제를 켜지 않는다. email link/OTP TTL 3,600초와 callback allow-list를 동기화한다. Recovery template는 isolated Vercel preview 배포 뒤 해당 branch에 적용하고, shared main에는 production 앱·Supabase 배포가 모두 성공한 main sync에서 적용한다. 이메일 확인이 필요한 가입 플로우는 preview에서 끝까지 갈 수 없다.

가입 확인·OAuth는 query 없는 `/auth/callback`을 사용한다. 비밀번호 재설정 메일은 Supabase의 `TokenHash`를 전용 `/auth/recovery/callback` query로 전달하고 서버에서 `verifyOtp(type=recovery)`한다. callback query에는 `next`나 계정 식별자를 넣지 않는다. 가입·OAuth의 안전한 `next`·목적·발급 시각은 `icons_auth_next`에 10분, recovery의 값은 경로가 분리된 `icons_auth_recovery_next`에 최대 3,600초 동안 서명된 httpOnly 쿠키로 보존한다. 신규 recovery 요청은 shared callback cookie를 만들지 않는다.

공용 `/auth/callback`은 가입 확인과 OAuth code exchange만 성공시킨다. exchange 결과가 recovery이면 signed marker 유무와 관계없이 생성된 local session과 응답 cookie를 폐기하고 reset 오류로 닫는다.

Server Action이 만드는 callback origin은 production·www·기본 Vercel·local 고정 origin과 플랫폼이 제공한 현재 `VERCEL_URL`만 허용한다. 인식하지 못한 `Origin`·`X-Forwarded-Host`·`Host`는 신뢰하지 않고 정규 주소 `https://xsquare.kr`(`lib/site-domains.mjs`)로 닫는다.

비밀번호 재설정 요청은 계정 존재 여부와 무관하게 같은 응답을 반환한다. 같은 브라우저의 정규화 이메일별 요청은 raw email 대신 HMAC digest를 담은 `icons_auth_password_reset` 쿠키로 총 3회/10분 제한하고, 활성 이메일 bucket은 12개로 제한해 브라우저 cookie 크기를 넘지 않게 한다. Supabase provider rate limit은 실제 상한으로 둔다. 전용 callback의 서명 state는 요청 브라우저에만 있어 돌아갈 곳(`next`)만 정한다. 그 state가 없는 브라우저(메일 앱 안 브라우저 등)에서 연 링크는 토큰을 바로 쓰지 않고 `/auth/recovery/confirm` 확인 화면을 거쳐, 고객이 [비밀번호 재설정 계속하기]를 누른 같은 출처 POST에서만 `verifyOtp`한다(메일 보안 검사기의 미리 열기가 한 번뿐인 토큰을 쓰지 않게).

전용 Recovery callback은 `token_hash`와 `type=recovery`만 허용한다. token-hash `verifyOtp(type=recovery)`, 유효한 전용 서명 state, `getUser()` 재검증을 모두 통과한 뒤에만 온보딩 여부와 무관하게 `/update-password`로 보낸다. `code`만 있는 PKCE 링크는 session exchange 없이 제한된 reset 오류로 닫는다. 검증 과정의 성공 조건이 어긋나면 그 과정에서 만들어진 local session만 폐기한다. signed recovery state는 최신 유효 링크를 다시 쓸 수 있도록 성공하거나 자체 3,600초 TTL이 끝날 때까지 보존한다. 브라우저가 redirect 응답의 session cookie를 첫 SSR 요청보다 늦게 반영하면 callback이 붙인 1회성 `session_ready` 표식으로 전체 탐색을 한 번 다시 수행하며, 세션 확인 전에는 비밀번호 폼을 노출하지 않는다. 성공한 callback만 그 세션의 사용자·session id에 묶인 15분짜리 `icons_auth_recovery_proof`(서명 httpOnly, path `/update-password`)를 남기며, `/update-password` 화면과 저장 action은 이 증명이 없거나 현재 세션과 다르면 폼 대신 계정 이메일로 재설정 메일을 다시 보내는 안내를 보이고 저장을 거절한다. 일반 로그인 세션으로 주소를 직접 열어도 비밀번호를 바꿀 수 없다. 이메일 로그인 수단(`email` identity)이 없는 소셜 전용 계정은 재설정 링크로 들어와도 비밀번호를 만들지 않고 SNS 로그인 안내를 보인다. 새 비밀번호 저장 뒤 증명을 지우고 global sign-out을 완료하면 `/login?password_reset=success`로 이동한다. 일반 가입 callback은 기존 온보딩 게이트를 유지하고, 회원가입 확인 메일 재전송은 서명된 httpOnly 쿠키로 3회/10분 window를 추적한 뒤 Supabase `auth.resend({ type: 'signup' })`를 사용한다. workflow는 Site URL, 두 callback의 Redirect URLs, email link/OTP TTL 3,600초와 기존 mailer 설정을 먼저 동기화한다. 각 대상 앱 handler가 배포된 뒤에만 recovery template 원문을 PATCH하고 read-back한다.

### 소셜 OAuth 공급자 운영

세 공급자가 공유하는 외부 callback은 `https://sbutbsghcxmxmxgrshwq.supabase.co/auth/v1/callback`이다. 앱이 Supabase에서 돌아온 뒤 사용하는 callback은 위 Redirect URLs의 `/auth/callback`이며, 소셜 로그인 `next`도 `icons_auth_next`에 `purpose: oauth`로 10분 동안 서명해 보존한다.

- Google: Google Cloud project `icons-503202`, Auth Platform 앱 `ICONS`, Web client `ICONS Web`을 사용한다. JavaScript origin은 `https://iconsip.com`, `https://www.iconsip.com`이고 redirect URI는 Supabase callback 한 개다. 게시 상태는 production이며 scope는 `openid`, email, profile만 사용한다.
- Kakao: Kakao Developers 비즈 앱 `ICONS`(앱 ID `1520482`)의 `ICONS Web` REST API 키를 사용한다. Kakao Login과 로그인용 client secret은 ON이고 redirect URI는 Supabase callback이다. `account_email`은 `필수 동의 [수집]`이며 목적은 회원 가입·로그인과 계정 식별이다. Supabase의 `Allow users without an email`은 OFF로 유지한다.
- Apple: primary App ID `com.iconsip.app`, Services ID `com.iconsip.web`을 사용한다. Services ID의 domain은 `sbutbsghcxmxmxgrshwq.supabase.co`, return URL은 Supabase callback이다. Supabase Client IDs에서는 웹용 Services ID를 첫 항목으로 둔다.

OAuth client secret, Apple Team ID·Key ID와 `.p8` 원문은 저장소, 문서, 채팅, 명령 인자에 남기지 않는다. Apple `.p8`은 재다운로드할 수 없으므로 접근 제한된 비밀 저장소에 백업하고, 노출 또는 분실 시 새 키를 발급한 뒤 기존 키를 폐기한다.

현재 Apple OAuth client secret의 만료일은 **2027-01-18**이다. 늦어도 2027-01-04까지 동일한 Services ID로 새 ES256 client secret을 생성해 Supabase Dashboard → Authentication → Sign In / Providers → Apple의 Secret Key를 교체하고, provider가 Enabled인지 확인한 뒤 controlled web login을 검증한다. 새 secret은 최대 6개월만 유효하며 교체가 끝나기 전 기존 키를 폐기하지 않는다.

Production에서 이메일/PW 가입을 운영하려면 Supabase Auth custom SMTP를 활성화하고 Authentication → Rate Limits에서 이메일 전송 한도를 운영 트래픽에 맞춰 조정한다. Supabase 기본 메일 provider는 production 용도가 아니며, 기본 전송량 제한이 강하다. `main` 배포 workflow는 custom SMTP가 비활성화되어 있거나 `smtp_host`, `smtp_port`, `smtp_user`, `smtp_admin_email`이 비어 있으면 production 배포를 실패시킨다. SMTP 비밀번호는 workflow에서 읽거나 출력하지 않고 repo에 커밋하지 않는다.

현재 production 메일 발송은 Supabase Auth → custom SMTP → Resend 경로를 사용한다. `xsquare.kr`(옛 `iconsip.com`도 유지)은 Resend에서 verified domain으로 관리하고, SMTP sender와 앱 메일 `EMAIL_FROM`은 `no-reply@xsquare.kr`을 기준으로 한다(2026-11-25 전환, Resend 키는 발신 도메인에 묶여 있어 발신 주소를 바꿀 때 키도 함께 바꾼다). 도메인 DNS는 Cloudflare에서 관리하며, Vercel 앱 레코드와 Resend DKIM/SPF/DMARC/MX 레코드를 함께 둔다. Resend 계정에 다른 프로젝트 도메인이 함께 있어도 앱별 domain-scoped API key를 분리해서 사용한다.

## Production 도메인과 DNS

- Primary: `https://xsquare.kr`
- WWW: `https://www.xsquare.kr` → `xsquare.kr` 308
- 옛 도메인: `https://iconsip.com`·`https://www.iconsip.com` → `xsquare.kr` 308(경로 유지, 최소 1년 유지)
- Vercel fallback: `https://icons-ip.vercel.app`

두 도메인의 DNS는 Cloudflare에서 관리한다(`xsquare.kr` 등록은 후이즈 — `.kr`은 Cloudflare·Vercel 등록 이전 불가). Cloudflare에는 Vercel 연결용 apex/`www` 레코드와 Resend 발송 인증용 DKIM/SPF/DMARC/MX 레코드가 필요하다. Vercel custom domain과 Supabase Auth Site URL은 `xsquare.kr`을 기준으로 맞춘다. 전환 절차·되돌리기는 [domain-migration-xsquare.md](docs/runbooks/domain-migration-xsquare.md).

## 주요 스크립트

```bash
npm run dev    # 개발 서버
npm run dev:local # 로컬 Supabase와 고정 테스트 계정을 연결한 개발 서버
npm run build:local # 로컬 Supabase 값을 주입한 production build
npm run start:local -- -H 127.0.0.1 -p 3000 # 위 build를 로컬 Supabase에 연결해 실행
npm run test   # Vitest 단위 테스트
npm run test:admin-visual-qa-harness # 시각 검사기의 실패 탐지·격리·증거 검증
npm run admin:visual-fixture # 실제 어드민 컴포넌트 + 합성 데이터 검수 서버 (4319)
npm run test:admin-visual-fixture # 위 서버의 검색·옵션·셸 상호작용 검사
npm run test:admin-visual-qa -- --help # 실제 서버/캡처 DOM의 반복 시각 검사
npm run test:hyosan-g1-browser # 로컬 Supabase 값으로 자체 prod build 후 효산의 기억 인증·게임플레이 스모크
npm run test:goods-payment-local-integration # full local Supabase Auth/API + Fake 결제 통합
npm run lint   # ESLint
npm run typecheck # Next route type 생성 + test 전용 TypeScript 검사
npm run build  # production build
npm run start  # build 결과 실행
npm run hong-sil:download # 홍실퀘스트 신규·누락 이미지 다운로드
```

효산의 기억 브라우저 스모크는 `npx supabase start`로 로컬 Auth·Data API를 실행한 뒤 사용한다. 스크립트가 로컬 호스트를 확인하고 같은 공개 Supabase 값으로 production build를 새로 만든 다음 임시 인증 사용자를 생성한다. short-landscape 로그인 게이트·로컬 Supabase 브라우저 연결·게임 부트·종료 후 루프 정지·재진입·reduced-motion을 검증한 뒤 사용자를 삭제한다. 굿즈 결제 local integration도 전체 로컬 Supabase 스택이 실행 중일 때만 실행한다. DB만 띄우는 CI smoke는 동일한 public seam의 Vitest와 SQL·경합 테스트를 각각 실행하고, 이 full-stack 명령은 로컬 E2E 증거로 분리한다.

어드민의 화면별·폭별 시각 검수와 인증된 읽기 전용 실행은 [어드민 시각 QA runbook](docs/runbooks/admin-visual-qa.md)을 따른다. PNG와 운영 데이터가 담긴 검수 결과는 저장소 밖에 보관한다.

운영자 권한 SQL 검증은 [`operator_capability_coverage.sql`](supabase/tests/operator_capability_coverage.sql)과 [`operator_capability_guards.sql`](supabase/tests/operator_capability_guards.sql)을 기준으로 한다. 신규 `profiles.role=staff/admin`만으로는 운영자 권한이 생기지 않는다. 새 권한 테스트는 `private.operator_memberships`에 명시적인 역할 fixture를 만들고 rollback하며, 기존 3단계 역할을 전제로 한 회귀 묶음은 [`with-legacy-operator-fixtures.mjs`](scripts/with-legacy-operator-fixtures.mjs)가 확인한 GitHub Actions DB 또는 `icons-ip-smartstore-fresh-YYYYMMDD` 격리 DB에서만 실행한다. `OPERATOR_LEGACY_FIXTURE_TEST_SCOPE=1`과 정확한 project/container를 지정해야 하며, wrapper는 성공·실패 후 임시 trigger와 lease를 제거한다. 브라우저 QA·운영 DB에는 이 helper를 설치하지 않는다. CI는 helper 설치 전후에 권한 검증을 다시 실행하고, 초대 동시성 검증은 원본을 복제한 일회용 DB에서 실행한 뒤 복제본을 삭제한다.

권한에 영향을 주는 RPC를 추가·변경할 때는 최종 함수 정의와 ACL을 설정한 뒤 `private.register_operator_rpc_contract`를 호출한다. 권한 helper와 RLS 변경은 각각 `private.register_operator_internal_contract`, `private.register_operator_policy_contract`로 검증 계약을 갱신한다. CI는 미등록 경로, 함수 본문·실행 속성·ACL 또는 정책의 예상하지 않은 변경을 거절한다.

### 홍실퀘스트 이미지 다운로더

저작권자에게 허가받은 운영 자료를 갱신할 때 다음 명령을 실행한다. 로컬에 설치된 Google Chrome으로 회차 목록과 이미지 API를 확인하고, 기본적으로 `outputs/hong-sil-quest-webtoon-source/`에 회차별 폴더를 만든다.

```bash
npm run hong-sil:download
```

재실행하면 검증을 통과한 기존 회차와 이미지는 건너뛰고 새 회차, 누락 파일, 손상 파일만 다시 받는다. 이미지 서버가 응답하지 않으면 페이지가 제공한 대체 CDN URL을 순서대로 시도한다. 완료 후 다음 파일로 결과를 확인할 수 있다.

- `source-manifest.json`: 회차, 원문 URL, 페이지별 이미지 출처
- `download-report.json`: 신규·기존·실패 이미지 수와 실패 원인
- `asset-index.json`: 이미지 크기, 포맷, 파일 크기, SHA-256 검증값

다른 목록 URL이나 저장 위치, 동시 요청 수를 지정하려면 `--` 뒤에 옵션을 전달한다.

```bash
npm run hong-sil:download -- \
  --url https://sbxh9.com/webtoon/17586 \
  --output outputs/hong-sil-quest-webtoon-source \
  --concurrency 10
```

`--concurrency`는 1~50을 허용한다. 일부 파일이 끝까지 실패하면 성공한 파일과 보고서는 그대로 보존하고 종료 코드 `1`을 반환하므로, `download-report.json`을 확인한 뒤 같은 명령을 다시 실행하면 된다.

## CI/CD

어드민 화면·섹션·내비게이션의 TS/TSX 경로를 바꾸는 PR은 `lib/admin/guide/changes.ts`에 운영자가 할 수 있게 된 행동을 함께 기록합니다. `scripts/check-admin-guide-changelog.mjs`가 PR 전체 diff를 검사하며, 가이드·문서·테스트만 바뀌면 통과합니다. 화면과 가이드가 함께 사용하는 CSS만으로는 변경 의미를 판정하지 않습니다. 순수 버그 수정으로 안내가 불필요한 경우 PR 본문의 별도 줄에 `guide-changelog: skip — <구체적인 사유>`를 적습니다. 사유 없는 생략 표기는 실패합니다. PR 제목·본문 변경도 검증을 다시 실행하지만 Preview를 재배포하지 않으며, main push에는 이 가드를 적용하지 않습니다.

GitHub Actions의 `CI/CD Pipeline`은 PR 검증(lint/typecheck/test/build/Supabase local lint), Vercel preview 배포, production 배포를 처리하고 `Supabase Preview Cleanup`은 PR close 시 최종 base와 무관하게 deterministic isolated branch만 정리한다. 운영팀용 `deploy-staging`은 성공한 main shared-preview 동기화 뒤 영구 `staging` branch에 앱을 배포한다. 고정 alias·test 키·생성 계정·연습 데이터 보존 절차와 실제 활성화 상태는 [스테이징 런북](docs/runbooks/staging.md)을 따른다.

CI의 HTTP DB 검증용 PostgREST v14.14는 ECR의 비인증 다운로드 한도 영향을 피하도록 Supabase 공식 GHCR 이미지에서 받는다. 동일 이미지를 기존 HTTP fixture가 확인하는 ECR 이름으로 로컬 태그하며, 검증 항목과 운영 DB·앱 버전은 바꾸지 않는다. DB 샤드는 run마다 각자 로컬 DB 이미지를 받으므로 `SUPABASE_INTERNAL_IMAGE_REGISTRY=ghcr.io`로 Supabase CLI가 같은 GHCR 미러만 쓰게 한다.

CLI는 `supabase/setup-cli` 대신 로컬 action `.github/actions/setup-supabase-cli`가 GitHub release tarball을 직접 받아 설치한다. 요청마다 60초 상한과 20초 정체 감지를 두고 180초 안에서 다시 받으며, 받은 tarball은 workflow env `SUPABASE_CLI_SHA256`과 대조한다. `setup-cli` v2가 쓰는 Bun 1.3.10에서는 응답 본문이 멈추면 다운로드가 끝없이 기다려 main 배포가 6시간 멈췄다(run 41991138701). CLI 버전을 올릴 때는 두 workflow의 `SUPABASE_CLI_VERSION`과 release `checksums.txt`의 `supabase_<version>_linux_amd64.tar.gz` 값을 함께 바꾼다.

두 workflow는 Supabase CLI `2.109.1`을 사용한다. 이전 `2.101.0`의 로컬 DB 이미지
`17.6.1.106`에는 함수 실행 권한 거절 시 DB 연결이 비정상 종료되는
[upstream 결함](https://github.com/supabase/postgres/issues/2112)이 있었다. 권한 테스트나
GRANT를 완화하지 않고 수정된 이미지가 포함된 CLI로 검증한다. 이 버전 변경이 hosted DB
엔진을 교체하거나 production 데이터를 초기화하는 것은 아니다.

로컬·CI의 `api.auto_expose_new_tables=true`는 기존 hosted 프로젝트에서 확인한 초기
기본 권한을 재현한다. 이후 migration의 명시적 REVOKE/GRANT는 그대로 적용한다. 이 옵션은
폐기 예정이므로 이를 제거하는 CLI로 갱신하기 전에 신규 DB에서도 같은 권한이 만들어지도록
기존 migration의 누락된 명시적 GRANT를 별도 보완해야 한다. hosted `config.toml` 전체를
push하는 설정은 아니다.

`validate`는 검사 결과를 모으는 집계 job이다. `validate-plan`이 main 재사용 증거와 수동 재배포 출처를 먼저 확인한 뒤 `validate-app`(lint·typecheck·test·build)과 DB 샤드 `validate-db` 5개가 병렬로 돈다. 각 DB 샤드는 새 러너에서 로컬 Supabase를 띄우고 migration만 적용한 빈 DB에서 시작하므로 샤드 사이에 상태를 공유하지 않는다. 샤드별 실행 목록과 순서는 `scripts/database-test-shards.mjs` 매니페스트가 소유한다. 새 DB 테스트는 이 매니페스트의 한 샤드에 등록하고, 샤드 균형은 각 샤드 step summary의 검사별 소요 시간 표를 보고 맞춘다. `validate`는 두 검사 job이 모두 성공했거나 main 재사용으로 건너뛰었을 때만 성공하고, production deploy job은 이 집계 결과만 본다. PR preview 배포는 이 결과를 기다리지 않고 검사 job과 병렬로 시작하므로, 검사가 실패한 PR에도 preview가 생길 수 있다(PR check는 실패로 남는다).

- `pull_request`: open·commit 갱신·reopen, base branch retarget, 제목·본문 변경에서 `validate`를 실행하고, 같은 repo 브랜치의 코드·base 변경 PR이면 `validate`와 병렬로 preview DB mode를 고른다. 제목·본문만 편집한 `edited` 이벤트는 다시 배포하거나 실행 중인 Preview run을 취소하지 않는다. `main` 대상은 merge-base 기준 전체 diff를 rename 비탐지로 읽고, Supabase 배포 변경이 없을 때만 base SHA의 main→shared sync 성공 증거(`deploy-supabase`·`sync-supabase-preview-main` job 성공이며, 뒤따르는 `deploy-staging`까지 run 전체가 끝나기를 기다리지 않는다)를 확인한 뒤 shared main을 변경 없이 사용한다. shared Vercel 배포 직전에도 원격 `main`이 검증한 base SHA와 같은지 다시 확인하며, 달라졌으면 새 base run을 기다리도록 실패한다. 통합 브랜치 대상 PR은 선행 stage의 누적 DB 상태를 놓치지 않도록 앱 전용 diff여도 항상 isolated다. isolated head는 현재 `main`을 포함해야 한다. 무데이터 `pr-<number>` branch를 재생성하면 Supabase 플랫폼이 parent(shared main)의 migration 이력을 그 branch에 스스로 적용하므로, workflow는 그 배포 run이 끝날 때까지 기다린다. 그 뒤 `main` ancestry를 다시 확인해 동시 main sync 경쟁을 차단하고, 기록된 이력 다음의 migration·custom roles·seed·repo Edge Functions 적용과 baseline 검증을 마친 뒤 Vercel preview와 recovery template를 순서대로 배포한다. Hosted `config.toml` 전체 push는 이 경로가 소유하지 않는다. fork PR은 secret 경계 때문에 preview 배포 없이 검증만 실행한다.
- `pull_request: closed`: 최종 base와 무관하게 Preview pipeline과 같은 per-PR concurrency key에서 대기한 뒤 non-default `pr-<number>` branch가 있으면 삭제한다.
- `merge_group`: `validate` job만 실행한다.
- PR·`merge_group`의 `validate`가 모든 검사를 통과하면 검증한 merge commit의 tree를 `validated-tree-<tree>` 아티팩트(14일 보관)로 남긴다.
- `push` to `main`: `validate-plan`이 먼저 같은 tree의 아티팩트를 찾는다. 같은 repo의 PR·`merge_group` run이 남긴 것이고 그 run의 최신 `validate`가 성공했다면, `validate-app`·`validate-db`를 건너뛰고 `validate`가 그 run을 증거로 성공한다. tree에는 workflow와 lockfile도 들어 있어 같은 정의의 검사를 같은 입력으로 통과했다는 뜻이다. 증거가 없거나 조회가 실패하면 전체 검사를 실행한다. `validate` 통과 후 production migration·roles·Edge Functions, Vercel 앱·recovery template를 순서대로 배포한다. 두 경로가 모두 성공한 동일 main의 migration·roles·seed·Auth template·Edge Functions를 `sync-supabase-preview-main`이 shared preview main에도 적용한다. sync 직전에 run SHA가 현재 원격 `main`과 정확히 같은지 확인하므로 과거 run 재실행은 shared preview를 되돌리지 못한다.
- `workflow_dispatch`: 기본은 `validate`만 실행한다. `production_redeploy=true`와 현재 main의
  exact SHA에서 `deploy-supabase`·`deploy-vercel`이 모두 성공한 push run ID를 함께 전달한 경우에만
  Supabase/Auth mutation 없이 Vercel Production을 설정 변경분으로 다시 배포한다.

Vercel Git 연결은 프로젝트 메타데이터용으로 유지하지만, `vercel.json`의 `git.deploymentEnabled: false`로 Vercel Git 자동 배포는 생성하지 않는다. Preview와 production 배포 경로는 GitHub Actions의 Vercel CLI deploy만 사용한다.

`deploy-supabase`는 Supabase Auth Site URL, shared/recovery Redirect URLs, email link/OTP TTL 3,600초, confirmation/rate-limit, 비밀번호 변경 가드와 변경 알림 설정을 먼저 확인·동기화하고, custom SMTP 필수 설정이 누락되면 migration을 원격에 push하기 전에 실패한다. Auth 설정 검증이 끝나면 linked Supabase project에 immutable migration만 push하고, 데이터와 무관한 read-only catalog readback(`supabase/tests/catalog_production_readback.sql`)으로 공개 카탈로그 읽기를 즉시 확인한다. Production 카탈로그는 운영자가 관리하므로 seed 시연 카탈로그를 고정하는 `catalog_baseline.sql`은 seed가 있는 preview·로컬 smoke에서만 돈다. 이 단계가 Vercel 배포보다 먼저 실행되므로, 이후 `deploy-vercel` secret preflight나 Vercel 배포가 실패해도 migration과 template를 제외한 Auth 설정은 이미 적용됐을 수 있다. 새 token-hash handler가 Production에 성공적으로 배포된 뒤에만 `deploy-vercel`의 마지막 단계가 version-controlled recovery template를 활성화하고 read-back한다.

배포 workflow에는 다음 GitHub Secrets가 필요하다.

```bash
SUPABASE_ACCESS_TOKEN
SUPABASE_PROJECT_ID
SUPABASE_DB_PASSWORD
SUPABASE_PREVIEW_PROJECT_ID
SUPABASE_PREVIEW_DB_PASSWORD
VERCEL_TOKEN
VERCEL_ORG_ID
VERCEL_PROJECT_ID
CRON_SECRET
```

- PR에서는 `npm run lint`, `npm run typecheck`, `npm run test`, `npm run build`, local Supabase migration reset/lint를 실행하고, 같은 시각부터 Supabase·Vercel preview를 배포한다.
- production의 DB→앱 배포는 `main` push에서만 실행한다. 설정만 바뀐 앱 재배포는 동일 SHA의
  성공한 Production source run을 기계적으로 확인한 위 `workflow_dispatch` 경로만 사용한다.
- GitHub Actions의 앱 빌드는 Node 26을 사용한다. Vercel project/runtime Node.js Version은 Vercel production Functions 공식 지원 범위인 24.x로 유지한다.
- deployment secret 검사는 각 deploy job 안에서 수행한다. 누락 시 job이 즉시 실패하며, 필요한 GitHub Secret을 설정한 뒤 rerun해야 한다.
- 모든 job에는 `timeout-minutes`가 있다(5~40분). 상한을 넘긴 job은 `cancelled`로, 재시도로도 받지 못한 Supabase CLI 설치 step은 늦어도 5분 상한에서 `failure`로 끝나고 뒤따르는 배포 job은 건너뛴다. 이렇게 끝난 run이 아직 최신 main run이면 `gh run rerun <run-id> --failed`로 실패·취소된 job과 그 뒤 job만 다시 실행한다. 더 새 main run이 있으면 옛 run을 재실행하지 않는다 — `deploy-vercel`은 현재 main 여부를 확인하지 않아 옛 앱을 운영에 되돌린다.
- `.vercel/` 연결 파일은 commit하지 않고, workflow가 `VERCEL_ORG_ID`와 `VERCEL_PROJECT_ID`로 Vercel 원격 build/deploy를 요청한다.
- `.vercelignore`가 로컬 제작 산출물 `outputs/`를 명시적으로 제외한다. Preview job은 Vercel dry-run manifest에서 `outputs/`, 900MB 이상, 15,000개 이상 source를 실제 업로드 전에 거부한다. 원본·실험·반복 렌더는 deploy context에 넣지 않고 최종 runtime asset만 repo의 공개 asset 경로로 배포한다.
- Vercel이 원격에서 의존성 설치·build를 하고 업로드에서 `node_modules`를 빼므로 `deploy-vercel`·`deploy-vercel-preview`·`deploy-staging`은 `npm ci`를 하지 않는다. 이 job들이 실행하는 node 스크립트는 Node 내장 모듈만 import해야 한다(`scripts/pipeline-deploy-speed.test.mjs`가 확인).
- Vercel 환경변수는 sensitive 상태로 각 환경에 둔다. production deploy job은 기존 관리자 아트워크용 GitHub `CRON_SECRET`만 Vercel production에 동기화한다. Toss 키 페어·Korpay credential·optional canary actor는 Vercel Production에만 별도 등록하고 GitHub, Preview, CI에는 복제하지 않는다. public 목적별 gate의 기본값은 `false`이며 현재 Production에서 `true`인 것은 폐쇄 대기 중인 코페이 굿즈 gate 하나뿐이고 토스 gate 둘은 심사 트랙 전까지 `false`다. 결제 재조정 secret은 workflow가 provision/mutate하지 않으며, 값이 이미 있으면 원격 `prebuild` guard가 형식만 검증한다. Preview에는 구 v1 Toss 환경변수 잔여가 있지만 실 게이트웨이는 `VERCEL_ENV=production`에서만 생성되고 형식이 어긋난 키는 런타임이 거절한다. development 환경변수는 별도 요청 전까지 추가하지 않는다.

## 프리뷰 환경

Production `icons-ip`와 Preview `icons-ip-preview`는 계속 분리한다. **Preview를 production 프로젝트로 돌리는 구조가 아니다.** `icons-ip-preview`의 default `main`은 repo `main`만 따라가고, PR은 다음 두 모드 중 하나를 쓴다. 결정 배경과 trade-off는 [ADR-0006](docs/adr/0006-preview-supabase-project.md)에 있다.

- `shared`: `main` 대상이며 앱·UI·문서·테스트만 바뀐 PR. base SHA의 push/main run에서 production migration과 `sync-supabase-preview-main`이 성공했을 때만 `icons-ip-preview/main`을 읽으며, PR workflow가 migration·seed·Auth 설정을 쓰지 않는다.
- `isolated`: `main` 대상에서 `supabase/migrations/**`, custom roles, seed, repo Edge Function, Auth/template sync, preview lifecycle처럼 이 workflow가 소유하는 Supabase 배포 상태를 바꾸는 PR과, base가 `main`이 아닌 모든 통합 브랜치 PR. PR head가 현재 `main`을 포함하는지 먼저 확인하고 무데이터 `pr-<number>` Supabase Preview Branch를 재생성해 migration·seed를 적용한다. Hosted `supabase/config.toml` 전체 push는 이 분류와 배포 계약에서 제외한다.

git 연결 없이 만든 branch는 parent의 migration 이력을 플랫폼이 항목마다 다시 적용한다. 이 배포 run이 도는 중에 `supabase db push`를 실행하면 같은 migration을 두 쪽이 동시에 적용해 한쪽이 실패한다(2026-10-28 PR #596). 그래서 `scripts/wait-supabase-branch-deployment.mjs`가 Management API의 action run 단계 상태를 보고 run이 끝날 때까지 기다린다. branch의 `status` 필드는 deprecated라 로그에만 남긴다. 플랫폼 migrate가 실패해도 branch를 다시 만들지 않는다. migration마다 이력 행과 한 트랜잭션으로 커밋되므로 `db push`가 기록된 이력 다음부터 나머지를 적용한다. 이 push는 production처럼 `--include-all` 없이 실행되므로, main 최신 migration보다 이른 timestamp의 PR migration은 preview에서도 거부된다. job summary에는 플랫폼 run 결과와 push가 적용한 migration 목록이 남는다.

Vercel CLI는 배포 직전에 선택된 `main` 또는 `pr-<number>`의 URL·publishable key·secret key(`sb_secret_…`)를 다시 읽어 build/runtime에 주입한다. `supabase branches get`은 secret key를 마스킹하고 legacy JWT를 함께 주므로, 키는 그 branch ref의 `supabase projects api-keys --reveal`에서 `default` 새 키만 고른다. PR close 때 isolated branch를 삭제한다. 따라서 #321 같은 미머지 migration이 shared main이나 다른 PR branch에 누적되지 않는다.

프리뷰 Supabase secret이 없으면 `deploy-vercel-preview`는 **건너뛴다**. 프리뷰가 운영 DB에 붙는 상태로 배포하지 않기 위한 기본값이며, 이유는 workflow warning과 job summary에 남는다.

### 최초 구성

프리뷰 parent 프로젝트는 Supabase Pro 조직 `icons` 안의 `icons-ip-preview`(ref `glwypjldklwpgdtymktm`, region `ap-northeast-2`)다. Production `icons-ip`는 이 parent나 PR branch의 대상이 아니다. PR별 DB는 새 Supabase 프로젝트를 수동으로 추가하는 것이 아니라 이 parent 아래 Preview Branch 기능으로 생성한다.

DB 비밀번호와 secret key(`sb_secret_…`)를 다루는 단계는 사람만 할 수 있다. 위저드가 대시보드를 열어주고, 붙여넣은 값을 GitHub Secrets·Vercel에 넣고, 마지막에 확인까지 한다.

```bash
./scripts/setup-preview-supabase.sh
```

다섯 단계다.

1. Shared preview main 동기화용 DB 비밀번호 → `SUPABASE_PREVIEW_DB_PASSWORD` secret. PR별 branch는 이 비밀번호를 공유하지 않고 Branch API가 발급한 연결 정보를 쓴다.
2. Parent preview의 publishable key와 secret key를 Vercel Preview의 안전한 baseline으로 둔다. Workflow 배포에서는 선택 branch 값이 이를 동적으로 덮어쓴다.
3. Production `SUPABASE_SERVICE_ROLE_KEY`에서 **Preview 스코프를 제외**하고 Production만 남긴다. CLI로 레코드를 지우면 production 값까지 사라질 수 있으므로 scope 변경은 Vercel 대시보드에서 한다.
4. Vercel **Preview 스코프** baseline의 `NEXT_PUBLIC_SUPABASE_URL`·`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`·`SUPABASE_SERVICE_ROLE_KEY`를 parent preview 값으로 맞추고 `ICONS_CATALOG_SOURCE=supabase`를 둔다. `ICONS_PROTOTYPE`은 건드리지 않는다.
5. GitHub Secrets와 Vercel Preview 환경변수를 확인하고 남은 일을 안내한다.

Auth Site URL, redirect allow-list, recovery template와 email link/OTP TTL은 위저드가 다루지 않는다 — workflow가 위 "Supabase Auth URL 설정" 절의 값으로 맞추고 검증한다.

`SUPABASE_PREVIEW_PROJECT_ID`는 비밀이 아니라 프로젝트 ref라 위저드 밖에서도 넣을 수 있다.

```bash
printf '%s' glwypjldklwpgdtymktm | gh secret set SUPABASE_PREVIEW_PROJECT_ID
```

`public-media`·`admin-artwork-staging` 버킷은 migration이 만들기 때문에 isolated branch의 migration 적용(플랫폼의 parent 이력 재적용이나 이어지는 `supabase db push`)에서 함께 생성된다. Branch는 무데이터이고 재실행 때 다시 만들어지므로 프리뷰에서 업로드한 임시 객체를 보존 대상으로 취급하지 않는다.

### 구성 확인

`deploy-supabase-preview` summary에서 `shared main` 또는 `isolated pr-<number>`를 먼저 확인한다. 프리뷰 배포가 실제로 선택된 DB를 보는지는 배포된 번들에서도 확인한다.

```bash
curl -s "$PREVIEW_URL" | grep -o '/_next/static/chunks/[^"]*\.js' | sort -u | while read -r chunk; do curl -s "$PREVIEW_URL$chunk"; done | grep -o 'https://[a-z0-9]\{20\}\.supabase\.co' | sort -u
```

`shared`면 `glwypjldklwpgdtymktm`, `isolated`면 job summary에 적힌 별도 branch ref가 나와야 한다. Production ref가 나오면 안전 가드 실패이므로 해당 배포를 사용하지 않는다.

## 프로젝트 지도

- `app/`: Next.js App Router 라우트.
- `app/auth/callback/route.ts`: 가입·소셜 로그인 code exchange와 onboarding 처리, recovery exchange fail-closed 포함.
- `app/auth/recovery/callback/route.ts`: 비밀번호 재설정 전용 token-hash 검증(GET은 요청 브라우저, POST는 `app/auth/recovery/confirm` 확인 화면), state/user 검증, 세션 정리와 update-password redirect 처리.
- `app/login/actions.ts`: 이메일 로그인/회원가입, Google·Apple·Kakao OAuth 시작, 확인 메일 재전송, 비밀번호 재설정 메일 요청, 로그아웃 server action.
- `app/update-password/`: recovery 세션·복구 증명 재검증(없으면 재설정 메일 안내), 새 비밀번호 저장, 전역 로그아웃.
- `app/onboarding/actions.ts`: 프로필 완성과 추천 IP 팔로우 저장 server action.
- `app/ip/actions.ts`: IP 팔로우/언팔로우 보호 액션.
- `components/screens/`: 라우트별 화면 컴포넌트.
- `components/shell/`: 전역 내비게이션, 모바일 내비게이션, 푸터, 장바구니 provider.
- `components/ui/`: 화면에서 재사용하는 UI 단위.
- `lib/auth/`: 온보딩 판정, 안전한 next path, Auth 오류 메시지, 서명된 Auth/recovery 쿠키, 서버 auth 상태 helper.
- `lib/catalog.ts`: Supabase 카탈로그 읽기와 mock fallback 변환 계층.
- `lib/catalog-source.ts`: catalog/search source 선택 helper. Vercel Preview mock 기본값과 `ICONS_CATALOG_SOURCE` override를 담당한다.
- `lib/data.ts`: 로컬 fallback mock 데이터와 도메인 타입 출발점.
- `lib/ip-follow*.ts`: IP 팔로우 선택/상태/RPC 연동 helper.
- `lib/routes.ts`: 프로토타입 route-id와 실제 Next.js 경로 매핑.
- `lib/supabase/`: Supabase client/server/middleware 스캐폴딩.
- `supabase/migrations/`: 목표 DB 스키마, RLS, RPC 초안.
- `docs/`: 제품 요구사항, 아키텍처, ADR, agent 운영 문서.

## 핵심 문서

- [CONTEXT.md](./CONTEXT.md): 도메인 용어집. 주문·클레임·배송, 팔로우/팬덤 가입 같은 쇼핑몰 용어 경계를 정의한다.
- [docs/PRD.md](./docs/PRD.md): v1 제품 범위, 출시 단계, 규제/법무 요구사항.
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md): 목표 아키텍처, Supabase/TossPayments/RPC 경계, mock에서 real로 가는 이전 경로.
- [docs/adr/0052-general-shopping-mall-pivot.md](./docs/adr/0052-general-shopping-mall-pivot.md): 카드·게임 기획을 접고 일반 쇼핑몰로 전환한 결정과 보존한 DB 유물 목록.
- [AGENTS.md](./AGENTS.md): Codex/agent 작업 규칙.

## 작업 경계

- 공개 브라우징이 기본이다. IP, 굿즈, 이벤트, 커뮤니티 읽기는 로그인 없이 접근 가능해야 한다.
- 보호 액션은 구매, 예매, 작성, 팔로우 시점에 로그인 게이트를 둔다.
- `/packs`·`/binder`·`/market`·`/exchange`와 참여형 게임 라우트는 지웠다(404). 저장된 옛 링크는 `isRetiredDestination`이 거르고, 다시 들이지 않는다(ADR-0052).
- 지우학 온라인 팝업 프레젠테이션은 비로그인 공개이며 `/ip`의 카드와 `/ip/aouad` 직접 링크로 들어간다. 페이지와 전용 에셋은 같은 공개 게이트를 사용하고, 회수는 `lib/aouad-popup.ts`의 상수 변경과 배포가 필요하다. 전용 서버 게이트와 로컬 QA, 시연 초기화, 배포 확인은 [운영 가이드](./docs/runbooks/aouad-executive-demo.md)에 정리한다. 화면의 주문·결제·예약·리워드는 브라우저 시연이며 실제 거래를 만들지 않는다.
- 돈, 재고, 랜덤 판매 옵션 배정, 유한 실물 경품 배정, 티켓 검표는 클라이언트 상태에 맡기지 않는다. Supabase Postgres RPC, RLS, 행 잠금, 멱등 처리를 기준으로 구현한다.
- 결제 확정은 provider-neutral `PaymentGateway.confirm/reconcile` 결과와 DB finalizer를 진실원으로 삼는다. 토스 경로는 조회 API 재검증과 웹훅 트리거 재정합을 함께 쓰고, 어느 경로도 클라이언트 성공 콜백이나 웹훅 payload만으로 주문·티켓을 확정하지 않는다.
- Next.js 16 관련 API, 라우팅, proxy/middleware, metadata, caching 코드를 수정하기 전에는 `node_modules/next/dist/docs/`의 현재 버전 문서를 확인한다.
