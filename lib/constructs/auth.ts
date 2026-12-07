import * as fs from 'fs';
import * as path from 'path';
import { Annotations, Duration, RemovalPolicy } from 'aws-cdk-lib';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';
import type { TenantConfig } from '../../config/tenants';

export interface AuthProps {
  tenants: TenantConfig[];
  /** IdP グループ → ロールのマッピングを置くテーブル */
  table: dynamodb.ITable;
  /** Hosted UI のドメインプレフィックス（リージョン内で一意） */
  domainPrefix: string;
  callbackUrls: string[];
  logoutUrls: string[];
}

/**
 * Step 1: SAML 連携の認証基盤
 * Step 2: カスタム属性 + 属性マッピング + Pre Token Generation Lambda (V2)
 * Step 4: Home Realm Discovery（IdP 識別子）+ トークン失効
 */
export class Auth extends Construct {
  public readonly userPool: cognito.UserPool;
  public readonly client: cognito.UserPoolClient;
  public readonly domain: cognito.UserPoolDomain;
  public readonly providerNames: string[];

  constructor(scope: Construct, id: string, props: AuthProps) {
    super(scope, id);

    // ---------------------------------------------------------------
    // Step 2-① Pre Token Generation Lambda
    // ---------------------------------------------------------------
    const enabledTenants = props.tenants.filter((t) => this.isTenantDeployable(t));
    const tenantByProvider = Object.fromEntries(props.tenants.map((t) => [t.providerName, t.tenantId]));

    const preTokenFn = new nodejs.NodejsFunction(this, 'PreTokenGenerationFn', {
      entry: path.join(__dirname, '../../lambda/pre-token-generation/index.ts'),
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      // Cognito トリガーは 5 秒でタイムアウトする（Lambda 側をそれ以上にしても意味がない）
      timeout: Duration.seconds(5),
      memorySize: 256,
      environment: {
        TABLE_NAME: props.table.tableName,
        TENANT_BY_PROVIDER: JSON.stringify(tenantByProvider),
      },
      logGroup: new logs.LogGroup(this, 'PreTokenGenerationLogs', {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });
    props.table.grantReadData(preTokenFn);

    // ---------------------------------------------------------------
    // Step 1 / 2 ユーザープール
    // ---------------------------------------------------------------
    this.userPool = new cognito.UserPool(this, 'UserPool', {
      userPoolName: 'learn-cognito-saml',
      // V2 トリガーで「アクセストークン」をカスタマイズするには Essentials 以上が必要（Lite は ID トークンのみ）
      featurePlan: cognito.FeaturePlan.ESSENTIALS,
      // BtoB SaaS では自己サインアップは基本オフ。ユーザーは IdP から来るか、管理者が作る
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      standardAttributes: { email: { required: true, mutable: true } },
      customAttributes: {
        // ★ SAML でマッピングするカスタム属性は mutable: true 必須
        //   （ログインのたびに IdP の値で上書きされるため。false だと 2 回目以降のログインが失敗する）
        tenant_id: new cognito.StringAttribute({ mutable: true, maxLen: 64 }),
        department: new cognito.StringAttribute({ mutable: true, maxLen: 256 }),
        job_title: new cognito.StringAttribute({ mutable: true, maxLen: 256 }),
        // グループは複数値。カスタム属性は最大 2048 文字なので、Entra の GUID だと約 50 個が限界。
        // それ以上来る企業には「アプリに割り当てたグループのみ送る」設定を依頼するのが定石
        idp_groups: new cognito.StringAttribute({ mutable: true, maxLen: 2048 }),
      },
      accountRecovery: cognito.AccountRecovery.NONE,
      removalPolicy: RemovalPolicy.DESTROY, // 学習用。本番では RETAIN
    });
    this.userPool.addTrigger(
      cognito.UserPoolOperation.PRE_TOKEN_GENERATION_CONFIG,
      preTokenFn,
      cognito.LambdaVersion.V2_0,
    );

    this.domain = this.userPool.addDomain('Domain', {
      cognitoDomain: { domainPrefix: props.domainPrefix },
    });

    // ---------------------------------------------------------------
    // Step 1 SAML IdP（テナントごと） + Step 4 Home Realm Discovery
    // ---------------------------------------------------------------
    const idps = enabledTenants.map(
      (tenant) =>
        new cognito.UserPoolIdentityProviderSaml(this, `Saml${tenant.providerName}`, {
          userPool: this.userPool,
          name: tenant.providerName,
          metadata:
            tenant.metadata.type === 'url'
              ? cognito.UserPoolIdentityProviderSamlMetadata.url(tenant.metadata.url)
              : cognito.UserPoolIdentityProviderSamlMetadata.file(
                  fs.readFileSync(path.resolve(tenant.metadata.path), 'utf8'),
                ),
          // ★ Home Realm Discovery:
          //   ログイン画面でメールアドレスを入れると、ドメイン部分でこの IdP に自動リダイレクトされる。
          //   /oauth2/authorize?idp_identifier=company-a.example でも直接指定できる
          identifiers: tenant.emailDomains,
          // Step 2: SAML 属性 → Cognito 属性
          // tenant_id はマッピングしない（IdP 名から Lambda で決める。IdP の申告を信用しない）
          attributeMapping: {
            email: cognito.ProviderAttribute.other(tenant.attributes.email),
            // ★ CDK の custom はキーがそのまま CFn に渡るので "custom:" プレフィックスが必要
            custom: {
              'custom:department': cognito.ProviderAttribute.other(tenant.attributes.department),
              'custom:job_title': cognito.ProviderAttribute.other(tenant.attributes.jobTitle),
              'custom:idp_groups': cognito.ProviderAttribute.other(tenant.attributes.groups),
            },
          },
          idpSignout: false,
        }),
    );
    this.providerNames = enabledTenants.map((t) => t.providerName);

    // ---------------------------------------------------------------
    // アプリクライアント + Step 4 トークン失効
    // ---------------------------------------------------------------
    const standardRead = { email: true, emailVerified: true };
    this.client = this.userPool.addClient('AppClient', {
      userPoolClientName: 'learn-app',
      generateSecret: false, // SPA / CLI 想定。PKCE を使う
      authFlows: { user: false, userPassword: false, userSrp: true, adminUserPassword: false },
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls: props.callbackUrls,
        logoutUrls: props.logoutUrls,
      },
      supportedIdentityProviders: [
        ...this.providerNames.map((name) => cognito.UserPoolClientIdentityProvider.custom(name)),
        // 運用者・検証用のネイティブユーザー。本番で SSO 強制するなら外す
        cognito.UserPoolClientIdentityProvider.COGNITO,
      ],
      // ★ 退職者対策: アクセストークンは短く。失効は「次のリフレッシュ時」に効く
      accessTokenValidity: Duration.minutes(15),
      idTokenValidity: Duration.minutes(15),
      refreshTokenValidity: Duration.hours(8),
      enableTokenRevocation: true, // RevokeToken / GlobalSignOut を有効に
      preventUserExistenceErrors: true,
      readAttributes: new cognito.ClientAttributes()
        .withStandardAttributes(standardRead)
        .withCustomAttributes('tenant_id', 'department', 'job_title', 'idp_groups'),
      // ★ SAML でマッピングする属性はクライアントに「書き込み権限」が必要（無いとログイン時エラー）。
      //   逆に tenant_id は書き込み不可 → ユーザー自身が UpdateUserAttributes で書き換えられない
      writeAttributes: new cognito.ClientAttributes()
        .withStandardAttributes({ email: true })
        .withCustomAttributes('department', 'job_title', 'idp_groups'),
    });
    // IdP が先に作られていないとクライアント作成が失敗する
    idps.forEach((idp) => this.client.node.addDependency(idp));
  }

  private isTenantDeployable(tenant: TenantConfig): boolean {
    if (!tenant.enabled) return false;
    if (tenant.metadata.type === 'file' && !fs.existsSync(path.resolve(tenant.metadata.path))) {
      Annotations.of(this).addWarningV2(
        `learn:missing-metadata-${tenant.providerName}`,
        `${tenant.providerName}: ${tenant.metadata.path} が無いので SAML IdP を作成しません。` +
          `README の Step 1 に従って npm run idp:metadata を実行してから再デプロイしてください。`,
      );
      return false;
    }
    return true;
  }
}
