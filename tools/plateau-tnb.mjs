// 读 ~/tokyo-nights 的 PLATEAU 打包格式 TNB1（每栋楼：实测高度 + 屋顶轮廓）。
// 那边的世界坐标：1 单位 = 10 米，原点 = 涩谷站，x 东 / z 南。这里直接还原成经纬度。
// 格式定义在 ~/tokyo-nights/tools/tnb.mjs 和 tools/geo.mjs，那边改了这里要跟着改。

const ORIGIN = { lat: 35.658, lon: 139.7016 }
const M_PER_UNIT = 10
const M_PER_DEG_LAT = 110540
const M_PER_DEG_LON = 111320 * Math.cos(ORIGIN.lat * Math.PI / 180)

/** Buffer → [{ h(米), ring: [[lat, lon], ...] }] */
export function decodeTNB1(buf) {
  if (buf.length < 16 || buf.toString('ascii', 0, 4) !== 'TNB1') throw new Error('不是 TNB1 文件')
  if (buf.readUInt32LE(4) !== 1) throw new Error('TNB1 版本不是 1')
  const count = buf.readUInt32LE(8)
  const ptCount = buf.readUInt32LE(12)
  const oOff = 16 + count * 4
  const pOff = oOff + (count + 1) * 4
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length)
  const heights = new Float32Array(ab, 16, count)
  const starts = new Uint32Array(ab, oOff, count + 1)
  const coords = new Float32Array(ab, pOff, ptCount * 2)
  const out = new Array(count)
  for (let i = 0; i < count; i++) {
    const ring = []
    for (let p = starts[i]; p < starts[i + 1]; p++) {
      const x = coords[p * 2], z = coords[p * 2 + 1]
      ring.push([ORIGIN.lat - z * M_PER_UNIT / M_PER_DEG_LAT, ORIGIN.lon + x * M_PER_UNIT / M_PER_DEG_LON])
    }
    out[i] = { h: heights[i] * M_PER_UNIT, ring }
  }
  return out
}
