"""A read-only file over HTTP range requests, so the HDF5 reader can take
only the parts of a large NOAA file it needs (the surface layer of our box)
instead of downloading the whole file. Blocks are cached while the file is
open. Nothing here reads or changes a number."""
import io
import requests

BLOCK = 1 << 20  # 1 MB


class RangeFile(io.RawIOBase):
    def __init__(self, url, session=None, user_agent='NVR-Bay-Report'):
        self.url, self.pos = url, 0
        self.s = session or requests.Session()
        self.s.headers['User-Agent'] = user_agent
        r = self.s.head(url, timeout=60)
        r.raise_for_status()
        self.size = int(r.headers['Content-Length'])
        self.cache, self.fetched = {}, 0

    def readable(self): return True
    def seekable(self): return True
    def tell(self): return self.pos

    def seek(self, off, whence=0):
        self.pos = off if whence == 0 else self.pos + off if whence == 1 else self.size + off
        return self.pos

    def _block(self, i):
        if i not in self.cache:
            a = i * BLOCK
            b = min(self.size, a + BLOCK) - 1
            for attempt in range(3):
                try:
                    r = self.s.get(self.url, headers={'Range': f'bytes={a}-{b}'}, timeout=120)
                    r.raise_for_status()
                    break
                except requests.RequestException:
                    if attempt == 2: raise
            self.cache[i] = r.content
            self.fetched += len(r.content)
            if len(self.cache) > 96: self.cache.pop(next(iter(self.cache)))
        return self.cache[i]

    def readinto(self, buf):
        n = min(len(buf), self.size - self.pos)
        if n <= 0: return 0
        out, done = memoryview(buf), 0
        while done < n:
            i, off = divmod(self.pos + done, BLOCK)
            blk = self._block(i)
            k = min(n - done, len(blk) - off)
            out[done:done + k] = blk[off:off + k]
            done += k
        self.pos += n
        return n
