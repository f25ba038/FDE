# 02 業務フロー（To-Be）と状態遷移

- 現行（As-Is）の26手順は [AGENTS.md](../../AGENTS.md) §4 と `資料/現行業務/業務フロー.html` を参照。
- 図は Mermaid で書いています（GitHub や VS Code の Mermaid プレビューで表示できます）。
- 機能ID（F01-01 など）は [01_要件定義.md](01_要件定義.md) のものです。

## 1. 改善後の業務フロー（全体）

ポイントは次の5つです。

1. **入力は1回**：受付で入れた顧客・商品・部数・用紙・納期は、見積 → 受注 → 作業指示 → 出荷 → 納品明細 → 請求に引き継がれる。
2. **チャット・メールの代わりに案件の記録**：納期確認・承認・再入稿依頼は PrintLink 上で依頼し、通知が飛び、案件のやり取りの記録に残る。
3. **見積時に工程の枠を仮押さえ**：受注で確定、失注・期限切れで解放。
4. **抜けていた手順を追加**：入稿データ確認、分納の残数の再製造、請求・入金・会計。
5. **紙をなくす**：作業指示と良品数はタブレットで見る・入れる。

### 1.1 段階1：受付〜受注

```mermaid
flowchart TD
  subgraph 顧客
    C1([見積依頼<br/>顧客向けページ or メール・電話])
    C2{別の納期で<br/>進める？}
    C3([見積を確認して<br/>承諾・発注])
  end
  subgraph 営業
    S1[受付登録<br/>SCR-022 / F01-01<br/>顧客・商品区分・部数・用紙・希望納期を選択入力]
    S2[納期確認を依頼<br/>F05-01]
    S3[別の納期を顧客に提案<br/>同じ案件のまま F05-06]
    S4[見積作成<br/>SCR-030 / F04-01<br/>単価表で自動計算]
    S5{値引きあり？}
    S6[承認依頼<br/>F04-03]
    S7[見積書PDFを送付<br/>F04-05, F04-06]
    S8{部数・仕様・納期は<br/>見積と同じ？}
    S9[再見積（新しい版）<br/>F04-02]
    S10[受注登録<br/>SCR-040<br/>見積から自動で引き継ぎ]
    SL([失注登録 → 仮押さえ解放])
  end
  subgraph 制作
    P1[空き枠を確認<br/>SCR-060]
    P2{希望納期に<br/>間に合う？}
    P3[納期回答＋仮押さえ<br/>F05-03, F05-04]
    P4[別納期で回答＋仮押さえ]
  end
  subgraph 承認者["承認者（初期は経理）"]
    A1{値引きを承認？<br/>SCR-031}
  end
  C1 --> S1 --> S2 --> P1 --> P2
  P2 -- はい --> P3 --> S4
  P2 -- いいえ --> P4 --> S3 --> C2
  C2 -- はい --> S4
  C2 -- いいえ --> SL
  S4 --> S5
  S5 -- なし --> S7
  S5 -- あり --> S6 --> A1
  A1 -- 承認 --> S7
  A1 -- 差し戻し --> S4
  S7 --> C3 --> S8
  S8 -- 同じ --> S10
  S8 -- 違う --> S9 --> S2
  S10 --> X([段階2へ：仮押さえが確定に])
```

### 1.2 段階2：製造〜納品

