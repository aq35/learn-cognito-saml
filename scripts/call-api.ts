/**
 * .tokens.json のアクセストークンでサンプル API を呼ぶ。
 *   npm run api -- GET /me
 *   npm run api -- GET /documents/doc-sales-1
 *   npm run api -- PUT /documents/doc-sales-1 '{"body":"edited"}'
 *   npm run api -- DELETE /documents/doc-eng-1
 */
import * as fs from 'fs';
import { loadOutputs } from './outputs';

const [method = 'GET', path = '/me', body] = process.argv.slice(2);
const o = loadOutputs();
const tokens = JSON.parse(fs.readFileSync('.tokens.json', 'utf8'));

(async () => {
  const res = await fetch(`${o.ApiUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${tokens.access_token}`, 'content-type': 'application/json' },
    body,
  });
  console.log(`HTTP ${res.status}`);
  const text = await res.text();
  try {
    console.log(JSON.stringify(JSON.parse(text), null, 2));
  } catch {
    console.log(text);
  }
})();
