// The interface's languages: 中文 (zh), 日本語 (ja), English (en). One table of strings for everything the
// visitor reads (the settings menu keeps its rows as inline L(zh, ja, en) triples, which go through here too).
//
//   t(key, vars)        the string in the current language, with {name} filled in from vars
//   L(zh, ja, en)       an inline triple, for one-off strings that live next to their code
//   lang()              'zh' | 'ja' | 'en'
//   setLang(l)          switch now (no reload): sets <html lang>, tells every onLang listener
//   onLang(fn)          fn(lang) on every switch (not called at once)
//   tx(el, fn, prop)    keep el[prop] = fn() in the current language;  retext(): say them all again now
//   requestLang(l)      what a language button calls: settings.js stores it (and calls setLang)
//   detectLang()        ?lang=, else the browser's languages: zh* -> zh, ja* -> ja, else en
//   placeName(p) / placeSub(p)   a place (city.places) in the chosen language, and its second line
//   weatherWord(zh)     the HUD's weather words (weather.js labelOf gives Chinese) in the chosen language
//   progress(msg)       the loading screen's messages from city.js / far-city.js (Chinese) translated
//
// For new HUD text (e.g. src/festival.js festivalLine()), add keys here and call t():
//   t('fest.soon', { name: t('fest.sumida'), time: '20:00', min: 12 })  ->  隅田川花火大会 20:00 开始 · 还有 12 分钟
//   t('fest.now', { name: t('fest.sumida') })                           ->  隅田川花火大会 进行中
// and redraw on onLang(). Do not translate the fictional shop signs or the drone words.

export const LANGS = ['zh', 'ja', 'en'];
export const LANG_NAMES = { zh: '中文', ja: '日本語', en: 'English' };

