import os
import re
import select
import sys
import termios
import time
import tty

fd = sys.stdin.fileno()
output = sys.stdout.fileno()
original = termios.tcgetattr(fd)
pending = b""
count = 0
deadline = time.monotonic() + 45
report = re.compile(rb"\x1b\[\?997;([12])n")
try:
    tty.setraw(fd)
    os.write(output, b"\x1b[?2031h\x1b[?996n")
    while time.monotonic() < deadline:
        if not select.select([fd], [], [], max(0, deadline - time.monotonic()))[0]:
            break
        data = os.read(fd, 4096)
        if not data or b"\x03" in data:
            break
        pending += data
        while match := report.search(pending):
            count += 1
            scheme = "DARK" if match.group(1) == b"1" else "LIGHT"
            os.write(output, f"\r\nCOLOR_SCHEME_{count}_{scheme}\r\n".encode())
            pending = pending[match.end() :]
        pending = pending[-128:]
finally:
    os.write(output, b"\x1b[?2031l")
    termios.tcsetattr(fd, termios.TCSANOW, original)
