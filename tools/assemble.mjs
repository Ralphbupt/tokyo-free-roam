// Joins recorded and rendered shots into the finished film.
//
//   node tools/assemble.mjs <cut.json> [--out renders/trailer.mp4] [--crf 14] [--width W --height H --fps N]
//   (--width, --height, --fps: the film's size and rate in place of the cut's "size" and "fps")
//
// cut.json:
//   { "fps": 60, "size": [2560, 1440],
//     "fadeIn": seconds from black at the start, "fadeOut": seconds to black at the end,
//     "clips": [ { "file": "renders/capture/x.mp4",
//                  "start": seconds into the file (default 0), "end": seconds (default: its end),
//                  "dissolve": seconds of cross-dissolve from the clip before (default 0: a plain cut),
//                  "speed": plays the clip this many times faster (default 1; 2 = every other frame), so it
//                           lasts (end - start) / speed seconds in the film }, ... ],
//     "title": { "text": "...", "sub": "...", "last": seconds before the end at which it appears,
//                "tail": seconds of black added after the last clip for the title to stand on (the picture
//                        fades out first; "last" is then not used),
//                "lead": with "tail": the words start coming up this many seconds before the picture is
//                        black (default: 0.2 s after it), so the end card has no empty black before them,
//                "fade": with "tail": seconds the picture fades to black over (default 1),
//                "at": with "tail": the film time at which the words start to come up (overrides "lead"),
//                "font": path to a font file (optional),
//                "lines": [[words, size as a share of the frame's height, top as a share of it], ...] (optional:
//                         the lines to set, centred, in place of "text" and "sub") },
//     "audio": { "file": the soundtrack (laid from the film's first frame), "gain": dB (default 0),
//                "from": seconds into the soundtrack that the film's first frame gets (default 0),
//                "fadeIn", "fadeOut": seconds (default 0.05 and 2), "bitrate": AAC rate (default "256k") } }
//                (cut to it: the picture's length is the soundtrack's; without "audio" the film is silent)
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs, promisify } from 'node:util';

const run = promisify(execFile);
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: 'string', default: 'renders/trailer.mp4' }, crf: { type: 'string', default: '14' }, width: { type: 'string' }, height: { type: 'string' }, fps: { type: 'string' } },
});
if (positionals.length !== 1) {
  console.error('Usage: node tools/assemble.mjs <cut.json> [--out renders/trailer.mp4] [--crf 14]');
  process.exit(1);
}
const cut = JSON.parse(await readFile(positionals[0], 'utf8'));
const fps = Number(values.fps) || cut.fps || 60;
const width = Number(values.width) || cut.size?.[0] || 2560, height = Number(values.height) || cut.size?.[1] || 1440;

// how long each clip plays
const clips = [];
for (const clip of cut.clips) {
  if (!existsSync(clip.file)) throw new Error(`missing: ${clip.file}`);
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', clip.file]);
  const start = clip.start || 0, end = Math.min(clip.end ?? Infinity, Number(stdout));
  if (!(end > start)) throw new Error(`${clip.file}: nothing between ${start} s and ${end} s`);
  const speed = clip.speed > 0 ? clip.speed : 1;
  clips.push({ ...clip, start, source: end - start, speed, length: (end - start) / speed, dissolve: clips.length ? clip.dissolve || 0 : 0 });
}

