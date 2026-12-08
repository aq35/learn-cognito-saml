// テナント分離（最重要）: テナントが違えば、どんなロールでも全面禁止。
// Cedar では forbid が permit より常に優先される。admin の permit があっても越境はできない。
forbid (principal, action, resource)
unless { context.token.tenant_id == resource.tenant_id };
