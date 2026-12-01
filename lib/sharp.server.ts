import 'server-only';
import sharp from 'sharp';

/*
 * 서버가 sharp로 여는 이미지는 JPEG·PNG·WebP와, 1:1 문의 첨부가 받는 GIF뿐이다
 * (inquiry-file-inspection·overseas-evidence·artwork-image).
 *
 * sharp(libvips)는 선언한 형식이나 확장자가 아니라 바이트 내용을 보고 디코더를 고른다. JPEG라고 올린 파일이
 * SVG(librsvg)·AVIF/HEIC(libheif)·TIFF(libtiff) 내용이면 그 디코더가 먼저 열리고, 우리 형식 검사는 그 뒤에 온다.
 * sharp 0.35.3의 librsvg(GHSA-wq5f-xc86-pv6w)·libheif(GHSA-rgj7-g3m4-5g8c) 권고가 이 길로 닿았다.
 * 패치 판으로 올리는 것이 먼저고, 이 차단은 다음 권고가 나와도 닿지 않게 하는 이중 방어다.
 *
 * 그래서 모든 로더를 먼저 닫고 받는 형식의 로더만 다시 연다. Ultra HDR(Uhdr) 로더는 열지 않는다 —
 * 그 JPEG은 일반 JPEG 로더가 읽고, 우리 코드는 gain map을 쓰지 않는다.
 * 차단은 libvips 전역이라 ESM·CJS 어느 쪽 sharp에도 프로세스 전체로 걸린다. 새 형식이 필요하면 아래 허용 목록과
 * sharp.server.test.ts를 함께 고친다. 서버 코드는 'sharp'를 직접 가져오지 않고 이 모듈만 쓴다(같은 시험이 직접 import를 막는다).
 */
const ALLOWED_LOADERS = [
  'VipsForeignLoadJpeg',
  'VipsForeignLoadPng',
  'VipsForeignLoadWebp',
  'VipsForeignLoadNsgif', // GIF — 1:1 문의 첨부만 받는다.
];

sharp.block({ operation: ['VipsForeignLoad'] });
sharp.unblock({ operation: ALLOWED_LOADERS });

export default sharp;