// Every clip is brought to the same size and rate; plain cuts are joined into runs, and runs are
// cross-dissolved into each other.
const graph = [], inputs = [];
clips.forEach((clip, i) => {
  inputs.push('-i', clip.file);
  graph.push(
    `[${i}:v]trim=start=${clip.start}:duration=${clip.source},setpts=(PTS-STARTPTS)/${clip.speed},fps=${fps},` +
      `scale=${width}:${height}:flags=lanczos,setsar=1,format=yuv420p,settb=AVTB[c${i}]`,
  );
});
const runs = [];
clips.forEach((clip, i) => {
  if (!runs.length || clip.dissolve > 0) runs.push({ parts: [], length: 0, dissolve: clip.dissolve });
  const last = runs[runs.length - 1];
  last.parts.push(`[c${i}]`);
  last.length += clip.length;
});
runs.forEach((r, i) => {
  if (r.parts.length === 1) r.label = r.parts[0];
  else {
    r.label = `[r${i}]`;
    graph.push(`${r.parts.join('')}concat=n=${r.parts.length}:v=1:a=0,settb=AVTB${r.label}`);
  }
});
let film = runs[0].label, total = runs[0].length;
runs.slice(1).forEach((r, i) => {
  const d = Math.min(r.dissolve, r.length, total);
  // (the offset snapped to the frame grid, a quarter frame early: written to 4 places, 16.36667 s came out as
  // 16.3667, after frame 491, and the dissolve began a frame late)
  const offset = (Math.round((total - d) * fps) - 0.25) / fps;
  graph.push(`${film}${r.label}xfade=transition=fade:duration=${d}:offset=${offset.toFixed(6)}[x${i}]`);
  film = `[x${i}]`;
  total += r.length - d;
});

