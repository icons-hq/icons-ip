import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import postcss, { type AtRule } from 'postcss';

/* 2026-12-01 오픈 점검 T7-F03: globals.css 가 외부 CDN의 폰트 CSS를 @import 해서, 그 서버가 6초 늦으면 모든 화면이
   6초 동안 빈 채로 멈췄다. 본문 글꼴은 우리 CSS 묶음의 @font-face 와 저장소의 파일로만 싣고, 글꼴이 오기 전에는 대체
   글꼴로 먼저 그린다. 이 시험은 그 약속이 조용히 되돌아가지 않게 지킨다. */

const at = (path: string) => new URL(path, import.meta.url);
const read = (path: string) => readFileSync(at(path), 'utf8');
const raw = (path: string) => readFileSync(at(path));
const sha256 = (path: string) => createHash('sha256').update(raw(path)).digest('hex');

function filesUnder(dir: string, extension: RegExp): string[] {
  return readdirSync(at(dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}${entry.name}`;
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : filesUnder(`${path}/`, extension);
    return extension.test(entry.name) ? [path] : [];
  });
}

const stylesheets = [...filesUnder('./', /\.css$/), ...filesUnder('../components/', /\.css$/)];
const FONT_DIR = './fonts/pretendard/';
/* 화면이 쓰는 굵기(전수 조사): 400 · 450→500 · 500 · 600 · 650→700 · 700 · 750→800 · 800 · 900. */
const FACES: Record<number, string> = { 400: 'Regular', 500: 'Medium', 600: 'SemiBold', 700: 'Bold', 800: 'ExtraBold', 900: 'Black' };

interface SourceFile { path: string; sha256: string; bytes: number; font_weight?: number }
const source = JSON.parse(read('../docs/licenses/pretendard-source.json')) as { files: SourceFile[]; original_files_unmodified: boolean };

function fontFaces() {
  const faces: { family: string; weight: string; display: string; style: string; src: string }[] = [];
  postcss.parse(read('./styles/pretendard-font.css')).walkAtRules('font-face', (rule: AtRule) => {
    const value = (prop: string) => { let found = ''; rule.walkDecls(prop, (decl) => { found = decl.value; }); return found; };
    faces.push({ family: value('font-family'), weight: value('font-weight'), display: value('font-display'), style: value('font-style'), src: value('src') });
  });
  return faces;
}

describe('본문 글꼴 Pretendard 싣기 (T7-F03)', () => {
  it('어느 스타일시트도 다른 서버의 CSS를 @import 하지 않는다 — 그 서버가 늦으면 화면 표시가 통째로 막힌다', () => {
    expect(stylesheets.length).toBeGreaterThan(40);
    for (const file of stylesheets) {
      postcss.parse(read(file)).walkAtRules('import', (rule) => {
        expect(rule.params, `${file}: @import ${rule.params}`).not.toMatch(/(?:https?:)?\/\//i);
      });
    }
    expect(read('./globals.css')).not.toMatch(/jsdelivr|pretendard\.css/i);
  });

  it('루트 레이아웃은 글꼴 선언을 우리 스타일시트로 싣고 폰트 CDN을 부르지 않는다', () => {
    const layout = read('./layout.tsx');
    expect(layout).toContain("import './styles/pretendard-font.css';");
    expect(layout).not.toMatch(/cdn\.jsdelivr\.net|fonts\.googleapis\.com|rel=["']stylesheet["']/);
  });

  it('쓰는 굵기 여섯 가지를, 대체 글꼴이 먼저 보이게(swap) 저장소의 파일로 선언한다', () => {
    const faces = fontFaces();
    expect(faces.map((face) => Number(face.weight)).sort()).toEqual(Object.keys(FACES).map(Number));
    for (const face of faces) {
      const name = FACES[Number(face.weight)];
      expect(face.family).toBe("'Pretendard'");
      expect(face.style).toBe('normal');
      /* swap 이 아니면(block·auto) 글꼴이 올 때까지 글자가 보이지 않는다. */
      expect(face.display, `${name}: font-display`).toBe('swap');
      /* 주소는 CSS 기준 상대 경로여야 빌드가 /_next/static/media 의 해시 주소로 옮겨 길게 캐시한다. 외부·절대 주소 금지. */
      expect(face.src).toBe(`local('Pretendard ${name}'), url('../fonts/pretendard/Pretendard-${name}.woff2') format('woff2')`);
      expect(existsSync(at(`${FONT_DIR}Pretendard-${name}.woff2`)), `${name}: 파일`).toBe(true);
    }
  });

  it('원본 그대로의 파일만 두고, 저장소에 넣은 글꼴 총량이 5MB를 넘지 않는다', () => {
    const files = readdirSync(at(FONT_DIR)).sort();
    expect(files).toEqual(Object.values(FACES).map((name) => `Pretendard-${name}.woff2`).sort());
    expect(source.original_files_unmodified).toBe(true);
    let total = 0;
    for (const [weight, name] of Object.entries(FACES)) {
      const entry = source.files.find((file) => file.path === `app/fonts/pretendard/Pretendard-${name}.woff2`);
      expect(entry, `${name}: docs/licenses/pretendard-source.json`).toBeDefined();
      const bytes = raw(`${FONT_DIR}Pretendard-${name}.woff2`);
      expect(entry?.font_weight).toBe(Number(weight));
      expect(bytes.length).toBe(entry?.bytes);
      expect(sha256(`${FONT_DIR}Pretendard-${name}.woff2`)).toBe(entry?.sha256);
      total += bytes.length;
    }
    expect(total).toBeLessThanOrEqual(5_000_000);
  });

  it('브라우저로 내보내는 라이선스가 보관본·원본 해시와 같다', () => {
    const license = source.files.find((file) => file.path === 'docs/licenses/pretendard.txt');
    expect(sha256('../docs/licenses/pretendard.txt')).toBe(license?.sha256);
    expect(raw('../public/licenses/pretendard-1.3.9.txt')).toEqual(raw('../docs/licenses/pretendard.txt'));
  });

  it('고객 화면은 실린 굵기(400~900)만 쓴다 — 더 가는 굵기를 쓰려면 파일과 @font-face 를 함께 더한다', () => {
    /* 어드민 콘솔은 자체 가변 글꼴(admin-font.css, 45~920)이라 여기서 보지 않는다. */
    const storefront = (file: string) => !/\/(?:admin-|wc-admin)[^/]*\.css$/.test(file) && !file.includes('/components/admin/');
    for (const file of stylesheets.filter(storefront)) {
      postcss.parse(read(file)).walkDecls(/^font(?:-weight)?$/, (decl) => {
        if (decl.parent?.type === 'atrule' && (decl.parent as AtRule).name === 'font-face') return;
        const weight = decl.prop === 'font-weight' ? decl.value.replace(/\s*!important$/, '').trim() : (decl.value.match(/^(\d{3})\s/)?.[1] ?? '');
        if (!/^\d+$/.test(weight)) { expect(weight, `${file}: ${decl.prop}: ${decl.value}`).not.toMatch(/^(?:lighter|bolder)$/); return; }
        expect(Number(weight), `${file}: ${decl.prop}: ${decl.value}`).toBeGreaterThanOrEqual(400);
        expect(Number(weight), `${file}: ${decl.prop}: ${decl.value}`).toBeLessThanOrEqual(900);
      });
    }
    const screens = [...filesUnder('./', /\.tsx$/), ...filesUnder('../components/', /\.tsx$/)]
      .filter((file) => !file.includes('/admin/') && !/\.test\.tsx$/.test(file));
    for (const file of screens) {
      const code = read(file);
      expect(code, file).not.toMatch(/\bfont-(?:thin|extralight|light)\b/);
      for (const match of code.matchAll(/fontWeight:\s*['"]?(\d{3})\b/g)) expect(Number(match[1]), `${file}: fontWeight ${match[1]}`).toBeGreaterThanOrEqual(400);
    }
  });
});
