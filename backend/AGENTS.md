# backend/AGENTS.md — PrintLink バックエンド

バックエンド担当（人・AI エージェント）向けの資料です。先にルートの `AGENTS.md` を読んでから、このファイルを読んでください。

## 1. 担当範囲

- `backend/` 配下を担当する。`frontend/` と `資料/` は変更しない。
- `docs/design/openapi.yaml`（API 契約）と `04_データベース設計.md` の**管理者**はバック担当。ただし、API 契約の変更にはフロント担当の承認が必要（§6）。
- 作るもの：
  - API サーバー
  - 業務ルール（状態遷移、金額・税、工程予約、分納、請求、仕訳）
  - データベース
  - 帳票の生成（PDF・Excel・CSV）
  - 通知
  - 定期処理
  - 既存 Excel の取込

## 2. 技術スタック

| 用途 | 採用 |
|---|---|
| 言語・実行環境 | TypeScript（strict）、Node.js 20 LTS 以上 |
| Web フレームワーク | Fastify 4 ＋ fastify-openapi-glue（`openapi.yaml` の `operationId` とハンドラーを結び、リクエストを自動で検証） |
| DB・ORM | SQLite（開発・実習）＋ Prisma（スキーマ・マイグレーション・型付きクライアント） |
| 認証 | @fastify/cookie ＋ @fastify/session（`sessions` テーブル）＋ bcrypt |
| 帳票 | pdfmake ＋ Noto Sans JP（PDF）、ExcelJS（Excel テンプレート）、iconv-lite（Shift_JIS の CSV） |
| 通知・定期処理 | Nodemailer（開発時はコンソールまたは Mailpit）、node-cron |
| テスト | Vitest、`fastify.inject`（API テスト） |

選定理由は `docs/design/03_アーキテクチャ.md` §2 を参照。

## 3. ディレクトリ構成

```
backend/
├── prisma/
│   ├── schema.prisma   … テーブル定義（04_データベース設計.md と必ず一致させる）
│   ├── seed.ts         … マスタ・開発用ユーザー・勘定科目（冪等。テストもこれを使う）
│   └── seedDemo.ts     … デモ用の案件（各状態1件・顧客3社）。サービス関数を通して作る（冪等）
├── templates/          … 帳票テンプレート（納品明細.xlsx など）、フォント
├── storage/            … 生成した帳票・添付ファイル（git 管理外）
├── src/
│   ├── server.ts / app.ts
│   ├── generated/api.d.ts … openapi.yaml から自動生成（手で編集しない）
│   ├── plugins/        … auth（セッション・ロール判定）、errorHandler、prisma
│   ├── handlers/       … operationId ごとのハンドラー（薄く：入力 → サービス → 出力）
│   ├── services/       … 業務の手続き（トランザクション、通知・帳票の呼び出し）
│   ├── domain/         … 純粋な業務ルール（DB を触らない。単体テスト必須）
│   │                      caseStatus, pricing, tax, numbering, splitDelivery, schedule, billing, journalRules
│   ├── documents/      … pdf/ excel/ csv/
│   ├── notifications/  … 通知の作成とメール送信
│   ├── jobs/           … 定期処理（見積の期限切れで工程予約を解放、支払期日の超過、メール送信キュー）
│   └── imports/        … 既存 Excel の取込
└── test/
```

## 4. 開発の始め方

```bash
npm install                         # リポジトリのルートで実行
cd backend
# 環境変数：DATABASE_URL（例 file:./dev.db）, SESSION_SECRET, MAIL_TRANSPORT=console, STORAGE_DIR=./storage
npx prisma generate
npm run db:reset                    # prisma db push --force-reset ＋ seed.ts（マスタ・ユーザー）
npx tsx prisma/seedDemo.ts          # 任意：デモ用の案件（各状態1件）。2回目以降は何もしない
npm run dev                         # API サーバー（:3000）
npx tsc --noEmit && npx vitest run  # 型チェックとテスト
```

