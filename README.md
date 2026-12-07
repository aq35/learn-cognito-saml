# learn-cognito-saml

SAML案件が来たときの強力なカンニングペーパー。

大企業向け BtoB SaaS の「SAML 認証」「ロール管理」「増え続けるアクセス条件」を、
**認証（Cognito）と認可（Amazon Verified Permissions / Cedar）を疎結合に分離**して実現する構成を、CDK（TypeScript）で一式作ります。

```
 ┌──────────┐ SAML  ┌───────────────────────────────┐  JWT   ┌──────────────┐ IsAuthorizedWithToken ┌────────────────────┐
 │ 企業の IdP │──────▶│ Cognito User Pool              │──────▶│ HTTP API      │─────────────────────▶│ Verified Permissions│
 │ (Entra等) │ 部署   │  ├ 属性マッピング (custom:*)    │        │ ├ JWT 検証     │ ALLOW / DENY          │  (Cedar ポリシー)   │
 └──────────┘ 役職   │  └ Pre Token Generation V2 ───┐ │        │ └ Lambda       │◀─────────────────────│                    │
              グループ └───────────────────────────────┘│        └──────────────┘                       └────────────────────┘
                                                    ▼  │               │
                                      DynamoDB: IdPグループ→ロール      DynamoDB: ドキュメント（リソース属性）
```

## ディレクトリ構成

| パス | 内容 | Step |
| --- | --- | --- |
| `config/tenants.ts` | テナント（連携企業）ごとの IdP 設定・メールドメイン・SAML 属性名 | 1, 4 |
| `lib/constructs/auth.ts` | User Pool / カスタム属性 / SAML IdP / HRD / アプリクライアント / トリガー | 1, 2, 4 |
| `lambda/pre-token-generation/` | JWT に `tenant_id` `department` とロール（`cognito:groups`）を注入 | 2 |
| `lib/constructs/authorization.ts` | AVP ポリシーストア / Cognito アイデンティティソース / ポリシー登録 | 3 |
| `policies/` | Cedar スキーマと **ポリシー本体**（1ファイル1ポリシー） | 3 |
| `lib/constructs/documents-api.ts`, `lambda/documents-api/` | AVP に認可を任せるサンプル API | 3 |
| `lambda/documents-api/casl-ability.ts` | **パターンB**: 同じルールをアプリ内の CASL で書いた版 | 3 |
| `local-idp/` | Docker で動くテスト用 SAML IdP（SimpleSAMLphp） | 1 |
| `scripts/` | IdP 設定・ログイン（PKCE）・API 呼び出し・シード・失効の補助スクリプト | 全部 |
| `test/` | Lambda ロジック / **Cedar ポリシー（AWS 不要）** / **Cedar と CASL の一致検証** / CDK テンプレートのテスト | 全部 |

## 前提

- Node.js 22+, Docker, AWS 認証情報（`aws sso login` 等）
- 初回のみ `npx cdk bootstrap`
- デフォルトリージョンは `ap-northeast-1`（`CDK_DEFAULT_REGION` で変更）
- ⚠️ User Pool は **Essentials プラン**（V2 トリガーでアクセストークンをカスタマイズするため）。MAU 課金があるので、学習が終わったら `npm run destroy`

```bash
npm install
npm test          # まずはローカルでテスト（AWS 不要）
```

---

## Step 1: 認証基盤 — SAML で JWT が出るところまで

SAML は「SP（Cognito）の情報を IdP に登録」→「IdP のメタデータを SP に登録」の **鶏と卵** なので 2 回デプロイします。

```bash
# 1) まず IdP なしでデプロイ（メタデータが無いので CompanyA はスキップされ、警告が出るのは想定通り）
npm run deploy

# 2) Cognito の Entity ID / ACS URL をローカル IdP 用の .env に書き出して起動
npm run local-idp:env
cd local-idp && docker compose up -d && cd ..

# 3) IdP のメタデータを取ってきて、もう一度デプロイ → SAML IdP "CompanyA" が作られる
npm run idp:metadata
npm run deploy

# 4) ログイン（ブラウザで表示された URL を開き、alice / password）
npm run login -- --provider CompanyA
```

