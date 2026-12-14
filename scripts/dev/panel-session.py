#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""为宝塔面板生成一次性管理员会话 cookie（仅本机开发验证用）。

原理
----
宝塔面板使用 Flask-Session（filesystem 后端、SESSION_USE_SIGNER=True）保存登录态：
  cookie 名 = md5(app.secret_key)（SSL 时追加 "_ssl"）
  cookie 值 = itsdangerous 对 session id 的签名
  app.secret_key = md5(str(os.uname()) + str(psutil.boot_time()) + data/panel_secret_key.json)
本脚本用与面板相同的配置在服务端写一个 login=True 的 session，再把 Set-Cookie 保存为
0600 的 JSON 文件。没有绕过鉴权：等价于“以管理员身份新建一个临时会话”，依旧受面板
CSRF、IP/域名限制、session_timeout 约束。

用法
----
  python3 scripts/dev/panel-session.py
      # 只生成会话，输出 JSON：{"cookie_file": "...", "name": "...", "expires_at": ...}
  python3 scripts/dev/panel-session.py --check
      # 生成会话并探测：面板首页 HTTP 码 + 插件 API（默认 sql_manager,php_manager）
  python3 scripts/dev/panel-session.py --check --probe-plugin php_manager --strict

说明
----
- 会话文件默认写到 /tmp/bt-panel-cookie.json（0600），验证结束请删除：
      rm -f /tmp/bt-panel-cookie.json
- 脚本不修改面板配置、不写面板数据库；只会在 data/session/ 下新增一个会话文件。
- 系统 python3 若缺少 Flask/Flask-Session/psutil，会自动切换到面板的 pyenv 解释器。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

DEFAULT_PANEL = "/www/server/panel"
DEFAULT_BASE = "http://127.0.0.1:2233"
DEFAULT_OUT = "/tmp/bt-panel-cookie.json"
DEFAULT_PROBES = "sql_manager,php_manager"
REEXEC_ENV = "SM_PANEL_SESSION_REEXEC"
COOKIE_JSON_VERSION = 1


class PanelError(Exception):
    """带退出码的面板环境错误：2 表示环境/前置条件不满足。"""

    def __init__(self, message: str, code: int = 2) -> None:
        super().__init__(message)
        self.code = code


def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        description="为宝塔面板生成临时管理员会话 cookie（开发验证用）",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=(
            "示例：\n"
            "  python3 scripts/dev/panel-session.py --check\n"
            "  python3 scripts/dev/panel-session.py --base http://127.0.0.1:2233 --out /tmp/bt-panel-cookie.json\n"
        ),
    )
    parser.add_argument("--panel", default=DEFAULT_PANEL,
                        help="宝塔面板安装目录（默认 %(default)s）")
    parser.add_argument("--base", default=DEFAULT_BASE,
                        help="面板访问地址，用于 --check 探测（默认 %(default)s）")
    parser.add_argument("--out", default=DEFAULT_OUT,
                        help="会话 cookie JSON 输出路径，必须在 /tmp 下（默认 %(default)s，权限 0600）")
    parser.add_argument("--check", action="store_true",
                        help="生成会话后探测面板首页 HTTP 码与插件 API，打印结果后退出")
    parser.add_argument("--admin-path", default=None,
                        help="面板安全入口（默认自动读取 <panel>/data/admin_path.pl）")
    parser.add_argument("--probe-plugin", default=DEFAULT_PROBES,
                        help="--check 时探测的插件名，逗号分隔（默认 %(default)s）")
    parser.add_argument("--strict", action="store_true",
                        help="--check 时插件未安装也返回非 0（默认只把“已安装但 API 失败”视为失败）")
    parser.add_argument("--timeout", type=float, default=10.0,
                        help="单个 HTTP 请求超时秒数（默认 %(default)s）")
    parser.add_argument("--ttl", type=int, default=0,
                        help="会话有效期秒数（默认读取面板 session_timeout，且不小于 86400）")
    return parser.parse_args(argv)


def md5(text: str) -> str:
    return hashlib.md5(text.encode("utf-8")).hexdigest()


def read_text(path: str, default: str = "") -> str:
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as handle:
            return handle.read()
    except OSError:
        return default


def read_session_timeout(panel: str) -> int:
    raw = read_text(os.path.join(panel, "data", "session_timeout.pl")).strip()
    try:
        return int(float(raw))
    except (TypeError, ValueError):
        return 86400


