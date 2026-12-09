# 05 API 設計

- **API 契約の正は [`openapi.yaml`](openapi.yaml)** です。本書は方針と一覧（読みやすい目次）です。食い違いがあれば `openapi.yaml` を正とし、本書を直してください。
- フロント担当とバック担当の境界はこの契約です。変更の手順は [09_開発計画と分担.md](09_開発計画と分担.md) §4。

## 1. 設計方針

### 1.1 基本

| 項目 | ルール |
|---|---|
| ベース URL | `/api/v1`（フロントからは相対パス。Vite のプロキシで backend またはモックへ） |
| 形式 | JSON（UTF-8）。ファイルのダウンロードだけ PDF / xlsx / CSV、アップロードは `multipart/form-data` |
| パス | 資源名は**英小文字・複数形・ケバブケース**（`/due-date-inquiries`）。ID は `{caseId}` のようにキャメルケース |
| 操作 | 取得 `GET`、作成 `POST`、部分更新 `PATCH`、全体置換 `PUT`（自社情報のみ）、削除 `DELETE`（下書きなど限られたもの）。**業務の操作（承認・送付・確定・取消）は `POST /資源/{id}/動詞`**（例 `POST /quotes/{quoteId}/approve`） |
| JSON のキー | キャメルケース（`requestedDueDate`）。DB のスネークケースとは backend で変換 |
| 区分値 | 英大文字のスネークケース（`PARTIALLY_SHIPPED`）。画面の表示名はフロントの辞書（`lib/labels.ts`）で変換 |
| 日付・日時 | 日付は `YYYY-MM-DD`（`format: date`）、日時は ISO 8601 の `+09:00` 付き（`2026-12-09T10:30:00+09:00`） |
| 金額・数量 | 整数（円・部）。`Money` スキーマは `integer` |
| 状態の変更 | 状態を直接書き換える API は作らない（例：`PATCH /cases/{id}` で `status` は変えられない） |
| operationId | 動詞＋名詞のキャメルケース（`listCases`, `createCase`, `approveQuote`）。バックエンドのハンドラー名とフロントのフック名の元になる |
| 拡張項目 | `x-roles`：使えるロール、`x-stage`：開発段階（1〜3）。モックや実装の優先順位に使う |

### 1.2 一覧取得とページング

- クエリ `page`（1始まり、既定 1）と `pageSize`（既定 20、最大 100）。
- 並び替えは `sort`（例 `sort=-receivedDate` で降順。使える値は各 API に enum で記載）。
- レスポンスの形は共通：

```json
{
  "items": [ ... ],
  "page": 1,
  "pageSize": 20,
  "total": 135
}
```

- マスタの選択肢取得（`/product-types` など件数が少ないもの）はページングせず `items` だけ返す。

### 1.3 エラー形式

すべてのエラーは同じ形で返します。

```json
{
  "code": "VALIDATION_ERROR",
  "message": "入力内容に誤りがあります。",
  "details": [
    { "field": "quantity", "message": "1以上の数を入力してください。" }
  ]
}
```

| HTTP | code | いつ | フロントの対応 |
|---|---|---|---|
| 400 | `VALIDATION_ERROR` | 形式・必須・範囲のエラー | `details[].field` の項目の下にメッセージを出す |
| 401 | `UNAUTHENTICATED` | 未ログイン・セッション切れ | ログイン画面へ |
| 403 | `FORBIDDEN` | ロール・担当範囲の外 | 「権限がありません」を表示 |
| 404 | `NOT_FOUND` | ない、または見る権限がない（顧客向け API は他社データも 404） | 一覧へ戻る |
| 409 | `CONFLICT` | 楽観ロックの競合（`version` 不一致） | 「他の人が更新しました。再読み込みしてください」 |
| 409 | `SCHEDULE_CONFLICT` | 工程予約の時間が重なる。`details` に重なった予約 | 重なった予約を表示 |
| 422 | `INVALID_STATE` | その状態ではできない操作（例：送付済み見積の編集） | メッセージを表示 |
| 422 | `BUSINESS_RULE` | 業務ルール違反（例：残数を超える出荷、承認なしで送付、締めた月への仕訳） | メッセージを表示 |
| 500 | `INTERNAL_ERROR` | 想定外のエラー | 「時間をおいて再度お試しください」 |

