#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""备份计划执行入口（由 /etc/cron.d 调用）：创建一个备份任务并立即返回。"""

import os
import sys
import json
import time

HERE = os.path.dirname(os.path.abspath(os.path.realpath(__file__)))
PLUGIN = os.path.dirname(HERE)
sys.path.insert(0, PLUGIN)

import sm_core as core                    # noqa: E402


def parse_args(argv):
    out = {'ver': '', 'type': 'logical', 'databases': [], 'keep': 7}
    i = 0
    while i < len(argv):
        key = argv[i]
        val = argv[i + 1] if i + 1 < len(argv) else ''
        if key == '--ver':
            out['ver'] = val
        elif key == '--type':
            out['type'] = val
        elif key == '--databases':
            out['databases'] = [] if val in ('all', '') else [d for d in val.split(',') if d]
        elif key == '--keep':
            try:
                out['keep'] = int(val)
            except ValueError:
                out['keep'] = 7
        i += 2
    return out


def main():
    opts = parse_args(sys.argv[1:])
    ver = opts['ver']
    if not ver:
        print('缺少 --ver')
        return 2
    core.ensure_dirs()
    rec = core.version_record(core.load_registry(), ver)
    if not rec:
        print('版本 %s 未安装' % ver)
        return 1
    state = core.service_state(rec)
    if not state['running']:
        print('实例未运行，跳过本次计划备份')
        return 1
    payload = {'ver': ver, 'type': opts['type'], 'databases': opts['databases'],
               'note': '计划备份', 'compress': True, 'lock_tables': False,
               'keep': opts['keep']}
    job_id = core.new_job('backup', '计划备份 MySQL %s' % ver, payload,
                          scope={'ver': ver}, script='sm_backup.py')
    def _mark(r):
        sched = (r.get('backups') or {}).get(ver) or {}
        sched['last_run'] = int(time.time())
        sched['last_job'] = job_id
        r.setdefault('backups', {})[ver] = sched
        return True
    core.update_registry(_mark)
    print('已创建备份任务 %s' % job_id)
    return 0


if __name__ == '__main__':
    sys.exit(main())