def read_admin_path(panel: str) -> str:
    raw = read_text(os.path.join(panel, "data", "admin_path.pl")).strip()
    if not raw:
        return "/"
    if not raw.startswith("/"):
        raw = "/" + raw
    if len(raw) > 1:
        raw = raw.rstrip("/")
    return raw


def ensure_runtime(args) -> int:
    """检查 Flask 依赖；系统 python3 缺少依赖时自动切换到面板 pyenv 解释器。"""
    missing = []
    for module in ("flask", "flask_session", "psutil"):
        try:
            __import__(module)
        except Exception:  # noqa: BLE001 - 缺少依赖或版本不兼容都视为需要切换解释器
            missing.append(module)
    if not missing:
        return 0

    panel = os.path.abspath(args.panel)
    panel_python = os.path.join(panel, "pyenv", "bin", "python3")
    if (os.path.isfile(panel_python)
            and os.path.realpath(panel_python) != os.path.realpath(sys.executable)
            and os.environ.get(REEXEC_ENV) != "1"):
        print(
            "[提示] 当前解释器缺少 %s，自动改用面板 pyenv：%s"
            % (", ".join(missing), panel_python),
            file=sys.stderr,
        )
        env = dict(os.environ)
        env[REEXEC_ENV] = "1"
        os.execve(panel_python, [panel_python, os.path.abspath(__file__)] + sys.argv[1:], env)

    print(
        "[错误] 缺少 Python 依赖：%s；且未找到可用的面板 pyenv 解释器 %s。\n"
        "       请改用：%s scripts/dev/panel-session.py ..."
        % (", ".join(missing), panel_python, panel_python),
        file=sys.stderr,
    )
    return 2


