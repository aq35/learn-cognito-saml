// ABAC: メンバー以上は「自分の部署」のドキュメントを閲覧できる
permit (principal, action == SaasApp::Action::"ReadDocument", resource)
when {
  (principal in SaasApp::Role::"__USER_POOL_ID__|member" || principal in SaasApp::Role::"__USER_POOL_ID__|manager") &&
  context.token.department == resource.department
};
