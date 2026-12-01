# 택배 추적 자동 배송완료 켜기·끄기 (QNA-028)

[ADR-0033](../adr/0033-shipment-extra-trackings-auto-delivery.md)의 우체국택배 추적은 2026-11-30 활성화 migration(`20261130101000_enable_epost_delivery_tracking`)에서 `router`와 60분 간격을 설정한다. 한진 등 다른 택배사는 수동 처리한다. 꺼져 있는 동안 `/api/cron/delivery-tracking`(10분마다)은 스위치를 한 번 읽고 끝나며, 외부 추적 서비스를 부르지 않고 배송 상태·화면을 바꾸지 않는다. 배송현황의 "자동 확인·수동 처리"와 추적 진행 표시도 그리지 않는다. 배송 건 추가 운송장(QNA-019)은 스위치와 관계없이 동작한다.

## 추적 서비스(2026-11-30)

운영 어댑터는 `router` 하나다(`lib/fulfillment/tracking/adapter.server.ts`). 택배사마다 조회 경로를 고른다.

| 택배사 | 조회 경로 | 변경 알림(웹훅) | 비용·가입 |
|---|---|---|---|
| 우체국택배(`epost`) | `EPOST_OPENAPI_SERVICE_KEY`가 있으면 우정사업본부 공공데이터 OpenAPI "우체국 종적 조회(통합배송조회)"(data.go.kr 15035122), 없으면 Delivery Tracker | 공식 API는 없음(주기 조회) | 무료, data.go.kr 활용신청 자동승인. 개발계정 하루 10,000회 |
| 한진택배(`hanjin`)·그 밖 | Delivery Tracker Cloud V2(`kr.hanjin` 등) | 있음 — 운송장 id만 오고 서명이 없어 받은 뒤 다시 조회한다 | Free는 키가 21일마다 만료돼 무인 운영에 맞지 않는다. Pro 월 $49.99(월 고유 운송장 1만 건, 초당 10회) |

키가 없는 택배사의 운송장은 조회 오류 `carrier_unsupported`로 기록만 남고 cron 503으로 세지 않는다(응답의 `unsupported`). 그렇게 답한 택배사의 운송장은 그 뒤 하루 동안 조회 대상에서 빠진다 — 조회할 수 없는 택배사가 매시간 차례를 차지하지 않는다(아래 "조회 처리량과 한도").
Delivery Tracker의 한진·우체국 조회는 택배사 웹 화면을 읽는 방식이라 택배사 화면이 바뀌면 일시 장애가 날 수 있다 — 그때 `failed`가 늘고, 우체국은 공식 키로 돌리면 된다.

### env(서버 전용, `NEXT_PUBLIC_` 금지)

- `DELIVERY_TRACKING_PROVIDER=router` — DB `provider`와 같아야 쓰인다.
- `EPOST_OPENAPI_SERVICE_KEY` — data.go.kr 마이페이지의 일반 인증키(Decoding). 우체국택배만 조회한다.
- `DELIVERY_TRACKER_CLIENT_ID`·`DELIVERY_TRACKER_CLIENT_SECRET` — console.tracker.delivery 프로젝트의 Credentials(Secret은 발급 때 한 번만 보인다).
- `DELIVERY_TRACKING_WEBHOOK_SECRET` — 24자 이상 임의 값(예: `openssl rand -hex 24`). `SITE_URL`(https)과 함께 있으면 cron이 배송 중 운송장을 조회할 때마다
  `${SITE_URL}/api/webhooks/delivery-tracking/<비밀값>`으로 Delivery Tracker 변경 알림을 48시간 만료로 등록·연장한다. 비밀값을 바꾸면 옛 주소 알림은 404로 버려지고 다음 조회 때 새 주소로 다시 등록된다.

### 변경 알림 처리

알림 본문(`{carrierId, trackingNumber}`)은 믿지 않는다. 주소의 비밀값이 맞고, DB(`service_delivery_tracking_due`)가 "배송 중 택배의 대표·추가 운송장, 최근 30일 발송, 1분 안에 조회하지 않음"이라고 답할 때만 응답(202) 뒤에 그 운송장을 다시 조회해 기록하고 배송완료를 판정한다. 모르는 운송장·형식이 틀린 본문도 202다(2xx가 아니면 만료 때까지 재전송된다).

