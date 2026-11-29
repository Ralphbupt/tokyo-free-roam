// The famous buildings and places of each district, for the place search (F), the labels over the city,
// the light show and the minimap. tools/build-city.mjs reads this list; nothing else does.
//
// Each entry:
//   id     short ascii name, unique within the district
//   ja     the Japanese name;  zh  simplified Chinese as mainland travellers say it;  en  English
//   lat, lon  a point INSIDE the building's PLATEAU outline (for a building), or where the place is
//   h      the published height in metres, when known. Only a sanity check: the height the city uses is
//          PLATEAU's survey, which measures the roof and often comes out 5-15% under the brochure figure
//          (crowns, masts and spires are not in it).
//   place  true: a spot, street, park, bridge or crossing rather than one building (no outline match)
//   tower  the id of a structure that src/towers.js builds in code (Tokyo Tower, Skytree): the landmark
//          takes its position and height from city.towers instead of an outline
//   pin    true: one of the district's headline sights, shown as a label over the city from far away
//
// Positions were checked against the data on 2026-11-27: each building's point falls inside the PLATEAU
// outline that OSM names as that building (or, where OSM has no name on it, the outline whose height and
// footprint fit). Places were taken from the OSM ways of the street, park or bridge.
// Run `AREA=<district> node tools/build-city.mjs` to see matched against expected heights.

