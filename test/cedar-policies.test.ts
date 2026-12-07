/**
 * Cedar ポリシーのローカルテスト（AWS 不要）
 * AVP が内部でやっていること（トークン → principal エンティティ化）は test/authz-fixtures.ts で再現している。
 * ポリシーを変えたら、まずここでテスト → デプロイ、という流れにできるのが Cedar の強み。
 */
import * as cedar from '@cedar-policy/cedar-wasm/nodejs';
import { cedarAuthorize, DOCS, policies, schema, USERS } from './authz-fixtures';

test('全ポリシーが STRICT モードでスキーマに適合する（AVP の登録時チェックと同じ）', () => {
  const result = cedar.validate({ schema, policies: { staticPolicies: policies }, validationSettings: { mode: 'strict' } });
  expect(result.type).toBe('success');
  if (result.type === 'success') expect(result.validationErrors).toEqual([]);
});

test('admin でも他テナントは forbid で拒否され、決め手は forbid ポリシー', () => {
  const r = cedarAuthorize(USERS.carol, 'read', DOCS.otherTenantDoc);
  expect(r).toEqual({ decision: 'DENY', reasons: ['00-forbid-cross-tenant'] });
});

test('Cedar は「許可されたすべての permit」を理由として返す', () => {
  // alice は member/manager として 20 に該当（作成者ではないので 40 は該当しない）
  expect(cedarAuthorize(USERS.alice, 'read', DOCS.salesDoc).reasons).toEqual(['20-permit-read-same-department']);
  // carol は admin なので 10、さらに member だが engineering なので salesDoc に 20 は当たらない
  expect(cedarAuthorize(USERS.carol, 'read', DOCS.salesDoc).reasons).toEqual(['10-permit-admin-all']);
});