- `message` は**そのまま画面に出せる日本語**で返す。

### 1.4 楽観ロック

- 更新できる資源のレスポンスには `version`（整数）を含める。
- `PATCH` と状態を変える `POST`（`/approve` など）のリクエストボディには、画面で読み込んだときの `version` を入れる。一致しなければ 409 `CONFLICT`。

### 1.5 認証・認可

- `POST /auth/login` 成功で Cookie `pl_session` が付く。以降の API は Cookie で認証。
- 更新系（GET 以外）はヘッダー `X-Requested-With: PrintLink` が必要（CSRF 対策）。
- 各 API の `x-roles` にないロールは 403。さらにサービス層で担当範囲をチェック（[03_アーキテクチャ.md](03_アーキテクチャ.md) §4）。
- 顧客ユーザーは `/portal/*` と `/auth/*`、`/notifications` だけ使える。

### 1.6 社内用と顧客用で返す項目を分ける

- 顧客向け API（`/portal/*`）は、原価・粗利・社内メモ・承認の経緯を**返さない**専用のスキーマ（`PortalCase` など）を使う。社内用スキーマを使い回さない。

## 2. エンドポイント一覧

「段階」は [01_要件定義.md](01_要件定義.md) §1.2 の段階。ロールの略：CU＝CUSTOMER、SA＝SALES、PR＝PRODUCTION、AC＝ACCOUNTING、SH＝SHIPPING、AD＝ADMIN、社内＝CU 以外すべて。

### 2.1 認証・共通（段階1）

| メソッド | パス | operationId | 説明 | ロール | 画面 |
|---|---|---|---|---|---|
| POST | /auth/login | login | ログイン | 全員（未ログイン） | SCR-001, CUS-001 |
| POST | /auth/logout | logout | ログアウト | 全員 | 共通 |
| GET | /auth/me | getMe | ログイン中のユーザー | 全員 | 共通 |
| GET | /dashboard/summary | getDashboardSummary | トップ画面の件数・注意案件（F10-01） | 社内 | SCR-010 |
| GET | /me/tasks | listMyTasks | やることリスト（F10-02） | 社内 | SCR-010 |
| GET | /notifications | listNotifications | 自分宛の通知 | 全員 | 共通ヘッダー, SCR-140 |
| POST | /notifications/{notificationId}/read | markNotificationRead | 既読にする | 全員 | 共通ヘッダー |
| POST | /notifications/read-all | markAllNotificationsRead | すべて既読 | 全員 | SCR-140 |

### 2.2 ユーザー・マスタ（段階1、一部 2・3）

