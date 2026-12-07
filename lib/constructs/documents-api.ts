import * as path from 'path';
import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as verifiedpermissions from 'aws-cdk-lib/aws-verifiedpermissions';
import { Construct } from 'constructs';

export interface DocumentsApiProps {
  userPool: cognito.IUserPool;
  client: cognito.IUserPoolClient;
  table: dynamodb.ITable;
  policyStore: verifiedpermissions.CfnPolicyStore;
}

/**
 * Step 3: 認可を AVP に任せるサンプル API（HTTP API + Lambda）
 *   認証 = API Gateway の JWT オーソライザー（署名・期限・client_id の検証）
 *   認可 = Lambda から Verified Permissions に問い合わせ
 */
export class DocumentsApi extends Construct {
  public readonly api: apigwv2.HttpApi;

  constructor(scope: Construct, id: string, props: DocumentsApiProps) {
    super(scope, id);

    const fn = new nodejs.NodejsFunction(this, 'Handler', {
      entry: path.join(__dirname, '../../lambda/documents-api/index.ts'),
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      timeout: Duration.seconds(10),
      memorySize: 256,
      environment: {
        TABLE_NAME: props.table.tableName,
        POLICY_STORE_ID: props.policyStore.attrPolicyStoreId,
      },
      logGroup: new logs.LogGroup(this, 'HandlerLogs', {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });
    props.table.grantReadWriteData(fn);
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['verifiedpermissions:IsAuthorizedWithToken'],
        resources: [props.policyStore.attrArn],
      }),
    );

    const region = Stack.of(this).region;
    const authorizer = new HttpJwtAuthorizer(
      'CognitoJwt',
      `https://cognito-idp.${region}.amazonaws.com/${props.userPool.userPoolId}`,
      // アクセストークンには aud が無いが、HTTP API の JWT オーソライザーは client_id も見てくれる
      { jwtAudience: [props.client.userPoolClientId] },
    );

    this.api = new apigwv2.HttpApi(this, 'Api', {
      apiName: 'learn-cognito-saml-documents',
      defaultAuthorizer: authorizer,
      corsPreflight: {
        allowOrigins: ['http://localhost:3000'],
        allowHeaders: ['authorization', 'content-type'],
        allowMethods: [apigwv2.CorsHttpMethod.ANY],
      },
    });
    const integration = new HttpLambdaIntegration('DocumentsIntegration', fn);
    this.api.addRoutes({ path: '/me', methods: [apigwv2.HttpMethod.GET], integration });
    // パターンA: Verified Permissions で認可 / パターンB: アプリ内の CASL で認可（同じ Lambda、同じルール）
    for (const path of ['/documents/{id}', '/casl/documents/{id}']) {
      this.api.addRoutes({
        path,
        methods: [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.PUT, apigwv2.HttpMethod.DELETE],
        integration,
      });
    }
  }
}
