// ReBAC（関係ベース）: 作成者本人は、ロール・部署・時間に関係なく自分のドキュメントを閲覧・編集できる
permit (
  principal,
  action in [SaasApp::Action::"ReadDocument", SaasApp::Action::"UpdateDocument"],
  resource
)
when { resource.owner_sub == context.token.sub };