| メソッド | パス | operationId | 説明 | ロール | 段階 | 画面 |
|---|---|---|---|---|---|---|
| GET | /users | listUsers | ユーザー一覧（担当者の選択肢にも使う） | 社内 | 1 | SCR-120 ほか |
| POST | /users | createUser | ユーザー登録 | AD | 1 | SCR-120 |
| GET | /users/{userId} | getUser | | AD | 1 | SCR-120 |
| PATCH | /users/{userId} | updateUser | ロール・承認フラグ・無効化・パスワード再設定 | AD | 1 | SCR-120 |
| GET | /items | listItems | 品目（単価表）一覧。`category` で絞込、現在の単価付き | 社内 | 1 | SCR-111, SCR-030 |
| POST | /items | createItem | | AD, AC | 1 | SCR-111 |
| GET | /items/{itemId} | getItem | | 社内 | 1 | SCR-111 |
| PATCH | /items/{itemId} | updateItem | | AD, AC | 1 | SCR-111 |
| GET | /items/{itemId}/prices | listItemPrices | 単価履歴 | 社内 | 1 | SCR-111 |
| POST | /items/{itemId}/prices | createItemPrice | 新しい単価（適用開始日つき） | AD, AC | 1 | SCR-111 |
| GET | /product-types | listProductTypes | 商品区分 | 社内 | 1 | 各フォーム |
| POST | /product-types | createProductType | | AD | 1 | SCR-112 |
| PATCH | /product-types/{productTypeId} | updateProductType | | AD | 1 | SCR-112 |
| GET | /equipments | listEquipments | 設備・外注先 | 社内 | 1 | SCR-060, SCR-113 |
| POST | /equipments | createEquipment | | AD | 1 | SCR-113 |
| PATCH | /equipments/{equipmentId} | updateEquipment | | AD | 1 | SCR-113 |
| GET | /holidays | listHolidays | 休日 | 社内 | 1 | SCR-114 |
| POST | /holidays | createHoliday | | AD | 1 | SCR-114 |
| DELETE | /holidays/{holidayId} | deleteHoliday | | AD | 1 | SCR-114 |
| GET | /company-settings | getCompanySettings | 自社情報 | 社内 | 1 | SCR-119 |
| PUT | /company-settings | updateCompanySettings | | AD | 1 | SCR-119 |
| GET | /carriers | listCarriers | 配送業者 | 社内 | 2 | SCR-070, SCR-115 |
| POST | /carriers | createCarrier | | AD | 2 | SCR-115 |
| PATCH | /carriers/{carrierId} | updateCarrier | | AD | 2 | SCR-115 |
| GET | /checklist-items | listChecklistItems | 入稿確認項目 | 社内 | 2 | SCR-050, SCR-116 |
| POST | /checklist-items | createChecklistItem | | AD, PR | 2 | SCR-116 |
| PATCH | /checklist-items/{checklistItemId} | updateChecklistItem | | AD, PR | 2 | SCR-116 |
| GET | /delivery-note-formats | listDeliveryNoteFormats | 納品明細書式 | 社内 | 2 | SCR-117 |
| POST | /delivery-note-formats | createDeliveryNoteFormat | テンプレート xlsx と列の対応を登録（multipart） | AD, SA | 2 | SCR-117 |
| PATCH | /delivery-note-formats/{formatId} | updateDeliveryNoteFormat | | AD, SA | 2 | SCR-117 |
| GET | /accounts | listAccounts | 勘定科目 | AC, AD | 3 | SCR-118 |
| POST | /accounts | createAccount | | AC, AD | 3 | SCR-118 |
| PATCH | /accounts/{accountId} | updateAccount | | AC, AD | 3 | SCR-118 |

### 2.3 顧客（段階1）

| メソッド | パス | operationId | 説明 | ロール | 画面 |
|---|---|---|---|---|---|
| GET | /customers | listCustomers | 顧客一覧・検索（コード・名前・カナ） | 社内 | SCR-100 |
| POST | /customers | createCustomer | 顧客登録（顧客コード自動採番、似た名前の警告は `warnings` で返す） | SA, AC, AD | SCR-100 |
| GET | /customers/{customerId} | getCustomer | | 社内 | SCR-101 |
| PATCH | /customers/{customerId} | updateCustomer | 締め日・支払条件・請求方法は AC, AD のみ | SA, AC, AD | SCR-101 |
| GET | /customers/{customerId}/history | getCustomerHistory | 取引履歴（案件・見積・受注・出荷・請求・入金）F03-03 | 社内 | SCR-101 |
| GET | /customers/{customerId}/delivery-addresses | listDeliveryAddresses | 納品先 | 社内 | SCR-101, SCR-022 |
| POST | /customers/{customerId}/delivery-addresses | createDeliveryAddress | | SA, AD | SCR-101 |
| PATCH | /delivery-addresses/{deliveryAddressId} | updateDeliveryAddress | | SA, AD | SCR-101 |

### 2.4 案件・納期確認・工程予約（段階1、工程表の一部は 2）

