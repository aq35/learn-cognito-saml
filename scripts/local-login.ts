/**
 * ローカルで認可コードフロー（PKCE）を回して JWT を取得し、中身を表示する。
 *
 *   npm run login -- --email alice@company-a.example   # Home Realm Discovery（ドメインで IdP を自動選択）
 *   npm run login -- --provider CompanyA               # IdP を直接指定
 *   npm run login                                      # Hosted UI のログイン画面から
 *
 * 取得したトークンは .tokens.json に保存され、npm run api で使われる。
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import { arg, decodeJwt, loadOutputs } from './outputs';

const o = loadOutputs();
const REDIRECT_URI = 'http://localhost:3000/callback';

const verifier = crypto.randomBytes(32).toString('base64url');
const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
const state = crypto.randomBytes(16).toString('hex');

const params = new URLSearchParams({
  response_type: 'code',
  client_id: o.UserPoolClientId,
  redirect_uri: REDIRECT_URI,
  scope: 'openid email profile',
  state,
  code_challenge: challenge,
  code_challenge_method: 'S256',
});
const email = arg('email');
const provider = arg('provider');
if (email) params.set('idp_identifier', email.split('@')[1]); // ★ HRD: ドメイン → IdP
if (provider) params.set('identity_provider', provider);

const authorizeUrl = `${o.HostedUiBaseUrl}/oauth2/authorize?${params}`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost:3000');
  if (url.pathname !== '/callback') {
    res.writeHead(404).end();
    return;
  }
  const error = url.searchParams.get('error_description') ?? url.searchParams.get('error');
  if (error) {
    // Pre Token Generation Lambda が throw した場合などはここに来る
    res.end(`login failed: ${error}`);
    console.error('ログイン失敗:', error);
    server.close();
    return;
  }
  if (url.searchParams.get('state') !== state) {
    res.writeHead(400).end('state mismatch');
    return;
  }
  const tokenRes = await fetch(`${o.HostedUiBaseUrl}/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: o.UserPoolClientId,
      code: url.searchParams.get('code') ?? '',
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
    }),
  });
  const tokens = (await tokenRes.json()) as Record<string, string>;
  if (!tokenRes.ok) {
    res.end(JSON.stringify(tokens));
    console.error(tokens);
    server.close();
    return;
  }
  fs.writeFileSync('.tokens.json', JSON.stringify(tokens, null, 2));
  res.end('OK. ターミナルに戻ってください。');

  console.log('\n===== ID トークン =====');
  console.log(JSON.stringify(decodeJwt(tokens.id_token), null, 2));
  console.log('\n===== アクセストークン =====');
  console.log(JSON.stringify(decodeJwt(tokens.access_token), null, 2));
  console.log('\n.tokens.json に保存しました。次: npm run api -- GET /me');
  server.close();
});

server.listen(3000, () => {
  console.log('ブラウザで次の URL を開いてください:\n');
  console.log(authorizeUrl + '\n');
});
