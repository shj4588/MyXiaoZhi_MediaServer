'use strict';
/**
 * hlsproxy.js —— Web 试播的 HLS/m3u8 同源代理（v1.7.73）
 *
 * 为什么必须要这一层：
 *   ① Web 页面是 http://<NAS>:8100/，电台清单里的 m3u8 是公网 https://...，
 *      hls.js 要用 XHR/fetch 拉清单和分片，上游 CDN 基本不给 CORS 头 ⇒ 跨域失败；
 *   ② Chrome / Edge / Firefox 的 <audio> 不支持原生 HLS（只有 Safari 支持），
 *      必须靠 hls.js + MediaSource，而 hls.js 只认同源或带 CORS 的资源。
 *
 * 做法（与设备端 /r/m3u8 同思路，但服务端不需要 ADTS→TS）：
 *   GET /hls?u=<encodeURIComponent(原始地址)>
 *     · 清单（.m3u8 / application/vnd.apple.mpegurl）：现拉并把所有 URI
 *       （分片行、master 子清单行、#EXT-X-MAP/#EXT-X-KEY/#EXT-X-MEDIA 的 URI="…"）
 *       补全后改写成 /hls?u=…，让 hls.js 递归经同源拿到全部子清单与分片；
 *     · 分片（.ts / .aac / .m4s 等）：原样流式透传，保留上游 Content-Type，
 *       由 hls.js 自己的 TSDemuxer / AACDemuxer 解裸 ADTS 或标准 TS。
 *
 * 安全：只代理 http(s)；清单限 2MB / 分片不落内存；上游超时 12s。
 */
const { Readable } = require('stream');

const MAX_MANIFEST = 2 * 1024 * 1024;
const UP_TIMEOUT = 12000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

/** 把清单里的相对 / 协议相对 URI 补全为绝对地址，再包成同源代理地址。 */
function proxyUri(ref, base) {
  try {
    const abs = new URL(String(ref).trim(), base).toString();
    return '/hls?u=' + encodeURIComponent(abs);
  } catch (e) {
    return String(ref);
  }
}

/** 改写整份 m3u8 文本（属性里的 URI="…" + 所有非注释行）。 */
function rewriteManifest(text, base) {
  const lines = String(text).split(/\r?\n/);
  const out = [];
  for (let line of lines) {
    const s = line.trim();
    if (!s) {
      out.push('');
      continue;
    }
    if (s.charAt(0) === '#') {
      // #EXT-X-MAP:URI="...", #EXT-X-KEY:URI="...", #EXT-X-MEDIA:URI="...",
      // #EXT-X-I-FRAME-STREAM-INF:URI="..." 等属性里的 URI 都要改走同源
      line = line.replace(/URI="([^"]+)"/g, function (m, ref) {
        return 'URI="' + proxyUri(ref, base) + '"';
      });
      out.push(line);
      continue;
    }
    out.push(proxyUri(s, base));
  }
  return out.join('\n') + '\n';
}

function isManifestUrl(url) {
  return /\.m3u8(?:[?#]|$)/i.test(url);
}

function fail(res, code, text) {
  try {
    res.writeHead(code, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    });
    res.end(text);
  } catch (e) { /* ignore */ }
}

async function serve(req, res, target) {
  const u = String(target || '').trim();
  let parsed;
  try {
    parsed = new URL(u);
  } catch (e) {
    return fail(res, 400, '缺少或非法的 m3u8 地址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return fail(res, 400, '只支持 http/https 直播地址');
  }

  let up;
  try {
    up = await fetch(parsed.toString(), {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(UP_TIMEOUT),
      headers: {
        'User-Agent': UA,
        'Accept': '*/*',
      },
    });
  } catch (e) {
    return fail(res, 502, '上游连接失败：' + (e && e.message || e));
  }
  if (!up.ok || !up.body) {
    try { await up.body && up.body.cancel(); } catch (e) { /* ignore */ }
    return fail(res, 502, '上游返回 HTTP ' + up.status);
  }

  const ct = String(up.headers.get('content-type') || '');
  const manifest = /mpegurl/i.test(ct) || isManifestUrl(parsed.toString());

  if (manifest) {
    try {
      // 清单通常只有几 KB；按字符读取并限制大小，防止异常上游把内存吃满
      let text = '';
      const reader = up.body.getReader();
      const dec = new TextDecoder('utf-8');
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        text += dec.decode(value, { stream: true });
        if (text.length > MAX_MANIFEST) {
          try { await reader.cancel(); } catch (e) { /* ignore */ }
          return fail(res, 502, 'm3u8 清单过大（>2MB）');
        }
      }
      text += dec.decode();
      if (!/^\s*#EXTM3U/i.test(text)) {
        return fail(res, 502, '上游返回的不是 m3u8 清单');
      }
      const body = Buffer.from(rewriteManifest(text, up.url || parsed.toString()), 'utf8');
      res.writeHead(200, {
        'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'Content-Length': body.length,
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
      });
      return res.end(body);
    } catch (e) {
      return fail(res, 502, '清单读取失败：' + (e && e.message || e));
    }
  }

  // 分片：原样流式透传，不进内存；hls.js 自行判 TS / 裸 ADTS AAC。
  // 有些 CDN 给分片回 application/octet-stream，按扩展名补一个准确 MIME，
  // 让 hls.js 的 TSDemuxer / AACDemuxer 一次选对（尤其蜻蜓 FM 的裸 .aac）。
  let segCt = ct || '';
  if (!segCt || /octet-stream|binary/i.test(segCt)) {
    if (/\.aac(?:[?#]|$)/i.test(parsed.pathname)) segCt = 'audio/aac';
    else if (/\.(?:ts|m2ts)(?:[?#]|$)/i.test(parsed.pathname)) segCt = 'video/mp2t';
    else if (/\.(?:m4s|mp4)(?:[?#]|$)/i.test(parsed.pathname)) segCt = 'video/mp4';
  }
  const hdr = {
    'Content-Type': segCt || 'application/octet-stream',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  };
  const cl = up.headers.get('content-length');
  if (cl) hdr['Content-Length'] = cl;
  res.writeHead(200, hdr);
  Readable.fromWeb(up.body).on('error', function () {
    try { res.end(); } catch (e) { /* ignore */ }
  }).pipe(res);
}

module.exports = { serve, rewriteManifest, proxyUri, isManifestUrl };