| メソッド | パス | operationId | 説明 | ロール | 段階 | 画面 |
|---|---|---|---|---|---|---|
| GET | /cases | listCases | 案件一覧・検索（状態・顧客・担当・納期・番号） | 社内 | 1 | SCR-020 |
| POST | /cases | createCase | 受付登録（T01） | SA, AD | 1 | SCR-022 |
| GET | /cases/{caseId} | getCase | 案件詳細（見積・受注などの要約を含む） | 社内 | 1 | SCR-021 |
| PATCH | /cases/{caseId} | updateCase | 仕様・納期・担当の変更（ORDERED 以降は一部のみ） | SA, AD | 1 | SCR-022 |
| POST | /cases/{caseId}/copy | copyCase | 過去案件を写して新しい案件（再注文・再見積）F03-04 | SA, AD | 1 | SCR-021, SCR-101 |
| POST | /cases/{caseId}/lose | loseCase | 失注（T03） | SA, AD | 1 | SCR-021 |
| POST | /cases/{caseId}/cancel | cancelCase | 取消（T06） | SA, AD | 1 | SCR-021 |
| GET | /cases/{caseId}/activities | listCaseActivities | やり取りの記録 | 社内 | 1 | SCR-021 |
| POST | /cases/{caseId}/comments | createCaseComment | コメント投稿 | 社内 | 1 | SCR-021 |
| GET | /cases/{caseId}/attachments | listCaseAttachments | 添付一覧 | 社内 | 1 | SCR-021 |
| POST | /cases/{caseId}/attachments | uploadCaseAttachment | 添付（multipart） | SA, PR, AD | 1 | SCR-021 |
| GET | /attachments/{attachmentId}/file | downloadAttachment | 添付のダウンロード | 社内 | 1 | SCR-021 |
| POST | /cases/{caseId}/due-date-inquiries | createDueDateInquiry | 納期確認の依頼 F05-01 | SA, AD | 1 | SCR-021 |
| GET | /due-date-inquiries | listDueDateInquiries | 納期確認の一覧（`status=OPEN` で未回答） | 社内 | 1 | SCR-023 |
| POST | /due-date-inquiries/{inquiryId}/answer | answerDueDateInquiry | 回答＋仮押さえ F05-03/04 | PR, AD | 1 | SCR-023 |
| GET | /schedule/reservations | listReservations | 予約一覧（期間・設備で絞込） | 社内 | 1 | SCR-060 |
| POST | /schedule/reservations | createReservation | 予約の追加（仮押さえ／受注後の工程・刷り直し・残数） | PR, AD | 1 | SCR-060 |
| PATCH | /schedule/reservations/{reservationId} | updateReservation | 日時・設備・担当の変更、実績開始・終了 | PR, AD | 1 | SCR-060 |
| POST | /schedule/reservations/{reservationId}/release | releaseReservation | 解放 | PR, AD | 1 | SCR-060 |
| GET | /schedule/availability | getAvailability | 空き枠の検索 F05-02 | 社内 | 1 | SCR-023, SCR-060 |

### 2.5 見積・承認・受注（段階1）

| メソッド | パス | operationId | 説明 | ロール | 画面 |
|---|---|---|---|---|---|
| POST | /quotes/calculate | calculateQuote | 保存せずに金額を計算（画面の自動計算用）F02-02 | SA, AD | SCR-030 |
| GET | /quotes | listQuotes | 見積一覧 | 社内 | SCR-020 |
| POST | /cases/{caseId}/quotes | createQuote | 見積作成（T02）。案件の仕様から明細の初期値を作るには `fromCaseSpec=true` | SA, AD | SCR-030 |
| GET | /quotes/{quoteId} | getQuote | | 社内 | SCR-030 |
| PATCH | /quotes/{quoteId} | updateQuote | 下書き（DRAFT）のみ編集可 | SA, AD | SCR-030 |
| POST | /quotes/{quoteId}/revise | reviseQuote | 新しい版を作る（F04-02） | SA, AD | SCR-030 |
| POST | /quotes/{quoteId}/request-approval | requestQuoteApproval | 値引き承認の依頼 | SA, AD | SCR-030 |
| POST | /quotes/{quoteId}/approve | approveQuote | 承認 | 承認フラグ保持者 | SCR-031 |
| POST | /quotes/{quoteId}/reject | rejectQuote | 差し戻し（コメント必須） | 承認フラグ保持者 | SCR-031 |
| POST | /quotes/{quoteId}/send | sendQuote | 送付（PDF 生成・顧客に公開・メール） | SA, AD | SCR-030 |
| GET | /quotes/{quoteId}/pdf | getQuotePdf | 見積書 PDF（送付前はプレビュー） | 社内 | SCR-030 |
| GET | /approvals | listApprovals | 承認依頼の一覧（既定は自分が承認できる未決定のもの） | 社内 | SCR-031 |
| GET | /orders | listOrders | 受注一覧（`hasRemaining=true` で残数あり＝分納一覧） | 社内 | SCR-020, SCR-071 |
| POST | /orders | createOrder | 受注登録（T04） | SA, AD | SCR-040 |
| GET | /orders/{orderId} | getOrder | | 社内 | SCR-040, SCR-021 |
| PATCH | /orders/{orderId} | updateOrder | 入稿データ名・納品先・顧客発注番号・備考 | SA, AD | SCR-040 |

