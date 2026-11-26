import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { defineConfig } from 'vite';
import { distPlugin } from './tools/dist-plugin.mjs';

// Recording (src/recorder.js) sends the game's frames here one at a time as raw pixels. They go straight
// into ffmpeg, which shrinks them to the video's size (the frames are drawn larger, for clean edges) and
// writes renders/capture/<name>.mp4. Only the dev server has this; it listens on this machine alone.
//
//   POST /__capture/start?name=&w=&h=&ow=&oh=&fps=   begin: frames are w x h RGBA, the video ow x oh
//   POST /__capture/frame                            one frame, exactly w * h * 4 bytes, bottom row first
//   POST /__capture/end                              finish the file; answers with its path and size
function capture() {
  let job = null;
  const reply = (res, status, body) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(body));
  };
  const ffmpegPath = ['/usr/local/bin/ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/bin/ffmpeg'].find(existsSync) || 'ffmpeg';
  return {
    name: 'capture',
    configureServer(server) {
      server.middlewares.use('/__capture', (req, res) => {
        const url = new URL(req.url, 'http://localhost');
        if (req.method !== 'POST') return reply(res, 405, { error: 'POST only' });

        if (url.pathname === '/start') {
          const name = url.searchParams.get('name') || '';
          const size = (key, most) => {
            const v = Number(url.searchParams.get(key));
            return Number.isInteger(v) && v >= 2 && v <= most && v % 2 === 0 ? v : null;
          };
          const w = size('w', 8192), h = size('h', 8192), ow = size('ow', 8192), oh = size('oh', 8192);
          const fps = Number(url.searchParams.get('fps'));
          if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(name) || !w || !h || !ow || !oh || !(fps > 0 && fps <= 240)) {
            return reply(res, 400, { error: 'bad name, size or frame rate' });
          }
          if (job) job.ffmpeg.kill(); // an abandoned recording
          const dir = join(server.config.root, 'renders', 'capture');
          mkdirSync(dir, { recursive: true });
          const file = join(dir, `${name}.mp4`);
          const ffmpeg = spawn(ffmpegPath, [
            '-y', '-loglevel', 'error',
            '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${w}x${h}`, '-r', String(fps), '-i', '-',
            // WebGL's first row is the bottom one; HD players expect BT.709, so convert to it and say so
            '-vf', `vflip,scale=${ow}:${oh}:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p`,
            '-c:v', 'libx264', '-crf', '14', '-preset', 'slow',
            '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
            '-movflags', '+faststart', file,
          ], { stdio: ['pipe', 'ignore', 'pipe'] });
          const mine = { ffmpeg, file, frames: 0, bytes: w * h * 4, log: '' };
          mine.closed = new Promise((done) => ffmpeg.on('close', done));
          ffmpeg.stderr.on('data', (text) => (mine.log += text));
          ffmpeg.on('error', (err) => (mine.log += err.message));
          ffmpeg.stdin.on('error', (err) => (mine.log += err.message));
          job = mine;
          return reply(res, 200, { file: relative(server.config.root, file) });
        }

        if (!job) return reply(res, 409, { error: 'no recording in progress' });
        const mine = job;

        if (url.pathname === '/frame') {
          let got = 0;
          req.on('data', (chunk) => {
            got += chunk.length;
            // ffmpeg sets the pace: stop reading the request while its pipe is full
            if (!mine.ffmpeg.stdin.write(chunk)) {
              req.pause();
              mine.ffmpeg.stdin.once('drain', () => req.resume());
            }
          });
          req.on('end', () => {
            if (got !== mine.bytes) return reply(res, 400, { error: `a frame is ${mine.bytes} bytes, got ${got}` });
            if (mine.ffmpeg.exitCode !== null) return reply(res, 500, { error: `ffmpeg stopped: ${mine.log.slice(-400)}` });
            mine.frames++;
            reply(res, 200, { frames: mine.frames });
          });
          return;
        }

        if (url.pathname === '/end') {
          job = null;
          mine.ffmpeg.stdin.end();
          mine.closed.then((code) => {
            const made = code === 0 && existsSync(mine.file);
            reply(res, made ? 200 : 500, {
              file: relative(server.config.root, mine.file),
              frames: mine.frames,
              bytes: made ? statSync(mine.file).size : 0,
              ...(made ? {} : { error: `ffmpeg failed: ${mine.log.slice(-600)}` }),
            });
          });
          return;
        }
        reply(res, 404, { error: 'unknown' });
      });
    },
  };
}

export default defineConfig({ plugins: [capture(), distPlugin()] });
