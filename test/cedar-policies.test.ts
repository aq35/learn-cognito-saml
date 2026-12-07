/**
 * Cedar ポリシーのローカルテスト（AWS 不要）
 *
 * Verified Permissions が内部でやっていることを再現する:
 *   アクセストークン → principal エンティティ SaasApp::User::"<userPoolId>|<sub>"
 *     - クレーム（sub, tenant_id, department） → 属性
 *     - cognito:groups → 親エンティティ SaasApp::Role::"<group>"
 *
 * ポリシーを変えたら、まずここでテスト → デプロイ、という流れにできるのが Cedar の強み。
 */
import * as fs from 'fs';
import * as path from 'path';
import * as cedar from '@cedar-policy/cedar-wasm/nodejs';
import { loadPolicyFiles, POLICIES_DIR } from '../lib/constructs/authorization';

const schema = JSON.parse(fs.readFileSync(path.join(POLICIES_DIR, 'schema.json'), 'utf8'));
const policies = Object.fromEntries(loadPolicyFiles().map((p) => [p.name, p.statement]));

const POOL = 'ap-northeast-1_XXXX';

interface TokenLike {
  sub: string;
  tenant_id: string;
  department: string;
  groups: string[];
}
interface Doc {
  id: string;
  tenant_id: string;
  department: string;
  owner_sub: string;
}

const BUSINESS_HOURS = { hour: 10, is_weekday: true };
const NIGHT = { hour: 22, is_weekday: true };
const WEEKEND = { hour: 10, is_weekday: false };

function authorize(
  user: TokenLike,
  action: 'ReadDocument' | 'UpdateDocument' | 'DeleteDocument',
  doc: Doc,
  context = BUSINESS_HOURS,
) {
  const principal = { type: 'SaasApp::User', id: `${POOL}|${user.sub}` };
  const result = cedar.isAuthorized({
    principal,
    action: { type: 'SaasApp::Action', id: action },
    resource: { type: 'SaasApp::Document', id: doc.id },
    context,
    schema,
    validateRequest: true,
    policies: { staticPolicies: policies },
    entities: [
      {
        uid: principal,
        attrs: { sub: user.sub, tenant_id: user.tenant_id, department: user.department },
        parents: user.groups.map((g) => ({ type: 'SaasApp::Role', id: g })),
      },
      ...user.groups.map((g) => ({ uid: { type: 'SaasApp::Role', id: g }, attrs: {}, parents: [] })),
      {
        uid: { type: 'SaasApp::Document', id: doc.id },
        attrs: { tenant_id: doc.tenant_id, department: doc.department, owner_sub: doc.owner_sub },
        parents: [],
      },
    ],
  });
  if (result.type !== 'success') throw new Error(JSON.stringify(result.errors));
  return {
    decision: result.response.decision,
    reason: result.response.diagnostics.reason,
  };
}

// local-idp/authsources.php のユーザー + seed のマッピングを適用した後のトークン相当
const alice: TokenLike = { sub: 'alice', tenant_id: 'tenant-a', department: 'sales', groups: ['manager', 'member'] };
const bob: TokenLike = { sub: 'bob', tenant_id: 'tenant-a', department: 'sales', groups: ['member'] };
const carol: TokenLike = { sub: 'carol', tenant_id: 'tenant-a', department: 'engineering', groups: ['admin', 'member'] };
const dave: TokenLike = { sub: 'dave', tenant_id: 'tenant-a', department: 'engineering', groups: [] };

const salesDoc: Doc = { id: 'doc-sales-1', tenant_id: 'tenant-a', department: 'sales', owner_sub: 'nobody' };
const engDoc: Doc = { id: 'doc-eng-1', tenant_id: 'tenant-a', department: 'engineering', owner_sub: 'dave' };
const otherTenantDoc: Doc = { id: 'doc-b-1', tenant_id: 'tenant-b', department: 'sales', owner_sub: 'alice' };

describe('スキーマ検証', () => {
  test('全ポリシーが STRICT モードでスキーマに適合する（AVP の登録時チェックと同じ）', () => {
    const result = cedar.validate({
      schema,
      policies: { staticPolicies: policies },
      validationSettings: { mode: 'strict' },
    });
    expect(result.type).toBe('success');
    if (result.type === 'success') expect(result.validationErrors).toEqual([]);
  });
});

describe('RBAC / ABAC / ReBAC', () => {
  test('member は自部署を読める / 他部署は読めない', () => {
    expect(authorize(bob, 'ReadDocument', salesDoc).decision).toBe('allow');
    expect(authorize(bob, 'ReadDocument', engDoc).decision).toBe('deny');
  });

  test('member は編集できない', () => {
    expect(authorize(bob, 'UpdateDocument', salesDoc).decision).toBe('deny');
  });

  test('manager は自部署を平日日中だけ編集できる（コンテキスト条件）', () => {
    expect(authorize(alice, 'UpdateDocument', salesDoc, BUSINESS_HOURS).decision).toBe('allow');
    expect(authorize(alice, 'UpdateDocument', salesDoc, NIGHT).decision).toBe('deny');
    expect(authorize(alice, 'UpdateDocument', salesDoc, WEEKEND).decision).toBe('deny');
    expect(authorize(alice, 'UpdateDocument', engDoc).decision).toBe('deny');
  });

  test('admin は自テナント内なら何でもできる', () => {
    expect(authorize(carol, 'DeleteDocument', salesDoc).decision).toBe('allow');
    expect(authorize(carol, 'UpdateDocument', salesDoc, NIGHT).decision).toBe('allow');
  });

  test('ロールが無いユーザーは基本何もできないが、自分が作成者なら読み書きできる（ReBAC）', () => {
    expect(authorize(dave, 'ReadDocument', salesDoc).decision).toBe('deny');
    expect(authorize(dave, 'UpdateDocument', engDoc, NIGHT).decision).toBe('allow');
    expect(authorize(dave, 'DeleteDocument', engDoc).decision).toBe('deny');
  });
});

describe('テナント分離', () => {
  test('admin でも、作成者でも、他テナントのリソースには触れない（forbid が勝つ）', () => {
    const asAdmin = authorize(carol, 'ReadDocument', otherTenantDoc);
    expect(asAdmin.decision).toBe('deny');
    // forbid ポリシーが決定理由になっている
    expect(asAdmin.reason).toContain('00-forbid-cross-tenant');

    expect(authorize(alice, 'ReadDocument', otherTenantDoc).decision).toBe('deny'); // owner_sub = alice でも不可
  });
});