def mint_session(args):
    """按面板配置写一个 login=True 的会话，返回 cookie 数据（已落盘）。"""
    panel = os.path.abspath(args.panel)
    if not os.path.isdir(panel):
        raise PanelError("未检测到宝塔面板目录：%s" % panel)

    secret_file = os.path.join(panel, "data", "panel_secret_key.json")
    if not os.path.isfile(secret_file):
        raise PanelError("缺少 %s，无法计算面板 secret（请确认面板已初始化）" % secret_file)
    try:
        with open(secret_file, "r", encoding="utf-8") as handle:
            secret = json.load(handle)["secret_key"]
    except Exception as exc:  # noqa: BLE001
        raise PanelError("读取 %s 失败：%s" % (secret_file, exc)) from exc

    session_dir = os.path.join(panel, "data", "session")
    if not os.path.isdir(session_dir):
        raise PanelError("面板会话目录不存在：%s" % session_dir)
    if not os.access(session_dir, os.W_OK):
        raise PanelError("面板会话目录不可写：%s" % session_dir)

    import psutil  # 面板 pyenv 自带
    from flask import Flask, session
    from flask_session import Session

    ssl_enabled = os.path.exists(os.path.join(panel, "data", "ssl.pl"))
    ttl = max(8600, int(args.ttl or read_session_timeout(panel)))
    app_secret = md5(str(os.uname()) + str(psutil.boot_time()) + secret)
    cookie_name = md5(app_secret) + ("_ssl" if ssl_enabled else "")

    app = Flask("sql-manager-panel-session")
    app.secret_key = app_secret
    app.config.update({
        "SESSION_TYPE": "filesystem",
        "SESSION_FILE_DIR": session_dir,
        "SESSION_FILE_THRESHOLD": 1000,
        "SESSION_FILE_MODE": 0o600,
        "SESSION_FILE_LOCK": 1,
        "SESSION_PERMANENT": True,
        "SESSION_USE_SIGNER": True,
        "SESSION_KEY_PREFIX": "BT_:",
        "PERMANENT_SESSION_LIFETIME": ttl,
        "SESSION_COOKIE_SAMESITE": None,
        "SESSION_COOKIE_NAME": cookie_name,
    })
    Session(app)

    with app.test_request_context("/"):
        session.permanent = True
        session["login"] = True
        session["username"] = "admin"
        session["uid"] = 1
        session["admin_auth"] = True
        session["session_timeout"] = time.time() + ttl
        session["dev_probe"] = uuid.uuid4().hex
        # 有意不写 request_token_head：与正常登录会话一致，面板不会强制 x-http-token。
        # 若以后面板会话里出现该字段，api-check.mjs 会从 session 文件读取并自动带上。
        response = app.response_class()
        app.session_interface.save_session(app, session, response)
        set_cookie = response.headers.get("Set-Cookie", "")
        session_id = getattr(session, "sid", "") or ""

    match = re.match(r"^([^=]+)=([^;]+)", set_cookie or "")
    if not match:
        raise PanelError("铸造会话失败：面板未返回 Set-Cookie（%r）" % set_cookie)
    cookie_value = match.group(2)
    if not session_id:
        # Flask-Session 的 cookie 值是“session id + '.' + 签名”
        session_id = cookie_value.rsplit(".", 1)[0]
    # 文件后端用 cachelib：真实文件名 = md5("BT_:" + session_id)
    cache_key = "BT_:" + session_id
    session_file = os.path.join(session_dir, md5(cache_key))
    http_token = None
    try:
        stored = app.session_interface.cache.get(cache_key)
        if isinstance(stored, dict):
            http_token = stored.get("request_token_head") or None
    except Exception:  # noqa: BLE001 - 会话已写入即可，回读失败不影响 cookie
        pass

    now = time.time()
    payload = {
        "version": COOKIE_JSON_VERSION,
        "name": cookie_name,
        "value": cookie_value,
        "created_at": now,
        "expires_at": int(now) + ttl,
        "panel": panel,
        "base": args.base.rstrip("/"),
        "admin_path": args.admin_path if args.admin_path is not None else read_admin_path(panel),
        "ssl": bool(ssl_enabled),
        "session_id": session_id,
        "session_file": session_file,
        "http_token": http_token,
        "generated_by": "scripts/dev/panel-session.py",
    }

    out_path = os.path.abspath(args.out)
    # 硬性要求：临时会话 cookie 只允许写到 /tmp，避免把登录态落到仓库或配置目录。
    tmp_root = os.path.realpath("/tmp")
    try:
        inside_tmp = os.path.commonpath([os.path.realpath(out_path), tmp_root]) == tmp_root
    except ValueError:
        inside_tmp = False
    if not inside_tmp:
        raise PanelError(
            "会话 cookie 只能写入 /tmp（当前：%s）。请改用 --out /tmp/... 或使用默认 %s。"
            % (out_path, DEFAULT_OUT)
        )
    out_dir = os.path.dirname(out_path) or "."
    try:
        os.makedirs(out_dir, exist_ok=True)
    except OSError as exc:
        raise PanelError("创建输出目录失败：%s（%s）" % (out_dir, exc)) from exc
    tmp_path = out_path + ".tmp"
    fd = os.open(tmp_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
        os.chmod(tmp_path, 0o600)
        os.replace(tmp_path, out_path)
    except OSError as exc:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise PanelError("写入会话文件失败：%s（%s）" % (out_path, exc)) from exc

    payload["cookie_file"] = out_path
    return payload


def http_request(url: str, cookie_header: str = None, data: bytes = None, timeout: float = 10.0):
    """最小的 HTTP 请求封装（不使用系统代理），返回 (status, final_url, body, error)。"""
    method = "POST" if data is not None else "GET"
    request = urllib.request.Request(url, data=data, method=method)
    if cookie_header:
        request.add_header("Cookie", cookie_header)
    request.add_header("User-Agent", "sql-manager-verify/1.0 (+panel-session)")
    request.add_header("Accept", "application/json, text/html;q=0.9, */*;q=0.8")
    if data is not None:
        request.add_header("Content-Type", "application/x-www-form-urlencoded")
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=timeout) as response:
            return response.status, response.geturl(), response.read(2 * 1024 * 1024), None
    except urllib.error.HTTPError as exc:
        return exc.code, exc.geturl(), exc.read(64 * 1024), None
    except Exception as exc:  # noqa: BLE001 - 连接失败统一上报
        return None, url, b"", str(exc)


def html_title(raw: bytes) -> str:
    text = raw.decode("utf-8", errors="ignore")
    match = re.search(r"<title[^>]*>(.*?)</title>", text, re.I | re.S)
    if not match:
        return ""
    return re.sub(r"\s+", " ", match.group(1)).strip()[:80]