ターミナルに ID トークンとアクセストークンの中身が表示されます。

| 値 | 出どころ |
| --- | --- |
| SP Entity ID | `urn:amazon:cognito:sp:<UserPoolId>`（出力 `SamlEntityId`） |
| ACS URL | `https://<domain>.auth.<region>.amazoncognito.com/saml2/idpresponse`（出力 `SamlAcsUrl`） |

> **本物の Entra ID と繋ぐ**：Entra の「エンタープライズアプリ → SAML」で上の 2 つを登録し、
> `config/tenants.ts` の `CompanyB` にメタデータ URL を入れて `enabled: true` → `npm run deploy`。

## Step 2: 属性・ロール注入 — Pre Token Generation Lambda

```bash
npm run seed                                  # IdP グループ → ロールのマッピングと、サンプルドキュメントを投入
npm run login -- --provider CompanyA          # 再ログイン（alice）
npm run api -- GET /me                        # API 側から見たクレーム
```

alice のアクセストークンはこうなります（抜粋）:

```json
{
  "cognito:groups": ["manager", "member"],
  "tenant_id": "tenant-a",
  "department": "sales",
  "job_title": "Sales Manager"
}
```

何が起きているか:

1. IdP が SAML 属性 `department` `title` `groups` を送る
2. Cognito が属性マッピングで `custom:department` `custom:job_title` `custom:idp_groups` に保存
3. Pre Token Generation Lambda（`lambda/pre-token-generation/`）が
   - **IdP 名（CompanyA）から** `tenant_id` を決める（IdP の申告は信用しない）
   - `custom:idp_groups`（`SG-Sales-Managers` など）を DynamoDB でアプリのロールに変換し、`cognito:groups` を **上書き**
   - 大量の GUID になりがちな `custom:idp_groups` は ID トークンから **削除**（JWT 肥大化対策）

**ロールの付け替え**は DynamoDB のマッピング（`scripts/seed.ts`）を変えるだけ。Cognito グループの作成も再デプロイも不要で、
次のログイン or リフレッシュ（Lambda はリフレッシュ時にも呼ばれる）から反映されます。

### ロール管理：Cognito グループ vs DB

| | Cognito グループ | DB（このリポジトリの方式） |
| --- | --- | --- |
| 向いている | 全社共通の粗いロール（運用者・管理者など） | テナントごとに違う・頻繁に増減するロール |
| 罠 | 上限 10,000 グループ/プール、所属が多いと JWT が肥大化 | Lambda は 5 秒タイムアウト。DB が遅いとログイン失敗 |

本リポジトリでは両方を **マージ** しています（Cognito グループに直接入れた分 + DB マッピング分）。

## Step 3: 詳細な認可 — Verified Permissions（Cedar）

ポリシーは `policies/*.cedar` にあり、アプリのコード（`lambda/documents-api/index.ts`）には **認可の if 文が 1 つもありません**。

| ポリシー | 種類 | 内容 |
| --- | --- | --- |
| `00-forbid-cross-tenant` | テナント分離 | テナントが違えば **何があっても禁止**（forbid は permit より常に優先） |
| `10-permit-admin-all` | RBAC | admin は自テナント内で全操作 |
| `20-permit-read-same-department` | ABAC | member/manager は **自部署** のドキュメントを閲覧 |
| `30-permit-manager-update-business-hours` | ABAC + コンテキスト | manager は自部署を **平日 9–18 時 (JST)** だけ編集 |
| `40-permit-owner` | ReBAC | 作成者本人は閲覧・編集できる |

```bash
# alice (sales / manager)
npm run api -- GET /documents/doc-sales-1                  # ALLOW（自部署）
npm run api -- GET /documents/doc-eng-1                    # DENY （他部署）
npm run api -- PUT /documents/doc-sales-1 '{"body":"x"}'   # 平日日中なら ALLOW、夜や土日は DENY
npm run api -- GET /documents/doc-b-1                      # DENY （他テナント）

# carol (engineering / admin) でログインし直して
npm run api -- DELETE /documents/doc-sales-1               # ALLOW
npm run api -- GET /documents/doc-b-1                      # DENY（admin でもテナント越境は不可）

# dave（ロールなし）は基本何もできない。ReBAC を試すなら dave の sub で seed し直す
npm run seed -- --owner-sub <dave の sub>
```