```mermaid
flowchart TD
  subgraph 制作
    P1[入稿データ確認<br/>チェックリスト SCR-050 / F06-01]
    P2{全項目OK？}
    P4[作業指示を発行<br/>SCR-051 / F07-01]
    P5[工程表で予定を確定・調整<br/>SCR-060 / F05-07]
    P6[印刷・加工]
    P7[良品数・不良数を入力<br/>タブレット SCR-061 / F07-02]
    P8{良品の累計は<br/>指示部数に足りる？}
    P9{納期までに<br/>刷り直せる？}
    P10[刷り直しの作業指示と工程予約<br/>F07-04, F05-08]
    P11[残数分の作業指示と工程予約<br/>F08-04]
  end
  subgraph 営業
    S1[顧客に再入稿を依頼<br/>F06-03]
    S2[顧客と分納を合意<br/>先に届ける部数・残りの予定日 F08-03]
    S3[納品明細を確認して送付<br/>SCR-072 / F09-01〜03]
  end
  subgraph 出荷
    H1[出荷登録<br/>SCR-070 / F08-01<br/>累計・残数は自動計算]
    H2[配送ラベルを出力して梱包・照合<br/>F08-05]
    H3[出荷確定 → 配送業者へ]
  end
  subgraph 顧客
    C1([再入稿])
    C2([印刷物と納品明細を受領])
  end
  IN([受注確定]) --> P1 --> P2
  P2 -- NG --> S1 --> C1 --> P1
  P2 -- OK --> P4 --> P5 --> P6 --> P7 --> P8
  P8 -- 足りる --> H1
  P8 -- 不足 --> P9
  P9 -- 刷り直す --> P10 --> P6
  P9 -- 間に合わない --> S2 --> H1
  H1 --> H2 --> H3 --> S3 --> C2
  H3 -- 残数あり --> P11 --> P6
  H3 -. 段階3 .-> ACC([経理へ「納品完了」通知 → 請求])
```

- 作業指示書は画面で見るのが基本です。紙が必要な場合だけ PDF を印刷します（F07-01）。
- 「出荷確定」＝ 配送業者に渡した時点。本システムでは**この時点を「納品完了」とみなして請求の合図を出します**（出荷基準。[08_会計設計.md](08_会計設計.md)）。

### 1.3 段階3：請求・入金・会計

```mermaid
flowchart TD
  subgraph システム
    Y1[出荷確定で売上を計上<br/>売上仕訳を自動作成 F11-01]
    Y2[経理へ通知<br/>納品済み未請求に表示 F11-02]
    Y5[入金仕訳を自動作成]
    Y6[全額消込で案件を完了に]
  end
  subgraph 経理
    K1{顧客の請求方法}
    K2[出荷ごとに請求書作成<br/>F11-03]
    K3[締め日に期間内の売上を<br/>まとめて請求書作成 F11-04]
    K4[請求書を発行・送付<br/>PDF / メール / 顧客向けページ F11-06]
    K5[入金を登録<br/>SCR-082 / F12-01]
    K6[消込<br/>F12-02]
    K7[原価を記録・確認<br/>SCR-084 / F13-02]
    K8[月次：試算表・月次集計を確認<br/>CSV出力 → 月次締め F14-05〜08]
  end
  subgraph 顧客
    C1([請求書を受領])
    C2([振込])
  end
  SHIP([出荷確定]) --> Y1 --> Y2 --> K1
  K1 -- 出荷ごと --> K2 --> K4
  K1 -- 締め日まとめ --> K3 --> K4
  K4 --> C1 --> C2 --> K5 --> Y5 --> K6 --> Y6
  K7 --> K8
  Y6 --> K8
```

## 2. 主要なやり取り（シーケンス図）

### 2.1 納期確認と仮押さえ（F05）

```mermaid
sequenceDiagram
  actor 営業
  participant FE as フロント
  participant API as API サーバー
  actor 制作
  営業->>FE: 案件詳細で「納期確認を依頼」
  FE->>API: POST /cases/{caseId}/due-date-inquiries
  API-->>制作: 通知（画面内＋メール）
  制作->>FE: 工程表で空き枠を確認
  FE->>API: GET /schedule/availability?equipmentId=..&from=..&to=..
  制作->>FE: 回答（可/別納期）と仮押さえする枠を選ぶ
  FE->>API: POST /due-date-inquiries/{inquiryId}/answer（reservations を含む）
  API->>API: 時間の重なりをチェック（重なれば 409）
  API->>API: 予約を TENTATIVE で登録、案件の回答納期を更新
  API-->>営業: 通知「納期回答あり」
```

### 2.2 値引き承認（F04-03, F04-04）

```mermaid
sequenceDiagram
  actor 営業
  participant API as API サーバー
  actor 承認者
  営業->>API: POST /quotes/{quoteId}/request-approval
  API->>API: 見積を PENDING_APPROVAL に
  API-->>承認者: 通知「承認依頼」
  承認者->>API: POST /quotes/{quoteId}/approve（または reject＋コメント）
  API->>API: 承認者・承認日時を記録、見積を APPROVED（差し戻しは DRAFT）
  API-->>営業: 通知「承認」または「差し戻し」
  営業->>API: POST /quotes/{quoteId}/send
  API->>API: 見積を SENT、PDF を生成、顧客向けページに公開
```

