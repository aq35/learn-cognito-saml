#!/usr/bin/env node
import 'source-map-support/register';
import * as cdk from 'aws-cdk-lib';
import { TENANTS } from '../config/tenants';
import { LearnCognitoSamlStack } from '../lib/learn-cognito-saml-stack';

const app = new cdk.App();

// Hosted UI のドメインはリージョン内でグローバルに一意。被ったら -c domainPrefix=xxx で変える
const domainPrefix: string = app.node.tryGetContext('domainPrefix') ?? `learn-cognito-saml-${process.env.CDK_DEFAULT_ACCOUNT ?? 'dev'}`;

new LearnCognitoSamlStack(app, 'LearnCognitoSamlStack', {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION ?? 'ap-northeast-1' },
  tenants: TENANTS,
  domainPrefix,
});
