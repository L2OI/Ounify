"""Windows Chromium native host. Only node-selection changes go to the extension."""
import ctypes
from ctypes import wintypes
import hashlib
import json
from pathlib import Path
import struct
import sys
import threading
import winreg

from watchdog.events import FileSystemEventHandler
from watchdog.observers import Observer
import yaml


class ConfigChanges(FileSystemEventHandler):
    def __init__(self, paths, changed):
        self.paths = {Path(path) for path in paths}
        self.changed = changed

    def on_any_event(self, event):
        if event.event_type in ('created', 'modified', 'moved', 'deleted') and any(
            Path(path) in self.paths for path in (event.src_path, getattr(event, 'dest_path', '')) if path
        ):
            self.changed.set()


def watch_system_proxy(changed):
    notify = ctypes.windll.advapi32.RegNotifyChangeKeyValue
    notify.argtypes = [wintypes.HKEY, wintypes.BOOL, wintypes.DWORD, wintypes.HANDLE, wintypes.BOOL]
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r'Software\Microsoft\Windows\CurrentVersion\Internet Settings',
                        0, winreg.KEY_NOTIFY) as key:
        while notify(int(key), False, 4, None, False) == 0:
            changed.set()


def system_ports():
    from urllib.request import getproxies_registry
    from urllib.parse import urlsplit
    result = set()
    for address in getproxies_registry().values():
        proxy = urlsplit(address)
        if proxy.hostname in ('localhost', '127.0.0.1', '::1') and proxy.port:
            result.add(proxy.port)
    return result


def selection(source, identity, ports, tun, active_ports):
    # Keep profile IDs and user-defined node/group names on this machine.
    token = json.dumps([source, identity], ensure_ascii=False, sort_keys=True).encode('utf-8')
    return dict(node=hashlib.sha256(token).hexdigest(), ports=sorted(set(ports)), tun=tun,
                system=tun or bool(active_ports.intersection(ports)))


def read_selections(config, previous):
    result = {}
    active_ports = system_ports()
    for client, filename in config.items():
        path = Path(filename)
        try:
            if client == 'v2rayN':
                data = json.loads(path.read_text(encoding='utf-8-sig'))
                if not data.get('IndexId'):
                    continue
                ports = [item['LocalPort'] for item in data.get('Inbound', []) if item.get('LocalPort')]
                tun = (data.get('TunModeItem') or {}).get('EnableTun', False)
                result[client] = selection(client, data['IndexId'], ports, tun, active_ports)
            elif client == 'clashVerge':
                data = yaml.safe_load(path.read_text(encoding='utf-8-sig')) or {}
                profile = next((p for p in data.get('items') or [] if p.get('uid') == data.get('current')), None)
                if not profile:
                    continue
                groups = {s['name']: s.get('now') for s in profile.get('selected') or []}
                core = yaml.safe_load((path.parent / 'clash-verge.yaml').read_text(encoding='utf-8-sig')) or {}
                ports = [core[key] for key in ('mixed-port', 'port', 'socks-port') if core.get(key)]
                tun = (core.get('tun') or {}).get('enable', False)
                result[client] = selection(client, [profile['uid'], groups], ports, tun, active_ports)
        except (OSError, ValueError, yaml.YAMLError):
            # Atomic replacement may leave the file briefly unavailable. The next write wakes us again.
            if client in previous:
                result[client] = previous[client]
    return result


def send(message):
    data = json.dumps(message, separators=(',', ':')).encode('utf-8')
    sys.stdout.buffer.write(struct.pack('<I', len(data)) + data)
    sys.stdout.buffer.flush()


def main():
    config = json.loads(Path(__file__).with_name('clients.json').read_text(encoding='utf-8-sig'))
    changed = threading.Event()
    stopped = threading.Event()

    def wait_for_browser_exit():
        while sys.stdin.buffer.read(1):
            pass
        stopped.set()
        changed.set()

    observer = Observer()
    paths = [Path(p) for p in config.values()]
    if 'clashVerge' in config:
        paths.append(Path(config['clashVerge']).with_name('clash-verge.yaml'))
    handler = ConfigChanges(paths, changed)
    for folder in {p.parent for p in paths}:
        observer.schedule(handler, str(folder), recursive=False)
    observer.start()
    threading.Thread(target=watch_system_proxy, args=(changed,), daemon=True).start()
    threading.Thread(target=wait_for_browser_exit, daemon=True).start()
    previous = None
    changed.set()
    try:
        while not stopped.is_set():
            changed.wait()
            if stopped.is_set():
                break
            changed.clear()
            # Proxy clients write their selection and restart their local listener in a burst.
            if changed.wait(0.9):
                continue
            current = read_selections(config, previous or {})
            if current != previous:
                send({'selections': list(current.values())})
                previous = current
    finally:
        observer.stop()
        observer.join()


if __name__ == '__main__':
    main()