### 2.3 出荷から入金まで（F08, F11, F12）

```mermaid
sequenceDiagram
  actor 出荷
  actor 経理
  participant API as API サーバー
  actor 顧客
  出荷->>API: POST /shipments/{shipmentId}/confirm
  API->>API: 累計・残数を更新、案件を 分納中 or 出荷済み に
  API->>API: 売上（sales）と売上仕訳を作成
  API-->>経理: 通知「納品完了（請求してよい）」
  経理->>API: POST /invoices（saleIds または customerId＋締め日）
  経理->>API: POST /invoices/{invoiceId}/issue
  API->>API: 税率ごとに消費税を計算、端数調整仕訳、PDF 生成
  API-->>顧客: 請求書メール＋顧客向けページに公開
  顧客-->>経理: 振込
  経理->>API: POST /payments（入金登録 → 入金仕訳）
  経理->>API: POST /payments/{paymentId}/allocations（消込）
  API->>API: 請求書を PAID に、全額回収なら案件を 完了 に
```

## 3. 案件の状態遷移

### 3.1 状態一覧

| 状態コード | 表示名 | 意味 | 段階 |
|---|---|---|---|
| `RECEIVED` | 受付中 | 見積依頼を受け付けた。納期確認中を含む | 1 |
| `QUOTING` | 見積中 | 見積を作成中、承認中、送付済みで顧客の回答待ち | 1 |
| `ORDERED` | 受注確定 | 受注登録済み。入稿データ確認・作業指示の前 | 1 |
| `IN_PRODUCTION` | 製造中 | 作業指示を発行した | 2 |
| `PARTIALLY_SHIPPED` | 分納中 | 1回以上出荷し、残数がある | 2 |
| `SHIPPED` | 出荷済み | 全数を出荷した（＝納品完了。請求の合図） | 2 |
| `INVOICED` | 請求済み | この案件の売上がすべて発行済みの請求書に載った | 3 |
| `COMPLETED` | 完了 | この案件の請求がすべて入金で消し込まれた | 3 |
| `LOST` | 失注 | 顧客が発注しなかった（理由を記録） | 1 |
| `CANCELLED` | 取消 | 受注後に取り消した（出荷前に限る） | 1 |

- 状態は **API の操作の結果として自動で変わります**。状態を直接書き換える API はありません（F01-02）。
- 段階1の時点では `ORDERED` 以降の操作は Excel 運用（並行運用）です。段階2のリリースで `IN_PRODUCTION` 以降が使えるようになります。

### 3.2 状態遷移図

```mermaid
stateDiagram-v2
  [*] --> RECEIVED: 受付登録（営業）/ 見積依頼（顧客）
  RECEIVED --> QUOTING: 見積を作成（営業）
  RECEIVED --> LOST: 失注登録（営業）
  QUOTING --> ORDERED: 受注登録（営業）
  QUOTING --> LOST: 失注登録（営業）
  ORDERED --> IN_PRODUCTION: 作業指示を発行（制作）
  ORDERED --> CANCELLED: 取消（営業）
  IN_PRODUCTION --> PARTIALLY_SHIPPED: 出荷確定・残数あり（出荷）
  IN_PRODUCTION --> SHIPPED: 出荷確定・残数0（出荷）
  PARTIALLY_SHIPPED --> SHIPPED: 出荷確定・残数0（出荷）
  IN_PRODUCTION --> CANCELLED: 取消（営業・出荷実績なし）
  SHIPPED --> INVOICED: 全売上の請求書を発行（経理）
  INVOICED --> COMPLETED: 全請求を消込（経理）
  INVOICED --> SHIPPED: 請求書の取消（経理）
  COMPLETED --> INVOICED: 消込の取消（経理）
  SHIPPED --> PARTIALLY_SHIPPED: 出荷の取消（出荷・未請求に限る）
  LOST --> [*]
  CANCELLED --> [*]
  COMPLETED --> [*]
```

### 3.3 遷移条件

