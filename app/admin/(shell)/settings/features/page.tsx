import { AdminNotice, AdminPageHeader, AdminSectionCard } from '@/components/admin/console/AdminKit';
import { AdultGoodsVisibilityForm } from '@/components/admin/screens/AdultGoodsVisibilityForm';
import { PaymentPauseForm } from '@/components/admin/screens/PaymentPauseForm';
import { ADULT_GOODS_VISIBILITY_PATH } from '@/lib/adult-goods';
import { getAdultGoodsVisibility } from '@/lib/adult-goods-access.server';
import { requireAdminScreenAccess } from '@/lib/admin/guard.server';
import { loadAdminPaymentPause } from '@/lib/payments/payment-pause.server';

/* 기능 공개 관리 — 결제 일시정지(비상용, 맨 위)와 성인(19금) 상품 공개 설정. 카드 바인더·굿즈 마켓·카드 트레이드 공개 스위치는
   2026-11-24 일반 쇼핑몰 전환으로 화면과 함께 지웠다(ADR-0052, DB 표는 보존). */
export default async function Page() {
  await requireAdminScreenAccess(ADULT_GOODS_VISIBILITY_PATH, { adminOnly: true });
  const [adultGoods, paymentPause] = await Promise.all([getAdultGoodsVisibility(), loadAdminPaymentPause()]);
  return <div className="flex min-w-0 flex-col gap-4">
    <AdminPageHeader title="기능 공개 관리" description="결제를 급히 멈춰야 할 때 쓰는 결제 일시정지와, 고객에게 보여줄 성인(19금) 상품을 설정합니다." />
    {paymentPause ? <PaymentPauseForm initial={paymentPause} />
      : <AdminNotice role="alert" title="결제 일시정지 (비상용)" tone="danger">지금 결제를 받고 있는지 불러오지 못했습니다. 새로고침해 주세요. 상태를 모른 채 바꾸지 않도록 지금은 켜거나 끌 수 없습니다.</AdminNotice>}
    {adultGoods ? <AdminSectionCard title="성인(19금) 상품 공개 설정"
      summary="19 표시로 노출하면 성인 인증을 마친 고객만 상품을 볼 수 있습니다. 모든 고객에게 숨기면 인증한 고객도 목록·검색에서 상품을 보거나 상세 주소로 열 수 없습니다.">
      <AdultGoodsVisibilityForm settings={adultGoods} />
    </AdminSectionCard> : <AdminNotice role="alert" title="성인(19금) 상품 공개 설정" tone="danger">성인 상품 공개 설정을 불러오지 못했습니다. 새로고침해 주세요.</AdminNotice>}
  </div>;
}
