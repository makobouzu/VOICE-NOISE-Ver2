# VOICE | NOISE

AIノイズキャンセリングフィルターが「人の声」と判定した音（VOICE）と、「ノイズ」として捨てた音（NOISE）を別々に収集し、3Dの都市にアーカイブするスマホ向けWebアプリ。

- サイトを開くとすぐに現在地を取得し、**その場所の3Dの街（建物・道路）を読み込み終えてから ENTER できる**（ボタンに進捗%を表示。最長30秒で強制的に入れる）。入った後に街が後から出てくることはありません
- サイトに入る（ENTER）と、**そのデバイスのマイクの音がフィルターを通った状態でそのまま聴こえる**（Macの近くのiPhoneなど別デバイスのマイクは自動で避け、画面下の `MIC` で切り替え可）。（＝返し。VOICEなら声だけ、NOISEならノイズだけ）。画面下の `RETURN` ボタンでON/OFF
- 同時に**GPSで現在地を取得し、その場所の3D都市を表示**。現在地マーカーを表示し、`◎` ボタンで戻る
- **VOICE**: フィルターが声と判定した区間の、ノイズ除去後の音だけを録る（白い世界／声が周囲を回る立体音響）
- **NOISE**: フィルターが捨てた成分（入力 − ノイズ除去後）だけを録る（黒い世界／ノイズ量に応じてマップ全体にグリッチ）
- 建物は「ベタ塗り＋エッジ線」。VOICEは白い面に黒い線、NOISEは黒い面に白とオレンジの線
- 録音中は位置を追跡し、**歩いた経路をピンと同じ色の太い線**で表示・保存（建物の裏に隠れた部分も薄く透けて見える）
- ピンは VOICE＝青い□、NOISE＝赤い□
- 右上のメニュー（≡）に、録音一覧・ALL/VOICE/NOISE の絞り込み（件数つき）・ABOUT（入口の説明と作品ステートメント）をまとめている
- 誰でも録音・タイトル・説明を付けて保存できる。始点のピンをタップ → 再生すると**その録音の経路線が現れ**、カメラが経路全体を映す（普段は線を出さずピンだけ）。**波形のシークバーをタップ／ドラッグで好きな位置から再生**でき、再生済みの区間が経路上で光る
- **ポートフォリオサイト等に iframe で埋め込んでも操作可能**（[13章](#13-iframe-で埋め込む)）
- X（旧Twitter）などでURLを共有すると、英語のタイトル・説明・画像のカードが表示される（[14章](#14-x-などのシェア表示ogp)）
- 地面: **国土地理院ベクトルタイル**から実際の道路・鉄道・水域を描画（高架・橋は持ち上げ、トンネル・地下鉄は薄く表示）
- 開くたびに VOICE / NOISE のどちらかがランダムに選ばれる（固定のデフォルトなし）。画面下の切り替えボタンでいつでも変更可能
- 演出: スキャンライン。NOISEモードでは**画面全体がアナログTVの砂嵐**のようになり（静かなときは薄く、ノイズ量に応じて濃く）、VHSのトラッキングのような帯が流れる。大きな音のときだけ横方向の裂けが入る

---

## 目次

1. [必要なもの](#1-必要なもの)
2. [ローカル環境の準備](#2-ローカル環境の準備)
3. [Firebase の設定](#3-firebase-の設定)
4. [3D都市データの設定（Cesium ion / PLATEAU）](#4-3d都市データの設定)
5. [環境変数 .env.local](#5-環境変数-envlocal)
6. [ローカルで起動・スマホで確認](#6-ローカルで起動スマホで確認)
7. [GitHub に登録](#7-github-に登録)
8. [Vercel にデプロイ](#8-vercel-にデプロイ)
9. [デプロイ後の仕上げ（CORS・トークン制限・OGP確認）](#9-デプロイ後の仕上げ)
10. [運用](#10-運用)
11. [トラブルシューティング](#11-トラブルシューティング)
12. [仕組み・技術メモ](#12-仕組み技術メモ)
13. [iframe で埋め込む](#13-iframe-で埋め込む)
14. [X などのシェア表示（OGP）](#14-x-などのシェア表示ogp)
15. [SNS用スクリーンショットの撮影](#15-sns用スクリーンショットの撮影)
16. [管理画面（/admin）](#16-管理画面admin)

---

## 1. 必要なもの

| 種類 | 用途 | 備考 |
|---|---|---|
| Node.js **20.9 以上**（22 / 24 推奨） | ビルド・開発 | Next.js 16 の要件 |
| yarn 1.x | パッケージ管理 | `corepack enable` で使える |
| Git / GitHub アカウント | ソース管理 | |
| Vercel アカウント | ホスティング | GitHub 連携 |
| Firebase（Google）アカウント | DB・音声ファイル保存 | Storage の作成には従量課金（Blaze）プランが必要な場合あり（下記参照） |
| Cesium ion アカウント | 3D都市データ配信 | 無料アカウントあり。**商用利用時はプラン・利用規約を必ず確認** |
| Google Cloud SDK（gsutil）または Cloud Shell | Storage の CORS 設定 | ブラウザの Cloud Shell なら追加インストール不要 |

> 新しいサービス（Firebase / Cesium ion 等）をクライアント業務・社内業務で接続・契約する場合は、部門の管理責任者の承認を得てから進めてください。

## 2. ローカル環境の準備

```bash
node -v                # v20.9 以上（v22 / v24 推奨）
corepack enable        # yarn を有効化
unzip voice-noise.zip && cd voice-noise
yarn install
cp .env.example .env.local
```

`yarn install` 後、`yarn dev` / `yarn build` の実行時に AIフィルター（AudioWorklet と rnnoise.wasm）が `public/worklets/` に自動生成されます（Git管理外）。

## 3. Firebase の設定

### 3-1. プロジェクトとWebアプリ
1. https://console.firebase.google.com で「プロジェクトを追加」
2. プロジェクトの概要 →「</>（ウェブ）」でアプリを登録（Hosting は不要）
3. 表示された `firebaseConfig` の値を `.env.local` の `NEXT_PUBLIC_FIREBASE_*` に転記

### 3-2. Authentication（匿名ログイン）
1. 構築 → Authentication → 始める
2. Sign-in method → **匿名** を有効化
3. 設定 → 承認済みドメイン に、後で Vercel のドメイン（`xxx.vercel.app` や独自ドメイン）を追加

ログイン画面はありません。投稿者を区別しセキュリティルールで守るために、裏で匿名ログインしています。

### 3-3. Firestore
1. 構築 → Firestore Database → データベースを作成
2. ロケーション: `asia-northeast1`（東京）推奨／本番環境モードで作成

### 3-4. Storage
1. 構築 → Storage → 始める（ロケーションは Firestore と同じに）
2. プランの変更を求められた場合は Blaze（従量課金）へ。予算アラートの設定を推奨

### 3-5. セキュリティルールのデプロイ
```bash
npm i -g firebase-tools
firebase login
firebase use --add            # 作成したプロジェクトを選択（エイリアスは default）
firebase deploy --only firestore:rules,storage
```
ルール（`firebase/` 配下）の内容:
- 閲覧: 誰でも可（公開アーカイブ）
- 作成: 匿名ログインした本人のみ。タイトル80字・説明500字・経路1500点・音声15MB未満などを検証
- 編集・削除: 不可（管理者がコンソールから行う）

### 3-6. Storage の CORS（再生に必須）
再生音を Web Audio で解析・立体化するため、音声ファイルに CORS 許可が必要です。
1. `firebase/cors.json` の `origin` に本番URLとローカルURLを書く
2. Firebaseコンソール → Storage でバケット名（`gs://xxxx.firebasestorage.app` など）を確認
3. 実行（Cloud Shell なら https://console.cloud.google.com で右上の「>_」から）
   ```bash
   gsutil cors set firebase/cors.json gs://<バケット名>
   gsutil cors get gs://<バケット名>   # 確認
   ```

## 4. 3D都市データの設定

GPSで取得した現在地を中心に、高さのある建物データを表示します。3つの方法から選べます（`NEXT_PUBLIC_CITY_SOURCE`）。

### A. Cesium ion（推奨・既定）
- **Japan 3D Buildings（アセットID 2602291）**: PLATEAUの建物を日本全国1つのタイルセットにまとめたもの。地域ごとのURLを探す必要がなく、全国どこでも現在地の建物がそのまま出ます
- **Cesium OSM Buildings（アセットID 96188）**: 世界中の建物（OpenStreetMap）。現在地が日本の外ならこちらに自動で切り替わります

手順:
1. https://ion.cesium.com でアカウント作成
2. **Asset Depot** で「Japan 3D Buildings」と「Cesium OSM Buildings」を検索 → **Add to my assets**
3. **Access Tokens** → Create token
   - Scopes: `assets:read`
   - Resources: 上の2アセットのみに限定
   - Allowed URLs: 本番ドメインと `http://localhost:3000`（デプロイ後に追加）
4. トークンを `NEXT_PUBLIC_CESIUM_ION_TOKEN` に設定

> トークンはブラウザに配信されます（Cesium ion の通常の使い方）。Allowed URLs とアセット限定で、他サイトでの流用を防いでください。
> 帰属表示（「3D都市モデル（国土交通省 PLATEAU）を加工して作成」／「© OpenStreetMap contributors」）は画面に自動表示されます。

### B. PLATEAU の tileset.json を直接指定
`NEXT_PUBLIC_CITY_SOURCE=plateau` と `NEXT_PUBLIC_PLATEAU_TILESET_URL` を設定。1つのURLは基本的に1つの市区町村ぶんです。

**URLの確認方法**
1. **PLATEAU配信サービス（試験運用）**: https://github.com/Project-PLATEAU/plateau-streaming-tutorial の `3d-tiles` フォルダの説明に、都市ごとの `tileset.json` のURL一覧があります。試験運用のため提供期間は保証されません
2. **PLATEAU データカタログAPI**: https://api.plateauview.mlit.go.jp/datacatalog/graphql をブラウザで開くと GraphQL Playground でデータセットを検索できます（APIドキュメント: https://docs.plateauview.mlit.go.jp/ ）
3. **自前配信（本番におすすめ）**: G空間情報センター（https://www.geospatial.jp/ckan/dataset/plateau ）で都市を選び、**3D Tiles** 形式の建築物データをダウンロード → 解凍したフォルダを Firebase Storage / Cloud Storage 等に置き、その `tileset.json` のURLを指定（置き場所にも CORS 設定が必要）

確認のコツ: URLをブラウザで開いて JSON（`"asset": {"version": ...}` で始まる）が表示されればOK。

### C. 都市データなし
`NEXT_PUBLIC_CITY_SOURCE=procedural` で合成の街を表示します。読み込みに失敗した場合も自動でこれに切り替わります（PCでは左下に `SYNTH GRID` と表示）。

### 地面の道路・鉄道・水域（国土地理院ベクトルタイル）
- APIキー不要。カメラの注視点の周り（PC 約1.3km／スマホ 約0.9km）のタイル（ズーム16）を自動で読み込みます
- 既定では「最適化ベクトルタイル」（`optimal_bvmap-v1`）を使い、読めない場合は「ベクトルタイル提供実験」（`experimental_bvmap`）に自動で切り替えます。URLを変えたい場合は `NEXT_PUBLIC_GSI_VT_URL` に `{z}/{x}/{y}` を含むURLを指定
- 道路は**実際の幅員区分の幅を持った面**として描き、端線と（国道・都道府県道は）破線の中央線を入れます。鉄道は道床（バラスト）に2本のレールと枕木を描き、NOISE ではレールがオレンジ
- 高架・橋は、建物と同じ質感の**橋桁（厚み1.4m）と橋脚（約32m間隔）**として高さ9mに立ち上げます。トンネル・地下鉄は地面に薄い破線の帯で示します
- 川・海は面として塗り、ゆっくり揺らめくハイライトを入れています
- 出典表記（国土地理院ベクトルタイル）は ABOUT のクレジットに記載済み。国土地理院コンテンツ利用規約に従い削除しないでください
- 日本国外では表示されません
- ※ 開発環境の制約で、実際の国土地理院サーバーからの読み込みは未検証です（同じ形式のテストデータで描画は確認済み）。道路が出ない場合はブラウザのコンソールの `[ground]` ログを確認してください

### 地面の高さ
建物の底面の高さは、読み込んだ建物から**自動補正**されます（最初の約40秒）。地上のグリッドや録音経路が建物に埋もれる／浮く場合のみ `NEXT_PUBLIC_GROUND_HEIGHT` を調整してください。

## 5. 環境変数 `.env.local`

`.env.example` を参照。最低限必要なのは次の項目です。

| 変数 | 必須 | 内容 |
|---|---|---|
| `NEXT_PUBLIC_FIREBASE_*`（6つ） | ○ | 3-1 で取得 |
| `NEXT_PUBLIC_CITY_SOURCE` | | `cesium` / `plateau` / `procedural` |
| `NEXT_PUBLIC_CESIUM_ION_TOKEN` | cesium時 | 4-A で作成 |
| `NEXT_PUBLIC_PLATEAU_TILESET_URL` | plateau時 | 4-B |
| `NEXT_PUBLIC_CENTER_LAT/LNG` | | GPSが使えないときの表示地点（既定: 渋谷） |
| `NEXT_PUBLIC_SITE_URL` | 独自ドメイン時 | OGP画像の絶対URL用。`https://example.com` 形式 |
| `NEXT_PUBLIC_SIMULATE_GPS` | | `true` でGPSなしPCでも歩行をシミュレート（開発用） |
| `NEXT_PUBLIC_X_HANDLE` | | Xカードに出すアカウント（例 `@your_handle`） |
| `NEXT_PUBLIC_GSI_VT_URL` | | 地面の道路データのURL（通常は空欄でOK） |
| `EMBED_ALLOWED_ORIGINS` | 推奨 | iframe 埋め込みを許可するサイト（13章） |
| `ADMIN_BASIC_USER` / `ADMIN_BASIC_PASSWORD` | 管理画面を使う場合 | `/admin` のBasic認証（16章）。`NEXT_PUBLIC_` は付けない |
| `FIREBASE_ADMIN_CLIENT_EMAIL` / `FIREBASE_ADMIN_PRIVATE_KEY` | 管理画面で表示を切り替える場合 | サービスアカウント（16章）。`NEXT_PUBLIC_` は付けない |

`.env.local` は Git に入れないでください（`.gitignore` 済み）。

## 6. ローカルで起動・スマホで確認

```bash
yarn dev            # http://localhost:3000
```
- Firebaseなしで見た目だけ確認: `http://localhost:3000/?demo=1`（ダミー録音14件。保存されません）
- マイク・GPSは **HTTPS か localhost** でしか動きません。スマホ実機で試すには:
  - **おすすめ**: Vercel にデプロイし、プレビューURLをスマホで開く
  - 同じWi-Fiで試す: `yarn dev --experimental-https` → スマホで `https://<PCのIPアドレス>:3000`（証明書の警告が出るので許可）
- **イヤホン/ヘッドホンを使ってください。** 返し（RETURN）はスピーカーだとハウリングします。大きなハウリングを検知すると自動で RETURN を OFF にします

## 7. GitHub に登録

```bash
git init
git add .
git commit -m "Initial commit"
git branch -M main
git remote add origin https://github.com/<you>/voice-noise.git
git push -u origin main
```
`.env.local`・`node_modules`・`public/worklets` は除外済みです。

## 8. Vercel にデプロイ

1. https://vercel.com/new → GitHub リポジトリを Import
2. Framework Preset: **Next.js**（自動）。Build Command / Install Command は既定のまま（`yarn build` / `yarn install`）
3. **Environment Variables** に `.env.local` と同じ項目を登録（Production / Preview 両方）
4. Settings → General → Node.js Version は **22.x か 24.x**
5. Deploy

以後は `main` への push で本番、ブランチ/PRごとにプレビューURLが自動で作られます。

## 9. デプロイ後の仕上げ

- [ ] `firebase/cors.json` の origin に本番URLを入れて `gsutil cors set` を再実行（3-6）
- [ ] Firebase Authentication の承認済みドメインに本番ドメインを追加（3-2）
- [ ] Cesium ion トークンの Allowed URLs に本番ドメインを追加（4-A）
- [ ] 独自ドメインを使う場合は `NEXT_PUBLIC_SITE_URL` を設定して再デプロイ
- [ ] OGP確認: 本番URLをSNSのカード検証ツールや Slack 等に貼って画像が出るか確認。画像は `src/app/opengraph-image.jpg`（1200×630）。差し替えはこのファイルを上書きするだけ
- [ ] スマホ（iOS Safari / Android Chrome）で、ENTER → 返しが聴こえる → 現在地が出る → 録音 → 保存 → ピンから再生、まで確認
- [ ] `EMBED_ALLOWED_ORIGINS` にポートフォリオのURLを設定 → 再デプロイ → ポートフォリオ側で埋め込み確認（13章）
- [ ] Xの投稿画面にURLを貼ってカード表示を確認（14章）

## 10. 運用

- **公開とプライバシー**: 録音は位置情報付きで誰でも聴けます。通行人の会話など個人が特定できる音声が入りうるため、公開前に投稿ガイドラインと削除の運用を決めてください
- **非公開にする方法**: 管理画面 `/admin` で非表示に切り替え（16章）。データは残り、公開サイトから即時に消えます
- **荒らし対策**: Firebase App Check（reCAPTCHA Enterprise）の導入を推奨
- **費用**: Storage 容量・転送量、Cesium ion のストリーミング量に注意。Firebase は予算アラートを設定
- **デザインの商用利用**: クライアント業務で使う場合は、考査・オリジナリティチェック等の既存レビューを通してください

## 11. トラブルシューティング

| 症状 | 原因・対処 |
|---|---|
| 再生ボタンで `PLAYBACK FAILED` | Storage の CORS 未設定（3-6） |
| 保存で `SAVE FAILED: permission-denied` | 匿名ログインが無効／ルール未デプロイ（3-2, 3-5） |
| 都市が合成の街（SYNTH GRID）になる | トークン・アセット未追加・Allowed URLs 不一致／PLATEAU URL の誤り。ブラウザのコンソールに `[city]` ログ |
| 現在地が出ない（`GPS BLOCKED`） | ブラウザ/OSの位置情報許可。iOS: 設定 → プライバシー → 位置情報サービス → Safari |
| MacでiPhoneのマイクが使われる | PCでは各マイクを名前で採点し、本体内蔵 > つないだヘッドセット/USB > その他 の順で選び、iPhone/iPad（連係）や「既定」は MIC 一覧から除外しています。コンソールに `[mic]` で一覧と選択結果を出します。それでも違う場合は画面下の `MIC` で選び直す（選択はブラウザに記憶）。iPhone側で 設定 → 一般 → AirPlayと連係 → 連係カメラ をオフにしても防げる |
| 返しが聴こえない | RETURN が OFF／iOS のサイレントモード／マイク許可。ハウリング検知で自動 OFF になった場合は再度 ON |
| 建物が浮く・沈む | 自動補正が効くまで待つ／`NEXT_PUBLIC_GROUND_HEIGHT` を調整 |
| ローカルで `yarn` が engine エラー | Node 20.9 未満。`nvm install 22` 等で更新 |
| 社内ネットワークでビルドや地図が失敗 | セキュリティプロキシ（Netskope等）で外部接続が遮断されている可能性。情報システム部門に確認 |

## 12. 仕組み・技術メモ

### 構成
| 領域 | 採用 |
|---|---|
| フレームワーク | Next.js 16 (App Router) / React 19 / TypeScript / yarn |
| 3D | three.js + 3d-tiles-renderer（Cesium ion / PLATEAU の 3D Tiles） |
| AIフィルター | RNNoise（`@jitsi/rnnoise-wasm`）を AudioWorklet で実行 |
| DB / ストレージ | Firebase Firestore / Cloud Storage / Anonymous Auth |
| フォント | Major Mono Display（ロゴ）+ JetBrains Mono（UI）。SIL OFL、`src/app/fonts` に同梱 |
| OGP | `src/app/opengraph-image.jpg` / `twitter-image.jpg`（Next.js のファイル規約で自動付与） |

### ノイズキャンセリングフィルターの選定
「除去後の音」に加えて**フレームごとの“声かどうか”の判定値**が必要なため、それを出せるものを基準に選定。

| 候補 | 精度 | 重さ | 声判定 | 判断 |
|---|---|---|---|---|
| **RNNoise**（WASM） | 中〜良 | 軽い（約120KB） | あり（10msごと） | **採用**。除去と判定を1つのモデルで行う |
| DeepFilterNet3（WASM） | 高 | 重い（数MB） | なし | 音質重視のアップグレード候補 |
| Silero VAD（ONNX） | 判定精度 高 | 中 | 専用 | DeepFilterNet と組み合わせる判定役 |
| Krisp Web SDK | 最高クラス | 中 | あり | 商用ライセンス契約が必要 |
| ブラウザ標準 noiseSuppression | 低〜中 | 0 | 取得不可 | 判定値も除去成分も取れず不適 |

フィルターは `worklets/rnnoise-processor.ts` の1ファイルにまとめてあり、差し替え可能です。

### 音声の流れ（`src/audio/live.ts`）
```
mic（48kHz・ブラウザ標準のNS/AGC/ECは無効）
 └─ RNNoise（10msごと）
      VOICE: 除去後 × 声ゲート（判定 ≥0.8 が20ms連続で開く、200ms保持）
      NOISE: (入力 − 除去後) × (1 − 0.9×声ゲート)
        ├─ 返し: エフェクトなし（録音される音そのまま）→ RETURN(ON/OFF) → イヤホン。音源を開いている間は自動で無音
        ├─ 録音: MediaRecorder（Opus 64kbps）→ Firebase Storage
        └─ 画面: VOICE=波紋 / NOISE=グリッチ の強さ
```
アーカイブ再生中は返しを自動で下げます。

### 位置と地図（`src/lib/location.ts`, `src/three/CityScene.ts`）
- ENTER 時に GPS を取得 → その地点を3D空間の原点にして都市を読み込み直す
- 3km 以上移動した場合や、遠くの録音を一覧から選んだ場合も、原点を移して都市を読み込み直す
- 原点から20km以上離れた録音は地図に描かず、一覧から選ぶと移動します

### 移動への対応と描画の効率化
- **表示中の場所を中心に読み込み続けます**: 建物（3D Tiles）はカメラに映る範囲を、地面の道路・線路はカメラの注視点の周りを、移動に合わせて順次読み込みます
- **追従モード（◎）**: ENTER後は現在地を追いかけます（◎が点灯）。指で地図を動かすと追従を止め、◎で再開。電車や車で移動しても、街が先回りして読み込まれます
- **原点の付け替え**: 表示の中心が原点から約4km離れると、見た目を変えずに内部の座標の原点を移します（建物は再読み込みせず位置だけ付け替え）。遠くまで移動しても精度が落ちず、地球の丸みで地面がずれません
- **使わないものは描かない・捨てる**
  - 霧の距離＝カメラの描画距離にし、霧の向こうの建物は読み込みも描画もしない。霧は最大でPC約3km／スマホ約2.4kmまでで、ズームアウトすると街は霧に溶ける（カメラを引ける距離もPC 1.9km／スマホ 1.5kmまで）
  - 画面外の道路タイルは描画しない（視錐台カリング）。注視点から離れたタイルはGPUメモリごと解放し、保持数にも上限（PC 110／スマホ 60）
  - 建物は、画面から外れて2秒たつとGPUメモリを解放し、キャッシュ（PC 0.45〜0.65GB／スマホ 0.22〜0.32GB）を超えた分は古いものから削除
  - 霧の外にある録音の線・ピンは非表示
  - フレームレートが落ちる端末では解像度を自動で下げ、余裕が出たら戻す
  - タブやアプリが裏に回っている間は描画を停止（バッテリー節約）

### 演出用データ


### ディレクトリ
```
worklets/rnnoise-processor.ts   AIフィルター（AudioWorklet）
scripts/build-worklet.mjs       worklet をビルドし wasm を public/ へコピー
src/audio/live.ts               常時マイク・返し・録音・ハウリング検知
src/audio/player.ts, spatial.ts 再生（全体をデコードして自由にシーク）／VOICE立体音響
src/lib/location.ts             GPS（常時）
src/lib/tracker.ts              録音中の経路記録
src/lib/recordings.ts           Firestore / Storage 読み書き
src/three/CityScene.ts          シーン全体（原点移動・現在地・ピック・追従）
src/three/city.ts               3D Tiles（Cesium ion / PLATEAU）・合成都市・建物（ベタ塗り＋エッジ線）
src/three/recordings.ts         録音の経路線・ピン・再生済み区間
src/three/groundmap.ts          地面の道路・鉄道・水域（国土地理院ベクトルタイル）
src/three/post.ts
src/components/Waveform.tsx     波形シークバー
src/components/App.tsx          UI（スマホ優先）
src/app/opengraph-image.jpg     OGP画像
src/app/favicon.ico, icon.png, apple-icon.png   ファビコン／ホーム画面アイコン（Next.js が自動で <link> を出力）
firebase/                       ルール・CORS
```

### 既知の制約
- iOS Safari は画面ロック・バックグラウンドで録音と返しが止まります（録音中は画面消灯を抑止）
- 録音上限 10分（`src/lib/config.ts` の `MAX_RECORD_SEC`）
- Bluetoothイヤホンは返しに遅延が出ます
- DRACO / KTX2 のデコーダーは gstatic / jsDelivr の CDN から読み込みます
- 建物のエッジ線はタイル読み込み時に計算します。古いスマホで重い場合は `src/three/city.ts` の `EdgesGeometry(mesh.geometry, 30)` の角度を大きく（例: 45）すると線が減って軽くなります
- 再生はファイル全体をダウンロードしてから始まります（最大10分・約5MB）。Safari で WebM を再生できない場合は自動で通常再生に切り替わります（その場合シークの精度が下がることがあります）

## 13. iframe で埋め込む

ポートフォリオサイトに次のタグを貼るだけで、埋め込んだ状態でも録音・返し・現在地・再生まで操作できます。

```html
<iframe
  src="https://<your-app>.vercel.app/"
  title="VOICE | NOISE"
  style="width:100%; height:80vh; min-height:640px; border:0;"
  allow="microphone; geolocation; autoplay; fullscreen; screen-wake-lock"
  allowfullscreen
></iframe>
```

- **`allow="microphone; geolocation; ..."` は必須**です。これがないとブラウザが iframe 内のマイク・位置情報を拒否します
- アプリ側は `next.config.ts` で、埋め込みを許可するヘッダー（`Content-Security-Policy: frame-ancestors` と `Permissions-Policy`）を送っています
  - Vercel の環境変数 `EMBED_ALLOWED_ORIGINS` にポートフォリオのURL（例 `https://your-portfolio.com https://www.your-portfolio.com`）を入れると、**そのサイトからだけ**埋め込めるように制限されます（推奨）。未設定ならどのサイトからでも埋め込めます
  - この変数はビルド時に読まれるため、変更後は再デプロイが必要です
- ポートフォリオ側も HTTPS である必要があります（マイク・位置情報の条件）
- 埋め込み表示中は右上に **↗（全画面で開く）** ボタンが出ます。ブラウザや設定によって iframe 内のマイク・位置情報が使えない場合は、ここから別タブで開いて体験してもらえます（マイクが拒否された場合も案内を表示）
- iframe 内ではブラウザが保存領域を制限することがあるため、Firebase の匿名ログインは保存できない場合にメモリ上で動くよう設定済みです（その場合、再読み込みで別ユーザー扱いになるだけで、投稿は問題なくできます）
- 縦長のスマホ表示を前提にしたUIですが、横長の枠でもPCレイアウトに切り替わります。枠の高さは 640px 以上を推奨

## 14. X などのシェア表示（OGP）

URLを共有したときのカードは英語で、次の内容が出ます（`src/lib/copy.ts` で編集）。

- タイトル: `VOICE | NOISE`
- 説明: *We walk the city with our ears sealed while AI noise cancelling labels the world as “noise”. VOICE | NOISE hacks that filter to record and share the sounds we no longer hear.*
- 画像: `src/app/opengraph-image.jpg` / `src/app/twitter-image.jpg`（1200×630、大きい画像カード `summary_large_image`）

作品ステートメント（英訳の全文）は、入口画面の「ABOUT THE WORK」に入っています。

確認と注意:
- Xは画像を**絶対URL**で取得します。Vercel 本番ドメインなら自動で正しく出ますが、**独自ドメインを使う場合は `NEXT_PUBLIC_SITE_URL` を必ず設定**して再デプロイ
- 確認方法: Xの投稿作成画面にURLを貼る（投稿しなくてもカードのプレビューが出ます）。Facebook の Sharing Debugger、LinkedIn の Post Inspector でも確認可能
- Xはカードを一定期間キャッシュします。画像や文言を変えても古い表示が残る場合は、URLに `?v=2` などを付けて確認
- プレビュー環境（Vercel の Preview URL）は Vercel の保護設定によってはクローラーが読めず、カードが出ないことがあります。本番URLで確認してください

## 15. SNS用スクリーンショットの撮影

ダミーの録音データ（`?demo=1`、何も保存されません）を使って、PC 5枚・スマホ 5枚を自動で撮影します。Cesium ion のトークンを設定した状態で撮れば、実際の街並みで撮影できます。

```bash
yarn build && yarn start                 # 別ターミナルで起動したまま
node scripts/capture-screens.mjs         # → screenshots/ に保存
# 公開中のサイトで撮る場合
BASE_URL=https://<your-app>.vercel.app node scripts/capture-screens.mjs
# 撮影地点を変える（例: 新宿）
LAT=35.6905 LNG=139.7005 node scripts/capture-screens.mjs
```
- インストール済みの Google Chrome を使います（別のブラウザを使う場合は `CHROME_PATH` で指定）
- マイク入力はテスト用の信号音です。建物の読み込みが遅い場合は `WAIT_CITY=15000` のように待ち時間を延ばしてください
- 撮影内容（カメラ位置・どの録音を再生するか）は `scripts/capture-screens.mjs` の中で調整できます

## 16. 管理画面（/admin）

`https://voice-noise.vercel.app/admin` で、すべての録音を一覧（公開状態・日時・モード・タイトル・説明・長さ・距離・地点・試聴）し、**公開サイトに表示するかどうか**を切り替えられます。

- 各行の「表示中 / 非表示」スイッチ、またはチェックしてまとめて「非表示」「再表示」
- **物理削除はしません。** 非表示にした録音は Firestore のデータも音声ファイルも残り、いつでも再表示できます（ドキュメントに `hidden: true` と `hiddenAt` が付くだけ）
- 公開サイトの地図・一覧からはリアルタイムで消え／戻ります
- 「すべて / 表示中 / 非表示」で絞り込み、タイトル・説明・IDで検索できます
- 検索エンジンには載らない設定です

### しくみ
- `/admin` とAPI（`/admin/api/visibility`）は **Basic認証**で守られています（`src/proxy.ts`）
- 切り替えは**サーバー側（Vercel）**で、Firebase の**サービスアカウント**の権限で実行します（`src/lib/serverFirebase.ts`）。ブラウザからは誰も変更できません（セキュリティルールで禁止）
- 他サイトから API を呼ばせる攻撃（CSRF）を防ぐため、同じサイトからの専用ヘッダー付きリクエストだけを受け付けます
- 注意: 非表示は「公開サイトに出さない」設定です。データ自体は公開読み取りのままなので、技術的にデータベースを直接読める人には見えます。完全に見えなくしたい場合は、その録音をFirebaseコンソールから削除してください

### 初回設定（1回だけ）
1. **Basic認証のID・パスワード**を `.env.local` と Vercel の Environment Variables に設定
   ```
   ADMIN_BASIC_USER=好きなID
   ADMIN_BASIC_PASSWORD=推測されにくい長いパスワード
   ```
   - **`NEXT_PUBLIC_` は付けない**（付けるとブラウザに漏れます）。両方を設定しないと `/admin` は開けません（503）
2. **サービスアカウントの鍵**を発行して登録（公開/非表示の書き換えに使います）
   - Firebaseコンソール → ⚙ プロジェクトの設定 → **サービス アカウント** →「**新しい秘密鍵を生成**」→ JSONファイルがダウンロードされる
   - JSONの中の `client_email` と `private_key` を、`.env.local` と Vercel の Environment Variables に登録
     ```
     FIREBASE_ADMIN_CLIENT_EMAIL=firebase-adminsdk-xxxxx@voice-noise-be477.iam.gserviceaccount.com
     FIREBASE_ADMIN_PRIVATE_KEY=-----BEGIN PRIVATE KEY-----\n....\n-----END PRIVATE KEY-----\n
     ```
     `private_key` は JSON に書かれている値（`\n` を含む1行）をそのまま貼れば動きます
   - **この鍵はプロジェクト全体を操作できる強い権限です。** GitHubに含めない・チャットやメールに貼らない。登録が済んだらダウンロードしたJSONファイルは削除してください。漏れた疑いがあるときは同じ画面で鍵を削除（無効化）し、発行し直します
3. **セキュリティルールを反映**（ブラウザからの変更・削除を禁止し、`hidden` を投稿時に付けられないようにする内容）
   ```bash
   firebase deploy --only firestore:rules,storage
   ```
   CLIが使えない場合は、`firebase/firestore.rules` と `firebase/storage.rules` の中身をコンソールの「ルール」タブに貼って「公開」
4. Vercel で再デプロイ（ローカルは `yarn dev` を再起動）→ `/admin` を開いてID・パスワードを入力

### 再生UIとマイクの返し

- スマホ（幅 760px 未満）では、音源を選ぶと下部の録音パネルが再生パネル（タイトル・波形シークバー・大きな再生ボタン）に切り替わる。モーダルは使わないので地図と経路が隠れない。PCは従来どおり右側のパネル。
- 音源を開いている間・再生中・録音後の確認中は、マイクの返し（RETURN）を自動で無音にする。閉じると元の設定に戻る。
- VOICE / NOISE とも、返しと再生にエフェクト（立体音響・残響）はかけない。AIが分離した音をそのまま聴く。
- 声の判定しきい値は `worklets/rnnoise-processor.ts` の `threshold`（0.8）/ `attackFrames`（2）/ `holdFrames`（20）で調整できる。声が途切れる場合は threshold を 0.7 程度に下げる。

### PLATEAU がない区域を OpenStreetMap の建物で埋める

- 日本国内では、Cesium Japan 3D Buildings（PLATEAU）に加えて Cesium OSM Buildings（ion アセット 96188）も読み込み、PLATEAU の建物がない場所だけに OSM の建物を表示する。
- 仕組み：PLATEAU の建物を真上から小さな白黒の地図（マスク）に数フレームおきに描き、OSM の建物は 1 棟ずつ中心位置を調べて、そこ（±7 m）に PLATEAU の建物があれば丸ごと非表示にする（頂点シェーダー）。
- OSM の建物は Cesium の世界地形に合わせて置かれていて、日本の地形（PLATEAU 側）と数 m〜数十 m ずれる。そのため OSM の建物は 1 棟ずつ、その最下部を地面（y = 0、PLATEAU と同じ高さ）に下ろして表示している。
- 読み込みに失敗（401 など）したときは、4 秒後・8 秒後に自動で読み込み直す。それでも失敗したら PLATEAU だけで表示を続ける。
- OSM は形・高さが PLATEAU より大まか。PLATEAU の新しい建物がないところでは、OSM の建物がそのまま出ることもある。
- 通信量とメモリが増える（OSM 側のキャッシュは PLATEAU の 35%）。オフにする場合は `.env.local` に `NEXT_PUBLIC_OSM_FILL=false`。
- Cesium ion のトークンで、アセット 96188（Cesium OSM Buildings）にもアクセスできる必要がある（My Assets に追加済みか確認）。
- クレジット：ABOUT に「© OpenStreetMap contributors (Cesium OSM Buildings)」を表示している（ODbL の表示義務）。

### 建物表示の安定化

- 建物の細かさ（どの LOD のタイルを出すか）は固定の解像度で判定する。描画の負荷に応じてピクセル比を自動で上げ下げしても、タイルが粗い/細かいを行き来しない（ちらつき対策）。
- 地面の高さ補正は、細かいタイル（700 m 以下）だけで測り、補正値へ 0.2 秒ほどでなめらかに移る（ポンと跳ねない）。
- 1.2 km を超える移動（遠い音源・GPS ボタン）はカメラを飛ばさず瞬時に切り替える。途中の街のタイルを読みに行かないので、着いた場所の建物が早く出る。
- OSM の穴埋め用マスクは世界座標に固定して描きためる。PLATEAU のタイルが詳細化で一瞬消えても、OSM の建物が出たり消えたりしない。
- 3d-tiles-renderer は既定で全 TilesRenderer が 1 つのキャッシュを共有する。PLATEAU と OSM で別々のキャッシュを持たせている（共有だと OSM 用の小さな上限が PLATEAU にも効き、長距離移動後に新しい場所の建物が読めなくなった）。
- 長距離の移動（1.2 km 超・GPS ボタン・遠い音源）の直後に、前の場所の不要なタイルを解放し、失敗したタイルを再試行する。
- 見張り：移動後、読み込みが止まっているのに建物が 1 つも見えないまま 7 秒たったらキャッシュを解放して再試行、15 秒たったらその場所で街を読み込み直す（コンソールに `[city] no buildings …` / `[city] still no buildings …`）。
- OSM の建物の 1 棟ずつの切り分けは、メートル単位（タイルの圧縮座標を世界の向き・縮尺に直してから）で行う。圧縮座標のまま行うと街区ごと 1 棟扱いになり、高さが狂ったり PLATEAU の上に重なって出たりした。
- OSM のデータ誤り対策：高さ 250 m 超、または一辺 350 m 超の OSM の建物は表示しない（`FILL_MAX_HEIGHT` / `FILL_MAX_SPAN`、src/three/city.ts）。
- PLATEAU の位置を記録するマスクは 6 km（スマホ）/ 7.2 km（PC）四方、1024 px。霧で見えなくなる距離まで届く。

### NOISE のグリッチと霧（調整メモ）

- NOISE のグリッチ（src/three/post.ts の SignalShader）は砂嵐をやめ、デジタルグリッチにした：画面が細い横帯に分かれて左右にずれ（毎秒約 10 回切り替え）、縁にシアン／赤・黄の色ずれ、ところどころの帯が横に流れる光の筋になる。グリッチは NOISE の音を検知したときだけ出る（ライブのマイク・NOISE の音源再生とも）。レベル 0.12 未満（部屋のかすかな雑音）では出ず、0.12〜0.85 で強くなり、音がやむと約 0.3 秒で消える（CityScene.ts の `glitchEnv`）。音が大きいほど、ずれる帯の数・ずれ幅・筋が増える（uStatic / uTear）。
- 霧（src/three/CityScene.ts の uFogNear / uFogFar）は、見ている場所は残し、その奥がズームアウトするほど早く霧に沈む。霧の外は描画もタイル読み込みもしない（camera.far が霧に連動）ので、ズームアウト時の負荷が下がる。

### 海外の地面（道路・線路・川）— OpenFreeMap

- 日本国内は国土地理院ベクトルタイル（z16）、それ以外は OpenFreeMap（OpenStreetMap 由来、OpenMapTiles 形式、z14）で道路・線路・川・湖海を描く。見た目（路面・中央線・線路・高架・水面）は国内と同じ。
- OpenFreeMap の公開サーバーは登録・API キー不要。接続先は `https://tiles.openfreemap.org/planet`（TileJSON。そこに書かれたタイル URL を使う）。別のサーバーや自前ホストにする場合は `.env.local` の `NEXT_PUBLIC_WORLD_VT_TILEJSON` に TileJSON の URL を書く。
- 公開サービスは「現状のまま・変更や終了の可能性あり」の条件。止まった場合は海外の地面が方眼だけになるだけで、ほかの機能は動く。
- 地図の読み込みで、表示している地域が OpenFreeMap のサーバーに伝わる（国土地理院・Cesium と同じ仕組み）。
- クレジット：ABOUT に「OpenFreeMap © OpenMapTiles © OpenStreetMap contributors」を表示。
- 「日本かどうか」の判定（src/lib/config.ts の `inJapan`）は、日本周辺の枠から朝鮮半島・中国沿岸・ロシア極東・サハリン南部を除いたもの。建物（PLATEAU か OSM か）と地面（国土地理院か OpenFreeMap か）の切り替えに使う。

### マイクの音量合わせ（PC とスマホの差をそろえる）

- AI フィルターの直前（worklets/rnnoise-processor.ts）で、入力の音量を自動でそろえる。鳴っている音の大きさ（約 1.5 秒で下がる追従）が −22 dBFS 付近になるよう 0.5〜8 倍の範囲で増減する。
- ただし部屋の背景雑音（ゆっくり追従する下限）が −50 dBFS を超えるほどは持ち上げない。静かな部屋で雑音が増幅されて NOISE のグリッチが出続けることはない。
- 下げるときは素早く（音割れ防止）、上げるときはゆっくり（音量の揺れ防止）。上限付近は柔らかく頭打ちにする。
- 録音される音源・返し（RETURN）・メーター・グリッチの反応がすべて、この合わせた音量にもとづく。
- 補助：メニューの「MIC SENSITIVITY」で自動の上に −12〜+12 dB を足し引きできる（端末ごとに保存、localStorage `vn-mic-trim`）。「AUTO」ボタンで 0 に戻る。右上に現在の自動倍率を表示。
- 建物データ（PLATEAU）の読み込み開始に失敗したとき（401・通信切れなど）は、すぐに OSM や仮の街へ切り替えず、新しいアクセストークンを取り直して 3 秒後・6 秒後の 2 回読み込み直す（コンソール `[city] buildings failed to start, retrying …`）。それでも失敗したら OSM の建物 → 仮の街の順に切り替える。

### 現在地の取得と、移動中（電車・車）の表示

- 最初の画面では、GPS で現在地が取れるまで街を読み込まない（「SEARCHING FOR YOUR LOCATION…」）。取れた場所で街を作り、ENTER が押せるようになる。初期設定の場所（渋谷）で勝手に始めることはない。
- 15 秒たっても取れない（またはエラー）ときは「GPS IS SLOW HERE — START WITHOUT LOCATION」ボタンを出す。押すと初期設定の場所で始まり、あとで GPS が取れた時点で現在地へ移動して追いかけ表示になる。位置情報を拒否された場合は、すぐ初期設定の場所で始める。
- 移動モード：速度（端末が出す速度、なければ位置の差から計算）がおおむね時速 50 km を 3 回続けて超えたら、カメラを高く・遠く（スマホ 760 m / PC 980 m）し、建物の細かさを 1/2.5 に落として読み込みを追いつかせる。時速約 30 km 未満が 15 秒続いたら元に戻る。切り替え時に画面下に短く表示。コンソール `[travel] on/off`。

### NOISE の環境音を聞こえる大きさに（モード別の音量合わせ）

- VOICE：これまでどおり「鳴っている音（声）」を −22 dBFS 付近にそろえ、背景の雑音は持ち上げない。
- NOISE：環境音そのもの（街のざわめき・風・車の音）が目的なので、背景音が −38 dBFS 付近（耳を澄ませば聞こえる大きさ）になるよう最大 16 倍まで持ち上げる。大きな音は −9 dBFS を超えないよう抑える。
- NOISE のグリッチは、その場所のふだんの音量（約 4 秒でゆっくり追従する基準）から飛び出した音（車が通る・ドア・足音など）にだけ反応する。ふだんの環境音が鳴り続けていても画面は揺れない（CityScene.ts の `ambient`）。

## 17. 一般公開に向けた安定化（録音の保護・送信待ち・投稿制限・範囲読み込み・省電力・テスト）

### 録音を失わない仕組み
- **録音中の画面ロック・アプリ切り替え**：録音中は画面が消えないようにする（Wake Lock、対応端末のみ）。それでも画面が隠れたら、その時点までで録音を確定して確認画面を出す。戻ったときに「RECORDING STOPPED WHEN YOU LEFT THE SCREEN」と表示。
- **途中保存（下書き）**：録音中は 10 秒ごと、停止時にも、録音を端末内（IndexedDB）に保管する。ページを閉じた・落ちた場合も、次に ENTER したときに確認画面で復元される。保存または破棄で消える。
- **送信待ち（outbox）**：ARCHIVE を押すと、まず端末内に保管してからアップロードする。失敗したら端末に残し、オンライン復帰・画面に戻ったとき・30 秒ごと・次回訪問時に自動で再送（15 秒から倍々、最大 10 分間隔）。メニューに「⇪ n WAITING TO UPLOAD」と RETRY NOW。
- 再送で二重登録にならないよう、録音ごとに固定の ID（Storage のファイル名と Firestore のドキュメント ID が同じ）を使う。
- 端末内保存が使えないブラウザ（一部のプライベートモード）では、従来どおり直接アップロードする。

### 投稿頻度の制限（1 人あたり、最初の投稿から 1 時間で 5 件まで）
- `firestore.rules` の `limits/{uid}`（`windowStart` / `count` / `last`）で強制。録音の作成と同じ一括書き込みでしか増やせず、1 件ずつしか進まない。1 時間たつと新しい枠。
- `storage.rules` も同じ条件で音声ファイルのアップロードを拒否する（Firestore を参照する**クロスサービスルール**）。
- 上限に達した録音は端末に残り、枠が明けたら自動でアップロードされる。保存画面に「n OF 5 UPLOADS LEFT THIS HOUR」と表示。
- **デプロイ**：`firebase deploy --only firestore:rules,storage` 。初回は Storage ルールが Firestore を読む権限の付与を求められるので許可する（Firebase コンソールの Storage → Rules でも確認できる）。

### 端末間の再生互換性
- 録音形式は **MP4（AAC）を優先**（Safari、Chrome 126 以降の Mac / Windows / Android）。AAC で録れないブラウザ（Firefox、Linux 版 Chrome など）だけ WebM（Opus）。
- WebM の録音を古い iPhone で再生できない場合は、黙らずに「WEBM RECORDING CAN'T PLAY IN THIS BROWSER」と表示する。

### 録音が増えたときの対応
- 地図には、見ている場所から 4 km 以内に始まる録音を **geohash の範囲検索**で読み込む（ビューが 1.6 km 動いたら読み直し）。一覧には新しい順に 100 件。合わせて表示。
- 以前に保存された録音には geohash が無いので、**/admin の「BACKFILL（位置キー）」を一度押す**（何度押しても問題ない）。
- 追加のインデックス作成は不要（`geohash` の単一フィールド）。

### 電池と発熱
- メニューの **BATTERY SAVER**：最大 30 fps、解像度 ×1、建物を粗く（1/1.6）、霧を近く。端末に保存。
- 電池残量 20% 以下（充電中でない）になると自動でオン（電池残量を取れるブラウザのみ。iPhone は不可）。
- 画面が 4 秒動かないとき（音・カメラ・読み込み・グリッチなし）は 24 fps（省電力時 15 fps）に落とす。

### コード構成
- `src/components/App.tsx`：録音・再生・位置情報・3D をつなぐ中心部
- `src/components/Intro.tsx`（最初の画面 / ABOUT）、`MenuSheet.tsx`（メニュー）、`SaveDialog.tsx`（保存画面）、`DockPlayer.tsx`（スマホの再生パネル）
- `src/hooks/useRecordingsFeed.ts`（最新 + 範囲の 2 系統の購読）、`useOutbox.ts`（送信待ち）、`useLowBattery.ts`
- `src/lib/localstore.ts`（IndexedDB：下書き・送信待ち）、`outbox.ts`（再送ロジック）、`ratelimit.ts`（投稿制限の判定）、`format.ts`

### テスト
- `yarn test`：単体テスト（vitest、33 件）— 投稿制限、地理計算と日本判定、書式、範囲読み込み、送信待ち（偽の IndexedDB）、マイク音量の自動調整（ワークレットを実行）
- `yarn e2e`：実際の画面を自動操作する確認（12 項目）。`yarn build && yarn start` を起動しておき、別のターミナルで実行。Chrome の場所は自動検出、違う場合は `CHROME_PATH`。
- `yarn test:rules`：Firestore ルール（投稿制限など）を Firebase エミュレーターで検査。firebase CLI と Java（最新 CLI は Java 25 以上）が必要。

## 18. 埋め込み時の「聴く専用」モード（WIXなど）

WIXなどのiframeにはマイクと位置情報の許可（`allow="microphone; geolocation"`）を付けられません。そのため、マイクが使えない埋め込みでは自動的に「聴く専用」になります。

- 判定（`src/lib/embed.ts`）
  - Chrome/Edge: `document.permissionsPolicy.allowsFeature("microphone")` で判定する
  - Safari/Firefox: 親ページが別サイトなら聴く専用とみなす
- 最初の画面
  - 「LISTEN HERE · OPEN FULL SCREEN TO RECORD」を表示する
  - 「LISTEN HERE ⟶」で地図とアーカイブに入る
  - 「OPEN FULL SCREEN TO RECORD ↗」で新しいタブを開き、そこで録音する
- 聴く専用のときにしないこと・出さないもの
  - 位置情報やマイクの許可を求めない
  - REC/RETURN、メーター、マイク選択、現在地ボタンを出さない
  - 下書きを復元しない
- 確認用: `?listen=1` で強制的に聴く専用、`?listen=0` で無効

埋め込みを特定のサイトだけに絞る場合は、`EMBED_ALLOWED_ORIGINS` に次のように指定します（WIXの埋め込みは filesusr.com 経由です）。
`https://あなたのサイト.com https://*.wixsite.com https://*.filesusr.com`