| No | 遷移 | きっかけ（API） | 誰が | 条件（満たさないとエラー） | 同時に起きること |
|---|---|---|---|---|---|
| T01 | なし → RECEIVED | `POST /cases`、`POST /portal/quote-requests`、`POST /cases/{caseId}/copy` | 営業 / 顧客 | 顧客・商品区分・部数（1以上）・希望納期が入っている | 案件番号を採番。担当営業（顧客の担当営業）に通知（顧客から来た場合） |
| T02 | RECEIVED → QUOTING | `POST /cases/{caseId}/quotes` | 営業 | 回答納期が決まっている（納期確認の回答あり、または営業が回答納期を入力） | 見積番号を採番 |
| T03 | RECEIVED/QUOTING → LOST | `POST /cases/{caseId}/lose` | 営業 | 失注理由を入力 | 仮押さえを全部解放（RELEASED）。有効な見積を `LOST` に |
| T04 | QUOTING → ORDERED | `POST /orders` | 営業 | 見積が `SENT` または `ACCEPTED`、有効期限内、値引きありなら承認済み | 受注番号を採番、仮押さえを確定（CONFIRMED）、確定納期を設定、制作に通知 |
| T05 | ORDERED → IN_PRODUCTION | `POST /orders/{orderId}/work-orders` | 制作 | 入稿データ確認がすべて OK / 対象外 | 作業指示を発行、出荷担当に予定を通知 |
| T06 | ORDERED/IN_PRODUCTION → CANCELLED | `POST /cases/{caseId}/cancel` | 営業 | 確定済みの出荷がない。取消理由を入力 | 予約を解放、作業指示を取消 |
| T07 | IN_PRODUCTION → PARTIALLY_SHIPPED | `POST /shipments/{shipmentId}/confirm` | 出荷 | 出荷数 ≤ 残数、出荷数 ≥ 1 | 出荷番号・分納回は登録時に採番済み。売上を計上（段階3以降）、経理へ通知 |
| T08 | IN_PRODUCTION/PARTIALLY_SHIPPED → SHIPPED | 同上 | 出荷 | 確定後の残数が 0 | 同上。担当営業へ「納品明細を送ってください」通知 |
| T09 | SHIPPED → INVOICED | `POST /invoices/{invoiceId}/issue` | 経理 | この案件の売上がすべて発行済みの請求書に載った | 請求番号を採番、PDF 生成 |
| T10 | INVOICED → COMPLETED | `POST /payments/{paymentId}/allocations` | 経理 | この案件に関係する請求書がすべて `PAID` | － |
| T11 | INVOICED → SHIPPED | `POST /invoices/{invoiceId}/cancel` | 経理 | 消込がない請求書であること | 売上を未請求に戻す、端数調整仕訳を逆仕訳 |
| T12 | COMPLETED → INVOICED | `DELETE /payments/{paymentId}/allocations/{allocationId}` | 経理 | 締めていない月の消込であること | － |
| T13 | SHIPPED → PARTIALLY_SHIPPED（または IN_PRODUCTION） | `POST /shipments/{shipmentId}/cancel` | 出荷 | その出荷の売上が請求書に載っていない | 売上を取消（逆仕訳） |

> 補足：分納で「出荷ごと請求」の顧客は、`PARTIALLY_SHIPPED` の間にも請求書が発行されます。案件の状態は出荷の進み具合を優先して表し、請求の進み具合は案件詳細の「請求」タブと、トップ画面の「未請求」「未入金」で見ます。

### 3.4 関連データの状態

#### 見積（quotes.status）

```mermaid
stateDiagram-v2
  [*] --> DRAFT: 作成
  DRAFT --> PENDING_APPROVAL: 承認依頼（値引きあり）
  PENDING_APPROVAL --> APPROVED: 承認
  PENDING_APPROVAL --> DRAFT: 差し戻し
  DRAFT --> SENT: 送付（値引きなし）
  APPROVED --> SENT: 送付
  SENT --> ACCEPTED: 顧客が承諾（顧客向けページ）
  SENT --> ORDERED: 受注登録
  ACCEPTED --> ORDERED: 受注登録
  SENT --> EXPIRED: 有効期限切れ（毎日0時）
  DRAFT --> SUPERSEDED: 新しい版を作成
  SENT --> SUPERSEDED: 新しい版を作成
  ACCEPTED --> SUPERSEDED: 新しい版を作成
  EXPIRED --> SUPERSEDED: 新しい版を作成
  SENT --> LOST: 案件の失注
  ORDERED --> [*]
```

