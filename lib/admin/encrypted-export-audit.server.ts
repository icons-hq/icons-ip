import 'server-only';
import { createServiceClient } from '@/lib/supabase/service';
import type { AdminListExportSheet } from './list-export';
import { AdminListExportAuditError } from './list-export-data.server';

/*
 * 파일 발급 감사. 함수 이름은 DB RPC 이름을 따르지만 파일이 늘 암호화되는 것은 아니다(2026-12-02 "계좌 파일만 유지").
 * 기록의 `encryption`은 DB가 정한다 — 목록은 환불 송금 대기만 'ECMA-376-Agile', 그 밖의 목록과 거래확정은 'none'.
 */
export async function recordEncryptedListExport(actorId: string, sheet: AdminListExportSheet, sha256: string): Promise<string> {
  const supabase = createServiceClient();
  const { data, error } = await supabase.rpc('service_record_encrypted_list_export', {
    p_actor_id: actorId, p_screen: sheet.screen, p_filters: sheet.filters, p_row_count: sheet.rows.length,
    p_record_count: sheet.recordCount, p_file_sha256: sha256,
  });
  if (error || typeof data !== 'string') throw new AdminListExportAuditError();
  return data;
}

export async function recordEncryptedSettledExport(actorId: string, receiptId: string, sha256: string): Promise<string> {
  const supabase = createServiceClient();
  const { data, error } = await supabase.rpc('service_record_encrypted_settled_export', { p_actor_id: actorId, p_export_id: receiptId, p_file_sha256: sha256 });
  if (error || typeof data !== 'string') throw new AdminListExportAuditError();
  return data;
}
