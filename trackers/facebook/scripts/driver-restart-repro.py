"""Load pages in a context whose proxy needs credentials; exits 1 if any hangs.

Playwright pauses every request of such a context until its driver continues
it, and a driver without deploy/patch-playwright-driver.py parks a request
Chrome restarts (google.com does), so the page never loads. Run it inside the
worker image; it needs no account, no Facebook page and no license:

    docker run --rm -v "$PWD/scripts/driver-restart-repro.py:/tmp/r.py:ro" \
        --entrypoint python ghcr.io/jinhuw/aimm-recycle:<version> /tmp/r.py [url ...]

The proxy is a minimal Basic-auth one on localhost; the control context goes
direct, with no interception.
"""
import base64
import select
import socket
import socketserver
import sys
import threading
import time
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

USER, PASS = "u", "p"
TOKEN = base64.b64encode(f"{USER}:{PASS}".encode()).decode()


class Proxy(socketserver.ThreadingMixIn, socketserver.TCPServer):
    daemon_threads = True
    allow_reuse_address = True

    def handle_error(self, request, client_address):
        pass  # A browser dropping a tunnel mid-copy is not a finding.


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        head = b""
        while b"\r\n\r\n" not in head:
            chunk = self.connection.recv(4096)
            if not chunk:
                return
            head += chunk
        header, _, rest = head.partition(b"\r\n\r\n")
        lines = header.decode("latin-1").split("\r\n")
        method, target, _ = lines[0].split(" ", 2)
        auth = [l for l in lines[1:] if l.lower().startswith("proxy-authorization:")]
        if not auth or auth[0].split()[-1] != TOKEN:
            self.connection.sendall(
                b"HTTP/1.1 407 Proxy Authentication Required\r\n"
                b'Proxy-Authenticate: Basic realm="x"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'
            )
            return
        if method == "CONNECT":
            host, port = target.rsplit(":", 1)
            up = socket.create_connection((host, int(port)), timeout=15)
            self.connection.sendall(b"HTTP/1.1 200 Connection established\r\n\r\n")
        else:
            u = urlsplit(target)
            up = socket.create_connection((u.hostname, u.port or 80), timeout=15)
            path = (u.path or "/") + (f"?{u.query}" if u.query else "")
            keep = [l for l in lines[1:] if not l.lower().startswith(("proxy-", "connection:"))]
            up.sendall(
                f"{method} {path} HTTP/1.1\r\n".encode()
                + "\r\n".join(keep + ["Connection: close"]).encode()
                + b"\r\n\r\n"
                + rest
            )
        socks = [self.connection, up]
        try:
            while True:
                ready, _, _ = select.select(socks, [], [], 30)
                if not ready:
                    return
                for s in ready:
                    data = s.recv(65536)
                    if not data:
                        return
                    (up if s is self.connection else self.connection).sendall(data)
        finally:
            up.close()


server = Proxy(("127.0.0.1", 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
port = server.server_address[1]

urls = sys.argv[1:] or ["https://www.google.com/", "http://google.com/", "https://example.com/"]
hangs = 0
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    for creds in (True, False):
        proxy = {"server": f"http://127.0.0.1:{port}", "username": USER, "password": PASS} if creds else None
        ctx = browser.new_context(proxy=proxy)
        for url in urls:
            page = ctx.new_page()
            t0 = time.time()
            try:
                resp = page.goto(url, timeout=25000, wait_until="commit")
                print(f"creds={creds} {url} -> {resp.status if resp else None} {page.url} {time.time() - t0:.1f}s")
            except Exception as e:
                hangs += creds
                first = str(e).splitlines()[0][:100]
                print(f"creds={creds} {url} -> FAIL {type(e).__name__}: {first} {time.time() - t0:.1f}s")
            page.close()
        ctx.close()
    browser.close()
print("RESULT", "HANG" if hangs else "OK")
sys.exit(1 if hangs else 0)