### 2.6 製造・出荷・納品明細（段階2）

| メソッド | パス | operationId | 説明 | ロール | 画面 |
|---|---|---|---|---|---|
| GET | /orders/{orderId}/progress | getOrderProgress | 受注部数・良品累計・出荷累計・残数・出荷可能数 | 社内 | SCR-021, SCR-070 |
| GET | /orders/{orderId}/preflight-checks | listPreflightChecks | 入稿確認の履歴 | 社内 | SCR-050 |
| POST | /orders/{orderId}/preflight-checks | createPreflightCheck | チェックリストを記入（F06-01） | PR, AD | SCR-050 |
| GET | /work-orders | listWorkOrders | 作業指示の一覧 | 社内 | SCR-051, SCR-061 |
| POST | /orders/{orderId}/work-orders | createWorkOrder | 作業指示の発行（T05。kind=REPRINT/REMAINDER も） | PR, AD | SCR-051 |
| GET | /work-orders/{workOrderId} | getWorkOrder | | 社内 | SCR-051 |
| PATCH | /work-orders/{workOrderId} | updateWorkOrder | | PR, AD | SCR-051 |
| GET | /work-orders/{workOrderId}/pdf | getWorkOrderPdf | 作業指示書 PDF | 社内 | SCR-051 |
| GET | /work-orders/{workOrderId}/results | listProductionResults | 実績一覧 | 社内 | SCR-061 |
| POST | /work-orders/{workOrderId}/results | createProductionResult | 良品数・不良数の入力（F07-02） | PR, AD | SCR-061 |
| POST | /work-orders/{workOrderId}/shortage-decision | decideShortage | 不足時の対応（刷り直し／分納）F07-03 | PR, AD | SCR-061 |
| POST | /orders/{orderId}/split-agreements | createSplitAgreement | 分納の合意記録 F08-03 | SA, AD | SCR-071 |
| GET | /shipments | listShipments | 出荷一覧 | 社内 | SCR-070 |
| POST | /shipments | createShipment | 出荷登録（PLANNED） | SH, AD | SCR-070 |
| GET | /shipments/{shipmentId} | getShipment | | 社内 | SCR-070 |
| PATCH | /shipments/{shipmentId} | updateShipment | PLANNED のみ | SH, AD | SCR-070 |
| POST | /shipments/{shipmentId}/confirm | confirmShipment | 出荷確定（T07/T08。段階3以降は売上計上） | SH, AD | SCR-070 |
| POST | /shipments/{shipmentId}/cancel | cancelShipment | 出荷取消（T13） | SH, AD | SCR-070 |
| GET | /shipments/{shipmentId}/label | getShipmentLabel | 配送ラベル PDF | SH, AD | SCR-070 |
| POST | /shipments/{shipmentId}/delivery-notes | createDeliveryNote | 納品明細の作成（F09-01） | SA, SH, AD | SCR-072 |
| GET | /delivery-notes | listDeliveryNotes | 納品明細の一覧（`sent=false` で未送付） | 社内 | SCR-072 |
| GET | /delivery-notes/{deliveryNoteId}/file | downloadDeliveryNote | Excel ダウンロード | 社内 | SCR-072 |
| POST | /delivery-notes/{deliveryNoteId}/send | sendDeliveryNote | 送付（F09-03） | SA, AD | SCR-072 |

### 2.7 請求・入金・原価・会計（段階3）

