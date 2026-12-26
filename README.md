# webera

Emuera用のゲーム(era系)を、スクリプトを変更せずにブラウザで動かすプレイヤーです。Windowsでも Androidでも同じものが動きます。
[eraJS](https://github.com/undercrow/eraJS)を元に、Emuera / Emuera.EM の仕様に合わせて作り直しました。

ゲームとセーブデータは端末のブラウザの中(IndexedDB)だけに保存され、外部へは送信されません。

## Windowsで使う

`webera起動.bat` を開くと、ブラウザで http://localhost:8270/ が開きます。黒い画面を閉じると終了します。

## Androidで使う

`dist/web` の中身を、HTTPSで公開できる静的サイト(GitHub Pages、Cloudflare Pagesなど)に置きます。**ゲーム本体は置かないでください。** ゲームは端末側で読み込みます。

1. Chromeでそのサイトを開く
2. メニューの「ホーム画面に追加」を選ぶ
3. 起動して「ZIPから追加」でゲームのZIPを選ぶ

一度開けば、以後は通信なしで起動します。

すぐ試すだけなら、`webera起動.bat --lan` で起動し、同じWi-Fiの端末から表示されたURLを開けます。この方法はHTTPSではないので、オフライン起動とアプリとしての追加はできません。Windowsのファイアウォールの許可も必要です。

## ゲームの追加

CSVフォルダとERBフォルダを含むZIPを選びます。文字コード(Shift_JIS / UTF-8)は自動判定です。7zやrarは、展開してZIPにし直してください。
同じ題名のゲームを追加すると、セーブを残したまま更新できます。

## 操作

| 操作 | PC | スマートフォン |
|---|---|---|
| 次へ | クリック / Enter | タップ |
| 選択肢 | クリック / 番号+Enter | タップ(下線付き) / 画面下の番号ボタン |
| スキップ | 右クリック / Esc | 「スキップ」 |
| 文字の大きさ | A− / A＋ | A− / A＋、横向き、「折返し」 |

## 動くか調べる

ゲームを動かさずに、未対応の命令や未定義の関数を一覧にします。

    npm run check -- "ゲームのフォルダ"

## 対応していないもの

- Emuera本体の `.sav` の読み込み(セーブはwebera独自形式。端末間の移動は「セーブを書き出す/読み込む」)
- DLLプラグイン、CALLSHARP、キー状態の取得、ウィンドウ操作などWindows専用の機能
- XML_*、DT_* と一部のEM/EE拡張関数(使った時点でエラーになります)
- G*系の画像描画、CBG、アニメーション画像(無視されます。静止画のHTML_PRINT / PRINT_IMGは表示できます)
- HTML_PRINTの `div` などの細かい配置

## 開発

    npm install
    npm test            テスト
    npm run typecheck   型検査
    npm run build       dist/web を作成
    npm run dev         作成して配信

`engine/` が実行エンジン、`app/` が画面、`sample/` が動作確認用の自作ゲームです。

## ライセンス

MIT。元にした eraJS (MIT) と、仕様・コードを参考にした Emuera / Emuera.EM のライセンス表示は `licenses/` にあります。
webera はEmueraを改変・移植したもので、Emuera本体ではなく、Emueraの作者とは無関係です。
