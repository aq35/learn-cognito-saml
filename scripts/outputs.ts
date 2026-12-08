import * as fs from 'fs';

export interface StackOutputs {
  Region: string;
  UserPoolId: string;
  UserPoolClientId: string;
  HostedUiBaseUrl: string;
  SamlEntityId: string;
  SamlAcsUrl: string;
  TableName: string;
  PolicyStoreId: string;
  ApiUrl: string;
}

/** `npx cdk deploy --outputs-file cdk-outputs.json` の結果を読む */
export function loadOutputs(): StackOutputs {
  const file = 'cdk-outputs.json';
  if (!fs.existsSync(file)) {
    throw new Error(`${file} がありません。npm run deploy を先に実行してください`);
  }
  return JSON.parse(fs.readFileSync(file, 'utf8')).LearnCognitoSamlStack;
}

export function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

export function decodeJwt(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
}