const S = {
  // ---- the app
  'app.title': ['东京漫游', '東京さんぽ', 'Tokyo Free Roam'],
  'brand.mark': ['Tokyo Free Roam', 'Tokyo Free Roam', 'Tokyo Free Roam'], // (the HUD's small title: the name, in every language)
  'brand.sub0': ['', '', ''],
  'brand.sub': ['{area}', '{area}', '{area}'],
  counts: ['{b} 栋楼 · {r} 段路 · {t} 棵树 · {c} 辆停着的车', '建物 {b} · 道路 {r} 区間 · 木 {t} 本 · 駐車 {c} 台', '{b} buildings · {r} road segments · {t} trees · {c} parked cars'],
  // ---- districts
  'd.shibuya': ['涩谷', '渋谷', 'Shibuya'],
  'd.shibuya.sub': ['十字路口 · 代代木公园 · 明治神宫', 'スクランブル交差点 · 代々木公園 · 明治神宮', 'Scramble Crossing · Yoyogi Park · Meiji Jingu'],
  'd.shinjuku': ['新宿', '新宿', 'Shinjuku'],
  'd.shinjuku.sub': ['西口高楼群 · 都厅 · 歌舞伎町', '西口の高層ビル群 · 都庁 · 歌舞伎町', 'West-side towers · City Hall · Kabukicho'],
  'd.tower': ['东京塔 · 六本木', '東京タワー · 六本木', 'Tokyo Tower · Roppongi'],
  'd.tower.sub': ['东京塔 · 六本木新城 · 麻布台', '東京タワー · 六本木ヒルズ · 麻布台', 'Tokyo Tower · Roppongi Hills · Azabudai'],
  'd.marunouchi': ['丸之内 · 东京站', '丸の内 · 東京駅', 'Marunouchi · Tokyo Station'],
  'd.marunouchi.sub': ['红砖站舍 · 皇居外苑 · 银座', '赤レンガ駅舎 · 皇居外苑 · 銀座', 'Red-brick station · Palace gardens · Ginza'],
  'd.asakusa': ['浅草 · 晴空塔', '浅草 · スカイツリー', 'Asakusa · Skytree'],
  'd.asakusa.sub': ['雷门 · 隅田川 · 晴空塔', '雷門 · 隅田川 · スカイツリー', 'Kaminarimon · Sumida River · Skytree'],
  // ---- start screen
  'start.pick.online': ['选一个区。和同一个区里的其他人一起步行或飞行。', 'エリアを選んでください。同じエリアの人と一緒に、散歩・飛行ができます。', 'Pick a district. Walk or fly there with everyone else in it.'],
  'start.pick.offline': ['选一个区开始。可以步行或飞行。', 'エリアを選んでスタート。散歩・飛行ができます。', 'Pick a district to start. Walk or fly.'],
  'start.size': ['约 {mb} MB 下载', '約 {mb} MB', 'about {mb} MB'],
  'start.pick.solo': ['选一个区开始，先一个人玩。登录后可以和同一个区里的其他人一起步行或飞行。', 'エリアを選んでスタート。まずは一人で遊べます。ログインすると、同じエリアの人と一緒に散歩・飛行ができます。', 'Pick a district and start on your own. Sign in to walk or fly with everyone else in it.'],
  'start.nick': ['昵称', 'ニックネーム', 'Nickname'],
  'start.nick.solo': ['昵称（单机 · 登录后联机）', 'ニックネーム（オフライン · ログインでオンライン）', 'Nickname (alone · sign in to play online)'],
  'start.nick.account': ['昵称（账号）', 'ニックネーム（アカウント）', 'Nickname (account)'],
  'start.signin': ['登录', 'ログイン', 'Sign in'],
  'start.feedback': ['反馈', 'フィードバック', 'Feedback'],
  'start.touch': ['手机和平板上用手指飞行：左手拇指推摇杆前进，右边拖动画面四处看，按钮上升和下降。搜索或在地图上点一下就能飞过去；只想看风景就点「自动观光」。', 'スマホやタブレットでは指で飛べます。左の親指でスティックを倒して進み、右側をドラッグして見回し、ボタンで上昇・下降。検索や地図で選んだ場所へは自動で飛んでいきます。眺めるだけなら「自動観光」を。', 'On phones and tablets you fly with your fingers: left thumb on the stick to move, drag on the right to look, buttons to climb and sink. Pick a place in search or on the map and you fly there; or just watch with Auto tour.'],
  'start.tour': ['步行和飞行需要键盘和鼠标。这里是观光模式：坐上一辆自动驾驶的车逛街，拖动画面四处看，也可以切到空中俯瞰。', '散歩・飛行にはキーボードとマウスが必要です。ここは観光モードです。自動運転の車で街をめぐり、ドラッグで見回し、空からの眺めにも切り替えられます。', 'Walking and flying need a keyboard and mouse. This is Tour mode: ride a self-driving car around the district, drag to look around, or switch to a view from the air.'],
  'ready.tour': ['点击开始观光', 'タップで観光スタート', 'Tap to start the tour'],
  'ready.touch': ['点一下开始飞行', 'タップで飛行スタート', 'Tap to start flying'],
  'start.nick.offline': ['昵称（单机）', 'ニックネーム（オフライン）', 'Nickname (offline)'],
  'start.colour': ['你的颜色：名字和形象用它', 'あなたの色（名前とアバター）', 'Your colour, for your name and avatar'],
  'start.colour.label': ['颜色', '色', 'Colour'],
  'nick.default': ['旅人', '旅人', 'Traveler'],
  'start.settings': ['设置', '設定', 'Settings'],
  'start.warn': ['这里需要键盘和鼠标（或触控板）来操作。手机和平板可以打开看看，但还不能移动；画面也会降低精度。', '操作にはキーボードとマウス（またはトラックパッド）が必要です。スマホやタブレットでは見るだけで、まだ動けません。画質も下がります。', 'This needs a keyboard and a mouse (or trackpad). Phones and tablets can look, but cannot move yet, and the picture is simplified.'],
  'webgl.title': ['这个浏览器打不开东京', 'このブラウザでは東京を表示できません', 'This browser cannot show Tokyo'],
  'webgl.text': ['城市要用 WebGL 2 来画，这台设备或浏览器没有开启。请换用新版 Chrome、Edge、Firefox 或 Safari（电脑上效果最好），或在浏览器设置里打开硬件加速。', '街の描画には WebGL 2 が必要ですが、この端末かブラウザでは使えません。最新の Chrome・Edge・Firefox・Safari（パソコン推奨）を使うか、ブラウザの設定でハードウェアアクセラレーションをオンにしてください。', 'The city is drawn with WebGL 2, which this device or browser does not offer. Try a recent Chrome, Edge, Firefox or Safari (a computer works best), or turn on hardware acceleration in the browser settings.'],
  'attr.based': ['基于 manhattan-free-roam（MIT）', 'manhattan-free-roam（MIT）をもとに制作', 'based on manhattan-free-roam (MIT)'],
  'attr.privacy': ['隐私', 'プライバシー', 'Privacy'],
  // ---- loading, ready, pause
  'load.title': ['正在加载东京…', '東京を読み込み中…', 'Loading Tokyo…'],
  'load.prep': ['准备中…', '準備中…', 'Getting ready…'],
  'load.data': ['下载城市数据…', '街のデータをダウンロード中…', 'Downloading the city…'],
  'load.landmarks': ['安放地标…', 'ランドマークを配置中…', 'Placing landmarks…'],
  'load.trees': ['种树…', '木を植えています…', 'Planting trees…'],
  'load.collide': ['计算碰撞…', '当たり判定を計算中…', 'Working out collisions…'],
  'load.roofs': ['布置屋顶…', '屋上を仕上げ中…', 'Finishing rooftops…'],
  'load.cars': ['停车、发车…', '車を配置中…', 'Parking cars…'],
  'load.parks': ['铺设公园与河道…', '公園と川を配置中…', 'Laying out parks and rivers…'],
  'load.roads': ['铺设路网…', '道路網を配置中…', 'Laying out the roads…'],
  'load.buildings': ['建造楼宇 {n}', '建物を建設中 {n}', 'Buildings {n}'],
  'load.far': ['铺设远处的城市…', '遠くの街を配置中…', 'Laying out the distant city…'],
  'load.farBuildings': ['建造远处的楼宇 {n} 栋…', '遠くの建物 {n} 棟…', '{n} distant buildings…'],
  'load.failed': ['加载失败', '読み込みに失敗しました', 'Could not load'],
  'ready.click': ['点击画面开始', 'クリックしてスタート', 'Click to start'],
  'ready.enter': ['或按 {k} 直接上车开', '{k} ですぐにドライブ', 'or press {k} to start in a car'],
  'pause.title': ['已暂停', '一時停止中', 'Paused'],
  'pause.click': ['点击画面继续', 'クリックで再開', 'Click to continue'],
  'pause.stopRoute': ['结束导航', '案内を終了', 'End navigation'],
  'pause.resume': ['继续', '再開', 'Resume'],
  'pause.settings': ['设置', '設定', 'Settings'],
  'pause.feedback': ['反馈', 'フィードバック', 'Feedback'],
  'pause.district': ['切换区域', 'エリアを変える', 'Change district'],
  'pause.fireworks': ['去看花火', '花火を見に行く', 'Go watch the fireworks'],
  'pause.account': ['账号', 'アカウント', 'Account'],
  'pause.signin': ['登录 · 联机', 'ログイン · オンライン', 'Sign in · play online'],
  'pause.hint': ['Esc 或点击菜单外继续', 'Esc かメニューの外をクリックで再開', 'Esc or click outside to resume'],
  // ---- the settings menu (settings.js; most of its rows still carry their own three languages)
  'set.powerSave': ['省电模式', '省電力モード', 'Power saving'],
  'set.powerSaveHint': ['开：每秒最多 30 帧，渲染比例再降一档。笔记本用电池或风扇太响时打开。', 'オン：最大 30 fps、描画解像度を一段下げます。バッテリー駆動やファンがうるさいときに。', 'On: at most 30 frames a second, and the render scale one step lower. For a laptop on battery, or loud fans.'],
  // ---- feedback (src/feedback.js)
  'fb.title': ['反馈', 'フィードバック', 'Feedback'],
  'fb.intro': ['哪里不对，或者你希望有什么，都可以告诉我们。', 'おかしなところや、ほしい機能を教えてください。', 'Tell us what went wrong, or what you would like to see.'],
  'fb.cat': ['类型', '種類', 'Type'],
  'fb.bug': ['问题', '不具合', 'Bug'],
  'fb.idea': ['建议', '提案', 'Idea'],
  'fb.other': ['其他', 'その他', 'Other'],
  'fb.text': ['内容', '内容', 'Message'],
  'fb.ph': ['发生了什么？你本来希望怎样？', '何が起きましたか？本当はどうなってほしかったですか？', 'What happened, and what did you expect?'],
  'fb.contact': ['联系方式（可选）', '連絡先（任意）', 'Contact (optional)'],
  'fb.contactPh': ['只在你想收到回复时填写', '返信がほしい場合だけ', 'Only if you want a reply'],
  'fb.attached': ['会一起发送：区域、位置、移动方式、画质、帧率、显卡类型、屏幕大小、浏览器、界面语言、版本号、是否在线和最近的报错。不含截图、昵称或账号。', '一緒に送られるもの：エリア、位置、移動モード、画質、フレームレート、GPU の種類、画面サイズ、ブラウザ、表示言語、バージョン、オンラインかどうか、直近のエラー。スクリーンショット、ニックネーム、アカウントは含みません。', 'Sent along: district, position, mode, graphics preset, frame rate, GPU class, screen size, browser, language, build, online or not, and recent errors. No screenshot, nickname or account.'],
  'fb.details': ['查看会发送的技术信息', '送信される技術情報を見る', 'Show the technical details'],
  'fb.send': ['发送', '送信', 'Send'],
  'fb.sending': ['发送中…', '送信中…', 'Sending…'],
  'fb.cancel': ['取消', 'キャンセル', 'Cancel'],
  'fb.close': ['关闭', '閉じる', 'Close'],
  'fb.thanks': ['收到了，谢谢！每一条我们都会看。', '届きました。ありがとうございます！すべて読みます。', 'Got it, thank you! We read every one.'],
  'fb.failed': ['没有发送成功（{why}）。你写的内容还在，可以稍后再试，或者复制下来。', '送信できませんでした（{why}）。書いた内容は残っています。あとで再送するか、コピーしてください。', 'Could not send it ({why}). Your text is still here: try again later, or copy it.'],
  'fb.slow': ['发送太频繁，请过一会儿再试', '送信が多すぎます。しばらくしてから試してください', 'too many messages, try again later'],
  'fb.network': ['连不上服务器', 'サーバーにつながりません', 'the server could not be reached'],
  'fb.copy': ['复制到剪贴板', 'クリップボードにコピー', 'Copy to clipboard'],
  'fb.copied': ['已复制', 'コピーしました', 'Copied'],
  'fb.empty': ['请先写点内容', '内容を入力してください', 'Please write something first'],
  'fb.count': ['{n} / {max}', '{n} / {max}', '{n} / {max}'],
  // ---- tour mode (src/tour.js): phones and tablets, or ?tour=1
  'tour.air': ['空中', '空から', 'Aerial'],
  'tour.street': ['街道', '街なか', 'Street'],
  'tour.district': ['换一个区', 'エリアを変える', 'Other district'],
  'tour.settings': ['设置', '設定', 'Settings'],
  'tour.feedback': ['反馈', 'フィードバック', 'Feedback'],
  'tour.hint': ['拖动画面四处看', 'ドラッグで見回す', 'Drag to look around'],
  'tour.label': ['观光模式', '観光モード', 'Tour mode'],
  'tour.fly': ['自己飞', '自分で飛ぶ', 'Fly myself'],
  // ---- touch flight (src/touch.js): phones and tablets
  'touch.menu': ['菜单', 'メニュー', 'Menu'],
  'touch.search': ['搜索', '検索', 'Search'],
  'touch.map': ['地图', '地図', 'Map'],
  'touch.tour': ['自动观光', '自動観光', 'Auto tour'],
  'touch.up': ['上升', '上昇', 'Climb'],
  'touch.down': ['下降', '下降', 'Sink'],
  'touch.close': ['关闭', '閉じる', 'Close'],
  'touch.hint.move': ['左手拇指：推动飞行，推出圈外加速', '左の親指：倒して飛ぶ・輪の外まで倒すと加速', 'Left thumb: push to fly, past the ring to speed up'],
  'touch.hint.look': ['右边拖动：四处看', '右側をドラッグ：見回す', 'Drag on the right: look around'],
  'touch.hint.updown': ['按住上升 / 下降', '押し続けて上昇・下降', 'Hold to climb / sink'],
  'touch.hint.find': ['搜索地点或在地图上点一下，就飞过去', '場所を検索するか地図で選ぶと、そこへ飛んでいきます', 'Search a place or tap the map to fly there'],
  // ---- HUD
  'hud.mode': ['模式', 'モード', 'Mode'],
  'hud.pos': ['位置', '位置', 'Position'],
  'hud.alt': ['高度', '高度', 'Altitude'],
  'hud.speed': ['速度', '速度', 'Speed'],
  'hud.near': ['附近', '近く', 'Near'],
  'hud.fps': ['帧率', 'FPS', 'FPS'],
  'hud.dest': ['目的地', '目的地', 'Heading to'],
  'hud.compass': ['北 东北 东 东南 南 西南 西 西北', '北 北東 東 南東 南 南西 西 北西', 'N NE E SE S SW W NW'], // (the compass's eight points, from north clockwise)
  'hud.scale': ['画面', '解像度', 'render'],
  'mode.drive': ['驾驶', 'ドライブ', 'Driving'],
  'mode.fly': ['飞行', '飛行', 'Flying'],
  'mode.walk': ['步行', '徒歩', 'Walking'],
  'mode.fall': ['下落中', '落下中', 'Falling'],
  'tip.enter': ['按 E 上车', 'E で乗車', 'E to get in'],
  'tip.exit': ['按 E 下车 · 下车后按 V 起飞', 'E で降車 · 降りてから V で飛行', 'E to get out · then V to fly'],
  'dash.parked': ['路边的车', '路上駐車の車', 'Parked car'],
  'dash.stuck': ['卡住了？按 R 回到路上', '動けない？ R で道路に戻る', 'Stuck? R puts you back on the road'],
  'dash.hint': ['C 视角 · R 回到路上', 'C 視点 · R 道路に戻る', 'C view · R back to the road'],
  'view.chase': ['追车', '追従', 'Chase'],
  'view.hood': ['车头', 'ボンネット', 'Hood'],
  'view.bumper': ['保险杠', 'バンパー', 'Bumper'],
  'view.orbit': ['环绕', '周回', 'Orbit'],
  'car.夜航': ['夜航', '夜航', 'Night Run'],
  'car.朱鹭': ['朱鹭', '朱鷺', 'Toki'],
  'car.白鹭': ['白鹭', '白鷺', 'Egret'],
  'car.若竹': ['若竹', '若竹', 'Wakatake'],
  'car.墨': ['墨', '墨', 'Sumi'],
  'help.all': ['全部按键', 'すべてのキー', 'All keys'],
  'help.less': ['收起', '閉じる', 'Fewer keys'],
  'help.mouse': ['鼠标', 'マウス', 'Mouse'],
  'help.look': ['转向', '視点', 'look'],
  'help.drag': ['按住拖动转向', 'ドラッグで視点', 'drag to look'],
  'look.hint': ['点击画面捕获鼠标 · 也可按住左键或右键拖动转向', 'クリックでマウスを固定 · 左右ボタンのドラッグでも視点を動かせます', 'Click to capture the mouse · or drag with either button to look'],
  'zoom.third': ['第三人称', '三人称視点', 'Third person'],
  'zoom.first': ['第一人称', '一人称視点', 'First person'],
  'zoom.chase': ['追车距离 {p}%', '追従距離 {p}%', 'Chase distance {p}%'],
  'zoom.fly': ['飞行速度 ×{v}', '飛行速度 ×{v}', 'Flight speed ×{v}'],
  // ---- flying across Tokyo (main.js: the world section)
  'world.enter': ['进入{area}', '{area}に入りました', 'Entering {area}'],
  'world.noland': ['这里没有街道，只能飞行。飞到街区上空再按 V 降落', 'ここには道がありません。街区の上まで飛んでから V で降りてください', 'No streets here, only flying. Fly over a district, then press V to land'],
  'world.loading': ['街道还在加载，稍等片刻再降落', '街を読み込み中です。少し待ってから降りてください', 'The streets are still loading: land in a moment'],
  'world.edge': ['街道到此为止。按 V 起飞，可以飞到别的街区', '道はここまでです。V で飛び立てば別の街区へ行けます', 'The streets end here. Press V to fly on to another district'],
  'sword.on': ['御剑视角：开（飞行时）', '御剣ビュー：オン（飛行中）', 'Sword view: on (while flying)'],
  'sword.off': ['御剑视角：关', '御剣ビュー：オフ', 'Sword view: off'],
  'mecha.inspect': ['看机甲', 'メカを見る', 'Inspect'],
  'mecha.full': ['全身', '全身', 'Full view'],
  'mecha.chest': ['胸甲', '胸部', 'Chest'],
  'mecha.engines': ['推进器', '推進器', 'Engines'],
  'mecha.wheel': ['滚轮缩放 · 移动退出', 'ホイールでズーム · 移動で終了', 'Scroll to zoom · Move to exit'],
  'mecha.locked': ['点击切换 · 滚轮缩放 · 移动退出', 'クリックで切替 · ホイールでズーム · 移動で終了', 'Click to switch · Scroll to zoom · Move to exit'],
  'mecha.pinch': ['双指缩放 · 移动退出', 'ピンチでズーム · 移動で終了', 'Pinch to zoom · Move to exit'],
  'mecha.on': ['机甲视角：开（飞行时）', 'メカビュー：オン（飛行中）', 'Mecha view: on (while flying)'],
  'mecha.off': ['机甲视角：关', 'メカビュー：オフ', 'Mecha view: off'],
  // ---- the flying mount (mecha.js): the start card and Settings → 账号
  'ride.label': ['飞行座驾', '飛行の乗り物', 'Flying mount'],
  'ride.hint': ['飞行时你站在剑上，还是驾驶机甲。别人也看得到。', '飛ぶときは剣に乗るか、メカに乗り込むか。ほかの人にも見えます。', 'Ride the sword when flying, or pilot a mecha. Others see it too.'],
  'ride.sword': ['剑', '剣', 'Sword'],
  'ride.mecha': ['机甲', 'メカ', 'Mecha'],
  // ---- search and navigation
  'search.local': ['本区地标', 'エリアの名所', 'District sights'],
  'search.distance': ['直线距离', '直線距離', 'Distance'],
  'search.height': ['楼高', '高さ', 'Height'],
  'search.ph': ['搜索地点…', '場所を検索…', 'Search for a place…'],
  'search.ph.ex': ['搜索地点：{ex}…', '場所を検索：{ex}…', 'Search: {ex}…'],
  'search.none': ['没有找到。试试：{ex}', '見つかりません。例：{ex}', 'Nothing found. Try: {ex}'],
  'search.none.plain': ['没有找到。试试英文名', '見つかりません', 'Nothing found'],
  'search.pick': ['选择', '選択', 'choose'],
  'search.go': ['设为目的地', '目的地に設定', 'set as destination'],
  'search.cancel': ['取消', 'キャンセル', 'cancel'],
  // ---- the big map (T) and the railway and subway lines (nav.js, transit.js)
  'map.title': ['东京地图', '東京マップ', 'Tokyo map'],
  'map.lines': ['铁路和地铁', '鉄道と地下鉄', 'Rail and subway'],
  'map.city': ['在城市中显示线路和车站（飞行时）', '街の中にも路線と駅を表示（飛行中）', 'Show lines and stations in the city (when flying)'],
  'map.hint': ['点击地图任意处选一个地点，再选导航或传送（靠近车站时选车站）· 拖动移动 · 滚轮缩放 · 点线路名突出显示 · {key} 或 Esc 关闭', '地図をクリックして場所を選び、ナビかワープを選択（駅の近くなら駅）· ドラッグで移動 · ホイールで拡大縮小 · 路線名で強調表示 · {key} か Esc で閉じる', 'Click anywhere to pick a place, then navigate or teleport (near a station: the station) · drag to move · scroll to zoom · pick a line to pick it out · {key} or Esc to close'],
  'map.hint.plain': ['{key} 或 Esc 关闭', '{key} か Esc で閉じる', '{key} or Esc to close'],
  'map.g.metro': ['东京地铁', '東京メトロ', 'Tokyo Metro'],
  'map.g.toei': ['都营地铁', '都営地下鉄', 'Toei Subway'],
  'map.g.jr': ['JR', 'JR', 'JR'],
  'map.g.other': ['其他铁路', 'その他の鉄道', 'Other railways'],
  'map.zoomin': ['放大', '拡大', 'Zoom in'],
  'map.zoomout': ['缩小', '縮小', 'Zoom out'],
  'map.recenter': ['回到我的位置', '現在地に戻る', 'Back to where I am'],
  'map.pin': ['{area}·地图选点', '{area}・地図の地点', 'Map pin · {area}'],
  'map.pin.plain': ['地图选点', '地図の地点', 'Map pin'],
  'map.switch': ['{name}在{area}。要切换到那个街区吗？页面会重新加载。', '{name}は{area}にあります。その街区に切り替えますか？ページを再読み込みします。', '{name} is in {area}. Switch to that district? The page reloads.'],
  'map.switch.go': ['切换街区', '街区を切り替える', 'Switch district'],
  'map.notile': ['街区之间的街道只在电脑上加载。在这台设备上可以去五个街区。', '街区のあいだの街はパソコンでのみ読み込まれます。この端末では5つの街区に行けます。', 'The streets between the districts load only on a computer. On this device you can visit the five districts.'],
  'map.toofar': ['太远了：只能飞到街区和它们之间的地方', '遠すぎます：街区とそのあいだの地域にだけ飛べます', 'Too far: you can only fly over the districts and the land between them'],
  // the card a click on the big map opens (nav.js _openCard), and the teleport (main.js teleportTo)
  'map.card.nav': ['导航', 'ナビ', 'Navigate'],
  'map.card.tp': ['传送', 'ワープ', 'Teleport'],
  'map.card.stop': ['取消导航', 'ナビを終了', 'Stop navigating'],
  'map.card.dest': ['当前目的地', '現在の目的地', 'Current destination'],
  'nav.cancel': ['取消导航', 'ナビを終了', 'Stop navigating'],
  'tp.fly': ['这里的街道还没有加载，传送后改为飞行', 'ここの街はまだ読み込まれていないため、ワープ後は飛行モードです', 'The streets here are not loaded yet, so you arrive flying'],
  'map.ok': ['好', 'OK', 'OK'],
  'map.cancel': ['取消', 'キャンセル', 'Cancel'],
  'r.kanda': ['神田·秋叶原·上野', '神田・秋葉原・上野', 'Kanda · Akihabara · Ueno'],
  'r.aoyama': ['青山·外苑', '青山・外苑', 'Aoyama · Gaien'],
  'r.palace': ['皇居·半藏门·永田町', '皇居・半蔵門・永田町', 'Imperial Palace · Hanzomon · Nagatacho'],
  'nav.arrived': ['已到达 {name}', '{name} に到着', 'Arrived at {name}'],
  'list.sep': ['、', '、', ', '],
  // ---- sky and weather (sky.js)
  tokyo: ['东京', '東京', 'Tokyo'],
  'time.real': ['实时', 'リアルタイム', 'Live'],
  'time.day': ['白天', '昼', 'Day'],
  'time.dusk': ['黄昏', '夕暮れ', 'Dusk'],
  'time.night': ['夜晚', '夜', 'Night'],
  'time.fixed': ['（固定）', '（固定）', ' (fixed)'],
  'sky.show': ['灯光秀', 'ライトショー', 'light show'],
  'sky.stopped': ['停', '停止', 'paused'],
  'sky.adjusted': ['调过', '調整済み', 'adjusted'],
  'w.晴': ['晴', '晴れ', 'Clear'],
  'w.多云': ['多云', 'くもり', 'Partly cloudy'],
  'w.阴': ['阴', '曇り', 'Overcast'],
  'w.小雨': ['小雨', '小雨', 'Light rain'],
  'w.雨': ['雨', '雨', 'Rain'],
  'w.大雨': ['大雨', '大雨', 'Heavy rain'],
  'w.雾': ['雾', '霧', 'Fog'],
  'w.小雪': ['小雪', '小雪', 'Light snow'],
  'w.雪': ['雪', '雪', 'Snow'],
  'w.雷雨': ['雷雨', '雷雨', 'Thunderstorm'],
  // ---- festivals (for src/festival.js)
  'fest.label': ['花火', '花火', 'Fireworks'],
  'fest.go': ['去看', '見に行く', 'Go watch'],
  // (去看 when it means a trip to another district, one district at a time: area: the district's short name)
  'fest.goTo': ['去{area}看', '{area}へ見に行く', 'Watch from {area}'],
  'fest.arrive': ['已到 {name} 的观赏点', '{name} の観覧スポットへ', 'At the viewing spot: {name}'],
  'fest.sumida': ['隅田川花火大会', '隅田川花火大会', 'Sumida River Fireworks'],
  'fest.soon': ['{name} {time} 开始 · 还有 {min} 分钟', '{name} {time} 開始 · あと {min} 分', '{name} at {time} · in {min} min'],
  'fest.now': ['{name} 进行中', '{name} 開催中', '{name} · on now'],
  // ---- the first-visit guide (guide.js): {0} {1} … are keys, drawn as the player bound them
  'guide.move': ['{0}{1}{2}{3} 移动 · 鼠标转视角，朝哪看就往哪飞', '{0}{1}{2}{3} で移動・マウスで視点。見ている方向へ飛びます', '{0}{1}{2}{3} to move, the mouse to look. You fly where you look'],
  'guide.fly': ['{0} 落地步行，再按一次起飞', '{0} で着地して歩く。もう一度押すと飛び立ちます', '{0} to land and walk, again to take off'],
  'guide.search': ['{0} 搜索地点或车站，设为目的地', '{0} で場所や駅を探して目的地に', '{0} to find a place or station to head for'],
  'guide.map': ['{0} 打开东京地图（含铁路和地铁）', '{0} で東京の地図（鉄道・地下鉄つき）', '{0} for the map of Tokyo, with the rail and subway lines'],
  'guide.menu': ['{0} 菜单和设置 · {1} 全部按键', '{0} でメニューと設定・{1} でキー一覧', '{0} for the menu and settings, {1} for all keys'],
  'guide.skip': ['跳过', 'スキップ', 'Skip'],
  // ---- online (net.js, multiplayer.js, net-hud.js)
  'mp.title': ['多人联机', 'マルチプレイ', 'Online'],
  'mp.count': ['在线 {n} 人', 'オンライン {n} 人', '{n} online'],
  'mp.countNear': ['在线 {n} 人 · 附近 {near} 人', 'オンライン {n} 人 · 近く {near} 人', '{n} online · {near} nearby'],
  'mp.me': ['（我）', '（自分）', ' (you)'],
  'mp.verified': ['已登录的昵称', 'ログイン済みの名前', 'Signed-in name'],
  'mp.room': ['{n} 号房', 'ルーム {n}', 'Room {n}'],
  'mp.join': ['{name} 来了', '{name} が来ました', '{name} joined'],
  'mp.leave': ['{name} 离开了', '{name} が去りました', '{name} left'],
  'mp.busyTime': ['刚有人切换过时间，稍等几秒', 'さっき時間が変わったばかりです。少し待ってください', 'The time was just changed. Try again in a few seconds'],
  'net.off': ['多人联机暂时关闭', 'マルチプレイは一時停止中です', 'Online play is switched off for now'],
  'net.connecting': ['连接中…', '接続中…', 'Connecting…'],
  'net.online': ['已连接 · {n} 号房', '接続済み · ルーム {n}', 'Connected · room {n}'],
  'net.full': ['所有房间都满了，稍后再试', '全ルーム満員です。あとで試してください', 'Every room is full. Try again later'],
  'net.old': ['版本已更新，请刷新页面', '新しい版があります。再読み込みしてください', 'A new version is out. Please reload'],
  'net.idle': ['长时间未动，已断开（移动即重连）', 'しばらく動かなかったので切断しました（動くと再接続）', 'Disconnected while idle (move to reconnect)'],
  'net.kicked': ['连接被服务器关闭', 'サーバーが接続を閉じました', 'The server closed the connection'],
  'net.restart': ['服务器更新中，马上回来…', 'サーバー更新中、すぐ戻ります…', 'Server updating, back in a moment…'],
  'net.retry': ['连接断开，重连中…', '切断されました。再接続中…', 'Connection lost, reconnecting…'],
  'net.signin': ['离线 · 登录后联机', 'オフライン · ログインでオンライン', 'Offline · sign in to play online'],
  'net.signinBtn': ['登录', 'ログイン', 'Sign in'],
  'auth.expired': ['登录已过期，请重新登录', 'ログインの期限が切れました。もう一度ログインしてください', 'Your sign-in expired. Please sign in again'],
  'auth.expiredSolo': ['登录已过期：现在是单机，重新登录后联机', 'ログインの期限が切れました。いまはオフラインです。ログインし直すとオンラインに戻ります', 'Your sign-in expired: playing alone now. Sign in again to play online'],
  'auth.taken': ['这个昵称已被别人登记', 'この名前は他の人が登録済みです', 'Someone has already registered that name'],
  'auth.refused': ['这个昵称不能使用', 'この名前は使えません', 'That name cannot be used'],
  'auth.short': ['昵称太短', '名前が短すぎます', 'That name is too short'],
};

