import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { LOCAL_IDP_ATTRIBUTES, TenantConfig } from '../config/tenants';
import { LearnCognitoSamlStack } from '../lib/learn-cognito-saml-stack';

const tenants: TenantConfig[] = [
  {
    tenantId: 'tenant-x',
    providerName: 'CompanyX',
    emailDomains: ['company-x.example'],
    metadata: { type: 'url', url: 'https://idp.company-x.example/metadata.xml' },
    attributes: LOCAL_IDP_ATTRIBUTES,
    enabled: true,
  },
  {
    tenantId: 'tenant-off',
    providerName: 'Disabled',
    emailDomains: ['off.example'],
    metadata: { type: 'url', url: 'https://example.com' },
    attributes: LOCAL_IDP_ATTRIBUTES,
    enabled: false,
  },
];

const app = new cdk.App();
const stack = new LearnCognitoSamlStack(app, 'Test', {
  env: { account: '123456789012', region: 'ap-northeast-1' },
  tenants,
  domainPrefix: 'test-prefix',
});
const template = Template.fromStack(stack);

test('Essentials プラン + Pre Token Generation V2 トリガー', () => {
  template.hasResourceProperties('AWS::Cognito::UserPool', {
    UserPoolTier: 'ESSENTIALS',
    LambdaConfig: { PreTokenGenerationConfig: { LambdaVersion: 'V2_0', LambdaArn: Match.anyValue() } },
  });
});

test('SAML IdP: HRD 用の識別子と属性マッピング（tenant_id はマッピングしない）', () => {
  template.resourceCountIs('AWS::Cognito::UserPoolIdentityProvider', 1);
  template.hasResourceProperties('AWS::Cognito::UserPoolIdentityProvider', {
    ProviderName: 'CompanyX',
    ProviderType: 'SAML',
    IdpIdentifiers: ['company-x.example'],
    AttributeMapping: {
      email: 'email',
      'custom:department': 'department',
      'custom:job_title': 'title',
      'custom:idp_groups': 'groups',
    },
  });
  const idp = Object.values(template.findResources('AWS::Cognito::UserPoolIdentityProvider'))[0];
  expect(idp.Properties.AttributeMapping['custom:tenant_id']).toBeUndefined();
});

test('アプリクライアント: 短いトークン・失効有効・tenant_id は書き込み不可', () => {
  template.hasResourceProperties('AWS::Cognito::UserPoolClient', {
    AccessTokenValidity: 15,
    EnableTokenRevocation: true,
    SupportedIdentityProviders: ['CompanyX', 'COGNITO'],
    WriteAttributes: Match.not(Match.arrayWith(['custom:tenant_id'])),
  });
});

test('Lambda には IdP 名 → tenantId の対応表が渡る', () => {
  template.hasResourceProperties('AWS::Lambda::Function', {
    Environment: {
      Variables: Match.objectLike({
        TENANT_BY_PROVIDER: JSON.stringify({ CompanyX: 'tenant-x', Disabled: 'tenant-off' }),
      }),
    },
  });
});

test('Verified Permissions: STRICT ポリシーストア + Cognito アイデンティティソース + ポリシー', () => {
  template.hasResourceProperties('AWS::VerifiedPermissions::PolicyStore', { ValidationSettings: { Mode: 'STRICT' } });
  template.hasResourceProperties('AWS::VerifiedPermissions::IdentitySource', {
    PrincipalEntityType: 'SaasApp::User',
    Configuration: {
      CognitoUserPoolConfiguration: { GroupConfiguration: { GroupEntityType: 'SaasApp::Role' } },
    },
  });
  template.resourceCountIs('AWS::VerifiedPermissions::Policy', 5);
});

test('ポリシーのロール ID にはユーザープール ID が埋め込まれる', () => {
  const policies = JSON.stringify(template.findResources('AWS::VerifiedPermissions::Policy'));
  expect(policies).not.toContain('__USER_POOL_ID__');
  expect(policies).toContain('|admin');
});
