/**
 * サンプル API: /documents/{id} の GET / PUT / DELETE
 *
 * 流れ:
 *   1. API Gateway の JWT オーソライザーが「署名・有効期限・client_id」を検証（= 認証）
 *   2. この Lambda が DynamoDB からドキュメント（リソースの属性）を取得
 *   3. Amazon Verified Permissions に「アクセストークン + アクション + リソース属性 + コンテキスト」を渡す（= 認可）
 *   4. ALLOW なら処理、DENY なら 403
 *
 * アプリコードには「誰が何をできるか」の if 文が一切ない。ルールはすべて policies/*.cedar にある。
 */
import type { APIGatewayProxyHandlerV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { IsAuthorizedWithTokenCommand, VerifiedPermissionsClient } from '@aws-sdk/client-verifiedpermissions';
import { buildRequestContext } from './context';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const avp = new VerifiedPermissionsClient({});
const TABLE_NAME = process.env.TABLE_NAME!;
const POLICY_STORE_ID = process.env.POLICY_STORE_ID!;
const NAMESPACE = 'SaasApp';

const ACTION_BY_METHOD: Record<string, string> = {
  GET: 'ReadDocument',
  PUT: 'UpdateDocument',
  DELETE: 'DeleteDocument',
};

interface DocumentItem {
  pk: string;
  sk: string;
  tenant_id: string;
  department: string;
  owner_sub: string;
  title: string;
  body: string;
}

const json = (statusCode: number, body: unknown): APIGatewayProxyResultV2 => ({
  statusCode,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body, null, 2),
});

export const handler: APIGatewayProxyHandlerV2WithJWTAuthorizer = async (event) => {
  const claims = event.requestContext.authorizer.jwt.claims;

  // GET /me : JWT にどんなクレームが入っているかを確認するための学習用エンドポイント
  if (event.routeKey === 'GET /me') {
    return json(200, { claims });
  }

  const method = event.requestContext.http.method;
  const action = ACTION_BY_METHOD[method];
  const documentId = event.pathParameters?.id;
  if (!action || !documentId) return json(400, { message: 'bad request' });

  // ドキュメントは「テナント横断」の単一テーブルに置き、テナントIDはアイテムの属性として持つ。
  // （あえて pk にテナントを入れていないのは、テナント越境の防止を AVP の forbid ポリシーに任せる様子を見るため。
  //   本番ではキー設計でもテナントを分けて二重に守るのが望ましい）
  const { Item } = await ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: { pk: `DOC#${documentId}`, sk: 'META' } }));
  const doc = Item as DocumentItem | undefined;
  if (!doc) return json(404, { message: 'not found' });

  const accessToken = (event.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  const context = buildRequestContext(new Date());

  const decision = await avp.send(
    new IsAuthorizedWithTokenCommand({
      policyStoreId: POLICY_STORE_ID,
      // principal はトークンから AVP が自動生成する（SaasApp::User::"<userPoolId>|<sub>"）
      // cognito:groups は SaasApp::Role の親エンティティになる
      accessToken,
      action: { actionType: `${NAMESPACE}::Action`, actionId: action },
      resource: { entityType: `${NAMESPACE}::Document`, entityId: documentId },
      context: {
        contextMap: {
          hour: { long: context.hour },
          is_weekday: { boolean: context.is_weekday },
        },
      },
      entities: {
        entityList: [
          {
            identifier: { entityType: `${NAMESPACE}::Document`, entityId: documentId },
            attributes: {
              tenant_id: { string: doc.tenant_id },
              department: { string: doc.department },
              owner_sub: { string: doc.owner_sub },
            },
          },
        ],
      },
    }),
  );

  // 学習用に判定理由をログとレスポンスに出す（本番ではレスポンスには出さないこと）
  const debug = {
    decision: decision.decision,
    determiningPolicies: decision.determiningPolicies?.map((p) => p.policyId),
    errors: decision.errors?.map((e) => e.errorDescription),
    context,
  };
  console.log(JSON.stringify({ action, documentId, sub: claims.sub, ...debug }));

  if (decision.decision !== 'ALLOW') return json(403, { message: 'forbidden', debug });

  switch (method) {
    case 'GET':
      return json(200, { document: { id: documentId, ...stripKeys(doc) }, debug });
    case 'PUT': {
      const body = JSON.parse(event.body ?? '{}') as { title?: string; body?: string };
      await ddb.send(
        new UpdateCommand({
          TableName: TABLE_NAME,
          Key: { pk: doc.pk, sk: doc.sk },
          UpdateExpression: 'SET title = :t, body = :b',
          ExpressionAttributeValues: { ':t': body.title ?? doc.title, ':b': body.body ?? doc.body },
        }),
      );
      return json(200, { message: 'updated', debug });
    }
    case 'DELETE':
      await ddb.send(new DeleteCommand({ TableName: TABLE_NAME, Key: { pk: doc.pk, sk: doc.sk } }));
      return json(200, { message: 'deleted', debug });
    default:
      return json(405, { message: 'method not allowed' });
  }
};

function stripKeys(doc: DocumentItem) {
  const { pk: _pk, sk: _sk, ...rest } = doc;
  return rest;
}
