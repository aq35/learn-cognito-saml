// ABAC: メンバー以上は「自分の部署」のドキュメントを閲覧できる
permit (principal, action == SaasApp::Action::"ReadDocument", resource)
when {
  (principal in SaasApp::Role::"member" || principal in SaasApp::Role::"manager") &&
  principal.department == resource.department
};
