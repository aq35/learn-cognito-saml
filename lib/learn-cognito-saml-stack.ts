import { CfnOutput, RemovalPolicy, Stack, StackProps } from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import { Construct } from 'constructs';
import type { TenantConfig } from '../config/tenants';
import { Auth } from './constructs/auth';
import { Authorization } from './constructs/authorization';
import { DocumentsApi } from './constructs/documents-api';

export interface LearnCognitoSamlStackProps extends StackProps {
  tenants: TenantConfig[];
  domainPrefix: string;
}

export class LearnCognitoSamlStack extends Stack {
  constructor(scope: Construct, id: string, props: LearnCognitoSamlStackProps) {
    super(scope, id, props);

    // シングルテーブル: IdPグループ→ロールのマッピング（TENANT#..）と、サンプルドキュメント（DOC#..）
    const table = new dynamodb.TableV2(this, 'AppTable', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // Step 1, 2, 4
    const auth = new Auth(this, 'Auth', {
      tenants: props.tenants,
      table,
      domainPrefix: props.domainPrefix,
      callbackUrls: ['http://localhost:3000/callback'],
      logoutUrls: ['http://localhost:3000/'],
    });

    // Step 3
    const authz = new Authorization(this, 'Authorization', { userPool: auth.userPool, client: auth.client });
    const api = new DocumentsApi(this, 'DocumentsApi', {
      userPool: auth.userPool,
      client: auth.client,
      table,
      policyStore: authz.policyStore,
    });

    // scripts/ から使う値。cdk deploy --outputs-file cdk-outputs.json で書き出す
    new CfnOutput(this, 'Region', { value: this.region });
    new CfnOutput(this, 'UserPoolId', { value: auth.userPool.userPoolId });
    new CfnOutput(this, 'UserPoolClientId', { value: auth.client.userPoolClientId });
    new CfnOutput(this, 'HostedUiBaseUrl', { value: auth.domain.baseUrl() });
    new CfnOutput(this, 'SamlEntityId', { value: `urn:amazon:cognito:sp:${auth.userPool.userPoolId}` });
    new CfnOutput(this, 'SamlAcsUrl', { value: `${auth.domain.baseUrl()}/saml2/idpresponse` });
    new CfnOutput(this, 'TableName', { value: table.tableName });
    new CfnOutput(this, 'PolicyStoreId', { value: authz.policyStore.attrPolicyStoreId });
    new CfnOutput(this, 'ApiUrl', { value: api.api.apiEndpoint });
    new CfnOutput(this, 'SamlProviders', { value: auth.providerNames.join(',') || '(none)' });
  }
}
