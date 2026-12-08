/**
 * テナント（= 連携先の大企業）ごとの SAML IdP 設定。
 *
 * ★設計のキモ★
 *   tenantId は「どの IdP から来たか」で決める。IdP が送ってくる属性（XML）からは受け取らない。
 *   → A社の IdP 管理者が属性を書き換えても、B社のテナントには絶対に入れない（テナント越境の防止）。
 *   この対応表は Pre Token Generation Lambda に環境変数として渡され、JWT の tenant_id クレームになる。
 */

/** SAML アサーション内の「属性名」。IdP 製品ごとに名前が違うのでテナントごとに持つ */
export interface SamlAttributeNames {
  email: string;
  department: string;
  jobTitle: string;
  /** 複数値属性。Entra ID なら既定でグループの Object ID が入る */
  groups: string;
}

export type SamlMetadataSource =
  /** IdP が公開しているメタデータ URL（Entra ID / Okta / IAM Identity Center など） */
  | { type: 'url'; url: string }
  /** メタデータ XML ファイル（ローカル Docker IdP など、Cognito から到達できない IdP 用） */
  | { type: 'file'; path: string };

export interface TenantConfig {
  /** アプリ内部のテナントID。JWT の tenant_id クレームになる */
  tenantId: string;
  /** Cognito 上の IdP 名（英数字・ハイフン等、32文字以内）。/authorize の identity_provider にも使う */
  providerName: string;
  /** Home Realm Discovery 用：このドメインのメールアドレスはこの IdP に自動で振り分ける */
  emailDomains: string[];
  metadata: SamlMetadataSource;
  attributes: SamlAttributeNames;
  /** false にすると CDK はこのテナントの IdP を作らない（メタデータ未入手の段階で使う） */
  enabled: boolean;
}

/** Microsoft Entra ID（旧 Azure AD）の既定クレーム名 */
export const ENTRA_ID_ATTRIBUTES: SamlAttributeNames = {
  email: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
  // 部署・役職は Entra 側「属性とクレーム」で追加する必要がある。追加時の名前に合わせて変更すること
  department: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/department',
  jobTitle: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/jobtitle',
  groups: 'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups',
};

/** local-idp/ の SimpleSAMLphp（Docker）が送る属性名 */
export const LOCAL_IDP_ATTRIBUTES: SamlAttributeNames = {
  email: 'email',
  department: 'department',
  jobTitle: 'title',
  groups: 'groups',
};

export const TENANTS: TenantConfig[] = [
  {
    // Step 1: まずはこれ。docker compose で立てるローカル SAML IdP
    tenantId: 'tenant-a',
    providerName: 'CompanyA',
    emailDomains: ['company-a.example'],
    metadata: { type: 'file', path: 'config/idp-metadata/company-a.xml' },
    attributes: LOCAL_IDP_ATTRIBUTES,
    enabled: true, // ファイルが無ければ synth 時に警告を出してスキップする
  },
  {
    // 本物の Entra ID と繋ぐときの例。メタデータ URL を入れて enabled: true に
    tenantId: 'tenant-b',
    providerName: 'CompanyB',
    emailDomains: ['company-b.example'],
    metadata: {
      type: 'url',
      url: 'https://login.microsoftonline.com/<TENANT_ID>/federationmetadata/2007-06/federationmetadata.xml?appid=<APP_ID>',
    },
    attributes: ENTRA_ID_ATTRIBUTES,
    enabled: false,
  },
];
