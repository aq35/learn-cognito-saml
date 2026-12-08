/** ローカル IdP のメタデータ XML を取得して config/idp-metadata/company-a.xml に保存する */
import * as fs from 'fs';

const url = process.argv[2] ?? 'http://localhost:8080/simplesaml/saml2/idp/metadata.php';
const out = process.argv[3] ?? 'config/idp-metadata/company-a.xml';

(async () => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  const xml = await res.text();
  fs.writeFileSync(out, xml);
  console.log(`${out} に保存しました（${xml.length} bytes）。次: npm run deploy`);
})();