const I = { zh: 0, ja: 1, en: 2 };
let current = 'zh';
const listeners = [];

export const lang = () => current;
export function t(key, vars) {
  const row = S[key];
  let s = row ? row[I[current]] ?? row[0] : key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m));
  return s;
}
export const L = (zh, ja, en) => [zh, ja, en][I[current]] ?? zh;
export const has = (key) => key in S;
// a string in every language at once ({ zh, ja, en }), for something that keeps its name (a map pin);
// vars may hold keys of this table, said in the same language
export function tAll(key, vars = {}) {
  const out = {};
  LANGS.forEach((l, i) => {
    out[l] = (S[key]?.[i] ?? key).replace(/\{(\w+)\}/g, (_, k) => (S[vars[k]] ? S[vars[k]][i] : vars[k] ?? ''));
  });
  return out;
}
export const stringCount = () => Object.keys(S).length;
export const allStrings = () => S;

export function detectLang() {
  try {
    const q = new URLSearchParams(location.search).get('lang');
    if (LANGS.includes(q)) return q;
  } catch { /* no location */ }
  const list = (typeof navigator !== 'undefined' && (navigator.languages || [navigator.language])) || [];
  for (const l of list) {
    const k = String(l).toLowerCase();
    if (k.startsWith('zh')) return 'zh';
    if (k.startsWith('ja')) return 'ja';
    if (k.startsWith('en')) return 'en';
  }
  return 'en';
}
export const urlLang = () => {
  try {
    const q = new URLSearchParams(location.search).get('lang');
    return LANGS.includes(q) ? q : null;
  } catch {
    return null;
  }
};

