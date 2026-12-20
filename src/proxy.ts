import http from 'node:http';
import net from 'node:net';
import { Request, Response } from 'express';

const INJECT_SCRIPT = `
<script>
(function() {
  var overlay = null;
  function hideOverlay() {
    if (overlay) overlay.style.display = 'none';
    var item = document.getElementById('ha-nav-tab-item');
    if (item) item.classList.remove('active');
  }
  function showOverlay() {
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'ha-tab-overlay';
      overlay.style.cssText = 'position:fixed;top:56px;left:0;right:0;bottom:0;z-index:1030;background:#0b0f17;';
      var iframe = document.createElement('iframe');
      iframe.src = '/ha-ui';
      iframe.style.cssText = 'width:100%;height:100%;border:0;display:block;';
      overlay.appendChild(iframe);
      document.body.appendChild(overlay);
    }
    overlay.style.display = 'block';
    var item = document.getElementById('ha-nav-tab-item');
    if (item) item.classList.add('active');
  }
  function ensureTab() {
    var nav = document.querySelector('nav .navbar-nav, header .navbar-nav, .navbar-nav, nav ul.nav, header nav ul');
    if (!nav || document.getElementById('ha-nav-tab-item')) return;
    nav.querySelectorAll('a, button').forEach(function(el) {
      el.addEventListener('click', hideOverlay);
    });
    var li = document.createElement('li');
    li.id = 'ha-nav-tab-item';
    li.className = 'nav-item';
    var a = document.createElement('a');
    a.className = 'nav-link';
    a.href = '#home-assistant';
    a.textContent = 'Home Assistant';
    a.style.cursor = 'pointer';
    a.onclick = function(e) {
      e.preventDefault();
      showOverlay();
    };
    li.appendChild(a);
    nav.appendChild(li);
  }
  var obs = new MutationObserver(ensureTab);
  obs.observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('hashchange', function() {
    if (location.hash !== '#home-assistant') hideOverlay();
  });
  ensureTab();
})();
</script>
</body>`;

export function createHomebridgeProxyMiddleware(targetHost = '127.0.0.1', targetPort = 8580) {
  return (req: Request, res: Response): void => {
    const headers: Record<string, any> = { ...req.headers };
    // Request uncompressed HTML so we can inject the Home Assistant tab cleanly
    delete headers['accept-encoding'];
    headers.host = `${targetHost}:${targetPort}`;

    const proxyReq = http.request(
      {
        hostname: targetHost,
        port: targetPort,
        path: req.originalUrl,
        method: req.method,
        headers,
      },
      (proxyRes) => {
        const contentType = String(proxyRes.headers['content-type'] || '');
        const isHtml = contentType.includes('text/html');

        if (!isHtml) {
          res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
          proxyRes.pipe(res);
          return;
        }

        const chunks: Buffer[] = [];
        proxyRes.on('data', (chunk: Buffer) => chunks.push(chunk));
        proxyRes.on('end', () => {
          let html = Buffer.concat(chunks).toString('utf8');
          if (html.includes('</body>')) {
            html = html.replace('</body>', INJECT_SCRIPT);
          }
          const outHeaders: Record<string, any> = { ...proxyRes.headers };
          delete outHeaders['content-length'];
          outHeaders['content-length'] = Buffer.byteLength(html, 'utf8');
          res.writeHead(proxyRes.statusCode || 200, outHeaders);
          res.end(html);
        });
      }
    );

    proxyReq.on('error', (err) => {
      if (!res.headersSent) {
        res.status(502).send(`Homebridge UI is starting up (${err.message}). Refresh in a few seconds.`);
      }
    });

    if (req.readable) {
      req.pipe(proxyReq);
    } else {
      proxyReq.end();
    }
  };
}

export function attachUpgradeProxy(server: http.Server, targetHost = '127.0.0.1', targetPort = 8580): void {
  server.on('upgrade', (req, socket, head) => {
    const upstream = net.connect(targetPort, targetHost, () => {
      const reqLines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const key = req.rawHeaders[i];
        const val = key.toLowerCase() === 'host' ? `${targetHost}:${targetPort}` : req.rawHeaders[i + 1];
        reqLines.push(`${key}: ${val}`);
      }
      upstream.write(`${reqLines.join('\r\n')}\r\n\r\n`);
      if (head && head.length) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });

    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  });
}
