// ABAC + コンテキスト: マネージャーは「自部署」のドキュメントを「平日9-18時(JST)」だけ編集できる
// 営業時間を変えたい → このポリシーだけ更新すればよい（アプリの再デプロイ不要）
permit (principal in SaasApp::Role::"__USER_POOL_ID__|manager", action == SaasApp::Action::"UpdateDocument", resource)
when {
  context.token.department == resource.department &&
  context.is_weekday &&
  context.hour >= 9 && context.hour < 18
};