const temp = await mkdtemp(join(tmpdir(), 'tokyo-cut-'));
try {
  const finish = [];
  let titleCard = null;
  if (cut.fadeIn > 0) finish.push(`fade=t=in:st=0:d=${cut.fadeIn}`);
  if (cut.title?.text || cut.title?.lines?.length) {
    const font = cut.title.font || ['/System/Library/Fonts/Hiragino Sans GB.ttc', '/System/Library/Fonts/STHeiti Medium.ttc', '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'].find(existsSync);
    if (!font) throw new Error('no font found for the title; give one as title.font');
    let from = Math.max(0, total - (cut.title.last || 4));
    if (cut.title.tail > 0) {
      const fd = cut.title.fade > 0 ? cut.title.fade : 1;
      finish.push(`fade=t=out:st=${(total - fd).toFixed(4)}:d=${fd}`, `tpad=stop_mode=add:stop_duration=${cut.title.tail}:color=black`);
      from = cut.title.at != null ? cut.title.at : cut.title.lead > 0 ? total - cut.title.lead : total + 0.2;
      total += cut.title.tail;
    }
    // the words come up over 0.8 s (and leave with the picture, in the fade to black)
    const alpha = `if(lt(t\\,${from})\\,0\\,min(1\\,(t-${from})/0.8))`;
    const lines = cut.title.lines?.length ? cut.title.lines : [[cut.title.text, 0.085, 0.4], ...(cut.title.sub ? [[cut.title.sub, 0.026, 0.52]] : [])];
    // ffmpeg builds without freetype (Homebrew's, for one) have no drawtext: then the words are drawn
    // into a picture (python3 + Pillow) that is laid over the film
    const { stdout: filters } = await run('ffmpeg', ['-hide_banner', '-filters']);
    if (/\bdrawtext\b/.test(filters)) {
      for (const [k, [words, size, at]] of lines.entries()) {
        const file = join(temp, `title${k}.txt`);
        await writeFile(file, words);
        finish.push(
          `drawtext=fontfile='${font}':textfile='${file}':fontsize=${Math.round(height * size)}:fontcolor=white:` +
            `shadowcolor=black@0.6:shadowx=0:shadowy=${Math.round(height * 0.003)}:x=(w-text_w)/2:y=h*${at}:alpha='${alpha}'`,
        );
      }
    } else {
      titleCard = { file: join(temp, 'title.png'), from };
      // title.glyphs: { character: font file } draws those characters in another font (a run of them at a time,
      // on the line's baseline; the whole line centred), for a sign the main font draws badly (its © is a dot)
      const py = [
        'import json,sys',
        'from PIL import Image,ImageDraw,ImageFont',
        'j=json.loads(sys.argv[1]);G=j["glyphs"]',
        'im=Image.new("RGBA",(j["w"],j["h"]),(0,0,0,0));d=ImageDraw.Draw(im)',
        'for words,size,at in j["lines"]:',
        ' px=round(j["h"]*size);fonts={}',
        ' def font(path):',
        '  if path not in fonts: fonts[path]=ImageFont.truetype(path,px)',
        '  return fonts[path]',
        ' runs=[]',
        ' for ch in words:',
        '  path=G.get(ch,j["font"])',
        '  if runs and runs[-1][0]==path: runs[-1][1]+=ch',
        '  else: runs.append([path,ch])',
        ' main=font(j["font"])',
        ' widths=[font(path).getlength(text) for path,text in runs]',
        ' x=(j["w"]-sum(widths))/2;base=j["h"]*at+main.getmetrics()[0] # (the ascender line at at, as before)',
        ' for (path,text),wd in zip(runs,widths):',
        '  d.text((x,base),text,font=font(path),fill=(255,255,255,255),anchor="ls");x+=wd',
        'im.save(j["out"])',
      ].join('\n') + '\n';
      await run('python3', ['-c', py, JSON.stringify({ w: width, h: height, font, glyphs: cut.title.glyphs || {}, lines, out: titleCard.file })]);
    }
  }
  const fadeOut = cut.fadeOut > 0 ? `fade=t=out:st=${(total - cut.fadeOut).toFixed(4)}:d=${cut.fadeOut}` : null;
  if (titleCard) {
    inputs.push('-loop', '1', '-t', total.toFixed(4), '-i', titleCard.file);
    graph.push(`${film}${finish.length ? finish.join(',') : 'null'}[pre]`);
    graph.push(`[${clips.length}:v]format=rgba,fade=t=in:st=${titleCard.from}:d=0.8:alpha=1[words]`);
    graph.push(`[pre][words]overlay=shortest=1:format=auto${fadeOut ? `,${fadeOut}` : ''},format=yuv420p[out]`);
  } else {
    if (fadeOut) finish.push(fadeOut);
    graph.push(`${film}${finish.length ? finish.join(',') : 'null'}[out]`);
  }

  // the soundtrack: from the first frame, trimmed (or padded with silence) to the picture's length
  const audio = [];
  if (cut.audio?.file) {
    if (!existsSync(cut.audio.file)) throw new Error(`missing: ${cut.audio.file}`);
    const index = inputs.filter((a) => a === '-i').length;
    inputs.push('-i', cut.audio.file);
    const fi = cut.audio.fadeIn ?? 0.05, fo = cut.audio.fadeOut ?? 2;
    const skip = cut.audio.from > 0 ? `atrim=start=${cut.audio.from},asetpts=PTS-STARTPTS,` : '';
    graph.push(`[${index}:a]${skip}aresample=48000,volume=${cut.audio.gain || 0}dB,apad,atrim=0:${total.toFixed(4)},` +
      `afade=t=in:st=0:d=${fi},afade=t=out:st=${Math.max(0, total - fo).toFixed(4)}:d=${fo}[aout]`);
    audio.push('-map', '[aout]', '-c:a', 'aac', '-b:a', cut.audio.bitrate || '256k', '-ar', '48000');
  }
  await mkdir(dirname(values.out), { recursive: true });
  const args = [
    '-y', '-loglevel', 'error', ...inputs, '-filter_complex', graph.join(';'), '-map', '[out]', ...audio,
    '-c:v', 'libx264', '-crf', values.crf, '-preset', 'slow', '-pix_fmt', 'yuv420p', '-r', String(fps),
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-movflags', '+faststart', values.out,
  ];
  console.log(`${clips.length} clips, ${total.toFixed(2)} s at ${width}x${height}, ${fps} fps -> ${values.out}`);
  const code = await new Promise((done) => spawn('ffmpeg', args, { stdio: 'inherit' }).on('close', done));
  if (code !== 0) throw new Error(`ffmpeg failed (exit code ${code})`);
} finally {
  await rm(temp, { recursive: true, force: true });
}
