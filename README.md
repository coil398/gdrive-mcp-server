# Google Drive MCP サーバー（書き込み対応版）

Anthropic 公式の [gdrive MCP サーバー](https://github.com/modelcontextprotocol/servers-archived/tree/main/src/gdrive) をフォークし、書き込み操作（フォルダ作成・ファイル作成・アップロード・移動・削除）を追加したものです。

## 機能

### ツール一覧

| ツール | 説明 |
|--------|------|
| `search` | Google Drive 内のファイルを全文検索する |
| `create_folder` | 指定した名前のフォルダを作成する |
| `create_file` | テキストコンテンツからファイルを作成する |
| `upload_file` | Base64 エンコードされたデータからファイルをアップロードする |
| `move_file` | ファイルまたはフォルダを別のフォルダへ移動する |
| `delete_file` | ファイルまたはフォルダをゴミ箱へ移動する |

### リソース

`gdrive:///<file_id>` 形式の URI でファイルにアクセスできます。Google Workspace 形式のファイルは自動的に変換されます。

| 元の形式 | 変換後 |
|----------|--------|
| Google ドキュメント | Markdown |
| Google スプレッドシート | CSV |
| Google スライド | プレーンテキスト |
| Google 図形描画 | PNG |

## セットアップ

### 1. Google Cloud プロジェクトの作成と設定

1. [Google Cloud Console](https://console.cloud.google.com/projectcreate) で新しいプロジェクトを作成する
2. [Google Drive API を有効化](https://console.cloud.google.com/workspace-api/products) する
3. [OAuth 同意画面を設定](https://console.cloud.google.com/apis/credentials/consent) する（テスト用途なら「内部」で可）
4. OAuth スコープに `https://www.googleapis.com/auth/drive` を追加する（読み書き両方に必要）
5. [OAuth クライアント ID を作成](https://console.cloud.google.com/apis/credentials/oauthclient) する（アプリケーション種別: **デスクトップ アプリ**）
6. JSON ファイルをダウンロードし、`gcp-oauth.keys.json` という名前で保存する

### 2. ビルド

```bash
npm install
npm run build
```

### 3. 初回認証

```bash
node dist/index.js auth
```

ブラウザが開くので Google アカウントでログインして認証を完了します。認証情報は `.gdrive-server-credentials.json` に保存されます。

### 4. Claude Desktop への登録

`claude_desktop_config.json` に以下を追加します（Windows の場合のパス例）。

```json
{
  "mcpServers": {
    "gdrive": {
      "command": "node",
      "args": [
        "C:\\path\\to\\gdrive-mcp-server\\dist\\index.js"
      ],
      "env": {
        "GDRIVE_OAUTH_PATH": "C:\\path\\to\\gcp-oauth.keys.json",
        "GDRIVE_CREDENTIALS_PATH": "C:\\path\\to\\.gdrive-server-credentials.json"
      }
    }
  }
}
```

設定ファイルの場所:

- Windows: `%APPDATA%\Claude\claude_desktop_config.json`
- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`

### 環境変数

| 変数名 | 説明 | デフォルト |
|--------|------|-----------|
| `GDRIVE_OAUTH_PATH` | OAuth クライアントキーファイルのパス | `gcp-oauth.keys.json`（スクリプトの親ディレクトリ）|
| `GDRIVE_CREDENTIALS_PATH` | 認証情報の保存先パス | `.gdrive-server-credentials.json`（スクリプトの親ディレクトリ）|
| `GDRIVE_ROOT_FOLDER_ID` | 書き込み操作を制限するフォルダの ID（優先） | 未設定（ドライブ全体が対象）|
| `GDRIVE_ROOT_FOLDER_NAME` | 書き込み操作を制限するフォルダの名前（ID未指定時に使用） | 未設定 |

### 操作対象フォルダの制限

環境変数またはコマンドライン引数でルートフォルダを指定すると、書き込み操作（`create_folder` / `create_file` / `upload_file` / `move_file` / `delete_file`）がそのフォルダ配下に限定されます。

- `parent_id` を省略した場合、指定フォルダが自動的に親として使われます
- `parent_id` を明示した場合、そのフォルダがルート配下かを検証します
- `move_file` は移動元・移動先の両方がルート配下かを検証します
- `delete_file` は対象ファイルがルート配下かを検証します
- 範囲外の操作はエラーになります

指定方法の優先順位:

1. コマンドライン引数 `--root-folder <フォルダID>`（最優先）
2. 環境変数 `GDRIVE_ROOT_FOLDER_ID`
3. コマンドライン引数 `--root-folder-name <フォルダ名>`
4. 環境変数 `GDRIVE_ROOT_FOLDER_NAME`（起動時に Drive API でIDへ解決）

フォルダ名で指定する例（Claude Desktop）:

```json
{
  "mcpServers": {
    "gdrive": {
      "command": "node",
      "args": [
        "C:\\path\\to\\gdrive-mcp-server\\dist\\index.js"
      ],
      "env": {
        "GDRIVE_OAUTH_PATH": "C:\\path\\to\\gcp-oauth.keys.json",
        "GDRIVE_CREDENTIALS_PATH": "C:\\path\\to\\.gdrive-server-credentials.json",
        "GDRIVE_ROOT_FOLDER_NAME": "My Project Folder"
      }
    }
  }
}
```

フォルダ ID で指定する例（Claude Desktop）:

```json
{
  "mcpServers": {
    "gdrive": {
      "command": "node",
      "args": [
        "C:\\path\\to\\gdrive-mcp-server\\dist\\index.js"
      ],
      "env": {
        "GDRIVE_OAUTH_PATH": "C:\\path\\to\\gcp-oauth.keys.json",
        "GDRIVE_CREDENTIALS_PATH": "C:\\path\\to\\.gdrive-server-credentials.json",
        "GDRIVE_ROOT_FOLDER_ID": "1aBcDeFgHiJkLmNoPqRsTuVwXyZ"
      }
    }
  }
}
```

コマンドライン引数で指定する例:

```bash
# フォルダ名で指定
node dist/index.js --root-folder-name "My Project Folder"

# フォルダIDで指定（優先）
node dist/index.js --root-folder 1aBcDeFgHiJkLmNoPqRsTuVwXyZ
```

フォルダ ID は Google Drive のフォルダを開いたときの URL（`https://drive.google.com/drive/folders/<フォルダID>`）から確認できます。フォルダ名で指定した場合、同名フォルダが複数存在すると最初に見つかったものが使われます。

## 必要な権限スコープ

`https://www.googleapis.com/auth/drive`

読み取り専用版（`drive.readonly`）ではなく、フルアクセスのスコープが必要です。OAuth 同意画面でこのスコープを追加してください。

## ライセンス

MIT License（元の Anthropic 公式リポジトリに準拠）
