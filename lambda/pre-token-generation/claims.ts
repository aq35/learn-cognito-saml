/**
 * Pre Token Generation の「純粋なロジック」部分。
 * AWS SDK を一切触らないので、jest でそのままテストできる（test/claims.test.ts）。
 */

export interface UserAttributes {
  [key: string]: string | undefined;
}

export interface ClaimsInput {
  attributes: UserAttributes;
  /** Cognito の IdP 名 → tenantId（config/tenants.ts から生成） */
  tenantByProvider: Record<string, string>;
  /** Cognito グループに直接所属している分（管理者が手で付けたロールなど） */
  cognitoGroups: string[];
  /** IdP グループ → アプリロール の対応（DynamoDB から引いたもの） */
  rolesByIdpGroup: Record<string, string[]>;
}

export interface ClaimsOutput {
  tenantId: string;
  roles: string[];
  /** ID トークン・アクセストークン両方に入れるカスタムクレーム */
  claims: Record<string, string>;
}

/** Cognito の identities 属性（JSON文字列）から、どの IdP 経由のログインかを取り出す */
export function getProviderName(attributes: UserAttributes): string | undefined {
  const raw = attributes['identities'];
  if (!raw) return undefined; // ネイティブユーザー（ID/パスワード）
  try {
    const identities = JSON.parse(raw) as Array<{ providerName?: string }>;
    return identities[0]?.providerName;
  } catch {
    return undefined;
  }
}

/**
 * SAML の複数値属性は、Cognito のカスタム属性に入ると 1 本の文字列になる。
 * 実際に見かける形式: "[g1, g2]" / "g1,g2" / "g1"
 */
export function parseMultiValue(value: string | undefined): string[] {
  if (!value) return [];
  const trimmed = value.trim().replace(/^\[/, '').replace(/\]$/, '');
  return trimmed
    .split(',')
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
}

export class TenantResolutionError extends Error {}

/**
 * tenantId の決定。
 * - SAML ユーザー: IdP 名から決める（IdP の属性は信用しない）
 * - ネイティブユーザー: 管理者だけが書ける custom:tenant_id を使う（検証・運用者用）
 * どちらでも決まらなければ例外 → Cognito はトークンを発行しない（fail closed）
 */
export function resolveTenantId(
  attributes: UserAttributes,
  tenantByProvider: Record<string, string>,
): string {
  const provider = getProviderName(attributes);
  if (provider) {
    const tenantId = tenantByProvider[provider];
    if (!tenantId) throw new TenantResolutionError(`Unknown identity provider: ${provider}`);
    return tenantId;
  }
  const tenantId = attributes['custom:tenant_id'];
  if (!tenantId) throw new TenantResolutionError('Native user without custom:tenant_id');
  return tenantId;
}

export function buildClaims(input: ClaimsInput): ClaimsOutput {
  const { attributes } = input;
  const tenantId = resolveTenantId(attributes, input.tenantByProvider);

  const idpGroups = parseMultiValue(attributes['custom:idp_groups']);
  const mappedRoles = idpGroups.flatMap((g) => input.rolesByIdpGroup[g] ?? []);
  // 重複排除 + 安定した順序（JWT の差分を見やすくするため）
  const roles = [...new Set([...input.cognitoGroups, ...mappedRoles])].sort();

  const claims: Record<string, string> = {
    tenant_id: tenantId,
    department: attributes['custom:department'] ?? '',
    job_title: attributes['custom:job_title'] ?? '',
  };

  return { tenantId, roles, claims };
}

/** ID トークンから消すクレーム。IdP グループ（大量の GUID）は JWT 肥大化の元なので入れない */
export const ID_TOKEN_CLAIMS_TO_SUPPRESS = ['custom:idp_groups', 'custom:tenant_id'];