レスポンスの `debug.determiningPolicies` に、どのポリシーで決まったかが出ます（学習用。本番では返さない）。

### Cognito ⇔ AVP の対応関係

| トークン | Cedar |
| --- | --- |
| `sub` | principal = `SaasApp::User::"<UserPoolId>\|<sub>"` |
| クレーム `tenant_id`, `department`, `sub` | `principal.tenant_id` など（スキーマに宣言したものだけ） |
| `cognito:groups` の各値 | 親エンティティ `SaasApp::Role::"<group>"` → `principal in SaasApp::Role::"admin"` |

リソース（ドキュメント）の属性はトークンに入っていないので、API の Lambda が DB から引いて `entities` として渡します。
時刻のようなリクエストごとの条件は `context` として渡します。

### ポリシーはまずローカルでテスト

```bash
npx jest test/cedar-policies.test.ts
```

`@cedar-policy/cedar-wasm` で、AVP と同じ Cedar エンジンを AWS なしで実行します。
STRICT モードのスキーマ検証（AVP の登録時チェックと同じ）もここで走るので、属性名のタイポはデプロイ前に分かります。

### パターンB: アプリ内の CASL で同じルールを書く

`lambda/documents-api/casl-ability.ts` に、`policies/*.cedar` と **同じルール** を CASL で書いています。
各ルールの `.because()` には対応する Cedar ポリシー名を入れてあるので、1 対 1 で見比べられます。

API も並べて叩けます（同じ Lambda、同じトークン。違うのは認可エンジンだけ）:

```bash
npm run api -- GET /documents/doc-sales-1        # パターンA: Verified Permissions
npm run api -- GET /casl/documents/doc-sales-1   # パターンB: CASL
```

レスポンスの `debug` に `engine` / `determiningPolicies` / `elapsedMs` が出るので、判定理由と所要時間を比較できます。

```bash
npx jest test/authz-engines.test.ts
```

同じシナリオ表を両エンジンに流し、さらに **ユーザー × 操作 × ドキュメント × 時間帯の全 108 通り** で判定が一致することを検証しています。

| 観点 | パターンA: AVP (Cedar) | パターンB: CASL |
| --- | --- | --- |
| ルールの置き場所 | `policies/*.cedar`（コードの外） | TypeScript のコード |
| ルール変更 | ポリシーの更新だけ（**アプリの再デプロイ不要**）。テナントごとのポリシーも足せる | アプリの再デプロイが必要 |
| forbid の扱い | 言語仕様で **forbid が常に勝つ**（順序は無関係） | **後に書いたルールが勝つ**。`cannot` は最後に書く（↓の罠） |
| 時間帯などの条件 | `context` を渡してポリシー内で判定 | ルールを足すかどうかを JS の `if` で判定 |
| 型・スキーマ検証 | STRICT スキーマで、登録時に属性名のタイポを検出 | TypeScript の型（条件オブジェクトの中身までは弱い） |
| 判定理由 | 該当した **すべての** permit/forbid の ID | 決め手になったルール 1 つ（`relevantRuleFor`） |
| レイテンシ / コスト | ネットワーク往復あり。リクエスト課金 | メモリ内で完結。追加コストなし |
| 監査 | CloudTrail のデータイベントで判定を記録できる | 自前でログを出す |
| フロントエンドでの利用 | 不可（サーバー側で問い合わせ） | 同じ ability をブラウザで使い、ボタンの出し分けに流用できる |
| 「一覧で見られるものだけ取得」 | 1 件ずつ判定が基本 | `@casl/mongoose` 等でルールをクエリ条件に変換できる |