| メソッド | パス | operationId | 説明 | ロール | 画面 |
|---|---|---|---|---|---|
| GET | /sales | listSales | 売上一覧（`invoiced=false` で未請求） | AC, AD, SA(○) | SCR-080 |
| GET | /billing/candidates | listBillingCandidates | 請求候補（顧客ごとの未請求売上と締め日） | AC, AD | SCR-080 |
| GET | /invoices | listInvoices | 請求書一覧 | AC, AD, SA(○) | SCR-081 |
| POST | /invoices | createInvoice | 請求書の下書き作成（売上IDの指定、または顧客＋締め日） | AC, AD | SCR-080 |
| GET | /invoices/{invoiceId} | getInvoice | | AC, AD, SA(○) | SCR-081 |
| PATCH | /invoices/{invoiceId} | updateInvoice | 下書きの発行日・備考・明細の除外 | AC, AD | SCR-081 |
| DELETE | /invoices/{invoiceId} | deleteInvoice | 下書きの削除 | AC, AD | SCR-081 |
| POST | /invoices/{invoiceId}/issue | issueInvoice | 発行（採番・税計算・PDF。T09） | AC, AD | SCR-081 |
| POST | /invoices/{invoiceId}/send | sendInvoice | 送付（メール・顧客向けページ） | AC, AD | SCR-081 |
| POST | /invoices/{invoiceId}/cancel | cancelInvoice | 取消（T11） | AC, AD | SCR-081 |
| GET | /invoices/{invoiceId}/pdf | getInvoicePdf | 請求書 PDF | AC, AD, SA | SCR-081 |
| GET | /payments | listPayments | 入金一覧（`unallocated=true` で未消込あり） | AC, AD | SCR-082 |
| POST | /payments | createPayment | 入金登録（入金仕訳） | AC, AD | SCR-082 |
| GET | /payments/{paymentId} | getPayment | | AC, AD | SCR-082 |
| POST | /payments/{paymentId}/cancel | cancelPayment | 入金の取消（消込なしのみ・逆仕訳） | AC, AD | SCR-082 |
| GET | /payments/{paymentId}/allocation-candidates | listAllocationCandidates | 消込候補の請求書 | AC, AD | SCR-082 |
| POST | /payments/{paymentId}/allocations | createAllocations | 消込（T10） | AC, AD | SCR-082 |
| DELETE | /payments/{paymentId}/allocations/{allocationId} | deleteAllocation | 消込の取消（T12） | AC, AD | SCR-082 |
| GET | /receivables | listReceivables | 顧客別売掛金残高・年齢表 | AC, AD, SA(○) | SCR-083 |
| GET | /receivables/overdue | listOverdueInvoices | 期日超過の請求 | AC, AD, SA(○) | SCR-083 |
| GET | /cost-entries | listCostEntries | 原価一覧（案件で絞込） | AC, PR, AD, SA(○) | SCR-084 |
| POST | /cost-entries | createCostEntry | 原価の記録（ACTUAL は原価仕訳） | AC, PR, AD | SCR-084 |
| PATCH | /cost-entries/{costEntryId} | updateCostEntry | 変更（ACTUAL は逆仕訳＋新仕訳） | AC, PR, AD | SCR-084 |
| DELETE | /cost-entries/{costEntryId} | deleteCostEntry | 削除（ESTIMATE のみ） | AC, AD | SCR-084 |
| GET | /profits/cases | listCaseProfits | 案件別の粗利 | AC, AD, SA(○) | SCR-085 |
| GET | /profits/customers | listCustomerProfits | 顧客別の粗利 | AC, AD, SA(○) | SCR-085 |
| GET | /journal-entries | listJournalEntries | 仕訳一覧 | AC, AD | SCR-090 |
| POST | /journal-entries | createJournalEntry | 手動仕訳 | AC, AD | SCR-090 |
| GET | /journal-entries/{journalEntryId} | getJournalEntry | | AC, AD | SCR-090 |
| POST | /journal-entries/{journalEntryId}/reverse | reverseJournalEntry | 逆仕訳で取消 | AC, AD | SCR-090 |
| GET | /reports/journal | getJournalReport | 仕訳帳（`format=json|pdf|xlsx`） | AC, AD | SCR-090 |
| GET | /reports/general-ledger | getGeneralLedger | 総勘定元帳 | AC, AD | SCR-091 |
| GET | /reports/trial-balance | getTrialBalance | 試算表 | AC, AD | SCR-092 |
| GET | /reports/monthly-summary | getMonthlySummary | 月次集計（売上・粗利・売掛金・刷り直し件数） | AC, AD | SCR-093 |
| GET | /accounting-periods | listAccountingPeriods | 会計月の一覧と締め状態 | AC, AD | SCR-094 |
| POST | /accounting-periods/{period}/close | closeAccountingPeriod | 月次締め | AC, AD | SCR-094 |
| POST | /accounting-periods/{period}/reopen | reopenAccountingPeriod | 締めの解除 | AD | SCR-094 |
| GET | /exports/journals | exportJournalsCsv | 会計ソフト向け CSV（`format=yayoi|generic`） | AC, AD | SCR-094 |

