/**
 * Step 4: 退職者のアクセス遮断を試す。
 *   npm run revoke -- --username CompanyA_alice@company-a.example
 *   npm run revoke -- --username <username> --disable
 *
 * 何が起きるか:
 *  - AdminUserGlobalSignOut: そのユーザーのリフレッシュトークンがすべて失効 → 次の更新でログアウト状態
 *  - 発行済みアクセストークンは、Cognito の API (GetUser 等) では即拒否されるが、
 *    API Gateway の JWT オーソライザーは署名と期限しか見ないので「期限切れまで」通ってしまう。
 *    → だからアクセストークンは 15 分程度に短くする（lib/constructs/auth.ts）
 *  - --disable: AdminDisableUser。SAML ユーザーは IdP 側で消されても Cognito 側には残るので、
 *    即時遮断したい場合は Cognito 側でも無効化する（または SCIM 等で連携する）
 */
import {
  AdminDisableUserCommand,
  AdminUserGlobalSignOutCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { arg, loadOutputs } from './outputs';

const o = loadOutputs();
const username = arg('username');
if (!username) throw new Error('--username を指定してください（Cognito コンソールの「ユーザー名」）');
const cognito = new CognitoIdentityProviderClient({ region: o.Region });

(async () => {
  await cognito.send(new AdminUserGlobalSignOutCommand({ UserPoolId: o.UserPoolId, Username: username }));
  console.log(`GlobalSignOut: ${username} のリフレッシュトークンを失効させました`);
  if (process.argv.includes('--disable')) {
    await cognito.send(new AdminDisableUserCommand({ UserPoolId: o.UserPoolId, Username: username }));
    console.log(`DisableUser: ${username} を無効化しました（次回ログインも不可）`);
  }
})();