### 화면·알림(스위치가 켜진 때만)

- 고객 주문 상세: 배송 건마다 "배송 진행"(상품 인수 · 이동 중 · 배송 출발 · 배송 완료 네 단계, 최근 기록 한 줄, 펼치는 전체 기록, 택배사 기록 확인 시각). 여러 상자는 상자마다. 모든 배송 중 택배 배송 건이 배송 출발이면 머리말이 "오늘 도착 예정이에요"다. [배송조회] 링크는 그대로다.
- 고객 앱 알림: 기준 시각 이후 '배송 출발'이 새로 기록되면 배송 건당 한 번 "오늘 도착 예정이에요"(`order_out_for_delivery`). 같은 기록에 배달완료가 함께 오거나 18시간보다 오래된 배송 출발은 보내지 않는다. 배송완료 알림("배송이 완료됐어요")은 지금처럼 주문 상태 트리거가 보낸다.
- 운영자 주문 상세: 같은 배송 진행과 배송 중 택배 배송 건의 [택배사 기록 다시 확인](출고 권한, 1분 안에 조회한 운송장은 다시 묻지 않음 — 모두 도착했으면 그 자리에서 배송완료).
- 배송현황 배송중 탭: 최근 기록(시각·지점·내용, 아직 도착하지 않은 상자 먼저)과 '배송 확인 필요' 배지 — 반송 기록(기준 시각 이후 한 번이라도) / 배송 이상 기록(배달 실패·수령 대기 포함) / 택배사 기록 없음 · 운송장 확인(발송 등록 2일이 지나도록 기록 없음, 운송장 오기·미집화 의심 — 추적 서비스에 연결되지 않은 택배사는 제외) / 이동 기록 멈춤(마지막 이동 4일 넘게 그대로).
- 운영 알림 요약 메일(시스템 범주): '배송 확인 필요 n건'을 확인할 일이 새로 생길 때(반송·이상은 그 기록을 받은 시각, 기록 없음은 발송 2일 뒤, 멈춤은 마지막 이동 4일 뒤) 한 번 올린다.
- 배송 출발 알림은 반송 기록이 있는 운송장과, 같은 기록에 배달완료·배송 이상이 뒤따른 경우에는 보내지 않는다.
- 웹훅 비밀값은 주소 경로에 있어 요청 로그에 남는다. 새어 나갔다고 의심되면 `DELIVERY_TRACKING_WEBHOOK_SECRET`을 바꿔 다시 배포한다 — 옛 주소 알림은 404로 버려지고 다음 조회 때 새 주소로 등록된다.
- 처리 내용에 섞여 오는 수령인 이름("수령인:김*주님")·휴대폰 번호는 저장 전에 지운다.

## 켜기 전 사람 게이트

1. 추적 서비스 가입·키. 우체국만 먼저 켤 때는 data.go.kr "우체국 종적 조회(통합배송조회)" 활용신청(무료, 자동승인)만으로 된다. 한진까지 켜려면 Delivery Tracker Pro 구독과 Credentials 발급.
2. 개인정보 처리방침. 우체국 공식 API는 이미 적힌 수탁자(우체국택배)에게 번호를 다시 묻는 것이라 바꿀 것이 없다. Delivery Tracker를 쓰면 운송장번호를 넘기는 새 수탁자이므로 처리방침 제5조(위탁) 표에 법인명·업무("택배 배송 조회")를 더하고 시행 7일 전에 공지한다(법인명은 지어내지 않는다 — 가입 화면·약관에서 확인).
3. 2026-11-30 승인한 미수령·오배송 정정 절차. 고객의 신고를 받은 판매 관리 담당자는 택배사 기록을 확인하고, 오판이면 [배송완료 되돌리기]로 배송 중으로 돌린 뒤 사유를 남긴다. 구매확정 보류 중이면 보류 사유를 확인하고 기존 해제·재보류 절차를 따른다. 되돌린 건은 실제 도착을 확인한 뒤 직접 배송완료한다. 구매확정·리뷰·클레임이 이미 있으면 기존 클레임 절차로 처리한다([ADR-0045](../adr/0045-shipment-status-revert-and-arrival-time.md)).
4. 2026-11-30 우체국 공식 API 실측. 배송 중이던 운송장 한 건에서 8개 이벤트를 파싱했다. 마지막 배달완료 시각(11월 28일 15:44 KST)이 인터넷우체국 조회 기록과 일치했다. 공식 API는 HTTP를 사용한다. 키·운송장번호·응답 원문을 로그에 출력하지 않는다.

