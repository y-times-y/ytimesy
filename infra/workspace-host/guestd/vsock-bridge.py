#!/usr/bin/env python3
"""Forwards connections from the guest's vsock port to guestd's unix socket.

Used when socat is not in the image (the init script prefers socat's
VSOCK-LISTEN). One thread pair per connection; guestd is one request per
connection, so there is no multiplexing here.

  vsock-bridge.py --vsock-port 5000 --target /run/guestd.sock
  vsock-bridge.py --unix-listen /tmp/bridge.sock --target /run/guestd.sock   (tests)
"""
import argparse
import os
import socket
import threading


def pump(src, dst):
    try:
        while True:
            data = src.recv(65536)
            if not data:
                break
            dst.sendall(data)
    except OSError:
        pass
    finally:
        for sock in (src, dst):
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass


def handle(conn, target):
    try:
        upstream = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        upstream.connect(target)
    except OSError:
        conn.close()
        return
    threading.Thread(target=pump, args=(conn, upstream), daemon=True).start()
    pump(upstream, conn)
    conn.close()
    upstream.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--vsock-port", type=int)
    parser.add_argument("--unix-listen")
    parser.add_argument("--target", required=True)
    args = parser.parse_args()
    if args.vsock_port is not None:
        listener = socket.socket(socket.AF_VSOCK, socket.SOCK_STREAM)
        listener.bind((socket.VMADDR_CID_ANY, args.vsock_port))
    elif args.unix_listen:
        try:
            os.unlink(args.unix_listen)
        except OSError:
            pass
        listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        listener.bind(args.unix_listen)
    else:
        parser.error("one of --vsock-port or --unix-listen is required")
    listener.listen(128)
    while True:
        conn, _ = listener.accept()
        threading.Thread(target=handle, args=(conn, args.target), daemon=True).start()


if __name__ == "__main__":
    main()