### 2.8 データ移行（段階1、出荷は 2）

| メソッド | パス | operationId | 説明 | ロール | 画面 |
|---|---|---|---|---|---|
| POST | /imports | createImport | Excel をアップロードして取込（`dryRun=true` で確認のみ） | AD | SCR-130 |
| GET | /imports | listImports | 取込の履歴 | AD | SCR-130 |
| GET | /imports/{importId} | getImport | 結果とエラー行 | AD | SCR-130 |

### 2.9 顧客向け（/portal）

| メソッド | パス | operationId | 説明 | 段階 | 画面 |
|---|---|---|---|---|---|
| GET | /portal/options | getPortalOptions | 見積依頼フォームの選択肢（商品区分・用紙・サイズ・自社の納品先） | 1 | CUS-020 |
| POST | /portal/quote-requests | createPortalQuoteRequest | 見積依頼（T01） | 1 | CUS-020 |
| GET | /portal/cases | listPortalCases | 自社の依頼・取引の一覧 | 1 | CUS-010, CUS-030 |
| GET | /portal/cases/{caseId} | getPortalCase | 依頼の詳細（見積・納品状況） | 1 | CUS-021 |
| POST | /portal/cases/{caseId}/reorder | reorderPortalCase | 前回と同じ内容で再注文（新しい見積依頼を作る） | 1 | CUS-030 |
| GET | /portal/quotes/{quoteId}/pdf | getPortalQuotePdf | 送付済み見積書 PDF | 1 | CUS-021 |
| POST | /portal/quotes/{quoteId}/accept | acceptPortalQuote | 見積の承諾（発注）【仮定 A-05】 | 1 | CUS-021 |
| GET | /portal/delivery-notes/{deliveryNoteId}/file | downloadPortalDeliveryNote | 送付済み納品明細 | 2 | CUS-021 |
| GET | /portal/invoices | listPortalInvoices | 発行済み請求書の一覧 | 3 | CUS-040 |
| GET | /portal/invoices/{invoiceId}/pdf | getPortalInvoicePdf | 請求書 PDF | 3 | CUS-040 |

## 3. 主要な業務ルールと API の対応（バック担当向け）

| ルール | 実装する API | 実装場所（backend） |
|---|---|---|
| 状態遷移のチェック（T01〜T13） | 状態を変えるすべての POST | `domain/caseStatus.ts` |
| 単価の適用・金額・値引・税の計算 | calculateQuote, createQuote, updateQuote | `domain/pricing.ts`, `domain/tax.ts` |
| 値引きありは承認なしで送付不可、承認者≠作成者 | sendQuote, approveQuote | `services/quoteService.ts` |
| 予約の重なり禁止 | answerDueDateInquiry, createReservation, updateReservation | `domain/schedule.ts` |
| 受注で仮押さえを確定、失注・期限切れで解放 | createOrder, loseCase, 定期処理 | `services/orderService.ts`, `jobs/expireQuotes.ts` |
| 入稿確認 OK まで作業指示不可 | createWorkOrder | `services/workOrderService.ts` |
| 残数を超える出荷不可、出荷可能数のチェック | createShipment, confirmShipment | `domain/splitDelivery.ts` |
| 出荷確定で売上・仕訳 | confirmShipment | `services/salesService.ts`, `domain/journalRules.ts` |
| 1売上は1請求のみ、税率ごとの端数処理 | createInvoice, issueInvoice | `domain/tax.ts`, `services/invoiceService.ts` |
| 消込の上限 | createAllocations | `services/paymentService.ts` |
| 締めた月に仕訳不可 | 仕訳を作るすべての処理 | `services/journalService.ts` |
| 顧客は自社データのみ | /portal/* | `plugins/auth.ts` ＋ 各 portal サービス |
