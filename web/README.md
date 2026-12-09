# PrintLink 業務画面（API 接続版）

バックエンド API（`/api/v1`）を呼び出して動く業務画面です。ビルド不要の素の JavaScript（ES Modules）です。
バックエンドが `/app/` で配信するので、API と同じオリジンで動きます（CORS・Cookie 設定は不要）。

- 本番（Render）：https://printlink-api.onrender.com/app/
- ローカル：`npm run dev -w backend` → http://localhost:3000/app/
- デモ用アカウント：sales / production / shipping / accounting / admin / customer `@example.com`、パスワードはすべて `password123`

## 構成

| ファイル | 役割 |
|---|---|
| `js/api.js` | API 呼び出し（Cookie セッション、`X-Requested-With` ヘッダ、エラーを `ApiError` に） |
| `js/ui.js` | 共通部品（`html`/`h` テンプレート、表、モーダル、トースト、ステータス表示） |
| `js/app.js` | ログイン・メニュー・ルーティング（`register(path, render)`、`menu(label, path, opts)`） |
| `js/views/*.js` | 各画面（ダッシュボード・案件・製造・出荷・請求・会計・マスタ・顧客ポータル） |

`frontend/` は localStorage で動く画面の試作品（別物）です。