- DB は **`prisma db push` 運用**（マイグレーションファイルは作らない。2026-12-09 時点）。`schema.prisma` を直したら `npm run db:push`（データを捨ててよければ `db:reset`）。テストも `test/helpers/testApp.ts` が一時 SQLite に `db push` → `seed` してから動く。
- ログイン：`seed.ts` のユーザー（`sales@example.com` など、パスワードはすべて `password123`）。
- Render（`render.yaml`）では起動のたびに `db push` → `seed.ts` → `seedDemo.ts` → サーバー起動。SQLite はサーバー内のファイルなので、再デプロイでデモデータの状態に戻る。
- API を試す画面 `/docs`（Swagger UI）は PR #23（feat/deploy-render）で追加予定。マージ後は `http://localhost:3000/docs` や Render の URL の `/docs` から、デモデータを使って業務の流れを試せる。
- デモデータ（`prisma/seedDemo.ts`）：顧客参照番号 `DEMO-01`〜`DEMO-10` の案件。受付・納期確認中・見積送付済・受注確定・製造中・分納中（2回のうち1回出荷）・出荷済・請求済・入金済（完了）・失注。日付は実行日からの相対。冪等の判定は「`DEMO-` で始まる顧客参照番号の案件があるか」。

## 5. 業務ルールの置き場所

業務ルールは**必ず `src/domain/` に純粋な関数として書き、単体テストを付ける**。ハンドラーやサービスに計算を直接書かない。

| ルール | ファイル | 設計の出典 |
|---|---|---|
| 案件の状態遷移（どの状態から、誰が、どの条件で進めるか） | `domain/caseStatus.ts` | `02_業務フロー_ToBe.md` |
| 単価の適用・金額・値引き・消費税（端数処理・税率ごとの集計） | `domain/pricing.ts`, `domain/tax.ts` | `04_データベース設計.md`, `08_会計設計.md` |
| 採番（受付・見積・受注・出荷・請求番号） | `domain/numbering.ts` | `04_データベース設計.md` |
| 工程予約の重なり判定（仮押さえ・確定・解放） | `domain/schedule.ts` | `02_業務フロー_ToBe.md` |
| 分納の累計・残数・分納回、売上の按分 | `domain/splitDelivery.ts` | `02_業務フロー_ToBe.md`, `08_会計設計.md` |
| 締め日・支払期日の計算 | `domain/billing.ts` | `08_会計設計.md` |
| 仕訳パターン（売上・入金・原価など） | `domain/journalRules.ts` | `08_会計設計.md` |

- 金額は**整数（円）**で扱う。浮動小数点で計算しない。
- 状態を変える処理と、それに伴う記録（履歴・仕訳・通知キュー）は、1つのトランザクションで行う。
- 発行済みの帳票（送付した見積書・納品明細・請求書）は後から変えない。ファイルを保存し、パスとハッシュ値を `documents` テーブルに記録する。

### 共通サービス（M2・M3 で全員が使う。形を変えるときは全員に相談）

| やりたいこと | 呼ぶもの |
|---|---|
| 通知を出す | `notify(db, { event, userIds?, roles?, customerId?, caseId?, title, body?, linkPath? })`（`services/notificationService.ts`）。イベントは `NotificationEvent`（03 §6）。メール対象は `email_status=PENDING` で積むだけ（送信ジョブは TODO） |
| 仕訳を保存する | `postJournal(tx, { date, sourceType, sourceId?, description, lines, reversalOfId?, createdBy? })`（`services/journalService.ts`）。`lines` は `domain/journalRules.ts` の `saleJournal()` などの結果。貸借不一致・締め済みの月・未登録の科目は `JournalRuleError`。番号は `nextNumber(tx,'J')` |
| 出荷確定で売上を作る | `recordSaleForShipment(tx, shipmentId)`（`services/salesService.ts`）。出荷担当は確定のトランザクション内で呼ぶだけ。中身は請求担当が実装 |
| PDF を作る | `renderPdf(docDefinition): Promise<Buffer>`（`documents/pdf/base.ts`）。既定フォントは `templates/fonts/` の Noto Sans JP（`PDF_FONT_PATH` で差し替え可） |
| 帳票ファイルを保存する | `saveDocument(db, { docType, fileName, content, generatedBy? })`（`services/documentService.ts`）→ `STORAGE_DIR/documents/YYYYMM/` に保存し `documents` 行を返す。読むときは `readDocument(doc)` |

