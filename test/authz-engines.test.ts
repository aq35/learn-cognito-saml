/**
 * パターンA（Cedar / AVP）とパターンB（CASL）に「同じシナリオ」を流す。
 * 1) 仕様のシナリオ表を両エンジンで検証
 * 2) ユーザー × アクション × ドキュメント × 時間帯 の全組み合わせで、両者の判定が一致することを検証
 */
import { ActionName, BUSINESS_HOURS, CONTEXTS, DOCS, ENGINES, NIGHT, USERS, WEEKEND } from './authz-fixtures';
import { userFromJwtClaims } from '../lambda/documents-api/casl-ability';

type Row = [string, keyof typeof USERS, ActionName, keyof typeof DOCS, typeof BUSINESS_HOURS, 'ALLOW' | 'DENY'];

const SCENARIOS: Row[] = [
  ['member は自部署を読める', 'bob', 'read', 'salesDoc', BUSINESS_HOURS, 'ALLOW'],
  ['member は他部署を読めない', 'bob', 'read', 'engDoc', BUSINESS_HOURS, 'DENY'],
  ['member は編集できない', 'bob', 'update', 'salesDoc', BUSINESS_HOURS, 'DENY'],
  ['manager は平日日中に自部署を編集できる', 'alice', 'update', 'salesDoc', BUSINESS_HOURS, 'ALLOW'],
  ['manager は夜は編集できない', 'alice', 'update', 'salesDoc', NIGHT, 'DENY'],
  ['manager は週末は編集できない', 'alice', 'update', 'salesDoc', WEEKEND, 'DENY'],
  ['manager は他部署を編集できない', 'alice', 'update', 'engDoc', BUSINESS_HOURS, 'DENY'],
  ['admin は削除できる', 'carol', 'delete', 'salesDoc', BUSINESS_HOURS, 'ALLOW'],
  ['admin は夜でも編集できる', 'carol', 'update', 'salesDoc', NIGHT, 'ALLOW'],
  ['ロール無しは読めない', 'dave', 'read', 'salesDoc', BUSINESS_HOURS, 'DENY'],
  ['作成者は夜でも自分のものを編集できる（ReBAC）', 'dave', 'update', 'engDoc', NIGHT, 'ALLOW'],
  ['作成者でも削除はできない', 'dave', 'delete', 'engDoc', BUSINESS_HOURS, 'DENY'],
  ['admin でも他テナントは読めない', 'carol', 'read', 'otherTenantDoc', BUSINESS_HOURS, 'DENY'],
  ['他テナントの作成者でも読めない', 'alice', 'read', 'otherTenantDoc', BUSINESS_HOURS, 'DENY'],
];

describe.each(Object.entries(ENGINES))('%s', (_engine, authorize) => {
  test.each(SCENARIOS)('%s', (_title, user, action, doc, context, expected) => {
    expect(authorize(USERS[user], action, DOCS[doc], context).decision).toBe(expected);
  });
});

test('全組み合わせで Cedar と CASL の判定が一致する', () => {
  const mismatches: string[] = [];
  let count = 0;
  for (const [u, user] of Object.entries(USERS))
    for (const action of ['read', 'update', 'delete'] as ActionName[])
      for (const [d, doc] of Object.entries(DOCS))
        for (const [c, context] of Object.entries(CONTEXTS)) {
          count++;
          const a = ENGINES.cedar(user, action, doc, context).decision;
          const b = ENGINES.casl(user, action, doc, context).decision;
          if (a !== b) mismatches.push(`${u} ${action} ${d} ${c}: cedar=${a} casl=${b}`);
        }
  expect(count).toBe(4 * 3 * 3 * 3);
  expect(mismatches).toEqual([]);
});

test('テナント越境は CASL でも cannot ルールが決め手になる', () => {
  expect(ENGINES.casl(USERS.carol, 'read', DOCS.otherTenantDoc).reasons).toEqual(['00-forbid-cross-tenant']);
});

describe('userFromJwtClaims', () => {
  test('HTTP API は配列クレームを "[a b]" 形式の文字列で渡してくる', () => {
    const user = userFromJwtClaims({ sub: 's', tenant_id: 't', department: 'd', 'cognito:groups': '[manager member]' });
    expect(user.roles).toEqual(['manager', 'member']);
  });
  test('クレームが無ければロールは空（fail closed）', () => {
    expect(userFromJwtClaims({ sub: 's' }).roles).toEqual([]);
  });
});

test('【罠】CASL は順序依存: cannot を先に書くと、後の can に上書きされてテナント越境できてしまう', () => {
  // Cedar では forbid と permit の順序は関係ない（forbid が常に勝つ）。CASL は「後勝ち」
  const { AbilityBuilder, createMongoAbility, subject } = require('@casl/ability');
  const { can, cannot, build } = new AbilityBuilder(createMongoAbility);
  cannot('manage', 'Document', { tenant_id: { $ne: 'tenant-a' } }); // ← 先に書いてしまった
  can('manage', 'Document'); // admin
  const wrong = build();
  expect(wrong.can('read', subject('Document', { ...DOCS.otherTenantDoc }))).toBe(true); // 越境できてしまう！
});
