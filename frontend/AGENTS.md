# frontend/AGENTS.md — PrintLink フロントエンド

フロントエンド担当（人・AI エージェント）向けの資料です。先にルートの `AGENTS.md` を読んでから、このファイルを読んでください。

## 1. 担当範囲

- `frontend/` 配下だけを変更する。`backend/`・`docs/design/openapi.yaml`・`資料/` は変更しない（API 契約の変更は §6 の手順）。
- 作るもの：
  - 社内向け管理ページ（営業・制作・経理・出荷・管理者）
  - 顧客向けページ（`/portal/...`）
  - 製造現場のタブレット表示（同じ社内ページを、タブレットでも操作しやすいレイアウトにする）
- 画面一覧・遷移・ワイヤーフレーム・デザインルールは `docs/design/06_画面設計.md` に従う。

## 2. 技術スタック

| 用途 | 採用 |
|---|---|
| 言語・ビルド | TypeScript（strict）、React 18、Vite |
| ルーティング | React Router v6 |
| サーバーの状態 | TanStack Query |
| API クライアント | openapi-typescript（型生成）＋ openapi-fetch |
| UI | Mantine v7（core / dates / notifications） |
| フォーム・入力チェック | React Hook Form ＋ Zod |
| モック | Prism（開発時、:4010）、MSW（テスト時） |
| テスト | Vitest ＋ Testing Library、E2E は Playwright（任意） |

選定理由は `docs/design/03_アーキテクチャ.md` §2 を参照。

## 3. ディレクトリ構成

```
frontend/src/
├── main.tsx
├── app/          … ルーター、レイアウト（サイドメニュー・ヘッダー）、認証ガード
├── api/
│   ├── schema.d.ts   … openapi.yaml から自動生成（手で編集しない）
│   ├── client.ts     … openapi-fetch のクライアント（X-Requested-With ヘッダーを自動で付ける）
│   └── hooks/        … リソースごとの TanStack Query フック（useCases, useQuote など）
├── features/     … 機能ごとの画面（auth, dashboard, cases, customers, quotes, approvals, orders,
│                    schedule, preflight, work-orders, production, shipments, delivery-notes,
│                    invoices, payments, receivables, costs, accounting, masters, users, imports,
│                    notifications, portal）
├── components/   … 共通部品（DataTable, StatusBadge, MoneyText, DateInput など）
├── lib/          … 表示用の整形（円・日付）、権限判定の補助
└── mocks/        … MSW のハンドラー（テスト用）
```

## 4. 開発の始め方

```bash
npm install          # リポジトリのルートで実行
npm run gen:api      # openapi.yaml から src/api/schema.d.ts を生成
npm run dev:mock     # Prism モック(:4010) + Vite(:5173)。バックエンドなしで開発できる
npm run dev          # 本物のバックエンド(:3000) + Vite(:5173)
```

- 接続先は `frontend/.env.local` の `VITE_API_TARGET` で切り替える（`http://localhost:4010` = モック、`http://localhost:3000` = 本物）。
- Prism は `openapi.yaml` の `example` を返す。画面確認に必要な例が足りないときは、バック担当に例の追加を依頼する（§6）。
- 【未確認】Prism モックは、ログインの Cookie がないと 401 を返す可能性がある。その場合は、モックを使うときだけ Vite のプロキシ設定でダミーの Cookie（`pl_session`）を付けて回避する。最初に起動したときに確認し、結果をここに書き足すこと。
- `openapi.yaml` は YAML として正しく読み込めるかをまだ確かめていない。M0 で最初に `npm run dev:mock` を起動し、エラーが出たらバック担当に知らせる。
- ブランチ名は `feat/fe-<内容>`。API 契約の変更は `api/<内容>` ブランチで出す（`09_開発計画と分担.md` §4）。
- 開発用ログイン：`sales@example.com` など（パスワードは `password123`）。一覧は `03_アーキテクチャ.md` §7。

## 5. 実装の順番（マイルストーン）

`docs/design/09_開発計画と分担.md` が正。概要は次のとおり。

0. **M0 準備**：Vite＋React＋Mantine の雛形、ルーター、レイアウト、openapi-fetch クライアント、共通部品
1. **M1（段階1）**：ログイン・レイアウト・権限によるメニューの出し分け → トップ画面（案件一覧・やることリスト）→ 顧客台帳・マスタ → 受付 → 納期確認 → 見積作成と値引き承認 → 受注 → 顧客向けページ（見積依頼・履歴・再注文）
2. **M2（段階2）**：入稿データの確認チェックリスト → 作業指示 → 工程表（予約）→ 製造実績入力（タブレット）→ 出荷・分納 → 納品明細
3. **M3（段階3）**：請求書 → 入金・消込 → 売掛金 → 原価・粗利 → 仕訳・帳簿・試算表・CSV 出力

## 6. API 契約の守り方

- API は必ず `src/api/client.ts`（型付き）経由で呼ぶ。`fetch` を直接使わない。URL を文字列で組み立てない。
- `schema.d.ts` に無いフィールドを使わない。必要なら**先に契約を変える**：
  1. `docs/design/openapi.yaml` と `05_API設計.md` を直す PR を出す（フロントのコードは含めない）
  2. バック担当が承認してマージ
  3. `npm run gen:api` を実行し、型に合わせて画面を直す
- エラー応答の形と表示方法は `05_API設計.md` に従う（入力エラーはフォームの項目の下、それ以外は通知で表示）。

## 7. コーディング規約

- 画面は `features/<機能>/` にまとめ、2つ以上の機能で使う部品だけを `components/` に置く。
- サーバーのデータは TanStack Query で持つ。同じデータを `useState` やグローバルな状態にコピーしない。
- 金額・数量・税の**計算はしない**（表示だけ）。計算結果はバックエンドから受け取る。見積の自動計算もプレビュー用の API を呼ぶ。
- 権限によるボタンの出し分けは見た目のためだけ。本当のチェックはサーバーが行う。
- 状態（案件の状態など）の表示名と色は `components/StatusBadge` にまとめ、画面ごとに書かない。
- 日本語の UI 文言は、`06_画面設計.md` の用語に合わせる（例：「受注確定」「分納中」）。
- 入力チェック（必須・桁・マイナス禁止など）は Zod で書き、サーバー側のチェックと同じ条件にする。
- アクセシビリティ：入力欄には必ずラベルを付ける。色だけで状態を表さない（文字も添える）。
- テスト：画面ごとに「表示できる」「主要な操作ができる」「エラーを表示できる」を MSW で確認する。

## 8. やってはいけないこと

- API 契約（`openapi.yaml`）を、バック担当の承認なしに変えること。
- 自動生成ファイル（`src/api/schema.d.ts`）を手で編集すること。
- `backend/` 配下や `資料/` 配下を変更すること。
- 業務ルール（状態遷移の可否、金額・税・残数の計算、仕訳）をフロントで実装すること。
- `.env.local` やパスワードをコミットすること。