- 1案件で「有効な版」（DRAFT〜ACCEPTED）は常に1つだけです。
- 内容の変更は `DRAFT` のときだけできます。送付後に変えたいときは新しい版を作ります（F04-02）。

#### 工程予約（schedule_reservations.status）

| 状態 | 意味 | 遷移のきっかけ |
|---|---|---|
| `TENTATIVE` | 仮押さえ | 納期回答時（制作） |
| `CONFIRMED` | 確定 | 受注登録（自動）、または受注後に制作が追加 |
| `IN_PROGRESS` | 作業中 | 実績入力で開始（制作） |
| `DONE` | 完了 | 実績入力で終了（制作） |
| `RELEASED` | 解放 | 失注・取消・見積期限切れ（自動）、制作が手で解放 |

時間の重なりチェックの対象は `TENTATIVE`・`CONFIRMED`・`IN_PROGRESS` です。

#### 出荷（shipments.status）

`PLANNED`（登録済み・未出荷）→ `SHIPPED`（確定）、または `CANCELLED`（取消）。累計・残数の計算には `SHIPPED` だけを使います。

#### 請求書（invoices.status）

```mermaid
stateDiagram-v2
  [*] --> DRAFT: 作成
  DRAFT --> ISSUED: 発行（請求番号を採番）
  DRAFT --> [*]: 削除
  ISSUED --> PARTIALLY_PAID: 一部消込
  ISSUED --> PAID: 全額消込
  PARTIALLY_PAID --> PAID: 残額を消込
  ISSUED --> CANCELLED: 取消（消込なしのみ）
```

`ISSUED` / `PARTIALLY_PAID` で支払期日を過ぎたものは画面上「期日超過」と表示します（状態としては持たず、計算で出します）。

## 4. やることリスト（F10-02）の出し方

やることリストはテーブルに保存せず、データの状態から毎回計算します（`GET /me/tasks`）。

| タスク種別コード | 表示文 | 対象ロール | 出す条件 | 押すと開く画面 |
|---|---|---|---|---|
| `ANSWER_DUE_DATE` | 納期確認に回答してください | 制作 | 納期確認依頼が未回答 | SCR-021 案件詳細（納期確認） |
| `CREATE_QUOTE` | 見積を作成してください | 営業（担当） | RECEIVED かつ回答納期あり、見積なし | SCR-030 |
| `PROPOSE_ALT_DUE` | 別の納期を顧客に提案してください | 営業（担当） | 納期回答が「別納期」 | SCR-021 |
| `APPROVE_DISCOUNT` | 値引き承認をしてください | 承認フラグ保持者 | 見積が PENDING_APPROVAL（自分が作成者でない） | SCR-031 |
| `SEND_QUOTE` | 見積書を送付してください | 営業（担当） | 見積が APPROVED、または値引きなし DRAFT が 1 日以上放置 | SCR-030 |
| `FOLLOW_EXPIRED_QUOTE` | 期限切れの見積を再見積・失注してください | 営業（担当） | 有効な版が EXPIRED | SCR-021 |
| `REGISTER_ORDER` | 受注登録をしてください | 営業（担当） | 見積が ACCEPTED（顧客が承諾） | SCR-040 |
| `CHECK_PREFLIGHT` | 入稿データを確認してください | 制作 | ORDERED で確認が未完了 | SCR-050 |
| `REQUEST_RESUBMIT` | 顧客に再入稿を依頼してください | 営業（担当） | 入稿確認が NG | SCR-021 |
| `ISSUE_WORK_ORDER` | 作業指示を発行してください | 制作 | 入稿確認 OK で作業指示なし | SCR-051 |
| `INPUT_RESULT` | 製造実績を入力してください | 制作（担当） | 予定終了日時を過ぎた CONFIRMED/IN_PROGRESS の予約 | SCR-061 |
| `AGREE_SPLIT` | 顧客と分納を調整してください | 営業（担当） | 実績入力で「分納」を選んだ | SCR-021 |
| `REGISTER_SHIPMENT` | 出荷を登録してください | 出荷 | 出荷可能数（良品累計 − 出荷累計）が 1 以上 | SCR-070 |
| `SEND_DELIVERY_NOTE` | 納品明細を送付してください | 営業（担当） | 確定済みの出荷で納品明細が未送付 | SCR-072 |
| `ISSUE_INVOICE` | 請求書を発行してください | 経理 | 未請求の売上がある（出荷ごと顧客は即時、締め日顧客は締め日以降） | SCR-080 |
| `ALLOCATE_PAYMENT` | 入金を消し込んでください | 経理 | 未消込残のある入金 | SCR-082 |
| `FOLLOW_OVERDUE` | 支払期日を過ぎた請求があります | 経理・営業（担当） | 期日超過の請求 | SCR-083 |
| `CLOSE_MONTH` | 先月の月次締めをしてください | 経理 | 毎月 5 日以降に前月が未締め【仮定】 | SCR-094 |

