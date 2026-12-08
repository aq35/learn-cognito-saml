// RBAC: テナント管理者は自テナントの全ドキュメントに全操作可能
permit (principal in SaasApp::Role::"__USER_POOL_ID__|admin", action, resource);
