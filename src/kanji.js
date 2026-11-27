// Japanese kanji -> simplified Chinese, for the characters in Tokyo's station and line names. Chinese writes
// Japanese place names with the same characters in their simplified forms (渋谷 -> 涩谷, 銀座 -> 银座), so:
//   simplify(s)   a Japanese name as a Chinese reader would write it (tools/transit.mjs, where OSM has no
//                 name:zh), and the form both sides of a search are compared in (src/nav.js), so 涩谷, 渋谷
//                 and 澀谷 all find Shibuya.
// Not a full converter: only characters that differ and occur in the names here, plus a few common ones.
const PAIRS =
  '渋涩澀涩駅站驛站東东広广浜滨鉄铁門门園园関关銀银橋桥線线場场楽乐見见亀龟戸户両两竜龙黒黑恵惠錦锦糸丝蔵藏' +
  '島岛宮宫崎崎駄驮葉叶総总蘇苏葛葛飾饰縄绳湾湾臨临海海塚冢沢泽澤泽豊丰経经営营鶯莺巣巢舘馆館馆記记紀纪' +
  '車车転转運运幹干間间開开閣阁陽阳陰阴際际険险隊队階阶隣邻雑杂離离難难雲云電电霊灵靑青静静頭头題题顔颜' +
  '風风飛飞養养餘余馬马駒驹騎骑験验髙高鳥鸟鳩鸠鶴鹤麻麻黄黄齢龄斎斋為为烏乌無无営营爺爷牽牵猪猪獣兽' +
  '神神祖祖禅禅竹竹築筑簡简籠笼粛肃紅红納纳純纯紙纸細细組组経经結结絵绘継继続续緑绿練练縁缘縦纵繁繁織织' +
  '羅罗聖圣聴听職职脳脑腸肠興兴舗铺芸艺荘庄華华萬万蓮莲薬药虎虎蛍萤衆众術术衛卫装装裏里補补複复覧览観观' +
  '訪访設设許许証证評评試试詩诗話话誠诚説说読读課课談谈論论諸诸講讲識识護护議议豐丰負负貨货販贩貫贯貴贵' +
  '買买賀贺資资賞赏質质趙赵跡迹躍跃軌轨軍军軒轩軽轻輪轮輸输轄辖農农辺边込込迎迎進进遊游過过達达遠远適适' +
  '選选遺遗郵邮郷乡鄕乡醫医釈释野野針针鈴铃鉱矿鋼钢錬炼録录鍛锻鎌镰鏡镜鐘钟長长門门閑闲関关闘斗陸陆陳陈' +
  '険险隆隆雄雄頂顶順顺須须預预領领頼赖類类飯饭飲饮館馆駐驻騒骚驚惊髪发魚鱼鮮鲜鯨鲸鳴鸣麗丽黙默齊齐齋斋' +
  '參参臺台鐵铁國国廣广龍龙澤泽濱滨淺浅檢检擊击驛站會会當当號号歲岁傳传樂乐溫温稻稻與与豐丰邊边舊旧' +
  '団团図图塩盐壱壹売卖変变奥奥娯娱学学実实寛宽寝寝対对専专将将尋寻尽尽屆届層层峡峡巌岩帯带帰归庁厅廃废' +
  '弾弹徳德応应恋恋悪恶惠惠擧举拡扩挙举捜搜揺摇撃击数数断断旧旧時时晋晋暁晓曽曾桜樱栄荣権权横横檜桧歓欢' +
  '歩步歴历残残殻壳毎每気气没没沖冲渓溪済济渉涉満满滝泷潜潜瀬濑灯灯焼烧犠牺状状狭狭猟猎獲获琉琉瓶瓶畳叠' +
  '発发県县眞真矢矢砕碎碑碑礼礼称称穏稳窓窗竪竖粋粹緒绪縄绳繍绣缶罐聨联肃肃脇胁臓脏舎舍艶艳茎茎荷荷莊庄' +
  '蔵藏薫熏処处虚虚蝋蜡衝冲覇霸観观訳译詞词譲让谷谷豚豚貝贝賃赁賑赈贈赠赤赤踊踊軟软較较輝辉辰辰農农郡郡' +
  '酔醉醸酿釣钓鈍钝錯错鍋锅鎮镇闇暗陥陷隠隐雇雇霞霞頓顿頻频顕显飼饲駆驱駿骏鬪斗鮫鲨鴨鸭鹸硷麦麦黙默';

export const SIMPLE = {};
for (let i = 0; i + 1 < PAIRS.length; i += 2) if (PAIRS[i] !== PAIRS[i + 1]) SIMPLE[PAIRS[i]] = PAIRS[i + 1];

// katakana words in Tokyo names, as Chinese writes them
const WORDS = [['スカイツリー', '晴空塔'], ['モノレール', '单轨电车'], ['ヒルズ', '之丘'], ['ライン', '线']];

export function simplify(s) {
  if (!s) return s;
  let out = '';
  for (const ch of s) out += SIMPLE[ch] || ch;
  // ケ / ヶ between kanji is not written in Chinese (千駄ケ谷 -> 千驮谷); ノ / の between kanji is 之 (虎ノ門 -> 虎之门)
  out = out.replace(/(?<=[一-鿿])[ケヶ](?=[一-鿿])/g, '').replace(/(?<=[一-鿿])[ノの](?=[一-鿿])/g, '之');
  out = out.replace(/(.)々/g, '$1$1'); // 代々木 -> 代代木
  for (const [ja, zh] of WORDS) out = out.split(ja).join(zh);
  return out;
}
