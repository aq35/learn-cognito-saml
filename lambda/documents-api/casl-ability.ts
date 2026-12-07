/**
 * パターンB: アプリ側の認可ライブラリ CASL で、policies/*.cedar と「同じルール」を書いた版。
 *
 * AVP 版との違い（README の比較表も参照）:
 *  - ルールは TypeScript のコード。変更 = アプリの再デプロイ
 *  - AWS への問い合わせが無いので速い・安い・ローカルで完結
 *  - 「時間帯」のようなコンテキスト条件は、ルールを足すかどうかを JS の if で決める
 *  - forbid（cannot）が勝つのは「後に書いたルールが優先」という CASL の順序規則による。
 *    Cedar のように言語仕様として forbid が常に勝つわけではないので、書く順番に注意
 *
 * 各ルールの .because() には、対応する Cedar ポリシーのファイル名を入れてある。
 */
import { AbilityBuilder, createMongoAbility, MongoAbility, subject } from '@casl/ability';
import type { RequestContext } from './context';

export type Action = 'read' | 'update' | 'delete' | 'manage';

export interface DocumentAttrs {
  id: string;
  tenant_id: string;
  department: string;
  owner_sub: string;
}

/** JWT（Pre Token Generation Lambda で注入したクレーム）から作るユーザー情報 */
export interface AuthUser {
  sub: string;
  tenant_id: string;
  department: string;
  roles: string[];
}

export type AppAbility = MongoAbility<[Action, 'Document' | ({ __caslSubjectType__: 'Document' } & DocumentAttrs)]>;

export function defineAbilityFor(user: AuthUser, context: RequestContext): AppAbility {
  const { can, cannot, build } = new AbilityBuilder<AppAbility>(createMongoAbility);
  const has = (role: string) => user.roles.includes(role);

  // 10-permit-admin-all（RBAC）
  if (has('admin')) {
    can('manage', 'Document').because('10-permit-admin-all');
  }

  // 20-permit-read-same-department（ABAC）
  if (has('member') || has('manager')) {
    can('read', 'Document', { department: user.department }).because('20-permit-read-same-department');
  }

  // 30-permit-manager-update-business-hours（ABAC + コンテキスト）
  // ★ Cedar ではポリシーの中に時間条件が書けるが、CASL では「ルールを追加するか」を JS で判断する
  const isBusinessHours = context.is_weekday && context.hour >= 9 && context.hour < 18;
  if (has('manager') && isBusinessHours) {
    can('update', 'Document', { department: user.department }).because('30-permit-manager-update-business-hours');
  }

  // 40-permit-owner（ReBAC）
  can(['read', 'update'], 'Document', { owner_sub: user.sub }).because('40-permit-owner');

  // 00-forbid-cross-tenant（テナント分離）
  // ★ CASL は「後に定義したルールが優先」。cannot は必ず最後に書く（Cedar の forbid と違い順序依存）
  cannot('manage', 'Document', { tenant_id: { $ne: user.tenant_id } }).because('00-forbid-cross-tenant');

  return build();
}

export interface CaslDecision {
  decision: 'ALLOW' | 'DENY';
  /** 判定を決めたルール（= 対応する Cedar ポリシー名）。どのルールにも当たらなければ undefined */
  determiningRule?: string;
}

export function authorizeWithCasl(
  user: AuthUser,
  action: Exclude<Action, 'manage'>,
  doc: DocumentAttrs,
  context: RequestContext,
): CaslDecision {
  const ability = defineAbilityFor(user, context);
  const target = subject('Document', { ...doc });
  const rule = ability.relevantRuleFor(action, target);
  return {
    decision: ability.can(action, target) ? 'ALLOW' : 'DENY',
    determiningRule: rule?.reason,
  };
}

/**
 * API Gateway（HTTP API）の JWT オーソライザーが渡すクレームから AuthUser を作る。
 * ★ 罠: HTTP API は配列クレームを "[manager member]" という「文字列」にして渡してくる
 */
export function userFromJwtClaims(claims: Record<string, string | number | boolean | string[]>): AuthUser {
  const rawGroups = claims['cognito:groups'];
  const roles = Array.isArray(rawGroups)
    ? rawGroups
    : String(rawGroups ?? '')
        .replace(/^\[|\]$/g, '')
        .split(/[\s,]+/)
        .filter(Boolean);
  return {
    sub: String(claims.sub ?? ''),
    tenant_id: String(claims.tenant_id ?? ''),
    department: String(claims.department ?? ''),
    roles,
  };
}
