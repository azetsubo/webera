# webera 開発メモ(AI・開発者向け)

使い方と未対応の一覧は [README.md](README.md)、エンジンの構成は [engine/README.md](engine/README.md) を先に読んでください。
`AGENTS.local.md` があれば、この端末だけの注意が書いてあるので、それも読んでください。

## 目的と方針

- 目的は、**いまEmueraで動いているゲームを、スクリプトを変えずにAndroidのブラウザで動かす**こと。Windowsでも同じものを使う。
- 仕様の基準は Emuera / [Emuera.EM](https://gitlab.com/EvilMask/emuera.em)。推測で決めず、本家のソースの挙動に合わせる。
- ゲームが止まったら、まずweberaの対応漏れを疑う。ゲーム側の修正を求めるのは、本家でもエラーになる場合だけ。
- 必ずブラウザで動く形を保つ。Android向けはPWA。Windows専用の機能は互換がなくてよい。
- Emuera本体の `.sav` は、バイナリ形式(版1808)のインポートとエクスポートに対応(`app/emuerasave.ts`)。遊ぶ時はweberaの形式で持ち、受け渡しの時だけ変換する。
- 会話、画面の文言、コメント、コミットメッセージは日本語。

## ライセンス

- weberaはMIT。eraJS (MIT) と Emuera の表示を `licenses/` に残す。
- era-for-Android の独自コードは非商用条件なので、写さない。
- 既存のゲームやその一部をリポジトリに入れない。テストには自作の短いスクリプトを書く。`sample/` は自作。

## 環境とコマンド

Nodeは `.tools/node` に置いてあり(Git管理外)、PATHには入っていない。

PowerShell:

    $env:PATH = "$PWD\.tools\node;$env:PATH"

Git Bash:

    export PATH="$PWD/.tools/node:$PATH"

- `npm run typecheck` / `npm test` / `npm run build` … 変更したら3つとも通す
- `npm run dev` … http://localhost:8270/ で配信
- `npm run check -- "ゲームのフォルダ"` … 未対応の命令などを、実行せずに一覧にする

`main` にプッシュすると、`.github/workflows/pages.yml` がテストとビルドをしてGitHub Pagesへ公開する。**プッシュはそのまま本番公開になる。**

## 作り

- `app/main.ts` 一覧画面、`game.ts` 進行と入力、`screen.ts` 表示、`compositor.ts` 画像の合成と描画、`worker.ts` エンジンの実行、`importer.ts` / `unzip.ts` ゲームの追加、`storage.ts` IndexedDB、`backup.ts` 書き出しの催促と保護状態の文言、`sw.ts` オフライン用キャッシュ
- エンジンはWeb Workerの中で動く同期ジェネレーター。入力待ちの時だけ `yield` する。`engine/` ではブラウザやNodeのAPIを使わない。
- 関数の本体は、最初に呼ばれた時に解析する。構文エラーはその行を実行した時に出る。

## はまりやすい点

- **CSP:** `public/index.html` で `default-src 'self'` にしている。`blob:` のWorkerは通知なしに遮断されるので、Workerは同一オリジンの独立したファイルにする。
- **パス:** 公開先はサブフォルダなので、`/main.js` のような絶対パスを書かない。
- **ファイルの追加:** `dist/web` のファイルは自動でオフライン用キャッシュに入る。別ファイルのスクリプトは `scripts/build.mjs` の `entryPoints` に足す。
- **更新の反映:** Service Workerが入れ替わると、次に作るWorkerは新しい版になる。古い画面と混ざると動かないので、一覧にいる時は自動で読み込み直し、ゲーム中は一覧に戻るか起動し直す時に読み込み直す(`update.ts`)。
- **文字幅:** 半角0.5・全角1の升目に合わせている(`screen.ts`)。行の組み立てを変えたら、等幅でないフォントでも桁を確かめる。
- **選択肢の世代:** 入力が確定すると、それまでのボタンは無効になる。`request.keep` の時だけ前のものを残す。
- **画像:** 表示中の画像は元の絵とつながっていて、GCLEARやGDRAWSPRITEで描き直すと表示済みの行も変わる(本家と同じ)。スプライトを破棄した時に表示済みの絵を残すのは、本家とあえて変えている点。
- **番号ボタン:** 画面下の `#keys` は、タッチ端末(`pointer: coarse`)でだけ表示する。

本家に合わせた、間違えやすい構文:

- 命令名の後に空白があれば、続きが `:` や `=` でも命令(`PRINTL ::::`)
- 代入行の `==` は `=` と同じ(`TALENT:解放 == 0`)
- `PRINTV` 系と `HTML_PRINT` では、`'` から次のコンマまでが文字列(`PRINTV '(,Y,')`)
- `PRINT` 系など、行の残りを文字列として受け取る命令では、`;` はコメントではない(`preprocess.ts` の `RAW`)
- 同じフォルダのファイルは、サブフォルダより先に読む。名前に `#` を含むフォルダはさらに先
- 「サブディレクトリを検索する」は、本家では指定がなければNO。weberaは、指定がない時と、NOでも必要だと分かる時はサブフォルダも読む(`index.ts` の `needSubdirectory`)。本家とあえて変えている点
- `[[名前]]` は `CSV/_Rename.csv`(`変換先,名前`)で置き換える。本家は設定がYESの時だけだが、weberaは表があれば使う。これもあえて変えている点

## 不具合を直す手順

1. エラーの行から最小のスクリプトを作り、`test/engine.test.ts` に足して再現する
2. 本家のソースで正しい挙動を確かめる(`LogicalLineParser.cs`、`LexicalAnalyzer.cs`、`ArgumentBuilder.cs` など)
3. 直して、型検査・テスト・ビルドを通す
4. 画面の変更は、スマートフォン幅(375x812、タッチ)とPC幅の両方で確かめる

## まだ確かめていないこと

- Androidの実機での動作
