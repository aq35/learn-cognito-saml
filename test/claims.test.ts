import { buildClaims, getProviderName, parseMultiValue, TenantResolutionError } from '../lambda/pre-token-generation/claims';

const tenantByProvider = { CompanyA: 'tenant-a', CompanyB: 'tenant-b' };
const samlUser = (extra: Record<string, string> = {}) => ({
  sub: 'sub-alice',
  identities: JSON.stringify([{ providerName: 'CompanyA', providerType: 'SAML', userId: 'alice@company-a.example' }]),
  'custom:department': 'sales',
  'custom:job_title': 'Sales Manager',
  'custom:idp_groups': '[SG-Sales-Managers, SG-All-Employees]',
  ...extra,
});

describe('parseMultiValue', () => {
  test.each([
    ['[a, b]', ['a', 'b']],
    ['a,b', ['a', 'b']],
    ['a', ['a']],
    ['', []],
    [undefined, []],
  ])('%p', (input, expected) => expect(parseMultiValue(input)).toEqual(expected));
});

describe('buildClaims', () => {
  test('SAML ユーザー: tenant は IdP 名から決まり、IdP グループがロールに変換される', () => {
    const out = buildClaims({
      attributes: samlUser(),
      tenantByProvider,
      cognitoGroups: [],
      rolesByIdpGroup: { 'SG-Sales-Managers': ['manager'], 'SG-All-Employees': ['member'] },
    });
    expect(out.tenantId).toBe('tenant-a');
    expect(out.roles).toEqual(['manager', 'member']);
    expect(out.claims).toEqual({ tenant_id: 'tenant-a', department: 'sales', job_title: 'Sales Manager' });
  });

  test('IdP が custom:tenant_id を送ってきても無視される（テナント越境の防止）', () => {
    const out = buildClaims({
      attributes: samlUser({ 'custom:tenant_id': 'tenant-b' }),
      tenantByProvider,
      cognitoGroups: [],
      rolesByIdpGroup: {},
    });
    expect(out.tenantId).toBe('tenant-a');
  });

  test('マッピングの無いグループはロールにならない / Cognito グループとマージされる', () => {
    const out = buildClaims({
      attributes: samlUser({ 'custom:idp_groups': 'SG-Unknown' }),
      tenantByProvider,
      cognitoGroups: ['admin'],
      rolesByIdpGroup: {},
    });
    expect(out.roles).toEqual(['admin']);
  });

  test('未登録の IdP からのログインは拒否（fail closed）', () => {
    const attributes = samlUser({ identities: JSON.stringify([{ providerName: 'Evil' }]) });
    expect(() => buildClaims({ attributes, tenantByProvider, cognitoGroups: [], rolesByIdpGroup: {} })).toThrow(
      TenantResolutionError,
    );
  });

  test('ネイティブユーザーは custom:tenant_id を使う。無ければ拒否', () => {
    const native = { sub: 'x', 'custom:tenant_id': 'tenant-b' };
    expect(getProviderName(native)).toBeUndefined();
    expect(buildClaims({ attributes: native, tenantByProvider, cognitoGroups: [], rolesByIdpGroup: {} }).tenantId).toBe(
      'tenant-b',
    );
    expect(() => buildClaims({ attributes: { sub: 'x' }, tenantByProvider, cognitoGroups: [], rolesByIdpGroup: {} })).toThrow();
  });
});
