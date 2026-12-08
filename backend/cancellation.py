from collections import OrderedDict
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from threading import Event, Lock
from time import monotonic
from uuid import UUID

from fastapi import HTTPException

@dataclass
class Job:
    cancelled: Event = field(default_factory=Event)
    progress: float = 0.0


active = {}
stopped_before_start = OrderedDict()
lock = Lock()
current_job = ContextVar("operation_job", default=None)


def operation_id(value):
    try:
        return UUID(value) if value else None
    except ValueError:
        return None


def cancel(value):
    key = operation_id(value)
    if key is None:
        return
    with lock:
        job = active.get(key)
        if job is not None:
            job.cancelled.set()
        else:
            stopped_before_start[key] = monotonic()
            stopped_before_start.move_to_end(key)
            if len(stopped_before_start) > 256:
                stopped_before_start.popitem(last=False)


def operation_progress(value):
    key = operation_id(value)
    with lock:
        job = active.get(key)
        return job.progress if job is not None else None


def report_progress(value):
    job = current_job.get()
    if job is not None:
        with lock:
            job.progress = max(job.progress, min(1.0, value))


def check_cancelled():
    job = current_job.get()
    if job is not None and job.cancelled.is_set():
        raise HTTPException(499, "Operation stopped.")


@contextmanager
def operation(request):
    key = operation_id(request.headers.get("x-inkwell-operation"))
    if key is None:
        yield
        return
    job = Job()
    with lock:
        stopped_at = stopped_before_start.pop(key, None)
        if stopped_at is not None and monotonic() - stopped_at < 60:
            job.cancelled.set()
        active[key] = job
    token = current_job.set(job)
    try:
        check_cancelled()
        yield
        check_cancelled()
    finally:
        current_job.reset(token)
        with lock:
            if active.get(key) is job:
                active.pop(key)