## 6. API 契約の守り方

- **契約が先、実装が後**。`openapi.yaml` に無いエンドポイントやフィールドを実装しない。
- 契約を変える手順：
  1. `docs/design/openapi.yaml` と `05_API設計.md` を直す PR を出す
  2. フロント担当が承認してマージ
  3. 両者が `npm run gen:api` を実行し、型に合わせて実装を直す
- 互換性を壊す変更（フィールドの削除・名前の変更・型の変更）は、特に事前に相談する。追加は比較的安全。
- フロントは Prism モックで開発しているので、新しいエンドポイントには画面確認に使える `example` を必ず書く。
- 権限：各操作の使えるロールを `openapi.yaml` の `x-roles` に書き、`plugins/auth` でチェックする。顧客向け API（`/api/v1/portal/*`）は、必ずセッションの `customerId` でデータを絞り込む（URL の ID を信用しない）。
- エラー応答の形は `05_API設計.md` に従う。

## 7. データベース

- スキーマの変更は `prisma/schema.prisma` を直して `npm run db:push` で反映する（現在は `db push` 運用でマイグレーションファイルは無い。本番運用に移るときに `prisma migrate` へ切り替える）。
- テーブル・カラムを変えたら、`docs/design/04_データベース設計.md` も同じ PR で直す（2026-12-09 に突き合わせ済み。`sessions.data` などを反映）。
- シードは2つに分ける。`seed.ts`＝マスタ・ユーザー・勘定科目（テストの前提。案件は入れない）、`seedDemo.ts`＝画面確認・デモ用の案件。デモの案件は**必ずサービス関数（caseService / quoteService / orderService / productionService / shipmentService / invoiceService / paymentService）を通して作る**（採番・状態遷移・仕訳の整合性を保つため。直接 INSERT しない）。サービスの形を変えたら `test/app/seedDemo.test.ts` が通ることを確かめる。

## 7.1 現在のフェーズと既知の TODO（2026-12-09）

- フェーズ：段階1〜3 の API をおおむね実装済み（PR #27〜#33 を #33 で統合中）。デモデータと Render 公開の準備中。
- 既知の TODO（コード中の `TODO` も参照）：
  - fastify-openapi-glue による `openapi.yaml` との自動結合・検証（`src/app.ts`）。`gen:api` も未導入
  - メール送信キュー（`notifications.email_status=PENDING` を送る jobs）。見積書・請求書・納品明細の添付送信
  - `@fastify/multipart`（添付ファイル・納品明細書式テンプレートのアップロード）
  - 定期処理の node-cron 起動の確認（見積の期限切れ・仮押さえ解放）
  - 失注時に有効な見積を LOST にする（`caseService.closeCase`）、案件コピー時の見積明細の写し（`copyCase`）
  - トップ画面のやることリストの残り（CHECK_PREFLIGHT 以降）、納期遵守率
  - 会計年度の繰越・損益振替（試算表は運用開始からの累計）
  - データ移行（既存 Excel の取込）
  - `prisma migrate` への切り替え（本番運用時）

## 8. テスト方針

- `domain/` は単体テストを必須とする。状態遷移表のすべての遷移、税の端数、分納の残数、仕訳の貸借一致を確かめる。
- API は `fastify.inject` で、正常系・入力エラー・権限エラー（他社の顧客データを見られないこと）を確かめる。
- 帳票は「必要な項目が入っていること」を確かめる。見た目は目で確認する。

## 9. やってはいけないこと

- フロント担当の承認なしに API 契約を変えること。
- 自動生成ファイル（`src/generated/api.d.ts`）を手で編集すること。
- `frontend/` や `資料/` 配下を変更すること。
- 業務ルールを `domain/` 以外に書くこと。金額を浮動小数点で計算すること。
- `.env`、`storage/`、`*.db` をコミットすること。