## 5. 現行26手順との対応

| As-Is 手順（ノードid） | To-Be | 変わること |
|---|---|---|
| 1 見積依頼メール（start） | 顧客向けページで見積依頼、またはメール受付 | 顧客が直接入力すれば営業の転記が0回に |
| 2 受付台帳に手入力（entry） | 受付登録 SCR-022 | 選択肢入力。顧客コードで識別 |
| 3 チャットで納期確認（ask） | 納期確認の依頼 F05-01 | 案件に記録が残る |
| 4 工程表で空き確認（schedule） | 空き枠の確認 SCR-060 | 設備ごとにカレンダー表示 |
| 5 間に合う？（due）/ 返信（reply） | 納期回答＋仮押さえ F05-03/04 | **枠を押さえる** |
| 別納期の提案（alt）/ 進める？（accept） | F05-06 | 受付からやり直さない |
| 見積終了（stop） | 失注 F01-07 | 仮押さえを解放、失注理由を記録 |
| 6 単価表で計算して転記（price） | 見積作成 F04-01 | 自動計算 |
| 7 値引き承認が必要？（discount）/ 経理承認（approval, approved） | 承認ワークフロー F04-03/04 | メールの代わりにシステムで承認、記録 |
| 9 PDF 送付（quote） | 見積書 PDF・送付 F04-05/06 | 自動生成 |
| 10 発注メールと入稿データ（order） | 見積の承諾（顧客向けページ）または代理登録 | － |
| 11 見積と同じ？（check）/ 再見積（requote） | 新しい版の見積 F04-02 | 版で履歴が残る |
| 12 受注台帳・作業指示書に転記（duplicate） | 受注登録 SCR-040 | 見積から自動で引き継ぎ |
| 13 作業指示書を紙で手渡し（printsheet） | 作業指示 SCR-051（画面で共有・通知） | 紙なし |
| （なし） | **入稿データ確認 F06** | 新設 |
| 14 工程表に予定入力（plan） | 仮押さえが確定に。工程表で調整 | 二重入力なし |
| 15 印刷・加工（press） | 変わらない | － |
| 16 良品数を紙に手書き（count） | 製造実績入力 SCR-061 | タブレットで入力 |
| 17 そろった？（enough）/ 刷り直せる？（retry） | 不足判定 F07-03、刷り直し F07-04 | 予約も同時に変更 |
| 分納調整（split） | 分納の合意記録 F08-03 | 記録が残る |
| 19 出荷担当へ渡す（handoff） | 出荷可能数を通知 F07-05 | － |
| 20 梱包・ラベル（pack） | 配送ラベル PDF F08-05 | 画面で照合 |
| 21 出荷台帳に手入力（shipping） | 出荷登録 F08-01 | 顧客名・商品名は自動 |
| 22 配送業者へ（dispatch） | 出荷確定 | 売上計上・請求の合図 |
| 23 照合して納品明細に転記（detail） | 納品明細の自動作成 F09-01 | 転記なし |
| 24 残数ある？（rest）/ 残数追記（balance） | 残数を自動計算、次回予定日を自動記載 F08-02 | 計算ミス0 |
| （なし） | **残数の再製造 F08-04** | 新設 |
| 25 明細をメール送付（send） | 送付 F09-03 | 送付日時を記録 |
| 26 受領（done） | 顧客向けページで納品状況を確認 | － |
| （なし） | **請求・入金・原価・会計 F11〜F14** | 新設 |
