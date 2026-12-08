import * as fs from 'fs';
import * as path from 'path';
import * as verifiedpermissions from 'aws-cdk-lib/aws-verifiedpermissions';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import { Construct } from 'constructs';

export const POLICIES_DIR = path.join(__dirname, '../../policies');

/** policies/*.cedar を読み込む（ファイル名 = ポリシーの説明） */
export function loadPolicyFiles(dir = POLICIES_DIR): { name: string; statement: string }[] {
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.cedar'))
    .sort()
    .map((f) => ({ name: f.replace(/\.cedar$/, ''), statement: fs.readFileSync(path.join(dir, f), 'utf8') }));
}

/**
 * AVP が Cognito のグループから作るロールの ID は "<userPoolId>|<グループ名>"。
 * プール ID はデプロイするまで決まらないので、.cedar にはこの目印を書いて置き換える。
 */
export const USER_POOL_ID_PLACEHOLDER = '__USER_POOL_ID__';

export function bindUserPoolId(statement: string, userPoolId: string): string {
  return statement.split(USER_POOL_ID_PLACEHOLDER).join(userPoolId);
}

export interface AuthorizationProps {
  userPool: cognito.IUserPool;
  client: cognito.IUserPoolClient;
}

/**
 * Step 3: Amazon Verified Permissions（Cedar）
 *  - ポリシーストア（スキーマ付き / STRICT 検証）
 *  - Cognito をアイデンティティソースとして登録 → JWT をそのまま IsAuthorizedWithToken に渡せる
 *  - policies/*.cedar を 1 ファイル 1 ポリシーとして登録
 */
export class Authorization extends Construct {
  public readonly policyStore: verifiedpermissions.CfnPolicyStore;

  constructor(scope: Construct, id: string, props: AuthorizationProps) {
    super(scope, id);

    const schema = fs.readFileSync(path.join(POLICIES_DIR, 'schema.json'), 'utf8');

    this.policyStore = new verifiedpermissions.CfnPolicyStore(this, 'PolicyStore', {
      description: 'learn-cognito-saml',
      // STRICT: スキーマに合わないポリシー（属性名のタイポ等）は登録時点でエラーになる
      validationSettings: { mode: 'STRICT' },
      schema: { cedarJson: JSON.stringify(JSON.parse(schema)) },
    });

    new verifiedpermissions.CfnIdentitySource(this, 'CognitoIdentitySource', {
      policyStoreId: this.policyStore.attrPolicyStoreId,
      // トークンの sub → SaasApp::User::"<userPoolId>|<sub>"。
      // アクセストークンのクレームは User の属性ではなく context.token に入る
      principalEntityType: 'SaasApp::User',
      configuration: {
        cognitoUserPoolConfiguration: {
          userPoolArn: props.userPool.userPoolArn,
          clientIds: [props.client.userPoolClientId],
          // cognito:groups の各値 → SaasApp::Role::"<userPoolId>|<group>"、User はその Role の「メンバー」になる
          groupConfiguration: { groupEntityType: 'SaasApp::Role' },
        },
      },
    });

    for (const policy of loadPolicyFiles()) {
      new verifiedpermissions.CfnPolicy(this, `Policy-${policy.name}`, {
        policyStoreId: this.policyStore.attrPolicyStoreId,
        definition: { static: { description: policy.name, statement: bindUserPoolId(policy.statement, props.userPool.userPoolId) } },
      });
    }
  }
}
