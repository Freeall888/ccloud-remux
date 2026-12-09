/**
 * CCloud Remux Server
 * تبدیل زنده MKV به MP4 برای پخش در تلویزیون سامسونگ
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execSync } = require('child_process');

const PORT = process.env.PORT || 8080;
const CACHE_DIR = path.join(__dirname, '.cache');
try { fs.mkdirSync(CACHE_DIR, { recursive: true }); } catch (e) {}

// ============================================================
// پیدا کردن ffmpeg
// ============================================================
function ffmpegPath() {
    const paths = ['ffmpeg', '/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/opt/ffmpeg/bin/ffmpeg'];
    for (const p of paths) {
        try {
            execSync(`which ${p}`, { stdio: 'ignore' });
            return p;
        } catch (e) {}
    }
    return null;
}

// ============================================================
// تشخیص کدک
// ============================================================
function probe(url, cb) {
    const ff = ffmpegPath();
    if (!ff) return cb(null);
    const args = ['-hide_banner', '-loglevel', 'info', '-i', url];
    const p = spawn(ff, args, { windowsHide: true });
    let err = '';
    p.stderr.on('data', d => { if (err.length < 20000) err += d.toString(); });
    p.on('close', () => {
        const v = /Stream #\d+:\d+.*?: Video: ([a-zA-Z0-9_]+)/.exec(err);
        const a = /Stream #\d+:\d+.*?: Audio: ([a-zA-Z0-9_]+)/.exec(err);
        cb({ video: v ? v[1] : '', audio: a ? a[1] : '' });
    });
    p.on('error', () => cb(null));
}

// ============================================================
// ساخت دستور ffmpeg
// ============================================================
const COPY_VIDEO = new Set(['h264', 'hevc', 'av1', 'vp9']);
const COPY_AUDIO = new Set(['aac', 'ac3', 'eac3', 'mp3', 'opus']);

function buildArgs(url, info) {
    const common = ['-hide_banner', '-loglevel', 'error'];
    const read = /^https?:/i.test(url)
        ? ['-user_agent', 'Filmju', '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5']
        : [];

    const canCopy = info && COPY_VIDEO.has(info.video) && COPY_AUDIO.has(info.audio);
    let codec;
    if (canCopy) {
        codec = ['-c', 'copy'];
        if (info.video === 'hevc') codec = ['-c:v', 'copy', '-tag:v', 'hvc1', '-c:a', 'copy'];
    } else {
        codec = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
                 '-profile:v', 'high', '-level', '4.1', '-c:a', 'aac', '-b:a', '160k', '-ac', '2'];
    }

    return [...common, ...read, '-i', url, ...codec,
            '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
            '-frag_duration', '2000000', '-f', 'mp4', 'pipe:1'];
}

// ============================================================
// سرور
// ============================================================
const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', '*');

    if (req.method === 'OPTIONS') { res.writeHead(200); return res.end(); }

    // تست سلامت
    if (url.pathname === '/' || url.pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({
            ok: true, name: 'CCloud Remux', ffmpeg: ffmpegPath(), version: '1.0.0'
        }));
    }

    // وضعیت
    if (url.pathname === '/status') {
        let version = '';
        const ff = ffmpegPath();
        if (ff) {
            try { version = execSync(`${ff} -version 2>&1 | head -1`).toString().trim(); } catch (e) {}
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ ffmpeg: ff, version: version }));
    }

    // تبدیل زنده
    if (url.pathname === '/stream') {
        const media = url.searchParams.get('url') || '';
        if (!/^https?:\/\//i.test(media)) {
            res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ error: 'invalid url' }));
        }
        const ff = ffmpegPath();
        if (!ff) {
            res.writeHead(501, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ error: 'ffmpeg not installed' }));
        }

        console.log(`[STREAM] ${media.slice(0, 100)}`);

        probe(media, (info) => {
            if (!info) {
                res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ error: 'cannot probe' }));
            }

            const args = buildArgs(media, info);
            const p = spawn(ff, args, { windowsHide: true });

            res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' });
            let err = '';
            p.stderr.on('data', d => { if (err.length < 4000) err += d.toString(); });
            p.stdout.pipe(res);
            res.on('close', () => { try { p.kill(); } catch (e) {} });
            p.on('close', (code) => {
                if (code !== 0 && !res.writableEnded) {
                    console.error(`[ERROR] ${err}`);
                    res.end();
                }
            });
        });
        return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'not found' }));
});

server.listen(PORT, () => {
    console.log(`✅ CCloud Remux ready on port ${PORT}`);
    console.log(`   FFmpeg: ${ffmpegPath() || 'NOT FOUND ❌'}`);
});