# engine

[eraJS](https://github.com/undercrow/eraJS) (MIT, commit 7c425f1) を取り込み、中核を書き直したものです。
構文・変数・命令・画面進行の仕様は Emuera / Emuera.EM に合わせています。

- `index.ts` … `compile(files)` でVMを作る
- `parser/` … 前処理、式、ブロック構文 / `statement/` … 命令と式中関数
- `statement/graphics.ts` … 画像の合成。大きさや位置だけを持ち、描画は命令として出力に流す(実際に描くのは `app/compositor.ts`)
- `vm.ts` … 変数と関数呼び出し / `scene.ts` … TITLE・SHOP・TRAINなどの進行 / `save.ts` … セーブ
- `printer.ts` … 行の組み立てとボタン分割 / `check.ts` … 互換チェック

実行はジェネレーターで、入力待ちの時だけ呼び出し元へ戻ります。ブラウザやNodeの機能には依存しません。
