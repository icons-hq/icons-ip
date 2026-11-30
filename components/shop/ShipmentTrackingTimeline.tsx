import {
  TRACKING_EVENT_CUSTOMER_LABELS, TRACKING_STEP_LABELS, TRACKING_STEPS, trackingProgress,
  type ShipmentTrackingTimeline as Timeline, type TrackingTimelineEvent,
} from '@/lib/fulfillment/tracking/timeline';

const shortDateTime = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
function when(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : shortDateTime.format(date);
}
function eventText(event: TrackingTimelineEvent): string {
  return event.description ?? TRACKING_EVENT_CUSTOMER_LABELS[event.status];
}

const ISSUE_TEXT = {
  exception: '택배사 기록에 배송 이상이 있어요. 받지 못하셨다면 이 주문 문의로 알려주세요.',
  returned: '택배사가 반송으로 기록했어요. 이 주문 문의로 알려주시면 확인해 드릴게요.',
} as const;

/**
 * 배송 건의 택배 추적 진행(택배사 기록). 고객 주문 상세와 운영자 주문 상세가 같은 부품을 쓴다 — 고객은 White Catalog 클래스,
 * 운영자는 kit와 같은 Tailwind 유틸리티로 그린다. 여러 상자로 나눠 보낸 배송 건은 상자마다 따로 보인다(모두 도착해야 배송 완료).
 * 기록은 '배송조회'를 눌러 택배사 화면으로 가지 않아도 볼 수 있게 서버가 주기적으로(그리고 택배사 변경 알림 때) 가져온 것이다.
 */
export function ShipmentTrackingTimeline({ timeline, carrierLabel, admin = false }: {
  timeline: Timeline;
  carrierLabel: (carrier: string) => string;
  admin?: boolean;
}) {
  const multiple = timeline.trackings.length > 1;
  const c = admin ? ADMIN : CUSTOMER;
  return <section className={c.root} aria-label="배송 진행" data-shipment-tracking="">
    <div className={c.head}>
      <strong className={c.title}>배송 진행</strong>
      {timeline.checkedAt ? <small className={c.checked}>택배사 기록 확인 <time dateTime={timeline.checkedAt}>{when(timeline.checkedAt)}</time></small> : null}
    </div>
    {timeline.trackings.map((parcel, index) => {
      const { step, issue } = trackingProgress(parcel.events);
      const latest = parcel.events[0];
      return <div className={c.parcel} key={`${parcel.carrier}:${parcel.trackingNumber}`}>
        {multiple ? <p className={c.box}>상자 {index + 1} · {carrierLabel(parcel.carrier)} {parcel.trackingNumber}</p> : null}
        <ol className={c.steps} aria-label={multiple ? `상자 ${index + 1} 진행 단계` : '진행 단계'}>
          {TRACKING_STEPS.map((key, stepIndex) => {
            const state = stepIndex < step ? 'done' : stepIndex === step ? 'current' : 'todo';
            return <li className={c.step(state)} data-state={state} aria-current={state === 'current' ? 'step' : undefined} key={key}>
              <span className={c.dot(state)} aria-hidden="true" />{TRACKING_STEP_LABELS[key]}
            </li>;
          })}
        </ol>
        {issue ? <p className={c.issue} role="status">{ISSUE_TEXT[issue]}</p> : null}
        {latest ? <p className={c.latest}>
          <time dateTime={latest.occurredAt}>{when(latest.occurredAt)}</time>
          {latest.location ? <span>{latest.location}</span> : null}
          <strong>{eventText(latest)}</strong>
        </p> : <p className={c.empty}>택배사에 아직 기록이 없어요. 상품이 택배사에 넘어가면 이곳에 진행이 보여요.</p>}
        {parcel.events.length > 1 ? <details className={c.details}>
          <summary className={c.summary}>전체 기록 보기 ({parcel.events.length})</summary>
          <ol className={c.events}>{parcel.events.map((event, eventIndex) => <li className={c.event} key={`${event.occurredAt}:${eventIndex}`}>
            <time dateTime={event.occurredAt}>{when(event.occurredAt)}</time>
            <span>{event.location ?? ''}</span>
            <span>{eventText(event)}</span>
          </li>)}</ol>
        </details> : null}
      </div>;
    })}
  </section>;
}

type StepState = 'done' | 'current' | 'todo';
const CUSTOMER = {
  root: 'wc-tracking', head: 'wc-tracking__head', title: 'wc-tracking__title', checked: 'wc-tracking__checked', parcel: 'wc-tracking__parcel',
  box: 'wc-tracking__box', steps: 'wc-tracking__steps', step: () => 'wc-tracking__step', dot: () => 'wc-tracking__dot',
  issue: 'wc-tracking__issue', latest: 'wc-tracking__latest', empty: 'wc-tracking__empty', details: 'wc-tracking__details',
  summary: 'wc-tracking__summary', events: 'wc-tracking__events', event: 'wc-tracking__event',
};
const ADMIN_STEP: Record<StepState, string> = {
  done: 'flex flex-1 flex-col items-center gap-1 text-[11px] text-foreground',
  current: 'flex flex-1 flex-col items-center gap-1 text-[11px] font-semibold text-primary',
  todo: 'flex flex-1 flex-col items-center gap-1 text-[11px] text-muted-foreground',
};
const ADMIN_DOT: Record<StepState, string> = {
  done: 'size-2 rounded-full bg-foreground', current: 'size-2.5 rounded-full bg-primary ring-2 ring-primary/25', todo: 'size-2 rounded-full border border-border bg-background',
};
const ADMIN = {
  root: 'mt-3 flex flex-col gap-2 rounded-md border bg-muted/40 p-3 text-sm', head: 'flex flex-wrap items-baseline justify-between gap-2',
  title: 'text-sm font-semibold', checked: 'text-xs text-muted-foreground tabular-nums', parcel: 'flex flex-col gap-2',
  box: 'text-xs font-medium text-muted-foreground tabular-nums', steps: 'm-0 flex list-none gap-1 p-0', step: (state: StepState) => ADMIN_STEP[state],
  dot: (state: StepState) => ADMIN_DOT[state], issue: 'text-xs font-medium',
  latest: 'flex flex-wrap gap-x-2 text-xs tabular-nums [&_strong]:font-semibold', empty: 'text-xs text-muted-foreground',
  details: 'text-xs', summary: 'cursor-pointer text-muted-foreground', events: 'm-0 mt-2 flex list-none flex-col gap-1 p-0',
  event: 'grid grid-cols-[88px_minmax(0,1fr)_minmax(0,1.2fr)] gap-2 tabular-nums',
};