## 켜는 순서

1. 어댑터가 든 변경을 main에 배포하고 `deploy-supabase`·`deploy-vercel`이 모두 성공했는지 확인한다.
2. Vercel production env에 위 "env"의 값(`DELIVERY_TRACKING_PROVIDER=router`와 쓰는 서비스의 키, 웹훅 비밀값)을 넣고 다시 배포한다. env만으로는 아무것도 켜지지 않는다.
3. 후속 migration(별도 PR)으로 DB 스위치를 켠다. 변경은 감사 기록 `system.delivery_tracking.settings_changed`에 남는다.

   ```sql
   begin;
   update private.delivery_tracking_settings
      set auto_delivery_enabled = true, provider = 'router', poll_interval_minutes = 60, enabled_at = clock_timestamp(), updated_at = clock_timestamp()
    where singleton and not auto_delivery_enabled;
   commit;
   ```

   조회 간격(기본 120분, 10~1440)은 같은 표의 `poll_interval_minutes`다. 우체국 공식 API는 변경 알림이 없으므로 60분을 권한다. 한 회차(10분)에 55개까지 조회하므로 시간당 최대 330개다 — 배송 중 운송장이 그보다 많으면 실제 간격은 설정보다 길어진다(아래 "조회 처리량과 한도").
4. 켠 뒤 다음 cron 응답이 200이고 `polled`가 늘어나는지 확인한다. 503이면 응답의 칸으로 원인을 가른다(응답에는 건수와 코드만 있고 운송장번호·오류 본문은 없다).
   - `unavailable`: env 이름이 DB `provider`와 다르거나(`provider_mismatch`) 비어 있다(`provider_missing`).
   - `failed`: 조회 실패 — 서비스 한도·키를 본다(`shipment_tracking_polls.last_error_code`: `delivery_tracker_*`·`epost_openapi_key`·`epost_openapi_quota` 등).
   - `unsupported`(200에서도 나온다): 키가 없거나 서비스가 모르는 택배사의 운송장 수. 우체국 키만 넣었다면 한진 운송장이 여기에 센다.
   - `invalid`: DB가 형식이 틀렸다고 본 운송장 결과 수 — 어댑터 정규화와 DB 기준이 어긋난 것이다. 그 운송장만 조회 오류(`shipment_tracking_polls.last_error_code = 'invalid_event'`)로 남고 같은 회차의 나머지는 기록·판정된다.
   - `failedStages`: 실패한 단계 이름(`targets` 대상 고르기, `record` 기록, `complete` 판정). 한 단계가 실패해도 다음 단계는 돈다 — 기록이 실패해도 이미 받은 이벤트의 판정은 한다. 같은 단계가 계속 실패하면 Supabase 로그에서 그 RPC 오류를 본다.
   - `skipped`(200에서도 나올 수 있다): 운영자 처리 등이 잠금을 쥐고 있어 다음 회차로 넘긴 묶음 수다. 실패가 아니다.
5. 배송현황 배송중 탭에서 "택배 추적 … · 도착 n/m"이 보이고, 모든 운송장이 도착한 건이 다음 회차에 배송완료 탭으로 옮겨져 "자동 확인 · 택배 추적"으로 보이는지 확인한다. 주간 변경 기록도 이 주에 적는다.
6. 추적 범위가 바뀌면 운영 가이드(`lib/admin/guide/topics/orders-shipping.ts`)와 주간 변경 기록(`lib/admin/guide/changes.ts`)도 함께 갱신한다.

## 동작 요약

