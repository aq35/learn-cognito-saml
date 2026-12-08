/**
 * パターンA（Cedar / AVP）とパターンB（CASL）を「同じ入力」で動かすための共通フィクスチャ。
 * local-idp/authsources.php のユーザーに、scripts/seed.ts のロールマッピングを適用した後のトークン相当。
 */
import * as fs from 'fs';
import * as path from 'path';
import * as cedar from '@cedar-policy/cedar-wasm/nodejs';
import { bindUserPoolId, loadPolicyFiles, POLICIES_DIR } from '../lib/constructs/authorization';
import { authorizeWithCasl, AuthUser, DocumentAttrs } from '../lambda/documents-api/casl-ability';
import type { RequestContext } from '../lambda/documents-api/context';

export const schema = JSON.parse(fs.readFileSync(path.join(POLICIES_DIR, 'schema.json'), 'utf8'));
const POOL = 'ap-northeast-1_XXXX';
export const policies = Object.fromEntries(loadPolicyFiles().map((p) => [p.name, bindUserPoolId(p.statement, POOL)]));

export type ActionName = 'read' | 'update' | 'delete';
const CEDAR_ACTION: Record<ActionName, string> = { read: 'ReadDocument', update: 'UpdateDocument', delete: 'DeleteDocument' };

export const BUSINESS_HOURS: RequestContext = { hour: 10, is_weekday: true };
export const NIGHT: RequestContext = { hour: 22, is_weekday: true };
export const WEEKEND: RequestContext = { hour: 10, is_weekday: false };
export const CONTEXTS = { BUSINESS_HOURS, NIGHT, WEEKEND };

export const USERS: Record<string, AuthUser> = {
  alice: { sub: 'alice', tenant_id: 'tenant-a', department: 'sales', roles: ['manager', 'member'] },
  bob: { sub: 'bob', tenant_id: 'tenant-a', department: 'sales', roles: ['member'] },
  carol: { sub: 'carol', tenant_id: 'tenant-a', department: 'engineering', roles: ['admin', 'member'] },
  dave: { sub: 'dave', tenant_id: 'tenant-a', department: 'engineering', roles: [] },
};

export const DOCS: Record<string, DocumentAttrs> = {
  salesDoc: { id: 'doc-sales-1', tenant_id: 'tenant-a', department: 'sales', owner_sub: 'nobody' },
  engDoc: { id: 'doc-eng-1', tenant_id: 'tenant-a', department: 'engineering', owner_sub: 'dave' },
  otherTenantDoc: { id: 'doc-b-1', tenant_id: 'tenant-b', department: 'sales', owner_sub: 'alice' },
};

export interface Result {
  decision: 'ALLOW' | 'DENY';
  /** 決め手になったポリシー名（Cedar）/ ルールの because（CASL） */
  reasons: string[];
}

/** パターンA: AVP が内部でやること（アクセストークン → principal と context.token）を再現して Cedar で判定 */
export function cedarAuthorize(user: AuthUser, action: ActionName, doc: DocumentAttrs, context = BUSINESS_HOURS): Result {
  const principal = { type: 'SaasApp::User', id: `${POOL}|${user.sub}` };
  const result = cedar.isAuthorized({
    principal,
    action: { type: 'SaasApp::Action', id: CEDAR_ACTION[action] },
    resource: { type: 'SaasApp::Document', id: doc.id },
    // アクセストークンのクレームは、AVP では context.token に入る
    context: { ...context, token: { sub: user.sub, tenant_id: user.tenant_id, department: user.department } },
    schema,
    validateRequest: true,
    policies: { staticPolicies: policies },
    entities: [
      {
        uid: principal,
        attrs: {},
        parents: user.roles.map((g) => ({ type: 'SaasApp::Role', id: `${POOL}|${g}` })),
      },
      ...user.roles.map((g) => ({ uid: { type: 'SaasApp::Role', id: `${POOL}|${g}` }, attrs: {}, parents: [] })),
      {
        uid: { type: 'SaasApp::Document', id: doc.id },
        attrs: { tenant_id: doc.tenant_id, department: doc.department, owner_sub: doc.owner_sub },
        parents: [],
      },
    ],
  });
  if (result.type !== 'success') throw new Error(JSON.stringify(result.errors));
  return {
    decision: result.response.decision === 'allow' ? 'ALLOW' : 'DENY',
    reasons: result.response.diagnostics.reason,
  };
}

/** パターンB: アプリ内の CASL で判定（Lambda と同じ関数をそのまま呼ぶ） */
export function caslAuthorize(user: AuthUser, action: ActionName, doc: DocumentAttrs, context = BUSINESS_HOURS): Result {
  const r = authorizeWithCasl(user, action, doc, context);
  return { decision: r.decision, reasons: r.determiningRule ? [r.determiningRule] : [] };
}

export const ENGINES = { cedar: cedarAuthorize, casl: caslAuthorize };
