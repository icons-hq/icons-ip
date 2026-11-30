/**
 * 택배사 처리 내용에 섞여 오는 개인정보를 지운다. 우체국은 배달완료 줄에 "(수령인:김*주님 - 본인)"을, 일부 택배사는 배송 기사 이름·휴대폰
 * 번호를 붙인다(이름은 지우고 '배송기사' 같은 역할만 남긴다). 고객·운영 화면과 DB(shipment_tracking_events.description·location)에는 처리 내용만 남긴다. 지점 대표 전화(지역번호)는 남긴다.
 */
export function sanitizeTrackingText(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value
    .replace(/[(（[]?\s*(수령인|수취인|받는\s*분|인수자)\s*[:：][^)）\]]*[)）\]]?/g, '')
    .replace(/01[016789][\s.-]?\d{3,4}[\s.-]?\d{4}/g, '')
    .replace(/(담당\s*(사원|기사|자)|배송\s*기사|배달\s*기사|집배원)\s*[:：]?\s*[가-힣A-Za-z*]{1,10}(님)?/g, '$1')
    .replace(/\(\s*\)/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s*[-·]\s*$/, '')
    .trim();
  return cleaned || null;
}
