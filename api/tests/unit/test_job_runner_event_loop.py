"""后台任务不得冻结正在服务 /health 和 WebUI 的事件循环。"""

from __future__ import annotations

import asyncio
import threading

from l07_jobs.runner import JobRunner


async def test_blocking_job_runs_off_event_loop():
    runner = JobRunner()
    entered = threading.Event()
    release = threading.Event()

    async def blocking() -> int:
        entered.set()
        assert release.wait(timeout=1.0), "测试未及时释放后台任务"
        return 7

    runner.register("blocking", blocking, 60.0)
    task = asyncio.create_task(runner.run_job("blocking"))
    for _ in range(100):
        if entered.is_set():
            break
        await asyncio.sleep(0.005)
    assert entered.is_set(), "任务没有开始运行"
    # 任务仍卡在工作线程；主事件循环必须能按时唤醒并服务其他协程。
    await asyncio.sleep(0.01)
    assert not task.done(), "阻塞任务占住了事件循环，睡眠被拖到任务结束才返回"
    release.set()
    record = await asyncio.wait_for(task, timeout=1.0)
    assert record["ok"] is True
    assert record["skipped"] is False
    assert "7" in record["summary"]
