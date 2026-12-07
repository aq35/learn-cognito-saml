// RBAC: テナント管理者は自テナントの全ドキュメントに全操作可能
permit (principal in SaasApp::Role::"admin", action, resource);