export const LANDMARKS = {
  shibuya: [
    { id: 'scramblesquare', ja: '渋谷スクランブルスクエア', zh: '涩谷Scramble Square', en: 'Shibuya Scramble Square', lat: 35.65838, lon: 139.70224, h: 229.7, pin: true },
    { id: 'hikarie', ja: '渋谷ヒカリエ', zh: '涩谷Hikarie', en: 'Shibuya Hikarie', lat: 35.65906, lon: 139.70366, h: 182.5, pin: true },
    { id: 'stream', ja: '渋谷ストリーム', zh: '涩谷Stream', en: 'Shibuya Stream', lat: 35.65727, lon: 139.70305, h: 180 },
    { id: 'sakurastage', ja: '渋谷サクラステージ', zh: '涩谷樱花舞台', en: 'Shibuya Sakura Stage', lat: 35.65699, lon: 139.70188, h: 179 },
    { id: 'cerulean', ja: 'セルリアンタワー', zh: '涩谷蔚蓝塔', en: 'Cerulean Tower', lat: 35.65638, lon: 139.69956, h: 184, pin: true },
    { id: 'markcity', ja: '渋谷マークシティ', zh: '涩谷Mark City', en: 'Shibuya Mark City', lat: 35.65809, lon: 139.69835 },
    { id: 'shibuya109', ja: 'SHIBUYA109', zh: '涩谷109', en: 'Shibuya 109', lat: 35.65957, lon: 139.6987, pin: true },
    { id: 'parco', ja: '渋谷PARCO', zh: '涩谷PARCO', en: 'Shibuya Parco', lat: 35.66199, lon: 139.69867 },
    { id: 'miyashitapark', ja: 'MIYASHITA PARK', zh: '宫下公园', en: 'Miyashita Park', lat: 35.66179, lon: 139.70179 },
    { id: 'yoyogigym', ja: '国立代々木競技場 第一体育館', zh: '代代木国立竞技场', en: 'Yoyogi National Gymnasium', lat: 35.66765, lon: 139.70016, h: 40.4, pin: true },
    { id: 'nhk', ja: 'NHK放送センター', zh: 'NHK放送中心', en: 'NHK Broadcasting Center', lat: 35.6652, lon: 139.69608 },
    { id: 'meijijingu', ja: '明治神宮', zh: '明治神宫', en: 'Meiji Jingu', lat: 35.67626, lon: 139.69947, pin: true },
    { id: 'omotesandohills', ja: '表参道ヒルズ', zh: '表参道之丘', en: 'Omotesando Hills', lat: 35.66731, lon: 139.70885 },
    { id: 'laforet', ja: 'ラフォーレ原宿', zh: 'Laforet原宿', en: 'Laforet Harajuku', lat: 35.6691, lon: 139.70541 },
    { id: 'scramble', ja: '渋谷スクランブル交差点', zh: '涩谷站前十字路口', en: 'Shibuya Scramble Crossing', lat: 35.65948, lon: 139.70056, place: true, pin: true },
    { id: 'hachiko', ja: '忠犬ハチ公像', zh: '忠犬八公像', en: 'Hachiko Statue', lat: 35.65905, lon: 139.70057, place: true },
    { id: 'shibuyastation', ja: '渋谷駅', zh: '涩谷站', en: 'Shibuya Station', lat: 35.65815, lon: 139.70175, place: true },
    { id: 'harajukustation', ja: '原宿駅', zh: '原宿站', en: 'Harajuku Station', lat: 35.67053, lon: 139.7025, place: true },
    { id: 'harajuku', ja: '原宿', zh: '原宿', en: 'Harajuku', lat: 35.6705, lon: 139.7045, place: true },
    { id: 'takeshita', ja: '竹下通り', zh: '竹下通', en: 'Takeshita Street', lat: 35.67095, lon: 139.70512, place: true },
    { id: 'omotesando', ja: '表参道', zh: '表参道', en: 'Omotesando', lat: 35.66745, lon: 139.70800, place: true },
    { id: 'centergai', ja: '渋谷センター街', zh: '涩谷中心街', en: 'Center Gai', lat: 35.66019, lon: 139.69913, place: true },
    { id: 'koendori', ja: '公園通り', zh: '公园通', en: 'Koen-dori', lat: 35.66282, lon: 139.69951, place: true },
    { id: 'catstreet', ja: 'キャットストリート', zh: '猫街', en: 'Cat Street', lat: 35.66551, lon: 139.70464, place: true },
    { id: 'dogenzaka', ja: '道玄坂', zh: '道玄坂', en: 'Dogenzaka', lat: 35.65847, lon: 139.69784, place: true },
    { id: 'yoyogipark', ja: '代々木公園', zh: '代代木公园', en: 'Yoyogi Park', lat: 35.67150, lon: 139.69500, place: true, pin: true },
  ],

  shinjuku: [
    { id: 'tocho', ja: '東京都庁 第一本庁舎', zh: '东京都厅', en: 'Tokyo Metropolitan Government Building', lat: 35.68922, lon: 139.69179, h: 243, pin: true, shape: 'twin' },
    { id: 'tocho2', ja: '東京都庁 第二本庁舎', zh: '东京都厅第二本厅舍', en: 'Tokyo Metropolitan Government Building No. 2', lat: 35.68799, lon: 139.69208, h: 163 },
    { id: 'cocoon', ja: 'モード学園コクーンタワー', zh: '蚕茧大厦', en: 'Mode Gakuen Cocoon Tower', lat: 35.69159, lon: 139.69698, h: 204, pin: true },
    { id: 'parktower', ja: '新宿パークタワー', zh: '新宿公园塔', en: 'Shinjuku Park Tower', lat: 35.68549, lon: 139.69075, h: 235, pin: true },
    { id: 'docomo', ja: 'NTTドコモ代々木ビル', zh: 'NTT Docomo代代木大楼', en: 'NTT Docomo Yoyogi Building', lat: 35.6844, lon: 139.70312, h: 240, pin: true },
    { id: 'operacity', ja: '東京オペラシティ', zh: '东京歌剧城', en: 'Tokyo Opera City', lat: 35.68264, lon: 139.68711, h: 234 },
    { id: 'sompo', ja: '損保ジャパン本社ビル', zh: '损保日本总部大楼', en: 'Sompo Japan Building', lat: 35.6927, lon: 139.69612, h: 200 },
    { id: 'sumitomo', ja: '新宿住友ビル', zh: '新宿住友大厦', en: 'Shinjuku Sumitomo Building', lat: 35.69127, lon: 139.69263, h: 210 },
    { id: 'mitsui', ja: '新宿三井ビル', zh: '新宿三井大厦', en: 'Shinjuku Mitsui Building', lat: 35.69191, lon: 139.6939, h: 225 },
    { id: 'center', ja: '新宿センタービル', zh: '新宿中心大厦', en: 'Shinjuku Center Building', lat: 35.69171, lon: 139.69545, h: 223 },
    { id: 'nomura', ja: '新宿野村ビル', zh: '新宿野村大厦', en: 'Shinjuku Nomura Building', lat: 35.69294, lon: 139.69534, h: 210 },
    { id: 'keioplaza', ja: '京王プラザホテル', zh: '京王广场酒店', en: 'Keio Plaza Hotel', lat: 35.69013, lon: 139.69442, h: 178 },
    { id: 'kabukichotower', ja: '東急歌舞伎町タワー', zh: '东急歌舞伎町塔', en: 'Tokyu Kabukicho Tower', lat: 35.69583, lon: 139.70063, h: 225, pin: true },
    { id: 'takashimaya', ja: '新宿高島屋', zh: '新宿高岛屋', en: 'Takashimaya Shinjuku', lat: 35.68757, lon: 139.70223 },
    { id: 'isetan', ja: '伊勢丹新宿店', zh: '伊势丹新宿店', en: 'Isetan Shinjuku', lat: 35.69156, lon: 139.70432 },
    { id: 'shinjukustation', ja: '新宿駅', zh: '新宿站', en: 'Shinjuku Station', lat: 35.69005, lon: 139.70050, place: true, pin: true },
    { id: 'kabukicho', ja: '歌舞伎町', zh: '歌舞伎町', en: 'Kabukicho', lat: 35.69477, lon: 139.70137, place: true, pin: true },
    { id: 'goldengai', ja: '新宿ゴールデン街', zh: '新宿黄金街', en: 'Golden Gai', lat: 35.69372, lon: 139.70452, place: true },
    { id: 'omoideyokocho', ja: '思い出横丁', zh: '回忆横丁', en: 'Omoide Yokocho', lat: 35.69305, lon: 139.69956, place: true },
    { id: 'gyoen', ja: '新宿御苑', zh: '新宿御苑', en: 'Shinjuku Gyoen', lat: 35.68468, lon: 139.71042, place: true, pin: true },
    { id: 'sanchome', ja: '新宿三丁目', zh: '新宿三丁目', en: 'Shinjuku-sanchome', lat: 35.69067, lon: 139.70493, place: true },
    { id: 'nishishinjuku', ja: '西新宿高層ビル街', zh: '西新宿摩天楼群', en: 'West Shinjuku skyscrapers', lat: 35.6915, lon: 139.6945, place: true },
  ],

  tower: [
    { id: 'tokyotower', ja: '東京タワー', zh: '东京塔', en: 'Tokyo Tower', lat: 35.65858, lon: 139.74543, h: 333, tower: 'tokyotower', pin: true },
    { id: 'azabudai', ja: '麻布台ヒルズ森JPタワー', zh: '麻布台之丘森JP塔', en: 'Azabudai Hills Mori JP Tower', lat: 35.66086, lon: 139.74045, h: 325, pin: true },
    { id: 'roppongihills', ja: '六本木ヒルズ森タワー', zh: '六本木新城森大厦', en: 'Roppongi Hills Mori Tower', lat: 35.66019, lon: 139.72871, h: 238, pin: true },
    { id: 'midtown', ja: '東京ミッドタウン', zh: '东京中城', en: 'Tokyo Midtown', lat: 35.66636, lon: 139.73055, h: 248, pin: true },
    { id: 'toranomonhills', ja: '虎ノ門ヒルズ森タワー', zh: '虎之门之丘森大厦', en: 'Toranomon Hills Mori Tower', lat: 35.66672, lon: 139.74947, h: 247, pin: true },
    { id: 'toranomonstation', ja: '虎ノ門ヒルズステーションタワー', zh: '虎之门之丘站前大厦', en: 'Toranomon Hills Station Tower', lat: 35.6675, lon: 139.74713, h: 266 },
    { id: 'toranomonbusiness', ja: '虎ノ門ヒルズビジネスタワー', zh: '虎之门之丘商务大厦', en: 'Toranomon Hills Business Tower', lat: 35.66778, lon: 139.75002, h: 185 },
    { id: 'roppongigrand', ja: '住友不動産六本木グランドタワー', zh: '六本木Grand Tower', en: 'Roppongi Grand Tower', lat: 35.66465, lon: 139.7378, h: 231 },
    { id: 'izumigarden', ja: '泉ガーデンタワー', zh: '泉花园大厦', en: 'Izumi Garden Tower', lat: 35.66458, lon: 139.73951, h: 216 },
    { id: 'arkhills', ja: 'アークヒルズ', zh: '方舟之丘', en: 'Ark Hills', lat: 35.66791, lon: 139.74086, h: 153 },
    { id: 'atagomori', ja: '愛宕グリーンヒルズ MORIタワー', zh: '爱宕森大厦', en: 'Atago Green Hills Mori Tower', lat: 35.66215, lon: 139.74888, h: 187 },
    { id: 'wtc', ja: '世界貿易センタービルディング南館', zh: '世界贸易中心大厦南馆', en: 'World Trade Center Building South Tower', lat: 35.65478, lon: 139.75616 },
    { id: 'nact', ja: '国立新美術館', zh: '国立新美术馆', en: 'The National Art Center, Tokyo', lat: 35.66518, lon: 139.72641 },
    { id: 'zojoji', ja: '増上寺', zh: '增上寺', en: 'Zojoji', lat: 35.65742, lon: 139.74828, pin: true },
    { id: 'sangedatsumon', ja: '増上寺 三解脱門', zh: '增上寺三解脱门', en: 'Zojoji Sangedatsumon Gate', lat: 35.65728, lon: 139.74999 },
    { id: 'shibapark', ja: '芝公園', zh: '芝公园', en: 'Shiba Park', lat: 35.65567, lon: 139.74911, place: true },
    { id: 'atagoshrine', ja: '愛宕神社', zh: '爱宕神社', en: 'Atago Shrine', lat: 35.6646, lon: 139.7487, place: true },
    { id: 'roppongi', ja: '六本木交差点', zh: '六本木十字路口', en: 'Roppongi Crossing', lat: 35.66273, lon: 139.73133, place: true, pin: true },
    { id: 'keyakizaka', ja: 'けやき坂', zh: '榉树坂', en: 'Keyakizaka', lat: 35.65926, lon: 139.72962, place: true },
    { id: 'azabujuban', ja: '麻布十番', zh: '麻布十番', en: 'Azabu-Juban', lat: 35.65560, lon: 139.73650, place: true },
    { id: 'toranomon', ja: '虎ノ門', zh: '虎之门', en: 'Toranomon', lat: 35.66930, lon: 139.74950, place: true },
  ],

  marunouchi: [
    { id: 'tokyostation', ja: '東京駅丸の内駅舎', zh: '东京站丸之内站舍', en: 'Tokyo Station Marunouchi Building', lat: 35.68055, lon: 139.76572, pin: true },
    { id: 'marubiru', ja: '丸の内ビルディング', zh: '丸之内大厦', en: 'Marunouchi Building', lat: 35.68104, lon: 139.76381, h: 179 },
    { id: 'shinmarubiru', ja: '新丸の内ビルディング', zh: '新丸之内大厦', en: 'Shin-Marunouchi Building', lat: 35.68265, lon: 139.76432, h: 198 },
    { id: 'jptower', ja: 'JPタワー（KITTE）', zh: 'JP塔（KITTE）', en: 'JP Tower (KITTE)', lat: 35.67979, lon: 139.76469, h: 200 },
    { id: 'midtownyaesu', ja: '東京ミッドタウン八重洲', zh: '东京中城八重洲', en: 'Tokyo Midtown Yaesu', lat: 35.67904, lon: 139.76902, h: 240, pin: true },
    { id: 'grantokyonorth', ja: 'グラントウキョウノースタワー', zh: 'GranTokyo北塔', en: 'GranTokyo North Tower', lat: 35.68166, lon: 139.76903, h: 205 },
    { id: 'grantokyosouth', ja: 'グラントウキョウサウスタワー', zh: 'GranTokyo南塔', en: 'GranTokyo South Tower', lat: 35.67864, lon: 139.76738, h: 205 },
    { id: 'tokiwabashi', ja: '常盤橋タワー', zh: '常盘桥大厦', en: 'Tokiwabashi Tower', lat: 35.68422, lon: 139.7706, h: 212 },
    { id: 'otemachitower', ja: '大手町タワー', zh: '大手町大厦', en: 'Otemachi Tower', lat: 35.68543, lon: 139.76543, h: 200 },
    { id: 'nihonbashimitsui', ja: '日本橋三井タワー', zh: '日本桥三井大厦', en: 'Nihonbashi Mitsui Tower', lat: 35.68695, lon: 139.77311, h: 195 },
    { id: 'mitsukoshi', ja: '日本橋三越本店', zh: '日本桥三越本店', en: 'Mitsukoshi Nihonbashi', lat: 35.68566, lon: 139.77351 },
    { id: 'forum', ja: '東京国際フォーラム', zh: '东京国际论坛大楼', en: 'Tokyo International Forum', lat: 35.6774, lon: 139.76381, h: 60, pin: true },
    { id: 'midtownhibiya', ja: '東京ミッドタウン日比谷', zh: '东京中城日比谷', en: 'Tokyo Midtown Hibiya', lat: 35.67362, lon: 139.75915, h: 192 },
    { id: 'wako', ja: '銀座 和光', zh: '银座和光', en: 'Ginza Wako', lat: 35.67163, lon: 139.76502, pin: true },
    { id: 'ginzasix', ja: 'GINZA SIX', zh: '银座六丁目广场', en: 'Ginza Six', lat: 35.66966, lon: 139.76418 },
    { id: 'kabukiza', ja: '歌舞伎座', zh: '歌舞伎座', en: 'Kabukiza', lat: 35.6696, lon: 139.76802, h: 145, pin: true },
    { id: 'imperialpalace', ja: '皇居', zh: '皇居', en: 'Imperial Palace', lat: 35.68400, lon: 139.75250, place: true, pin: true },
    { id: 'nijubashi', ja: '二重橋', zh: '二重桥', en: 'Nijubashi', lat: 35.68022, lon: 139.7536, place: true },
    { id: 'eastgardens', ja: '皇居東御苑', zh: '皇居东御苑', en: 'Imperial Palace East Gardens', lat: 35.68636, lon: 139.75749, place: true },
    { id: 'kokyogaien', ja: '皇居外苑', zh: '皇居外苑', en: 'Kokyo Gaien', lat: 35.67974, lon: 139.75697, place: true },
    { id: 'hibiyapark', ja: '日比谷公園', zh: '日比谷公园', en: 'Hibiya Park', lat: 35.67391, lon: 139.75583, place: true },
    { id: 'ginza4', ja: '銀座四丁目交差点', zh: '银座四丁目十字路口', en: 'Ginza 4-chome Crossing', lat: 35.67175, lon: 139.76545, place: true },
    { id: 'ginza', ja: '銀座', zh: '银座', en: 'Ginza', lat: 35.67150, lon: 139.76500, place: true, pin: true },
    { id: 'nihonbashi', ja: '日本橋', zh: '日本桥', en: 'Nihonbashi Bridge', lat: 35.68409, lon: 139.77449, place: true, pin: true },
    { id: 'tokyostationplace', ja: '東京駅', zh: '东京站', en: 'Tokyo Station', lat: 35.68120, lon: 139.76710, place: true },
    { id: 'yurakucho', ja: '有楽町駅', zh: '有乐町站', en: 'Yurakucho Station', lat: 35.67510, lon: 139.76300, place: true },
    { id: 'nakadori', ja: '丸の内仲通り', zh: '丸之内仲通', en: 'Marunouchi Naka-dori', lat: 35.67883, lon: 139.76245, place: true },
  ],

  asakusa: [
    { id: 'skytree', ja: '東京スカイツリー', zh: '东京晴空塔', en: 'Tokyo Skytree', lat: 35.71006, lon: 139.8107, h: 634, tower: 'skytree', pin: true },
    { id: 'solamachi', ja: '東京ソラマチ', zh: '东京晴空街道', en: 'Tokyo Solamachi', lat: 35.71016, lon: 139.81076, place: true },
    { id: 'sensoji', ja: '浅草寺 本堂', zh: '浅草寺', en: 'Sensoji', lat: 35.71471, lon: 139.79668, pin: true },
    { id: 'kaminarimon', ja: '雷門', zh: '雷门', en: 'Kaminarimon', lat: 35.71114, lon: 139.79637, pin: true },
    { id: 'hozomon', ja: '宝蔵門', zh: '宝藏门', en: 'Hozomon Gate', lat: 35.71394, lon: 139.79665, h: 22.7 },
    { id: 'pagoda', ja: '浅草寺 五重塔', zh: '浅草寺五重塔', en: 'Sensoji Five-storied Pagoda', lat: 35.71420, lon: 139.79560, place: true },
    { id: 'nakamise', ja: '仲見世通り', zh: '仲见世商店街', en: 'Nakamise Street', lat: 35.71229, lon: 139.79649, place: true },
    { id: 'asakusashrine', ja: '浅草神社', zh: '浅草神社', en: 'Asakusa Shrine', lat: 35.71500, lon: 139.79760, place: true },
    { id: 'culturecenter', ja: '浅草文化観光センター', zh: '浅草文化观光中心', en: 'Asakusa Culture Tourist Information Center', lat: 35.71065, lon: 139.79655, h: 38.9 },
    { id: 'asahi', ja: 'アサヒビール本社ビル', zh: '朝日啤酒总部大楼', en: 'Asahi Beer Tower', lat: 35.71011, lon: 139.80069, h: 100, pin: true },
    { id: 'asahihall', ja: 'アサヒスーパードライホール', zh: '朝日啤酒Super Dry Hall', en: 'Asahi Super Dry Hall', lat: 35.70983, lon: 139.80032 },
    { id: 'asakusaview', ja: '浅草ビューホテル', zh: '浅草豪景酒店', en: 'Asakusa View Hotel', lat: 35.71543, lon: 139.79204 },
    { id: 'azumabashi', ja: '吾妻橋', zh: '吾妻桥', en: 'Azumabashi Bridge', lat: 35.71011, lon: 139.79893, place: true, pin: true },
    { id: 'komagatabashi', ja: '駒形橋', zh: '驹形桥', en: 'Komagata Bridge', lat: 35.70824, lon: 139.79744, place: true },
    { id: 'kototoibashi', ja: '言問橋', zh: '言问桥', en: 'Kototoi Bridge', lat: 35.71407, lon: 139.80364, place: true },
    { id: 'umayabashi', ja: '厩橋', zh: '厩桥', en: 'Umayabashi Bridge', lat: 35.70438, lon: 139.79517, place: true },
    { id: 'sakurabashi', ja: '桜橋', zh: '樱桥', en: 'Sakura Bridge', lat: 35.71730, lon: 139.80682, place: true },
    { id: 'sumidapark', ja: '隅田公園', zh: '隅田公园', en: 'Sumida Park', lat: 35.71513, lon: 139.80426, place: true },
    { id: 'sumidagawa', ja: '隅田川', zh: '隅田川', en: 'Sumida River', lat: 35.71200, lon: 139.80050, place: true, pin: true },
    { id: 'kappabashi', ja: 'かっぱ橋道具街', zh: '合羽桥道具街', en: 'Kappabashi Kitchen Town', lat: 35.71448, lon: 139.78885, place: true },
    { id: 'hanayashiki', ja: '浅草花やしき', zh: '浅草花屋敷', en: 'Hanayashiki', lat: 35.71550, lon: 139.79470, place: true },
    { id: 'asakusastation', ja: '浅草駅', zh: '浅草站', en: 'Asakusa Station', lat: 35.71110, lon: 139.79760, place: true },
    { id: 'oshiagestation', ja: '押上駅', zh: '押上站', en: 'Oshiage Station', lat: 35.71040, lon: 139.81320, place: true },
    { id: 'asakusa', ja: '浅草', zh: '浅草', en: 'Asakusa', lat: 35.71250, lon: 139.79500, place: true },
  ],
  // The land between the districts (tools/world.mjs gaps), built only as 1 km tiles. A REGION run takes every
  // entry of every list here that stands in its box (they are all by latitude and longitude), so these appear
  // in whichever tiles hold them. Points from the OSM ways and nodes of the places (2026-11-28).
  between: [
    // Ueno
    { id: 'uenostation', ja: '上野駅', zh: '上野站', en: 'Ueno Station', lat: 35.71380, lon: 139.77740, place: true, pin: true },
    { id: 'uenopark', ja: '上野恩賜公園', zh: '上野恩赐公园', en: 'Ueno Park', lat: 35.71550, lon: 139.77300, place: true, pin: true },
    { id: 'shinobazu', ja: '不忍池', zh: '不忍池', en: 'Shinobazu Pond', lat: 35.71200, lon: 139.77050, place: true },
    { id: 'tnm', ja: '東京国立博物館', zh: '东京国立博物馆', en: 'Tokyo National Museum', lat: 35.71880, lon: 139.77650, place: true },
    { id: 'ameyoko', ja: 'アメ横', zh: '阿美横丁', en: 'Ameyoko', lat: 35.70950, lon: 139.77470, place: true, pin: true },
    { id: 'okachimachistation', ja: '御徒町駅', zh: '御徒町站', en: 'Okachimachi Station', lat: 35.70750, lon: 139.77480, place: true },
    // Akihabara and Kanda
    { id: 'akihabara', ja: '秋葉原電気街', zh: '秋叶原电器街', en: 'Akihabara Electric Town', lat: 35.69950, lon: 139.77140, place: true, pin: true },
    { id: 'akihabarastation', ja: '秋葉原駅', zh: '秋叶原站', en: 'Akihabara Station', lat: 35.69840, lon: 139.77310, place: true },
    { id: 'manseibashi', ja: '万世橋', zh: '万世桥', en: 'Manseibashi Bridge', lat: 35.69750, lon: 139.77050, place: true },
    { id: 'kandagawa', ja: '神田川', zh: '神田川', en: 'Kanda River', lat: 35.69850, lon: 139.76800, place: true },
    { id: 'kandamyojin', ja: '神田明神', zh: '神田明神', en: 'Kanda Myojin', lat: 35.70200, lon: 139.76790, place: true },
    { id: 'yushimaseido', ja: '湯島聖堂', zh: '汤岛圣堂', en: 'Yushima Seido', lat: 35.70050, lon: 139.76600, place: true },
    { id: 'nikolaido', ja: 'ニコライ堂', zh: '尼古拉堂', en: 'Holy Resurrection Cathedral (Nikolai-do)', lat: 35.69750, lon: 139.76550, place: true },
    { id: 'ochanomizustation', ja: '御茶ノ水駅', zh: '御茶水站', en: 'Ochanomizu Station', lat: 35.69950, lon: 139.76500, place: true },
    { id: 'kandastation', ja: '神田駅', zh: '神田站', en: 'Kanda Station', lat: 35.69180, lon: 139.77090, place: true },
    { id: 'kanda', ja: '神田', zh: '神田', en: 'Kanda', lat: 35.69400, lon: 139.76950, place: true, pin: true },
    // Aoyama and Gaien
    { id: 'jingugaien', ja: '明治神宮外苑', zh: '明治神宫外苑', en: 'Meiji Jingu Gaien', lat: 35.67650, lon: 139.71800, place: true, pin: true },
    { id: 'gaienicho', ja: '外苑いちょう並木', zh: '外苑银杏大道', en: 'Gaien Ginkgo Avenue', lat: 35.67480, lon: 139.71850, place: true, pin: true },
    { id: 'nationalstadium', ja: '国立競技場', zh: '国立竞技场', en: 'Japan National Stadium', lat: 35.67780, lon: 139.71450, place: true, pin: true },
    { id: 'kaigakan', ja: '聖徳記念絵画館', zh: '圣德纪念绘画馆', en: 'Meiji Memorial Picture Gallery', lat: 35.67950, lon: 139.71830, place: true },
    { id: 'jingustadium', ja: '明治神宮野球場', zh: '明治神宫球场', en: 'Meiji Jingu Stadium', lat: 35.67450, lon: 139.71700, place: true },
    { id: 'aoyamadori', ja: '青山通り', zh: '青山大道', en: 'Aoyama-dori', lat: 35.67000, lon: 139.72000, place: true, pin: true },
    { id: 'minamiaoyama', ja: '南青山', zh: '南青山', en: 'Minami-Aoyama', lat: 35.66450, lon: 139.71750, place: true },
    { id: 'aoyamabochi', ja: '青山霊園', zh: '青山灵园', en: 'Aoyama Cemetery', lat: 35.66650, lon: 139.72250, place: true },
    { id: 'omotesandostation', ja: '表参道駅', zh: '表参道站', en: 'Omotesando Station', lat: 35.66530, lon: 139.71230, place: true },
    { id: 'gaienmaestation', ja: '外苑前駅', zh: '外苑前站', en: 'Gaiemmae Station', lat: 35.67050, lon: 139.71770, place: true },
    { id: 'aoyamaitchome', ja: '青山一丁目駅', zh: '青山一丁目站', en: 'Aoyama-itchome Station', lat: 35.67280, lon: 139.72400, place: true },
  ],
};

// Chinese names for other places OSM names only in Japanese (matched against the OSM name). OSM's own
// name:zh in Tokyo is nearly always in traditional characters, so the build does not use it.
export const ZH_NAMES = [
  [/^代々木公園$/, '代代木公园'], [/^新宿御苑$/, '新宿御苑'], [/^日比谷公園$/, '日比谷公园'], [/^皇居外苑$/, '皇居外苑'],
  [/^皇居東御苑$/, '皇居东御苑'], [/^芝公園$/, '芝公园'], [/^隅田公園$/, '隅田公园'], [/^明治神宮$/, '明治神宫'],
  [/^有栖川宮記念公園$/, '有栖川宫纪念公园'], [/^檜町公園$/, '桧町公园'], [/^新宿中央公園$/, '新宿中央公园'],
  [/^東京都庁/, '东京都厅'], [/^浅草寺$/, '浅草寺'], [/^増上寺$/, '增上寺'], [/^東京スカイツリー$/, '东京晴空塔'],
  [/^東京ソラマチ$/, '东京晴空街道'], [/^和田倉噴水公園$/, '和田仓喷泉公园'], [/^宮下公園$/, '宫下公园'],
];
