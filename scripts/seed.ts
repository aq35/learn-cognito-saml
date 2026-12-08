/**
 * DynamoDB に「IdP グループ → アプリロール」のマッピングと、サンプルドキュメントを入れる。
 *   npm run seed
 *   npm run seed -- --owner-sub <alice の sub>   # ReBAC（作成者ポリシー）を試すとき
 *
 * ★ ロールを増やす・付け替えるのはこのデータを変えるだけ。
 *   Cognito の設定もアプリのデプロイも不要で、次のトークン発行（ログイン/リフレッシュ）から反映される。
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { BatchWriteCommand, DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { arg, loadOutputs } from './outputs';

const o = loadOutputs();
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: o.Region }));
const ownerSub = arg('owner-sub') ?? 'nobody';

const roleMappings = [
  // tenant-a（ローカル IdP）。IdP のグループ名 → アプリのロール
  { tenant: 'tenant-a', idpGroup: 'SG-All-Employees', roles: ['member'] },
  { tenant: 'tenant-a', idpGroup: 'SG-Sales-Managers', roles: ['manager'] },
  { tenant: 'tenant-a', idpGroup: 'SG-IT-Admins', roles: ['admin'] },
  // tenant-b（Entra ID）。Entra は既定でグループの Object ID が来る
  { tenant: 'tenant-b', idpGroup: '00000000-0000-0000-0000-000000000001', roles: ['member'] },
];

const documents = [
  { id: 'doc-sales-1', tenant_id: 'tenant-a', department: 'sales', owner_sub: ownerSub, title: '営業 週次レポート' },
  { id: 'doc-eng-1', tenant_id: 'tenant-a', department: 'engineering', owner_sub: ownerSub, title: '設計書' },
  { id: 'doc-b-1', tenant_id: 'tenant-b', department: 'sales', owner_sub: 'someone-in-b', title: 'B社の機密' },
];

(async () => {
  const items = [
    ...roleMappings.map((m) => ({ pk: `TENANT#${m.tenant}`, sk: `IDPGROUP#${m.idpGroup}`, roles: m.roles })),
    ...documents.map(({ id, ...d }) => ({ pk: `DOC#${id}`, sk: 'META', body: 'lorem ipsum', ...d })),
  ];
  await ddb.send(
    new BatchWriteCommand({ RequestItems: { [o.TableName]: items.map((Item) => ({ PutRequest: { Item } })) } }),
  );
  console.log(`${items.length} 件を ${o.TableName} に書き込みました`);
})();