- 기준 시각: 운송장마다 그 배송 건에 쓰이기 시작한 시각 이후 이벤트만 근거로 본다 — 대표·추가 운송장 모두 같은 하한 — 배송 건의 출고지시 전달 시각, 없으면 주문 발주확인 시각, 없으면 발송 등록 시각. 발송 등록(회신 업로드) 시각은 실제 발송이 아니라 운영자가 등록한 시각이라 쓰지 않는다(금 출고·토 배달·월 회신, 배달 뒤 추가 운송장 사후 기록도 근거). 택배사가 다시 쓰는 번호·잘못 적은 번호의 발주확인 이전 옛 "배달완료" 이력은 근거가 아니며, 그런 운송장은 계속 조회 대상에 남는다(새 도착이 오지 않으면 사람이 처리한다).
- 번호의 주인: 2026-11-18부터 한 택배사+번호는 한 주문(또는 같은 합포장 묶음·같은 받는 분 합배송, 운영자가 창고에 확인하고 승인한 중복 확인 후 등록)의 배송 건에만 새로 등록된다(SHP-030, [출고지시와 운송장 회신](warehouse-export.md#운송장-중복형식-판정-shp-030032-2026-11-18)). 그 전에 등록된 운영 데이터는 소급하지 않으므로, 켜기 전에 같은 번호가 서로 다른 주문의 배송 중 건에 남아 있는지 한 번 확인한다(`select carrier,tracking_number,count(distinct order_id) from public.order_shipments where status='shipping' and tracking_number is not null group by 1,2 having count(distinct order_id)>1;` — 합포장·같은 받는 분 합배송은 정상이다).
- 대상: 최근 30일 안에 발송한 배송 중 택배 건의 대표·추가 운송장 가운데 기준 시각 이후 아직 배달완료가 아닌 것. 한 회차에 55개까지, 한 번도 조회하지 않은 것 → 오래 조회하지 않은 것 → 먼저 발송한 것 순으로 조회한다. 최근 하루 안에 `carrier_unsupported`로 답한 택배사의 운송장은 고르지 않는다.
- 판정: 대표·추가 운송장 모두의 기준 시각 이후 최근 이벤트가 배달완료여야 배송완료다. 기준 시각 이후 반송 기록이 한 번이라도 있는 운송장은 최근 기록이 배달완료여도 근거로 보지 않는다(2026-11-30 — 반송된 상자는 보낸 곳에 '배달완료'로 끝난다). 그런 배송 건은 배송현황 '반송 기록'으로 남고 사람이 처리한다. 시각은 그 가운데 가장 늦은 도착 시각(지금보다 늦으면 지금)이고 주문 배송완료·구매확정 기한이 그 시각을 따른다. 합포장은 묶음 전체가 함께 옮긴다.
- 우체국 반송 판정(2026-12-01): 처리현황이나 상세 글 어디든 '반송'·'반환'이 있으면 그 기록은 반송이다. '배달완료(반송)'·'반송 배달준비'처럼 같은 글에 배달완료·배달준비가 함께 있어도 반송으로 읽어, 보낸 곳에 되돌아온 상자가 자동 배송완료되거나 '오늘 도착 예정' 알림이 나가지 않게 한다. 실제 반송 운송장의 응답으로는 아직 대조하지 못했다 — 첫 반송이 생기면 인터넷우체국 조회 화면과 배송현황의 기록을 한 번 비교한다.
- 기록: 앱이 틀린 이벤트(형식 오류, 하루 넘게 미래인 시각)만 먼저 걸러 내고 같은 운송장의 나머지 이벤트는 그대로 기록한다. 걸러 낸 뒤에도 DB가 틀린 이벤트를 만나면(앱을 거치지 않은 직접 호출) 그 운송장만 이벤트를 남기지 않고 조회 오류(`invalid_event`)로 기록하며, 같은 회차의 다른 운송장은 계속 처리한다. 원본이 8KB를 넘으면 원본 대신 `{"truncated": true}`만 남긴다.
- 바꾸지 못한 건(취소·반품 진행 등으로 전이가 거절)은 "자동 배송완료 보류"로 표시되고 6시간 뒤 다시 본다. 운영자는 지금처럼 선택해 배송완료할 수 있다.
- 잠금: 자동 처리는 운영자 일괄 처리와 같은 순서(주문 id → 배송 건 id)로 잠그되 기다리지 않는다. 운영자가 쥐고 있는 묶음은 보류 없이 다음 회차에 다시 보고(`skipped`), 운영자 쪽은 자동 처리 한 회차가 끝날 때까지만 기다린다. 둘이 교착하지 않는다.
- 원본 이벤트는 `private.shipment_tracking_events`에, 자동으로 바꾼 근거는 `private.shipment_auto_deliveries`와 감사 `system.shipment.tracking_delivered`에 남는다. 청약철회 기산 근거라 지우지 않는다.
- 운영자가 배송완료를 되돌린 배송 건(`private.shipment_status_reverts`의 배송완료 되돌리기가 발송 등록 시각 이후)은 같은 발송 동안 자동 대상에서 빠진다 — 같은 운송장의 "배달완료" 이벤트가 남아 있어 다음 회차가 되돌리기를 덮어쓰지 않게 한다. 사람이 [선택 배송완료]에 택배사 배송완료 일시를 넣어 처리하면 배송현황에 "수동 처리"로 보인다. 발송을 되돌려 새 운송장으로 다시 발송하면 다시 대상이다.

## 조회 처리량과 한도 (2026-12-01)

숫자는 세 값으로 정해진다: cron 주기 10분(`vercel.json`), 회차 상한 55개(`lib/fulfillment/tracking/run.ts`의 `DELIVERY_TRACKING_TARGET_LIMIT`), 조회 간격 60분(`poll_interval_minutes`).

| 항목 | 값 | 계산 |
|---|---|---|
| 하루 회차 | 144회 | 24시간 × 60분 ÷ 10분 |
| 하루 최대 조회 | 7,920회 | 144회 × 55개. 우체국 개발계정 한도(하루 10,000회)에서 주기 조회가 8,000회를 넘지 않게 잡았다. 남는 2,080회는 운영자 [택배사 기록 다시 확인]과 재시도 여유다 |
| 시간당 조회 | 330개 | 6회차 × 55개 |
| 60분 간격이 지켜지는 배송 중 우체국 운송장 수 | 330개 이하 | 시간당 330개 ÷ (60분에 한 번) |
| 그보다 많을 때의 실제 간격 | 운송장 수 ÷ 330 시간 | 3,300개 → 약 10시간, 7,920개 → 24시간, 10,000개 → 약 30시간 |

- **하루에 따라갈 수 있는 출고량.** 배송 건 하나가 자동 배송완료되려면 조회가 적어도 두 번 든다(발송 등록 직후 한 번 — 아직 조회한 적 없는 운송장이 먼저다 — 과 도착 뒤 한 번). 그래서 개발계정 한도에서는 하루 약 3,900건(7,920 ÷ 2) 출고까지가 밀리지 않는 양이다. 그보다 많이 출고하는 날이 이어지면 배송 중 운송장이 쌓이고 배송완료 반영이 하루 넘게 늦어진다 — 배송현황에서 [선택 배송완료]를 병행하고, 한도를 올린다.
- **한도 올리기.** data.go.kr에서 "우체국 종적 조회(통합배송조회)" 운영계정 전환(활용사례 등록)으로 하루 한도를 올린 뒤 `DELIVERY_TRACKING_TARGET_LIMIT`를 `floor(하루 한도 × 0.8 ÷ 144)`로 올린다(DB 함수는 회차당 200개까지 받는다 — 200개면 하루 28,800회). 시험(`lib/fulfillment/tracking/tracking.test.ts`)이 "144회차 × 상한 ≤ 8,000"을 고정하므로 숫자를 함께 고친다. 상한을 올리면 동시 조회 수(`DELIVERY_TRACKING_CONCURRENCY`, 지금 6)도 같이 올려 회차가 35초 예산 안에 끝나게 한다.
- **조회할 수 없는 택배사.** 운영은 우체국 키만 있어 한진 등은 `carrier_unsupported`로 답한다. 그렇게 답한 택배사의 운송장은 마지막 답에서 하루 동안 대상에서 빠지고, 하루가 지나면 한 회차(최대 55개)만큼 다시 물어본다 — 택배사 하나가 쓰는 차례는 하루 55개 이하다. Delivery Tracker 키를 넣으면 늦어도 하루 안에 스스로 조회가 시작된다. 바로 시작하려면(사람 게이트 — 운영 DB 직접 변경) 그 조회 기록을 지운다: `delete from private.shipment_tracking_polls where last_error_code = 'carrier_unsupported';`
- **지금 얼마나 밀렸는지 보기(읽기 전용).**

  ```sql
  -- 배송 중 택배 운송장 수(택배사별)와, 조회 간격이 지났는데 아직 조회하지 못한 수·가장 오래된 조회 시각
  select s.carrier, count(*) as shipping,
         count(*) filter (where p.last_polled_at is null) as never_polled,
         count(*) filter (where p.last_polled_at < now() - interval '60 minutes') as overdue,
         min(p.last_polled_at) as oldest_poll
    from public.order_shipments s
    left join private.shipment_tracking_polls p on p.carrier = s.carrier and p.tracking_number = s.tracking_number
   where s.status = 'shipping' and s.delivery_method = 'parcel' and s.shipped_at >= now() - interval '30 days'
   group by 1;
  ```
- **DB 쪽 시간(2026-12-01 로컬 실측, 배송 중 32,078건).** 대상 고르기 0.05초, 배송완료 판정의 후보 고르기 0.07~0.1초다. 둘 다 배송 중 건수에 비례하지만 건마다 함수를 부르지 않는다(migration `20261201220100_delivery_tracking_targets_scale`). 그 전에는 판정의 후보 고르기가 배송 중 9,525건에서 4.3~4.8초, 32,078건에서 12초로 문장 시한(8초)을 넘었다.

## 끄기(긴급)

자동 판정이 틀리거나 서비스 장애로 잘못된 이벤트가 오면 바로 끈다. 꺼지면 다음 회차부터 아무것도 바꾸지 않고 화면 표시도 사라진다(이미 배송완료로 바뀐 건은 그대로다).

- 정상 경로: 후속 migration `update private.delivery_tracking_settings set auto_delivery_enabled = false, updated_at = clock_timestamp() where singleton;`
- 긴급(사람 게이트 — 운영 DB 직접 변경이라 승인 필요): 파이프라인을 기다릴 수 없으면 Supabase SQL 편집기에서 같은 문장을 실행한다. 변경은 감사 기록에 남는다.

## 격리 스택에서 시험하기(가짜 어댑터)

운영 배포(`VERCEL_ENV=production`)에서는 가짜 어댑터를 만들지 않는다. 격리 스택에서만:

1. 그 DB에서 `update private.delivery_tracking_settings set auto_delivery_enabled = true, provider = 'fake', enabled_at = now() where singleton;`
2. 앱 env: `DELIVERY_TRACKING_PROVIDER=fake`, `DELIVERY_TRACKING_FAKE_EVENTS_FILE=/절대/경로/events.json`, `CRON_SECRET=<임의 값>`.
3. 이벤트 파일(조회할 때마다 다시 읽는다):

   ```json
   { "hanjin:123456789012": [{ "eventKey": "d1", "status": "delivered", "occurredAt": "2026-11-12T15:00:00+09:00" }],
     "hanjin:223456789012": [{ "eventKey": "t1", "status": "in_transit", "occurredAt": "2026-11-12T11:00:00+09:00" }] }
   ```
4. `curl -H "Authorization: Bearer <CRON_SECRET>" http://localhost:<포트>/api/cron/delivery-tracking` — 응답에는 건수만 있다. 한 운송장만 도착이면 배송 건은 배송 중에 남고, 파일에 두 번째 운송장의 `delivered`를 더한 뒤 다시 부르면 배송완료(자동)가 되며 시각은 늦은 쪽이다. 같은 운송장을 다시 조회하려면 `delete from private.shipment_tracking_polls;`로 조회 간격을 비운다(방금 조회한 운송장은 조회 간격 때문에 대상에서 빠진다).
5. 이벤트 시각은 기준 시각(출고지시·발주확인 이후) 이후로 적는다 — 그보다 이른 `delivered`는 근거로 보지 않아 배송완료가 되지 않는다. 틀린 이벤트(없는 상태, 달력에 없는 날짜, 하루 넘게 미래)는 그 이벤트만 버려지고 같은 파일의 다른 이벤트는 기록된다.