export function setLang(l) {
  if (!LANGS.includes(l)) return;
  const changed = l !== current;
  current = l;
  if (typeof document !== 'undefined') {
    const html = document.documentElement;
    html.lang = l === 'zh' ? 'zh-CN' : l;
    applyDom();
    document.title = t('app.title');
  }
  if (changed) for (const fn of listeners) fn(l);
}
export function onLang(fn) {
  listeners.push(fn);
}
let request = (l) => setLang(l);
export const setLangHandler = (fn) => (request = fn);
export const requestLang = (l) => request(l);

// static HTML: elements carrying data-i18n="key" get their text, data-i18n-ph their placeholder
export function applyDom(root = typeof document !== 'undefined' ? document : null) {
  if (!root) return;
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-ph]')) el.placeholder = t(el.dataset.i18nPh);
}

// ---------------------------------------------------------------- places
const latin = (s) => !!s && !/[぀-ヿ㐀-鿿＀-￯]/.test(s);
// city.places: n = the OSM / English name, ja = Japanese, zh = Chinese (where known)
export function placeName(p) {
  if (current === 'zh') return p.zh || p.ja || p.n;
  if (current === 'ja') return p.ja || p.n;
  return p.en || (latin(p.n) ? p.n : null) || p.n;
}
// the small second line: the Japanese original (or the English name when Japanese is the language)
export function placeSub(p) {
  const main = placeName(p);
  const sub = current === 'ja' ? (latin(p.n) ? p.n : '') : p.ja || (!latin(p.n) ? p.n : '') || (current === 'zh' ? p.n : '');
  return sub && sub !== main ? sub : '';
}
export const weatherWord = (zh) => (S[`w.${zh}`] ? t(`w.${zh}`) : zh);

