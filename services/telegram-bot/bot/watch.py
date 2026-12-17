import asyncio
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from .health import healthy


def retry_allowed(times, now):
    return len([t for t in times if now-t<900])<3


async def report(state,attempts,blocked,events):
    from .access import config
    from .api import Internal
    cfg=config()
    client=Internal(cfg,0)
    try:
        path=state/"received"
        last=int(path.stat().st_mtime*1000) if path.exists() else None
        return await client.call("heartbeat",blocked=blocked,failures=len(attempts),received=last,events=events,invalidToken=(state/'invalid-token').exists())
    finally:
        await client.client.close()


def sync(state,attempts,blocked):
    try:
        pending=state/"events.jsonl"
        lines=pending.read_text().splitlines() if pending.exists() else []
        events=[json.loads(line) for line in lines[:50]]
        result=asyncio.run(report(state,attempts,blocked,events))
        (state/"api-ok").touch()
        if events and result.get("recorded")==len(events):
            temporary=pending.with_suffix(".tmp")
            temporary.write_text("".join(line+"\n" for line in lines[50:]))
            temporary.replace(pending)
        return result.get("restart")
    except Exception:
        return None


def supervise():
    state=Path(os.environ.get("BOT_STATE_DIR","/state"))
    state.mkdir(parents=True,exist_ok=True)
    # Keep one consumer during container replacement, even if the old process is draining.
    import fcntl
    lock=(state/"polling.lock").open("a")
    fcntl.flock(lock,fcntl.LOCK_EX)
    file=state/"restarts.json"
    pulse=state/"heartbeat"
    while True:
        attempts=json.loads(file.read_text()) if file.exists() else []
        if len(attempts)>=3:
            if not sync(state,attempts,True):
                time.sleep(20)
                continue
            attempts=[]
            file.write_text("[]")
        for name in ("received","api-ok"):
            (state/name).unlink(missing_ok=True)
        pulse.touch()
        last_report=0
        healthy_since=None
        worker=subprocess.Popen([sys.executable,"-m","bot"],pass_fds=(lock.fileno(),))
        try:
            while worker.poll() is None:
                now=time.time()
                if now-last_report>30:
                    if healthy(state,now):
                        healthy_since=healthy_since or now
                    else:
                        healthy_since=None
                    if attempts and healthy_since and now-healthy_since>=1800:
                        attempts=[]
                        file.write_text("[]")
                    sync(state,attempts,False)
                    last_report=now
                if time.time()-pulse.stat().st_mtime>150:
                    break
                time.sleep(5)
        finally:
            if worker.poll() is None:
                worker.terminate()
                try:
                    worker.wait(10)
                except subprocess.TimeoutExpired:
                    worker.kill()
                    worker.wait()
        now=time.time()
        current=[t for t in attempts if now-t<900]+[now]
        temp=file.with_suffix(".tmp")
        temp.write_text(json.dumps(current))
        temp.replace(file)
        with (state/"events.jsonl").open("a") as out:
            out.write(json.dumps({"at":int(now),"failures":len(current)})+"\n")
        if len(current)<3:
            sys.exit(1)


if __name__=="__main__":
    supervise()
