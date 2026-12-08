/**
 * Pre Token Generation Lambda（V2 トリガー）
 *
 * Cognito が JWT を発行する直前に呼ばれ、クレームとグループを書き換える。
 * - ログイン時だけでなく、リフレッシュトークンでの更新時（TokenGeneration_RefreshTokens）にも呼ばれる。
 *   → 「DB のロールを変えたら、次のトークン更新（最大でアクセストークンの有効期限後）で反映」になる。
 * - V2 でアクセストークンをカスタマイズするには、ユーザープールの機能プランが Essentials 以上必要。
 */
import type { PreTokenGenerationV2TriggerHandler } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { BatchGetCommand, DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { buildClaims, ID_TOKEN_CLAIMS_TO_SUPPRESS, parseMultiValue, resolveTenantId } from './claims';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const TABLE_NAME = process.env.TABLE_NAME!;
const TENANT_BY_PROVIDER: Record<string, string> = JSON.parse(process.env.TENANT_BY_PROVIDER ?? '{}');

/**
 * DynamoDB から「IdP グループ → アプリロール」の対応を引く。
 *   PK = TENANT#<tenantId>, SK = IDPGROUP#<IdPのグループ名 or ObjectID>, roles = ["manager", ...]
 * テナントごとにマッピングを持つので、A社の "admins" と B社の "admins" は別物として扱える。
 */
async function loadRoleMappings(tenantId: string, idpGroups: string[]): Promise<Record<string, string[]>> {
  if (idpGroups.length === 0) return {};
  const result: Record<string, string[]> = {};
  // BatchGet は 1 回 100 件まで
  for (let i = 0; i < idpGroups.length; i += 100) {
    const chunk = idpGroups.slice(i, i + 100);
    const res = await ddb.send(
      new BatchGetCommand({
        RequestItems: {
          [TABLE_NAME]: {
            Keys: chunk.map((g) => ({ pk: `TENANT#${tenantId}`, sk: `IDPGROUP#${g}` })),
          },
        },
      }),
    );
    for (const item of res.Responses?.[TABLE_NAME] ?? []) {
      const group = String(item.sk).replace(/^IDPGROUP#/, '');
      result[group] = (item.roles as string[]) ?? [];
    }
  }
  return result;
}

export const handler: PreTokenGenerationV2TriggerHandler = async (event) => {
  const attributes = event.request.userAttributes;
  console.log(JSON.stringify({ triggerSource: event.triggerSource, userName: event.userName }));

  // tenantId が決まらない場合はここで throw → ログイン失敗（fail closed）
  const tenantId = resolveTenantId(attributes, TENANT_BY_PROVIDER);
  const idpGroups = parseMultiValue(attributes['custom:idp_groups']);
  const rolesByIdpGroup = await loadRoleMappings(tenantId, idpGroups);

  const { roles, claims } = buildClaims({
    attributes,
    tenantByProvider: TENANT_BY_PROVIDER,
    cognitoGroups: event.request.groupConfiguration.groupsToOverride ?? [],
    rolesByIdpGroup,
  });

  event.response = {
    claimsAndScopeOverrideDetails: {
      idTokenGeneration: {
        claimsToAddOrOverride: claims,
        claimsToSuppress: ID_TOKEN_CLAIMS_TO_SUPPRESS,
      },
      accessTokenGeneration: {
        // Verified Permissions にはアクセストークンを渡すので、こちらにも入れる
        claimsToAddOrOverride: claims,
      },
      groupOverrideDetails: {
        // cognito:groups クレームを丸ごと置き換える。
        // Cognito 側にグループを事前作成しなくても、トークン上は「ロール」として振る舞う。
        groupsToOverride: roles,
      },
    },
  };
  return event;
};