// the loading messages city.js and far-city.js send (in Chinese) -> the current language
export function progress(msg) {
  if (current === 'zh' || typeof msg !== 'string') return msg;
  let m;
  if ((m = msg.match(/^建造楼宇 (.+)$/))) return t('load.buildings', { n: m[1] });
  if ((m = msg.match(/^建造远处的楼宇 (.+) 栋…$/))) return t('load.farBuildings', { n: m[1] });
  const plain = { '铺设公园与河道…': 'load.parks', '铺设路网…': 'load.roads', '铺设远处的城市…': 'load.far' }[msg];
  return plain ? t(plain) : msg;
}

// the language from the start, before anything draws: ?lang=, else the saved setting (settings version 3
// or later: older files only held the old default), else the browser's
try {
  const saved = JSON.parse(localStorage.getItem('tokyo-roam.settings') || 'null');
  current = urlLang() || (saved && saved.v >= 3 && LANGS.includes(saved.lang) ? saved.lang : detectLang());
} catch {
  current = detectLang();
}
if (typeof document !== 'undefined') document.documentElement.lang = current === 'zh' ? 'zh-CN' : current;

// Keep an element's text in the current language: tx(el, () => t('key')) sets it now and on every switch.
const live = [];
export function tx(el, fn, prop = 'textContent') {
  el[prop] = fn();
  live.push([new WeakRef(el), fn, prop]);
  return el;
}
// Say every tx() text again (on a language switch, and when what they depend on changes: online.js state)
export function retext() {
  for (let i = live.length - 1; i >= 0; i--) {
    const el = live[i][0].deref();
    if (!el) live.splice(i, 1);
    else el[live[i][2]] = live[i][1]();
  }
}
onLang(retext);
