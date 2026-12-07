/** Cognito の SP 情報（Entity ID / ACS URL）をローカル IdP の .env に書き出す */
import * as fs from 'fs';
import { loadOutputs } from './outputs';

const o = loadOutputs();
fs.writeFileSync(
  'local-idp/.env',
  [
    `SIMPLESAMLPHP_SP_ENTITY_ID=${o.SamlEntityId}`,
    `SIMPLESAMLPHP_SP_ASSERTION_CONSUMER_SERVICE=${o.SamlAcsUrl}`,
    '',
  ].join('\n'),
);
console.log('local-idp/.env を書き出しました:');
console.log(fs.readFileSync('local-idp/.env', 'utf8'));
console.log('次: (cd local-idp && docker compose up -d) → npm run idp:metadata');