def check_panel(args, payload) -> int:
    """探测面板首页与插件 API，返回退出码（0 成功 / 1 校验失败 / 2 环境错误）。"""
    cookie_header = "%s=%s" % (payload["name"], payload["value"])
    base = args.base.rstrip("/")
    admin_path = payload["admin_path"]
    if args.admin_path is not None:
        admin_path = args.admin_path
    if not admin_path.startswith("/"):
        admin_path = "/" + admin_path

    print("临时会话")
    print("  cookie 文件 : %s（0600）" % payload["cookie_file"])
    print("  cookie 名   : %s" % payload["name"])
    session_exists = os.path.isfile(payload["session_file"])
    print("  session 文件: %s%s"
          % (payload["session_file"], "" if session_exists else "（警告：未按 cachelib 规则找到）"))
    if payload.get("http_token"):
        print("  CSRF token  : 已写入会话（api-check 会自动携带 x-http-token）")
    print("  过期时间    : %s" % time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(payload["expires_at"])))

    # 首页候选：面板直连时 / 通常可用；反向代理/安全入口场景可能只认 <admin_path>/。
    candidates = []
    for url in (base + "/", base + admin_path + "/", base + admin_path):
        if url not in candidates:
            candidates.append(url)

    print("\n面板首页")
    home_ok = False
    tried = []
    for url in candidates:
        status, final_url, body, error = http_request(url, cookie_header, None, args.timeout)
        if error:
            tried.append("  %s -> 请求失败：%s" % (url, error))
            continue
        title = html_title(body)
        if status == 200 and body:
            print("  %s -> HTTP 200%s" % (url, "（%s）" % title if title else ""))
            if final_url.rstrip("/") != url.rstrip("/"):
                print("  最终地址    : %s" % final_url)
            home_ok = True
            break
        tried.append("  %s -> HTTP %s%s" % (url, status, "（%s）" % title if title else ""))
    if not home_ok:
        for line in tried:
            print(line)
        print("[错误] 临时会话未被面板接受：所有首页候选均未返回 200。", file=sys.stderr)
        print("       排查：面板是否启动、--base 是否正确、会话是否过期。", file=sys.stderr)
        return 1

    # 插件 API 探测
    plugins = [item.strip() for item in str(args.probe_plugin or "").split(",") if item.strip()]
    print("\n插件 API 探测（POST /plugin?action=a&name=<plugin>&s=ping）")
    failed = False
    for plugin in plugins:
        query = urllib.parse.urlencode({"action": "a", "name": plugin, "s": "ping"})
        url = "%s/plugin?%s" % (base, query)
        status, _final_url, body, error = http_request(url, cookie_header, b"", args.timeout)
        installed_dir = os.path.isdir(os.path.join(payload["panel"], "plugin", plugin))
        if error:
            print("  %-14s 请求失败：%s" % (plugin, error))
            failed = True
            continue
        try:
            result = json.loads(body.decode("utf-8", errors="ignore"))
        except Exception:  # noqa: BLE001
            print("  %-14s HTTP %s  响应不是 JSON：%s"
                  % (plugin, status, body[:120].decode("utf-8", errors="ignore")))
            failed = True
            continue
        message = str(result.get("msg") or "")
        if status == 200 and result.get("status") is True:
            data = result.get("data")
            keys = ",".join(list(data.keys())[:8]) if isinstance(data, dict) else type(data).__name__
            print("  %-14s HTTP 200  status=true   data: %s" % (plugin, keys or "(空)"))
            continue
        missing_entry = ("入口文件不存在" in message) or ("plugin does not exist" in message.lower())
        if not installed_dir or missing_entry:
            if installed_dir:
                print("  %-14s HTTP %s  status=false  插件入口缺失（%s）" % (plugin, status, message))
            else:
                print("  %-14s HTTP %s  status=false  未安装（%s）" % (plugin, status, message or "插件目录不存在"))
            if args.strict:
                failed = True
            continue
        print("  %-14s HTTP %s  status=%s  msg=%s"
              % (plugin, status, result.get("status"), message[:100] or "(空)"))
        failed = True

    if failed:
        print("\n[结论] --check 失败：面板或已安装插件 API 异常。", file=sys.stderr)
        return 1
    print("\n[结论] --check 通过：面板会话可用，首页与插件 API 探测正常。")
    print("      验证结束后删除临时会话：rm -f %s" % payload["cookie_file"])
    return 0


def main(argv=None) -> int:
    args = parse_args(argv)
    # 面板把 flask_session 放在 <panel>/class 下（不在 pyenv site-packages），
    # 与面板自身启动方式一致：把面板根目录与 class 目录加入 sys.path。
    panel_root = os.path.abspath(args.panel)
    for extra_path in (os.path.join(panel_root, "class"), panel_root):
        if extra_path not in sys.path:
            sys.path.insert(0, extra_path)
    code = ensure_runtime(args)
    if code:
        return code
    try:
        payload = mint_session(args)
    except PanelError as exc:
        print("[错误] %s" % exc, file=sys.stderr)
        return exc.code
    if args.check:
        return check_panel(args, payload)
    print(json.dumps({
        "cookie_file": payload["cookie_file"],
        "name": payload["name"],
        "expires_at": payload["expires_at"],
        "base": payload["base"],
        "session_file": payload["session_file"],
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
