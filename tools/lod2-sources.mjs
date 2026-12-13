// Where the PLATEAU LOD2 buildings of each district come from: the wards' CityGML (2023 survey, CityGML 2.0
// with the i-UR 3.x extensions, EPSG:6697 = JGD2011 latitude, longitude and TP height). Files are cut by
// 1 km mesh square (3rd-level JIS mesh code); a square on a ward boundary is shipped whole in every ward it
// touches, so a building can turn up in several files (tools/lod2.mjs keeps the first copy by gml:id).
// 出典：国土交通省 Project PLATEAU

// G空間情報センター datasets plateau-<code>-<name>-2023; the URLs are the CityGML resources of those pages
// (the newest version of each, v4 where there is one).
export const WARDS = {
  13113: { name: 'shibuya-ku', url: 'https://assets.cms.plateau.reearth.io/assets/e5/29b4f5-f0bf-433d-8f98-deb594bfbebd/13113_shibuya-ku_pref_2023_citygml_2_op.zip' },
  13104: { name: 'shinjuku-ku', url: 'https://assets.cms.plateau.reearth.io/assets/b5/dd5300-732c-4585-b4c6-d90415832a11/13104_shinjuku-ku_pref_2023_citygml_2_op.zip' },
  13103: { name: 'minato-ku', url: 'https://assets.cms.plateau.reearth.io/assets/36/598fa9-8acd-44cf-85da-2511783b51dc/13103_minato-ku_pref_2023_citygml_2_op.zip' },
  13101: { name: 'chiyoda-ku', url: 'https://assets.cms.plateau.reearth.io/assets/f0/8694c9-c697-4c07-96fc-720b6f61b06b/13101_chiyoda-ku_pref_2023_citygml_2_op.zip' },
  13102: { name: 'chuo-ku', url: 'https://assets.cms.plateau.reearth.io/assets/0c/b282cf-c242-4dd7-af9b-4ec3d4373018/13102_chuo-ku_pref_2023_citygml_2_op.zip' },
  13106: { name: 'taito-ku', url: 'https://assets.cms.plateau.reearth.io/assets/8f/45a852-6bdd-4025-95b5-ac9c1ab0b2f3/13106_taito-ku_pref_2023_citygml_1_op.zip' },
  13107: { name: 'sumida-ku', url: 'https://assets.cms.plateau.reearth.io/assets/1a/5c8654-34d1-4ad0-b437-6b3d3943dd87/13107_sumida-ku_city_2023_citygml_1_op.zip' },
};
for (const [code, w] of Object.entries(WARDS)) if (!w.dir) w.dir = `data/raw/lod2/${code}`;

// The wards each district's box reaches into, in order of preference.
export const AREA_WARDS = {
  shibuya: [13113, 13103, 13104],
  shinjuku: [13104, 13113],
  tower: [13103],
  marunouchi: [13101, 13102],
  asakusa: [13106, 13107],
};

// 3rd-level JIS mesh: 30" of latitude by 45" of longitude (about 1 km square).
export function meshOf(lat, lon) {
  const p = Math.floor(lat * 1.5), u = Math.floor(lon - 100);
  const latR = lat * 1.5 - p, lonR = lon - 100 - u;
  const q = Math.floor(latR * 8), v = Math.floor(lonR * 8);
  const r = Math.floor((latR * 8 - q) * 10), w = Math.floor((lonR * 8 - v) * 10);
  return `${p}${u}${q}${v}${r}${w}`;
}
export function meshBox(code) {
  const p = +code.slice(0, 2), u = +code.slice(2, 4), q = +code[4], v = +code[5], r = +code[6], w = +code[7];
  const south = p / 1.5 + q / 12 + r / 120, west = 100 + u + v / 8 + w / 80;
  return { south, west, north: south + 1 / 120, east: west + 1 / 80 };
}
export function meshesIn(b) {
  const out = new Set();
  for (let lat = b.south; lat < b.north + 1 / 120; lat += 1 / 240)
    for (let lon = b.west; lon < b.east + 1 / 80; lon += 1 / 160) out.add(meshOf(Math.min(lat, b.north), Math.min(lon, b.east)));
  return [...out].sort();
}
