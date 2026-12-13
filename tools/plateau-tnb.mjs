// PLATEAU 打包格式 TNB1（每栋楼：实测高度 + 屋顶轮廓），每个市区町村一个文件，放在 data/raw/plateau-bin/<区码>.bin。
// 由 tools/convert-citygml.mjs 写出，由 tools/plateau.mjs 读。格式和投影都只在这一个文件里定义。
//
// 来历：格式和投影原本在已经删掉的 ~/tokyo-nights 项目里（tools/tnb.mjs、tools/geo.mjs，MIT，同一作者），
// 2026-12 搬进本仓库。文件里的世界坐标沿用那边的：1 单位 = 10 米，原点 = 涩谷站，x 东 / z 南。
// 读的时候直接还原成经纬度，所以本仓库别的地方都不需要知道这个坐标系。
//
// 布局（小端）：'TNB1' | u32 版本=1 | u32 楼数 N | u32 点数 P | f32 高度[N]（单位）| u32 起点[N+1] | f32 x,z[P*2]

const ORIGIN = { lat: 35.658, lon: 139.7016 }
const M_PER_UNIT = 10
const M_PER_DEG_LAT = 110540
const M_PER_DEG_LON = 111320 * Math.cos(ORIGIN.lat * Math.PI / 180)

/** lat/lon → TNB1 世界坐标 [x, z]（单位） */
export function project(lat, lon) {
  return [(lon - ORIGIN.lon) * M_PER_DEG_LON / M_PER_UNIT, -(lat - ORIGIN.lat) * M_PER_DEG_LAT / M_PER_UNIT]
}

/** [{ h(单位), pts: [[x, z], ...] }] → Buffer */
export function encodeTNB1(buildings) {
  const count = buildings.length
  let ptCount = 0
  for (const b of buildings) ptCount += b.pts.length
  const oOff = 16 + count * 4
  const pOff = oOff + (count + 1) * 4
  const buf = Buffer.alloc(pOff + ptCount * 8)
  buf.write('TNB1', 0, 'ascii')
  buf.writeUInt32LE(1, 4)
  buf.writeUInt32LE(count, 8)
  buf.writeUInt32LE(ptCount, 12)
  const heights = new Float32Array(buf.buffer, buf.byteOffset + 16, count)
  const starts = new Uint32Array(buf.buffer, buf.byteOffset + oOff, count + 1)
  const coords = new Float32Array(buf.buffer, buf.byteOffset + pOff, ptCount * 2)
  let k = 0
  for (let i = 0; i < count; i++) {
    const b = buildings[i]
    heights[i] = b.h
    starts[i] = k / 2
    for (const [x, z] of b.pts) { coords[k++] = x; coords[k++] = z }
  }
  starts[count] = ptCount
  return buf
}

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