**どちらを選ぶか**：テナントごとにルールが変わる・監査要件が強い・ルールを非エンジニアも含めて管理したい → AVP。
ルールが全テナント共通・レイテンシ重視・UI の出し分けにも使いたい → CASL。
Go / Python なら CASL の代わりに Casbin が定番です。

> ⚠️ **CASL の罠**：`cannot`（テナント分離）を `can` より **前** に書くと、後の `can('manage')` に上書きされてテナント越境できてしまいます。
> `test/authz-engines.test.ts` の「【罠】」テストで実際に再現しています。

## Step 4: マルチテナント運用

### Home Realm Discovery（メールのドメインで IdP を自動選択）

各 SAML IdP に `identifiers`（= `config/tenants.ts` の `emailDomains`）を設定済みです。

```bash
npm run login -- --email alice@company-a.example   # /authorize?idp_identifier=company-a.example → CompanyA へ直行
```

- Hosted UI でも「会社のメールアドレスでサインイン」欄にメールを入れると振り分けられます
- 自前のログイン画面なら、メール入力 → ドメインを見て `idp_identifier`（または `identity_provider`）付きで `/oauth2/authorize` へ飛ばすだけ

### トークンの失効（退職者対策）

```bash
npm run revoke -- --username CompanyA_alice@company-a.example            # GlobalSignOut（リフレッシュトークン失効）
npm run revoke -- --username CompanyA_alice@company-a.example --disable  # ユーザー自体を無効化
```

| 何を | 効果 | 注意 |
| --- | --- | --- |
| `AdminUserGlobalSignOut` | リフレッシュトークンが全部失効 | 発行済みの **アクセストークンは API Gateway では期限まで通る**（署名と期限しか見ないため） |
| アクセストークン 15 分 | 失効後の「すり抜け時間」の上限 | 5〜15 分が実務の相場。`lib/constructs/auth.ts` |
| `AdminDisableUser` | 次回ログイン不可 | SAML ユーザーは **IdP で削除しても Cognito に残る**。IdP 側で止めても、Cognito のセッション/リフレッシュトークンは別物 |

---

## 実務の罠チートシート

| 症状 | 原因と対策 |
| --- | --- |
| 2 回目のログインから `Invalid user attributes` | SAML でマッピングしているカスタム属性が `mutable: false`。**必ず mutable: true** |
| ログイン時に属性エラー | マッピング先の属性にアプリクライアントの **書き込み権限** が無い（`writeAttributes`） |
| ログインのたびに別ユーザーが増える | IdP の NameID が transient（毎回ランダム）。**persistent / email 形式** にしてもらう |
| CDK で属性マッピングが効かない | `attributeMapping.custom` のキーは `'custom:department'` のように **プレフィックス込み** |
| グループが途中で切れる | カスタム属性は最大 2048 文字。Entra の GUID だと約 50 個。**アプリに割り当てたグループだけ送る** 設定を依頼 |
| JWT が大きすぎてヘッダサイズ上限エラー | グループ・属性を詰め込みすぎ。Pre Token Lambda で不要なクレームを `claimsToSuppress` |
| アクセストークンにクレームが入らない | 機能プランが Lite。V2 トリガーでアクセストークンを触るには **Essentials 以上** |
| Pre Token Lambda がタイムアウト | Cognito トリガーは **5 秒** 固定。DB 呼び出しは最小限に（必要ならキャッシュ） |
| 別企業のテナントに入れてしまう | `tenant_id` を IdP の属性から取っている。**IdP 名から決める**（このリポジトリの方式） |
| IdP の証明書更新でログイン不能 | メタデータを **ファイル** で登録している場合、IdP の署名証明書が更新されたら再登録が必要。証明書の期限を監視する |
| HTTP API で `cognito:groups` が配列にならない | JWT オーソライザーは配列クレームを `"[a b]"` という **文字列** で渡す。自前でパースする（`userFromJwtClaims`） |
| ユーザーが自分の権限属性を書き換え | `custom:tenant_id` などをクライアントの `writeAttributes` に入れない |

## 後片付け

```bash
npm run destroy
```

```bash
cd local-idp && docker compose down
```
